import type { AnalyticsRow } from './analytics-store.js';

type Member = { id: string; name: string };
type Row = AnalyticsRow & { day: string; hour: number };
const sessionKey = (r: Row) => JSON.stringify([r.workspaceId, r.sessionId]);
const tokens = (r: Row) => r.usage?.totalTokens ?? 0;
// Fold only for analytics. Journal, ledger and CSV rows retain the provider's spelling.
const modelKey = (model: string) => model.trim().toLowerCase() || '—';
function modelNames(rows: AnalyticsRow[]) {
  const names = new Map<string, string>();
  for (const {model} of rows) {
    const label = model.trim() || '—', key = modelKey(label);
    const previous = names.get(key);
    if (!previous || label === key || (previous !== key && label < previous)) names.set(key, label);
  }
  return names;
}
function group<T>(rows: T[], key: (r: T) => string) {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push(row);
  }
  return out;
}

function totals(rows: Row[]) {
  let reportedTokens = 0, reconstructed = 0;
  let totalTokens = 0, inputTokens = 0, outputTokens = 0, cachedInputTokens = 0, cacheCreationTokens = 0;
  let thinkingTokens = 0, reported = 0, partial = 0, failed = 0, canceled = 0, lastActiveAt = 0;
  let hits = 0, eligible = 0, ttft = 0, samples = 0, inherited = 0;
  let hasRead = false, hasWrite = false, hasThinking = false;
  const sessions = new Set<string>(), agents = new Set<string>(), days = new Set<string>();
  for (const r of rows) {
    if (r.status === 'failed') failed++;
    if (r.status === 'canceled') canceled++;
    if (r.inherited) inherited++;
    else {
      sessions.add(sessionKey(r)); agents.add(r.agentId); days.add(r.day);
      lastActiveAt = Math.max(lastActiveAt, r.timestamp);
    }
    if (r.ttftMs !== undefined) { ttft += r.ttftMs; samples++; }
    const u = r.usage;
    if (!u) continue;
    if (u.quality === 'partial') partial++; else reported++;
    totalTokens += tokens(r);
    reportedTokens += u.reportedTokens ?? tokens(r);
    if (u.reconstructed) reconstructed++;
    inputTokens += u.inputTokens ?? 0;
    outputTokens += u.outputTokens ?? 0;
    hasRead ||= u.cachedInputTokens !== undefined;
    hasWrite ||= u.cacheCreationTokens !== undefined;
    hasThinking ||= u.thinkingTokens !== undefined;
    cachedInputTokens += u.cachedInputTokens ?? 0;
    cacheCreationTokens += u.cacheCreationTokens ?? 0;
    thinkingTokens += u.thinkingTokens ?? 0;
    if (u.cachedInputTokens === undefined || u.inputTokens === undefined || u.quality === 'partial') continue;
    const denominator = u.cacheAccounting === 'included' ? u.inputTokens :
      u.cacheAccounting === 'separate' ? u.inputTokens + u.cachedInputTokens + (u.cacheCreationTokens ?? 0) : 0;
    if (denominator > 0 && denominator >= u.cachedInputTokens) {
      hits += u.cachedInputTokens;
      eligible += denominator;
    }
  }
  const calls = rows.length;
  return { calls, inherited, totalTokens, reportedTokens, reconstructed, inputTokens, outputTokens,
    cachedInputTokens: hasRead ? cachedInputTokens : null, cacheCreationTokens: hasWrite ? cacheCreationTokens : null,
    thinkingTokens: hasThinking ? thinkingTokens : null,
    reported, partial, missing: calls - reported - partial, coverage: calls ? (reported + partial) / calls : null,
    failed, canceled, cacheHitRate: eligible ? hits / eligible : null, avgTtftMs: samples ? Math.round(ttft / samples) : null,
    activeSessions: sessions.size, activeAgents: agents.size, activeDays: days.size, lastActiveAt: lastActiveAt || null };
}

const dayMs = 86400000;
function shift(day: string, n: number) {
  return new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
}
export class InvalidAnalyticsQuery extends Error {}

