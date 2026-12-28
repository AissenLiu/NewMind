import {
  beginEngineRequest,
  endEngineRequest,
  ensureEngineRunning,
  invalidateEngineHealthCache,
  loadOrCreateEngineSecrets,
} from '@/lib/weknora/runtime';
import type {
  WeKnoraChunk,
  WeKnoraKnowledge,
  WeKnoraKnowledgeBase,
  WeKnoraModel,
  WeKnoraSearchResult,
  WeKnoraTag,
  WeKnoraWikiGraphData,
  WeKnoraWikiPage,
  WeKnoraWikiPageRevision,
  WeKnoraWikiStats,
} from '@/lib/weknora/types';

type AuthCache = {
  baseUrl: string;
  accessToken: string;
  refreshToken: string;
  obtainedAt: number;
};

const globalForAuth = globalThis as unknown as {
  __newmindWeKnoraAuth?: AuthCache;
  __newmindWeKnoraAuthPromise?: Promise<string> | null;
};

export class WeKnoraApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'WeKnoraApiError';
    this.status = status;
    this.code = code;
  }
}

async function readErrorMessage(res: Response): Promise<{ message: string; code?: string }> {
  const raw = await res.text().catch(() => '');
  if (!raw) {
    console.error(`[weknora] empty error response (${res.status})`);
    return { message: '知识库服务暂时不可用，请稍后重试' };
  }
  try {
    const parsed = JSON.parse(raw) as {
      message?: string;
      error?: string | { message?: string; code?: string };
      code?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error) {
      return { message: parsed.error, code: parsed.code };
    }
    if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
      return { message: parsed.error.message, code: parsed.error.code || parsed.code };
    }
    if (parsed.message) {
      return { message: parsed.message, code: parsed.code };
    }
  } catch {}
  console.error(`[weknora] non-JSON error (${res.status}):`, raw.slice(0, 300));
  return { message: '知识库服务暂时不可用，请稍后重试' };
}

