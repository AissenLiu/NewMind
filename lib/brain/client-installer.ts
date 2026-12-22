import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type InstallableClientId = 'claude_code' | 'cursor' | 'antigravity' | 'codex';

export interface ClientInstallStatus {
  id: InstallableClientId;
  label: string;
  configPath: string;
  format: 'json' | 'toml';
  detected: boolean;
  installed: boolean;
  hasBackup: boolean;
  supportsHook: boolean;
  hookPath?: string;
  hookInstalled?: boolean;
  endpointUrl: string;
}

export interface ClientInstallPreview {
  client: ClientInstallStatus;
  beforeContent: string;
  afterContent: string;
  action: 'install' | 'uninstall';
}

const HOOK_MARKER = '/api/brain/hook';

function home(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

function getClientMeta(id: InstallableClientId, baseOrigin: string, readonly = false): {
  label: string;
  configPath: string;
  detectDir: string;
  format: 'json' | 'toml';
  supportsHook: boolean;
  hookPath?: string;
  endpointUrl: string;
} {
  const cleanOrigin = baseOrigin.replace(/\/+$/, '');
  const qs = readonly ? `?mode=readonly&client=${id}` : `?client=${id}`;
  const endpointUrl = `${cleanOrigin}/api/mcp${qs}`;

  switch (id) {
    case 'claude_code':
      return {
        label: 'Claude Code',
        configPath: home('.claude.json'),
        detectDir: home('.claude'),
        format: 'json',
        supportsHook: true,
        hookPath: home('.claude', 'settings.json'),
        endpointUrl,
      };
    case 'cursor':
      return {
        label: 'Cursor',
        configPath: home('.cursor', 'mcp.json'),
        detectDir: home('.cursor'),
        format: 'json',
        supportsHook: false,
        endpointUrl,
      };
    case 'antigravity':
      return {
        label: 'Antigravity',
        configPath: home('.gemini', 'antigravity', 'mcp_config.json'),
        detectDir: home('.gemini', 'antigravity'),
        format: 'json',
        supportsHook: false,
        endpointUrl,
      };
    case 'codex':
      return {
        label: 'Codex CLI',
        configPath: home('.codex', 'config.toml'),
        detectDir: home('.codex'),
        format: 'toml',
        supportsHook: false,
        endpointUrl,
      };
  }
}

function readTextSafe(filePath: string): string {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8');
    }
  } catch {}
  return '';
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('目标配置文件不是有效的 JSON 对象，已中止写入以保护原配置');
  }
  return parsed as Record<string, unknown>;
}

function isJsonNewMindInstalled(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    const obj = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
    return Boolean(obj?.mcpServers && typeof obj.mcpServers === 'object' && 'newmind' in obj.mcpServers);
  } catch {
    return false;
  }
}

function isTomlNewMindInstalled(raw: string): boolean {
  return /^\[mcp_servers\.newmind\]/m.test(raw);
}

function isClaudeHookInstalled(raw: string): boolean {
  return raw.includes(HOOK_MARKER);
}

function mergeJsonMcp(
  raw: string,
  id: InstallableClientId,
  endpointUrl: string,
  action: 'install' | 'uninstall'
): string {
  const obj = parseJsonSafe(raw);
  const servers =
    obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
      ? { ...(obj.mcpServers as Record<string, unknown>) }
      : {};

  if (action === 'install') {
    servers.newmind =
      id === 'antigravity'
        ? { serverUrl: endpointUrl }
        : { type: 'http', url: endpointUrl };
    obj.mcpServers = servers;
  } else {
    delete servers.newmind;
    obj.mcpServers = servers;
  }

  return `${JSON.stringify(obj, null, 2)}\n`;
}

/**
 * 规范化修改 Codex `config.toml` 的 `[mcp_servers.newmind]` 区块，
 * 严禁破坏文件内其他 TOML 节区或注释。
 */
function mergeCodexToml(raw: string, endpointUrl: string, action: 'install' | 'uninstall'): string {
  const lines = raw ? raw.split(/\r?\n/) : [];
  const out: string[] = [];
  let skipping = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[mcp_servers\.newmind(?:\.[^\]]+)?\]$/.test(trimmed)) {
      skipping = true;
      continue;
    }
    if (skipping && /^\[.+\]$/.test(trimmed)) {
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }

  // 清理尾部多余空行
  while (out.length > 0 && out[out.length - 1].trim() === '') {
    out.pop();
  }

  if (action === 'install') {
    if (out.length > 0) out.push('');
    out.push('[mcp_servers.newmind]');
    out.push(`url = "${endpointUrl}"`);
  }

  return out.length > 0 ? `${out.join('\n')}\n` : '';
}

