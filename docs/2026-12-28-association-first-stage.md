# 联想召回首期开发验证

2026-12-28 · PR1 与 PR2 · 共享工作树自测，等待独立复验

## 用例与结果

先冻结 tests/memory-association.unit.test.ts，SHA256 为 5DD0B4733B67B0A0D38C00A8FEC4322A316BE0EAE2ADD9265AC521A0B2681204。初跑 242 项失败，含观察接口尚未实现的失败。R731 的四种变体在旧实现均返回空列表。完成后同一文件 242 项通过。

| 组别 | 构造 | 结果 |
|---|---|---|
| 编号 | 10 个编号 × 4 种直接或替代问法，附带近似编号与环境反例 | 40/40 |
| 共享风险 | 10 种对象 × 8 种全量读取问法 | 80/80 |
| 易混负例 | 10 种对象 × 8 种否定、泛词和其他动作 | 80/80 |
| 边界 | 10 种对象 × 跨根、停用、编辑、失权 | 40/40 |
| 其他 | 日志回放与上限、证据不足 | 2/2 |

另有 tests/association-shadow.unit.test.ts 四项通过。覆盖裸编号歧义、普通英文词、来源失效、替代以及主理人两种模式的纯文本和结构化提示。最初只问 R731 时会返回两条同名决定，已补充拦截。以上为开发模板组合，题目对开发者可见。未测独立盲样效果。

## 实际边界

- 直接检索增加正文完整代号匹配，支持字母数字码及至少四位纯大写代号。对可读、适用的版本链按终点消歧。生效决定标明当前有效与实验效果待验证，不推断具体确认人。该变化直接作用于原有记忆检索。
- associationMode 默认 off。临时配置设为 shadow 时，读取当前问题，首次遇到全量加载问法按执行根懒建索引，之后事件增量更新。仅覆盖 lesson 与 dead_end 中同时出现全量读取和内存失败证据的记录。规则保守，否定与分批等表达可能漏召回。关联最多两条，按索引顺序返回，尚无相关性排序。
- BrainstormRoom.getAssociationStats() 仅返回本房间累计查询次数和去除直接命中后的候选数量。候选正文不传模型，不生成长期关系，不改变现有直接命中。未启用个人记忆、反馈界面或模型投递。正式配置未改。
- 首期主动缩小到一类共享风险。下轮独立验证应加入未见措辞、多个风险记录竞争、撤权后磁盘回源、英文缩写误命中和长对话换题。通过后再决定是否扩大概念与进入 PR3。

## 复现

~~~powershell
node node_modules/vitest/vitest.mjs run decision- memory- association- goal-memory goal.unit goal-wait goal-experiments context-governance context-p2 --no-cache --maxWorkers=3 --minWorkers=1
node node_modules/typescript/bin/tsc --noEmit
node --import tsx scripts/decision-condition-audit.mjs
node --import tsx scripts/decision-alias-audit.mjs
node --import tsx scripts/decision-equivalence-audit.mjs
node scripts/check-web-syntax.mjs
node --import tsx scripts/decision-memory-browser.mjs
node --import tsx scripts/association-benchmark.mjs
~~~

本轮 17 套 419 项通过，含既有 173 项。类型检查、三个审计脚本、46 个网页模块、隔离浏览器回归通过。浏览器使用模拟成员。内存基准为 1 万条合成记录，10% 正例，首次建索引及查询 5.25 ms，预热 100 次后 1000 次重复查询 P95 约 0.0012 ms。仅测索引，前两条候选可读即返回，不包括日志加载、来源文件核验及模型调用，不能推断端到端耗时。本轮没有调用 GLM-5.4。
