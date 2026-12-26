'use client';

import { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  APP_FALLBACK_VERSION,
  UPDATE_STATUS_EVENT,
  broadcastUpdateStatus,
  checkForDesktopUpdate,
  formatUpdateDate,
  getDesktopAppVersion,
  isTauriDesktop,
  openAppUpdater,
  type UpdateCheckResult,
  type UpdateStatusDetail,
} from '@/lib/updater';

export default function UpdateSettingsCard() {
  const [desktop, setDesktop] = useState(false);
  const [version, setVersion] = useState(APP_FALLBACK_VERSION);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDesktop(isTauriDesktop());
    void getDesktopAppVersion().then((v) => setVersion(v));

    const onStatus = (e: Event) => {
      const detail = (e as CustomEvent<UpdateStatusDetail>).detail;
      if (!detail) return;
      setVersion(detail.currentVersion || APP_FALLBACK_VERSION);
      if (detail.available && detail.version) {
        setResult((prev) => ({
          available: true,
          currentVersion: detail.currentVersion,
          version: detail.version,
          body: prev?.body ?? null,
          date: prev?.date ?? null,
        }));
      }
    };
    window.addEventListener(UPDATE_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(UPDATE_STATUS_EVENT, onStatus);
  }, []);

  const handleCheck = async () => {
    if (!desktop) {
      openAppUpdater(false);
      return;
    }
    try {
      setChecking(true);
      setError(null);
      const res = await checkForDesktopUpdate();
      setVersion(res.currentVersion || APP_FALLBACK_VERSION);
      setResult(res);
      broadcastUpdateStatus({
        available: res.available,
        currentVersion: res.currentVersion,
        version: res.version,
      });
      if (res.available) {
        openAppUpdater(false, res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '检查更新失败，请检查网络连接');
    } finally {
      setChecking(false);
    }
  };

  return (
    <section id="update-settings" className="apple-card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
              版本与自动更新
            </h2>
            <span className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-hairline)] px-2 py-0.5 font-mono text-[11px] text-gray-600">
              v{version}
            </span>
          </div>
          <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
            基于 Tauri Updater 与 Minisign 数字签名校验，支持应用内一键下载、自动停止本地服务并无损重启升级。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {result?.available && result.version ? (
            <button
              type="button"
              onClick={() => openAppUpdater(false, result)}
              className="apple-btn-primary h-8.5 px-3.5 text-[12px]"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              升级至 v{result.version}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleCheck()}
              className="apple-btn-primary h-8.5 px-3.5 text-[12px]"
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {checking ? '正在检查...' : '检查更新'}
            </button>
          )}
        </div>
      </div>

      {!desktop && (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 p-3.5 text-[12px] text-gray-500">
          当前处于浏览器模式，应用内自动更新仅在 macOS / Windows 桌面客户端可用。
        </div>
      )}

      {desktop && result && !error && (
        <div
          className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 text-[12px] ${
            result.available
              ? 'border-emerald-200/70 bg-emerald-50/70 dark:bg-emerald-950/20 dark:border-emerald-900/50 text-emerald-800 dark:text-emerald-300'
              : 'border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 text-gray-600'
          }`}
        >
          <div className="flex items-center gap-2">
            {result.available ? (
              <Sparkles className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
            )}
            <span>
              {result.available && result.version
                ? `发现新版本 v${result.version}${result.date ? `（${formatUpdateDate(result.date)}）` : ''}`
                : `当前 v${version} 已是最新版本`}
            </span>
          </div>
          {result.available && (
            <button
              type="button"
              onClick={() => openAppUpdater(false, result)}
              className="font-medium underline underline-offset-2"
            >
              查看详情
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3.5 py-2.5 text-[12px] text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 p-4 space-y-2 text-[11.5px] text-gray-500">
        <div className="flex items-center gap-1.5 font-medium text-gray-700">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
          安全升级机制
        </div>
        <ul className="list-disc pl-4 space-y-1 leading-relaxed">
          <li>桌面端启动后每 6 小时静默检查一次新版本，也可随时通过系统托盘「检查更新...」触发。</li>
          <li>更新包经由高速 CDN（<code className="font-mono">dl.aixiaopu.top</code>）下发并强制校验 Minisign 数字签名，通过后自动关闭内嵌服务进程再替换重启。</li>
          <li>升级仅替换应用程序文件，本机 SQLite 数据库、笔记附件与知识库资料保持原位不受影响。</li>
        </ul>
      </div>
    </section>
  );
}
