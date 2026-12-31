import { isEnglish, t } from './i18n.js';
import { openLineageMap } from './lineage-map.js';
import { openPlugins } from './plugins.js';
import { showPluginProject } from './plugin-project.js';
import { scrollController } from './scroll-controller.js';
import { matchMentionTrigger } from '../mention-trigger.js';
import { crossRoomQuote, openMail, mailTargets } from './room-mail.js';
import { verifierName,
  apiFetch,
  cancelContextMaintenance,
  COMMAND_ITEMS,
  copyToClipboard,
  EFFORT_LABELS,
  effortOptions,
  renderCodexSpeed,
  el,
  escapeAttr,
  formatTokenCount,
  getNodeColor,
  getRoomAgents,
  roomContextPressure,
  isAgentInRoom,
  PERM_META,
  queueAgentHandoff,
  resetAgentNativeContext,
  scopeKey,
  state,
  toast,
} from './state.js';
import { minimap } from './minimap.js';
import { bindImages, draftImages, setImages } from './images.js';
import { resolveAgentVisual } from './visuals.js';

let hooks = {
  closeMobileDrawers: () => {},
  openNodeStudio: () => {},
  openRolePresets: () => {},
  openGitPanel: () => {},
  openInspectorTab: () => {},
  renderContextRibbon: () => {},
  setTokenPopoverOpen: () => {},
  closeNodeStudio: () => {},
  toggleTimelineSearch: () => {},
};

let submitVersion = 0;
let retryDraft;
let routePreview;

export function initComposer(callbacks) {
  hooks = { ...hooks, ...callbacks };
}

export function resizeComposerInput() {
  if (!el.msgInput) return;
  el.msgInput.style.height = 'auto';
  if (el.msgInput.value) el.msgInput.style.height = `${el.msgInput.scrollHeight}px`;
}

function safeRenderContextRibbon() {
  try {
    hooks.renderContextRibbon();
  } catch (err) {
    console.error('Failed to render context ribbon', err);
  }
}

export function renderComposerQuote() {
  safeRenderContextRibbon();
  if (!el.composerQuote) return;
  const q = state.activeQuote;
  if (!q || state.composerMode !== 'free') {
    el.composerQuote.classList.add('hidden');
    return;
  }
  const seqStr = q.seq != null ? ` #${String(q.seq).padStart(3, '0')}` : '';
  el.composerQuoteTitle.textContent = `↩ ${t('引用')} ${q.senderName || ''}${seqStr}`.trim();
  if (q.kind === 'abstraction') el.composerQuoteTitle.textContent = isEnglish() ? `Workflow extraction · ${q.sources.length} replies (limited by budget)` : '工作流提炼 · ' + q.sources.length + ' 条回答（按预算分配）';
  else if (q.kind === 'note') el.composerQuoteTitle.textContent = t('递给') + ' ' + q.senderName;
  else if (q.kind) el.composerQuoteTitle.textContent += q.kind === 'full' ? ' ' + t('· 完整消息（超预算时截断）') :
    q.kind === 'receipt' ? t(' · 跨室回执') : t(' · 用户摘录');
  const actions = document.getElementById('quote-actions');
  actions.replaceChildren();
  function action(label, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t(label);
    button.onclick = run;
    actions.append(button);
  }
  if (q.origin) action(t('定位原文'), () => visitRoom(q.origin, () => locateMessage(q.origin.messageId)));
  else if (q.messageId && q.kind !== 'receipt') action(t('定位原文'), () => locateMessage(q.messageId));
  if (q.expectedAgentId) {
    el.composerQuoteTitle.textContent += q.expectedTurnId ? t(' · 本轮纸条') : t(' · 定向');
    action(t('转为普通追问'), () => {
      if (q.kind === 'note') { clearComposerQuote(); updatePrimaryButton(); return; }
      delete q.expectedAgentId;
      delete q.expectedTurnId;
      renderComposerQuote();
      updatePrimaryButton();
    });
    for (const [label, intent] of Object.entries({
      找漏洞: t('请找出这段观点的漏洞和反例。'), 给替代方案: t('请给出替代方案并说明取舍。'),
      验证可行性: t('请评估可行性并列出验证步骤。'), 补充: t('请补充遗漏的关键点。'),
    })) action(label, () => {
      el.msgInput.value += (/\s$/.test(el.msgInput.value) ? '' : ' ') + t(intent);
      resizeComposerInput();
      updatePrimaryButton();
      el.msgInput.focus();
    });
  }
  el.composerQuoteTitle.style.color = q.color || 'var(--accent-ink)';
  el.composerQuoteBody.textContent = `「${q.excerpt}」`;
  el.composerQuote.style.setProperty('--quote-color', q.color || 'var(--accent-ink)');
  el.composerQuote.classList.remove('hidden');
}

export function setComposerQuote(quote) {
  if (quote && state.pluginCreation) {
    toast(t('请先退出插件创建'));
    return false;
  }
  if (quote && (state.activeQuote || state.composerMode !== 'free')) {
    const effects = [
      state.composerMode !== 'free' && t('切回普通消息'),
      state.activeQuote && t('替换已有引用'),
    ].filter(Boolean);
    if (!window.confirm(t('引用这段内容将') + effects.join(t('并')) + t('，继续吗？'))) return false;
    setComposerMode('free', false);
  }
  state.activeQuote = quote || null;
  renderComposerQuote();
  return true;
}

export function clearComposerQuote() {
  state.activeQuote = null;
  renderComposerQuote();
}

function composerDraft() {
  return {
    pluginCreation: state.pluginCreation,
    images: draftImages,
    text: el.msgInput.value, quote: state.activeQuote, mode: state.composerMode,
    options: [...state.voteOptions], pendingOption: el.voteOptionInput.value,
    rounds: el.rtRounds.value, strict: el.rtStrict.checked,
    synth: el.rtSynth.value, verifier: el.rtVerifier.value,
  };
}

export function saveSessionDraft(key) {
  if (key) state.draftsBySession.set(key, composerDraft());
}

export function appendDraft(text) {
  const field = el.msgInput;
  field.value += (field.value ? '\n\n' : '') + text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

export function locateMessage(id) {
  const message = state.messages.find(m => m.id === id);
  if (message) scrollController.revealMessage?.(message.seq);
  const card = el.timeline.querySelector('[data-msg-id="' + CSS.escape(id) + '"]');
  if (!card) return toast(t('原消息已失效，请重新选择'));
  card.showFullReplies?.();
  card.classList.add('density-open', 'search-active');
  setTimeout(() => card.classList.remove('search-active'), 2000);
  card.scrollIntoView({ block: 'center' });
}

// The state sync can arrive before the HTTP response. Only the next navigation
// may consume the action, after the destination has restored its own draft.
let pendingVisit;
export async function visitRoom({ workspaceId, sessionId }, onRestore) {
  if (pendingVisit) return toast(t('正在切换讨论室，请稍候。'));
  const visit = { key: scopeKey(workspaceId, sessionId), epoch: state.epoch + 1, onRestore };
  pendingVisit = visit;
  visit.timer = setTimeout(() => {
    if (pendingVisit !== visit) return;
    pendingVisit = null;
    toast(t('切换讨论室超时，请重试。'), 'error');
  }, 15000);
  try {
    await apiFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/load', {
      method: 'POST', body: JSON.stringify({ workspaceId }),
    });
  } catch (err) {
    clearTimeout(visit.timer);
    if (pendingVisit !== visit) return;
    pendingVisit = null;
    toast(err.message, 'error');
  }
}

export function quoteInRoom(quote, workspaceId, sessionId) {
  const workspace = workspaceId === state.workspaceId ? '' : (state.workspaceDisplayPath || state.workspaceName) + ' · ';
  const draft = crossRoomQuote(quote, state.sessionId, workspace + state.sessionTitle);
  return visitRoom({ workspaceId, sessionId }, () => {
    if (state.strictBlind) return toast(t('严格盲发期间暂停跨室引用。'));
    if (!state.executionAvailable || state.workspaceAvailability !== 'ready') return toast(t('目标讨论室已不可用。'));
    if (setComposerQuote(draft)) setComposerMode('free');
  });
}

// Restore only after the new room's agents and verifiers have been rendered.
export function restoreSessionDraft(key) {
  const saved = state.draftsBySession.get(key);
  state.draftsBySession.delete(key);
  el.msgInput.value = saved?.text ?? '';
  state.activeQuote = saved?.quote ?? null;
  state.pluginCreation = saved?.pluginCreation;
  state.voteOptions = [...(saved?.options ?? [t('方案 A'), t('方案 B')])];
  el.voteOptionInput.value = saved?.pendingOption ?? '';
  el.rtRounds.value = saved?.rounds ?? '1';
  el.rtStrict.checked = saved?.strict ?? false;
  for (const [select, id] of [[el.rtSynth, saved?.synth], [el.rtVerifier, saved?.verifier]]) {
    if (id && [...select.options].some(o => o.value === id)) select.value = id;
  }
  setImages(saved?.images);
  setComposerMode(saved?.mode ?? 'free', false);
  resizeComposerInput();
  const visit = pendingVisit;
  if (visit) {
    pendingVisit = null;
    clearTimeout(visit.timer);
    if (visit.key === key && visit.epoch === state.epoch) visit.onRestore();
  }
}

export function insertIntoComposer(handle, { focus = true } = {}) {
  if (!el.msgInput) return;
  const cleanHandle = String(handle || '').trim();
  const cur = el.msgInput.value;
  if (cleanHandle) {
    const trimmedStart = cur.trimStart();
    if (!trimmedStart) {
      el.msgInput.value = `${cleanHandle} `;
    } else if (trimmedStart.toLowerCase().startsWith(cleanHandle.toLowerCase())) {
      // Already prefixed with the exact handle; keep existing text intact
      el.msgInput.value = cur;
    } else {
      el.msgInput.value = `${cleanHandle} ${trimmedStart}`;
    }
  }
  resizeComposerInput();
  if (focus) {
    el.msgInput.focus();
    const len = el.msgInput.value.length;
    el.msgInput.setSelectionRange(len, len);
  }
  updatePrimaryButton();
  safeRenderContextRibbon();
}

export function closeAllPopovers(restoreFocus = false) {
  const prev = state.activePopover;
  state.activePopover = null;
  state.mentionRange = null;
  el.mentionPopover.classList.add('hidden');
  el.commandPopover.classList.add('hidden');
  el.membersPopover?.classList.add('hidden');
  el.btnOpenStudio?.setAttribute('aria-expanded', 'false');
  el.permPopover.classList.add('hidden');
  el.verifyPopover?.classList.add('hidden');
  el.effortPopover?.classList.add('hidden');
  el.healthPopover?.classList.add('hidden');
  closeContextDialog();
  if (restoreFocus && prev === 'catalog') el.btnCmdTrigger.focus({ preventScroll: true });
  if (restoreFocus && prev === 'brief') el.btnBriefTrigger.focus({ preventScroll: true });
  if (restoreFocus && prev === 'members') {
    el.btnOpenStudio?.focus();
  }
  if (restoreFocus && prev === 'effort') {
    const id = el.effortPopover.dataset.agentId;
    el.nodePills.querySelector(`[data-agent-id="${CSS.escape(id)}"] .pill-effort`)?.focus({ preventScroll: true });
  }
  if (restoreFocus && prev === 'health') {
    const id = el.healthPopover.dataset.agentId;
    el.nodePills.querySelector(`[data-agent-id="${CSS.escape(id)}"] .pill-issue`)?.focus({ preventScroll: true });
  }
}

