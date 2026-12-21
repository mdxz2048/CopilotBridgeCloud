# 飓星API gpt-6.3-astra 接入（2026-12-21）

## 变更

- 新增 OpenAI 兼容中转连接：provider `OPENAI_B507FEE52916`（名称「飓星API」，admin 可见），`base_url=https://cdn2.stellaisle.com/v1`，`timeout_ms=120000`，凭据仅存服务端加密表 `provider_credentials`。该中转的 key 在 `/v1/models` 仅列出 `gpt-6-astra`、`gpt-6.1-sol`、`gpt-6.3-astra` 三个模型，本次只接入 `gpt-6.3-astra`。
- 逻辑模型 `openai/gpt-6.3-astra`（id `f71209ef-08b7-4b8f-a930-69df3bd09c0a`）：显示名 `GPT-6.3 Astra`（不含中转平台名），启用，tools/vision/streaming，`context_window=1050000`，`max_output_tokens=128000`，`sort_order=55`，`supports_reasoning=false`（见下「思考/探测」）。
- 实例 `9b27a3da-bd5d-4dd3-9d9b-28250056eefa`：`READY`、启用、`nativeProtocols=["responses"]`，能力 `{tools:true, vision:true, visionProbe:"passed", streaming:true, reasoning:false, reasoningModes:["normal"], responsesProfile:"openai", generationVerified:true, evidence:"openai-native-capability-probe"}`。由管理检查 `connect-openai verifyGeneration=true` 实际探测文本、流式工具、合成红方块图片三项通过。
- 权限：`plan_model_access` 对 PAYG、PRO、QUARTER、STANDARD 四个套餐开放。
- 用户可见名称：`openai/gpt-6.1-sol` 的显示名由 `GateAI · GPT-6.1 Sol` 改为 `GPT-6.1 Sol`；新模型显示名 `GPT-6.3 Astra`，用户目录/客户端只呈现模型名称。

## 价格与计费

- 基准：站点公开价目（人民币／百万 Token，`quota_display_type=CNY`、`quota_per_unit=500000`、`usd_exchange_rate=1`）：标准（≤272K 输入）输入 ¥8、缓存读 ¥0.4、输出 ¥40；长上下文（>272K）输入 ¥16、缓存读 ¥0.8、输出 ¥60；缓存写 ¥10（30m）/ ¥20（12h），长上下文 ¥20 / ¥40。
- 实测分组折扣：三次扣费前后对比（12/18、25/60、25/147 tokens 等）推算分组倍率约 0.052（5.2%），`model-price-reference.ts` 中 `costMultiplier=0.052`。
- 售价倍率 `model_markup:<id>` = **0.0676**（revision 1）= 0.052 × 1.3，即用户价 = 上游实际成本 × 1.30，预计毛利率 23.08%。折合用户价：标准 输入 ¥0.5408、缓存读 ¥0.02704、输出 ¥2.704 每百万 Token；长上下文 输入 ¥1.0816、缓存读 ¥0.05408、输出 ¥4.056。
- 费率卡（`rate_cards`/`rate_card_versions`）由 `saveModelMarkup` 发布，标准档为基准；`rateStellaisleAstraPoints` 在用量 >272K 输入时按权重放大（输入/缓存 2×、输出 1.5×、缓存写按卡权重），仅命中 `USER_PROVIDED_STELLAISLE_PRICE_CARD` + `gpt-6.3-astra` 快照；其他 provider/BYOS 保持原 `ratePoints`。
- 成本审计：`stelleaisle-cost-reference.ts` 用同一价目与 0.052 折扣估算 `estimatedCostRmb`，`costSource=USER_PROVIDED_RATE_ESTIMATE`（非供应商账单）；失败/缺失用量不产生估算。
- 上游余额：`OpenAIProvider` 对 `stellaisle.com` 域名（或 `config.balanceUrl`）暴露 `balance()`，读取 `GET https://cdn2.stellaisle.com/api/usage/token/` 的 `data.user_quota.total_available / 500000` 为 CNY；管理「上游余额与用户扣款」显示当前约 ¥9.9988（共享池账号余额，非单 key 独立余额）。其他 OpenAI 兼容连接仍为 `UNSUPPORTED`。
- 管理面板售价倍率旁显示「上游成本 ×N · 预计毛利率」；Token 价格弹窗按标准/长上下文两档显示上游基准与用户售价。

## 探测与延迟

- 中转对 GCP 的延迟波动很大：实测单次 `Reply OK` 7.5–78s，偶发连接失败；`probeOpenAIResponses` 原 30s/60s/30s 超时不够，已调至 120s/180s/120s（不改变用户请求的 nativeTimeoutPolicy：connect 120s、idle 5 分钟、total 65 分钟）。
- 模型推理：带 `reasoning.effort=low/medium` 时输出 0 reasoning tokens，`effort=none` 返回 400，缺省或 high 才出现 reasoning。因此与 GateAI GPT-6.1 一致按 normal 模式开放（`supports_reasoning=false`）；上游在未传 effort 时仍自行推理（usage 有 reasoning_tokens）。

## 部署

