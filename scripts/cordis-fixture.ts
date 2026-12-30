import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { SessionStore } from '../src/core/store.js';
import type { AdapterInvokeRequest, AgentAdapter, BrainstormConfig } from '../src/core/types.js';
import { startWebServer } from '../src/web/server.js';

export const sample = {
  consensus: ['每条笔记携带唯一编号，重试时沿用原编号。'],
  divergences: [
    { topic: '何时重试', positions: [
      { seq: 2, stance: '恢复连接后自动重试，交给 @alpha 复核', tradeoff: '需要限制重试次数' },
      { seq: 3, stance: '先让用户确认', tradeoff: '多一次操作' },
    ] },
    { topic: '界面提示', positions: [
      { seq: 2, stance: '只在同步失败时提示' },
      { seq: 3, stance: '始终显示同步状态' },
    ] },
  ],
};

// Two independent journals with identical message numbers. No external model or user data.
export async function comparisonFixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'stormic-comparison-'));
  const store = new SessionStore(cwd);
  const calls: AdapterInvokeRequest[] = [];
  const responses: string[] = [];
  const adapter: AgentAdapter = {
    kind: 'codex', capabilities: { supportsReadOnly: true },
    async checkAvailable() { return { ok: true }; },
    async *invoke(req) {
      calls.push(req);
      yield { type: 'text_delta', text: responses.shift() ?? JSON.stringify(sample) };
      yield { type: 'done' };
    },
  };
  const config: BrainstormConfig = {
    ...DEFAULT_CONFIG, permissionMode: 'read-only', allowEdit: false,
    agents: ['alpha', 'beta'].map((id, i) => ({
      id, name: i ? '知夏' : '林墨', aliases: ['@' + id], role: 'review', enabled: true, adapter: 'codex',
    })),
  };
  for (const id of ['b', 'a']) {
    const now = Date.now() - (id === 'b' ? 60_000 : 0);
    store.createSession({ id, cwd, title: id === 'a' ? '甲室 · 离线同步' : '乙室 · 方案复核', createdAt: now, updatedAt: now });
    store.appendMessage(id, { id: id + '1', seq: 1, role: 'user', senderId: 'user', senderName: 'You',
      content: '断网时重复保存笔记，怎样避免同步后出现两份？', timestamp: now });
    config.agents.forEach((agent, i) => store.appendMessage(id, {
      id: id + (i + 2), seq: i + 2, role: 'agent', senderId: agent.id, senderName: agent.name,
      timestamp: now + i + 1, meta: { replyToSeq: 1, status: 'completed' },
      content: i ? '每条笔记用唯一编号去重。恢复连接时先确认，并显示同步状态。' :
        '为笔记生成唯一编号，重试时沿用。恢复连接后自动重试，失败时提示。',
    }));
  }
  const launch = (desktopToken?: string) => startWebServer({ config, cwd, store, port: 0, desktopToken, existingSession: store.loadSession('a')!,
    adapters: new Map([['codex', adapter]]), workspaceRegistryDir: join(cwd, 'registry') });
  let server = await launch();
  const post = (path: string, body: object) => fetch(server.url + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return {
    get url() { return server.url; }, adapter, calls, cwd, post, responses, store,
    async restart(desktopToken?: string) { await server.close(); server = await launch(desktopToken); },
    async close() { await server.close(); rmSync(cwd, { recursive: true, force: true }); },
  };
}
