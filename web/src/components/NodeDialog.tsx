import { useEffect, useState, type FormEvent } from "react";
import { ChevronRight } from "lucide-react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FieldLabel, Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import {
  ALL_CONTROL_SERVICES,
  DEFAULT_CONTROL_PATHS,
  type DownloadMode,
  type ImageMode,
  type InstallMode,
  type NodeConfig,
  type NodeRole,
  type SSHKeyMeta,
} from "@/types/api";
import { toast } from "sonner";

interface NodeDialogProps {
  open: boolean;
  editingNode: NodeConfig | null;
  keys: SSHKeyMeta[];
  onOpenChange: (open: boolean) => void;
  onSaved: (createdOrUpdatedId: string) => Promise<void>;
  onDelete: (node: NodeConfig) => Promise<boolean>;
  onManageKeys: () => void;
}

export function NodeDialog({
  open,
  editingNode,
  keys,
  onOpenChange,
  onSaved,
  onDelete,
  onManageKeys,
}: NodeDialogProps) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [user, setUser] = useState("root");
  const [keyName, setKeyName] = useState("");
  const [sudo, setSudo] = useState(false);
  const [roleControl, setRoleControl] = useState(false);
  const [roleClient, setRoleClient] = useState(true);
  const [note, setNote] = useState("");

  // Control center fields
  const [platform, setPlatform] = useState<"linux/amd64" | "linux/arm64">("linux/amd64");
  const [imageMode, setImageMode] = useState<ImageMode>("controller_push");
  const [registryProxy, setRegistryProxy] = useState("");
  const [composeDir, setComposeDir] = useState(DEFAULT_CONTROL_PATHS.compose_dir);
  const [stackName, setStackName] = useState(DEFAULT_CONTROL_PATHS.stack_name);
  const [dataDir, setDataDir] = useState(DEFAULT_CONTROL_PATHS.data_dir);
  const [backupDir, setBackupDir] = useState(DEFAULT_CONTROL_PATHS.backup_dir);
  const [backupKeep, setBackupKeep] = useState(String(DEFAULT_CONTROL_PATHS.backup_keep));
  const [advOpen, setAdvOpen] = useState(false);

  // Client fields
  const [downloadMode, setDownloadMode] = useState<DownloadMode>("relay_push");
  const [installMode, setInstallMode] = useState<InstallMode>("auto");
  const [detach, setDetach] = useState(true);

  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError("");
    const node = editingNode;
    setId(node?.id || "");
    setName(node?.name || "");
    setHost(node?.ssh?.host || "");
    setPort(String(node?.ssh?.port ?? 22));
    setUser(node?.ssh?.user || "root");
    setKeyName(node?.ssh?.key_name || keys[0]?.name || "");
    setSudo(Boolean(node?.ssh?.sudo));
    const roles = node?.roles || ["client"];
    setRoleControl(roles.includes("control_center"));
    setRoleClient(roles.includes("client"));
    setNote(node?.note || "");

    const cc = node?.control_center;
    setPlatform(cc?.platform || "linux/amd64");
    setImageMode(cc?.image_mode || "controller_push");
    setRegistryProxy(cc?.registry_proxy || "");
    setComposeDir(cc?.compose_dir || DEFAULT_CONTROL_PATHS.compose_dir);
    setStackName(cc?.stack_name || DEFAULT_CONTROL_PATHS.stack_name);
    setDataDir(cc?.data_dir || DEFAULT_CONTROL_PATHS.data_dir);
    setBackupDir(cc?.backup_dir || DEFAULT_CONTROL_PATHS.backup_dir);
    setBackupKeep(String(cc?.backup_keep ?? DEFAULT_CONTROL_PATHS.backup_keep));

    const hasCustomPaths = Boolean(
      cc &&
        (cc.compose_dir !== DEFAULT_CONTROL_PATHS.compose_dir ||
          cc.stack_name !== DEFAULT_CONTROL_PATHS.stack_name ||
          cc.data_dir !== DEFAULT_CONTROL_PATHS.data_dir ||
          cc.backup_dir !== DEFAULT_CONTROL_PATHS.backup_dir ||
          cc.backup_keep !== DEFAULT_CONTROL_PATHS.backup_keep)
    );
    setAdvOpen(hasCustomPaths);

    const cl = node?.client;
    setDownloadMode(cl?.download_mode || "relay_push");
    setInstallMode(cl?.install_mode || "auto");
    setDetach(cl?.detach !== false);
  }, [open, editingNode, keys]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    const roles: NodeRole[] = [];
    if (roleControl) roles.push("control_center");
    if (roleClient) roles.push("client");

    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id.trim())) {
      setError("节点 ID 仅允许字母、数字、下划线和短横线（1-40 位）");
      return;
    }
    if (!name.trim()) {
      setError("请填写节点名称");
      return;
    }
    if (!host.trim()) {
      setError("请填写 SSH 主机地址");
      return;
    }
    if (!keyName) {
      setError("请先创建或选择一个 SSH 私钥");
      return;
    }
    if (!roles.length) {
      setError("请至少选择一个节点角色");
      return;
    }
    if (roleControl && imageMode === "registry_proxy" && !registryProxy.trim()) {
      setError("使用自建 Registry 反代模式时必须填写反代地址");
      return;
    }

    const payload: NodeConfig = {
      id: id.trim(),
      name: name.trim(),
      ssh: {
        host: host.trim(),
        port: Number(port) || 22,
        user: user.trim() || "root",
        key_name: keyName,
        sudo,
      },
      roles,
      note: note.trim(),
    };
    if (roleControl) {
      payload.control_center = {
        compose_dir: composeDir.trim(),
        stack_name: stackName.trim(),
        data_dir: dataDir.trim(),
        backup_dir: backupDir.trim(),
        backup_keep: Math.max(1, Number(backupKeep) || 7),
        services: editingNode?.control_center?.services?.length
          ? editingNode.control_center.services
          : [...ALL_CONTROL_SERVICES],
        platform,
        image_mode: imageMode,
        registry_proxy: imageMode === "registry_proxy" ? registryProxy.trim() : "",
      };
    }
    if (roleClient) {
      payload.client = {
        download_mode: downloadMode,
        install_mode: installMode,
        detach,
      };
    }

    setSaving(true);
    try {
      if (editingNode) {
        await api.updateNode(editingNode.id, payload);
        toast.success(`已更新节点 ${payload.name}`);
      } else {
        await api.createNode(payload);
        toast.success(`已添加节点 ${payload.name}`);
      }
      onOpenChange(false);
      await onSaved(payload.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,660px)]">
        <DialogHeader>
          <DialogTitle>{editingNode ? `编辑节点：${editingNode.name}` : "添加节点"}</DialogTitle>
          <DialogDescription>
            Zero-Agent 模式：仅需配置 SSH 连接并授权托管公钥，目标主机无需预置脚本。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate>
          <DialogBody className="flex flex-col gap-5">
            {/* Basic */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <FieldLabel htmlFor="n-id" hint={editingNode ? "不可修改" : "字母/数字/-/_"}>
                  节点 ID
                </FieldLabel>
                <Input
                  id="n-id"
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  readOnly={Boolean(editingNode)}
                  placeholder="例如：aliyun-sz"
                  className="font-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <FieldLabel htmlFor="n-name">显示名称</FieldLabel>
                <Input
                  id="n-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：阿里云深圳"
                />
              </div>
            </div>

            {/* SSH */}
            <fieldset className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-sub/60 p-3.5">
              <legend className="px-1 text-[12px] font-semibold text-text-muted">SSH 连接</legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_92px_120px]">
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="n-host">主机 / IP</FieldLabel>
                  <Input
                    id="n-host"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="10.0.0.10"
                    className="font-mono"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="n-port">端口</FieldLabel>
                  <Input
                    id="n-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    className="tabular"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="n-user">用户名</FieldLabel>
                  <Input
                    id="n-user"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    className="font-mono"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div className="flex min-w-[200px] flex-1 flex-col gap-1">
                  <FieldLabel htmlFor="n-key">托管私钥</FieldLabel>
                  {keys.length > 0 ? (
                    <Select value={keyName} onValueChange={setKeyName}>
                      <SelectTrigger id="n-key">
                        <SelectValue placeholder="选择 SSH 密钥" />
                      </SelectTrigger>
                      <SelectContent>
                        {keys.map((k) => (
                          <SelectItem key={k.name} value={k.name}>
                            {k.name}
                            {k.fingerprint ? ` (${k.fingerprint.slice(0, 18)})` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Button variant="outline" size="sm" onClick={onManageKeys}>
                      暂无密钥，前往生成 / 导入
                    </Button>
                  )}
                </div>

                <label className="mb-1.5 inline-flex cursor-pointer select-none items-center gap-2 text-[12.5px] text-text">
                  <Checkbox checked={sudo} onCheckedChange={(v) => setSudo(Boolean(v))} />
                  <span>使用 sudo -n 提权</span>
                </label>
              </div>
            </fieldset>

            {/* Roles */}
            <div className="flex flex-col gap-2">
              <span className="text-[12.5px] font-medium text-text">节点角色（可同时勾选）</span>
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-text">
                  <Checkbox
                    checked={roleControl}
                    onCheckedChange={(v) => setRoleControl(Boolean(v))}
                  />
                  <span>控制中心（4 容器）</span>
                </label>
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-text">
                  <Checkbox
                    checked={roleClient}
                    onCheckedChange={(v) => setRoleClient(Boolean(v))}
                  />
                  <span>Linux 客户端</span>
                </label>
              </div>
            </div>

            {/* Control Center Options */}
            {roleControl && (
              <fieldset className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-sub/60 p-3.5">
                <legend className="px-1 text-[12px] font-semibold text-text-muted">
                  控制中心设置
                </legend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="n-platform">镜像架构</FieldLabel>
                    <Select
                      value={platform}
                      onValueChange={(v) => setPlatform(v as "linux/amd64" | "linux/arm64")}
                    >
                      <SelectTrigger id="n-platform">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="linux/amd64">linux/amd64</SelectItem>
                        <SelectItem value="linux/arm64">linux/arm64</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="n-image-mode">镜像获取方式</FieldLabel>
                    <Select value={imageMode} onValueChange={(v) => setImageMode(v as ImageMode)}>
                      <SelectTrigger id="n-image-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="controller_push">官方镜像流式推送（免代理）</SelectItem>
                        <SelectItem value="registry_proxy">自建 Registry 反代</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {imageMode === "registry_proxy" && (
                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="n-registry-proxy">Registry 反代地址</FieldLabel>
                    <Input
                      id="n-registry-proxy"
                      value={registryProxy}
                      onChange={(e) => setRegistryProxy(e.target.value)}
                      placeholder="127.0.0.1:5000 或 hub.example.com"
                      className="font-mono"
                    />
                  </div>
                )}

                <Collapsible open={advOpen} onOpenChange={setAdvOpen}>
                  <CollapsibleTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 text-[12px] font-medium text-text-muted hover:text-text cursor-pointer"
                    >
                      <ChevronRight className="collapsible-chevron h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        目录路径与备份保留策略（{composeDir} · 保留 {backupKeep} 份）
                      </span>
                    </button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="n-compose-dir">Compose 目录</FieldLabel>
                      <Input
                        id="n-compose-dir"
                        value={composeDir}
                        onChange={(e) => setComposeDir(e.target.value)}
                        className="font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="n-stack-name">Compose 项目名</FieldLabel>
                      <Input
                        id="n-stack-name"
                        value={stackName}
                        onChange={(e) => setStackName(e.target.value)}
                        className="font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="n-data-dir">数据目录</FieldLabel>
                      <Input
                        id="n-data-dir"
                        value={dataDir}
                        onChange={(e) => setDataDir(e.target.value)}
                        className="font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="n-backup-dir">备份目录</FieldLabel>
                      <Input
                        id="n-backup-dir"
                        value={backupDir}
                        onChange={(e) => setBackupDir(e.target.value)}
                        className="font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="n-backup-keep">保留备份份数</FieldLabel>
                      <Input
                        id="n-backup-keep"
                        type="number"
                        min={1}
                        max={100}
                        value={backupKeep}
                        onChange={(e) => setBackupKeep(e.target.value)}
                        className="tabular"
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </fieldset>
            )}

            {/* Client Options */}
            {roleClient && (
              <fieldset className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-sub/60 p-3.5">
                <legend className="px-1 text-[12px] font-semibold text-text-muted">
                  客户端设置
                </legend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="n-download-mode">下载方式</FieldLabel>
                    <Select
                      value={downloadMode}
                      onValueChange={(v) => setDownloadMode(v as DownloadMode)}
                    >
                      <SelectTrigger id="n-download-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="relay_push">离线推送 · 免代理（国内推荐）</SelectItem>
                        <SelectItem value="direct">直连官方源（海外推荐）</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="n-install-mode">安装模式</FieldLabel>
                    <Select
                      value={installMode}
                      onValueChange={(v) => setInstallMode(v as InstallMode)}
                    >
                      <SelectTrigger id="n-install-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">自动检测</SelectItem>
                        <SelectItem value="apt">强制 APT / .deb</SelectItem>
                        <SelectItem value="script">强制官方二进制包</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[12.5px] text-text">
                  <Checkbox checked={detach} onCheckedChange={(v) => setDetach(Boolean(v))} />
                  <span>脱离 SSH 会话执行（推荐，避免 NetBird 重启闪断杀进程）</span>
                </label>
              </fieldset>
            )}

            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="n-note" hint="可选">
                备注
              </FieldLabel>
              <Input
                id="n-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="机房、用途或特殊注意事项"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[12.5px] text-danger"
              >
                {error}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <div>
              {editingNode && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={async () => {
                    const deleted = await onDelete(editingNode);
                    if (deleted) onOpenChange(false);
                  }}
                >
                  删除节点
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={saving}>
                {saving ? "保存中…" : editingNode ? "保存更改" : "添加节点"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
