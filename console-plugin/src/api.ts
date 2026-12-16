export type ModelState =
  | "pending"
  | "downloading"
  | "ready"
  | "incomplete"
  | "failed"
  | "deleting";

export type SourceProvider = "modelscope" | "huggingface" | "local";

export interface DiskStatus {
  path: string;
  totalBytes: number;
  availableBytes: number;
}

export interface NodeSummary {
  name: string;
  ready: boolean;
  nodeReady?: boolean;
  agentReady?: boolean;
  agentStatus?: string;
  agentMessage?: string;
  gpuProduct?: string;
  gpuCount?: string;
  modelDirs: string[];
  disks?: DiskStatus[];
  readyCount: number;
}

export interface RecipeRef {
  catalog: string;
  model: string;
  displayName?: string;
  variantCount?: number;
}

export interface TaskFileProgress {
  path: string;
  sizeBytes?: number;
  inProgress?: boolean;
}

export interface PodReference {
  namespace: string;
  name: string;
  phase?: string;
  reason?: string;
}

export interface ModelReferenceReport {
  node: string;
  key: string;
  fullPath?: string;
  inUse: boolean;
  serviceReferences: number;
  deploymentPlanned?: boolean;
  prewarmRequested?: boolean;
  pods?: PodReference[];
  podCheckError?: string;
}

export interface AgentLogsResponse {
  node: string;
  namespace?: string;
  pod?: string;
  container?: string;
  agentStatus?: string;
  lines: number;
  truncated?: boolean;
  logs: string;
  error?: string;
}

