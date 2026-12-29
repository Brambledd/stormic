import { t } from './i18n.js';
import { apiFetch, el, getRoomAgents, scopeKey, state, toast } from './state.js';
import { appendDraft } from './composer.js';
import { comparisonMode, viewLabels, watchComparisonView } from './comparison-view.js';

function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function button(text, click, cls = '') {
  const b = node('button', text, cls);
  b.type = 'button';
  b.onclick = click;
  return b;
}

function label(tag, key) {
  const element = node(tag, t(key));
  element.dataset.comparisonLabel = key;
  return element;
}

function installViewPicker(panel, mode, response, valid, consensus, firstTopic, apply) {
  const row = node('div', '', 'reply-view');
  const field = node('label');
  const select = node('select', '', 'reply-view-mode');
  for (const [id, key] of Object.entries(viewLabels)) {
    const option = label('option', key);
    option.value = id;
    select.append(option);
  }
  select.value = mode;
  field.append(label('span', '对比视图'), select);
  const source = node('span', '', 'reply-view-source');
  source.setAttribute('role', 'status');
  row.append(field, source);
  panel.prepend(row);
  const change = watchComparisonView(mode, response, () => panel.isConnected && valid(), view => {
    source.replaceChildren();
    if (!view) source.append(label('span', '插件不可用，已显示原版'));
    if (view?.sources) source.append(label('span', '插件来源'), view.sources.join(' → '));
    if (view?.badge) source.append(label('span', '分歧数'), node('b', String(view.badge), 'reply-view-badge'));
    // Only move the agreements. Focus and selection stay on the original position buttons.
    if (firstTopic && consensus.length) {
      const anchor = view?.order?.[0] === 'divergences' ? apply : firstTopic;
      if (consensus.at(-1).nextSibling !== anchor) anchor.before(...consensus);
    }
  });
  select.onchange = () => {
    source.replaceChildren(label('span', '正在切换视图…'));
    void change(select.value);
  };
}

function comparisonView(response, valid, mode) {
  const result = response.comparison;
  const panel = node('section', '', 'reply-comparison');
  if (result.fallbackMarkdown) {
    panel.append(label('strong', '对比原文'), node('p', result.fallbackMarkdown));
    return panel;
  }
  const consensus = result.consensus.length ? [label('strong', '共同点'), node('p', result.consensus.join(' · '))] : [];
  panel.append(...consensus);
  if (!result.divergences.length) panel.append(label('p', '未发现实质分歧。'));
  const selected = new Map();
  const apply = button(t('带入输入框'), () => {
    if (!valid()) return;
    // Quoted positions are draft text, never new member routes.
    appendDraft([...selected.values()].map(s => '• ' + s.replace(/@/g, '＠')).join('\n'));
    selected.clear();
    panel.querySelectorAll('[aria-pressed]').forEach(b => b.setAttribute('aria-pressed', 'false'));
    apply.disabled = true;
  }, 'reply-apply');
  apply.dataset.comparisonLabel = '带入输入框';
  apply.disabled = true;
  let firstTopic;
  for (const item of result.divergences) {
    const topic = node('strong', item.topic);
    firstTopic ??= topic;
    panel.append(topic);
    for (const p of item.positions) {
      const chip = button('', () => {
        if (selected.has(chip)) selected.delete(chip);
        else selected.set(chip, item.topic + t(' · 采用 ') + p.agentName + '（#' + p.seq + t('）的建议「') + p.stance + '」');
        chip.setAttribute('aria-pressed', String(selected.has(chip)));
        apply.disabled = !selected.size;
      }, 'reply-position');
      chip.setAttribute('aria-pressed', 'false');
      chip.append(node('b', p.agentName + ' #' + p.seq), node('span', p.stance));
      if (p.tradeoff) chip.append(node('small', t('取舍') + ' · ' + p.tradeoff));
      panel.append(chip);
    }
  }
  if (result.divergences.length) panel.append(apply);
  if (mode) installViewPicker(panel, mode, response, valid, consensus, firstTopic, apply);
  return panel;
}

