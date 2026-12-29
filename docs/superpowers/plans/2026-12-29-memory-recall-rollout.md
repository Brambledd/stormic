# Brainstormic 项目记忆召回实施计划

> 本轮已完成 A～D 的本地实现与 E1 的复验流程。[开发与验收记录](../../2026-12-29-memory-recall-results.md)列出逐步对照、未见题表现和复现方法。第二套独立题未通过，仍保持默认关闭。下方基线、预估和工单保留开发前口径。勾选表示执行过相应工作，验收结论以报告为准。

> 2026-12-29 · 供当前项目评审和分批实施。执行时按复选框逐项验证，可使用 superpowers:executing-plans。勾选仅表示本次已实测的项目。

**目标**　保留明确查史、常驻约束和现行决定，减少自动附带的错误经验。首期限定在“整体读取或持续累积引起峰值内存压力”。三组已知题逐组验收，再做独立验证。

**架构**　直接检索继续生成真实输入。实验分支独立收集候选、审核历史证据、判断操作、去重并模拟同一份上下文预算。只有离线评测可以拿到两套完整结果。运行时影子观察只记汇总数。复用 TypeScript、Vitest、项目记忆日志和模拟适配器，无需新增存储或模型依赖。

## 1. 先看这次复测

- [x] 核对工作树和提交 `d822dcb50e1c14954b7b63d1b0e15e6f67ecc77f`，复跑 20 套 572 项定向测试和 TypeScript 检查，均通过。
- [x] 在临时目录分别加载该提交和当前工作树的检索模块，重放原组、第二组、验证组。每组 80 正例、80 负例，共用同一批 40 编号题和 40 权限生命周期题，两版后两项均为 40/40。
- [x] 逐题核对直接命中、联想前二、目标版本及附带的非目标记录。下表为合成题候选结果，尚未测量模型回答。

| 题组 | 并集命中，提交版 → 工作树 | 并集负例非空，提交版 → 工作树 | 工作树仅直接误触 / 仅联想误触 | 命中且带干扰 | 只命中目标 |
|---|---:|---:|---:|---:|---:|
| 原组 | 80 → 78 | 18 → 16 | 15 / 1 | 11 | 67 |
| 第二组 | 79 → 76 | 15 → 12 | 12 / 0 | 4 | 72 |
| 验证组 | 79 → 79 | 12 → 12 | 9 / 3 | 6 | 73 |

验证组有 79 题找到了正确版本，其中 6 题同时带出干扰记录。要把每组误触降到 4 题以内，现有三组分别至少要净减少 **12、8、8** 题。仅修联想无法达标。原组和第二组另有各 1 题只命中干扰项，已计入漏召。

**工作树标识**　下列为本次文件字节的 SHA-256 前 16 位。换行转换会改变指纹。实施开始时重新记录完整哈希，差异另跑，保留本表作历史对照。

| 文件 | 指纹 | 文件 | 指纹 |
|---|---|---|---|
| src/core/memory-store.ts | AC436E448093A2A0 | src/core/memory-association.ts | E644A40D2C8598FE |
| src/core/memory-intent.ts | B3B1DF4DE2028EDF | src/core/memory-query.ts | 912AF74D47FC9087 |
| tests/association-holdout.mjs | 7879B1B07BCC4BE5 | tests/association-followup.mjs | EBF7D03B7DB48747 |
| tests/association-validation.mjs | E40CAF5D8B78F154 | scripts/association-audit.mjs | CD9DA6DDC5DCFD14 |

### 首批工单

题号为 `runHoldout` 的原始顺序，从 1 开始。P 为正例，N 为负例。固定题面和期望答案，只在独立测试文件里追加成对反例。

| 顺序 | 题号 | 实施动作 | 必须同时守住的反例 |
|---|---|---|---|
| 1 | 验证组 N46、57、59、60、63、74 | 核对历史是否真的发生过与整批驻留有关的内存问题。剔除正常装载、打印服务故障、磁盘写满等仅有泛词重合的经验 | 主动查询打印故障或磁盘事故仍能找到原记录 |
| 2 | 验证组 N20、36、37 | 排除明确取消读取、只改告警收件人、只问指标口径 | “不用全量读取，找出上次事故”保留历史查询 |
| 3 | 验证组 N11、30、31 | 区分逐片落盘与持续累积，区分人工阅读、朗读与程序载入 | 分页后全部追加至数组仍应发现风险 |
| 4 | 原组 P24、57，第二组 P02、29、33 | 修复相对提交版新增的 5 个漏例。逐个序列化属于输出，排版和字重属于任务背景，“一起算了”与“排除借出的藏品”需绑定具体动作 | 真正撤销读取、只改文案、只保留一页时静默 |
| 5 | 第二组 P15，验证组 P30 | 补两版都遗漏的英文建议问句和翻译记忆库整体载入 | 直接否定、要求翻译“全量加载”时静默 |
| 6 | 第二组 P71，验证组 P27、38、62 | 这 4 题目前只靠直接检索找回。逐项保留正确版本，允许联想补回 | 不用“两路同时命中”作为选入条件 |
| 7 | 验证组 P07、19、23、39、51、71 | 逐题去掉夹带的干扰，保留目标。原组、第二组同样统计 | 放弃全部候选要计漏召 |