export interface ModelFileItem {
  file: { state: "unknown" | "absent" | "ready" | "incomplete"; message?: string };
  task?: ModelTask;
  eligible: boolean;
  label?: string;
  matchedRecipe?: RecipeRef;
  serviceReferences?: number;
  inUse?: boolean;
  id: string;
  key: string;
  name: string;
  source: string;
  sourceType: string;
  node: string;
  state: ModelState;
  relPath: string;
  rootDir: string;
  fullPath: string;
  format?: string;
  sizeBytes: number;
  downloadedBytes: number;
  expectedBytes: number;
  fileCount: number;
  message?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ModelTask {
  metadata: { name: string; creationTimestamp?: string };
  spec: { nodeName: string; modelKey: string; type: "download" | "verify" | "delete"; path: string; sourceRef?: string; retryOf?: string; cancelRequested?: boolean };
  status?: {
    state: "pending" | "running" | "verifying" | "succeeded" | "cancelled" | "failed";
    message?: string;
    progress?: number;
    downloadedBytes?: number;
    expectedBytes?: number;
    fileCount?: number;
    currentFile?: string;
    files?: TaskFileProgress[];
    startedAt?: string;
    finishedAt?: string;
  };
}

export interface HubModel {
  id: string;
  name: string;
  source: string;
  description?: string;
  architecture?: string;
  task?: string;
  tags?: string[];
  likes: number;
  downloads: number;
  updatedAt?: string;
  sizeBytes?: number;
  url?: string;
}

export interface HubSearchResponse {
  source: string;
  page: number;
  pageSize: number;
  total: number;
  items: HubModel[];
}

export interface HubReadmeResponse {
  source: string;
  repo: string;
  url: string;
  architecture?: string;
  task?: string;
  tags?: string[];
  sizeBytes?: number;
  readme: string;
}

export interface SiteModelPathConfig {
  pathTemplate?: string;
  pathOverrides?: Record<string, string>;
  pathSource?: string;
}

export type LabelPublishPolicy = "ready" | "on-demand";

export interface StoreConfig extends SiteModelPathConfig {
  modelDirs: string[];
  labelPrefix: string;
  labelPublishPolicy?: LabelPublishPolicy;
  stagingDirName: string;
  downloaderEnabled: boolean;
  defaultCatalogScheme: string;
  catalogRepoModels?: Record<string, string>;
}

export interface ResolvedModelPathPreview {
  targetDir: string;
  targetSubdir: string;
  renderedPath: string;
  matchedOverride: boolean;
  usedTemplate: boolean;
  outsideModelDirs: boolean;
  templateBaseDir: string;
  catalogModelName?: string;
}

export interface CreateModelFileRequest {
  prewarm?: boolean;
  source: SourceProvider;
  repo?: string;
  localPath?: string;
  name?: string;
  revision?: string;
  nodes: string[];
  targetDir?: string;
  targetSubdir?: string;
  sizeBytes?: number;
}

export type Transport = (path: string, init?: RequestInit) => Promise<Response>;

export interface ModelStoreApi {
  listModelTasks: (signal?: AbortSignal) => Promise<ModelTask[]>;
  taskAction: (name: string, action: "retry" | "cancel") => Promise<void>;
  fileAction: (node: string, key: string, action: "verify" | "prewarm" | "release-prewarm") => Promise<void>;
  getConfig: (signal?: AbortSignal) => Promise<StoreConfig>;
  getSiteProfile?: (signal?: AbortSignal) => Promise<SiteModelPathConfig | null>;
  listNodes: (signal?: AbortSignal) => Promise<NodeSummary[]>;
  listModelFiles: (params?: { node?: string; q?: string; state?: string }, signal?: AbortSignal) => Promise<ModelFileItem[]>;
  createModelFile: (req: CreateModelFileRequest) => Promise<void>;
  deleteModelFile: (node: string, key: string, deleteDisk: boolean, force?: boolean) => Promise<void>;
  batchDelete: (items: Array<{ node: string; key: string }>, deleteDisk: boolean, force?: boolean) => Promise<void>;
  getModelReferences: (node: string, key: string, signal?: AbortSignal) => Promise<ModelReferenceReport>;
  getAgentLogs: (node: string, params?: { tailLines?: number; q?: string }, signal?: AbortSignal) => Promise<AgentLogsResponse>;
  retryModelFile: (node: string, key: string) => Promise<void>;
  searchHub: (params: {
    source: "modelscope" | "huggingface";
    q?: string;
    sort?: string;
    quant?: string;
    page?: number;
    pageSize?: number;
  }, signal?: AbortSignal) => Promise<HubSearchResponse>;
  fetchHubReadme: (source: "modelscope" | "huggingface", repo: string, signal?: AbortSignal) => Promise<HubReadmeResponse>;
}

const API_BASE = "/oapis/model-store.modelsphere.dev/v1alpha1/api/v1";
const SWISS_PROFILE_PATH = "/oapis/swiss.modelsphere.dev/v1alpha1/profile";

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `请求失败（HTTP ${res.status}）`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (body.error || body.message) msg = body.error || body.message || msg;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export function createApi(transport: Transport, base = API_BASE): ModelStoreApi {
  const jsonFetch = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const res = await transport(`${base}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });
    return parseJson<T>(res);
  };

  return {
    listModelTasks: async (signal) => {
      const data = await jsonFetch<{ items: ModelTask[] }>("/model-tasks", { signal });
      return data.items;
    },
    taskAction: async (name, action) => {
      await jsonFetch(`/model-tasks/${encodeURIComponent(name)}/${action}`, { method: "POST" });
    },
    fileAction: async (node, key, action) => {
      await jsonFetch(`/model-files/${encodeURIComponent(node)}/${encodeURIComponent(key)}/${action === "release-prewarm" ? "prewarm" : action}`, { method: action === "release-prewarm" ? "DELETE" : "POST" });
    },
    getConfig: (signal) => jsonFetch<StoreConfig>("/config", { signal }),
    getSiteProfile: async (signal) => {
      try {
        const res = await transport(SWISS_PROFILE_PATH, {
          signal,
          headers: { Accept: "application/json" },
        });
        if (!res.ok) return null;
        const body = (await res.json()) as {
          source?: string;
          profile?: {
            model?: {
              pathTemplate?: string;
              overrides?: Record<string, string>;
            };
          };
        };
        const pathTemplate =
          typeof body?.profile?.model?.pathTemplate === "string"
            ? body.profile.model.pathTemplate.trim()
            : "";
        const rawOverrides = body?.profile?.model?.overrides;
        const pathOverrides: Record<string, string> = {};
        if (rawOverrides && typeof rawOverrides === "object") {
          for (const [key, val] of Object.entries(rawOverrides)) {
            const k = key.trim();
            const v = typeof val === "string" ? val.trim() : "";
            if (k && v) pathOverrides[k] = v;
          }
        }
        if (!pathTemplate && Object.keys(pathOverrides).length === 0) {
          return null;
        }
        const source =
          typeof body?.source === "string" && body.source.trim()
            ? `site-profile:${body.source.trim()}`
            : "site-profile";
        return {
          ...(pathTemplate ? { pathTemplate } : {}),
          ...(Object.keys(pathOverrides).length > 0 ? { pathOverrides } : {}),
          pathSource: source,
        };
      } catch {
        return null;
      }
    },
    listNodes: async (signal) => {
      const data = await jsonFetch<{ items: NodeSummary[] }>("/nodes", { signal });
      return data.items ?? [];
    },
    listModelFiles: async (params, signal) => {
      const q = new URLSearchParams();
      if (params?.node) q.set("node", params.node);
      if (params?.q) q.set("q", params.q);
      if (params?.state) q.set("state", params.state);
      const suffix = q.size ? `?${q}` : "";
      const data = await jsonFetch<{ items: ModelFileItem[] }>(`/model-files${suffix}`, { signal });
      return data.items ?? [];
    },
    createModelFile: async (req) => {
      await jsonFetch("/model-files", { method: "POST", body: JSON.stringify(req) });
    },
    deleteModelFile: async (node, key, deleteDisk, force = false) => {
      const q = new URLSearchParams({ deleteDisk: deleteDisk ? "true" : "false" });
      if (force) q.set("force", "true");
      await jsonFetch(
        `/model-files/${encodeURIComponent(node)}/${encodeURIComponent(key)}?${q}`,
        { method: "DELETE" },
      );
    },
    batchDelete: async (items, deleteDisk, force = false) => {
      await jsonFetch("/model-files", {
        method: "DELETE",
        body: JSON.stringify({ items, deleteDisk, ...(force ? { force: true } : {}) }),
      });
    },
    getModelReferences: (node, key, signal) =>
      jsonFetch<ModelReferenceReport>(
        `/model-files/${encodeURIComponent(node)}/${encodeURIComponent(key)}/references`,
        { signal },
      ),
    getAgentLogs: (node, params, signal) => {
      const q = new URLSearchParams();
      if (params?.tailLines) q.set("tailLines", String(params.tailLines));
      if (params?.q) q.set("q", params.q);
      const suffix = q.size ? `?${q}` : "";
      return jsonFetch<AgentLogsResponse>(
        `/nodes/${encodeURIComponent(node)}/agent-logs${suffix}`,
        { signal },
      );
    },
    retryModelFile: async (node, key) => {
      await jsonFetch(`/model-files/${encodeURIComponent(node)}/${encodeURIComponent(key)}/retry`, {
        method: "POST",
      });
    },
    searchHub: (params, signal) => {
      const q = new URLSearchParams({ source: params.source });
      if (params.q) q.set("q", params.q);
      if (params.sort) q.set("sort", params.sort);
      if (params.quant && params.quant !== "all") q.set("quant", params.quant);
      if (params.page) q.set("page", String(params.page));
      if (params.pageSize) q.set("pageSize", String(params.pageSize));
      return jsonFetch<HubSearchResponse>(`/hub/search?${q}`, { signal });
    },
    fetchHubReadme: (source, repo, signal) => {
      const q = new URLSearchParams({ source, repo });
      return jsonFetch<HubReadmeResponse>(`/hub/readme?${q}`, { signal });
    },
  };
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatCompactCount(n?: number): string {
  if (n === undefined || n === null) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(n);
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

export function suggestSubdir(repo: string): string {
  const clean = repo.trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const parts = clean.split("/");
  return parts[parts.length - 1] ?? clean;
}

export function suggestRepoSubdir(repo: string): string {
  const clean = repo.trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const parts = clean.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? "";
}

function cleanPosixPath(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  const absolute = trimmed.startsWith("/");
  const segments: string[] = [];
  for (const part of trimmed.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!absolute) {
        segments.push("..");
      }
      continue;
    }
    segments.push(part);
  }
  const joined = segments.join("/");
  return absolute ? `/${joined}` : joined;
}

export function extractTemplateBaseDir(tmpl?: string): string {
  const trimmed = (tmpl ?? "").trim();
  if (!trimmed) return "";
  const idx = trimmed.indexOf("{{");
  if (idx < 0) {
    const clean = cleanPosixPath(trimmed);
    const slash = clean.lastIndexOf("/");
    return slash > 0 ? clean.slice(0, slash) : clean.startsWith("/") ? "/" : "";
  }
  const prefix = trimmed.slice(0, idx);
  if (!prefix.startsWith("/")) return "";
  if (prefix.endsWith("/")) return cleanPosixPath(prefix);
  const slash = prefix.lastIndexOf("/");
  return slash > 0 ? cleanPosixPath(prefix.slice(0, slash)) : "/";
}

function extractTemplateTail(tmpl: string): string {
  const trimmed = tmpl.trim();
  const base = extractTemplateBaseDir(trimmed);
  if (base && base !== "/") {
    const prefix = `${base.replace(/\/+$/, "")}/`;
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  const idx = trimmed.indexOf("{{");
  if (idx >= 0) {
    return trimmed.slice(idx).replace(/^\/+/, "");
  }
  return suggestSubdir(trimmed);
}

function renderTemplateString(
  tmpl: string,
  vars: { hf: string; org: string; name: string; model: string },
): string | null {
  const out = tmpl
    .replaceAll("{{hf}}", vars.hf)
    .replaceAll("{{org}}", vars.org)
    .replaceAll("{{name}}", vars.name)
    .replaceAll("{{model}}", vars.model);
  if (out.includes("{{") || out.includes("}}")) {
    return null;
  }
  return out;
}

function isSafeRelativeSubdir(subdir: string): boolean {
  const clean = subdir.trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return false;
  const parts = clean.split("/");
  return parts.every((seg) => seg !== "" && seg !== "." && seg !== ".." && !seg.startsWith("."));
}

function matchModelDir(
  fullPath: string,
  modelDirs: string[],
): { root: string; rel: string } | null {
  const cleanFull = cleanPosixPath(fullPath);
  if (!cleanFull.startsWith("/")) return null;
  let best: { root: string; rel: string } | null = null;
  for (const dir of modelDirs) {
    const cleanRoot = cleanPosixPath(dir);
    if (!cleanRoot || !cleanRoot.startsWith("/")) continue;
    const prefix = cleanRoot === "/" ? "/" : `${cleanRoot}/`;
    if (cleanFull.startsWith(prefix)) {
      const rel = cleanFull.slice(prefix.length).replace(/^\/+|\/+$/g, "");
      if (rel && (!best || cleanRoot.length > best.root.length)) {
        best = { root: cleanRoot, rel };
      }
    }
  }
  return best;
}

export function mergeModelPathConfig(
  storeConfig: StoreConfig,
  siteProfile?: SiteModelPathConfig | null,
): StoreConfig {
  const hasLiveProfile =
    Boolean(siteProfile?.pathTemplate?.trim()) ||
    Boolean(siteProfile?.pathOverrides && Object.keys(siteProfile.pathOverrides).length > 0);
  if (!hasLiveProfile || !siteProfile) {
    return storeConfig;
  }
  return {
    ...storeConfig,
    pathTemplate: siteProfile.pathTemplate?.trim() || storeConfig.pathTemplate,
    pathOverrides: siteProfile.pathOverrides ?? {},
    pathSource: siteProfile.pathSource || storeConfig.pathSource,
  };
}

export function resolveModelPathFromConfig(params: {
  repo: string;
  modelDirs: string[];
  pathTemplate?: string;
  pathOverrides?: Record<string, string>;
  catalogRepoModels?: Record<string, string>;
  catalogModelName?: string;
}): ResolvedModelPathPreview {
  const cleanRepo = params.repo
    .trim()
    .replace(/^(ms|hf):\/\//i, "")
    .replace(/^\/+|\/+$/g, "");
  const fallbackRoot = params.modelDirs[0] ? cleanPosixPath(params.modelDirs[0]) : "";
  const templateBaseDir = extractTemplateBaseDir(params.pathTemplate);
  if (!cleanRepo) {
    return {
      targetDir: fallbackRoot,
      targetSubdir: "",
      renderedPath: "",
      matchedOverride: false,
      usedTemplate: Boolean(params.pathTemplate?.trim()),
      outsideModelDirs: false,
      templateBaseDir,
    };
  }

  const slashIdx = cleanRepo.indexOf("/");
  const org = slashIdx >= 0 ? cleanRepo.slice(0, slashIdx) : "";
  const name = slashIdx >= 0 ? cleanRepo.slice(slashIdx + 1).replace(/^\/+|\/+$/g, "") : cleanRepo;
  const catalogModelName =
    params.catalogModelName?.trim() ||
    params.catalogRepoModels?.[cleanRepo.toLowerCase()] ||
    undefined;
  const modelVar = catalogModelName || name;

  const overrides = params.pathOverrides ?? {};
  const overrideRaw =
    (catalogModelName && overrides[catalogModelName]?.trim()) ||
    overrides[cleanRepo]?.trim() ||
    "";

  let renderedPath = "";
  let matchedOverride = false;
  let usedTemplate = false;

  if (overrideRaw) {
    renderedPath = cleanPosixPath(overrideRaw);
    matchedOverride = true;
  } else if (params.pathTemplate?.trim()) {
    const rendered = renderTemplateString(params.pathTemplate.trim(), {
      hf: cleanRepo,
      org,
      name,
      model: modelVar,
    });
    if (rendered) {
      renderedPath = cleanPosixPath(rendered);
      usedTemplate = true;
    }
  }

  if (!renderedPath) {
    const fallbackSubdir = suggestRepoSubdir(cleanRepo);
    return {
      targetDir: fallbackRoot,
      targetSubdir: fallbackSubdir,
      renderedPath: fallbackRoot && fallbackSubdir ? `${fallbackRoot}/${fallbackSubdir}` : fallbackSubdir,
      matchedOverride: false,
      usedTemplate: false,
      outsideModelDirs: false,
      templateBaseDir,
      catalogModelName,
    };
  }

  const matched = matchModelDir(renderedPath, params.modelDirs);
  if (matched && isSafeRelativeSubdir(matched.rel)) {
    return {
      targetDir: matched.root,
      targetSubdir: matched.rel,
      renderedPath,
      matchedOverride,
      usedTemplate,
      outsideModelDirs: false,
      templateBaseDir,
      catalogModelName,
    };
  }

  let fallbackSubdir = suggestRepoSubdir(cleanRepo);
  if (!matchedOverride && params.pathTemplate?.trim()) {
    const tailRendered = renderTemplateString(extractTemplateTail(params.pathTemplate.trim()), {
      hf: cleanRepo,
      org,
      name,
      model: modelVar,
    });
    const cleanedTail = tailRendered ? cleanPosixPath(tailRendered).replace(/^\/+|\/+$/g, "") : "";
    if (cleanedTail && isSafeRelativeSubdir(cleanedTail)) {
      fallbackSubdir = cleanedTail;
    }
  } else {
    const base = suggestSubdir(renderedPath);
    if (base && isSafeRelativeSubdir(base)) {
      fallbackSubdir = base;
    }
  }

  return {
    targetDir: fallbackRoot,
    targetSubdir: fallbackSubdir,
    renderedPath,
    matchedOverride,
    usedTemplate,
    outsideModelDirs: true,
    templateBaseDir,
    catalogModelName,
  };
}

export function hasNodeGPU(node?: NodeSummary): boolean {
  if (!node) return false;
  if (node.gpuProduct && node.gpuProduct.trim() !== "") return true;
  const count = Number(node.gpuCount);
  return Number.isFinite(count) && count > 0;
}

export function isNodeAgentHealthy(node?: NodeSummary): boolean {
  if (!node) return false;
  if (node.ready === false || node.nodeReady === false) return false;
  if (node.agentReady === false) return false;
  return true;
}

export function describeNodeAgentIssue(node?: NodeSummary): string | null {
  if (!node) return null;
  if (node.nodeReady === false || node.ready === false) {
    return "Kubernetes 节点未就绪";
  }
  if (node.agentReady === false) {
    const reason =
      node.agentStatus === "Missing"
        ? "未调度 model-store 下载代理 Pod"
        : node.agentStatus || "NotReady";
    return node.agentMessage
      ? `下载代理未就绪：${reason}（${node.agentMessage}）`
      : `下载代理未就绪：${reason}`;
  }
  return null;
}

function maxAvailableDiskBytes(node: NodeSummary): number {
  if (!node.disks?.length) return 0;
  return node.disks.reduce((best, disk) => Math.max(best, disk.availableBytes || 0), 0);
}

export function pickPreferredNode(nodes: NodeSummary[]): string {
  const healthy = nodes.filter(isNodeAgentHealthy);
  if (!healthy.length) return "";
  const sorted = [...healthy].sort((a, b) => {
    const gpuDiff = Number(hasNodeGPU(b)) - Number(hasNodeGPU(a));
    if (gpuDiff !== 0) return gpuDiff;
    const diskDiff = maxAvailableDiskBytes(b) - maxAvailableDiskBytes(a);
    if (diskDiff !== 0) return diskDiff;
    return a.name.localeCompare(b.name);
  });
  return sorted[0]?.name ?? "";
}

export interface TransferSample {
  bytes: number;
  atMs: number;
  speedBps?: number;
}

export function updateTransferSample(
  prev: TransferSample | undefined,
  bytes: number,
  atMs: number,
): TransferSample {
  if (!prev || bytes < prev.bytes || atMs <= prev.atMs) {
    return { bytes, atMs };
  }
  const deltaBytes = bytes - prev.bytes;
  const deltaSec = (atMs - prev.atMs) / 1000;
  if (deltaBytes === 0) {
    return { bytes, atMs: prev.atMs, speedBps: deltaSec > 15 ? 0 : prev.speedBps };
  }
  const instant = deltaBytes / deltaSec;
  const speedBps =
    prev.speedBps && prev.speedBps > 0 ? prev.speedBps * 0.4 + instant * 0.6 : instant;
  return { bytes, atMs, speedBps };
}

export function formatSpeed(bps?: number): string {
  if (!bps || bps <= 0) return "—";
  return `${formatBytes(bps)}/s`;
}

export function formatEta(
  downloadedBytes: number,
  expectedBytes: number,
  speedBps?: number,
): string {
  if (!speedBps || speedBps <= 0 || expectedBytes <= 0) return "—";
  const remaining = expectedBytes - downloadedBytes;
  if (remaining <= 0) return "即将完成";
  const sec = Math.ceil(remaining / speedBps);
  if (sec < 60) return `约 ${sec} 秒`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `约 ${min} 分 ${remSec} 秒` : `约 ${min} 分钟`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `约 ${hours} 小时 ${remMin} 分` : `约 ${hours} 小时`;
}

export function previewLabelKey(relPath: string): string {
  const clean = relPath.trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return "<key>";
  const valid = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/.test(clean);
  if (!clean.includes("/") && clean.length <= 63 && valid) return clean;
  const sanitized = clean.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 54);
  return `${sanitized || "m"}-<hash>`;
}

export interface TaskTransitionEvent {
  task: ModelTask;
  from: string;
  to: "succeeded" | "failed";
}

const ACTIVE_TASK_STATES = new Set(["pending", "running", "verifying"]);

/**
 * Detect tasks that transitioned from an active state to succeeded or failed
 * between polls, so the UI can emit completion/failure toast notifications
 * without firing on initial page load.
 */
export function detectTaskTransitions(
  prevStates: Map<string, string>,
  nextTasks: ModelTask[],
): TaskTransitionEvent[] {
  const events: TaskTransitionEvent[] = [];
  for (const task of nextTasks) {
    const prev = prevStates.get(task.metadata.name);
    const cur = task.status?.state ?? "pending";
    if (prev && ACTIVE_TASK_STATES.has(prev) && (cur === "succeeded" || cur === "failed")) {
      events.push({ task, from: prev, to: cur });
    }
  }
  return events;
}

export type TaskStatusBucket = "all" | "active" | "succeeded" | "failed" | "cancelled";
export type TaskTypeFilter = "all" | ModelTask["spec"]["type"];

export interface TaskSummaryCounts {
  all: number;
  active: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface ModelUsagePresentation {
  /** Compact label for the table cell. */
  shortLabel: string;
  /** Descriptive label for the detail drawer summary. */
  detailLabel: string;
  /** Tooltip explaining workload usage and pod details. */
  tooltip: string;
  /** Active workload / pod count currently using this model. */
  workloadCount: number;
  /** Active pods detected via live reference inspection, if available. */
  pods: PodReference[];
  /** Visual emphasis tone. */
  tone: "in-use" | "planned" | "idle-ready" | "muted";
}

export function describeModelUsage(
  item: Pick<ModelFileItem, "file" | "inUse" | "serviceReferences" | "task">,
  refReport?: ModelReferenceReport,
): ModelUsagePresentation {
  const pods = refReport?.pods ?? [];
  const workloadCount = Math.max(
    pods.length,
    refReport?.serviceReferences ?? 0,
    item.serviceReferences ?? 0,
  );
  const deploymentPlanned = Boolean(refReport?.deploymentPlanned);
  const inUse = Boolean(refReport?.inUse || item.inUse || workloadCount > 0);

  if (item.task?.spec.type === "delete" && isTaskActive(item.task)) {
    return {
      shortLabel: "正在删除",
      detailLabel: "正在删除",
      tooltip: "模型文件正在删除，暂停新负载调度。",
      workloadCount,
      pods,
      tone: "muted",
    };
  }

  if (workloadCount > 0) {
    const podPreview = pods
      .slice(0, 3)
      .map((p) => `${p.namespace}/${p.name}`)
      .join("、");
    const more = pods.length > 3 ? ` 等 ${pods.length} 个负载` : "";
    return {
      shortLabel: `${workloadCount} 个负载使用中`,
      detailLabel: `${workloadCount} 个负载使用中`,
      tooltip: podPreview
        ? `当前有 ${workloadCount} 个负载正在使用该模型：${podPreview}${more}`
        : `当前有 ${workloadCount} 个推理负载正在使用该模型。`,
      workloadCount,
      pods,
      tone: "in-use",
    };
  }

  if (inUse || deploymentPlanned) {
    return {
      shortLabel: "负载部署中",
      detailLabel: "已有部署计划，等待负载启动",
      tooltip: "该模型已关联部署计划，推理负载即将启动使用。",
      workloadCount: 0,
      pods,
      tone: "planned",
    };
  }

  if (item.file.state === "ready") {
    return {
      shortLabel: "模型已就绪，等待调度",
      detailLabel: "模型已就绪，等待调度（0 个负载）",
      tooltip: "模型文件已完整就绪，当前暂无负载使用。",
      workloadCount: 0,
      pods,
      tone: "idle-ready",
    };
  }

  return {
    shortLabel: "待文件就绪",
    detailLabel: "待文件就绪",
    tooltip: "模型文件尚未完整就绪，完成后可供推理负载调度使用。",
    workloadCount: 0,
    pods,
    tone: "muted",
  };
}

export function isTaskActive(task?: ModelTask): boolean {
  return !!task && (!task.status || ACTIVE_TASK_STATES.has(task.status.state));
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return "< 1 秒";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec} 秒`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min} 分 ${sec} 秒` : `${min} 分钟`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hours} 小时 ${remMin} 分` : `${hours} 小时`;
}

export function formatTaskDuration(task: ModelTask, nowMs = Date.now()): string {
  const startRaw = task.status?.startedAt || task.metadata.creationTimestamp;
  if (!startRaw) return "";
  const startMs = Date.parse(startRaw);
  if (Number.isNaN(startMs)) return "";
  const finishedRaw = task.status?.finishedAt;
  if (finishedRaw) {
    const endMs = Date.parse(finishedRaw);
    if (!Number.isNaN(endMs) && endMs >= startMs) {
      return formatDurationMs(endMs - startMs);
    }
  }
  if (isTaskActive(task) && nowMs >= startMs) {
    return formatDurationMs(nowMs - startMs);
  }
  return "";
}

export function resolveTaskDisplayName(task: ModelTask, matchedItem?: ModelFileItem): string {
  if (matchedItem?.name) return matchedItem.name;
  const cleanPath = task.spec.path.trim().replace(/\/+$/, "");
  if (cleanPath) {
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length >= 2 && !["models", "model", "weights", "data", "mnt"].includes(parts[parts.length - 2].toLowerCase())) {
      return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    }
    if (parts.length >= 1) return parts[parts.length - 1];
  }
  return task.spec.modelKey;
}

