import { getDb } from '@/lib/db';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  enqueueMissingLakeSyncs,
  gcSoftDeletedBindings,
  getLakeSyncStatus,
  processLakeSyncBatch,
} from '@/lib/brain/lake-sync';
import { ingestAllFourSources } from '@/lib/brain/ingest';
import { runBrainDream } from '@/lib/brain/dreamer';
import { publishBrainDigest } from '@/lib/brain/digest';
import { syncPersonalWikiSnapshots } from '@/lib/brain/wiki-bridge';

export type DaemonJobKey =
  | 'sync_worker'
  | 'four_source_ingest'
  | 'dream_and_wiki'
  | 'digest_publish';

export interface SchedulerJobState {
  job_key: DaemonJobKey;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string;
  last_summary: string;
  last_error: string | null;
  updated_at: string;
}

interface DaemonGlobalState {
  started: boolean;
  syncTimer: ReturnType<typeof setInterval> | null;
  slowTimer: ReturnType<typeof setInterval> | null;
  digestDebounceTimer: ReturnType<typeof setTimeout> | null;
  runningJobs: Set<DaemonJobKey>;
  lastGcAt: number;
}

const g = globalThis as unknown as { __newmindBrainDaemon?: DaemonGlobalState };

function getDaemonState(): DaemonGlobalState {
  if (!g.__newmindBrainDaemon) {
    g.__newmindBrainDaemon = {
      started: false,
      syncTimer: null,
      slowTimer: null,
      digestDebounceTimer: null,
      runningJobs: new Set(),
      lastGcAt: 0,
    };
  }
  return g.__newmindBrainDaemon;
}

