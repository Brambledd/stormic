import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { displayUsage, messageAdapter, type DisplayUsage, type LegacyReadings } from './display-usage.js';
import { deriveSessionTitle, isLowSignalGreeting } from './store.js';
import { dataDirName } from './brand.js';
import type { Message, TurnStatus } from './types.js';

export interface AnalyticsRow {
  workspaceId: string; workspaceName: string; sessionId: string; title: string;
  messageId: string; turnId?: string; timestamp: number; agentId: string; agentName: string;
  model: string; adapter: string; status: TurnStatus; usage?: DisplayUsage;
  durationMs?: number; ttftMs?: number; toolCount?: number; inherited: boolean;
}
type Entry = Omit<AnalyticsRow, 'workspaceId'|'workspaceName'|'sessionId'|'title'|'inherited'> & { seq: number };
const INDEX_VERSION = 2;
interface Index {
  readings: LegacyReadings;
  version: number; ino: number; size: number; mtime: number; offset: number; anchor: string;
  createdAt: number; title: string; displayTitle?: string; hasTopic?: boolean; forkSeq: number; rows: Entry[];
  turns: Record<string, TurnStatus>; invalid: number;
}
export interface WorkspaceStats { rows: AnalyticsRow[]; invalid: number }
const safeId = (s: string) => /^[\w-][\w.-]*$/.test(s) && !s.includes('..');
const label = (s: unknown) => typeof s === 'string' ? s.slice(0, 256) : '';
const count = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
function terminal(v: unknown): v is TurnStatus {
  return v === 'completed' || v === 'failed' || v === 'canceled';
}
function usageOf(value: unknown): DisplayUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const u = value as DisplayUsage;
  const inputTokens = count(u.inputTokens), outputTokens = count(u.outputTokens);
  const cachedInputTokens = count(u.cachedInputTokens), cacheCreationTokens = count(u.cacheCreationTokens);
  const extra = u.cacheAccounting === 'separate' ? (cachedInputTokens ?? 0) + (cacheCreationTokens ?? 0) : 0;
  if (count(u.totalTokens) === undefined && inputTokens === undefined && outputTokens === undefined && !extra) return;
  return { inputTokens, outputTokens, cachedInputTokens, cacheCreationTokens, thinkingTokens: count(u.thinkingTokens),
    reportedTokens: count(u.reportedTokens) ?? count(u.totalTokens), reconstructed: u.reconstructed === true,
    totalTokens: count(u.totalTokens) ?? (inputTokens ?? 0) + (outputTokens ?? 0) + extra,
    cacheAccounting: u.cacheAccounting === 'included' || u.cacheAccounting === 'separate' ? u.cacheAccounting : 'unknown',
    quality: u.quality === 'partial' ? 'partial' : 'reported' };
}

function consume(idx: Index, line: string) {
  if (!line.trim()) return;
  const journal = JSON.parse(line);
  if (journal.type === 'meta') {
    idx.title = label(journal.meta.title);
    idx.createdAt = count(journal.meta.createdAt) ?? 0;
    idx.forkSeq = count(journal.meta.forkedFrom?.seq) ?? -1;
  } else if (journal.type === 'turn' && terminal(journal.turn.status)) {
    const turn = journal.turn;
    idx.turns['t:' + turn.id] = turn.status;
    if (turn.messageId) idx.turns['m:' + turn.messageId] = turn.status;
  } else if (journal.type === 'message') {
    const m = journal.message as Message;
    if (m.role === 'user' && !idx.hasTopic && typeof m.content === 'string') {
      idx.hasTopic = !isLowSignalGreeting(m.content);
      if (idx.hasTopic || !idx.displayTitle) idx.displayTitle = deriveSessionTitle(m.content) ?? undefined;
    }
    if (m.role !== 'agent') return;
    if (!label(m.id) || !label(m.senderId) || count(m.timestamp) === undefined || m.timestamp > 8640000000000000) {
      idx.invalid++;
      return;
    }
    const meta = m.meta ?? {}, diag = meta.diagnostics as { ttftMs?: number; toolsUsed?: string[] } | undefined;
    idx.rows.push({ messageId: m.id, seq: m.seq, timestamp: m.timestamp, agentId: label(m.senderId),
      agentName: label(m.senderName), turnId: label(meta.turnId), status: terminal(meta.status) ? meta.status : 'completed',
      model: label(meta.model).trim(), adapter: label(messageAdapter(m)), durationMs: count(meta.durationMs),
      ttftMs: count(diag?.ttftMs), toolCount: Array.isArray(diag?.toolsUsed) ? diag.toolsUsed.length : undefined,
      usage: usageOf(displayUsage(m, idx.readings)) });
  }
}

