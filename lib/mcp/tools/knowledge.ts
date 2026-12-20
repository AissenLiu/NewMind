import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { getLicenseStatus } from '@/lib/license';
import { failure, jsonResult } from '@/lib/mcp/result';
import { wkGetKnowledge } from '@/lib/weknora/client';
import {
  assignDocumentTag,
  createKbTag,
  getWikiGraphForKb,
  getWikiPageDetail,
  ingestFileDocument,
  ingestTextDocument,
  ingestUrlDocument,
  listEnrichedDocuments,
  listEnrichedKnowledgeBases,
  listKbTags,
  listWikiPagesForKb,
  readDocumentWindow,
  searchKnowledgeBases,
  searchWikiPagesForKb,
} from '@/lib/weknora/service';
import { getKbPermission } from '@/lib/weknora/settings';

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

const MAX_MCP_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

const FORBIDDEN_BASENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.engine-secrets.json',
  'database.sqlite',
  'weknora.db',
  'id_rsa',
  'id_ed25519',
]);

function isForbiddenFilePath(filePath: string): boolean {
  const normalized = path.resolve(filePath);
  const base = path.basename(normalized).toLowerCase();
  if (FORBIDDEN_BASENAMES.has(base)) return true;
  if (base.endsWith('.pem') || base.endsWith('.key')) return true;
  if (normalized.includes(`${path.sep}.ssh${path.sep}`) || normalized.includes(`${path.sep}.license-secrets${path.sep}`)) {
    return true;
  }
  return false;
}

async function requireProLicense(): Promise<string | null> {
  const status = await getLicenseStatus();
  if (!status.active) {
    return '知识库属于 NewMind Pro 专业版功能，请先在 NewMind「设置 → 专业版授权」激活后再通过 MCP 访问。';
  }
  return null;
}

async function resolveTagIdByNameOrId(kbId: string, tagNameOrId?: string): Promise<string | undefined> {
  if (!tagNameOrId || !tagNameOrId.trim()) return undefined;
  const target = tagNameOrId.trim();
  const tags = await listKbTags(kbId);
  const byId = tags.find((t) => t.id === target);
  if (byId) return byId.id;
  const byName = tags.find((t) => t.name.toLowerCase() === target.toLowerCase());
  if (byName) return byName.id;
  const created = await createKbTag(kbId, target);
  return created.id;
}

