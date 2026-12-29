import { apiFetch, state, escapeAttr, SWATCH_COLORS, distro } from './state.js';
import { t, isEnglish } from './i18n.js';
import { resolveAgentVisual } from './visuals.js';
import { setTokenPopoverOpen } from './timeline.js';
import { selectWorkspace } from './workspaces.js';

const esc = escapeAttr;
const num = n => n == null ? '—' : n.toLocaleString();
const pct = n => n == null ? '—' : (100*n).toFixed(1) + '%';
const tokenValue = a => a.calls && a.missing === a.calls ? '—' : num(a.totalTokens);
const date = n => n ? new Date(n).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'}) : '—';
const compact = n => n == null ? '—' : new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1}).format(n);
const statuses = {completed:'已完成',failed:'失败',canceled:'已取消'};
const grades = {reported:'已上报',partial:'部分上报',missing:'未上报'};
const tabs = {overview:'概览',requests:'明细与趋势',sessions:'会话与时段'};
const color = id => {
  const c = resolveAgentVisual(id)?.color;
  return /^#[a-f0-9]{6}$/i.test(c) ? c : SWATCH_COLORS[0];
};
const dot = c => `<i class="an-dot" style="background:${c}"></i>`;
function table(head,rows) {
  return `<div class="an-scroll"><table><thead><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('') || `<tr><td colspan="${head.length}">${t('此范围内没有记录')}</td></tr>`}</tbody></table></div>`;
}
const row = cells => `<tr>${cells.map(c=>`<td>${c}</td>`).join('')}</tr>`;
const jump = r => `<button class="an-link" data-room="${esc(r.sessionId)}" data-ws="${esc(r.workspaceId)}" title="${esc(r.title)}">${esc(r.title)}</button>`;
function panel(title,html,tools='') {
  return `<section><header><h3>${t(title)}</h3>${tools}</header>${html}</section>`;
}
// Older servers offer case-sensitive variants. Prefer the spelling with activity in this view.
function modelOptions(summary, selected) {
  const models = new Map();
  const calls = new Map(summary.byModel.map(m => [m.model, m.calls]));
  for (const name of summary.filters.models) {
    const key = name.trim().toLowerCase();
    const prev = models.get(key);
    if (!prev || name === selected || (prev !== selected && (
      (calls.get(name) || 0) > (calls.get(prev) || 0) ||
      (name === key && !calls.get(prev))))) models.set(key, name);
  }
  return [...models.values()];
}

function emptyMessage(s) {
  if (s.totals.calls || s.skippedWorkspaces || s.invalid) return '';
  if (s.emptyReason === 'history') return `<p role="status">${t('当前工作区范围尚无成员回复。')}</p>`;
  return `<div class="an-empty" role="status">
    ${s.emptyReason === 'period' ? t('所选时段没有匹配的回合，其他时段有记录。') : t('没有同时满足当前筛选条件的回合。')}
    ${s.emptyReason === 'period' ? `<button data-action="all-time">${t('查看全部时间')}</button>` : ''}
    <button data-action="clear">${t('清除全部筛选')}</button>
  </div>`;
}

function summaryCards(s) {
  const a=s.totals;
  const legacy = a.reportedTokens == null;
  const card = (label,value,detail) => `<div><span>${t(label)}</span><strong>${value}</strong><small>${detail}</small></div>`;
  return `<div class="an-cards">
    ${card(legacy ? '总 Token' : '处理 Token（含缓存）',tokenValue(a),`${t('输入')} ${compact(a.inputTokens)} · ${t('输出')} ${compact(a.outputTokens)}${legacy ? '' : `<br>${t('上报 Token')} ${a.calls && a.missing===a.calls?'—':num(a.reportedTokens)}`}`)}
    ${card('活跃成员',`${a.activeAgents} / ${s.totalAgents}`,`${a.activeSessions} ${t('活跃会话')} · ${a.calls} ${t('回合')}`)}
    ${card('缓存命中率',pct(a.cacheHitRate),`${t('读取')} ${compact(a.cachedInputTokens)} · ${t('写入')} ${compact(a.cacheCreationTokens)}`)}
    ${card('用量覆盖率',pct(a.coverage),`${t('部分上报')} ${a.partial} · ${t('未上报')} ${a.missing}`)}
    </div>
    <p>${legacy ? t('旧版服务仅显示原统计总量，可能未包含缓存读取。重启服务后可查看新口径。') : t('处理量计入单列的缓存读取，已包含的部分不重复相加。计费以服务商为准。')}
    ${a.reconstructed ? t('旧版 AGY 估算回合')+' '+a.reconstructed : ''}</p>`;
}