function mergeClaudeStopHook(
  raw: string,
  baseOrigin: string,
  action: 'install' | 'uninstall'
): string {
  const obj = parseJsonSafe(raw);
  const hooks =
    obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)
      ? { ...(obj.hooks as Record<string, unknown>) }
      : {};
  const stopList = Array.isArray(hooks.Stop) ? [...(hooks.Stop as unknown[])] : [];

  const filtered = stopList.filter((entry) => {
    try {
      return !JSON.stringify(entry).includes(HOOK_MARKER);
    } catch {
      return true;
    }
  });

  if (action === 'install') {
    const cleanOrigin = baseOrigin.replace(/\/+$/, '');
    filtered.push({
      hooks: [
        {
          type: 'command',
          command: `curl -s -X POST ${cleanOrigin}/api/brain/hook -H "Content-Type: application/json" -d '{"agent":"claude_code","cwd":"'"$PWD"'"}' >/dev/null 2>&1 || true`,
        },
      ],
    });
  }

  hooks.Stop = filtered;
  obj.hooks = hooks;
  return `${JSON.stringify(obj, null, 2)}\n`;
}

function backupAndWriteFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const bakPath = `${filePath}.newmind.bak`;
  if (fs.existsSync(filePath)) {
    fs.copyFileSync(filePath, bakPath);
  }
  const tmpPath = `${filePath}.newmind.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function listClientInstallStatuses(
  baseOrigin = 'http://127.0.0.1:38749',
  readonly = false
): ClientInstallStatus[] {
  const clients: InstallableClientId[] = ['claude_code', 'cursor', 'antigravity', 'codex'];
  return clients.map((id) => {
    const meta = getClientMeta(id, baseOrigin, readonly);
    const raw = readTextSafe(meta.configPath);
    const detected = fs.existsSync(meta.configPath) || fs.existsSync(meta.detectDir);
    const installed =
      meta.format === 'toml' ? isTomlNewMindInstalled(raw) : isJsonNewMindInstalled(raw);
    const hasBackup = fs.existsSync(`${meta.configPath}.newmind.bak`);
    const hookInstalled =
      meta.supportsHook && meta.hookPath
        ? isClaudeHookInstalled(readTextSafe(meta.hookPath))
        : undefined;

    return {
      id,
      label: meta.label,
      configPath: meta.configPath,
      format: meta.format,
      detected,
      installed,
      hasBackup,
      supportsHook: meta.supportsHook,
      hookPath: meta.hookPath,
      hookInstalled,
      endpointUrl: meta.endpointUrl,
    };
  });
}

export function previewClientMcpChange(params: {
  clientId: InstallableClientId;
  baseOrigin: string;
  readonly?: boolean;
  action: 'install' | 'uninstall';
}): ClientInstallPreview {
  const meta = getClientMeta(params.clientId, params.baseOrigin, Boolean(params.readonly));
  const beforeContent = readTextSafe(meta.configPath);
  const afterContent =
    meta.format === 'toml'
      ? mergeCodexToml(beforeContent, meta.endpointUrl, params.action)
      : mergeJsonMcp(beforeContent, params.clientId, meta.endpointUrl, params.action);
  const status = listClientInstallStatuses(params.baseOrigin, Boolean(params.readonly)).find(
    (c) => c.id === params.clientId
  )!;

  return {
    client: status,
    beforeContent,
    afterContent,
    action: params.action,
  };
}

export function applyClientMcpChange(params: {
  clientId: InstallableClientId;
  baseOrigin: string;
  readonly?: boolean;
  action: 'install' | 'uninstall';
}): ClientInstallStatus {
  const preview = previewClientMcpChange(params);
  backupAndWriteFile(preview.client.configPath, preview.afterContent);
  return listClientInstallStatuses(params.baseOrigin, Boolean(params.readonly)).find(
    (c) => c.id === params.clientId
  )!;
}

export function previewClaudeHookChange(params: {
  baseOrigin: string;
  action: 'install' | 'uninstall';
}): { hookPath: string; beforeContent: string; afterContent: string } {
  const hookPath = home('.claude', 'settings.json');
  const beforeContent = readTextSafe(hookPath);
  const afterContent = mergeClaudeStopHook(beforeContent, params.baseOrigin, params.action);
  return { hookPath, beforeContent, afterContent };
}

export function applyClaudeHookChange(params: {
  baseOrigin: string;
  action: 'install' | 'uninstall';
}): { hookPath: string; hookInstalled: boolean } {
  const { hookPath, afterContent } = previewClaudeHookChange(params);
  backupAndWriteFile(hookPath, afterContent);
  return {
    hookPath,
    hookInstalled: isClaudeHookInstalled(readTextSafe(hookPath)),
  };
}
