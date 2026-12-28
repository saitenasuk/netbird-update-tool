import { useState } from "react";
import {
  Copy,
  Edit3,
  History,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ScrollText,
  Server,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { pickClientVersions, type HostAnalysis } from "@/lib/fleet";
import {
  ALL_CONTROL_SERVICES,
  type ControlSelection,
  type JobMeta,
  type NodeConfig,
  type SSHTestState,
  type UpstreamSnapshot,
} from "@/types/api";
import {
  cn,
  copyText,
  fmtVer,
  formatBytes,
  formatDuration,
  formatTime,
  normVer,
  shortDigest,
} from "@/lib/utils";

interface NodeInspectorProps {
  info: HostAnalysis | null;
  totalNodes: number;
  upstream: UpstreamSnapshot | null;
  sshTest: SSHTestState | undefined;
  testingSSH: boolean;
  controlSelection: ControlSelection;
  nodeJobs: JobMeta[];
  onControlSelectionChange: (next: ControlSelection) => void;
  onProbe: (nodeId: string) => void;
  onTestSSH: (nodeId: string) => void;
  onDismissSSHTest: (nodeId: string) => void;
  onEdit: (node: NodeConfig) => void;
  onDelete: (node: NodeConfig) => void;
  onAddNode: () => void;
  onUpgradeControl: (node: NodeConfig, sel: ControlSelection) => void;
  onOpenRollback: (node: NodeConfig, preselectTs?: string) => void;
  onUpgradeClient: (node: NodeConfig) => void;
  onOpenClientVer: (node: NodeConfig, preselectVer?: string, forceCheck?: boolean) => void;
  onOpenJob: (job: JobMeta) => void;
  onOpenSidebar: () => void;
}

export function NodeInspector({
  info,
  totalNodes,
  upstream,
  sshTest,
  testingSSH,
  controlSelection,
  nodeJobs,
  onControlSelectionChange,
  onProbe,
  onTestSSH,
  onDismissSSHTest,
  onEdit,
  onDelete,
  onAddNode,
  onUpgradeControl,
  onOpenRollback,
  onUpgradeClient,
  onOpenClientVer,
  onOpenJob,
  onOpenSidebar,
}: NodeInspectorProps) {
  const [tab, setTab] = useState<"overview" | "backups" | "jobs">("overview");

  if (!info) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center bg-bg px-6 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-surface text-text-muted">
          <Server className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="text-[16px] font-semibold text-text">
          {totalNodes === 0 ? "尚未接入节点" : "请选择一台主机"}
        </h1>
        <p className="mt-1.5 max-w-[38ch] text-[13px] text-text-muted">
          {totalNodes === 0
            ? "先在「SSH 密钥」中创建或导入公钥，再添加控制中心或 Linux 客户端节点。"
            : "从左侧主机树中选择节点，查看容器摘要、NetBird 状态并执行升级或回滚。"}
        </p>
        <div className="mt-5 flex items-center gap-2">
          {totalNodes === 0 ? (
            <Button variant="primary" size="md" onClick={onAddNode}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              添加节点
            </Button>
          ) : (
            <Button variant="outline" size="md" onClick={onOpenSidebar} className="lg:hidden">
              打开主机列表
            </Button>
          )}
        </div>
      </main>
    );
  }

  const { node, wrap } = info;
  const backupsCount = wrap?.control_center?.backups?.length || 0;
  const probedText = wrap?.probed_at ? ` · 上次探测 ${formatTime(wrap.probed_at)}` : "";

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg">
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "overview" | "backups" | "jobs")}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {/* Sticky Node Header */}
        <header className="shrink-0 border-b border-border bg-surface px-4 pt-3 sm:px-5 sm:pt-3.5">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-[18px] font-semibold leading-tight text-text">
                  {node.name}
                </h1>
                <Badge variant={info.overallKind}>{info.overallLabel}</Badge>
                {info.hasControl && <Badge variant="chip">控制中心</Badge>}
                {info.hasClient && <Badge variant="chip">客户端</Badge>}
              </div>
              <p className="mt-1 truncate font-mono text-[12px] text-text-muted tabular">
                {node.id} · {node.ssh.user}@{node.ssh.host}:{node.ssh.port}
                {probedText}
              </p>
              {node.note && (
                <p className="mt-1 max-w-[70ch] text-[12.5px] text-text-muted">{node.note}</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                loading={info.isProbing}
                onClick={() => onProbe(node.id)}
              >
                {!info.isProbing && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                {info.isProbing ? "探测中…" : "探测"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => onEdit(node)}>
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">编辑</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={`更多主机操作：${node.name}`}>
                    <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => onProbe(node.id)}>
                    <RefreshCw className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
                    重新探测状态
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={testingSSH} onSelect={() => onTestSSH(node.id)}>
                    <Terminal className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
                    {testingSSH ? "正在测试 SSH…" : "测试 SSH 连通性"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onEdit(node)}>
                    <Edit3 className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
                    编辑节点配置
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem danger onSelect={() => onDelete(node)}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    删除节点…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <TabsList className="mt-2 gap-2">
            <TabsTrigger value="overview">运行与更新</TabsTrigger>
            <TabsTrigger value="backups">
              <span>备份与版本</span>
              {backupsCount > 0 && (
                <span className="rounded-full bg-surface-sub px-1.5 py-0 text-[11px] text-text-muted tabular">
                  {backupsCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="jobs">
              <span>本机任务</span>
              {nodeJobs.length > 0 && (
                <span className="rounded-full bg-surface-sub px-1.5 py-0 text-[11px] text-text-muted tabular">
                  {nodeJobs.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </header>

        {/* Scrollable Inspector Content */}
        <div className="@container min-h-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="mx-auto flex max-w-[980px] flex-col gap-4">
            {/* Diagnostic banners */}
            {info.probeErr && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-danger">探测失败原因</span>
                    {wrap?.stale_snapshot && wrap?.last_ok_at && (
                      <span className="text-[12px] text-text-muted tabular">
                        下方保留上次成功快照（{formatTime(wrap.last_ok_at)}）供参考
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 break-words text-[12.5px] text-text">
                    {info.probeErr}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    loading={info.isProbing}
                    onClick={() => onProbe(node.id)}
                  >
                    {!info.isProbing && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                    重试探测
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={testingSSH}
                    onClick={() => onTestSSH(node.id)}
                  >
                    测试 SSH
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => copyText(info.probeErr, "已复制错误信息")}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    复制
                  </Button>
                </div>
              </div>
            )}

            {sshTest && (
              <div
                className={cn(
                  "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3",
                  sshTest.ok
                    ? "border-ok-border bg-ok-soft"
                    : "border-danger-border bg-danger-soft"
                )}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className={cn(
                      "text-[13px] font-semibold",
                      sshTest.ok ? "text-ok" : "text-danger"
                    )}
                  >
                    {sshTest.summary}（{formatTime(sshTest.testedAt)}）
                  </div>
                  <div className="mt-0.5 break-words text-[12.5px] text-text">
                    {sshTest.details}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      copyText(`${sshTest.summary}: ${sshTest.details}`, "已复制诊断结果")
                    }
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    复制
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => onDismissSSHTest(node.id)}
                    aria-label="关闭诊断提示"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            )}

            {/* Tab 1: Overview */}
            <TabsContent value="overview" className="flex flex-col gap-4">
              {info.hasControl && (
                <ControlCenterSection
                  info={info}
                  upstream={upstream}
                  selection={controlSelection}
                  onSelectionChange={onControlSelectionChange}
                  onUpgrade={() => onUpgradeControl(node, controlSelection)}
                  onOpenRollback={() => onOpenRollback(node)}
                />
              )}

              {info.hasClient && (
                <ClientSection
                  info={info}
                  onUpgrade={() => onUpgradeClient(node)}
                  onOpenVersionDialog={() => onOpenClientVer(node)}
                />
              )}
            </TabsContent>

            {/* Tab 2: Backups & Versions */}
            <TabsContent value="backups" className="flex flex-col gap-4">
              {info.hasControl && (
                <section className="overflow-hidden rounded-xl border border-border bg-surface">
                  <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                    <h2 className="text-[14px] font-semibold text-text">
                      控制中心备份点（{backupsCount}）
                    </h2>
                  </div>
                  {(wrap?.control_center?.backups || []).length === 0 ? (
                    <div className="px-4 py-8 text-center text-[13px] text-text-muted">
                      暂未检测到控制中心历史备份标签（执行过更新或探测后可见）。
                    </div>
                  ) : (
                    <div className="divide-y divide-border-subtle">
                      {(wrap?.control_center?.backups || []).map((b) => {
                        const hasSvcs = Boolean(b.services?.length);
                        return (
                          <div
                            key={b.timestamp}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[13px] font-semibold text-text">
                                  backup-{b.timestamp}
                                </span>
                                <Badge variant="chip">
                                  {b.data_file ? `含数据 ${formatBytes(b.data_size)}` : "仅镜像"}
                                </Badge>
                              </div>
                              <div className="mt-0.5 text-[12px] text-text-muted">
                                {hasSvcs
                                  ? `镜像：${b.services.join("、")}`
                                  : "无镜像标签（仅存在数据归档）"}
                              </div>
                            </div>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={!hasSvcs}
                              onClick={() => onOpenRollback(node, b.timestamp)}
                            >
                              <History className="h-3.5 w-3.5" aria-hidden="true" />
                              回滚至此
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {info.hasClient && (
                <ClientVersionsSection
                  info={info}
                  upstream={upstream}
                  onSelectVersion={(ver, forceCheck) => onOpenClientVer(node, ver, forceCheck)}
                  onOpenManual={() => onOpenClientVer(node)}
                />
              )}
            </TabsContent>

            {/* Tab 3: Node Jobs */}
            <TabsContent value="jobs">
              <section className="overflow-hidden rounded-xl border border-border bg-surface">
                <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                  <h2 className="text-[14px] font-semibold text-text">
                    本机任务记录（{nodeJobs.length}）
                  </h2>
                </div>
                {nodeJobs.length === 0 ? (
                  <div className="px-4 py-8 text-center text-[13px] text-text-muted">
                    暂无涉及该主机的任务记录。
                  </div>
                ) : (
                  <div className="divide-y divide-border-subtle">
                    {nodeJobs.map((job) => {
                      const tone =
                        job.status === "success"
                          ? "ok"
                          : job.status === "failed"
                          ? "danger"
                          : "info";
                      const label =
                        job.status === "success"
                          ? "成功"
                          : job.status === "failed"
                          ? "失败"
                          : "执行中";
                      const dur = formatDuration(job.created_at, job.finished_at);
                      return (
                        <div
                          key={job.id}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13px] font-medium text-text">
                                {job.title}
                              </span>
                              <Badge variant={tone}>{label}</Badge>
                            </div>
                            <div className="mt-0.5 text-[12px] text-text-muted tabular">
                              {formatTime(job.created_at)}
                              {dur ? ` · ${dur}` : ""} · <span className="font-mono">{job.id}</span>
                            </div>
                          </div>
                          <Button variant="outline" size="sm" onClick={() => onOpenJob(job)}>
                            <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />
                            查看日志
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </TabsContent>
          </div>
        </div>
      </Tabs>
    </main>
  );
}

function ControlCenterSection({
  info,
  upstream,
  selection,
  onSelectionChange,
  onUpgrade,
  onOpenRollback,
}: {
  info: HostAnalysis;
  upstream: UpstreamSnapshot | null;
  selection: ControlSelection;
  onSelectionChange: (next: ControlSelection) => void;
  onUpgrade: () => void;
  onOpenRollback: () => void;
}) {
  const { node, wrap } = info;
  const cc = node.control_center;
  const probe = wrap?.control_center;
  const modeLabel =
    cc?.image_mode === "registry_proxy"
      ? `Registry 反代 (${cc.registry_proxy})`
      : "官方镜像流式推送";

  const selectedSet = new Set(selection.services);
  const toggleSvc = (svc: (typeof ALL_CONTROL_SERVICES)[number], checked: boolean) => {
    const next = new Set(selectedSet);
    if (checked) next.add(svc);
    else next.delete(svc);
    onSelectionChange({
      ...selection,
      services: ALL_CONTROL_SERVICES.filter((s) => next.has(s)),
    });
  };

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold text-text">控制中心（4 容器）</h2>
          <Badge variant="chip">{modeLabel}</Badge>
          <Badge variant="chip">{cc?.platform || "linux/amd64"}</Badge>
        </div>
        <Button variant="ghost" size="sm" onClick={onOpenRollback}>
          <History className="h-3.5 w-3.5" aria-hidden="true" />
          回滚备份 ({probe?.backups?.length || 0})
        </Button>
      </div>

      {cc && (
        <div className="border-b border-border-subtle bg-surface-sub px-4 py-1.5 font-mono text-[12px] text-text-muted">
          {cc.compose_dir} · 备份目录 {cc.backup_dir}（保留 {cc.backup_keep ?? 7} 份）
        </div>
      )}

      {/* 2x2 Service Matrix (hairline grid, zero nested cards) */}
      <div className="grid grid-cols-1 divide-y divide-border-subtle sm:grid-cols-2 sm:divide-y-0">
        {ALL_CONTROL_SERVICES.map((svc, idx) => {
          const cur = probe?.services?.[svc];
          const up = upstream?.images?.[svc];
          const curVer = fmtVer(cur?.container_version || cur?.image_version);
          const upVer = up?.version ? fmtVer(up.version) : up?.error ? "查询失败" : "—";
          const stateText = cur?.container_state || (info.isProbing ? "探测中" : "待探测");
          const isRunning = stateText === "running";
          const hasUpdate =
            cc?.image_mode === "controller_push" &&
            Boolean(up?.config_digest && cur?.image_id && cur.image_id !== up.config_digest);
          const isUpToDate =
            cc?.image_mode === "controller_push" &&
            Boolean(
              up?.config_digest && cur?.image_id && cur.image_id === up.config_digest && isRunning
            );

          let badgeEl = (
            <Badge variant={info.isProbing ? "info" : "neutral"}>
              {info.isProbing ? "探测中" : "待探测"}
            </Badge>
          );
          if (cur) {
            if (!isRunning) badgeEl = <Badge variant="danger">{stateText}</Badge>;
            else if (hasUpdate) badgeEl = <Badge variant="warn">可更新</Badge>;
            else if (isUpToDate) badgeEl = <Badge variant="ok">已最新</Badge>;
            else badgeEl = <Badge variant="info">运行中</Badge>;
          }

          let digestText = `容器: ${cur?.container_name || `netbird-${svc}`}`;
          if (up?.error) digestText = `查询错误: ${up.error}`;
          else if (up?.config_digest && cur?.image_id) {
            const upShort = shortDigest(up.config_digest);
            const curShort = shortDigest(cur.image_id);
            digestText =
              cur.image_id === up.config_digest
                ? `摘要一致 · ${upShort}`
                : `本地 ${curShort} → 官方 ${upShort}`;
          } else if (up?.config_digest) {
            digestText = `官方摘要: ${shortDigest(up.config_digest)}`;
          }

          return (
            <div
              key={svc}
              className={cn(
                "flex flex-col gap-1 px-4 py-2.5 transition-colors",
                idx % 2 === 1 && "sm:border-l sm:border-border-subtle",
                idx >= 2 && "sm:border-t sm:border-border-subtle",
                !isRunning && cur && "bg-danger-soft/45",
                isRunning && hasUpdate && "bg-warn-soft/50"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13.5px] font-semibold text-text">
                  <Checkbox
                    checked={selectedSet.has(svc)}
                    onCheckedChange={(v) => toggleSvc(svc, Boolean(v))}
                  />
                  <span>{svc}</span>
                </label>
                {badgeEl}
              </div>

              <div className="flex items-baseline gap-2.5 pl-6 tabular">
                <span className="text-[14px] font-semibold text-text">{curVer}</span>
                <span className="text-[12px] text-text-muted">最新 {upVer}</span>
              </div>

              <div
                className="truncate pl-6 font-mono text-[12px] text-text-muted"
                title={digestText}
              >
                {digestText}
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer: risk checkboxes with proper cursor-pointer + Upgrade CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-sub px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-4">
          <Tooltip>
            <TooltipTrigger asChild>
              <label
                className={cn(
                  "inline-flex cursor-pointer select-none items-center gap-2 text-[12.5px] transition-colors",
                  selection.allowSkew ? "font-medium text-warn" : "text-text-muted hover:text-text"
                )}
              >
                <Checkbox
                  checked={selection.allowSkew}
                  onCheckedChange={(v) =>
                    onSelectionChange({ ...selection, allowSkew: Boolean(v) })
                  }
                />
                <span>允许核心组件版本差异</span>
              </label>
            </TooltipTrigger>
            <TooltipContent>
              仅在明确知晓风险时开启；跳过 management / signal / relay 版本一致性校验
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <label
                className={cn(
                  "inline-flex cursor-pointer select-none items-center gap-2 text-[12.5px] transition-colors",
                  selection.force ? "font-medium text-warn" : "text-text-muted hover:text-text"
                )}
              >
                <Checkbox
                  checked={selection.force}
                  onCheckedChange={(v) =>
                    onSelectionChange({ ...selection, force: Boolean(v) })
                  }
                />
                <span>强制重建</span>
              </label>
            </TooltipTrigger>
            <TooltipContent>
              即使镜像摘要相同，也会重新推送/拉取并重建容器且生成新备份
            </TooltipContent>
          </Tooltip>
        </div>

        <Button
          variant={info.controlUpdates > 0 || selection.force ? "primary" : "outline"}
          size="sm"
          onClick={onUpgrade}
        >
          更新控制中心
        </Button>
      </div>
    </section>
  );
}

function ClientSection({
  info,
  onUpgrade,
  onOpenVersionDialog,
}: {
  info: HostAnalysis;
  onUpgrade: () => void;
  onOpenVersionDialog: () => void;
}) {
  const { node, wrap } = info;
  const cl = node.client;
  const p = wrap?.client;
  const modeLabel = cl?.download_mode === "direct" ? "海外直连 APT" : "离线推送 · 免代理";
  const installLabel =
    cl?.install_mode === "apt"
      ? "强制 APT/.deb"
      : cl?.install_mode === "script"
      ? "强制二进制包"
      : "自动检测";

  const cells: { label: string; value: string; className?: string }[] = [
    {
      label: "当前 CLI 版本",
      value: fmtVer(p?.cli_version),
      className: info.clientUpdate ? "text-warn" : "",
    },
    { label: "官方最新版本", value: fmtVer(info.clientLatest) },
    {
      label: "系统 / 架构",
      value: p ? `${p.arch} · ${p.os_pretty || p.os_id || "linux"}` : "—",
    },
    {
      label: "服务状态",
      value: p?.service_active || "—",
      className: p ? (p.service_active !== "active" ? "text-danger" : "text-ok") : "",
    },
    {
      label: "Daemon 版本",
      value: p?.daemon_version ? fmtVer(p.daemon_version) : "—",
      className: p?.version_mismatch ? "text-warn" : "",
    },
    { label: "NetBird IP", value: p?.netbird_ip || "—", className: "font-mono" },
    { label: "FQDN", value: p?.fqdn || "—", className: "font-mono" },
    {
      label: "控制面连通",
      value:
        p && (p.management_connected !== null || p.signal_connected !== null)
          ? `Mgmt ${p.management_connected ? "已连" : "断开"} · Sig ${
              p.signal_connected ? "已连" : "断开"
            }`
          : "—",
      className:
        p?.management_connected === false
          ? "text-danger"
          : p?.management_connected
          ? "text-ok"
          : "",
    },
  ];

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold text-text">Linux 客户端</h2>
          <Badge variant="chip">{modeLabel}</Badge>
          <Badge variant="chip">{installLabel}</Badge>
          {cl?.detach !== false && <Badge variant="chip">脱离 SSH 执行</Badge>}
        </div>
        <Button variant="ghost" size="sm" onClick={onOpenVersionDialog}>
          指定版本 / 回滚
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 @[760px]:grid-cols-4">
        {cells.map((cell, idx) => (
          <div
            key={cell.label}
            className={cn(
              "flex min-w-0 flex-col gap-0.5 px-4 py-2 border-border-subtle",
              idx > 0 && "border-t sm:border-t-0",
              idx >= 2 && "sm:border-t",
              idx % 2 === 1 && "sm:border-l",
              idx < 4 && "@[760px]:border-t-0",
              idx >= 4 && "@[760px]:border-t",
              idx % 4 === 0 && "@[760px]:border-l-0",
              idx % 4 !== 0 && "@[760px]:border-l"
            )}
          >
            <span className="text-[12px] text-text-muted">{cell.label}</span>
            <span
              className={cn("truncate text-[13px] font-medium text-text tabular", cell.className)}
              title={cell.value}
            >
              {cell.value}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-sub px-4 py-2.5">
        <span className="text-[12px] text-text-muted">
          {p?.has_systemd_run
            ? "支持 systemd-run 脱离会话防断网"
            : "回退使用 nohup setsid 后台执行"}
        </span>
        <Button variant={info.clientUpdate ? "primary" : "outline"} size="sm" onClick={onUpgrade}>
          升级客户端
        </Button>
      </div>
    </section>
  );
}

function ClientVersionsSection({
  info,
  upstream,
  onSelectVersion,
  onOpenManual,
}: {
  info: HostAnalysis;
  upstream: UpstreamSnapshot | null;
  onSelectVersion: (ver: string, forceCheck: boolean) => void;
  onOpenManual: () => void;
}) {
  const arch = info.wrap?.client?.arch || "amd64";
  const versions = upstream?.apt?.[arch]?.versions || [];
  const curNorm = normVer(info.wrap?.client?.cli_version);
  const visibleVersions = pickClientVersions(versions, info.wrap?.client?.cli_version, 7);

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <h2 className="text-[14px] font-semibold text-text">客户端历史版本（{arch}）</h2>
        <Button variant="ghost" size="sm" onClick={onOpenManual}>
          手动输入版本
        </Button>
      </div>
      {visibleVersions.length === 0 ? (
        <div className="px-4 py-8 text-center text-[13px] text-text-muted">
          暂未获取到 {arch} 官方 APT 版本列表，可使用右上角手动指定版本号。
        </div>
      ) : (
        <>
          <div className="divide-y divide-border-subtle">
            {visibleVersions.map((item) => {
              const isCurrent = Boolean(curNorm && normVer(item.version) === curNorm);
              return (
                <div
                  key={item.version}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-text tabular">
                        {fmtVer(item.version)}
                      </span>
                      {isCurrent && <Badge variant="ok">当前安装</Badge>}
                    </div>
                    <div className="text-[12px] text-text-muted tabular">
                      {arch} · {formatBytes(item.size)}
                    </div>
                  </div>
                  <Button
                    variant={isCurrent ? "ghost" : "outline"}
                    size="sm"
                    onClick={() => onSelectVersion(item.version, isCurrent)}
                  >
                    {isCurrent ? "重装" : "切换至此"}
                  </Button>
                </div>
              );
            })}
          </div>
          {versions.length > visibleVersions.length && (
            <div className="border-t border-border-subtle bg-surface-sub px-4 py-2 text-[12px] text-text-muted">
              仅展示最近 7 个历史版本（除当前版本），如需其他版本可点击右上角「手动输入版本」。
            </div>
          )}
        </>
      )}
    </section>
  );
}
