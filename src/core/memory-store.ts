import { riskPolicy, type SkipReason } from './memory-relevance.js';
import { decisionCandidate } from './decision-candidate.js';
import { RiskIndex, RULE_VERSION } from './memory-association.js';
import { buildAssociationQuery } from './memory-query.js';
import { dataDirName } from './brand.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Message } from './types.js';
import {
  type AppliesWhen,
  type DecisionResolution,
  assignDecisionKey,
  codeTokens,
  decisionCodes,
  conditionDimension,
  conditionValue,
  conditionsOverlap,
  findDecisionConflicts,
  isDuplicateDecisionCandidate,
  isSpecificCondition,
  normalizeAppliesWhen,
  resolveDecisionChain,
  sameCondition,
} from './decision-policy.js';

export type MemoryType = 'decision' | 'lesson' | 'constraint' | 'dead_end';
export interface DeadEndRef {
  sessionId?: string;
  goalId?: string;
  expId?: string;
  branchSessionId?: string;
}
interface DeadEndFields {
  invalidationCondition?: string;
  deadEndRef?: DeadEndRef;
}
export interface Evidence {
  sessionId: string;
  messageId: string;
  seq: number;
  hash: string;
  offset?: number;
  length?: number;
}
export interface Entry extends DeadEndFields {
  id: string;
  root: string;
  revision: number;
  type: MemoryType;
  content: string;
  reason: string;
  topics: string[];
  files: string[];
  decisionKey?: string;
  appliesWhen?: AppliesWhen;
  aliases?: string[];
  source?: Evidence;
  status: 'active' | 'candidate' | 'rejected' | 'retired' | 'superseded';
  pinned: boolean;
  replaces?: string;
  replacedBy?: string;
  updatedAt: number;
}
export interface MemoryInput extends DeadEndFields {
  action: 'create' | 'propose' | 'confirm' | 'reject' | 'edit' | 'retire' | 'replace' | 'resolveDecision';
  requestId: string;
  id?: string;
  revision?: number;
  targetId?: string;
  targetRevision?: number;
  resolution?: DecisionResolution;
  targetAppliesWhen?: AppliesWhen;
  decisionKey?: string;
  appliesWhen?: AppliesWhen;
  aliases?: string[];
  content?: string;
  reason?: string;
  topics?: string[];
  files?: string[];
  type?: MemoryType;
  pinned?: boolean;
}
export class MemoryError extends Error {}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function evidence(sessionId: string, message: Message): Evidence {
  return { sessionId, messageId: message.id, seq: message.seq,
    hash: digest([message.id, message.senderId, message.content, message.meta?.quote]) };
}

// Confirm once against the source journal. Later reads touch only that line.
export function readEvidence(cwd: string, source: Evidence, locate = false): Message | undefined {
  if (!/^[\w-][\w.-]*$/.test(source.sessionId) || source.sessionId.includes('..')) return;
  const path = join(cwd, dataDirName(cwd), 'sessions', source.sessionId + '.jsonl');
  try {
    const parse = (line: Buffer) => {
      const row = JSON.parse(line.toString());
      if (row.type === 'message' && row.message?.id === source.messageId &&
          evidence(source.sessionId, row.message).hash === source.hash) return row.message as Message;
    };
    if (source.offset !== undefined && source.length && source.length <= 8_388_608) {
      const fd = openSync(path, 'r');
      try {
        const line = Buffer.alloc(source.length);
        if (readSync(fd, line, 0, line.length, source.offset) === line.length) return parse(line);
      } finally { closeSync(fd); }
    } else if (locate) {
      const log = readFileSync(path);
      for (let pos = 0; pos < log.length;) {
        const end = log.indexOf(10, pos);
        if (end < 0) break;
        const line = log.subarray(pos, end);
        if (line.includes(source.messageId) && line.length <= 8_388_608) {
          const message = parse(line);
          if (message) {
            source.offset = pos;
            source.length = line.length;
            return message;
          }
        }
        pos = end + 1;
      }
    }
  } catch { /* Deleted, unreadable or changed sources cannot authorize recall. */ }
}

function clean(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) {
    throw new MemoryError('记忆字段格式或长度不正确');
  }
  if (/-----BEGIN .*PRIVATE KEY|(?:api[_-]?key|password|secret|token|密码|密钥)\s*[:=：]\s*\S+|(?:sk-|ghp_|github_pat_|Bearer\s+)[\w.-]{12,}/i.test(value)) {
    throw new MemoryError('疑似包含密钥或凭据，请脱敏后再保存');
  }
  return value.trim();
}

function cleanRef(value: unknown): DeadEndRef | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MemoryError('死胡同来源无效');
  const ref: DeadEndRef = {};
  for (const field of ['sessionId','goalId','expId','branchSessionId'] as const) {
    const id = (value as Record<string, unknown>)[field];
    if (id === undefined) continue;
    const normalized = clean(id, 160);
    if (!normalized || /[\/]/.test(normalized)) throw new MemoryError('死胡同来源编号无效');
    ref[field] = normalized;
  }
  return ref;
}

function tags(values: unknown) {
  if (!Array.isArray(values) || values.length > 12) throw new MemoryError('标签或文件最多 12 项');
  return [...new Set(values.map(v => clean(v, 240)).filter(Boolean))];
}

type Event = { request: string; signature: string; entries: Entry[] };
const cache = new Map<string, { stamp: string; state: MemoryState }>();

function stamp(path: string) {
  const s = statSync(path, { throwIfNoEntry: false });
  return s ? [s.ino, s.size, s.mtimeMs, s.ctimeMs].join('/') : '';
}

