export type ControlServiceName = "management" | "dashboard" | "signal" | "relay";
export type NodeRole = "control_center" | "client";
export type ImageMode = "controller_push" | "registry_proxy";
export type DownloadMode = "relay_push" | "direct";
export type InstallMode = "auto" | "apt" | "script";
export type StatusTone = "neutral" | "ok" | "warn" | "danger" | "info";
export type ThemeMode = "system" | "light" | "dark";

export const ALL_CONTROL_SERVICES: ControlServiceName[] = [
  "management",
  "dashboard",
  "signal",
  "relay",
];

export const DEFAULT_CONTROL_PATHS = {
  compose_dir: "/opt/netbird",
  stack_name: "netbird",
  data_dir: "/opt/netbird/management",
  backup_dir: "/opt/netbird/backups",
  backup_keep: 7,
};

export interface SSHConfig {
  host: string;
  port: number;
  user: string;
  key_name: string;
  sudo: boolean;
}

export interface ControlCenterConfig {
  compose_dir: string;
  stack_name: string;
  data_dir: string;
  backup_dir: string;
  backup_keep: number;
  services: ControlServiceName[];
  platform: "linux/amd64" | "linux/arm64";
  image_mode: ImageMode;
  registry_proxy: string;
}

export interface ClientConfig {
  download_mode: DownloadMode;
  install_mode: InstallMode;
  detach: boolean;
}

export interface NodeConfig {
  id: string;
  name: string;
  ssh: SSHConfig;
  roles: NodeRole[];
  control_center?: ControlCenterConfig;
  client?: ClientConfig;
  note?: string;
}

export interface ServiceProbe {
  service: ControlServiceName;
  image_id: string;
  image_version: string;
  image_created: string;
  container_name: string;
  container_state: string;
  container_image_id: string;
  container_version: string;
}

export interface BackupEntry {
  timestamp: string;
  services: string[];
  data_file: string;
  data_size: number;
}

export interface ControlProbe {
  services: Partial<Record<ControlServiceName, ServiceProbe>>;
  backups: BackupEntry[];
}

export interface ClientProbe {
  arch: string;
  raw_arch?: string;
  os_id?: string;
  os_pretty?: string;
  has_apt?: boolean;
  has_dpkg?: boolean;
  netbird_source?: string;
  has_systemd_run?: boolean;
  service_active: string;
  cli_version: string;
  daemon_version: string;
  version_mismatch?: boolean;
  management_connected?: boolean | null;
  signal_connected?: boolean | null;
  fqdn?: string;
  netbird_ip?: string;
}

export interface NodeProbeResult {
  node_id: string;
  name: string;
  roles: NodeRole[];
  online: boolean;
  error: string;
  control_center: ControlProbe | null;
  client: ClientProbe | null;
  probed_at?: string;
  stale_snapshot?: boolean;
  last_ok_at?: string;
}

export interface SSHTestResponse {
  ok: boolean;
  error?: string;
  user?: string;
  arch?: string;
  sudo_ok?: string;
  deps?: Record<string, boolean>;
}

export interface SSHTestState {
  ok: boolean;
  summary: string;
  details: string;
  testedAt: string;
}

export interface ReleaseInfo {
  repo: string;
  tag: string;
  version: string;
  url: string;
  published_at: string;
  error: string;
}

export interface OfficialImageInfo {
  service: ControlServiceName;
  platform: string;
  manifest_digest: string;
  config_digest: string;
  version: string;
  created: string;
  error: string;
}

export interface AptPackageEntry {
  package: string;
  version: string;
  arch: string;
  filename: string;
  sha256: string;
  size: number;
}

export interface AptSnapshot {
  latest: string;
  versions: AptPackageEntry[];
  error: string;
}

export interface UpstreamSnapshot {
  checked_at: string;
  platform: string;
  releases: {
    netbird: ReleaseInfo;
    dashboard: ReleaseInfo;
  };
  images: Partial<Record<ControlServiceName, OfficialImageInfo>>;
  apt: {
    amd64?: AptSnapshot;
    arm64?: AptSnapshot;
    [arch: string]: AptSnapshot | undefined;
  };
}

export interface SSHKeyMeta {
  name: string;
  public_key: string;
  fingerprint?: string;
  referenced_by: string[];
}

export interface JobMeta {
  id: string;
  kind: string;
  title: string;
  status: "running" | "success" | "failed";
  node_ids: string[];
  created_at: string;
  finished_at?: string | null;
  error?: string;
}

export interface JobDetail extends JobMeta {
  log: string;
}

export interface AuthStatus {
  auth_enabled: boolean;
  authenticated: boolean;
  version: string;
}

export interface ControlSelection {
  services: ControlServiceName[];
  allowSkew: boolean;
  force: boolean;
}
