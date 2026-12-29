import type { Entry } from './memory-store.js';
import { incidentEvidence, hasMemorySignal } from './memory-evidence.js';
import { asksAboutBulkLoad } from './memory-intent.js';

export { asksAboutBulkLoad };
export const RULE_VERSION = 4;
export type Concept = 'load.all' | 'memory.peak';

export function concepts(text: string): Concept[] {
  const result: Concept[] = [];
  if (asksAboutBulkLoad(text)) result.push('load.all');
  if (hasMemorySignal(text.normalize('NFKC'))) result.push('memory.peak');
  return result;
}

// Domain taskConcepts augment literal overlap; neither candidate ID nor insertion order is evidence.
const taskConcepts = [
  ['image', /影像|航拍|无人机|航空照片|遥感|正射|卫星图/],
  ['video', /视频|电影|影片|镜头|画面|帧序列/],
  ['cloud', /点云|三维点|空间点集/],
  ['road', /道路|公路|路网/],
  ['order', /订单|交易单|交易记录/],
  ['join', /拼接|拼成|合成.{0,3}图|拼图|拼合/],
  ['dedup', /去重|除重|剔重|重复|相同帧/],
  ['align', /配准|对齐|坐标匹配/],
  ['clean', /降噪|去噪|消除噪声/],
  ['deskew', /纠偏|校正|摆正/],
  ['reconcile', /核销|对账|冲销/],
] as const;
const activities = new Set(['@join', '@dedup', '@align', '@clean', '@deskew', '@reconcile']);

// Overlap in task-specific terms matters more than boilerplate common to every incident.
function features(text: string) {
  const words = new Set<string>();
  const topic = text.normalize('NFKC').toLowerCase()
    .replace(/全量|加载|一次性|读入|内存|超限|溢出|所有|全部|峰值|造成|导致/gu, ' ');
  for (const token of topic.match(/[\p{Script=Han}]+|[a-z0-9_]{3,}/gu) ?? []) {
    if (/^[a-z0-9_]/u.test(token)) words.add(token);
    else for (let i = 1; i < token.length; i++) words.add(token.slice(i-1,i+1));
  }
  for (const [name, pattern] of taskConcepts) if (pattern.test(topic)) words.add('@' + name);
  return words;
}

// Only active revisions in the load.all and memory.peak intersection qualify.
export class RiskIndex {
  readonly ruleVersion = RULE_VERSION;
  private readonly incidents = new Map<string, { revision: number; features: Set<string>; signature: string; quantities: string }>();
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
    if (incidentEvidence(item.content, item.reason) === 'supported') {
      const terms = features([item.content, item.reason, ...item.topics].join(' '));
      this.incidents.set(item.id, {
        revision: item.revision, features: terms,
        quantities: (item.content.match(/\d+(?:\.\d+)?\s*(?:[kmgt]i?b|条|个|行|份|张|字节)/giu) ?? []).join('|'),
        signature: [...terms].filter(t => !/^\d+$/.test(t)).sort().join('|'),
      });
    }
  }

  lookup(query: string, visible: (id: string, revision: number) => boolean, deadline: number,
      strict?: { remaining: number; size(id: string): number; skip(reason: 'budget' | 'ambiguous'): void }) {
    const result: { id: string; revision: number }[] = [];
    if (performance.now() >= deadline) return [];
    const terms = features(query.slice(0, 2000));
    const ranked = [];
    for (const [id, entry] of this.incidents) {
      if (performance.now() >= deadline) return [];
      let score = 0;
      const base = terms.size + 1;
      for (const term of terms) {
        if (!entry.features.has(term)) continue;
        // Each tier outweighs every possible match in the tier below.
        if (strict) score += activities.has(term) ? base * base : term.startsWith('@') ? base : 1;
        else score += term.startsWith('@') ? 4 : 1;
      }
      ranked.push({ id, revision: entry.revision, score, signature: strict ? entry.signature + '|' + entry.quantities : entry.signature });
    }
    ranked.sort((a,b) => b.score - a.score || a.signature.localeCompare(b.signature) || a.id.localeCompare(b.id));
    // The simulation must also abstain when only the last slot is ambiguous.
    // Preserve the original raw top-two metric below for historical comparisons.
    if (strict) {
      let checked = 0, remaining = strict.remaining;
      for (let i = 0; i < ranked.length && result.length < 2 && checked < 8;) {
        const score = ranked[i]!.score;
        const group = new Map<string, { id: string; revision: number }>();
        let cost = 0;
        // Every tied item sees the same budget. Decide on the whole group so
        // label ordering cannot decide the last available slot.
        while (i < ranked.length && ranked[i]!.score === score) {
          if (performance.now() >= deadline) return [];
          const item = ranked[i++]!;
          if (group.has(item.signature) || !visible(item.id, item.revision)) continue;
          if (++checked > 8) { strict.skip('ambiguous'); return result; }
          const size = strict.size(item.id);
          if (size > remaining) { strict.skip('budget'); continue; }
          cost += size;
          group.set(item.signature, { id:item.id, revision:item.revision });
          if (result.length + group.size > 2 || cost > remaining) {
            strict.skip('ambiguous');
            return result;
          }
        }
        result.push(...group.values());
        remaining -= cost;
      }
      return performance.now() < deadline ? result : [];
    }
    // No defensible top two when three distinct visible tasks tie for first.
    const tied = new Set<string>();
    let best: number | undefined;
    for (const { id, revision, score, signature } of ranked) {
      if (performance.now() >= deadline) return [];
      if (result.length === 2 && score !== best) break;
      if (result.length === 2 && tied.has(signature)) continue;
      if (!visible(id, revision)) continue;
      best ??= score;
      if (score === best) tied.add(signature);
      if (tied.size > 2) return [];
      if (result.length < 2) result.push({ id, revision });
    }
    return performance.now() < deadline ? result : [];
  }
}
