import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings } from '@/lib/brain/settings';
import { isLayerAllowed, LAYER_DISPLAY_NAME } from '@/lib/brain/access';
import { redactForMcpEgress } from '@/lib/brain/privacy';
import { getCurrentMcpOrigin } from '@/lib/mcp/client-context';
import { failure, jsonResult } from '@/lib/mcp/result';
import {
  createIdeaBoard,
  getIdeaBoard,
  listIdeaBoards,
  updateIdeaBoard,
} from '@/lib/services/ideas';
import {
  compileSketchInput,
  parseSketchContent,
  summarizeSketchElements,
} from '@/lib/ideas/excalidraw-schema';
import {
  applyDiagramCellPatches,
  normalizeAndValidateDrawioXml,
  summarizeDiagramXml,
} from '@/lib/ideas/drawio-xml';
import type { DiagramCellPatchOp, IdeaBoardKind, SketchSkeletonElement } from '@/lib/ideas/types';

const ANNOTATION_READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const ANNOTATION_WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

function buildIdeaOpenUrl(kind: IdeaBoardKind, id: string): string {
  const base = getCurrentMcpOrigin().replace(/\/+$/, '');
  return `${base}/ideas?mode=${kind}&id=${encodeURIComponent(id)}`;
}

async function checkIdeasAccess(requireWrite: boolean) {
  const [license, settings] = await Promise.all([getLicenseStatus(), getBrainSettings()]);
  if (!license.active) {
    return {
      ok: false as const,
      error: '访问灵感白板（手绘 / 思维）需要激活 NewMind Pro',
    };
  }
  const policy = settings.access_policy;
  if (!policy.mcp_enabled) {
    return {
      ok: false as const,
      error: '已暂停外部 AI 访问，请先在「上下文 → 权限与隐私」中恢复开启',
    };
  }
  if (requireWrite && policy.write_mode !== 'full') {
    return {
      ok: false as const,
      error: '当前为仅允许读取模式，不允许外部 AI 创建或修改灵感白板',
    };
  }
  if (!isLayerAllowed('ideas', policy)) {
    return {
      ok: false as const,
      error: `你已关闭「${LAYER_DISPLAY_NAME.ideas}」的外部 AI 访问权限`,
    };
  }
  return { ok: true as const, settings, policy };
}

const SKETCH_ELEMENT_SCHEMA = z
  .object({
    id: z.string().optional(),
    type: z.enum(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'frame']),
    x: z.number(),
    y: z.number(),
    width: z.number().optional(),
    height: z.number().optional(),
    label: z.string().optional(),
    text: z.string().optional(),
    strokeColor: z.string().optional(),
    backgroundColor: z.string().optional(),
    fillStyle: z.enum(['solid', 'hachure', 'cross-hatch']).optional(),
    strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
    strokeWidth: z.number().optional(),
    roughness: z.number().optional(),
    opacity: z.number().optional(),
    fontSize: z.number().optional(),
    fromId: z.string().optional(),
    toId: z.string().optional(),
    points: z.array(z.tuple([z.number(), z.number()])).optional(),
  })
  .passthrough();

const DIAGRAM_PATCH_OP_SCHEMA = z.object({
  op: z.enum(['add', 'update', 'delete']).describe('节点操作类型'),
  cell_id: z.string().min(1).describe('目标 mxCell id'),
  cell_xml: z.string().optional().describe('op=add/update 时的 <mxCell ...> XML 字符串'),
});

