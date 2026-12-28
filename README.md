# NetBird 更新台 v2

Zero-Agent NetBird 自部署控制中心（传统 4 容器架构）与 Linux 客户端升级更新 Web 控制台。

## 核心特性

- **零远程脚本 / Zero-Agent**：未来新增客户端只需在 Web 界面填 SSH 信息并授权公钥，目标机器无需预置脚本或常驻 Agent。
- **控制中心官方镜像更新（绕开国内镜像源缓存滞后）**：
  - `controller_push`（默认）：控制器通过内置 `crane` 查询并直拉官方 Docker Hub（`index.docker.io`）精确摘要，通过 SSH 流式推送至目标机 `docker load`（无需目标机安装代理或 `zstd`）。
  - `registry_proxy`（可选）：兼容自建实时反代（如 `hubproxy`），先拉取候选镜像做防撕裂与摘要比对，确认更新后才备份与打标。
  - **防版本撕裂**：自动校验 `management / signal / relay` 版本一致性，不一致则中止重建。
  - **按需备份 + 自动清理**：无变更 0 传输不打备份；有变更时按保留份数自动清理过期 `netbird-data-*.tar.gz` 与 `:backup-*` 镜像标签。
  - **一键回滚**：支持回滚镜像标签，并可选还原对应时间点的数据归档（还原前自动备份当前数据）。
- **客户端智能升级（免代理离线推送）**：
  - `relay_push`（国内机默认）：控制器从官方 `pkgs.netbird.io` 下载对应架构（`amd64` / `arm64`）`.deb`，校验 SHA256 后经 SSH 推送离线安装，国内节点彻底无需安装代理。
  - `direct`（海外机默认）：仅刷新单源 APT（`netbird.list`）并安装/降级指定版本。
  - **防断网自杀**：默认通过 `systemd-run`（无则回退 `nohup setsid`）脱离 SSH 会话执行，NetBird 重启闪断后自动重连拉取日志与退出码。
  - **版本一致自动跳过** & 支持任意历史版本切换/回滚。
- **实时 SSE 日志终端 & 任务历史** + 原生 `<dialog>` 暗色/浅色自适应 Web UI + SSH 密钥托管。

## 快速部署（拉取 GHCR 镜像）

```yaml
services:
  nbtool:
    image: ghcr.io/saitenasuk/netbird-update-tool:latest
    container_name: netbird-update-tool
    restart: unless-stopped
    network_mode: host
    environment:
      NB_BIND: "0.0.0.0"
      NB_PORT: "8770"
      NB_COM_PASSWORD: "CHANGE_ME_STRONG_PASSWORD"
      TZ: "Asia/Shanghai"
    volumes:
      - ./data:/data
```

启动后访问 `http://<LAN-IP>:8770`。容器以 UID/GID `1000:1000` 运行，挂载目录内的 `keys/` 请保持 `0700`、私钥保持 `0600`。

## 节点配置（`/data/nodes.yaml`）

可直接通过 Web 界面「添加节点」管理，也可手动编辑：

```yaml
nodes:
  - id: nb-console
    name: 控制中心节点
    ssh:
      host: 127.0.0.1
      port: 22
      user: root
      key_name: nbtool-ed25519
      sudo: false
    roles: [control_center, client]
    control_center:
      compose_dir: /opt/netbird
      stack_name: netbird
      data_dir: /opt/netbird/management
      backup_dir: /opt/netbird/backups
      backup_keep: 7
      services: [management, dashboard, signal, relay]
      platform: linux/amd64
      image_mode: controller_push
      registry_proxy: ""
    client:
      download_mode: relay_push
      install_mode: auto
      detach: true

  - id: client-node-1
    name: 海外客户端示例
    ssh:
      host: 127.0.0.1
      port: 22
      user: ubuntu
      key_name: nbtool-ed25519
      sudo: true
    roles: [client]
    client:
      download_mode: direct
      install_mode: auto
      detach: true
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NB_BIND` | `0.0.0.0` | 监听地址 |
| `NB_PORT` | `8770` | 监听端口 |
| `NB_COM_PASSWORD` | 空 | 控制台登录密码（也兼容 `NB_PASSWORD`）；为空则关闭登录鉴权 |
| `NB_DATA_DIR` | `/data` | 数据持久化目录 |
| `GITHUB_TOKEN` | 空 | 可选，用于提高 GitHub Releases API 速率限制 |

## 本地测试

```bash
pip install -r requirements.txt -r requirements-dev.txt
pytest -q
```
