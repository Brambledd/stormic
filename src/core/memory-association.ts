import type { Entry } from './memory-store.js';

export const RULE_VERSION = 1;
export type Concept = 'load.all' | 'memory.peak';

// A loading action and its scale must belong to the same clause.
const amount = /全量|一次性|一口气|一股脑|一把|全部|全都|统统|整体|一并|所有|整(?:个|批|份|段|套|包|库|表|本|场|盘)|完整|全[表库套站]|全数|一锅端|一次(?:把|将|全|读|加载)|每(?:个|帧|条|份).{0,8}都|[十百千万亿]+(?:个|条|封|行)|全解|都攒|全放/u;
const loading = /读(?:进|入|取|完|到|出)|加载|载入|装入|装载|导入|预载|拉取|缓冲|readfile|readallbytes|fetchall|(?:存|放入|转成|塞进)(?:数组|列表)|(?:读|放|塞|拉|搬|装|存|丢|堆|解码|驻留|保留|缓存|展开|拷贝|放置|攒|留|捞)(?:进|入|到|在|至|满)?\s*(?:内存|堆里|RAM)|内存里?攒/iu;
const englishLoad = /\b(?:load|read|preload|buffer|decod(?:e|ing)|materializ(?:e|ing)|cach(?:e|ing)|fetch)(?:ing|ed)?\b/iu;
const englishAll = /\b(?:all|everything|whole|entire|at once|in one go|in a single pass)\b/iu;
const peak = /峰值内存|内存峰值|内存(?:占用)?(?:超限|溢出|不足|耗尽|爆了|超出|超标|爆掉|暴涨|飙升|打满|撑爆)|(?:超出|超过|突破|撑爆|挤爆|打爆|占满|耗尽)内存|爆内存|\b(?:oom(?:killer)?|out[ -]of[ -]memory|peak memory|memory (?:limit|overflow|exhaustion|spike))\b/iu;
const negated = /避免|不(?:再|用|会|能|要|准|把|准备|打算|建议|允许|需要|采用|支持|应|想|必|是|做)|并非|没有|无需|勿|禁止|取消|未(?:见|发生|出现|导致|超|触发|造成|采用)|\b(?:avoid|without|never|not|instead|don't|no)\b/iu;
const incremental = /一次只|只(?:读|加载|载入)|分批|逐(?:个|条|行|张|帧|块)|按需|分块|流式|分页|分段|分开|一条记录|(?:读入|读取|加载|载入)(?:单|一个|一张|一条|一行)|\b(?:streaming|batches|chunks|incrementally|one at a time|on demand)\b/iu;
const wording = /文档.{0,8}提到|反义词|翻译|英文怎么|措辞|文案|按钮|改名|重命名|文件名|菜单|四个字|这(?:个词|几个字|条提示)|加粗|标点|错字|全文搜索|验证码|\b(?:rename|translate|wording|button)\b/iu;
const rejected = /已(?:经)?(?:被)?(?:取消|否决|弃用|放弃)|旧(?:设计|方案)|是不行的|[?？]不[,，]|只保留一|按需(?:加载|取)|改用游标/u;
const excludedAction = /禁用|未(?:采用|启用|使用|执行)|从未|未曾|不允许|错误选项|授权码|一次性(?:口令|密码|凭证)|载荷|额定负荷|次数统计|加载次数|读入次数|指标.{0,8}(?:名|单位|标错)|\b(?:proofread|truck|pallets?|cargo)\b/iu;
const invalidated = /无关|撤回|证伪|并非|误判|不成立|从未|未曾|已澄清|另(?:一|外|有)|尚未|草稿|待验证|未开测|未复现|\b(?:unrelated|hypothetical|retracted|unverified)\b/iu;
const hypothetical = /[?？]|是否|会不会|可能|假设|如果|若|一旦|预计|计划|推测|猜测|假如|建议|风险评估|\b(?:if|might|could|would|may|plan)\b/iu;

function bulkLoad(clause: string) {
  if (incremental.test(clause) || negated.test(clause) || excludedAction.test(clause)) return false;
  const quantity = clause.search(amount), action = clause.search(loading);
  // “读取一次性凭证” describes what is read, not how much.
  if (action >= 0 && quantity > action && clause.startsWith('一次性', quantity)) return false;
  return (quantity >= 0 && action >= 0 && Math.abs(quantity - action) <= 24) ||
    (englishLoad.test(clause) && englishAll.test(clause));
}

export function asksAboutBulkLoad(query: string) {
  const text = query.slice(0, 2000).normalize('NFKC')
    .replace(/会不会|能不能|可不可以|要不要|是不是|有没有/gu, '')
    .replace(/(?:不再|不走|不用|别|不想做|不)(?:分批|流式|分页|分块|游标|懒加载)/gu, '');
  if (wording.test(text) || rejected.test(text)) return false;
  // A later batched write doesn't change how the input is read.
  return text.split(/[,;。!?\n]|(?:然后|再|之后)(?=分批|逐个|流式)/u).some(bulkLoad);
}

export function concepts(text: string): Concept[] {
  const result: Concept[] = [];
  if (asksAboutBulkLoad(text)) result.push('load.all');
  if (peak.test(text.normalize('NFKC'))) result.push('memory.peak');
  return result;
}

function hasIncident(item: Entry) {
  if (invalidated.test(item.content + '\n' + item.reason)) return false;
  // A later remedy can coexist with the failure. A question cannot establish a fact.
  return item.content.split(/[。；;\n]|(?<=[.!?！？])\s*/u).some(sentence => {
    const evidence = sentence + '\n' + item.reason;
    if (!sentence.trim() || negated.test(evidence) || hypothetical.test(evidence)) return false;
    const facts = concepts(evidence);
    return facts.includes('load.all') && facts.includes('memory.peak');
  });
}

// Overlap in task-specific terms matters more than boilerplate common to every incident.
function features(text: string) {
  const words = new Set<string>();
  const topic = text.normalize('NFKC').toLowerCase()
    .replace(/全量|加载|一次性|读入|内存|超限|溢出|所有|全部|峰值|造成|导致/gu, ' ');
  for (const token of topic.match(/[\p{Script=Han}]+|[a-z0-9_]{3,}/gu) ?? []) {
    if (/^[a-z0-9_]/u.test(token)) words.add(token);
    else for (let i = 1; i < token.length; i++) words.add(token.slice(i-1,i+1));
  }
  return words;
}

// Only active revisions in the load.all and memory.peak intersection qualify.
export class RiskIndex {
  readonly ruleVersion = RULE_VERSION;
  private readonly incidents = new Map<string, { revision: number; features: Set<string> }>();
  private pending?: Iterator<Entry>;

  constructor(entries: Iterator<Entry>) { this.pending = entries; }

  backfill(root: string, deadline: number) {
    while (this.pending) {
      if (performance.now() >= deadline) return false;
      const item = this.pending.next();
      if (item.done) this.pending = undefined;
      else if (item.value.root === root) this.update(item.value);
    }
    return true;
  }

  update(item: Entry) {
    this.incidents.delete(item.id);
    if (item.status !== 'active' || (item.type !== 'lesson' && item.type !== 'dead_end')) return;
    if (hasIncident(item)) {
      this.incidents.set(item.id, {
        revision: item.revision, features: features([item.content, item.reason, ...item.topics].join(' ')),
      });
    }
  }

  lookup(query: string, visible: (id: string, revision: number) => boolean, deadline: number) {
    const result: { id: string; revision: number }[] = [];
    if (performance.now() >= deadline) return [];
    const terms = features(query.slice(0, 2000));
    const ranked = [];
    for (const [id, entry] of this.incidents) {
      if (performance.now() >= deadline) return [];
      let score = 0;
      for (const term of terms) if (entry.features.has(term)) score++;
      ranked.push({ id, revision: entry.revision, score });
    }
    ranked.sort((a,b) => b.score - a.score || a.id.localeCompare(b.id));
    for (const { id, revision } of ranked) {
      if (performance.now() >= deadline) return [];
      if (visible(id, revision)) result.push({ id, revision });
      if (result.length === 2) break;
    }
    return performance.now() < deadline ? result : [];
  }
}
