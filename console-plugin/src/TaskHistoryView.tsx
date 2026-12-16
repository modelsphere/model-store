import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  Folder,
  Hash,
  History,
  Info,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SheetBody,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  StatusIndicator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  type StatusVariant,
} from "@modelsphere/ui";
import {
  filterAndSortTasks,
  formatBytes,
  formatDateTime,
  formatTaskDuration,
  isTaskActive,
  resolveTaskDisplayName,
  summarizeTasks,
  type ModelFileItem,
  type ModelTask,
  type NodeSummary,
  type TaskStatusBucket,
  type TaskTypeFilter,
} from "./api";

export const TASK_TYPE_LABELS: Record<ModelTask["spec"]["type"], string> = {
  download: "下载",
  verify: "核验",
  delete: "删除",
};

export const TASK_STATE_LABELS: Record<
  NonNullable<ModelTask["status"]>["state"],
  string
> = {
  pending: "等待执行",
  running: "执行中",
  verifying: "核验中",
  succeeded: "成功",
  cancelled: "已取消",
  failed: "失败",
};

export function taskStatusMeta(
  state: NonNullable<ModelTask["status"]>["state"],
): { label: string; variant: StatusVariant; animated?: boolean } {
  switch (state) {
    case "succeeded":
      return { label: TASK_STATE_LABELS.succeeded, variant: "success" };
    case "failed":
      return { label: TASK_STATE_LABELS.failed, variant: "error" };
    case "running":
      return { label: TASK_STATE_LABELS.running, variant: "info", animated: true };
    case "verifying":
      return { label: TASK_STATE_LABELS.verifying, variant: "info", animated: true };
    case "pending":
      return { label: TASK_STATE_LABELS.pending, variant: "default", animated: true };
    case "cancelled":
    default:
      return { label: TASK_STATE_LABELS.cancelled, variant: "default" };
  }
}

function taskTypeBadgeMeta(type: ModelTask["spec"]["type"]): {
  label: string;
  variant: "info" | "secondary" | "warning";
  Icon: typeof Download;
} {
  switch (type) {
    case "download":
      return { label: TASK_TYPE_LABELS.download, variant: "info", Icon: Download };
    case "delete":
      return { label: TASK_TYPE_LABELS.delete, variant: "warning", Icon: Trash2 };
    case "verify":
    default:
      return { label: TASK_TYPE_LABELS.verify, variant: "secondary", Icon: ShieldCheck };
  }
}

function progressBarColorClass(
  state: NonNullable<ModelTask["status"]>["state"],
): string {
  switch (state) {
    case "succeeded":
      return "mstore:bg-success";
    case "failed":
      return "mstore:bg-destructive";
    case "cancelled":
      return "mstore:bg-muted-foreground/50";
    default:
      return "mstore:bg-primary";
  }
}

export interface TaskCardProps {
  task: ModelTask;
  scope: "global" | "model";
  matchedItem?: ModelFileItem;
  hasActiveSiblingTask?: boolean;
  canCreate: boolean;
  busyAction?: "cancel" | "retry" | null;
  onCancel?: (task: ModelTask) => void;
  onRetry?: (task: ModelTask) => void;
  onInspectModel?: (item: ModelFileItem) => void;
}