async function authenticateEmbedded(baseUrl: string, forceRefresh = false): Promise<string> {
  const cached = globalForAuth.__newmindWeKnoraAuth;
  if (
    !forceRefresh &&
    cached &&
    cached.baseUrl === baseUrl &&
    cached.accessToken &&
    Date.now() - cached.obtainedAt < 10 * 60 * 1000
  ) {
    return cached.accessToken;
  }

  if (globalForAuth.__newmindWeKnoraAuthPromise) {
    return globalForAuth.__newmindWeKnoraAuthPromise;
  }

  const task = (async (): Promise<string> => {
    const secrets = loadOrCreateEngineSecrets();

    // 1. 尝试用已有的 refreshToken 续期
    const latestCached = globalForAuth.__newmindWeKnoraAuth;
    if (latestCached && latestCached.baseUrl === baseUrl && latestCached.refreshToken) {
      try {
        const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: latestCached.refreshToken }),
        });
        if (refreshRes.ok) {
          const data = (await refreshRes.json()) as {
            token?: string;
            refresh_token?: string;
            data?: { token?: string; refresh_token?: string };
          };
          const token = data.token || data.data?.token;
          const refreshToken =
            data.refresh_token || data.data?.refresh_token || latestCached.refreshToken;
          if (token) {
            globalForAuth.__newmindWeKnoraAuth = {
              baseUrl,
              accessToken: token,
              refreshToken,
              obtainedAt: Date.now(),
            };
            return token;
          }
        }
      } catch {}
    }

    // 2. 登录本地内置管理员账号
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: secrets.adminEmail,
        password: secrets.adminPassword,
      }),
    });

    if (loginRes.ok) {
      const data = (await loginRes.json()) as {
        token?: string;
        refresh_token?: string;
        data?: { token?: string; refresh_token?: string };
      };
      const token = data.token || data.data?.token;
      const refreshToken = data.refresh_token || data.data?.refresh_token || '';
      if (token) {
        globalForAuth.__newmindWeKnoraAuth = {
          baseUrl,
          accessToken: token,
          refreshToken,
          obtainedAt: Date.now(),
        };
        return token;
      }
    }

    // 3. 首次启动：自动注册本地管理员账号并登录
    const registerRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: secrets.adminUsername,
        email: secrets.adminEmail,
        password: secrets.adminPassword,
      }),
    });

    let token: string | undefined;
    let refreshToken = '';

    if (registerRes.ok) {
      const regData = (await registerRes.json()) as {
        token?: string;
        refresh_token?: string;
        data?: { token?: string; refresh_token?: string };
      };
      token = regData.token || regData.data?.token;
      refreshToken = regData.refresh_token || regData.data?.refresh_token || '';
    } else if (registerRes.status !== 409) {
      // 非 409 冲突才直接失败；409 代表账号已由并发请求注册完成，直接走下方重登
      const err = await readErrorMessage(registerRes);
      console.error('[weknora] embedded register failed:', registerRes.status, err.message);
      throw new WeKnoraApiError('本地知识库初始化失败，请重启应用后重试', registerRes.status, err.code);
    }

    if (!token) {
      const retryLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: secrets.adminEmail,
          password: secrets.adminPassword,
        }),
      });
      if (!retryLogin.ok) {
        const err = await readErrorMessage(retryLogin);
        console.error('[weknora] embedded login failed:', retryLogin.status, err.message);
        throw new WeKnoraApiError('本地知识库初始化失败，请重启应用后重试', retryLogin.status, err.code);
      }
      const retryData = (await retryLogin.json()) as {
        token?: string;
        refresh_token?: string;
        data?: { token?: string; refresh_token?: string };
      };
      token = retryData.token || retryData.data?.token;
      refreshToken = retryData.refresh_token || retryData.data?.refresh_token || '';
    }

    if (!token) {
      console.error('[weknora] embedded auth succeeded without access token');
      throw new WeKnoraApiError('本地知识库初始化失败，请重启应用后重试', 500);
    }

    globalForAuth.__newmindWeKnoraAuth = {
      baseUrl,
      accessToken: token,
      refreshToken,
      obtainedAt: Date.now(),
    };
    return token;
  })().finally(() => {
    globalForAuth.__newmindWeKnoraAuthPromise = null;
  });

  globalForAuth.__newmindWeKnoraAuthPromise = task;
  return task;
}

async function buildAuthHeaders(
  runtime: { mode: 'embedded' | 'external'; baseUrl: string; apiKey: string },
  forceRefresh = false
): Promise<Record<string, string>> {
  if (runtime.mode === 'external') {
    if (!runtime.apiKey) return {};
    if (runtime.apiKey.startsWith('Bearer ')) {
      return { Authorization: runtime.apiKey };
    }
    return { 'X-API-Key': runtime.apiKey };
  }

  const token = await authenticateEmbedded(runtime.baseUrl, forceRefresh);
  return { Authorization: `Bearer ${token}` };
}

