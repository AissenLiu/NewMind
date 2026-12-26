import { NextRequest, NextResponse } from 'next/server';
import {
  ensureEngineRunning,
  getEngineStatus,
  stopEmbeddedEngine,
} from '@/lib/weknora/runtime';
import { syncModelsToWeKnora } from '@/lib/weknora/service';

export async function GET() {
  try {
    const status = await getEngineStatus();
    return NextResponse.json(status);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取知识库服务状态失败' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = body.action || 'start';

    if (action === 'stop') {
      await stopEmbeddedEngine();
      return NextResponse.json({ ok: true, status: await getEngineStatus() });
    }

    if (action === 'restart') {
      await stopEmbeddedEngine();
      await ensureEngineRunning();
      const status = await getEngineStatus();
      return NextResponse.json({ ok: true, status });
    }

    if (action === 'sync_models') {
      await ensureEngineRunning();
      const synced = await syncModelsToWeKnora();
      return NextResponse.json({ ok: true, synced, status: await getEngineStatus() });
    }

    await ensureEngineRunning();
    const status = await getEngineStatus();
    return NextResponse.json({ ok: true, status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '知识库服务操作失败，请稍后重试' },
      { status: 500 }
    );
  }
}
