import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getLicenseStatus } from '@/lib/license';
import {
  parseOrInferTraceSummary,
  type McpTraceLayer,
  type McpTraceSummary,
} from '@/lib/mcp/audit';
import { getFourSourceIngestionOverview } from '@/lib/brain/ingest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ObserveRange = 'today' | '7d' | '30d' | 'all';

function sqliteUtcToIso(raw: string): string {
  if (!raw) return new Date().toISOString();
  if (raw.includes('T')) return raw.endsWith('Z') ? raw : `${raw}Z`;
  return `${raw.replace(' ', 'T')}Z`;
}

function getRangeStart(range: ObserveRange): { startUtc: string | null; startMs: number | null } {
  if (range === 'all') return { startUtc: null, startMs: null };
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (range === '7d') d.setDate(d.getDate() - 6);
  if (range === '30d') d.setDate(d.getDate() - 29);
  return {
    startUtc: d.toISOString().replace('T', ' ').slice(0, 19),
    startMs: d.getTime(),
  };
}

function formatDayKey(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function GET(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }

    const url = new URL(request.url);
    const rangeParam = (url.searchParams.get('range') || '7d') as ObserveRange;
    const range: ObserveRange = ['today', '7d', '30d', 'all'].includes(rangeParam)
      ? rangeParam
      : '7d';

    const db = await getDb();
    const { startUtc } = getRangeStart(range);

    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const todayStartMs = localMidnight.getTime();
    const nowMs = Date.now();

    const [
      auditRows,
      sessionStatsRow,
      memoryStatsRow,
      recentDistilledRows,
      fourSourceIngest,
    ] = await Promise.all([
      startUtc
        ? db.all<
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
             WHERE created_at >= ?
             ORDER BY created_at DESC
             LIMIT 400`,
            [startUtc]
          )
        : db.all<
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
             LIMIT 400`
          ),
      db.get<{
        total: number;
        distilled: number;
        pending: number;
        error: number;
        total_messages: number;
        processed_messages: number;
      }>(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'distilled' THEN 1 ELSE 0 END) AS distilled,
           SUM(CASE WHEN status = 'discovered' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error,
           COALESCE(SUM(message_count), 0) AS total_messages,
           COALESCE(SUM(cursor_offset), 0) AS processed_messages
         FROM agent_sessions`
      ),
      db.get<{
        active: number;
        candidate: number;
        archived: number;
        distilled_total: number;
      }>(
        `SELECT
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END) AS candidate,
           SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
           SUM(CASE WHEN origin = 'distilled' THEN 1 ELSE 0 END) AS distilled_total
         FROM brain_memories`
      ),
      db.all<
        Array<{
          id: string;
          project_key: string;
          project_name: string;
          kind: string;
          status: string;
          origin: string;
          source_layer: string | null;
          source_title: string | null;
          text: string;
          why: string;
          source_session_id: string | null;
          source_excerpt: string;
          created_at: string;
        }>
      >(
        `SELECT id, project_key, project_name, kind, status, origin, source_layer, source_title, text, why, source_session_id, source_excerpt, created_at
         FROM brain_memories
         ORDER BY created_at DESC
         LIMIT 40`
      ),
      getFourSourceIngestionOverview(),
    ]);

    // Build timeline buckets (hourly for 'today', daily for 7d/30d, recent 14 days for 'all')
    const timelineMap = new Map<string, { label: string; calls: number; hits: number; errors: number }>();
    if (range === 'today') {
      for (let h = 0; h < 24; h++) {
        const key = `${String(h).padStart(2, '0')}:00`;
        timelineMap.set(key, { label: key, calls: 0, hits: 0, errors: 0 });
      }
    } else {
      const days = range === '7d' ? 7 : range === '30d' ? 30 : 14;
      for (let i = days - 1; i >= 0; i--) {
        const dt = new Date();
        dt.setDate(dt.getDate() - i);
        const key = formatDayKey(dt);
        timelineMap.set(key, { label: key, calls: 0, hits: 0, errors: 0 });
      }
    }

    const durations: number[] = [];
    let totalCalls = 0;
    let errorCount = 0;
    let knowledgeHits = 0;

    const layerTotals: Record<McpTraceLayer, number> = {
      brain: 0,
      notes: 0,
      kb: 0,
      tasks: 0,
      sessions: 0,
    };

    const clientMap = new Map<
      string,
      {
        client: string;
        calls: number;
        hits: number;
        errors: number;
        durationSum: number;
        lastCalledAt: string;
        isLive: boolean;
        layersHit: Partial<Record<McpTraceLayer, number>>;
        toolCounts: Map<string, number>;
      }
    >();

    const toolMap = new Map<
      string,
      { name: string; calls: number; hits: number; errors: number; durationSum: number }
    >();

    const logs: Array<{
      id: string;
      tool_name: string;
      ok: boolean;
      error: string | null;
      duration_ms: number;
      client_origin: string;
      args_json: string | null;
      created_at: string;
      created_at_iso: string;
      is_today: boolean;
      summary: McpTraceSummary;
    }> = [];

    for (const row of auditRows) {
      totalCalls += 1;
      const ok = Boolean(row.ok);
      if (!ok) errorCount += 1;
      const durationMs = row.duration_ms ?? 0;
      durations.push(durationMs);

      const client = (row.client_origin || 'MCP Client').trim() || 'MCP Client';
      const iso = sqliteUtcToIso(row.created_at);
      const parsedMs = Date.parse(iso);
      const localDate = new Date(parsedMs);
      const isToday = !Number.isNaN(parsedMs) && parsedMs >= todayStartMs;
      const isLive = !Number.isNaN(parsedMs) && nowMs - parsedMs < 5 * 60 * 1000;

      const summary = parseOrInferTraceSummary(
        row.tool_name,
        row.args_json,
        row.result_summary_json,
        ok
      );
      knowledgeHits += summary.hit_count;

      // Timeline bucket
      if (!Number.isNaN(parsedMs)) {
        const bucketKey =
          range === 'today'
            ? `${String(localDate.getHours()).padStart(2, '0')}:00`
            : formatDayKey(localDate);
        const bucket = timelineMap.get(bucketKey);
        if (bucket) {
          bucket.calls += 1;
          bucket.hits += summary.hit_count;
          if (!ok) bucket.errors += 1;
        }
      }

      // Layer breakdown
      for (const l of summary.layers_hit) {
        const inc = summary.layer_counts?.[l] ?? 1;
        layerTotals[l] = (layerTotals[l] ?? 0) + inc;
      }

      // Client breakdown
      let cAcc = clientMap.get(client);
      if (!cAcc) {
        cAcc = {
          client,
          calls: 0,
          hits: 0,
          errors: 0,
          durationSum: 0,
          lastCalledAt: iso,
          isLive,
          layersHit: {},
          toolCounts: new Map<string, number>(),
        };
        clientMap.set(client, cAcc);
      }
      cAcc.calls += 1;
      cAcc.hits += summary.hit_count;
      if (!ok) cAcc.errors += 1;
      cAcc.durationSum += durationMs;
      if (isLive) cAcc.isLive = true;
      cAcc.toolCounts.set(row.tool_name, (cAcc.toolCounts.get(row.tool_name) ?? 0) + 1);
      for (const l of summary.layers_hit) {
        const inc = summary.layer_counts?.[l] ?? 1;
        cAcc.layersHit[l] = (cAcc.layersHit[l] ?? 0) + inc;
      }

      // Tool breakdown
      let tAcc = toolMap.get(row.tool_name);
      if (!tAcc) {
        tAcc = { name: row.tool_name, calls: 0, hits: 0, errors: 0, durationSum: 0 };
        toolMap.set(row.tool_name, tAcc);
      }
      tAcc.calls += 1;
      tAcc.hits += summary.hit_count;
      if (!ok) tAcc.errors += 1;
      tAcc.durationSum += durationMs;

      if (logs.length < 120) {
        logs.push({
          id: row.id,
          tool_name: row.tool_name,
          ok,
          error: row.error ?? null,
          duration_ms: durationMs,
          client_origin: client,
          args_json: row.args_json,
          created_at: row.created_at,
          created_at_iso: iso,
          is_today: isToday,
          summary,
        });
      }
    }

    durations.sort((a, b) => a - b);
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
        : 0;
    const p95DurationMs =
      durations.length > 0
        ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))]
        : 0;
    const successRate =
      totalCalls > 0 ? Math.round(((totalCalls - errorCount) / totalCalls) * 1000) / 10 : 100;

    const byClient = Array.from(clientMap.values())
      .map((c) => ({
        client: c.client,
        calls: c.calls,
        hits: c.hits,
        errors: c.errors,
        avgDurationMs: c.calls > 0 ? Math.round(c.durationSum / c.calls) : 0,
        lastCalledAt: c.lastCalledAt,
        isLive: c.isLive,
        layersHit: c.layersHit,
        topTools: Array.from(c.toolCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([name, count]) => ({ name, count })),
      }))
      .sort((a, b) => Number(b.isLive) - Number(a.isLive) || b.calls - a.calls);

    const byTool = Array.from(toolMap.values())
      .map((t) => ({
        name: t.name,
        calls: t.calls,
        hits: t.hits,
        errors: t.errors,
        avgDurationMs: t.calls > 0 ? Math.round(t.durationSum / t.calls) : 0,
      }))
      .sort((a, b) => b.calls - a.calls)
      .slice(0, 8);

    const layerTotalSum = Object.values(layerTotals).reduce((s, v) => s + v, 0);
    const byLayer = (Object.entries(layerTotals) as Array<[McpTraceLayer, number]>)
      .map(([layer, count]) => ({
        layer,
        count,
        percent: layerTotalSum > 0 ? Math.round((count / layerTotalSum) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return NextResponse.json({
      range,
      stats: {
        totalCalls,
        knowledgeHits,
        avgDurationMs,
        p95DurationMs,
        errorCount,
        successRate,
      },
      timeline: Array.from(timelineMap.values()),
      byClient,
      byLayer,
      byTool,
      logs,
      ingestion: {
        sessionsTotal: Number(sessionStatsRow?.total || 0),
        sessionsDistilled: Number(sessionStatsRow?.distilled || 0),
        sessionsPending: Number(sessionStatsRow?.pending || 0),
        sessionsError: Number(sessionStatsRow?.error || 0),
        totalMessages: Number(sessionStatsRow?.total_messages || 0),
        processedMessages: Number(sessionStatsRow?.processed_messages || 0),
        memoriesActive: Number(memoryStatsRow?.active || 0),
        memoriesCandidate: Number(memoryStatsRow?.candidate || 0),
        memoriesArchived: Number(memoryStatsRow?.archived || 0),
        memoriesDistilled: Number(memoryStatsRow?.distilled_total || 0),
        sources: fourSourceIngest.sources,
        recentLogs: fourSourceIngest.recentLogs,
        recentItems: fourSourceIngest.recentItems,
        recentMemories: recentDistilledRows.map((m) => ({
          ...m,
          source_layer:
            m.source_layer && m.source_layer !== 'manual'
              ? m.source_layer
              : m.source_session_id
              ? 'sessions'
              : 'manual',
          created_at_iso: sqliteUtcToIso(m.created_at),
        })),
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取观测数据失败' },
      { status: 500 }
    );
  }
}