export function registerIdeaBoardMcpTools(
  server: McpServer,
  options: { readOnly?: boolean } = {}
) {
  // 1. 读取灵感白板（手绘 Excalidraw & 思维 draw.io 共用）
  server.registerTool(
    'read_idea_board',
    {
      title: '读取灵感白板（手绘 / 思维）',
      description:
        '列出或读取 NewMind「灵感」工作区中的手绘白板和思维图表。action=list 查看白板列表，action=get 读取指定白板完整内容或结构化摘要。',
      inputSchema: z.object({
        action: z.enum(['list', 'get']).describe('list=列出白板，get=读取单张白板详情'),
        kind: z
          .enum(['sketch', 'diagram'])
          .optional()
          .describe('可选：筛选类型（sketch=手绘，diagram=思维）'),
        query: z.string().optional().describe('可选：action=list 时按标题或摘要关键词筛选'),
        limit: z.number().int().min(1).max(50).optional().describe('action=list 最多返回条数，默认 20'),
        board_id: z.string().optional().describe('action=get 时的白板 ID'),
        format: z
          .enum(['full', 'summary'])
          .optional()
          .describe('action=get 时返回 full（完整数据，默认）或 summary（轻量结构摘要）'),
      }),
      annotations: ANNOTATION_READ,
    },
    async (args) => {
      try {
        const access = await checkIdeasAccess(false);
        if (!access.ok) return failure(access.error);

        const redactOut = (text: string) =>
          redactForMcpEgress(text, {
            policy: access.policy,
            privacyRules: access.settings.privacy_rules,
            privacyRedactEnabled: access.settings.privacy_redact_enabled,
          }).text;

        if (args.action === 'list') {
          const boards = await listIdeaBoards({
            kind: args.kind as IdeaBoardKind | undefined,
            query: args.query,
            limit: args.limit ?? 20,
          });
          return jsonResult({
            total: boards.length,
            boards: boards.map((b) => ({
              id: b.id,
              kind: b.kind,
              mode_label: b.kind === 'sketch' ? '手绘' : '思维',
              title: redactOut(b.title),
              summary: redactOut(b.summary_text),
              is_pinned: b.is_pinned,
              version: b.version,
              updated_at: b.updated_at,
              open_url: buildIdeaOpenUrl(b.kind, b.id),
            })),
          });
        }

        const boardId = args.board_id?.trim();
        if (!boardId) {
          return failure('action=get 必须提供 board_id');
        }
        const board = await getIdeaBoard(boardId);
        if (!board) {
          return failure('未找到对应的灵感白板');
        }
        const format = args.format ?? 'full';
        const openUrl = buildIdeaOpenUrl(board.kind, board.id);

        if (board.kind === 'sketch') {
          const summary = summarizeSketchElements(board.content);
          const safeSummary = {
            ...summary,
            texts: summary.texts.map(redactOut),
            nodes: summary.nodes.map((n) => (n.text ? { ...n, text: redactOut(n.text) } : n)),
            edges: summary.edges.map((e) => (e.label ? { ...e, label: redactOut(e.label) } : e)),
          };
          return jsonResult({
            id: board.id,
            kind: 'sketch',
            mode_label: '手绘',
            title: redactOut(board.title),
            version: board.version,
            updated_at: board.updated_at,
            open_url: openUrl,
            summary: safeSummary,
            ...(format === 'full'
              ? { scene: JSON.parse(redactOut(JSON.stringify(parseSketchContent(board.content)))) }
              : {}),
          });
        }

        const summary = summarizeDiagramXml(board.content);
        const safeSummary = {
          ...summary,
          labels: summary.labels.map(redactOut),
        };
        return jsonResult({
          id: board.id,
          kind: 'diagram',
          mode_label: '思维',
          title: redactOut(board.title),
          version: board.version,
          updated_at: board.updated_at,
          open_url: openUrl,
          summary: safeSummary,
          ...(format === 'full' ? { xml: redactOut(board.content) } : {}),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取灵感白板失败');
      }
    }
  );

  if (options.readOnly) {
    return;
  }

  // 2. 写入手绘白板（Excalidraw）
  server.registerTool(
    'write_sketch_board',
    {
      title: '写入手绘白板',
      description:
        '新建或修改 NewMind「灵感 → 手绘」白板。支持简洁元素描述（rectangle/ellipse/diamond/text/arrow/line/frame，可用 fromId/toId 自动绑定连线），也支持完整画布元素 JSON。',
      inputSchema: z.object({
        action: z
          .enum(['create', 'replace', 'append', 'update_meta'])
          .describe('create=新建，replace=覆盖全部元素，append=在现有画布追加元素，update_meta=仅改标题'),
        board_id: z.string().optional().describe('replace/append/update_meta 时的目标手绘白板 ID'),
        title: z.string().min(1).max(120).optional().describe('白板标题'),
        elements: z
          .array(SKETCH_ELEMENT_SCHEMA)
          .optional()
          .describe('要写入的简洁元素骨架或完整画布元素数组'),
        app_state: z
          .object({
            viewBackgroundColor: z.string().optional(),
            gridSize: z.number().nullable().optional(),
          })
          .optional()
          .describe('可选：画布背景色或网格大小'),
        note: z.string().max(160).optional().describe('可选：本次版本变更备注'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const access = await checkIdeasAccess(true);
        if (!access.ok) return failure(access.error);

        const rawElements = (args.elements ?? []) as Array<
          SketchSkeletonElement | Record<string, unknown>
        >;
        const appStatePatch = args.app_state as Record<string, unknown> | undefined;

        if (args.action === 'create') {
          const compiled = compileSketchInput(rawElements, null, 'replace', appStatePatch);
          const created = await createIdeaBoard({
            kind: 'sketch',
            title: args.title?.trim() || 'AI 手绘草图',
            content: compiled.content,
            source: 'mcp',
            note: args.note?.trim() || '通过 MCP 创建手绘白板',
          });
          return jsonResult({
            id: created.id,
            kind: 'sketch',
            mode_label: '手绘',
            title: created.title,
            version: created.version,
            element_count: compiled.elementCount,
            open_url: buildIdeaOpenUrl('sketch', created.id),
          });
        }

        const boardId = args.board_id?.trim();
        if (!boardId) {
          return failure(`action=${args.action} 必须提供 board_id`);
        }
        const existing = await getIdeaBoard(boardId);
        if (!existing) return failure('未找到对应的灵感白板');
        if (existing.kind !== 'sketch') {
          return failure('目标白板是「思维」图表，请改用 write_diagram_board');
        }

        if (args.action === 'update_meta') {
          const updated = await updateIdeaBoard(boardId, {
            title: args.title,
            source: 'mcp',
            note: args.note,
            recordVersion: false,
          });
          if (!updated) return failure('更新标题失败');
          return jsonResult({
            id: updated.id,
            kind: 'sketch',
            mode_label: '手绘',
            title: updated.title,
            version: updated.version,
            open_url: buildIdeaOpenUrl('sketch', updated.id),
          });
        }

        if (rawElements.length === 0 && !appStatePatch) {
          return failure('请至少提供一个元素（elements）或 app_state');
        }

        const compiled = compileSketchInput(
          rawElements,
          existing.content,
          args.action === 'append' ? 'append' : 'replace',
          appStatePatch
        );
        const updated = await updateIdeaBoard(boardId, {
          title: args.title,
          content: compiled.content,
          source: 'mcp',
          note:
            args.note?.trim() ||
            (args.action === 'append' ? '通过 MCP 追加手绘元素' : '通过 MCP 更新手绘白板'),
          recordVersion: true,
        });
        if (!updated) return failure('更新手绘白板失败');

        return jsonResult({
          id: updated.id,
          kind: 'sketch',
          mode_label: '手绘',
          title: updated.title,
          version: updated.version,
          element_count: compiled.elementCount,
          open_url: buildIdeaOpenUrl('sketch', updated.id),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '写入手绘白板失败');
      }
    }
  );

  // 3. 写入思维图表（draw.io / next-ai-draw-io）
  server.registerTool(
    'write_diagram_board',
    {
      title: '写入思维图表',
      description:
        '新建或修改 NewMind「灵感 → 思维」图表（架构图、流程图、时序图、ER 图等）。支持直接写入完整 <mxfile>/<mxGraphModel> XML，或通过 operations 对单个 mxCell 节点进行增量增删改。',
      inputSchema: z.object({
        action: z
          .enum(['create', 'replace_xml', 'patch_cells', 'update_meta'])
          .describe('create=新建，replace_xml=替换完整 XML，patch_cells=增量增删改节点，update_meta=仅改标题'),
        board_id: z
          .string()
          .optional()
          .describe('replace_xml/patch_cells/update_meta 时的目标思维图表 ID'),
        title: z.string().min(1).max(120).optional().describe('图表标题'),
        xml: z
          .string()
          .optional()
          .describe('create/replace_xml 时的图表 XML（支持 <mxfile>、<mxGraphModel> 或 <mxCell> 片段）'),
        operations: z
          .array(DIAGRAM_PATCH_OP_SCHEMA)
          .optional()
          .describe('patch_cells 时的节点增删改操作列表'),
        note: z.string().max(160).optional().describe('可选：本次版本变更备注'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async (args) => {
      try {
        const access = await checkIdeasAccess(true);
        if (!access.ok) return failure(access.error);

        if (args.action === 'create') {
          let validatedXml: string | undefined;
          let nodeCount = 0;
          let edgeCount = 0;
          if (args.xml && args.xml.trim()) {
            const res = normalizeAndValidateDrawioXml(args.xml);
            if (!res.ok) return failure(res.error);
            validatedXml = res.xml;
            nodeCount = res.nodeCount;
            edgeCount = res.edgeCount;
          }
          const created = await createIdeaBoard({
            kind: 'diagram',
            title: args.title?.trim() || 'AI 思维图表',
            content: validatedXml,
            source: 'mcp',
            note: args.note?.trim() || '通过 MCP 创建思维图表',
          });
          return jsonResult({
            id: created.id,
            kind: 'diagram',
            mode_label: '思维',
            title: created.title,
            version: created.version,
            node_count: nodeCount,
            edge_count: edgeCount,
            open_url: buildIdeaOpenUrl('diagram', created.id),
          });
        }

        const boardId = args.board_id?.trim();
        if (!boardId) {
          return failure(`action=${args.action} 必须提供 board_id`);
        }
        const existing = await getIdeaBoard(boardId);
        if (!existing) return failure('未找到对应的灵感白板');
        if (existing.kind !== 'diagram') {
          return failure('目标白板是「手绘」画布，请改用 write_sketch_board');
        }

        if (args.action === 'update_meta') {
          const updated = await updateIdeaBoard(boardId, {
            title: args.title,
            source: 'mcp',
            note: args.note,
            recordVersion: false,
          });
          if (!updated) return failure('更新标题失败');
          return jsonResult({
            id: updated.id,
            kind: 'diagram',
            mode_label: '思维',
            title: updated.title,
            version: updated.version,
            open_url: buildIdeaOpenUrl('diagram', updated.id),
          });
        }

        if (args.action === 'replace_xml') {
          if (!args.xml || !args.xml.trim()) {
            return failure('replace_xml 必须提供 xml 内容');
          }
          const res = normalizeAndValidateDrawioXml(args.xml);
          if (!res.ok) return failure(res.error);
          const updated = await updateIdeaBoard(boardId, {
            title: args.title,
            content: res.xml,
            source: 'mcp',
            note: args.note?.trim() || '通过 MCP 更新思维图表',
            recordVersion: true,
          });
          if (!updated) return failure('更新思维图表失败');
          return jsonResult({
            id: updated.id,
            kind: 'diagram',
            mode_label: '思维',
            title: updated.title,
            version: updated.version,
            node_count: res.nodeCount,
            edge_count: res.edgeCount,
            open_url: buildIdeaOpenUrl('diagram', updated.id),
          });
        }

        // patch_cells
        if (!args.operations || args.operations.length === 0) {
          return failure('patch_cells 必须提供至少一条 operations');
        }
        const patched = applyDiagramCellPatches(
          existing.content,
          args.operations as DiagramCellPatchOp[]
        );
        if (!patched.ok) return failure(patched.error);
        const updated = await updateIdeaBoard(boardId, {
          title: args.title,
          content: patched.xml,
          source: 'mcp',
          note: args.note?.trim() || `通过 MCP 增量修改 ${args.operations.length} 个节点`,
          recordVersion: true,
        });
        if (!updated) return failure('增量更新思维图表失败');
        return jsonResult({
          id: updated.id,
          kind: 'diagram',
          mode_label: '思维',
          title: updated.title,
          version: updated.version,
          node_count: patched.nodeCount,
          edge_count: patched.edgeCount,
          open_url: buildIdeaOpenUrl('diagram', updated.id),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '写入思维图表失败');
      }
    }
  );
}