## 2. 实施顺序与责任边界

工时按一人串行估算。A → B → C 约 3.5～6 人日，交付一份可重放的模拟投递报告。D、E 根据报告启动，另计 2～4 人日。外部模型费用和等待时间未计。

### PR-A　固定基线和评分规则，0.5～1 人日

**交付物**　可重复的差异报告、能发现误触的质量检查、两种模式下的真实提示对照。

- [x] A1　记录 `git status --short`，单独保留工作树快照。已有未跟踪的 `src/core/memory-intent.ts`、`tests/association-contrast.unit.test.ts`、`tests/association-routing.unit.test.ts` 必须和依赖它们的改动一起核对。不要连带暂存现有界面、分析和上下文治理改动。只在隔离副本做行为拆分。
- [x] A2　在 `tests/association-holdout.mjs` 的 `evaluate` 和正负题循环增加可选观察回调，默认输出不变。用夹具创建时保存的目标 ID 和 revision 判分。每题输出题组、题号、各路是否命中、是否有非目标、被过滤原因、预算丢弃数、超时与耗时。只使用合成夹具，不记录正文或真实路径。
- [x] A3　在 `scripts/association-audit.mjs` 保留旧报表，增加明确的基线来源和严格验收入口。现有 `--baseline` 加载的是 `b6ac872`，脚本标为 PR1 的一行使用当前工作树，不能拿它代表 `d822dcb`。回放后者须从该提交同时加载 brand、decision-candidate、decision-policy、memory-query、memory-association、memory-store 六个模块。三组各自输出结果，缺题或超限返回非零。
- [x] A4　先添加失败用例。构造“联想误触 3，普通误触 9，互不重合”，旧脚本会放过这一组，新检查必须拒绝。再覆盖两路重复、同 ID 旧版、命中并夹带、只命中错误项、没有拟投递数据五种情况。保留报告模式，严格模式只对待验收版本判定，历史基线失败不能阻止对照报告生成。
- [x] A5　以 `d822dcb` 的普通经验筛选行为作为建议的关闭时的行为基准。把工作树 `MemoryState.search` 内无条件执行的 `relevantIncident` 移至实验选择器。把 `resolveCodes` 的 F6、HTTP 改动作为独立补丁验证，通过后两种模式共用。单列这两个差异，避免把编号变化算入联想收益。
- [x] A6　扩展 `tests/association-shadow.unit.test.ts` 和 `tests/association-routing.unit.test.ts`。固定同一输入、时钟及会话状态，比较 off 与 shadow 的普通及结构化提示，逐字一致。原来在默认 search 上断言“取消后过滤”的测试移到模拟选择器，并新增直接检索兼容断言。保留常驻、决定和主动查史的原断言。

**退出条件**　能重放表中各数，能让不达标样本触发失败，能说明关闭时与当前未提交版本的差异。此步允许质量检查报红，隔离、编号和权限必须通过。关闭实验会保留原有普通检索的已知误触。

### PR-B　让两路经验经过同一次选择，1～2 人日

**交付物**　新增 `src/core/memory-relevance.ts` 和 `tests/memory-relevance.unit.test.ts`。先只在离线回放使用。

