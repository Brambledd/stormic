import type { Entry } from './memory-store.js';

export const RULE_VERSION = 1;
export type Concept = 'load.all' | 'memory.peak';

// Keep quantifiers close to a loading verb. Never pair unrelated clauses.
const bulk = /全量(?:读入|读取|加载|载入|装载|导入|拉取|预加载|解码)|(?:一次性?|一口气|一股脑|一把|全部|全都|统统|整体|同时|一起)(?:把|将)?(?:所有|全部|整批|整份|整个|整套|全都|全)?[^，。！？,;；\n]{0,20}?(?:读进|读入|读取|读完|读到|读出|读到内存|加载|载入|装入|装载|塞进内存|放进内存|拉进内存|导入内存|解码到内存)|(?:读取|读入|加载|载入|预加载|装入)(?:所有|全部|整批|整份|整个|整套)|(?:所有|整批|整份|整个|整套)[^，。！？,;；\n]{0,20}(?:读进|读入|读到|加载|载入|装入|放进内存|塞进内存)|\b(?:load|read|preload|buffer|decode|materialize|cache|fetch)(?:ing)?\s+(?:all|everything|the (?:whole|entire))\b|\b(?:load|read|buffer|decode)\b[^.,;!?\n]{0,40}\b(?:at once|in one go|in memory all at once)\b/iu;
const peak = /峰值内存|内存峰值|内存(?:占用)?(?:超限|溢出|不足|耗尽|爆了|超出|超标|爆掉|暴涨|飙升|打满|撑爆)|(?:超出|超过|突破|撑爆|挤爆|打爆|占满|耗尽)内存|爆内存|\b(?:oom(?:killer)?|out[ -]of[ -]memory|peak memory|memory (?:limit|overflow|exhaustion|spike))\b/iu;
const excluded = /避免|不要|不(?:再|用|会|能|要|准备|打算|建议|允许|需要|采用|支持|应|想|必)|并非|不是|没有|无需|勿|禁止|取消|未(?:发生|出现|导致|超|触发)|分批|逐(?:个|条|行|张)|按需|分块|流式|分页|分段|反义词|翻译|措辞|文案|\b(?:avoid|without|never|not|instead|streaming|batches|chunks|incrementally|rename|translate)\b/iu;

export function concepts(text: string): Concept[] {
  const normalized = text.normalize('NFKC');
  if (excluded.test(normalized)) return [];
  const result: Concept[] = [];
  if (bulk.test(normalized)) result.push('load.all');
  if (peak.test(normalized)) result.push('memory.peak');
  return result;
}

// A single posting list per project root suffices for the pilot's one intersection.
// Only IDs and revisions are retained. Both facts must occur in the original record.
export class RiskIndex {
  readonly ruleVersion = RULE_VERSION;
  private readonly incidents = new Map<string, number>();
  private ordered?: string[];

  update(item: Entry) {
    if (this.incidents.delete(item.id)) this.ordered = undefined;
    if (item.status !== 'active' || (item.type !== 'lesson' && item.type !== 'dead_end')) return;
    const facts = concepts(item.content + '\n' + item.reason);
    if (facts.includes('load.all') && facts.includes('memory.peak')) {
      this.incidents.set(item.id, item.revision);
      this.ordered = undefined;
    }
  }

  lookup(visible: (id: string, revision: number) => boolean, deadline: number) {
    const result: { id: string; revision: number }[] = [];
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