function installComparison(bar, question, answers, cards, valid) {
  const seqs = answers.map(m => m.seq);
  let panel;
  let selected = seqs;
  let picker;
  const showFull = () => toggle(false);
  const full = button('', () => toggle(false));
  const compare = button('', async () => {
    if (!valid() || compare.disabled) return;
    if (!panel && seqs.length > 6) {
      if (!picker) {
        picker = node('div', t('选择 2–6 位成员'), 'reply-picker');
        for (const m of answers) {
          const label = node('label');
          const input = node('input');
          input.type = 'checkbox';
          input.value = String(m.seq);
          label.append(input, m.senderName);
          picker.append(label);
        }
        bar.append(picker);
        return;
      }
      selected = [...picker.querySelectorAll('input:checked')].map(input => Number(input.value));
      if (selected.length < 2 || selected.length > 6) return toast(t('请选择 2–6 位成员'));
    }
    if (!panel) {
      compare.disabled = full.disabled = true;
      picker?.querySelectorAll('input').forEach(input => { input.disabled = true; });
      compare.textContent = t('正在对比…');
      try {
        const mode = comparisonMode();
        const response = await apiFetch('/api/compare-replies', {
          method: 'POST', body: JSON.stringify({
            sessionId: state.sessionId, replyToSeq: question, messageSeqs: selected, comparisonMode: mode,
          }),
        });
        if (!valid()) return;
        picker?.remove();
        panel = comparisonView(response, valid, mode);
        bar.append(panel);
      } catch (err) {
        if (valid()) toast(err.message, 'error');
        return;
      } finally {
        compare.disabled = full.disabled = false;
        picker?.querySelectorAll('input').forEach(input => { input.disabled = false; });
        compare.textContent = t('只看分歧');
      }
    }
    toggle(true);
  });
  bar.refreshLabels = () => {
    full.textContent = t('完整回答');
    compare.textContent = compare.disabled ? t('正在对比…') : t('只看分歧');
    compare.title = t('调用一位只读成员对比回答，不写入讨论历史');
    if (picker) picker.firstChild.nodeValue = t('选择 2–6 位成员');
    for (const item of bar.querySelectorAll('[data-comparison-label]')) {
      item.textContent = t(item.dataset.comparisonLabel);
    }
  };
  full.setAttribute('aria-pressed', 'true');
  compare.setAttribute('aria-pressed', 'false');
  bar.append(full, compare);
  function toggle(collapsed) {
    if (!valid()) return;
    const top = bar.getBoundingClientRect().top;
    for (const seq of selected) {
      const card = cards.get(seq);
      if (!card) continue;
      card.classList.toggle('reply-folded', collapsed);
      card.showFullReplies = collapsed ? showFull : null;
    }
    if (!collapsed && picker) {
      picker.remove();
      picker = null;
      panel?.remove();
      panel = null;
    }
    if (panel) panel.hidden = !collapsed;
    full.setAttribute('aria-pressed', String(!collapsed));
    compare.setAttribute('aria-pressed', String(collapsed));
    el.timelineScroll.scrollTop += bar.getBoundingClientRect().top - top;
  }
  bar.restore = () => {
    for (const seq of selected) {
      const card = cards.get(seq);
      if (card?.showFullReplies !== showFull) continue;
      card.classList.remove('reply-folded');
      card.showFullReplies = null;
    }
  };
}

function installReanswer(bar, question, members, valid) {
  const run = async (id, control) => {
    if (!valid()) return;
    control.disabled = true;
    try {
      await apiFetch('/api/reanswer', { method: 'POST', body: JSON.stringify({
        sessionId: state.sessionId, replyToSeq: question, agentId: id,
      }) });
    } catch (err) { if (valid()) toast(err.message, 'error'); }
    finally { control.disabled = false; }
  };
  let control;
  if (members.length === 1) {
    control = button(t('独立再答') + ' · ' + members[0].name, () => run(members[0].id, control));
  } else {
    control = node('select');
    control.setAttribute('aria-label', t('选择独立再答成员'));
    control.add(new Option(t('独立再答…'), ''));
    for (const a of members) control.add(new Option(a.name, a.id));
    control.onchange = () => {
      const id = control.value;
      control.value = '';
      if (id) void run(id, control);
    };
  }
  control.className = 'reply-again';
  control.title = t('只读回答原问题及其附件，不带入之后的发言，不续接旧线程');
  bar.prepend(control);
}

let previous;
export function syncReplyTools() {
  const members = getRoomAgents().filter(a => state.readOnlyMemberIds?.includes(a.id));
  const busy = state.isBusy || state.activeTurns.size || state.strictBlind || state.activeProtocol || !state.executionAvailable;
  const epoch = state.epoch;
  const scope = scopeKey();
  const stamp = JSON.stringify([document.documentElement.lang, scope, epoch, state.comparisonPlugins, !!busy, state.messages.length, state.messages.at(-1)?.id,
    members.map(a => [a.id, a.name])]);
  const first = el.timeline.firstElementChild;
  const last = el.timeline.lastElementChild;
  if (previous?.stamp === stamp && previous.first === first && previous.last === last) return;
  previous = { stamp, first, last };
  const cards = new Map(Array.from(el.timeline.querySelectorAll('.msg-card[data-msg-seq]'), c => [Number(c.dataset.msgSeq), c]));
  const groups = new Map();
  let latest;
  for (const m of state.messages) {
    if (m.role === 'user') latest = m.seq;
    const seq = m.meta?.replyToSeq ?? state.replyParents?.[m.id];
    if (!seq || m.role !== 'agent' || (m.meta?.status && m.meta.status !== 'completed') || !m.content.trim()) continue;
    if (!groups.has(seq)) groups.set(seq, new Map());
    groups.get(seq).set(m.senderId, m);
  }
  const keep = new Set();
  for (const [question, answers] of groups) {
    const all = [...answers.values()].sort((a,b) => a.seq-b.seq);
    const card = cards.get(all.at(-1).seq);
    if (!card || !members.length || state.strictBlind) continue;
    const candidates = !busy && question === latest ? members.filter(a => !answers.has(a.id)) : [];
    const compare = all.length >= 2;
    const existing = card.querySelector('.reply-tools');
    if (!candidates.length && !compare) continue;
    const key = JSON.stringify([scope, epoch, state.comparisonPlugins, question, all.map(m => m.id)]);
    let bar = existing;
    if (!bar || bar.dataset.group !== key) {
      bar = node('div', '', 'reply-tools');
      bar.dataset.group = key;
      card.append(bar);
      if (compare) installComparison(bar, question, all, cards, () => bar.isConnected && scope === scopeKey() && state.epoch === epoch);
    }
    bar.refreshLabels?.();
    keep.add(bar);
    bar.querySelector('.reply-again')?.remove();
    if (candidates.length) installReanswer(bar, question, candidates, () => bar.isConnected && scope === scopeKey() && state.epoch === epoch);
    bar.classList.toggle('reply-busy', Boolean(busy));
  }
  for (const old of el.timeline.querySelectorAll('.reply-tools')) {
    if (!keep.has(old)) { old.restore?.(); old.remove(); }
  }
}