async function stat(path: string) {
  try { return await lstat(path); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
async function atomic(path: string, value: unknown) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally { await unlink(tmp).catch(() => {}); }
}
async function tail(file: FileHandle, end: number) {
  const bytes = Buffer.alloc(Math.min(end, 64));
  await file.read(bytes, 0, bytes.length, end - bytes.length);
  return bytes.toString('base64');
}

async function update(path: string, previous: Index | undefined, signal: AbortSignal) {
  const file = await open(path, 'r');
  try {
    const { ino, size, mtimeMs } = await file.stat();
    const append = previous && previous.ino === ino && previous.size < size &&
      previous.offset <= previous.size && await tail(file, previous.offset) === previous.anchor;
    const idx: Index = append && previous
      ? { ...previous, rows: previous.rows.slice(), turns: { ...previous.turns }, readings: { ...previous.readings } }
      : { version: INDEX_VERSION, readings: {}, ino, size, mtime: mtimeMs, offset: 0, anchor: '', createdAt: 0,
          title: '', forkSeq: -1, rows: [], turns: {}, invalid: 0 };
    // Bound the read to the observed EOF. Carry partial UTF-8 lines across chunks.
    let pending = Buffer.alloc(0);
    if (idx.offset < size) {
      const stream = file.createReadStream({ start: idx.offset, end: size - 1, autoClose: false, signal });
      for await (const chunk of stream) {
        const bytes = Buffer.concat([pending, chunk]);
        let start = 0;
        for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
          try { consume(idx, bytes.toString('utf8', start, end)); } catch { idx.invalid++; }
          idx.offset += end + 1 - start;
          start = end + 1;
        }
        pending = bytes.subarray(start);
      }
      if (pending.length) {
        try { consume(idx, pending.toString()); idx.offset += pending.length; } catch { /* writer still appending */ }
      }
    }
    idx.size = size;
    idx.mtime = mtimeMs;
    idx.anchor = await tail(file, idx.offset);
    return idx;
  } finally { await file.close(); }
}

// Cache files live in project directories. Only project known fields into API responses.
function restore(raw: string): Index | undefined {
  const idx = JSON.parse(raw) as Index;
  if (idx.version !== INDEX_VERSION || !idx.readings || typeof idx.readings !== 'object' || !Array.isArray(idx.rows) || !idx.turns || typeof idx.turns !== 'object'
      || !Number.isSafeInteger(idx.offset) || idx.offset < 0 || !Number.isFinite(idx.forkSeq)
      || !Number.isFinite(idx.createdAt) || !Number.isFinite(idx.invalid)) return;
  for (const r of idx.rows) {
    if (!label(r.messageId) || !label(r.agentId) || !terminal(r.status) || count(r.timestamp) === undefined
      || r.timestamp > 8640000000000000 || !Number.isFinite(r.seq)) return;
  }
  return idx;
}

export class AnalyticsStore {
  private cache = new Map<string, Index>();
  private flight?: { promise: Promise<WorkspaceStats>; controller: AbortController; users: number };

  async scan(root: string, workspaceId: string, name: string, signal: AbortSignal): Promise<WorkspaceStats> {
    signal.throwIfAborted();
    if (!this.flight || this.flight.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = this.build(root, workspaceId, name, controller.signal).finally(() => {
        if (this.flight?.controller === controller) this.flight = undefined;
      });
      this.flight = { promise, controller, users: 0 };
    }
    const flight = this.flight;
    flight.users++;
    let left = false;
    const release = () => {
      if (!left && --flight.users === 0) flight.controller.abort();
      left = true;
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      const result = await flight.promise;
      signal.throwIfAborted();
      return result;
    } finally { signal.removeEventListener('abort', release); release(); }
  }

