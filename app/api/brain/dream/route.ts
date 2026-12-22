import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { runBrainDream, undoLastBrainDream } from '@/lib/brain/dreamer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    if (body?.action === 'undo') {
      const result = await undoLastBrainDream();
      return NextResponse.json(result);
    }

    const result = await runBrainDream();
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '夜间整理执行失败' },
      { status: 500 }
    );
  }
}
