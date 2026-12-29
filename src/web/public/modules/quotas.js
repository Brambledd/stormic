import { apiFetch, escapeAttr as esc } from './state.js';
import { isEnglish } from './i18n.js';

const lang = (zh, en) => isEnglish() ? en : zh;
const byId = id => document.getElementById(id);
let data, busy = false, failed = false, timer, pendingReads = 0;
const percent = n => Number(n.toFixed(2)) + '%';
const left = w => Date.parse(w.resetsAt) <= Date.now() ? null : w.remaining;

function resetLabel(w) {
  const time = Date.parse(w.resetsAt);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.ceil((time - Date.now()) / 60000);
  if (minutes <= 0) return lang('等待更新','Awaiting update');
  const days = Math.floor(minutes/1440), hours = Math.floor(minutes/60)%24;
  const duration = days ? days+'d '+hours+'h' : (hours ? hours+'h ' : '') + minutes%60+'m';
  return lang(duration+' 后重置','Resets in '+duration);
}

function windowRow(w) {
  const n = left(w);
  const name = isEnglish() ? w.name : w.name.replace(/^5 hours/,'5 小时').replace(/^(Weekly|7 days)/,'每周');
  const value = w.unlimited ? lang('不限','Unlimited') : w.text || (n === null ? lang('未知','Unknown') : lang('剩余 ','Left ')+percent(n));
  const details = [n === null ? '' : lang('已用 ','Used ')+percent(100-n), w.display, resetLabel(w)];
  return `<div class="quota-window">
    <div>${esc([w.group,name].filter(Boolean).join(' · '))}<b class="${n !== null && n < 20 ? 'quota-low' : ''}">${esc(value)}</b></div>
    ${n === null ? '' : '<progress max="100" value="'+n+'" aria-label="'+esc(value)+'"></progress>'}
    <small>${esc(details.filter(Boolean).join(' · '))}</small>
  </div>`;
}

export function renderQuotas() {
  const btn = byId('btn-quotas'), panel = byId('quota-panel');
  const title = lang('订阅额度','Quotas');
  btn.querySelector('span').textContent = byId('quota-title').textContent = title;
  const accounts = data?.accounts || [];
  const values = accounts.flatMap(a => a.windows.map(left)).filter(Number.isFinite);
  const min = Math.min(...values);
  const badge = btn.querySelector('strong');
  badge.textContent = values.length ? percent(min) : '—';
  badge.classList.toggle('quota-low', min < 20);
  btn.title = accounts.map(a => {
    const nums = a.windows.map(left).filter(Number.isFinite);
    return a.name+' · '+(nums.length ? lang('最低剩余 ','Min left ')+percent(Math.min(...nums)) : '—');
  }).join('\n');
  const refresh = byId('quota-refresh');
  refresh.disabled = busy;
  refresh.textContent = busy ? lang('读取中…','Loading…') : lang('刷新','Refresh');
  panel.querySelector('[popovertarget]').ariaLabel = lang('关闭','Close');
  byId('quota-list').innerHTML = accounts.map((a,i) => {
    const same = accounts.filter(b => b.name === a.name);
    const label = a.label || (same.length > 1 ? '#'+(same.indexOf(a)+1) : '');
    const at = Date.parse(a.asOf);
    const when = Number.isFinite(at) ? new Date(at).toLocaleString() : '';
    return `<article><strong>${esc([a.name,label,a.plan].filter(Boolean).join(' · '))}</strong>
      ${a.balance ? '<div>'+esc(a.balance)+'</div>' : ''}
      ${a.windows.map(windowRow).join('')}
      ${when ? '<small>'+lang('记录时间 ','Recorded ')+esc(when)+'</small>' : ''}</article>`;
  }).join('') || (busy ? '' : '<article>'+lang('暂无可用额度记录','No quota data available')+'</article>');
  byId('quota-status').textContent = failed ? lang('读取失败，请稍后重试','Could not update. Try again later.')
    : busy || data?.pending ? lang('正在更新…','Updating…')
    : data?.source === 'CLI' ? lang('本机 CLI 记录 · 可能有延迟','Local CLI records · May be delayed')
    : lang('来源于本机 Alma','Provided by local Alma');
}

export function scheduleQuotaRead(delay = 3000) {
  clearTimeout(timer);
  timer = setTimeout(() => read(), delay);
}

async function read(refresh = false) {
  if (busy || document.hidden) return;
  busy = true;
  renderQuotas();
  try {
    data = await apiFetch('/api/subscription-quotas', {method:refresh ? 'POST' : 'GET'});
    failed = false;
    if (!data.pending) pendingReads = 0;
    else if (++pendingReads <= 4) scheduleQuotaRead(5000);
  } catch (error) {
    failed = true;
    if (error.status === 403) byId('btn-quotas').hidden = true;
  } finally {
    busy = false;
    renderQuotas();
  }
}

export function bindQuotas() {
  const panel = byId('quota-panel');
  panel.addEventListener('toggle', () => {
    if (panel.matches(':popover-open')) {
      const rect = byId('btn-quotas').getBoundingClientRect();
      panel.style.bottom = Math.max(10, innerHeight-rect.top+4)+'px';
      read();
    }
  });
  byId('quota-refresh').onclick = () => read(true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) read(); });
  setInterval(() => read(), 60000);
  read();
}
