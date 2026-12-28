import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { LogStatusState } from "@/hooks/useJobStream";
import type { JobMeta } from "@/types/api";
import { cn, copyText, formatDuration, formatTime, writePref } from "@/lib/utils";

interface LogDrawerProps {
  open: boolean;
  isDesktop: boolean;
  width: number;
  expanded: boolean;
  tab: "log" | "history";
  jobs: JobMeta[];
  activeJobId: string | null;
  activeJobTitle: string;
  logLines: string[];
  logStatus: LogStatusState;
  isDisconnected: boolean;
  refreshingJobs: boolean;
  onOpenChange: (open: boolean) => void;
  onWidthChange: (w: number) => void;
  onToggleExpand: () => void;
  onTabChange: (t: "log" | "history") => void;
  onSelectJob: (job: JobMeta) => void;
  onRefreshJobs: () => void;
  onReconnect: () => void;
  onClearLog: () => void;
}

function classifyLogLine(body: string): string {
  if (/任务失败|失败:|❌|\[error\]|ERROR|Traceback/i.test(body)) return "nb-log-err";
  if (/^====|^────|^\[\d+\/\d+\]|^▶ /.test(body)) return "nb-log-stage";
  if (/升级流程完成|全部完成|🎉|已更新|\[跳过\]|backup-\d{8}/.test(body)) return "nb-log-ok";
  if (/警告|WARN|重连|中断|回滚/.test(body)) return "nb-log-warn";
  if (/^\[stderr\]/.test(body)) return "nb-log-stderr";
  return "";
}

