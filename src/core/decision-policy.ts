import { randomUUID } from 'node:crypto';
import type { Entry, Evidence, MemoryType } from './memory-store.js';

export interface AppliesWhen {
  dimension: string;
  value: string;
  note?: string;
}

export type DecisionResolution = 'supersede' | 'coexist';

export type ChainResult =
  | { status: 'resolved'; current: Entry; chain: Entry[] }
  | { status: 'retired'; chain: Entry[] }
  | { status: 'broken' | 'unauthorized' | 'cycle'; chain: Entry[] };

const UNKNOWN_VALUES = new Set(['unknown', 'unset', 'tbd', '未知', '待定', '不详']);

function cleanText(value: unknown, limit: number, label: string): string {
  if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) {
    throw new Error(`${label}格式无效`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > limit) {
    throw new Error(`${label}不能为空且不能超过 ${limit} 字符`);
  }
  return trimmed;
}

export function normalizeAppliesWhen(raw: unknown): AppliesWhen | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('适用条件格式无效');
  }
  const obj = raw as Record<string, unknown>;
  const dimension = cleanText(obj.dimension, 64, '适用条件维度');
  const value = cleanText(obj.value, 64, '适用条件取值');
  const note = obj.note === undefined ? undefined : cleanText(obj.note, 160, '适用条件说明');
  return note ? { dimension, value, note } : { dimension, value };
}

// Preserve the original spelling in the journal and UI. Compare canonical keys only.
function fold(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

// Preserve code boundaries. A path, a filename or a longer code is not an alias.
export function codeTokens(text: string): string[] {
  return (text.normalize('NFKC').replace(/[\p{Pd}−]/gu, '-').match(/[a-zA-Z0-9_./\\-]+/g) ?? [])
    .map(t => t.replace(/\.+$/, '')).filter(t => /^[a-z][a-z0-9_-]{1,63}$/i.test(t));
}

export function decisionCodes(entry: Entry): Set<string> {
  const codes = new Set<string>();
  if (entry.type !== 'decision') return codes;
  const text = [entry.content, ...entry.topics].join(' ').normalize('NFKC');
  for (const token of codeTokens(text)) {
    // Short project codes (F6) and multi-digit IDs (JOB-314) are common.
    // Incidental versions and encodings need explicit registration as aliases.
    if (/^(?:[A-Z]{1,2}[-_]?\d[A-Z\d_-]*|[a-z]{1,2}[-_]?\d{2,}[\w-]*|[A-Z][A-Z_-]+\d{2,}[\w-]*)$/.test(token)) {
      codes.add(fold(token));
    }
    // Treat a bare name or a name in decision position as a codename. Do not
    // turn every acronym in the body (e.g. a format or environment) into a key.
    if (/^[A-Z][A-Za-z_-]{3,}$/.test(token) &&
        (text.trim() === token || new RegExp('(?:代号|编号)\\s*' + token + '\\b|\\b' +
          token + '\\s*(?:走|改|用|选|采用|启用|接|定|切换|方案)').test(text))) codes.add(fold(token));
  }
  for (const label of [...(entry.aliases ?? []), entry.decisionKey ?? '']) {
    const code = fold(label);
    if (/^[a-z][a-z0-9_-]{1,63}$/.test(code) && !code.startsWith('dec_') &&
        (/\d/.test(code) || /^[A-Z][A-Za-z_-]{3,}$/.test(label.normalize('NFKC')))) codes.add(code);
  }
  return codes;
}

export function conditionDimension(raw: string) {
  const d = fold(raw);
  return ['env', 'environment', '环境'].includes(d) ? 'env' : d;
}

export function conditionValue(dimension: string, raw: string) {
  const value = fold(raw);
  if (['*', 'all', '通用'].includes(value)) return '*';
  if (conditionDimension(dimension) === 'env') {
    if (['生产','生产环境','prod','production'].includes(value)) return 'prod';
    if (['测试','测试环境','test','testing'].includes(value)) return 'test';
  }
  return value;
}

export function isSpecificCondition(cond?: AppliesWhen): cond is AppliesWhen {
  if (!cond) return false;
  const v = conditionValue(cond.dimension, cond.value);
  return !!v && v !== '*' && !UNKNOWN_VALUES.has(v);
}

export function conditionsOverlap(a?: AppliesWhen, b?: AppliesWhen): boolean {
  return !isSpecificCondition(a) || !isSpecificCondition(b) ||
    conditionDimension(a.dimension) !== conditionDimension(b.dimension) || sameCondition(a, b);
}

export function sameCondition(a?: AppliesWhen, b?: AppliesWhen): boolean {
  if (!a || !b) return a === b;
  return conditionDimension(a.dimension) === conditionDimension(b.dimension) &&
    conditionValue(a.dimension, a.value) === conditionValue(b.dimension, b.value);
}

export function findDecisionConflicts(
  entries: Iterable<Entry>,
  root: string,
  decisionKey: string,
  appliesWhen?: AppliesWhen,
  excludeIds?: Set<string>,
): Entry[] {
  const conflicts: Entry[] = [];
  for (const e of entries) {
    if (e.root !== root || e.status !== 'active' || e.type !== 'decision') continue;
    if (excludeIds?.has(e.id)) continue;
    if (e.decisionKey !== decisionKey) continue;
    if (conditionsOverlap(e.appliesWhen, appliesWhen)) {
      conflicts.push(e);
    }
  }
  return conflicts;
}

export function assignDecisionKey(inputKey?: string, existingKey?: string): string {
  if (existingKey && inputKey && existingKey !== inputKey) {
    throw new Error('决策主题编号不一致');
  }
  const key = existingKey ?? inputKey;
  if (key !== undefined) {
    return cleanText(key, 100, '决策主题编号');
  }
  return `dec_${randomUUID()}`;
}

function sameSource(a?: Evidence, b?: Evidence): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.sessionId === b.sessionId && a.messageId === b.messageId && a.hash === b.hash;
}

