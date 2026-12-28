import type {
  AuthStatus,
  ControlServiceName,
  JobDetail,
  JobMeta,
  NodeConfig,
  NodeProbeResult,
  SSHKeyMeta,
  SSHTestResponse,
  UpstreamSnapshot,
} from "@/types/api";

let onUnauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorizedHandler = fn;
}

export async function apiFetch<T>(
  path: string,
  opts: Omit<RequestInit, "body"> & { body?: unknown } = {}
): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string> | undefined) };
  if (opts.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const resp = await fetch(path, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });

  if (resp.status === 401 && path !== "/api/auth/login") {
    onUnauthorizedHandler?.();
    throw new Error("登录已过期，请重新登录");
  }

  const contentType = resp.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await resp.json() : null;
  if (!resp.ok) {
    const msg =
      (data && (data.detail || data.error)) || `请求失败（HTTP ${resp.status}）`;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return data as T;
}

export const api = {
  authStatus: () => apiFetch<AuthStatus>("/api/auth/status"),
  login: (password: string) =>
    apiFetch<{ ok: boolean }>("/api/auth/login", { method: "POST", body: { password } }),
  logout: () => apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  getUpstream: (refresh = false) =>
    apiFetch<UpstreamSnapshot>(`/api/upstream?refresh=${refresh ? 1 : 0}`),

  listNodes: () => apiFetch<{ nodes: NodeConfig[] }>("/api/nodes"),
  createNode: (payload: NodeConfig) =>
    apiFetch<NodeConfig>("/api/nodes", { method: "POST", body: payload }),
  updateNode: (nodeId: string, payload: NodeConfig) =>
    apiFetch<NodeConfig>(`/api/nodes/${encodeURIComponent(nodeId)}`, {
      method: "PUT",
      body: payload,
    }),
  deleteNode: (nodeId: string) =>
    apiFetch<{ ok: boolean }>(`/api/nodes/${encodeURIComponent(nodeId)}`, {
      method: "DELETE",
    }),
  testNode: (nodeId: string) =>
    apiFetch<SSHTestResponse>(`/api/nodes/${encodeURIComponent(nodeId)}/test`, {
      method: "POST",
    }),

  getCachedProbes: () => apiFetch<{ probes: Record<string, NodeProbeResult> }>("/api/probe/cached"),
  probeAll: () => apiFetch<{ probes: Record<string, NodeProbeResult> }>("/api/probe"),
  probeNode: (nodeId: string) =>
    apiFetch<NodeProbeResult>(`/api/nodes/${encodeURIComponent(nodeId)}/probe`, {
      method: "POST",
    }),

  listKeys: () => apiFetch<{ keys: SSHKeyMeta[] }>("/api/keys"),
  generateKey: (name: string, comment: string) =>
    apiFetch<SSHKeyMeta>("/api/keys/generate", { method: "POST", body: { name, comment } }),
  importKey: (name: string, private_key: string) =>
    apiFetch<SSHKeyMeta>("/api/keys/import", { method: "POST", body: { name, private_key } }),
  deleteKey: (name: string) =>
    apiFetch<{ ok: boolean }>(`/api/keys/${encodeURIComponent(name)}`, { method: "DELETE" }),

  listJobs: (limit = 30) => apiFetch<{ jobs: JobMeta[] }>(`/api/jobs?limit=${limit}`),
  getJob: (jobId: string) => apiFetch<JobDetail>(`/api/jobs/${encodeURIComponent(jobId)}`),

  startUpgradeControl: (payload: {
    node_id: string;
    services: ControlServiceName[];
    allow_skew: boolean;
    force: boolean;
  }) => apiFetch<JobMeta>("/api/jobs/upgrade-control", { method: "POST", body: payload }),

  startRollbackControl: (payload: {
    node_id: string;
    timestamp: string;
    restore_data: boolean;
  }) => apiFetch<JobMeta>("/api/jobs/rollback-control", { method: "POST", body: payload }),

  startUpgradeClient: (payload: {
    node_ids: string[];
    target_version?: string;
    force?: boolean;
  }) => apiFetch<JobMeta>("/api/jobs/upgrade-client", { method: "POST", body: payload }),

  startUpgradeAll: () =>
    apiFetch<JobMeta>("/api/jobs/upgrade-all", { method: "POST", body: {} }),
};
