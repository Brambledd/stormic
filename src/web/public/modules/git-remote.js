import { systemText, isEnglish, t } from './i18n.js';
import { apiFetch, el, getActiveWorkspaceLabel, scopeKey, state, toast } from './state.js';

const byId = (id) => document.getElementById(id);
const post = (path, body) => apiFetch('/api/git/' + path, { method: 'POST', body: JSON.stringify(body) });
let redraw, refreshLocal;
let pending = null;
const key = (s) => JSON.stringify([scopeKey(), state.epoch, s?.repoId, s?.branch, s?.headOid, s?.upstream]);
const active = (id) => id === key(state.git.status) && !state.removedWorkspace;
const enabled = (s) =>
  s?.remoteEnabled && s.upstream && s.headOid && s.branch && !s.detached && !state.removedWorkspace;

export function localView(s) {
  if (s?.availability !== 'ready') return s;
  const files = s.files.filter((f) => !(f.kind === 'untracked' && /^\.(?:brain)?stormic\//i.test(f.path)));
  const review = state.git.remote?.key === key(s) ? state.git.remote.review : null;
  return {
    ...s,
    files,
    review,
    counts: { ...s.counts, uniqueFiles: new Set(files.map((f) => f.path)).size },
    ahead: review?.ahead ?? s.ahead,
    behind: review?.behind ?? s.behind,
  };
}

export function resetRemote() {
  pending = null;
  state.git.remote = null;
  state.git.pushRemote = null;
}

export async function refreshRemote(force = false) {
  const s = state.git.status;
  if (!enabled(s) || document.hidden || !state.sessionId || !redraw) return;
  const id = key(s);
  const old = state.git.remote;
  if (old?.key === id && (old.loading || (!force && Date.now() - old.at < (old.error ? 30000 : 60000)))) return;
  const request = { key: id, loading: true, at: Date.now(), review: old?.key === id ? old.review : null };
  state.git.remote = request;
  redraw();
  try {
    const review = await post('fetch', { force });
    if (!active(id) || state.git.remote !== request) return;
    if (review.headOid !== s.headOid || review.branch !== s.branch || review.upstream !== s.upstream) {
      throw new Error(t('分支已变化，请刷新。'));
    }
    request.review = review;
    request.at = review.checkedAt;
  } catch (e) {
    request.error = e.message || t('远端不可用');
  } finally {
    request.loading = false;
    if (active(id) && state.git.remote === request) redraw();
  }
}

export function bindRemote(render, refresh) {
  redraw = render;
  refreshLocal = refresh;
  byId('git-tab-remote').onclick = () => {
    state.git.tab = 'remote';
    render();
    const old = state.git.remote;
    void refreshRemote(Boolean(old?.key === key(state.git.status) && old.error));
  };
  byId('git-push-remote').onchange = (event) => {
    state.git.pushRemote = event.target.value;
    render();
  };
  byId('btn-git-fetch').onclick = () => void refreshRemote(true);
  setInterval(() => {
    if (!document.hidden && state.rightPanelMode === 'git' && !state.git.busyOp) void refreshRemote();
  }, 60000);
}

export function renderRemoteHeader(s) {
  const ready = s?.availability === 'ready';
  const remoteTab = byId('git-tab-remote');
  const visible = ready && enabled(s);
  remoteTab.hidden = !visible;
  byId('git-sync').hidden = !visible;
  if (!visible && state.git.tab === 'remote') state.git.tab = 'repo';
  remoteTab.setAttribute('aria-selected', String(state.git.tab === 'remote'));
  el.gitTabRepo.textContent = t('本地变更') + (ready ? ' ' + s.counts.uniqueFiles : '');
  const select = byId('git-push-remote');
  select.parentElement.hidden =
    !ready || state.git.tab !== 'repo' || s.remotes.length < 2 || !s.permissions.canWrite;
  if (!ready) return;
  if (!s.remotes.includes(state.git.pushRemote)) {
    state.git.pushRemote = s.remotes.includes('origin')
      ? 'origin'
      : s.remotes.find((r) => s.upstream?.startsWith(r + '/')) || s.remotes[0];
  }
  const targets = JSON.stringify([s.remotes, s.branch, s.upstream]);
  if (select.dataset.targets !== targets) {
    select.dataset.targets = targets;
    select.replaceChildren(
      ...s.remotes.map((r) => new Option(s.upstream?.startsWith(r + '/') ? s.upstream : r + '/' + s.branch, r)),
    );
  }
  select.value = state.git.pushRemote || '';
  select.disabled = state.git.busyOp;
  if (!visible) return;
  const req = state.git.remote?.key === key(s) ? state.git.remote : null;
  const r = s.review;
  const progress = r
    ? [r.ahead && t('领先') + ' ' + r.ahead, r.behind && t('落后') + ' ' + r.behind].filter(Boolean).join(' · ') || t('提交已同步')
    : '';
  const clock = r ? new Date(r.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
  const label = byId('git-sync-label');
  label.textContent = req?.loading
    ? t('正在检查远端…')
    : req?.error
      ? t('刷新失败') + ' · ' + (r ? clock + ' ' + t('缓存') : t('点击重试'))
      : r
        ? progress + ' · ' + (isEnglish() ? `Updated ${clock}` : clock + ' 更新')
        : t('远端待检查');
  label.title = req?.error || label.textContent;
  byId('btn-git-fetch').disabled = !!req?.loading;
  remoteTab.textContent = t('远端更新') + (r?.behind ? ' ↓' + r.behind : '');
}

function node(tag, css, text) {
  const n = document.createElement(tag);
  n.className = css;
  n.textContent = text;
  return n;
}

function dialog(title, context) {
  pending = {};
  el.gitDialogTitle.textContent = title;
  el.gitDialogContext.textContent = getActiveWorkspaceLabel(t('工作区')) + ' · ' + context;
  el.gitDialogBody.replaceChildren();
  el.gitDialogFoot.replaceChildren();
  const close = node('button', 'git-btn-outline', t('返回'));
  close.onclick = () => el.gitDialog.close();
  el.gitDialogFoot.append(close);
  if (!el.gitDialog.open) el.gitDialog.showModal();
  return pending;
}

async function inspect(s, item) {
  const id = key(s);
  const ticket = dialog(item.subject, s.upstream + ' · ' + item.shortOid);
  const message = node('p', 'git-note', t('正在读取差异…'));
  el.gitDialogBody.append(message);
  try {
    const data = await post('incoming-diff', { oid: item.oid });
    if (!active(id) || pending !== ticket || !message.isConnected) return;
    message.textContent = data.count + t(' 个文件 · ') + item.author;
    const pre = node('pre', 'git-diff-pre git-incoming-patch', '');
    for (const line of data.patch.split('\n')) {
      const css = line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : '';
      pre.append(node('span', css, line + '\n'));
    }
    el.gitDialogBody.append(pre);
  } catch (e) {
    message.textContent = e.message;
  }
}

function confirmPull(s) {
  const r = s.review;
  const id = key(s);
  const scope = scopeKey(),
    epoch = state.epoch;
  const ticket = dialog(t('核对快进拉取'), s.upstream + ' → ' + s.branch);
  const text = node(
    'p',
    'git-review-body',
    t('将工作区从 ') +
      s.headOid.slice(0, 8) +
      t(' 更新至 ') +
      r.tip.slice(0, 8) +
      t('，共 ') +
      r.behind +
      t(' 个提交。仅允许快进，遇到本地改动或分叉会停止。'),
  );
  el.gitDialogBody.append(text);
  const confirm = node('button', 'git-btn-primary', t('确认拉取'));
  el.gitDialogFoot.append(confirm);
  confirm.onclick = async () => {
    if (!active(id) || state.git.busyOp || pending !== ticket) return;
    confirm.disabled = true;
    confirm.textContent = t('拉取中…');
    state.git.busyOp = true;
    redraw();
    try {
      await post('pull', {
        repoId: s.repoId,
        branch: r.branch,
        upstream: r.upstream,
        headOid: r.headOid,
        tip: r.tip,
      });
      // A git_changed event may already have replaced HEAD in this same view.
      if (scopeKey() === scope && state.epoch === epoch) {
        state.git.lastCommitSuccess = null;
        state.git.lastPushSuccess = null;
        if (pending === ticket && text.isConnected) el.gitDialog.close();
        toast(t('已快进至 ') + r.tip.slice(0, 8));
      }
    } catch (e) {
      text.textContent = e.message;
      confirm.remove();
      if (active(id)) toast(e.message, 'error');
    } finally {
      if (scopeKey() === scope && state.epoch === epoch) {
        state.git.busyOp = false;
        state.git.remote = null;
        await refreshLocal(true);
      }
    }
  };
}

export function renderIncoming(s) {
  el.gitBannerArea.replaceChildren();
  el.gitFilesList.replaceChildren();
  el.btnGitPush.hidden = true;
  const r = s.review;
  const req = state.git.remote;
  const error = req?.key === key(s) && req.error;
  if (error) el.gitBannerArea.append(node('div', 'git-note warn', error));
  if (!r?.behind) {
    el.gitFilesList.append(
      node('div', 'git-note', r ? t('当前没有待拉取的提交。') : req?.loading ? t('正在比较远端分支…') : t('请刷新远端。')),
    );
  } else {
    if (r.behind > r.commits.length)
      el.gitBannerArea.append(node('div', 'git-note', t('仅展示最近 ') + r.commits.length + t(' 个提交')));
    for (const item of r.commits) {
      const row = node('button', 'git-incoming-row', '');
      row.append(
        node('span', '', item.subject),
        node('small', '', item.shortOid + ' · ' + item.author + ' · ' + item.relativeDate),
      );
      row.onclick = () => void inspect(s, item);
      el.gitFilesList.append(row);
    }
  }
  const reason =
    !r || error
      ? t('请先完成远端检查。')
      : !r.behind
        ? t('跟踪 ') + s.upstream
        : r.ahead
          ? t('分支已分叉，请在终端合并或变基。')
          : r.blocked ||
            (s.files.length ? t('本地有 ') + s.counts.uniqueFiles + t(' 个文件变更，提交或自行保存后再拉取。') : '') ||
            systemText(s.permissions.writeDisabledReason) ||
            t('仅快进拉取，确认后更新工作区文件。');
  el.gitFootHint.textContent = reason;
  const btn = el.btnGitPrimary;
  btn.textContent = r?.behind ? t('拉取 ↓') + r.behind : t('拉取');
  btn.title = reason;
  btn.disabled = !!(
    error ||
    req?.loading ||
    !r?.behind ||
    r.ahead ||
    r.blocked ||
    s.files.length ||
    !s.permissions.canWrite ||
    s.busy ||
    s.truncated ||
    state.git.busyOp ||
    state.git.error
  );
  btn.onclick = () => confirmPull(s);
}
