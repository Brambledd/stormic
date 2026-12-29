import { systemText, t } from './i18n.js';
import { apiFetch, el, escapeAttr, getActiveWorkspaceLabel, scopeKey, state, toast } from './state.js';
import { buildCommitMessageSuggestion } from './git-commit-summary.js';

let hooks = {
  openPlanFileDiff: () => {},
  refreshStatus: async () => {},
  renderPanel: () => {},
};

export function initGitCommit(callbacks) {
  hooks = { ...hooks, ...callbacks };
}

function splitDirAndName(relPath) {
  const idx = relPath.lastIndexOf('/');
  if (idx === -1) return { dir: '', name: relPath };
  return { dir: relPath.slice(0, idx), name: relPath.slice(idx + 1) };
}

function resolveDraftKey(sessionId = state.sessionId) {
  if (!sessionId) return '';
  return String(sessionId).includes('::') ? sessionId : scopeKey(state.workspaceId, sessionId);
}

export function buildSessionCommitSummary(planFiles = [], sessionId = state.sessionId, headCommittedAtMs = 0) {
  const key = resolveDraftKey(sessionId);
  const lastCommitAtMs = key ? state.git.lastCommitAtBySession.get(key) || 0 : 0;
  return buildCommitMessageSuggestion({
    planFiles,
    messages: state.messages,
    lastCommitAtMs,
    headCommittedAtMs,
  });
}

export function getCommitDraft(sessionId = state.sessionId) {
  const key = resolveDraftKey(sessionId);
  if (!key) return '';
  return state.git.commitDraftBySession.get(key) || '';
}

export function getCommitDraftSource(sessionId = state.sessionId) {
  const key = resolveDraftKey(sessionId);
  if (!key) return null;
  return state.git.commitDraftSourceBySession.get(key) || null;
}

export function setCommitDraft(text, sessionId = state.sessionId, source = 'user') {
  const key = resolveDraftKey(sessionId);
  if (!key) return;
  if (!text) {
    state.git.commitDraftBySession.delete(key);
    state.git.commitDraftSourceBySession.delete(key);
  } else {
    state.git.commitDraftBySession.set(key, text);
    state.git.commitDraftSourceBySession.set(key, source);
  }
}

export function invalidateCommitPlan() {
  state.git.activePlan = null;
}

export function invalidatePushPlan() {
  state.git.activePushPlan = null;
}

function buildPlanFileRow(f) {
  const { dir, name } = splitDirAndName(f.path);
  const opCls = f.kind === 'added' ? 'op-A' : f.kind === 'deleted' ? 'op-D' : f.kind === 'renamed' ? 'op-R' : '';
  const addHtml = typeof f.additions === 'number' ? `<span class="git-add">+${f.additions}</span>` : '';
  const delHtml = typeof f.deletions === 'number' ? `<span class="git-del">−${f.deletions}</span>` : '';
  const fallbackStat = !addHtml && !delHtml ? '<span class="git-muted">—</span>' : '';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'git-file-row';
  btn.innerHTML = `
    <span class="git-op ${opCls}">${escapeAttr(f.statusCode || 'M')}</span>
    <span class="git-file-main">
      <span class="git-file-name">${escapeAttr(name)}</span>
      <span class="git-file-dir">${escapeAttr(f.oldPath ? `${f.oldPath} → ${f.path}` : dir || t('项目根目录'))}</span>
    </span>
    <span class="git-file-counts">${addHtml}${delHtml}${fallbackStat}</span>
  `;
  return btn;
}

