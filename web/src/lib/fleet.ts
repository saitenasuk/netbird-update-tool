import {
  ALL_CONTROL_SERVICES,
  type AptPackageEntry,
  type JobMeta,
  type NodeConfig,
  type NodeProbeResult,
  type StatusTone,
  type UpstreamSnapshot,
} from "@/types/api";
import { normVer } from "@/lib/utils";

export interface HostAnalysis {
  node: NodeConfig;
  wrap: NodeProbeResult | undefined;
  isProbing: boolean;
  hasControl: boolean;
  hasClient: boolean;
  controlRunning: number;
  controlTotal: number;
  controlUpdates: number;
  controlErrors: number;
  clientOnline: boolean;
  clientUpdate: boolean;
  clientError: boolean;
  clientLatest: string;
  clientCur: string;
  probeErr: string;
  hasError: boolean;
  hasUpdate: boolean;
  hasData: boolean;
  overallKind: StatusTone;
  overallLabel: string;
}

export interface FleetAnalysis {
  hostInfos: HostAnalysis[];
  controlNodes: HostAnalysis[];
  clientNodes: HostAnalysis[];
  errorHosts: HostAnalysis[];
  updateHosts: HostAnalysis[];
  healthyHosts: HostAnalysis[];
  controlUpdates: number;
  clientUpdates: number;
  totalUpdates: number;
  runningJob: JobMeta | null;
}

export function analyzeHost(
  node: NodeConfig,
  wrap: NodeProbeResult | undefined,
  isProbing: boolean,
  upstream: UpstreamSnapshot | null
): HostAnalysis {
  const hasControl = node.roles.includes("control_center");
  const hasClient = node.roles.includes("client");

  let controlUpdates = 0;
  let controlErrors = 0;
  let controlRunning = 0;
  let controlTotal = 0;

  if (hasControl) {
    const p = wrap?.control_center;
    const svcs = node.control_center?.services?.length
      ? node.control_center.services
      : ALL_CONTROL_SERVICES;
    for (const svc of svcs) {
      controlTotal++;
      const cur = p?.services?.[svc];
      if (cur?.container_state === "running") controlRunning++;
      else if (cur && cur.container_state && cur.container_state !== "running") controlErrors++;
      const img = upstream?.images?.[svc];
      if (
        node.control_center?.image_mode === "controller_push" &&
        img?.config_digest &&
        cur?.image_id &&
        cur.image_id !== img.config_digest
      ) {
        controlUpdates++;
      }
    }
  }

  let clientUpdate = false;
  let clientError = false;
  let clientOnline = false;
  let clientLatest = "";
  let clientCur = "";

  if (hasClient) {
    const p = wrap?.client;
    const archKey = p?.arch || "amd64";
    clientLatest = upstream?.apt?.[archKey]?.latest || upstream?.releases?.netbird?.version || "";
    clientCur = p?.cli_version || "";
    if (p?.service_active === "active") clientOnline = true;
    else if (p && p.service_active !== "active") clientError = true;
    if ((clientCur && clientLatest && normVer(clientCur) !== normVer(clientLatest)) || p?.version_mismatch) {
      clientUpdate = true;
    }
  }

  const probeErr = wrap?.error || "";
  const hasError = Boolean(probeErr || controlErrors > 0 || clientError);
  const hasUpdate = controlUpdates > 0 || clientUpdate;
  const hasData = Boolean(wrap && (wrap.control_center || wrap.client));

  let overallKind: StatusTone = "neutral";
  let overallLabel = isProbing ? "探测中" : "待探测";
  if (hasError) {
    overallKind = "danger";
    overallLabel = probeErr ? "探测失败" : "运行异常";
  } else if (hasUpdate) {
    overallKind = "warn";
    overallLabel = controlUpdates > 0 && clientUpdate ? `可更新 ${controlUpdates + 1}` : "可更新";
  } else if (hasData) {
    overallKind = "ok";
    overallLabel = "已最新";
  } else if (isProbing) {
    overallKind = "info";
    overallLabel = "探测中";
  }

  return {
    node,
    wrap,
    isProbing,
    hasControl,
    hasClient,
    controlRunning,
    controlTotal,
    controlUpdates,
    controlErrors,
    clientOnline,
    clientUpdate,
    clientError,
    clientLatest,
    clientCur,
    probeErr,
    hasError,
    hasUpdate,
    hasData,
    overallKind,
    overallLabel,
  };
}

export function analyzeFleet(
  nodes: NodeConfig[],
  probes: Record<string, NodeProbeResult>,
  probingNodes: Set<string>,
  upstream: UpstreamSnapshot | null,
  jobs: JobMeta[]
): FleetAnalysis {
  const hostInfos = nodes.map((n) => analyzeHost(n, probes[n.id], probingNodes.has(n.id), upstream));
  const controlNodes = hostInfos.filter((h) => h.hasControl);
  const clientNodes = hostInfos.filter((h) => h.hasClient);
  const errorHosts = hostInfos.filter((h) => h.hasError);
  const updateHosts = hostInfos.filter((h) => h.hasUpdate);
  const healthyHosts = hostInfos.filter((h) => !h.hasError && !h.hasUpdate && h.hasData);

  const controlUpdates = controlNodes.reduce((sum, h) => sum + h.controlUpdates, 0);
  const clientUpdates = clientNodes.reduce((sum, h) => sum + (h.clientUpdate ? 1 : 0), 0);
  const runningJob = jobs.find((j) => j.status === "running") || null;

  return {
    hostInfos,
    controlNodes,
    clientNodes,
    errorHosts,
    updateHosts,
    healthyHosts,
    controlUpdates,
    clientUpdates,
    totalUpdates: controlUpdates + clientUpdates,
    runningJob,
  };
}

export function pickClientVersions(
  versions: AptPackageEntry[],
  currentVersion?: string | null,
  maxOtherCount = 7,
  includeVersion?: string | null
): AptPackageEntry[] {
  const curNorm = normVer(currentVersion);
  const incNorm = normVer(includeVersion);
  const out: AptPackageEntry[] = [];
  let otherCount = 0;

  for (const item of versions) {
    const n = normVer(item.version);
    const isCurrent = Boolean(curNorm && n === curNorm);
    const isForced = Boolean(incNorm && n === incNorm);
    if (isCurrent || isForced) {
      out.push(item);
    } else if (otherCount < maxOtherCount) {
      out.push(item);
      otherCount++;
    }
  }
  return out;
}
