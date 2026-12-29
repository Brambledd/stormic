import type { Message, TokenUsage } from './types.js';

/** Display counts include cache hits. Keep the original CLI counters for budgets and thread deltas. */
export interface DisplayUsage extends TokenUsage {
  readonly reportedTokens?: number;
  readonly reconstructed?: boolean;
}

interface LegacyReading {
  conversation?: string;
  input: number;
  output: number;
  cache: number;
  thinking?: number;
}
export type LegacyReadings = Record<string, LegacyReading>;

export function messageAdapter(m: Message): string {
  const adapter = m.meta?.adapter;
  if (typeof adapter === 'string' && adapter) return adapter;
  const command = (m.meta?.diagnostics as {command?: unknown} | undefined)?.command;
  return typeof command === 'string' && /(?:^|[\\/])agy(?:\.exe|\.cmd|\.bat|\.ps1)?$/i.test(command) ? 'agy' : '';
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

// Before separate cache fields and per-turn deltas, AGY saved a cumulative snapshot:
// input = uncached + reads, total = uncached + output. Reconcile *before* filtering by date.
function legacyDelta(m: Message, u: TokenUsage, readings: LegacyReadings): DisplayUsage | undefined {
  const { inputTokens: combined, outputTokens: output, totalTokens: total } = u;
  if (u.cachedInputTokens !== undefined || u.cacheAccounting || m.meta?.adapter ||
      !count(combined) || !count(output) || !count(total) || total < output || combined + output < total) return;
  const input = total - output;
  const cache = combined - input;
  const args = (m.meta?.diagnostics as {args?: unknown} | undefined)?.args;
  const pos = Array.isArray(args) ? args.indexOf('--conversation') : -1;
  const id = pos >= 0 && Array.isArray(args) ? args[pos+1] : undefined;
  const conversation = typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? id : undefined;
  const key = JSON.stringify([m.senderId, m.meta?.sessionSlot ?? 'primary']);
  const prior = readings[key];
  const thinking = count(u.thinkingTokens) ? u.thinkingTokens : undefined;
  readings[key] = { input, output, cache, thinking, conversation };
  // An isolated zero-read record is indistinguishable from a modern delta.
  if (!cache) return;
  const prev = conversation && prior && (!prior.conversation || prior.conversation === conversation)
    && count(prior.input) && count(prior.output) && count(prior.cache)
    && input >= prior.input && output >= prior.output && cache >= prior.cache ? prior : undefined;
  const inputTokens = input - (prev?.input ?? 0);
  const outputTokens = output - (prev?.output ?? 0);
  const cachedInputTokens = cache - (prev?.cache ?? 0);
  return {
    inputTokens, outputTokens, cachedInputTokens, cacheAccounting: 'separate',
    thinkingTokens: thinking === undefined ? undefined : Math.max(0, thinking - (prev?.thinking ?? 0)),
    reportedTokens: inputTokens + outputTokens, totalTokens: inputTokens + outputTokens + cachedInputTokens,
    reconstructed: true, quality: conversation && !prev ? 'partial' : u.quality,
  };
}

export function displayUsage(m: Message, readings: LegacyReadings): DisplayUsage | undefined {
  const u = m.meta?.usage as TokenUsage | undefined;
  if (!u || typeof u !== 'object') return;
  if (messageAdapter(m) !== 'agy') return u;
  const legacy = legacyDelta(m, u, readings);
  if (legacy) return legacy;
  const {inputTokens, outputTokens, cachedInputTokens, totalTokens} = u;
  if (u.cacheAccounting === 'included' || !count(inputTokens) || !count(outputTokens) ||
      !count(cachedInputTokens)) return u;
  const base = inputTokens + outputTokens;
  // Some CLI versions may already include reads in total. Add only proven exclusions.
  if (totalTokens !== undefined && totalTokens !== base) return u;
  return { ...u, cacheAccounting:'separate', reportedTokens: totalTokens ?? base,
    totalTokens: base + cachedInputTokens };
}