export function renderCommitReviewDialog(plan, errorBanner = '', isStale = false) {
  if (!el.gitDialog || !plan) return;
  state.git.activePlan = isStale ? null : plan;

  const repoShort = getActiveWorkspaceLabel(t('工作区'));
  el.gitDialogTitle.textContent = t('核对本地提交');
  el.gitDialogContext.textContent = `${repoShort}${state.cwd ? ` (${state.cwd})` : ''} · ${plan.branch} @ ${plan.headOid.slice(0, 7)} ${t('· 树')} ${plan.treeOid.slice(0, 7)}`;

  const wrap = document.createElement('div');
  wrap.className = 'git-review-body';

  if (errorBanner) {
    const errNote = document.createElement('p');
    errNote.className = 'git-note err';
    errNote.textContent = errorBanner;
    wrap.appendChild(errNote);
  }

  for (const w of plan.warnings || []) {
    const note = document.createElement('p');
    note.className = 'git-note warn';
    note.textContent = systemText(w);
    wrap.appendChild(note);
  }

  const secHead = document.createElement('div');
  secHead.className = 'git-section-head';
  secHead.innerHTML = `<h3>${t('即将提交的文件（点击可复查已暂存差异）')}</h3><span>${plan.files.length} ${t('个')}</span>`;
  wrap.appendChild(secHead);

  const list = document.createElement('div');
  list.className = 'git-review-list';
  for (const f of plan.files) {
    const row = buildPlanFileRow(f);
    row.addEventListener('click', () => hooks.openPlanFileDiff(f, plan.planId));
    list.appendChild(row);
  }
  wrap.appendChild(list);

  const labelRow = document.createElement('div');
  labelRow.className = 'git-commit-label-row';
  const label = document.createElement('label');
  label.className = 'git-commit-label';
  label.htmlFor = 'git-commit-message';
  label.textContent = t('提交说明 / Commit Message（必填）');
  const draftBadge = document.createElement('span');
  draftBadge.className = 'git-commit-draft-badge';
  labelRow.append(label, draftBadge);
  wrap.appendChild(labelRow);

  const textarea = document.createElement('textarea');
  textarea.id = 'git-commit-message';
  textarea.className = 'git-commit-textarea';
  textarea.placeholder = t('概括本次本地提交的目的（如：新增 Git 推送确认弹窗）');

  const existingDraft = getCommitDraft();
  const existingSource = getCommitDraftSource();
  let autoHintText = '';
  if ((existingSource === 'user' || existingSource === 'ai:' + plan.headOid + ':' + plan.treeOid) && existingDraft.trim()) {
    textarea.value = existingDraft;
  } else {
    const suggested = buildSessionCommitSummary(plan.files, state.sessionId, plan.headCommittedAtMs || 0);
    if (suggested.text) {
      textarea.value = suggested.text;
      setCommitDraft(suggested.text, state.sessionId, 'auto');
      autoHintText = suggested.fromSession ? t('已匹配暂存内容与会话改动') : t('已按待提交模块自动简述');
    } else {
      textarea.value = '';
    }
  }
  draftBadge.textContent = autoHintText;
  wrap.appendChild(textarea);

  const tools = document.createElement('div');
  tools.className = 'git-commit-tools';
  const draftBtn = document.createElement('button');
  draftBtn.type = 'button';
  draftBtn.className = 'git-btn-outline';
  draftBtn.textContent = t('重新生成总结');
  draftBtn.title = t('按暂存区重新生成本地摘要');
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'git-btn-outline';
  clearBtn.textContent = t('清空');
  clearBtn.title = t('清空提交说明以便手动填写');
  const refineBtn = document.createElement('button');
  refineBtn.type = 'button';
  refineBtn.className = 'git-btn-outline';
  refineBtn.textContent = t('AI 精炼');
  refineBtn.title = plan.reviewer ? t('将暂存差异交给 ') + plan.reviewer.name : t('请先启用支持只读的模型');
  const protectedFiles = plan.files.some(f => f.protected);
  if (protectedFiles) refineBtn.title = t('包含受保护文件，无法精炼');
  tools.append(draftBtn, refineBtn, clearBtn);
  wrap.appendChild(tools);

  el.gitDialogBody.innerHTML = '';
  el.gitDialogBody.appendChild(wrap);

  el.gitDialogFoot.innerHTML = '';
  const metaSpan = document.createElement('span');
  metaSpan.className = 'git-dialog-foot-meta';
  metaSpan.textContent = t('仅本地提交，不自动推送、不跳过钩子');
  el.gitDialogFoot.appendChild(metaSpan);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'git-btn-outline';
  cancelBtn.textContent = t('关闭');
  cancelBtn.addEventListener('click', () => el.gitDialog.close());
  el.gitDialogFoot.appendChild(cancelBtn);

  const reprepareBtn = document.createElement('button');
  reprepareBtn.type = 'button';
  reprepareBtn.className = isStale ? 'git-btn-outline' : 'git-btn-outline hidden';
  reprepareBtn.textContent = t('重新核对');
  reprepareBtn.addEventListener('click', () => void openCommitReviewDialog(true));
  el.gitDialogFoot.appendChild(reprepareBtn);

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'git-btn-primary';
  confirmBtn.textContent = `${t('确认本地提交 (')}${plan.files.length})`;
  el.gitDialogFoot.appendChild(confirmBtn);

  let refining = false;
  let edits = 0;
  refineBtn.addEventListener('click', async () => {
    if (!window.confirm(t('将本次暂存差异发送给 ') + plan.reviewer.name + t('（可能使用远程服务），并替换当前草稿。请确认不含敏感信息。继续吗？'))) return;
    const original = textarea.value;
    const version = edits;
    const scope = scopeKey();
    const epoch = state.epoch;
    const current = () => scope === scopeKey() && epoch === state.epoch && el.gitDialog.open &&
      textarea.isConnected && state.git.activePlan === plan && !state.git.busyOp && version === edits && original === textarea.value;
    refining = true;
    refineBtn.textContent = t('精炼中…');
    syncControls();
    try {
      const result = await apiFetch('/api/git/refine-commit', { method: 'POST',
        body: JSON.stringify({ planId: plan.planId, agentId: plan.reviewer.id }) });
      if (!current()) return;
      textarea.value = result.message;
      setCommitDraft(result.message, state.sessionId, 'ai:' + plan.headOid + ':' + plan.treeOid);
      draftBadge.textContent = t('AI 精炼 · 请核对');
    } catch (error) {
      if (current()) toast(error.message);
    } finally {
      refining = false;
      refineBtn.textContent = t('AI 精炼');
      syncControls();
    }
  });
  const syncControls = () => {
    refineBtn.disabled = refining || protectedFiles || !plan.reviewer || isStale || state.git.busyOp;
    const hasText = Boolean(textarea.value.trim());
    confirmBtn.disabled = isStale || !hasText || state.git.busyOp;
    draftBtn.disabled = isStale || state.git.busyOp;
    clearBtn.disabled = isStale || !hasText || state.git.busyOp;
  };

  textarea.addEventListener('input', () => {
    edits += 1;
    const trimmed = textarea.value.trim();
    setCommitDraft(textarea.value, state.sessionId, trimmed ? 'user' : 'auto');
    draftBadge.textContent = '';
    syncControls();
  });

  draftBtn.addEventListener('click', () => {
    edits += 1;
    const suggested = buildSessionCommitSummary(plan.files, state.sessionId, plan.headCommittedAtMs || 0);
    if (!suggested.text) return;
    if (getCommitDraftSource() === 'user' && textarea.value !== suggested.text &&
        !window.confirm(t('重新生成会覆盖手写的提交说明。确定继续吗？'))) return;
    textarea.value = suggested.text;
    setCommitDraft(suggested.text, state.sessionId, 'auto');
    draftBadge.textContent = suggested.fromSession ? t('已匹配暂存内容与会话改动') : t('已按待提交模块自动简述');
    syncControls();
    textarea.focus();
  });

  clearBtn.addEventListener('click', () => {
    edits += 1;
    if (getCommitDraftSource() === 'user' && !window.confirm(t('清空手写的提交说明？'))) return;
    textarea.value = '';
    setCommitDraft('', state.sessionId, 'user');
    draftBadge.textContent = '';
    syncControls();
    textarea.focus();
  });

  confirmBtn.addEventListener('click', async () => {
    const message = textarea.value.trim();
    if (!message || state.git.busyOp) return;
    const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const capturedScope = scopeKey();
    const capturedEpoch = state.epoch;
    state.git.busyOp = true;
    confirmBtn.disabled = true;
    confirmBtn.textContent = t('正在本地提交…');

    try {
      const result = await apiFetch('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({
          planId: plan.planId,
          message,
          requestId,
        }),
      });
      if (scopeKey() === capturedScope && state.epoch === capturedEpoch) {
        setCommitDraft('', capturedScope);
        state.git.lastCommitAtBySession.set(capturedScope, Date.now());
        state.git.activePlan = null;
        state.git.staleNotice = null;
        state.git.lastPushSuccess = null;
        state.git.lastCommitSuccess = {
          oid: result.commitOid,
          branch: result.branch,
          warnings: result.warnings || [],
          treeMismatch: Boolean(result.treeMismatch),
        };
        el.gitDialog.close();
        await hooks.refreshStatus(true);
        toast(`${t('已完成本地提交')} ${String(result.commitOid || '').slice(0, 7)}`);
      }
    } catch (err) {
      if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) {
        state.git.busyOp = false;
        return;
      }
      if (err.data?.outcome === 'unknown' || err.status === 504) {
        let op = null;
        try {
          op = await apiFetch(`/api/git/operations/${encodeURIComponent(requestId)}`);
        } catch {
          // ignore
        }
        if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
        await hooks.refreshStatus(true);
        if (op?.status === 'succeeded' && op.result) {
          setCommitDraft('', capturedScope);
          state.git.lastCommitAtBySession.set(capturedScope, Date.now());
          state.git.activePlan = null;
          state.git.lastCommitSuccess = {
            oid: op.result.commitOid,
            branch: op.result.branch,
            warnings: op.result.warnings || [],
            treeMismatch: Boolean(op.result.treeMismatch),
          };
          el.gitDialog.close();
          toast(`${t('提交已完成')} ${String(op.result.commitOid || '').slice(0, 7)}`);
          return;
        }
        state.git.activePlan = null;
        state.git.staleNotice = err.message || t('提交结果未明，已刷新仓库状态，请核对当前 HEAD 与工作区。');
        state.git.busyOp = false;
        renderCommitReviewDialog(plan, state.git.staleNotice, true);
        return;
      }

      await hooks.refreshStatus(true);
      if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
      const msg = err.message || t('提交失败');
      if (err.status === 409) {
        state.git.staleNotice = msg;
      }
      state.git.busyOp = false;
      renderCommitReviewDialog(plan, msg, true);
      toast(msg, 'error');
    } finally {
      state.git.busyOp = false;
      hooks.renderPanel();
    }
  });

  syncControls();
  if (!el.gitDialog.open) el.gitDialog.showModal();
  requestAnimationFrame(() => textarea.focus());
}

