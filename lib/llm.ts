import { resolveModelForScene, type AiScene } from '@/lib/models/registry';

export type LlmSettings = {
  apiBase: string;
  apiKey: string;
  model: string;
  isLocal: boolean;
  providerName: string;
};

export type LlmErrorCode =
  | 'UNCONFIGURED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'UNSUPPORTED_VISION'
  | 'AUTH'
  | 'NOT_FOUND'
  | 'RATE_LIMIT'
  | 'UPSTREAM'
  | 'EMPTY_RESPONSE'
  | 'INVALID_JSON';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly upstreamStatus?: number;

  constructor(code: LlmErrorCode, message: string, upstreamStatus?: number) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export async function loadLlmSettings(scene: AiScene = 'chat_main'): Promise<LlmSettings> {
  const resolved = await resolveModelForScene(scene);
  if (!resolved) {
    throw new LlmError(
      'UNCONFIGURED',
      '请先在「设置 → AI 模型」中配置 AI 服务商或本地 Ollama'
    );
  }
  return {
    apiBase: resolved.apiBase,
    apiKey: resolved.apiKey,
    model: resolved.model,
    isLocal: resolved.isLocal,
    providerName: resolved.providerName,
  };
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
}: {
  systemPrompt: string;
  userPrompt: string;
  images?: string[];
  temperature?: number;
  timeoutMs?: number;
  modelOverride?: string;
  scene?: AiScene;
}): Promise<T> {
  const { apiBase, apiKey, model: defaultModel, isLocal } = await loadLlmSettings(scene);
  const model = (modelOverride || '').trim() || defaultModel;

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
    let response: Response;
    try {
      response = await fetch(`${apiBase}/chat/completions`, {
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
    } catch (err) {
      console.error('[LLM] Network request failed:', { apiBase, model, err });
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LlmError('TIMEOUT', 'AI 服务响应超时，请稍后重试');
      }
      throw new LlmError('NETWORK', '无法连接到 AI 服务，请检查网络或接口地址');
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error('[LLM] API returned error:', {
        status: response.status,
        model,
        apiBase,
        body: errText.slice(0, 500),
      });
      if (hasImages && (response.status === 400 || response.status === 422)) {
        throw new LlmError(
          'UNSUPPORTED_VISION',
          `当前模型「${model}」暂不支持图片识别，请在「设置 → AI 模型」中切换或配置视觉模型`,
          response.status
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new LlmError(
          'AUTH',
          'AI 服务认证失败，请检查 API 密钥是否正确或已过期',
          response.status
        );
      }
      if (response.status === 404) {
        throw new LlmError(
          'NOT_FOUND',
          `未找到模型「${model}」或接口地址有误，请检查「设置 → AI 模型」配置`,
          response.status
        );
      }
      if (response.status === 429) {
        throw new LlmError(
          'RATE_LIMIT',
          'AI 服务请求过于频繁或额度不足，请稍后重试',
          response.status
        );
      }
      if (response.status >= 500) {
        throw new LlmError('UPSTREAM', 'AI 服务暂时不可用，请稍后重试', response.status);
      }
      throw new LlmError(
        'UPSTREAM',
        `AI 服务请求失败（状态码 ${response.status}），请检查模型配置后重试`,
        response.status
      );
    }

    let data: {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    try {
      data = await response.json();
    } catch (err) {
      console.error('[LLM] Failed to decode response body:', { apiBase, model, err });
      throw new LlmError('INVALID_JSON', 'AI 服务返回了无法识别的响应，请检查接口地址');
    }

    const content = extractMessageText(data?.choices?.[0]?.message?.content);
    if (!content.trim()) {
      throw new LlmError('EMPTY_RESPONSE', 'AI 未返回有效内容，请稍后重试');
    }

    const jsonStr = extractJsonText(content);
    try {
      return JSON.parse(jsonStr) as T;
    } catch (err) {
      console.error('[LLM] Failed to parse structured output:', { model, err });
      throw new LlmError('INVALID_JSON', 'AI 返回内容格式异常，请稍后重试');
    }
  } finally {
    clearTimeout(timeout);
  }
}
