import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';
import { getLicenseStatus } from '@/lib/license';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 极速轻量侧边栏角标接口（~80B JSON，< 0.5ms），
 * 彻底取代 Sidebar 每次切路由都请求完整 /api/brain/overview 的重负载。
 */
export async function GET() {
  try {
    const payload = await getOrComputeCached({
      key: 'api:brain:badge',
      ttlMs: 5_000,
      domains: ['license', 'brain', 'mcp'],
      loader: async () => {
        const license = await getLicenseStatus();
        if (!license.active) {
          return { proActive: false, pendingInboxCount: 0, hasLiveMcp: false };
        }
        const db = await getDb();
        const fiveMinAgoUtc = new Date(Date.now() - 5 * 60 * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19);

        const liveRow = await db.get<{ hit: number }>(
          `SELECT 1 AS hit FROM mcp_audit_logs WHERE created_at >= ? LIMIT 1`,
          [fiveMinAgoUtc]
        );

        return {
          proActive: true,
          pendingInboxCount: 0,
          hasLiveMcp: Boolean(liveRow?.hit),
        };
      },
    });

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '获取角标状态失败' },
      { status: 500 }
    );
  }
}
