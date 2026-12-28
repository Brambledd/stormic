# Stormic 首期本地验证计划

以 docs/2026-12-28-associative-recall.md 为准。本批止于影子计数，不投递联想，也不发起外部模型调用。

- [ ] 在 A1.5 冻结 tests/decision-recall.unit.test.ts、tests/memory-association.unit.test.ts、tests/association-shadow.unit.test.ts 和独立样本 tests/association-holdout.mjs。先跑 Vitest 记录漏召回、歧义与缺失接口。
- [ ] PR1 在 decision-policy.ts 和 memory-store.ts 区分完整代号与普通分词。先按权限、替代链、适用条件求唯一终点，再分配限额。context.ts 同步双提示的文件冲突指引，复跑编号测试与三项审计。
- [ ] PR2 在 memory-association.ts 只索引有明示依据的项目经验，memory-query.ts 保留原问并推测风险。MemoryState 分根回填、跟随日志更新。room.ts 仅按 config.ts 中显式开启的 shadow 记录可见新增候选计数，失败时直接跳过。
- [ ] 用 node --import tsx scripts/association-audit.mjs 对照 A1.5、PR1、PR2，另列 1 万条回填与预热后 1000 次 P95。复跑实施方案第 6 节命令，记录失败与未达门槛。
