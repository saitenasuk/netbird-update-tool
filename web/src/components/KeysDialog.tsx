import { useState, type FormEvent } from "react";
import { Copy, KeyRound, Terminal, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FieldLabel, Input, Textarea } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { SSHKeyMeta } from "@/types/api";
import { copyText, shellQuote } from "@/lib/utils";
import type { ConfirmOptions } from "@/components/ConfirmDialog";
import { toast } from "sonner";

interface KeysDialogProps {
  open: boolean;
  keys: SSHKeyMeta[];
  onOpenChange: (open: boolean) => void;
  onKeysChanged: (next: SSHKeyMeta[]) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

export function KeysDialog({
  open,
  keys,
  onOpenChange,
  onKeysChanged,
  confirm,
}: KeysDialogProps) {
  const [genName, setGenName] = useState("");
  const [genComment, setGenComment] = useState("nbtool");
  const [genBusy, setGenBusy] = useState(false);

  const [impName, setImpName] = useState("");
  const [impContent, setImpContent] = useState("");
  const [impBusy, setImpBusy] = useState(false);

  const [error, setError] = useState("");

  async function refreshKeys() {
    const res = await api.listKeys();
    onKeysChanged(res.keys || []);
  }

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!genName.trim()) {
      setError("请输入新密钥名称");
      return;
    }
    setGenBusy(true);
    try {
      await api.generateKey(genName.trim(), genComment.trim() || "nbtool");
      setGenName("");
      await refreshKeys();
      toast.success("Ed25519 密钥对已生成");
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成密钥失败");
    } finally {
      setGenBusy(false);
    }
  }

  async function handleImport(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!impName.trim() || !impContent.trim()) {
      setError("请填写密钥名称并粘贴私钥内容");
      return;
    }
    setImpBusy(true);
    try {
      await api.importKey(impName.trim(), impContent);
      setImpName("");
      setImpContent("");
      await refreshKeys();
      toast.success("私钥校验通过并已导入");
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入私钥失败");
    } finally {
      setImpBusy(false);
    }
  }

  async function handleDelete(k: SSHKeyMeta) {
    const ok = await confirm({
      title: `删除 SSH 密钥：${k.name}`,
      message: `确定永久删除托管私钥「${k.name}」吗？\n删除后无法恢复（目标机器上的 authorized_keys 需手动清理）。`,
      okLabel: "永久删除",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      await api.deleteKey(k.name);
      await refreshKeys();
      toast.success(`已删除密钥 ${k.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,680px)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-brand-text" aria-hidden="true" />
            SSH 密钥托管
          </DialogTitle>
          <DialogDescription>
            私钥保存在控制器容器 /data/keys/（0600），被引用的密钥受保护无法删除。
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="flex flex-col gap-5">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[12.5px] text-danger"
            >
              {error}
            </div>
          )}

          {/* Key list */}
          <div className="flex flex-col gap-2">
            <h3 className="text-[12.5px] font-semibold text-text-muted">
              已托管密钥（{keys.length}）
            </h3>
            {keys.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-[12.5px] text-text-muted">
                暂无托管 SSH 密钥，请在下方生成或导入。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {keys.map((k) => {
                  const refs = k.referenced_by || [];
                  const authCmd = k.public_key
                    ? `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo ${shellQuote(
                        k.public_key
                      )} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`
                    : "";
                  return (
                    <div
                      key={k.name}
                      className="flex flex-col gap-2 rounded-lg border border-border bg-surface-sub/60 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-[13px] font-semibold text-text">
                            {k.name}
                          </span>
                          <span className="ml-2 text-[11.5px] text-text-muted">
                            {refs.length ? `引用节点: ${refs.join(", ")}` : "未被引用"}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {k.public_key && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => copyText(k.public_key, "公钥已复制")}
                            >
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              复制公钥
                            </Button>
                          )}
                          {authCmd && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => copyText(authCmd, "已复制 authorized_keys 写入命令")}
                            >
                              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                              授权命令
                            </Button>
                          )}
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={refs.length > 0}
                            title={
                              refs.length > 0
                                ? `正在被以下节点使用，无法删除：${refs.join(", ")}`
                                : `永久删除私钥 ${k.name}`
                            }
                            onClick={() => handleDelete(k)}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            删除
                          </Button>
                        </div>
                      </div>
                      {k.fingerprint && (
                        <div className="truncate font-mono text-[11.5px] text-text-muted">
                          {k.fingerprint}
                        </div>
                      )}
                      {k.public_key && (
                        <div className="break-all rounded bg-surface px-2.5 py-1.5 font-mono text-[11px] text-text-muted border border-border-subtle">
                          {k.public_key}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Generate */}
          <form
            onSubmit={handleGenerate}
            className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-sub/40 p-3.5"
          >
            <h3 className="text-[13px] font-semibold text-text">生成 Ed25519 密钥对</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <FieldLabel htmlFor="kg-name">密钥名称</FieldLabel>
                <Input
                  id="kg-name"
                  value={genName}
                  onChange={(e) => setGenName(e.target.value)}
                  placeholder="nbtool-ed25519"
                  className="font-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <FieldLabel htmlFor="kg-comment">备注</FieldLabel>
                <Input
                  id="kg-comment"
                  value={genComment}
                  onChange={(e) => setGenComment(e.target.value)}
                  placeholder="nbtool"
                />
              </div>
            </div>
            <div>
              <Button type="submit" variant="primary" size="sm" loading={genBusy}>
                {genBusy ? "生成中…" : "生成密钥对"}
              </Button>
            </div>
          </form>

          {/* Import */}
          <form
            onSubmit={handleImport}
            className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-sub/40 p-3.5"
          >
            <h3 className="text-[13px] font-semibold text-text">导入已有私钥</h3>
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="ki-name">保存名称</FieldLabel>
              <Input
                id="ki-name"
                value={impName}
                onChange={(e) => setImpName(e.target.value)}
                placeholder="existing-key"
                className="font-mono"
              />
            </div>
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="ki-content">私钥内容（OpenSSH / PEM）</FieldLabel>
              <Textarea
                id="ki-content"
                value={impContent}
                onChange={(e) => setImpContent(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              />
            </div>
            <div>
              <Button type="submit" variant="outline" size="sm" loading={impBusy}>
                {impBusy ? "导入中…" : "校验并导入"}
              </Button>
            </div>
          </form>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
