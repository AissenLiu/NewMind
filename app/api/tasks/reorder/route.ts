// app/api/tasks/reorder/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { upsertFtsTask } from '@/lib/brain/fts';
import { parseSubtasks } from '@/lib/taskTypes';

type ReorderUpdate = {
  id: string;
  date: string;
  sort_order: number;
};

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { updates?: unknown };
    if (!Array.isArray(body?.updates)) {
      return NextResponse.json({ error: '无效的排序更新数据' }, { status: 400 });
    }

    const updates = body.updates.filter(
      (u): u is ReorderUpdate =>
        Boolean(u) &&
        typeof (u as ReorderUpdate).id === 'string' &&
        (u as ReorderUpdate).id.trim().length > 0 &&
        typeof (u as ReorderUpdate).date === 'string' &&
        typeof (u as ReorderUpdate).sort_order === 'number' &&
        Number.isFinite((u as ReorderUpdate).sort_order)
    );

    const db = await getDb();

    await db.transaction(async (tx) => {
      for (const update of updates) {
        if (update.date === '置顶待办') {
          // If dragged into pinned list, ensure it's pinned, but don't overwrite its original date
          await tx.run(
            'UPDATE tasks SET is_pinned = 1, sort_order = ? WHERE id = ?',
            [update.sort_order, update.id]
          );
        } else {
          // If dragged into a normal list, unpin it and update the date
          await tx.run(
            'UPDATE tasks SET is_pinned = 0, date = ?, sort_order = ? WHERE id = ?',
            [update.date, update.sort_order, update.id]
          );
        }
      }
    });

    for (const update of updates) {
      if (update.date === '置顶待办') continue;
      const row = (await db.get('SELECT * FROM tasks WHERE id = ?', [update.id])) as
        | Record<string, unknown>
        | undefined;
      if (row) {
        await upsertFtsTask({
          id: String(row.id),
          text: String(row.text ?? ''),
          completed: Boolean(row.completed),
          date: String(row.date ?? ''),
          tag_text: (row.tag_text as string | null) ?? null,
          notes: String(row.notes ?? ''),
          subtasks: parseSubtasks(row.subtasks),
        }).catch(() => {});
      }
    }
    bumpDomainVersion('tasks');

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    console.error('Failed to update task orders:', error);
    return NextResponse.json({ error: '更新待办排序失败，请稍后重试' }, { status: 500 });
  }
}