  private async build(root: string, workspaceId: string, workspaceName: string, signal: AbortSignal) {
    const data = join(root, dataDirName(root)), dir = join(data, 'sessions'), cache = join(dir, '.analytics');
    for (const folder of [data, dir]) {
      const info = await stat(folder);
      if (!info) { this.cache.clear(); return { rows: [], invalid: 0 }; }
      if (!info.isDirectory()) throw Error('Unsafe session folder');
    }
    const files = await readdir(dir, { withFileTypes: true });
    const ids = files.filter(f => f.isFile() && f.name.endsWith('.jsonl')).map(f => f.name.slice(0, -6)).filter(safeId);
    let writable = false;
    if (ids.length) {
      try {
        if (!(await stat(cache))) await mkdir(cache);
        writable = !!(await stat(cache))?.isDirectory();
      } catch { /* read-only workspace */ }
    }
    let invalid = files.filter(f => f.isSymbolicLink() && f.name.endsWith('.jsonl')).length;
    const next = new Map<string, Index>();
    const manifest = join(dir, '.analytics-index.json');
    let changed = false;
    let owned: string[] = [];
    if (writable || (!ids.length && (await stat(cache))?.isDirectory())) {
      try {
        if ((await stat(manifest))?.isFile()) {
          const data = JSON.parse(await readFile(manifest,'utf8'));
          if (data.version === 1 && Array.isArray(data.sessions)) {
            owned = data.sessions.filter((id: unknown) => typeof id === 'string' && safeId(id));
          }
        }
      } catch { /* a missing or damaged manifest never hides a journal */ }
      changed = owned.length !== ids.length || ids.some((id, i) => owned[i] !== id);
    }
    for (const id of ids) {
      signal.throwIfAborted();
      const path = join(dir, id + '.jsonl'), sidecar = join(cache, id + '.json');
      const info = await stat(path);
      if (!info?.isFile()) { invalid++; continue; }
      let idx = this.cache.get(id);
      if (!idx && writable && (await stat(sidecar))?.isFile()) {
        try { idx = restore(await readFile(sidecar, 'utf8')); } catch { /* rebuild */ }
      }
      if (!idx || idx.size !== info.size || idx.mtime !== info.mtimeMs || idx.ino !== info.ino) {
        idx = await update(path, idx, signal);
        changed = true;
        if (writable) await atomic(sidecar, idx).catch(() => {});
      }
      next.set(id, idx);
      invalid += idx.invalid;
    }
    if (writable || (!ids.length && (await stat(cache))?.isDirectory())) {
      for (const id of owned) {
        if (!next.has(id)) {
          const path = join(cache, id + '.json');
          if (!(await stat(path))?.isFile()) continue;
          try {
            if (restore(await readFile(path,'utf8'))) {
              await unlink(path);
              changed = true;
            }
          } catch { /* leave unrecognized files alone */ }
        }
      }
      if (changed) await atomic(manifest, { version: 1, sessions: ids }).catch(() => {});
    }
    this.cache = next;
    const unique = new Map<string, AnalyticsRow>();
    for (const [sessionId, idx] of [...next].sort(([a,x],[b,y]) => x.createdAt - y.createdAt || a.localeCompare(b))) {
      for (const r of idx.rows) {
        const inherited = r.seq <= idx.forkSeq;
        const existing = unique.get(r.messageId);
        if (existing && (inherited || !existing.inherited)) continue;
        const status = idx.turns['t:' + r.turnId] ?? idx.turns['m:' + r.messageId];
        unique.set(r.messageId, { workspaceId, workspaceName, sessionId, title: label(idx.title) || label(idx.displayTitle) || sessionId,
          messageId: label(r.messageId), timestamp: r.timestamp, turnId: label(r.turnId),
          agentId: label(r.agentId), agentName: label(r.agentName), model: label(r.model), adapter: label(r.adapter),
          status: terminal(status) ? status : r.status, usage: usageOf(r.usage), inherited,
          durationMs: count(r.durationMs), ttftMs: count(r.ttftMs), toolCount: count(r.toolCount) });
      }
    }
    return { rows: [...unique.values()], invalid };
  }
}
