import { isEnglish, t } from './i18n.js';
import { apiFetch, scopeKey, state, toast } from './state.js';

const panel = document.getElementById('panel-memory');
const list = document.getElementById('memory-items');
const search = document.getElementById('memory-search');
const dialog = document.getElementById('memory-dialog');
const form = document.getElementById('memory-form');
const endpoint = '/api/memory/entries';
const kinds = { decision: '决策', constraint: '约束', lesson: '经验', dead_end: '死胡同' };
const statuses = { active: '已确认', candidate: '待确认', superseded: '已替代', retired: '已停用' };
let ticket = 0, offset = 0, owner, timer;
const identity = () => JSON.stringify([scopeKey(), state.executionRootId, state.epoch]);

function element(parent, tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}
function button(parent, text, fn) {
  const b = element(parent, 'button', text);
  b.type = 'button';
  b.className = 'mini-link';
  b.onclick = fn;
  return b;
}

async function mutate(action, item, data = {}, requestId = crypto.randomUUID?.() ?? String(Date.now()) + Math.random().toString(16).slice(2)) {
  const res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify({
    action, id: item?.id, revision: item?.revision, requestId, ...data,
    workspaceId: state.workspaceId, sessionId: state.sessionId, root: state.executionRootId,
  }) });
  refreshMemories(true);
  return res;
}