async function requestJson<T>(
  method: string,
  endpointPath: string,
  options?: {
    body?: unknown;
    formData?: FormData;
    query?: Record<string, string | number | boolean | undefined | null>;
    timeoutMs?: number;
  }
): Promise<T> {
  beginEngineRequest();
  try {
    const runtime = await ensureEngineRunning();
    const url = new URL(`${runtime.baseUrl}${endpointPath}`);
    if (options?.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== null && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const execute = async (forceRefresh: boolean) => {
      const authHeaders = await buildAuthHeaders(runtime, forceRefresh);
      const headers: Record<string, string> = { ...authHeaders };
      let bodyPayload: BodyInit | undefined;

      if (options?.formData) {
        bodyPayload = options.formData;
      } else if (options?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        bodyPayload = JSON.stringify(options.body);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 60000);
      try {
        return await fetch(url.toString(), {
          method,
          headers,
          body: bodyPayload,
          signal: controller.signal,
          cache: 'no-store',
        });
      } catch (err) {
        invalidateEngineHealthCache();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    let res = await execute(false);
    if (res.status === 401 && runtime.mode === 'embedded') {
      res = await execute(true);
    }

    if (!res.ok) {
      const err = await readErrorMessage(res);
      throw new WeKnoraApiError(err.message, res.status, err.code);
    }

    if (res.status === 204) {
      return {} as T;
    }

    const text = await res.text();
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  } finally {
    endEngineRequest();
  }
}

// ── Models ────────────────────────────────────────────────────────────────

export async function wkListModels(): Promise<WeKnoraModel[]> {
  const res = await requestJson<{ data?: WeKnoraModel[] }>('GET', '/api/v1/models');
  return Array.isArray(res.data) ? res.data : [];
}

export async function wkCreateModel(payload: {
  name: string;
  display_name?: string;
  type: WeKnoraModel['type'];
  source: string;
  description?: string;
  parameters: Record<string, unknown>;
  is_default?: boolean;
}): Promise<WeKnoraModel> {
  const res = await requestJson<{ data: WeKnoraModel }>('POST', '/api/v1/models', { body: payload });
  return res.data;
}

export async function wkUpdateModel(
  modelId: string,
  payload: {
    name?: string;
    display_name?: string;
    description?: string;
    parameters?: Record<string, unknown>;
    is_default?: boolean;
  }
): Promise<WeKnoraModel> {
  const res = await requestJson<{ data: WeKnoraModel }>('PUT', `/api/v1/models/${modelId}`, {
    body: payload,
  });
  return res.data;
}

export async function wkUpdateModelCredentials(
  modelId: string,
  credentials: { api_key?: string; app_secret?: string }
): Promise<void> {
  await requestJson('PUT', `/api/v1/models/${encodeURIComponent(modelId)}/credentials`, {
    body: credentials,
  });
}

export async function wkClearModelCredential(
  modelId: string,
  field: 'api_key' | 'app_secret'
): Promise<void> {
  await requestJson(
    'DELETE',
    `/api/v1/models/${encodeURIComponent(modelId)}/credentials/${encodeURIComponent(field)}`
  );
}

// ── Knowledge Bases ───────────────────────────────────────────────────────

export async function wkListKnowledgeBases(): Promise<WeKnoraKnowledgeBase[]> {
  const res = await requestJson<{ data?: WeKnoraKnowledgeBase[] }>('GET', '/api/v1/knowledge-bases');
  return Array.isArray(res.data) ? res.data : [];
}

export async function wkGetKnowledgeBase(kbId: string): Promise<WeKnoraKnowledgeBase> {
  const res = await requestJson<{ data: WeKnoraKnowledgeBase }>(
    'GET',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}`
  );
  return res.data;
}

export type WeKnoraParserRule = {
  file_types: string[];
  engine: string;
};

export async function wkCreateKnowledgeBase(payload: {
  name: string;
  description?: string;
  type?: string;
  embedding_model_id?: string;
  summary_model_id?: string;
  chunking_config?: {
    chunk_size?: number;
    chunk_overlap?: number;
    separators?: string[];
    parser_engine_rules?: WeKnoraParserRule[];
  };
}): Promise<WeKnoraKnowledgeBase> {
  const res = await requestJson<{ data: WeKnoraKnowledgeBase }>('POST', '/api/v1/knowledge-bases', {
    body: {
      type: 'document',
      chunking_config: {
        chunk_size: 512,
        chunk_overlap: 100,
        separators: ['\n\n', '\n', '。', '！', '？', '.', '!', '?', ' '],
      },
      ...payload,
    },
  });
  return res.data;
}

export async function wkPatchKnowledgeBase(
  kbId: string,
  payload: {
    name?: string;
    description?: string;
    embedding_model_id?: string;
    summary_model_id?: string;
    parser_file_types?: string[];
    parser_engine?: string;
    indexing_strategy?: {
      vector_enabled?: boolean;
      keyword_enabled?: boolean;
      wiki_enabled?: boolean;
      graph_enabled?: boolean;
    };
    wiki_config?: {
      auto_generate?: boolean;
      synthesis_model_id?: string;
      extraction_granularity?: string;
    };
    chunking_config?: {
      chunk_size?: number;
      chunk_overlap?: number;
    };
  }
): Promise<WeKnoraKnowledgeBase> {
  const res = await requestJson<{ data: WeKnoraKnowledgeBase }>(
    'PATCH',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}`,
    { body: payload }
  );
  return res.data;
}

export async function wkRebuildKnowledgeBaseIndex(kbId: string): Promise<void> {
  await requestJson('POST', `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/rebuild-index`, {
    body: {},
  });
}

export async function wkDeleteKnowledgeBase(kbId: string): Promise<void> {
  await requestJson('DELETE', `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}`);
}

// ── Knowledge (Documents) ─────────────────────────────────────────────────

export async function wkListKnowledge(
  kbId: string,
  params?: { page?: number; pageSize?: number; keyword?: string; tagId?: string }
): Promise<{ data: WeKnoraKnowledge[]; total: number; page: number; pageSize: number }> {
  const res = await requestJson<{
    data?: WeKnoraKnowledge[];
    total?: number;
    page?: number;
    page_size?: number;
  }>('GET', `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge`, {
    query: {
      page: params?.page ?? 1,
      page_size: params?.pageSize ?? 50,
      keyword: params?.keyword,
      tag_id: params?.tagId,
    },
  });

  return {
    data: Array.isArray(res.data) ? res.data : [],
    total: Number(res.total ?? 0),
    page: Number(res.page ?? params?.page ?? 1),
    pageSize: Number(res.page_size ?? params?.pageSize ?? 50),
  };
}

export async function wkGetKnowledge(knowledgeId: string): Promise<WeKnoraKnowledge> {
  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'GET',
    `/api/v1/knowledge/${encodeURIComponent(knowledgeId)}`
  );
  return res.data;
}

export async function wkUploadKnowledgeFile(
  kbId: string,
  params: {
    fileName: string;
    buffer: Buffer;
    mimeType?: string;
    tagId?: string;
    channel?: string;
    metadata?: Record<string, string>;
    parserEngineRules?: WeKnoraParserRule[];
  }
): Promise<WeKnoraKnowledge> {
  const formData = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], {
    type: params.mimeType || 'application/octet-stream',
  });
  formData.append('file', blob, params.fileName);
  formData.append('fileName', params.fileName);
  if (params.tagId) formData.append('tag_id', params.tagId);
  if (params.channel) formData.append('channel', params.channel);
  if (params.metadata) formData.append('metadata', JSON.stringify(params.metadata));
  if (params.parserEngineRules && params.parserEngineRules.length > 0) {
    formData.append(
      'process_config',
      JSON.stringify({ parser_engine_rules: params.parserEngineRules })
    );
  }

  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'POST',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/file`,
    { formData, timeoutMs: 120000 }
  );
  return res.data;
}

export async function wkCreateKnowledgeFromUrl(
  kbId: string,
  params: { url: string; title?: string; tagId?: string; channel?: string }
): Promise<WeKnoraKnowledge> {
  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'POST',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/url`,
    {
      body: {
        url: params.url,
        title: params.title || undefined,
        tag_id: params.tagId || undefined,
        channel: params.channel || 'web',
      },
      timeoutMs: 90000,
    }
  );
  return res.data;
}

