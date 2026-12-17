import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  FolderKanban,
  MoreVertical,
  Plus,
  Rocket,
  Search,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  PageBanner,
  ResourceTable,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusIndicator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useCopy,
  type ResourceColumn,
  type StatusVariant,
} from "@modelsphere/ui";
import {
  describeModelUsage,
  describeNodeAgentIssue,
  detectTaskTransitions,
  formatBytes,
  formatDateTime,
  formatSpeed,
  hasNodeGPU,
  isNodeAgentHealthy,
  isTaskActive,
  mergeModelPathConfig,
  updateTransferSample,
  type ModelFileItem,
  type ModelReferenceReport,
  type ModelStoreApi,
  type ModelTask,
  type NodeSummary,
  type SiteModelPathConfig,
  type SourceProvider,
  type StoreConfig,
  type TransferSample,
} from "./api";
import { AddModelFileModal, type CreatedModelSummary } from "./AddModelFileModal";

interface ModelFileListProps {
  api: ModelStoreApi;
  canCreate: boolean;
  canDelete: boolean;
  onDeployModel?: (item: ModelFileItem, labelPrefix: string) => void;
}

const DEFAULT_CONFIG: StoreConfig = {
  modelDirs: ["/data/model"],
  labelPrefix: "model.modelsphere.dev",
  labelPublishPolicy: "ready",
  stagingDirName: ".staging",
  downloaderEnabled: true,
  defaultCatalogScheme: "ms",
};

const TASK_TYPE_LABELS: Record<ModelTask["spec"]["type"], string> = {
  download: "下载",
  verify: "核验",
  delete: "删除",
};

function stateMeta(item: ModelFileItem): { label: string; variant: StatusVariant } {
  switch (item.file.state) {
    case "ready":
      return { label: "Ready", variant: "success" };
    case "incomplete":
      return { label: "Incomplete", variant: "warning" };
    default:
      return { label: item.file.state === "absent" ? "无文件" : "待核验", variant: "neutral" };
  }
}

function activeTaskStatusMeta(task: ModelTask): { label: string; variant: StatusVariant } {
  const st = task.status?.state ?? "pending";
  if (task.spec.type === "delete") return { label: "删除中", variant: "warning" };
  if (task.spec.type === "verify" || st === "verifying") return { label: "核验中", variant: "info" };
  if (st === "running") return { label: "下载中", variant: "info" };
  return { label: "等待执行", variant: "default" };
}

