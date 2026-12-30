import { basename } from 'node:path';
import { attachmentPath, readAttachment } from './attachments.js';
import { imagePath, readImage } from './images.js';
import { isSafeSessionId, summarizeTokenBreakdown } from './store.js';
import type { SessionRecord } from './types.js';
import { zipEntries } from './zip.js';

export interface SessionArchive {
  readonly filename: string;
  readonly stream: AsyncIterable<Buffer>;
}

// New rooms have no on-disk journal until the first committed change. An export
// must not register an empty room in history or mutate a storeless room.
function journalFromSnapshot(record: SessionRecord): Buffer {
  const rows: string[] = [];
  const append = (entry: object) => rows.push(JSON.stringify(entry));
  append({ type: 'meta', meta: record.meta });
  for (const message of record.messages) append({ type: 'message', message });
  for (const turn of record.turns ?? []) append({ type: 'turn', turn });
  for (const [agentId, state] of Object.entries(record.agentStates)) append({ type: 'agent_state', agentId, state });
  if (record.decisionLedger) append({ type: 'ledger', ledger: record.decisionLedger });
  for (const compaction of record.compactionHistory ?? []) {
    append({ type: compaction.coverage ? 'compaction_v2' : 'compaction', compaction });
  }
  if (record.goal) append({ type: 'goal_state', goal: record.goal });
  return Buffer.from(rows.join('\n') + '\n');
}

// Best-effort diagnostic copy. Apply the same filter to all three JSON outputs.
// Binary payloads cannot be reliably scrubbed and are excluded in this mode.
function redactor(root: string, cwd: string) {
  const paths = new Set([root, cwd].filter(p => typeof p === 'string' && p.length > 1)
    .flatMap(path => [path, path.replaceAll('\\', '/')]));
  const secretKey = /(?:api[_-]?key|token|authorization|password|secret|cookie)$/i;
  return function (this: unknown, key: string, value: unknown) {
    if (/^cwd$/i.test(key)) return '[workspace]';
    if (secretKey.test(key)) return '[redacted]';
    if (typeof value !== 'string') return value;
    if (Array.isArray(this) && /^--?(?:api[_-]?key|token|authorization|password|secret)$/i.test(this[Number(key) - 1])) {
      return '[redacted]';
    }
    let text = value;
    for (const path of paths) text = text.replaceAll(path, '[workspace]');
    return text
      .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{8,}/gi, '[redacted]')
      .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [redacted]')
      .replace(/(--?(?:api[_-]?key|token|authorization|password|secret)\s+["']?)[^\s"']+/gi, '$1[redacted]')
      .replace(/((?:api[_-]?key|token|authorization|password|secret|密码|密钥)["']?\s*[:=：]\s*["']?)[^\s"',;]+/gi, '$1[redacted]');
  };
}

interface BlobRef {
  kind: 'images' | 'attachments';
  seq: number;
  index: number;
  path: () => string;
  read: () => Buffer;
}

function* references(root: string, record: SessionRecord): Generator<BlobRef> {
  for (const { seq, images, attachments } of record.messages) {
    if (Array.isArray(images)) for (const [index, image] of images.entries()) {
      yield { kind: 'images', seq, index, path: () => imagePath(root, image), read: () => readImage(root, image).bytes };
    }
    if (Array.isArray(attachments)) for (const [index, file] of attachments.entries()) {
      yield { kind: 'attachments', seq, index, path: () => attachmentPath(root, file), read: () => readAttachment(root, file).bytes };
    }
  }
}

export function exportSessionArchive(
  root: string,
  source: { record: SessionRecord; journal?: Buffer },
  redact = false,
): SessionArchive {
  const { record } = source;
  const { id, forkedFrom } = record.meta;
  if (!isSafeSessionId(id)) throw new Error('无效的会话编号');
  const exportedAt = new Date().toISOString();
  const filter = redact ? redactor(root, record.meta.cwd) : undefined;
  let journal = source.journal ?? journalFromSnapshot(record);
  let skippedLines = 0;
  if (filter) {
    const lines: string[] = [];
    for (const line of journal.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { lines.push(JSON.stringify(JSON.parse(line), filter)); }
      catch { skippedLines++; } // Never copy a malformed line verbatim in a redacted export.
    }
    journal = Buffer.from(lines.join('\n') + '\n');
  }

  const { totalTokens, byModel } = summarizeTokenBreakdown(record.messages);
  const snapshot = Buffer.from(JSON.stringify({ ...record, totalTokens, tokenBreakdown: byModel }, filter));
  function* entries() {
    yield { name: 'session.jsonl', data: journal };
    yield { name: 'snapshot.json', data: snapshot };
    const included = new Set<string>();
    const missing = new Map<string, { kind: string; seq: number; index: number; path?: string; reason: string }>();
    for (const { kind, seq, index, path, read } of references(root, record)) {
      // Only storage-derived names. Neither user filenames nor paths in the
      // journal can select an arbitrary file, ZIP entry or related session.
      let name: string;
      try { name = 'blobs/' + kind + '/' + basename(path()); }
      catch {
        missing.set(kind + ':' + seq + ':' + index, { kind, seq, index, reason: 'invalid' });
        continue;
      }
      if (included.has(name)) continue;
      if (redact) {
        missing.set(name, { kind, seq, index, path: name, reason: 'redacted' });
        continue;
      }
      let data: Buffer;
      try { data = read(); }
      catch {
        missing.set(name, { kind, seq, index, path: name, reason: 'unavailable' });
        continue;
      }
      missing.delete(name);
      included.add(name);
      yield { name, data };
    }
    // Last so failures and concurrent cleanup are reflected without buffering all blobs.
    const manifest = {
      schemaVersion: 1, sessionId: id, exportedAt, forkedFrom, redacted: redact,
      journalSource: source.journal ? 'journal' : 'snapshot', skippedLines,
      messageCount: record.messages.length, turnCount: record.turns?.length ?? 0, totalTokens,
      blobCount: included.size, missingBlobs: [...missing.values()],
    };
    yield { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, filter)) };
  }

  return { filename: 'stormic-session-' + id + '.zip', stream: zipEntries(entries()) };
}
