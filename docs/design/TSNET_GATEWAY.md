# Copilot Bridge 的 tsnet 接入设计

实施顺序、验收标准和回滚演练见[开发计划](TSNET_DEVELOPMENT_PLAN.md)。

**建议保留 GCP → Mac 的现有主备回源。新增 Windows → 树莓派 → Mac 的产品专用通道，按请求选路。** Mac 后台管理用户、终端、网关和网络授权。GCP 承载公网 HTTPS、Headscale 和 DERP。树莓派停机时不影响网站和登录。产品网络已开始独立测试，见[试点记录](../acceptance/tsnet/first-probe.md)。生产业务未切流。

## 0. 已核实现网（2026-12-23，UTC+8）

```mermaid
flowchart LR
  U[浏览器和现有 App] -->|ai.mddxz.top HTTPS| N[GCP Nginx]
  N -->|bridge_app 主节点| T[现有 Tailscale]
  T -->|Mac 8080| C[Mac Docker Caddy]
  N -.->|backup| S[GCP 回环 14880]
  S -.->|反向 SSH 到 Mac 回环 14880| C
  C -->|API 和 health| A[Fastify api:3001]
  C -->|其余路径| W[web:3000]
  A --> D[(PostgreSQL)]
  A --> P[模型提供商]
```

**证据与范围**