- [x] B1　先用验证组 N20、N57、P27 对应的失误类型另造三对用例。分别验证取消仍查史、同为加载但故障不同、正确目标仅在普通检索。加入第六条才是有效目标的用例，防止先截断再过滤。
- [x] B2　在 `memory-store.ts` 给模拟路径保留候选的来源和匹配依据，区分明确编号、用户指定历史、明确文件或别名、主题、普通词项、机制联想。现有 `exact` 同时覆盖文件、主题、别名，不能把所有主题子串都视作用户明确请求。直接路径的返回结构和原有 5 条上限保持兼容。
- [x] B3　以同一份可读状态构造候选，先检查项目执行根、状态、版本、适用条件、冲突、来源原文及实时访问权限。旧编号按替代链逐跳核对。常驻约束、合法的现行决定和主动查史沿用原路径，不参加经验竞争。查史不恢复废弃决定的效力。其他风险领域保持现状。
- [x] B4　仅对本风险域内、自动附带的 lesson 和 dead_end 作统一判断。保留明确相关的操作，跳过取消、纯文字、无关故障和证据不足的弱命中。同一 ID 与版本从两路出现只计一次，保留来源集合。先过滤再限额，最多比较 8 条合格经验，最多新增 2 条联想。普通经验被排除后不得从联想路径绕回。
- [x] B5　复用 `memoryLine` 的实际序列化长度与现有 1500 字符非置顶预算。先保护明确请求和决定，保留原有常驻处理，整条超限则跳过并继续尝试更短项。诊断区分无匹配、来源失效、证据不符、意图不符、同分弃选、预算不足和超时。
- [x] B6　在 `tests/memory-relevance.unit.test.ts` 对每个选择分支做正反断言。每次修改跑三组回放，逐条记录新增命中、丢失命中、减少误触、新增误触。四个仅直接命中的保护用例须全部保留。

**退出条件**　明确请求和有效决定无损，验证组的 9 道普通误触均有可复现的归因和回归用例。若出现新的只靠直接检索命中的漏题，先修选择条件，再进入排序优化。

### PR-C　分开判断当前动作和历史证据，2～3 人日

**交付物**　修改 `src/core/memory-intent.ts`、`memory-query.ts`、`memory-association.ts`，新增 `src/core/memory-evidence.ts`，扩展 `tests/association-contrast.unit.test.ts` 并新增 `tests/memory-evidence.unit.test.ts`。

- [x] C1　把工单 3～6 拆成最小成对测试。先跑下面的正反例，记录失败位置。再分别检查问句意图、历史证据、候选排序，避免把三种失败混为一个布尔值。

```ts
import { expect, it } from 'vitest';
import { asksAboutBulkLoad } from '../src/core/memory-association.js';

it.each([
  ['先把整库图片读入内存，再逐个压缩', '逐张读入并压缩，完成一张释放一张'],
  ['排版前把整套书读入内存', '把“全量加载”这行字重新排版'],
  ['先全量载入文件，再排除重复项', '已经排除全量载入，改用分页'],
  ['把翻译记忆库全部载入内存', '把“全部载入内存”翻译成英文'],
  ['Why not read all files at once?', 'Do not read all files at once.'],
])('辨别操作与对照句 %s', (yes, no) => {
  expect(asksAboutBulkLoad(yes)).toBe(true);
  expect(asksAboutBulkLoad(no)).toBe(false);
});
```

- [x] C2　将 `asksAboutBulkLoad` 与 `bulkIntent` 里重复的整句否决合并到按动作解析的一处。每个动作保留原文区间、对象、输入范围、是否累积、最终态度。让否定只作用于对应动作。后续分批写出不撤销前面的整体读取。主动查史与评估当前风险允许同时出现。禁止按题号、固定问句或业务名加特例。
- [x] C3　`memory-evidence.ts` 只看记忆正文和原因，区分已观察到的关联、证据不足、已排除、无关。允许“正文记录读取，原因说明峰值增长”，不要求一定发生 OOM。仅有假设、另一任务出错或修复建议时不得补出事实。让 `hasIncident` 和普通弱命中复用同一判据，防止一个分支拒绝后另一个宽松分支再次收录。
- [x] C4　派生标签只驻留在当前根的索引，绑定 ID、revision 和规则版本。更新规则时递增 `RULE_VERSION`。覆盖改版、撤回、删除来源、热索引撤权、条件改变、冷启动回填超时和日志重放。保留读原文的实时校验。无需迁移日志。
- [x] C5　按工单顺序复跑。确认新增 5 个漏例都恢复，旧有 2 个漏例单列。比较“只修意图”“再修证据”“再合并筛选”三版，落到逐题得失表。若某一步没有带来净收益，保留较简单的一版。

**退出条件**　产出首期离线报告。尚未达到下文门槛时保留实验分支，列出失败题、原因、下一步验证，不开放真实投递。

### PR-D　竞争排序和真实预算模拟，1～2 人日