export async function updateRoomMembers(memberIds) {
  if (!state.sessionId) return null;
  const res = await apiFetch(`/api/sessions/${encodeURIComponent(state.sessionId)}/members`, {
    method: 'PUT',
    body: JSON.stringify({ memberIds }),
  });
  if (Array.isArray(res?.memberIds)) {
    state.roomMemberIds = [...res.memberIds];
    state.hasExplicitMembers = true;
  }
  return res;
}

export function renderMembersPopover() {
  if (!el.membersPopover) return;
  const allAgents = state.config?.agents || [];
  const roomAgents = getRoomAgents();
  const roomIds = new Set(roomAgents.map((a) => a.id));
  const protocolLocked = Boolean(state.activeProtocol);

  el.membersPopover.innerHTML = `
    <div class="picker-head">
      <span class="picker-title">${t('编辑本讨论室智能体')}</span>
      <span>${roomAgents.length}/${allAgents.length}</span>
    </div>
    <div class="picker-list" id="members-popover-list"></div>
    ${
      protocolLocked
        ? `<div class="picker-note">${t('圆桌或投票协议进行中，暂不可增减成员')}</div>`
        : ''
    }
    <div class="picker-foot">
      <button type="button" class="mini-link" id="btn-members-manage">${t('管理 / 新建智能体…')}</button>
      <div class="picker-foot-actions">
        <button type="button" class="mini-link" id="btn-members-close">${t('完成')}</button>
      </div>
    </div>
  `;

  const listEl = el.membersPopover.querySelector('#members-popover-list');
  if (allAgents.length === 0) {
    listEl.innerHTML = `<div class="picker-empty">${t('暂无可用智能体，请先在下方新建或连接')}</div>`;
  } else {
    for (const agent of allAgents) {
      const visual = resolveAgentVisual(agent.id);
      const checked = roomIds.has(agent.id);
      const agentBusy = state.activeTurns.has(agent.id);
      const locked = protocolLocked || (checked && agentBusy);
      const nativeInfo = state.nativeSessions?.[agent.id];
      const nativeBound = Boolean(nativeInfo?.bound);
      const nativeTip = nativeInfo?.cumulativeTokens
        ? `${isEnglish() ? ' (thread total ' : '（当前线程累计 '}${formatTokenCount(nativeInfo.cumulativeTokens)}${isEnglish() ? ')' : '）'}`
        : '';

      const row = document.createElement('div');
      row.className = `picker-row ${locked ? 'disabled' : ''}`;
      row.innerHTML = `
        <label class="picker-row-main" style="cursor:${locked ? 'not-allowed' : 'pointer'}">
          <input type="checkbox" value="${escapeAttr(agent.id)}" ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''} />
          <span class="led ${agentBusy ? 'led-amber led-pulse' : 'led-green'}" style="background:${agentBusy ? '' : visual.color};flex:none"></span>
          <span class="picker-row-name">${escapeAttr(visual.name)}</span>
          <span class="picker-row-meta">${escapeAttr(agent.model || agent.adapter)}</span>
        </label>
        ${agentBusy ? `<span class="picker-row-tag">${t('思考中')}</span>` : ''}
        ${
          nativeBound && !agentBusy
            ? `<button type="button" class="picker-row-config picker-row-reset" title="${isEnglish() ? 'Reset native context for ' + escapeAttr(visual.name) : `重置 ${escapeAttr(visual.name)} 原生上下文`}${escapeAttr(nativeTip)}${t('，下轮轻装开启新线程')}" aria-label="${isEnglish() ? 'Reset native context for ' + escapeAttr(visual.name) : `重置 ${escapeAttr(visual.name)} 原生上下文`}"><svg class="icon" aria-hidden="true"><use href="#i-refresh"/></svg></button>`
            : ''
        }
        <button type="button" class="picker-row-config" data-act="config" title="${t('配置')} ${escapeAttr(visual.name)}" aria-label="${t('配置')} ${escapeAttr(visual.name)}">
          <svg class="icon" aria-hidden="true"><use href="#i-pen"/></svg>
        </button>
      `;

      const cb = row.querySelector('input[type="checkbox"]');
      cb.addEventListener('change', async () => {
        const nextChecked = cb.checked;
        const currentIds = new Set(getRoomAgents().map((a) => a.id));
        if (nextChecked) currentIds.add(agent.id);
        else currentIds.delete(agent.id);
        const ordered = allAgents.map((a) => a.id).filter((id) => currentIds.has(id));
        cb.disabled = true;
        try {
          await updateRoomMembers(ordered);
          if (state.activePopover === 'members') renderMembersPopover();
        } catch (err) {
          cb.checked = !nextChecked;
          cb.disabled = locked;
          toast(err.message, 'error');
        }
      });

      row.querySelector('.picker-row-reset')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await resetAgentNativeContext(agent.id, visual.name);
          if (state.activePopover === 'members') renderMembersPopover();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      });

      row.querySelector('[data-act="config"]').addEventListener('click', (e) => {
        e.stopPropagation();
        closeAllPopovers(false);
        void hooks.openNodeStudio(agent.id);
      });
      listEl.appendChild(row);
    }
  }

  el.membersPopover.querySelector('#btn-members-manage')?.addEventListener('click', () => {
    closeAllPopovers(false);
    void hooks.openNodeStudio(null);
  });
  el.membersPopover.querySelector('#btn-members-close')?.addEventListener('click', () => {
    closeAllPopovers(true);
  });
}

export function openMembersPopover() {
  closeAllPopovers(false);
  state.activePopover = 'members';
  renderMembersPopover();
  el.membersPopover?.classList.remove('hidden');
  el.btnOpenStudio?.setAttribute('aria-expanded', 'true');
}

function getMentionCandidates(query) {
  const q = (query || '').toLowerCase();
  const agents = getRoomAgents();
  const items = [
    ...(agents.length > 0 && !/^\s*\/(recall|handoff)\s/i.test(el.msgInput.value)
      ? [
          {
            id: '__all__',
            handle: '@all',
            name: t('全体成员'),
            desc: t('同时唤醒当前讨论室所有成员并行脑暴'),
            color: '#755e44',
            enabled: true,
          },
        ]
      : []),
    ...agents.map((a) => ({
      id: a.id,
      handle: a.aliases?.[0] || `@${a.id}`,
      name: a.name,
      desc: a.role || a.model || a.adapter || '',
      color: getNodeColor(a.id),
      enabled: true,
      aliases: a.aliases || [],
    })),
  ];
  if (!q) return items;
  return items.filter(
    (it) =>
      it.handle.toLowerCase().includes(q) ||
      it.name.toLowerCase().includes(q) ||
      it.id.toLowerCase().includes(q) ||
      (it.aliases || []).some((al) => al.toLowerCase().includes(q)),
  );
}

