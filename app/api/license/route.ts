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
    const msg = error instanceof Error ? error.message : '操作失败';
    return NextResponse.json({ error: msg }, { status: 400 });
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
