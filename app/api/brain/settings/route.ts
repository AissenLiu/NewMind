import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { getBrainSettings, updateBrainSettings } from '@/lib/brain/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const settings = await getBrainSettings();
    return NextResponse.json(settings);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取设置失败' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '修改 AI 连接与隐私设置需要开通 NewMind Pro' },
        { status: 403 }
      );
    }

    const body = (await request.json()) as Record<string, unknown>;
    const updated = await updateBrainSettings(body);
    return NextResponse.json(updated);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存设置失败' },
      { status: 400 }
    );
  }
}
