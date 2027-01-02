import { getLicenseStatus } from '@/lib/license';
import { listNotes } from '@/lib/services/notes';
import { listIdeaBoards } from '@/lib/services/ideas';
import { listTasks } from '@/lib/services/tasks';
import { listAgentSessions } from '@/lib/brain/sessions/scanner';
import { getBrainSettings } from '@/lib/brain/settings';
import { isLayerAllowed, isProjectAllowed } from '@/lib/brain/access';
import {
  isNotePrivate,
  isPathBlocked,
  redactForMcpEgress,
  redactHardSecrets,
} from '@/lib/brain/privacy';
import { buildOpenUrl, resolveMatchedProject } from '@/lib/brain/recall/helpers';

/** 一键获取当前工作状态（今日及近期未完成待办 + 置顶笔记 + 最近 AI 对话） */
export async function getWorkingState(options?: {
  project?: string;
  enforceAccessPolicy?: boolean;
}): Promise<{
  today: string;
  active_tasks: Array<{
    id: string;
    text: string;
    date: string;
    is_pinned: boolean;
    tag: string | null;
    subtasks: string[];
  }>;
  pinned_notes: Array<{ id: string; title: string; excerpt: string }>;
  pinned_ideas: Array<{
    id: string;
    kind: 'sketch' | 'diagram';
    mode_label: string;
    title: string;
    summary: string;
    open_url: string;
  }>;
  recent_sessions: Array<{
    id: string;
    agent_type: string;
    title: string;
    project_name: string;
    session_updated_at: string;
  }>;
}> {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const enforcePolicy = Boolean(options?.enforceAccessPolicy);
  const brainSettings = enforcePolicy ? await getBrainSettings() : null;
  const policy = brainSettings?.access_policy ?? null;

  if (enforcePolicy && policy && !policy.mcp_enabled) {
    throw new Error('外部 AI 访问已在「上下文 → 权限与隐私」中暂停');
  }

  const allowTasks = !enforcePolicy || !policy || isLayerAllowed('tasks', policy);
  const allowNotes = !enforcePolicy || !policy || isLayerAllowed('notes', policy);
  const allowIdeas = !enforcePolicy || !policy || isLayerAllowed('ideas', policy);
  const allowSessions = !enforcePolicy || !policy || isLayerAllowed('sessions', policy);

  const redactOut = (text: string) =>
    enforcePolicy && policy && brainSettings
      ? redactForMcpEgress(text, {
          policy,
          privacyRules: brainSettings.privacy_rules,
          privacyRedactEnabled: brainSettings.privacy_redact_enabled,
        }).text
      : redactHardSecrets(text).text;

  const [tasks, license] = await Promise.all([
    allowTasks ? listTasks({ completed: false, limit: 30 }) : Promise.resolve([]),
    getLicenseStatus(),
  ]);

  let pinnedNotes: Array<{ id: string; title: string; excerpt: string }> = [];
  let pinnedIdeas: Array<{
    id: string;
    kind: 'sketch' | 'diagram';
    mode_label: string;
    title: string;
    summary: string;
    open_url: string;
  }> = [];
  let recentSessions: Array<{
    id: string;
    agent_type: string;
    title: string;
    project_name: string;
    session_updated_at: string;
  }> = [];

  if (license.active) {
    const matchedProject = await resolveMatchedProject(options?.project);
    const [notesList, ideasList, sessList] = await Promise.all([
      allowNotes ? listNotes({ pinnedOnly: true, limit: 5 }) : Promise.resolve([]),
      allowIdeas ? listIdeaBoards({ limit: 8 }).catch(() => []) : Promise.resolve([]),
      allowSessions
        ? listAgentSessions({
            projectKey: matchedProject?.project_key || 'all',
            limit: 6,
          })
        : Promise.resolve([]),
    ]);

    pinnedNotes = notesList
      .filter((n) =>
        enforcePolicy && brainSettings
          ? !isNotePrivate({ tags: n.tags, content: n.content }, brainSettings.privacy_rules)
          : true
      )
      .map((n) => ({
        id: n.id,
        title: redactOut(n.title),
        excerpt: redactOut((n.content || '').slice(0, 220)),
      }));

    const pinnedOnlyIdeas = ideasList.filter((b) => b.is_pinned);
    const pickedIdeas = (pinnedOnlyIdeas.length > 0 ? pinnedOnlyIdeas : ideasList).slice(0, 5);
    pinnedIdeas = pickedIdeas.map((b) => ({
      id: b.id,
      kind: b.kind,
      mode_label: b.kind === 'sketch' ? '手绘' : '思维',
      title: redactOut(b.title),
      summary: redactOut((b.summary_text || '').slice(0, 180)),
      open_url: buildOpenUrl(`/ideas?mode=${b.kind}&id=${encodeURIComponent(b.id)}`),
    }));

    recentSessions = sessList
      .filter((s) =>
        enforcePolicy && policy && brainSettings
          ? isProjectAllowed(s.project_key, policy) &&
            !isPathBlocked(s.project_cwd, brainSettings.privacy_rules)
          : true
      )
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        agent_type: s.agent_type,
        title: redactOut(s.title),
        project_name: s.project_name || '通用',
        session_updated_at: s.session_updated_at,
      }));
  }

  return {
    today,
    active_tasks: tasks.map((t) => ({
      id: t.id,
      text: redactOut(t.text),
      date: t.date,
      is_pinned: t.is_pinned,
      tag: t.tag_text ?? null,
      subtasks: t.subtasks.filter((s) => !s.completed).map((s) => redactOut(s.text)),
    })),
    pinned_notes: pinnedNotes,
    pinned_ideas: pinnedIdeas,
    recent_sessions: recentSessions,
  };
}
