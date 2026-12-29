# Stormic × Cordis 实验记录

2026-12-29 · 分支 `feat/cordis-plugin-runtime` · 基线 `0586074` · [推进计划](superpowers/plans/2026-12-29-stormic-cordis-validation.md)

**决定**　可以开始 P2 的只读展示对照。实验用合成计数模拟同题回答，共识 1 条、分歧 2 条。没有接入产品启动、真实 Agent、网络、用户数据或第三方插件。继续保持调度、权限和工作台原样。

## P0 · 对照与复现

- Windows 上使用 Node.js 24.24.0、pnpm 11.24.0、Vitest 3.2.7。本机 DSH 安装清单为 `@deepseek-ai/dsh@0.2.0-rc.2`，其嵌套依赖为 `@deepseek-ai/cordis@4.0.4`，实验包固定为同一版本。主包的运行和开发依赖均未添加 Cordis。仓库工作区安装会同时安装这个私有实验包的开发依赖。
- 取 [P0 基线](superpowers/plans/2026-12-29-stormic-cordis-validation.md) 中的四文件复跑结果。沙箱内 52/54、沙箱外 53/54。首个成员未能在轮询窗口内启动的用例仍待定位。P1 无真实调度改动，此轮只复跑通过的另外三个基线文件。没有执行全仓 full、桌面打包或真实 DSH 包兼容测试。
- 首次原地安装时正在使用的 tsx.exe 导致 pnpm 链接命令报 EPERM。保留运行中的进程，以离线方式写入锁文件并恢复、核对本地测试命令。另用全新临时目录，只复制根清单、工作区配置、锁文件、实验包与两份测试，离线冻结安装成功。复现时建议在干净检出中运行。

```powershell
pnpm.cmd install --frozen-lockfile --ignore-scripts
node scripts/verify.mjs test tests/cordis-runtime.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts
node scripts/verify.mjs test tests/cordis-runtime.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts tests/memory-boundary.unit.test.ts tests/replies-search.unit.test.ts tests/dsh.unit.test.ts
node scripts/verify.mjs quick
node node_modules/typescript/bin/tsc --noEmit --skipLibCheck --target ES2023 --lib ES2023 --module NodeNext --moduleResolution NodeNext --strict --noUncheckedIndexedAccess --erasableSyntaxOnly --verbatimModuleSyntax experiments/cordis/runtime.ts tests/cordis-runtime.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts
```

缓存齐全时可给安装命令追加 `--offline`。最后一条单独覆盖根 tsconfig 未包括的实验和测试。quick 已通过根类型检查与 47 个 Web 模块语法检查。

## P1 · 验证结果

[运行时测试](../tests/cordis-runtime.unit.test.ts) 10 项与 [展示协议测试](../tests/cordis-comparison-pipeline.unit.test.ts) 17 项均通过，在独立安装目录禁用缓存复跑也是 27/27。加上上述三组现有测试合计 51 项通过。实验沿用仓库的 NodeNext 路径约定，通过 Vitest 解析 TypeScript 的相对导入。直接用 Node 执行未编译的 runtime.ts 无法解析 comparison.js，本机 Bun 直接导入也未成功。

| 实验 | 可见结果 | 可核对的底层行为 |
|---|---|---|
| 组合 | 关闭或仅 B 时共识在前，A 或 A+B 时分歧在前。仅 B 和 A+B 显示数字 2 | 四条调用链分别为 default、B → default、A、B → A，输入仅传冻结的两项计数 |
| 冲突 | 两种候选顺序均保留上个选择，显式选 A 后分歧在前 | 两个实现各执行 2 次，冲突不触发调用 |
| 继承与屏蔽 | 2 个工作区 × 2 个室 × 2 个成员，含自定义小组层，共 8 条不同路径 | alpha 继承、beta 屏蔽，同名成员私有计数互不影响，兄弟房间不串用服务 |
| 有限共享 | 甲乙两室依次得到 1、2、3，第三室不可见 | 两位同名成员各自从 1 开始，撤销授权后旧引用拒绝调用 |
| 动态依赖 | 移除 A 回到默认，移除默认时 B 暂停，恢复后仅追加一次标记 | 下游缺失期间 B 调用数保持 3，恢复后为 4。循环依赖双方均未启动，能销毁 |
| 故障与重载 | 非法输出、异常、重复调用和超时回原版。甲室 A@1 迟到不会覆盖乙室，切回甲室用 A@2 | 重复 next 只进入下游一次，追踪区分 A 与 B 失败，切室前后两室均存活 |
| 清理 | 100 轮父级销毁后无旧监听响应，协作式挂起工作每轮从 1 归零 | 每轮探针恰好新增一次响应，销毁后无新增响应，计时器恢复原数，注册表回到 0 |

## 哪些由框架提供

- **Cordis** 提供 Context、按服务名隔离、依赖挂起与重启、Fiber 递归销毁、事件监听和 effect 清理。循环依赖在本实验中保持未激活，未实现自动环路诊断。
- **Stormic 实验层** 在 [runtime.ts](../experiments/cordis/runtime.ts) 明确划分命名空间、查找上级、处理屏蔽与冲突、撤销共享引用、过滤迟到写回。在 [comparison.ts](../experiments/cordis/comparison.ts) 固定调用版本、校验视图、传递取消信号、记录首个出错步骤。
- **复现过的失败**　只创建子 Fiber 时，在甲室注册 B，乙室也显示了 2。对作用域逐个隔离服务名，再按显式继承规则解析后，乙室不再显示标记。所有新增扩展服务都需复测此项。
- **清理回归**　等待依赖的 B 曾允许重复注册，现在按存活实例占位。共享授权部分失败时，注册表曾从 4 增至 5，如今先保留注册句柄再等激活，失败回到 4，旧授权仍有效。中间件不等待下游就返回或抛错时，仍在执行的下游收到一次取消，正常完成则不额外取消。
- **边界**　仅验证可信代码、串行变更配置和单一预览面板。超时可让宿主结束等待，忽略信号的代码仍可能运行。未证明任意代码可以被强制终止、进程内存在安全隔离或 DSH 插件能够直接加载。回退可停用整个实验包，当前业务入口没有对其进行导入。
