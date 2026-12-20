'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Loader2,
  Play,
  PlugZap,
  RefreshCw,
  Save,
  Server,
  Square,
} from 'lucide-react';
import type { EngineRuntimeStatus, KbSettings } from '@/lib/weknora/types';

type ProviderPreset = {
  id: string;
  label: string;
  source: 'remote' | 'local';
  apiBase?: string;
  ollamaBaseUrl?: string;
  embeddingModel: string;
  embeddingDimensions: number;
  rerankModel?: string;
  rerankApiBase?: string;
};

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'siliconflow',
    label: '硅基流动 · BAAI/bge-m3 (1024维)',
    source: 'remote',
    apiBase: 'https://api.siliconflow.cn/v1',
    embeddingModel: 'BAAI/bge-m3',
    embeddingDimensions: 1024,
    rerankModel: 'BAAI/bge-reranker-v2-m3',
    rerankApiBase: 'https://api.siliconflow.cn/v1',
  },
  {
    id: 'openai',
    label: 'OpenAI · text-embedding-3-small (1536维)',
    source: 'remote',
    apiBase: 'https://api.openai.com/v1',
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536,
  },
  {
    id: 'dashscope',
    label: '阿里云百炼 · text-embedding-v3 (1024维)',
    source: 'remote',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    embeddingModel: 'text-embedding-v3',
    embeddingDimensions: 1024,
  },
  {
    id: 'ollama-bge',
    label: '本机 Ollama · bge-m3 (1024维)',
    source: 'local',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    embeddingModel: 'bge-m3',
    embeddingDimensions: 1024,
  },
  {
    id: 'ollama-nomic',
    label: '本机 Ollama · nomic-embed-text (768维)',
    source: 'local',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    embeddingModel: 'nomic-embed-text',
    embeddingDimensions: 768,
  },
];

type TestResult = {
  ok: boolean;
  message?: string;
  error?: string;
  detectedDimensions?: number | null;
  dimensionMismatch?: boolean;
};