export async function wkCreateManualKnowledge(
  kbId: string,
  params: {
    title: string;
    content: string;
    tagId?: string;
    channel?: string;
    status?: 'publish' | 'draft';
  }
): Promise<WeKnoraKnowledge> {
  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'POST',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/manual`,
    {
      body: {
        title: params.title,
        content: params.content,
        status: params.status ?? 'publish',
        tag_ids: params.tagId ? [params.tagId] : undefined,
        channel: params.channel || 'web',
      },
      timeoutMs: 90000,
    }
  );
  return res.data;
}

export async function wkUpdateManualKnowledge(
  knowledgeId: string,
  params: { title?: string; content?: string }
): Promise<WeKnoraKnowledge> {
  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'PUT',
    `/api/v1/knowledge/manual/${encodeURIComponent(knowledgeId)}`,
    { body: { ...params, status: 'publish' }, timeoutMs: 90000 }
  );
  return res.data;
}

/**
 * 从 WeKnora 获取源文件二进制内容用于内联预览（不落盘、不强制下载）。
 */
export async function wkFetchKnowledgePreview(knowledgeId: string): Promise<{
  buffer: ArrayBuffer;
  contentType: string;
}> {
  beginEngineRequest();
  try {
    const runtime = await ensureEngineRunning();
    const url = `${runtime.baseUrl}/api/v1/knowledge/${encodeURIComponent(knowledgeId)}/preview`;

    const execute = async (forceRefresh: boolean) => {
      const authHeaders = await buildAuthHeaders(runtime, forceRefresh);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60_000);
      try {
        return await fetch(url, {
          method: 'GET',
          headers: authHeaders,
          signal: controller.signal,
          cache: 'no-store',
        });
      } catch (err) {
        invalidateEngineHealthCache();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    let res = await execute(false);
    if (res.status === 401 && runtime.mode === 'embedded') {
      res = await execute(true);
    }

    if (!res.ok) {
      const err = await readErrorMessage(res);
      throw new WeKnoraApiError(err.message, res.status, err.code);
    }

    const buffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    return { buffer, contentType };
  } finally {
    endEngineRequest();
  }
}

export async function wkDeleteKnowledge(knowledgeId: string): Promise<void> {
  await requestJson('DELETE', `/api/v1/knowledge/${encodeURIComponent(knowledgeId)}`);
}

export async function wkReparseKnowledge(
  knowledgeId: string,
  parserEngineRules?: WeKnoraParserRule[]
): Promise<WeKnoraKnowledge> {
  const body =
    parserEngineRules && parserEngineRules.length > 0
      ? { process_config: { parser_engine_rules: parserEngineRules } }
      : undefined;
  const res = await requestJson<{ data: WeKnoraKnowledge }>(
    'POST',
    `/api/v1/knowledge/${encodeURIComponent(knowledgeId)}/reparse`,
    body ? { body } : undefined
  );
  return res.data;
}

export async function wkUpdateKnowledgeTagsBatch(
  updates: Record<string, string | null>
): Promise<void> {
  await requestJson('PUT', '/api/v1/knowledge/tags', {
    body: { updates },
  });
}

export async function wkMoveKnowledge(params: {
  knowledgeIds: string[];
  sourceKbId: string;
  targetKbId: string;
  mode: 'reuse_vectors' | 'reparse';
}): Promise<{
  task_id: string;
  source_kb_id: string;
  target_kb_id: string;
  knowledge_count: number;
  message?: string;
}> {
  const res = await requestJson<{
    data: {
      task_id: string;
      source_kb_id: string;
      target_kb_id: string;
      knowledge_count: number;
      message?: string;
    };
  }>('POST', '/api/v1/knowledge/move', {
    body: {
      knowledge_ids: params.knowledgeIds,
      source_kb_id: params.sourceKbId,
      target_kb_id: params.targetKbId,
      mode: params.mode,
    },
  });
  return res.data;
}

export async function wkGetKnowledgeMoveProgress(taskId: string): Promise<{
  task_id: string;
  status: string;
  total: number;
  progress: number;
  message?: string;
  error?: string;
}> {
  const res = await requestJson<{
    data?: {
      task_id: string;
      status: string;
      total: number;
      progress: number;
      message?: string;
      error?: string;
    };
  }>('GET', `/api/v1/knowledge/move/progress/${encodeURIComponent(taskId)}`);
  return (
    res.data || {
      task_id: taskId,
      status: 'unknown',
      total: 0,
      progress: 0,
    }
  );
}

// ── Tags ──────────────────────────────────────────────────────────────────

export async function wkListTags(kbId: string): Promise<WeKnoraTag[]> {
  const res = await requestJson<{
    data?: { data?: WeKnoraTag[] } | WeKnoraTag[];
  }>('GET', `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/tags`, {
    query: { page: 1, page_size: 200 },
  });
  if (Array.isArray(res.data)) return res.data;
  if (res.data && Array.isArray(res.data.data)) return res.data.data;
  return [];
}

export async function wkCreateTag(
  kbId: string,
  params: { name: string; color?: string }
): Promise<WeKnoraTag> {
  const res = await requestJson<{ data: WeKnoraTag }>(
    'POST',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/tags`,
    { body: params }
  );
  return res.data;
}