- 代码 commit：`3492ee2`（定价/评分/余额/UI）、`7ebc515`（探测超时）。API 单元测试 226 通过/84 skipped（DB 用例未运行），Web 20 通过，两端 typecheck 与 build 通过。
- API 镜像：`bridge-api:astra-7ebc515`（`b55286fe70c3`）覆盖 `/workspace/apps/api/dist/server.js`，tag 为 `src-api:latest`；回滚 `src-api:astra-3492ee2`（`6548f5799f3b`）或 `src-api:pre-astra`（`4abdfb5f7f28`，= bridge-api:1214）。
- Web 镜像：`bridge-web:astra-3492ee2`（`60453bab31db`），tag `src-web:latest`；回滚 `src-web:pre-astra`（`eb4a5f368081`）。
- 已同步变更源码与 `apps/api/dist/server.js`（sha256 `b7ba092454c56b0f8c3acfbfc555d4eaa380c956900aa6387e567cafe8f9d0fa`）至 `/home/linuxuser/copilot-bridge-cloud/src`。
- 客户端兼容：`client/config` 仍为 minimum 0.3.28 / latest 0.3.34，无协议变化。
- 运维事件：首次构建/重建 API 镜像时（08:14–08:25 UTC）整机内存吃紧，API 容器重启 1 次，PostgreSQL 一个后端 exit code 2 后自动 recovery（约 14s），随后恢复健康；之后 `health` 200、容器 RestartCount 0。

## 验证与未验证

- 已验证：管理 `model-pricing` 返回该模型倍率 0.0676 / revision 1 / 基准含 standard+long_context 两档；`飓星API` 余额 `AVAILABLE` ¥9.9988；模型/实例/权限数据如上；`/api/v1/models` 目录将只含授权模型；Web 新包包含「上游成本 ×」文案且 `/admin`、`/` 200。
- 未验证：未用真实用户设备/官方 ChatGPT GUI 经 Bridge 发起 `gpt-6.3-astra` 生成与扣费（未修改任何用户钱包）；未做临时账号的公开 HTTPS 端到端计费验收（评分与成本估算由单元测试覆盖）；未验证有效订阅用户在 App 中的实际模型列表刷新（依赖客户端轮询）。

## 2026-12-21 补丁：客户端 reasoning.effort=none 被中转拒绝

- 现象：官方桌面客户端选 `GPT-6.3 Astra`（显示为「无」思考等级）发请求，Cloud 返回 `PROTOCOL_INVALID / 上游不支持此请求格式或能力`。
- 根因：桌面请求带 `reasoning: {effort:"none", summary:"detailed"}`；App 未设置思考模式时原样转发，Cloud `nativeReasoning`（openai profile、可思考=false）只在 `mode==="normal"` 时剥离 `effort`，无 mode 时把 `effort:"none"` 传给上游。飓星API 上游返回 400：`gpt-6.3-astra does not support reasoning effort "none"; use low, medium, high, xhigh or max`（`local_shell` 工具类型同样不被支持，本请求未包含）。逐项验证 `store:false`、`include`、`prompt_cache_key`、`client_metadata`、`parallel_tool_calls`、`namespace`/`web_search`/`custom` 工具、>272K 等均已通过。
- 修复：`nativeResponses` 在 openai profile 且 `!canThink` 时剥离 `effort:"none"`（保留 `summary`）；不改变可思考模型及 DeepSeek 行为。commit `0671e54`，API 单元 47 项相关测试通过。
- 部署：镜像 `bridge-api:astra-0671e54`（`047d6d33298e`）→ `src-api:latest`；回滚 `src-api:astra-7ebc515`（`b55286fe70c3`）。`/health` 200；源码与 `apps/api/dist/server.js` sha256 `1e59401a7f0cf8d5dcbe0b9af6525d58ea1e1a394deefb427fadd4f09cad8a3a` 已同步。

## 2026-12-21 启用思考等级（客户端可选思考强度）

- 需求：官方 Codex 客户端里可为 `GPT-6.3 Astra` 选择思考强度，而不是显示「无」。
- 变更：
  - `provider.config` 增加 `nativeReasoningModels:["gpt-6.3-astra"]`、`normalEffort:"low"`；`OpenAIProvider` 把 `normalEffort` 传给 `executeNativeResponses`。
  - `nativeReasoning`：openai 协议、可思考=true 时 `mode:"normal"` 用 `normalEffort` 代替 `effort:"none"`；`effort:"none"` 也映射为 `normalEffort`（仅配置该项的连接）。其他连接保持原行为。
  - `probeOpenAIResponses`：工具调用没有 reasoning 项时，追加一道 high effort 文本题（`27*43`）验证 reasoning 项或 reasoning_tokens 后才判定具备思考能力。
  - 数据：`model_instances`（`9b27a3da-bd5d-4dd3-9d9b-28250056eefa`）capabilities `reasoning:true`、`reasoningModes:["normal","thinking","auto"]`、`defaultReasoningMode:"auto"`（经管理 `check` 探针通过：文本/工具/思考/图片），`models.supports_reasoning=true`。
- 效果：Cloud `/v1/models` 该模型 `capabilities.reasoning=true`；App 模型目录 `supported_reasoning_levels=[low,medium,high]`、默认 `medium`；官方客户端出现思考等级，请求带 `reasoning.effort`（low/medium/high 上游均接受）。
- 注意：上游 `gpt-6.3-astra` 只有 high（或缺省）会实际产生 reasoning_tokens；low/medium 实测为 0。若客户端仍发 `mode:"normal"`，会映射为 `effort:"low"`，不再触发 400。
- 部署：commit `c67efef`；镜像 `bridge-api:astra-c67efef`（`1ad3f7e1dea3`）→ `src-api:latest`；回滚 `src-api:astra-0671e54`（`047d6d33298e`）。server.js sha256 `65074ea5da279e9b8f797b161a513ecbe52d93b16a7e4178760a2df6295b21e9`，源码与 dist 已同步；相关 API 单元 53 项通过、typecheck/build 通过。
