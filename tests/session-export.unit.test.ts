import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';
import { handleSlashCommand } from '../src/cli/commands.js';
import { saveSessionArchive } from '../src/cli/session-export.js';
import { attachmentPath, parseAttachments, saveAttachments } from '../src/core/attachments.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { parseImages, saveImages } from '../src/core/images.js';
import { BrainstormRoom } from '../src/core/room.js';
import { exportSessionArchive } from '../src/core/session-export.js';
import { SessionStore } from '../src/core/store.js';
import type { Message } from '../src/core/types.js';
import { startWebServer } from '../src/web/server.js';

const dirs: string[] = [];
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'stormic-archive-'));
  dirs.push(root);
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const id = 'branch-1';
const user: Message = { id: 'u', seq: 1, timestamp: 2, role: 'user', senderId: 'user', senderName: 'You', content: '讨论' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const file = (name: string, data: string) => ({ name, data: Buffer.from(data).toString('base64') });

// Read the central directory independently, following each offset to a local
// header. Check lengths, compression and CRC as well as the actual payload.
function unpack(bytes: Buffer) {
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  let pos = bytes.readUInt32LE(end + 16);
  expect(pos + bytes.readUInt32LE(end + 12)).toBe(end);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(pos)).toBe(0x02014b50);
    const local = bytes.readUInt32LE(pos + 42);
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
    const length = bytes.readUInt16LE(pos + 28);
    const name = bytes.toString('utf8', pos + 46, pos + 46 + length);
    expect(bytes.toString('utf8', local + 30, local + 30 + length)).toBe(name);
    expect(entries.has(name)).toBe(false);
    const start = local + 30 + length + bytes.readUInt16LE(local + 28);
    const compressed = bytes.subarray(start, start + bytes.readUInt32LE(pos + 20));
    const method = bytes.readUInt16LE(pos + 10);
    expect([0, 8]).toContain(method);
    const data = method === 8 ? inflateRawSync(compressed) : compressed;
    expect(data.length).toBe(bytes.readUInt32LE(pos + 24));
    expect(bytes.readUInt32LE(pos + 16)).toBe(gzipSync(data).subarray(-8).readUInt32LE());
    entries.set(name, data);
    pos += 46 + length + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
  }
  expect(pos).toBe(end);
  return { entries, json: (name: string) => JSON.parse(entries.get(name + '.json')!.toString()) };
}

it('captures one raw journal and a matching snapshot, preserving running states and only referenced immutable blobs', async () => {
  const root = workspace();
  mkdirSync(join(root, '.brainstormic'));
  const store = new SessionStore(root);
  const forkedFrom = { sessionId: 'parent', seq: 1, title: '父分支' };
  const cwd = join(root, 'worktree');
  store.createSession({ id: 'parent', cwd, createdAt: 1, updatedAt: 1 });
  store.appendMessage('parent', { ...user, content: 'parent-only' });
  store.createSession({ id, cwd, createdAt: 1, updatedAt: 1, forkedFrom });
  const [attachment] = saveAttachments(root, parseAttachments([file('../说明.txt', '内容'), file('other.txt', 'unreferenced')]));
  const images = saveImages(root, parseImages(['data:image/png;base64,' + png]));
  store.appendMessage(id, { ...user, images, attachments: [attachment!, attachment!] });
  store.appendMessage(id, { ...user, id: 'a', role: 'agent', seq: 2, senderId: 'model', senderName: '模型',
    meta: { model: 'test', usage: { inputTokens: 4, outputTokens: 5, totalTokens: 9 } } });
  store.saveAgentState(id, 'model', { lastSeenSeq: 1, sessionId: 'native' });
  const turn = { id: 'turn', waveId: 'w', agentId: 'model', startedAt: 1, status: 'running' as const, toolsUsed: [] };
  store.appendTurn(id, turn);
  store.appendTurn(id, { ...turn, toolsUsed: ['read'] });
  const path = store.getSessionPath(id);
  appendFileSync(path, '{"type":"goal_state","goal":{"activeGoal":{"status":"running","budget":{},"tasks":[]}}}\r\n' +
    '{"type":"future","unknown":true}\r\n{"broken":');
  const original = readFileSync(path);
  const archive = exportSessionArchive(root, store.readForExport(id));
  store.appendMessage(id, { ...user, id: 'late', seq: 3, content: 'late' });
  expect(store.loadSession(id)!.goal!.activeGoal!.status).toBe('paused');
  const { entries, json } = unpack(await buffer(archive.stream));
  expect(archive.filename).toBe('stormic-session-branch-1.zip');
  expect(entries.size).toBe(5);
  expect(entries.get('session.jsonl')).toEqual(original);
  expect(entries.get('session.jsonl')!.toString()).not.toContain('parent-only');
  expect(entries.get('blobs/images/' + images[0]!.hash + '.png')).toEqual(Buffer.from(png, 'base64'));
  expect(entries.get('blobs/attachments/' + attachment!.hash + '.txt')!.toString()).toBe('内容');
  expect(json('manifest')).toMatchObject({ schemaVersion: 1, forkedFrom, sessionId: id, messageCount: 2,
    turnCount: 1, blobCount: 2, totalTokens: 9, missingBlobs: [], redacted: false });
  expect(json('snapshot')).toMatchObject({ meta: { id, forkedFrom }, totalTokens: 9, tokenBreakdown: [{ model: 'test', totalTokens: 9 }],
    turns: [{ status: 'running', toolsUsed: ['read'] }], agentStates: { model: { sessionId: 'native' } },
    goal: { activeGoal: { status: 'running' } } });
  expect(json('snapshot').messages).toHaveLength(2);
});

