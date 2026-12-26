'use client';

import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  APP_FALLBACK_VERSION,
  OPEN_UPDATER_EVENT,
  broadcastUpdateStatus,
  checkForDesktopUpdate,
  clearSkippedVersion,
  formatUpdateBytes,
  formatUpdateDate,
  getDesktopAppVersion,
  getSkippedVersion,
  installDesktopUpdate,
  isTauriDesktop,
  listenTrayOpenCheck,
  listenUpdateProgress,
  markAutoCheckRan,
  setSkippedVersion,
  shouldRunAutoCheck,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from '@/lib/updater';

type ModalStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

export default function AppUpdater() {
  const [desktop, setDesktop] = useState(false);
  const [currentVersion, setCurrentVersion] = useState(APP_FALLBACK_VERSION);

  const [modalOpen, setModalOpen] = useState(false);
  const [bannerVisible, setBannerVisible] = useState(false);
  const [status, setStatus] = useState<ModalStatus>('idle');
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isBusy =
    status === 'downloading' || status === 'verifying' || status === 'installing';

  const runCheck = useCallback(async (opts: { silent?: boolean } = {}) => {
    const isDesk = isTauriDesktop();
    if (!isDesk) {
      if (!opts.silent) {
        setStatus('up_to_date');
        setErrorMsg(null);
      }
      return;
    }

    if (!opts.silent) {
      setStatus('checking');
      setErrorMsg(null);
    }

    try {
      const res = await checkForDesktopUpdate();
      setCurrentVersion(res.currentVersion || APP_FALLBACK_VERSION);
      setUpdateInfo(res);
      broadcastUpdateStatus({
        available: res.available,
        currentVersion: res.currentVersion,
        version: res.version,
      });

      if (res.available && res.version) {
        setStatus('available');
        if (opts.silent) {
          const skipped = getSkippedVersion();
          if (skipped !== res.version) {
            setBannerVisible(true);
          }
        } else {
          setBannerVisible(false);
        }
      } else {
        setStatus('up_to_date');
        setBannerVisible(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '检查更新失败');
      if (!opts.silent) {
        setStatus('error');
        setErrorMsg(msg);
      }
    }
  }, []);

  const handleInstall = useCallback(async () => {
    if (isBusy) return;
    setErrorMsg(null);
    setProgress({ stage: 'downloading', downloaded: 0, total: null, percent: 0 });
    setStatus('downloading');
    clearSkippedVersion();

    try {
      await installDesktopUpdate();
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : String(err || '更新安装失败'));
    }
  }, [isBusy]);

  // 初始化桌面环境探测 + 版本号 + 事件监听 + 延迟静默检测
  useEffect(() => {
    const isDesk = isTauriDesktop();
    setDesktop(isDesk);

    let active = true;
    void getDesktopAppVersion().then((v) => {
      if (active) setCurrentVersion(v);
    });

    let unlistenProgress: (() => void) | null = null;
    let unlistenTray: (() => void) | null = null;

    if (isDesk) {
      void listenUpdateProgress((ev) => {
        if (!active) return;
        setProgress(ev);
        if (ev.stage === 'verifying') setStatus('verifying');
        else if (ev.stage === 'installing') setStatus('installing');
        else setStatus('downloading');
      }).then((fn) => {
        if (active) unlistenProgress = fn;
        else fn();
      });

      void listenTrayOpenCheck(() => {
        if (!active) return;
        setBannerVisible(false);
        setModalOpen(true);
        void runCheck({ silent: false });
      }).then((fn) => {
        if (active) unlistenTray = fn;
        else fn();
      });
    }

    const onOpenEvent = (e: Event) => {
      const detail = (
        e as CustomEvent<{ autoCheck?: boolean; initialResult?: UpdateCheckResult }>
      ).detail;
      setBannerVisible(false);
      setModalOpen(true);
      if (detail?.initialResult) {
        const res = detail.initialResult;
        setCurrentVersion(res.currentVersion || APP_FALLBACK_VERSION);
        setUpdateInfo(res);
        setErrorMsg(null);
        setStatus(res.available && res.version ? 'available' : 'up_to_date');
        return;
      }
      if (detail?.autoCheck !== false) {
        void runCheck({ silent: false });
      }
    };
    window.addEventListener(OPEN_UPDATER_EVENT, onOpenEvent);

    // 启动 8 秒后静默检查一次更新（6 小时节流，不阻塞启动）
    let bootTimer: number | null = null;
    if (isDesk && shouldRunAutoCheck()) {
      bootTimer = window.setTimeout(() => {
        markAutoCheckRan();
        void runCheck({ silent: true });
      }, 8000);
    }

    return () => {
      active = false;
      window.removeEventListener(OPEN_UPDATER_EVENT, onOpenEvent);
      if (bootTimer !== null) window.clearTimeout(bootTimer);
      unlistenProgress?.();
      unlistenTray?.();
    };
  }, [runCheck]);

  // Escape 关闭弹窗（下载/安装阶段禁止误触关闭）
  useEffect(() => {
    if (!modalOpen || isBusy) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, isBusy]);

  const handleSkipVersion = () => {
    if (updateInfo?.version) {
      setSkippedVersion(updateInfo.version);
    }
    setBannerVisible(false);
    setModalOpen(false);
  };

  return (
    <>
      {/* 非打扰右下角轻量新版本提醒条 */}
      {bannerVisible && !modalOpen && updateInfo?.available && updateInfo.version && (
        <div className="fixed bottom-4 right-4 z-[90] w-[320px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3.5 shadow-xl animate-apple-sheet">
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-gray-900">
                  发现新版本 v{updateInfo.version}
                </div>
                <p className="mt-0.5 text-[11px] text-gray-500 leading-relaxed">
                  当前版本 v{currentVersion}，点击查看更新内容并一键升级。
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBannerVisible(false)}
              aria-label="关闭更新提示"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleSkipVersion}
              className="h-7 px-2.5 rounded-lg text-[11.5px] text-gray-400 hover:text-gray-700 transition-colors"
            >
              跳过此版
            </button>
            <button
              type="button"
              onClick={() => {
                setBannerVisible(false);
                setModalOpen(true);
              }}
              className="apple-btn-primary h-7 px-3 text-[11.5px]"
            >
              查看并更新
            </button>
          </div>
        </div>
      )}

      {/* 软件更新详情与安装弹窗 */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/28 backdrop-blur-sm p-4 animate-apple-backdrop"
          onClick={() => {
            if (!isBusy) setModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="app-updater-title"
            onClick={(e) => e.stopPropagation()}
            className="apple-sheet animate-apple-sheet w-full max-w-lg overflow-hidden bg-[var(--surface-canvas)]"
          >
            <header className="h-13 px-5 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900">
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                </span>
                <h2
                  id="app-updater-title"
                  className="text-[14px] font-semibold tracking-[-0.015em] text-gray-900"
                >
                  软件更新
                </h2>
                <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-gray-500">
                  v{currentVersion}
                </span>
              </div>
              {!isBusy && (
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="关闭窗口"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </header>

            <div className="p-5 space-y-4">
              {!desktop ? (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-4 text-[12.5px] text-gray-600 leading-relaxed">
                  当前运行在浏览器开发模式（v{currentVersion}）。应用内自动更新仅在 macOS / Windows 桌面客户端内生效。
                </div>
              ) : status === 'checking' ? (
                <div className="flex flex-col items-center justify-center py-8 gap-2.5 text-gray-500">
                  <Loader2 className="h-5 w-5 animate-spin text-gray-600" />
                  <span className="text-[12.5px]">正在检查新版本...</span>
                </div>
              ) : status === 'up_to_date' ? (
                <div className="flex flex-col items-center justify-center py-7 text-center gap-2">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500" />
                  <div className="text-[14px] font-semibold text-gray-900">
                    当前已是最新版本
                  </div>
                  <p className="text-[12px] text-gray-500">
                    NewMind v{currentVersion} 已是最新可用版本。
                  </p>
                </div>
              ) : status === 'error' ? (
                <div className="space-y-3">
                  <div className="rounded-xl border border-red-200/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 p-3.5 flex items-start gap-2.5 text-[12px] text-red-600 dark:text-red-400">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <div className="min-w-0 break-words leading-relaxed">
                      {errorMsg || '检查或安装更新时出现错误，请检查网络连接后重试。'}
                    </div>
                  </div>
                </div>
              ) : updateInfo?.available && updateInfo.version ? (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold text-gray-900">
                        NewMind v{updateInfo.version}
                      </span>
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400">
                        可升级
                      </span>
                    </div>
                    {updateInfo.date && (
                      <span className="font-mono text-[11px] text-gray-400">
                        {formatUpdateDate(updateInfo.date)}
                      </span>
                    )}
                  </div>

                  {updateInfo.body && (
                    <div className="max-h-52 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3.5 text-[12px] text-gray-600 prose prose-sm dark:prose-invert max-w-none">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {updateInfo.body}
                      </ReactMarkdown>
                    </div>
                  )}

                  {isBusy && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-[11.5px] text-gray-600">
                        <span className="flex items-center gap-1.5">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {status === 'downloading'
                            ? '正在下载更新包...'
                            : status === 'verifying'
                            ? '正在校验数字签名...'
                            : '正在安装并准备重启应用...'}
                        </span>
                        <span className="font-mono text-[11px] text-gray-400 tabular-nums">
                          {progress?.total
                            ? `${formatUpdateBytes(progress.downloaded)} / ${formatUpdateBytes(progress.total)} (${progress.percent ?? 0}%)`
                            : progress?.downloaded
                            ? formatUpdateBytes(progress.downloaded)
                            : ''}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                        <div
                          className={`h-full rounded-full bg-gray-900 dark:bg-white transition-all duration-200 ${
                            progress?.percent == null ? 'w-1/2 animate-pulse' : ''
                          }`}
                          style={
                            progress?.percent != null
                              ? { width: `${Math.max(4, progress.percent)}%` }
                              : undefined
                          }
                        />
                      </div>
                      <p className="text-[11px] text-gray-400">
                        安装前会自动安全关闭本地服务并释放端口，完成后将自动重启，你的本地数据不会受影响。
                      </p>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <footer className="px-5 py-3.5 border-t border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 flex items-center justify-between gap-2">
              <div>
                {updateInfo?.available && !isBusy && (
                  <button
                    type="button"
                    onClick={handleSkipVersion}
                    className="text-[11.5px] text-gray-400 hover:text-gray-700 transition-colors"
                  >
                    跳过此版本
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {!isBusy && (
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="apple-btn-secondary h-8 px-3 text-[12px]"
                  >
                    {updateInfo?.available ? '稍后提醒' : '关闭'}
                  </button>
                )}

                {desktop && (status === 'up_to_date' || status === 'error') && (
                  <button
                    type="button"
                    onClick={() => void runCheck({ silent: false })}
                    className="apple-btn-primary h-8 px-3.5 text-[12px]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重新检查
                  </button>
                )}

                {desktop && updateInfo?.available && !isBusy && (
                  <button
                    type="button"
                    onClick={() => void handleInstall()}
                    className="apple-btn-primary h-8 px-4 text-[12px]"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    立即下载并重启更新
                  </button>
                )}
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
