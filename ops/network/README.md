# tsnet 试点运维

Mac 上的 `bridge-network` 负责登录设备的注册、确认与撤销。`bridge-network-edge` 保持两套独立的双向 TLS 信任链，连接 GCP 公开 HTTPS 入口和树莓派产品网络网关。原 API、Web、数据库和个人 Tailscale 继续承担原有职责。

## 首次部署或替换前测试

1. 使用 `packages/db/migrations/0019_network_bindings.sql`，先备份、确认 Drizzle 迁移记录，再按数据库标准流程部署。2026-12-23 的 Mac 生产库已经应用 `0019`。现有生产实例可先做只读核对。
2. 在 CI 或测试环境用仓库 `Dockerfile` 的 `api` target 构建同一 Git 提交的镜像。镜像包含 `apps/api/dist/network-service.js`。使用验证过的 API 和 Caddy 镜像 digest。确认 Mac 的 `LAN_ADDR` 有 DHCP 保留，并核对 GCP、Mac、Pi 的证书 SAN、EKU、信任链和有效期。
3. 将证书和环境文件放在仓库外的私有目录。Compose 插值环境需要 `BRIDGE_API_IMAGE`、`BRIDGE_CADDY_IMAGE`、`NETWORK_ENV_FILE`、`CONTROL_CERT_DIR`、`EDGE_CERT_DIR`、`LAN_ADDR` 和 `MAC_ADDR`。`NETWORK_ENV_FILE` 权限用 `0600`，包含 `DATABASE_URL`、`ACCESS_SECRET`、`PUBLIC_BASE_URL`、随机占位 `REFRESH_TOKEN_PEPPER` 和 `PROVIDER_MASTER_KEY`、`BROKER_ADDR`、`GATEWAY_ID`、`GATEWAY_IP`、`NETWORK_ENABLED`。`NETWORK_ENABLED=1` 启用接入，`NETWORK_PILOT_USERS=*` 或省略名单允许所有账号下已验证且开启 Headscale 的终端。若仍需限制试点，显式填写逗号分隔的账号 UUID。显式空名单拒绝注册和转发，撤销仍可用。
4. 确认生产应用 Docker 网络上有 `api` 别名，并准备独立非 `internal` 的 `bridge-uplink`。两个 sidecar 都连接这两个网络。Mac 使用 `docker compose --env-file /path/to/compose.env -f ops/network/compose.yaml config --quiet` 检查配置。检查现有 sidecar 是否占用了相同名称别名和端口。对已有环境安排明确的切换窗口，避免启动第二套抢占 `9443` 和 `14882`。
5. 在新测试环境使用同一 Compose 参数执行 `up -d --wait`。生产替换时先保留旧容器配置、镜像 digest、挂载目录和反向切换步骤，再替换 sidecar。Compose healthcheck 只检查数据库连通性和试点表。还要实测 GCP 入口到 Mac 的 mTLS、Pi 到 Mac 的 mTLS、专用账号 enroll/confirm、真实模型 SSE、撤销和普通 HTTPS。

## 更新和回退

- Mac sidecar 通过更新镜像 digest 和配置文件升级。`NETWORK_ENABLED=0` 在下次启动时停止新注册和产品网转发，并让 worker 回收绑定。对于已投产的旧版 sidecar，先使用客户端 `BRIDGE_DISABLE_NETWORK=1` 验证 HTTPS 回退。
- GCP 的公共配置只添加 `ops/network/edge.conf` 对应的 enroll/revoke location。备份现行 include，运行 `sudo nginx -t` 后再 reload。`proxy_next_upstream off` 保留。撤销仍需运行时，先让试点账号退出并等数据库绑定 `REVOKED`，再撤掉 include。
- Pi 的常驻网关由 `systemctl --user` 管理。把编译后的二进制以同目录新文件上传，校验 SHA-256 后备份旧文件，再原子替换并重启这一个用户服务。通过管理网确认服务状态和产品网业务健康。回退时恢复旧二进制与旧环境文件。Linux 架构以 Pi 的 `uname -m` 为准。
- 回退时保留数据库新增表、迁移历史及验收账本。已有用户的后续写入继续留在生产库。

## 发布门槛

- 日常监控 Mac `/ready`、端到端模型请求、`network_revocations` 积压及最大等待时长。关注 GCP broker 超时、Headscale 节点回收、DERP 延迟、证书到期、Pi 用户服务重启和 Mac 局域网地址漂移。`/ready` 200 只代表数据库查询成功。Mac 现行三张叶证书的到期时间为 2027-03-23 06:15 UTC。
- 先做证书轮换演练。准备新证书，先部署能信任新旧签发链的接收端，再切换出示证书的一端。逐对校验 GCP → Mac、Mac → GCP、Pi → Mac。确认全量切换后移除旧信任。`issue-pilot.sh` 供空目录首次签发。
- Headscale 明确限制桌面试点标签到 Pi 产品网 `8443`，并复核旧探测路由的放行范围。大陆 STUNOnly 仅用于试点。扩大前审查自建方案、第三方政策与隐私、容量和故障演练。不要用个人 Tailscale 做故障注入。
- 新版白名单、无效设备回收、端到端证书轮换和运维告警要在测试环境验收。控制面大面积故障期间，客户端可能走 DERP 或公开 HTTPS，取决于实际链路和探测结果。

## 验收工具

`scripts/diagnostics/tsnet-fixture.mjs` 通过 stdin 接收 JSON。在能连接生产库的 API 容器中执行，`create` 创建限定模型的短期 PAYG 测试账号和独立 `TEST_GRANT`，`close` 软删除账号、撤销设备、排队撤销残留绑定并输出验收账本。两个动作都用新生成的 `tsnet-<UUID>@example.test` 邮箱。真实生成会调用实际供应商，使用该账号赠送的测试额度。应在调用方 `finally` 中执行 `close`，随后查询绑定最终是否 `REVOKED`。
