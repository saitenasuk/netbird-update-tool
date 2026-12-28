import {
  ArrowUpCircle,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FleetAnalysis } from "@/lib/fleet";
import type { ProbeProgress } from "@/hooks/useProbeStream";
import type { ThemeMode, UpstreamSnapshot } from "@/types/api";
import { cn, fmtVer, formatTime } from "@/lib/utils";

interface TopBarProps {
  version: string;
  upstream: UpstreamSnapshot | null;
  fleet: FleetAnalysis;
  probeProgress: ProbeProgress;
  sidebarOpen: boolean;
  logDrawerOpen: boolean;
  refreshing: boolean;
  authEnabled: boolean;
  themeMode: ThemeMode;
  onToggleSidebar: () => void;
  onToggleLogDrawer: () => void;
  onRefresh: () => void;
  onOpenKeys: () => void;
  onAddNode: () => void;
  onUpgradeAll: () => void;
  onCycleTheme: () => void;
  onLogout: () => void;
}

export function TopBar({
  version,
  upstream,
  fleet,
  probeProgress,
  sidebarOpen,
  logDrawerOpen,
  refreshing,
  authEnabled,
  themeMode,
  onToggleSidebar,
  onToggleLogDrawer,
  onRefresh,
  onOpenKeys,
  onAddNode,
  onUpgradeAll,
  onCycleTheme,
  onLogout,
}: TopBarProps) {
  const nb = upstream?.releases?.netbird;
  const db = upstream?.releases?.dashboard;
  const nbVer = nb?.version ? fmtVer(nb.version) : nb?.error ? "失败" : "—";
  const dbVer = db?.version ? fmtVer(db.version) : db?.error ? "失败" : "—";
  const checkedTip = upstream?.checked_at
    ? `官方源检测于 ${formatTime(upstream.checked_at)}`
    : "点击刷新可检测最新官方版本";

  const hasNodes = fleet.hostInfos.length > 0;
  const runningJob = fleet.runningJob;
  const latestJob = runningJob || null;

  const ThemeIcon = themeMode === "light" ? Sun : themeMode === "dark" ? Moon : Monitor;
  const themeLabel =
    themeMode === "light"
      ? "主题：浅色（点击切换为深色）"
      : themeMode === "dark"
      ? "主题：深色（点击跟随系统）"
      : "主题：跟随系统（点击切换为浅色）";

  return (
    <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3">
      {/* Left: sidebar toggle + brand + upstream versions */}
      <div className="flex min-w-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleSidebar}
              aria-label={sidebarOpen ? "收起主机侧边栏" : "展开主机侧边栏"}
              aria-expanded={sidebarOpen}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{sidebarOpen ? "收起主机侧边栏 ([)" : "展开主机侧边栏 ([)"}</TooltipContent>
        </Tooltip>

        <div className="flex items-center gap-2 pr-1">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft border border-info-border text-brand-text">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </div>
          <span className="truncate text-[14px] font-semibold tracking-tight text-text">
            NetBird 更新台
          </span>
          {version && (
            <span className="hidden rounded bg-surface-sub px-1.5 py-0.5 text-[11px] font-medium text-text-muted tabular sm:inline-block">
              v{version}
            </span>
          )}
        </div>

        <span className="hidden h-4 w-px bg-border lg:inline-block" aria-hidden="true" />

        <Tooltip>
          <TooltipTrigger asChild>
            <div className="hidden items-center gap-1.5 lg:flex">
              <a
                href={nb?.url || "https://github.com/netbirdio/netbird/releases"}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-sub px-2 py-0.5 text-[12px] text-text-muted transition-colors hover:border-border hover:text-text"
              >
                <span>NetBird</span>
                <strong className="font-semibold text-text tabular">{nbVer}</strong>
                <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
              </a>
              <a
                href={db?.url || "https://github.com/netbirdio/dashboard/releases"}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-sub px-2 py-0.5 text-[12px] text-text-muted transition-colors hover:border-border hover:text-text"
              >
                <span>Dashboard</span>
                <strong className="font-semibold text-text tabular">{dbVer}</strong>
                <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
              </a>
            </div>
          </TooltipTrigger>
          <TooltipContent>{checkedTip}</TooltipContent>
        </Tooltip>
      </div>

      {/* Right: probe indicator + log drawer toggle + actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        {probeProgress.active && (
          <div
            role="status"
            aria-live="polite"
            className="hidden items-center gap-1.5 rounded-full border border-info-border bg-info-soft px-2.5 py-1 text-[11.5px] font-medium text-info tabular md:inline-flex"
          >
            <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
            <span>
              探测中 {probeProgress.done}/{probeProgress.total}
            </span>
          </div>
        )}

        <Button
          variant={logDrawerOpen ? "secondary" : runningJob ? "outline" : "ghost"}
          size="sm"
          onClick={onToggleLogDrawer}
          aria-expanded={logDrawerOpen}
          className={cn(
            "gap-1.5",
            runningJob && "border-info-border bg-info-soft text-info hover:bg-info-soft",
            logDrawerOpen && !runningJob && "border-border bg-surface-sub text-text"
          )}
        >
          {runningJob ? (
            <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {latestJob ? "任务执行中" : "执行日志"}
          </span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={onRefresh}
          loading={refreshing}
          aria-label="刷新检测"
          title="刷新官方源并重新流式探测全部节点 (R)"
        >
          {!refreshing && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          <span className="hidden md:inline">{refreshing ? "刷新中…" : "刷新检测"}</span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenKeys}
          aria-label="SSH 密钥"
          className="hidden sm:inline-flex"
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">SSH 密钥</span>
        </Button>

        <Button variant="outline" size="sm" onClick={onAddNode} aria-label="添加节点">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden lg:inline">添加节点</span>
        </Button>

        <Button
          variant={fleet.totalUpdates > 0 && !runningJob ? "primary" : "secondary"}
          size="sm"
          disabled={!hasNodes || Boolean(runningJob)}
          onClick={onUpgradeAll}
          className="hidden sm:inline-flex"
        >
          {runningJob ? (
            <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>
            {runningJob
              ? "升级中…"
              : fleet.totalUpdates > 0
              ? `一键升级 (${fleet.totalUpdates})`
              : "一键升级"}
          </span>
        </Button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={onCycleTheme}
              aria-label={themeLabel}
            >
              <ThemeIcon className="h-4 w-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{themeLabel}</TooltipContent>
        </Tooltip>

        {authEnabled && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onLogout}
                aria-label="退出登录"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>退出登录</TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
