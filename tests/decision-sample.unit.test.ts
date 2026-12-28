import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { suggestMemory } from '../src/core/memory-store.js';

it('checks held-out synthetic decisions and non-decisions including missed messages', () => {
  const rows = readFileSync(new URL('./decision-sample.txt', import.meta.url),'utf8')
    .trim().split(/\r?\n/).slice(1).map(line => line.split('|'));
  expect(rows).toHaveLength(20);
  expect(new Set(rows.flat()).size).toBe(200);
  const counts = [0,0];
  rows.forEach((row,i) => {
    expect(row).toHaveLength(10);
    row.forEach((content,j) => {
      const hit = suggestMemory({role:'user',content,id:i+'-'+j,seq:i*10+j+1,timestamp:1,senderId:'u',senderName:'User'});
      if (hit?.type === 'decision') counts[i%2]!++;
    });
  });
  console.log('counts TP/FP',counts);
  expect.soft(counts[0]).toBeGreaterThanOrEqual(90);
  expect(counts[1]).toBeLessThanOrEqual(5);
});