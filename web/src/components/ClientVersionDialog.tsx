import { useEffect, useMemo, useState, type FormEvent } from "react";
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
import { FieldLabel, Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { pickClientVersions } from "@/lib/fleet";
import type { AptPackageEntry, JobMeta, NodeConfig } from "@/types/api";
import { fmtVer, formatBytes, normVer } from "@/lib/utils";
import { toast } from "sonner";

interface ClientVersionDialogProps {
  open: boolean;
  node: NodeConfig | null;
  arch: string;
  currentVersion: string;
  versions: AptPackageEntry[];
  preselectVer?: string;
  defaultForce?: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (job: JobMeta) => Promise<void>;
}

export function ClientVersionDialog({
  open,
  node,
  arch,
  currentVersion,
  versions,
  preselectVer = "",
  defaultForce = false,
  onOpenChange,
  onStarted,
}: ClientVersionDialogProps) {
  const [selectedVer, setSelectedVer] = useState("");
  const [customVer, setCustomVer] = useState("");
  const [force, setForce] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const curNorm = normVer(currentVersion);
  const visibleVersions = useMemo(
    () => pickClientVersions(versions, currentVersion, 7, preselectVer),
    [versions, currentVersion, preselectVer]
  );

  useEffect(() => {
    if (!open) return;
    setError("");
    setCustomVer("");
    setForce(defaultForce);
    setSelectedVer(preselectVer || visibleVersions[0]?.version || "");
  }, [open, preselectVer, defaultForce, visibleVersions]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!node) return;
    const targetVer = customVer.trim() || selectedVer;
    if (!targetVer) {
      setError("请选择或手动输入目标版本号");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const job = await api.startUpgradeClient({
        node_ids: [node.id],
        target_version: targetVer,
        force,
      });
      onOpenChange(false);
      toast.success(`已启动切换至 ${fmtVer(targetVer)}`);
      await onStarted(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,480px)]">
        <DialogHeader>
          <DialogTitle>指定客户端版本 / 回滚</DialogTitle>
          <DialogDescription>
            {node
              ? `节点：${node.name}（当前 ${currentVersion ? fmtVer(currentVersion) : "未知"}，架构 ${arch}）`
              : ""}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col">
          <DialogBody className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="cv-select" hint="最近 7 个可选版本，其他版本可手动输入">
                官方 APT 稳定版列表
              </FieldLabel>
              {visibleVersions.length > 0 ? (
                <Select value={selectedVer} onValueChange={setSelectedVer}>
                  <SelectTrigger id="cv-select">
                    <SelectValue placeholder="选择目标版本" />
                  </SelectTrigger>
                  <SelectContent>
                    {visibleVersions.map((item) => {
                      const isCurrent = Boolean(curNorm && normVer(item.version) === curNorm);
                      return (
                        <SelectItem key={item.version} value={item.version}>
                          {fmtVer(item.version)} ({formatBytes(item.size)})
                          {isCurrent ? "（当前）" : ""}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              ) : (
                <div className="rounded-md border border-dashed border-border px-3 py-2 text-[12.5px] text-text-muted">
                  暂未获取到 APT 版本列表，请在下方手动输入。
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="cv-custom" hint="优先于上方下拉">
                手动输入版本号
              </FieldLabel>
              <Input
                id="cv-custom"
                value={customVer}
                onChange={(e) => setCustomVer(e.target.value)}
                placeholder="例如：0.86.0"
                className="font-mono"
              />
            </div>

            <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[12.5px] text-text">
              <Checkbox checked={force} onCheckedChange={(v) => setForce(Boolean(v))} />
              <span>即使当前版本相同也强制重新安装</span>
            </label>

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
              <Button type="submit" variant="primary" size="sm" loading={submitting}>
                {submitting ? "提交中…" : "执行切换"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