export function analyticsQuery(p: URLSearchParams, now = Date.now()) {
  const choice = (name: string, options: string[]) => {
    const v = p.get(name) ?? options[0]!;
    if (!options.includes(v)) throw new InvalidAnalyticsQuery(name);
    return v;
  };
  const period = choice('period', ['7d','today','24h','30d','all','custom']);
  const scope = choice('scope', ['workspace','all']);
  const status = choice('status', ['', 'completed','failed','canceled']);
  const split = choice('split', ['agent','model','workspace']);
  const timeZone = p.get('tz') || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('sv-SE', { timeZone, year:'numeric', month:'2-digit', day:'2-digit',
      hour:'2-digit', hourCycle:'h23' });
  } catch { throw new InvalidAnalyticsQuery('tz'); }
  const local = (ts: number) => {
    const value = fmt.format(ts);
    return { day: value.slice(0,10), hour: Number(value.slice(-2)) };
  };
  const today = local(now).day;
  const from = period === 'custom' ? p.get('from') || '' : shift(today, period === '7d' ? -6 : period === '30d' ? -29 : 0);
  const to = period === 'custom' ? p.get('to') || '' : today;
  if ([from,to].some(d => !/^\d{4}-\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse(d)) || shift(d,0) !== d)
      || from > to) throw new InvalidAnalyticsQuery('date');
  const page = Number(p.get('page') ?? 1), pageSize = Number(p.get('pageSize') ?? 30);
  if (![page,pageSize].every(v => Number.isSafeInteger(v) && v > 0) || pageSize > 200) throw new InvalidAnalyticsQuery('page');
  const agent = p.get('agentId'), model = p.get('model')?.trim().toLowerCase(), workspace = p.get('workspaceId');
  const search = p.get('q')?.trim().toLowerCase();
  const hourly = period === 'today' || period === '24h' || (period === 'custom' && from === to);
  const matches = (r: AnalyticsRow) => (!agent || r.agentId === agent) && (!workspace || workspace === r.workspaceId)
    && (!model || modelKey(r.model) === model) && (!status || r.status === status)
    && (!search || [r.title,r.agentName,r.model,r.sessionId,r.workspaceName].some(v => v.toLowerCase().includes(search)));
  function select(rows: AnalyticsRow[], heatmap = false) {
    return rows.filter(matches)
      .map(r => ({ ...r, ...local(r.timestamp) }))
      .filter(r => heatmap || period === 'all' || (period === '24h' ? r.timestamp > now - dayMs && r.timestamp <= now :
        r.day >= from && r.day <= to))
      .sort((a,b) => b.timestamp - a.timestamp || a.workspaceId.localeCompare(b.workspaceId) || a.messageId.localeCompare(b.messageId));
  }
  return { scope, period, split, from, to, today, page, pageSize, hourly, select, matches, agent, local, now };
}
type Query = ReturnType<typeof analyticsQuery>;
function points(rows: Row[], q: Query) {
  const key = (r: {day:string;hour:number}) => q.hourly ? r.day + ' ' + String(r.hour).padStart(2,'0') : r.day;
  const groups = group(rows, key);
  if (q.period === '24h') {
    for (let i = 0; i <= 24; i++) {
      const k = key(q.local(q.now - i * 3600000));
      if (!groups.has(k)) groups.set(k, []);
    }
  } else if (q.hourly) {
    for (let hour = 0; hour < 24; hour++) {
      const k = key({day:q.from, hour});
      if (!groups.has(k)) groups.set(k, []);
    }
  } else if (q.period !== 'all' && Date.parse(q.to) - Date.parse(q.from) <= 366 * dayMs) {
    for (let d = q.from; d <= q.to; d = shift(d,1)) if (!groups.has(d)) groups.set(d, []);
  }
  return [...groups].sort(([a],[b]) => a.localeCompare(b)).map(([key, rs]) =>
    ({ key, calls: rs.length, totalTokens: rs.reduce((n,r) => n + tokens(r), 0) }));
}

