import { NextRequest, NextResponse } from 'next/server';
import { getNoteSyncStatus, syncAllNotesToKb } from '@/lib/weknora/note-sync';
import { updateKbSettings } from '@/lib/weknora/settings';

export async function GET() {
  try {
    const status = await getNoteSyncStatus();
    return NextResponse.json(status);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取笔记同步状态失败' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: 'sync' | 'set_auto_sync';
      autoSync?: boolean;
    };

    if (body.action === 'set_auto_sync' && typeof body.autoSync === 'boolean') {
      await updateKbSettings({ notesAutoSync: body.autoSync });
      return NextResponse.json({
        success: true,
        status: await getNoteSyncStatus(),
      });
    }

    const summary = await syncAllNotesToKb();
    const status = await getNoteSyncStatus();
    return NextResponse.json({ success: true, summary, status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '同步笔记到知识库失败' },
      { status: 500 }
    );
  }
}
