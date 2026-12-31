import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import { getLicenseStatus } from '@/lib/license';
import {
  parseOrInferTraceSummary,
  type McpTraceLayer,
  type McpTraceSummary,
} from '@/lib/mcp/audit';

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
      return NextResponse.json({ error: '此功能需要开通 NewMind Pro' }, { status: 403 });
    }

    const url = new URL(request.url);
    const rangeParam = (url.searchParams.get('range') || '7d') as ObserveRange;
    const range: ObserveRange = ['today', '7d', '30d', 'all'].includes(rangeParam)
      ? rangeParam
      : '7d';
    const clientFilter = url.searchParams.get('client')?.trim() || '';
    const limitParam = Number(url.searchParams.get('limit') || '120');
    const logLimit = Number.isFinite(limitParam) ? Math.min(200, Math.max(10, Math.trunc(limitParam))) : 120;

    const payload = await getOrComputeCached({
      key: `api:brain:observe:${range}:${clientFilter}:${logLimit}`,
      ttlMs: 5_000,
      domains: ['brain', 'sessions', 'tasks', 'notes', 'kb', 'mcp'],
      loader: async () => {
        const db = await getDb();
    const { startUtc } = getRangeStart(range);

    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const todayStartMs = localMidnight.getTime();
    const nowMs = Date.now();

    const whereClause = startUtc ? 'WHERE created_at >= ?' : '';
    const whereParams = startUtc ? [startUtc] : [];

    const [sqlTotals, sqlByClientRows, sqlByToolRows, auditRows] = await Promise.all([
      db.get<{
        total_calls: number;
        error_count: number;
        avg_ms: number | null;
        hits: number | null;
      }>(
        `SELECT
           COUNT(*) AS total_calls,
           SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS error_count,
           AVG(duration_ms) AS avg_ms,
           SUM(CASE WHEN result_summary_json IS NOT NULL AND json_valid(result_summary_json)
                    THEN COALESCE(CAST(json_extract(result_summary_json, '$.hit_count') AS INTEGER), 0)
                    ELSE 0 END) AS hits
         FROM mcp_audit_logs
         ${whereClause}`,
        whereParams
      ),
      db.all<
        Array<{
          client: string;
          calls: number;
          errors: number;
          avg_ms: number | null;
          hits: number | null;
          last_called_at: string;
        }>
      >(
        `SELECT
           COALESCE(NULLIF(TRIM(client_origin), ''), '外部 AI') AS client,
           COUNT(*) AS calls,
           SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
           AVG(duration_ms) AS avg_ms,
           SUM(CASE WHEN result_summary_json IS NOT NULL AND json_valid(result_summary_json)
                    THEN COALESCE(CAST(json_extract(result_summary_json, '$.hit_count') AS INTEGER), 0)
                    ELSE 0 END) AS hits,
           MAX(created_at) AS last_called_at
         FROM mcp_audit_logs
         ${whereClause}
         GROUP BY client`,
        whereParams
      ),
      db.all<
        Array<{
          name: string;
          calls: number;
          errors: number;
          avg_ms: number | null;
          hits: number | null;
        }>
      >(
        `SELECT
           tool_name AS name,
           COUNT(*) AS calls,
           SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
           AVG(duration_ms) AS avg_ms,
           SUM(CASE WHEN result_summary_json IS NOT NULL AND json_valid(result_summary_json)
                    THEN COALESCE(CAST(json_extract(result_summary_json, '$.hit_count') AS INTEGER), 0)
                    ELSE 0 END) AS hits
         FROM mcp_audit_logs
         ${whereClause}
         GROUP BY tool_name
         ORDER BY calls DESC
         LIMIT 8`,
        whereParams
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
         ${whereClause}
         ORDER BY created_at DESC
         LIMIT 400`,
        whereParams
      ),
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
    let sampledCalls = 0;
    let sampledErrors = 0;
    let sampledHits = 0;

    const layerTotals: Record<McpTraceLayer, number> = {
      sessions: 0,
      notes: 0,
      ideas: 0,
      kb: 0,
      tasks: 0,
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
      sampledCalls += 1;
      const ok = Boolean(row.ok);
      if (!ok) sampledErrors += 1;
      const durationMs = row.duration_ms ?? 0;
      durations.push(durationMs);

      const client = (row.client_origin || '外部 AI').trim() || '外部 AI';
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
      sampledHits += summary.hit_count;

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

      // Layer breakdown (仅统计当前 4 个真实数据源)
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

      if ((!clientFilter || client === clientFilter) && logs.length < logLimit) {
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

    const totalCalls = Math.max(Number(sqlTotals?.total_calls || 0), sampledCalls);
    const errorCount = Math.max(Number(sqlTotals?.error_count || 0), sampledErrors);
    const knowledgeHits = Math.max(Number(sqlTotals?.hits || 0), sampledHits);

    durations.sort((a, b) => a - b);
    const avgDurationMs =
      sqlTotals?.avg_ms !== null && sqlTotals?.avg_ms !== undefined
        ? Math.round(Number(sqlTotals.avg_ms))
        : durations.length > 0
        ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
        : 0;
    const p95DurationMs =
      durations.length > 0
        ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))]
        : 0;
    const successRate =
      totalCalls > 0 ? Math.round(((totalCalls - errorCount) / totalCalls) * 1000) / 10 : 100;

    const sqlClientMap = new Map(sqlByClientRows.map((r) => [r.client, r]));
    for (const sqlRow of sqlByClientRows) {
      if (!clientMap.has(sqlRow.client)) {
        const iso = sqliteUtcToIso(sqlRow.last_called_at);
        const parsedMs = Date.parse(iso);
        clientMap.set(sqlRow.client, {
          client: sqlRow.client,
          calls: Number(sqlRow.calls || 0),
          hits: Number(sqlRow.hits || 0),
          errors: Number(sqlRow.errors || 0),
          durationSum: Number(sqlRow.avg_ms || 0),
          lastCalledAt: iso,
          isLive: !Number.isNaN(parsedMs) && nowMs - parsedMs < 5 * 60 * 1000,
          layersHit: {},
          toolCounts: new Map<string, number>(),
        });
      }
    }

    const byClient = Array.from(clientMap.values())
      .map((c) => {
        const sqlRow = sqlClientMap.get(c.client);
        return {
          client: c.client,
          calls: sqlRow ? Math.max(Number(sqlRow.calls || 0), c.calls) : c.calls,
          hits: sqlRow ? Math.max(Number(sqlRow.hits || 0), c.hits) : c.hits,
          errors: sqlRow ? Math.max(Number(sqlRow.errors || 0), c.errors) : c.errors,
          avgDurationMs:
            sqlRow?.avg_ms !== null && sqlRow?.avg_ms !== undefined
              ? Math.round(Number(sqlRow.avg_ms))
              : c.calls > 0
              ? Math.round(c.durationSum / c.calls)
              : 0,
          lastCalledAt: c.lastCalledAt,
          isLive: c.isLive,
          layersHit: c.layersHit,
          topTools: Array.from(c.toolCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([name, count]) => ({ name, count })),
        };
      })
      .sort((a, b) => Number(b.isLive) - Number(a.isLive) || b.calls - a.calls);

    const byTool = (sqlByToolRows.length > 0
      ? sqlByToolRows.map((sqlTool) => {
          const sampled = toolMap.get(sqlTool.name);
          return {
            name: sqlTool.name,
            calls: Math.max(Number(sqlTool.calls || 0), sampled?.calls ?? 0),
            hits: Math.max(Number(sqlTool.hits || 0), sampled?.hits ?? 0),
            errors: Math.max(Number(sqlTool.errors || 0), sampled?.errors ?? 0),
            avgDurationMs:
              sqlTool.avg_ms !== null && sqlTool.avg_ms !== undefined
                ? Math.round(Number(sqlTool.avg_ms))
                : sampled && sampled.calls > 0
                ? Math.round(sampled.durationSum / sampled.calls)
                : 0,
          };
        })
      : Array.from(toolMap.values())
          .map((t) => ({
            name: t.name,
            calls: t.calls,
            hits: t.hits,
            errors: t.errors,
            avgDurationMs: t.calls > 0 ? Math.round(t.durationSum / t.calls) : 0,
          }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 8));

    const layerTotalSum = Object.values(layerTotals).reduce((s, v) => s + v, 0);
    const byLayer = (Object.entries(layerTotals) as Array<[McpTraceLayer, number]>)
      .map(([layer, count]) => ({
        layer,
        count,
        percent: layerTotalSum > 0 ? Math.round((count / layerTotalSum) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

        return {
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
        };
      },
    });

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取访问记录失败' },
      { status: 500 }
    );
  }
}
