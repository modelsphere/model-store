# Model Store

Model Store manages model weight files on Kubernetes GPU nodes for
[ModelSphere](https://github.com/modelsphere/modelsphere). A **node agent**
watches each node's configured model directories, verifies weight completeness
without hashing hundreds of gigabytes of tensors, and records file readiness in
a per-node **`NodeModel`** resource. **`ModelTask`** resources track downloads,
verification, and deletion independently of scheduling eligibility.
Schedulers and [Swiss](https://github.com/modelsphere/swiss) use those labels to
place inference workloads only on nodes that already hold complete weights.
By default (`config.labelPublishPolicy: ready`), the agent publishes a `ready`
Node label as soon as complete weights are verified on disk (withdrawing it on
deletion or explicit `evict: true`); clusters that prefer demand-gated labels
can opt into `config.labelPublishPolicy: on-demand`. Downloads use staging on
the same mounted model disk and promote atomically after verification.

## Features

- **Automatic local discovery.** Scans configured `modelDirs` (via `fsnotify`
  and periodic reconciliation) without pre-registering manually copied weights.
  Defaults to the `<org>/<name>` directory layout (`minDepth: 2`, `maxDepth: 2`;
  set `minDepth: 1` to also scan flat `/<name>` directories).
- **Fast metadata completeness checks.** Verifies `config.json` with
  `model.safetensors.index.json` / `pytorch_model.bin.index.json` shard lists,
  standalone `.safetensors` / `.gguf` files, nested weight layouts (such as
  Diffusers pipelines), temporary download suffixes, write stability windows, or
  an explicit `.model-ready` marker.
- **Scheduling-ready Node labels.** Publishes deterministic
  `model.modelsphere.dev/<key>=ready` labels for complete, eligible files using
  the shared [`pkg/labelkey`](pkg/labelkey/labelkey.go) encoding so deployment
  `nodeAffinity` and autoscaled replicas always land on nodes with complete
  weights. Defaults to publishing on verification (`labelPublishPolicy: ready`),
  with an optional `on-demand` policy.
- **Safe DaemonSet placement.** `agent.excludeControlPlane: true` (default)
  excludes pure control-plane nodes via `nodeAffinity` while still allowing
  single-node all-in-one GPU/NPU control-plane nodes. `agent.tolerations` can be
  configured freely (for example, for GPU `NoSchedule` taints) without landing on
  pure control-plane nodes.
- **Same-disk staging and atomic promotion.** Downloads write to
  `<modelDir>/.staging/<relPath>` (along with `HF_HOME` / `MODELSCOPE_CACHE`) on
  the user's configured model mount and promote via same-filesystem `os.Rename`
  after passing completeness checks.
- **Pluggable fetchers.** Supports `ms://` (ModelScope), `hf://` (HuggingFace),
  `stage://` (shared NFS/Lustre to local NVMe), and `s3://`, with disk space
  preflight, per-model file locks, file-level progress reporting, cancellation,
  and restart recovery.
- **Leak-free Kubernetes lifecycle.** Each `NodeModel` CR carries an
  `OwnerReference` pointing to its `Node` with no finalizers: deleting a node
  garbage-collects its `NodeModel` automatically. Setting `evict: true` (or
  losing demand in `on-demand` mode) withdraws the scheduling label without
  deleting files; managed deletion checks active workload references before
  removing disk directories.
- **Unified Helm chart & Console plugin.** `deploy/helm/model-store` ships CRDs,
  `model-store-agent`, `model-stored`, and the **模型文件** remote plugin for
  [ModelSphere Console](https://github.com/modelsphere/console): local file
  inventory with live workload usage counts, ModelScope/HuggingFace search with
  README preview, Swiss `site-profile` `pathTemplate` alignment,
  reference-checked deletion, re-download / re-verify actions, and one-click
  label-based deploy handoff.

## Architecture

```text
Console UI (model-files remote plugin, served by Console)
        │  /oapis/model-store.modelsphere.dev/v1alpha1/*
        ▼
  model-stored (Deployment) ──► ModelSource + ModelTask + NodeModel registration/demand
                            ──► Live Pod reference checks & agent pod log proxy
                                           │
                                           ▼
  model-store-agent (DaemonSet on worker / GPU nodes)
    ├── DiskWatcher + CompletenessChecker ──► Publish ready Node labels (policy: ready | on-demand)
    │                                     ──► Upsert own NodeModel CR (OwnerRef -> Node)
    └── ModelTask watcher + Downloader    ──► <modelDir>/.staging/<relPath> ──► atomic rename
```

Details: [design document](docs/design.md).

## Install

### 1. Deploy the unified Helm chart (CRDs, agent, API server & Console plugin)

```bash
helm install model-store ./deploy/helm/model-store \
  -n console-system --create-namespace \
  --set config.modelDirs[0]=/data/model
```

If your GPU worker nodes carry `NoSchedule` taints (for example,
`nvidia.com/gpu=compute-only:NoSchedule`), pass `agent.tolerations`. Because
`agent.excludeControlPlane` defaults to `true`, even `operator: Exists`
tolerations will not schedule `model-store-agent` onto pure control-plane nodes:

```bash
helm upgrade --install model-store ./deploy/helm/model-store \
  -n console-system --create-namespace \
  --set config.modelDirs[0]=/mnt/disk0/models \
  --set 'agent.tolerations[0].operator=Exists'
```

Helm installs CRDs on a fresh install but does not upgrade files in `crds/`.
For an existing release, apply all three CRDs before upgrading:

```bash
kubectl apply -f deploy/helm/model-store/crds/
helm upgrade model-store ./deploy/helm/model-store \
  -n console-system --reuse-values
```

Use images built from the same version of the code as the CRDs. Verified models
discovered under `modelDirs` automatically receive
`model.modelsphere.dev/<key>=ready` Node labels unless
`config.labelPublishPolicy: on-demand` is configured:

```bash
kubectl get nodemodels
kubectl get modeltasks
```

Key Helm values (`deploy/helm/model-store/values.yaml`):

| Value | Default | Purpose |
|---|---|---|
| `agent.excludeControlPlane` | `true` | Excludes pure control-plane nodes when `agent.affinity` is unset (keeps GPU/NPU all-in-one control-plane nodes eligible) |
| `agent.tolerations` | `[]` | Tolerations for GPU/NPU node taints |
| `config.modelDirs` | `["/data/model"]` | Host model root directories mounted into `model-store-agent` |
| `config.minDepth` / `config.maxDepth` | `2` / `2` | Directory depth treated as model leaves (`2` = `<org>/<name>`; set `minDepth: 1` for flat `/<name>`) |
| `config.labelPublishPolicy` | `ready` | `ready` publishes labels for all verified models unless deleting or evicted; `on-demand` requires `NodeModel.spec.demands` |
| `config.labelGracePeriod` | `0s` | Grace window retaining `ready` labels after demand ends (`on-demand` mode only) |

### 2. Download a model

Choose an existing node running the agent with `/data/model` mounted. Once its
`NodeModel` exists, define a source and create a download task (note that with
default `minDepth: 2`, paths under `modelDirs` use `<org>/<name>`, or set
`config.minDepth: 1` for flat paths like `/data/model/qwen32`):

```bash
MODEL_NODE=gpu-node-01
kubectl get nodemodel "$MODEL_NODE"
kubectl apply -f examples/modelsource-qwen32.yaml
kubectl create -f - <<EOF
apiVersion: model.modelsphere.dev/v1alpha1
kind: ModelTask
metadata:
  generateName: qwen32-download-
spec:
  nodeName: ${MODEL_NODE}
  modelKey: qwen32
  type: download
  path: /data/model/qwen32
  sourceRef: qwen32
EOF
kubectl get modeltasks
kubectl get node "$MODEL_NODE" -o jsonpath='{.metadata.labels.model\.modelsphere\.dev/qwen32}'
```

The task records `pending`, `running`, `verifying`, then a terminal result, and
publishes the `ready` Node label once verified. When running with
`config.labelPublishPolicy: on-demand`, also declare demand (for example,
`prewarmRequested: true`) to publish the label:

```bash
kubectl patch nodemodel "$MODEL_NODE" --type merge \
  -p '{"spec":{"demands":{"qwen32":{"prewarmRequested":true}}}}'
```

For custom sources, `sourceRef` is the exact `ModelSource.metadata.name` and
does not fall back if missing. Its resolved `targetDir` must be a configured
`modelDir`, `targetSubdir` must encode to `modelKey`, and their joined path must
equal the task's `path`. Omit `sourceRef` to use CR/config/catalog resolution.
Private sources can use `spec.authSecretRef`; the relevant download CLI must be
installed in the agent image. `stage://` sources must be mounted into the agent.

### 3. Build or preview the Console plugin (development)

The Console **模型文件** plugin is bundled directly into the unified chart at
`deploy/helm/model-store/frontend/` (requires a sibling `../console` checkout
for `@modelsphere/plugin-sdk` and `@modelsphere/ui`):

```bash
cd console-plugin
npm ci
npm run typecheck
node --test tests/node-health.test.mjs
npm run build        # emits deploy/helm/model-store/frontend/{index.umd.js,model-files.css,candidates.json}
npm run package      # typecheck + build + helm lint --strict + helm package
```

To preview the UI locally with mock data:

```bash
cd console-plugin
npm run preview
```

## Concepts

| | |
|---|---|
| **Node label** | `model.modelsphere.dev/<key>=ready` indicates verified weights ready for scheduling (published by default for all complete models unless deleting or evicted; optionally demand-gated via `config.labelPublishPolicy: on-demand`). Legacy action labels are still accepted for compatibility. |
| **`NodeModel`** | Cluster-scoped per-node inventory. `status.models[].file` records file state; `.scheduling` records eligibility and grace deadline. `spec.registeredPaths` and `spec.demands` record registrations and demand. Owned by `Node`. |
| **`ModelTask`** | Cluster-scoped download/verify/delete operation for one node, model key, and absolute path. Status holds progress, file-level progress, errors, and timestamps; retry creates a new task linked by `retryOf`. |
| **`ModelSource`** | Cluster-scoped static mapping from a model key to a source URI (`ms://`, `hf://`, `stage://`, `s3://`), optional revision, target `modelDir`, and auth Secret. Decoupled from node lifecycle. |
| **Staging directory** | `<modelDir>/.staging/<relPath>` inside the user's configured model directory so temporary files share the model disk and promote atomically. |
| **`model-store-agent`** | DaemonSet running on worker/GPU nodes that owns disk discovery, completeness verification, downloading, and patching its own `Node` and `NodeModel`. |
| **`model-stored`** | HTTP API backing the Console plugin: reads inventory and live Pod references, proxies hub metadata and node agent logs, writes sources, registrations, demand, and tasks. |

Under `config.labelPublishPolicy: on-demand`, `NodeModel.spec.demands[<key>]`
makes complete files eligible when `serviceReferences > 0`, `deploymentPlanned`,
`prewarmRequested`, or `wakeOnDemand` is set, and `config.labelGracePeriod`
(default `0s`) retains previously eligible `ready` labels until
`status.models[].scheduling.graceUntil`. Under the default `ready` policy,
verified models are eligible immediately without demand entries. In both modes,
`evict: true` withdraws eligibility without deleting files, and incomplete
files, eviction, and deletion never keep a `ready` label.

Legacy `pending`/`downloading`/`deleting` action labels and legacy status fields
remain supported for existing clients. New operations use tasks; removing a
`ready` label never deletes weights. Registered paths that are not visible
through a direct mount or `hostRootPath` are reported as `unknown`, not ready.

## HTTP API

The Console endpoints use `/api/v1`. Creating a model file records a `ModelSource`
for downloads or a per-node local registration, then creates a `ModelTask` of type
`download` or `verify`. Managed disk deletion checks live Pod references first
(returning `409` unless `force=true`), creates a `delete` task, and requests
cancellation of conflicting work. External paths are only unregistered. No HTTP
operation writes action labels; only `model-store-agent` publishes `ready` Node
labels according to `config.labelPublishPolicy`.

| Method | Path | Result |
|---|---|---|
| `GET` | `/config` | Active `modelDirs`, `labelPrefix`, `labelPublishPolicy`, and downloader config |
| `GET` | `/nodes` | Node GPU info, disks, and agent health (omits pure control-plane nodes without GPU/agent/NodeModel) |
| `GET` | `/nodes/{node}/agent-logs` | Tail container logs from that node's `model-store-agent` Pod |
| `GET` | `/model-files` | Flattened rows with `file`, `eligible`, workload reference flags, recipe match, and latest `task` |
| `POST` | `/model-files` | Register/download; optional `prewarm: true` requests publication in `on-demand` mode |
| `GET` | `/model-files/{node}/{key}/references` | Live active Pods mounting/referencing the model plus demand summary |
| `DELETE` | `/model-files/{node}/{key}?deleteDisk=true[&force=true]` | Queue managed deletion (409 if referenced without `force=true`); otherwise unregister |
| `POST` | `/model-files/{node}/{key}/verify` | Queue verification of the recorded path |
| `POST` / `DELETE` | `/model-files/{node}/{key}/prewarm` | Request/release prewarming without changing other demand |
| `GET` | `/model-tasks?node=…&key=…` | Task history, including completed, failed, and cancelled operations |
| `POST` | `/model-tasks/{name}/cancel` | Set `spec.cancelRequested` |
| `POST` | `/model-tasks/{name}/retry` | Create a new task with `retryOf`, preserving the original result |

An identical active operation is reused. A conflicting operation returns `409`;
deletion can supersede existing work. Unverified registrations and legacy labels
do not establish file readiness. Removing a registration or requesting deletion
also releases its prewarm request.

## Repository layout

```text
api/v1alpha1/          NodeModel, ModelSource, ModelTask types and GVR/GVK definitions
pkg/labelkey/          Deterministic model-path -> Kubernetes label key encoder (shared with swiss)
internal/
  config/              ConfigMap YAML loader and safety validation
  scanner/             Multi-root directory scanner, fsnotify watcher, completeness checker
  resolver/            ModelSource CR -> ConfigMap -> model-catalog resolution chain
  downloader/          Bounded worker, file locks, same-disk .staging, ms/hf/stage/s3 fetchers
  reconciler/          Node label JSON-Patch reconciler, NodeModel CR sync, restart recovery
  apiserver/           HTTP API, live Pod reference guard, agent log proxy, upstream hub proxy
  agent/               DaemonSet wiring and /healthz /readyz /status server
cmd/
  model-store-agent/   DaemonSet entrypoint
  model-stored/        Console plugin API server entrypoint
console-plugin/        ModelSphere Console remote plugin (React + @modelsphere/ui)
deploy/helm/           Unified Helm chart (CRDs, agent, model-stored, and Console plugin assets)
docs/                  Architecture and design documentation
examples/              Sample ModelSource and Pod nodeAffinity manifests
```

## Documentation

- [Design](docs/design.md): state machine, completeness heuristics, staging
  guarantees, CR lifecycle, and Swiss integration
- [Console Plugin Notes](console-plugin/README.md): frontend behavior and local
  verification checks
- [Examples](examples/): sample `ModelSource` CRs and `nodeAffinity` snippets

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): `go vet ./...` and `go test -race ./...`
at the root, `npm run typecheck && node --test tests/node-health.test.mjs && npm run build`
in `console-plugin/`, and `helm lint --strict deploy/helm/model-store`.

## License

[Apache License 2.0](LICENSE).
