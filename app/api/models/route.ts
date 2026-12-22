import { NextResponse } from 'next/server';
import {
  AI_SCENE_META,
  PROVIDER_PRESETS,
  deleteAiProvider,
  discoverOllamaModels,
  fetchProviderModels,
  listAiProviders,
  listSceneBindings,
  maskApiKey,
  setSceneBinding,
  upsertAiProvider,
  type AiProviderKind,
  type AiScene,
} from '@/lib/models/registry';
import { getTokenLedgerSummary } from '@/lib/brain/ledger';
import { getEngineStatus } from '@/lib/weknora/runtime';
import { syncModelsToWeKnora } from '@/lib/weknora/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [providers, bindings, ledger] = await Promise.all([
      listAiProviders(),
      listSceneBindings(),
      getTokenLedgerSummary(7),
    ]);

    return NextResponse.json({
      providers: providers.map((p) => ({
        ...p,
        api_key: '',
        has_api_key: Boolean(p.api_key),
        masked_api_key: maskApiKey(p.api_key),
      })),
      bindings,
      presets: PROVIDER_PRESETS,
      scenes: AI_SCENE_META,
      ledger,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取模型池配置失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = String(body?.action || '');

    if (action === 'discover_ollama') {
      const result = await discoverOllamaModels(
        typeof body?.baseUrl === 'string' ? body.baseUrl : undefined
      );
      return NextResponse.json(result);
    }

    if (action === 'fetch_models') {
      const result = await fetchProviderModels({
        providerId: typeof body?.provider_id === 'string' ? body.provider_id : undefined,
        apiBase: String(body?.api_base || ''),
        apiKey: typeof body?.api_key === 'string' ? body.api_key : undefined,
        isLocal: typeof body?.is_local === 'boolean' ? body.is_local : undefined,
        kind: typeof body?.kind === 'string' ? (body.kind as AiProviderKind) : undefined,
      });
      return NextResponse.json(result);
    }

    if (action === 'upsert_provider') {
      const saved = await upsertAiProvider({
        id: typeof body?.id === 'string' ? body.id : undefined,
        name: String(body?.name || ''),
        kind: (body?.kind || 'openai_compat') as AiProviderKind,
        api_base: String(body?.api_base || ''),
        api_key: typeof body?.api_key === 'string' && body.api_key.trim() ? body.api_key : undefined,
        models: Array.isArray(body?.models) ? body.models.map(String) : [],
        is_local: Boolean(body?.is_local),
      });

      // 若引擎已运行，后台静默把最新凭据单向同步给 WeKnora
      void syncWeKnoraIfRunning();

      return NextResponse.json({
        provider: {
          ...saved,
          api_key: '',
          has_api_key: Boolean(saved.api_key),
          masked_api_key: maskApiKey(saved.api_key),
        },
      });
    }

    if (action === 'set_binding') {
      const binding = await setSceneBinding({
        scene: String(body?.scene || '') as AiScene,
        provider_id: String(body?.provider_id || ''),
        model_name: String(body?.model_name || ''),
        extra:
          body?.extra && typeof body.extra === 'object'
            ? (body.extra as Record<string, unknown>)
            : undefined,
      });

      // 当影响 WeKnora 的 4 个场景变化时，立即单向同步凭据（若引擎正在运行）
      const wkScenes = new Set(['kb_wiki_chat', 'embedding', 'rerank', 'vlm', 'chat_main']);
      if (wkScenes.has(String(body?.scene || ''))) {
        void syncWeKnoraIfRunning();
      }

      return NextResponse.json({ binding });
    }

    if (action === 'sync_weknora') {
      const synced = await syncModelsToWeKnora();
      return NextResponse.json({ synced });
    }

    return NextResponse.json({ error: '不支持的操作类型' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '更新模型池配置失败' },
      { status: 400 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get('id')?.trim();
    if (!id) {
      return NextResponse.json({ error: '缺少供应商 ID' }, { status: 400 });
    }
    const deleted = await deleteAiProvider(id);
    return NextResponse.json({ deleted });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除供应商失败' },
      { status: 500 }
    );
  }
}

async function syncWeKnoraIfRunning(): Promise<void> {
  try {
    const status = await getEngineStatus();
    if (status.healthy) {
      await syncModelsToWeKnora();
    }
  } catch {
    // 引擎离线时忽略，下次启动引擎自动同步
  }
}
