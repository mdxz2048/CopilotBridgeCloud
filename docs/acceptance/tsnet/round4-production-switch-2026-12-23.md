# 新版 sidecar 生产切换记录 · 2026-12-23

预演通过后按记录命令把 Mac 上的试点 sidecar 切到 `ops/network/compose.yaml` 的新版容器（UTC+8 约 16:47–16:52）。旧 `bridge-network`、`bridge-network-edge` 容器只 stop 不删，保留反切。默认关闭、空名单上线，待实际试点用户 UUID 再开启。

## 配置

- `~/bridge-live/tsnet-deploy/network.env`：`NETWORK_ENABLED=0`、`NETWORK_PILOT_USERS=`（空）。其余键同预演（`DATABASE_URL`/`ACCESS_SECRET`/`PUBLIC_BASE_URL`/`BROKER_ADDR`/`GATEWAY_ID`/`GATEWAY_IP` 等）。
- `compose.env`：`BRIDGE_API_IMAGE=bridge-api-tsnet@sha256:9925ea20969303bd52d43d0adccd3a322f09426e2fd0ceca63fe8083caf6fb6f`、`BRIDGE_CADDY_IMAGE=caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0`、`LAN_ADDR=192.168.0.117`、`MAC_ADDR=100.99.190.37`。
- `docker compose ... config --quiet` 通过。

## 操作与验证

1. `docker stop bridge-network bridge-network-edge`，再执行 `docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars up -d --wait`：`bridge-net-sidecars-bridge-network-1` healthy、`bridge-net-sidecars-bridge-network-edge-1` 监听 `192.168.0.117:9443` 与 `100.99.190.37:14882`。
2. 公开 `https://ai.mddxz.top/health` 返回 200。
3. 关闭态验证（临时 fixture `74340131-be0e-41e6-9b7d-f622c9cac636`）：登录成功，enroll 返回 403（`Network enroll 403`），状态 `https/retry`，`/v1/models` 走 HTTPS 200；fixture close 后无绑定、`network_revocations` 待处理 0、`tsnet-%` 用户均 `DELETED`。

## 开启试点

改 `~/bridge-live/tsnet-deploy/network.env` 的 `NETWORK_PILOT_USERS=<uuid,uuid>`、`NETWORK_ENABLED=1`，再执行 `docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars up -d --wait`（会重建 `bridge-network`）。

## 反切（回旧 sidecar）

```sh
cd ~/bridge-live/tsnet-deploy/src
export PATH=/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:$PATH
docker compose --env-file ~/bridge-live/tsnet-deploy/compose.env -f ops/network/compose.yaml -p bridge-net-sidecars down
docker start bridge-network bridge-network-edge
```
