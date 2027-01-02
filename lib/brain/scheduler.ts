import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb } from '@/lib/db';
import { getRuntimeTmpDir } from '@/lib/runtime-paths';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  enqueueMissingLakeSyncs,
  gcSoftDeletedBindings,
  getLakeSyncStatus,
  processLakeSyncBatch,
} from '@/lib/brain/lake-sync';
import {
  ensureSessionsFullTextIndexed,
  scanLocalAgentSessions,
} from '@/lib/brain/sessions/scanner';

export type DaemonJobKey = 'sync_worker' | 'local_session_scan';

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
  runningJobs: Set<DaemonJobKey>;
  lastGcAt: number;
  lastWrittenState: Partial<
    Record<DaemonJobKey, { status: string; summary: string; error: string | null }>
  >;
}

const g = globalThis as unknown as { __newmindBrainDaemon?: DaemonGlobalState };

function getDaemonState(): DaemonGlobalState {
  if (!g.__newmindBrainDaemon) {
    g.__newmindBrainDaemon = {
      started: false,
      syncTimer: null,
      slowTimer: null,
      runningJobs: new Set(),
      lastGcAt: 0,
      lastWrittenState: {},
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
    const state = getDaemonState();
    const summaryVal = patch.summary ?? '';
    const errorVal = patch.error ?? null;
    const prev = state.lastWrittenState[jobKey];
    if (
      !patch.markRunNow &&
      !patch.nextRunAt &&
      prev &&
      prev.status === patch.status &&
      prev.summary === summaryVal &&
      prev.error === errorVal
    ) {
      return;
    }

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
        summaryVal,
        errorVal,
        now,
      ]
    );
    state.lastWrittenState[jobKey] = {
      status: patch.status,
      summary: summaryVal,
      error: errorVal,
    };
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

/**
 * 定期运维清理：
 * 1. 裁剪超过 30 天或超出最新 10,000 条的 MCP 审计日志；
 * 2. 清理超过 14 天的永久失败同步队列行；
 * 3. 清扫进程异常退出遗留在系统临时目录的 `newmind-sqlite-snap-*` 快照目录。
 */
export async function runMaintenanceCleanup(): Promise<{
  prunedAuditLogs: number;
  prunedQueueRows: number;
  removedTempDirs: number;
}> {
  let prunedAuditLogs = 0;
  let prunedQueueRows = 0;
  let removedTempDirs = 0;

  try {
    const db = await getDb();
    const resAge = await db.run(
      `DELETE FROM mcp_audit_logs WHERE created_at < datetime('now', '-30 days')`
    );
    prunedAuditLogs += Number(resAge.changes ?? 0);

    const resCap = await db.run(
      `DELETE FROM mcp_audit_logs
       WHERE id NOT IN (
         SELECT id FROM mcp_audit_logs ORDER BY created_at DESC LIMIT 10000
       )`
    );
    prunedAuditLogs += Number(resCap.changes ?? 0);

    const resQueue = await db.run(
      `DELETE FROM brain_sync_queue
       WHERE status = 'failed' AND updated_at < datetime('now', '-14 days')`
    );
    prunedQueueRows += Number(resQueue.changes ?? 0);
  } catch {
    // non-fatal maintenance error
  }

  try {
    const tmpRoot = getRuntimeTmpDir();
    const entries = await fs.readdir(tmpRoot);
    const cutoffMs = Date.now() - 60 * 60 * 1000;
    for (const name of entries) {
      if (!name.startsWith('newmind-sqlite-snap-')) continue;
      const full = path.join(tmpRoot, name);
      try {
        const st = await fs.stat(full);
        if (st.isDirectory() && st.mtimeMs < cutoffMs) {
          await fs.rm(full, { recursive: true, force: true });
          removedTempDirs += 1;
        }
      } catch {}
    }
  } catch {
    // ignore tmp sweep errors
  }

  return { prunedAuditLogs, prunedQueueRows, removedTempDirs };
}

export async function runDaemonJob(
  jobKey: DaemonJobKey,
  options?: { force?: boolean }
): Promise<{ ok: boolean; summary: string }> {
  const state = getDaemonState();
  if (state.runningJobs.has(jobKey)) {
    return { ok: true, summary: '任务正在执行中，请稍后再试' };
  }

  const authorized = await isDaemonAuthorized();
  if (!authorized) {
    await updateJobState(jobKey, {
      status: 'skipped',
      summary: '未激活 NewMind Pro，后台同步已暂停',
      error: null,
    });
    return { ok: false, summary: '未激活 NewMind Pro' };
  }

  state.runningJobs.add(jobKey);
  if (jobKey !== 'sync_worker' || options?.force) {
    await updateJobState(jobKey, { status: 'running', error: null });
  }

  try {
    if (jobKey === 'sync_worker') {
      const res = await processLakeSyncBatch({
        maxItems: options?.force ? 20 : 8,
        forceWake: Boolean(options?.force),
        isManual: Boolean(options?.force),
      });

      // 每 6 小时顺带执行一次 72h 软删 GC 与运维裁剪
      let gcCount = 0;
      if (options?.force || Date.now() - state.lastGcAt > 6 * 60 * 60 * 1000) {
        state.lastGcAt = Date.now();
        gcCount = await gcSoftDeletedBindings(20).catch(() => 0);
        void runMaintenanceCleanup().catch(() => {});
      }

      const pausedText =
        res.pausedReason === 'waiting_for_batch_window'
          ? '等待凑齐一批后自动同步'
          : res.pausedReason;
      const summary = pausedText
        ? `暂停：${pausedText}`
        : `已同步 ${res.processed} 条，跳过 ${res.skipped} 条${res.failed > 0 ? `，失败 ${res.failed} 条` : ''}${gcCount > 0 ? `，已清理 ${gcCount} 条过期记录` : ''}`;

      const didWork =
        res.processed > 0 || res.skipped > 0 || res.failed > 0 || gcCount > 0 || Boolean(options?.force);

      await updateJobState(jobKey, {
        status: res.failed > 0 ? 'error' : 'ok',
        summary,
        error: res.failed > 0 ? `${res.failed} 条同步待重试` : null,
        markRunNow: didWork,
      });
      return { ok: res.failed === 0, summary };
    }

    if (jobKey === 'local_session_scan') {
      const settings = await getBrainSettings();
      const backfilled = await ensureSessionsFullTextIndexed().catch(() => 0);
      const scanRes = await scanLocalAgentSessions({
        enabledAgents: settings.enabled_agents,
        lookbackDays: -1,
      });
      const queued = await enqueueMissingLakeSyncs(40).catch(() => 0);
      const parts = [
        `扫描 ${scanRes.discovered} 段本地对话`,
        scanRes.created > 0 ? `新增 ${scanRes.created}` : '',
        scanRes.updated > 0 ? `更新 ${scanRes.updated}` : '',
        backfilled > 0 ? `补充索引 ${backfilled}` : '',
        queued > 0 ? `待同步 ${queued}` : '',
      ].filter(Boolean);
      const summary = parts.join('，');
      const nextMs = Date.now() + 5 * 60 * 1000;
      await updateJobState('local_session_scan', {
        status: 'ok',
        summary,
        error: null,
        nextRunAt: new Date(nextMs).toISOString(),
        markRunNow: true,
      });
      return { ok: true, summary };
    }

    return { ok: false, summary: '未知的后台任务' };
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

async function runSlowSchedulerTick(): Promise<void> {
  // 自动本地备份对所有用户（含免费版）生效，不受 Pro 授权门禁限制
  try {
    const { runAutoBackupIfDue } = await import('@/lib/backup');
    await runAutoBackupIfDue();
  } catch {
    // non-fatal auto-backup error
  }

  if (!(await isDaemonAuthorized())) return;
  const now = Date.now();
  const lastScanMs = await getJobLastRunMs('local_session_scan');
  // 每 5 分钟零成本扫描一次本地 14 端 AI 会话并刷新 FTS5 全文倒排索引（0 LLM Token）
  if (now - lastScanMs >= 5 * 60 * 1000) {
    await runDaemonJob('local_session_scan');
  }
}

/**
 * 在 Node.js 服务端拉起常驻单实例 BrainDaemon（由 instrumentation.ts 调用）。
 * 即使桌面端主窗口隐藏到托盘，仍可稳定完成本地对话扫描与索引同步。
 */
export function startBrainDaemon(): void {
  const state = getDaemonState();
  if (state.started) return;
  state.started = true;

  // 启动时异步清扫上次崩溃残留的临时目录与过期日志
  void runMaintenanceCleanup().catch(() => {});

  // 1. Outbox 轻量消费心跳（每 15 秒检查一次，无任务时仅一次毫秒级 SQLite 查询）
  const syncTimer = setInterval(() => {
    void runDaemonJob('sync_worker');
  }, 15_000);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
  state.syncTimer = syncTimer;

  // 2. 低频任务巡检（每 5 分钟扫描本机 AI 对话并刷新 FTS5 索引）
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
  state.syncTimer = null;
  state.slowTimer = null;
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
