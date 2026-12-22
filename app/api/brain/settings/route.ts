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
      { error: err instanceof Error ? err.message : '读取配置失败' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const keys = Object.keys(body);
    const onlyMcpMode = keys.length > 0 && keys.every((k) => k === 'mcp_mode');

    if (!onlyMcpMode) {
      const license = await getLicenseStatus();
      if (!license.active) {
        return NextResponse.json(
          { error: 'Context Lake 自动化配置需要 NewMind Pro 专业版授权' },
          { status: 403 }
        );
      }
    }

    const updated = await updateBrainSettings(body);
    return NextResponse.json(updated);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存配置失败' },
      { status: 400 }
    );
  }
}
