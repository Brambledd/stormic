# Stormic × Cordis P3 第三方插件开放范围

2026-12-30 · [验证计划第 5 节](superpowers/plans/2026-12-29-stormic-cordis-validation.md) · [P1 和 P2 记录](2026-12-29-stormic-cordis-results.md)

**继续关闭第三方可执行代码入口。** 保留现有可信内置插件和受限配置。实验用合成 Wasm 程序验证了读取甲室已有对比的分歧数、暂存该数值、撤销授权和终止任务。没有向客户端、Web 服务或安装包增加加载接口。P4 可以先做包的静态盘点，运行外部包仍需独立的隔离和资源证据。

## 资源路径与执行身份

实线为现有产品的主要路径，虚线为仅在离线实验中连接的路径。

```mermaid
flowchart TD
    browser[本机浏览器] --> web[Web 请求校验]
    renderer[桌面渲染进程] --> main[Electron 主进程与专用会话]
    main --> backend[随包 Node 后端]
    backend --> web
    web --> config[配置与权限变更]
    web --> room[Room 回合与权限判定]
    cli[Stormic CLI] --> room
    room --> coord[工作区写许可与独占操作]
    room --> adapter[按有效权限调用 Adapter]
    coord --> adapter
    adapter --> dsh[DSH 子进程与工具]
    adapter --> native[其他原生 CLI 及后代进程]
    cordis[可信 Cordis 作用域] -.撤销.-> broker[单次授权与预算]
    guest[实验 Wasm 样本] -.数字请求.-> broker
    broker -.读取.-> count[甲室已有对比的分歧数]
    broker -.暂存.-> slot[该实例的一个整数]
```

| 入口 | 执行身份与最后检查点 | 控制范围 |
|---|---|---|
| [本地 Web](../src/web/server.ts) | 后端以启动用户身份运行。`rejectUntrustedApiRequest` 校验 Host 和 Origin，路由检查状态与参数，`PATCH /api/config` 可变更权限 | 无 Origin 的本机客户端可进入请求处理。不能把本机地址视为插件身份，样本不获网络能力 |
| [桌面窗口](../desktop/main.cjs) 与 [后端](../desktop/backend.mjs) | Electron 主进程限定窗口、目标和主框架，专用会话附加请求凭据。随包 Node 先校验请求凭据。文件选择及显示文件由受信 IPC 处理 | 主进程和后端拥有本机用户权限。同一窗口的业务脚本不能据此获得独立的插件身份。未验证替换渲染器或 WSL |
| [命令行](../src/cli/index.ts) 与 [回合执行](../src/core/room.ts) | 启动参数进入配置。Room 检查强制只读、Adapter 能力和有效权限，等待写入后再判定 | Adapter 能力声明需要单独验证。样本没有 Room、Agent 或命令行对象 |
| [写入协调](../src/core/workspace-coordinator.ts) | 同一工作区内，`tryAcquireWritePermit` 按房间和串行或共享模式裁决，`tryEnterExclusive` 管理独占操作 | 仅协调经过该对象的写入。文件系统和外部进程不接受这里的许可检查 |
| [DSH](../src/adapters/dsh.ts) | Adapter 生成工作区、沙箱模式、审批策略和禁用工具配置。启动后由 DSH 及其工具执行 | 本轮复测配置生成。未验证 DSH 内部第三方插件、工具及其进程树 |
| [自定义 CLI](../src/adapters/custom-cli.ts) 与 [进程管理](../src/adapters/process.ts) | 自定义 CLI 声明不支持只读。宿主构造参数、工作目录和环境，处理超时和中止。外部命令以本机用户权限运行 | 无法逐次控制外部文件与网络操作，不能保证后代进程已全部退出。样本不能转交任务或请求原生 CLI |
| [可信 Cordis](../experiments/cordis/runtime.ts) 与 [P2 入口](../src/web/comparison-plugins.ts) | 宿主内的固定模块按作用域注册服务。P3 仅使用作用域的中止信号 | 在宿主进程执行的 JS 具有宿主能力，作用域只管理依赖与生命周期 |

## 受限样本与授权