export default function KnowledgeEngineSettingsCard() {
  const [settings, setSettings] = useState<KbSettings | null>(null);
  const [status, setStatus] = useState<EngineRuntimeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState<TestResult | null>(null);
  const [testingRerank, setTestingRerank] = useState(false);
  const [rerankTestResult, setRerankTestResult] = useState<TestResult | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/kb/settings');
      if (!res.ok) throw new Error('读取知识库引擎设置失败');
      const data = (await res.json()) as {
        settings: KbSettings;
        status: EngineRuntimeStatus;
      };
      setSettings(data.settings);
      setStatus(data.status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const applyPreset = (preset: ProviderPreset) => {
    if (!settings) return;
    setEmbeddingTestResult(null);
    setSettings({
      ...settings,
      embeddingSource: preset.source,
      embeddingModel: preset.embeddingModel,
      embeddingDimensions: preset.embeddingDimensions,
      embeddingApiBase: preset.source === 'remote' ? preset.apiBase || '' : settings.embeddingApiBase,
      ollamaBaseUrl: preset.ollamaBaseUrl || settings.ollamaBaseUrl,
      ...(preset.rerankModel && !settings.rerankModel
        ? {
            rerankModel: preset.rerankModel,
            rerankApiBase: preset.rerankApiBase || preset.apiBase || settings.rerankApiBase,
          }
        : {}),
    });
  };

  const handleTestModel = async (type: 'embedding' | 'rerank') => {
    if (!settings) return;
    if (type === 'embedding') {
      setTestingEmbedding(true);
      setEmbeddingTestResult(null);
    } else {
      setTestingRerank(true);
      setRerankTestResult(null);
    }

    try {
      const res = await fetch('/api/kb/test-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          type === 'embedding'
            ? {
                type: 'embedding',
                source: settings.embeddingSource,
                model: settings.embeddingModel,
                apiBase: settings.embeddingApiBase,
                apiKey: settings.embeddingApiKey,
                ollamaBaseUrl: settings.ollamaBaseUrl,
                expectedDimensions: settings.embeddingDimensions,
              }
            : {
                type: 'rerank',
                source: settings.rerankSource,
                model: settings.rerankModel,
                apiBase: settings.rerankApiBase,
                apiKey: settings.rerankApiKey,
              }
        ),
      });
      const data = (await res.json()) as TestResult;
      if (type === 'embedding') {
        setEmbeddingTestResult(data);
      } else {
        setRerankTestResult(data);
      }
    } catch (err) {
      const fail: TestResult = {
        ok: false,
        error: err instanceof Error ? err.message : '测试请求失败',
      };
      if (type === 'embedding') setEmbeddingTestResult(fail);
      else setRerankTestResult(fail);
    } finally {
      if (type === 'embedding') setTestingEmbedding(false);
      else setTestingRerank(false);
    }
  };

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/kb/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const data = (await res.json()) as {
        settings?: KbSettings;
        status?: EngineRuntimeStatus;
        modelSyncWarning?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '保存失败');
      if (data.settings) setSettings(data.settings);
      if (data.status) setStatus(data.status);
      setSavedMsg(
        data.modelSyncWarning
          ? `配置已保存（模型同步提示：${data.modelSyncWarning}）`
          : '知识库与向量模型配置已保存并同步至引擎'
      );
      setTimeout(() => setSavedMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleEngineAction = async (action: 'start' | 'restart' | 'stop' | 'sync_models') => {
    setEngineBusy(true);
    setErrorMsg(null);
    setSavedMsg(null);
    try {
      const res = await fetch('/api/kb/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        status?: EngineRuntimeStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '引擎操作失败');
      if (data.status) setStatus(data.status);
      if (action === 'sync_models') {
        setSavedMsg('已将当前模型配置同步至 WeKnora 引擎');
      } else if (action === 'stop') {
        setSavedMsg('本地 WeKnora Lite 引擎已停止（下次访问知识库或 MCP 时自动按需拉起）');
      } else {
        setSavedMsg('WeKnora 引擎已就绪');
      }
      setTimeout(() => setSavedMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '引擎操作失败');
    } finally {
      setEngineBusy(false);
    }
  };

  if (loading || !settings) {
    return (
      <section id="kb-settings" className="apple-card p-6">
        <div className="text-[13px] text-gray-400 animate-pulse">加载知识库引擎配置中...</div>
      </section>
    );
  }

  return (
    <section id="kb-settings" className="apple-card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
            知识库引擎（WeKnora）与向量模型
          </h2>
          <p className="text-[12px] text-gray-400 mt-0.5 leading-relaxed">
            对话模型自动复用上方「大模型设置」；知识库混合检索（含 MCP 外部 Agent 检索）需配置向量模型（Embedding）。
          </p>
        </div>

        <div className="flex items-center gap-2">
          {status?.healthy ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
              <CheckCircle2 className="w-3.5 h-3.5" />
              运行中 {status.version ? `· ${status.version}` : ''}
              {status.anydocEnabled ? ' · anydoc' : ''}
            </span>
          ) : status?.mode === 'embedded' && status.binaryFound ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-gray-500">
              <Cpu className="w-3.5 h-3.5" />
              休眠中（按需懒启动）
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700">
              <AlertCircle className="w-3.5 h-3.5" />
              {status?.mode === 'external' ? '未连接外部服务' : '未检测到本地引擎'}
            </span>
          )}
        </div>
      </div>

      {/* 引擎运行模式 */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold text-gray-900">底层引擎模式</div>
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setSettings({ ...settings, engineMode: 'embedded' })}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                settings.engineMode === 'embedded'
                  ? 'bg-gray-900 text-white'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              内嵌 WeKnora Lite（推荐）
            </button>
            <button
              type="button"
              onClick={() => setSettings({ ...settings, engineMode: 'external' })}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                settings.engineMode === 'external'
                  ? 'bg-gray-900 text-white'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              外部自部署服务
            </button>
          </div>
        </div>

        {settings.engineMode === 'embedded' ? (
          <div className="space-y-2.5">
            <div className="text-[11.5px] text-gray-500 leading-relaxed">
              零外部依赖（SQLite + FTS5 + sqlite-vec），默认休眠不占内存，首次访问知识库或 MCP 时自动拉起，空闲 30 分钟后自动休眠释放内存。
              {!status?.binaryFound && (
                <span className="block mt-1 text-amber-700">
                  本地开发请先在项目根目录执行 <code className="font-mono bg-amber-100/70 px-1 rounded">npm run kb:build-engine</code> 编译无头引擎。
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={engineBusy}
                onClick={() => void handleEngineAction(status?.healthy ? 'restart' : 'start')}
                className="apple-btn-secondary h-8 px-3 text-[12px]"
              >
                {engineBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : status?.healthy ? (
                  <RefreshCw className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {status?.healthy ? '重启引擎' : '立即启动'}
              </button>
              {status?.healthy && (
                <>
                  <button
                    type="button"
                    disabled={engineBusy}
                    onClick={() => void handleEngineAction('sync_models')}
                    className="apple-btn-secondary h-8 px-3 text-[12px]"
                  >
                    <Server className="w-3.5 h-3.5" />
                    同步模型配置
                  </button>
                  <button
                    type="button"
                    disabled={engineBusy}
                    onClick={() => void handleEngineAction('stop')}
                    className="apple-btn-secondary h-8 px-3 text-[12px]"
                  >
                    <Square className="w-3.5 h-3.5" />
                    立即休眠
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                外部 WeKnora 服务地址
              </label>
              <input
                type="text"
                value={settings.externalBaseUrl}
                onChange={(e) => setSettings({ ...settings, externalBaseUrl: e.target.value })}
                placeholder="http://127.0.0.1:8080"
                className="apple-input h-9 text-[12.5px]"
              />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                WeKnora API Key（X-API-Key）
              </label>
              <input
                type="password"
                value={settings.externalApiKey}
                onChange={(e) => setSettings({ ...settings, externalApiKey: e.target.value })}
                placeholder="sk-... 或 WeKnora 空间 Key"
                className="apple-input h-9 text-[12.5px]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Embedding 向量模型（必选） */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-gray-900">
              向量模型（Embedding）<span className="ml-1 text-[11px] font-normal text-amber-600">知识库必选</span>
            </div>
            <p className="text-[11.5px] text-gray-400">
              需使用专用向量模型（对话模型无法做向量化）；支持一键填入常见厂商预设并测试连通性
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => {
                setEmbeddingTestResult(null);
                setSettings({ ...settings, embeddingSource: 'remote' });
              }}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                settings.embeddingSource === 'remote'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500'
              }`}
            >
              远程 OpenAI 兼容 API
            </button>
            <button
              type="button"
              onClick={() => {
                setEmbeddingTestResult(null);
                setSettings({ ...settings, embeddingSource: 'local' });
              }}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                settings.embeddingSource === 'local'
                  ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-xs'
                  : 'text-gray-500'
              }`}
            >
              本机 Ollama
            </button>
          </div>
        </div>

        {/* 快捷厂商预设 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-gray-400 mr-0.5">快捷预设：</span>
          {PROVIDER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-gray-600 hover:border-gray-400 hover:text-gray-900 transition-colors"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
              Embedding 模型名称
            </label>
            <input
              type="text"
              value={settings.embeddingModel}
              onChange={(e) => {
                setEmbeddingTestResult(null);
                setSettings({ ...settings, embeddingModel: e.target.value });
              }}
              placeholder={
                settings.embeddingSource === 'local'
                  ? '例如 nomic-embed-text 或 bge-m3'
                  : '例如 BAAI/bge-m3 或 text-embedding-3-small'
              }
              className="apple-input h-9 text-[12.5px]"
            />
          </div>
          <div>
            <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
              向量维度
            </label>
            <input
              type="number"
              min={64}
              max={8192}
              value={settings.embeddingDimensions}
              onChange={(e) =>
                setSettings({ ...settings, embeddingDimensions: Number(e.target.value) || 1536 })
              }
              className="apple-input h-9 text-[12.5px]"
            />
          </div>
        </div>

        {settings.embeddingSource === 'remote' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                Embedding 接口地址（留空复用上方对话地址）
              </label>
              <input
                type="text"
                value={settings.embeddingApiBase}
                onChange={(e) => {
                  setEmbeddingTestResult(null);
                  setSettings({ ...settings, embeddingApiBase: e.target.value });
                }}
                placeholder="例如 https://api.siliconflow.cn/v1"
                className="apple-input h-9 text-[12.5px]"
              />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                Embedding API 密钥（留空复用上方密钥）
              </label>
              <input
                type="password"
                value={settings.embeddingApiKey}
                onChange={(e) => {
                  setEmbeddingTestResult(null);
                  setSettings({ ...settings, embeddingApiKey: e.target.value });
                }}
                placeholder="sk-..."
                className="apple-input h-9 text-[12.5px]"
              />
            </div>
          </div>
        ) : (
          <div>
            <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
              本机 Ollama 服务地址
            </label>
            <input
              type="text"
              value={settings.ollamaBaseUrl}
              onChange={(e) => {
                setEmbeddingTestResult(null);
                setSettings({ ...settings, ollamaBaseUrl: e.target.value });
              }}
              placeholder="http://127.0.0.1:11434"
              className="apple-input h-9 text-[12.5px]"
            />
          </div>
        )}

        {/* Embedding 连通性测试 */}
        <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
          <button
            type="button"
            disabled={testingEmbedding || !settings.embeddingModel.trim()}
            onClick={() => void handleTestModel('embedding')}
            className="apple-btn-secondary h-8 px-3 text-[11.5px]"
          >
            {testingEmbedding ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            测试向量模型连接
          </button>

          {embeddingTestResult && (
            <div
              className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1 text-[11.5px] ${
                embeddingTestResult.ok
                  ? embeddingTestResult.dimensionMismatch
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-red-200 bg-red-50 text-red-600'
              }`}
            >
              <span>
                {embeddingTestResult.ok
                  ? embeddingTestResult.message
                  : embeddingTestResult.error}
              </span>
              {embeddingTestResult.ok &&
                embeddingTestResult.dimensionMismatch &&
                embeddingTestResult.detectedDimensions && (
                  <button
                    type="button"
                    onClick={() => {
                      setSettings({
                        ...settings,
                        embeddingDimensions: embeddingTestResult.detectedDimensions!,
                      });
                      setEmbeddingTestResult({
                        ...embeddingTestResult,
                        dimensionMismatch: false,
                      });
                    }}
                    className="rounded bg-amber-700 px-1.5 py-0.5 text-[10.5px] font-medium text-white hover:bg-amber-800"
                  >
                    自动采用 {embeddingTestResult.detectedDimensions} 维
                  </button>
                )}
            </div>
          )}
        </div>
      </div>

      {/* Rerank 重排模型（可选） */}
      <div className="border-t border-[var(--border-hairline)] pt-4 space-y-3">
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <div>
            <div className="text-[13px] font-semibold text-gray-900">
              重排模型（Rerank）<span className="ml-1 text-[11px] font-normal text-gray-400">可选</span>
            </div>
            <p className="text-[11.5px] text-gray-400">
              开启后在混合召回阶段做二次精排，显著提升外部 Agent 检索 Top-K 命中精度
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.rerankEnabled}
            onChange={(e) => setSettings({ ...settings, rerankEnabled: e.target.checked })}
            className="h-4 w-4 accent-gray-900 rounded cursor-pointer"
          />
        </label>

        {settings.rerankEnabled && (
          <div className="space-y-2.5 pl-1">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                  Rerank 模型名
                </label>
                <input
                  type="text"
                  value={settings.rerankModel}
                  onChange={(e) => {
                    setRerankTestResult(null);
                    setSettings({ ...settings, rerankModel: e.target.value });
                  }}
                  placeholder="BAAI/bge-reranker-v2-m3"
                  className="apple-input h-9 text-[12.5px]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                  Rerank 接口地址
                </label>
                <input
                  type="text"
                  value={settings.rerankApiBase}
                  onChange={(e) => {
                    setRerankTestResult(null);
                    setSettings({ ...settings, rerankApiBase: e.target.value });
                  }}
                  placeholder="https://api.siliconflow.cn/v1"
                  className="apple-input h-9 text-[12.5px]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-gray-500 mb-1">
                  Rerank API 密钥
                </label>
                <input
                  type="password"
                  value={settings.rerankApiKey}
                  onChange={(e) => {
                    setRerankTestResult(null);
                    setSettings({ ...settings, rerankApiKey: e.target.value });
                  }}
                  placeholder="留空复用大模型密钥"
                  className="apple-input h-9 text-[12.5px]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={testingRerank || !settings.rerankModel.trim()}
                onClick={() => void handleTestModel('rerank')}
                className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
              >
                {testingRerank ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <PlugZap className="w-3.5 h-3.5" />
                )}
                测试重排连接
              </button>
              {rerankTestResult && (
                <span
                  className={`rounded-lg border px-2.5 py-1 text-[11.5px] ${
                    rerankTestResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-red-200 bg-red-50 text-red-600'
                  }`}
                >
                  {rerankTestResult.ok ? rerankTestResult.message : rerankTestResult.error}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 笔记自动同步（轻量设置项） */}
      <div className="border-t border-[var(--border-hairline)] pt-4">
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <div>
            <div className="text-[13px] font-semibold text-gray-900">
              笔记保存后自动同步到知识库
            </div>
            <p className="text-[11.5px] text-gray-400">
              开启后，在「笔记」中新建或编辑内容时会在后台按需增量同步到「我的笔记」知识库
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.notesAutoSync}
            onChange={(e) => setSettings({ ...settings, notesAutoSync: e.target.checked })}
            className="h-4 w-4 accent-gray-900 rounded cursor-pointer"
          />
        </label>
      </div>

      {/* 高级解析（VLM，默认折叠） */}
      <div className="border-t border-[var(--border-hairline)] pt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1.5 text-[12px] font-medium text-gray-500 hover:text-gray-900"
        >
          {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          高级解析选项（视觉 VLM OCR，可选）
        </button>

        {showAdvanced && (
          <div className="mt-3 space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4">
            <div className="text-[11.5px] text-gray-500 leading-relaxed">
              常规 PDF、Word、Excel、PPT、Markdown、TXT 已由内置离线解析引擎（anydoc）直接支持。仅在需要识别图片或纯扫描件文字时启用视觉模型（VLM）。
            </div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[12.5px] font-medium text-gray-800">启用 VLM 视觉模型识别图片 / 扫描件</span>
              <input
                type="checkbox"
                checked={settings.vlmEnabled}
                onChange={(e) => setSettings({ ...settings, vlmEnabled: e.target.checked })}
                className="h-4 w-4 accent-gray-900"
              />
            </label>
            {settings.vlmEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={settings.vlmModel}
                  onChange={(e) => setSettings({ ...settings, vlmModel: e.target.value })}
                  placeholder="VLM 模型名，如 gpt-4o / qwen-vl-max"
                  className="apple-input h-8.5 text-[12px]"
                />
                <input
                  type="text"
                  value={settings.vlmApiBase}
                  onChange={(e) => setSettings({ ...settings, vlmApiBase: e.target.value })}
                  placeholder="接口地址（留空复用）"
                  className="apple-input h-8.5 text-[12px]"
                />
                <input
                  type="password"
                  value={settings.vlmApiKey}
                  onChange={(e) => setSettings({ ...settings, vlmApiKey: e.target.value })}
                  placeholder="API 密钥（留空复用）"
                  className="apple-input h-8.5 text-[12px]"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {savedMsg && (
        <div className="rounded-xl border border-emerald-200/70 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-700">
          {savedMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-[12px] text-red-600">
          {errorMsg}
        </div>
      )}

      <div className="pt-1">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="apple-btn-primary px-4 py-2 text-[12.5px]"
        >
          {saving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : savedMsg ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Save className="w-3.5 h-3.5" />
          )}
          保存知识库引擎与向量配置
        </button>
      </div>
    </section>
  );
}