export async function wkDeleteTag(kbId: string, tagId: string): Promise<void> {
  await requestJson(
    'DELETE',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/tags/${encodeURIComponent(tagId)}`,
    { query: { force: true } }
  );
}

// ── Chunks ────────────────────────────────────────────────────────────────

export async function wkListChunks(
  knowledgeId: string,
  page = 1,
  pageSize = 30
): Promise<{ data: WeKnoraChunk[]; total: number; page: number; pageSize: number }> {
  const res = await requestJson<{
    data?: WeKnoraChunk[];
    total?: number;
    page?: number;
    page_size?: number;
  }>('GET', `/api/v1/chunks/${encodeURIComponent(knowledgeId)}`, {
    query: { page, page_size: pageSize },
  });

  return {
    data: Array.isArray(res.data) ? res.data : [],
    total: Number(res.total ?? 0),
    page: Number(res.page ?? page),
    pageSize: Number(res.page_size ?? pageSize),
  };
}

export async function wkUpdateChunk(
  knowledgeId: string,
  chunkId: string,
  payload: { content: string; is_enabled?: boolean }
): Promise<WeKnoraChunk> {
  const res = await requestJson<{ data: WeKnoraChunk }>(
    'PUT',
    `/api/v1/chunks/${encodeURIComponent(knowledgeId)}/${encodeURIComponent(chunkId)}`,
    { body: payload }
  );
  return res.data;
}

// ── Hybrid Search ─────────────────────────────────────────────────────────

export async function wkHybridSearch(
  kbId: string,
  params: {
    queryText: string;
    matchCount?: number;
    vectorThreshold?: number;
    keywordThreshold?: number;
    disableVectorMatch?: boolean;
    disableKeywordsMatch?: boolean;
    knowledgeBaseIds?: string[];
    knowledgeIds?: string[];
    tagIds?: string[];
    rerankModelId?: string;
    rerankThreshold?: number;
  }
): Promise<WeKnoraSearchResult[]> {
  const body: Record<string, unknown> = {
    query_text: params.queryText,
    match_count: params.matchCount ?? 8,
    vector_threshold: params.vectorThreshold ?? 0.2,
    keyword_threshold: params.keywordThreshold ?? 0.2,
    disable_vector_match: Boolean(params.disableVectorMatch),
    disable_keywords_match: Boolean(params.disableKeywordsMatch),
  };

  if (params.knowledgeBaseIds && params.knowledgeBaseIds.length > 0) {
    body.knowledge_base_ids = params.knowledgeBaseIds;
  }
  if (params.knowledgeIds && params.knowledgeIds.length > 0) {
    body.knowledge_ids = params.knowledgeIds;
  }
  if (params.tagIds && params.tagIds.length > 0) {
    body.tag_ids = params.tagIds;
  }
  if (params.rerankModelId) {
    body.rerank = {
      enabled: true,
      model_id: params.rerankModelId,
      threshold: params.rerankThreshold ?? 0.2,
    };
  }

  const res = await requestJson<{ data?: WeKnoraSearchResult[] }>(
    'POST',
    `/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/hybrid-search`,
    { body }
  );
  return Array.isArray(res.data) ? res.data : [];
}

// ── Wiki & Knowledge Graph ────────────────────────────────────────────────

function encodeWikiSlugPath(slug: string): string {
  return slug
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export async function wkGetWikiStats(kbId: string): Promise<WeKnoraWikiStats> {
  const res = await requestJson<{ data?: WeKnoraWikiStats } & Partial<WeKnoraWikiStats>>(
    'GET',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/stats`
  );
  const raw = res.data ?? res;
  return {
    total_pages: Number(raw.total_pages ?? 0),
    pages_by_type: raw.pages_by_type ?? {},
    total_links: Number(raw.total_links ?? 0),
    orphan_count: Number(raw.orphan_count ?? 0),
    recent_updates: Array.isArray(raw.recent_updates) ? raw.recent_updates : [],
    pending_tasks: Number(raw.pending_tasks ?? 0),
    pending_issues: Number(raw.pending_issues ?? 0),
    is_active: Boolean(raw.is_active),
  };
}

