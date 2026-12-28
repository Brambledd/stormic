import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  changeMemory,
  evidence,
  readMemories,
  type Entry,
} from '../src/core/memory-store.js';
import { resolveDecisionChain } from '../src/core/decision-policy.js';
import { SessionStore } from '../src/core/store.js';
import type { Message } from '../src/core/types.js';

const dirs: string[] = [];
function temp() {
  const cwd = mkdtempSync(join(tmpdir(), 'bs-dec-policy-'));
  dirs.push(cwd);
  return cwd;
}
afterEach(() => {
  for (const cwd of dirs.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

const root = 'primary';

function makeMsg(id: string, content: string, seq = 1): Message {
  return { id, role: 'user', senderId: 'u1', senderName: 'User', timestamp: Date.now(), seq, content };
}

it('handles supersede, 3-version chain, retirement without resurrection, and restart replay', () => {
  const cwd = temp();
  const store = new SessionStore(cwd);
  const m1 = makeMsg('m1', '订单导入走蓝线', 1);
  const m2 = makeMsg('m2', '订单导入改走绿线', 2);
  const m3 = makeMsg('m3', '订单导入改走橙线', 3);
  store.appendMessage('s1', m1);
  store.appendMessage('s2', m2);
  store.appendMessage('s3', m3);

  expect(changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-create-blue',
    type: 'decision',
    decisionKey: 'dec_order_import',
    content: '订单导入走蓝线',
    reason: '初始方案',
    aliases: ['蓝线方案'],
  }, evidence('s1', m1))).toBe(true);

  const blue = readMemories(cwd).list(root).find(e => e.content === '订单导入走蓝线')!;
  expect(blue.decisionKey).toBe('dec_order_import');
  expect(blue.revision).toBe(1);

  // Creating another active decision with same decisionKey fails conflict check
  expect(() => changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-create-conflict',
    type: 'decision',
    decisionKey: 'dec_order_import',
    content: '直接覆盖蓝线',
  })).toThrow(/冲突/);

  // Propose green line candidate
  expect(changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-propose-green',
    type: 'decision',
    decisionKey: 'dec_order_import',
    content: '订单导入改走绿线',
    reason: '压测通过',
  }, evidence('s2', m2))).toBe(true);

  const greenCand = readMemories(cwd).list(root).find(e => e.status === 'candidate')!;

  // Resolve decision: green supersedes blue
  expect(changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-resolve-green',
    id: greenCand.id,
    revision: greenCand.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'supersede',
  })).toBe(true);

  // Idempotent retry returns false; mutated retry throws
  expect(changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-resolve-green',
    id: greenCand.id,
    revision: greenCand.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'supersede',
  })).toBe(false);
  expect(() => changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-resolve-green',
    id: greenCand.id,
    revision: greenCand.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'coexist',
  })).toThrow(/同一请求不能变更内容/);

  // Propose orange line and supersede green -> 3-version chain: blue -> green -> orange
  expect(changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-propose-orange',
    type: 'decision',
    decisionKey: 'dec_order_import',
    content: '订单导入改走橙线',
    reason: '灰度更稳',
  }, evidence('s3', m3))).toBe(true);
  const orangeCand = readMemories(cwd).list(root).find(e => e.status === 'candidate')!;
  const greenActive = readMemories(cwd).entries.get(greenCand.id)!;

  expect(changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-resolve-orange',
    id: orangeCand.id,
    revision: orangeCand.revision,
    targetId: greenActive.id,
    targetRevision: greenActive.revision,
    resolution: 'supersede',
  })).toBe(true);

  const replayed = readMemories(cwd);
  const chainRes = resolveDecisionChain(replayed.entries, root, blue.id);
  expect(chainRes.status).toBe('resolved');
  if (chainRes.status === 'resolved') {
    expect(chainRes.current.id).toBe(orangeCand.id);
    expect(chainRes.chain.map(e => e.id)).toEqual([blue.id, greenCand.id, orangeCand.id]);
  }

  // Retire orange: retired status, blue & green do NOT resurrect
  const orangeActive = replayed.entries.get(orangeCand.id)!;
  expect(changeMemory(cwd, root, {
    action: 'retire',
    requestId: 'req-retire-orange',
    id: orangeActive.id,
    revision: orangeActive.revision,
  })).toBe(true);

  const afterRetire = readMemories(cwd);
  expect(afterRetire.entries.get(blue.id)?.status).toBe('superseded');
  expect(afterRetire.entries.get(greenCand.id)?.status).toBe('superseded');
  const retiredChain = resolveDecisionChain(afterRetire.entries, root, blue.id);
  expect(retiredChain.status).toBe('retired');
});

it('enforces optimistic concurrency on resolveDecision (two writes at same version: only one succeeds)', () => {
  const cwd = temp();
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-c1-init',
    type: 'decision',
    decisionKey: 'dec_conc',
    content: '方案 A',
  });
  const target = readMemories(cwd).list(root)[0]!;

  changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-p1-cand',
    type: 'decision',
    decisionKey: 'dec_conc',
    content: '方案 B',
  });
  changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-p2-cand',
    type: 'decision',
    decisionKey: 'dec_conc',
    content: '方案 C',
  });
  const [candC, candB] = readMemories(cwd).list(root).filter(e => e.status === 'candidate');

  expect(changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-win-01',
    id: candB!.id,
    revision: candB!.revision,
    targetId: target.id,
    targetRevision: target.revision,
    resolution: 'supersede',
  })).toBe(true);

  // Second writer using stale target.revision must fail
  expect(() => changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-lose-02',
    id: candC!.id,
    revision: candC!.revision,
    targetId: target.id,
    targetRevision: target.revision,
    resolution: 'supersede',
  })).toThrow(/目标决定状态已变化/);
});

