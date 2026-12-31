import { readFileSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentConfig, CodexWindowPlan, WindowSample } from '../core/types.js';
import { resolveCodexHome } from './codex-capabilities.js';

type Limits = { defaultTokens: number; maxTokens: number; effectivePercent?: number };
const catalogs = new Map<string, Map<string, Limits>>();
export const MIN_CODEX_WINDOW = 32_000;

// Like the model picker, snapshot the CLI's catalog once. Never infer a maximum
// from the name of a model or another member's CODEX_HOME.
function modelLimits(agent: AgentConfig): Limits | undefined {
  if (!agent.model) return;
  const home = resolveCodexHome(agent.env?.CODEX_HOME ? agent.env : process.env);
  let catalog = catalogs.get(home);
  if (!catalog) {
    catalog = new Map();
    try {
      const { models } = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8'));
      for (const model of models) {
        if (model?.visibility !== 'list' || typeof model.slug !== 'string') continue;
        const { context_window: base, max_context_window: max = base, effective_context_window_percent: pct } = model;
        if (!Number.isSafeInteger(base) || base <= 0 || !Number.isSafeInteger(max) || max < base) continue;
        catalog.set(model.slug, { defaultTokens: base, maxTokens: max,
          effectivePercent: Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct : undefined });
      }
    } catch { /* Without a catalog, use measured capacity only. */ }
    catalogs.set(home, catalog);
  }
  return catalog.get(agent.model);
}

export function codexWindowPlan(agent: AgentConfig, override: { model: string; tokens: number } | undefined,
  sample: WindowSample | undefined, compactRatio: number | undefined): CodexWindowPlan {
  const limits = modelLimits(agent);
  const args = agent.extraArgs ?? [];
  const externalWindow = args.some(arg => arg.includes('model_context_window'));
  const maxTokens = limits && limits.maxTokens >= MIN_CODEX_WINDOW && !externalWindow
    ? limits.maxTokens : undefined;
  const requestedTokens = maxTokens && override && override.model === agent.model &&
    Number.isSafeInteger(override.tokens) && override.tokens >= MIN_CODEX_WINDOW && override.tokens <= maxTokens
    ? override.tokens : undefined;
  // The CLI reports usable tokens after its own reserve. Never substitute
  // the raw setting for a measurement in the UI, handoff or prompt budget.
  const predicted = !externalWindow && limits?.effectivePercent
    ? Math.floor((requestedTokens ?? limits.defaultTokens) * limits.effectivePercent / 100) : undefined;
  const usable = sample && sample.requestedWindowTokens === requestedTokens ? sample.windowTokens : predicted;
  const compactAtTokens = compactRatio && usable && !args.some(arg => arg.includes('model_auto_compact_token_limit'))
    ? Math.floor(usable * compactRatio) : undefined;
  return { maxTokens, requestedTokens, compactAtTokens };
}

type Observation = { windowSample?: WindowSample; contextCompacted?: boolean };

// Only this invocation's final request is relevant. Billing totals may span many requests.
export function parseWindowTail(tail: string, started: number, now = Date.now()): Observation {
  const result: Observation = {};
  for (const line of tail.split('\n')) {
    if (!line.includes('"token_count"') && !line.includes('"compacted"') && !line.includes('"context_compacted"')) continue;
    try {
      const row = JSON.parse(line);
      const sampledAt = Date.parse(row.timestamp);
      if (!(sampledAt >= started && sampledAt <= now)) continue;
      if (row.type === 'compacted' || row.payload?.type === 'context_compacted') {
        result.contextCompacted = true;
        delete result.windowSample;
        continue;
      }
      if (row.type !== 'event_msg' || row.payload?.type !== 'token_count') continue;
      const info = row.payload.info;
      if (!info) continue;
      const windowTokens = info.model_context_window;
      const usedTokens = info.last_token_usage?.total_tokens;
      delete result.windowSample;
      if (Number.isSafeInteger(windowTokens) && Number.isSafeInteger(usedTokens) &&
          usedTokens > 0 && usedTokens <= windowTokens) {
        result.windowSample = { windowTokens, usedTokens, sampledAt };
      }
    } catch { /* Incomplete JSONL line. */ }
  }
  return result;
}

// UUIDv7 identifies the creation day. Never crawl unrelated sessions or export log content.
export async function readCodexWindow(home: string, id: string, started: number): Promise<Observation> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return {};
  const date = new Date(parseInt(id.slice(0, 13).replace('-', ''), 16));
  const pad = (n: number) => String(n).padStart(2, '0');
  const localDay = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('/');
  for (const day of new Set([localDay, date.toISOString().slice(0, 10).replaceAll('-', '/')])) {
    const dir = join(home, 'sessions', day);
    try {
      const file = (await readdir(dir, { withFileTypes: true })).find(f =>
        f.isFile() && f.name.startsWith('rollout-') && f.name.endsWith('-' + id + '.jsonl'));
      if (!file) continue;
      const handle = await open(join(dir, file.name), 'r');
      try {
        const { size } = await handle.stat();
        const length = Math.min(size, 256 * 1024);
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, size - length);
        return parseWindowTail(buffer.toString('utf8', 0, bytesRead), started);
      } finally { await handle.close(); }
    } catch { /* Optional telemetry is unavailable. */ }
  }
  return {};
}