export function isDuplicateDecisionCandidate(
  existing: Entry,
  next: {
    root: string;
    type: MemoryType;
    normalizedContent: string;
    decisionKey?: string;
    explicitDecisionKey?: boolean;
    appliesWhen?: AppliesWhen;
    source?: Evidence;
  },
  normalizeContent: (s: string) => string,
): boolean {
  if (existing.root !== next.root) return false;
  if (existing.status !== 'candidate' && existing.status !== 'rejected') return false;
  if (existing.type !== next.type) return false;
  if (normalizeContent(existing.content) !== next.normalizedContent) return false;
  if (existing.status === 'rejected' && !sameSource(existing.source, next.source)) return false;
  if (existing.type === 'decision') {
    if (next.explicitDecisionKey && existing.decisionKey !== next.decisionKey) return false;
    if (!sameCondition(existing.appliesWhen, next.appliesWhen)) return false;
    if (!sameSource(existing.source, next.source)) return false;
  }
  return true;
}

/**
 * Walk a decision replacement chain from `startId` to the current authoritative decision.
 * Fails closed on broken bidirectional links, cross-root jumps, cycles, or unauthorized hops.
 */
export function resolveDecisionChain(
  entries: ReadonlyMap<string, Entry>,
  root: string,
  startId: string,
  canAccess?: (entry: Entry) => boolean,
): ChainResult {
  const first = entries.get(startId);
  if (!first || first.root !== root || first.type !== 'decision') {
    return { status: 'broken', chain: [] };
  }
  if (canAccess && !canAccess(first)) {
    return { status: 'unauthorized', chain: [] };
  }

  const chain: Entry[] = [first];
  const visited = new Set<string>([first.id]);
  let curr = first;

  while (curr.status === 'superseded') {
    if (!curr.replacedBy) {
      return { status: 'broken', chain };
    }
    if (visited.has(curr.replacedBy)) {
      return { status: 'cycle', chain };
    }
    const next = entries.get(curr.replacedBy);
    if (!next || next.root !== root || next.type !== 'decision' || next.replaces !== curr.id) {
      return { status: 'broken', chain };
    }
    if (canAccess && !canAccess(next)) {
      return { status: 'unauthorized', chain };
    }
    visited.add(next.id);
    chain.push(next);
    curr = next;
  }

  if (curr.status === 'active') {
    return { status: 'resolved', current: curr, chain };
  }
  if (curr.status === 'retired') {
    return { status: 'retired', chain };
  }
  return { status: 'broken', chain };
}