export function TaskCard({
  task,
  scope,
  matchedItem,
  hasActiveSiblingTask = false,
  canCreate,
  busyAction = null,
  onCancel,
  onRetry,
  onInspectModel,
}: TaskCardProps) {
  const state = task.status?.state ?? "pending";
  const active = isTaskActive(task);
  const statusMeta = taskStatusMeta(state);
  const { label: typeLabel, variant: typeVariant, Icon: TypeIcon } = taskTypeBadgeMeta(
    task.spec.type,
  );
  const duration = formatTaskDuration(task);
  const displayName = resolveTaskDisplayName(task, matchedItem);
  const progress = task.status?.progress;
  const showProgress = active || progress !== undefined;
  const clampedProgress =
    progress !== undefined ? Math.max(0, Math.min(100, progress)) : undefined;
  const hasBytes =
    Boolean(task.status?.downloadedBytes) || Boolean(task.status?.expectedBytes);
  const fileCount = task.status?.fileCount ?? 0;

  const canCancel =
    canCreate && active && !task.spec.cancelRequested && Boolean(onCancel);
  const canRetry =
    canCreate &&
    (state === "failed" || state === "cancelled") &&
    !hasActiveSiblingTask &&
    Boolean(onRetry);
  const canInspect = scope === "global" && Boolean(matchedItem) && Boolean(onInspectModel);
  const hasFooterActions = canCancel || canRetry || canInspect;

  return (
    <article className="mstore:overflow-hidden mstore:rounded-lg mstore:border mstore:border-border mstore:bg-card mstore:shadow-2xs">
      <div className="mstore:space-y-3 mstore:p-3.5">
        {/* Top row: task type + status + timestamp & duration */}
        <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:justify-between mstore:gap-2">
          <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-2">
            <Badge variant={typeVariant} className="mstore:gap-1">
              <TypeIcon className="mstore:size-3" />
              {typeLabel}
            </Badge>
            <StatusIndicator
              size="sm"
              variant={statusMeta.variant}
              animated={statusMeta.animated}
              label={statusMeta.label}
              className="mstore:text-xs mstore:font-medium"
            />
            {task.spec.cancelRequested && active && (
              <Badge variant="warning">正在取消</Badge>
            )}
          </div>
          <div className="mstore:flex mstore:items-center mstore:gap-2 mstore:text-xs mstore:tabular-nums mstore:text-muted-foreground">
            <span>{formatDateTime(task.metadata.creationTimestamp)}</span>
            {duration && (
              <span
                className="mstore:inline-flex mstore:items-center mstore:gap-1 mstore:rounded mstore:bg-muted mstore:px-1.5 mstore:py-0.5 mstore:text-[11px]"
                title={
                  task.status?.finishedAt
                    ? `开始：${formatDateTime(task.status?.startedAt || task.metadata.creationTimestamp)} · 结束：${formatDateTime(task.status.finishedAt)}`
                    : `开始：${formatDateTime(task.status?.startedAt || task.metadata.creationTimestamp)}`
                }
              >
                <Clock className="mstore:size-3" />
                {active ? `已运行 ${duration}` : duration}
              </span>
            )}
          </div>
        </div>

        {/* Global scope identity row: model name + node + removed tag */}
        {scope === "global" && (
          <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:justify-between mstore:gap-2">
            <div className="mstore:flex mstore:min-w-0 mstore:flex-1 mstore:items-center mstore:gap-2">
              {canInspect && matchedItem ? (
                <button
                  type="button"
                  onClick={() => onInspectModel?.(matchedItem)}
                  className="mstore:inline-flex mstore:min-w-0 mstore:items-center mstore:gap-1 mstore:truncate mstore:text-left mstore:text-sm mstore:font-semibold mstore:text-foreground mstore:transition-colors mstore:hover:text-primary"
                  title={`查看模型详情：${displayName}（${task.spec.modelKey}）`}
                >
                  <span className="mstore:truncate">{displayName}</span>
                  <ArrowUpRight className="mstore:size-3.5 mstore:shrink-0 mstore:text-muted-foreground" />
                </button>
              ) : (
                <span
                  className="mstore:truncate mstore:text-sm mstore:font-semibold mstore:text-foreground"
                  title={task.spec.modelKey}
                >
                  {displayName}
                </span>
              )}
              {!matchedItem && (
                <Badge variant="outline" className="mstore:shrink-0 mstore:text-[11px] mstore:text-muted-foreground">
                  已移除
                </Badge>
              )}
            </div>
            <Badge variant="outline" className="mstore:shrink-0 mstore:gap-1 mstore:font-mono mstore:text-[11px]">
              <Server className="mstore:size-3 mstore:text-muted-foreground" />
              {task.spec.nodeName}
            </Badge>
          </div>
        )}

        {/* Progress bar & transfer stats */}
        {showProgress && (
          <div className="mstore:space-y-1.5">
            <div className="mstore:flex mstore:items-center mstore:justify-between mstore:gap-2 mstore:text-xs">
              <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-2 mstore:tabular-nums mstore:text-muted-foreground">
                {hasBytes && (
                  <span className="mstore:font-mono mstore:text-foreground">
                    {formatBytes(task.status?.downloadedBytes)}
                    {task.status?.expectedBytes
                      ? ` / ${formatBytes(task.status.expectedBytes)}`
                      : ""}
                  </span>
                )}
                {fileCount > 0 && <span>{fileCount} 个文件</span>}
                {!hasBytes && fileCount === 0 && (
                  <span>{active ? "任务进度" : "完成进度"}</span>
                )}
              </div>
              {clampedProgress !== undefined && (
                <span className="mstore:font-mono mstore:font-semibold mstore:tabular-nums mstore:text-foreground">
                  {clampedProgress.toFixed(1)}%
                </span>
              )}
            </div>
            <div className="mstore:h-1.5 mstore:w-full mstore:overflow-hidden mstore:rounded-full mstore:bg-muted">
              <div
                className={
                  clampedProgress === undefined && active
                    ? "mstore-progress-indeterminate mstore:h-full mstore:rounded-full mstore:bg-primary"
                    : `mstore:h-full mstore:rounded-full mstore:transition-all ${progressBarColorClass(state)}`
                }
                style={
                  clampedProgress === undefined
                    ? undefined
                    : { width: `${clampedProgress}%` }
                }
              />
            </div>
          </div>
        )}

        {/* Status message callout */}
        {task.status?.message && (
          <div
            className={
              state === "failed"
                ? "mstore:flex mstore:items-start mstore:gap-2 mstore:rounded-md mstore:border mstore:border-destructive/25 mstore:bg-destructive/5 mstore:px-2.5 mstore:py-2 mstore:text-xs mstore:text-destructive-text"
                : "mstore:flex mstore:items-start mstore:gap-2 mstore:rounded-md mstore:bg-muted/45 mstore:px-2.5 mstore:py-1.5 mstore:text-xs mstore:text-muted-foreground"
            }
          >
            {state === "failed" ? (
              <XCircle className="mstore:mt-0.5 mstore:size-3.5 mstore:shrink-0 mstore:text-destructive" />
            ) : state === "succeeded" ? (
              <CheckCircle2 className="mstore:mt-0.5 mstore:size-3.5 mstore:shrink-0 mstore:text-success-text" />
            ) : (
              <Info className="mstore:mt-0.5 mstore:size-3.5 mstore:shrink-0 mstore:text-muted-foreground" />
            )}
            <span className="mstore:min-w-0 mstore:flex-1 mstore:break-words mstore:leading-relaxed">
              {task.status.message}
            </span>
          </div>
        )}

        {/* Technical metadata: path, task ID, retryOf */}
        <div className="mstore:space-y-1.5 mstore:border-t mstore:border-border/60 mstore:pt-2.5 mstore:text-xs">
          {scope === "global" && task.spec.path && (
            <div className="mstore:flex mstore:items-center mstore:gap-2">
              <span className="mstore:inline-flex mstore:w-16 mstore:shrink-0 mstore:items-center mstore:gap-1 mstore:whitespace-nowrap mstore:text-muted-foreground">
                <Folder className="mstore:size-3" />
                路径
              </span>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="mstore:min-w-0 mstore:flex-1 mstore:truncate mstore:font-mono mstore:text-foreground" />
                  }
                >
                  {task.spec.path}
                </TooltipTrigger>
                <TooltipContent>{task.spec.path}</TooltipContent>
              </Tooltip>
              <CopyButton text={task.spec.path} aria-label="复制存储路径" />
            </div>
          )}
          <div className="mstore:flex mstore:items-center mstore:gap-2">
            <span className="mstore:inline-flex mstore:w-16 mstore:shrink-0 mstore:items-center mstore:gap-1 mstore:whitespace-nowrap mstore:text-muted-foreground">
              <Hash className="mstore:size-3" />
              任务
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="mstore:min-w-0 mstore:flex-1 mstore:truncate mstore:font-mono mstore:text-muted-foreground" />
                }
              >
                {task.metadata.name}
              </TooltipTrigger>
              <TooltipContent>{task.metadata.name}</TooltipContent>
            </Tooltip>
            <CopyButton text={task.metadata.name} aria-label="复制任务 ID" />
          </div>
          {task.spec.retryOf && (
            <div className="mstore:flex mstore:items-center mstore:gap-2">
              <span className="mstore:inline-flex mstore:w-16 mstore:shrink-0 mstore:items-center mstore:gap-1 mstore:whitespace-nowrap mstore:text-muted-foreground">
                <RotateCcw className="mstore:size-3" />
                重试自
              </span>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="mstore:min-w-0 mstore:flex-1 mstore:truncate mstore:font-mono mstore:text-muted-foreground" />
                  }
                >
                  {task.spec.retryOf}
                </TooltipTrigger>
                <TooltipContent>{task.spec.retryOf}</TooltipContent>
              </Tooltip>
              <CopyButton text={task.spec.retryOf} aria-label="复制原任务 ID" />
            </div>
          )}
        </div>
      </div>

      {/* Footer actions */}
      {hasFooterActions && (
        <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:justify-end mstore:gap-2 mstore:border-t mstore:border-border/70 mstore:bg-muted/25 mstore:px-3.5 mstore:py-2">
          {canInspect && matchedItem && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mstore:mr-auto mstore:h-7 mstore:px-2 mstore:text-xs"
              onClick={() => onInspectModel?.(matchedItem)}
            >
              查看模型详情
              <ArrowUpRight className="mstore:ml-1 mstore:size-3.5" />
            </Button>
          )}
          {canCancel && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mstore:h-7 mstore:text-xs"
              disabled={busyAction !== null}
              onClick={() => onCancel?.(task)}
            >
              {busyAction === "cancel" ? "取消中…" : "取消任务"}
            </Button>
          )}
          {canRetry && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mstore:h-7 mstore:text-xs"
              disabled={busyAction !== null}
              onClick={() => onRetry?.(task)}
            >
              <RotateCcw className="mstore:mr-1 mstore:size-3" />
              {busyAction === "retry" ? "重试中…" : "重试任务"}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

export interface GlobalTaskHistoryContentProps {
  tasks: ModelTask[];
  items: ModelFileItem[];
  nodes: NodeSummary[];
  canCreate: boolean;
  refreshing?: boolean;
  busyTaskActions: Record<string, "cancel" | "retry">;
  onRefresh: () => void;
  onCancelTask: (task: ModelTask) => void;
  onRetryTask: (task: ModelTask) => void;
  onInspectModel: (item: ModelFileItem) => void;
}

const STATUS_PILLS: Array<{
  key: TaskStatusBucket;
  label: string;
  dotClass?: string;
}> = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中", dotClass: "mstore:bg-info" },
  { key: "succeeded", label: "成功", dotClass: "mstore:bg-success" },
  { key: "failed", label: "失败", dotClass: "mstore:bg-destructive" },
  { key: "cancelled", label: "已取消", dotClass: "mstore:bg-muted-foreground" },
];

