'use client';

import { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  Cpu,
  HardDriveDownload,
  KeyRound,
  Loader2,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';
import ModelPoolSettingsCard from '@/components/settings/ModelPoolSettingsCard';
import UpdateSettingsCard from '@/components/settings/UpdateSettingsCard';
import {
  APP_FALLBACK_VERSION,
  UPDATE_STATUS_EVENT,
  getDesktopAppVersion,
  openAppUpdater,
  type UpdateStatusDetail,
} from '@/lib/updater';

export type SettingsTab = 'models' | 'license' | 'backup' | 'updates';

export const SETTINGS_TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: typeof Cpu;
  hint: string;
}> = [
  { id: 'models', label: 'AI 模型', icon: Cpu, hint: '配置模型供应商与主力对话模型' },
  { id: 'license', label: '授权与试用', icon: ShieldCheck, hint: 'NewMind Pro 本地试用与离线激活' },
  { id: 'backup', label: '数据备份', icon: HardDriveDownload, hint: '导出本地完整数据快照' },
  { id: 'updates', label: '软件更新', icon: ArrowDownToLine, hint: '查看当前版本与桌面端自动更新' },
];

export default function SettingsContent({
  activeTab,
  onSelectTab,
}: {
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
}) {
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseInput, setLicenseInput] = useState('');
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseMsg, setLicenseMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const [backupInfo, setBackupInfo] = useState<{
    dbPath: string;
    dbSizeBytes: number;
    assetsCount: number;
  } | null>(null);
  const [archiveDir, setArchiveDir] = useState('');
  const [exportingDir, setExportingDir] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [appVersion, setAppVersion] = useState(APP_FALLBACK_VERSION);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);

  useEffect(() => {
    void getDesktopAppVersion().then((v) => setAppVersion(v));
    const onStatus = (e: Event) => {
      const detail = (e as CustomEvent<UpdateStatusDetail>).detail;
      if (!detail) return;
      if (detail.currentVersion) setAppVersion(detail.currentVersion);
      setAvailableVersion(detail.available ? detail.version : null);
    };
    window.addEventListener(UPDATE_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(UPDATE_STATUS_EVENT, onStatus);
  }, []);

  useEffect(() => {
    fetch('/api/license')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setLicenseStatus(data as LicenseStatus);
      })
      .catch(() => {});

    fetch('/api/backup')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setBackupInfo(data);
      })
      .catch(() => {});
  }, []);

  const handleStartTrial = async () => {
    try {
      setLicenseBusy(true);
      setLicenseMsg(null);
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start_trial' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '开启试用失败');
      setLicenseStatus(data as LicenseStatus);
      setLicenseMsg({ text: '已开启 14 天全功能免费体验！' });
    } catch (err) {
      setLicenseMsg({ text: err instanceof Error ? err.message : '开启试用失败', isError: true });
    } finally {
      setLicenseBusy(false);
    }
  };

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseInput.trim()) {
      setLicenseMsg({ text: '请先输入 NMPRO- 开头的激活码', isError: true });
      return;
    }
    try {
      setLicenseBusy(true);
      setLicenseMsg(null);
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: licenseInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '激活失败');
      setLicenseStatus(data as LicenseStatus);
      setLicenseInput('');
      setLicenseMsg({ text: 'NewMind Pro 激活成功！' });
    } catch (err) {
      setLicenseMsg({
        text: err instanceof Error ? err.message : '激活失败',
        isError: true,
      });
    } finally {
      setLicenseBusy(false);
    }
  };

  const handleDeactivateLicense = async () => {
    try {
      setLicenseBusy(true);
      setLicenseMsg(null);
      const res = await fetch('/api/license', { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        setLicenseStatus(data as LicenseStatus);
        setLicenseMsg({ text: '已在本机解绑激活码' });
      }
    } finally {
      setLicenseBusy(false);
    }
  };

  const handleExportToArchiveDir = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archiveDir.trim()) return;
    try {
      setExportingDir(true);
      setBackupMsg(null);
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'export_to_dir', targetDir: archiveDir.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '归档失败');
      setBackupMsg({
        text: `快照已安全写入：${data.savedPath}（${Math.round((data.sizeBytes || 0) / 1024)} KB）`,
      });
    } catch (err) {
      setBackupMsg({ text: err instanceof Error ? err.message : '归档失败', isError: true });
    } finally {
      setExportingDir(false);
    }
  };

  const currentTabMeta = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0];

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* 左侧精简 4 项分区导航 */}
      <aside className="w-[180px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--surface-inspector)]/75 flex flex-col justify-between p-3 select-none">
        <nav className="space-y-0.5">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const hasDot = tab.id === 'updates' && Boolean(availableVersion);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`w-full flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-[13px] transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                    : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-gray-900' : 'text-gray-400'}`}
                  strokeWidth={active ? 2.1 : 1.9}
                />
                <span className="flex-1 truncate text-left">{tab.label}</span>
                {hasDot && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />}
              </button>
            );
          })}
        </nav>

        <div className="px-2.5 pt-3 border-t border-[var(--border-hairline)]">
          {availableVersion ? (
            <button
              type="button"
              onClick={() => openAppUpdater(false)}
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15 transition-colors"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              可更新 v{availableVersion}
            </button>
          ) : (
            <span className="font-mono text-[11px] text-gray-400">NewMind v{appVersion}</span>
          )}
        </div>
      </aside>

      {/* 右侧内容区 */}
      <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
        <div className="mb-4">
          <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
            {currentTabMeta.label}
          </h3>
          <p className="text-[12px] text-gray-400 mt-0.5">{currentTabMeta.hint}</p>
        </div>

        <div className="space-y-5 pb-6">
          {activeTab === 'models' && <ModelPoolSettingsCard />}

          {activeTab === 'license' && (
            <section className="apple-card p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                    NewMind Pro 离线授权
                  </h2>
                  <p className="text-[12px] text-gray-400 mt-0.5">
                    离线验签，一次买断永久解锁笔记、本地知识库与 AI 连接全套功能
                  </p>
                </div>
                {licenseStatus?.licensed ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-600">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    永久正式版 Pro
                  </span>
                ) : licenseStatus?.trialState === 'active' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                    14 天试用中 · 剩 {licenseStatus.trialDaysRemaining} 天
                  </span>
                ) : licenseStatus?.trialState === 'expired' ? (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-600 dark:text-red-400">
                    试用已结束（只读保护）
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-gray-500">
                    免费版（可开启 14 天试用）
                  </span>
                )}
              </div>

              {licenseStatus?.licensed ? (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1 text-[12.5px]">
                    <div className="font-semibold text-gray-900">
                      授权持有人：{licenseStatus.holder}
                    </div>
                    <div className="text-[11.5px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                      {licenseStatus.order && <span>订单：{licenseStatus.order}</span>}
                      {licenseStatus.issuedAt && <span>签发：{licenseStatus.issuedAt}</span>}
                      {licenseStatus.maskedKey && <span>密钥：{licenseStatus.maskedKey}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={licenseBusy}
                    onClick={() => void handleDeactivateLicense()}
                    className="apple-btn-secondary h-8 px-3 text-[12px]"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    解绑本机
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {licenseStatus?.trialState === 'not_started' && (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-[12px] text-gray-600">
                        尚未体验 Pro？点击即可免费开启{' '}
                        <strong className="text-gray-900">14 天全功能本地试用</strong>
                        （免注册、到期数据完整可导出）。
                      </div>
                      <button
                        type="button"
                        disabled={licenseBusy}
                        onClick={() => void handleStartTrial()}
                        className="apple-btn-secondary h-8 px-3 text-[12px] shrink-0"
                      >
                        免费开启 14 天试用
                      </button>
                    </div>
                  )}
                  <form onSubmit={handleActivateLicense} className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                      <input
                        value={licenseInput}
                        onChange={(e) => setLicenseInput(e.target.value)}
                        placeholder="输入 NMPRO-... 离线激活码"
                        className="apple-input h-9 pl-9 pr-3 font-mono text-[12px]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={licenseBusy}
                      className="apple-btn-primary h-9 px-4 text-[12.5px] shrink-0"
                    >
                      {licenseBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      立即激活
                    </button>
                  </form>
                </div>
              )}

              {licenseMsg && (
                <div
                  className={`rounded-xl px-3 py-2 text-[12px] ${
                    licenseMsg.isError
                      ? 'bg-red-50 text-red-600 border border-red-200/70'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                  }`}
                >
                  {licenseMsg.text}
                </div>
              )}
            </section>
          )}

          {activeTab === 'backup' && (
            <section className="apple-card p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                    本地数据备份
                  </h2>
                  <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
                    打包导出当前完整数据库与笔记附件（<code className="font-mono">.zip</code>
                    ）。请勿将运行中的数据库直接放入网盘同步，建议定期导出备份包归档。
                  </p>
                </div>
                <a
                  href="/api/backup?download=1"
                  download
                  className="apple-btn-primary h-8.5 px-3.5 text-[12px] shrink-0"
                >
                  <HardDriveDownload className="h-3.5 w-3.5" />
                  一键下载快照 (.zip)
                </a>
              </div>

              {backupInfo && (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 p-4 text-[11.5px] font-mono text-gray-500 space-y-1">
                  <div className="truncate">本机库路径：{backupInfo.dbPath}</div>
                  <div>
                    数据库大小：{Math.max(1, Math.round(backupInfo.dbSizeBytes / 1024))} KB · 笔记附件数：
                    {backupInfo.assetsCount}
                  </div>
                </div>
              )}

              <form
                onSubmit={handleExportToArchiveDir}
                className="space-y-2.5 border-t border-[var(--border-hairline)] pt-4"
              >
                <label className="block text-[12px] font-medium text-gray-700">
                  一键归档快照至网盘 / 本地备份文件夹
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={archiveDir}
                    onChange={(e) => setArchiveDir(e.target.value)}
                    placeholder="~/Library/Mobile Documents/com~apple~CloudDocs/NewMind-Backups"
                    className="apple-input h-9 flex-1 font-mono text-[12px]"
                  />
                  <button
                    type="submit"
                    disabled={exportingDir || !archiveDir.trim()}
                    className="apple-btn-secondary h-9 px-4 text-[12px] shrink-0"
                  >
                    {exportingDir ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="h-3.5 w-3.5" />
                    )}
                    归档到此目录
                  </button>
                </div>
                {backupMsg && (
                  <div
                    className={`rounded-xl px-3 py-2 text-[12px] ${
                      backupMsg.isError
                        ? 'bg-red-50 text-red-600 border border-red-200/70'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                    }`}
                  >
                    {backupMsg.text}
                  </div>
                )}
              </form>
            </section>
          )}

          {activeTab === 'updates' && <UpdateSettingsCard />}
        </div>
      </div>
    </div>
  );
}
