import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  detectPromotionSuggestions,
  listBrainMemories,
  listBrainProjects,
} from '@/lib/brain/memory-service';
import { getLatestDreamLog } from '@/lib/brain/dreamer';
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
      memCounts,
      sessCounts,
      sessByAgentRows,
      mcpCountRow,
      recentMcpLogs,
      tasksCountRow,
      notesCountRow,
      kbCountRow,
      kbDocsCountRow,
    ] = await Promise.all([
      db.get<{ active: number; candidate: number; archived: number }>(
        `SELECT
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END) AS candidate,
           SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived
         FROM brain_memories`
      ),
      db.get<{ total: number; pending: number }>(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status IN ('discovered', 'error') THEN 1 ELSE 0 END) AS pending
         FROM agent_sessions`
      ),
      db.all<Array<{ agent_type: string; count: number }>>(
        `SELECT agent_type, COUNT(*) AS count FROM agent_sessions GROUP BY agent_type`
      ),
      db.get<{ count: number; errors: number; avg_ms: number | null }>(
        `SELECT
           COUNT(*) AS count,
           SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
           AVG(duration_ms) AS avg_ms
         FROM mcp_audit_logs
         WHERE created_at >= ?`,
        [todayStartUtc]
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
      db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM kb_permissions`),
      db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM kb_document_meta`),
    ]);

    const sessionsByAgent: Record<string, number> = {};
    for (const r of sessByAgentRows) {
      sessionsByAgent[r.agent_type] = Number(r.count || 0);
    }

    // 解析每一条 MCP 调用的知识路由追踪明细，并按 Agent 聚合消费指标
    const nowMs = Date.now();
    let todayKnowledgeHits = 0;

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
      const client = (log.client_origin || 'MCP Client').trim() || 'MCP Client';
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
        todayKnowledgeHits += summary.hit_count;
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

    const mcpClients = Array.from(mcpByClientMap.values())
      .map((acc) => ({
        client: acc.client,
        todayCalls: acc.todayCalls,
        totalRecentCalls: acc.totalRecentCalls,
        todayKnowledgeHits: acc.todayKnowledgeHits,
        todayErrors: acc.todayErrors,
        avgDurationMs:
          acc.durationCount > 0 ? Math.round(acc.durationSum / acc.durationCount) : 0,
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
      }))
      .sort(
        (a, b) =>
          Number(b.isLive) - Number(a.isLive) ||
          b.todayCalls - a.todayCalls ||
          b.totalRecentCalls - a.totalRecentCalls
      );

    const [projects, latestDream, promotions, pendingCandidates, localPreview] = await Promise.all([
      license.active ? listBrainProjects() : Promise.resolve([]),
      license.active ? getLatestDreamLog() : Promise.resolve(null),
      license.active ? detectPromotionSuggestions() : Promise.resolve([]),
      license.active
        ? listBrainMemories({ status: 'candidate', limit: 8 })
        : Promise.resolve([]),
      !license.active || wantPreview ? previewLocalAgentSessions(-1) : Promise.resolve(null),
    ]);

    return NextResponse.json({
      proActive: license.active,
      counts: {
        activeMemories: Number(memCounts?.active || 0),
        candidateMemories: Number(memCounts?.candidate || 0),
        archivedMemories: Number(memCounts?.archived || 0),
        sessionsTotal: Number(sessCounts?.total || 0),
        sessionsPending: Number(sessCounts?.pending || 0),
        todayMcpCalls: Number(mcpCountRow?.count || 0),
        projectsCount: projects.length,
        activeTasks: Number(tasksCountRow?.count || 0),
        notesTotal: Number(notesCountRow?.count || 0),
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
      pendingCandidates,
      projects,
      latestDream,
      promotions,
      localPreview,
      settings: {
        auto_distill_enabled: settings.auto_distill_enabled,
        dream_enabled: settings.dream_enabled,
        digest_enabled: settings.digest_enabled,
        digest_last_published_at: settings.digest_last_published_at,
        digest_synced_count: settings.digest_targets.filter((t) => t.synced).length,
        dream_last_run_at: settings.dream_last_run_at,
        privacy_redact_enabled: settings.privacy_redact_enabled,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '获取 Context 状态失败' },
      { status: 500 }
    );
  }
}
