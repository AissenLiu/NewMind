import { createExtraSessionAdapters } from '@/lib/brain/sessions/extra-agents';
import type { AgentSourceType } from '@/lib/brain/types';
import {
  cleanUserPromptNoise,
  deriveTitle,
  extractTextFromContent,
  getCachedDiscoveredFile,
  isSamePath,
  mapWithConcurrency,
  openExternalSqliteReadOnly,
  parseJsonlLines,
  safeReadHeadUtf8,
  safeReadUtf8,
  safeStat,
  setCachedDiscoveredFile,
  walkFiles,
  type DiscoveredSession,
  type ExternalSqliteConn,
  type LocalSessionAdapter,
  type TranscriptTurn,
} from '@/lib/brain/sessions/adapter-utils';
import {
  claudeCodeAdapter,
  claudeDesktopAdapter,
  extractClaudeTurns,
} from '@/lib/brain/sessions/adapters/claude';
import { codexAdapter, getCodexHomes } from '@/lib/brain/sessions/adapters/codex';
import {
  antigravityAdapter,
  antigravityCliAdapter,
  codebuddyAdapter,
  workbuddyAdapter,
  workbuddyAiAdapter,
} from '@/lib/brain/sessions/adapters/antigravity-buddy';
import { cursorAdapter } from '@/lib/brain/sessions/adapters/cursor';
import { opencodeAdapter } from '@/lib/brain/sessions/adapters/opencode';
import {
  clineAdapter,
  deepseekHarnessAdapter,
  getT3StateDbPaths,
  t3CodeAdapter,
  zcodeAdapter,
} from '@/lib/brain/sessions/adapters/cli-editors';

export type {
  DiscoveredSession,
  ExternalSqliteConn,
  LocalSessionAdapter,
  TranscriptTurn,
};
export {
  openExternalSqliteReadOnly,
  walkFiles,
  claudeCodeAdapter,
  claudeDesktopAdapter,
  codexAdapter,
  getCodexHomes,
  antigravityAdapter,
  antigravityCliAdapter,
  workbuddyAdapter,
  workbuddyAiAdapter,
  codebuddyAdapter,
  cursorAdapter,
  opencodeAdapter,
  clineAdapter,
  zcodeAdapter,
  getT3StateDbPaths,
  t3CodeAdapter,
  deepseekHarnessAdapter,
};

const extraAdapters = createExtraSessionAdapters({
  safeStat,
  isSamePath,
  walkFiles,
  mapWithConcurrency,
  extractTextFromContent,
  cleanUserPromptNoise,
  deriveTitle,
  getCachedDiscoveredFile,
  setCachedDiscoveredFile,
  openExternalSqliteReadOnly,
  extractClaudeTurns,
  parseJsonlLines,
  safeReadUtf8,
  safeReadHeadUtf8,
});

export const kimiAdapter = extraAdapters.kimi;
export const qoderAdapter = extraAdapters.qoder;
export const qoderCnAdapter = extraAdapters.qoder_cn;
export const piAdapter = extraAdapters.pi;
export const droidAdapter = extraAdapters.droid;

export const LOCAL_SESSION_ADAPTERS: Record<
  Exclude<AgentSourceType, 'web_import'>,
  LocalSessionAdapter
> = {
  codex: codexAdapter,
  antigravity: antigravityAdapter,
  antigravity_cli: antigravityCliAdapter,
  claude_code: claudeCodeAdapter,
  claude_desktop: claudeDesktopAdapter,
  workbuddy: workbuddyAdapter,
  workbuddy_ai: workbuddyAiAdapter,
  codebuddy: codebuddyAdapter,
  zcode: zcodeAdapter,
  t3_code: t3CodeAdapter,
  deepseek_harness: deepseekHarnessAdapter,
  kimi: kimiAdapter,
  qoder: qoderAdapter,
  qoder_cn: qoderCnAdapter,
  pi: piAdapter,
  droid: droidAdapter,
  cursor: cursorAdapter,
  opencode: opencodeAdapter,
  cline: clineAdapter,
};
