import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { suggestMemory } from '../src/core/memory-store.js';

it.each(['decision-audit', 'decision-blind', 'decision-final', 'decision-software'])('audits %s including silent misses', name => {
  const lines = readFileSync(new URL('./' + name + '.txt', import.meta.url), 'utf8').trim().split(/\r?\n/);
  const seen = new Set<string>();
  const missed: string[] = [], unexpected: string[] = [];
  let positives = 0;
  for (const [seq, line] of lines.entries()) {
    if (line.startsWith('# ')) continue;
    expect(line).toMatch(/^[+-] .+/);
    const content = line.slice(2);
    seen.add(content);
    const expected = line.startsWith('+');
    if (expected) positives++;
    const hit = suggestMemory({ role: 'user', id: String(seq), seq, timestamp: 1,
      senderId: 'user', senderName: 'User', content })?.type === 'decision';
    if (expected !== hit) (expected ? missed : unexpected).push(content);
  }
  expect(seen.size).toBe(200);
  expect(positives).toBe(100);
  expect(lines.filter(line => line.startsWith('- '))).toHaveLength(100);
  console.log({ recallPercent: 100 - missed.length, falsePositivePercent: unexpected.length, missed, unexpected });
  expect.soft(missed.length).toBeLessThanOrEqual(10);
  expect(unexpected.length).toBeLessThanOrEqual(5);
});

const suggest = (content: string) => suggestMemory({ id: 'u', seq: 1, role: 'user', senderId: 'u', senderName: 'User', timestamp: 1, content });

it.each(['我不想把头像改为方形', '头像改为方形是去年的事', '头像改为方形有啥影响',
  '决定权在对方手里', '决定了吗还不知道', '就按这个来', '这就定了，按那个办', '我不同意头像改为方形',
  '小王说头像改为方形', '记住：不要保存这段话', '还没拍板头像改为方形', '头像改为方形好不好'])(
  'rejects ambiguous, reported or tentative language: %s', content => {
    expect(suggest(content))
      .toBeUndefined();
  });

it('keeps a prohibition inside a confirmed policy', () => {
  const content = '我们决定以后不再讨论折扣';
  expect(suggest(content))
    .toEqual({ type: 'decision', content });
});

it.each(['从下个版本开始，依赖必须锁定', '我们正式决定保留插件 API', '插件生命周期敲定为三年',
  '插件以后只允许读取当前目录', '插件方案就这么定了，保留沙箱', '插件加载改用异步方式',
  '插件就选 B', '插件默认值定为 0', '最终方案是按需加载'])('supports project policy: %s', content => {
  expect(suggest(content))
    .toEqual({ type: 'decision', content });
});

it.each(['有人提议插件改用动态加载', '插件能改用异步方式不', '插件改用异步只是想法',
  '插件改用异步靠谱吗', '昨天说插件改用同步', '插件改用同步有什么影响', '插件可不可以改用同步',
  '插件改用异步是旧版做法', '插件不要改用异步', '插件不改用异步', '插件改用异步怎么样'])(
  'rejects unconfirmed policy: %s', content => {
    expect(suggest(content))
      .toBeUndefined();
  });
