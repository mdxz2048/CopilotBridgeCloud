# 飓星 GPT-6.3 Astra 批量对账上线记录

2026-12-24，Cloud API 和 Web 已切换到 cost-v3，数据库已应用 0022_cost_reservations。只为飓星 GPT-6.3 Astra 启用 ACTUAL，倍率 1.30，配置 revision 2。旧固定倍率 0.0676 保留。其他模型和历史流水保持原样。

## 数据来源和账务

- 仅验证过 OPENAI_B507FEE52916 的 https://cdn2.stellaisle.com/v1 和 gpt-6.3-astra。其他供应商不可直接套用该额度单位。未改变现有实例路由。
- 使用服务端现有线路密钥，通过 Authorization 读取 GET /api/log/token。不要把密钥放入 URL。管理接口 /api/log/self 不接受模型密钥。没有验证 token 日志的历史保留期限或分页，不能依赖无限回溯。
- 使用 x-oneapi-request-id 匹配 request_id。只接受唯一、已结算、消费类型 2、模型一致且 quota 为非负安全整数的记录。不能按 Token 数、时间或账户变化归属费用。
- 实测同时两次请求的扣费额度分别为 247 和 247，账户累计消耗增加 494。每元 500000 额度，每元 10000 钱包积分，正式扣费按 quota × 倍率 ÷ 50 一次向上取整。请求使用开始时的倍率版本。
- 完成时冻结预估金额，可用余额扣除冻结额。响应中 PENDING 的 points_charged 为 0，reserved_rmb 为冻结额。正式对账在同一事务释放冻结、扣钱包、写不可变消费和设备累计。余额不足保留 UNPAID。设备区间按实际扣款时间归属。用户账单显示冻结总额。
- API 每 5 秒检查本地队列。没有待对账请求就不拉日志。每条线路按 1–9、10–99、100 及以上待处理笔数分别间隔 60、15、5 秒，错误或没有命中时退避，最长 300 秒。余额监控使用 5 分钟缓存。停用逐请求余额前后查询。

## 验收与巡检

全仓类型检查通过。API 非数据库 232 项、独立 PostgreSQL 86 项、Web 20 项通过。飞行记录测试要求空库，单独运行。生产适配器的两笔额外真实回执在隔离钱包回放，分别为 246、247 额度，一次批量读取，各预冻结 2 积分，最终各扣 7 积分。未对生产用户做测试扣款。公网首页、后台入口和健康检查返回 200，未登录定价接口返回 401。

后台模型定价管理显示 PENDING 和 REVIEW 数量。缺失或重复 ID、合并多次调用、等待超过 30 分钟的记录需要人工核对，不自动按估算收费。超时转 REVIEW 释放冻结。若凭据失效、上游响应变化或日志超出返回窗口，先切回固定模式避免积压。只读排查可用以下查询。

~~~sql
select state, count(*), min(created_at), sum(held)
from cost_reservations where state in ('PENDING','REVIEW') group by state;

select request_id, supplier_id, created_at
from cost_reservations where state='REVIEW' order by created_at desc limit 50;
~~~

## 回退

优先在新后台将模型切回 FIXED 0.0676。等待所有 PENDING 完成并核实 REVIEW。老代码对模型配置做严格校验，恢复旧镜像前需将该模型配置恢复为仅含 multiplier、revision 的旧结构并记录审计。保留新增表和已写入的实际账单。Mac 上的旧容器名带 -before-cost-0022，迁移前备份位于 ~/bridge-live/tsnet-deploy/before-cost-0022.dump。避免用整库还原覆盖上线后的交易。