// All series share the same bucket keys. Empty buckets are zeroes, including for sparse all-time data.
function chart(series,metric,line=false,interactive=true) {
  const keys = [...new Set(series.flatMap(s=>s.points.map(p=>p.key)))].sort();
  if (!keys.length) return `<p>${t('此范围内没有记录')}</p>`;
  const data = series.map(s=>new Map(s.points.map(p=>[p.key,p[metric]])));
  const values = keys.map(k=>data.map(m=>m.get(k) || 0));
  const max = values.reduce((v,vs)=>Math.max(v,line ? Math.max(...vs) : vs.reduce((n,x)=>n+x,0)),1);
  const step = Math.max(14, (keys.length<=8 ? 480 : 920)/keys.length), width = step*keys.length;
  const x = i=>(i+.5)*step, h = n=>n/max*130;
  let bars='', marks='', labels='';
  values.forEach((vs,i)=>{
    let y=144;
    const k=keys[i], day=k.slice(0,10);
    vs.forEach((v,j)=>{
      if(!v) return;
      y-=h(v);
      bars+=line ? `<circle cx="${x(i)}" cy="${144-h(v)}" r="3" fill="${series[j].color}"/>`
        : `<rect x="${x(i)-Math.min(31,step*.36)}" y="${y}" width="${Math.min(62,step*.72)}" height="${h(v)}" rx="2" fill="${series[j].color}"/>`;
    });
    const hint=esc(k+' · '+vs.map((v,j)=>series[j].name+' '+num(v)).join(' / '));
    marks+=`<rect class="an-hit" x="${i*step}" width="${step}" height="150" ${interactive ? `role="button" tabindex="0" data-day="${day}"` : ''} aria-label="${hint}"><title>${hint}</title></rect>`;
    if(i%Math.ceil(60/step)===0) labels+=`<text x="${Math.max(20,x(i))}" y="168">${k.length>10?k.slice(-2)+':00':k.length===10?k.slice(5):k}</text>`;
  });
  if(line) series.forEach((s,j)=>{
    bars+=`<polyline fill="none" stroke="${s.color}" stroke-width="2" points="${values.map((vs,i)=>x(i)+','+(144-h(vs[j]))).join(' ')}"/>`;
  });
  return `<div class="an-legend">${series.map(s=>`<span>${dot(s.color)}${esc(s.name)}</span>`).join('')}<small>${t('峰值')} ${num(values.some(vs=>vs.some(Boolean))?max:0)}</small></div>
    <div class="an-scroll"><svg class="an-chart" viewBox="0 0 ${width} 176" style="min-width:${keys.length<=8?0:Math.max(560,keys.length*14)}px">
    ${[14,79,144].map(y=>`<path d="M0 ${y}h${width}" stroke="var(--border-dim)"/>`).join('')}${bars}${labels}${marks}</svg></div>`;
}
function heatmap(days,metric) {
  const max = Math.max(1,...days.map(d=>d[metric]));
  return `<div class="an-scroll"><svg class="an-heat" viewBox="0 0 958 143" aria-label="${t('近 53 周')}">
    ${days.map(({day,future,...v},i)=>{
      if(future) return '';
      const x=35+17*Math.floor(i/7),y=22+i%7*17;
      const hint=esc(day+' · '+num(v[metric]));
      return `${i%7===0 && +day.slice(-2)<=7?`<text x="${x+7}" y="13">${day.slice(5,7)}</text>`:''}
        ${i<7&&i%2===0?`<text x="14" y="${y+11}">${new Date(day+'T00:00:00').toLocaleDateString(isEnglish()?'en':'zh',{weekday:'short'})}</text>`:''}
        <rect data-day="${day}" role="button" tabindex="${i===0?0:-1}" aria-label="${hint}" x="${x}" y="${y}" width="14" height="14" rx="3"
          fill="${v[metric]?'var(--accent-sky)':'var(--bg-elevated)'}" fill-opacity="${v[metric]? .22+.78*Math.sqrt(v[metric]/max):1}"><title>${hint}</title></rect>`;
    }).join('')}</svg></div>`;
}
function overview(s,sort,metric) {
  const legacy = s.totals.reportedTokens == null;
  const memberRows = [...s.byAgent].sort((a,b)=>(b[sort]||0)-(a[sort]||0)).map(a=>{
    const share=s.totals.totalTokens?a.totalTokens/s.totals.totalTokens:0;
    return row([`<button class="an-link" data-agent="${esc(a.id)}">${dot(color(a.id))}${esc(a.name)}${a.removed?' · '+t('已移除'):''}</button>`,
      tokenValue(a),...(legacy ? [] : [a.calls && a.missing===a.calls?'—':num(a.reportedTokens)]),num(a.cachedInputTokens),`<span class="an-share" style="--pct:${100*share}%">${pct(share)}</span>`,a.calls,a.activeSessions,
      a.activeDays,date(a.lastActiveAt),pct(a.calls?a.failed/a.calls:null),pct(a.calls?a.canceled/a.calls:null),pct(a.coverage),num(a.avgTtftMs)]);
  });
  const sortable=(key,label)=>`<button data-sort="${key}">${t(label)}${key===sort?' ↓':''}</button>`;
  return panel('用量趋势',chart([{name:metric==='calls'?t('回合'):'Token',points:s.buckets,color:'var(--accent-sky)'}],metric))
    +panel('成员活跃度',table([t('成员'),sortable('totalTokens',legacy ? '总 Token' : '处理 Token'),...(legacy ? [] : [sortable('reportedTokens','上报 Token')]),t('缓存读取'),t('占比'),sortable('calls','回合'),
      sortable('activeSessions','参与会话'),sortable('activeDays','活跃天数'),sortable('lastActiveAt','最近活跃'),
      t('失败率'),t('取消率'),t('覆盖率'),t('首字均值 (ms)')],memberRows))
    +panel('模型分布',table([t('模型'),'Token',t('回合'),t('输入'),t('输出'),t('推理'),t('缓存命中率')],
      s.byModel.map(m=>row([`<button class="an-link" data-model="${esc(m.model||'—')}">${esc(m.model||'—')}</button>`,tokenValue(m),m.calls,
        num(m.inputTokens),num(m.outputTokens),num(m.thinkingTokens),pct(m.cacheHitRate)]))));
}
function sessions(s,metric) {
  const top = rs=>rs.slice(0,6).map(r=>`<div class="an-rank">${jump(r)}<small>${tokenValue(r)} TOK · ${r.calls} ${t('回合')}</small></div>`).join('')||t('此范围内没有记录');
  return panel('24 小时活跃分布',chart([{name:metric==='calls'?t('回合'):'Token',points:s.byHour,color:'var(--accent-cyan)'}],metric,false,false))
    +`<div class="an-pair">${panel('用量最高',top(s.bySession))}${panel('回合最多',top([...s.bySession].sort((a,b)=>(b.calls-b.inherited)-(a.calls-a.inherited))))}</div>`
    +panel('会话清单',table([t('会话'),t('工作区'),'Token',t('回合'),t('继承回合'),t('活跃成员'),t('最近活跃'),t('覆盖率')],
      s.bySession.map(r=>row([jump(r),esc(r.workspaceName),tokenValue(r),r.calls,r.inherited,r.activeAgents,date(r.lastActiveAt),pct(r.coverage)]))));
}
function requests(ledger,heat,metric,line,split,select) {
  const series=ledger.series.map((s,i)=>({...s,color:split==='agent'?color(s.id):SWATCH_COLORS[i%SWATCH_COLORS.length]}));
  const pages=Math.max(1,Math.ceil(ledger.totals.calls/ledger.pageSize));
  return panel('近 53 周',heatmap(heat.days,metric),`<small>${t('按成员、模型和状态筛选，点击日期查看当天')}</small>`)
    +panel('拆分趋势',chart(series,metric,line),select('split','拆分维度',[['agent','成员'],['model','模型'],['workspace','工作区']])
      +`<button data-action="chart">${t(line?'切换柱图':'切换折线')}</button>`)
    +panel('回合明细',table([t('时间'),t('成员'),t('模型'),t('状态'),'Token',t('用量来源'),t('会话')],ledger.rows.map(r=>{
      const u=r.usage;
      return row([date(r.timestamp),esc(r.agentName),esc(r.model||'—'),t(statuses[r.status]),
        `<details><summary>${num(u?.totalTokens)}</summary><div>${[
          ['上报 Token',num(u?.reportedTokens)],['适配器',esc(r.adapter||'—')],['输入',num(u?.inputTokens)],['输出',num(u?.outputTokens)],['缓存读取',num(u?.cachedInputTokens)],
          ['缓存写入',num(u?.cacheCreationTokens)],['推理',num(u?.thinkingTokens)],['工具调用',num(r.toolCount)],
          ['耗时 (ms)',num(r.durationMs)],['首字 (ms)',num(r.ttftMs)],['工作区',esc(r.workspaceName)]
        ].map(([k,v])=>`${t(k)} ${v}`).join('<br>')}</div></details>`,t(grades[u?.quality||'missing'])+(u?.reconstructed?' · '+t('历史估算'):'')+(r.inherited?' · '+t('继承历史'):''),jump(r)]);
    }))+`<footer><button data-page="-1" ${ledger.page<=1?'disabled':''}>${t('上一页')}</button>${ledger.page} / ${pages}
      <button data-page="1" ${ledger.page>=pages?'disabled':''}>${t('下一页')}</button></footer>`,
    `<button data-action="csv">${t('导出 CSV')}</button>`);
}