const TYPE_OPTIONS: Array<{ value: TaskTypeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "download", label: "下载" },
  { value: "verify", label: "核验" },
  { value: "delete", label: "删除" },
];

export function GlobalTaskHistoryContent({
  tasks,
  items,
  nodes,
  canCreate,
  refreshing = false,
  busyTaskActions,
  onRefresh,
  onCancelTask,
  onRetryTask,
  onInspectModel,
}: GlobalTaskHistoryContentProps) {
  const [statusFilter, setStatusFilter] = useState<TaskStatusBucket>("all");
  const [typeFilter, setTypeFilter] = useState<TaskTypeFilter>("all");
  const [nodeFilter, setNodeFilter] = useState("all");
  const [query, setQuery] = useState("");

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  const summary = useMemo(() => summarizeTasks(tasks), [tasks]);

  const nodeOptions = useMemo(() => {
    const set = new Set<string>(nodes.map((n) => n.name));
    for (const task of tasks) {
      if (task.spec.nodeName) set.add(task.spec.nodeName);
    }
    return [...set].sort();
  }, [nodes, tasks]);

  const filteredTasks = useMemo(
    () =>
      filterAndSortTasks(tasks, {
        status: statusFilter,
        type: typeFilter,
        node: nodeFilter,
        query,
        itemById,
      }),
    [tasks, statusFilter, typeFilter, nodeFilter, query, itemById],
  );

  const hasFilters =
    statusFilter !== "all" ||
    typeFilter !== "all" ||
    nodeFilter !== "all" ||
    query.trim() !== "";

  const resetFilters = () => {
    setStatusFilter("all");
    setTypeFilter("all");
    setNodeFilter("all");
    setQuery("");
  };

  const visibleStatusPills = STATUS_PILLS.filter(
    (pill) =>
      pill.key !== "cancelled" ||
      summary.cancelled > 0 ||
      statusFilter === "cancelled",
  );

  return (
    <>
      <SheetHeader className="mstore:shrink-0 mstore:border-b mstore:border-border mstore:bg-card mstore:px-5 mstore:py-4 mstore:pr-12">
        <div className="mstore:flex mstore:items-center mstore:justify-between mstore:gap-2">
          <div className="mstore:flex mstore:min-w-0 mstore:items-center mstore:gap-2">
            <History className="mstore:size-4 mstore:shrink-0 mstore:text-muted-foreground" />
            <SheetTitle className="mstore:truncate">全部任务历史</SheetTitle>
            <Badge variant="secondary" className="mstore:tabular-nums">
              {tasks.length} 条
            </Badge>
            {summary.active > 0 && (
              <Badge variant="info" className="mstore:tabular-nums">
                {summary.active} 进行中
              </Badge>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mstore:h-7 mstore:shrink-0 mstore:px-2 mstore:text-xs"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw
              className={`mstore:mr-1 mstore:size-3.5 ${refreshing ? "mstore:animate-spin" : ""}`}
            />
            刷新
          </Button>
        </div>
        <SheetDescription className="mstore:mt-1 mstore:text-xs">
          汇总所有节点的下载、核验与删除任务（含已移除的模型文件）
        </SheetDescription>
      </SheetHeader>

      {/* Pinned summary pills & filter controls */}
      {tasks.length > 0 && (
        <div className="mstore:shrink-0 mstore:space-y-2.5 mstore:border-b mstore:border-border mstore:bg-muted/25 mstore:px-5 mstore:py-3">
          {/* Status filter pills */}
          <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-1.5" role="group" aria-label="按任务状态筛选">
            {visibleStatusPills.map((pill) => {
              const count = summary[pill.key];
              const active = statusFilter === pill.key;
              return (
                <button
                  key={pill.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(pill.key)}
                  className={
                    active
                      ? "mstore:inline-flex mstore:items-center mstore:gap-1.5 mstore:rounded-full mstore:border mstore:border-primary/40 mstore:bg-primary/10 mstore:px-2.5 mstore:py-1 mstore:text-xs mstore:font-medium mstore:text-primary mstore:transition-colors"
                      : "mstore:inline-flex mstore:items-center mstore:gap-1.5 mstore:rounded-full mstore:border mstore:border-border mstore:bg-card mstore:px-2.5 mstore:py-1 mstore:text-xs mstore:text-muted-foreground mstore:transition-colors mstore:hover:border-foreground/25 mstore:hover:text-foreground"
                  }
                >
                  {pill.dotClass && (
                    <span className={`mstore:size-1.5 mstore:rounded-full ${pill.dotClass}`} />
                  )}
                  <span>{pill.label}</span>
                  <span className="mstore:font-mono mstore:text-[11px] mstore:tabular-nums mstore:opacity-80">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search + Type + Node filters */}
          <div className="mstore:flex mstore:flex-wrap mstore:items-center mstore:gap-2">
            <div className="mstore:relative mstore:min-w-[160px] mstore:flex-1">
              <Search className="mstore:pointer-events-none mstore:absolute mstore:left-2.5 mstore:top-1/2 mstore:size-3.5 mstore:-translate-y-1/2 mstore:text-muted-foreground" />
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                aria-label="搜索任务"
                placeholder="搜索模型、路径、任务 ID…"
                className="mstore:h-8 mstore:bg-card mstore:pl-8 mstore:text-xs"
              />
            </div>

            <Select
              value={typeFilter}
              onValueChange={(v) => {
                if (v) setTypeFilter(v as TaskTypeFilter);
              }}
            >
              <SelectTrigger className="mstore:h-8 mstore:w-28 mstore:bg-card mstore:text-xs" aria-label="按任务类型筛选">
                <SelectValue>
                  {TYPE_OPTIONS.find((opt) => opt.value === typeFilter)?.label ?? "全部类型"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {nodeOptions.length > 1 && (
              <Select
                value={nodeFilter}
                onValueChange={(v) => {
                  if (v) setNodeFilter(v);
                }}
              >
                <SelectTrigger className="mstore:h-8 mstore:w-36 mstore:bg-card mstore:text-xs" aria-label="按节点筛选任务">
                  <SelectValue>
                    {nodeFilter === "all" ? "全部节点" : nodeFilter}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部节点</SelectItem>
                  {nodeOptions.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </div>
      )}

      <SheetBody className="mstore:space-y-3 mstore:bg-surface-page mstore:px-5 mstore:py-4">
        {tasks.length === 0 ? (
          <EmptyState
            situation="empty"
            size="compact"
            title="暂无任务记录"
            description="仅在触发模型下载、文件核验或删除操作时生成任务；本地扫描发现的模型文件在未执行操作前不会产生任务记录。"
          />
        ) : filteredTasks.length === 0 ? (
          <EmptyState
            situation="noMatch"
            size="compact"
            title="没有匹配的任务记录"
            description="尝试切换状态、类型、节点筛选条件或清空关键词。"
            onClearFilters={resetFilters}
          />
        ) : (
          <>
            {hasFilters && (
              <div className="mstore:flex mstore:items-center mstore:justify-between mstore:text-xs mstore:text-muted-foreground">
                <span className="mstore:tabular-nums">
                  显示 {filteredTasks.length} / {tasks.length} 条任务
                </span>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mstore:font-medium mstore:text-primary mstore:hover:underline"
                >
                  重置筛选
                </button>
              </div>
            )}

            <div className="mstore:space-y-3">
              {filteredTasks.map((task) => {
                const itemId = `${task.spec.nodeName}/${task.spec.modelKey}`;
                const matchedItem = itemById.get(itemId);
                return (
                  <TaskCard
                    key={task.metadata.name}
                    task={task}
                    scope="global"
                    matchedItem={matchedItem}
                    hasActiveSiblingTask={isTaskActive(matchedItem?.task)}
                    canCreate={canCreate}
                    busyAction={busyTaskActions[task.metadata.name] ?? null}
                    onCancel={onCancelTask}
                    onRetry={onRetryTask}
                    onInspectModel={onInspectModel}
                  />
                );
              })}
            </div>

            {!hasFilters && items.length > 0 && (
              <p className="mstore:pt-1 mstore:text-center mstore:text-[11px] mstore:leading-relaxed mstore:text-muted-foreground">
                展示全集群所有节点的任务历史；本地扫描发现的模型在触发下载、核验或删除前不会产生任务记录。
              </p>
            )}
          </>
        )}
      </SheetBody>
    </>
  );
}