export async function wkListWikiPages(
  kbId: string,
  params?: {
    page?: number;
    pageSize?: number;
    pageType?: string;
    query?: string;
    sortBy?: string;
    sortOrder?: string;
  }
): Promise<{ pages: WeKnoraWikiPage[]; total: number; page: number; pageSize: number }> {
  const res = await requestJson<{
    data?: { pages?: WeKnoraWikiPage[]; total?: number; page?: number; page_size?: number };
    pages?: WeKnoraWikiPage[];
    total?: number;
    page?: number;
    page_size?: number;
  }>('GET', `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/pages`, {
    query: {
      page: params?.page ?? 1,
      page_size: params?.pageSize ?? 100,
      page_type: params?.pageType,
      query: params?.query,
      sort_by: params?.sortBy,
      sort_order: params?.sortOrder,
    },
  });

  const payload = res.data ?? res;
  return {
    pages: Array.isArray(payload.pages) ? payload.pages : [],
    total: Number(payload.total ?? 0),
    page: Number(payload.page ?? params?.page ?? 1),
    pageSize: Number(payload.page_size ?? params?.pageSize ?? 100),
  };
}

export async function wkGetWikiPage(kbId: string, slug: string): Promise<WeKnoraWikiPage> {
  const res = await requestJson<{ data?: WeKnoraWikiPage } & Partial<WeKnoraWikiPage>>(
    'GET',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/pages/${encodeWikiSlugPath(slug)}`
  );
  return (res.data ?? res) as WeKnoraWikiPage;
}

export async function wkCreateWikiPage(
  kbId: string,
  payload: {
    slug: string;
    title: string;
    page_type?: string;
    content: string;
    summary?: string;
    aliases?: string[];
  }
): Promise<WeKnoraWikiPage> {
  const res = await requestJson<{ data?: WeKnoraWikiPage } & Partial<WeKnoraWikiPage>>(
    'POST',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/pages`,
    {
      body: {
        page_type: 'concept',
        status: 'published',
        ...payload,
      },
    }
  );
  return (res.data ?? res) as WeKnoraWikiPage;
}

