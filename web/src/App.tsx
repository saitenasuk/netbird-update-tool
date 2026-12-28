import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MotionConfig } from "motion/react";
import { Toaster, toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LoginView } from "@/components/LoginView";
import { TopBar } from "@/components/TopBar";
import { HostTreeSidebar, type StatusFilter } from "@/components/HostTreeSidebar";
import { NodeInspector } from "@/components/NodeInspector";
import { LogDrawer } from "@/components/LogDrawer";
import { NodeDialog } from "@/components/NodeDialog";
import { KeysDialog } from "@/components/KeysDialog";
import { RollbackDialog } from "@/components/RollbackDialog";
import { ClientVersionDialog } from "@/components/ClientVersionDialog";
import { ConfirmDialog, type ConfirmOptions } from "@/components/ConfirmDialog";
import { UpgradeAllSummary } from "@/components/UpgradeAllSummary";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { analyzeFleet } from "@/lib/fleet";
import { useTheme } from "@/hooks/useTheme";
import { useProbeStream } from "@/hooks/useProbeStream";
import { useJobStream } from "@/hooks/useJobStream";
import {
  ALL_CONTROL_SERVICES,
  type ControlSelection,
  type JobMeta,
  type NodeConfig,
  type NodeProbeResult,
  type SSHKeyMeta,
  type SSHTestState,
  type UpstreamSnapshot,
} from "@/types/api";
import { fmtVer, readPref, writePref } from "@/lib/utils";

const PROBE_STALE_MS = 10 * 60 * 1000;

