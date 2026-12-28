import type { Entry } from './memory-store.js';

export const RULE_VERSION = 1;
export type Concept = 'load.all' | 'memory.peak';

// Quantifier and loading action must refer to the same operation.
const amount = /全量|一次性|一口气|一股脑|一把|全部|全都|统统|整体|一并|所有|整(?:批|份|个|套|包|库|表|本)|全套|全数|一锅端|一次(?:把|将|读完|加载完)/u;
const loading = /读(?:进|入|取|完|到|出)|加载|载入|装入|装载|导入|预载|拉取|缓冲|(?:读|放|塞|拉|搬|装|存|丢|堆|解码|驻留|保留|缓存|展开|拷贝|放置)(?:进|入|到|在|至|满)?\s*(?:内存|RAM)/iu;
const englishLoad = /\b(?:load|read|preload|buffer|decod(?:e|ing)|materializ(?:e|ing)|cach(?:e|ing)|fetch)(?:ing|ed)?\b/iu;
const englishAll = /\b(?:all|everything|whole|entire|at once|in one go|in a single pass)\b/iu;
const peak = /峰值内存|内存峰值|内存(?:占用)?(?:超限|溢出|不足|耗尽|爆了|超出|超标|爆掉|暴涨|飙升|打满|撑爆)|(?:超出|超过|突破|撑爆|挤爆|打爆|占满|耗尽)内存|爆内存|\b(?:oom(?:killer)?|out[ -]of[ -]memory|peak memory|memory (?:limit|overflow|exhaustion|spike))\b/iu;
const negated = /避免|不(?:再|用|会|能|要|准备|打算|建议|允许|需要|采用|支持|应|想|必|是|做)|并非|没有|无需|勿|禁止|取消|未(?:见|发生|出现|导致|超|触发|造成)|\b(?:avoid|without|never|not|instead|don't|no)\b/iu;
const incremental = /每次|一次只|只(?:读|加载|载入)|分批|逐(?:个|条|行|张|帧)|按需|分块|流式|分页|分段|分开|一条记录|\b(?:streaming|batches|chunks|incrementally|one at a time|on demand)\b/iu;
const wording = /反义词|翻译|英文怎么|措辞|文案|按钮|改名|重命名|\b(?:rename|translate|wording|button)\b/iu;

function bulkLoad(clause: string) {
  if (incremental.test(clause)) return false;
  const quantity = clause.search(amount), action = clause.search(loading);
  return (quantity >= 0 && action >= 0 && Math.abs(quantity - action) <= 24) ||
    (englishLoad.test(clause) && englishAll.test(clause));
}

export function concepts(text: string): Concept[] {
  const normalized = text.normalize('NFKC').replace(/([能会要可是不])不\1/g, '$1');
  if (wording.test(normalized) || negated.test(normalized)) return [];
  const result: Concept[] = [];
  if (normalized.split(/[，。！？,;；\n]/u).some(bulkLoad)) result.push('load.all');
  if (peak.test(normalized)) result.push('memory.peak');
  return result;
}

function hasIncident(item: Entry) {
  // A later remedy can coexist with the failure. A question cannot establish a fact.
  return item.content.split(/[。；;\n]|(?<=[.!?！？])\s*/u).some(sentence => {
    if (!sentence.trim() || /[?？]|是否|可能|假设|如果|\b(?:if|might|could)\b/iu.test(sentence + item.reason)) return false;
    const facts = concepts(sentence + '\n' + item.reason);
    return facts.includes('load.all') && facts.includes('memory.peak');
  });
}

// A single posting list per project root suffices for the pilot's one intersection.
// Only IDs and revisions are retained. Both facts must occur in the original record.
export class RiskIndex {
  readonly ruleVersion = RULE_VERSION;
  private readonly incidents = new Map<string, number>();
  private ordered?: string[];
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
    if (this.incidents.delete(item.id)) this.ordered = undefined;
    if (item.status !== 'active' || (item.type !== 'lesson' && item.type !== 'dead_end')) return;
    if (hasIncident(item)) {
      this.incidents.set(item.id, item.revision);
      this.ordered = undefined;
    }
  }

  lookup(visible: (id: string, revision: number) => boolean, deadline: number) {
    const result: { id: string; revision: number }[] = [];
    if (performance.now() >= deadline) return [];
    this.ordered ??= [...this.incidents.keys()].sort();
    for (const id of this.ordered) {
      if (performance.now() >= deadline) return [];
      const revision = this.incidents.get(id)!;
      if (visible(id, revision)) result.push({ id, revision });
      if (result.length === 2) break;
    }
    return performance.now() < deadline ? result : [];
  }
}