export function registerKnowledgeTools(server: McpServer) {
  server.registerTool(
    'list_knowledge_bases',
    {
      title: '列出可访问的知识库',
      description:
        '列出所有对 MCP 开放（只读或可写）的知识库及其名称、说明、文档数与权限级别。设为「私密」的知识库不会返回。',
      inputSchema: z.object({}),
      annotations: ANNOTATION_READ,
    },
    async () => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const all = await listEnrichedKnowledgeBases();
        const visible = all
          .filter((kb) => kb.mcp_access !== 'private')
          .map((kb) => ({
            id: kb.id,
            name: kb.name,
            description: kb.description || '',
            mcp_access: kb.mcp_access,
            is_notes_kb: kb.is_notes_kb,
            knowledge_count: kb.knowledge_count ?? 0,
            chunk_count: kb.chunk_count ?? 0,
            updated_at: kb.updated_at,
          }));

        return jsonResult({ count: visible.length, knowledge_bases: visible });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '列出知识库失败');
      }
    }
  );

  server.registerTool(
    'search_knowledge',
    {
      title: '混合检索知识库',
      description:
        '在本地 WeKnora 知识库中执行 BM25 关键词 + 稠密向量混合检索（开启时自动重排），返回最相关的原文片段、相关度分数与来源文档信息。未指定 kb_ids 时自动搜索全部非私密知识库。',
      inputSchema: z.object({
        query: z.string().min(1).describe('检索问题或关键词'),
        kb_ids: z
          .array(z.string())
          .optional()
          .describe('限定检索的知识库 ID 列表；留空则检索全部允许 MCP 访问的知识库'),
        limit: z.number().int().min(1).max(20).optional().describe('返回片段数上限，默认 8'),
        tag_ids: z.array(z.string()).optional().describe('可选：按标签 ID 过滤'),
        keyword_only: z.boolean().optional().describe('可选：仅做关键词精确匹配'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ query, kb_ids, limit, tag_ids, keyword_only }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const all = await listEnrichedKnowledgeBases();
        const allowedMap = new Map(
          all.filter((kb) => kb.mcp_access !== 'private').map((kb) => [kb.id, kb])
        );

        let targetKbIds: string[];
        if (kb_ids && kb_ids.length > 0) {
          const denied = kb_ids.filter((id) => !allowedMap.has(id));
          if (denied.length > 0) {
            return failure(`以下知识库不存在或未对 MCP 开放访问权限：${denied.join(', ')}`);
          }
          targetKbIds = kb_ids;
        } else {
          targetKbIds = Array.from(allowedMap.keys());
        }

        if (targetKbIds.length === 0) {
          return jsonResult({
            query,
            count: 0,
            results: [],
            hint: '当前没有对 MCP 开放的知识库，请在 NewMind「知识库」中创建并将权限设为只读或可写。',
          });
        }

        const hits = await searchKnowledgeBases({
          query,
          kbIds: targetKbIds,
          matchCount: limit ?? 8,
          tagIds: tag_ids,
          disableVectorMatch: Boolean(keyword_only),
        });

        return jsonResult({
          query,
          count: hits.length,
          results: hits.map((h) => ({
            chunk_id: h.id,
            knowledge_base_id: h.knowledge_base_id,
            knowledge_base_name: h.knowledge_base_name,
            knowledge_id: h.knowledge_id,
            title: h.knowledge_title || h.knowledge_filename || h.knowledge_id,
            chunk_index: h.chunk_index,
            score: Number((h.score ?? 0).toFixed(4)),
            content: h.content,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '检索知识库失败');
      }
    }
  );

  server.registerTool(
    'list_documents',
    {
      title: '列出知识库中的文档',
      description: '列出指定知识库内的文档清单、解析状态、标签与来源（UI / MCP / 笔记同步）。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('目标知识库 ID'),
        keyword: z.string().optional().describe('按文档标题关键词筛选'),
        page: z.number().int().min(1).optional().describe('页码，默认 1'),
        page_size: z.number().int().min(1).max(100).optional().describe('每页条数，默认 30'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ kb_id, keyword, page, page_size }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess === 'private') {
          return failure('该知识库已设为「私密」，禁止通过 MCP 访问。');
        }

        const [res, tags] = await Promise.all([
          listEnrichedDocuments(kb_id, {
            page: page ?? 1,
            pageSize: page_size ?? 30,
            keyword,
          }),
          listKbTags(kb_id).catch(() => []),
        ]);

        const tagMap = new Map(tags.map((t) => [t.id, t.name]));

        return jsonResult({
          kb_id,
          total: res.total,
          page: res.page,
          page_size: res.pageSize,
          documents: res.data.map((d) => ({
            id: d.id,
            title: d.title || d.file_name || d.id,
            file_type: d.file_type || d.type || '',
            parse_status: d.parse_status || '',
            tag_id: d.tag_id || null,
            tag_name: d.tag_id ? tagMap.get(d.tag_id) || null : null,
            source_origin: d.source_origin,
            created_at: d.created_at,
            updated_at: d.updated_at,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '列出文档失败');
      }
    }
  );

  server.registerTool(
    'read_document',
    {
      title: '分段读取知识文档原文',
      description:
        '按分页窗口读取单篇文档的分块原文，适合在 search_knowledge 命中后按需查看完整上下文，避免一次撑爆上下文。',
      inputSchema: z.object({
        knowledge_id: z.string().min(1).describe('文档 ID（由 search_knowledge 或 list_documents 返回）'),
        page: z.number().int().min(1).optional().describe('分块页码，默认 1'),
        page_size: z.number().int().min(1).max(40).optional().describe('每页分块数，默认 12'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ knowledge_id, page, page_size }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const doc = await wkGetKnowledge(knowledge_id);
        const perm = await getKbPermission(doc.knowledge_base_id);
        if (perm.mcpAccess === 'private') {
          return failure('该文档所属知识库已设为「私密」，禁止通过 MCP 读取。');
        }

        const windowData = await readDocumentWindow({
          knowledgeId: knowledge_id,
          page: page ?? 1,
          pageSize: page_size ?? 12,
        });

        return jsonResult({
          knowledge_id: windowData.document.id,
          knowledge_base_id: windowData.document.knowledge_base_id,
          title: windowData.document.title || windowData.document.file_name,
          parse_status: windowData.document.parse_status,
          page: windowData.page,
          page_size: windowData.pageSize,
          total_chunks: windowData.totalChunks,
          has_more: windowData.hasMore,
          chunks: windowData.chunks,
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取文档原文失败');
      }
    }
  );

  server.registerTool(
    'ingest_text',
    {
      title: '向知识库写入文本/Markdown',
      description:
        '将调研结论、技术方案或整理好的 Markdown 文本直接沉淀入库。仅支持已设为「可写（readwrite）」的知识库，文档会标记「来自 MCP」以便用户追溯。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('目标知识库 ID（须为 readwrite 权限）'),
        title: z.string().min(1).describe('文档标题'),
        content: z.string().min(1).describe('Markdown 或纯文本正文'),
        tag: z.string().optional().describe('可选：标签名称或标签 ID，不存在时自动创建'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ kb_id, title, content, tag }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess !== 'readwrite') {
          return failure(
            `该知识库当前 MCP 权限为「${perm.mcpAccess}」，不允许写入。请在 NewMind 中将其调整为「可写」。`
          );
        }

        const tagId = await resolveTagIdByNameOrId(kb_id, tag);
        const doc = await ingestTextDocument({
          kbId: kb_id,
          title,
          content,
          tagId,
          origin: 'mcp',
        });

        return jsonResult({
          id: doc.id,
          knowledge_base_id: kb_id,
          title: doc.title,
          parse_status: doc.parse_status,
          source_origin: 'mcp',
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '写入文本到知识库失败');
      }
    }
  );

  server.registerTool(
    'ingest_url',
    {
      title: '抓取网页 URL 入库',
      description:
        '抓取指定网页正文或在线文档并导入知识库。仅支持已设为「可写（readwrite）」的知识库。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('目标知识库 ID（须为 readwrite 权限）'),
        url: z.string().url().describe('http/https 网页链接'),
        title: z.string().optional().describe('可选：自定义文档标题'),
        tag: z.string().optional().describe('可选：标签名称或标签 ID，不存在时自动创建'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ kb_id, url, title, tag }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess !== 'readwrite') {
          return failure(`该知识库当前 MCP 权限为「${perm.mcpAccess}」，不允许写入。`);
        }

        const parsedUrl = new URL(url);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          return failure('仅支持 http 或 https 链接');
        }

        const tagId = await resolveTagIdByNameOrId(kb_id, tag);
        const doc = await ingestUrlDocument({
          kbId: kb_id,
          url,
          title,
          tagId,
          origin: 'mcp',
        });

        return jsonResult({
          id: doc.id,
          knowledge_base_id: kb_id,
          title: doc.title,
          url,
          parse_status: doc.parse_status,
          source_origin: 'mcp',
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '抓取网页入库失败');
      }
    }
  );

  server.registerTool(
    'ingest_file',
    {
      title: '导入本地文件到知识库',
      description:
        '读取用户明确指定的本机文件路径（如 PDF / Word / Excel / PPT / Markdown / TXT，上限 50MB）并导入到「可写」知识库。拒绝读取密钥、数据库或敏感隐藏文件。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('目标知识库 ID（须为 readwrite 权限）'),
        file_path: z.string().min(1).describe('本机文件绝对路径'),
        tag: z.string().optional().describe('可选：标签名称或标签 ID，不存在时自动创建'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ kb_id, file_path, tag }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess !== 'readwrite') {
          return failure(`该知识库当前 MCP 权限为「${perm.mcpAccess}」，不允许写入。`);
        }

        const resolvedPath = path.resolve(file_path);
        if (isForbiddenFilePath(resolvedPath)) {
          return failure('出于安全策略，禁止通过 MCP 导入密钥、环境配置或数据库文件。');
        }

        const stat = await fs.stat(resolvedPath);
        if (!stat.isFile()) {
          return failure(`路径不是常规文件：${resolvedPath}`);
        }
        if (stat.size > MAX_MCP_FILE_BYTES) {
          return failure('文件大小超过 50MB 上限，无法通过 MCP 导入。');
        }

        const buffer = await fs.readFile(resolvedPath);
        const tagId = await resolveTagIdByNameOrId(kb_id, tag);
        const doc = await ingestFileDocument({
          kbId: kb_id,
          fileName: path.basename(resolvedPath),
          buffer,
          tagId,
          origin: 'mcp',
        });

        return jsonResult({
          id: doc.id,
          knowledge_base_id: kb_id,
          file_name: path.basename(resolvedPath),
          title: doc.title,
          parse_status: doc.parse_status,
          source_origin: 'mcp',
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '导入本地文件失败');
      }
    }
  );

  server.registerTool(
    'tag_document',
    {
      title: '给知识库文档打标签',
      description:
        '为「可写」知识库内的文档设置或清空标签（传标签名会自动查找或创建对应标签，传空字符串清空标签）。',
      inputSchema: z.object({
        knowledge_id: z.string().min(1).describe('目标文档 ID'),
        tag: z.string().describe('标签名称或标签 ID；传空字符串表示清除标签'),
      }),
      annotations: ANNOTATION_WRITE,
    },
    async ({ knowledge_id, tag }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const doc = await wkGetKnowledge(knowledge_id);
        const perm = await getKbPermission(doc.knowledge_base_id);
        if (perm.mcpAccess !== 'readwrite') {
          return failure(`该文档所属知识库 MCP 权限为「${perm.mcpAccess}」，不允许修改标签。`);
        }

        const tagId = tag.trim() ? (await resolveTagIdByNameOrId(doc.knowledge_base_id, tag)) ?? null : null;
        await assignDocumentTag(knowledge_id, tagId);

        return jsonResult({
          success: true,
          knowledge_id,
          knowledge_base_id: doc.knowledge_base_id,
          tag_id: tagId,
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '更新文档标签失败');
      }
    }
  );

  // ── Wiki & 知识图谱只读工具 ──────────────────────────────────────────────

  server.registerTool(
    'list_wiki_pages',
    {
      title: '列出知识库自动 Wiki 词条',
      description:
        '列出指定知识库由 WeKnora 自动归纳整理的 Wiki 词条目录、类型（concept/entity/summary/synthesis 等）与一句话摘要。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('目标知识库 ID'),
        query: z.string().optional().describe('可选：按标题或内容关键词过滤'),
        page_type: z.string().optional().describe('可选：按词条类型筛选，如 concept, entity, summary'),
        page: z.number().int().min(1).optional().describe('页码，默认 1'),
        page_size: z.number().int().min(1).max(100).optional().describe('每页条数，默认 50'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ kb_id, query, page_type, page, page_size }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess === 'private') {
          return failure('该知识库已设为「私密」，禁止通过 MCP 访问。');
        }

        const res = await listWikiPagesForKb(kb_id, {
          query,
          pageType: page_type,
          page: page ?? 1,
          pageSize: page_size ?? 50,
        });
        return jsonResult({
          kb_id,
          total: res.total,
          pages: res.pages.map((p) => ({
            slug: p.slug,
            title: p.title,
            page_type: p.page_type,
            summary: p.summary,
            aliases: p.aliases || [],
            version: p.version,
            updated_at: p.updated_at,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '获取 Wiki 词条列表失败');
      }
    }
  );

  server.registerTool(
    'read_wiki_page',
    {
      title: '读取单篇 Wiki 词条正文与关联链接',
      description:
        '按 slug 读取自动 Wiki 词条完整 Markdown 内容、来源文档引用、入链与出链关系。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('知识库 ID'),
        slug: z.string().min(1).describe('Wiki 词条 slug（由 list_wiki_pages 或 search_wiki 返回）'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ kb_id, slug }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess === 'private') {
          return failure('该知识库已设为「私密」，禁止通过 MCP 访问。');
        }

        const page = await getWikiPageDetail(kb_id, slug);
        return jsonResult({
          kb_id,
          slug: page.slug,
          title: page.title,
          page_type: page.page_type,
          summary: page.summary,
          content: page.content,
          aliases: page.aliases || [],
          source_refs: page.source_refs || [],
          in_links: page.in_links || [],
          out_links: page.out_links || [],
          version: page.version,
          updated_at: page.updated_at,
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '读取 Wiki 词条失败');
      }
    }
  );

  server.registerTool(
    'search_wiki',
    {
      title: '搜索自动 Wiki 词条',
      description: '在指定知识库的自动 Wiki 中按关键词搜索相关概念、实体与综述词条。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('知识库 ID'),
        query: z.string().min(1).describe('搜索关键词'),
        limit: z.number().int().min(1).max(30).optional().describe('返回条数上限，默认 10'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ kb_id, query, limit }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess === 'private') {
          return failure('该知识库已设为「私密」，禁止通过 MCP 访问。');
        }

        const pages = await searchWikiPagesForKb(kb_id, query, limit ?? 10);
        return jsonResult({
          kb_id,
          query,
          count: pages.length,
          pages: pages.map((p) => ({
            slug: p.slug,
            title: p.title,
            page_type: p.page_type,
            summary: p.summary,
            updated_at: p.updated_at,
          })),
        });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '搜索 Wiki 失败');
      }
    }
  );

  server.registerTool(
    'get_wiki_graph',
    {
      title: '获取 Wiki 知识图谱结构',
      description:
        '返回知识库 Wiki 概念之间的有向关系图（节点与连边），支持全局概览模式（overview）或围绕指定词条展开局部邻居图（ego）。',
      inputSchema: z.object({
        kb_id: z.string().min(1).describe('知识库 ID'),
        mode: z.enum(['overview', 'ego']).optional().describe('图谱模式：overview（全局）或 ego（局部）'),
        center: z.string().optional().describe('ego 模式必填：中心词条 slug'),
        depth: z.number().int().min(1).max(3).optional().describe('ego 模式展开跳数，默认 2'),
        limit: z.number().int().min(10).max(500).optional().describe('最大返回节点数，默认 150'),
      }),
      annotations: ANNOTATION_READ,
    },
    async ({ kb_id, mode, center, depth, limit }) => {
      try {
        const proErr = await requireProLicense();
        if (proErr) return failure(proErr);

        const perm = await getKbPermission(kb_id);
        if (perm.mcpAccess === 'private') {
          return failure('该知识库已设为「私密」，禁止通过 MCP 访问。');
        }

        const graph = await getWikiGraphForKb(kb_id, {
          mode: mode ?? 'overview',
          center,
          depth: depth ?? 2,
          limit: limit ?? 150,
        });
        return jsonResult({ kb_id, ...graph });
      } catch (err) {
        return failure(err instanceof Error ? err.message : '获取知识图谱失败');
      }
    }
  );
}
