import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { suggestMemory } from '../src/core/memory-store.js';

it.each(['decision-audit', 'decision-blind'])('audits %s including silent misses', name => {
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