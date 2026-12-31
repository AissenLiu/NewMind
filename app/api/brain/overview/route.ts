import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings } from '@/lib/brain/settings';
import { listBrainProjects } from '@/lib/brain/sessions/project';
import { previewLocalAgentSessions } from '@/lib/brain/sessions/scanner';
import {
  parseOrInferTraceSummary,
  type McpTraceLayer,
  type McpTraceSummary,
} from '@/lib/mcp/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sqliteUtcToIso(raw: string): string {
  if (!raw) return new Date().toISOString();
  if (raw.includes('T')) return raw.endsWith('Z') ? raw : `${raw}Z`;
  return `${raw.replace(' ', 'T')}Z`;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const wantPreview = url.searchParams.get('preview') === '1';

    const payload = await getOrComputeCached({
      key: `api:brain:overview:${wantPreview ? 'preview' : 'std'}`,
      ttlMs: 4_000,
      domains: ['license', 'brain_settings', 'brain', 'sessions', 'tasks', 'notes', 'ideas', 'kb', 'mcp'],
      loader: async () => {
        const [db, license, settings] = await Promise.all([
          getDb(),
          getLicenseStatus(),
          getBrainSettings(),
        ]);

    // 按本机时区零点换算为 SQLite UTC 时间字符串，避免 UTC 跨日导致「今日调用」不准
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const todayStartUtc = localMidnight.toISOString().replace('T', ' ').slice(0, 19);
    const todayStartMs = localMidnight.getTime();

    const [
      sessCounts,
      sessByAgentRows,
      mcpCountRow,
      mcpClientSqlRows,
      recentMcpLogs,
      tasksCountRow,
      notesCountRow,
      ideasCountRow,
      kbCountRow,
      kbDocsCountRow,
    ] = await Promise.all([
      db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM agent_sessions`
      ),
      db.all<Array<{ agent_type: string; count: number }>>(
        `SELECT agent_type, COUNT(*) AS count FROM agent_sessions GROUP BY agent_type`
      ),
      db.get<{ count: number; errors: number; avg_ms: number | null; hits: number | null }>(
        `SELECT
           COUNT(*) AS count,
           SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
           AVG(duration_ms) AS avg_ms,
           SUM(CASE WHEN result_summary_json IS NOT NULL AND json_valid(result_summary_json)
                    THEN COALESCE(CAST(json_extract(result_summary_json, '$.hit_count') AS INTEGER), 0)
                    ELSE 0 END) AS hits
         FROM mcp_audit_logs
         WHERE created_at >= ?`,
        [todayStartUtc]
      ),
      db.all<
        Array<{
          client: string;
          total_calls: number;
          today_calls: number;
          today_errors: number;
          today_hits: number | null;
          avg_ms: number | null;
          last_called_at: string;
        }>
      >(
        `SELECT
           COALESCE(NULLIF(TRIM(client_origin), ''), '外部 AI') AS client,
           COUNT(*) AS total_calls,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today_calls,
           SUM(CASE WHEN created_at >= ? AND ok = 0 THEN 1 ELSE 0 END) AS today_errors,
           SUM(CASE WHEN created_at >= ? AND result_summary_json IS NOT NULL AND json_valid(result_summary_json)
                    THEN COALESCE(CAST(json_extract(result_summary_json, '$.hit_count') AS INTEGER), 0)
                    ELSE 0 END) AS today_hits,
           AVG(duration_ms) AS avg_ms,
           MAX(created_at) AS last_called_at
         FROM mcp_audit_logs
         GROUP BY client`,
        [todayStartUtc, todayStartUtc, todayStartUtc]
      ),
      db.all<
        Array<{
          id: string;
          tool_name: string;
          args_json: string | null;
          result_summary_json: string | null;
          ok: number;
          error: string | null;
          duration_ms: number | null;
          client_origin: string | null;
          created_at: string;
        }>
      >(
        `SELECT id, tool_name, args_json, result_summary_json, ok, error, duration_ms, client_origin, created_at
         FROM mcp_audit_logs
         ORDER BY created_at DESC
         LIMIT 100`
      ),
      db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM tasks WHERE completed = 0`),
      db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM notes`),
      db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM idea_boards`).catch(() => ({ count: 0 })),
      db.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM kb_permissions WHERE kb_role = 'user' AND is_hidden_in_ui = 0`
      ),
      db.get<{ count: number }>(
        `SELECT COUNT(*) AS count
         FROM kb_document_meta m
         LEFT JOIN kb_permissions p ON p.kb_id = m.kb_id
         WHERE COALESCE(p.kb_role, 'user') = 'user' AND COALESCE(p.is_hidden_in_ui, 0) = 0`
      ),
    ]);

    const sessionsByAgent: Record<string, number> = {};
    for (const r of sessByAgentRows) {
      sessionsByAgent[r.agent_type] = Number(r.count || 0);
    }

    // 解析每一条 MCP 调用的知识路由追踪明细，并按 Agent 聚合消费指标
    const nowMs = Date.now();
    let recentTodayKnowledgeHits = 0;

    type ClientAcc = {
      client: string;
      todayCalls: number;
      totalRecentCalls: number;
      todayKnowledgeHits: number;
      todayErrors: number;
      durationSum: number;
      durationCount: number;
      lastTool: string;
      lastActionLabel: string;
      lastQuery: string | null;
      lastHitCount: number;
      lastLayersHit: McpTraceLayer[];
      lastDurationMs: number;
      lastCalledAt: string;
      isLive: boolean;
      toolCounts: Map<string, number>;
      layersHitCounts: Partial<Record<McpTraceLayer, number>>;
    };

    const mcpByClientMap = new Map<string, ClientAcc>();
    const enrichedLogs: Array<{
      id: string;
      tool_name: string;
      ok: boolean;
      error: string | null;
      duration_ms: number;
      client_origin: string;
      created_at: string;
      created_at_iso: string;
      is_today: boolean;
      summary: McpTraceSummary;
    }> = [];

    for (const log of recentMcpLogs) {
      const client = (log.client_origin || '外部 AI').trim() || '外部 AI';
      const iso = sqliteUtcToIso(log.created_at);
      const parsedMs = Date.parse(iso);
      const isToday = !Number.isNaN(parsedMs) && parsedMs >= todayStartMs;
      const isLive = !Number.isNaN(parsedMs) && nowMs - parsedMs < 5 * 60 * 1000;
      const ok = Boolean(log.ok);
      const durationMs = log.duration_ms ?? 0;
      const summary = parseOrInferTraceSummary(
        log.tool_name,
        log.args_json,
        log.result_summary_json,
        ok
      );

      if (isToday) {
        recentTodayKnowledgeHits += summary.hit_count;
      }

      if (enrichedLogs.length < 30) {
        enrichedLogs.push({
          id: log.id,
          tool_name: log.tool_name,
          ok,
          error: log.error ?? null,
          duration_ms: durationMs,
          client_origin: client,
          created_at: log.created_at,
          created_at_iso: iso,
          is_today: isToday,
          summary,
        });
      }

      let acc = mcpByClientMap.get(client);
      if (!acc) {
        acc = {
          client,
          todayCalls: 0,
          totalRecentCalls: 0,
          todayKnowledgeHits: 0,
          todayErrors: 0,
          durationSum: 0,
          durationCount: 0,
          lastTool: log.tool_name,
          lastActionLabel: summary.action_label,
          lastQuery: summary.query ?? null,
          lastHitCount: summary.hit_count,
          lastLayersHit: summary.layers_hit,
          lastDurationMs: durationMs,
          lastCalledAt: iso,
          isLive,
          toolCounts: new Map<string, number>(),
          layersHitCounts: {},
        };
        mcpByClientMap.set(client, acc);
      }

      acc.totalRecentCalls += 1;
      acc.durationSum += durationMs;
      acc.durationCount += 1;
      acc.toolCounts.set(log.tool_name, (acc.toolCounts.get(log.tool_name) ?? 0) + 1);

      if (isToday) {
        acc.todayCalls += 1;
        acc.todayKnowledgeHits += summary.hit_count;
        if (!ok) acc.todayErrors += 1;
      }
      if (isLive) acc.isLive = true;

      for (const layer of summary.layers_hit) {
        const inc = summary.layer_counts?.[layer] ?? 1;
        acc.layersHitCounts[layer] = (acc.layersHitCounts[layer] ?? 0) + inc;
      }
    }

    // 用全量 SQL 聚合结果回填计数，避免超过 100 条日志时截断失真
    const sqlClientMap = new Map(mcpClientSqlRows.map((r) => [r.client, r]));
    for (const sqlRow of mcpClientSqlRows) {
      if (!mcpByClientMap.has(sqlRow.client)) {
        const iso = sqliteUtcToIso(sqlRow.last_called_at);
        const parsedMs = Date.parse(iso);
        mcpByClientMap.set(sqlRow.client, {
          client: sqlRow.client,
          todayCalls: Number(sqlRow.today_calls || 0),
          totalRecentCalls: Number(sqlRow.total_calls || 0),
          todayKnowledgeHits: Number(sqlRow.today_hits || 0),
          todayErrors: Number(sqlRow.today_errors || 0),
          durationSum: Number(sqlRow.avg_ms || 0),
          durationCount: 1,
          lastTool: '',
          lastActionLabel: '历史调用',
          lastQuery: null,
          lastHitCount: 0,
          lastLayersHit: [],
          lastDurationMs: 0,
          lastCalledAt: iso,
          isLive: !Number.isNaN(parsedMs) && nowMs - parsedMs < 5 * 60 * 1000,
          toolCounts: new Map<string, number>(),
          layersHitCounts: {},
        });
      }
    }

    const todayKnowledgeHits = Math.max(
      Number(mcpCountRow?.hits || 0),
      recentTodayKnowledgeHits
    );

    const mcpClients = Array.from(mcpByClientMap.values())
      .map((acc) => {
        const sqlRow = sqlClientMap.get(acc.client);
        const totalCalls = sqlRow ? Math.max(Number(sqlRow.total_calls || 0), acc.totalRecentCalls) : acc.totalRecentCalls;
        const todayCalls = sqlRow ? Math.max(Number(sqlRow.today_calls || 0), acc.todayCalls) : acc.todayCalls;
        const todayErrors = sqlRow ? Math.max(Number(sqlRow.today_errors || 0), acc.todayErrors) : acc.todayErrors;
        const clientTodayHits = sqlRow
          ? Math.max(Number(sqlRow.today_hits || 0), acc.todayKnowledgeHits)
          : acc.todayKnowledgeHits;
        const avgDurationMs =
          sqlRow?.avg_ms !== null && sqlRow?.avg_ms !== undefined
            ? Math.round(Number(sqlRow.avg_ms))
            : acc.durationCount > 0
            ? Math.round(acc.durationSum / acc.durationCount)
            : 0;

        return {
          client: acc.client,
          todayCalls,
          totalRecentCalls: totalCalls,
          todayKnowledgeHits: clientTodayHits,
          todayErrors,
          avgDurationMs,
          lastTool: acc.lastTool,
          lastActionLabel: acc.lastActionLabel,
          lastQuery: acc.lastQuery,
          lastHitCount: acc.lastHitCount,
          lastLayersHit: acc.lastLayersHit,
          lastDurationMs: acc.lastDurationMs,
          lastCalledAt: acc.lastCalledAt,
          isLive: acc.isLive,
          topTools: Array.from(acc.toolCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([name, count]) => ({ name, count })),
          layersHit: acc.layersHitCounts,
        };
      })
      .sort(
        (a, b) =>
          Number(b.isLive) - Number(a.isLive) ||
          b.todayCalls - a.todayCalls ||
          b.totalRecentCalls - a.totalRecentCalls
      );

    const [projects, localPreview] = await Promise.all([
      license.active ? listBrainProjects() : Promise.resolve([]),
      !license.active || wantPreview ? previewLocalAgentSessions(-1) : Promise.resolve(null),
    ]);

        return {
          proActive: license.active,
          counts: {
            sessionsTotal: Number(sessCounts?.total || 0),
            todayMcpCalls: Number(mcpCountRow?.count || 0),
            projectsCount: projects.length,
            activeTasks: Number(tasksCountRow?.count || 0),
            notesTotal: Number(notesCountRow?.count || 0),
            ideasTotal: Number(ideasCountRow?.count || 0),
            kbTotal: Number(kbCountRow?.count || 0),
            kbDocsTotal: Number(kbDocsCountRow?.count || 0),
          },
          mcpStats: {
            todayCalls: Number(mcpCountRow?.count || 0),
            todayKnowledgeHits,
            avgDurationMs: mcpCountRow?.avg_ms ? Math.round(Number(mcpCountRow.avg_ms)) : 0,
            todayErrors: Number(mcpCountRow?.errors || 0),
          },
          sessionsByAgent,
          mcpClients,
          recentMcpLogs: enrichedLogs,
          projects,
          localPreview,
          settings: {
            privacy_redact_enabled: settings.privacy_redact_enabled,
            access_policy: settings.access_policy,
          },
        };
      },
    });

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '加载上下文状态失败' },
      { status: 500 }
    );
  }
}
