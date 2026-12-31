import { t } from './modules/i18n.js';
import { refreshFileLabels } from './modules/file-preview.js';
import { renderMemoryPage } from './modules/memory.js';
import { refreshGoalLanguage } from './modules/goal.js';
import { renderWorkspaceRecoveryBanner } from './modules/workspaces.js';
import { bindSettings } from './modules/settings.js';
import {
  bindComposerEvents,
  closeAllPopovers,
  initComposer,
  insertIntoComposer,
  openBriefPopover,
  openEffortPopover,
  openHealthPopover,
  openMembersPopover,
  renderContextTray,
  setComposerMode,
  setComposerQuote,
  updatePrimaryButton,
  updateRoomMembers,
} from './modules/composer.js';
import {
  bindGitEvents,
  initGitPanel,
  openGitPanel,
  openTurnSnapshot,
  renderGitPanel,
  reportGitPresence,
} from './modules/git-panel.js';
import {
  bindInspectorEvents,
  closeMobileDrawers,
  initInspector,
  openInspectorTab,
  renderDecisionLedger,
  renderProjectMemory,
  renderNodesAndInspector,
  renderSessionList,
  renderVerifiers,
  restoreLayout,
  runDoctorCheck,
  setRightPanelMode,
} from './modules/inspector.js';
import { connectSse } from './modules/sse.js';
import { bindAnalytics } from './modules/analytics.js';
import { bindQuotas, renderQuotas } from './modules/quotas.js';
import { bindLineageMapEvents } from './modules/lineage-map.js';
import { openWorkflow, openWorkflowRun } from './modules/workflow.js';
import { getRoomAgents, state, toast } from './modules/state.js';
import { bindStudioEvents, closeNodeStudio, initStudio, openNodeStudio, openRolePresets } from './modules/studio.js';
import {
  bindTimelineEvents,
  initTimeline,
  renderHeaderAndConsole,
  refreshTimelineLanguage,
  renderEmptyState,
  renderContextRibbon,
  setTokenPopoverOpen,
  toggleTimelineSearch,
  triggerCheckpointRollback,
} from './modules/timeline.js';

async function ensureAgentInRoom(agentId) {
  const allAgents = state.config?.agents || [];
  const target = allAgents.find((a) => a.id === agentId);
  if (!target) {
    toast(t('该智能体已从全局配置中删除'), 'error');
    return false;
  }
  const current = new Set(getRoomAgents().map((a) => a.id));
  if (current.has(agentId)) return true;
  current.add(agentId);
  const ordered = allAgents.map((a) => a.id).filter((id) => current.has(id));
  try {
    await updateRoomMembers(ordered);
    toast(`${t('已将「')}${target.name}${t('」重新加入当前讨论室')}`);
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

initGitPanel({
  setRightPanelMode,
  setComposerQuote,
  insertIntoComposer,
  triggerCheckpointRollback,
});

initTimeline({
  openWorkflowRun,
  setComposerMode,
  updatePrimaryButton,
  renderNodesAndInspector,
  insertIntoComposer,
  setComposerQuote,
  openMembersPopover,
  openBriefPopover,
  openNodeStudio,
  ensureAgentInRoom,
  openTurnSnapshot,
  openGitPanel: () => openGitPanel('repo'),
});

initInspector({
  openNodeStudio,
  openEffortPopover,
  openHealthPopover,
  insertIntoComposer,
  onRightModeChange: (next, prev) => {
    if (prev === 'git' && next !== 'git') void reportGitPresence(false);
  },
});

initComposer({
  closeMobileDrawers,
  openWorkflow,
  openNodeStudio,
  openRolePresets,
  openGitPanel: () => openGitPanel('repo'),
  openInspectorTab,
  renderContextRibbon,
  setTokenPopoverOpen,
  closeNodeStudio,
  toggleTimelineSearch,
});

initStudio({
  closeAllPopovers,
  runDoctorCheck,
});

bindSettings(closeAllPopovers, () => {
  renderQuotas();
  renderHeaderAndConsole();
  if (state.config) {
    renderNodesAndInspector();
    renderDecisionLedger();
    renderProjectMemory({ reload: false });
    renderMemoryPage();
    refreshFileLabels();
    refreshGoalLanguage();
    renderWorkspaceRecoveryBanner();
    renderVerifiers();
    renderContextTray();
    setComposerMode(state.composerMode, false);
  }
  if (!state.renamingSessionId) renderSessionList();
  if (document.querySelector('#timeline .empty-brief')) renderEmptyState();
  refreshTimelineLanguage();
  renderGitPanel();
});
bindTimelineEvents();
bindInspectorEvents();
bindComposerEvents();
bindStudioEvents();
bindLineageMapEvents();
bindAnalytics();
bindQuotas();
document.getElementById('btn-workflows').addEventListener('click', event => {
  closeAllPopovers();
  openWorkflow(event.currentTarget);
});
bindGitEvents();

restoreLayout();
connectSse();
