import { resolveModelForScene, type AiScene } from '@/lib/models/registry';
import {
  checkDailyBudget,
  estimateTokensFromText,
  recordTokenUsage,
  type TokenLedgerCategory,
} from '@/lib/brain/ledger';

export type LlmSettings = {
  apiBase: string;
  apiKey: string;
  model: string;
  isLocal: boolean;
  providerName: string;
};

export async function loadLlmSettings(scene: AiScene = 'chat_main'): Promise<LlmSettings> {
  const resolved = await resolveModelForScene(scene);
  if (!resolved) {
    throw new Error('请先在「设置 → 模型池与引擎」中配置至少一个模型供应商或本地 Ollama');
  }
  return {
    apiBase: resolved.apiBase,
    apiKey: resolved.apiKey,
    model: resolved.model,
    isLocal: resolved.isLocal,
    providerName: resolved.providerName,
  };
}

export async function isSceneUsingLocalModel(scene: AiScene = 'brain_distill'): Promise<boolean> {
  const resolved = await resolveModelForScene(scene);
  return Boolean(resolved?.isLocal);
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

export async function callLlmJson<T>({
  systemPrompt,
  userPrompt,
  images,
  temperature = 0.3,
  timeoutMs,
  modelOverride,
  scene = 'chat_main',
  ledgerCategory = 'chat',
  isManual = true,
}: {
  systemPrompt: string;
  userPrompt: string;
  images?: string[];
  temperature?: number;
  timeoutMs?: number;
  modelOverride?: string;
  scene?: AiScene;
  ledgerCategory?: TokenLedgerCategory;
  isManual?: boolean;
}): Promise<T> {
  const { apiBase, apiKey, model: defaultModel, isLocal } = await loadLlmSettings(scene);
  const model = (modelOverride || '').trim() || defaultModel;

  // 后台自动任务受每日云端 Token 预算软上限保护（手动点击或本机 Ollama 不受阻断）
  const budget = await checkDailyBudget('llm', { isLocalModel: isLocal, isManual });
  if (!budget.allowed) {
    throw new Error(budget.reason || '已达今日后台 Token 预算软上限');
  }

  const validImages = Array.isArray(images)
    ? images.filter((url) => typeof url === 'string' && url.startsWith('data:image/'))
    : [];
  const hasImages = validImages.length > 0;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMs ?? (hasImages ? 60000 : isLocal ? 90000 : 45000)
  );

  const userContent = hasImages
    ? [
        { type: 'text', text: userPrompt },
        ...validImages.map((url) => ({
          type: 'image_url',
          image_url: { url },
        })),
      ]
    : userPrompt;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const response = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      if (hasImages && (response.status === 400 || response.status === 422)) {
        throw new Error(
          `大模型接口错误 (${response.status})：当前模型「${model}」可能不支持图片识别，请在设置页切换为支持视觉的多模态模型。${errText ? ` 详情：${errText.slice(0, 120)}` : ''}`
        );
      }
      throw new Error(`大模型接口错误 (${response.status}): ${errText.slice(0, 160)}`);
    }

    const data = await response.json();
    const content = extractMessageText(data?.choices?.[0]?.message?.content);
    if (!content.trim()) {
      throw new Error('大模型返回内容为空');
    }

    const promptTokens =
      Number(data?.usage?.prompt_tokens) ||
      estimateTokensFromText(`${systemPrompt}\n${userPrompt}`);
    const completionTokens =
      Number(data?.usage?.completion_tokens) || estimateTokensFromText(content);

    void recordTokenUsage({
      category: ledgerCategory,
      modelName: model,
      isLocalModel: isLocal,
      promptTokens,
      completionTokens,
    });

    const jsonStr = extractJsonText(content);
    try {
      return JSON.parse(jsonStr) as T;
    } catch {
      throw new Error('大模型返回格式非有效 JSON，请稍后重试');
    }
  } finally {
    clearTimeout(timeout);
  }
}
