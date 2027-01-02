import { getLicenseStatus } from '@/lib/license';
import { getNote } from '@/lib/services/notes';
import { getIdeaBoard } from '@/lib/services/ideas';
import { getTask } from '@/lib/services/tasks';
import { readDocumentWindow } from '@/lib/weknora/service';
import { getKbPermission, getKbSettings } from '@/lib/weknora/settings';
import type { BrainLayer } from '@/lib/brain/types';
import { readSessionTranscriptForPreview } from '@/lib/brain/sessions/scanner';
import { getBrainSettings } from '@/lib/brain/settings';
import { isLayerAllowed, isProjectAllowed, LAYER_DISPLAY_NAME } from '@/lib/brain/access';
import { isNotePrivate, isPathBlocked, redactForMcpEgress } from '@/lib/brain/privacy';
import { buildOpenUrl } from '@/lib/brain/recall/helpers';

/** 穿透直达任意一层读取完整原文详情（含权限校验 + 出站强制脱敏 + 完整分页，附带本机直达链接 open_url） */
export async function readContextItem(params: {
  layer: BrainLayer;
  id: string;
  page?: number;
  origin?: string;
  enforceAccessPolicy?: boolean;
}): Promise<Record<string, unknown>> {
  const license = await getLicenseStatus();
  if (!license.active && params.layer !== 'tasks') {
    throw new Error('查看笔记、知识库和 AI 对话详情需要激活 NewMind Pro');
  }

  const enforcePolicy = Boolean(params.enforceAccessPolicy);
  const brainSettings = enforcePolicy ? await getBrainSettings() : null;
  const policy = brainSettings?.access_policy ?? null;

  if (enforcePolicy && policy) {
    if (!policy.mcp_enabled) {
      throw new Error('外部 AI 访问已在「上下文 → 权限与隐私」中暂停');
    }
    if (!isLayerAllowed(params.layer, policy)) {
      throw new Error(`「${LAYER_DISPLAY_NAME[params.layer]}」已禁止外部 AI 访问`);
    }
  }

  const redactOut = (text: string) =>
    enforcePolicy && policy && brainSettings
      ? redactForMcpEgress(text, {
          policy,
          privacyRules: brainSettings.privacy_rules,
          privacyRedactEnabled: brainSettings.privacy_redact_enabled,
        }).text
      : text;

  if (params.layer === 'notes') {
    const note = await getNote(params.id);
    if (!note) throw new Error('未找到对应的笔记');
    if (
      enforcePolicy &&
      brainSettings &&
      isNotePrivate({ tags: note.tags, content: note.content }, brainSettings.privacy_rules)
    ) {
      throw new Error('该笔记带有屏蔽标签，已禁止外部 AI 查看');
    }
    return {
      layer: 'notes',
      open_url: buildOpenUrl(`/notes?noteId=${encodeURIComponent(note.id)}`, params.origin),
      item: enforcePolicy
        ? { ...note, title: redactOut(note.title), content: redactOut(note.content) }
        : note,
    };
  }

  if (params.layer === 'kb') {
    const [knowledgeId, chunkStr] = params.id.split(':');
    const chunkIndex = Number(chunkStr || 0);
    const page =
      params.page && params.page > 0 ? params.page : Math.max(1, Math.floor(chunkIndex / 8) + 1);
    const win = await readDocumentWindow({ knowledgeId, page, pageSize: 8 });
    const kbId = win.document?.knowledge_base_id || '';
    if (enforcePolicy) {
      if (!kbId) {
        throw new Error('无法校验该文档所属知识库权限，已拒绝外部 AI 查看');
      }
      const [perm, kbSettings] = await Promise.all([getKbPermission(kbId), getKbSettings()]);
      const isSystemKb =
        perm.kbRole !== 'user' ||
        perm.isHiddenInUi ||
        (kbSettings.sysNotesKbId && kbId === kbSettings.sysNotesKbId) ||
        (kbSettings.sysSessionsKbId && kbId === kbSettings.sysSessionsKbId);
      if (isSystemKb) {
        throw new Error('系统内部索引库不允许外部 AI 直接读取');
      }
      if (perm.mcpAccess === 'private') {
        throw new Error('该知识库未开放给外部 AI，无法查看');
      }
    }
    return {
      layer: 'kb',
      open_url: buildOpenUrl(
        `/knowledge?kbId=${encodeURIComponent(kbId)}&docId=${encodeURIComponent(knowledgeId)}`,
        params.origin
      ),
      item: enforcePolicy
        ? {
            ...win,
            document: win.document
              ? {
                  ...win.document,
                  title: win.document.title ? redactOut(win.document.title) : win.document.title,
                  description: win.document.description
                    ? redactOut(win.document.description)
                    : win.document.description,
                  source: win.document.source ? redactOut(win.document.source) : win.document.source,
                  file_name: win.document.file_name
                    ? redactOut(win.document.file_name)
                    : win.document.file_name,
                }
              : win.document,
            chunks: (win.chunks || []).map((c) => ({
              ...c,
              content: redactOut(c.content),
            })),
          }
        : win,
    };
  }

  if (params.layer === 'ideas') {
    const board = await getIdeaBoard(params.id);
    if (!board) throw new Error('未找到对应的灵感白板');
    return {
      layer: 'ideas',
      open_url: buildOpenUrl(
        `/ideas?mode=${board.kind}&id=${encodeURIComponent(board.id)}`,
        params.origin
      ),
      item: enforcePolicy
        ? {
            ...board,
            title: redactOut(board.title),
            summary_text: redactOut(board.summary_text),
            content: redactOut(board.content),
          }
        : board,
    };
  }

  if (params.layer === 'tasks') {
    const task = await getTask(params.id);
    if (!task) throw new Error('未找到对应的待办任务');
    return {
      layer: 'tasks',
      open_url: buildOpenUrl(`/?date=${encodeURIComponent(task.date)}`, params.origin),
      item: enforcePolicy
        ? {
            ...task,
            text: redactOut(task.text),
            subtasks: task.subtasks.map((s) => ({ ...s, text: redactOut(s.text) })),
          }
        : task,
    };
  }

  if (params.layer === 'sessions') {
    const preview = await readSessionTranscriptForPreview(
      params.id,
      params.page && params.page >= 1 ? { page: params.page, pageSize: 30 } : { limit: 40 }
    );
    if (enforcePolicy && policy && brainSettings) {
      if (
        !isProjectAllowed(preview.session.project_key, policy) ||
        isPathBlocked(preview.session.project_cwd, brainSettings.privacy_rules)
      ) {
        throw new Error('该对话所属项目或目录已被屏蔽，禁止外部 AI 查看');
      }
    }
    return {
      layer: 'sessions',
      open_url: buildOpenUrl(
        `/context?sessions=1&sessionId=${encodeURIComponent(params.id)}`,
        params.origin
      ),
      session: {
        id: preview.session.id,
        agent_type: preview.session.agent_type,
        title: redactOut(preview.session.title),
        project_name: preview.session.project_name || '通用',
        project_cwd: preview.session.project_cwd,
        session_updated_at: preview.session.session_updated_at,
        message_count: preview.session.message_count,
      },
      turns: preview.turns.map((t) => ({
        index: t.index,
        role: t.role,
        text: redactOut(t.text),
        timestamp: t.timestamp,
      })),
      total_turns: preview.totalTurns,
      page: preview.page,
      total_pages: preview.totalPages,
      has_more: preview.hasMore,
    };
  }

  throw new Error(`不支持的内容类型：${params.layer}`);
}
