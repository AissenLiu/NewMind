import { NextRequest, NextResponse } from 'next/server';
import {
  activateLicenseKey,
  deactivateLicenseKey,
  getLicenseStatus,
  startLocalTrial,
} from '@/lib/license';

export async function GET() {
  try {
    const status = await getLicenseStatus();
    return NextResponse.json(status);
  } catch (error) {
    console.error('Failed to read license status:', error);
    return NextResponse.json({ error: '读取授权状态失败' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { action?: string; licenseKey?: string };
    if (body?.action === 'start_trial') {
      const status = await startLocalTrial();
      return NextResponse.json(status);
    }
    const status = await activateLicenseKey(String(body.licenseKey ?? ''));
    return NextResponse.json(status);
  } catch (error) {
    console.error('Failed to process license action:', error);
    const raw = error instanceof Error ? error.message : '';
    const isFriendlyZh = /[\u4e00-\u9fa5]/.test(raw) && raw.length <= 120;
    return NextResponse.json({ error: isFriendlyZh ? raw : '操作失败，请稍后重试' }, { status: 400 });
  }
}

export async function DELETE() {
  try {
    const status = await deactivateLicenseKey();
    return NextResponse.json(status);
  } catch (error) {
    console.error('Failed to deactivate license:', error);
    return NextResponse.json({ error: '解绑授权失败' }, { status: 500 });
  }
}
