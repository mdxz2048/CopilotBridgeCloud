# 新版 sidecar Compose 预演与反切记录 · 2026-12-23

目标：用仓库 `ops/network/compose.yaml` + 新构建的 API 镜像替换 `~/bridge-live/deploy.py` 起的旧 sidecar（`docker run` 生产镜像 + 挂载 `tsx` 源文件），验证名单内/名单外账号和关闭开关后的行为，再切回旧 sidecar。窗口约 16:15–16:24（UTC+8），只影响试点产品网 sidecar；生产网站/API/个人 Tailscale 未动。

## 构建与配置

- 源码：Cloud `8ab505d`（代码 `0025b18`）、App `b0c3cf9` 的仓库快照，传到 Mac `~/bridge-live/tsnet-deploy/src`。
- 镜像：Mac 上 `docker build --target api -t bridge-api-tsnet:20261223 .` 成功；`docker inspect --format {{.Id}}` 得 `sha256:9925ea20969303bd52d43d0adccd3a322f09426e2fd0ceca63fe8083caf6fb6f`；固定为 `bridge-api-tsnet@sha256:9925ea…`。Caddy 沿用现有 `caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0`。仓库 `ops/network/Caddyfile` 与现场 `~/bridge-live/Caddyfile` 的 SHA-256 相同（`df8343a6…`）。
- 环境文件：`~/bridge-live/tsnet-deploy/compose.env` 与 `network.env`（均 0600）。`compose.env`：`BRIDGE_API_IMAGE`、`BRIDGE_CADDY_IMAGE`、`NETWORK_ENV_FILE`、`CONTROL_CERT_DIR=~/bridge-live/control`、`EDGE_CERT_DIR=~/bridge-live/edge`、`LAN_ADDR=192.168.0.117`、`MAC_ADDR=100.99.190.37`。`network.env`：`DATABASE_URL`、`ACCESS_SECRET`、`PUBLIC_BASE_URL`（取自生产 API 容器）、`BROKER_ADDR`、`GATEWAY_ID`、`GATEWAY_IP`（取自旧 `bridge-network`）、`REFRESH_TOKEN_PEPPER`/`PROVIDER_MASTER_KEY`（随机占位）、`NETWORK_ENABLED`、`NETWORK_PILOT_USERS`。
- `docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars config --quiet` 通过。外部网络 `ai-bridge-prod_default`、`bridge-uplink` 原样复用，没有新建网络。
- 旧 sidecar 的完整配置已存 `~/bridge-live/tsnet-deploy/rollback-inspect.json`，旧容器 `bridge-network`、`bridge-network-edge` 保留未删。

## 切换与结果

1. `docker stop bridge-network bridge-network-edge` → `compose up -d --wait`：`bridge-net-sidecars-bridge-network-1`（healthy）、`bridge-net-sidecars-bridge-network-edge-1`（healthy；`192.168.0.117:9443`、`100.99.190.37:14882`）。healthcheck 间隔 30 s，就绪约 30–60 s。
2. **名单内账号**（fixture `3f6bfeb0-fdfc-4201-8bc1-d6fd098d535c`，`NETWORK_PILOT_USERS` 只含该账号）：`tsnet-live-acceptance.mjs` PASS。登录→enroll ok→confirm ok→直连 3054 ms→`/v1/models` 直连 200；direct SSE `69ba6e34-74ec-4687-a865-e0a7aaeda019`（1167/1309 ms）、relay 269 ms 与 SSE `14dfca05-c8d0-4f77-b086-13841748d4e8`（1114/1234 ms）、恢复直连 28 ms 与 SSE `0ae42598-f262-4355-88e2-0744413fc17d`（1186/1349 ms）、cancel `32043617-0845-4688-baca-5307e7cb5cc8`，各 1 次提交；`enrollments=1`。DB：绑定 `1d0ab816-2d18-47c3-a202-2cb96ec38a15` ENROLLING→BOUND（`stable_node_id=22`、ticket consumed=1）→logout 后 REVOKED；usage 3×SETTLED 3 点 + 1×METERING_ERROR 0。
3. **名单外账号**（fixture `b9e4d8de-b47c-4f85-9efe-e55897a88595`，不在名单）：enroll 403（客户端 `Network enroll 403`），状态 `https/retry`，`/v1/models` 走 https 200；数据库无绑定记录。
4. **关闭开关**：`NETWORK_ENABLED=0`（名单仍含 `9606bdd7-5792-48b4-9d17-c779250bbf7b`）`compose up -d --wait` 后，enroll 403、`/v1/models` 走 https 200。另在 `1→0` 的切换中，先让该账号 BOUND（绑定 `20ecedaf-65dc-4a20-a6f9-2d566220599b`，direct ready），改 `NETWORK_ENABLED=0` 重启后：绑定时 08:21:54.936Z REVOKED（`queueInactiveNetworkBindings(db, [])` 回收，待处理 0），客户端观察在 08:22:05 转 `https/retry`。
5. **反切**：`compose down` 删除两个新容器 → `docker start bridge-network bridge-network-edge`；旧 `bridge-network` 内 `fetch /ready` 返回 200，端口与 `docker ps` 恢复原状。收尾：所有 `tsnet-%` 测试绑定 23 条全部 `REVOKED`、`network_revocations` 待处理 0、测试用户均 `DELETED`。

## 自启与其他现场检查

- Pi：`loginctl show-user mdxz` → `Linger=yes`；`systemctl --user is-enabled bridge-gw` → `enabled`，`active`，`Restart=on-failure`。
- GCP：`systemctl is-enabled bridge-net bridge-broker` → 均 `enabled`，`active`，`Restart=on-failure`。
- Mac Docker：Docker Desktop 正在登录会话中运行（`launchctl list` 有 `com.docker.helper` 与 `application.com.docker.docker.*`，`/Library/LaunchDaemons/com.docker.socket.plist`、`com.docker.vmnetd.plist` 存在）；Docker 的 settings-store 受 macOS 隐私保护，无法从 ssh 读取“登录时启动”开关，需在 Docker Desktop 设置里人工确认。
- Mac DHCP：`ipconfig getpacket en0` → `yiaddr=192.168.0.117`、`router=192.168.0.1`、`lease_time=0x1c20`（2 小时）；地址保留在路由器侧，无法从主机确认，需在路由器后台核对。

## 生产切换窗口步骤（待排期）

```sh
# 在 Mac，先确认 ai-bridge-prod 四容器与旧 sidecar 状态
docker ps --format '{{.Names}} {{.Status}}'
cd ~/bridge-live/tsnet-deploy/src
export PATH=/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:$PATH
docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars config --quiet
docker stop bridge-network bridge-network-edge
docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars up -d --wait
# 验证：docker ps、容器内 /ready、Windows 试点账号 acceptance、DB 绑定与回收、公开 /health

# 反切（回旧 sidecar）
docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars down
docker start bridge-network bridge-network-edge
```

切换前更新 `NETWORK_PILOT_USERS` 为实际试点账号 UUID；改名单或 `NETWORK_ENABLED` 后用 `compose up -d` 重建 `bridge-network` 生效。仍待：大请求端到端压测（`TSNET-HANDOFF.md`）、设备证明时间偏差 60→180 的决定、正式切换窗口安排。