export async function quickSaveMemory(message, selected) {
  if (state.strictBlind) return toast(t('严格盲发期间暂停记忆管理'), 'error');
  const initial = identity();
  const raw = String(selected || message?.content || '').trim();
  if (!raw) return;
  if (raw.length > 1200) return editEntry('create', undefined, message, raw);
  const content = raw;
  try {
    const res = await mutate('create', undefined, {
      type: 'decision',
      content,
      reason: '',
      topics: [],
      files: [],
      pinned: false,
      messageId: message?.id,
    });
    if (identity() !== initial) return;
    const saved = res?.entry;
    const actions = [];
    if (saved) {
      actions.push({
        label: t('编辑'),
        onClick: () => { if (identity() === initial) editEntry('edit', saved); },
      });
      actions.push({
        label: t('撤回'),
        onClick: async () => {
          if (identity() !== initial) return;
          try {
            await mutate('retire', saved);
            toast(t('已撤回刚存入的记忆'));
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      });
    }
    toast(t('已收进项目记忆（决策）'), 'info', { actions });
  } catch (err) {
    if (identity() === initial) toast(err.message, 'error');
  }
}

export function rememberDeadEnd(content, reason, files, ref) {
  editEntry('create', { type: 'dead_end', content, reason, topics: [], files: files.slice(0, 12),
    deadEndRef: { sessionId: state.sessionId, ...ref } });
}

const say = (zh, en) => isEnglish() ? en : zh;
const condition = entry => entry.appliesWhen
  ? entry.appliesWhen.dimension + ' = ' + entry.appliesWhen.value
  : say('通用', 'All contexts');

function decisionReview(item, initial, changed) {
  const box = document.createElement('fieldset');
  box.className = 'decision-review';
  form.querySelector('textarea[name=content]').parentElement.after(box);
  element(box, 'legend', say('与现行决定对照', 'Compare with an active decision'));
  function control(parent, tag, name, text) {
    const node = element(element(parent, 'label', text), tag, '');
    node.name = name;
    return node;
  }
  const target = control(box, 'select', 'decisionTarget', say('关联决定', 'Related decision'));
  const summary = element(box, 'p', '');
  const mode = control(box, 'select', 'resolution', say('处理方式', 'Resolution'));
  mode.add(new Option(say('请选择…', 'Choose…'), ''));
  mode.add(new Option(say('替代原决定', 'Replace previous decision'), 'supersede'));
  mode.add(new Option(say('按条件共存', 'Keep both with conditions'), 'coexist'));
  const pair = element(box, 'div', '');
  const dimension = control(pair, 'input', 'dimension', say('区分条件', 'Condition'));
  const before = control(pair, 'input', 'oldValue', say('原决定适用于', 'Previous applies to'));
  const after = control(pair, 'input', 'newValue', say('新决定适用于', 'New applies to'));
  before.placeholder = say('例如测试', 'e.g. test');
  after.placeholder = say('例如生产', 'e.g. production');
  const hint = element(box, 'small', '');
  hint.setAttribute('aria-live', 'polite');
  const records = new Map();
  let ready = false;
  function select() {
    const prior = records.get(target.value);
    mode.value = '';
    dimension.value = prior?.appliesWhen?.dimension || item.appliesWhen?.dimension || say('环境', 'environment');
    before.value = prior?.appliesWhen?.value || '';
    after.value = item.appliesWhen?.value || '';
    summary.textContent = prior ? [condition(prior), 'v' + prior.revision, prior.content, prior.reason].filter(Boolean).join(' · ') : '';
    summary.hidden = !prior;
    changed();
  }
  const valid = v => v && v.length <= 64 && !['*','all','通用','unknown','未知','待定','不详','tbd','unset'].includes(v.toLowerCase());
  function read() {
    box.hidden = form.elements.kind.value !== 'decision';
    if (box.hidden) return {};
    const prior = records.get(target.value);
    mode.parentElement.hidden = !prior;
    pair.hidden = !prior || mode.value !== 'coexist';
    hint.textContent = '';
    if (!ready || !target.value) return null;
    if (!prior) return {};
    if (!mode.value) return null;
    const data = { targetId:prior.id, targetRevision:prior.revision, resolution:mode.value };
    if (prior.decisionKey) data.decisionKey = prior.decisionKey;
    if (!pair.hidden) {
      const [d,a,b] = [dimension,before,after].map(node => node.value.trim());
      if (!valid(d) || !valid(a) || !valid(b) || a.toLowerCase() === b.toLowerCase()) {
        hint.textContent = say('请填写同一条件下两个不同的明确取值，每项最多 64 字。', 'Enter two distinct, specific values for one condition, up to 64 characters each.');
        return null;
      }
      data.targetAppliesWhen = {dimension:d,value:a};
      data.appliesWhen = {dimension:d,value:b};
    } else {
      hint.textContent = say('原决定将归档，新决定将在下次请求生效。', 'The old decision will be archived. The new one applies on the next request.');
    }
    return data;
  }
  target.onchange = select;
  const current = () => box.isConnected && identity() === initial && !state.strictBlind;
  target.add(new Option(say('正在核对…','Checking…'), ''));
  (async () => {
    for (let start = 0; ; ) {
      const data = await apiFetch(endpoint + '?targets=active&offset=' + start);
      if (!current()) return;
      for (const entry of data.entries) {
        if (entry.type === 'decision' && entry.status === 'active' && !entry.stale) records.set(entry.id,entry);
      }
      start += data.entries.length;
      if (!data.entries.length || start >= data.total) break;
    }
    const matches = [...records.values()].filter(e => item.decisionKey && e.decisionKey === item.decisionKey);
    target.replaceChildren(new Option(say('请选择相关决定…','Choose a decision…'), ''));
    if (!matches.length) target.add(new Option(say('独立的新决定','New independent decision'), 'new'));
    for (const entry of matches.length ? matches : records.values()) {
      target.add(new Option(entry.content.slice(0,80) + ' · ' + condition(entry), entry.id));
    }
    if (!records.size) target.value = 'new';
    if (matches.length === 1) target.value = matches[0].id;
    ready = true;
    select();
  })().catch(err => {
    if (current()) target.replaceChildren(new Option(err.message, ''));
  });
  return read;
}

export function editEntry(action, item, message, selected) {
  if (state.strictBlind || dialog.open) return;
  const initial = identity();
  const fields = form.elements;
  const error = form.querySelector('[role=alert]');
  const submit = form.querySelector('[type=submit]');
  document.getElementById('memory-heading').textContent =
    { create: t('新增记忆'), replace: t('替代原记忆'), edit: t('编辑记忆'), confirm: t('确认候选') }[action];
  document.getElementById('memory-context').textContent =
    (state.executionRootId === 'primary' ? t('当前项目主目录') : t('仅当前独立工作树')) +
    (action === 'replace' ? t(' · 保存后原条目失效') : t(' · 保存后可供其他讨论室召回'));
  fields.kind.value = item?.type || 'decision';
  fields.kind.disabled = item?.type === 'decision' && action !== 'create';
  fields.content.value = selected || message?.content || item?.content || '';
  fields.reason.value = item?.reason || '';
  fields.topics.value = item?.topics.join('，') || '';
  fields.files.value = item?.files.join('\n') || '';
  fields.pinned.checked = !!item?.pinned;
  fields.invalidationCondition.value = item?.invalidationCondition || '';
  fields.kind.onchange = () => {
    fields.pinned.parentElement.hidden = fields.kind.value !== 'constraint';
    fields.invalidationCondition.parentElement.hidden = fields.kind.value !== 'dead_end';
    if (fields.kind.value === 'dead_end') document.getElementById('memory-more').open = true;
  };
  fields.kind.onchange();
  const more = document.getElementById('memory-more');
  if (more) {
    more.open = Boolean(item?.type === 'dead_end' || item?.reason || item?.topics?.length || item?.files?.length);
  }
  error.textContent = '';
  submit.disabled = false;
  let requestId;
  let saving = false;
  const generation = Symbol();
  form.generation = generation;
  form.querySelector('.decision-review')?.remove();
  if (item?.appliesWhen) document.getElementById('memory-context').append(' · ' + condition(item));
  const review = action === 'confirm' && item.type === 'decision'
    ? decisionReview(item, initial, () => { requestId = undefined; validateDraft(); }) : () => ({});
  dialog.onclose = () => { if (!dialog.open) form.querySelector('.decision-review')?.remove(); };
  function validateDraft() {
    const type = fields.kind.value;
    let invalid = false;
    for (const field of form.querySelectorAll('[data-memory-limit]')) {
      const length = field.value.length;
      const limit = Number(field.dataset.memoryLimit);
      const over = length > limit && (field !== fields.invalidationCondition || type === 'dead_end');
      field.parentElement.querySelector('small').textContent = length + ' / ' + limit;
      field.setAttribute('aria-invalid', String(over));
      if (over && field === fields.reason) more.open = true;
      invalid ||= over;
    }
    const resolution = review();
    const source = message || (action !== 'replace' && item?.source);
    const parts = [kinds[type] + (type === 'constraint' ? '' :
      '（历史意见，' + (source ? '原文可查，' : '') + '未经实验核实）') + ' ' + JSON.stringify(fields.content.value.trim())];
    if (type !== 'constraint' && fields.reason.value.trim()) parts.push('原因 ' + JSON.stringify(fields.reason.value.trim()));
    if (type === 'dead_end' && fields.invalidationCondition.value.trim())
      parts.push('重试条件 ' + JSON.stringify(fields.invalidationCondition.value.trim()));
    const applies = resolution?.appliesWhen ?? item?.appliesWhen;
    if (type === 'decision' && applies) parts.push('适用条件 ' + JSON.stringify(applies.dimension + '=' + applies.value));
    error.textContent = invalid ? (isEnglish() ? 'Shorten the highlighted fields before saving.' : '内容超限，请缩短后保存。')
      : parts.join(' · ').length + 1 > 1500 ? (isEnglish() ? 'Over budget. This entry will not be recalled.' :
        '超过 1500 字符投递预算，保存后不会自动召回。') : '';
    submit.disabled = invalid || !resolution || saving;
    return !submit.disabled;
  }
  validateDraft();
  form.oninput = () => { requestId = undefined; validateDraft(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (state.strictBlind || submit.disabled || identity() !== initial || !validateDraft()) return;
    const resolution = review();
    saving = true;
    submit.disabled = true;
    requestId ??= crypto.randomUUID?.() ?? String(Date.now());
    try {
      await mutate(resolution.targetId ? 'resolveDecision' : action, item, {
        ...resolution,
        ...(fields.kind.value === 'dead_end' ? {
          invalidationCondition: fields.invalidationCondition.value, deadEndRef: item?.deadEndRef,
        } : {}),
        type: fields.kind.value, content: fields.content.value, reason: fields.reason.value,
        topics: fields.topics.value.split(/[,，]/), files: fields.files.value.split('\n'),
        pinned: fields.pinned.checked && fields.kind.value === 'constraint', messageId: message?.id,
      }, requestId);
      if (identity() === initial && form.generation === generation) {
        dialog.close();
        toast(action === 'replace' || resolution.targetId ? say('决定已更新，下次请求生效','Updated for the next request') : t('记忆已保存'));
        if (item?.deadEndRef?.branchSessionId && fields.kind.value === 'dead_end')
          document.dispatchEvent(new CustomEvent('branch-dead-end', { detail: item.deadEndRef.branchSessionId })); }
    } catch (err) {
      if (identity() === initial && form.generation === generation) { saving = false; validateDraft(); error.textContent = err.message; }
    }
  };
  dialog.showModal();
  fields.content.focus();
}
form.querySelector('[type=button]').onclick = () => dialog.close();
document.getElementById('memory-add').onclick = () => editEntry('create');
search.oninput = () => { offset = 0; refreshMemories(); };

export function focusMemory(id) {
  if (state.strictBlind) return;
  search.value = id;
  offset = 0;
  refreshMemories(true);
}

function render(item) {
  const card = element(list, 'article', '');
  card.dataset.memoryId = item.id;
  if (item.stale) {
    element(card, 'small', t('来源失效'));
    return;
  }
  element(card, 'small', [t(kinds[item.type]), item.decisionConflict ? say('待裁决 · 已暂停召回','Conflict · recall paused') : t(statuses[item.status]),
    item.pinned && t('常驻'), item.id.slice(0, 8), 'v' + item.revision, item.source && '#' + item.source.seq].filter(Boolean).join(' · '));
  element(card, 'p', item.content);
  if (item.decisionConflict) element(card, 'small', say('同一主题存在重叠决定。请核对依据，停用不再适用的条目。',
    'Review the overlapping decisions and retire obsolete entries.'));
  if (item.appliesWhen) element(card, 'small', condition(item));
  if (item.replaces) element(card, 'small', t('替代 ') + item.replaces.slice(0, 8));
  if (item.replacedBy) element(card, 'small', isEnglish() ? 'Replaced by ' + item.replacedBy.slice(0, 8) : '已由 ' + item.replacedBy.slice(0, 8) + ' 替代');
  if (item.reason) element(card, 'p', item.reason);
  if (item.invalidationCondition) element(card, 'p', t('失效前提 · ') + item.invalidationCondition);
  if (item.topics.length) element(card, 'small', item.topics.join(' · '));
  const actions = element(card, 'div', '');
  for (const [id,label] of [[item.replaces,say('查看上一版','Previous version')],[item.replacedBy,say('查看后续决定','Next decision')]]) {
    if (id) button(actions, label, () => focusMemory(id)).dataset.history = id;
  }
  if (item.type === 'decision' && (item.replacedBy || item.replaces)) {
    const history = button(actions, say('变更历史','History'), async () => {
      const previous = card.querySelector('ol');
      if (previous) { previous.remove(); history.setAttribute('aria-expanded','false'); return; }
      const key = identity();
      history.disabled = true;
      try {
        const data = await apiFetch(endpoint + '?chain=' + encodeURIComponent(item.id));
        if (!card.isConnected || identity() !== key || state.strictBlind) return;
        if (!['resolved','retired'].includes(data.status) || data.chain.some(e => e.stale)) {
          toast(say('无法核实完整历史','History unavailable'), 'error');
          return;
        }
        const ol = element(card, 'ol', '');
        for (const entry of data.chain) {
          const li = element(ol, 'li', '');
          element(li, 'small', [t(statuses[entry.status]), condition(entry), 'v' + entry.revision].join(' · '));
          element(li, 'p', entry.content);
          if (entry.reason) element(li, 'small', entry.reason);
        }
        if (!data.currentId) element(ol.lastElementChild,'small',say('当前无有效决定','No active decision'));
        history.setAttribute('aria-expanded','true');
      } catch (err) {
        if (card.isConnected) toast(err.message,'error');
      } finally { history.disabled = false; }
    });
    history.dataset.chain = item.id;
    history.setAttribute('aria-expanded','false');
  }
  if (item.source) button(actions, t('查看来源'), async () => {
    try {
      const data = await apiFetch(endpoint + '?source=' + encodeURIComponent(item.id));
      if (card.isConnected) {
        const pre = card.querySelector('pre');
        if (pre) pre.remove();
        else element(card, 'pre', data.author + ' · ' + item.source.sessionId + '\n' + data.text);
      }
    } catch (err) { toast(err.message, 'error'); }
  });
  const candidate = item.status === 'candidate';
  if (!candidate && item.status !== 'active') return;
  button(actions, candidate ? t('确认') : t('编辑'), () => editEntry(candidate ? 'confirm' : 'edit', item));
  if (!candidate) button(actions, item.type === 'decision' ? say('纠正并替代', 'Correct and replace') : t('替代'), () => editEntry('replace', item)).dataset.correct = item.id;
  button(actions, candidate ? t('忽略') : t('停用'), async () => {
    if (!candidate && !confirm(t('停用后将停止召回，历史记录会保留。继续吗？'))) return;
    try { await mutate(candidate ? 'reject' : 'retire', item); }
    catch (err) { toast(err.message, 'error'); }
  });
}

// Rebuild labels without fetching or losing expanded source excerpts.
let visiblePage;
export function renderMemoryPage() {
  if (!visiblePage || visiblePage.owner !== identity() || state.strictBlind) return;
  const { data, pageOffset, query } = visiblePage;
  const sources = new Map([...list.querySelectorAll('article pre')].map(pre => [pre.parentElement.dataset.memoryId, pre]));
  list.replaceChildren();
  if (!data.total) element(list, 'p', query ? t('未找到匹配的记忆') : t('暂无条目，可从消息「⠿」收藏。'));
  if (pageOffset) button(list, t('上一页'), () => { offset = pageOffset - 30; refreshMemories(true); });
  for (const item of data.entries) {
    render(item);
    if (!item.stale && sources.has(item.id)) list.lastElementChild.append(sources.get(item.id));
  }
  if (pageOffset + 30 < data.total) button(list, t('下一页'), () => { offset = pageOffset + 30; refreshMemories(true); });
}

export function refreshMemories(now = false) {
  const key = identity();
  if (key !== owner || state.strictBlind) {
    visiblePage = null;
    owner = key;
    if (dialog.open) {
      dialog.close();
      form.reset();
      form.querySelector('.decision-review')?.remove();
    }
    list.replaceChildren();
    search.value = '';
    offset = 0;
  }
  const n = ++ticket;
  clearTimeout(timer);
  if (panel.hidden || !state.sessionId || state.strictBlind) return;
  timer = setTimeout(async () => {
    try {
      const data = await apiFetch(endpoint + '?offset=' + offset + '&q=' + encodeURIComponent(search.value));
      if (n !== ticket || identity() !== key || state.strictBlind) return;
      list.replaceChildren();
      visiblePage = { data, owner: key, pageOffset: offset, query: search.value };
      renderMemoryPage();
    } catch (err) { if (n === ticket) { visiblePage = null; list.textContent = err.message; } }
  }, now ? 0 : 180);
}