export async function wkUpdateWikiPage(
  kbId: string,
  slug: string,
  payload: {
    title?: string;
    content?: string;
    summary?: string;
    aliases?: string[];
  }
): Promise<WeKnoraWikiPage> {
  const res = await requestJson<{ data?: WeKnoraWikiPage } & Partial<WeKnoraWikiPage>>(
    'PUT',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/pages/${encodeWikiSlugPath(slug)}`,
    { body: payload }
  );
  return (res.data ?? res) as WeKnoraWikiPage;
}

export async function wkDeleteWikiPage(kbId: string, slug: string): Promise<void> {
  await requestJson(
    'DELETE',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/pages/${encodeWikiSlugPath(slug)}`
  );
}

export async function wkListWikiRevisions(
  kbId: string,
  slug: string,
  limit = 30
): Promise<{
  revisions: WeKnoraWikiPageRevision[];
  total: number;
  currentVersion: number;
}> {
  const res = await requestJson<{
    data?: {
      revisions?: WeKnoraWikiPageRevision[];
      total?: number;
      current_version?: number;
    };
    revisions?: WeKnoraWikiPageRevision[];
    total?: number;
    current_version?: number;
  }>('GET', `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/revisions/${encodeWikiSlugPath(slug)}`, {
    query: { limit },
  });
  const payload = res.data ?? res;
  return {
    revisions: Array.isArray(payload.revisions) ? payload.revisions : [],
    total: Number(payload.total ?? 0),
    currentVersion: Number(payload.current_version ?? 1),
  };
}

