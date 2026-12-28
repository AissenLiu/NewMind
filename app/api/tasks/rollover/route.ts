import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { upsertFtsTask } from '@/lib/brain/fts';
import { formatTaskGroupDate, parseTaskGroupDate } from '@/lib/taskDates';
import { parseSubtasks } from '@/lib/taskTypes';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { taskIds?: unknown; targetDate?: string };
    const taskIds = Array.isArray(body.taskIds)
      ? body.taskIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    if (taskIds.length === 0) {
      return NextResponse.json({ error: '请选择至少一条待办' }, { status: 400 });
    }

    const parsedDate = body.targetDate ? parseTaskGroupDate(body.targetDate) : null;
    const targetDateLabel = formatTaskGroupDate(parsedDate ?? new Date());

    const db = await getDb();
    let movedCount = 0;

    await db.transaction(async (tx) => {
      const sibling = (await tx.get(
        'SELECT MAX(sort_order) AS max_order FROM tasks WHERE date = ? AND is_pinned = 0',
        [targetDateLabel]
      )) as { max_order: number | null } | undefined;

      let nextOrder = (sibling?.max_order ?? -1) + 1;

      for (const taskId of taskIds) {
        const res = await tx.run(
          'UPDATE tasks SET date = ?, sort_order = ? WHERE id = ? AND completed = 0',
          [targetDateLabel, nextOrder, taskId]
        );
        if ((res.changes ?? 0) > 0) {
          movedCount += 1;
          nextOrder += 1;
        }
      }
    });

    for (const taskId of taskIds) {
      const row = (await db.get('SELECT * FROM tasks WHERE id = ?', [taskId])) as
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

    return NextResponse.json({
      ok: true,
      movedCount,
      targetDate: targetDateLabel,
    });
  } catch (error) {
    console.error('Failed to rollover tasks:', error);
    return NextResponse.json({ error: '移动待办失败，请稍后重试' }, { status: 500 });
  }
}