export function withMemoryLock<T>(file: string, run: () => T): T {
  mkdirSync(dirname(file), { recursive: true });
  const path = file + '.lock';
  let fd: number;
  try { fd = openSync(path, 'wx', 0o600); }
  catch { throw new MemoryError('记忆文件被占用或不可写，请检查权限和锁文件 ' + path); }
  try {
    writeFileSync(fd, String(process.pid));
    return run();
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}

function key(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function terms(text: string) {
  const values = new Set<string>();
  for (const token of key(text).match(/[\p{Script=Han}]+|[a-z0-9_./-]{2,}/gu) ?? []) {
    values.add(token);
    if (/^\p{Script=Han}/u.test(token)) {
      for (let i = 1; i < token.length; i++) values.add(token.slice(i - 1, i + 1));
    } else {
      // Shared path prefixes and extensions alone are not evidence of relevance.
      const filename = token.split('/').at(-1)!;
      if (filename.length > 1) values.add(filename);
      const stem = filename.replace(/\.[a-z0-9]+$/, '');
      if (stem.length > 1) values.add(stem);
    }
  }
  return values;
}

// Resolve explicit dimension=value pairs and common environment descriptions.
// Never infer the environment from an arbitrary occurrence of "test" in a filename.
function appliesTo(condition: AppliesWhen | undefined, query: string): boolean {
  if (!condition) return true;
  const dimension = conditionDimension(condition.dimension);
  const environment = dimension === 'env';
  const normalize = (value: string) => conditionValue(dimension, value);
  const expected = normalize(condition.value);
  if (expected === '*') return true;
  if (!isSpecificCondition(condition) || !dimension) return false;
  const text = key(query.slice(0, 2000));
  const values = new Set<string>();
  const name = environment ? '(?:env(?:ironment)?|环境)' : dimension.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const assignment = new RegExp('(?:^|[^a-z0-9_])' + name + '\\s*[:=]\\s*([^\\s,;。!?、]+)', 'gu');
  for (const match of text.matchAll(assignment)) values.add(normalize(match[1]!));
  if (environment) {
    if (/(?:非|不是|排除|除了?|不要|不在|别|禁止|不适用|不使用|勿|\bnot\b|\bexcept\b|\bexclude\b)\s*(?:在|用于?|使用|采用)?\s*(?:(?:生产|测试)环境|(?:环境|env(?:ironment)?)\s*[:=]|(?:prod(?:uction)?|test(?:ing)?) environment)|(?:生产|测试)环境(?:以外|除外)/u.test(text)) return false;
    for (const match of text.matchAll(/(生产|测试|未知|预发|开发|灰度)环境|\b(production|prod|test|testing|staging|dev) environment\b/gu)) {
      values.add(normalize(match[1] ?? match[2]!));
    }
  }
  return values.size === 1 && values.has(expected);
}

export interface Hit { entry: Entry; match: string; aliasId?: string; associated?: boolean; byCode?: boolean }
interface SimulationFilter { priority(entry: Entry): number; deadline: number }
export class MemoryState {
  readonly entries = new Map<string, Entry>();
  readonly requests = new Map<string, string>();
  readonly generations = new Map<string, string>();
  private readonly index = new Map<string, Set<string>>();
  private readonly pinned = new Set<string>();
  private readonly labels = new Map<string, string[]>();
  private readonly supersededIndex = new Map<string, Set<string>>();
  private readonly supersededLabels = new Map<string, string[]>();
  private readonly codes = new Map<string, Set<string>>();
  validBytes = 0;
  private readonly activeDecisions = new Map<string, Set<Entry>>();
  private readonly risks = new Map<string, RiskIndex>();
  private readonly cwd?: string;

  constructor(cwd?: string) { this.cwd = cwd; }

  associations(root: string, query: string, canRead: (sessionId: string) => boolean,
      direct?: ReadonlySet<string>, simulation?: { deadline: number; remaining: number; stats: RecallStats; reasons: Set<SkipReason> }) {
    const deadline = simulation?.deadline ?? performance.now() + 50;
    if (!simulation) {
      const { explicit, inferred } = buildAssociationQuery(query);
      if (!explicit.includes('load.all') ||
          !(explicit.includes('memory.peak') || inferred.includes('memory.peak'))) return [];
    }
    let index = this.risks.get(root);
    if (index?.ruleVersion !== RULE_VERSION) {
      // Backfill once from the replayed state. Off mode does no concept extraction.
      index = new RiskIndex(this.entries.values());
      this.risks.set(root, index);
    }
    if (!index.backfill(root, deadline)) return [];
    return index.lookup(query, (id, revision) => {
      if (direct?.has(id)) return false;
      const item = this.entries.get(id);
      if (!item || item.root !== root || item.status !== 'active' || item.revision !== revision) return false;
      if (item.source && (!this.cwd || !canRead(item.source.sessionId) || !readEvidence(this.cwd, item.source))) {
        simulation?.reasons.add('source');
        return false;
      }
      if (!appliesTo(item.appliesWhen, query)) {
        simulation?.reasons.add('condition');
        return false;
      }
      return true;
    }, deadline, simulation && {
      remaining: simulation.remaining,
      size: id => {
        const entry = this.entries.get(id)!;
        return memoryLine(entry.type, entry.content, entry).length + 1;
      },
      skip: reason => {
        if (reason === 'budget') simulation.stats.oversized++;
        simulation.reasons.add(reason);
      },
    });
  }

  // Check the whole topic, including siblings outside the search results.
  hasConflict(entry: Entry): boolean {
    if (entry.status !== 'active' || entry.type !== 'decision' || !entry.decisionKey) return false;
    const group = this.activeDecisions.get(entry.decisionKey);
    if (!group || group.size < 2) return false;
    for (const other of group) {
      if (other.root === entry.root && other.id !== entry.id && conditionsOverlap(entry.appliesWhen, other.appliesWhen)) return true;
    }
    return false;
  }

  apply(event: Event) {
    if (!event.signature || !event.request || this.requests.has(event.request) ||
        !Array.isArray(event.entries) || ![1, 2].includes(event.entries.length)) {
      throw new MemoryError('记忆日志事件异常，已停止使用');
    }
    for (const next of event.entries) {
      const old = this.entries.get(next.id);
      if (next.revision !== (old?.revision ?? 0) + 1 || (old && old.root !== next.root) ||
          !['candidate','active','retired','rejected','superseded'].includes(next.status) ||
          !['decision','lesson','constraint','dead_end'].includes(next.type) ||
          typeof next.content !== 'string' || !next.content || next.content.length > 1200 ||
          !Array.isArray(next.files) || !Array.isArray(next.topics) ||
          (next.pinned && (next.type !== 'constraint' || next.status !== 'active')) ||
          !next.root || !next.id) throw new MemoryError('记忆日志版本异常，已停止使用');
      if (old?.status === 'active') {
        if (old.decisionKey) this.activeDecisions.get(old.decisionKey)?.delete(old);
        this.generations.set(old.root, event.signature);
        this.keys(old).forEach(t => this.index.get(t)?.delete(old.id));
        this.pinned.delete(old.id);
        this.labels.delete(old.id);
      }
      if (old?.type === 'decision' && old.status === 'superseded') {
        this.keys(old).forEach(t => this.supersededIndex.get(t)?.delete(old.id));
        this.supersededLabels.delete(old.id);
      }
      if (old) {
        for (const code of decisionCodes(old)) {
          const ids = this.codes.get(code);
          ids?.delete(old.id);
          if (!ids?.size) this.codes.delete(code);
        }
      }
      this.entries.set(next.id, next);
      this.risks.get(next.root)?.update(next);
      if (next.status === 'active' || next.status === 'superseded') {
        for (const code of decisionCodes(next)) {
          if (!this.codes.has(code)) this.codes.set(code, new Set());
          this.codes.get(code)!.add(next.id);
        }
      }
      if (next.status === 'active') {
        if (next.type === 'decision' && next.decisionKey) {
          const group = this.activeDecisions.get(next.decisionKey) ?? new Set<Entry>();
          group.add(next);
          this.activeDecisions.set(next.decisionKey, group);
        }
        if (next.pinned) this.pinned.add(next.id);
        this.labels.set(next.id, [...next.files, ...next.topics, ...(next.aliases ?? [])].map(key));
        for (const t of this.keys(next)) {
          if (!this.index.has(t)) this.index.set(t, new Set());
          this.index.get(t)!.add(next.id);
        }
      } else if (next.type === 'decision' && next.status === 'superseded') {
        this.supersededLabels.set(next.id, [...next.files, ...next.topics, ...(next.aliases ?? [])].map(key));
        for (const t of this.keys(next)) {
          if (!this.supersededIndex.has(t)) this.supersededIndex.set(t, new Set());
          this.supersededIndex.get(t)!.add(next.id);
        }
      }
    }
    this.requests.set(event.request, event.signature);
  }

  private keys(e: Entry) {
    return terms([e.content, e.reason, e.invalidationCondition, ...e.topics, ...e.files, ...(e.aliases ?? [])].join(' '));
  }

  list(root: string) {
    return [...this.entries.values()].filter(e => e.root === root).reverse();
  }

  // Resolve active and superseded IDs together before either list is truncated.
  // An empty map means the explicit code failed closed. Null permits ordinary search.
  resolveCodes(root: string, query: string, visible: (entry: Entry) => boolean,
      stats?: Pick<RecallStats, 'conditionSkipped'>, deadline?: number) {
    const bounded = query.slice(0, 2001).normalize('NFKC').replace(/[\p{Pd}−]/gu, '-');
    const truncated = /[a-z0-9_./\\-]/i.test(bounded[2000] ?? '');
    const text = key(bounded.slice(0, 2000)).replace(/(?:env(?:ironment)?|环境)\s*[:=]\s*[a-z0-9_-]+/g, ' ');
    const complete = truncated ? text.replace(/[a-z0-9_./\\-]+$/, '') : text;
    const resolved = new Map<string, Hit>();
    // An unknown or embedded ID must not fall through to the same topic on a
    // replacement whose body no longer contains the original code.
    const numbered = /(?:^|[^a-z0-9_])[a-z]{1,3}[-_]?\d{2,}/.test(text);
    // Path and filename tokenization also emits stems. Do not let those
    // partial names bypass the whole-token check below.
    let explicit = numbered || (text.match(/[a-z0-9_-]+/g) ?? []).some(fragment =>
      [...(this.codes.get(fragment) ?? [])].some(id => this.entries.get(id)?.root === root));
    for (const token of new Set(codeTokens(complete))) {
      if (deadline !== undefined && performance.now() >= deadline) return new Map<string, Hit>();
      if (numbered && !/\d{2,}/.test(token)) continue;
      const reference = /编号|代号|项目|决定|选型|现在|怎么接|走哪|路线|替代|方案/u.test(query);
      if (!reference && !/\d/.test(token) && (token.length < 3 || /什么意思|含义|全称|缩写|解释|定义|是什么/.test(query))) continue;
      const endpoints = new Map<string, Hit>();
      const registered = new Set(this.codes.get(token));
      if (reference && /^[a-z]{4,}$/.test(token)) {
        for (const index of [this.index, this.supersededIndex]) {
          for (const id of index.get(token) ?? []) {
            if (deadline !== undefined && performance.now() >= deadline) return new Map<string, Hit>();
            const item = this.entries.get(id)!;
            if (item.type === 'decision' && codeTokens(item.content).includes(token.toUpperCase())) registered.add(id);
          }
        }
      }
      // An edited incident can lose all of its original keywords. Only a
      // standalone leading ID is an identifier. Incidental mentions, paths
      // and numbers owned by a decision must not provide a second route.
      if (/^[a-z]{1,3}[-_]?\d{2,}$/.test(token) &&
          ![...registered].some(id => this.entries.get(id)?.root === root)) {
        let incident: Entry | undefined;
        for (const id of this.index.get(token) ?? []) {
          if (deadline !== undefined && performance.now() >= deadline) return new Map<string, Hit>();
          const item = this.entries.get(id)!;
          if (item.root !== root || (item.type !== 'lesson' && item.type !== 'dead_end') ||
              !key(item.content).startsWith(token + ' ')) continue;
          if (incident) { incident = undefined; break; }
          incident = item;
        }
        if (incident && visible(incident)) {
          if (appliesTo(incident.appliesWhen, query)) {
            resolved.set(incident.id, { entry: incident, match: '编号匹配', byCode: true });
          } else if (stats) stats.conditionSkipped = true;
        }
      }
      for (const id of registered) {
        if (deadline !== undefined && performance.now() >= deadline) return new Map<string, Hit>();
        const entry = this.entries.get(id)!;
        if (entry.root !== root) continue;
        explicit = true;
        const chain = resolveDecisionChain(this.entries, root, id, visible);
        if (chain.status !== 'resolved' || this.hasConflict(chain.current)) continue;
        if (!appliesTo(chain.current.appliesWhen, query)) {
          if (stats) stats.conditionSkipped = true;
          continue;
        }
        const current = chain.current;
        endpoints.set(current.id, { entry: current, match: '编号匹配', byCode: true, aliasId: id === current.id ? undefined : id });
      }
      if (endpoints.size === 1) {
        for (const [id, hit] of endpoints) resolved.set(id, hit);
      }
    }
    return explicit ? resolved : null;
  }

  search(root: string, query: string, limit = 5,
      visible: (entry: Entry) => boolean = () => true, stats?: RecallStats,
      codes = this.resolveCodes(root, query, visible, stats), filter?: SimulationFilter): Hit[] {
    const matches = new Map<string, number>();
    const words = terms(query.slice(0, 2000));
    const normalized = key(query.slice(0, 2000));
    const threshold = words.size > 2 ? 2 : 1;
    for (const word of words) {
      const ids = this.index.get(word);
      if (!ids) continue;
      for (const id of ids) {
        if (filter && performance.now() >= filter.deadline) return [];
        const e = this.entries.get(id)!;
        if (e.root === root && !e.pinned) matches.set(id, (matches.get(id) ?? 0) + 1);
      }
    }
    const ranked: (Hit & { score: number; priority: number })[] = [];
    for (const [id, count] of matches) {
      if (filter && performance.now() >= filter.deadline) return [];
      const entry = this.entries.get(id)!;
      if (codes && (entry.type === 'decision' || codes.has(id))) continue;
      const exact = this.labels.get(id)?.find(t => normalized.includes(t));
      if (!exact && count < threshold) continue;
      if (!visible(entry) || this.hasConflict(entry)) continue;
      if (!appliesTo(entry.appliesWhen, query)) {
        if (stats) stats.conditionSkipped = true;
        continue;
      }
      const priority = filter?.priority(entry) ?? 0;
      if (priority < 0) continue;
      const score = count + (exact ? 1000 : 0);
      let i = 0;
      while (i < ranked.length) {
        const other = ranked[i]!;
        if (other.priority < priority || (other.priority === priority &&
            (other.score < score || (other.score === score && other.entry.updatedAt < entry.updatedAt)))) break;
        i++;
      }
      if (i >= limit) continue;
      ranked.splice(i, 0, { entry, priority, score, match: exact || '关键词匹配' });
      if (ranked.length > limit) ranked.pop();
    }
    const pins = [...this.pinned].map(id => this.entries.get(id)!).filter(e => e.root === root && visible(e));
    const direct = codes ? [...codes.values()].filter(hit => !hit.aliasId) : [];
    return [...pins.map(entry => ({ entry, match: '常驻' })), ...[...direct, ...ranked].slice(0, limit)];
  }

  /**
   * Match superseded decisions (e.g. old aliases or retired phrasing) and resolve each
   * through its replacement chain to the current active decision, failing closed on
   * broken, cyclic, cross-root, retired, or unauthorized hops.
   */
  resolveSupersededDecisions(
    root: string,
    query: string,
    limit = 5,
    canAccess?: (entry: Entry) => boolean,
    stats?: { unavailable: number; conditionSkipped?: boolean },
    codes = this.resolveCodes(root, query, entry => {
      if (!canAccess || canAccess(entry)) return true;
      if (stats) stats.unavailable++;
      return false;
    }, stats),
    deadline?: number,
  ): Hit[] {
    if (codes) return [...codes.values()].filter(hit => hit.aliasId).slice(0, limit);
    const words = terms(query.slice(0, 2000));
    if (words.size === 0) return [];
    const normalized = key(query.slice(0, 2000));
    const threshold = words.size > 2 ? 2 : 1;
    const matches = new Map<string, number>();
    for (const word of words) {
      const ids = this.supersededIndex.get(word);
      if (!ids) continue;
      for (const id of ids) {
        if (deadline !== undefined && performance.now() >= deadline) return [];
        const e = this.entries.get(id)!;
        if (e.root === root) matches.set(id, (matches.get(id) ?? 0) + 1);
      }
    }
    const resolved: (Hit & { score: number })[] = [];
    const seenCurrent = new Set<string>();
    for (const [id, count] of matches) {
      if (deadline !== undefined && performance.now() >= deadline) return [];
      const exact = this.supersededLabels.get(id)?.find(t => normalized.includes(t));
      // An explicit condition can add multiple terms to a one-token old decision.
      if (!exact && count < threshold && !words.has(key(this.entries.get(id)!.content))) continue;
      const chain = resolveDecisionChain(this.entries, root, id, canAccess);
      if (chain.status === 'unauthorized') {
        if (stats) stats.unavailable++;
        continue;
      }
      if (chain.status !== 'resolved') continue;
      const current = chain.current;
      if (this.hasConflict(current)) continue;
      if (!appliesTo(current.appliesWhen, query)) {
        if (stats) stats.conditionSkipped = true;
        continue;
      }
      if (seenCurrent.has(current.id)) continue;
      seenCurrent.add(current.id);
      const score = count + (exact ? 1000 : 0);
      let i = 0;
      while (i < resolved.length && (resolved[i]!.score > score ||
        (resolved[i]!.score === score && resolved[i]!.entry.updatedAt >= current.updatedAt))) i++;
      if (i >= limit) continue;
      resolved.splice(i, 0, { entry: current, score, match: '主题或文件匹配', aliasId: id });
      if (resolved.length > limit) resolved.pop();
    }
    return resolved.map(({ entry, match, aliasId }) => ({ entry, match, aliasId }));
  }
}

export function memoryLog(cwd: string) {
  return join(cwd, dataDirName(cwd), 'memory', 'events.jsonl');
}

export function readMemories(cwd: string): MemoryState {
  const file = memoryLog(cwd);
  const version = stamp(file);
  const cached = cache.get(file);
  if (cached?.stamp === version) return cached.state;
  const state = new MemoryState(cwd);
  if (version) {
    const log = readFileSync(file);
    // A single line commits the entire transition, including both sides of a replacement.
    state.validBytes = log.lastIndexOf(10) + 1;
    for (const line of log.subarray(0, state.validBytes).toString().split('\n')) {
      if (line) state.apply(JSON.parse(line));
    }
  }
  cache.set(file, { stamp: version, state });
  return state;
}

export function changeMemory(cwd: string, root: string, input: MemoryInput, source?: Evidence) {
  const file = memoryLog(cwd);
  const { action, requestId } = input;
  if (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId)) throw new MemoryError('请求编号无效');
  return withMemoryLock(file, () => {
    const state = readMemories(cwd);
    const request = digest([root, requestId]);
    const signature = digest([root, input, source]);
    const retry = state.requests.get(request);
    if (retry === signature) return false;
    if (retry) throw new MemoryError('同一请求不能变更内容');
    const old = input.id ? state.entries.get(input.id) : undefined;
    const create = action === 'create' || action === 'propose';
    if (!create && action !== 'resolveDecision' && (!old || old.root !== root || old.revision !== input.revision ||
      !(old.status === 'candidate' ? ['confirm','reject'] : old.status === 'active' ? ['edit','replace','retire'] : []).includes(action))) {
      throw new MemoryError('记忆状态已变化，请刷新后重试');
    }
    if (create && input.id) throw new MemoryError('新记忆不能指定编号');
    const updatedAt = Date.now();
    const entries: Entry[] = [];
    if (action === 'resolveDecision') {
      if (!old || old.root !== root || old.type !== 'decision' || old.status !== 'candidate' || old.revision !== input.revision) {
        throw new MemoryError('候选决定状态已变化，请刷新后重试');
      }
      const target = input.targetId ? state.entries.get(input.targetId) : undefined;
      if (!target || target.root !== root || target.type !== 'decision' || target.status !== 'active' || target.revision !== input.targetRevision) {
        throw new MemoryError('目标决定状态已变化，请刷新后重试');
      }
      if (input.resolution !== 'supersede' && input.resolution !== 'coexist') {
        throw new MemoryError('决策冲突处理方式无效');
      }
      let decisionKey: string;
      let nextAppliesWhen: AppliesWhen | undefined;
      let narrowedTargetWhen: AppliesWhen | undefined;
      try {
        decisionKey = assignDecisionKey(input.decisionKey ?? old.decisionKey, target.decisionKey);
        nextAppliesWhen = normalizeAppliesWhen(input.appliesWhen !== undefined ? input.appliesWhen : (input.resolution === 'supersede' ? (old.appliesWhen ?? target.appliesWhen) : old.appliesWhen));
        narrowedTargetWhen = input.resolution === 'coexist'
          ? normalizeAppliesWhen(input.targetAppliesWhen !== undefined ? input.targetAppliesWhen : target.appliesWhen)
          : undefined;
      } catch (err) {
        throw new MemoryError(err instanceof Error ? err.message : '决策条件无效');
      }
      const content = clean(input.content ?? old.content, 1200);
      if (!content) throw new MemoryError('记忆类型或正文无效');
      const reason = clean(input.reason ?? old.reason ?? '', 500);
      const aliases = tags(input.aliases ?? old.aliases ?? []);
      let candidateSource = source ?? old.source;
      if (candidateSource) {
        candidateSource = { ...candidateSource };
        if (!readEvidence(cwd, candidateSource, true)) {
          throw new MemoryError('来源已失效，请核对原文后重新创建');
        }
      }
      const exclude = new Set([target.id, old.id]);
      if (input.resolution === 'supersede') {
        if (findDecisionConflicts(state.entries.values(), root, decisionKey, nextAppliesWhen, exclude).length > 0) {
          throw new MemoryError('存在多项活跃冲突，请逐项处理');
        }
        entries.push({
          ...target, revision: target.revision + 1, pinned: false, status: 'superseded',
          replacedBy: old.id, decisionKey, updatedAt,
        });
        entries.push({
          ...old, revision: old.revision + 1, status: 'active', replaces: target.id,
          decisionKey, ...(nextAppliesWhen ? { appliesWhen: nextAppliesWhen } : {}),
          ...(aliases.length ? { aliases } : {}),
          content, reason, ...(candidateSource ? { source: { ...candidateSource } } : {}), updatedAt,
        });
      } else {
        if (!isSpecificCondition(nextAppliesWhen) || !isSpecificCondition(narrowedTargetWhen)) {
          throw new MemoryError('按条件共存时，双方必须填写明确的适用条件');
        }
        if (conditionsOverlap(nextAppliesWhen, narrowedTargetWhen)) {
          throw new MemoryError('共存条件必须互斥，不能重叠');
        }
        if (findDecisionConflicts(state.entries.values(), root, decisionKey, nextAppliesWhen, exclude).length > 0 ||
            findDecisionConflicts(state.entries.values(), root, decisionKey, narrowedTargetWhen, exclude).length > 0) {
          throw new MemoryError('存在多项活跃冲突，请逐项处理');
        }
        entries.push({
          ...target, revision: target.revision + 1, decisionKey, appliesWhen: narrowedTargetWhen, updatedAt,
        });
        entries.push({
          ...old, revision: old.revision + 1, status: 'active', decisionKey, appliesWhen: nextAppliesWhen,
          ...(aliases.length ? { aliases } : {}),
          content, reason, ...(candidateSource ? { source: { ...candidateSource } } : {}), updatedAt,
        });
      }
    } else if (action === 'reject' || action === 'retire') {
      entries.push({ ...old!, status: action === 'reject' ? 'rejected' : 'retired', pinned: false,
        revision: old!.revision + 1, updatedAt });
    } else {
      const replace = action === 'replace';
      const base = replace ? undefined : old;
      const type = input.type ?? old?.type ?? 'decision';
      const content = clean(input.content ?? base?.content, 1200);
      if (!content || !['constraint','decision','lesson','dead_end'].includes(type)) throw new MemoryError('记忆类型或正文无效');
      const status = action === 'propose' ? 'candidate' : 'active';
      const pinned = status === 'active' && type === 'constraint' && (input.pinned ?? base?.pinned) === true;
      let decisionKey: string | undefined;
      let appliesWhen: AppliesWhen | undefined;
      let aliases: string[] | undefined;
      try {
        if (type === 'decision') decisionKey = assignDecisionKey(input.decisionKey, old?.decisionKey);
        if (type !== 'constraint') {
          appliesWhen = normalizeAppliesWhen(input.appliesWhen !== undefined ? input.appliesWhen : old?.appliesWhen);
        }
      } catch (err) {
        throw new MemoryError(err instanceof Error ? err.message : '记忆条件无效');
      }
      if (decisionKey) {
        aliases = tags(input.aliases ?? base?.aliases ?? []);
        if (status === 'active') {
          const conflicts = findDecisionConflicts(
            state.entries.values(), root, decisionKey, appliesWhen,
            old ? new Set([old.id]) : undefined,
          );
          if (conflicts.length > 0) {
            throw new MemoryError('存在冲突的生效决定，请先处理冲突（替代或按条件共存）');
          }
        }
      }
      let total = pinned ? memoryLine(type, content).length + 1 : 0;
      for (const e of state.entries.values()) {
        if (e.root !== root || e.id === old?.id) continue;
        if (status === 'candidate' && isDuplicateDecisionCandidate(e, {
          root, type, normalizedContent: key(content), decisionKey,
          explicitDecisionKey: Boolean(input.decisionKey || base?.decisionKey),
          appliesWhen, source: source ?? base?.source,
        }, key)) {
          return false;
        }
        if (status === 'active' && e.status === 'active' && key(e.content) === key(content) &&
            (type !== 'decision' || e.type !== 'decision' || sameCondition(e.appliesWhen, appliesWhen))) {
          throw new MemoryError('同一范围已有相同记忆');
        }
        if (e.status === 'active' && e.pinned) total += memoryLine(e.type, e.content).length + 1;
      }
      if (total > 1500) throw new MemoryError('常驻约束合计不能超过 1500 字符，请先取消其他常驻项');
      const next: Entry = {
        id: base?.id ?? randomUUID(), revision: (base?.revision ?? 0) + 1, updatedAt, type, content, root,
        ...(type === 'dead_end' ? {
          invalidationCondition: clean(input.invalidationCondition ?? base?.invalidationCondition ?? '', 240),
          deadEndRef: cleanRef(input.deadEndRef ?? base?.deadEndRef),
        } : {}),
        ...(appliesWhen ? { appliesWhen } : {}),
        ...(type === 'decision' ? {
          decisionKey,
          ...(aliases?.length ? { aliases } : {}),
        } : {}),
        reason: clean(input.reason ?? base?.reason ?? '', 500),
        topics: tags(input.topics ?? base?.topics ?? []), files: tags(input.files ?? base?.files ?? []),
        source: source ?? base?.source, replaces: replace ? old!.id : base?.replaces, pinned, status,
      };
      if (replace) entries.push({ ...old!, revision: old!.revision + 1, pinned: false, status: 'superseded',
        replacedBy: next.id, updatedAt });
      if (next.source && status === 'active') {
        next.source = { ...next.source };
        if (!readEvidence(cwd, next.source, true)) throw new MemoryError('来源已失效，请核对原文后重新创建');
      }
      entries.push(next);
    }
    const event = { request, signature, entries };
    const line = JSON.stringify(event) + '\n';
    if (existsSync(file) && statSync(file).size !== state.validBytes) truncateSync(file, state.validBytes);
    const fd = openSync(file, 'a', 0o600);
    try {
      writeFileSync(fd, line);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    state.apply(event);
    state.validBytes += Buffer.byteLength(line);
    cache.set(file, { state, stamp: stamp(file) });
    return true;
  });
}

function memoryLine(type: MemoryType, content: string, entry?: Entry) {
  if (type === 'constraint') return '约束 ' + JSON.stringify(content);
  const label = type === 'dead_end' ? '死胡同' : type === 'lesson' ? '经验' : '决策';
  const source = entry?.source ? '原文可查，' : '';
  const status = type === 'decision' && entry?.status === 'active'
    ? '当前有效，' + source + '实验效果待验证'
    : '历史意见，' + source + '未经实验核实';
  const fields = [label + '（' + status + '） ' + JSON.stringify(content)];
  if (entry?.reason) fields.push('原因 ' + JSON.stringify(entry.reason));
  if (entry?.appliesWhen) {
    fields.push('适用条件 ' + JSON.stringify(`${entry.appliesWhen.dimension}=${entry.appliesWhen.value}`));
  }
  if (entry?.invalidationCondition) fields.push('重试条件 ' + JSON.stringify(entry.invalidationCondition));
  return fields.join(' · ');
}

export interface RecallStats {
  conditionSkipped?: boolean;
  unavailable: number;
  oversized: number;
}

/** Keep experimental content out of room state and both provider input formats. */
export function recallMemories(cwd: string, root: string, query: string,
    stats?: RecallStats, canReadSource?: (sessionId: string) => boolean,
    observe?: (added: number, timedOut: boolean) => void) {
  const state = readMemories(cwd);
  // Only reuse decisions within this synchronous probe. Dispatch always rechecks
  // live visibility. A later turn cannot inherit a previously allowed source.
  const checked = new Map<string, boolean>();
  const check = observe && canReadSource ? (session: string) => {
    const allowed = canReadSource(session);
    checked.set(session, allowed);
    return allowed;
  } : canReadSource;
  const baseline = packMemories(collectMemories(state, cwd, root, query, stats, check), stats);
  if (observe && canReadSource) {
    try {
      const deadline = performance.now() + 50;
      const reasons = new Set<SkipReason>();
      const policy = riskPolicy(query, reasons);
      if (!policy.evaluate) {
        observe(0, false);
        return baseline;
      }
      const readable = (id: string) => checked.get(id) ?? check!(id);
      const { selected, timedOut } = simulateSelection(state, cwd, root, query, readable, deadline, policy, reasons);
      const sent = new Set(baseline.map(hit => hit.id));
      observe(selected.filter(hit => hit.match === '风险联想' && !sent.has(hit.id)).length, timedOut);
    } catch { /* Observation cannot abort a real turn or change its direct hits. */ }
  }
  return baseline;
}

function collectMemories(state: MemoryState, cwd: string, root: string, query: string,
    stats?: RecallStats, canReadSource?: (sessionId: string) => boolean,
    filter?: SimulationFilter) {
  const canAccess = (entry: Entry) =>
    !entry.source || ((!canReadSource || canReadSource(entry.source.sessionId)) && !!readEvidence(cwd, entry.source));

  const visible = (entry: Entry) => {
    if (canAccess(entry)) return true;
    if (stats) stats.unavailable++;
    return false;
  };
  const codes = state.resolveCodes(root, query, visible, stats, filter?.deadline);
  const direct = state.search(root, query, 5, visible, stats, codes, filter);
  if (filter && performance.now() >= filter.deadline) return [];
  return codes
    ? [...direct.filter(h => h.entry.pinned), ...[...codes.values()].slice(0, 5),
        ...direct.filter(h => !h.entry.pinned && !codes.has(h.entry.id))]
    : [...direct, ...state.resolveSupersededDecisions(root, query, 5, canAccess, stats, codes, filter?.deadline)];
}

const MEMORY_BUDGET = 1500;

function packMemories(candidates: Hit[], stats?: RecallStats) {
  let remaining = MEMORY_BUDGET;
  const hits: { id: string; revision: number; pinned: boolean; line: string; match: string; aliasId?: string; conditional?: boolean }[] = [];
  const seenIds = new Set<string>();
  for (const { entry, match, aliasId, associated, byCode } of candidates) {
    const { id, revision, pinned } = entry;
    if (seenIds.has(id)) continue;
    const line = memoryLine(entry.type, entry.content, entry);
    if (!pinned && line.length + 1 > remaining) { if (stats) stats.oversized++; continue; }
    if (!pinned) remaining -= line.length + 1;
    seenIds.add(id);
    // Keep file paths and labels out of persistent turn diagnostics.
    hits.push({ id, revision, pinned, line, aliasId, conditional: !!entry.appliesWhen,
      match: pinned ? '常驻' : associated ? '风险联想' : byCode ? '编号匹配' :
        match === '关键词匹配' ? match : '主题或文件匹配' });
  }
  return hits;
}

// Read-only audit of a proposed synthesis. Never cache the verdict: a source
// can disappear without a revision change. Distinct messages are not proof
// of independent events, and prompt inclusion says nothing about adoption.
export function inspectExperience(cwd: string, root: string, query: string,
    dependencies: readonly Pick<Entry, 'id' | 'revision'>[], canRead: (sessionId: string) => boolean,
    promptHits: readonly Pick<Entry, 'id' | 'revision'>[]) {
  if (!dependencies.length) return;
  try {
    const state = readMemories(cwd);
    const sources = new Set<string>();
    const matches = new Set<string>();
    for (const { id, revision } of dependencies) {
      const item = state.entries.get(id);
      if (!item || item.root !== root || item.revision !== revision || item.status !== 'active' ||
          (item.type !== 'lesson' && item.type !== 'dead_end') || !appliesTo(item.appliesWhen, query)) return;
      const source = item.source;
      if (!source || !canRead(source.sessionId) || !readEvidence(cwd, source)) return;
      sources.add(JSON.stringify([source.sessionId, source.messageId]));
      if (promptHits.some(hit => hit.id === id && hit.revision === revision)) matches.add(id);
    }
    return { sourceCount: sources.size, promptMatches: matches.size, adoption: 'unknown', outcome: 'unknown' } as const;
  } catch {
    // Permission and journal failures must not expose partial summaries.
    return;
  }
}

/** Compare a hypothetical selection with direct recall. Never pass this result to an adapter. */
export function simulateRecall(cwd: string, root: string, query: string,
    canRead: (sessionId: string) => boolean, deadline = performance.now() + 50) {
  if (performance.now() >= deadline) {
    return { direct: [], selected: [], reasons: ['timeout'], budgetDropped: 0, timedOut: true };
  }
  const state = readMemories(cwd);
  const reasons = new Set<SkipReason>();
  const policy = riskPolicy(query, reasons);
  return simulateSelection(state, cwd, root, query, canRead, deadline, policy, reasons);
}

function simulateSelection(state: MemoryState, cwd: string, root: string, query: string,
    canRead: (sessionId: string) => boolean, deadline: number, policy: ReturnType<typeof riskPolicy>, reasons: Set<SkipReason>) {
  const stats: RecallStats = { unavailable: 0, oversized: 0 };
  const readable = (id: string) => performance.now() < deadline && canRead(id);
  const candidates = collectMemories(state, cwd, root, query, stats, readable, { priority: policy.priority, deadline });
  const priority = (hit: Hit) => hit.byCode ? 2 : policy.priority(hit.entry);
  candidates.sort((a, b) => priority(b) - priority(a));
  const direct = packMemories(candidates);
  // Count a direct incident in the same two slots as an index hit. Excluding
  // it before ranking can turn a tie for second into two arbitrary additions.
  const retained = candidates.filter(hit => priority(hit) > 0);
  const seen = new Set(retained.map(hit => hit.entry.id));
  const selected = packMemories(retained, stats);
  const remaining = MEMORY_BUDGET - selected.reduce((sum, hit) => sum + (hit.pinned ? 0 : hit.line.length + 1), 0);
  const extra: Hit[] = [];
  if (policy.evaluate && performance.now() < deadline) {
    const suggestions = state.associations(root, query, readable, seen, {
      deadline, reasons, remaining, stats,
    });
    for (const { id, revision } of suggestions) {
      const entry = state.entries.get(id);
      if (entry?.revision !== revision || policy.priority(entry) < 0) continue;
      const original = candidates.find(hit => hit.entry.id === id);
      extra.push(original ?? { entry, match: '风险联想', associated: true });
    }
  }
  selected.push(...packMemories(extra));
  const timedOut = performance.now() >= deadline;
  if (timedOut) reasons.add('timeout');
  if (stats.unavailable) reasons.add('source');
  if (stats.conditionSkipped) reasons.add('condition');
  if (stats.oversized) reasons.add('budget');
  if (!selected.length && !reasons.size) reasons.add('no_match');
  return { direct: timedOut ? [] : direct, selected: timedOut ? [] : selected,
    reasons: [...reasons], budgetDropped: stats.oversized, timedOut };
}

export function suggestMemory(message: Message): Pick<MemoryInput, 'content'|'type'|'files'> | undefined {
  if (message.phase || message.meta?.quote || message.meta?.roomMessageId || message.meta?.status || message.meta?.delivery || message.meta?.inboxTargets) return;
  if (message.role === 'user') {
    const content = decisionCandidate(message.content);
    if (content) return { content, type: 'decision' };
  }
  if (message.role === 'agent' && Array.isArray(message.meta?.commitNotes)) {
    const note = message.meta.commitNotes[0];
    if (note?.summary && Array.isArray(note.files)) {
      return { content: note.summary, type: 'lesson', files: note.files.slice(0, 12).map((f: {path: string}) => f.path) };
    }
  }
}