function getStaleNodes(
  nodes: NodeConfig[],
  cachedProbes: Record<string, NodeProbeResult>
): NodeConfig[] {
  const now = Date.now();
  return nodes.filter((node) => {
    const cached = cachedProbes[node.id];
    if (!cached || !cached.probed_at) return true;
    const probedMs = Date.parse(cached.probed_at);
    if (Number.isNaN(probedMs)) return true;
    return now - probedMs >= PROBE_STALE_MS;
  });
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

export default function App() {
  const { mode: themeMode, resolvedTheme, cycleTheme } = useTheme();
  const isDesktop = useIsDesktop();

  // Auth & app version
  const [booted, setBooted] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [appVersion, setAppVersion] = useState("");

  // Core data
  const [nodes, setNodes] = useState<NodeConfig[]>([]);
  const [keys, setKeys] = useState<SSHKeyMeta[]>([]);
  const [jobs, setJobs] = useState<JobMeta[]>([]);
  const [upstream, setUpstream] = useState<UpstreamSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshingJobs, setRefreshingJobs] = useState(false);

  // Workbench UI state
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) return false;
    return readPref("nbtool.sidebarOpen") !== "0";
  });
  const [logDrawerOpen, setLogDrawerOpen] = useState(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) return false;
    return readPref("nbtool.logDrawerOpen") === "1";
  });
  const [logDrawerWidth, setLogDrawerWidth] = useState(() => {
    const saved = Number(readPref("nbtool.logDrawerWidth"));
    return Number.isFinite(saved) && saved >= 340 && saved <= 760 ? saved : 440;
  });
  const [logDrawerExpanded, setLogDrawerExpanded] = useState(false);
  const [logTab, setLogTab] = useState<"log" | "history">("log");

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedClients, setSelectedClients] = useState<Set<string>>(() => new Set());
  const [controlSelections, setControlSelections] = useState<Record<string, ControlSelection>>({});
  const [sshTests, setSshTests] = useState<Record<string, SSHTestState>>({});
  const [testingSSHIds, setTestingSSHIds] = useState<Set<string>>(() => new Set());

  // Dialog state
  const [nodeDialogOpen, setNodeDialogOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<NodeConfig | null>(null);
  const [keysDialogOpen, setKeysDialogOpen] = useState(false);
  const [rollbackState, setRollbackState] = useState<{
    open: boolean;
    node: NodeConfig | null;
    preselectTs?: string;
  }>({ open: false, node: null });
  const [clientVerState, setClientVerState] = useState<{
    open: boolean;
    node: NodeConfig | null;
    preselectVer?: string;
    defaultForce?: boolean;
  }>({ open: false, node: null });

  // Promise-based confirm modal
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    options: ConfirmOptions | null;
  }>({ open: false, options: null });
  const confirmResolverRef = useRef<((v: boolean) => void) | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    return new Promise((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmState({ open: true, options });
    });
  }, []);

  const handleConfirmResolve = useCallback((confirmed: boolean) => {
    setConfirmState({ open: false, options: null });
    const r = confirmResolverRef.current;
    confirmResolverRef.current = null;
    r?.(confirmed);
  }, []);

  // Probe stream hook
  const {
    probes,
    setProbes,
    probingNodes,
    probeProgress,
    startProbeStream,
    stopProbeStream,
    probeSingle,
    removeProbe,
  } = useProbeStream();

  const refreshJobs = useCallback(async () => {
    setRefreshingJobs(true);
    try {
      const res = await api.listJobs(30);
      setJobs(res.jobs || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingJobs(false);
    }
  }, []);

  const openLogDrawerPersist = useCallback(() => {
    setLogDrawerOpen(true);
    setLogTab("log");
    if (window.innerWidth >= 1024) writePref("nbtool.logDrawerOpen", "1");
  }, []);

  const probeFinishedNodes = useCallback(
    (nodeIds: string[]) => {
      for (const nid of nodeIds) {
        void probeSingle(nid);
      }
    },
    [probeSingle]
  );

  // Job stream hook (Bug Fix #1 inside: viewing completed historical job never triggers probe)
  const {
    activeJobId,
    activeJobTitle,
    logLines,
    logStatus,
    isDisconnected,
    openJob,
    reconnect,
    clearLog,
    resetJobStream,
  } = useJobStream({
    onRefreshJobs: refreshJobs,
    onProbeFinishedNodes: probeFinishedNodes,
    onAutoOpenDrawer: openLogDrawerPersist,
  });

  // Handle 401 unauthorized globally
  useEffect(() => {
    setUnauthorizedHandler(() => {
      stopProbeStream();
      resetJobStream();
      setAuthenticated(false);
    });
    return () => setUnauthorizedHandler(null);
  }, [stopProbeStream, resetJobStream]);

  // Adjust mobile overlays when resizing across breakpoint
  useEffect(() => {
    if (!isDesktop) {
      setSidebarOpen(false);
      setLogDrawerOpen(false);
    }
  }, [isDesktop]);

  const loadAll = useCallback(
    async (forceRefresh = false, opts?: { onLocalReady?: () => void }) => {
      let localReadyFired = false;
      const fireLocalReady = () => {
        if (!localReadyFired) {
          localReadyFired = true;
          opts?.onLocalReady?.();
        }
      };

      try {
        const [nodesRes, keysRes, jobsRes, cachedRes] = await Promise.all([
          api.listNodes(),
          api.listKeys(),
          api.listJobs(30),
          api.getCachedProbes().catch(() => ({ probes: {} })),
        ]);
        const nextNodes = nodesRes.nodes || [];
        const nextJobs = jobsRes.jobs || [];

        setNodes(nextNodes);
        setKeys(keysRes.keys || []);
        setJobs(nextJobs);
        setProbes(cachedRes.probes || {});

        const validIds = new Set(nextNodes.map((n) => n.id));
        setSelectedClients((prev) => {
          const next = new Set<string>();
          for (const id of prev) if (validIds.has(id)) next.add(id);
          return next;
        });
        setControlSelections((prev) => {
          const next: Record<string, ControlSelection> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (validIds.has(k)) next[k] = v;
          }
          return next;
        });
        setSelectedNodeId((prev) =>
          prev && validIds.has(prev) ? prev : nextNodes[0]?.id || null
        );

        // Unblock initial boot/login immediately from local disk data
        fireLocalReady();

        const running = nextJobs.find((j) => j.status === "running");
        if (running) {
          if (activeJobId !== running.id) {
            void openJob(running.id, {
              meta: running,
              autoOpenDrawer: true,
              watchCompletion: true,
            });
          }
        } else if (!activeJobId && nextJobs.length > 0) {
          // Load latest historical job silently via HTTP without probing or opening drawer
          void openJob(nextJobs[0].id, {
            meta: nextJobs[0],
            autoOpenDrawer: false,
            watchCompletion: false,
          });
        }

        const upPromise = api
          .getUpstream(forceRefresh)
          .then((snap) => setUpstream(snap))
          .catch((err) => {
            toast.error(`查询官方版本失败: ${err instanceof Error ? err.message : String(err)}`);
          });

        if (forceRefresh) {
          if (nextNodes.length > 0) startProbeStream(nextNodes);
        } else {
          const staleNodes = getStaleNodes(nextNodes, cachedRes.probes || {});
          if (staleNodes.length > 0) {
            startProbeStream(staleNodes, { subset: staleNodes.length < nextNodes.length });
          }
        }
        await upPromise;
      } catch (err) {
        fireLocalReady();
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== "登录已过期，请重新登录") toast.error(msg);
      }
    },
    [activeJobId, openJob, setProbes, startProbeStream]
  );

  // Initial boot
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const st = await api.authStatus();
        if (!alive) return;
        setAuthEnabled(Boolean(st.auth_enabled));
        setAppVersion(st.version || "");
        if (!st.auth_enabled || st.authenticated) {
          setAuthenticated(true);
          void loadAll(false, {
            onLocalReady: () => {
              if (alive) setBooted(true);
            },
          });
        } else {
          setAuthenticated(false);
          setBooted(true);
        }
      } catch (err) {
        if (!alive) return;
        setAuthenticated(false);
        setBooted(true);
        toast.error(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fleet = useMemo(
    () => analyzeFleet(nodes, probes, probingNodes, upstream, jobs),
    [nodes, probes, probingNodes, upstream, jobs]
  );

  const selectedInfo = useMemo(
    () => fleet.hostInfos.find((h) => h.node.id === selectedNodeId) || null,
    [fleet.hostInfos, selectedNodeId]
  );

  const selectedNodeJobs = useMemo(
    () =>
      selectedInfo
        ? jobs.filter((j) => (j.node_ids || []).includes(selectedInfo.node.id))
        : [],
    [jobs, selectedInfo]
  );

  const getControlSelection = useCallback(
    (node: NodeConfig): ControlSelection => {
      return (
        controlSelections[node.id] || {
          services: node.control_center?.services?.length
            ? [...node.control_center.services]
            : [...ALL_CONTROL_SERVICES],
          allowSkew: false,
          force: false,
        }
      );
    },
    [controlSelections]
  );

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => {
      const next = !prev;
      if (window.innerWidth >= 1024) writePref("nbtool.sidebarOpen", next ? "1" : "0");
      return next;
    });
  }, []);

  const handleToggleLogDrawer = useCallback(() => {
    setLogDrawerOpen((prev) => {
      const next = !prev;
      if (window.innerWidth >= 1024) writePref("nbtool.logDrawerOpen", next ? "1" : "0");
      return next;
    });
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadAll(true);
      toast.success("已刷新官方源并启动流式探测");
    } finally {
      setRefreshing(false);
    }
  }, [loadAll]);

  const handleTestSSH = useCallback(async (nodeId: string) => {
    setTestingSSHIds((prev) => new Set(prev).add(nodeId));
    try {
      const res = await api.testNode(nodeId);
      if (!res.ok) {
        setSshTests((prev) => ({
          ...prev,
          [nodeId]: {
            ok: false,
            summary: "SSH 连通性测试失败",
            details: res.error || "未知错误",
            testedAt: new Date().toISOString(),
          },
        }));
        toast.error(`SSH 测试失败: ${res.error || "未知错误"}`);
      } else {
        const missing = Object.entries(res.deps || {})
          .filter(([, ok]) => !ok)
          .map(([k]) => k);
        const sudoText =
          res.sudo_ok === "na" ? "root" : res.sudo_ok === "1" ? "sudo 可用" : "sudo 不可用";
        const details =
          `用户 ${res.user} · 架构 ${res.arch} · ${sudoText}` +
          (missing.length ? ` · 缺少命令: ${missing.join(", ")}` : " · 依赖完整");
        setSshTests((prev) => ({
          ...prev,
          [nodeId]: {
            ok: missing.length === 0 && res.sudo_ok !== "0",
            summary: "SSH 连通正常",
            details,
            testedAt: new Date().toISOString(),
          },
        }));
        toast.success(`SSH 连通正常（${res.user}, ${res.arch}）`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSshTests((prev) => ({
        ...prev,
        [nodeId]: {
          ok: false,
          summary: "SSH 测试请求失败",
          details: msg,
          testedAt: new Date().toISOString(),
        },
      }));
      toast.error(msg);
    } finally {
      setTestingSSHIds((prev) => {
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    }
  }, []);

  const handleDeleteNode = useCallback(
    async (node: NodeConfig): Promise<boolean> => {
      const hasControl = node.roles.includes("control_center");
      const hasClient = node.roles.includes("client");
      const isDual = hasControl && hasClient;
      const roleLabel = isDual ? "控制中心 + 客户端" : hasControl ? "控制中心" : "客户端";
      const ok = await confirm({
        title: isDual ? "删除双角色节点" : "删除节点",
        message: isDual
          ? `节点「${node.name}」（${node.id}）同时承担【控制中心】与【客户端】双角色。\n\n继续删除将一并移除这两个角色的配置（不会停止目标机上的 NetBird）。如仅需移除其中一个角色，请点击「取消」后在「编辑」中取消勾选对应角色。`
          : `确定从更新台移除【${roleLabel}】节点「${node.name}」（${node.id}）吗？\n\n这不会停止或卸载目标机上的 NetBird。`,
        okLabel: isDual ? "确认删除全部角色" : "确认删除",
        danger: true,
      });
      if (!ok) return false;
      try {
        await api.deleteNode(node.id);
        removeProbe(node.id);
        setSshTests((prev) => {
          const next = { ...prev };
          delete next[node.id];
          return next;
        });
        setSelectedClients((prev) => {
          const next = new Set(prev);
          next.delete(node.id);
          return next;
        });
        if (selectedNodeId === node.id) setSelectedNodeId(null);
        toast.success(`已移除节点 ${node.name}`);
        await loadAll(false);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [confirm, loadAll, removeProbe, selectedNodeId]
  );

  const handleJobStarted = useCallback(
    async (job: JobMeta) => {
      await refreshJobs();
      setLogTab("log");
      await openJob(job.id, { meta: job, autoOpenDrawer: true, watchCompletion: true });
    },
    [openJob, refreshJobs]
  );

  const handleSelectHistoricalOrLiveJob = useCallback(
    (job: JobMeta) => {
      setLogTab("log");
      void openJob(job.id, {
        meta: job,
        autoOpenDrawer: true,
        watchCompletion: job.status === "running",
      });
    },
    [openJob]
  );

  const handleUpgradeControl = useCallback(
    async (node: NodeConfig, sel: ControlSelection) => {
      const services = ALL_CONTROL_SERVICES.filter((svc) => sel.services.includes(svc));
      if (!services.length) {
        toast.error("请至少勾选一个组件");
        return;
      }
      const notes: string[] = [];
      if (sel.force)
        notes.push(
          "已勾选「强制重建」：即使镜像未变化，也会重新推送镜像、重建所选容器并生成新备份（可能造成数秒闪断）。"
        );
      else notes.push("如无镜像变更将自动跳过，不产生额外传输与备份。");
      if (sel.allowSkew)
        notes.push("已勾选「允许核心组件版本差异」：将跳过防版本撕裂校验。");

      const ok = await confirm({
        title: `更新控制中心：${node.name}`,
        message: `目标组件：${services.join("、")}\n\n${notes.join("\n")}`,
        okLabel: sel.force ? "确认强制重建" : "开始更新",
        danger: sel.force || sel.allowSkew,
      });
      if (!ok) return;
      try {
        const job = await api.startUpgradeControl({
          node_id: node.id,
          services,
          allow_skew: sel.allowSkew,
          force: sel.force,
        });
        toast.success("控制中心更新任务已启动");
        await handleJobStarted(job);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [confirm, handleJobStarted]
  );

  const handleUpgradeClient = useCallback(
    async (node: NodeConfig) => {
      const hostInfo = fleet.hostInfos.find((h) => h.node.id === node.id);
      const warns: string[] = [];
      if (hostInfo?.hasControl)
        warns.push("提示：该主机同时承载【控制中心】，升级期间 NetBird 连接可能短暂闪断。");
      if (!hostInfo?.wrap?.client)
        warns.push("当前尚未成功探测该节点版本，建议先点击「探测」确认连通性。");
      const verLine = hostInfo?.clientLatest
        ? `当前 ${fmtVer(hostInfo.clientCur)} → 目标最新 ${fmtVer(hostInfo.clientLatest)}`
        : "将检测并升级至官方最新稳定版";
      const ok = await confirm({
        title: `升级客户端：${node.name}`,
        message: `${verLine}\n\n${warns.length ? warns.join("\n") : "若版本已一致将自动跳过。"}`,
        okLabel: "开始升级",
        danger: Boolean(hostInfo?.hasControl && !hostInfo?.clientUpdate),
      });
      if (!ok) return;
      try {
        const job = await api.startUpgradeClient({ node_ids: [node.id] });
        toast.success(`已启动 ${node.name} 客户端升级`);
        await handleJobStarted(job);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [confirm, fleet.hostInfos, handleJobStarted]
  );

  const handleUpgradeSelectedClients = useCallback(async () => {
    const ids = [...selectedClients];
    if (!ids.length) return;
    const names = ids.map((id) => nodes.find((n) => n.id === id)?.name || id);
    const ok = await confirm({
      title: `批量升级已选客户端（${ids.length} 台）`,
      message: `目标节点：${names.join("、")}\n\n将按顺序升级至官方最新稳定版（已是最新会自动跳过）。`,
      okLabel: "开始批量升级",
    });
    if (!ok) return;
    try {
      const job = await api.startUpgradeClient({ node_ids: ids });
      setSelectedClients(new Set());
      toast.success(`已启动 ${ids.length} 台客户端升级`);
      await handleJobStarted(job);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [confirm, handleJobStarted, nodes, selectedClients]);

  const handleUpgradeAllClients = useCallback(async () => {
    const ids = nodes.filter((n) => n.roles.includes("client")).map((n) => n.id);
    if (!ids.length) {
      toast.error("暂无客户端节点");
      return;
    }
    const ok = await confirm({
      title: "升级全部客户端",
      message: `将按顺序检测并升级 ${ids.length} 台客户端节点至官方最新稳定版（已是最新会自动跳过）。`,
      okLabel: "开始升级",
    });
    if (!ok) return;
    try {
      const job = await api.startUpgradeClient({ node_ids: ids });
      toast.success("批量客户端升级任务已启动");
      await handleJobStarted(job);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [confirm, handleJobStarted, nodes]);

  const handleUpgradeAll = useCallback(async () => {
    const ok = await confirm({
      title: "一键升级全部节点",
      message: "按顺序升级控制中心与全部客户端，无变更节点自动跳过。",
      content: <UpgradeAllSummary fleet={fleet} upstream={upstream} />,
      maxWidthClass: "w-[min(94vw,540px)]",
      okLabel: "开始升级",
    });
    if (!ok) return;
    try {
      const job = await api.startUpgradeAll();
      toast.success("一键升级任务已启动");
      await handleJobStarted(job);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [confirm, fleet, handleJobStarted, upstream]);

  const handleOpenKeys = useCallback(async () => {
    try {
      const res = await api.listKeys();
      setKeys(res.keys || []);
      setKeysDialogOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleOpenRollback = useCallback(
    (node: NodeConfig, preselectTs?: string) => {
      const backups = probes[node.id]?.control_center?.backups || [];
      if (!backups.length) {
        toast.error("暂未检测到历史备份标签（请先探测或执行过一次更新）");
        return;
      }
      setRollbackState({ open: true, node, preselectTs });
    },
    [probes]
  );

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      stopProbeStream();
      resetJobStream();
      setAuthenticated(false);
    }
  }, [resetJobStream, stopProbeStream]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (!authenticated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest?.('[role="tablist"]'))
      ) {
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        if (!sidebarOpen) setSidebarOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 60);
      } else if (e.key === "[") {
        e.preventDefault();
        handleToggleSidebar();
      } else if (e.key === "`") {
        e.preventDefault();
        handleToggleLogDrawer();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        void handleRefresh();
      } else if (
        (e.key === "j" || e.key === "k" || e.key === "ArrowDown" || e.key === "ArrowUp") &&
        nodes.length > 0
      ) {
        e.preventDefault();
        const idx = nodes.findIndex((n) => n.id === selectedNodeId);
        const step = e.key === "j" || e.key === "ArrowDown" ? 1 : -1;
        const next = nodes[(idx + step + nodes.length) % nodes.length];
        if (next) setSelectedNodeId(next.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    authenticated,
    handleRefresh,
    handleToggleLogDrawer,
    handleToggleSidebar,
    nodes,
    selectedNodeId,
    sidebarOpen,
  ]);

  if (!booted) {
    return (
      <div className="flex h-dvh items-center justify-center bg-bg text-[13px] text-text-muted">
        正在初始化控制台…
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={250}>
        <Toaster
          position="bottom-right"
          richColors
          theme={resolvedTheme}
          toastOptions={{ className: "font-sans text-[13px]" }}
        />

        {!authenticated ? (
          <LoginView
            version={appVersion}
            onSuccess={async () => {
              await new Promise<void>((resolve) => {
                void loadAll(false, { onLocalReady: resolve });
              });
              setAuthenticated(true);
            }}
          />
        ) : (
          <div className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-bg">
            <TopBar
              version={appVersion}
              upstream={upstream}
              fleet={fleet}
              probeProgress={probeProgress}
              sidebarOpen={sidebarOpen}
              logDrawerOpen={logDrawerOpen}
              refreshing={refreshing}
              authEnabled={authEnabled}
              themeMode={themeMode}
              onToggleSidebar={handleToggleSidebar}
              onToggleLogDrawer={handleToggleLogDrawer}
              onRefresh={handleRefresh}
              onOpenKeys={handleOpenKeys}
              onAddNode={() => {
                setEditingNode(null);
                setNodeDialogOpen(true);
              }}
              onUpgradeAll={handleUpgradeAll}
              onCycleTheme={cycleTheme}
              onLogout={handleLogout}
            />

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <HostTreeSidebar
                open={sidebarOpen}
                isDesktop={isDesktop}
                onOpenChange={setSidebarOpen}
                fleet={fleet}
                selectedNodeId={selectedNodeId}
                statusFilter={statusFilter}
                searchQuery={searchQuery}
                searchInputRef={searchInputRef}
                selectedClients={selectedClients}
                onSelectNode={setSelectedNodeId}
                onStatusFilterChange={setStatusFilter}
                onSearchChange={setSearchQuery}
                onToggleClientSelect={(nid, checked) => {
                  setSelectedClients((prev) => {
                    const next = new Set(prev);
                    if (checked) next.add(nid);
                    else next.delete(nid);
                    return next;
                  });
                }}
                onSetAllClientsSelected={(ids, checked) => {
                  setSelectedClients((prev) => {
                    const next = new Set(prev);
                    for (const id of ids) {
                      if (checked) next.add(id);
                      else next.delete(id);
                    }
                    return next;
                  });
                }}
                onClearClientSelection={() => setSelectedClients(new Set())}
                onUpgradeSelected={handleUpgradeSelectedClients}
                onUpgradeAllClients={handleUpgradeAllClients}
                onOpenKeys={handleOpenKeys}
                onOpenLogDrawer={openLogDrawerPersist}
              />

              <NodeInspector
                info={selectedInfo}
                totalNodes={nodes.length}
                upstream={upstream}
                sshTest={selectedInfo ? sshTests[selectedInfo.node.id] : undefined}
                testingSSH={selectedInfo ? testingSSHIds.has(selectedInfo.node.id) : false}
                controlSelection={
                  selectedInfo
                    ? getControlSelection(selectedInfo.node)
                    : { services: [...ALL_CONTROL_SERVICES], allowSkew: false, force: false }
                }
                nodeJobs={selectedNodeJobs}
                onControlSelectionChange={(next) => {
                  if (!selectedInfo) return;
                  setControlSelections((prev) => ({ ...prev, [selectedInfo.node.id]: next }));
                }}
                onProbe={(nid) => void probeSingle(nid)}
                onTestSSH={(nid) => void handleTestSSH(nid)}
                onDismissSSHTest={(nid) => {
                  setSshTests((prev) => {
                    const next = { ...prev };
                    delete next[nid];
                    return next;
                  });
                }}
                onEdit={(node) => {
                  setEditingNode(node);
                  setNodeDialogOpen(true);
                }}
                onDelete={(node) => void handleDeleteNode(node)}
                onAddNode={() => {
                  setEditingNode(null);
                  setNodeDialogOpen(true);
                }}
                onUpgradeControl={handleUpgradeControl}
                onOpenRollback={handleOpenRollback}
                onUpgradeClient={handleUpgradeClient}
                onOpenClientVer={(node, preselectVer, defaultForce) =>
                  setClientVerState({ open: true, node, preselectVer, defaultForce })
                }
                onOpenJob={handleSelectHistoricalOrLiveJob}
                onOpenSidebar={() => setSidebarOpen(true)}
              />

              <LogDrawer
                open={logDrawerOpen}
                isDesktop={isDesktop}
                width={logDrawerWidth}
                expanded={logDrawerExpanded}
                tab={logTab}
                jobs={jobs}
                activeJobId={activeJobId}
                activeJobTitle={activeJobTitle}
                logLines={logLines}
                logStatus={logStatus}
                isDisconnected={isDisconnected}
                refreshingJobs={refreshingJobs}
                onOpenChange={(next) => {
                  setLogDrawerOpen(next);
                  if (window.innerWidth >= 1024)
                    writePref("nbtool.logDrawerOpen", next ? "1" : "0");
                }}
                onWidthChange={setLogDrawerWidth}
                onToggleExpand={() => setLogDrawerExpanded((e) => !e)}
                onTabChange={setLogTab}
                onSelectJob={handleSelectHistoricalOrLiveJob}
                onRefreshJobs={() => void refreshJobs()}
                onReconnect={reconnect}
                onClearLog={clearLog}
              />
            </div>

            {/* Dialogs */}
            <NodeDialog
              open={nodeDialogOpen}
              editingNode={editingNode}
              keys={keys}
              onOpenChange={setNodeDialogOpen}
              onSaved={async (savedId) => {
                setSelectedNodeId(savedId);
                await loadAll(false);
              }}
              onDelete={handleDeleteNode}
              onManageKeys={() => {
                setNodeDialogOpen(false);
                void handleOpenKeys();
              }}
            />

            <KeysDialog
              open={keysDialogOpen}
              keys={keys}
              onOpenChange={setKeysDialogOpen}
              onKeysChanged={setKeys}
              confirm={confirm}
            />

            <RollbackDialog
              open={rollbackState.open}
              node={rollbackState.node}
              backups={
                rollbackState.node
                  ? probes[rollbackState.node.id]?.control_center?.backups || []
                  : []
              }
              preselectTs={rollbackState.preselectTs}
              onOpenChange={(open) => setRollbackState((prev) => ({ ...prev, open }))}
              onStarted={handleJobStarted}
              confirm={confirm}
            />

            <ClientVersionDialog
              open={clientVerState.open}
              node={clientVerState.node}
              arch={
                clientVerState.node
                  ? probes[clientVerState.node.id]?.client?.arch || "amd64"
                  : "amd64"
              }
              currentVersion={
                clientVerState.node
                  ? probes[clientVerState.node.id]?.client?.cli_version || ""
                  : ""
              }
              versions={
                clientVerState.node
                  ? upstream?.apt?.[probes[clientVerState.node.id]?.client?.arch || "amd64"]
                      ?.versions || []
                  : []
              }
              preselectVer={clientVerState.preselectVer}
              defaultForce={clientVerState.defaultForce}
              onOpenChange={(open) => setClientVerState((prev) => ({ ...prev, open }))}
              onStarted={handleJobStarted}
            />

            <ConfirmDialog
              open={confirmState.open}
              options={confirmState.options}
              onResolve={handleConfirmResolve}
            />
          </div>
        )}
      </TooltipProvider>
    </MotionConfig>
  );
}