function renderMentionPopover(query) {
  const items = getMentionCandidates(query);
  const hasGlobal = (state.config?.agents || []).length > 0;
  const fullItems = [
    ...items,
    {
      id: '__edit_members__',
      handle: hasGlobal ? t('✎ 编辑智能体') : t('+ 添加智能体'),
      name: hasGlobal ? t('调整本室成员') : t('本地 CLI'),
      desc: hasGlobal ? t('从全局智能体库添加或移出本讨论室') : t('选择本机已安装的命令行工具'),
      color: '#755e44',
      enabled: true,
    },
  ];

  state.activePopover = 'mention';
  state.popoverIndex = Math.max(0, Math.min(state.popoverIndex, fullItems.length - 1));

  el.mentionPopover.innerHTML = `<div class="pop-head">${t('选择本室成员 · ↑↓ 切换，回车插入')}</div>`;
  fullItems.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pop-item ${idx === state.popoverIndex ? 'selected' : ''}`;
    btn.innerHTML = `
      <div class="pop-item-main">
        <div class="pop-item-title">
          <span class="led ${item.id === '__edit_members__' ? 'led-amber' : 'led-green'}"></span>
          <span style="color:${item.color}">${escapeAttr(item.handle)}</span>
          <span style="color:var(--text-secondary);font-weight:400">${escapeAttr(item.name)}</span>
        </div>
        <div class="pop-item-sub">${escapeAttr(item.desc)}</div>
      </div>
      <span class="pop-item-tag">${item.id === '__edit_members__' ? t('编排') : t('在室')}</span>
    `;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      void applyMentionChoice(item);
    });
    el.mentionPopover.appendChild(btn);
  });

  el.mentionPopover.scrollTop = 0;
  el.mentionPopover.classList.remove('hidden');
  el.commandPopover.classList.add('hidden');
  el.membersPopover?.classList.add('hidden');
  el.permPopover.classList.add('hidden');
  el.verifyPopover?.classList.add('hidden');
  el.effortPopover?.classList.add('hidden');
  closeContextDialog();
}

export function openEffortPopover(agent) {
  closeAllPopovers();
  state.activePopover = 'effort';
  const options = effortOptions(agent.adapter, agent.model);
  const cur = agent.reasoningEffort || 'auto';
  el.effortPopover.dataset.agentId = agent.id;
  el.effortPopover.innerHTML = `<div class="pop-head">${escapeAttr(agent.name)} ${t('· 下轮生效')}</div>`;
  if (agent.adapter === 'codex') {
    const speed = document.createElement('div');
    speed.id = 'effort-codex-speed';
    renderCodexSpeed(speed, agent.model, agent.codexServiceTier, tier =>
      apiFetch(`/api/agents/${encodeURIComponent(agent.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ codexServiceTier: tier }),
      }));
    el.effortPopover.appendChild(speed);
  }
  el.effortPopover.insertAdjacentHTML('beforeend', '<div class="pop-head">' + t('思考强度') + '</div>');

  for (const eff of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pop-item ${eff === cur ? 'selected' : ''}`;
    btn.innerHTML = `
      <div class="pop-item-main">
        <div class="pop-item-title">${escapeAttr(t(EFFORT_LABELS[eff]) || eff.toUpperCase())}</div>
      </div>
      <span class="pop-item-tag">${eff === cur ? t('当前') : ''}</span>
    `;
    btn.addEventListener('click', async () => {
      closeAllPopovers();
      if (eff === cur) return;
      try {
        await apiFetch(`/api/agents/${encodeURIComponent(agent.id)}/effort`, {
          method: 'PATCH',
          body: JSON.stringify({ reasoningEffort: eff }),
        });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    el.effortPopover.appendChild(btn);
  }
  el.effortPopover.classList.remove('hidden');
  el.effortPopover.scrollTop = 0;
  el.effortPopover.querySelector('button:enabled')?.focus({ preventScroll: true });
}

export function openHealthPopover(agent, issue, callbacks = {}) {
  if (!el.healthPopover || !issue) return;
  closeAllPopovers();
  state.activePopover = 'health';
  el.healthPopover.dataset.agentId = agent.id;
  el.healthPopover.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'pop-head';
  head.textContent = `${agent.name} · ${issue.severity === 'error' ? t('CLI 连接异常') : t('步间能力待完善')}`;
  el.healthPopover.appendChild(head);

  const msg = document.createElement('div');
  msg.className = 'health-pop-msg';
  msg.textContent = issue.message;
  el.healthPopover.appendChild(msg);

  const actions = document.createElement('div');
  actions.className = 'health-pop-actions';

  const addBtn = (label, primary, handler) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = primary ? 'top-btn top-btn-accent' : 'top-btn';
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await handler();
      } finally {
        btn.disabled = false;
      }
    });
    actions.appendChild(btn);
  };

  if (issue.kind === 'cli-error') {
    addBtn(t('配置路径 / 浏览 CLI'), true, () => {
      closeAllPopovers();
      void hooks.openNodeStudio(agent.id);
    });
    addBtn(t('重新检测'), false, async () => {
      closeAllPopovers();
      await callbacks.onRunDoctor?.();
    });
  } else if (issue.kind === 'hook-install') {
    addBtn(t('一键配置 Hook'), true, async () => {
      await callbacks.onInstallHook?.();
      closeAllPopovers();
    });
    addBtn(t('打开智能体配置'), false, () => {
      closeAllPopovers();
      void hooks.openNodeStudio(agent.id);
    });
  } else if (issue.kind === 'codex-trust') {
    addBtn(t('复制授权命令'), true, async () => {
      await copyToClipboard(
        'codex exec --trust --skip-git-repo-check "ok"',
        t('已复制授权命令，请在当前工作区终端运行一次后点「重新检测」'),
      );
    });
    addBtn(t('重新检测'), false, async () => {
      closeAllPopovers();
      await callbacks.onRunDoctor?.();
    });
  } else if (issue.kind === 'agy-enable') {
    addBtn(t('复制启用命令'), true, async () => {
      await copyToClipboard(
        issue.command,
        t('已复制启用命令，请在终端运行后点「重新检测」'),
      );
    });
    addBtn(t('重新检测'), false, async () => {
      closeAllPopovers();
      await callbacks.onRunDoctor?.();
    });
  }

  el.healthPopover.appendChild(actions);
  el.healthPopover.classList.remove('hidden');
  el.healthPopover.querySelector('button:enabled')?.focus({ preventScroll: true });
}

async function applyMentionChoice(item) {
  if (item.id === '__edit_members__' || item.id === '__connect__') {
    if (state.mentionRange && !state.mentionRange.query) {
      const val = el.msgInput.value;
      el.msgInput.value = val.slice(0, state.mentionRange.start) + val.slice(state.mentionRange.end);
    }
    closeAllPopovers();
    if ((state.config?.agents || []).length > 0) openMembersPopover();
    else void hooks.openNodeStudio(null);
    return;
  }

  const val = el.msgInput.value;
  if (state.mentionRange) {
    const before = val.slice(0, state.mentionRange.start);
    const after = val.slice(state.mentionRange.end);
    el.msgInput.value = `${before}${item.handle} ${after}`;
    const caret = before.length + item.handle.length + 1;
    el.msgInput.setSelectionRange(caret, caret);
  } else {
    const spacer = val.length === 0 || val.endsWith(' ') || val.endsWith('\n') ? '' : ' ';
    el.msgInput.value = `${val}${spacer}${item.handle} `;
  }
  closeAllPopovers();
  resizeComposerInput();
  el.msgInput.focus();
  updatePrimaryButton();
}

const commandSearch = document.getElementById('command-search');
const commandResults = document.getElementById('command-results');

function getCommandCandidates(query) {
  const commands = COMMAND_ITEMS.map(item => ({ ...item, title: t(item.title), desc: t(item.desc), group: t(item.group) }));
  const q = query.trim().replace(/^\//, '').toLowerCase();
  if (!q) return commands;
  if (q === 'dsh') return [{
    id: 'dsh', cmd: '/dsh', group: t('插件'), title: t('迁移 DSH 插件'),
    desc: t('本机分析 Cordis 插件，生成迁移提示词和只读卡片草案'),
  }];
  const exact = commands.find(item => item.cmd === '/' + q);
  if (exact) return [exact];
  const matches = commands.filter(item =>
    item.cmd.includes(q) || item.title.toLowerCase().includes(q) || item.group.toLowerCase().includes(q));
  return matches.length ? matches : commands.filter(item => item.desc.toLowerCase().includes(q));
}

function renderCommandPopover(query = '', mode = 'command') {
  const rooms = mode === 'rooms';
  const searching = mode === 'catalog';
  const items = rooms
    ? mailTargets().filter(s => s.label.toLowerCase().includes(query.toLowerCase()))
        .map(s => ({ to: s.id, cmd: '#', title: s.label, desc: t('打开跨室消息，确认后发送') }))
    : getCommandCandidates(query);
  if (!items.length && !searching) {
    closeAllPopovers();
    return;
  }
  if (state.activePopover !== mode) closeAllPopovers();
  state.activePopover = mode;
  state.popoverIndex = 0;
  commandSearch.hidden = !searching;
  commandResults.replaceChildren();
  if (!items.length) commandResults.textContent = t('没有匹配的能力');
  let group;
  items.forEach((item, idx) => {
    const label = rooms ? t('同工作区讨论室') : item.group;
    if (group !== label) {
      group = label;
      const heading = document.createElement('div');
      heading.className = 'pop-head';
      heading.textContent = group;
      commandResults.appendChild(heading);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pop-item' + (idx === 0 ? ' selected' : '');
    btn.innerHTML = `
      <div class="pop-item-main">
        <div class="pop-item-title">${escapeAttr(item.title)}</div>
        <div class="pop-item-sub">${escapeAttr(item.desc)}</div>
      </div>
      <span class="pop-item-tag">${escapeAttr(item.cmd)}</span>
    `;
    btn.addEventListener('click', () => void applyCommandChoice(item, searching));
    commandResults.appendChild(btn);
  });
  el.commandPopover.classList.remove('hidden');
  commandResults.scrollTop = 0;
}

// Activate the same button that was displayed, even if room state changed meanwhile.
function navigateChoices(e, list) {
  const buttons = list.querySelectorAll('.pop-item');
  if (!buttons.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    buttons[state.popoverIndex]?.classList.remove('selected');
    const step = e.key === 'ArrowDown' ? 1 : -1;
    state.popoverIndex = (state.popoverIndex + step + buttons.length) % buttons.length;
    const selected = buttons[state.popoverIndex];
    selected.classList.add('selected');
    selected.scrollIntoView({ block: 'nearest' });
  } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
    const chosen = buttons[state.popoverIndex];
    const editMembers = list === el.mentionPopover && state.popoverIndex === buttons.length - 1;
    if (e.key === 'Tab' && (list !== el.mentionPopover || editMembers)) {
      closeAllPopovers();
      return;
    }
    e.preventDefault();
    if (editMembers && buttons.length === 1) {
      closeAllPopovers();
      toast(t('未找到匹配的智能体，已保留输入'));
      return;
    }
    const bounds = list.getBoundingClientRect();
    const rect = chosen.getBoundingClientRect();
    if (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1) {
      chosen.scrollIntoView({ block: 'nearest' });
      return;
    }
    chosen.click();
  }
}

async function compactHistory() {
  try {
    await apiFetch('/api/compact', { method: 'POST', body: '{}' });
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function startPluginCreation(receipt) {
  if (!state.sessionId || state.pluginContract?.version !== 1) return;
  if (state.composerMode !== 'free' || state.activeQuote || draftImages.length)
    return toast(t('请先切回普通消息并处理引用和附件'));
  if (state.isBusy || state.activeTurns.size) return toast(t('请等当前任务结束后再创建插件'));
  hooks.closeMobileDrawers();
  state.pluginCreation = { base: receipt };
  setComposerMode('free');
}

function showPlugins(opener, migrate = false) {
  closeAllPopovers();
  openPlugins({
    opener, migrate, create: startPluginCreation,
    canInsert: () => !state.pluginCreation && Boolean(state.sessionId) && state.composerMode === 'free' && !el.msgInput.value &&
      !draftImages.length && !state.activeQuote,
    insert(text) {
      hooks.closeMobileDrawers();
      appendDraft(text);
    },
  });
}

async function applyCommandChoice(item, searching) {
  if (item.to || item.id === 'mail') {
    closeAllPopovers();
    const query = el.msgInput.value;
    openMail({ write: true, to: item.to, onSent() {
      if (searching || el.msgInput.value !== query) return;
      el.msgInput.value = '';
      resizeComposerInput();
      updatePrimaryButton();
    } });
    return;
  }
  if (!searching) {
    el.msgInput.value = '';
    resizeComposerInput();
    updatePrimaryButton();
  }
  closeAllPopovers();

  switch (item.id) {
    case 'map':
      openLineageMap();
      break;
    case 'workflow':
      updatePrimaryButton();
      hooks.openWorkflow();
      break;
    case 'rt':
      setComposerMode('roundtable');
      break;
    case 'vote':
      setComposerMode('vote');
      break;
    case 'sum':
      try {
        await apiFetch('/api/summarize', { method: 'POST', body: JSON.stringify({}) });
      } catch (err) {
        toast(err.message, 'error');
      }
      break;
    case 'handoff':
    case 'recall': {
      const draft = el.msgInput.value.trimStart();
      const prefix = item.cmd + ' @';
      el.msgInput.value = prefix + (draft.startsWith('@') ? draft.slice(1) : draft ? ' ' + draft : '');
      el.msgInput.focus();
      const caret = draft.startsWith('@') ? el.msgInput.value.length : prefix.length;
      el.msgInput.setSelectionRange(caret, caret);
      el.msgInput.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }
    case 'compact':
      return compactHistory();
    case 'verify':
      openVerifyPopover();
      break;
    case 'git':
      hooks.openGitPanel();
      break;
    case 'plugins':
    case 'dsh':
      showPlugins(searching ? el.btnCmdTrigger : el.msgInput, item.id === 'dsh');
      break;
    case 'nodes':
      void hooks.openNodeStudio(null);
      break;
    case 'brief':
      openBriefPopover(true);
      break;
    case 'preset':
      hooks.openRolePresets();
      break;
    case 'perm':
      openPermPopover();
      break;
  }
}

function openPermPopover() {
  closeAllPopovers();
  state.activePopover = 'perm';
  const cur = state.config?.permissionMode || 'read-only';
  el.permPopover.innerHTML = `<div class="pop-head">${t('切换执行权限（下轮即刻生效）')}</div>`;
  for (const [mode, meta] of Object.entries(PERM_META)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pop-item ${mode === cur ? 'selected' : ''}`;
    btn.innerHTML = `
      <div class="pop-item-main">
        <div class="pop-item-title">${t(meta.label)} <span style="color:var(--text-muted);font-weight:400">${meta.title}</span></div>
        <div class="pop-item-sub">${t(meta.desc)}</div>
      </div>
      <span class="pop-item-tag">${mode === cur ? (state.permissionSavePending ? t('临时 · 重试保存') : t('当前')) : ''}</span>
    `;
    btn.addEventListener('click', async () => {
      closeAllPopovers();
      if (mode === cur && !state.permissionSavePending) return;
      try {
        await apiFetch('/api/config', {
          method: 'PATCH',
          body: JSON.stringify({ permissionMode: mode }),
        });
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    el.permPopover.appendChild(btn);
  }
  el.permPopover.classList.remove('hidden');
}

function openVerifyPopover() {
  if (!el.verifyPopover) return;
  closeAllPopovers();
  state.activePopover = 'verify';
  const verifiers = state.verifiers || [];
  el.verifyPopover.innerHTML = `<div class="pop-head">${t('选择客观验证器（仅白名单/探测命令）')}</div>`;
  if (verifiers.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pop-item';
    empty.innerHTML = `<div class="pop-item-main"><div class="pop-item-title">${t('未探测到验证命令')}</div><div class="pop-item-sub">${t('可在 config.json 的 verifiers 字段自定义命令')}</div></div>`;
    el.verifyPopover.appendChild(empty);
  } else {
    for (const v of verifiers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pop-item';
      btn.innerHTML = `
        <div class="pop-item-main">
          <div class="pop-item-title">${escapeAttr(verifierName(v))}</div>
          <div class="pop-item-sub"><code>${escapeAttr(v.command)}</code></div>
        </div>
        <span class="pop-item-tag">${v.source === 'config' ? t('已配置') : t('自动探测')}</span>
      `;
      btn.addEventListener('click', async () => {
        closeAllPopovers();
        try {
          await apiFetch('/api/verify', {
            method: 'POST',
            body: JSON.stringify({ verifierId: v.id }),
          });
        } catch (err) {
          toast(err.message, 'error');
        }
      });
      el.verifyPopover.appendChild(btn);
    }
  }
  el.verifyPopover.classList.remove('hidden');
}

const briefDrafts = new Map();

const contextTabs = [...el.briefPopover.querySelectorAll('[role="tab"]')];
const trayContext = document.getElementById('tray-context');
const trayThreads = document.getElementById('tray-threads-sec');
const contextActionError = document.getElementById('context-action-error');
const count = value => value.toLocaleString('en-US');
const percent = ratio => Math.round(ratio * 100) + '%';
let expiryTimer;

function sampleTime(reading) {
  if (!reading?.sampledAt) return '';
  return new Date(reading.sampledAt).toLocaleString(isEnglish() ? 'en-GB' : 'zh-CN', {
    dateStyle: 'short', timeStyle: 'short',
  });
}

function windowTone(reading) {
  if (!reading || reading.last) return 'muted';
  return reading.ratio >= 0.85 ? 'high' : reading.ratio >= 0.78 ? 'warn' : 'normal';
}

function computeContextTrayMetrics() {
  const now = Date.now();
  const pressure = roomContextPressure(now);
  const lastOutput = state.messages.findLast(m => m.meta?.compactionOutput || m.phase === 'session:compaction');
  const unfinished = pressure.unfinished || (!state.isBusy && !pressure.maintenanceRunning
    ? lastOutput?.phase?.match(/^里程碑压缩草稿 (\d+\/\d+)$/)?.[1] : null);
  const agents = getRoomAgents();
  const slots = pressure.health?.agents ?? agents.map(agent => ({
    ...state.nativeSessions?.[agent.id], agentId: agent.id, slot: 'primary',
  }));
  let peak, nextExpiry = Infinity;
  const agentCards = slots.map(item => {
    const agent = agents.find(a => a.id === item.agentId);
    const active = state.activeTurns.has(item.agentId);
    const expired = item.sampleExpiresAt <= now;
    const measured = item.confidence === 'measured' && item.windowTokens > 0;
    const source = measured ? item : item.lastWindowSample;
    const reading = item.bound && source?.windowTokens > 0 ? {
      usedTokens: source.usedTokens, windowTokens: source.windowTokens, sampledAt: source.sampledAt,
      ratio: source.usedTokens / source.windowTokens, last: !measured || expired,
    } : null;
    if (measured && item.sampleExpiresAt > now) nextExpiry = Math.min(nextExpiry, item.sampleExpiresAt);
    const card = { ...item, agent, reading, active, name: agent?.name || item.agentName || item.agentId };
    // Rank fresh readings first. A previous measurement is never a pressure signal.
    if (reading && (!peak || (peak.reading.last && !reading.last) ||
        (peak.reading.last === reading.last && reading.ratio > peak.reading.ratio))) peak = card;
    return card;
  });
  clearTimeout(expiryTimer);
  if (Number.isFinite(nextExpiry)) expiryTimer = setTimeout(() => {
    renderContextTray();
    hooks.renderContextRibbon();
  }, nextExpiry - now);
  return { ...pressure, agentCards, peak, unfinished };
}

export function renderContextTray() {
  const metrics = computeContextTrayMetrics();
  const { peak } = metrics;
  const reading = peak?.reading;
  const label = document.getElementById('brief-trigger-label');
  const ring = el.btnBriefTrigger.querySelector('.context-ring');
  ring.dataset.tone = windowTone(reading);
  ring.style.setProperty('--usage', reading ? percent(reading.ratio) : '0%');
  if (reading) {
    label.textContent = (reading.last ? t('上次') + ' ' : '') + percent(reading.ratio);
  } else {
    label.textContent = state.pinnedBrief ? (isEnglish() ? 'Pinned' : '背景') : '';
  }
  el.btnBriefTrigger.setAttribute('aria-label', [t('房间上下文'), peak?.name, label.textContent].filter(Boolean).join(' · '));
  document.getElementById('brief-trigger-dot').classList.toggle('hidden', !metrics.needsAttention && !metrics.maintenanceRunning);
  if (state.activePopover === 'brief') renderContextTraySections(metrics);
}

const memoryToggle = document.getElementById('tray-memory-toggle');
const compactButton = document.getElementById('tray-compact');
const cancelMaintenanceButton = document.getElementById('tray-cancel-maintenance');

function renderBriefPreview() {
  document.getElementById('tray-brief-preview').textContent =
    briefDrafts.has(scopeKey()) ? t('未保存') : state.pinnedBrief ? t('已设置') : '';
}

function renderContextTraySections(metrics) {
  renderBriefPreview();
  const pm = state.projectMemory;
  const enabled = pm?.enabled !== false;
  const scope = state.executionRootId === 'primary' ? t('主目录共享') : t('仅当前工作树');
  document.getElementById('tray-memory-label').textContent = t('项目记忆') + ' · ' + scope +
    (pm?.content?.trim() ? t(' · 已加载手写规范') : '');
  memoryToggle.disabled = state.strictBlind || memoryToggle.hasAttribute('aria-busy');
  memoryToggle.classList.toggle('is-on', enabled && !state.strictBlind);
  memoryToggle.setAttribute('aria-pressed', String(enabled && !state.strictBlind));
  memoryToggle.textContent = state.strictBlind ? t('盲发期暂停') : enabled ? t('已开启') : t('已关闭');

  const history = metrics.health?.history;
  cancelMaintenanceButton.classList.toggle('hidden', !metrics.maintenanceRunning);
  compactButton.disabled = state.isBusy || !state.messages.length || state.strictBlind || metrics.maintenanceRunning;
  const budget = document.getElementById('tray-history-budget');
  budget.replaceChildren();
  if (history?.historyBudgetChars > 0) {
    const ratio = history.budgetUsageRatio;
    const amount = count(history.uncompactedChars) + ' / ' + count(history.historyBudgetChars);
    const caption = document.createElement('div');
    caption.className = 'tray-thread-row';
    caption.textContent = isEnglish() ? `${amount} characters` : `${amount} 字符`;
    const value = document.createElement('strong');
    value.textContent = percent(ratio);
    caption.append(value);
    budget.append(usageBar(ratio, history.needsCompaction ? 'warn' : 'normal',
      history.autoCompactEnabled && history.autoCompactThreshold), caption);
  }
  renderWindowOptions(document.getElementById('tray-history-options'), null, history?.historyBudgetOverride,
    history?.historyBudgetChars ? 256000 : null);
  const milestone = history?.lastCompactedSeq || state.compaction?.upToSeq;
  const parts = [];
  if (metrics.maintenanceRunning) parts.push(t('后台整理历史中…'));
  else if (history?.autoCompactPausedReason) parts.push(history.autoCompactPausedReason);
  else if (history?.autoCompactEnabled && history.autoCompactThreshold) {
    const threshold = percent(history.autoCompactThreshold);
    parts.push(isEnglish() ? `Auto-compact when idle at ${threshold}` : `达到 ${threshold} 后空闲时自动压缩`);
  }
  if (milestone) parts.push(`${t('里程碑截至')} #${milestone}`);
  if (metrics.dropped > 0) parts.push(isEnglish() ? `New thread omits ${metrics.dropped}` : `新线程预计省略 ${metrics.dropped} 条`);
  if (metrics.unfinished) parts.push(isEnglish()
    ? `Last compaction incomplete (draft ${metrics.unfinished})` : `上次压缩未完成（草稿 ${metrics.unfinished}）`);
  const meta = document.getElementById('tray-window-meta');
  meta.textContent = parts.join(' · ');
  meta.classList.toggle('is-warn', Boolean(history?.needsCompaction || metrics.unfinished));

  // Keep controls in place while a turn or background operation updates the snapshot.
  metrics.agentCards.forEach((item, i) => {
    let card = trayThreads.children[i];
    const key = JSON.stringify([item.agentId, item.slot]);
    if (card?.dataset.key !== key) {
      const next = createThreadCard(key);
      if (card) card.replaceWith(next);
      else trayThreads.append(next);
      card = next;
    }
    updateThreadCard(card, item);
  });
  while (trayThreads.children.length > metrics.agentCards.length) trayThreads.lastChild.remove();
}

function usageBar(ratio, tone, threshold) {
  const bar = document.createElement('div');
  bar.className = 'tray-thread-bar';
  bar.setAttribute('aria-hidden', 'true');
  bar.dataset.tone = tone;
  bar.style.setProperty('--usage', Math.min(100, ratio * 100) + '%');
  if (threshold) bar.style.setProperty('--threshold', percent(threshold));
  return bar;
}

function createThreadCard(key) {
  const card = document.createElement('article');
  card.className = 'tray-thread-card';
  card.dataset.key = key;
  card.innerHTML = `
    <div class="tray-thread-row">
      <h3 class="tray-thread-name"><span class="led"></span><span></span><small></small></h3>
      <strong class="tray-thread-status"></strong>
    </div>
    <div class="tray-thread-usage"></div>
    <div class="window-options" role="group"></div>
    <div class="tray-thread-row">
      <span class="tray-meta"></span>
      <div class="tray-sec-actions">
        <button type="button" class="mini-link" data-handoff></button>
        <button type="button" class="mini-link" data-reset></button>
      </div>
    </div>`;
  return card;
}

function showContextError(err) {
  if (el.briefPopover.open) contextActionError.textContent = err.message;
  else toast(err.message, 'error');
}

function renderWindowOptions(group, agentId, selected, max) {
  if (!max) {
    group.replaceChildren();
    delete group.dataset.key;
    return;
  }
  const room = scopeKey();
  const key = JSON.stringify([room, agentId, selected, max, isEnglish()]);
  const disabled = state.isBusy || state.strictBlind || state.contextHealth?.history?.maintenanceRunning;
  if (group.dataset.key === key) {
    for (const control of group.querySelectorAll('button,input')) {
      control.disabled = disabled || group.hasAttribute('aria-busy');
    }
    return;
  }
  group.dataset.key = key;
  group.replaceChildren();
  const history = agentId === null;
  const min = history ? 8000 : 32000;
  const units = history ? (isEnglish() ? 'characters' : '字符') : 'tokens';
  const caption = document.createElement('span');
  caption.textContent = history ? (isEnglish() ? 'History' : '历史窗口') : (isEnglish() ? 'Window' : '模型窗口');
  group.setAttribute('aria-label', caption.textContent + ' (' + units + ')');
  group.append(caption);
  const options = history ? [48000, 96000, 192000] : [200000, 400000, max];
  const presets = [...new Set(options.filter(size => size <= max))];
  function button(parent, text, onClick, pressed) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.disabled = Boolean(disabled);
    if (pressed !== undefined) btn.setAttribute('aria-pressed', String(pressed));
    btn.onclick = onClick;
    parent.append(btn);
    return btn;
  }
  async function save(size) {
    if (group.hasAttribute('aria-busy') || scopeKey() !== room) return;
    if (size === (selected ?? null)) {
      form.hidden = true;
      return;
    }
    const epoch = state.epoch;
    group.setAttribute('aria-busy', 'true');
    contextActionError.textContent = '';
    for (const control of group.querySelectorAll('button,input')) control.disabled = true;
    try {
      const res = await apiFetch('/api/context/window', {
        method: 'PATCH', body: JSON.stringify({ agentId, size }),
      });
      if (scopeKey() !== room || epoch !== state.epoch) return;
      if (!(state.contextHealth?.computedAt > res.contextHealth.computedAt)) state.contextHealth = res.contextHealth;
      if (!history) toast(isEnglish() ? 'Window change applies next turn' : '下轮生效，实际容量以模型回报为准');
    } catch (err) {
      if (scopeKey() === room) showContextError(err);
    } finally {
      group.removeAttribute('aria-busy');
      if (scopeKey() === room) renderContextTray();
    }
  }
  button(group, isEnglish() ? 'Auto' : '自动', () => save(null), !selected);
  for (const size of presets) {
    const text = size % 1000 === 0 ? size / 1000 + 'K' : count(size);
    button(group, text, () => save(size), selected === size);
  }
  const custom = Boolean(selected && !presets.includes(selected));
  const form = document.createElement('form');
  form.hidden = true;
  const input = document.createElement('input');
  input.type = 'number';
  input.inputMode = 'numeric';
  input.min = min;
  input.max = max;
  input.required = true;
  input.placeholder = min + '–' + max;
  input.setAttribute('aria-label', caption.textContent + ' (' + units + ')');
  const edit = button(group, custom ? count(selected) : t('自定义'), () => {
    form.hidden = !form.hidden;
    if (!form.hidden) {
      input.value = selected || '';
      input.select();
      input.focus();
    }
  }, custom);
  form.append(input, units);
  button(form, t('保存'), null).type = 'submit';
  button(form, t('取消'), () => { form.hidden = true; edit.focus(); });
  form.onsubmit = e => { e.preventDefault(); void save(input.valueAsNumber); };
  group.append(form);
}

function updateThreadCard(card, item) {
  const { name, reading, active, agentId } = item;
  const tone = windowTone(reading);
  card.querySelector('.led').style.background = resolveAgentVisual(agentId).color;
  card.querySelector('.tray-thread-name span:last-of-type').textContent =
    name + (item.slot === 'observer' ? ` (${t('旁观')})` : '');
  card.querySelector('small').textContent = item.agent?.model || item.agent?.adapter || '';
  const status = card.querySelector('.tray-thread-status');
  const usage = card.querySelector('.tray-thread-usage');
  const notes = [];
  const plan = item.codexWindow;
  const compactAt = plan?.compactAtTokens && state.contextHealth?.history?.autoCompactThreshold;
  renderWindowOptions(card.querySelector('.window-options'), agentId, plan?.requestedTokens,
    item.slot === 'primary' && plan?.maxTokens);
  usage.replaceChildren();
  status.dataset.tone = tone;
  status.classList.toggle('is-unknown', !reading);
  if (reading) {
    const { usedTokens, windowTokens, ratio, last } = reading;
    status.textContent = (last ? t('上次') + ' ' : '') + percent(ratio);
    const row = document.createElement('div');
    row.className = 'tray-thread-row';
    const left = document.createElement('span');
    left.textContent = count(usedTokens) + ' / ' + count(windowTokens) + ' tokens';
    const right = document.createElement('span');
    const remaining = count(windowTokens - usedTokens);
    right.textContent = isEnglish() ? `${remaining} left` : `剩余 ${remaining}`;
    row.append(left, right);
    usage.append(usageBar(ratio, tone, compactAt || item.autoHandoffThreshold), row);
    if (active) notes.push(t('更新中'));
    else if (last) notes.push(sampleTime(reading) || t('仅供参考'));
    else if (item.autoHandoffImminent && item.canHandoff) notes.push(t('下轮自动交接'));
    else if (!compactAt && item.autoHandoffThreshold && !item.pendingHandoff) {
      const limit = percent(item.autoHandoffThreshold);
      notes.push(isEnglish() ? `Auto handoff at ${limit}` : `达到 ${limit} 自动交接`);
    }
  } else {
    status.textContent = active ? t('更新中') : item.bound ? t('暂无窗口采样') : t('未建线程');
  }
  if (compactAt && !item.pendingHandoff && !active && !reading?.last) {
    notes.push(isEnglish() ? `Auto-compact at ${percent(compactAt)}` : `达到 ${percent(compactAt)} 时自动压缩`);
  }
  if (item.gapCount > 0) notes.push(isEnglish() ? `${item.gapCount} history gaps` : `历史缺口 ${item.gapCount} 条`);
  const queued = item.pendingHandoff && !item.autoHandoffImminent;
  if (queued) notes.push(t('已预约下轮交接'));
  const meta = card.querySelector('.tray-meta');
  meta.textContent = notes.join(' · ');
  meta.classList.toggle('is-warn', item.gapCount >= 8);
  const actions = item.slot === 'primary' && item.bound;
  meta.parentElement.classList.toggle('hidden', !notes.length && !actions);
  const handoff = card.querySelector('[data-handoff]');
  const reset = card.querySelector('[data-reset]');
  handoff.parentElement.classList.toggle('hidden', !actions);
  handoff.classList.toggle('hidden', !item.canHandoff || (item.autoHandoffImminent && !reading?.last));
  handoff.textContent = queued ? t('取消交接') : t('交接线程');
  reset.textContent = t('重开线程');
  for (const button of [handoff, reset]) {
    button.disabled = active || card.hasAttribute('aria-busy');
    button.onclick = async () => {
      if (button === reset && !window.confirm(isEnglish()
        ? `Restart ${name}'s thread? The room history will be kept.`
        : `重开「${name}」的线程？讨论室历史会保留。`)) return;
      card.setAttribute('aria-busy', 'true');
      contextActionError.textContent = '';
      handoff.disabled = reset.disabled = true;
      try {
        if (button === reset) await resetAgentNativeContext(agentId, name);
        else await queueAgentHandoff(agentId, name, !queued);
      } catch (err) {
        showContextError(err);
      } finally {
        card.removeAttribute('aria-busy');
        renderContextTray();
      }
    };
  }
}

function selectContextTab(selected) {
  contextActionError.textContent = '';
  for (const tab of contextTabs) {
    tab.setAttribute('aria-selected', String(tab === selected));
    tab.tabIndex = tab === selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).classList.toggle('hidden', tab !== selected);
  }
}

