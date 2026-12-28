import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { NodeConfig, NodeProbeResult } from "@/types/api";

export interface ProbeProgress {
  active: boolean;
  done: number;
  total: number;
}

export function useProbeStream() {
  const [probes, setProbes] = useState<Record<string, NodeProbeResult>>({});
  const [probingNodes, setProbingNodes] = useState<Set<string>>(() => new Set());
  const [probeProgress, setProbeProgress] = useState<ProbeProgress>({
    active: false,
    done: 0,
    total: 0,
  });

  const esRef = useRef<EventSource | null>(null);

  const stopProbeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setProbingNodes(new Set());
    setProbeProgress((prev) => (prev.active ? { active: false, done: 0, total: 0 } : prev));
  }, []);

  useEffect(() => {
    return () => {
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
    };
  }, []);

  const startProbeStream = useCallback(
    (nodes: NodeConfig[], opts?: { subset?: boolean }) => {
      stopProbeStream();
      if (!nodes.length) return;

      const ids = nodes.map((n) => n.id);
      let receivedAny = false;
      setProbingNodes(new Set(ids));
      setProbeProgress({ active: true, done: 0, total: nodes.length });

      const streamUrl = opts?.subset
        ? `/api/probe/stream?node_ids=${encodeURIComponent(ids.join(","))}`
        : "/api/probe/stream";
      const es = new EventSource(streamUrl);
      esRef.current = es;

      es.onmessage = (ev) => {
        let payload: {
          type: string;
          node_id?: string;
          probe?: NodeProbeResult;
          done?: number;
          total?: number;
        };
        try {
          payload = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (payload.type === "start") {
          setProbeProgress({ active: true, done: 0, total: payload.total ?? nodes.length });
        } else if (payload.type === "probe" && payload.node_id && payload.probe) {
          receivedAny = true;
          const nid = payload.node_id;
          const pr = payload.probe;
          setProbes((prev) => ({ ...prev, [nid]: pr }));
          setProbingNodes((prev) => {
            const next = new Set(prev);
            next.delete(nid);
            return next;
          });
          setProbeProgress((prev) => ({
            active: true,
            done: payload.done ?? prev.done + 1,
            total: payload.total ?? prev.total,
          }));
        } else if (payload.type === "done") {
          stopProbeStream();
        }
      };

      es.onerror = async () => {
        if (esRef.current !== es) return;
        stopProbeStream();
        if (!receivedAny) {
          try {
            if (opts?.subset) {
              const results = await Promise.all(
                ids.map((nid) => api.probeNode(nid).catch(() => null))
              );
              setProbes((prev) => {
                const next = { ...prev };
                for (const r of results) if (r) next[r.node_id] = r;
                return next;
              });
            } else {
              const res = await api.probeAll();
              setProbes(res.probes || {});
            }
          } catch (err) {
            toast.error(`探测节点状态失败: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      };
    },
    [stopProbeStream]
  );

  const probeSingle = useCallback(async (nodeId: string, opts?: { silent?: boolean }) => {
    setProbingNodes((prev) => {
      const next = new Set(prev);
      next.add(nodeId);
      return next;
    });
    try {
      const res = await api.probeNode(nodeId);
      setProbes((prev) => ({ ...prev, [nodeId]: res }));
      if (!opts?.silent) {
        if (res.error) toast.error(`探测完成（有异常）: ${res.error}`);
        else toast.success(`节点 ${res.name || nodeId} 探测完成`);
      }
      return res;
    } catch (err) {
      if (!opts?.silent) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
      return null;
    } finally {
      setProbingNodes((prev) => {
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    }
  }, []);

  const removeProbe = useCallback((nodeId: string) => {
    setProbes((prev) => {
      if (!(nodeId in prev)) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  }, []);

  return {
    probes,
    setProbes,
    probingNodes,
    probeProgress,
    startProbeStream,
    stopProbeStream,
    probeSingle,
    removeProbe,
  };
}