- [x] D1　扩展 `RiskIndex.lookup` 的模拟选择。优先比较故障机制、具体目的、对象与规模、原词。第一名明确而第二名有无法区分的并列时只保留第一名。用 3 条和 8 条相近事故轮换 ID 和插入顺序，比较实际内容。保留原始检索的兼容测试，严格弃选只在模拟层验收。
- [x] D2　新增 `scripts/memory-delivery-audit.mjs` 与 `tests/memory-delivery.unit.test.ts`。复用 `tests/association-shadow.unit.test.ts` 的模拟适配器，向 `assembleTurnPrompts` 分别传入基线和模拟命中。读取普通提示、结构化提示和最终 `summary.memoryHits`。在设置 `optionalChars` 导致只保留常驻时，不得把已被挤掉的经验算作投递成功。验证预算刚好够、差 1 字符、同条重复、组装后撤权、原生重试。
- [x] D3　在 `room.ts` 中只给允许的 shadow 查询执行观察，共用一次总截止时间，避免多次各花 50 ms。继续排除已直接命中的项后统计新增候选，保留 `getAssociationStats()` 的形状。离线原始联想前二与扣除直接项后的新增结果分列。严格盲发、隔离、关闭项目记忆、严格重评和原生重试沿用原有边界。失败时不修改真实 `memoryHits`、澄清标志及诊断。
- [x] D4　用 `scripts/association-benchmark.mjs` 报告 1 万条索引基准，另在模拟投递脚本做 off/shadow 配对计时。冷启动至少 30 次独立初始化，热缓存及多来源竞争各至少 200 对，交替先后顺序。每对取新增耗时，分别报告 P50、P95、超时和弃选。包含来源磁盘复核、组装、错误回退，排除模型推理。超时正例算漏召。
- [ ] D5　只有换词竞争仍是主要瓶颈时，再评估 `scripts/association-semantic-audit.mjs`。离线对比相同候选上的本地排序和语义排序，保留零命中问题检验候选覆盖。仅使用复核过的合成数据，外部调用另行确认。本轮不接远程模型。

### PR-E　独立复验与受控投递，1～2 人日

- [x] E1　规则冻结后再独立准备 240 题，按任务、事故和表达家族隔离。40 编号、80 正例、80 负例、40 生命周期。先锁定可接受目标、允许共存的记录、错误目标和配置指纹，再运行一次。修过的题转入回归集。重复改写和 ID 排列单列统计。
- [ ] E2　通过离线验收后，以相同任务、模型、预算和判分标准对照三组。分别关闭动态记忆、使用稳定直接检索、使用模拟新策略，保持常驻约束相同。合成任务至少覆盖重复故障、前提改变、无关历史、证据不足四类。记录任务通过、重复犯错、错误拒绝、额外 token 和耗时。对照前确定样本量及可接受开销。若改善不明确，继续 shadow。
- [ ] E3　只有任务通过率不降、重复犯错减少、错误拒绝不增且成本在约定范围内，才单独评审仅主理人投递。届时要求目标记忆启用、调用者为主理人、项目显式开启三项同时成立。A～D 保持 `associationMode` 仅接受 off / shadow，默认 off，`goalMemoryMode` 单独控制。全量开放另立决策。

## 3. 评分与停用条件

先给每道题固定可接受的 ID 与版本。正例只要含正确目标就计“命中”，同时没有越权或无关经验才计“只命中目标”。负例按题计算，任何无关自动附带经验都算一次误触，两路重复不重复扣分。测试里故意设置的常驻、有效决定和明确查史单独断言。拒答、弃选、超时、预算挤掉目标、只返回错误版本都算正例漏召。

| 验收项 | 建议门槛 | 不满足时 |
|---|---|---|
| 三组已知题 | 每组联想前二 ≥72/80、误触 ≤4/80，筛选后的普通经验误触 ≤4/80。模拟合并正例分别 ≥80、79、79，误触均 ≤4/80 | 列出新增损失，按动作、证据、候选、预算分组修复 |
| 独立新组 | 联想前二 ≥72/80，模拟合并 ≥76/80，各自误触 ≤4/80。筛选后的普通经验误触 ≤4/80 | 保持关闭或影子，另取新题再验 |
| 夹带干扰 | 建议新增“只命中目标”每组 ≥76/80，单列含无关记录的题数 | 优先修复夹带及错误排序，不能仅看召回率 |
| 编号和权限 | 各 40/40，明确查史全部保留，常驻丢失、跨根、过期、失权各为 0 | 任意失败立即停止试投递 |
| 隔离 | 每组 80 正例和 80 负例逐一比较 off / shadow。两种真实提示差异均为 0，重试不重复计数 | 关闭观察并恢复稳定直接路径 |
| 性能 | 冷启动、热缓存、多来源竞争分别测新增 P95 ≤50 ms，不以索引微基准代替 | 优先缩小同步工作量，超时只跳过扩展 |
| 工程回归 | 保留现有 572 项行为覆盖，新增用例和类型检查全部通过 | 不合入该批 |

