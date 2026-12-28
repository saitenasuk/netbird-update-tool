import { useEffect, useState, type FormEvent } from "react";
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
import { FieldLabel } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import type { BackupEntry, JobMeta, NodeConfig } from "@/types/api";
import { formatBytes } from "@/lib/utils";
import type { ConfirmOptions } from "@/components/ConfirmDialog";
import { toast } from "sonner";

interface RollbackDialogProps {
  open: boolean;
  node: NodeConfig | null;
  backups: BackupEntry[];
  preselectTs?: string;
  onOpenChange: (open: boolean) => void;
  onStarted: (job: JobMeta) => Promise<void>;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

export function RollbackDialog({
  open,
  node,
  backups,
  preselectTs,
  onOpenChange,
  onStarted,
  confirm,
}: RollbackDialogProps) {
  const [ts, setTs] = useState("");
  const [restoreData, setRestoreData] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError("");
    setRestoreData(false);
    const preferred =
      (preselectTs && backups.find((b) => b.timestamp === preselectTs && b.services.length > 0)) ||
      backups.find((b) => b.services.length > 0);
    setTs(preferred?.timestamp || "");
  }, [open, backups, preselectTs]);

  const chosen = backups.find((b) => b.timestamp === ts);
  const hasData = Boolean(chosen?.data_file);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!node || !ts) {
      setError("请选择有效的镜像回滚点");
      return;
    }
    const doRestoreData = restoreData && hasData;
    if (doRestoreData) {
      const ok = await confirm({
        title: "确认连同数据目录一起回滚",
        message: `将把控制中心镜像回滚至 backup-${ts}，并覆盖还原对应的数据库归档（还原前会自动备份当前数据）。\n\n此回滚点之后新增的设备与配置将会丢失，确定继续吗？`,
        okLabel: "确认覆盖并回滚",
        danger: true,
      });
      if (!ok) return;
    }

    setError("");
    setSubmitting(true);
    try {
      const job = await api.startRollbackControl({
        node_id: node.id,
        timestamp: ts,
        restore_data: doRestoreData,
      });
      onOpenChange(false);
      toast.success(`回滚任务已启动（backup-${ts}）`);
      await onStarted(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动回滚失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,520px)]">
        <DialogHeader>
          <DialogTitle>控制中心回滚</DialogTitle>
          <DialogDescription>
            {node ? `节点：${node.name}（${node.ssh.host}）` : ""}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col">
          <DialogBody className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="rb-ts">选择备份时间点</FieldLabel>
              <Select
                value={ts}
                onValueChange={(v) => {
                  setTs(v);
                  const nextEntry = backups.find((b) => b.timestamp === v);
                  if (!nextEntry?.data_file) setRestoreData(false);
                }}
              >
                <SelectTrigger id="rb-ts">
                  <SelectValue placeholder="选择备份点" />
                </SelectTrigger>
                <SelectContent>
                  {backups.map((b) => (
                    <SelectItem
                      key={b.timestamp}
                      value={b.timestamp}
                      disabled={!b.services?.length}
                    >
                      {b.timestamp} [{b.services?.length ? b.services.join(",") : "无镜像标签"}]
                      {b.data_file ? ` · 含数据 ${formatBytes(b.data_size)}` : " · 无数据归档"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <label
                className={`inline-flex select-none items-center gap-2 text-[13px] ${
                  hasData ? "cursor-pointer text-text" : "cursor-not-allowed text-text-muted opacity-60"
                }`}
              >
                <Checkbox
                  checked={restoreData && hasData}
                  disabled={!hasData}
                  onCheckedChange={(v) => setRestoreData(Boolean(v))}
                />
                <span>同时还原对应的数据目录归档（覆盖数据库）</span>
              </label>

              {!hasData && (
                <p className="text-[12px] text-text-muted">
                  该时间点仅存在镜像备份标签，未检测到数据归档文件。
                </p>
              )}

              {restoreData && hasData && (
                <div className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[12px] text-danger">
                  高危提示：还原数据归档会覆盖当前 SQLite 数据库（还原前会自动备份当前数据），该时间点之后新增的设备与规则将会丢失。
                </div>
              )}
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
            <div />
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" variant="danger" size="sm" loading={submitting}>
                {submitting ? "提交中…" : "开始回滚"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
