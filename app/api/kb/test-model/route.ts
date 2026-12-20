import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getKbSettings } from '@/lib/weknora/settings';

type TestModelPayload = {
  type: 'embedding' | 'rerank';
  source?: 'remote' | 'local';
  model?: string;
  apiBase?: string;
  apiKey?: string;
  ollamaBaseUrl?: string;
  expectedDimensions?: number;
};

async function loadCoreLlm(): Promise<{ apiBase: string; apiKey: string }> {
  const db = await getDb();
  const row = (await db.get('SELECT api_base, api_key FROM settings WHERE id = 1')) as
    | { api_base?: string; api_key?: string }
    | undefined;
  return {
    apiBase: String(row?.api_base || 'https://api.openai.com/v1')
      .trim()
      .replace(/\/+$/, ''),
    apiKey: String(row?.api_key || '').trim(),
  };
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  try {
    const body = (await req.json()) as TestModelPayload;
    const type = body.type;
    if (type !== 'embedding' && type !== 'rerank') {
      return NextResponse.json({ error: '无效的测试模型类型' }, { status: 400 });
    }

    const [kbSettings, core] = await Promise.all([getKbSettings(), loadCoreLlm()]);
    const source =
      body.source || (type === 'embedding' ? kbSettings.embeddingSource : kbSettings.rerankSource);
    const model = (
      body.model ?? (type === 'embedding' ? kbSettings.embeddingModel : kbSettings.rerankModel)
    ).trim();

    if (!model) {
      return NextResponse.json({ error: '请先填写模型名称' }, { status: 400 });
    }

    const isLocal = source === 'local';
    const rawBase = isLocal
      ? (body.ollamaBaseUrl ?? kbSettings.ollamaBaseUrl) || 'http://127.0.0.1:11434'
      : (body.apiBase ??
          (type === 'embedding' ? kbSettings.embeddingApiBase : kbSettings.rerankApiBase)) ||
        core.apiBase;
    const baseUrl = rawBase.trim().replace(/\/+$/, '');
    const apiKey = isLocal
      ? ''
      : (
          body.apiKey ??
          (type === 'embedding' ? kbSettings.embeddingApiKey : kbSettings.rerankApiKey)
        ).trim() || core.apiKey;

    if (!baseUrl) {
      return NextResponse.json({ error: '请先填写接口地址' }, { status: 400 });
    }
    if (!isLocal && !apiKey) {
      return NextResponse.json({ error: '请先填写 API 密钥（或先在上方配置大模型密钥）' }, { status: 400 });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);

    try {
      if (type === 'embedding') {
        const endpoint = isLocal
          ? baseUrl.endsWith('/v1')
            ? `${baseUrl}/embeddings`
            : `${baseUrl}/api/embed`
          : baseUrl.endsWith('/embeddings')
          ? baseUrl
          : `${baseUrl}/embeddings`;

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

        const reqPayload =
          isLocal && endpoint.endsWith('/api/embed')
            ? { model, input: 'NewMind knowledge base embedding connectivity test' }
            : { model, input: 'NewMind knowledge base embedding connectivity test' };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqPayload),
          signal: controller.signal,
          cache: 'no-store',
        });

        const rawText = await res.text().catch(() => '');
        const latencyMs = Date.now() - startedAt;

        if (!res.ok) {
          let detail = rawText.slice(0, 260);
          try {
            const parsed = JSON.parse(rawText) as {
              message?: string;
              error?: string | { message?: string };
            };
            detail =
              (typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error?.message) ||
              parsed.message ||
              detail;
          } catch {}
          const hint =
            res.status === 401
              ? '（请检查 API Key 是否正确、是否有多余空格或前缀有误）'
              : res.status === 404
              ? '（请检查接口地址是否含 /v1，以及模型名是否拼写正确）'
              : '';
          return NextResponse.json(
            {
              ok: false,
              latencyMs,
              status: res.status,
              error: `连接失败 (${res.status}): ${detail}${hint}`,
            },
            { status: 200 }
          );
        }

        let detectedDimensions: number | null = null;
        try {
          const parsed = JSON.parse(rawText) as {
            data?: Array<{ embedding?: number[] }>;
            embeddings?: number[][];
            embedding?: number[];
          };
          const vec =
            parsed.data?.[0]?.embedding || parsed.embeddings?.[0] || parsed.embedding || null;
          if (Array.isArray(vec)) {
            detectedDimensions = vec.length;
          }
        } catch {}

        const expected = Number(body.expectedDimensions || kbSettings.embeddingDimensions || 0);
        const dimensionMismatch =
          detectedDimensions !== null && expected > 0 && detectedDimensions !== expected;

        return NextResponse.json({
          ok: true,
          latencyMs,
          detectedDimensions,
          dimensionMismatch,
          message: detectedDimensions
            ? `连接成功（${latencyMs}ms，实际向量维度 ${detectedDimensions}）`
            : `连接成功（${latencyMs}ms）`,
        });
      }

      // Rerank connectivity test
      const endpoint = baseUrl.endsWith('/rerank') ? baseUrl : `${baseUrl}/rerank`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          query: '什么是 NewMind 知识库',
          documents: ['NewMind 内置 WeKnora Lite 本地知识库引擎', '今天天气晴朗适合散步'],
          top_n: 2,
        }),
        signal: controller.signal,
        cache: 'no-store',
      });

      const rawText = await res.text().catch(() => '');
      const latencyMs = Date.now() - startedAt;

      if (!res.ok) {
        let detail = rawText.slice(0, 260);
        try {
          const parsed = JSON.parse(rawText) as {
            message?: string;
            error?: string | { message?: string };
          };
          detail =
            (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ||
            parsed.message ||
            detail;
        } catch {}
        return NextResponse.json(
          {
            ok: false,
            latencyMs,
            status: res.status,
            error: `重排模型连接失败 (${res.status}): ${detail}`,
          },
          { status: 200 }
        );
      }

      let topScore: number | null = null;
      try {
        const parsed = JSON.parse(rawText) as {
          results?: Array<{ relevance_score?: number; score?: number }>;
        };
        const first = parsed.results?.[0];
        if (first) {
          topScore = Number(first.relevance_score ?? first.score ?? 0);
        }
      } catch {}

      return NextResponse.json({
        ok: true,
        latencyMs,
        topScore,
        message:
          topScore !== null
            ? `重排模型连接成功（${latencyMs}ms，Top1 相关性 ${topScore.toFixed(3)}）`
            : `重排模型连接成功（${latencyMs}ms）`,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    return NextResponse.json(
      {
        ok: false,
        latencyMs,
        error: isTimeout
          ? '请求超时（18s），请检查网络或接口地址是否可达'
          : error instanceof Error
          ? error.message
          : '测试连接失败',
      },
      { status: 200 }
    );
  }
}