it('rejects unknown/overlapping conditions and allows mutually exclusive coexistence', () => {
  const cwd = temp();
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-co-init',
    type: 'decision',
    decisionKey: 'dec_env',
    content: '走蓝线',
  });
  const blue = readMemories(cwd).list(root)[0]!;

  changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-co-cand',
    type: 'decision',
    decisionKey: 'dec_env',
    content: '走绿线',
  });
  const green = readMemories(cwd).list(root).find(e => e.status === 'candidate')!;

  // Unknown condition values rejected
  const badValues = ['unknown', '未知', 'tbd', '*', '通用'];
  for (let i = 0; i < badValues.length; i += 1) {
    const bad = badValues[i]!;
    expect(() => changeMemory(cwd, root, {
      action: 'resolveDecision',
      requestId: `req-bad-cond-${i}`,
      id: green.id,
      revision: green.revision,
      targetId: blue.id,
      targetRevision: blue.revision,
      resolution: 'coexist',
      appliesWhen: { dimension: 'env', value: bad },
      targetAppliesWhen: { dimension: 'env', value: 'prod' },
    })).toThrow(/明确/);
  }

  // Overlapping condition rejected
  expect(() => changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-overlap-1',
    id: green.id,
    revision: green.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'coexist',
    appliesWhen: { dimension: 'env', value: 'prod' },
    targetAppliesWhen: { dimension: 'env', value: 'prod' },
  })).toThrow(/互斥/);

  // Different dimensions overlap in single-dimension mode
  expect(() => changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-overlap-2',
    id: green.id,
    revision: green.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'coexist',
    appliesWhen: { dimension: 'region', value: 'cn' },
    targetAppliesWhen: { dimension: 'env', value: 'prod' },
  })).toThrow(/互斥/);

  // Mutually exclusive conditions succeed
  expect(changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-coexist-ok',
    id: green.id,
    revision: green.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'coexist',
    appliesWhen: { dimension: 'env', value: 'staging', note: '预发走绿线' },
    targetAppliesWhen: { dimension: 'env', value: 'prod', note: '生产走蓝线' },
  })).toBe(true);

  const active = readMemories(cwd).list(root).filter(e => e.status === 'active');
  expect(active).toHaveLength(2);
  expect(active.find(e => e.id === blue.id)?.appliesWhen?.value).toBe('prod');
  expect(active.find(e => e.id === green.id)?.appliesWhen?.value).toBe('staging');
});

it('does not let rejected candidate permanently block new evidence', () => {
  const cwd = temp();
  const store = new SessionStore(cwd);
  const m1 = makeMsg('m1', '走蓝线', 1);
  const m2 = makeMsg('m2', '走蓝线', 2);
  store.appendMessage('s1', m1);
  store.appendMessage('s2', m2);

  expect(changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-rej-1',
    type: 'decision',
    content: '走蓝线',
  }, evidence('s1', m1))).toBe(true);
  const cand1 = readMemories(cwd).list(root)[0]!;

  changeMemory(cwd, root, {
    action: 'reject',
    requestId: 'req-rej-2',
    id: cand1.id,
    revision: cand1.revision,
  });

  // Same evidence is still deduplicated
  expect(changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-rej-3',
    type: 'decision',
    content: '走蓝线',
  }, evidence('s1', m1))).toBe(false);

  // New evidence is NOT blocked
  expect(changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-rej-4',
    type: 'decision',
    content: '走蓝线',
  }, evidence('s2', m2))).toBe(true);
});

it('fails closed on broken chain, cycle, cross-root, and unauthorized hop', () => {
  const base: Entry = {
    id: 'd1', root: 'primary', revision: 1, type: 'decision',
    content: 'd1', reason: '', topics: [], files: [],
    status: 'superseded', replacedBy: 'd2', pinned: false, updatedAt: 1,
  };
  const d2Cycle: Entry = { ...base, id: 'd2', replaces: 'd1', replacedBy: 'd1' };
  const mapCycle = new Map<string, Entry>([['d1', base], ['d2', d2Cycle]]);
  expect(resolveDecisionChain(mapCycle, 'primary', 'd1').status).toBe('cycle');

  const d2OtherRoot: Entry = { ...base, id: 'd2', root: 'other', replaces: 'd1', status: 'active', replacedBy: undefined };
  const mapCross = new Map<string, Entry>([['d1', base], ['d2', d2OtherRoot]]);
  expect(resolveDecisionChain(mapCross, 'primary', 'd1').status).toBe('broken');

  const d2Auth: Entry = { ...base, id: 'd2', replaces: 'd1', status: 'active', replacedBy: undefined };
  const mapAuth = new Map<string, Entry>([['d1', base], ['d2', d2Auth]]);
  expect(resolveDecisionChain(mapAuth, 'primary', 'd1', (e) => e.id !== 'd2').status).toBe('unauthorized');
});