- 公司 Windows 解析并请求 ai.mddxz.top，连接到 GCP 公网 IPv4，/health 返回 200。GCP 位于 us-west1-b，2 个逻辑 CPU、约 952 MiB 内存，多站点共用 Nginx。本次未发现运行中的 Headscale，未发现 DERP 专用监听。共享主机上部署控制服务前先测容量；同机中继依然跨境，不能承诺低延迟。
- 在 GCP 读取 nginx -T 和实际监听。公网流量落到 /etc/nginx/conf.d/90-migration-public-stateless.conf 的内网地址 443 虚拟主机；/etc/nginx/sites-enabled/ai.mddxz.top 绑定的是回环地址。两处均代理到 /etc/nginx/conf.d/05-bridge-upstream.conf 定义的 bridge_app。修改站点前先确认监听地址，避免只修改回环配置。
- 主节点为 Mac 的 Tailscale IPv4 端口 8080，配置 max_fails=2、fail_timeout=10s、keepalive 32。观察到 Nginx 多条到该端口的已建立连接。Tailscale 当时报告 direct，单次探测 223 ms。该直连只覆盖美国 GCP → 家里 Mac 一段，公司 App 仍须先访问美国。未统计历史流量占比。
- Mac 上两个 launchd 用户代理 top.mddxz.ai.tunnel 和 top.mddxz.ai.tunnel-alt 分别建立反向 SSH。GCP 127.0.0.1 的 14880、14881 都回到 Mac 127.0.0.1:14880。Nginx 只配置 14880 为 backup，14881 是可达但未接入该 upstream 的第二条隧道。两者同机同源，不能抵御 Mac 整机故障。用户代理有 KeepAlive 和 RunAtLoad，需另测重启后未登录的行为。
- 从 GCP 分别请求主节点、两条 SSH 隧道和公网虚拟主机的 /health，四处均返回 200。Mac 本地 8080 和 14880 也返回 200。没有停止主节点做故障注入，没有验证自动切换耗时。这些短请求不能代表 SSE 延迟或可用性。
- Mac Docker Caddy 的 80 端口发布到所有 IPv4 接口的 8080 和回环 14880。/api/v1/*、/v1/*、/health 转发到 api:3001，其余转发到 web:3000。Caddy 将 X-Real-IP 转为 X-Forwarded-For 并设置 X-Forwarded-Proto 为 https。当前 8080 同时可能被局域网访问，应核实主机过滤、可信代理和来源头，禁止直接信任任意 LAN 请求携带的地址。

| 生效参数 | 现场值 | 迁移原则 |
| --- | --- | --- |
| 普通 location | 1 MiB 请求体、120 秒代理读取间隔 | 不把模型例外放宽到所有路由 |
| 精确 /v1/responses | 128 MiB，client_body_timeout 1200s，proxy_send_timeout 1200s，proxy_read_timeout 1230s | 按阶段验证，代理读超时是相邻读取间隔，并非生成总时限 |
| 请求与响应缓冲 | 模型入口两者均关闭，Mac 侧 flush_interval -1 | 保持流式上传、增量输出和取消传播 |
| 上游切换 | proxy_next_upstream error timeout | 不等于 POST 可重放，已经输出的流不能切到备用机续传 |
| Mac API 容器文件 | 模型正文上限 128 MiB、设备证明时间偏差 180 秒 | 仓库 eb2de38 原为 64 MiB、60 秒；2026-12-23 已在本地分支把 `/v1/responses` 正文上限对齐为 128 MiB（未部署），设备证明时间偏差仍为 60 秒，需单独决定，不直接覆盖 |

**范围说明** 现有个人 Tailscale 与产品网络分开。Windows 系统 Tailscale 的对照测试不能代替独立 tsnet 的验收。以下域名、端口和策略为目标设计。

## 1. 三条路径

```mermaid
flowchart LR
  B[浏览器] -->|HTTPS| E[GCP 网站入口]
  W[Windows App] -->|登录和入网申请| E
  E -->|现有 Tailscale 主回源| M[Mac Cloud]
  E -.->|现有 SSH 备用回源| M
  W -->|本机受限 IPC| T[内嵌 tsnet]
  T <-->|首选 UDP 直连| P[树莓派 tsnet 网关]
  T <-->|加密中继| R[GCP DERP]
  R <-->|加密中继| P
  T -.->|注册和协调| H[GCP Headscale]
  P -.->|注册和协调| H
  P <-->|局域网 mTLS| M
  M -->|受限管理请求| K[GCP 入网代理]
  K -->|本机管理 API| H
  M --> D[(PostgreSQL 和模型上游)]
```

| 流量 | 经过 GCP 的条件 | 终点 |
| --- | --- | --- |
| 浏览器网站、下载、首次登录 | 始终由公网入口接收，静态资源可在边缘提供 | 动态页面与身份判断由 Mac 处理 |
| 节点注册、网络映射、保活 | GCP 协调，节点可维持 DERP 连接 | 独立的产品网络控制服务 |
| App 模型请求、SSE、工具续接 | 直连时业务字节不经 GCP，中继时经过 GCP DERP | 树莓派 → Mac |
| 已登录 App 的账户、模型、用量等 | 首期仍用公网 HTTPS，第二期按路由白名单迁移 | 同一 Mac API |
| 公网 HTTPS 保底 | tsnet 不可用、策略禁用或旧客户端 | GCP → 独立回源 → Mac |

浏览器或 App 已经交给公网 HTTPS 的请求必须沿该连接返回。客户端在发送新请求前选择路径。tsnet 内层的同一连接可由中继升级到直连，不能承诺首包直连或全程不走中继。仅有树莓派安装 tsnet 无法让普通浏览器自动直连。Mac 到模型供应商的链路保持独立。

## 2. 组件与边界

- GCP 同一公网 IPv4 可以承载多个逻辑组件。保留 ai.mddxz.top，net.mddxz.top 用于 Headscale，derp.mddxz.top 用于内置 DERP。入口按主机名分发 TCP 443，验证控制协议升级、DERP 长连接、TLS 和反向代理超时。UDP 3478 直接送到 STUN。网站静态资源和软件包可继续用原入口。
- Headscale 管理独立产品 tailnet，保存节点密钥元数据、网络策略和网络映射。默认不导入个人 tailnet 的任何节点或权限。DERP 只转发 WireGuard 密文，启用客户端验证。若只允许自建中继，清空默认公共 DERP 来源并检查实际下发的地图。单 GCP 既是控制又是唯一中继，发生故障时没有区域冗余。
- GCP 网站反代保留 bridge_app。网页、首次登录、注册、网络授权申请、旧客户端和紧急 HTTPS 回退均不依赖树莓派。GCP 不需要额外的 bridge-edge 节点。强制所有网站流量绕行树莓派会增加故障点，且仍需经过 GCP。
- Mac Cloud 通过现有管理用 Tailscale 主动访问 GCP 入网代理，使用单独 mTLS 凭据和仅限两端的访问规则。Headscale 管理密钥只留在 GCP。管理通道中断时暂停签发，后台显示待同步，门户和 HTTPS 仍能通过 SSH 备用回源工作。控制 API 与浏览器登录互相独立。
- 树莓派运行独立 Go 程序 bridge-gw，使用 tsnet.Server.Listen，只监听产品网络，不开放物理网卡公网监听，不启用子网转发、出口节点、SSH 或任意 CONNECT。与原有个人 tailscaled 使用不同的身份和状态目录。试点可先限制两条并发生成，压测后调整。
- Mac 继续承载网站、账户、设备、模型授权、计费、数据库和上游代理。新增仅供网关使用的 Caddy mTLS 入口，校验网关客户端证书，回源固定为本机已有服务。校验服务端名称并管理证书轮换。检查原有 8080 监听和信任头，只允许可信入口到达相关后端。暂不撤原 GCP 链路。
- Windows 打包独立、签名的 bridge-net.exe，通过用户级受限命名管道与 Electron 主进程通信。不装系统 TUN，不改默认路由，不提供系统代理。使用专属 tsnet.Server.ControlURL 和独立持久状态，网络私钥与 P-256 设备私钥分开。每个账号和安装实例隔离，用户切换时停止旧节点并清空旧会话。受管网络允许禁用 tsnet。

## 3. 设备即登录，无感配对

业务鉴权归 Mac。GCP 只根据受信任的 Mac 授权签发有限的入网凭据。设备列表使用已有 devices.id 作为关联主键，不能信任客户端单独提供的 UUID。

1. Windows 按已有 /api/v1/auth/login 或 /api/v1/auth/resume 登录，Mac 继续校验用户、设备状态、设备数量和原有 DPoP。网站本身不拿 tsnet 密钥。
2. 登录成功后异步 POST /api/v1/network/enroll。使用现有令牌和 DPoP，正文含版本、安装标识和随机请求 ID。Mac 从已验证主体读取用户、设备行、authVersion 和设备公钥指纹。网络开关关闭、重复申请、被禁用或超过限额时不创建新节点。已绑定设备优先复用状态。
3. Mac 经独立 mTLS 管理通道请求 GCP 的入网代理，后者仅可执行受限的创建、查询、撤销操作。Headscale 管理 API 只在本地可达。由服务端指定客户端标签，签发一次性、短时预授权密钥，建议 2 分钟内使用，按选定版本支持配置。登记签发记录和过期时间，不记录密钥原文。首次配对响应仅经 HTTPS 下发给对应设备，禁止缓存及诊断落盘。
4. 客户端用 ControlURL 与 AuthKey 加入产品网络。禁止将管理密钥、可复用预授权密钥编入安装包。凭据经受限 IPC 在内存中交付，不经命令行。节点私有状态保存在当前用户的受保护目录。无法无感注册时直接使用原 HTTPS，不弹出 Tailscale 登录页。
5. 新节点初始只有登记能力。网关对真实 tsnet 连接使用 LocalClient.WhoIs 取得对端稳定标识，进入绑定流程。客户端用原 DPoP 签署含登记 ID 和一次性挑战的确认请求，网关把实际节点标识随 mTLS 请求发送给 Mac。Mac 核对签发记录、网络侧注册关联、设备版本、挑战和签名后原子地完成绑定。验证选定 Headscale 版本能把注册事件关联到签发记录；若不支持，在完成受信确认前禁止业务访问。不能用自报主机名、客户端 IP 或标签代替绑定。
6. 每个网关请求都带受信节点标识。树莓派删除外来身份和转发头，Mac 只信任经网关 mTLS 入口产生的元数据。业务请求仍校验令牌、设备签名、设备版本和模型权限。节点与已登录设备不匹配时拒绝，禁止降级为无签名请求。
7. 网站移除、封禁、替换、换钥或注销设备时，同步更新业务状态和 authVersion，并在同一事务写入撤销任务。Mac 先拒绝新请求，网关收到撤销后关闭会话，GCP 异步删除相应节点并重试失败任务。单纯预授权密钥过期不会移除已登记节点。长连接也要处理撤销。登录恢复无需每次创建新节点；丢失本地状态时先撤销旧绑定。

### 建议数据结构与接口

| 名称 | 内容 |
| --- | --- |
| device_network_bindings | device_row_id、auth_version、network_id、headscale_node_id、peer_stable_id、state、created_at、last_seen_at、revoked_at。稳定标识和网络节点 ID 分开存，每设备每网络最多一条活动绑定 |
| network_enrollments | 请求 ID、设备行、签发引用、挑战摘要、过期时间和消费时间。并发注册使用唯一约束及事务，失效后清理孤儿节点 |
| network_outbox | 需要撤销或对账的网络变更，幂等投递、失败重试和管理员告警 |
| POST /api/v1/network/enroll | 已登录设备申请或恢复网络身份，返回控制地址、网关标识和适用的登记信息 |
| POST /api/v1/network/confirm | 只通过登记入口完成节点与设备绑定，重复确认不能替换活动绑定 |
| GET /api/v1/network/config | 版本化开关、允许的 API 路径、健康状态和网关选择，不返回长期凭证 |
| 网站现有终端列表 | 增加配对状态、最近直连或中继、最后在线时间、撤销按钮。登录状态和网络状态分列 |

## 4. 网络权限

Headscale 未配置策略时默认放行。必须先应用并验证拒绝策略，再接入第一台用户设备。下表是权限意图，具体配置需按锁定版本验证。

| 源 | 仅允许目标 | 网关内进一步限制 |
| --- | --- | --- |
| 客户端节点 | 网关 TCP 8443 | 未绑定仅 confirm，激活后仅开放明确列出的 App API |
| GCP Nginx | 现有管理网络到 Mac 8080，另有 SSH 回源 | 不加入产品网络，无权调用 Headscale 管理 API |
| Mac 管理后端 | GCP 受限入网代理的私有 mTLS 端口 | 仅注册、查询、撤销和对账，不能代转任意管理请求 |
| 网关节点 | 只回复上述连接 | 禁止主动连接用户，局域网回源仅 Mac 专用 TLS 入口 |
| 其他 | 默认拒绝 | 禁止用户互访、访问家庭网段、个人 tailnet、管理服务和数据库 |

网关是受信业务组件，会看到明文内容。禁止记录正文、Authorization、DPoP、Cookie、网络密钥和完整提示词。若要求网关也无法看到内容，应单独设计端到端 TLS 透传与节点绑定，不能仅声称启用了 WireGuard 就满足这一点。

## 5. 业务请求与回退

- 复用 Windows electron/cloud/http-cloud-client.ts 的 fetch 注入点。签名目标保持 https://ai.mddxz.top 加原路径。保留原始请求体字节和线程、供应商、追踪、请求 ID。Mac apps/api/src/device-proof.ts 会验证协议、主机、路径、令牌和正文。只有受信入口才能重建 Host 与协议。不能把网关内部端口拼进 DPoP。
- 启动后后台预热，首个请求无需等待注册。按健康状态在发送前选 tsnet 或 HTTPS。tsnet 内部自动选直接路径或 DERP，不能把 DERP 作为第二次 POST。中继持续劣于公网 HTTPS 时，仅对之后的请求切换。用户策略禁止、注册失败或不可用时保持 HTTPS。
- POST /v1/responses 最多提交一次网络尝试，保留已有明确鉴权失败的令牌更新语义。已经发送且结果不明时，按请求或响应 ID 查询结算，不重放生成，不把结算恢复解释为 SSE 续传。后续如需自动重试，先实现生成前服务端幂等键及状态查询。
- 所有中间层流式转发并及时刷新 SSE，传播取消与背压，客户端断开后取消上游。按实际生产配置复核正文上限、首包、空闲及总超时，特别是仓库与线上版本差异。避免在树莓派把整个请求放入内存。
- GCP 失效时新登录、注册和仅能走该中继的连接可能失败。已建直连能否继续取决于网络映射、令牌与控制服务状态。树莓派故障时走独立 GCP 到 Mac 回源，Mac 故障时两路都不可用。

## 6. 验证和上线顺序

1. 在独立测试网络锁定 Headscale 与 tsnet 版本，验证 ControlURL、非交互入网、WhoIs、客户端验证、撤销、DERP 地图及策略隔离。GCP 不公开管理接口，初期不接个人网络。Headscale 官方定位单个小型网络，生产签约前评估容量、多租户隔离、上游许可和运维能力。
2. 在树莓派与 Windows 验证独立 tsnet，先测 /health 和合成 SSE，不经过系统 Tailscale；同时记录选中路径和真实字节增量。区分初始中继、转直连耗时和持续中继。每种网络至少 20 次冷连接，比较 P50/P95、首字、断流、大请求内存、UDP 受限时的回退，不能用已有 Tailscale ping 代替。
3. 上线 mTLS 回源与终端授权，验证 A 不能访问 B、未确认节点不能调用模型、撤销后新请求被拒、签名错误返回 401、替换设备后旧状态不可用、无重复生成或扣费。对照现有生产版本测试 1 MiB、10 MiB 和实际正文上限。
4. 先对内部设备开启 /v1/responses，再迁移模型目录和账户接口。网站回源保持不变。监控 GCP 网站出站、中继字节、真正直连的业务字节占比、网关负载与失败率。按请求选路时同时观察传输中途变更。关闭开关后新请求恢复原 HTTPS，已有流自然完成。

## 7. 故障与运营

| 故障或状态 | 业务行为 | 网站终端页 |
| --- | --- | --- |
| 尚未入网或用户禁用 | 立即使用原 HTTPS，不等待后台注册 | 未启用或注册中 |
| UDP 不通，DERP 正常 | tsnet 走加密中继，监测后续直连；若持续慢则新请求优先 HTTPS | 中继，标注测量时间 |
| 树莓派或它到 Mac 的专用 TLS 异常 | 对新请求熔断至 GCP 的原回源，后台低频探测恢复 | 网关不可用 |
| 原有 Tailscale 回源断开 | Nginx 按实际失败条件使用 14880，Mac 业务与授权同步分开观察 | 主回源异常、授权可能待同步 |
| Headscale 不可用 | 禁止新签发，旧连接按有效状态运行，未就绪端用 HTTPS | 控制服务不可用 |
| GCP 整机中断 | 公网登录、网站和同机中继受影响；已建直连也受令牌续期影响 | 需要独立监控，不保证业务全可用 |
| Mac 或数据库故障 | 两条路径都受影响，拒绝重复提交生成 | 原站故障 |

在 Mac 后台区分 Cloud 登录、节点注册、当前路径和最后一次测量四个状态。客户端与树莓派上报实际选路、直连耗时、SSE 首字、取消和失败码；GCP 只提供控制与中继统计。建立上下游超时、备用路径命中、DERP 流量、内存压力和密钥过期告警。首期可添加不记录正文与凭据的上游路径指标以验证 14880 实际接管情况。

## 官方参考

- [Nginx 上游切换和流式请求语义](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream)
- [Headscale REST 与 gRPC 管理接口](https://headscale.net/stable/ref/api/)

- [tsnet 与节点状态](https://pkg.go.dev/tailscale.com/tsnet)
- [LocalClient.WhoIs](https://pkg.go.dev/tailscale.com/client/local#Client.WhoIs)
- [连接优先级与自动升级](https://tailscale.com/docs/reference/connection-types)
- [Headscale 项目定位](https://headscale.net/stable/)
- [预授权登记](https://headscale.net/stable/ref/registration/)
- [访问策略](https://headscale.net/stable/ref/policy/)
- [内置 DERP 和 STUN](https://headscale.net/stable/ref/derp/)
