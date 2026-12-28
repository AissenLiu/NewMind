import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { createTask } from '@/lib/services/tasks';
import { compareTaskGroupDateDesc } from '@/lib/taskDates';
import { parseSubtasks } from '@/lib/taskTypes';

function compareTaskOrder(
  a: { sort_order?: number; created_at?: string },
  b: { sort_order?: number; created_at?: string }
) {
  const aSort = a.sort_order ?? 0;
  const bSort = b.sort_order ?? 0;
  if (aSort !== bSort) return aSort - bSort;

  const aCreatedAt = a.created_at || '';
  const bCreatedAt = b.created_at || '';
  if (aCreatedAt === bCreatedAt) return 0;
  return aCreatedAt < bCreatedAt ? 1 : -1;
}

export async function GET() {
  try {
    const db = await getDb();
    const rows = await db.all(
      "SELECT * FROM tasks WHERE id IS NOT NULL AND TRIM(id) != '' ORDER BY is_pinned DESC, date DESC, sort_order ASC, created_at DESC"
    );

    const groupsMap = new Map();
    const pinnedGroup = { date: '置顶待办', tasks: [] as unknown[] };

    rows.forEach((row) => {
      const task = {
        id: row.id,
        text: row.text,
        completed: Boolean(row.completed),
        date: row.date,
        sort_order: row.sort_order,
        created_at: row.created_at || '',
        completed_at: row.completed_at || null,
        subtasks: parseSubtasks(row.subtasks),
        reminder_time: row.reminder_time,
        reminder_type: row.reminder_type,
        is_reminded: Boolean(row.is_reminded),
        is_pinned: Boolean(row.is_pinned),
        tag_text: row.tag_text || null,
        tag_color: row.tag_color || null,
        notes: typeof row.notes === 'string' ? row.notes : '',
      };

      if (row.is_pinned) {
        pinnedGroup.tasks.push(task);
      } else {
        if (!groupsMap.has(row.date)) {
          groupsMap.set(row.date, { date: row.date, tasks: [] });
        }
        groupsMap.get(row.date).tasks.push(task);
      }
    });

    pinnedGroup.tasks.sort(compareTaskOrder as (a: unknown, b: unknown) => number);

    const taskGroups = Array.from(groupsMap.values())
      .map((group) => ({
        ...group,
        tasks: [...group.tasks].sort(compareTaskOrder),
      }))
      .sort((a, b) => compareTaskGroupDateDesc(a.date, b.date));

    if (pinnedGroup.tasks.length > 0) {
      taskGroups.unshift(pinnedGroup);
    }

    return NextResponse.json(taskGroups);
  } catch (error) {
    console.error('Failed to fetch tasks:', error);
    return NextResponse.json({ error: '加载待办失败，请稍后重试' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return NextResponse.json({ error: '待办内容不能为空' }, { status: 400 });
    }

    const created = await createTask({
      id: typeof body.id === 'string' ? body.id : undefined,
      text,
      completed: Boolean(body.completed),
      date: typeof body.date === 'string' ? body.date : undefined,
      sort_order: typeof body.sort_order === 'number' ? body.sort_order : undefined,
      created_at: typeof body.created_at === 'string' ? body.created_at : undefined,
      completed_at: typeof body.completed_at === 'string' ? body.completed_at : null,
      subtasks: parseSubtasks(body.subtasks),
      reminder_time: typeof body.reminder_time === 'string' ? body.reminder_time : null,
      reminder_type: typeof body.reminder_type === 'string' ? body.reminder_type : null,
      is_pinned: Boolean(body.is_pinned),
      tag_text: typeof body.tag_text === 'string' ? body.tag_text : null,
      tag_color: typeof body.tag_color === 'string' ? body.tag_color : null,
      notes: typeof body.notes === 'string' ? body.notes : '',
    });

    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    console.error('Failed to create task:', error);
    return NextResponse.json({ error: '添加待办失败，请稍后重试' }, { status: 500 });
  }
}
