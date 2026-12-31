import { randomUUID } from 'node:crypto';
import { getDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { redactHardSecrets } from '@/lib/brain/privacy';

export type McpTraceLayer = 'tasks' | 'notes' | 'kb' | 'sessions' | 'ideas';

export interface McpTraceHit {
  layer: McpTraceLayer;
  id: string;
  title: string;
  score?: number;
}

export interface McpTraceSummary {
  action_label: string;
  query?: string;
  route_mode?: 'auto' | 'explicit';
  matched_project?: string;
  layers_searched?: McpTraceLayer[];
  layers_hit: McpTraceLayer[];
  layer_counts?: Partial<Record<McpTraceLayer, number>>;
  hit_count: number;
  items: McpTraceHit[];
}

export type AuditEntry = {
  tool_name: string;
  args?: unknown;
  result_summary?: McpTraceSummary | null;
  ok: boolean;
  error?: string | null;
  duration_ms?: number | null;
  client_origin?: string | null;
};

const MAX_ARG_CHARS = 2000;
const MAX_SUMMARY_CHARS = 4000;
const VALID_LAYERS = new Set<string>(['tasks', 'notes', 'kb', 'sessions', 'ideas']);

function safeStringify(value: unknown, limit: number): string | null {
  if (value === undefined || value === null) return null;
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return text.length > limit ? `${text.slice(0, limit)}…(truncated)` : text;
  } catch {
    return null;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown, max = 120): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function toLayer(v: unknown): McpTraceLayer | null {
  return typeof v === 'string' && VALID_LAYERS.has(v) ? (v as McpTraceLayer) : null;
}

function parseToolResultPayload(result: unknown): Record<string, unknown> | null {
  const rec = asRecord(result);
  if (!rec || !Array.isArray(rec.content)) return null;
  for (const part of rec.content) {
    const p = asRecord(part);
    if (p?.type === 'text' && typeof p.text === 'string') {
      try {
        const parsed = JSON.parse(p.text);
        const obj = asRecord(parsed);
        if (obj) return obj;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * 从外部 AI 调用入参与返回值中提炼结构化的访问追踪摘要，
 * 用于 AI 连接概览页展示「查到了什么资料、来自哪里、执行了什么操作」。
 */
export function extractToolTraceSummary(
  toolName: string,
  args: unknown,
  result: unknown,
  isError: boolean
): McpTraceSummary {
  const argObj = asRecord(args) ?? {};
  const payload = !isError ? parseToolResultPayload(result) : null;

  // 1. recall_context（核心跨层知识路由）
  if (toolName === 'recall_context') {
    const rawItems = Array.isArray(payload?.items) ? payload.items : [];
    const layerCounts: Partial<Record<McpTraceLayer, number>> = {};
    const hitItems: McpTraceHit[] = [];

    for (const raw of rawItems) {
      const item = asRecord(raw);
      const layer = toLayer(item?.layer);
      if (!layer) continue;
      layerCounts[layer] = (layerCounts[layer] ?? 0) + 1;
      if (hitItems.length < 6) {
        hitItems.push({
          layer,
          id: str(item?.id, 80) ?? '',
          title: str(item?.title, 90) ?? '未命名条目',
          score: typeof item?.score === 'number' ? item.score : undefined,
        });
      }
    }

    const searchedRaw = Array.isArray(payload?.searched_layers)
      ? payload.searched_layers
      : Array.isArray(argObj.layers)
      ? argObj.layers
      : [];
    const layersSearched = searchedRaw
      .map(toLayer)
      .filter((x): x is McpTraceLayer => Boolean(x));

    const matchedProjectObj = asRecord(payload?.matched_project);
    const routeMode =
      payload?.routed_mode === 'explicit' || Array.isArray(argObj.layers)
        ? 'explicit'
        : 'auto';

    return {
      action_label: routeMode === 'explicit' ? '按范围查找资料' : '查找本地资料',
      query: str(argObj.query) ?? str(payload?.query),
      route_mode: routeMode,
      matched_project: str(matchedProjectObj?.name, 60) ?? str(argObj.project, 60),
      layers_searched: layersSearched,
      layers_hit: Object.keys(layerCounts) as McpTraceLayer[],
      layer_counts: layerCounts,
      hit_count: rawItems.length,
      items: hitItems,
    };
  }

  // 2. read_item（穿透读取原文）
  if (toolName === 'read_item') {
    const layer = toLayer(argObj.layer) ?? toLayer(payload?.layer);
    const itemObj = asRecord(payload?.item) ?? asRecord(payload?.session);
    const title =
      str(itemObj?.title, 90) ??
      str(itemObj?.text, 90) ??
      str(itemObj?.knowledge_title, 90) ??
      str(argObj.id, 60);

    return {
      action_label: '查看内容详情',
      query: title,
      layers_searched: layer ? [layer] : [],
      layers_hit: layer && !isError ? [layer] : [],
      layer_counts: layer && !isError ? { [layer]: 1 } : {},
      hit_count: !isError ? 1 : 0,
      items:
        layer && title && !isError
          ? [{ layer, id: str(argObj.id, 80) ?? '', title }]
          : [],
    };
  }

  // 3. get_working_state（读取当前待办、置顶笔记与近期对话）
  if (toolName === 'get_working_state') {
    const tasks = Array.isArray(payload?.active_tasks) ? payload.active_tasks : [];
    const hitItems: McpTraceHit[] = tasks.slice(0, 5).map((t) => {
      const rec = asRecord(t);
      return {
        layer: 'tasks',
        id: str(rec?.id, 80) ?? '',
        title: str(rec?.text, 90) ?? '待办',
      };
    });
    return {
      action_label: '查看当前工作',
      layers_searched: ['tasks'],
      layers_hit: tasks.length > 0 ? ['tasks'] : [],
      layer_counts: tasks.length > 0 ? { tasks: tasks.length } : {},
      hit_count: tasks.length,
      items: hitItems,
    };
  }

  // 4. brain_context（读取资料与项目概览）
  if (toolName === 'brain_context') {
    const projects = Array.isArray(payload?.projects) ? payload.projects : [];
    const hitItems: McpTraceHit[] = projects.slice(0, 5).map((p) => {
      const rec = asRecord(p);
      return {
        layer: 'sessions',
        id: str(rec?.project_key, 80) ?? '',
        title: str(rec?.name, 60) ?? '项目',
      };
    });
    return {
      action_label: '查看资料与项目概览',
      layers_searched: ['sessions', 'notes', 'kb', 'tasks'],
      layers_hit: projects.length > 0 ? ['sessions'] : [],
      layer_counts: projects.length > 0 ? { sessions: projects.length } : {},
      hit_count: projects.length,
      items: hitItems,
    };
  }

  // 5. capture_note（沉淀笔记）
  if (toolName === 'capture_note') {
    const title = str(payload?.title, 90) ?? str(argObj.title, 90);
    return {
      action_label: '保存为笔记',
      query: title,
      layers_hit: !isError ? ['notes'] : [],
      layer_counts: !isError ? { notes: 1 } : {},
      hit_count: !isError ? 1 : 0,
      items:
        title && !isError
          ? [{ layer: 'notes', id: str(payload?.id, 80) ?? '', title }]
          : [],
    };
  }

  // 7. manage_tasks（管理待办）
  if (toolName === 'manage_tasks') {
    const action = str(argObj.action, 20);
    const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
    const created = asRecord(payload?.created);
    const updated = asRecord(payload?.updated);
    const hitItems: McpTraceHit[] =
      tasks.length > 0
        ? tasks.slice(0, 5).map((t) => {
            const r = asRecord(t);
            return {
              layer: 'tasks' as const,
              id: str(r?.id, 80) ?? '',
              title: str(r?.text, 90) ?? '待办',
            };
          })
        : created || updated
        ? [
            {
              layer: 'tasks',
              id: str((created ?? updated)?.id, 80) ?? '',
              title: str((created ?? updated)?.text, 90) ?? str(argObj.text, 90) ?? '待办',
            },
          ]
        : [];
    return {
      action_label:
        action === 'create' ? '创建待办' : action === 'complete' ? '更新待办状态' : '查询待办',
      query: str(argObj.text) ?? str(argObj.date),
      layers_searched: ['tasks'],
      layers_hit: !isError && hitItems.length > 0 ? ['tasks'] : [],
      layer_counts: !isError && hitItems.length > 0 ? { tasks: tasks.length || 1 } : {},
      hit_count: tasks.length || hitItems.length,
      items: hitItems,
    };
  }

  // 7.5 灵感白板（手绘 Excalidraw & 思维 draw.io）
  if (toolName === 'read_idea_board') {
    const boards = Array.isArray(payload?.boards) ? payload.boards : [];
    const singleTitle = str(payload?.title, 90);
    const items: McpTraceHit[] =
      boards.length > 0
        ? boards.slice(0, 5).map((b) => {
            const r = asRecord(b);
            return {
              layer: 'ideas' as const,
              id: str(r?.id, 80) ?? '',
              title: str(r?.title, 90) ?? '灵感白板',
            };
          })
        : singleTitle
        ? [{ layer: 'ideas', id: str(payload?.id, 80) ?? '', title: singleTitle }]
        : [];
    return {
      action_label: argObj.action === 'get' ? '读取灵感白板' : '浏览灵感白板',
      query: str(argObj.query) ?? singleTitle,
      layers_searched: ['ideas'],
      layers_hit: !isError && items.length > 0 ? ['ideas'] : [],
      layer_counts: !isError && items.length > 0 ? { ideas: boards.length || 1 } : {},
      hit_count: boards.length || items.length,
      items,
    };
  }

  if (toolName === 'write_sketch_board' || toolName === 'write_diagram_board') {
    const isSketch = toolName === 'write_sketch_board';
    const title = str(payload?.title, 90) ?? str(argObj.title, 90);
    return {
      action_label: isSketch ? '写入手绘白板' : '写入思维图表',
      query: title,
      layers_hit: !isError ? ['ideas'] : [],
      layer_counts: !isError ? { ideas: 1 } : {},
      hit_count: !isError ? 1 : 0,
      items:
        title && !isError
          ? [{ layer: 'ideas', id: str(payload?.id, 80) ?? str(argObj.board_id, 80) ?? '', title }]
          : [],
    };
  }

  // 8. 其他全量模式工具（按工具名前缀自动归类）
  return inferSummaryFromToolNameAndArgs(toolName, argObj, payload, isError);
}

function inferSummaryFromToolNameAndArgs(
  toolName: string,
  argObj: Record<string, unknown>,
  payload: Record<string, unknown> | null,
  isError: boolean
): McpTraceSummary {
  const lower = toolName.toLowerCase();
  const query =
    str(argObj.query) ??
    str(argObj.q) ??
    str(argObj.keyword) ??
    str(argObj.title) ??
    str(argObj.text);

  if (lower.includes('note')) {
    const list = Array.isArray(payload?.notes) ? payload.notes : Array.isArray(payload?.items) ? payload.items : [];
    const singleTitle = str(payload?.title, 90) ?? str(asRecord(payload?.note)?.title, 90);
    const items: McpTraceHit[] =
      list.length > 0
        ? list.slice(0, 5).map((n) => {
            const r = asRecord(n);
            return {
              layer: 'notes' as const,
              id: str(r?.id, 80) ?? '',
              title: str(r?.title, 90) ?? '笔记',
            };
          })
        : singleTitle
        ? [{ layer: 'notes', id: str(payload?.id, 80) ?? '', title: singleTitle }]
        : [];
    return {
      action_label: lower.includes('search') || lower.includes('list') || lower.includes('get') ? '查找笔记' : '编辑笔记',
      query,
      layers_searched: ['notes'],
      layers_hit: !isError ? ['notes'] : [],
      layer_counts: !isError ? { notes: list.length || items.length || 1 } : {},
      hit_count: list.length || items.length,
      items,
    };
  }

  if (lower.includes('knowledge') || lower.includes('kb') || lower.includes('wiki') || lower.includes('document')) {
    const list = Array.isArray(payload?.results)
      ? payload.results
      : Array.isArray(payload?.documents)
      ? payload.documents
      : Array.isArray(payload?.items)
      ? payload.items
      : [];
    const items: McpTraceHit[] = list.slice(0, 5).map((d) => {
      const r = asRecord(d);
      return {
        layer: 'kb',
        id: str(r?.id, 80) ?? str(r?.knowledge_id, 80) ?? '',
        title: str(r?.title, 90) ?? str(r?.knowledge_title, 90) ?? str(r?.name, 90) ?? '知识库文档',
        score: typeof r?.score === 'number' ? r.score : undefined,
      };
    });
    return {
      action_label: '查找知识库',
      query,
      layers_searched: ['kb'],
      layers_hit: !isError ? ['kb'] : [],
      layer_counts: !isError ? { kb: list.length || 1 } : {},
      hit_count: list.length || items.length,
      items,
    };
  }

  if (lower.includes('task') || lower.includes('memo')) {
    const list = Array.isArray(payload?.tasks)
      ? payload.tasks
      : Array.isArray(payload?.items)
      ? payload.items
      : [];
    const items: McpTraceHit[] = list.slice(0, 5).map((t) => {
      const r = asRecord(t);
      return {
        layer: 'tasks',
        id: str(r?.id, 80) ?? '',
        title: str(r?.text, 90) ?? str(r?.title, 90) ?? str(r?.content, 90) ?? '条目',
      };
    });
    return {
      action_label: '访问待办',
      query,
      layers_searched: ['tasks'],
      layers_hit: !isError ? ['tasks'] : [],
      layer_counts: !isError ? { tasks: list.length || 1 } : {},
      hit_count: list.length || items.length,
      items,
    };
  }

  if (lower.includes('setting')) {
    return {
      action_label: '读取应用设置',
      query,
      layers_hit: [],
      hit_count: 0,
      items: [],
    };
  }

  return {
    action_label: '访问数据',
    query,
    layers_hit: [],
    hit_count: 0,
    items: [],
  };
}

/** 兼容旧版尚未记录 result_summary_json 的审计行，从 tool_name + args_json 推断可读追踪摘要 */
export function parseOrInferTraceSummary(
  toolName: string,
  argsJson: string | null,
  summaryJson: string | null,
  ok: boolean
): McpTraceSummary {
  if (summaryJson) {
    try {
      const parsed = JSON.parse(summaryJson) as McpTraceSummary;
      if (parsed && typeof parsed.action_label === 'string' && Array.isArray(parsed.layers_hit)) {
        return parsed;
      }
    } catch {
      // fall through to inference
    }
  }

  let parsedArgs: Record<string, unknown> = {};
  if (argsJson) {
    try {
      const obj = JSON.parse(argsJson);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedArgs = obj as Record<string, unknown>;
      }
    } catch {}
  }

  return extractToolTraceSummary(toolName, parsedArgs, null, !ok);
}

/**
 * 记录一次 MCP 工具调用。
 * 审计写失败绝不能让工具本身报错，因此这里吞掉异常只打日志。
 */
export async function recordToolCall(entry: AuditEntry): Promise<void> {
  try {
    const db = await getDb();
    const rawArgs = safeStringify(entry.args, MAX_ARG_CHARS);
    const rawSummary = safeStringify(entry.result_summary, MAX_SUMMARY_CHARS);
    const safeArgs = rawArgs ? redactHardSecrets(rawArgs).text : null;
    const safeSummary = rawSummary ? redactHardSecrets(rawSummary).text : null;
    const safeError = entry.error ? redactHardSecrets(entry.error).text : null;

    await db.run(
      `INSERT INTO mcp_audit_logs
        (id, tool_name, args_json, result_summary_json, ok, error, duration_ms, client_origin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        entry.tool_name,
        safeArgs,
        safeSummary,
        entry.ok ? 1 : 0,
        safeError,
        entry.duration_ms ?? null,
        entry.client_origin ?? null,
      ]
    );
    bumpDomainVersion('mcp');
  } catch (error) {
    console.error('[mcp] 写入审计日志失败:', error);
  }
}
