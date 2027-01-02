'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  Copy,
  Cpu,
  FileCode2,
  HardDriveDownload,
  KeyRound,
  Loader2,
  LogOut,
  ShieldCheck,
  Upload,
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
import { invalidateClientCache } from '@/lib/client-cache';
import ConfirmDialog from '@/components/ConfirmDialog';

export const LICENSE_CHANGED_EVENT = 'newmind:license-changed';

export function notifyLicenseChanged() {
  invalidateClientCache('/api/license');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LICENSE_CHANGED_EVENT));
  }
}

export type SettingsTab = 'models' | 'license' | 'backup' | 'updates';

export const SETTINGS_TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: typeof Cpu;
  hint: string;
}> = [
  { id: 'models', label: 'AI 模型', icon: Cpu, hint: '配置 AI 服务与对话模型' },
  { id: 'license', label: '授权与试用', icon: ShieldCheck, hint: '开启免费试用或输入激活码' },
  { id: 'backup', label: '数据备份', icon: HardDriveDownload, hint: '导出、校验或恢复本地数据' },
  { id: 'updates', label: '软件更新', icon: ArrowDownToLine, hint: '查看当前版本并检查更新' },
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
  const [confirmUnbindOpen, setConfirmUnbindOpen] = useState(false);
  const [licenseMsg, setLicenseMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const [backupInfo, setBackupInfo] = useState<{
    dbPath: string;
    dbSizeBytes: number;
    assetsCount: number;
    kbFilesCount?: number;
    kbFilesSizeBytes?: number;
    autoBackup?: {
      enabled: boolean;
      targetDir: string;
      defaultDir: string;
      keepCount: number;
      includeKbFiles: boolean;
      lastBackupAt: string | null;
      lastBackupPath: string | null;
      lastError: string | null;
    };
  } | null>(null);
  const [archiveDir, setArchiveDir] = useState('');
  const [exportIncludeKb, setExportIncludeKb] = useState(false);
  const [exportIncludeSecrets, setExportIncludeSecrets] = useState(false);
  const [exportingDir, setExportingDir] = useState(false);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const [autoBackupDir, setAutoBackupDir] = useState('');
  const [autoBackupKeep, setAutoBackupKeep] = useState(7);
  const [autoBackupIncludeKb, setAutoBackupIncludeKb] = useState(false);
  const [savingAutoBackup, setSavingAutoBackup] = useState(false);
  const [runningAutoBackup, setRunningAutoBackup] = useState(false);
  const [copyingDiag, setCopyingDiag] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    file: File;
    summary: string;
  } | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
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
        if (data) {
          setBackupInfo(data);
          if (data.autoBackup) {
            setAutoBackupEnabled(Boolean(data.autoBackup.enabled));
            setAutoBackupDir(String(data.autoBackup.targetDir || ''));
            setAutoBackupKeep(Number(data.autoBackup.keepCount || 7));
            setAutoBackupIncludeKb(Boolean(data.autoBackup.includeKbFiles));
          }
        }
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
      notifyLicenseChanged();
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
      notifyLicenseChanged();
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
      if (!res.ok) {
        throw new Error(data?.error || '解绑失败，请稍后重试');
      }
      setLicenseStatus(data as LicenseStatus);
      setConfirmUnbindOpen(false);
      notifyLicenseChanged();
      setLicenseMsg({ text: '已在本机解绑激活码' });
    } catch (err) {
      setLicenseMsg({
        text: err instanceof Error ? err.message : '解绑失败，请稍后重试',
        isError: true,
      });
      setConfirmUnbindOpen(false);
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
        body: JSON.stringify({
          action: 'export_to_dir',
          targetDir: archiveDir.trim(),
          includeKbFiles: exportIncludeKb,
          includeSecrets: exportIncludeSecrets,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '备份失败，请检查文件夹路径是否有写入权限');
      setBackupMsg({
        text: `备份已保存到：${data.savedPath}（${Math.round((data.sizeBytes || 0) / 1024)} KB${
          exportIncludeSecrets ? ' · 含 API 密钥' : ' · 已脱敏密钥'
        }）`,
      });
    } catch (err) {
      setBackupMsg({
        text: err instanceof Error ? err.message : '备份失败，请检查文件夹路径是否有写入权限',
        isError: true,
      });
    } finally {
      setExportingDir(false);
    }
  };

  const handleSaveAutoBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingAutoBackup(true);
      setBackupMsg(null);
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_auto_backup',
          enabled: autoBackupEnabled,
          targetDir: autoBackupDir.trim(),
          keepCount: autoBackupKeep,
          includeKbFiles: autoBackupIncludeKb,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.error || '保存自动备份设置失败');
      setBackupInfo((prev) => (prev ? { ...prev, autoBackup: data.autoBackup } : prev));
      setBackupMsg({ text: autoBackupEnabled ? '每日自动备份设置已保存' : '已关闭自动本地备份' });
    } catch (err) {
      setBackupMsg({
        text: err instanceof Error ? err.message : '保存自动备份设置失败',
        isError: true,
      });
    } finally {
      setSavingAutoBackup(false);
    }
  };

  const handleRunAutoBackupNow = async () => {
    try {
      setRunningAutoBackup(true);
      setBackupMsg(null);
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_auto_backup_now' }),
      });
      const data = await res.json();
      if (!res.ok || data?.error) throw new Error(data?.error || '立即备份失败');
      if (data.autoBackup) {
        setBackupInfo((prev) => (prev ? { ...prev, autoBackup: data.autoBackup } : prev));
      }
      setBackupMsg({
        text: `已生成自动备份：${data.savedPath}${
          data.prunedCount > 0 ? `（已自动清理 ${data.prunedCount} 份旧快照）` : ''
        }`,
      });
    } catch (err) {
      setBackupMsg({
        text: err instanceof Error ? err.message : '立即备份失败',
        isError: true,
      });
    } finally {
      setRunningAutoBackup(false);
    }
  };

  const handleCopyDiagnosticReport = async () => {
    try {
      setCopyingDiag(true);
      setBackupMsg(null);
      const res = await fetch('/api/diagnostics', { cache: 'no-store' });
      const data = (await res.json()) as { markdown?: string; error?: string };
      if (!res.ok || !data.markdown) {
        throw new Error(data.error || '生成诊断报告失败');
      }
      await navigator.clipboard.writeText(data.markdown);
      setDiagCopied(true);
      window.setTimeout(() => setDiagCopied(false), 2000);
      setBackupMsg({ text: '脱敏诊断报告已复制到剪贴板（不含任何密钥、激活码或系统用户名）' });
    } catch (err) {
      setBackupMsg({
        text: err instanceof Error ? err.message : '复制诊断报告失败，可尝试直接下载',
        isError: true,
      });
    } finally {
      setCopyingDiag(false);
    }
  };

  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('mode', 'inspect');
      const res = await fetch('/api/backup', { method: 'POST', body: form });
      const data = (await res.json()) as {
        valid?: boolean;
        dbSizeBytes?: number;
        assetsCount?: number;
        kbFilesCount?: number;
        secretsIncluded?: boolean;
        manifest?: {
          createdAt?: string;
          counts?: { tasks?: number; notes?: number; ideas?: number; sessions?: number };
        };
        error?: string;
      };
      if (!res.ok || !data.valid) {
        throw new Error(data.error || '备份文件校验失败，请确认是有效的 .newmind-backup.zip');
      }
      const kbSize = Math.max(1, Math.round((data.dbSizeBytes || 0) / 1024));
      const counts = data.manifest?.counts;
      const countText = counts
        ? `待办 ${counts.tasks ?? 0} 条 · 笔记 ${counts.notes ?? 0} 篇${
            counts.ideas !== undefined ? ` · 灵感 ${counts.ideas} 张` : ''
          } · 会话 ${counts.sessions ?? 0} 条`
        : `数据库 ${kbSize} KB`;
      const kbText = data.kbFilesCount ? ` · 知识库原文档 ${data.kbFilesCount} 个` : '';
      const secretNote = data.secretsIncluded
        ? '备份含模型 API 密钥，恢复后将自动以本机密钥重新加密。'
        : '该备份已默认脱敏模型 API 密钥，恢复后按需重新填写即可。';
      setPendingRestore({
        file,
        summary: `已通过完整性校验（${countText}，笔记附件 ${data.assetsCount ?? 0} 个${kbText}）。${secretNote} 恢复前会自动留存当前数据库副本，覆盖后将刷新页面生效。`,
      });
    } catch (err) {
      setBackupMsg({
        text: err instanceof Error ? err.message : '读取备份文件失败',
        isError: true,
      });
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    setRestoringBackup(true);
    setBackupMsg(null);
    try {
      const form = new FormData();
      form.append('file', pendingRestore.file);
      form.append('mode', 'restore');
      const res = await fetch('/api/backup', { method: 'POST', body: form });
      const data = (await res.json()) as {
        ok?: boolean;
        restoredAssets?: number;
        restoredKbFiles?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '恢复备份失败');
      }
      setPendingRestore(null);
      notifyLicenseChanged();
      setBackupMsg({
        text: `备份已成功恢复（笔记附件 ${data.restoredAssets ?? 0} 个${
          data.restoredKbFiles ? ` · 知识库原文档 ${data.restoredKbFiles} 个` : ''
        }），正在刷新页面...`,
      });
      window.setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setPendingRestore(null);
      setBackupMsg({
        text: err instanceof Error ? err.message : '恢复备份失败，请稍后重试',
        isError: true,
      });
    } finally {
      setRestoringBackup(false);
    }
  };

  const currentTabMeta = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0];

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* 左侧精简 4 项分区导航 */}
      <aside className="w-[184px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--surface-inspector)]/85 flex flex-col justify-between p-3 select-none">
        <nav className="space-y-1">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const hasDot = tab.id === 'updates' && Boolean(availableVersion);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`w-full flex items-center gap-2.5 h-[34px] rounded-[var(--radius-sm)] px-2.5 text-[13px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                    : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-gray-900 icon-active' : 'text-gray-400'
                  }`}
                />
                <span className="flex-1 truncate text-left">{tab.label}</span>
                {hasDot && <span className="h-1.5 w-1.5 rounded-full bg-[var(--apple-green)] shrink-0" />}
              </button>
            );
          })}
        </nav>

        <div className="px-2.5 pt-3 border-t border-[var(--border-hairline)]">
          {availableVersion ? (
            <button
              type="button"
              onClick={() => openAppUpdater(false)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--apple-green-soft)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--apple-green)] hover:opacity-85 transition-opacity cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--apple-green)]" />
              可更新 v{availableVersion}
            </button>
          ) : (
            <span className="font-mono text-[11px] text-gray-400">NewMind v{appVersion}</span>
          )}
        </div>
      </aside>

      {/* 右侧内容区 */}
      <div className="flex-1 min-w-0 overflow-y-auto px-6 py-6">
        <div className="mb-5">
          <h3 className="text-[16px] font-semibold tracking-[-0.018em] text-gray-900">
            {currentTabMeta.label}
          </h3>
          <p className="text-[12px] text-gray-400 mt-1">{currentTabMeta.hint}</p>
        </div>

        <div className="space-y-5 pb-6">
          {activeTab === 'models' && <ModelPoolSettingsCard />}

          {activeTab === 'license' && (
            <section className="apple-card p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
                    NewMind Pro 授权
                  </h2>
                  <p className="text-[12px] text-gray-400 mt-0.5">
                    一次购买永久使用，无需联网验证，解锁全部笔记、知识库与上下文功能
                  </p>
                </div>
                {licenseStatus?.licensed ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--apple-green-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--apple-green)]">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    永久正式版 Pro
                  </span>
                ) : licenseStatus?.trialState === 'active' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--apple-orange-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--apple-orange)]">
                    14 天试用中 · 剩 {licenseStatus.trialDaysRemaining} 天
                  </span>
                ) : licenseStatus?.trialState === 'expired' ? (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--apple-red-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--apple-red)]">
                    试用已结束（仅可查看和导出）
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-gray-500">
                    免费版（可开启 14 天试用）
                  </span>
                )}
              </div>

              {licenseStatus?.licensed ? (
                <div className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1 text-[13px]">
                    <div className="font-semibold text-gray-900">
                      授权持有人：{licenseStatus.holder}
                    </div>
                    <div className="text-[12px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                      {licenseStatus.order && <span>订单：{licenseStatus.order}</span>}
                      {licenseStatus.issuedAt && <span>发放日期：{licenseStatus.issuedAt}</span>}
                      {licenseStatus.maskedKey && <span>激活码：{licenseStatus.maskedKey}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={licenseBusy}
                    onClick={() => setConfirmUnbindOpen(true)}
                    className="apple-btn-secondary h-8 px-3 text-[13px] cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    解绑本机
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {licenseStatus?.trialState === 'not_started' && (
                    <div className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-[13px] text-gray-600">
                        免费体验 <strong className="text-gray-900">14 天全部功能</strong>
                        ，无需注册，到期后数据仍可随时导出。
                      </div>
                      <button
                        type="button"
                        disabled={licenseBusy}
                        onClick={() => void handleStartTrial()}
                        className="apple-btn-secondary h-8 px-3 text-[13px] shrink-0 cursor-pointer"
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
                        placeholder="输入激活码（NMPRO- 开头）"
                        className="apple-input h-9 pl-9 pr-3 font-mono text-[13px]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={licenseBusy}
                      className="apple-btn-primary h-9 px-4 text-[13px] shrink-0 cursor-pointer"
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
                  className={`rounded-[var(--radius-md)] px-3.5 py-2.5 text-[13px] ${
                    licenseMsg.isError
                      ? 'bg-[var(--apple-red-soft)] text-[var(--apple-red)] border border-[var(--apple-red)]/25'
                      : 'bg-[var(--apple-green-soft)] text-[var(--apple-green)] border border-[var(--apple-green)]/25'
                  }`}
                >
                  {licenseMsg.text}
                </div>
              )}
            </section>
          )}

          {activeTab === 'backup' && (
            <div className="space-y-5">
              <section className="apple-card p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
                      本地数据备份与恢复
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
                      将待办、笔记、灵感白板、会话记录与附件打包为{' '}
                      <code className="font-mono">.zip</code> 快照。默认自动剔除第三方大模型 API
                      密钥，可安全存至网盘；请勿直接用网盘同步活跃数据库目录。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input
                      ref={restoreInputRef}
                      type="file"
                      accept=".zip,application/zip"
                      className="hidden"
                      onChange={(e) => void handleSelectRestoreFile(e)}
                    />
                    <button
                      type="button"
                      disabled={restoringBackup}
                      onClick={() => restoreInputRef.current?.click()}
                      className="apple-btn-secondary h-9 px-3.5 text-[13px] cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      从备份恢复
                    </button>
                    <a
                      href={`/api/backup?download=1${exportIncludeKb ? '&includeKb=1' : ''}${
                        exportIncludeSecrets ? '&includeSecrets=1' : ''
                      }`}
                      download
                      className="apple-btn-primary h-9 px-3.5 text-[13px]"
                    >
                      <HardDriveDownload className="h-3.5 w-3.5" />
                      下载备份 (.zip)
                    </a>
                  </div>
                </div>

                {backupInfo && (
                  <div className="rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/70 p-4 text-[12px] font-mono text-gray-500 space-y-1">
                    <div className="truncate">数据位置：{backupInfo.dbPath}</div>
                    <div>
                      数据库：{Math.max(1, Math.round(backupInfo.dbSizeBytes / 1024))} KB · 笔记附件：
                      {backupInfo.assetsCount} 个 · 知识库原文档：{backupInfo.kbFilesCount ?? 0} 个
                      {backupInfo.kbFilesSizeBytes
                        ? ` (${Math.max(1, Math.round(backupInfo.kbFilesSizeBytes / 1024 / 1024))} MB)`
                        : ''}
                    </div>
                  </div>
                )}

                <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/50 p-3.5">
                  <label className="flex items-start gap-2.5 text-[13px] text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exportIncludeKb}
                      onChange={(e) => setExportIncludeKb(e.target.checked)}
                      className="mt-0.5 rounded border-gray-300"
                    />
                    <span>
                      <span className="font-medium text-gray-900">包含知识库原文档（完整归档）</span>
                      <span className="block text-[12px] text-gray-400">
                        一并打包已上传的 PDF / Word / Markdown 原文件（体积较大，恢复后索引按需自动重建）
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 text-[13px] text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exportIncludeSecrets}
                      onChange={(e) => setExportIncludeSecrets(e.target.checked)}
                      className="mt-0.5 rounded border-gray-300"
                    />
                    <span>
                      <span className="font-medium text-gray-900">包含 AI 模型 API 密钥</span>
                      <span className="block text-[12px] text-gray-400">
                        {exportIncludeSecrets
                          ? '注意：备份文件将包含可移植的 API 密钥，仅建议本人离线换机使用，勿上传公共网盘'
                          : '默认关闭（推荐）：导出的备份包不含任何大模型 API 密钥，存网盘零泄露风险'}
                      </span>
                    </span>
                  </label>
                </div>

                <form
                  onSubmit={handleExportToArchiveDir}
                  className="space-y-2.5 border-t border-[var(--border-hairline)] pt-4"
                >
                  <label className="block text-[13px] font-medium text-gray-700">
                    立即备份到指定文件夹（如网盘同步目录）
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      value={archiveDir}
                      onChange={(e) => setArchiveDir(e.target.value)}
                      placeholder="输入备份文件夹路径，例如 ~/Desktop/NewMind备份"
                      className="apple-input h-9 flex-1 font-mono text-[12px]"
                    />
                    <button
                      type="submit"
                      disabled={exportingDir || !archiveDir.trim()}
                      className="apple-btn-secondary h-9 px-4 text-[13px] shrink-0 cursor-pointer"
                    >
                      {exportingDir ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <HardDriveDownload className="h-3.5 w-3.5" />
                      )}
                      备份到这里
                    </button>
                  </div>
                </form>

                {backupMsg && (
                  <div
                    className={`rounded-[var(--radius-md)] px-3.5 py-2.5 text-[13px] ${
                      backupMsg.isError
                        ? 'bg-[var(--apple-red-soft)] text-[var(--apple-red)] border border-[var(--apple-red)]/25'
                        : 'bg-[var(--apple-green-soft)] text-[var(--apple-green)] border border-[var(--apple-green)]/25'
                    }`}
                  >
                    {backupMsg.text}
                  </div>
                )}
              </section>

              <section className="apple-card p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
                      每日自动本地备份
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-1">
                      仅在数据有变更时每 24 小时静默生成一份脱敏快照（永不含 API 密钥），自动清理超出份数的旧备份。
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-[13px] font-medium text-gray-700 shrink-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoBackupEnabled}
                      onChange={(e) => setAutoBackupEnabled(e.target.checked)}
                      className="rounded border-gray-300"
                    />
                    启用自动备份
                  </label>
                </div>

                <form onSubmit={handleSaveAutoBackup} className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2 space-y-1">
                      <label className="block text-[12px] font-medium text-gray-600">
                        自动归档目录（留空使用默认目录）
                      </label>
                      <input
                        value={autoBackupDir}
                        onChange={(e) => setAutoBackupDir(e.target.value)}
                        placeholder={backupInfo?.autoBackup?.defaultDir || '~/NewMind-Backups'}
                        className="apple-input h-9 w-full font-mono text-[12px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[12px] font-medium text-gray-600">
                        保留最近份数
                      </label>
                      <select
                        value={autoBackupKeep}
                        onChange={(e) => setAutoBackupKeep(Number(e.target.value))}
                        className="apple-input h-9 w-full text-[13px]"
                      >
                        <option value={3}>最近 3 份</option>
                        <option value={7}>最近 7 份（推荐）</option>
                        <option value={14}>最近 14 份</option>
                        <option value={30}>最近 30 份</option>
                      </select>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-[12px] text-gray-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoBackupIncludeKb}
                      onChange={(e) => setAutoBackupIncludeKb(e.target.checked)}
                      className="rounded border-gray-300"
                    />
                    自动备份时一并包含知识库原文档
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="text-[12px] text-gray-400">
                      {backupInfo?.autoBackup?.lastBackupAt
                        ? `上次自动备份：${new Date(backupInfo.autoBackup.lastBackupAt).toLocaleString('zh-CN')}`
                        : '尚未执行过自动备份'}
                      {backupInfo?.autoBackup?.lastError ? (
                        <span className="ml-2 text-[var(--apple-red)]">
                          （上次失败：{backupInfo.autoBackup.lastError}）
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={runningAutoBackup}
                        onClick={() => void handleRunAutoBackupNow()}
                        className="apple-btn-secondary h-8 px-3 text-[12px] cursor-pointer"
                      >
                        {runningAutoBackup ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <HardDriveDownload className="h-3.5 w-3.5" />
                        )}
                        立即执行一次
                      </button>
                      <button
                        type="submit"
                        disabled={savingAutoBackup}
                        className="apple-btn-primary h-8 px-3.5 text-[12px] cursor-pointer"
                      >
                        {savingAutoBackup ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        保存自动备份设置
                      </button>
                    </div>
                  </div>
                </form>
              </section>

              <section className="apple-card p-6 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[14px] font-semibold tracking-[-0.012em] text-gray-900">
                      环境诊断报告（售后排障）
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
                      自动收集版本号、数据库健康度、模型槽位名与知识库引擎状态，并自动脱敏所有 API 密钥、激活码与本机用户名，可安全发给客服排查问题。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={copyingDiag}
                      onClick={() => void handleCopyDiagnosticReport()}
                      className="apple-btn-secondary h-8 px-3 text-[12px] cursor-pointer"
                    >
                      {copyingDiag ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : diagCopied ? (
                        <Check className="h-3.5 w-3.5 text-[var(--apple-green)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {diagCopied ? '已复制' : '复制诊断报告'}
                    </button>
                    <a
                      href="/api/diagnostics?download=1"
                      download
                      className="apple-btn-secondary h-8 px-3 text-[12px]"
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      下载 (.md)
                    </a>
                  </div>
                </div>
              </section>
            </div>
          )}

          {activeTab === 'updates' && <UpdateSettingsCard />}
        </div>
      </div>

      <ConfirmDialog
        open={confirmUnbindOpen}
        title="确定在本机解绑激活码？"
        description="解绑后本机将退回免费状态（笔记与知识库仍可导出）。如需恢复，可随时重新输入激活码。"
        confirmLabel="确认解绑"
        destructive
        busy={licenseBusy}
        onCancel={() => {
          if (!licenseBusy) setConfirmUnbindOpen(false);
        }}
        onConfirm={() => void handleDeactivateLicense()}
      />

      <ConfirmDialog
        open={Boolean(pendingRestore)}
        title="确定从备份恢复本地数据？"
        description={pendingRestore?.summary || ''}
        confirmLabel="确认覆盖恢复"
        destructive
        busy={restoringBackup}
        onCancel={() => {
          if (!restoringBackup) setPendingRestore(null);
        }}
        onConfirm={() => void handleConfirmRestore()}
      />
    </div>
  );
}
