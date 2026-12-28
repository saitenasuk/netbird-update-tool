import { useState, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronRight,
  KeyRound,
  Loader2,
  Search,
  Server,
  MonitorSmartphone,
  X,
} from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { FleetAnalysis, HostAnalysis } from "@/lib/fleet";
import type { StatusTone } from "@/types/api";
import { cn, fmtVer } from "@/lib/utils";

export type StatusFilter = "all" | "update" | "error" | "healthy";

interface HostTreeSidebarProps {
  open: boolean;
  isDesktop: boolean;
  onOpenChange: (open: boolean) => void;
  fleet: FleetAnalysis;
  selectedNodeId: string | null;
  statusFilter: StatusFilter;
  searchQuery: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  selectedClients: Set<string>;
  onSelectNode: (nodeId: string) => void;
  onStatusFilterChange: (f: StatusFilter) => void;
  onSearchChange: (q: string) => void;
  onToggleClientSelect: (nodeId: string, checked: boolean) => void;
  onSetAllClientsSelected: (nodeIds: string[], checked: boolean) => void;
  onClearClientSelection: () => void;
  onUpgradeSelected: () => void;
  onUpgradeAllClients: () => void;
  onOpenKeys: () => void;
  onOpenLogDrawer: () => void;
}

const DOT_CLASS: Record<StatusTone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-text-muted/50",
};

const TEXT_TONE_CLASS: Record<StatusTone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  danger: "text-danger",
  info: "text-info",
  neutral: "text-text-muted",
};

