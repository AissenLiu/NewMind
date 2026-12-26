import { NextRequest, NextResponse } from 'next/server';
import {
  listEnrichedKnowledgeBases,
  searchKnowledgeBases,
} from '@/lib/weknora/service';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      query?: string;
      kbIds?: string[];
      matchCount?: number;
      vectorThreshold?: number;
      keywordThreshold?: number;
      disableVectorMatch?: boolean;
      disableKeywordsMatch?: boolean;
      tagIds?: string[];
      useRerank?: boolean;
    };

    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ error: '请输入搜索关键词或问题' }, { status: 400 });
    }

    let kbIds = Array.isArray(body.kbIds)
      ? body.kbIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    if (kbIds.length === 0) {
      const all = await listEnrichedKnowledgeBases();
      kbIds = all.map((b) => b.id);
    }

    if (kbIds.length === 0) {
      return NextResponse.json({ results: [], total: 0 });
    }

    const started = Date.now();
    const results = await searchKnowledgeBases({
      query,
      kbIds,
      matchCount: typeof body.matchCount === 'number' ? body.matchCount : 8,
      vectorThreshold: typeof body.vectorThreshold === 'number' ? body.vectorThreshold : 0.2,
      keywordThreshold: typeof body.keywordThreshold === 'number' ? body.keywordThreshold : 0.2,
      disableVectorMatch: Boolean(body.disableVectorMatch),
      disableKeywordsMatch: Boolean(body.disableKeywordsMatch),
      tagIds: Array.isArray(body.tagIds) ? body.tagIds : undefined,
      useRerank: body.useRerank,
    });

    return NextResponse.json({
      results,
      total: results.length,
      durationMs: Date.now() - started,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '搜索失败，请稍后重试' },
      { status: 500 }
    );
  }
}
