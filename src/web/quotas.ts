import { open, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const str = (value: unknown) => typeof value === 'string' ? value.slice(0, 100) : '';
const iso = (ms: number) => Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : '';

export function normalizeAccounts(input: unknown) {
  return list(input).map(item => {
    const a = obj(item);
    const windows = list(a.windows).map(raw => {
      const w = obj(raw);
      const remaining = typeof w.used === 'number' && Number.isFinite(w.used) && !w.unlimited && !w.text
        ? Math.round((100 - Math.min(100, Math.max(0, w.used))) * 100) / 100 : null;
      return { name: str(w.name), group: str(w.group), remaining, unlimited: w.unlimited === true,
        text: str(w.text), display: str(w.display), resetsAt: str(w.resetsAt) };
    });
    return { name: str(a.name), label: str(a.label), plan: str(a.plan), balance: str(a.balance),
      asOf: str(a.asOf), windows };
  }).filter(a => a.name && (a.windows.length || a.balance));
}

function snapshot(name: string, asOf: string, windows: unknown[]) {
  const age = Date.now() - Date.parse(asOf);
  if (!(age >= -60000 && age < 7 * 86400000)) return;
  const valid = windows.filter(raw => {
    const w = obj(raw);
    return typeof w.used === 'number' && (w.resetsAt ? Date.parse(str(w.resetsAt)) > Date.now() : age < 900000);
  });
  return normalizeAccounts([{ name, asOf, windows: valid }])[0];
}

export function claudeRecord(data: unknown) {
  const cache = obj(obj(data).cachedUsageUtilization);
  const usage = obj(cache.utilization);
  const names = {five_hour:'5 hours', seven_day:'7 days', seven_day_opus:'7 days · Opus', seven_day_sonnet:'7 days · Sonnet'};
  return snapshot('Claude Code', iso(Number(cache.fetchedAtMs)), Object.entries(names).map(([id,name]) => {
    const w = obj(usage[id]);
    return {name, used:w.utilization, resetsAt:w.resets_at};
  }));
}

export function codexRecord(line: string) {
  if (!line.includes('"rate_limits"')) return;
  let event;
  try { event = JSON.parse(line); } catch { return; }
  if (event?.type !== 'event_msg' || event.payload?.type !== 'token_count') return;
  const limits = obj(event.payload.rate_limits);
  if (limits.limit_id && limits.limit_id !== 'codex') return;
  return snapshot('Codex', str(event.timestamp), ['primary','secondary'].map(slot => {
    const w = obj(limits[slot]);
    const minutes = Number(w.window_minutes);
    const name = minutes === 300 ? '5 hours' : minutes === 10080 ? '7 days' : minutes > 0 ? minutes + ' min' : slot;
    return {name, used:w.used_percent, resetsAt:iso(Number(w.resets_at)*1000)};
  }));
}

// Only inspect recent session headers and bounded tails. Never return transcript content.
async function localCodex() {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const recent: {path:string; mtime:number}[] = [];
  for (let i = 0; i < 8; i++) {
    const date = new Date();
    date.setDate(date.getDate()-i);
    const dir = join(root, String(date.getFullYear()), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0'));
    const files = (await readdir(dir, {withFileTypes:true}).catch(() => []))
      .filter(f => f.isFile() && /^rollout-.*\.jsonl$/.test(f.name)).map(f => join(dir,f.name));
    await Promise.all(files.sort().slice(-32).map(async path => {
      const info = await stat(path).catch(() => null);
      if (info) recent.push({path,mtime:info.mtimeMs});
    }));
  }
  for (const {path} of recent.sort((a,b) => b.mtime-a.mtime).slice(0,12)) {
    const file = await open(path,'r').catch(() => null);
    if (!file) continue;
    try {
      const head = Buffer.alloc(32768);
      await file.read(head,0,head.length,0);
      if (!/"model_provider"\s*:\s*"openai"/.test(head.toString().split('\n')[0]!)) continue;
      const size = (await file.stat()).size;
      const tail = Buffer.alloc(Math.min(size, 512*1024));
      await file.read(tail,0,tail.length,size-tail.length);
      for (const line of tail.toString().split('\n').reverse()) {
        const account = codexRecord(line);
        if (account) return account;
      }
    } finally { await file.close(); }
  }
}

async function load(refresh: boolean) {
  try {
    const url = new URL(refresh ? '/api/quotas/refresh' : '/api/quotas', process.env.ALMA_API_URL || 'http://127.0.0.1:23001');
    if (url.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw Error();
    const response = await fetch(url, {method:refresh ? 'POST' : 'GET', redirect:'error',
      signal:AbortSignal.timeout(refresh ? 23000 : 3500)});
    if (response.ok) {
      const data = obj(await response.json());
      if (Array.isArray(data.accounts)) return {source:'Alma', accounts:normalizeAccounts(data.accounts), pending:data.pending === true};
    }
  } catch { /* Standalone mode */ }
  const claude = process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR,'.claude.json') : join(homedir(),'.claude.json');
  const accounts = await Promise.all([localCodex().catch(() => undefined),
    readFile(claude,'utf8').then(data => claudeRecord(JSON.parse(data))).catch(() => undefined)]);
  return {source:'CLI', accounts:accounts.filter(Boolean), pending:false};
}

let reading: ReturnType<typeof load> | undefined;
let lastRead = 0;
export function quotas(refresh: boolean) {
  if (!reading || refresh || Date.now()-lastRead > 2500) {
    lastRead = Date.now();
    reading = load(refresh);
  }
  return reading;
}