export function summarizeTasks(tasks: ModelTask[]): TaskSummaryCounts {
  const counts: TaskSummaryCounts = { all: tasks.length, active: 0, succeeded: 0, failed: 0, cancelled: 0 };
  for (const task of tasks) {
    const st = task.status?.state ?? "pending";
    if (ACTIVE_TASK_STATES.has(st)) counts.active += 1;
    else if (st === "succeeded") counts.succeeded += 1;
    else if (st === "failed") counts.failed += 1;
    else if (st === "cancelled") counts.cancelled += 1;
  }
  return counts;
}

export function filterAndSortTasks(
  tasks: ModelTask[],
  opts: {
    status?: TaskStatusBucket;
    type?: TaskTypeFilter;
    node?: string;
    query?: string;
    itemById?: Map<string, ModelFileItem>;
  } = {},
): ModelTask[] {
  const status = opts.status ?? "all";
  const type = opts.type ?? "all";
  const node = opts.node ?? "all";
  const needle = (opts.query ?? "").trim().toLowerCase();

  return tasks
    .filter((task) => {
      const st = task.status?.state ?? "pending";
      if (status === "active" && !ACTIVE_TASK_STATES.has(st)) return false;
      if (status === "succeeded" && st !== "succeeded") return false;
      if (status === "failed" && st !== "failed") return false;
      if (status === "cancelled" && st !== "cancelled") return false;
      if (type !== "all" && task.spec.type !== type) return false;
      if (node !== "all" && task.spec.nodeName !== node) return false;
      if (!needle) return true;
      const itemId = `${task.spec.nodeName}/${task.spec.modelKey}`;
      const matched = opts.itemById?.get(itemId);
      const hay = [
        task.metadata.name,
        task.spec.nodeName,
        task.spec.modelKey,
        task.spec.path,
        task.spec.sourceRef ?? "",
        task.status?.message ?? "",
        matched?.name ?? "",
        matched?.source ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    })
    .sort((a, b) => {
      const activeDiff = Number(isTaskActive(b)) - Number(isTaskActive(a));
      if (activeDiff !== 0) return activeDiff;
      const timeDiff = (b.metadata.creationTimestamp ?? "").localeCompare(
        a.metadata.creationTimestamp ?? "",
      );
      if (timeDiff !== 0) return timeDiff;
      return b.metadata.name.localeCompare(a.metadata.name);
    });
}
