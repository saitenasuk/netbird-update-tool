import { Badge } from "@/components/ui/badge";
import type { FleetAnalysis } from "@/lib/fleet";
import { ALL_CONTROL_SERVICES, type UpstreamSnapshot } from "@/types/api";
import { fmtVer } from "@/lib/utils";

interface UpgradeAllSummaryProps {
  fleet: FleetAnalysis;
  upstream: UpstreamSnapshot | null;
}

export function UpgradeAllSummary({ fleet, upstream }: UpgradeAllSummaryProps) {
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      {/* Stage 1: Control Center */}
      <section className="overflow-hidden rounded-lg border border-border bg-surface-sub/50">
        <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
          <span className="text-[12.5px] font-semibold text-text">
            阶段 1 · 控制中心（{fleet.controlNodes.length} 台）
          </span>
          <span className="text-[12px] text-text-muted">失败将中止阶段 2</span>
        </div>
        <div className="divide-y divide-border-subtle bg-surface">
          {fleet.controlNodes.length === 0 ? (
            <div className="px-3 py-2 text-[12px] text-text-muted">未配置控制中心节点</div>
          ) : (
            fleet.controlNodes.map((h) => {
              const cc = h.node.control_center;
              const probe = h.wrap?.control_center;
              const pendingSvcs = ALL_CONTROL_SERVICES.filter((svc) => {
                const cur = probe?.services?.[svc];
                const up = upstream?.images?.[svc];
                return (
                  cc?.image_mode === "controller_push" &&
                  Boolean(up?.config_digest && cur?.image_id && cur.image_id !== up.config_digest)
                );
              });

              let statusBadge = <Badge variant="neutral">尚未探测，执行时检测</Badge>;
              if (h.probeErr && !probe) {
                statusBadge = <Badge variant="danger">存在异常，建议先排查</Badge>;
              } else if (probe) {
                if (pendingSvcs.length > 0) {
                  statusBadge = (
                    <Badge variant="warn">
                      {pendingSvcs.length} 项待更新（{pendingSvcs.join("、")}）
                    </Badge>
                  );
                } else {
                  statusBadge = <Badge variant="ok">已是最新，自动跳过</Badge>;
                }
              }

              return (
                <div
                  key={h.node.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-text">{h.node.name}</span>
                    <Badge variant="chip">
                      {cc?.image_mode === "registry_proxy" ? "Registry 反代" : "镜像流式推送"}
                    </Badge>
                  </div>
                  {statusBadge}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Stage 2: Clients */}
      <section className="overflow-hidden rounded-lg border border-border bg-surface-sub/50">
        <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
          <span className="text-[12.5px] font-semibold text-text">
            阶段 2 · 客户端节点（{fleet.clientNodes.length} 台）
          </span>
          <span className="text-[12px] text-text-muted">按顺序逐台升级</span>
        </div>
        <div className="max-h-[210px] divide-y divide-border-subtle overflow-y-auto bg-surface">
          {fleet.clientNodes.length === 0 ? (
            <div className="px-3 py-2 text-[12px] text-text-muted">未配置客户端节点</div>
          ) : (
            fleet.clientNodes.map((h) => {
              const modeChip = h.node.client?.download_mode === "direct" ? "直连 APT" : "离线推送";
              const p = h.wrap?.client;

              let statusBadge = <Badge variant="neutral">尚未探测，执行时检测</Badge>;
              if (h.probeErr && !p) {
                statusBadge = <Badge variant="danger">存在异常，建议先排查</Badge>;
              } else if (p) {
                if (h.clientUpdate) {
                  statusBadge = (
                    <Badge variant="warn" className="tabular">
                      {fmtVer(h.clientCur)} → {fmtVer(h.clientLatest)}
                    </Badge>
                  );
                } else {
                  statusBadge = <Badge variant="ok">已是最新，自动跳过</Badge>;
                }
              }

              return (
                <div
                  key={h.node.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-text">{h.node.name}</span>
                    <Badge variant="chip">{modeChip}</Badge>
                  </div>
                  {statusBadge}
                </div>
              );
            })
          )}
        </div>
      </section>

      <p className="text-[12px] leading-relaxed text-text-muted">
        {fleet.totalUpdates === 0
          ? "当前已探测节点均为最新版本；继续执行将逐台复核，无变更节点自动跳过（零重启）。"
          : "控制中心通过容器健康检查后才会开始升级客户端；版本已一致的节点自动跳过，不产生额外传输与重启。"}
      </p>
    </div>
  );
}