function extractHubRepo(row: ModelFileItem): string {
  const raw = row.source.trim();
  const stripped = raw
    .replace(/^(ModelScope|Hugging Face)\//i, "")
    .replace(/^(ms|hf):\/\//i, "")
    .replace(/^\/+|\/+$/g, "");
  return stripped;
}

function findLatestDownloadTask(row: ModelFileItem, tasks: ModelTask[]): ModelTask | undefined {
  if (row.task?.spec.type === "download") return row.task;
  return [...tasks]
    .filter(
      (task) =>
        task.spec.nodeName === row.node &&
        task.spec.modelKey === row.key &&
        task.spec.type === "download",
    )
    .sort((a, b) =>
      (b.metadata.creationTimestamp ?? "").localeCompare(a.metadata.creationTimestamp ?? ""),
    )[0];
}

function isRemoteDownloadableRow(
  row: ModelFileItem,
  tasks: ModelTask[],
  downloaderEnabled: boolean,
): boolean {
  if (!downloaderEnabled) return false;
  if (findLatestDownloadTask(row, tasks)) return true;
  return (
    (row.sourceType === "modelscope" || row.sourceType === "huggingface") &&
    extractHubRepo(row) !== ""
  );
}

function stateSortRank(item: ModelFileItem): number {
  if (isTaskActive(item.task)) return 0;
  if (item.task?.status?.state === "failed" && item.file.state !== "ready") return 1;
  return 2 + ["unknown", "incomplete", "absent", "ready"].indexOf(item.file.state);
}

interface ToastNotice {
  id: number;
  tone: "success" | "error" | "info";
  title: string;
  description?: string;
}

export function ModelFileList({ api, canCreate, canDelete, onDeployModel }: ModelFileListProps) {
  const [storeConfig, setStoreConfig] = useState<StoreConfig>(DEFAULT_CONFIG);
  const [siteProfile, setSiteProfile] = useState<SiteModelPathConfig | null>(null);
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [items, setItems] = useState<ModelFileItem[]>([]);
  const [tasks, setTasks] = useState<ModelTask[]>([]);
  const [refsById, setRefsById] = useState<Record<string, ModelReferenceReport>>({});
  const [refSyncTick, setRefSyncTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const transferSamplesRef = useRef<Map<string, TransferSample>>(new Map());
  const [transferSpeeds, setTransferSpeeds] = useState<Record<string, number>>({});
  const prevTaskStatesRef = useRef<Map<string, string> | null>(null);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  // Filters & table state
  const [search, setSearch] = useState("");
  const [nodeFilter, setNodeFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState<{ key: string; order: "asc" | "desc" } | null>(null);
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});

  // Modals
  const [addModal, setAddModal] = useState<{ open: boolean; source: SourceProvider }>({
    open: false,
    source: "modelscope",
  });
  const [deleteDialog, setDeleteDialog] = useState<{
    targets: ModelFileItem[];
    deleteDisk: boolean;
    force: boolean;
    checkingRefs: boolean;
    refsById: Record<string, ModelReferenceReport>;
  } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteCheckSeqRef = useRef(0);

  const { copy } = useCopy();

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((cur) => cur.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((notice: Omit<ToastNotice, "id">) => {
    const id = ++toastSeqRef.current;
    setToasts((cur) => [...cur.slice(-3), { ...notice, id }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((cur) => cur.filter((t) => t.id !== id));
    }, 6500);
    toastTimersRef.current.set(id, timer);
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setError("");
      try {
        const [nodeList, fileList, taskList] = await Promise.all([
          api.listNodes(signal),
          api.listModelFiles(undefined, signal),
          api.listModelTasks(signal),
        ]);
        if (signal?.aborted) return;
        if (prevTaskStatesRef.current) {
          const transitions = detectTaskTransitions(prevTaskStatesRef.current, taskList);
          for (const ev of transitions) {
            const typeLabel = TASK_TYPE_LABELS[ev.task.spec.type] ?? "任务";
            const itemId = `${ev.task.spec.nodeName}/${ev.task.spec.modelKey}`;
            const matched = fileList.find((f) => f.id === itemId);
            const displayName = matched?.name || ev.task.spec.modelKey;
            if (ev.to === "succeeded") {
              pushToast({
                tone: "success",
                title: `${typeLabel}已完成：${displayName}`,
                description: `节点 ${ev.task.spec.nodeName}`,
              });
            } else {
              pushToast({
                tone: "error",
                title: `${typeLabel}失败：${displayName}`,
                description: ev.task.status?.message || `节点 ${ev.task.spec.nodeName} 执行失败`,
              });
            }
          }
        }
        prevTaskStatesRef.current = new Map(
          taskList.map((t) => [t.metadata.name, t.status?.state ?? "pending"]),
        );
        setNodes(nodeList);
        setItems(fileList);
        setTasks(taskList);
        const now = Date.now();
        const nextSamples = new Map<string, TransferSample>();
        const nextSpeeds: Record<string, number> = {};
        for (const item of fileList) {
          if (!isTaskActive(item.task)) continue;
          const downloaded = item.task?.status?.downloadedBytes ?? item.downloadedBytes ?? 0;
          const sampleKey = item.task?.metadata.name || item.id;
          const sample = updateTransferSample(transferSamplesRef.current.get(sampleKey), downloaded, now);
          nextSamples.set(sampleKey, sample);
          if (sample.speedBps && sample.speedBps > 0) {
            nextSpeeds[item.id] = sample.speedBps;
          }
        }
        transferSamplesRef.current = nextSamples;
        setTransferSpeeds(nextSpeeds);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(err instanceof Error ? err.message : "加载模型文件列表失败");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [api, pushToast],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    void api
      .getConfig(ctrl.signal)
      .then((cfg) => {
        if (!ctrl.signal.aborted) setStoreConfig(cfg);
      })
      .catch(() => {
        // fall back to DEFAULT_CONFIG
      });
    if (api.getSiteProfile) {
      void api
        .getSiteProfile(ctrl.signal)
        .then((profile) => {
          if (!ctrl.signal.aborted && profile) setSiteProfile(profile);
        })
        .catch(() => {
          // optional when swiss site-profile endpoint is unavailable
        });
    }
    return () => ctrl.abort();
  }, [api]);

  useEffect(() => {
    if (!addModal.open || !api.getSiteProfile) return;
    const ctrl = new AbortController();
    void api
      .getSiteProfile(ctrl.signal)
      .then((profile) => {
        if (!ctrl.signal.aborted && profile) setSiteProfile(profile);
      })
      .catch(() => {
        // keep last known site profile
      });
    return () => ctrl.abort();
  }, [addModal.open, api]);

  const effectiveStoreConfig = useMemo(
    () => mergeModelPathConfig(storeConfig, siteProfile),
    [storeConfig, siteProfile],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((node) => [node.name, node])), [nodes]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    void loadAll(ctrl.signal);
    return () => ctrl.abort();
  }, [loadAll]);

  const hasActiveJobs = useMemo(() => tasks.some(isTaskActive), [tasks]);
  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = setInterval(() => {
      void loadAll();
    }, 5000);
    return () => clearInterval(timer);
  }, [hasActiveJobs, loadAll]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = items.filter((it) => {
      if (nodeFilter !== "all" && it.node !== nodeFilter) return false;
      if (!needle) return true;
      return [it.source, it.node, it.relPath, it.fullPath, it.key, it.name].some((s) =>
        s.toLowerCase().includes(needle),
      );
    });
    if (!sort) {
      return [...list].sort((a, b) => {
        const rankDiff = stateSortRank(a) - stateSortRank(b);
        if (rankDiff !== 0) return rankDiff;
        const ua = a.updatedAt ?? "";
        const ub = b.updatedAt ?? "";
        if (ua !== ub) return ub.localeCompare(ua);
        return a.id.localeCompare(b.id);
      });
    }
    return list;
  }, [items, search, nodeFilter, sort]);

  const safePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visiblePageItems = useMemo(
    () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filtered, safePage, pageSize],
  );
  const visiblePageKey = useMemo(
    () => visiblePageItems.map((it) => it.id).join("\n"),
    [visiblePageItems],
  );

  useEffect(() => {
    if (visiblePageItems.length === 0) return;
    const ctrl = new AbortController();
    void Promise.all(
      visiblePageItems.map(async (it) => {
        try {
          const report = await api.getModelReferences(it.node, it.key, ctrl.signal);
          return [it.id, report] as const;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (ctrl.signal.aborted) return;
      const updates: Record<string, ModelReferenceReport> = {};
      let count = 0;
      for (const entry of results) {
        if (entry) {
          updates[entry[0]] = entry[1];
          count += 1;
        }
      }
      if (count > 0) {
        setRefsById((cur) => ({ ...cur, ...updates }));
      }
    });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, visiblePageKey, refSyncTick]);

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((it) => selectedIds.has(it.id));

  const toggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(filtered.map((it) => it.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const toggleSelectRow = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => items.filter((it) => selectedIds.has(it.id)),
    [items, selectedIds],
  );

  const openDeleteFor = (targets: ModelFileItem[]) => {
    const seq = ++deleteCheckSeqRef.current;
    const hasExternal = targets.some((t) => t.sourceType === "local-registered");
    setDeleteError(null);
    setDeleteDialog({
      targets,
      deleteDisk: !hasExternal,
      force: false,
      checkingRefs: true,
      refsById: {},
    });
    void Promise.all(
      targets.map(async (t) => {
        try {
          const report = await api.getModelReferences(t.node, t.key);
          return [t.id, report] as const;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (deleteCheckSeqRef.current !== seq) return;
      const nextRefs: Record<string, ModelReferenceReport> = {};
      for (const entry of results) {
        if (entry) nextRefs[entry[0]] = entry[1];
      }
      setDeleteDialog((cur) => (cur ? { ...cur, checkingRefs: false, refsById: nextRefs } : null));
    });
  };

  const referencedDeleteTargets = useMemo(() => {
    if (!deleteDialog) return [];
    return deleteDialog.targets.filter(
      (t) => deleteDialog.refsById[t.id]?.inUse || t.inUse,
    );
  }, [deleteDialog]);

  const requiresForceDelete =
    !!deleteDialog &&
    deleteDialog.deleteDisk &&
    !deleteDialog.targets.some((t) => t.sourceType === "local-registered") &&
    referencedDeleteTargets.length > 0;

  const confirmDelete = async () => {
    if (!deleteDialog) return;
    if (requiresForceDelete && !deleteDialog.force) {
      const msg = "所选模型权重正被运行中的服务引用，请先停止相关服务，或勾选「强制删除」后再确认。";
      setDeleteError(msg);
      throw new Error(msg);
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const payload = deleteDialog.targets.map((t) => ({ node: t.node, key: t.key }));
      if (payload.length === 1) {
        await api.deleteModelFile(
          payload[0].node,
          payload[0].key,
          deleteDialog.deleteDisk,
          deleteDialog.force,
        );
      } else {
        await api.batchDelete(payload, deleteDialog.deleteDisk, deleteDialog.force);
      }
      const count = payload.length;
      const removedDisk = deleteDialog.deleteDisk;
      setSelectedIds(new Set());
      setDeleteDialog(null);
      pushToast({
        tone: "success",
        title: removedDisk
          ? `已提交 ${count} 项模型文件删除任务`
          : `已注销 ${count} 项模型文件记录`,
        description: removedDisk
          ? "节点代理正在后台清理权重目录，完成后将自动更新列表"
          : "已移除节点标签与登记记录",
      });
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "删除失败";
      setDeleteError(msg);
      throw err;
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleRedownload = async (item: ModelFileItem) => {
    try {
      const prior = findLatestDownloadTask(item, tasks);
      if (prior && !isTaskActive(prior)) {
        await api.taskAction(prior.metadata.name, "retry");
      } else if (item.sourceType === "modelscope" || item.sourceType === "huggingface") {
        const repo = extractHubRepo(item);
        if (!repo) return;
        await api.createModelFile({
          source: item.sourceType,
          repo,
          nodes: [item.node],
          targetDir: item.rootDir || undefined,
          targetSubdir: item.relPath || undefined,
          sizeBytes: item.expectedBytes || item.sizeBytes || undefined,
        });
      } else {
        return;
      }
      pushToast({
        tone: "info",
        title: `已提交重新下载：${item.name}`,
        description: `节点 ${item.node}`,
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "重新下载失败");
    }
  };

  const handleVerify = async (item: ModelFileItem) => {
    try {
      await api.fileAction(item.node, item.key, "verify");
      pushToast({
        tone: "info",
        title: `已提交重新核验：${item.name}`,
        description: `节点 ${item.node}`,
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "重新核验失败");
    }
  };

  const columns: ResourceColumn<ModelFileItem>[] = [
    {
      key: "select",
      title: (
        <Checkbox
          aria-label="全选"
          checked={allVisibleSelected}
          onCheckedChange={(v) => toggleSelectAll(v === true)}
        />
      ),
      visibilityLabel: "选择",
      width: 40,
      hideable: false,
      render: (row) => (
        <Checkbox
          aria-label={`选择 ${row.name}`}
          checked={selectedIds.has(row.id)}
          onCheckedChange={(v) => toggleSelectRow(row.id, v === true)}
        />
      ),
    },
    {
      key: "source",
      title: "来源",
      sortable: true,
      width: 220,
      render: (row) => (
        <div className="mstore:min-w-0 mstore:space-y-1">
          <Tooltip>
            <TooltipTrigger render={<div className="mstore:truncate mstore:font-medium" />}>
              {row.source}
            </TooltipTrigger>
            <TooltipContent>{row.source}</TooltipContent>
          </Tooltip>
          {row.matchedRecipe && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge variant="secondary" className="mstore:max-w-full mstore:text-xs" />
                }
              >
                <span className="mstore:truncate">
                  模型库: {row.matchedRecipe.displayName || row.matchedRecipe.model}
                  {row.matchedRecipe.variantCount ? ` · ${row.matchedRecipe.variantCount} 个配方` : ""}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                已关联模型库（{row.matchedRecipe.catalog}）中的模型{" "}
                {row.matchedRecipe.displayName || row.matchedRecipe.model}
                {row.matchedRecipe.variantCount
                  ? `（共 ${row.matchedRecipe.variantCount} 个部署配方）`
                  : ""}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      ),
    },
    {
      key: "node",
      title: "节点",
      sortable: true,
      width: 150,
      render: (row) => {
        const nodeInfo = nodeMap.get(row.node);
        const issue = nodeInfo && !isNodeAgentHealthy(nodeInfo) ? describeNodeAgentIssue(nodeInfo) : null;
        return (
          <div className="mstore:min-w-0 mstore:space-y-1">
            <div className="mstore:truncate mstore:font-mono mstore:text-xs" title={row.node}>
              {row.node}
            </div>
            {(issue || (nodeInfo && !hasNodeGPU(nodeInfo))) && (
              <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-1">
                {nodeInfo && !hasNodeGPU(nodeInfo) && (
                  <Badge variant="outline" className="mstore:text-[11px] mstore:text-muted-foreground">
                    无 GPU
                  </Badge>
                )}
                {issue && (
                  <Tooltip>
                    <TooltipTrigger render={<Badge variant="destructive" className="mstore:cursor-help mstore:text-[11px]" />}>
                      代理异常
                    </TooltipTrigger>
                    <TooltipContent>{issue}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: "state",
      title: "状态",
      width: 170,
      render: (row) => {
        const usage = describeModelUsage(row, refsById[row.id]);
        if (row.task && isTaskActive(row.task)) {
          const activeMeta = activeTaskStatusMeta(row.task);
          const progress = row.task.status?.progress;
          const speedBps = transferSpeeds[row.id];
          return (
            <div className="mstore:min-w-0 mstore:space-y-1">
              <div className="mstore:flex mstore:items-center mstore:gap-2">
                <StatusIndicator variant={activeMeta.variant} animated label={activeMeta.label} />
                {progress !== undefined && (
                  <span className="mstore:font-mono mstore:text-xs mstore:tabular-nums mstore:text-muted-foreground">
                    {progress.toFixed(1)}%
                  </span>
                )}
              </div>
              <div className="mstore:h-1.5 mstore:w-28 mstore:overflow-hidden mstore:rounded-full mstore:bg-muted">
                <div
                  className={
                    progress === undefined
                      ? "mstore-progress-indeterminate mstore:h-full mstore:bg-primary"
                      : "mstore:h-full mstore:bg-primary"
                  }
                  style={progress === undefined ? undefined : { width: `${Math.max(0, Math.min(100, progress))}%` }}
                />
              </div>
              {speedBps ? (
                <div className="mstore:font-mono mstore:text-[11px] mstore:tabular-nums mstore:text-muted-foreground">
                  {formatSpeed(speedBps)}
                </div>
              ) : null}
            </div>
          );
        }

        if (row.task?.status?.state === "failed" && row.file.state !== "ready") {
          return (
            <Tooltip>
              <TooltipTrigger render={<div className="mstore:w-fit mstore:cursor-help" />}>
                <StatusIndicator variant="error" label="失败" />
              </TooltipTrigger>
              <TooltipContent className="mstore:max-w-xs">
                {row.task.status.message || "任务执行失败"}
              </TooltipContent>
            </Tooltip>
          );
        }

        const meta = stateMeta(row);
        return (
          <div className="mstore:min-w-0 mstore:space-y-1">
            {row.file.message ? (
              <Tooltip>
                <TooltipTrigger render={<div className="mstore:w-fit mstore:cursor-help" />}>
                  <StatusIndicator variant={meta.variant} label={meta.label} />
                </TooltipTrigger>
                <TooltipContent className="mstore:max-w-xs">{row.file.message}</TooltipContent>
              </Tooltip>
            ) : (
              <StatusIndicator variant={meta.variant} label={meta.label} />
            )}
            {usage.workloadCount > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge variant="info" className="mstore:cursor-help mstore:text-[11px]" />
                  }
                >
                  {usage.shortLabel}
                </TooltipTrigger>
                <TooltipContent className="mstore:max-w-xs">{usage.tooltip}</TooltipContent>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    {
      key: "relPath",
      title: "存储路径",
      sortable: true,
      width: 240,
      render: (row) => (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => copy(row.fullPath)}
                className="mstore:inline-flex mstore:max-w-full mstore:items-center mstore:truncate mstore:font-mono mstore:text-xs mstore:text-foreground mstore:hover:text-primary"
              />
            }
          >
            <span className="mstore:truncate">{row.relPath}</span>
          </TooltipTrigger>
          <TooltipContent>点击复制完整路径：{row.fullPath}</TooltipContent>
        </Tooltip>
      ),
    },
    {
      key: "sizeBytes",
      title: "文件大小",
      sortable: true,
      width: 110,
      render: (row) => (
        <span className="mstore:font-mono mstore:text-xs mstore:tabular-nums">
          {formatBytes(row.sizeBytes)}
        </span>
      ),
    },
    {
      key: "createdAt",
      title: "创建时间",
      sortable: true,
      width: 164,
      render: (row) => (
        <span className="mstore:font-mono mstore:text-xs mstore:tabular-nums mstore:text-muted-foreground">
          {formatDateTime(row.createdAt)}
        </span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: 88,
      fixed: "right",
      hideable: false,
      render: (row) => {
        const nodeInfo = nodeMap.get(row.node);
        const nodeHasGPU = !nodeInfo || hasNodeGPU(nodeInfo);
        const active = isTaskActive(row.task);
        const remoteDownloadable = isRemoteDownloadableRow(
          row,
          tasks,
          storeConfig.downloaderEnabled,
        );

        return (
          <div className="mstore:flex mstore:items-center mstore:gap-1">
            {row.eligible && !active && onDeployModel && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="mstore:inline-flex">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="mstore:size-7"
                        aria-label="部署该模型"
                        disabled={!nodeHasGPU}
                        onClick={() => onDeployModel(row, storeConfig.labelPrefix)}
                      >
                        <Rocket className="mstore:size-3.5" />
                      </Button>
                    </span>
                  }
                />
                <TooltipContent>
                  {nodeHasGPU
                    ? "使用此模型部署推理服务（自动关联模型标签与路径）"
                    : `节点 ${row.node} 无 GPU，无法在该节点部署 GPU 推理服务`}
                </TooltipContent>
              </Tooltip>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon" className="mstore:size-7" aria-label="更多操作" />
                }
              >
                <MoreVertical className="mstore:size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canCreate && (
                  remoteDownloadable ? (
                    <DropdownMenuItem
                      disabled={active}
                      onClick={() => void handleRedownload(row)}
                    >
                      <Download className="mstore:mr-2 mstore:size-3.5" />
                      重新下载
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      disabled={active}
                      onClick={() => void handleVerify(row)}
                    >
                      <ShieldCheck className="mstore:mr-2 mstore:size-3.5" />
                      重新核验
                    </DropdownMenuItem>
                  )
                )}
                {canDelete && (
                  <>
                    {canCreate && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => openDeleteFor([row])}
                    >
                      <Trash2 className="mstore:mr-2 mstore:size-3.5" />
                      删除
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    },
  ];

  return (
    <div className="mstore:flex mstore:h-full mstore:min-h-0 mstore:flex-col">
      <PageBanner
        title="模型文件"
        icon={<FolderKanban className="mstore:size-5" />}
      />

      <div className="mstore:flex mstore:min-h-0 mstore:flex-1 mstore:flex-col mstore:overflow-hidden mstore:p-4">
        {error && (
          <Alert variant="destructive" className="mstore:mb-3">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <ResourceTable
          data={filtered}
          columns={columns}
          columnVisibility={columnVisibility}
          onColumnVisibilityChange={setColumnVisibility}
          rowKey="id"
          height="fill"
          toolbarLayout="inline"
          loading={loading}
          page={safePage}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setPage(1);
          }}
          showRefresh
          onRefresh={() => {
            void loadAll();
            setRefSyncTick((n) => n + 1);
          }}
          filters={
            <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-2">
              <div className="mstore:relative">
                <Search className="mstore:pointer-events-none mstore:absolute mstore:left-2.5 mstore:top-1/2 mstore:size-4 mstore:-translate-y-1/2 mstore:text-muted-foreground" />
                <Input
                  type="search"
                  className="mstore:w-56 mstore:pl-8"
                  aria-label="路径查询"
                  placeholder="路径查询"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.currentTarget.value);
                    setPage(1);
                  }}
                />
              </div>

              <Select
                value={nodeFilter}
                onValueChange={(v) => {
                  if (!v) return;
                  setNodeFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="mstore:w-44" aria-label="按节点筛选">
                  <SelectValue placeholder="按节点筛选">
                    {nodeFilter === "all" ? "全部节点" : nodeFilter}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部节点</SelectItem>
                  {nodes.map((n) => (
                    <SelectItem key={n.name} value={n.name}>
                      {n.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          }
          toolbarLeft={
            <div className="mstore:flex mstore:items-center mstore:gap-2">
              {canCreate && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button>
                        <Plus className="mstore:size-4" />
                        添加模型文件
                        <ChevronDown className="mstore:ml-1 mstore:size-3.5" />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    {storeConfig.downloaderEnabled && (
                      <>
                        <DropdownMenuItem onClick={() => setAddModal({ open: true, source: "modelscope" })}>
                          从 ModelScope 下载
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setAddModal({ open: true, source: "huggingface" })}>
                          从 Hugging Face 下载
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem onClick={() => setAddModal({ open: true, source: "local" })}>
                      添加本地目录
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {canDelete && (
                <Button
                  variant="outline"
                  disabled={selectedItems.length === 0}
                  onClick={() => openDeleteFor(selectedItems)}
                >
                  <Trash2 className="mstore:size-4" />
                  删除{selectedItems.length > 0 ? ` (${selectedItems.length})` : ""}
                </Button>
              )}
            </div>
          }
          emptyTitle={search || nodeFilter !== "all" ? "未找到匹配的模型文件" : "暂无模型文件"}
          emptyAction={
            search || nodeFilter !== "all" ? (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setNodeFilter("all");
                  setPage(1);
                }}
              >
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button onClick={() => setAddModal({ open: true, source: storeConfig.downloaderEnabled ? "modelscope" : "local" })}>
                <Plus className="mstore:size-4" />
                添加模型文件
              </Button>
            ) : undefined
          }
        />
      </div>

      <AddModelFileModal
        open={addModal.open}
        initialSource={addModal.source}
        api={api}
        nodes={nodes}
        existingItems={items}
        storeConfig={effectiveStoreConfig}
        onClose={() => setAddModal((cur) => ({ ...cur, open: false }))}
        onCreated={(summary?: CreatedModelSummary) => {
          setPage(1);
          setSearch("");
          if (summary) {
            pushToast({
              tone: "info",
              title:
                summary.source === "local"
                  ? `已登记本地模型目录：${summary.label}`
                  : `已提交下载任务：${summary.label}`,
              description:
                summary.source === "local"
                  ? `节点 ${summary.node} · 正在后台核验文件完整性`
                  : `节点 ${summary.node} · 正在后台下载`,
            });
          }
          void loadAll();
        }}
      />

      <ConfirmDialog
        open={!!deleteDialog}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteDialog(null);
            setDeleteError(null);
          }
        }}
        tone="destructive"
        title="删除模型文件"
        error={deleteError}
        description={
          deleteDialog ? (
            <div className="mstore:space-y-3">
              <p className="mstore:text-sm">
                确认操作以下 {deleteDialog.targets.length} 项模型文件记录？
              </p>
              <div className="mstore:flex mstore:flex-wrap mstore:gap-1.5">
                {deleteDialog.targets.map((t) => (
                  <Badge key={t.id} variant="outline" className="mstore:font-mono mstore:text-xs">
                    {t.node}: {t.relPath}
                  </Badge>
                ))}
              </div>
              {deleteDialog.checkingRefs && (
                <p className="mstore:text-xs mstore:text-muted-foreground">
                  正在检查运行中的推理服务引用状态…
                </p>
              )}
              {referencedDeleteTargets.length > 0 && (
                <Alert variant="destructive">
                  <AlertDescription className="mstore:space-y-1.5 mstore:text-xs">
                    <div className="mstore:flex mstore:items-center mstore:gap-1.5 mstore:font-medium">
                      <AlertTriangle className="mstore:size-3.5 mstore:shrink-0" />
                      检测到 {referencedDeleteTargets.length} 项权重正被运行中的推理服务引用
                    </div>
                    <ul className="mstore:list-disc mstore:space-y-1 mstore:pl-5">
                      {referencedDeleteTargets.map((t) => {
                        const report = deleteDialog.refsById[t.id];
                        const pods = report?.pods ?? [];
                        return (
                          <li key={t.id} className="mstore:break-all">
                            <span className="mstore:font-mono">{t.node}/{t.relPath}</span>
                            {pods.length > 0 ? (
                              <span>
                                ：{pods.slice(0, 3).map((p) => `${p.namespace}/${p.name}`).join("、")}
                                {pods.length > 3 ? ` 等 ${pods.length} 个 Pod` : ""}
                              </span>
                            ) : (
                              <span>
                                ：存在 {report?.serviceReferences ?? t.serviceReferences ?? 1} 个服务引用
                                {report?.deploymentPlanned ? "或计划部署" : ""}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
              {deleteDialog.targets.some((t) => t.sourceType === "local-registered") ? (
                <p className="mstore:text-sm mstore:text-muted-foreground">
                  包含外部注册目录，本次仅注销记录并移除节点标签，不会删除主机上的模型文件。
                </p>
              ) : (
                <label className="mstore:flex mstore:cursor-pointer mstore:items-start mstore:gap-2 mstore:rounded-md mstore:border mstore:border-border mstore:p-2.5 mstore:text-xs">
                  <Checkbox
                    checked={deleteDialog.deleteDisk}
                    onCheckedChange={(v) => {
                      setDeleteError(null);
                      setDeleteDialog((cur) =>
                        cur ? { ...cur, deleteDisk: v === true, force: false } : null,
                      );
                    }}
                  />
                  <span>
                    <strong className="mstore:block mstore:text-foreground">同时删除节点磁盘上的模型文件</strong>
                    <span className="mstore:text-muted-foreground">
                      勾选后创建删除任务并清理对应权重目录（若无其他节点引用将自动清理孤儿模型源）；不勾选则仅移除登记记录，保留已有权重文件。
                    </span>
                  </span>
                </label>
              )}
              {requiresForceDelete && (
                <label className="mstore:flex mstore:cursor-pointer mstore:items-start mstore:gap-2 mstore:rounded-md mstore:border mstore:border-destructive/50 mstore:bg-destructive/5 mstore:p-2.5 mstore:text-xs">
                  <Checkbox
                    checked={deleteDialog.force}
                    onCheckedChange={(v) => {
                      setDeleteError(null);
                      setDeleteDialog((cur) => (cur ? { ...cur, force: v === true } : null));
                    }}
                  />
                  <span>
                    <strong className="mstore:block mstore:text-destructive">我已知晓风险，强制删除正在被服务引用的权重文件</strong>
                    <span className="mstore:text-muted-foreground">
                      强制删除可能导致上述运行中的推理 Pod 权重读取异常或重启失败。
                    </span>
                  </span>
                </label>
              )}
              {deleteDialog.targets.some((t) => isTaskActive(t.task)) && (
                <p className="mstore:text-sm mstore:text-muted-foreground">
                  正在执行的任务会先被取消，选择删除磁盘文件时将在取消完成后清理目录。
                </p>
              )}
            </div>
          ) : undefined
        }
        confirmLabel={
          deleteBusy
            ? "处理中…"
            : deleteDialog?.checkingRefs
              ? "检查引用中…"
              : requiresForceDelete
                ? "强制删除"
                : "确认"
        }
        loading={deleteBusy || !!deleteDialog?.checkingRefs}
        onConfirm={confirmDelete}
      />

      {toasts.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="mstore:pointer-events-none mstore:fixed mstore:right-4 mstore:top-4 mstore:z-50 mstore:flex mstore:w-96 mstore:max-w-[calc(100vw-2rem)] mstore:flex-col mstore:gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`mstore:pointer-events-auto mstore:flex mstore:items-start mstore:gap-2.5 mstore:rounded-lg mstore:border mstore:bg-background mstore:p-3 mstore:shadow-lg ${
                toast.tone === "error"
                  ? "mstore:border-destructive/50"
                  : toast.tone === "success"
                    ? "mstore:border-emerald-500/40"
                    : "mstore:border-border"
              }`}
            >
              {toast.tone === "success" ? (
                <CheckCircle2 className="mstore:mt-0.5 mstore:size-4 mstore:shrink-0 mstore:text-emerald-600" />
              ) : toast.tone === "error" ? (
                <XCircle className="mstore:mt-0.5 mstore:size-4 mstore:shrink-0 mstore:text-destructive" />
              ) : (
                <FolderKanban className="mstore:mt-0.5 mstore:size-4 mstore:shrink-0 mstore:text-primary" />
              )}
              <div className="mstore:min-w-0 mstore:flex-1 mstore:space-y-1">
                <div className="mstore:break-words mstore:text-xs mstore:font-medium mstore:text-foreground">
                  {toast.title}
                </div>
                {toast.description && (
                  <div className="mstore:break-words mstore:text-xs mstore:text-muted-foreground">
                    {toast.description}
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label="关闭通知"
                className="mstore:rounded mstore:p-0.5 mstore:text-muted-foreground mstore:hover:bg-muted mstore:hover:text-foreground"
                onClick={() => dismissToast(toast.id)}
              >
                <X className="mstore:size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
