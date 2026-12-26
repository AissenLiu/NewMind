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
      setError(err instanceof Error ? err.message : '检查更新失败，请检查网络后重试');
    } finally {
      setChecking(false);
    }
  };

  return (
    <section id="update-settings" className="apple-card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
              版本与自动更新
            </h2>
            <span className="rounded-[var(--radius-xs)] bg-[var(--surface-subtle)] border border-[var(--border-hairline)] px-2 py-0.5 font-mono text-[11px] text-gray-600">
              v{version}
            </span>
          </div>
          <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
            支持应用内自动下载并重启完成升级，本地数据不受影响。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {result?.available && result.version ? (
            <button
              type="button"
              onClick={() => openAppUpdater(false, result)}
              className="apple-btn-primary h-9 px-3.5 text-[13px] cursor-pointer"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              升级至 v{result.version}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleCheck()}
              className="apple-btn-primary h-9 px-3.5 text-[13px] cursor-pointer"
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
        <div className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 p-4 text-[13px] text-gray-500">
          当前为网页版，应用内自动更新仅在桌面客户端可用。
        </div>
      )}

      {desktop && result && !error && (
        <div
          className={`rounded-[var(--radius-md)] border p-4 flex flex-wrap items-center justify-between gap-3 text-[13px] ${
            result.available
              ? 'border-[var(--apple-green)]/25 bg-[var(--apple-green-soft)] text-[var(--apple-green)]'
              : 'border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 text-gray-600'
          }`}
        >
          <div className="flex items-center gap-2">
            {result.available ? (
              <Sparkles className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-[var(--apple-green)] shrink-0" />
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
              className="font-medium underline underline-offset-2 cursor-pointer"
            >
              查看详情
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-[var(--radius-md)] border border-[var(--apple-red)]/25 bg-[var(--apple-red-soft)] px-4 py-2.5 text-[13px] text-[var(--apple-red)]">
          {error}
        </div>
      )}

      <div className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/50 p-4 space-y-2 text-[12px] text-gray-500">
        <div className="flex items-center gap-1.5 font-medium text-gray-700">
          <ShieldCheck className="h-3.5 w-3.5 text-[var(--apple-green)]" />
          升级说明
        </div>
        <ul className="list-disc pl-4 space-y-1 leading-relaxed">
          <li>桌面客户端会定期自动检查更新，也可随时点击「检查更新」或在系统托盘中手动检查。</li>
          <li>升级仅更新应用程序本身，你的本地笔记、附件与知识库数据会完整保留。</li>
        </ul>
      </div>
    </section>
  );
}