**回退演练**　用同一个临时项目执行 off → shadow → off。切换后按项目现有流程重新加载配置。复查开关前后的普通及结构化提示、索引访问次数和原始记忆日志。若体验异常来自直接路径，关闭联想不能撤销它，须单独撤下对应筛选或编号补丁。禁止通过清空用户记忆或覆盖整个工作树回退。

## 4. 复现与交付

从仓库根目录运行以下已有命令，逐条检查退出码。本次已复跑全部七条，均正常退出。三项决定审计通过。1 万条合成记录的索引回填分两次完成，共 65.29 ms，预热后 1000 次查询 P95 为 1.03 ms。该基准没有测来源文件复核和提示组装，端到端新增耗时仍待 PR-D 验证。现有审计返回 0 仍可能有并集误触，需读 JSON 中的 `negative.unionNonempty`。

```powershell
node node_modules/vitest/vitest.mjs run decision- memory- association- goal-memory goal.unit goal-wait goal-experiments context-governance context-p2 --no-cache --maxWorkers=3 --minWorkers=1 --reporter=dot
node node_modules/typescript/bin/tsc --noEmit
node --import tsx scripts/association-audit.mjs --baseline --followup --validation
node --import tsx scripts/decision-condition-audit.mjs
node --import tsx scripts/decision-alias-audit.mjs
node --import tsx scripts/decision-equivalence-audit.mjs
node --import tsx scripts/association-benchmark.mjs
```

在 PR-A 完成前，下面的只读诊断可以复现工作树的并集误触、只命中目标和夹带题号。现有合成夹具先写目标再写两条干扰项，`list()` 逆序返回，故临时用最后一项辨认目标。正式评分应直接使用夹具捕获的目标。脚本在临时目录使用测试日志，不访问实际项目记忆。

```powershell
@'
import { basename } from 'node:path';
import { runHoldout } from './tests/association-holdout.mjs';
import * as store from './src/core/memory-store.ts';
const sets = [
  ['original', undefined],
  ['followup', await import('./tests/association-followup.mjs')],
  ['validation', await import('./tests/association-validation.mjs')],
];
for (const [group, cases] of sets) {
  let hits, p = 0, clean = 0;
  const extra = [], onlyWrong = [];
  const probe = { ...store, recallMemories(...args) {
    hits = store.recallMemories(...args);
    return hits;
  }};
  const r = runHoldout(probe, (dir, root, q, canRead) => {
    const state = store.readMemories(dir);
    const shadow = state.associations(root, q, canRead);
    if (basename(dir).startsWith('positive-')) {
      const id = 'P' + String(++p).padStart(2, '0');
      const target = state.list(root).at(-1);
      const ok = h => h.id === target.id && h.revision === target.revision;
      const all = [...hits, ...shadow.slice(0, 2)];
      if (all.some(ok)) {
        if (all.every(ok)) clean++;
        else extra.push(id);
      } else if (all.length) onlyWrong.push(id);
    }
    return shadow;
  }, cases);
  if (p !== 80 || clean + extra.length !== r.positive.union) throw Error(group);
  console.log(JSON.stringify({group, clean, extra, onlyWrong,
    missed:r.failed.unionPositive, negative:r.negative.unionNonempty}));
}
'@ | node --import tsx --input-type=module -
```

后续新增文件到位后，再运行下列计划命令。`--strict-delivery` 由 PR-D 提供，缺少任一题组、任一提示格式、预算检查或计时数据时必须返回非零。

```powershell
node node_modules/vitest/vitest.mjs run tests/memory-relevance.unit.test.ts tests/memory-evidence.unit.test.ts tests/memory-delivery.unit.test.ts tests/association-shadow.unit.test.ts tests/association-routing.unit.test.ts tests/association-contrast.unit.test.ts --no-cache
node --import tsx scripts/memory-delivery-audit.mjs --strict-delivery
```

每批在同一份报告中追加版本和配置指纹、按组的命中与误触、只命中目标数、退步题号和原因、隔离差异、耗时及下一步决定。在 PR-C 结束时先交付离线选择结果，明确标注尚未经过提示组装。PR-D 再补模拟适配器结果，PR-E 才报告真实模型行为。
