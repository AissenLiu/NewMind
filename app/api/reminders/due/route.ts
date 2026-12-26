import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getOrComputeCached } from '@/lib/cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PendingReminderRow = {
  id: string;
  text: string;
  completed: number | boolean;
  reminder_time: string;
  reminder_type: 'popup' | 'robot';
  bot_id: string | null;
  is_reminded: number | boolean;
};

/**
 * 极速待触发提醒专用接口（走 idx_tasks_due_reminders 覆盖索引，< 0.5ms）。
 * 彻底替代 ReminderCenter 每 10 秒全表拉取 /api/tasks。
 */
export async function GET() {
  try {
    const reminders = await getOrComputeCached({
      key: 'api:reminders:pending',
      ttlMs: 30_000,
      domains: ['tasks'],
      loader: async () => {
        const db = await getDb();
        const rows = (await db.all(
          `SELECT id, text, completed, reminder_time, reminder_type, bot_id, is_reminded
           FROM tasks
           WHERE completed = 0
             AND is_reminded = 0
             AND reminder_time IS NOT NULL
             AND reminder_time <> ''
             AND reminder_type IS NOT NULL
             AND reminder_type <> 'none'
           ORDER BY reminder_time ASC
           LIMIT 50`
        )) as PendingReminderRow[];

        return rows.map((r) => ({
          id: String(r.id),
          text: String(r.text || ''),
          completed: Boolean(r.completed),
          reminder_time: String(r.reminder_time),
          reminder_type: r.reminder_type,
          bot_id: r.bot_id ? String(r.bot_id) : null,
          is_reminded: Boolean(r.is_reminded),
        }));
      },
    });

    return NextResponse.json({ reminders });
  } catch (error) {
    console.error('Failed to fetch pending reminders:', error);
    return NextResponse.json({ error: 'Failed to fetch pending reminders' }, { status: 500 });
  }
}
