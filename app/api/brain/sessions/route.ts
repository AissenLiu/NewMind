import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getLicenseStatus } from '@/lib/license';
import type { AgentSourceType } from '@/lib/brain/types';
import { getBrainSettings } from '@/lib/brain/settings';
import {
  importWebConversations,
  listAgentSessions,
  readSessionTranscriptSlice,
  scanLocalAgentSessions,
} from '@/lib/brain/sessions/scanner';
import { distillPendingSessions, distillSessionById } from '@/lib/brain/distiller';
import {
  importFromClaudeMem,
  importFromMagpieMemory,
} from '@/lib/brain/memory-service';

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
      const db = await getDb();
      const [slice, memories] = await Promise.all([
        readSessionTranscriptSlice(sessionId, 16_000).catch(() => null),
        db.all<
          Array<{
            id: string;
            project_key: string;
            project_name: string;
            kind: string;
            status: string;
            text: string;
            why: string;
            source_excerpt: string;
            created_at: string;
          }>
        >(
          `SELECT id, project_key, project_name, kind, status, text, why, source_excerpt, created_at
           FROM brain_memories
           WHERE source_session_id = ?
           ORDER BY created_at DESC`,
          [sessionId]
        ),
      ]);
      const turns = slice
        ? [...slice.contextTurns, ...slice.newTurns].slice(-24)
        : [];
      return NextResponse.json({
        session: slice?.session ?? null,
        totalTurns: slice?.totalTurns ?? 0,
        turns,
        memories,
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

    if (action === 'distill_one') {
      const sessionId = String(body?.sessionId || '').trim();
      if (!sessionId) {
        return NextResponse.json({ error: '缺少 sessionId' }, { status: 400 });
      }
      const result = await distillSessionById(sessionId);
      return NextResponse.json(result);
    }

    if (action === 'distill') {
      const result = await distillPendingSessions({
        maxSessions: typeof body?.maxSessions === 'number' ? body.maxSessions : 5,
        scanFirst: body?.scanFirst !== false,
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

    if (action === 'import_magpie') {
      const result = await importFromMagpieMemory();
      return NextResponse.json(result);
    }

    if (action === 'import_claudemem') {
      const result = await importFromClaudeMem();
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: `不支持的 action：${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '操作失败' },
      { status: 400 }
    );
  }
}
