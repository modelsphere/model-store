import assert from "node:assert/strict";
import test from "node:test";
import {
  describeNodeAgentIssue,
  detectTaskTransitions,
  extractTemplateBaseDir,
  formatEta,
  formatSpeed,
  hasNodeGPU,
  isNodeAgentHealthy,
  mergeModelPathConfig,
  pickPreferredNode,
  resolveModelPathFromConfig,
  suggestRepoSubdir,
  updateTransferSample,
} from "../src/api.ts";

test("pickPreferredNode never selects unhealthy agent nodes and prefers GPU + free disk", () => {
  const brokenGpu = {
    name: "h800-36",
    ready: true,
    nodeReady: true,
    agentReady: false,
    agentStatus: "ImagePullBackOff",
    agentMessage: "Back-off pulling image",
    gpuProduct: "NVIDIA-H800",
    gpuCount: "8",
    modelDirs: ["/data/model"],
    disks: [{ path: "/data/model", totalBytes: 5_000, availableBytes: 4_000 }],
    readyCount: 0,
  };
  const healthyCpu = {
    name: "cpu-16",
    ready: true,
    nodeReady: true,
    agentReady: true,
    agentStatus: "Ready",
    modelDirs: ["/data/model"],
    disks: [{ path: "/data/model", totalBytes: 5_000, availableBytes: 4_500 }],
    readyCount: 1,
  };
  const healthyGpuSmall = {
    name: "h800-01",
    ready: true,
    nodeReady: true,
    agentReady: true,
    agentStatus: "Ready",
    gpuProduct: "NVIDIA-H800",
    gpuCount: "8",
    modelDirs: ["/data/model"],
    disks: [{ path: "/data/model", totalBytes: 5_000, availableBytes: 1_000 }],
    readyCount: 2,
  };
  const healthyGpuBig = {
    name: "h800-02",
    ready: true,
    nodeReady: true,
    agentReady: true,
    agentStatus: "Ready",
    gpuProduct: "NVIDIA-H800",
    gpuCount: "8",
    modelDirs: ["/data/model"],
    disks: [{ path: "/data/model", totalBytes: 5_000, availableBytes: 3_000 }],
    readyCount: 0,
  };

  assert.equal(isNodeAgentHealthy(brokenGpu), false);
  assert.equal(hasNodeGPU(healthyCpu), false);
  assert.equal(hasNodeGPU(healthyGpuBig), true);
  assert.match(describeNodeAgentIssue(brokenGpu) ?? "", /ImagePullBackOff/);

  // Only broken GPU + healthy CPU -> chooses healthy CPU, never broken GPU.
  assert.equal(pickPreferredNode([brokenGpu, healthyCpu]), "cpu-16");
  // All unhealthy -> returns empty string.
  assert.equal(pickPreferredNode([brokenGpu]), "");
  // Healthy GPUs beat CPU, larger free disk wins.
  assert.equal(pickPreferredNode([brokenGpu, healthyCpu, healthyGpuSmall, healthyGpuBig]), "h800-02");
});

test("suggestRepoSubdir preserves <org>/<repo> convention for hub models", () => {
  assert.equal(suggestRepoSubdir("Qwen/Qwen3.6-35B-A3B"), "Qwen/Qwen3.6-35B-A3B");
  assert.equal(suggestRepoSubdir("/Qwen/Qwen3.6-35B-A3B/"), "Qwen/Qwen3.6-35B-A3B");
  assert.equal(suggestRepoSubdir("single-model"), "single-model");
  assert.equal(suggestRepoSubdir(""), "");
});

