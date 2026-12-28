import { expect, it } from 'vitest';
import { suggestMemory } from '../src/core/memory-store.js';
import type { Message } from '../src/core/types.js';

const suggest = (content:string, fields:Partial<Message> = {}) => suggestMemory({
  id:'candidate-1', role:'user', senderId:'user', senderName:'User', content, timestamp:1, seq:1, ...fields,
});

it.each(['这就定了，订单导入走蓝线。','以后订单导入改走绿线','@one 拍板了，订单导入走蓝线',
  '订单导入就按蓝线办。','我决定订单导入改用绿线','记住：订单导入默认蓝线'])('proposes %s', text => {
  expect(suggest(text)).toMatchObject({type:'decision',content:expect.stringContaining('订单导入')});
});

it.each(['这就定了，订单导入走蓝线吗','我没说这就定了，订单走蓝线','记住不要把这句话记入项目',
  '以后统一走蓝线只是个例子','以后统一走蓝线，还没定','假如拍板了，走绿线','“以后统一走蓝线”是旧记录',
  '这就定了','就按这个来','以后统一走蓝线吧？','记住：如果通过再说','以后统一走蓝线\n先等等'])('skips %s', text => {
  expect(suggest(text)).toBeUndefined();
});

it('rejects quotes, automated messages and model self-reports', () => {
  for (const fields of [{role:'agent'}, {phase:'goal:plan'}, {meta:{quote:true}}, {meta:{roomMessageId:'r1'}}]) {
    expect(suggest('拍板了，订单导入走蓝线',fields as Partial<Message>)).toBeUndefined();
  }
});

it('keeps ambiguous references literal for manual clarification', () => {
  expect(suggest('这就定了，走蓝线')?.content).toBe('这就定了，走蓝线');
});
it('distinguishes reference features from reported speech and handles corrections', () => {
  expect(suggest('@one 记住跨室拖动仅生成引用草稿')?.content).toBe('跨室拖动仅生成引用草稿');
  expect(suggest('引用：以后统一走蓝线')).toBeUndefined();
  expect(suggest('经过测试，还是改走绿线吧。')?.type).toBe('decision');
  expect(suggest('订单改为蓝线还是绿线')).toBeUndefined();
  expect(suggest('这就定了，走蓝线么')).toBeUndefined();
});

it('persists one pending suggestion per source replay without activating it', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { changeMemory, evidence, readMemories, recallMemories } = await import('../src/core/memory-store.js');
  const { SessionStore } = await import('../src/core/store.js');
  const cwd = mkdtempSync(join(tmpdir(),'decision-draft-'));
  try {
    const msg = { role:'user', content:'订单导入就按蓝线办。', id:'u1', senderId:'u', senderName:'User', seq:1, timestamp:1 } as const;
    new SessionStore(cwd).appendMessage('s1',msg);
    const put = (requestId:string) => changeMemory(cwd,'primary',{...suggestMemory(msg), action:'propose',requestId},evidence('s1',msg));
    expect(put('candidate1')).toBe(true);
    expect(put('candidate1')).toBe(false);
    expect(put('candidate2')).toBe(false);
    expect(readMemories(cwd).list('primary')).toMatchObject([{status:'candidate',content:msg.content}]);
    expect(recallMemories(cwd,'primary','订单导入')).toHaveLength(0);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});