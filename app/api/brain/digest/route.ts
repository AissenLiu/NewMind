import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { publishBrainDigest, renderBrainDigest } from '@/lib/brain/digest';
import { getBrainSettings, updateBrainSettings } from '@/lib/brain/settings';
import type { DigestTargetConfig } from '@/lib/brain/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const [digest, settings] = await Promise.all([renderBrainDigest(), getBrainSettings()]);
    return NextResponse.json({
      digest,
      targets: settings.digest_targets,
      budgetChars: settings.digest_budget_chars,
      includeWhy: settings.digest_include_why,
      lastPublishedAt: settings.digest_last_published_at,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '预览提示词摘要失败' },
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
    if (
      Array.isArray(body?.targets) ||
      typeof body?.budgetChars === 'number' ||
      typeof body?.includeWhy === 'boolean'
    ) {
      await updateBrainSettings({
        digest_targets: Array.isArray(body?.targets)
          ? (body.targets as DigestTargetConfig[])
          : undefined,
        digest_budget_chars:
          typeof body?.budgetChars === 'number' ? body.budgetChars : undefined,
        digest_include_why:
          typeof body?.includeWhy === 'boolean' ? body.includeWhy : undefined,
        digest_enabled: true,
      });
    }

    const published = await publishBrainDigest();
    const settings = await getBrainSettings();
    return NextResponse.json({
      ...published,
      targets: settings.digest_targets,
      lastPublishedAt: settings.digest_last_published_at,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '同步提示词失败' },
      { status: 500 }
    );
  }
}
