import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import {
  getSchedulerStatus,
  runDaemonJob,
  startBrainDaemon,
  type DaemonJobKey,
} from '@/lib/brain/scheduler';
import { enqueueMissingLakeSyncs } from '@/lib/brain/lake-sync';
import { getTokenLedgerSummary } from '@/lib/brain/ledger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [status, ledger] = await Promise.all([
      getSchedulerStatus(),
      getTokenLedgerSummary(7),
    ]);
    return NextResponse.json({ ...status, ledger });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取后台调度状态失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || '');

    if (action === 'ensure_started') {
      startBrainDaemon();
      return NextResponse.json(await getSchedulerStatus());
    }

    if (action === 'backfill_sync') {
      const queued = await enqueueMissingLakeSyncs(200);
      const res = await runDaemonJob('sync_worker', { force: true });
      return NextResponse.json({ queued, ...res });
    }

    if (
      action === 'run_job' &&
      ['sync_worker', 'four_source_ingest', 'dream_and_wiki', 'digest_publish'].includes(
        String(body?.jobKey || '')
      )
    ) {
      const res = await runDaemonJob(body.jobKey as DaemonJobKey, { force: true });
      return NextResponse.json(res);
    }

    return NextResponse.json({ error: '不支持的调度操作' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '执行后台任务失败' },
      { status: 500 }
    );
  }
}