test("resolveModelPathFromConfig follows site-profile pathTemplate, overrides, and modelDirs", () => {
  const dirs = ["/mnt/disk0/models", "/mnt/disk1/models"];

  const orgName = resolveModelPathFromConfig({
    repo: "Qwen/Qwen3.6-35B-A3B",
    modelDirs: dirs,
    pathTemplate: "/mnt/disk0/models/{{org}}/{{name}}",
  });
  assert.equal(orgName.targetDir, "/mnt/disk0/models");
  assert.equal(orgName.targetSubdir, "Qwen/Qwen3.6-35B-A3B");
  assert.equal(orgName.outsideModelDirs, false);
  assert.equal(orgName.usedTemplate, true);

  const nameOnly = resolveModelPathFromConfig({
    repo: "Qwen/Qwen3.6-35B-A3B",
    modelDirs: dirs,
    pathTemplate: "/mnt/disk0/models/{{name}}",
  });
  assert.equal(nameOnly.targetDir, "/mnt/disk0/models");
  assert.equal(nameOnly.targetSubdir, "Qwen3.6-35B-A3B");
  assert.equal(nameOnly.outsideModelDirs, false);

  const byModel = resolveModelPathFromConfig({
    repo: "Qwen/Qwen3-32B",
    modelDirs: dirs,
    pathTemplate: "/mnt/disk1/models/{{model}}",
    catalogRepoModels: { "qwen/qwen3-32b": "qwen3-32b" },
  });
  assert.equal(byModel.targetDir, "/mnt/disk1/models");
  assert.equal(byModel.targetSubdir, "qwen3-32b");

  const overrideHit = resolveModelPathFromConfig({
    repo: "Qwen/Qwen3-32B",
    modelDirs: dirs,
    pathTemplate: "/mnt/disk0/models/{{org}}/{{name}}",
    pathOverrides: { "qwen3-32b": "/mnt/disk1/models/custom/qwen3" },
    catalogRepoModels: { "qwen/qwen3-32b": "qwen3-32b" },
  });
  assert.equal(overrideHit.matchedOverride, true);
  assert.equal(overrideHit.targetDir, "/mnt/disk1/models");
  assert.equal(overrideHit.targetSubdir, "custom/qwen3");

  const outside = resolveModelPathFromConfig({
    repo: "Qwen/Qwen3-32B",
    modelDirs: ["/mnt/disk0/models"],
    pathTemplate: "/mnt/nvme/weights/{{org}}/{{name}}",
  });
  assert.equal(outside.outsideModelDirs, true);
  assert.equal(outside.renderedPath, "/mnt/nvme/weights/Qwen/Qwen3-32B");
  assert.equal(outside.targetDir, "/mnt/disk0/models");
  assert.equal(outside.targetSubdir, "Qwen/Qwen3-32B");
  assert.equal(extractTemplateBaseDir("/mnt/nvme/weights/{{org}}/{{name}}"), "/mnt/nvme/weights");

  const merged = mergeModelPathConfig(
    {
      modelDirs: ["/mnt/disk0/models"],
      labelPrefix: "model.modelsphere.dev",
      stagingDirName: ".staging",
      downloaderEnabled: true,
      defaultCatalogScheme: "ms",
      pathTemplate: "/mnt/disk0/models/{{name}}",
      pathOverrides: { stale: "/mnt/disk0/models/stale" },
    },
    {
      pathTemplate: "/mnt/disk0/models/{{org}}/{{name}}",
      pathSource: "site-profile:swiss-system/swissd-profile",
    },
  );
  assert.equal(merged.pathTemplate, "/mnt/disk0/models/{{org}}/{{name}}");
  assert.deepEqual(merged.pathOverrides, {});
  assert.equal(merged.pathSource, "site-profile:swiss-system/swissd-profile");
});

test("updateTransferSample, formatSpeed, and formatEta compute smoothed speed and remaining time", () => {
  const t0 = 1_000_000;
  const s0 = updateTransferSample(undefined, 100 * 1024 * 1024, t0);
  assert.equal(s0.speedBps, undefined);

  // +50 MiB in 5s => 10 MiB/s
  const s1 = updateTransferSample(s0, 150 * 1024 * 1024, t0 + 5_000);
  assert.equal(Math.round((s1.speedBps ?? 0) / (1024 * 1024)), 10);
  assert.equal(formatSpeed(s1.speedBps), "10.00 MiB/s");
  assert.equal(formatEta(150 * 1024 * 1024, 650 * 1024 * 1024, s1.speedBps), "约 50 秒");
  assert.equal(formatEta(650 * 1024 * 1024, 650 * 1024 * 1024, s1.speedBps), "即将完成");

  // Unchanged bytes within 10s preserves previous speed, after 16s decays to 0
  const sHold = updateTransferSample(s1, 150 * 1024 * 1024, t0 + 10_000);
  assert.equal(sHold.speedBps, s1.speedBps);
  const sDecay = updateTransferSample(sHold, 150 * 1024 * 1024, t0 + 22_000);
  assert.equal(sDecay.speedBps, 0);
});

test("detectTaskTransitions emits events only when active tasks reach succeeded or failed", () => {
  const prev = new Map([
    ["t-downloading", "running"],
    ["t-verifying", "verifying"],
    ["t-already-done", "succeeded"],
    ["t-pending", "pending"],
  ]);
  const next = [
    {
      metadata: { name: "t-downloading" },
      spec: { nodeName: "h800-01", modelKey: "qwen", type: "download", path: "/models/qwen" },
      status: { state: "succeeded" },
    },
    {
      metadata: { name: "t-verifying" },
      spec: { nodeName: "h800-01", modelKey: "llama", type: "download", path: "/models/llama" },
      status: { state: "failed", message: "checksum mismatch" },
    },
    {
      metadata: { name: "t-already-done" },
      spec: { nodeName: "h800-01", modelKey: "old", type: "download", path: "/models/old" },
      status: { state: "succeeded" },
    },
    {
      metadata: { name: "t-pending" },
      spec: { nodeName: "h800-01", modelKey: "cancel-me", type: "download", path: "/models/cancel" },
      status: { state: "cancelled" },
    },
    {
      metadata: { name: "t-brand-new" },
      spec: { nodeName: "h800-01", modelKey: "new", type: "download", path: "/models/new" },
      status: { state: "succeeded" },
    },
  ];
  const events = detectTaskTransitions(prev, next);
  assert.equal(events.length, 2);
  assert.deepEqual(
    events.map((e) => [e.task.metadata.name, e.from, e.to]),
    [
      ["t-downloading", "running", "succeeded"],
      ["t-verifying", "verifying", "failed"],
    ],
  );
});
