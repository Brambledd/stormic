import { hasBulkSignal, hasMemorySignal, incidentEvidence } from './memory-evidence.js';
import { parseMemoryIntent } from './memory-intent.js';
import type { Entry } from './memory-store.js';

export type SkipReason = 'intent' | 'evidence' | 'ambiguous' | 'budget' | 'timeout' | 'source' | 'condition' | 'no_match';

// Used by the simulation only. The store performs visibility and condition checks first.
export function riskPolicy(query: string, reasons: Set<SkipReason>) {
  const text = query.slice(0, 2000).normalize('NFKC');
  const { intent, history, historyParts } = parseMemoryIntent(text);
  // An unqualified lookup ("找出上次的事故") can refer to the previous clause.
  // A named lookup must not authorize unrelated incidents from that clause.
  const historyTerms = historyParts.flatMap(part => {
    const subject = part.toLowerCase().replace(/找出|查找|查一下|看一下|调出|回顾|复盘|一下|上次|当时|之前|以前|(?:全量|一次性|全部)(?:读取|读入|加载|载入)|导致|造成|引起|触发|记录|故障|事故|教训|历史|原文|[请帮我查找看的]|look up|find|history|incident/gu, ' ');
    return [...subject.matchAll(/\p{Script=Han}{2,}|[a-z0-9_.-]{2,}/gu)].map(m => m[0]);
  });
  const otherFault = !hasMemorySignal(text) && /(?:磁盘|硬盘|临时盘|存储空间).{0,6}(?:写满|用完|不足|超限)|(?:打印|网络|连接|授权|请求).{0,5}(?:超时|失败|无响应)|死锁|锁竞争/u.test(text);
  const evaluate = intent === 'evaluate' && !otherFault;
  const riskQuery = evaluate || hasBulkSignal(text) || hasMemorySignal(text);
  const normalized = text.toLowerCase();
  const explicit = (label: string) => {
    const name = label.normalize('NFKC').toLowerCase();
    if (!name) return false;
    for (let pos = normalized.indexOf(name); pos !== -1; pos = normalized.indexOf(name, pos + 1)) {
      const boundary = /[a-z0-9_.\\/-]/i;
      if (!boundary.test(normalized[pos - 1] ?? '') && !boundary.test(normalized[pos + name.length] ?? '')) return true;
    }
    return false;
  };

  // Priority 2 is an explicit or authoritative match, 1 is the usual
  // other-domain route and 0 competes for a shared risk slot.
  function priority(entry: Entry) {
    if (entry.type !== 'lesson' && entry.type !== 'dead_end') return 2;
    if (entry.files.some(explicit) || entry.aliases?.some(explicit)) return 2;
    if (history) {
      const haystack = [entry.content, entry.reason, ...entry.topics].join(' ').toLowerCase();
      if (!historyTerms.length || historyTerms.some(term => haystack.includes(term))) return 2;
      if (!evaluate && riskQuery) { reasons.add('intent'); return -1; }
    }
    const evidence = incidentEvidence(entry.content, entry.reason);
    if (evidence === 'supported') {
      if (evaluate) return 0;
      reasons.add('intent');
      return -1;
    }
    // When assessing the load itself, a shared object (even a topic label)
    // is weak evidence. Preserve unrelated lookups outside this operation.
    if (otherFault || !riskQuery || (!evaluate && evidence === 'unrelated')) return 1;
    reasons.add('evidence');
    return -1;
  }
  return { evaluate, priority };
}
