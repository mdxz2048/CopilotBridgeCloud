# 百炼 DeepSeek V4.1 Flash 1214 上线（2026-12-21）

## 变更

- `apps/api/src/bailian-catalog.ts` 新增预设 `deepseek-v4.1-flash-1214`：显示名 `DeepSeek V4.1 Flash 1214`，分类 `DeepSeek 快速（1214 快照）`，`reasoning: true`、`vision: true`，上下文 1,000,000，最大输出 393,216，`sortOrder: 86`。
- 价格与 `deepseek-v4.1-flash` / `-1017` 相同：空闲 1 / 0.02 / 4，高峰 2 / 0.04 / 8（人民币／百万 Token，含缓存折扣）。来源：阿里云百炼北京地域官方价目页（help.aliyun.com/zh/model-studio/model-pricing，页面列出 `deepseek-v4.1-flash-1214`：忙时输入 2 元、输出 8 元；闲时输入 1 元、输出 4 元；上下文缓存享折扣；上下文 100 万 Token）。最大输出 393,216 沿用同系列 V4.1 Flash 设定（官方页未单列）。
- `apps/api/src/bailian-catalog.test.ts` 更新为 11 个预设，并补充 1214 的峰谷价断言。

## 部署

- 新 `server.js` 由干净 HEAD（`a37ffa6`）加本次预设改动构建：sha256 `771c7834b599ac736bf15cf9b7e7d4125b62c46f226dc8aa8808e7a9e1b9f1b1`，528,794 字节。与生产旧包（`a7e37f9b…`，528,301 字节）逐字节比较，唯一差异是新预设条目。仓库里 2026-12-10 未提交的内容审核改动（`gateway.ts` / `metering.ts` / `native-responses.ts` / `provider.ts` / 测试）未纳入本次构建。
- 镜像：`src-api:pre-1214`（= `70b1b4ddb03d`）加一层只替换 `/workspace/apps/api/dist/server.js`，得到 `bridge-api:1214` / `src-api:latest`（`sha256:4abdfb5f7f28075e460f577f953475271f45ef750cf5132f490bbf2e86d76618`），compose 重建 `src-api-1` 后 `/health` 200、RestartCount 0。
- 回滚：`docker tag src-api:pre-1214 src-api:latest` 后再次 `docker compose ... up -d --no-build --no-deps api`；或在后台关闭/停用该模型。
- 已同步 `/home/linuxuser/copilot-bridge-cloud/src` 的 `bailian-catalog.ts`、`bailian-catalog.test.ts`、`apps/api/dist/server.js`。

## 生产数据

- `providers`（百炼）`config.nativeReasoningModels` 与 `config.bailianModels` 追加 `deepseek-v4.1-flash-1214`。缺失时 `providerFor` 给 OpenAI 适配器的 canThink=false，实例检查会 422「该资源未验证思考能力」。
- `models`：`bailian/deepseek-v4.1-flash-1214`（id `e98dd8a3-e278-42e8-a6d2-1cd4a4f7fdf6`），enabled，tools/vision/reasoning true，context 1,000,000，max output 393,216，sort 86。
- `model_instances`：`d4e2313b-3245-46df-b505-282c8af9d90e`，enabled、READY、`nativeProtocols: ["responses"]`，capabilities 包含 tools/vision/reasoning（`visionProbe: passed`、`generationVerified: true`，evidence `openai-native-capability-probe`）。管理检查（`MODEL_INSTANCE_CHECKED`）实际通过了文本、思考+工具调用、图片识别三项探测。
- 定价：`system_settings.model_markup:<modelId>` = 0.5（revision 1，与其他百炼模型一致）；`rate_card_versions` v1 ACTIVE 为 10 / 40 / 0.2（当前为高峰价，空闲时段请求时 `ensureManagedModelRate` 会自动发布 5 / 20 / 0.1）。
- 权限：`plan_model_access` 对 PAYG、PRO、QUARTER、STANDARD 全部开放（4 条），无用户级 ALLOW/DENY 覆盖；当前 12 个有有效订阅的活跃用户均可看到该模型。
- 审计：`MODEL_CREATED`、`MODEL_INSTANCE_CREATED`、`MODEL_INSTANCE_CHECKED`、`MODEL_INSTANCE_UPDATED`、`MODEL_UPDATED`、`MODEL_MARKUP_UPDATED`、`PLAN_MODEL_ACCESS_CHANGED` ×4。

## 验证与未验证

- 已验证：`pnpm --filter @bridge/api typecheck` 通过；API 单元 215 passed / 84 skipped（DB 测试未运行，不算通过）；新包对生产旧包 diff 仅新增预设；部署后 `/health` 200、client config 仍为 minimum 0.3.28 / latest 0.3.34；管理探测三项全部通过。
- 未验证：没有用真实用户设备经 Bridge 对该模型发起生成请求；App 0.3.34 的 Cloud 默认激活模型仍是 `bailian/deepseek-v4.1-flash-1017`（`electron/model-catalog.ts` 的 `cloudActivationModel`），新模型需要用户手动在模型列表中选择，修改默认需要发布新 App。
