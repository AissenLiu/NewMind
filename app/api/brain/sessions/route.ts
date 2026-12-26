import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import type { AgentSourceType } from '@/lib/brain/types';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  importWebConversations,
  listAgentSessions,
  readSessionTranscriptForPreview,
  scanLocalAgentSessions,
} from '@/lib/brain/sessions/scanner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json({ error: '需要 NewMind Pro 专业版授权' }, { status: 403 });
    }
    const url = new URL(request.url);
    const sessionId = url.searchParams.get('sessionId')?.trim();
    if (sessionId) {
      const preview = await readSessionTranscriptForPreview(sessionId, 80).catch(() => null);
      return NextResponse.json({
        session: preview?.session ?? null,
        totalTurns: preview?.totalTurns ?? 0,
        turns: preview?.turns ?? [],
      });
    }

    const agentType = (url.searchParams.get('agentType') || undefined) as
      | AgentSourceType
      | undefined;
    const projectKey = url.searchParams.get('projectKey') || 'all';
    const status = url.searchParams.get('status') || 'all';
    const limit = Number(url.searchParams.get('limit') || 80);

    const sessions = await listAgentSessions({ agentType, projectKey, status, limit });
    return NextResponse.json({ sessions });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取会话列表失败' },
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
    const body = await request.json();
    const action = String(body?.action || '');
    const settings = await getBrainSettings();

    if (action === 'scan') {
      const result = await scanLocalAgentSessions({
        enabledAgents: settings.enabled_agents,
        lookbackDays:
          typeof body?.lookbackDays === 'number'
            ? body.lookbackDays
            : settings.distill_lookback_days,
      });
      return NextResponse.json(result);
    }

    if (action === 'import_web') {
      const rawText = String(body?.rawText || '');
      const result = await importWebConversations({
        rawText,
        title: typeof body?.title === 'string' ? body.title : undefined,
        projectKey: typeof body?.projectKey === 'string' ? body.projectKey : '',
      });
      return NextResponse.json(result, { status: 201 });
    }

    return NextResponse.json({ error: `不支持的 action：${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '操作失败' },
      { status: 400 }
    );
  }
}
