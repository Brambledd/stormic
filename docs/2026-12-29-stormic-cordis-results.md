# Stormic × Cordis 实验记录

2026-12-29 · 分支 `feat/cordis-plugin-runtime` · 基线 `0586074` · 推进计划见提交 `d82f569`

**当前结论（12 月 30 日）**　可信展示插件可在本机 Web 按需试用，建议继续默认关闭。P0 的取消测试已恢复。真实模型偶尔返回无法解析的对比，届时只能查看原文。桌面与远程入口保持关闭。评审选人仅完成离线回放，P3 权限隔离仍待验证。[新进程验收与限制](#p2-live)

## P0 · 对照与复现

- Windows 上使用 Node.js 24.24.0、pnpm 11.24.0、Vitest 3.2.7。本机 DSH 安装清单为 `@deepseek-ai/dsh@0.2.0-rc.2`，其嵌套依赖为 `@deepseek-ai/cordis@4.0.4`，实验包固定为同一版本。主包的运行和开发依赖均未添加 Cordis。仓库工作区安装会同时安装这个私有实验包的开发依赖。
- P0 基线复跑了四个测试文件。沙箱内 52/54、沙箱外 53/54。首个成员未能在轮询窗口内启动的用例仍待定位。P1 无真实调度改动，此轮只复跑通过的另外三个基线文件。没有执行全仓 full、桌面打包或真实 DSH 包兼容测试。
- 首次原地安装时正在使用的 tsx.exe 导致 pnpm 链接命令报 EPERM。保留运行中的进程，以离线方式写入锁文件并恢复、核对本地测试命令。另用全新临时目录，只复制根清单、工作区配置、锁文件、实验包与两份测试，离线冻结安装成功。复现时建议在干净检出中运行。

```powershell
pnpm.cmd install --frozen-lockfile --ignore-scripts
node scripts/verify.mjs test tests/cordis-runtime.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts
node scripts/verify.mjs test tests/cordis-runtime.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts tests/memory-boundary.unit.test.ts tests/replies-search.unit.test.ts tests/dsh.unit.test.ts
node scripts/verify.mjs quick
node node_modules/typescript/bin/tsc -p experiments/cordis
```

缓存齐全时可给安装命令追加 `--offline`。最后一条单独覆盖根 tsconfig 未包括的实验和测试。quick 已通过根类型检查与 47 个 Web 模块语法检查。

## P1 · 验证结果

[运行时测试](../tests/cordis-runtime.unit.test.ts) 10 项与 [展示协议测试](../tests/cordis-comparison-pipeline.unit.test.ts) 17 项均通过，在独立安装目录禁用缓存复跑也是 27/27。加上上述三组现有测试合计 51 项通过。P1 最初沿用 NodeNext 的 .js 导入约定。P2 将实验模块内部的相对导入改用 .ts，使本地源码入口可直接加载。上面的类型检查命令已同步更新。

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

## P2 · 双室展示

基于 `84acb19`。仅本地源码 Web 实验，需安装实验工作区依赖。默认不载入 Cordis。用 `node --import tsx scripts/cordis-preview.mjs --serve` 启动带模拟数据的独立服务，或在源码工作区以 `$env:STORMIC_CORDIS_COMPARISON='1'` 启动本地 Web。关闭开关并重启可恢复默认入口，未迁移任何业务数据。桌面安装包、远程监听和第三方插件不在本次开放范围。

在两位成员回答同一问题后点击「只看分歧」。在本页中，各工作区和讨论室分别记住视图选择。刷新页面后回到原版。原始对比结果仍由房间缓存。首次请求对比可能使用真实分析成员，切换展示只提交模式、会话标识与两项计数，回原版完全在浏览器本地完成。

| 模式 | 实际效果 |
|---|---|
| 原版 | 共识在前，无计数。关闭时不初始化插件 |
| 仅观察 | 执行 A+B 并丢弃展示结果，保留原版 |
| A | 分歧在前 |
| B | 共识在前，存在分歧时加计数 |
| A+B | 分歧在前并计数，显示调用顺序 B@1 → A@1 |

每次请求各自创建和销毁可信插件。 [HTTP 接口](../src/web/server.ts) 在原结果生成后提取计数，插件结束后再核对会话。插件异常会保留原结果并提示，不重试模型。纯文本回退不显示选择器。浏览器拒绝未知区块、错误计数和来源，切换时保留选中项，忽略过期响应。

### 回放与交互证据

- 运行 [HTTP 回放](../tests/cordis-comparison.unit.test.ts)，对照正常、无分歧、原文回退、缓存重复、强制刷新和切室六种情况及重启。每组 6 次请求、5 次模拟分析。原始结果仅剔除生成时间后相同，提示、缓存键、消息数一致。每次分析均为只读，无续接会话，临时目录已释放。插件执行中切换会话，旧请求收到 409。
- 使用隔离的无头 Edge 验证键盘、触屏模拟和浏览器 IME 合成。选中立场再切视图，选中状态、草稿和当前输入法焦点保持。引用中的 @alpha 转为全角 ＠alpha，收件人未变。两室各保留 3 条消息。
- 甲 → 乙 → 甲三次主动打开对比，开关实验均调用模拟成员 3 次。原有 [releaseIdle](../src/web/workspace-runtime.ts) 会释放不再可见的空闲房间，不承诺切回后保留缓存。只切换视图没有额外调用。
- 截图依次为[甲室原版](images/cordis-p2/01-original.png)、[甲室 A+B](images/cordis-p2/02-plugins.png)、[模拟插件故障](images/cordis-p2/03-recovery.png)、[乙室原版](images/cordis-p2/04-other-room.png)、[窄屏回原版](images/cordis-p2/05-disabled.png)。故障截图通过模拟失败响应触发，服务端另有实际抛错回归测试。

### 本机性能

使用 [基准脚本](../scripts/cordis-benchmark.mjs) 对相同缓存结果发本地 HTTP 请求。计时含请求、响应解析及插件创建和卸载，排除模型生成。首次使用含动态加载为 23.406 ms。每轮预热 20 对，正式测试 200 对，交替交换先后次序。全程只有初始化缓存时调用一次模拟成员。下表各格依次为 p50 / p95 / 最大值，单位 ms。

| 轮次 | 原版 | A+B | 逐对相减后的新增耗时 |
|---|---|---|---|
| 1 | 0.706 / 1.329 / 3.260 | 2.157 / 4.111 / 11.959 | 1.423 / 2.990 / 11.063 |
| 2 | 0.523 / 0.854 / 4.669 | 1.913 / 3.643 / 12.843 | 1.368 / 2.780 / 12.260 |
| 3 | 0.418 / 0.574 / 0.709 | 1.537 / 2.427 / 12.926 | 1.112 / 1.976 / 12.489 |

三轮新增 p95 均低于 10 ms。单次最大值仍有超过 10 ms 的情形，未测隔离代理和跨设备访问。

### 离线评审选人

[实验](../experiments/cordis/review-routing.ts) 只在 [测试](../tests/cordis-review-routing.unit.test.ts) 里接入 WorkflowIteration 的 review 回调。按评分首选甲，预算筛选后实际模拟调用乙，移除筛选后调用甲。明确指定甲且超预算时记录建议乙并暂停。伪造写入与免审批字段不能覆盖宿主的只读资格。撤权和重复提交均被拒绝，没有启动真实进程、重试或取得写许可。该实验使用可信的内存数据，不构成安全隔离验证。

### 复现命令

从仓库根目录执行。12 月 29 日的 9 个文件共 79 项通过。quick 检查了根类型和 48 个 Web 模块。额外的实验类型检查、浏览器回放和基准均通过。当时尚未运行全仓 full。

```powershell
node scripts/verify.mjs test tests/cordis-runtime.unit.test.ts tests/cordis-comparison.unit.test.ts tests/replies-search.unit.test.ts tests/cordis-comparison-pipeline.unit.test.ts tests/cordis-view.unit.test.ts tests/cordis-review-routing.unit.test.ts tests/workflow-iteration.unit.test.ts tests/dsh.unit.test.ts tests/memory-boundary.unit.test.ts --no-cache
node scripts/verify.mjs quick
node node_modules/typescript/bin/tsc -p experiments/cordis
node --import tsx scripts/cordis-preview.mjs
node --import tsx scripts/cordis-benchmark.mjs
```

<a id="p2-live"></a>
## 12 月 30 日 · 新进程验收与限制

基于 `d82f569` 加本轮改动，Windows x64，Node 24.24.0，pnpm 11.24.0，Vitest 3.2.7。实验与本机 DSH 0.2.0-rc.2 均使用 Cordis 4.0.4，依赖锁未变。

- **发布验证**　当轮 81 个文件共 1,110 项测试、类型检查、48 个 Web 模块语法检查和 Windows 桌面预览包冒烟通过。四组常规浏览器测试与当时额外运行的 Cordis 场景均通过。更新对比提示后重新构建，定向复测 10 个文件共 113 项通过，未重新打包。
- **隔离与回退**　两个标签页复用同室缓存，各自保留视图。切室、跨工作区、断连、迟到响应和分析失败后，历史与草稿保持正确。手动重试只增加一次分析。桌面、远程以及关闭实验后重启的本机服务均不提供展示接口。
- **调度与性能**　大仓库基线扫描约 1.51 秒，超过取消测试的 1 秒等待窗口。换用独立小工作区后保留原等待窗口和取消断言，单例连续通过三次。生产环境仍可能跳过超时快照。编译版 8 批各 24 路并发共 192 次展示请求全部通过。缓存基准三轮新增耗时 p95 分别为 2.811、2.550、2.221 ms。
- **本地模型实测**　使用合成的离线笔记问题，两个 GLM-5.4 角色分别主张自动重试和人工确认。三版对比提示分别通过 1/4、1/3、3/3，早期出现 HTTP 409 和原文回退。最终版[示例](../tests/replies-search.unit.test.ts)使用两位成员的实际消息编号。每轮两次作答、一次只读分析，切换视图没有增加适配器调用。三轮成功不足以推断线上成功率。

常规复测使用上节的仓库脚本及 `node scripts/verify.mjs full`。独立实测脚本、真实模型调用和原始报告只保留在本地，发布流程不依赖它们。清除 `STORMIC_CORDIS_COMPARISON` 并重启即可回退。