function closeContextDialog() {
  if (el.briefPopover.open) el.briefPopover.close();
  el.btnBriefTrigger.setAttribute('aria-expanded', 'false');
}

export function openBriefPopover(edit = false) {
  closeAllPopovers();
  state.activePopover = 'brief';
  el.briefInput.value = briefDrafts.get(scopeKey()) ?? state.pinnedBrief ?? '';
  selectContextTab(contextTabs[edit ? 1 : 0]);
  renderContextTray();
  el.btnBriefTrigger.setAttribute('aria-expanded', 'true');
  el.briefPopover.showModal();
  trayContext.scrollTop = 0;
  (edit ? el.briefInput : contextTabs[0]).focus({ preventScroll: true });
}

export async function appendPinnedBrief(rawText) {
  if (state.strictBlind) return toast(t('严格盲发期间暂不可修改讨论背景'), 'error');
  const key = scopeKey();
  if (!key) return;
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return;
  const snippet = trimmed.length > 1600 ? trimmed.slice(0, 1599) + '…' : trimmed;
  const previous = state.pinnedBrief || '';
  if (previous.includes(snippet)) {
    toast(t('讨论背景中已包含相同内容'), 'info', {
      actions: [{ label: t('编辑背景'), onClick: () => openBriefPopover(true) }],
    });
    return;
  }
  const next = previous.trim() ? previous.trim() + '\n\n' + snippet : snippet;
  try {
    await apiFetch('/api/config', {
      method: 'PATCH',
      body: JSON.stringify({ pinnedBrief: next }),
    });
    if (scopeKey() !== key) return;
    briefDrafts.delete(key);
    state.pinnedBrief = next;
    el.briefStripText.textContent = next;
    el.briefStrip.classList.toggle('hidden', !next || state.composerMode !== 'free');
    toast(t('已钉入本讨论室背景'), 'info', {
      actions: [
        { label: t('编辑'), onClick: () => { if (scopeKey() === key) openBriefPopover(true); } },
        {
          label: t('撤销'),
          onClick: async () => {
            if (scopeKey() !== key) return;
            try {
              await apiFetch('/api/config', {
                method: 'PATCH',
                body: JSON.stringify({ pinnedBrief: previous }),
              });
              if (scopeKey() !== key) return;
              state.pinnedBrief = previous;
              el.briefStripText.textContent = previous;
              el.briefStrip.classList.toggle('hidden', !previous || state.composerMode !== 'free');
              toast(t('已撤销刚钉入的背景'));
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        },
      ],
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function setComposerMode(mode, focus = true) {
  if (mode !== 'free' && state.pluginCreation) return toast(t('请先退出插件创建'));
  state.composerMode = mode;
  document.getElementById('attach-image').classList.toggle('hidden', mode !== 'free' || !!state.pluginCreation);
  document.getElementById('draft-images').classList.toggle('hidden', mode !== 'free');
  el.morphRt.classList.toggle('hidden', mode !== 'roundtable');
  el.morphVote.classList.toggle('hidden', mode !== 'vote');

  if (mode === 'roundtable') {
    el.msgInput.placeholder = t('输入圆桌脑暴议题，回车启动「并行盲发 → 交叉质询 → 扇入综合」...');
  } else if (mode === 'vote') {
    renderVoteChips();
    el.msgInput.placeholder = t('输入待投票表决的问题，回车后各模型将并行论证并计票...');
  } else {
    el.msgInput.placeholder = state.pluginCreation ? t('描述想创建或修改的插件…') : t('输入想法，@ 成员，/ 能力');
  }
  updatePrimaryButton();
  renderComposerQuote();
  el.briefStrip.classList.toggle('hidden', !state.pinnedBrief || mode !== 'free');
  if (focus) el.msgInput.focus();
}

function renderVoteChips() {
  el.voteChips.innerHTML = '';
  state.voteOptions.forEach((opt, idx) => {
    const chip = document.createElement('span');
    chip.className = 'vote-chip';
    const display = ['方案 A', '方案 B'].includes(opt) ? t(opt) : opt;
    chip.innerHTML = `<span>${escapeAttr(display)}</span><button type="button" title="${t('移除')}">×</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      state.voteOptions.splice(idx, 1);
      renderVoteChips();
    });
    el.voteChips.appendChild(chip);
  });
}

const TOKEN_BOUNDARY_RE = /[\s,.:;!?()[\]{}<>，。！？、：；（）【】《》「」『』〈〉]/u;
const HANDLE_CONTINUATION_RE = /[a-z0-9_.-]/i;
const ALL_MENTION_RE =
  /(?:^|[\s,.:;!?()[\]{}<>，。！？、：；（）【】《》「」『』〈〉])@(?:all|全体)(?=$|[\s,.:;!?()[\]{}<>，。！？、：；（）【】《》「」『』〈〉]|[^a-z0-9_.-])/iu;

function stripFencedCodeBlocks(text) {
  return String(text || '').replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, block => ' '.repeat(block.length));
}

function endsOnBoundary(segment, patternLength) {
  const nextChar = segment[patternLength];
  if (!nextChar) return true;
  if (nextChar === '/' || nextChar === '\\') return false;
  return TOKEN_BOUNDARY_RE.test(nextChar) || !HANDLE_CONTINUATION_RE.test(nextChar);
}

export function prepareDirectedQuote(quote, agent, turnId) {
  const initial = el.msgInput.value;
  const owner = scopeKey();
  const ranges = [];
  const parsed = resolveDraftTargets(initial, ranges);
  function apply(choice) {
    if (owner !== scopeKey() || initial !== el.msgInput.value) return;
    let next = initial;
    if (choice === 'replace') {
      for (const [i, length] of ranges.slice().reverse()) next = next.slice(0, i) + next.slice(i + length);
    }
    if (choice === 'replace' || (choice !== 'keep' && !parsed.targets.some(a => a.id === agent.id))) {
      next = '@' + agent.id + ' ' + next.trimStart();
    }
    if (choice === 'replace' || choice === 'direct') {
      if ((state.activeTurns.get(agent.id)?.turnId || undefined) !== turnId || !isAgentInRoom(agent.id)) {
        return toast(t('成员状态已变化，请重新选择'));
      }
      quote.expectedAgentId = agent.id;
      quote.expectedTurnId = turnId;
    }
    if (!setComposerQuote(quote)) return;
    el.msgInput.value = next;
    resizeComposerInput();
    setComposerMode('free');
  }
  if (!ranges.length || (!parsed.absentNames.length && parsed.targets.length === 1 && parsed.targets[0].id === agent.id)) {
    return apply('direct');
  }
  const dialog = document.getElementById('pass-conflict');
  dialog.querySelector('[value=keep]').hidden = quote.kind === 'note';
  dialog.querySelector('[value=replace]').textContent = t('改为仅发给 ') + agent.name;
  const both = dialog.querySelector('[value=both]');
  both.hidden = Boolean(turnId || parsed.targets.some(a => a.id === agent.id) || parsed.absentNames.length);
  both.textContent = t('同时询问 ') + agent.name;
  dialog.returnValue = '';
  dialog.onclose = () => {
    if (['keep', 'replace', 'both'].includes(dialog.returnValue)) apply(dialog.returnValue);
  };
  dialog.showModal();
}

function resolveDraftTargets(text, ranges) {
  const agents = getRoomAgents();
  const allAgents = state.config?.agents || [];
  const cleaned = stripFencedCodeBlocks(text);
  const all = ALL_MENTION_RE.test(cleaned);
  if (all && !ranges) {
    return { targets: agents, absentNames: [] };
  }

  // Build handle table over all global agents so we detect mentions of agents removed from this room.
  const handles = [];
  const seenPat = new Set();
  for (const a of allAgents) {
    const rawPatterns = [...(a.aliases || []), `@${a.id}`];
    for (const raw of rawPatterns) {
      const normalized = String(raw || '').trim().toLowerCase();
      if (!normalized) continue;
      const pattern = normalized.startsWith('@') ? normalized : `@${normalized}`;
      if (pattern === '@all' || pattern === '@全体' || seenPat.has(pattern)) continue;
      seenPat.add(pattern);
      handles.push({ agent: a, pattern });
    }
  }
  if (all) handles.push({ pattern: '@all' }, { pattern: '@全体' });
  handles.sort((a, b) => b.pattern.length - a.pattern.length);

  const lower = cleaned.toLowerCase();
  const matched = [];
  const absentNames = [];
  const seenAgent = new Set();

  for (let i = 0; i < lower.length; i += 1) {
    if (lower[i] !== '@') continue;
    if (i > 0 && HANDLE_CONTINUATION_RE.test(lower[i - 1] || '')) continue;
    const segment = lower.slice(i);
    const hit = handles.find(
      (candidate) => segment.startsWith(candidate.pattern) && endsOnBoundary(segment, candidate.pattern.length),
    );
    if (!hit) continue;
    ranges?.push([i, hit.pattern.length]);
    if (hit.agent && !seenAgent.has(hit.agent.id)) {
      seenAgent.add(hit.agent.id);
      if (isAgentInRoom(hit.agent.id)) {
        matched.push(hit.agent);
      } else {
        absentNames.push(hit.agent.name);
      }
    }
    i += hit.pattern.length - 1;
  }

  if (ranges) return { targets: all ? agents : matched, absentNames };
  if (absentNames.length > 0) return { targets: matched, absentNames };
  if (matched.length > 0) return { targets: matched, absentNames: [] };
  if (agents.length === 0) return { targets: [], absentNames: [] };
  // Mirror fallbackTarget policy
  const policy = state.config?.fallbackTarget || 'last-responder';
  if (policy === 'all') return { targets: agents, absentNames: [] };
  if (policy === 'last-responder') {
    for (let i = (state.messages || []).length - 1; i >= 0; i -= 1) {
      const m = state.messages[i];
      if (m?.role === 'agent' && !m.meta?.roomMessageId && m.meta?.status !== 'failed' && m.meta?.status !== 'canceled') {
        const found = agents.find((a) => a.id === m.senderId);
        if (found) return { targets: [found], absentNames: [] };
      }
    }
  }
  return { targets: agents[0] ? [agents[0]] : [], absentNames: [] };
}

function setDirectedAction(action, recipient) {
  const detail = document.createElement('span');
  detail.textContent = ' ' + recipient;
  el.btnPrimaryAction.replaceChildren(action, detail);
}

function directedDraftIssue(text) {
  const quote = state.activeQuote;
  if (state.composerMode !== 'free' || !quote?.expectedAgentId) return '';
  const { expectedAgentId, expectedTurnId } = quote;
  if (state.activeTurns.get(expectedAgentId)?.turnId !== expectedTurnId) {
    return expectedTurnId ? t('原任务已结束') : t('成员已开始新任务');
  }
  const ranges = [];
  const { targets, absentNames } = resolveDraftTargets(text, ranges);
  if (!ranges.length || absentNames.length || targets.length !== 1 || targets[0].id !== expectedAgentId) {
    return t('接收人已变化');
  }
  return '';
}

export function updatePrimaryButton() {
  const busy = state.isBusy || state.activeTurns.size > 0 || state.activeProtocol === 'workflow';
  const creation = state.pluginCreation;
  document.getElementById('plugin-chip').hidden = !creation;
  if (creation) {
    if (creation.requestId && !busy) {
      const message = state.messages.findLast(m => m.meta?.pluginRequest === creation.requestId &&
        m.meta.pluginRoom === state.sessionId && m.meta.pluginDraft?.status === 'valid');
      if (message) {
        creation.base = message.meta.pluginDraft;
      }
    }
    document.getElementById('plugin-chip-label').textContent = creation.base?.name || t('创建插件');
  }
  const text = el.msgInput.value.trim();
  const hasImages = state.composerMode === 'free' && draftImages.length > 0;
  const hasText = hasImages ? draftImages.every(item => item.ready && !item.error) : text.length > 0;
  const suggestion = document.getElementById('mail-suggest');
  const intent = state.composerMode === 'free' && /^(?:请)?(?:帮我)?(问一下|问问|询问|通知|告诉)\s*([^，,：:\n]{1,64})[，,：:]\s*([\s\S]+)$/.exec(text);
  const matches = intent && state.sessions.filter(s => s.id !== state.sessionId && s.worktreeAvailable !== false &&
    s.displayTitle === intent[2].trim());
  suggestion.hidden = !!creation || hasImages || !matches || matches.length !== 1;
  if (!suggestion.hidden) {
    const mode = ['通知', '告诉'].includes(intent[1]) ? 'notify' : 'ask';
    suggestion.textContent = t('起草跨室') + (mode === 'ask' ? t('提问') : t('通知')) + ' → ' + matches[0].displayTitle;
    suggestion.onclick = () => openMail({ to: matches[0].id, mode, text: intent[3], onSent() {
      if (el.msgInput.value.trim() === text) {
        el.msgInput.value = '';
        resizeComposerInput();
        updatePrimaryButton();
      }
    } });
  }

  const chip = document.getElementById('draft-target');
  const { targets, absentNames } = resolveDraftTargets(text);
  const names = targets.map(a => a.name).join('、');
  const routes = targets.map(a => state.activeTurns.has(a.id) ? '纸条' : '启动');
  const routing = routes.join('、');
  const routeLabel = isEnglish() ? routes.map(r => r === '纸条' ? 'send note' : 'start task').join(', ') : routing;
  if (absentNames.length > 0 && state.composerMode === 'free') {
    chip.hidden = false;
    chip.classList.add('warn');
    chip.textContent = t('不在本室: ') + absentNames.join('、');
    chip.title = t('所提及成员不在当前讨论室，点击「编辑智能体」可将其加入');
  } else {
    chip.classList.remove('warn');
    chip.hidden = state.composerMode !== 'free' || !names;
    chip.textContent = t('发给') + ' ' + names;
    chip.title = names + ' · ' + routeLabel + t('（点击写入点名）');
  }
  const curScope = scopeKey();
  const issue = directedDraftIssue(text);
  if (!issue && text && !chip.hidden && absentNames.length === 0 && routePreview?.session === curScope &&
      routePreview.text === text && routePreview.routing !== routing) toast(t('目标状态已变化，当前将') + routeLabel);
  routePreview = { text, routing, session: curScope };
  const blockedByWorkspace = Boolean(state.removedWorkspace || (state.workspaceAvailability && state.workspaceAvailability !== 'ready'));
  const workflow = state.activeProtocol === 'workflow';
  const isGoal = state.activeProtocol === 'goal';
  document.getElementById('stop-all').classList.toggle('hidden', !busy || (hasText && !workflow && !isGoal));
  el.btnPrimaryAction.disabled = !hasText || blockedByWorkspace;
  el.btnPrimaryAction.classList.remove('mode-abort', 'mode-steer', 'mode-concurrent', 'mode-inbox');
  const isRoundtable = state.activeProtocol === 'roundtable';
  const isVote = state.activeProtocol === 'vote';
  const allTargetsRunningAside =
    targets.length > 0 && targets.every((a) => state.activeTurns.get(a.id)?.isAside);
  const canForceSteer = !state.activeQuote?.expectedAgentId && busy && hasText && !isVote && !workflow && !isGoal && (!isRoundtable || allTargetsRunningAside);
  if (el.btnForceSteer) {
    el.btnForceSteer.classList.toggle('hidden', !canForceSteer);
  }

  if (creation && busy) {
    el.btnForceSteer?.classList.add('hidden');
    document.getElementById('stop-all').classList.remove('hidden');
    el.btnPrimaryAction.disabled = true;
    el.btnPrimaryAction.textContent = t('生成中');
    el.btnPrimaryAction.title = t('请等当前任务结束后再创建插件');
    return;
  }
  if (issue) {
    chip.hidden = false;
    chip.classList.add('warn');
    chip.textContent = issue;
    chip.title = t('请核对接收人，或在引用栏转为普通追问');
    el.btnPrimaryAction.disabled = true;
    el.btnPrimaryAction.textContent = t('未发送');
    el.btnPrimaryAction.title = chip.title;
    return;
  }
  if (busy) {
    if (hasText) {
      if (workflow) {
        el.btnPrimaryAction.disabled = true;
        el.btnPrimaryAction.textContent = t('工作流运行中');
        el.btnPrimaryAction.title = t('请等待当前工作流完成或停止本会话');
        return;
      }
      if (isGoal) {
        el.btnPrimaryAction.disabled = blockedByWorkspace;
        el.btnPrimaryAction.classList.add('mode-inbox');
        el.btnPrimaryAction.textContent = t('发送插话');
        el.btnPrimaryAction.title = t('向自主团队注入监督者补充指令（实时递纸条 + 下轮必读）');
        return;
      }
      if (isVote) {
        el.btnPrimaryAction.disabled = true;
        el.btnPrimaryAction.textContent = t('投票中');
        el.btnPrimaryAction.title = t('投票协议进行中（防锚定独占），请等待完成或点击中止');
        return;
      }
      const busyTargets = targets.filter((a) => state.activeTurns.has(a.id));
      const idleTargets = targets.filter((a) => !state.activeTurns.has(a.id));

      if (idleTargets.length > 0 && busyTargets.length === 0) {
        const name = resolveAgentVisual(idleTargets[0].id).name;
        const label = idleTargets.length === 1 ? name : isEnglish() ? `${idleTargets.length} idle agents` : `${idleTargets.length} 个空闲节点`;
        el.btnPrimaryAction.classList.add('mode-concurrent');
        setDirectedAction(isRoundtable ? t('旁路问') : t('并发问'), label);
        el.btnPrimaryAction.title = isRoundtable
          ? t('圆桌旁路并发：可查看运行中圆桌队友实时进度并代你递纸条，不污染圆桌纪要')
          : t('不打断正在工作的节点，立即并发唤醒目标并自动共享实时进度');
      } else if (busyTargets.length > 0 && idleTargets.length === 0) {
        const name = resolveAgentVisual(busyTargets[0].id).name;
        const label = busyTargets.length === 1 ? name : isEnglish() ? `${busyTargets.length} agents` : `${busyTargets.length} 个节点`;
        el.btnPrimaryAction.classList.add('mode-inbox');
        setDirectedAction(t('递纸条'), t('给 ') + label);
        el.btnPrimaryAction.title = isRoundtable
          ? t('不打断当前圆桌进度，通过步间信箱实时投递（收尾未读自动带入下一阶段）')
          : t('不打断当前进度，通过步间信箱实时投递给正在工作的节点');
      } else if (busyTargets.length > 0 && idleTargets.length > 0) {
        el.btnPrimaryAction.classList.add('mode-inbox');
        el.btnPrimaryAction.textContent = isRoundtable ? t('纸条+旁路') : t('纸条+并发');
        el.btnPrimaryAction.title = t('忙碌节点走步间信箱，空闲节点立即并发启动');
      } else {
        el.btnPrimaryAction.classList.add('mode-concurrent');
        el.btnPrimaryAction.textContent = t('并发发送');
        el.btnPrimaryAction.title = t('按目标状态自动并发启动或投递步间信箱');
      }
    } else {
      el.btnPrimaryAction.textContent = t('发送');
      el.btnPrimaryAction.title = t('输入消息后发送');
    }
    return;
  }

  if (state.composerMode === 'roundtable') {
    el.btnPrimaryAction.textContent = t('启动圆桌');
  } else if (state.composerMode === 'vote') {
    el.btnPrimaryAction.textContent = t('发起投票');
  } else {
    el.btnPrimaryAction.textContent = t('发送');
  }
  el.btnPrimaryAction.title = t('Enter 发送，Shift+Enter 换行');
}

async function submitComposer(forceMode) {
  const busy = state.isBusy || state.activeTurns.size > 0;
  const text = el.msgInput.value.trim();

  const staged = state.composerMode === 'free' ? draftImages : [];
  const creation = state.pluginCreation;
  if (creation) {
    if (busy || forceMode === 'steer' || creation.submitting) return toast(t('请等当前任务结束后再创建插件'));
    if (staged.length || state.activeQuote || state.composerMode !== 'free')
      return toast(t('请先切回普通消息并处理引用和附件'));
    if (state.pluginContract?.version !== 1) return toast(t('请先退出插件创建'));
  }
  if (!text && !staged.length) return;
  if (staged.some(item => !item.ready || item.error)) return toast(t('请等附件读取完成，或移除读取失败的文件。'));
  const images = staged.filter(item => item.kind === 'image' && item.src);
  const attachments = staged.filter(item => item.kind !== 'image' && item.data);
  if (state.activeProtocol === 'workflow') return toast(t('请先等待工作流完成或停止本会话'));
  if (state.removedWorkspace) {
    return toast(t('当前工作区已从列表移除，请先返回启动项目或选择其他工作区。'), 'error');
  }
  if (state.workspaceAvailability && state.workspaceAvailability !== 'ready') {
    return toast(state.workspaceAvailabilityReason || t('工作区目录不可用，请先重新检测或返回启动项目。'), 'error');
  }
  const issue = directedDraftIssue(text);
  if (issue) return toast(issue + t('，请核对接收人或转为普通追问。'));
  if (forceMode === 'steer' && state.activeQuote?.expectedAgentId) return toast(t('请先转为普通追问。'));
  if (forceMode === 'steer' && !confirm(t('确认中断当前任务并按新消息重跑？'))) return;
  const sentWorkspaceId = state.workspaceId;
  const sentSessionId = state.sessionId;
  const sentScope = scopeKey(sentWorkspaceId, sentSessionId);
  const sentDraft = composerDraft();
  const sentToken = ++submitVersion;

  if (busy && state.composerMode !== 'free') return toast(t('请等当前任务结束后再启动圆桌或投票'));
  if (!busy && state.composerMode === 'roundtable') {
    el.msgInput.value = '';
    el.msgInput.style.height = 'auto';
    const rounds = Number(el.rtRounds.value) || 1;
    const synth = el.rtSynth.value || undefined;
    const strict = Boolean(el.rtStrict?.checked);
    const verifierId = el.rtVerifier?.value || undefined;
    setComposerMode('free');
    try {
      await apiFetch('/api/roundtable', {
        method: 'POST',
        body: JSON.stringify({
          topic: text,
          crossRounds: rounds,
          synthesizerId: synth,
          strict,
          ...(verifierId ? { verifierId } : {}),
        }),
      });
    } catch (err) {
      if (scopeKey() === sentScope && !el.msgInput.value.trim()) {
        el.msgInput.value = text;
        setComposerMode('roundtable');
        resizeComposerInput();
        updatePrimaryButton();
      } else if (scopeKey() !== sentScope && !state.draftsBySession.get(sentScope)?.text) {
        state.draftsBySession.set(sentScope, sentDraft);
      }
      toast(err.message, 'error');
    }
    return;
  }

  if (!busy && state.composerMode === 'vote') {
    if (state.voteOptions.length < 2) {
      toast(t('投票至少需要 2 个选项'), 'error');
      return;
    }
    el.msgInput.value = '';
    el.msgInput.style.height = 'auto';
    const opts = [...state.voteOptions];
    setComposerMode('free');
    try {
      await apiFetch('/api/vote', {
        method: 'POST',
        body: JSON.stringify({ question: text, options: opts }),
      });
    } catch (err) {
      if (scopeKey() === sentScope && !el.msgInput.value.trim()) {
        el.msgInput.value = text;
        setComposerMode('vote');
        resizeComposerInput();
        updatePrimaryButton();
      } else if (scopeKey() !== sentScope && !state.draftsBySession.get(sentScope)?.text) {
        state.draftsBySession.set(sentScope, sentDraft);
      }
      toast(err.message, 'error');
    }
    return;
  }

  const sentQuote = state.activeQuote ? { ...state.activeQuote } : null;
  el.msgInput.value = '';
  el.msgInput.style.height = 'auto';
  if (staged.length) setImages();
  clearComposerQuote();
  updatePrimaryButton();
  safeRenderContextRibbon();
  const mode = forceMode === 'steer' ? 'steer' : 'auto';
  const pluginCreation = creation ? { version: 1, baseDraftId: creation.base?.id } : undefined;
  const signature = JSON.stringify([sentWorkspaceId, sentSessionId, text, mode, sentQuote, staged.map(item => item.id), pluginCreation]);
  const clientRequestId = retryDraft?.signature === signature ? retryDraft.clientRequestId : (crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-'));
  retryDraft = undefined;
  if (creation) {
    creation.submitting = true;
    creation.requestId = clientRequestId;
  }
  try {
    const endpoint = attachments.length
      ? '/api/message/attachments'
      : images.length
        ? '/api/message/images'
        : '/api/message';
    const receipt = await apiFetch(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        text,
        ...(images.length && { images: images.map(item => item.src) }),
        ...(attachments.length && {
          attachments: attachments.map(item => ({
            name: item.name,
            mime: item.mime,
            size: item.size,
            data: item.data,
          })),
        }),
        sessionId: sentSessionId,
        clientRequestId,
        pluginCreation,
        mode,
        ...(sentQuote
          ? {
              expectedAgentId: sentQuote.expectedAgentId,
              expectedTurnId: sentQuote.expectedTurnId,
              quote: sentQuote.kind === 'note' ? undefined : {
                messageId: sentQuote.messageId,
                origin: sentQuote.origin,
                kind: sentQuote.kind,
                sources: sentQuote.sources,
                seq: sentQuote.seq,
                senderId: sentQuote.senderId,
                senderName: sentQuote.senderName,
                excerpt: sentQuote.excerpt,
              },
            }
          : {}),
      }),
    });
    if (receipt.quoteTruncated && sentScope === scopeKey()) toast(t('引文超出上下文预算，已保留首尾并标注省略'));
  } catch (err) {
    if (scopeKey() === sentScope) {
      if (!el.msgInput.value.trim() && !draftImages.length && submitVersion === sentToken && state.pluginCreation === creation) {
        retryDraft = { signature, clientRequestId };
        el.msgInput.value = text;
        if (staged.length) setImages(staged);
        if (sentQuote && !state.activeQuote) setComposerQuote(sentQuote);
        resizeComposerInput();
        updatePrimaryButton();
      } else {
        toast(`${t('发送失败（已保留你新编辑的草稿）：')}${err.message}`, 'error');
        return;
      }
    } else if (!state.draftsBySession.get(sentScope)?.text && !state.draftsBySession.get(sentScope)?.images?.length &&
        state.draftsBySession.get(sentScope)?.pluginCreation === creation) {
      state.draftsBySession.set(sentScope, sentDraft);
    }
    toast(err.message, 'error');
  } finally {
    if (creation) creation.submitting = false;
  }
}

function detectTriggers() {
  const val = el.msgInput.value;
  const caret = el.msgInput.selectionStart ?? val.length;
  const prefix = val.slice(0, caret);

  if (state.composerMode === 'free' && /^#[^#\s]*$/.test(val) && caret === val.length) {
    renderCommandPopover(val.slice(1), 'rooms');
    return;
  }

  const slashMatch = /^\s*\/([\p{L}\p{N}_-]*)$/u.exec(val);
  if (slashMatch && caret === val.length && state.composerMode === 'free') {
    state.mentionRange = null;
    state.popoverIndex = 0;
    renderCommandPopover(slashMatch[1] || '');
    return;
  }

  const mentionTrigger = matchMentionTrigger(prefix);
  if (mentionTrigger) {
    state.mentionRange = { start: mentionTrigger.start, end: caret, query: mentionTrigger.query };
    state.popoverIndex = 0;
    renderMentionPopover(mentionTrigger.query);
    return;
  }

  if (['mention', 'command', 'rooms'].includes(state.activePopover)) {
    closeAllPopovers();
  }
}

export function bindComposerEvents() {
  bindImages(updatePrimaryButton);
  document.getElementById('plugin-leave').onclick = () => {
    state.pluginCreation = undefined;
    setComposerMode('free');
  };
  document.getElementById('plugin-manual').onclick = () => showPluginProject();
  for (const button of document.querySelectorAll('.plugin-launch')) {
    button.addEventListener('click', () => showPlugins(button));
  }
  // Reflow a draft when the sidebars or delivery controls change the available width.
  let inputWidth = el.msgInput.clientWidth;
  new ResizeObserver(() => {
    if (el.msgInput.clientWidth === inputWidth) return;
    inputWidth = el.msgInput.clientWidth;
    resizeComposerInput();
  }).observe(el.msgInput);

  document.getElementById('draft-target').addEventListener('click', () => {
    const { targets, absentNames } = resolveDraftTargets(el.msgInput.value.trim());
    if (absentNames.length > 0) {
      openMembersPopover();
      return;
    }
    for (const a of targets.reverse()) {
      const handle = a.aliases?.[0] || '@' + a.id;
      if (!el.msgInput.value.includes(handle)) insertIntoComposer(handle);
    }
  });
  document.getElementById('stop-all').addEventListener('click', async () => {
    try {
      await apiFetch('/api/stop', { method: 'POST', body: '{}' });
    } catch (err) { toast(err.message, 'error'); }
  });
  el.btnClearQuote?.addEventListener('click', () => { clearComposerQuote(); updatePrimaryButton(); });

  el.msgInput.addEventListener('input', () => {
    resizeComposerInput();
    updatePrimaryButton();
    safeRenderContextRibbon();
    detectTriggers();
  });

  el.msgInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && e.repeat && !e.shiftKey) { e.preventDefault(); return; }
    if (['mention', 'command', 'rooms'].includes(state.activePopover)) {
      navigateChoices(e, state.activePopover === 'mention' ? el.mentionPopover : commandResults);
      if (e.defaultPrevented || e.key === 'Tab') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAllPopovers();
        return;
      }
    }

    if (e.key === 'Escape' && state.composerMode !== 'free') {
      e.preventDefault();
      setComposerMode('free');
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitComposer();
    }
  });

  el.btnPrimaryAction.addEventListener('click', () => void submitComposer('auto'));
  el.btnForceSteer?.addEventListener('click', () => void submitComposer('steer'));

  el.voteOptionInput?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && e.repeat && !e.shiftKey) { e.preventDefault(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = el.voteOptionInput.value.trim();
      if (!val) return;
      if (!state.voteOptions.includes(val)) {
        state.voteOptions.push(val);
        renderVoteChips();
      }
      el.voteOptionInput.value = '';
    }
  });

  document.querySelectorAll('[data-reset-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setComposerMode('free'));
  });
  document.querySelectorAll('[data-close-popovers]').forEach((btn) => {
    btn.addEventListener('click', closeAllPopovers);
  });

  el.btnOpenStudio?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.activePopover === 'members') closeAllPopovers(false);
    else openMembersPopover();
  });

  el.btnCmdTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.activePopover === 'catalog') return closeAllPopovers(true);
    commandSearch.value = '';
    renderCommandPopover('', 'catalog');
    commandSearch.focus({ preventScroll: true });
  });
  commandSearch.addEventListener('input', () => renderCommandPopover(commandSearch.value, 'catalog'));
  commandSearch.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || (e.key === 'Enter' && e.repeat)) return;
    if (e.key !== 'Tab') navigateChoices(e, commandResults);
  });
  el.msgInput.addEventListener('focus', () => {
    if (state.activePopover === 'catalog') closeAllPopovers();
  });

  el.btnPermTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.activePopover === 'perm') closeAllPopovers();
    else openPermPopover();
  });

  el.btnBriefTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.activePopover === 'brief') closeAllPopovers();
    else openBriefPopover();
  });

  el.briefStrip.addEventListener('click', (e) => {
    e.stopPropagation();
    openBriefPopover(true);
  });

  for (const tab of contextTabs) {
    tab.addEventListener('click', () => selectContextTab(tab));
    tab.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === 'Home' ? contextTabs[0] : e.key === 'End' ? contextTabs[1] : contextTabs.find(t => t !== tab);
      selectContextTab(next);
      next.focus();
    });
  }
  el.briefPopover.addEventListener('cancel', e => {
    e.preventDefault();
    closeAllPopovers(true);
  });
  el.briefPopover.addEventListener('click', e => {
    if (e.target !== el.briefPopover) return;
    const box = el.briefPopover.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
      closeAllPopovers(true);
    }
  });
  el.briefInput.addEventListener('input', () => {
    briefDrafts.set(scopeKey(), el.briefInput.value);
    renderBriefPreview();
  });

  memoryToggle.addEventListener('click', async () => {
    contextActionError.textContent = '';
    memoryToggle.setAttribute('aria-busy', 'true');
    memoryToggle.disabled = true;
    try {
      await apiFetch('/api/memory/toggle', {
        method: 'POST',
        body: JSON.stringify({ enabled: state.projectMemory?.enabled === false }),
      });
    } catch (err) {
      showContextError(err);
    } finally {
      memoryToggle.removeAttribute('aria-busy');
      memoryToggle.disabled = state.strictBlind;
    }
  });
  document.getElementById('tray-memory-manage').addEventListener('click', () => {
    closeAllPopovers();
    hooks.openInspectorTab('panel-memory');
  });
  compactButton.addEventListener('click', () => {
    closeAllPopovers();
    void compactHistory();
  });
  if (cancelMaintenanceButton) {
    cancelMaintenanceButton.addEventListener('click', async () => {
      contextActionError.textContent = '';
      cancelMaintenanceButton.disabled = true;
      try {
        await cancelContextMaintenance();
        renderContextTray();
      } catch (err) {
        showContextError(err);
      } finally {
        cancelMaintenanceButton.disabled = false;
      }
    });
  }

  async function saveBrief(clear) {
    const key = scopeKey();
    const text = el.briefInput.value;
    if (clear && (text || state.pinnedBrief) && !window.confirm(t('清空本讨论室的约束及未保存草稿？'))) return;
    const previous = briefDrafts.get(key);
    closeAllPopovers();
    try {
      await apiFetch('/api/config', {
        method: 'PATCH',
        body: JSON.stringify({ pinnedBrief: clear ? '' : text }),
      });
      if (briefDrafts.get(key) === previous) briefDrafts.delete(key);
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  el.btnSaveBrief.addEventListener('click', () => void saveBrief(false));
  el.btnClearBrief.addEventListener('click', () => void saveBrief(true));

  el.btnTokenBreakdown?.addEventListener('click', (e) => {
    e.stopPropagation();
    hooks.setTokenPopoverOpen(!state.tokenPopoverOpen);
  });

  document.addEventListener('click', (e) => {
    if (state.tokenPopoverOpen && !e.target.closest('.token-popover-anchor')) {
      hooks.setTokenPopoverOpen(false);
    }
    if (!state.activePopover) return;
    if (!el.composerShell.contains(e.target)) {
      closeAllPopovers();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && e.repeat && !e.shiftKey) { e.preventDefault(); return; }
    if (e.key === 'Escape') {
      if (el.gitDialog?.open) return;
      if (state.tokenPopoverOpen) {
        hooks.setTokenPopoverOpen(false);
        return;
      }
      if (state.studioOpen) {
        hooks.closeNodeStudio();
        return;
      }
      if (state.activePopover) {
        closeAllPopovers(true);
        return;
      }
      if (state.searchOpen) {
        hooks.toggleTimelineSearch(false);
      }
    }
  });

  // Highlight agent messages on Minimap when hovering node pills
  el.nodePills?.addEventListener('mouseover', (e) => {
    const pill = e.target.closest('.node-pill[data-agent-id]');
    minimap.setHighlightedAgent(pill ? pill.dataset.agentId : null);
  });
  el.nodePills?.addEventListener('mouseleave', () => {
    minimap.setHighlightedAgent(null);
  });
}