export async function openCommitReviewDialog(refreshFirst = false) {
  const status = refreshFirst ? (await hooks.refreshStatus(true)) || state.git.status : state.git.status;
  if (!status || status.availability !== 'ready') return;
  if (!status.permissions?.canWrite) {
    toast(systemText(status.permissions?.writeDisabledReason) || t('当前仅支持只读审查'), 'error');
    return;
  }

  const capturedScope = scopeKey();
  const capturedEpoch = state.epoch;
  state.git.busyOp = true;
  try {
    const plan = await apiFetch('/api/git/prepare-commit', {
      method: 'POST',
      body: JSON.stringify({ revision: status.revision }),
    });
    if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
    state.git.busyOp = false;
    state.git.staleNotice = null;
    renderCommitReviewDialog(plan);
  } catch (err) {
    if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
    if (err.status === 409) {
      state.git.staleNotice = err.message;
      await hooks.refreshStatus(true);
    }
    toast(err.message, 'error');
  } finally {
    state.git.busyOp = false;
    hooks.renderPanel();
  }
}

export function renderPushReviewDialog(plan, errorBanner = '', isStale = false) {
  if (!el.gitDialog || !plan) return;
  state.git.activePushPlan = isStale ? null : plan;

  const repoShort = getActiveWorkspaceLabel(t('工作区'));
  el.gitDialogTitle.textContent = plan.setUpstream ? t('核对首次推送分支') : t('核对推送至远端');
  el.gitDialogContext.textContent = `${repoShort}${state.cwd ? ` (${state.cwd})` : ''} · ${plan.branch} → ${plan.remote}/${plan.remoteBranch} @ ${plan.headOid.slice(0, 7)}`;

  const wrap = document.createElement('div');
  wrap.className = 'git-review-body';

  if (plan.destination) {
    const target = document.createElement('p');
    target.className = 'git-note';
    target.textContent = t('目标仓库 · ')+plan.destination;
    wrap.append(target);
  }
  if (errorBanner) {
    const errNote = document.createElement('p');
    errNote.className = 'git-note err';
    errNote.textContent = errorBanner;
    wrap.appendChild(errNote);
  }

  for (const w of plan.warnings || []) {
    const note = document.createElement('p');
    note.className = 'git-note warn';
    note.textContent = systemText(w);
    wrap.appendChild(note);
  }

  const secHead = document.createElement('div');
  secHead.className = 'git-section-head';
  secHead.innerHTML = `<h3>${t('待推送的提交记录')}</h3><span>${plan.ahead} ${t('个提交')}${plan.commits.length < plan.ahead ? `${t('（展示最近')} ${plan.commits.length} ${t('条）')}` : ''}</span>`;
  wrap.appendChild(secHead);

  const list = document.createElement('div');
  list.className = 'git-push-commit-list';
  for (const c of plan.commits || []) {
    const row = document.createElement('div');
    row.className = 'git-push-commit-row';
    row.innerHTML = `
      <span class="git-push-sha">${escapeAttr(c.shortOid)}</span>
      <span class="git-push-subject" title="${escapeAttr(c.subject)}">${escapeAttr(c.subject)}</span>
      <span class="git-push-meta">${escapeAttr(c.relativeDate || c.author || '')}</span>
    `;
    list.appendChild(row);
  }
  wrap.appendChild(list);

  el.gitDialogBody.innerHTML = '';
  el.gitDialogBody.appendChild(wrap);

  el.gitDialogFoot.innerHTML = '';
  const metaSpan = document.createElement('span');
  metaSpan.className = 'git-dialog-foot-meta';
  metaSpan.textContent = plan.setUpstream
    ? `${t('将执行常规推送并设置上游')} ${plan.remote}/${plan.remoteBranch}${t('（绝不强制推送）')}`
    : `${t('常规推送至')} ${plan.remote}/${plan.remoteBranch}${t('（绝不强制推送）')}`;
  el.gitDialogFoot.appendChild(metaSpan);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'git-btn-outline';
  cancelBtn.textContent = t('取消');
  cancelBtn.addEventListener('click', () => el.gitDialog.close());
  el.gitDialogFoot.appendChild(cancelBtn);

  const reprepareBtn = document.createElement('button');
  reprepareBtn.type = 'button';
  reprepareBtn.className = isStale ? 'git-btn-outline' : 'git-btn-outline hidden';
  reprepareBtn.textContent = t('重新核对');
  reprepareBtn.addEventListener('click', () => void openPushReviewDialog(true));
  el.gitDialogFoot.appendChild(reprepareBtn);

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'git-btn-primary';
  confirmBtn.textContent = plan.setUpstream ? t('确认推送并绑定上游') : `${t('确认推送 (')}${plan.ahead})`;
  confirmBtn.disabled = isStale || state.git.busyOp;
  el.gitDialogFoot.appendChild(confirmBtn);

  confirmBtn.addEventListener('click', async () => {
    if (state.git.busyOp) return;
    const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const capturedScope = scopeKey();
    const capturedEpoch = state.epoch;
    state.git.busyOp = true;
    confirmBtn.disabled = true;
    confirmBtn.textContent = t('正在推送至远端…');

    try {
      const result = await apiFetch('/api/git/push', {
        method: 'POST',
        body: JSON.stringify({
          planId: plan.planId,
          requestId,
        }),
      });
      if (scopeKey() === capturedScope && state.epoch === capturedEpoch) {
        state.git.activePushPlan = null;
        state.git.staleNotice = null;
        state.git.lastCommitSuccess = null;
        state.git.remote = null;
        state.git.lastPushSuccess = {
          remote: result.remote,
          branch: result.branch,
          remoteBranch: result.remoteBranch,
          headOid: result.headOid,
          pushedCount: result.pushedCount,
          setUpstream: Boolean(result.setUpstream),
        };
        el.gitDialog.close();
        await hooks.refreshStatus(true);
        toast(`${t('已推送至')} ${result.remote}/${result.remoteBranch}`);
      }
    } catch (err) {
      if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) {
        state.git.busyOp = false;
        return;
      }
      if (err.data?.outcome === 'unknown' || err.status === 504) {
        let op = null;
        try {
          op = await apiFetch(`/api/git/operations/${encodeURIComponent(requestId)}`);
        } catch {
          // ignore
        }
        if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
        await hooks.refreshStatus(true);
        if (op?.status === 'succeeded' && op.result) {
          state.git.activePushPlan = null;
          state.git.lastCommitSuccess = null;
          state.git.lastPushSuccess = {
            remote: op.result.remote,
            branch: op.result.branch,
            remoteBranch: op.result.remoteBranch,
            headOid: op.result.headOid,
            pushedCount: op.result.pushedCount,
            setUpstream: Boolean(op.result.setUpstream),
          };
          el.gitDialog.close();
          toast(`${t('已推送至')} ${op.result.remote}/${op.result.remoteBranch}`);
          return;
        }
        state.git.activePushPlan = null;
        state.git.staleNotice = err.message || t('推送结果未明，已刷新仓库状态，请核对远端分支。');
        state.git.busyOp = false;
        renderPushReviewDialog(plan, state.git.staleNotice, true);
        return;
      }

      await hooks.refreshStatus(true);
      if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
      const msg = err.message || t('推送失败');
      if (err.status === 409) {
        state.git.staleNotice = msg;
      }
      state.git.busyOp = false;
      renderPushReviewDialog(plan, msg, true);
      toast(msg, 'error');
    } finally {
      state.git.busyOp = false;
      hooks.renderPanel();
    }
  });

  if (!el.gitDialog.open) el.gitDialog.showModal();
  requestAnimationFrame(() => cancelBtn.focus());
}

export async function openPushReviewDialog(refreshFirst = false) {
  const status = refreshFirst ? (await hooks.refreshStatus(true)) || state.git.status : state.git.status;
  if (!status || status.availability !== 'ready') return;
  if (!status.permissions?.canWrite) {
    toast(systemText(status.permissions?.writeDisabledReason) || t('当前仅支持只读审查'), 'error');
    return;
  }

  const capturedScope = scopeKey();
  const capturedEpoch = state.epoch;
  state.git.busyOp = true;
  hooks.renderPanel();
  try {
    const plan = await apiFetch('/api/git/prepare-push', {
      method: 'POST',
      body: JSON.stringify({ revision: status.revision, remote: state.git.pushRemote }),
    });
    if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
    state.git.busyOp = false;
    state.git.staleNotice = null;
    renderPushReviewDialog(plan);
  } catch (err) {
    if (scopeKey() !== capturedScope || state.epoch !== capturedEpoch) return;
    if (err.status === 409) {
      state.git.staleNotice = err.message;
      await hooks.refreshStatus(true);
    }
    toast(err.message, 'error');
  } finally {
    state.git.busyOp = false;
    hooks.renderPanel();
  }
}
