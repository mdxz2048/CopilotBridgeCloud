# 单设备试点交接

[公网出口和直连试验](../acceptance/tsnet/cn-stun-trial.md)只验证了网络通道。开发版尚未开启生产流量。

## 组成

1. App 在未打包 Windows 环境显式启用助手，账户和安装 UUID 均须匹配。助手通过独立产品网络访问网关。操作说明见 App 的 tools/bridge-net/README.md。
2. 树莓派运行独立仓库 copilot-bridge-gateway，按 WhoIs 确认客户端，并核对 X-Device-ID。仅手工绑定一个试点终端。业务转发开关默认关闭。
3. Mac 提供可选 docker-compose.bridge-origin.yml 叠加配置，应与现有 API 位于同一 Compose 项目。BRIDGE_LAN_IP 指定 Mac 的固定局域网地址，BRIDGE_TLS_DIR 指向仓库外的只读证书目录。服务端使用 server.crt、server.key，DNS SAN 为 ai.mddxz.top；gateway-ca.crt 是试点网关专属签发 CA。两个方向使用不同的信任根。防火墙限制来源为树莓派。只在隔离环境签发试验凭据。不要替换网站证书或改动现有 8080 回源。
4. 数据库迁移 0019 增加登记、绑定和撤销队列。先在测试库运行 pnpm --filter @bridge/db test。设备状态、安装 ID、公钥、账号或 authVersion 变化会在同一事务内排队撤销。network.ts 是服务端数据库操作层，当前无公网登记接口。确认时的 StableID 和控制面凭据 ID 必须由受信网关及控制面查询提供。不能采信桌面端自报。

## 尚未上线的依赖

独立的受限控制面代理、认证登记接口、过期清理和撤销工作器尚未接线。手动试点的 Mac API 保留旧版 DPoP 和设备鉴权，只靠数据库迁移无法自动撤销已建立的网络流。需另行验收真实三端链路、断线、凭据隔离、计费和回滚。停止试点时先禁用客户端助手，再关闭树莓派转发、停用专用 Caddy 并撤销测试节点。既有网站和 GCP 回源无需改变。
