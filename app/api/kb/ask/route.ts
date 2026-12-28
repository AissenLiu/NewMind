import { NextRequest, NextResponse } from 'next/server';
import { checkProWriteAccess } from '@/lib/license';
import {
  answerQuestionWithSources,
  listEnrichedKnowledgeBases,
} from '@/lib/weknora/service';

export async function POST(req: NextRequest) {
  try {
    const access = await checkProWriteAccess();
    if (!access.allowed) {
      return NextResponse.json({ error: access.error }, { status: 403 });
    }
    const body = (await req.json()) as {
      question?: string;
      kbIds?: string[];
      matchCount?: number;
      tagIds?: string[];
    };

    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) {
      return NextResponse.json({ error: '请输入要提问的内容' }, { status: 400 });
    }

    let kbIds = Array.isArray(body.kbIds)
      ? body.kbIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    if (kbIds.length === 0) {
      const all = await listEnrichedKnowledgeBases();
      kbIds = all.map((b) => b.id);
    }

    if (kbIds.length === 0) {
      return NextResponse.json({ error: '请先创建至少一个知识库并导入文档' }, { status: 400 });
    }

    const result = await answerQuestionWithSources({
      question,
      kbIds,
      matchCount: typeof body.matchCount === 'number' ? body.matchCount : 6,
      tagIds: Array.isArray(body.tagIds) ? body.tagIds : undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : '知识问答失败';
    const status = msg.includes('API 密钥') ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
