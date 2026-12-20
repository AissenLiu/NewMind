import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';

const KB_MCP_TOOLS = [
  'list_knowledge_bases',
  'search_knowledge',
  'list_documents',
  'read_document',
  'ingest_text',
  'ingest_url',
  'ingest_file',
  'tag_document',
  'list_wiki_pages',
  'read_wiki_page',
  'search_wiki',
  'get_wiki_graph',
];

type AuditRow = {
  id: string;
  tool_name: string;
  args_json: string | null;
  ok: number | boolean;
  error: string | null;
  duration_ms: number | null;
  client_origin: string | null;
  created_at: string;
};

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const limit = Math.min(60, Math.max(5, Number(searchParams.get('limit') || 30) || 30));

    const db = await getDb();
    const placeholders = KB_MCP_TOOLS.map(() => '?').join(', ');
    const rows = (await db.all(
      `SELECT id, tool_name, args_json, ok, error, duration_ms, client_origin, created_at
       FROM mcp_audit_logs
       WHERE tool_name IN (${placeholders})
       ORDER BY created_at DESC
       LIMIT ?`,
      [...KB_MCP_TOOLS, limit]
    )) as AuditRow[];

    const logs = rows.map((r) => {
      let args: Record<string, unknown> | null = null;
      if (r.args_json) {
        try {
          args = JSON.parse(r.args_json) as Record<string, unknown>;
        } catch {}
      }
      return {
        id: r.id,
        toolName: r.tool_name,
        args,
        ok: Boolean(r.ok),
        error: r.error || null,
        durationMs: r.duration_ms ?? null,
        clientOrigin: r.client_origin || null,
        createdAt: r.created_at,
      };
    });

    const host = req.headers.get('host') || '127.0.0.1:3000';
    const proto = req.headers.get('x-forwarded-proto') || 'http';
    return NextResponse.json({
      endpoint: `${proto}://${host}/api/mcp`,
      toolsCount: KB_MCP_TOOLS.length,
      logs,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取 MCP 调用记录失败' },
      { status: 500 }
    );
  }
}
