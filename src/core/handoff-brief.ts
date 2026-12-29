import { isAside, isSummary } from './compaction.js';
import { truncateHeadTail } from './context.js';
import type { SessionGoalSnapshot } from './goal-types.js';
import type {
  Message,
  TurnWorkspaceChangeSummary,
  VerificationReport,
} from './types.js';

interface CommitNoteShape {
  readonly files?: readonly string[];
  readonly summary?: string;
}

export interface BuildHandoffBriefInput {
  readonly messages: readonly Message[];
  readonly end?: number;
  readonly handoffSource: Message;
  readonly agentId: string;
  readonly goalSnapshot?: SessionGoalSnapshot;
  readonly maxChars?: number;
}

function compactLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

function isControlCommand(content: string): boolean {
  return /^\s*\/(?:handoff|recall|compact)\b/i.test(content);
}

/**
 * Deterministically build a structured handoff brief (<= 1600 chars, zero extra model calls)
 * strictly from verified room evidence. Sections without evidence are omitted.
 */
export function buildHandoffBrief(input: BuildHandoffBriefInput): string {
  const maxChars = Math.max(400, Math.min(1600, input.maxChars ?? 1600));
  const limit = input.end ?? input.messages.length;
  const visible = input.messages.slice(0, limit);
  const sourceSeqs = new Set<number>([input.handoffSource.seq]);

  // 1) Latest substantive user request before or at handoff
  let latestUser: Message | undefined;
  for (let i = visible.length - 1; i >= 0; i -= 1) {
    const m = visible[i]!;
    if (m.role !== 'user' || isAside(m) || isSummary(m)) continue;
    if (m.meta?.status === 'failed' || m.meta?.status === 'canceled') continue;
    if (isControlCommand(m.content)) continue;
    latestUser = m;
    break;
  }

  // 2) Recent commit notes & workspace changes (prefer this agent's recent turns, fallback to room recent)
  const commitLines: string[] = [];
  const changedFiles = new Set<string>();
  const seenCommitKeys = new Set<string>();
  for (let i = visible.length - 1; i >= 0 && commitLines.length < 4; i -= 1) {
    const m = visible[i]!;
    if (m.role !== 'agent' || isSummary(m) || m.meta?.status) continue;
    const notes = m.meta?.commitNotes as readonly CommitNoteShape[] | undefined;
    if (Array.isArray(notes) && notes.length > 0) {
      for (const note of notes) {
        if (!note?.summary?.trim()) continue;
        const key = `${note.summary.trim()}|${(note.files ?? []).join(',')}`;
        if (seenCommitKeys.has(key)) continue;
        seenCommitKeys.add(key);
        commitLines.push(`- #${m.seq} ${compactLine(note.summary, 110)}`);
        sourceSeqs.add(m.seq);
        for (const f of note.files ?? []) {
          if (typeof f === 'string' && f.trim()) changedFiles.add(f.trim());
        }
        if (commitLines.length >= 4) break;
      }
    }
    const ws = m.meta?.workspaceChanges as TurnWorkspaceChangeSummary | undefined;
    if (ws && changedFiles.size < 8) {
      for (const f of [...(ws.added ?? []), ...(ws.modified ?? []), ...(ws.deleted ?? [])]) {
        if (typeof f === 'string' && f.trim()) changedFiles.add(f.trim());
        if (changedFiles.size >= 8) break;
      }
      if (ws.changedFiles > 0) sourceSeqs.add(m.seq);
    }
  }

  // 3) Latest fresh verification evidence
  let latestVerify: { seq: number; report: VerificationReport } | undefined;
  for (let i = visible.length - 1; i >= 0; i -= 1) {
    const m = visible[i]!;
    if (m.phase !== 'verify:report') continue;
    const report = m.meta?.verification as VerificationReport | undefined;
    if (!report || report.stale) continue;
    latestVerify = { seq: m.seq, report };
    sourceSeqs.add(m.seq);
    break;
  }

  // 4) Active autonomous goal (if any)
  const activeGoal = input.goalSnapshot?.activeGoal;
  const goalLine =
    activeGoal && (activeGoal.status === 'running' || activeGoal.status === 'paused')
      ? `${compactLine(activeGoal.title, 80)} (${activeGoal.status})${activeGoal.goal ? ' · ' + compactLine(activeGoal.goal, 120) : ''}`
      : undefined;

  const sections: string[] = ['[任务交接]'];

  if (latestUser) {
    sourceSeqs.add(latestUser.seq);
    sections.push(`当前任务 (#${latestUser.seq})\n- ${compactLine(latestUser.content, 220)}`);
  }

  if (commitLines.length > 0) {
    sections.push(`近期已完成改动\n${commitLines.reverse().join('\n')}`);
  }

  if (changedFiles.size > 0) {
    const files = [...changedFiles].slice(0, 8);
    sections.push(`相关文件\n- ${files.join(', ')}`);
  }

  if (latestVerify) {
    const r = latestVerify.report;
    const verLine = `${r.name}: ${r.ok ? '通过' : '失败'} (exit ${r.exitCode})`;
    sections.push(`最新验证 (#${latestVerify.seq})\n- ${compactLine(verLine, 140)}`);
  }

  if (goalLine) {
    sections.push(`进行中目标\n- ${goalLine}`);
  }

  const orderedSeqs = [...sourceSeqs].sort((a, b) => a - b).slice(-6);
  const footer = `来源序号：${orderedSeqs.map((s) => '#' + s).join('、')}`;

  // Allocate remaining budget to the agent's own last reply excerpt
  const fixedText = [...sections, footer].join('\n\n');
  const replyOverhead = `\n\n上次本人回复 (#${input.handoffSource.seq})\n`.length;
  const remaining = maxChars - fixedText.length - replyOverhead;
  if (remaining >= 80) {
    const replyExcerpt = truncateHeadTail(input.handoffSource.content.trim(), Math.min(720, remaining));
    sections.push(`上次本人回复 (#${input.handoffSource.seq})\n${replyExcerpt}`);
  }
  sections.push(footer);

  const combined = sections.join('\n\n');
  return combined.length <= maxChars ? combined : truncateHeadTail(combined, maxChars);
}