export function buildAnalyticsSummary(source: AnalyticsRow[], members: Member[], q: Query) {
  const rows = q.select(source), byId = group(rows, r => r.agentId);
  const names = modelNames(source);
  const emptyReason = rows.length ? undefined : !source.length ? 'history' : source.some(q.matches) ? 'period' : 'filters';
  const roster = new Map(members.map(m => [m.id, { ...m, removed:false }]));
  for (const r of source) if (!roster.has(r.agentId)) roster.set(r.agentId, { id:r.agentId, name:r.agentName, removed:true });
  const agents = [...roster.values()];
  const hours = group(rows, r => String(r.hour));
  return { totals: totals(rows), totalAgents: agents.length, buckets: points(rows,q), emptyReason,
    filters: { agents, models: [...names.values()].sort(),
      workspaces: [...new Map(source.map(r => [r.workspaceId, r.workspaceName]))] },
    byAgent: agents.filter(a => !q.agent || a.id === q.agent).map(a => ({ ...a, ...totals(byId.get(a.id) ?? []) })),
    byModel: [...group(rows, r => modelKey(r.model))].map(([key,rs]) => ({ model: names.get(key)!, ...totals(rs) })).sort((a,b) => b.totalTokens-a.totalTokens),
    bySession: [...group(rows, sessionKey).values()].map(rs => {
      const {workspaceId,workspaceName,sessionId,title} = rs[0]!;
      return { workspaceId, workspaceName, sessionId, title, ...totals(rs) };
    }).sort((a,b) => b.totalTokens-a.totalTokens),
    byHour: Array.from({length:24}, (_,hour) => ({key:String(hour).padStart(2,'0'), ...totals(hours.get(String(hour)) ?? [])})) };
}

export function buildAnalyticsLedger(source: AnalyticsRow[], q: Query) {
  const rows = q.select(source), offset = (q.page - 1) * q.pageSize;
  const names = q.split === 'model' ? modelNames(source) : undefined;
  const groups = group(rows,r => q.split === 'workspace' ? r.workspaceId : names ? names.get(modelKey(r.model))! : r.agentId);
  return { totals: totals(rows), page:q.page, pageSize:q.pageSize, rows:rows.slice(offset, offset + q.pageSize),
    series: [...groups].map(([id,rs]) => ({ id, name: q.split === 'workspace' ? rs[0]!.workspaceName :
      q.split === 'model' ? id : rs[0]!.agentName, points: points(rs,q) })) };
}

export function buildAnalyticsHeatmap(source: AnalyticsRow[], q: Query) {
  const groups = group(q.select(source,true),r => r.day);
  const start = shift(q.today,-364 - (new Date(q.today).getUTCDay()+6)%7);
  return { days: Array.from({length:371}, (_,i) => {
    const day = shift(start,i), rows = groups.get(day) ?? [];
    return { day, future:day > q.today, calls:rows.length, totalTokens:rows.reduce((n,r) => n + tokens(r),0) };
  }) };
}

export function formatAnalyticsCsv(source: AnalyticsRow[], q: Query) {
  const cell = (value: unknown) => {
    const s = String(value ?? '');
    return '"' + (/^\s*[=+@-]|^[\t\r\n]/.test(s) ? "'" : '') + s.replaceAll('"','""') + '"';
  };
  const header = 'timestamp,workspaceId,workspaceName,sessionId,title,messageId,agentId,agentName,adapter,model,status,inherited,quality,totalTokens,reportedTokens,reconstructed,inputTokens,outputTokens,cachedInputTokens,cacheCreationTokens,thinkingTokens,durationMs,ttftMs,toolCount';
  return '\uFEFF' + [header, ...q.select(source).map(r => [new Date(r.timestamp).toISOString(), r.workspaceId, r.workspaceName,
    r.sessionId,r.title,r.messageId,r.agentId,r.agentName,r.adapter,r.model,r.status,r.inherited,r.usage?.quality ?? 'missing',
    r.usage?.totalTokens,r.usage?.reportedTokens,r.usage?.reconstructed,r.usage?.inputTokens,r.usage?.outputTokens,r.usage?.cachedInputTokens,r.usage?.cacheCreationTokens,
    r.usage?.thinkingTokens,r.durationMs,r.ttftMs,r.toolCount].map(cell).join(','))].join('\r\n');
}
