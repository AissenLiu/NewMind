export type KbEngineMode = 'embedded' | 'external';
export type KbModelSource = 'remote' | 'local';
export type KbMcpAccess = 'private' | 'readonly' | 'readwrite';
export type KbDocumentOrigin = 'ui' | 'mcp';
export type KbRole =
  | 'user'
  | 'system_memories'
  | 'system_notes'
  | 'system_sessions'
  | 'system_wiki';
export type KbCloudParserProvider = 'none' | 'mineru_cloud' | 'weknora_cloud';

export type KbSettings = {
  engineMode: KbEngineMode;
  externalBaseUrl: string;
  externalApiKey: string;
  embeddingSource: KbModelSource;
  embeddingApiBase: string;
  embeddingApiKey: string;
  embeddingModel: string;
  embeddingDimensions: number;
  rerankEnabled: boolean;
  rerankSource: KbModelSource;
  rerankApiBase: string;
  rerankApiKey: string;
  rerankModel: string;
  vlmEnabled: boolean;
  vlmApiBase: string;
  vlmApiKey: string;
  vlmModel: string;
  cloudParserProvider: KbCloudParserProvider;
  cloudParserApiKey: string;
  ollamaBaseUrl: string;
  sysMemoriesKbId: string;
  sysNotesKbId: string;
  sysSessionsKbId: string;
  sysWikiKbId: string;
  weknoraEmbeddingModelId: string;
  weknoraChatModelId: string;
  weknoraRerankModelId: string;
  weknoraVlmModelId: string;
};

export type WeKnoraKnowledgeBase = {
  id: string;
  name: string;
  type?: string;
  description: string;
  embedding_model_id?: string;
  summary_model_id?: string;
  knowledge_count?: number;
  chunk_count?: number;
  is_processing?: boolean;
  processing_count?: number;
  is_pinned?: boolean;
  created_at?: string;
  updated_at?: string;
  chunking_config?: {
    chunk_size?: number;
    chunk_overlap?: number;
    separators?: string[];
  };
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
};

export type EnrichedKnowledgeBase = WeKnoraKnowledgeBase & {
  mcp_access: KbMcpAccess;
  kb_role: KbRole;
  is_hidden_in_ui: boolean;
};

export type WeKnoraKnowledge = {
  id: string;
  tenant_id?: number;
  knowledge_base_id: string;
  tag_id?: string;
  type?: string;
  title: string;
  description?: string;
  source?: string;
  channel?: string;
  parse_status?: string;
  summary_status?: string;
  enable_status?: string;
  file_name?: string;
  folder_path?: string;
  file_type?: string;
  file_size?: number;
  file_path?: string;
  error_message?: string;
  metadata?: {
    content?: string;
    format?: string;
    status?: string;
    [key: string]: unknown;
  };
  created_at?: string;
  updated_at?: string;
  processed_at?: string | null;
};

export type EnrichedKnowledge = WeKnoraKnowledge & {
  source_origin: KbDocumentOrigin;
  note_id?: string | null;
};

export type WeKnoraChunk = {
  id: string;
  knowledge_id: string;
  knowledge_base_id: string;
  content: string;
  chunk_index: number;
  is_enabled?: boolean;
  status?: number;
  start_at?: number;
  end_at?: number;
  chunk_type?: string;
  parent_chunk_id?: string;
  created_at?: string;
  updated_at?: string;
};

export type WeKnoraSearchResult = {
  id: string;
  content: string;
  knowledge_id: string;
  knowledge_base_id?: string;
  chunk_index: number;
  knowledge_title: string;
  knowledge_filename?: string;
  knowledge_source?: string;
  start_at?: number;
  end_at?: number;
  score: number;
  match_type?: number | string;
  chunk_type?: string;
  matched_content?: string;
};

export type WeKnoraTag = {
  id: string;
  seq_id?: number;
  knowledge_base_id: string;
  name: string;
  color?: string;
  sort_order?: number;
  knowledge_count?: number;
  chunk_count?: number;
};

export type WeKnoraModel = {
  id: string;
  name: string;
  display_name?: string;
  type: 'Embedding' | 'Rerank' | 'KnowledgeQA' | 'VLLM' | 'ASR';
  source: string;
  description?: string;
  parameters?: Record<string, unknown>;
  is_default?: boolean;
};

export type EngineRuntimeStatus = {
  mode: KbEngineMode;
  running: boolean;
  healthy: boolean;
  baseUrl: string;
  binaryFound: boolean;
  binaryPath: string | null;
  version: string | null;
  anydocEnabled: boolean;
  embeddingConfigured: boolean;
  rerankConfigured: boolean;
  chatConfigured: boolean;
  lastError: string | null;
};

export type WeKnoraWikiPage = {
  id: string;
  knowledge_base_id: string;
  slug: string;
  title: string;
  page_type: string;
  status: string;
  content: string;
  summary: string;
  aliases?: string[];
  parent_slug?: string;
  category_path?: string[];
  wiki_path?: string;
  depth?: number;
  sort_order?: number;
  source_refs?: string[];
  in_links?: string[];
  in_link_titles?: Record<string, string>;
  out_links?: string[];
  version: number;
  last_edit_source?: string;
  created_at?: string;
  updated_at?: string;
};

export type WeKnoraWikiPageRevision = {
  id: string;
  page_id?: string;
  version: number;
  title: string;
  page_type?: string;
  status?: string;
  content?: string;
  summary?: string;
  aliases?: string[];
  edit_source?: string;
  edited_at?: string;
  created_at?: string;
};

export type WeKnoraWikiGraphNode = {
  slug: string;
  title: string;
  page_type: string;
  link_count: number;
  familiar?: boolean;
};

export type WeKnoraWikiGraphEdge = {
  source: string;
  target: string;
};

export type WeKnoraWikiGraphData = {
  nodes: WeKnoraWikiGraphNode[];
  edges: WeKnoraWikiGraphEdge[];
  meta: {
    mode: string;
    total: number;
    returned: number;
    truncated: boolean;
    center?: string;
    depth?: number;
  };
};

export type WeKnoraWikiStats = {
  total_pages: number;
  pages_by_type: Record<string, number>;
  total_links: number;
  orphan_count: number;
  recent_updates?: WeKnoraWikiPage[];
  pending_tasks: number;
  pending_issues: number;
  is_active: boolean;
};
