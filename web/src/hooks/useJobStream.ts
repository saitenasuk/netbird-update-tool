import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { JobMeta, StatusTone } from "@/types/api";

const SSE_RETRY_DELAYS = [1500, 3000, 5000, 8000, 12000];

export interface LogStatusState {
  label: string;
  tone: StatusTone;
}

interface UseJobStreamOptions {
  onRefreshJobs: () => Promise<void>;
  onProbeFinishedNodes: (nodeIds: string[]) => void;
  onAutoOpenDrawer: () => void;
}

export function useJobStream({
  onRefreshJobs,
  onProbeFinishedNodes,
  onAutoOpenDrawer,
}: UseJobStreamOptions) {
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJobTitle, setActiveJobTitle] = useState<string>("");
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logStatus, setLogStatus] = useState<LogStatusState>({ label: "空闲", tone: "neutral" });
  const [isDisconnected, setIsDisconnected] = useState(false);

  const sseRef = useRef<EventSource | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const renderedCountRef = useRef(0);
  const retryCountRef = useRef(0);
  const activeDoneRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const wasLiveRef = useRef(false);
  const reqTokenRef = useRef(0);

  const stopJobSse = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopJobSse();
    };
  }, [stopJobSse]);

  const openJob = useCallback(
    async (
      jobId: string,
      opts: {
        meta?: JobMeta;
        autoOpenDrawer?: boolean;
        watchCompletion?: boolean;
        isReconnect?: boolean;
      } = {}
    ) => {
      const { meta, autoOpenDrawer = true, watchCompletion = false, isReconnect = false } = opts;
      stopJobSse();
      const token = ++reqTokenRef.current;

      const isSameJob = isReconnect && activeIdRef.current === jobId;
      activeIdRef.current = jobId;
      setActiveJobId(jobId);
      if (meta?.title) setActiveJobTitle(meta.title);
      else if (!isSameJob) setActiveJobTitle(jobId);

      if (autoOpenDrawer) onAutoOpenDrawer();

      // Bug Fix #1: Viewing an already-completed historical job fetches once via HTTP,
      // never opens SSE, never flashes "执行中", and NEVER triggers spurious node re-probing.
      const isKnownCompleted = Boolean(meta && meta.status !== "running" && !watchCompletion);
      if (isKnownCompleted && meta) {
        activeDoneRef.current = true;
        wasLiveRef.current = false;
        setIsDisconnected(false);
        setLogStatus({ label: "载入中", tone: "info" });
        setLogLines([]);
        renderedCountRef.current = 0;

        try {
          const detail = await api.getJob(jobId);
          if (reqTokenRef.current !== token) return;
          const lines = detail.log ? detail.log.split(/\r?\n/) : [];
          while (lines.length && lines[lines.length - 1] === "") lines.pop();
          renderedCountRef.current = lines.length;
          setLogLines(lines);
          setActiveJobTitle(detail.title || meta.title || jobId);
          const ok = detail.status === "success";
          setLogStatus({
            label: ok ? "成功" : detail.status === "failed" ? "失败" : "执行中",
            tone: ok ? "ok" : detail.status === "failed" ? "danger" : "info",
          });
        } catch (err) {
          if (reqTokenRef.current !== token) return;
          setLogLines([`[error] 读取历史日志失败: ${err instanceof Error ? err.message : String(err)}`]);
          setLogStatus({ label: "错误", tone: "danger" });
        }
        return;
      }

      // Live stream path (running job or freshly submitted job with watchCompletion=true)
      activeDoneRef.current = false;
      wasLiveRef.current = watchCompletion || meta?.status === "running";
      setIsDisconnected(false);
      if (!isSameJob) {
        renderedCountRef.current = 0;
        retryCountRef.current = 0;
        setLogLines([]);
      }
      setLogStatus({ label: isSameJob ? "重连中" : "连接中", tone: "info" });

      let seenThisConn = 0;
      const sse = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
      sseRef.current = sse;

      sse.onmessage = (ev) => {
        if (sseRef.current !== sse || reqTokenRef.current !== token) return;
        let payload: { type: string; line?: string; meta?: JobMeta; message?: string };
        try {
          payload = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (payload.type === "log" && typeof payload.line === "string") {
          seenThisConn++;
          if (seenThisConn <= renderedCountRef.current) return;
          renderedCountRef.current = seenThisConn;
          retryCountRef.current = 0;
          const line = payload.line;
          setLogLines((prev) => [...prev, line]);
          setLogStatus({ label: "执行中", tone: "info" });
        } else if (payload.type === "done") {
          activeDoneRef.current = true;
          const doneMeta = payload.meta;
          const ok = doneMeta?.status === "success";
          if (doneMeta?.title) setActiveJobTitle(doneMeta.title);
          setLogStatus({ label: ok ? "成功" : "失败", tone: ok ? "ok" : "danger" });
          setIsDisconnected(false);
          const shouldProbe = wasLiveRef.current && ok && Boolean(doneMeta?.node_ids?.length);
          const shouldRefresh = wasLiveRef.current;
          wasLiveRef.current = false;
          stopJobSse();
          if (shouldRefresh) void onRefreshJobs();
          if (shouldProbe && doneMeta?.node_ids) onProbeFinishedNodes(doneMeta.node_ids);
        } else if (payload.type === "error") {
          activeDoneRef.current = true;
          wasLiveRef.current = false;
          setLogLines((prev) => [...prev, `[error] ${payload.message || "任务流异常"}`]);
          setLogStatus({ label: "错误", tone: "danger" });
          stopJobSse();
        }
      };

      sse.onerror = async () => {
        if (sseRef.current !== sse || activeDoneRef.current || reqTokenRef.current !== token) return;
        sse.close();
        sseRef.current = null;

        try {
          const latest = await api.getJob(jobId);
          if (reqTokenRef.current !== token) return;
          if (latest && latest.status !== "running") {
            activeDoneRef.current = true;
            const lines = (latest.log || "").split(/\r?\n/).filter((l, i, arr) => i < arr.length - 1 || l !== "");
            if (lines.length > renderedCountRef.current) {
              const tail = lines.slice(renderedCountRef.current);
              renderedCountRef.current = lines.length;
              setLogLines((prev) => [...prev, ...tail]);
            }
            const ok = latest.status === "success";
            setLogStatus({ label: ok ? "成功" : "失败", tone: ok ? "ok" : "danger" });
            setIsDisconnected(false);
            const shouldRefresh = wasLiveRef.current;
            const shouldProbe = wasLiveRef.current && ok && Boolean(latest.node_ids?.length);
            wasLiveRef.current = false;
            if (shouldRefresh) void onRefreshJobs();
            if (shouldProbe) onProbeFinishedNodes(latest.node_ids);
            return;
          }
        } catch {
          // retry below
        }

        if (retryCountRef.current < SSE_RETRY_DELAYS.length) {
          const delay = SSE_RETRY_DELAYS[retryCountRef.current];
          retryCountRef.current++;
          setLogStatus({
            label: `连接中断 · 重连中 (${retryCountRef.current}/${SSE_RETRY_DELAYS.length})`,
            tone: "warn",
          });
          retryTimerRef.current = window.setTimeout(() => {
            if (activeIdRef.current === jobId && !activeDoneRef.current) {
              void openJob(jobId, { autoOpenDrawer: false, isReconnect: true, watchCompletion: true });
            }
          }, delay);
        } else {
          setLogStatus({ label: "连接已断开", tone: "warn" });
          setIsDisconnected(true);
        }
      };
    },
    [onAutoOpenDrawer, onProbeFinishedNodes, onRefreshJobs, stopJobSse]
  );

  const reconnect = useCallback(() => {
    if (!activeJobId) return;
    void openJob(activeJobId, { autoOpenDrawer: true, isReconnect: true, watchCompletion: true });
  }, [activeJobId, openJob]);

  const clearLog = useCallback(() => {
    setLogLines([]);
  }, []);

  const resetJobStream = useCallback(() => {
    reqTokenRef.current++;
    stopJobSse();
    activeIdRef.current = null;
    wasLiveRef.current = false;
    activeDoneRef.current = false;
    renderedCountRef.current = 0;
    setActiveJobId(null);
    setActiveJobTitle("");
    setLogLines([]);
    setIsDisconnected(false);
    setLogStatus({ label: "空闲", tone: "neutral" });
  }, [stopJobSse]);

  return {
    activeJobId,
    activeJobTitle,
    logLines,
    logStatus,
    isDisconnected,
    openJob,
    reconnect,
    clearLog,
    stopJobSse,
    resetJobStream,
  };
}