function matchesFilters(h: HostAnalysis, statusFilter: StatusFilter, query: string): boolean {
  if (statusFilter === "update" && !h.hasUpdate) return false;
  if (statusFilter === "error" && !h.hasError) return false;
  if (statusFilter === "healthy" && (h.hasError || h.hasUpdate || !h.hasData)) return false;
  const q = query.trim().toLowerCase();
  if (q) {
    const hay = `${h.node.name} ${h.node.id} ${h.node.ssh.host} ${h.node.note || ""} ${
      h.wrap?.client?.netbird_ip || ""
    } ${h.wrap?.client?.fqdn || ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function SidebarInner({
  fleet,
  selectedNodeId,
  statusFilter,
  searchQuery,
  searchInputRef,
  selectedClients,
  onSelectNode,
  onStatusFilterChange,
  onSearchChange,
  onToggleClientSelect,
  onSetAllClientsSelected,
  onClearClientSelection,
  onUpgradeSelected,
  onUpgradeAllClients,
  onOpenKeys,
  onOpenLogDrawer,
  showMobileShortcuts,
}: Omit<HostTreeSidebarProps, "open" | "isDesktop" | "onOpenChange"> & {
  showMobileShortcuts?: boolean;
}) {
  const [controlOpen, setControlOpen] = useState(true);
  const [clientOpen, setClientOpen] = useState(true);
  const [batchMode, setBatchMode] = useState(false);

  const visibleControl = fleet.controlNodes.filter((h) =>
    matchesFilters(h, statusFilter, searchQuery)
  );
  const visibleClients = fleet.clientNodes.filter((h) =>
    matchesFilters(h, statusFilter, searchQuery)
  );

  const allVisibleClientsSelected =
    visibleClients.length > 0 && visibleClients.every((h) => selectedClients.has(h.node.id));
  const someVisibleClientsSelected =
    visibleClients.some((h) => selectedClients.has(h.node.id)) && !allVisibleClientsSelected;

  const hasFilters = statusFilter !== "all" || searchQuery.trim().length > 0;

  // Compact fleet summary strip
  const summary = (() => {
    if (fleet.runningJob) {
      return {
        tone: "bg-info-soft border-info-border text-info",
        icon: <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin shrink-0" aria-hidden="true" />,
        text: "升级任务执行中",
        action: onOpenLogDrawer,
        actionLabel: "看日志",
      };
    }
    if (fleet.errorHosts.length > 0) {
      return {
        tone: "bg-danger-soft border-danger-border text-danger",
        icon: <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        text: `${fleet.errorHosts.length} 台主机异常`,
        action: () => {
          onStatusFilterChange("error");
          if (fleet.errorHosts[0]) onSelectNode(fleet.errorHosts[0].node.id);
        },
        actionLabel: "筛查",
      };
    }
    if (fleet.totalUpdates > 0) {
      return {
        tone: "bg-warn-soft border-warn-border text-warn",
        icon: <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        text: `${fleet.totalUpdates} 项可更新`,
        action: () => {
          onStatusFilterChange("update");
          if (fleet.updateHosts[0]) onSelectNode(fleet.updateHosts[0].node.id);
        },
        actionLabel: "查看",
      };
    }
    return {
      tone: "bg-ok-soft border-ok-border text-ok",
      icon: <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
      text: fleet.hostInfos.length === 0 ? "尚未接入节点" : "全网运行健康",
      action: null,
      actionLabel: "",
    };
  })();

  const filterChips: { id: StatusFilter; label: string; count: number; tone?: string }[] = [
    { id: "all", label: "全部", count: fleet.hostInfos.length },
    {
      id: "update",
      label: "待更",
      count: fleet.updateHosts.length,
      tone: fleet.updateHosts.length > 0 ? "text-warn" : undefined,
    },
    {
      id: "error",
      label: "异常",
      count: fleet.errorHosts.length,
      tone: fleet.errorHosts.length > 0 ? "text-danger" : undefined,
    },
    { id: "healthy", label: "健康", count: fleet.healthyHosts.length },
  ];

  const renderRow = (h: HostAnalysis, context: "control" | "client") => {
    const isSelected = h.node.id === selectedNodeId;
    const verSummary =
      context === "control"
        ? h.controlTotal > 0
          ? `${h.controlRunning}/${h.controlTotal}`
          : "—"
        : h.clientCur
        ? fmtVer(h.clientCur)
        : h.isProbing
        ? "探测中"
        : "—";

    const showCheck = context === "client" && (batchMode || selectedClients.has(h.node.id));

    return (
      <div
        key={`${context}-${h.node.id}`}
        className={cn(
          "group flex items-center gap-1.5 rounded-md px-2 py-1.5 transition-colors",
          isSelected
            ? "bg-brand-soft text-text"
            : "text-text hover:bg-surface-sub"
        )}
      >
        {showCheck && (
          <Checkbox
            checked={selectedClients.has(h.node.id)}
            onCheckedChange={(v) => onToggleClientSelect(h.node.id, Boolean(v))}
            aria-label={`选择客户端 ${h.node.name}`}
            className="mr-0.5"
          />
        )}
        <button
          type="button"
          onClick={() => onSelectNode(h.node.id)}
          aria-current={isSelected ? "true" : undefined}
          className="flex min-w-0 flex-1 flex-col gap-0.5 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="flex min-w-0 items-center gap-1.5">
              {h.isProbing ? (
                <Loader2
                  className="h-3 w-3 shrink-0 text-info motion-safe:animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <span
                  className={cn("h-2 w-2 shrink-0 rounded-full", DOT_CLASS[h.overallKind])}
                  aria-hidden="true"
                />
              )}
              <span
                className={cn(
                  "truncate text-[13px] leading-snug",
                  isSelected ? "font-semibold text-text" : "font-medium text-text"
                )}
              >
                {h.node.name}
              </span>
              {context === "client" && h.hasControl && (
                <span
                  className="shrink-0 rounded bg-surface-sub border border-border-subtle px-1 text-[10px] font-medium text-text-muted"
                  title="同时承载控制中心"
                >
                  控
                </span>
              )}
              {context === "control" && h.hasClient && (
                <span
                  className="shrink-0 rounded bg-surface-sub border border-border-subtle px-1 text-[10px] font-medium text-text-muted"
                  title="同时承载客户端"
                >
                  客
                </span>
              )}
            </span>
            <span
              className={cn(
                "shrink-0 text-[11px] font-medium tabular",
                h.hasError
                  ? "text-danger"
                  : h.hasUpdate
                  ? "text-warn"
                  : TEXT_TONE_CLASS[h.overallKind]
              )}
            >
              {h.hasError ? "异常" : h.hasUpdate ? "可更新" : verSummary}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 pl-3.5 text-[11px] text-text-muted">
            <span className="truncate font-mono">{h.node.ssh.host}</span>
            {(h.hasError || h.hasUpdate) && (
              <span className="shrink-0 tabular">{verSummary}</span>
            )}
          </div>
          {h.probeErr && (
            <div className="truncate pl-3.5 text-[11px] text-danger" title={h.probeErr}>
              {h.probeErr}
            </div>
          )}
        </button>
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Sticky header: status strip + search + filters */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-border-subtle px-3 py-3">
        <div className={cn("flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium", summary.tone)}>
          <span className="flex min-w-0 items-center gap-1.5">
            {summary.icon}
            <span className="truncate">{summary.text}</span>
          </span>
          {summary.action && (
            <button
              type="button"
              onClick={summary.action}
              className="shrink-0 underline-offset-2 hover:underline text-[11.5px] font-semibold cursor-pointer"
            >
              {summary.actionLabel}
            </button>
          )}
        </div>

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-placeholder"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索主机、IP、FQDN…"
            aria-label="搜索主机"
            className="h-8 w-full rounded-md border border-border bg-surface-sub pl-8 pr-7 text-[12.5px] text-text transition-colors hover:border-text-muted/60 focus-visible:border-brand focus-visible:bg-surface"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-text-muted hover:text-text cursor-pointer"
              aria-label="清除搜索"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1" role="group" aria-label="按状态筛选">
          {filterChips.map((chip) => {
            const active = statusFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => onStatusFilterChange(chip.id)}
                className={cn(
                  "flex items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                  active
                    ? "border-brand-text bg-brand-soft text-brand-text"
                    : "border-transparent bg-surface-sub text-text-muted hover:border-border hover:text-text"
                )}
              >
                <span>{chip.label}</span>
                <span className={cn("tabular", !active && chip.tone)}>{chip.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable collapsible host tree */}
      <nav
        aria-label="主机树"
        className="flex-1 min-h-0 overflow-y-auto px-2 py-2"
      >
        {/* Group 1: Control Center */}
        <Collapsible open={controlOpen} onOpenChange={setControlOpen} className="mb-2">
          <div className="flex items-center justify-between px-1 py-1">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-[12px] font-semibold text-text-muted transition-colors hover:text-text cursor-pointer"
              >
                <ChevronRight
                  className="collapsible-chevron h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>控制中心</span>
                <span className="tabular text-[11.5px] font-normal text-text-muted">
                  ({visibleControl.length})
                </span>
              </button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="mt-0.5 flex flex-col gap-0.5">
            {visibleControl.length === 0 ? (
              <div className="px-6 py-2 text-[12px] text-text-muted">
                {hasFilters ? "无匹配控制中心" : "尚未添加控制中心"}
              </div>
            ) : (
              visibleControl.map((h) => renderRow(h, "control"))
            )}
          </CollapsibleContent>
        </Collapsible>

        {/* Group 2: Client Nodes */}
        <Collapsible open={clientOpen} onOpenChange={setClientOpen}>
          <div className="flex items-center justify-between gap-1 px-1 py-1">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-[12px] font-semibold text-text-muted transition-colors hover:text-text cursor-pointer"
              >
                <ChevronRight
                  className="collapsible-chevron h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <MonitorSmartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>客户端节点</span>
                <span className="tabular text-[11.5px] font-normal text-text-muted">
                  ({visibleClients.length})
                </span>
              </button>
            </CollapsibleTrigger>
            {fleet.clientNodes.length > 0 && (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  aria-pressed={batchMode}
                  onClick={() => {
                    setBatchMode((m) => !m);
                    setClientOpen(true);
                  }}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                    batchMode
                      ? "bg-brand-soft text-brand-text"
                      : "text-text-muted hover:bg-surface-sub hover:text-text"
                  )}
                >
                  {batchMode ? "完成" : "批量"}
                </button>
              </div>
            )}
          </div>

          <CollapsibleContent className="mt-0.5 flex flex-col gap-0.5">
            {batchMode && visibleClients.length > 0 && (
              <div className="flex items-center justify-between rounded-md bg-surface-sub px-2 py-1.5 mb-0.5">
                <label className="flex items-center gap-2 text-[12px] text-text cursor-pointer select-none">
                  <Checkbox
                    checked={
                      allVisibleClientsSelected
                        ? true
                        : someVisibleClientsSelected
                        ? "indeterminate"
                        : false
                    }
                    onCheckedChange={(v) =>
                      onSetAllClientsSelected(
                        visibleClients.map((h) => h.node.id),
                        Boolean(v)
                      )
                    }
                  />
                  <span>全选当前 ({visibleClients.length})</span>
                </label>
                <button
                  type="button"
                  onClick={onUpgradeAllClients}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand-text hover:underline cursor-pointer"
                >
                  <ArrowUpCircle className="h-3 w-3" aria-hidden="true" />
                  全部升级
                </button>
              </div>
            )}

            {visibleClients.length === 0 ? (
              <div className="px-6 py-2 text-[12px] text-text-muted">
                {hasFilters ? "无匹配客户端" : "尚未添加客户端"}
              </div>
            ) : (
              visibleClients.map((h) => renderRow(h, "client"))
            )}
          </CollapsibleContent>
        </Collapsible>

        {hasFilters && visibleControl.length === 0 && visibleClients.length === 0 && (
          <div className="mt-4 flex flex-col items-center gap-2 px-4 text-center">
            <p className="text-[12.5px] text-text-muted">没有符合筛选条件的主机</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onStatusFilterChange("all");
                onSearchChange("");
              }}
            >
              重置筛选
            </Button>
          </div>
        )}
      </nav>

      {/* Sticky batch bar when clients selected */}
      {selectedClients.size > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-brand-soft px-3 py-2">
          <span className="text-[12px] font-medium text-brand-text tabular">
            已选 {selectedClients.size} 台
          </span>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" onClick={onClearClientSelection}>
              清空
            </Button>
            <Button variant="primary" size="sm" onClick={onUpgradeSelected}>
              批量升级
            </Button>
          </div>
        </div>
      )}

      {/* Mobile shortcuts footer */}
      {showMobileShortcuts && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-surface-sub px-3 py-2">
          <Button variant="ghost" size="sm" onClick={onOpenKeys}>
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            SSH 密钥
          </Button>
          <Button variant="outline" size="sm" onClick={onUpgradeAllClients}>
            升级全部客户端
          </Button>
        </div>
      )}
    </div>
  );
}

export function HostTreeSidebar(props: HostTreeSidebarProps) {
  if (!props.isDesktop) {
    return (
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent
          hideClose
          aria-describedby={undefined}
          className="left-0 top-0 h-dvh max-h-dvh w-[min(86vw,310px)] translate-x-0 translate-y-0 rounded-none rounded-r-xl border-y-0 border-l-0"
        >
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border-subtle px-3">
            <DialogTitle className="text-[14px]">主机导航</DialogTitle>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => props.onOpenChange(false)}
              aria-label="关闭主机导航"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            <SidebarInner
              {...props}
              showMobileShortcuts
              onSelectNode={(nid) => {
                props.onSelectNode(nid);
                props.onOpenChange(false);
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {props.open && (
        <motion.aside
          key="host-tree-sidebar"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 280, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="min-h-0 shrink-0 overflow-hidden border-r border-border bg-surface"
        >
          <div className="h-full w-[280px]">
            <SidebarInner {...props} />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