function LogDrawerInner({
  expanded,
  tab,
  jobs,
  activeJobId,
  activeJobTitle,
  logLines,
  logStatus,
  isDisconnected,
  refreshingJobs,
  isDesktop,
  onOpenChange,
  onToggleExpand,
  onTabChange,
  onSelectJob,
  onRefreshJobs,
  onReconnect,
  onClearLog,
}: Omit<LogDrawerProps, "open" | "width" | "onWidthChange">) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const termRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (autoScroll && tab === "log" && termRef.current) {
      termRef.current.scrollTop = termRef.current.scrollHeight;
    }
  }, [logLines, autoScroll, tab]);

  async function handleCopy() {
    await copyText(logLines.join("\n"), "日志已复制");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => onTabChange(v as "log" | "history")}
      className="flex h-full min-h-0 flex-col bg-surface"
    >
      {/* Drawer Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-sub px-2.5">
        <TabsList className="h-full gap-0.5">
          <TabsTrigger value="log" className="h-full py-0 text-[12.5px]">
            当前日志
          </TabsTrigger>
          <TabsTrigger value="history" className="h-full py-0 text-[12.5px]">
            <span>任务历史</span>
            <span className="rounded-full bg-surface border border-border-subtle px-1.5 py-0 text-[10.5px] text-text-muted tabular">
              {jobs.length}
            </span>
          </TabsTrigger>
        </TabsList>

        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onRefreshJobs}
                loading={refreshingJobs}
                aria-label="刷新任务列表"
              >
                {!refreshingJobs && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新任务列表</TooltipContent>
          </Tooltip>

          {isDesktop && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onToggleExpand}
                  aria-label={expanded ? "还原日志栏宽度" : "加宽日志栏"}
                >
                  {expanded ? (
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{expanded ? "还原宽度" : "加宽日志栏"}</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onOpenChange(false)}
                aria-label="收起日志栏"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>收起日志栏 (`)</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Tab: Active Log */}
      <TabsContent value="log" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-col gap-2 border-b border-border-subtle bg-surface px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span
              className="min-w-0 truncate text-[12.5px] font-medium text-text"
              title={activeJobTitle || "未选择任务"}
            >
              {activeJobTitle || "未选择任务"}
            </span>
            <Badge variant={logStatus.tone}>{logStatus.label}</Badge>
          </div>
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11.5px] text-text-muted cursor-pointer select-none">
              <Switch checked={autoScroll} onCheckedChange={setAutoScroll} />
              <span>自动滚动</span>
            </label>
            <div className="flex items-center gap-1">
              {isDisconnected && (
                <Button variant="outline" size="sm" onClick={onReconnect} className="h-6.5 px-2 text-[11.5px]">
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  重连
                </Button>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6.5 w-6.5"
                    disabled={logLines.length === 0}
                    onClick={handleCopy}
                    aria-label="复制日志"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-ok" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>复制全部日志</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6.5 w-6.5"
                    disabled={logLines.length === 0}
                    onClick={onClearLog}
                    aria-label="清屏"
                  >
                    <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>清屏（不删除服务器日志）</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>

        <div
          ref={termRef}
          tabIndex={0}
          aria-label="执行日志输出"
          className="nb-terminal min-h-0 flex-1 overflow-y-auto px-3 py-2.5 font-mono text-[12px] leading-[1.6]"
        >
          {logLines.length === 0 ? (
            <div className="py-6 text-center font-sans text-[12.5px] text-slate-400">
              {activeJobId
                ? "当前视图无日志内容，可切换至「任务历史」重新载入。"
                : "发起升级/回滚后，或从「任务历史」选择任意任务即可查看日志。"}
            </div>
          ) : (
            logLines.map((raw, idx) => {
              const m = raw.match(/^(\[\d{2}:\d{2}:\d{2}\]\s*)(.*)$/);
              const body = m ? m[2] : raw;
              const cls = classifyLogLine(body);
              return (
                <div key={idx} className={cn("whitespace-pre-wrap break-words", cls)}>
                  {m ? (
                    <>
                      <span className="nb-log-ts">{m[1]}</span>
                      {m[2]}
                    </>
                  ) : (
                    raw
                  )}
                </div>
              );
            })
          )}
        </div>
      </TabsContent>

      {/* Tab: Job History */}
      <TabsContent value="history" className="min-h-0 flex-1 overflow-y-auto p-2">
        {jobs.length === 0 ? (
          <div className="py-10 text-center text-[12.5px] text-text-muted">暂无历史任务</div>
        ) : (
          <ul className="flex flex-col gap-1">
            {jobs.map((job) => {
              const isActive = activeJobId === job.id;
              const tone =
                job.status === "success" ? "ok" : job.status === "failed" ? "danger" : "info";
              const statusLabel =
                job.status === "success" ? "成功" : job.status === "failed" ? "失败" : "执行中";
              const dur = formatDuration(job.created_at, job.finished_at);
              const metaText = dur
                ? `${formatTime(job.created_at)} · ${dur}`
                : `${formatTime(job.created_at)} · 进行中`;

              return (
                <li key={job.id}>
                  <button
                    type="button"
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => onSelectJob(job)}
                    className={cn(
                      "flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer",
                      isActive
                        ? "border-brand bg-brand-soft"
                        : "border-border-subtle bg-surface hover:border-border hover:bg-surface-sub"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-[12.5px] font-medium leading-snug text-text">
                        {job.title}
                      </span>
                      <Badge variant={tone}>{statusLabel}</Badge>
                    </div>
                    <span className="text-[11px] text-text-muted tabular">{metaText}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </TabsContent>
    </Tabs>
  );
}

export function LogDrawer(props: LogDrawerProps) {
  const dragRef = useRef<{ pointerId: number; startX: number; startW: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  if (!props.isDesktop) {
    return (
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent
          hideClose
          aria-describedby={undefined}
          className="left-auto right-0 top-0 h-dvh max-h-dvh w-[min(94vw,460px)] translate-x-0 translate-y-0 rounded-none rounded-l-xl border-y-0 border-r-0"
        >
          <DialogTitle className="sr-only">执行日志与任务历史</DialogTitle>
          <div className="h-full min-h-0 overflow-hidden">
            <LogDrawerInner {...props} />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const effectiveWidth = props.expanded ? 640 : props.width;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startW: effectiveWidth };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    e.preventDefault();
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    const maxW = Math.min(760, Math.round(window.innerWidth * 0.52));
    const next = Math.max(340, Math.min(maxW, Math.round(dragRef.current.startW + (dragRef.current.startX - e.clientX))));
    props.onWidthChange(next);
  };

  const stopDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    writePref("nbtool.logDrawerWidth", effectiveWidth);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const maxW = Math.min(760, Math.round(window.innerWidth * 0.52));
      const delta = e.key === "ArrowLeft" ? 28 : -28;
      const next = Math.max(340, Math.min(maxW, effectiveWidth + delta));
      props.onWidthChange(next);
      writePref("nbtool.logDrawerWidth", next);
    }
  };

  return (
    <AnimatePresence initial={false}>
      {props.open && (
        <motion.aside
          key="right-log-drawer"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: effectiveWidth, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={
            dragging
              ? { duration: 0 }
              : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
          }
          className="relative flex min-h-0 shrink-0 overflow-hidden border-l border-border bg-surface"
        >
          {/* Left edge drag resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整日志栏宽度"
            tabIndex={0}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={stopDrag}
            onPointerCancel={stopDrag}
            onLostPointerCapture={stopDrag}
            onKeyDown={handleKeyDown}
            className={cn(
              "group absolute bottom-0 left-0 top-0 z-10 w-1.5 cursor-col-resize select-none transition-colors hover:bg-brand/40",
              dragging && "bg-brand/60"
            )}
          />
          <div className="h-full min-h-0 w-full" style={{ minWidth: effectiveWidth }}>
            <LogDrawerInner {...props} />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
