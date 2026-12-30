import { bindStaticLabels } from './i18n.js';
import { apiFetch, state, toast } from './state.js';

// The same managers are also opened by shortcuts outside Settings.
export function setSettingsBack(panel, opener, close) {
  const back = panel.querySelector('.settings-back');
  back.hidden = !opener;
  back.onclick = opener ? () => {
    if (close() === false) return;
    document.getElementById('settings-dialog').showModal();
    if (opener.getClientRects().length) opener.focus({ preventScroll: true });
  } : null;
}

export function bindSettings(closePopovers, refreshLabels) {
  const root = document.documentElement;
  const dialog = document.getElementById('settings-dialog');
  const trigger = document.getElementById('btn-settings');
  const translate = bindStaticLabels();
  function sync() {
    const policy = state.config?.contextPolicy || {};
    for (const input of dialog.querySelectorAll('input')) {
      if (input.type === 'radio') {
        input.checked = input.value === (input.name === 'language' ? root.lang : root.dataset.theme || 'light');
      } else if (input.dataset.contextPolicy) {
        const key = input.dataset.contextPolicy;
        input.checked = policy[key] !== false;
      }
    }
  }
  function openSettings() {
    closePopovers();
    sync();
    dialog.showModal();
  }
  trigger.addEventListener('click', openSettings);
  document.getElementById('tray-settings').addEventListener('click', () => {
    openSettings();
    dialog.querySelector('[data-context-policy]').focus();
  });
  document.getElementById('settings-close').onclick = () => dialog.close();
  document.getElementById('settings-general').onclick = () => dialog.querySelector('input:checked').focus();
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('click', event => {
    // A normal close (× or Escape) returns to the rail, not the hidden launcher.
    if (event.target.closest('button[aria-haspopup="dialog"]')) {
      dialog.close();
      trigger.focus({ preventScroll: true });
    } else if (event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    }
  }, true);
  dialog.addEventListener('change', async event => {
    const target = event.target;
    if (target.dataset?.contextPolicy) {
      const key = target.dataset.contextPolicy;
      const nextVal = Boolean(target.checked);
      target.disabled = true;
      try {
        await apiFetch('/api/config', {
          method: 'PATCH',
          body: JSON.stringify({ contextPolicy: { [key]: nextVal } }),
        });
        if (state.config) {
          state.config.contextPolicy = { ...(state.config.contextPolicy || {}), [key]: nextVal };
        }
      } catch (err) {
        target.checked = !nextVal;
        toast(err.message, 'error');
      } finally {
        target.disabled = false;
      }
      return;
    }
    const { name, value } = target;
    if (name === 'language') {
      root.lang = value;
      translate();
      refreshLabels();
    } else if (name === 'theme') {
      root.dataset.theme = value;
    } else return;
    window.desktopAppearance?.save(root.lang, root.dataset.theme || 'light');
    try { localStorage.setItem('stormic.' + name, value); } catch { /* Session only. */ }
  });
  sync();
}