- **准入**　[授权代理](../experiments/cordis/boundary.ts) 接收宿主解码的两字段数据，复制至多 4096 字节。拒绝额外的安装、依赖、构建与卸载字段。不会运行包管理器。假定宿主已提供普通数据和公开标识，不能将任意 JS 对象当作安全输入。
- **启动**　[可信 Worker 脚本](../experiments/cordis/counter-worker.mjs) 只接受实验使用的四个短节，顺序为类型、函数、导出和代码，无导入、WASI、线性内存、表或启动节。模块由引擎校验。样本每步接收序号和上次返回的整数，只能返回一个操作号。未提供凭据、路径、原文、URL、Cordis 上下文或端口。
- **运行**　授权绑定工作区、房间、对比对象、插件、版本、实例及本次激活标识。宿主每次切换都要更新激活标识，并按冻结的审批快照取数。只允许读取计数或将上次读到的数存入实例私有槽。每次授权仅能启动一个任务，读和暂存合计最多 3 次，启动至截止共 2 秒。宿主在派发、异步读取返回及向样本回包前复核。
- **卸载**　撤权或 Cordis 作用域销毁会通知只读提供方，丢弃迟到结果，清空暂存并停止 Worker。任务等待 Worker 退出。已完成的操作留在宿主审计中。提供方若忽略取消，宿主无法强制回收其外部任务。
- **限制**　[WebAssembly 安全模型](https://webassembly.org/docs/security/)把宿主接口交给嵌入方控制。[Node Worker 资源限制](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html#new-workerfilename-options)不能覆盖全部进程内存。本轮没有验证系统级内存、CPU、总并发配额或引擎故障隔离，也未验证任意 Wasm 二进制可安全运行。

## 对照结果

使用 [29 个边界用例](../tests/cordis-boundary.unit.test.ts) 和 [16 个写许可用例](../tests/cordis-permits.unit.test.ts)。需求复核与代码复核分别检查了威胁范围、授权代理和撤销时序，修复后均已再次复核。

| 场景 | 实际观察 |
|---|---|
| 最小授权 | 用合成回答走现有对比接口。甲室分歧数为 2，模型替身合计调用一次，读取计数没有增加调用或修改消息。另一实例看不到暂存。另用 7 和 8 验证样本可根据实际返回值选择是否暂存 |
| 资源和转交 | 同一组样本先通过受限代理，再通过仅测试使用的可信调度器。受限时，文件读取回调、写入标记、子进程标记、本地收包、控制请求、联网转交、模拟 Agent 任务和乙室查询均为零。可信正例逐项触发观测器。这里只验证代理分派，未对系统调用或全机进程做监测 |
| 后端控制 | 另向真实本地服务发送合成请求。Web 跨站来源、桌面缺少凭据各返回 403，权限保持只读。获准请求可切至编辑。桌面模式使用真实后端的 `desktopToken` 选项，未启动 Electron 窗口 |
| 切换与撤销 | 改变对象、版本、实例或工作区后旧授权失效。切走又切回、取数中撤权、回包前切换、工作区消失均有回归用例。回包前切换用例直接观察发给 Worker 的消息，旧实例收到 0 次回包 |
| 并发 | 真实 Room 和 WorkspaceCoordinator 搭配模拟 Adapter。只读不申请写许可。同室第二个任务降为只读，不支持降权时排队。编辑和全自动下，跨室串行等待、共享可并行，独占期间禁止派发，释放后恢复。跨室只读提问更换 Adapter 后仍只读，不支持的自定义 CLI 被拒 |
| 预算 | 连续请求的第 4 次未派发。递归触发受控失败。死循环到期后 Worker 已退出。延迟到达的值未进入暂存。未验证多个宿主服务之间的共享预算 |
| 隐私 | 审计仅投影宿主标识、固定来源、事件和拒绝分类。异常只返回固定状态，序列化记录中无合成敏感标记。测试未接入产品导出或 UI 通知，真实分发端的脱敏仍待验证 |

**开放前仍缺少的证据**　真实宿主在每次切换时撤权并更新激活标识、不同发布平台的系统资源限制、跨服务授权与总预算、外部进程回收、产品 UI 和导出的脱敏。当前不放行第三方 JS、原生代码、任意 Wasm 或带安装脚本的包。未测平台维持关闭。

## 复测

Windows x64，Node 24.24.0，桌面随包 Node 24.24.0，Vitest 3.2.7。以 `d82f569` 源码和本轮文件单独复测，复用本地已安装的依赖。Cordis 与 DSH 共 8 个文件 95 项通过，其中 P3 为 45 项。桌面 Node 单独重跑 P3，45 项通过。实验类型检查、Worker 语法检查、根项目类型检查和 48 个 Web 模块语法检查通过。本轮不含完整发布测试及重新打包。

```powershell
node node_modules/typescript/bin/tsc -p experiments/cordis
node --check experiments/cordis/counter-worker.mjs
node scripts/verify.mjs quick
node scripts/verify.mjs test tests/cordis- tests/dsh.unit.test.ts
```

有 Windows 桌面构建产物时，可用 [桌面构建脚本](../desktop/build.mjs) 复制的 Node 复测。未构建时可使用同一脚本引用的 `desktop/node_modules/node-win-x64/bin/node.exe`。

```powershell
& ./desktop/build/backend/runtime/node.exe scripts/verify.mjs test tests/cordis-boundary.unit.test.ts tests/cordis-permits.unit.test.ts
```