async function updateJobState(
  jobKey: DaemonJobKey,
  patch: {
    status: 'running' | 'idle' | 'ok' | 'skipped' | 'error';
    summary?: string;
    error?: string | null;
    nextRunAt?: string | null;
    markRunNow?: boolean;
  }
): Promise<void> {
  try {
    const db = await getDb();
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO brain_scheduler_state (
        job_key, last_run_at, next_run_at, last_status, last_summary, last_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_key) DO UPDATE SET
        last_run_at = CASE WHEN excluded.last_run_at IS NOT NULL THEN excluded.last_run_at ELSE brain_scheduler_state.last_run_at END,
        next_run_at = COALESCE(excluded.next_run_at, brain_scheduler_state.next_run_at),
        last_status = excluded.last_status,
        last_summary = COALESCE(excluded.last_summary, brain_scheduler_state.last_summary),
        last_error = excluded.last_error,
        updated_at = excluded.updated_at`,
      [
        jobKey,
        patch.markRunNow ? now : null,
        patch.nextRunAt ?? null,
        patch.status,
        patch.summary ?? '',
        patch.error ?? null,
        now,
      ]
    );
  } catch (err) {
    console.error(`[BrainDaemon] 更新任务状态 ${jobKey} 失败:`, err);
  }
}

async function getJobLastRunMs(jobKey: DaemonJobKey): Promise<number> {
  const db = await getDb();
  const row = (await db.get(
    `SELECT last_run_at FROM brain_scheduler_state WHERE job_key = ?`,
    [jobKey]
  )) as { last_run_at?: string | null } | undefined;
  if (!row?.last_run_at) return 0;
  const ms = Date.parse(row.last_run_at);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * 判断后台 BrainDaemon 是否允许运行：
 * 仅在 Pro 激活或 14 天试用有效期内运行；免费态或试用到期立即自动休眠停跑。
 */
async function isDaemonAuthorized(): Promise<boolean> {
  try {
    const lic = await getLicenseStatus();
    return Boolean(lic.active);
  } catch {
    return false;
  }
}

export async function runDaemonJob(
  jobKey: DaemonJobKey,
  options?: { force?: boolean }
): Promise<{ ok: boolean; summary: string }> {
  const state = getDaemonState();
  if (state.runningJobs.has(jobKey)) {
    return { ok: true, summary: '任务正在执行中，已跳过重复调度' };
  }

  const authorized = await isDaemonAuthorized();
  if (!authorized) {
    await updateJobState(jobKey, {
      status: 'skipped',
      summary: '未激活 Pro 或试用已到期，后台调度已休眠',
      error: null,
    });
    return { ok: false, summary: '未激活 Pro 或试用已到期' };
  }

  state.runningJobs.add(jobKey);
  await updateJobState(jobKey, { status: 'running', error: null });

  try {
    if (jobKey === 'sync_worker') {
      const res = await processLakeSyncBatch({
        maxItems: options?.force ? 20 : 8,
        forceWake: Boolean(options?.force),
        isManual: Boolean(options?.force),
      });

      // 每 6 小时顺带执行一次 72h 软删 GC
      let gcCount = 0;
      if (options?.force || Date.now() - state.lastGcAt > 6 * 60 * 60 * 1000) {
        state.lastGcAt = Date.now();
        gcCount = await gcSoftDeletedBindings(20).catch(() => 0);
      }

      const summary = res.pausedReason
        ? `暂停：${res.pausedReason}`
        : `同步 ${res.processed} 条，缓存跳过 ${res.skipped} 条${res.failed > 0 ? `，失败 ${res.failed}` : ''}${gcCount > 0 ? `，GC ${gcCount}` : ''}`;

      await updateJobState(jobKey, {
        status: res.failed > 0 ? 'error' : 'ok',
        summary,
        error: res.failed > 0 ? `${res.failed} 条同步待重试` : null,
        markRunNow: res.processed > 0 || res.skipped > 0 || gcCount > 0 || Boolean(options?.force),
      });
      return { ok: res.failed === 0, summary };
    }

    if (jobKey === 'four_source_ingest') {
      const settings = await getBrainSettings();
      if (!options?.force && !settings.auto_distill_enabled) {
        await updateJobState(jobKey, {
          status: 'skipped',
          summary: '用户未开启后台自动入库',
          error: null,
        });
        return { ok: true, summary: '未开启后台自动入库' };
      }

      const results = await ingestAllFourSources();
      const queued = await enqueueMissingLakeSyncs(40).catch(() => 0);
      const totalMem = results.reduce((s, r) => s + (r.memoriesCreated || 0), 0);
      const totalCand = results.reduce((s, r) => s + (r.candidatesCreated || 0), 0);
      const summary = `四源入库完成：生效 +${totalMem}、待审 +${totalCand}${queued > 0 ? `、补录向量队列 ${queued}` : ''}`;

      if (totalMem > 0) {
        scheduleDebouncedDigestPublish();
      }

      const nextMs = Date.now() + Math.max(15, settings.distill_interval_minutes || 30) * 60 * 1000;
      await updateJobState(jobKey, {
        status: 'ok',
        summary,
        error: null,
        nextRunAt: new Date(nextMs).toISOString(),
        markRunNow: true,
      });
      return { ok: true, summary };
    }

    if (jobKey === 'dream_and_wiki') {
      const settings = await getBrainSettings();
      const parts: string[] = [];

      if (options?.force || settings.dream_enabled) {
        const dreamRes = await runBrainDream();
        parts.push(dreamRes.summary);
        if (dreamRes.mergedCount > 0 || dreamRes.archivedCount > 0) {
          scheduleDebouncedDigestPublish();
        }
      }

      if (options?.force || settings.wiki_synthesis_mode === 'nightly_digest') {
        try {
          const wikiRes = await syncPersonalWikiSnapshots();
          parts.push(`百科更新 ${wikiRes.updatedSnapshots}/${wikiRes.totalSnapshots} 篇`);
        } catch (err) {
          parts.push(`百科跳过（${err instanceof Error ? err.message : '引擎未就绪'}）`);
        }
      }

      const summary = parts.length > 0 ? parts.join('；') : '自动整理与夜间百科均未开启';
      const nextMs = Date.now() + 24 * 60 * 60 * 1000;
      await updateJobState(jobKey, {
        status: 'ok',
        summary,
        error: null,
        nextRunAt: new Date(nextMs).toISOString(),
        markRunNow: true,
      });
      return { ok: true, summary };
    }

    if (jobKey === 'digest_publish') {
      const res = await publishBrainDigest();
      const synced = res.results.filter((r) => r.action === 'synced').length;
      const summary = synced > 0 ? `已自动同步 ${synced} 个 AI 提示词文件` : '无已启用的同步目标';
      await updateJobState(jobKey, {
        status: 'ok',
        summary,
        error: null,
        markRunNow: true,
      });
      return { ok: true, summary };
    }

    return { ok: false, summary: '未知调度任务' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '执行失败';
    await updateJobState(jobKey, {
      status: 'error',
      summary: msg.slice(0, 200),
      error: msg.slice(0, 300),
      markRunNow: true,
    });
    return { ok: false, summary: msg };
  } finally {
    state.runningJobs.delete(jobKey);
  }
}

/**
 * 防抖 30 秒发布 Digest 至已启用的 CLAUDE.md / AGENTS.md / GEMINI.md。
 */
export function scheduleDebouncedDigestPublish(): void {
  const state = getDaemonState();
  if (state.digestDebounceTimer) {
    clearTimeout(state.digestDebounceTimer);
  }
  state.digestDebounceTimer = setTimeout(() => {
    state.digestDebounceTimer = null;
    void runDaemonJob('digest_publish');
  }, 30_000);
  if (typeof state.digestDebounceTimer.unref === 'function') {
    state.digestDebounceTimer.unref();
  }
}

async function runSlowSchedulerTick(): Promise<void> {
  if (!(await isDaemonAuthorized())) return;
  const settings = await getBrainSettings();
  const now = Date.now();

  if (settings.auto_distill_enabled) {
    const intervalMs = Math.max(15, settings.distill_interval_minutes || 30) * 60 * 1000;
    const lastMs = await getJobLastRunMs('four_source_ingest');
    if (now - lastMs >= intervalMs) {
      await runDaemonJob('four_source_ingest');
    }
  }

  if (settings.dream_enabled || settings.wiki_synthesis_mode === 'nightly_digest') {
    const lastDreamMs = await getJobLastRunMs('dream_and_wiki');
    if (now - lastDreamMs >= 24 * 60 * 60 * 1000) {
      await runDaemonJob('dream_and_wiki');
    }
  }
}

/**
 * 在 Node.js 服务端拉起常驻单实例 BrainDaemon（由 instrumentation.ts 调用）。
 * 即使桌面端主窗口隐藏到托盘，仍可稳定完成 Outbox 同步、增量入库与夜间整理。
 */
export function startBrainDaemon(): void {
  const state = getDaemonState();
  if (state.started) return;
  state.started = true;

  // 1. Outbox 轻量消费心跳（每 15 秒检查一次，无任务时仅一次毫秒级 SQLite 查询）
  const syncTimer = setInterval(() => {
    void runDaemonJob('sync_worker');
  }, 15_000);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
  state.syncTimer = syncTimer;

  // 2. 低频任务巡检（每 5 分钟检查是否到达四源入库 / 夜间整理时间窗口）
  const slowTimer = setInterval(() => {
    void runSlowSchedulerTick();
  }, 5 * 60 * 1000);
  if (typeof slowTimer.unref === 'function') slowTimer.unref();
  state.slowTimer = slowTimer;

  // 启动 20 秒后做一次轻量首检（不拖慢首屏启动）
  const bootTimer = setTimeout(() => {
    void runDaemonJob('sync_worker');
    void runSlowSchedulerTick();
  }, 20_000);
  if (typeof bootTimer.unref === 'function') bootTimer.unref();
}

export function stopBrainDaemon(): void {
  const state = getDaemonState();
  if (state.syncTimer) clearInterval(state.syncTimer);
  if (state.slowTimer) clearInterval(state.slowTimer);
  if (state.digestDebounceTimer) clearTimeout(state.digestDebounceTimer);
  state.syncTimer = null;
  state.slowTimer = null;
  state.digestDebounceTimer = null;
  state.started = false;
}

export async function getSchedulerStatus(): Promise<{
  daemonRunning: boolean;
  runningJobs: DaemonJobKey[];
  jobs: SchedulerJobState[];
  syncQueue: Awaited<ReturnType<typeof getLakeSyncStatus>>;
}> {
  const state = getDaemonState();
  const db = await getDb();
  const [rows, syncQueue] = await Promise.all([
    db.all(`SELECT * FROM brain_scheduler_state ORDER BY job_key ASC`) as Promise<
      Array<Record<string, unknown>>
    >,
    getLakeSyncStatus(),
  ]);

  return {
    daemonRunning: state.started,
    runningJobs: Array.from(state.runningJobs),
    jobs: rows.map((r) => ({
      job_key: String(r.job_key) as DaemonJobKey,
      last_run_at: r.last_run_at ? String(r.last_run_at) : null,
      next_run_at: r.next_run_at ? String(r.next_run_at) : null,
      last_status: String(r.last_status || 'idle'),
      last_summary: String(r.last_summary || ''),
      last_error: r.last_error ? String(r.last_error) : null,
      updated_at: String(r.updated_at || ''),
    })),
    syncQueue,
  };
}
