import { NextRequest, NextResponse } from 'next/server';
import {
  getEngineStatus,
  invalidateEngineHealthCache,
  stopEmbeddedEngine,
} from '@/lib/weknora/runtime';
import { syncModelsToWeKnora } from '@/lib/weknora/service';
import { getKbSettings, updateKbSettings } from '@/lib/weknora/settings';
import type { KbSettings } from '@/lib/weknora/types';

export async function GET() {
  try {
    const [settings, status] = await Promise.all([getKbSettings(), getEngineStatus()]);
    return NextResponse.json({ settings, status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取知识库设置失败' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<KbSettings> & { syncNow?: boolean };
    const wasHealthy = (await getEngineStatus()).healthy;
    const prev = await getKbSettings();
    const updated = await updateKbSettings(body);
    invalidateEngineHealthCache();

    // 若切换了引擎模式、Ollama 地址或模型接口地址，重启本地引擎使环境变量与 SSRF 白名单生效
    const needsRestart =
      prev.engineMode !== updated.engineMode ||
      prev.ollamaBaseUrl !== updated.ollamaBaseUrl ||
      prev.embeddingApiBase !== updated.embeddingApiBase ||
      prev.rerankApiBase !== updated.rerankApiBase ||
      prev.vlmApiBase !== updated.vlmApiBase;

    if (needsRestart) {
      await stopEmbeddedEngine();
    }

    let modelSyncWarning: string | null = null;
    if (wasHealthy || body.syncNow || (updated.engineMode === 'embedded' && updated.embeddingModel)) {
      try {
        await syncModelsToWeKnora();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '模型同步到 WeKnora 失败';
        // 若旧进程尚未加载最新 SSRF 白名单，自动重启一次并重试同步
        if (updated.engineMode === 'embedded' && msg.includes('SSRF')) {
          try {
            await stopEmbeddedEngine();
            await syncModelsToWeKnora();
            modelSyncWarning = null;
          } catch (retryErr) {
            modelSyncWarning =
              retryErr instanceof Error ? retryErr.message : '模型同步到 WeKnora 失败';
          }
        } else {
          modelSyncWarning = msg;
        }
      }
    }

    return NextResponse.json({
      success: true,
      settings: await getKbSettings(),
      status: await getEngineStatus(),
      modelSyncWarning,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '保存知识库设置失败' },
      { status: 500 }
    );
  }
}