it('reports missing, tampered and invalid references without copying local files or following a linked journal', async () => {
  const root = workspace();
  const store = new SessionStore(root);
  store.createSession({ id, cwd: root, createdAt: 1, updatedAt: 1 });
  const [item] = saveAttachments(root, parseAttachments([file('data.txt', 'abc')]));
  writeFileSync(attachmentPath(root, item!), 'bad');
  const images = parseImages(['data:image/png;base64,' + png]).map(({ bytes, ...image }) => image);
  store.appendMessage(id, { ...user, images, attachments: [item!, { ...item!, hash: '../../outside' }] });
  const { entries, json } = unpack(await buffer(exportSessionArchive(root, store.readForExport(id)).stream));
  expect(entries.size).toBe(3);
  expect(json('manifest').missingBlobs).toMatchObject([
    { kind: 'images', reason: 'unavailable' }, { kind: 'attachments', reason: 'unavailable' },
    { kind: 'attachments', reason: 'invalid' },
  ]);
  expect(() => store.readForExport('../outside')).toThrow();
  linkSync(store.getSessionPath(id), join(root, 'link'));
  expect(() => store.readForExport(id)).toThrow();
});

it('exports empty rooms without side effects and supports both CLI entry points and atomic replacement', async () => {
  const root = workspace();
  const store = new SessionStore(root);
  const room = new BrainstormRoom({ cwd: root, sessionId: id, config: structuredClone(DEFAULT_CONFIG), adapters: new Map(), store });
  await handleSlashCommand('/export', room, root);
  const dest = join(root, 'stormic-session-branch-1.zip');
  expect(unpack(readFileSync(dest)).json('snapshot').messages).toEqual([]);
  expect(existsSync(store.getSessionPath(id))).toBe(false);
  room.ensurePersisted();
  store.appendMessage(id, user);
  execFileSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', 'export', '--cwd', root], { windowsHide: true });
  const bytes = readFileSync(dest);
  expect(unpack(bytes).json('snapshot').messages).toEqual([user]);
  await handleSlashCommand('/export --redact copy one.zip', room, root);
  expect(unpack(readFileSync(join(root, 'copy one.zip'))).json('manifest').redacted).toBe(true);
  await handleSlashCommand('/export copy two --redact', room, root);
  expect(unpack(readFileSync(join(root, 'copy two.zip'))).json('manifest').redacted).toBe(true);
  async function* fail() { yield Buffer.from('partial'); throw new Error('interrupted'); }
  await expect(saveSessionArchive(root, { filename: 'stormic-session-branch-1.zip', stream: fail() })).rejects.toThrow('interrupted');
  expect(readFileSync(dest)).toEqual(bytes);
  expect(readdirSync(root).some(name => name.endsWith('.tmp'))).toBe(false);
});

it('serves a scoped binary archive and scrubs each JSON entry and omits binary data only on request', async () => {
  const cwd = workspace();
  const store = new SessionStore(cwd);
  const secret = 'sk-' + 'example'.repeat(3);
  store.createSession({ id, cwd, createdAt: 1, updatedAt: 2, forkedFrom: { sessionId: 'parent', seq: 1, title: secret } });
  const attachments = saveAttachments(cwd, parseAttachments([file('info.txt', 'binary-secret')]));
  store.appendMessage(id, { ...user, content: cwd + ' ' + secret + ' Bearer sensitive-token --token cli-value',
    meta: { apiKey: 'example-key', args: ['--token', 'argument-value'] }, attachments });
  appendFileSync(store.getSessionPath(id), '{"broken":"example-key"');
  const server = await startWebServer({ cwd, port: 0, store, config: structuredClone(DEFAULT_CONFIG),
    configPath: join(cwd, 'config.json'), workspaceRegistryDir: join(cwd, 'registry') });
  try {
    const url = server.url + '/api/export?session=' + id;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    const full = unpack(Buffer.from(await response.arrayBuffer()));
    expect(full.entries.get('session.jsonl')).toEqual(readFileSync(store.getSessionPath(id)));
    expect(full.json('manifest').blobCount).toBe(1);
    const redacted = await fetch(url + '&redact=1');
    expect(redacted.status).toBe(200);
    const safe = unpack(Buffer.from(await redacted.arrayBuffer()));
    expect(safe.entries.size).toBe(3);
    expect(safe.json('manifest')).toMatchObject({ redacted: true, skippedLines: 1, missingBlobs: [{ reason: 'redacted' }] });
    for (const data of safe.entries.values()) {
      const text = data.toString();
      expect(text).not.toContain(JSON.stringify(cwd).slice(1, -1));
      expect(text).not.toMatch(/sk-example|example-key|sensitive-token|argument-value|binary-secret|cli-value/);
    }
    expect((await fetch(url + '&redact=maybe')).status).toBe(400);
    expect((await fetch(server.url + '/api/export?session=other')).status).toBe(409);
  } finally {
    await server.close();
  }
});