export async function wkGetWikiRevision(
  kbId: string,
  slug: string,
  version: number
): Promise<WeKnoraWikiPageRevision> {
  const res = await requestJson<{ data?: WeKnoraWikiPageRevision } & Partial<WeKnoraWikiPageRevision>>(
    'GET',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/revisions/${encodeWikiSlugPath(slug)}`,
    { query: { version } }
  );
  return (res.data ?? res) as WeKnoraWikiPageRevision;
}

export async function wkRevertWikiPage(
  kbId: string,
  slug: string,
  version: number
): Promise<WeKnoraWikiPage> {
  const res = await requestJson<{ data?: WeKnoraWikiPage } & Partial<WeKnoraWikiPage>>(
    'POST',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/revert`,
    { body: { slug, version } }
  );
  return (res.data ?? res) as WeKnoraWikiPage;
}

export async function wkGetWikiGraph(
  kbId: string,
  params?: {
    mode?: 'overview' | 'ego';
    center?: string;
    depth?: number;
    types?: string[];
    limit?: number;
  }
): Promise<WeKnoraWikiGraphData> {
  const res = await requestJson<{ data?: WeKnoraWikiGraphData } & Partial<WeKnoraWikiGraphData>>(
    'GET',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/graph`,
    {
      query: {
        mode: params?.mode ?? 'overview',
        center: params?.center,
        depth: params?.depth,
        types: params?.types && params.types.length > 0 ? params.types.join(',') : undefined,
        limit: params?.limit ?? 300,
      },
    }
  );
  const raw = (res.data ?? res) as Partial<WeKnoraWikiGraphData>;
  return {
    nodes: Array.isArray(raw.nodes) ? raw.nodes : [],
    edges: Array.isArray(raw.edges) ? raw.edges : [],
    meta: {
      mode: raw.meta?.mode ?? params?.mode ?? 'overview',
      total: Number(raw.meta?.total ?? (raw.nodes?.length ?? 0)),
      returned: Number(raw.meta?.returned ?? (raw.nodes?.length ?? 0)),
      truncated: Boolean(raw.meta?.truncated),
      center: raw.meta?.center,
      depth: raw.meta?.depth,
    },
  };
}

export async function wkSearchWikiPages(
  kbId: string,
  q: string,
  limit = 20
): Promise<WeKnoraWikiPage[]> {
  const res = await requestJson<{
    data?: WeKnoraWikiPage[] | { pages?: WeKnoraWikiPage[]; results?: WeKnoraWikiPage[] };
    pages?: WeKnoraWikiPage[];
    results?: WeKnoraWikiPage[];
  }>('GET', `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/search`, {
    query: { q, limit },
  });
  if (Array.isArray(res.data)) return res.data;
  if (res.data && Array.isArray(res.data.pages)) return res.data.pages;
  if (res.data && Array.isArray(res.data.results)) return res.data.results;
  if (Array.isArray(res.pages)) return res.pages;
  if (Array.isArray(res.results)) return res.results;
  return [];
}

export async function wkRebuildWikiLinks(kbId: string): Promise<void> {
  await requestJson(
    'POST',
    `/api/v1/knowledgebase/${encodeURIComponent(kbId)}/wiki/rebuild-links`,
    { body: {} }
  );
}
