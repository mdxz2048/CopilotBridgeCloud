# 首次独立网络试点

2026-12-23，Windows amd64 到树莓派 ARM64。Headscale 0.29.9、tsnet 1.106.8、Go 1.27.5。控制入口 net.mddxz.top，中继 derp.mddxz.top。GCP 使用 bridge-net.service 和独立 Nginx 配置 91-bridge-net.conf，管理 API 在公网返回 404。现有网站健康检查 200。

仅允许 tag:probe 到 tag:gw 的 TCP 8443。网关额外检查 StableID，绑定前健康检查 403。树莓派回源仅请求 Mac 的 /health，回显和 SSE 由网关合成。没有模型请求。Windows 使用独立命令行工具，未集成 Electron。两端复测使用 ts_omit_logtail 构建。保留系统代理和个人网络，测试进程将产品域名及 GCP IPv4 加入 NO_PROXY。

在 Windows 的 tools/bridge-net 目录构建 go build -tags ts_omit_logtail -o bridge-net.exe .。使用已登记的测试节点，设置 BRIDGE_CONTROL、BRIDGE_GATEWAY 和 BRIDGE_OBSERVE=1。单次会话从节点就绪开始采样。

|目标秒数|健康检查 ms|回显 ms|完整模拟 SSE ms|路径快照|
|---|---:|---:|---:|---|
|0|2199|516|814|DERP|
|5|484|511|821|DERP|
|15|512|509|819|DERP|
|30|562|513|821|DERP|
|60|479|494|818|DERP|

对端接收/发送计数从 0/0 到 8172/7532，五次均无直连端点和 peer relay，DERP 区域 bridge。GCP 本机 STUN 成功，两端外部 UDP 3478 均超时。尚未查明云防火墙规则。放行后需复测，单次会话不足以判断直连率。

停止验证可在树莓派执行 systemctl --user stop bridge-gw，GCP 上执行 sudo systemctl disable --now bridge-net。移除独立站点时保留证书续签路径或同时调整续签配置。不要动生产 upstream。

## 添加 udp 网络标记后复测

2026-12-23 10:42 至 10:43（UTC+8），Windows 和树莓派的独立 STUN 请求均收到 GCP UDP 3478 的有效响应。沿用上面的测试配置。

|目标秒数|健康检查 ms|回显 ms|完整模拟 SSE ms|路径快照|
|---|---:|---:|---:|---|
|0|3582|484|803|DERP|
|5|498|498|818|DERP|
|15|524|514|814|DERP|
|30|493|497|828|DERP|
|60|493|499|824|DERP|

全部 15 次请求通过。五次均为 direct=false、peerRelay=false、DERP=bridge，接收/发送计数由 0/0 增至 8268/7724。独立 STUN 成功不能证明 tsnet 已交换可用公网端点。本次未观察到直连，尚未定位原因。

## 家里 Windows 对照试验

2026-12-23 10:52 至 10:55（UTC+8），公司电脑使用同一探针，分别连接树莓派和家里 Windows 上同源编译的网关。每次单独启动，分别在 0、5、15、30、60 秒发起健康检查、回显和模拟 SSE。各 15 次成功，分别有 5 个中继快照，未看到直连。回显中位数分别为 503 ms 和 494 ms。家里 Windows 公网端点收到与否未知，公司端记录 22 次发出探测，没有记录到 pong。

同期系统 Tailscale 在公司端报告两个公网候选地址，家里 Windows 观察到与公司端直连使用 123.139.*。产品 tsnet 通过 GCP STUN 在两轮仅发现 111.21.*。系统连接沿用旧会话，端口也不同。多出口是待验证假设，不能仅凭这组对照归因于 NAT、系统代理或操作系统。建议用同一 UDP socket 对不同目的地址做映射对比，再用两个独立 STUN 位置复测。临时 Windows 网关已停止，临时身份已撤销。