export function bindAnalytics(){
  const dialog=document.querySelector('#analytics-dialog');
  const launch=document.querySelector('#btn-analytics');
  const params={scope:'workspace',period:'7d',page:1,split:'agent',tz:Intl.DateTimeFormat().resolvedOptions().timeZone};
  let tab='overview',sort='totalTokens',metric='totalTokens',line=false;
  let controller, snapshot, restoreFocus, summary, ledger, heat;
  function select(key,label,options,translate=true) {
    return `<select aria-label="${t(label)}" name="${key}">${options.map(([v,title])=>
      `<option value="${esc(v)}" ${(params[key]||'')===v?'selected':''}>${esc(translate||!v?t(title):title)}</option>`).join('')}</select>`;
  }
  function render() {
    const filters=summary?.filters;
    const models=filters ? modelOptions(summary,params.model) : [];
    const scope=state.workspacesEnabled?[['workspace','当前工作区'],['all','当前环境全部工作区']]:[['workspace','当前工作区']];
    const focused=document.activeElement;
    const focusKey=focused?.name;
    const activeButton = focused?.closest('button');
    const focusTab=activeButton?.dataset.tab;
    const focusAction=activeButton?.dataset.action;
    const focusSort=activeButton?.dataset.sort;
    const scroll=dialog.querySelector('main')?.scrollTop||0;
    dialog.innerHTML=`<header class="an-head"><h2 id="analytics-title">${t('活跃与用量')}</h2>
      <small>${esc(distro||state.workspaceName)} · ${esc(params.tz)}</small>
      <button data-action="refresh">${t('刷新')}</button><button data-action="close" aria-label="${t('关闭')}">×</button></header>
      <nav>${Object.entries(tabs).map(([id,label])=>`<button data-tab="${id}" aria-pressed="${tab===id}">${t(label)}</button>`).join('')}</nav>
      <main><div class="an-filters">${select('scope','统计范围',scope)}
      ${select('period','时间范围',[['today','今天'],['24h','最近 24 小时'],['7d','近 7 天'],['30d','近 30 天'],['all','全部时间'],['custom','自定义']])}
      ${params.period==='custom'?['from','to'].map(k=>`<input type="date" name="${k}" aria-label="${t(k==='from'?'开始日期':'结束日期')}" value="${esc(params[k]||'')}">`).join(''):''}
      ${filters?select('agentId','成员',[['','全部成员'],...filters.agents.map(a=>[a.id,a.name])],false)
        +select('model','模型',[['','全部模型'],...models.map(m=>[m,m])],false)
        +select('status','状态',[['','全部状态'],...Object.entries(statuses)])
        +(params.scope==='all'?select('workspaceId','工作区',[['','全部工作区'],...filters.workspaces],false):''):''}
      <input type="search" name="q" placeholder="${t('搜索会话、成员或模型')}" aria-label="${t('搜索会话、成员或模型')}" value="${esc(params.q||'')}">
      <button data-action="reset">${t('重置筛选')}</button>
      <button data-action="metric">${metric==='calls'?t('回合'):'Token'} ⇄</button></div>
      <p class="an-notice" role="status"></p>
      ${filters && models.length < filters.models.length ? `<p>${t('旧版服务区分模型名大小写，重启服务后可合并历史用量。')}</p>` : ''}
      ${summary?emptyMessage(summary)+summaryCards(summary)+
        (tab==='overview'?overview(summary,sort,metric):tab==='sessions'?sessions(summary,metric):ledger&&heat?requests(ledger,heat,metric,line,params.split,select):'')+
        `<p>${t('仅统计留存的成员回复，分支去重。覆盖率含部分上报，缓存命中率仅使用口径明确的完整样本。')}</p>`:''}</main>`;
    if(summary && (summary.skippedWorkspaces||summary.invalid)) notice(`${t('部分结果')} · ${t('跳过工作区')} ${summary.skippedWorkspaces} · ${t('无效记录')} ${summary.invalid}`);
    const target=focusKey?dialog.querySelector(`[name="${CSS.escape(focusKey)}"]`):focusTab?dialog.querySelector(`[data-tab="${focusTab}"]`):null;
    const replacement=target || (focusAction && dialog.querySelector('[data-action="'+focusAction+'"]'))
      || (focusSort && dialog.querySelector('[data-sort="'+focusSort+'"]'));
    if(replacement) replacement.focus({preventScroll:true});
    else if(dialog.open && !dialog.contains(document.activeElement)) dialog.querySelector('nav [aria-pressed=true]').focus({preventScroll:true});
    dialog.querySelector('main').scrollTop=scroll;
  }
  function notice(text) { dialog.querySelector('.an-notice').textContent=text; }
  function key() { return JSON.stringify([state.workspaceId,state.sessionId,state.epoch]); }
  async function load(resetPage=true, changed='') {
    if(resetPage) params.page=1;
    controller?.abort();
    controller=new AbortController();
    const signal=controller.signal;
    const fetchData = query => {
      const search = new URLSearchParams(query);
      const get = endpoint => apiFetch('/api/analytics/' + endpoint + '?' + search, {signal});
      return Promise.all([get('summary'), ...(tab==='requests' ? [get('requests'),get('heatmap')] : [])]);
    };
    if(params.period==='custom'&&(!params.from||!params.to||params.from>params.to)) {
      dialog.querySelectorAll('main > :not(.an-filters,.an-notice)').forEach(element=>element.remove());
      notice(t('请选择有效的日期范围'));
      return;
    }
    notice(t('正在汇总用量…'));
    try {
      let results = await fetchData(params);
      if (signal.aborted) return;
      let cleared = '';
      // Keep a valid intersection. Relax only the older selection, and only if it restores rows.
      const other = changed === 'model' ? 'agentId' : changed === 'agentId' ? 'model' : '';
      if (other && params.agentId && params.model && results[0].totals.calls === 0 &&
          !results[0].skippedWorkspaces && !results[0].invalid) {
        const next = {...params};
        delete next[other];
        const alternative = await fetchData(next);
        if (signal.aborted) return;
        if (alternative[0].totals.calls > 0) {
          results = alternative;
          cleared = other;
        }
      }
      if (snapshot!==key()) {dialog.close();return;}
      if (cleared) delete params[cleared];
      [summary,ledger,heat]=results;
      render();
      if (cleared) notice(t(cleared === 'agentId' ? '组合无匹配，已清除成员筛选。' : '组合无匹配，已清除模型筛选。'));
    } catch(e) {
      if(!signal.aborted) {
        dialog.querySelectorAll('main > :not(.an-filters,.an-notice)').forEach(element=>element.remove());
        notice(e.message);
      }
    }
  }
  function open(trigger) {
    if(dialog.open) return;
    restoreFocus=trigger;
    snapshot=key();
    setTokenPopoverOpen(false);
    tab='overview';
    summary=ledger=heat=null;
    if(!state.workspacesEnabled) params.scope='workspace';
    delete params.workspaceId;
    render();
    dialog.showModal();
    void load();
  }
  launch.addEventListener('click',()=>open(launch));
  document.querySelector('#token-popover').addEventListener('click',e=>{
    if(e.target.closest('[data-open-analytics]')) open(document.querySelector('#btn-token-breakdown'));
  });
  dialog.addEventListener('close',()=>{
    controller?.abort();
    if(snapshot===key()) restoreFocus?.focus({preventScroll:true});
  });
  dialog.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.isComposing) return;
    const day=e.target.closest('[data-day]');
    if(!day) return;
    if(['Enter',' '].includes(e.key)) {e.preventDefault();day.dispatchEvent(new MouseEvent('click',{bubbles:true}));}
    if(day.closest('.an-heat')&&e.key.startsWith('Arrow')) {
      e.preventDefault();
      const cells=[...day.parentNode.querySelectorAll('[data-day]')];
      const next=cells[cells.indexOf(day)+({ArrowUp:-1,ArrowDown:1,ArrowLeft:-7,ArrowRight:7}[e.key])];
      if(next){day.setAttribute('tabindex','-1');next.setAttribute('tabindex','0');next.focus();}
    }
  });
  dialog.addEventListener('change',e=>{
    const {name,value}=e.target;
    if(!name) return;
    if(name==='q') {
      params.q=value;
      void load();
      return;
    }
    params[name]=value;
    if(name==='scope') {delete params.workspaceId;delete params.agentId;delete params.model;}
    if(name==='period'&&value==='custom') {
      const now=new Date();
      params.from=params.to=new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
    }
    render();
    void load(true,name);
  });
  dialog.addEventListener('click',async e=>{
    if(e.target===dialog) {
      const b=dialog.getBoundingClientRect();
      if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom) dialog.close();
      return;
    }
    const btn=e.target.closest('button,[data-day]');
    if(!btn||btn.disabled) return;
    const d=btn.dataset;
    if(d.action==='close'||snapshot!==key()) {dialog.close();return;}
    if(d.action==='metric'){metric=metric==='calls'?'totalTokens':'calls';render();return;}
    if(d.action==='chart'){line=!line;render();return;}
    if(d.sort){sort=d.sort;render();return;}
    if(d.action==='csv') {
      try {
        const csv=await apiFetch('/api/analytics/requests.csv?'+new URLSearchParams(params),{signal:controller.signal});
        if(snapshot!==key()||!dialog.open) return;
        const link=document.createElement('a');
        link.download='stormic-usage.csv';
        link.href=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      } catch(err){if(err.name!=='AbortError') notice(err.message);}
      return;
    }
    if(d.room) {
      try {
        if(d.ws!==state.workspaceId) await selectWorkspace(d.ws,d.room);
        else if(d.room!==state.sessionId) await apiFetch(`/api/sessions/${encodeURIComponent(d.room)}/load`,{method:'POST',body:JSON.stringify({workspaceId:d.ws})});
        dialog.close();
      } catch(err){notice(err.message);}
      return;
    }
    if(d.page){params.page+=Number(d.page);void load(false);return;}
    if(d.action==='all-time') params.period='all';
    if(d.action==='reset'||d.action==='clear'){
      for(const k of ['q','agentId','model','status','workspaceId','from','to']) delete params[k];
      params.period=d.action==='clear'?'all':'7d';
    }
    if(d.tab) tab=d.tab;
    if(d.agent||d.model||d.day) {
      tab='requests';
      if(d.agent) params.agentId=d.agent;
      if(d.model) params.model=d.model;
      if(d.day) {params.period='custom';params.from=params.to=d.day;}
    }
    render();
    dialog.querySelector('main').scrollTop=0;
    void load(true, d.agent ? 'agentId' : d.model ? 'model' : '');
  });
}
