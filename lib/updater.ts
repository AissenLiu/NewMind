export const APP_FALLBACK_VERSION = '3.0.0';

export const OPEN_UPDATER_EVENT = 'newmind:open-updater';
export const UPDATE_STATUS_EVENT = 'newmind:update-status';

const SKIPPED_VERSION_KEY = 'newmind-updater-skipped-version';
const LAST_AUTO_CHECK_KEY = 'newmind-updater-last-auto-check';

export type UpdateCheckResult = {
  available: boolean;
  currentVersion: string;
  version: string | null;
  body: string | null;
  date: string | null;
};

export type UpdateProgressStage = 'downloading' | 'verifying' | 'installing';

export type UpdateProgressEvent = {
  stage: UpdateProgressStage;
  downloaded: number;
  total: number | null;
  percent: number | null;
};

export type UpdateStatusDetail = {
  available: boolean;
  currentVersion: string;
  version: string | null;
};

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || window.navigator.userAgent.includes('Tauri');
}

export function openAppUpdater(autoCheck = true, initialResult?: UpdateCheckResult): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OPEN_UPDATER_EVENT, { detail: { autoCheck, initialResult } })
  );
}

export function broadcastUpdateStatus(detail: UpdateStatusDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<UpdateStatusDetail>(UPDATE_STATUS_EVENT, { detail }));
}

export function getSkippedVersion(): string | null {
  try {
    return localStorage.getItem(SKIPPED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function setSkippedVersion(version: string): void {
  try {
    localStorage.setItem(SKIPPED_VERSION_KEY, version);
  } catch {}
}

export function clearSkippedVersion(): void {
  try {
    localStorage.removeItem(SKIPPED_VERSION_KEY);
  } catch {}
}

export function shouldRunAutoCheck(intervalMs = 6 * 60 * 60 * 1000): boolean {
  try {
    const raw = localStorage.getItem(LAST_AUTO_CHECK_KEY);
    if (!raw) return true;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return true;
    return Date.now() - ts >= intervalMs;
  } catch {
    return true;
  }
}

export function markAutoCheckRan(): void {
  try {
    localStorage.setItem(LAST_AUTO_CHECK_KEY, String(Date.now()));
  } catch {}
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUpdateDate(raw?: string | null): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return raw;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function getDesktopAppVersion(): Promise<string> {
  if (!isTauriDesktop()) return APP_FALLBACK_VERSION;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const ver = await invoke<string>('get_app_version');
    return ver || APP_FALLBACK_VERSION;
  } catch {
    return APP_FALLBACK_VERSION;
  }
}

export async function checkForDesktopUpdate(): Promise<UpdateCheckResult> {
  if (!isTauriDesktop()) {
    return {
      available: false,
      currentVersion: APP_FALLBACK_VERSION,
      version: null,
      body: null,
      date: null,
    };
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<UpdateCheckResult>('check_for_update');
}

export async function installDesktopUpdate(): Promise<void> {
  if (!isTauriDesktop()) {
    throw new Error('仅桌面客户端支持应用内自动更新');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke<void>('install_available_update');
}

export async function listenUpdateProgress(
  handler: (event: UpdateProgressEvent) => void
): Promise<() => void> {
  if (!isTauriDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<UpdateProgressEvent>('updater://progress', (ev) => {
    if (ev.payload) handler(ev.payload);
  });
  return unlisten;
}

export async function listenTrayOpenCheck(handler: () => void): Promise<() => void> {
  if (!isTauriDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen('updater://open-check', () => {
    handler();
  });
  return unlisten;
}
