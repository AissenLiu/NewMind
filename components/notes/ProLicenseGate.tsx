'use client';

import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FolderTree,
  HardDriveDownload,
  KeyRound,
  Link2,
  Loader2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';

const PRO_HIGHLIGHTS = [
  {
    icon: FolderTree,
    title: '专注写作笔记',
    desc: '多级文件夹整理、所见即所得排版与悬浮大纲，安静记下每个想法',
  },
  {
    icon: Sparkles,
    title: '灵感白板（手绘 + 思维）',
    desc: '自由手绘草图与专业架构流程图双向切换，内置对话生图与版本快照',
  },
  {
    icon: Link2,
    title: '知识库与 AI 连接',
    desc: '导入文档离线问答，并通过本地 MCP 把待办、笔记、白板与资料开放给常用 AI',
  },
  {
    icon: ShieldCheck,
    title: '数据留在本地',
    desc: '内容始终保存在你的电脑里，支持按内容控制权限、随时暂停连接与完整导出',
  },
];

export type ProHighlightItem = {
  icon: typeof FolderTree;
  title: string;
  desc: string;
};

type ProLicenseGateProps = {
  existingNoteCount?: number;
  title?: string;
  description?: string;
  highlights?: ProHighlightItem[];
  onActivated: (status: LicenseStatus) => void;
};

export default function ProLicenseGate({
  existingNoteCount = 0,
  title = '开启 NewMind Pro',
  description = '一次买断，无需注册和订阅。可先免费试用 14 天，到期后你的数据依然完整可读、随时导出。',
  highlights = PRO_HIGHLIGHTS,
  onActivated,
}: ProLicenseGateProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [startingTrial, setStartingTrial] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<LicenseStatus | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/license')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setCurrentStatus(d as LicenseStatus);
      })
      .catch(() => {});
  }, []);

  const handleStartTrial = async () => {
    try {
      setStartingTrial(true);
      setError('');
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start_trial' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '开启试用失败');
      onActivated(data as LicenseStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : '开启试用失败');
    } finally {
      setStartingTrial(false);
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = licenseKey.trim();
    if (!cleaned) {
      setError('请先粘贴你的 NewMind Pro 激活码');
      return;
    }
    try {
      setSubmitting(true);
      setError('');
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: cleaned }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || '激活失败，请检查激活码');
      }
      onActivated(data as LicenseStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : '激活失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const isExpired = currentStatus?.trialState === 'expired';
  const canStartTrial = !currentStatus || currentStatus.trialState === 'not_started';

  return (
    <div
      data-tauri-drag-region
      className="flex h-full w-full flex-col items-center overflow-y-auto bg-[var(--surface-canvas)] p-6"
    >
      <div className="apple-card my-auto w-full max-w-[780px] shrink-0 overflow-hidden p-7 sm:p-9">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] border border-[var(--border-hairline)] px-2.5 py-1 text-[11px] font-semibold text-gray-700">
              <Sparkles className="h-3 w-3" />
              NewMind Pro
            </span>
            <h1 className="mt-2.5 text-[22px] font-bold tracking-[-0.02em] text-gray-900">
              {isExpired ? '14 天免费试用已结束' : title}
            </h1>
            <p className="mt-1.5 max-w-xl text-[13px] leading-6 text-gray-500">
              {isExpired
                ? '免费功能（今日待办、专注计时与小组件）永久可用；你的笔记、灵感白板和知识库内容仍完整留在本地，随时可浏览或一键导出。输入激活码即可恢复全部编辑能力。'
                : description}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-2.5 text-right">
            <div className="text-[11px] text-gray-400">早鸟买断价</div>
            <div className="mt-0.5 flex items-baseline justify-end gap-1.5">
              <span className="text-[22px] font-bold tabular-nums text-gray-900">¥99</span>
              <span className="text-[12px] text-gray-400 line-through">¥199</span>
            </div>
          </div>
        </div>

        {/* 主动触发式 14 天免费试用横幅（未开启时高亮呈现） */}
        {canStartTrial && (
          <div className="mt-5 rounded-xl border border-gray-900/15 bg-[var(--surface-inspector)] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-gray-900">
                <Clock className="h-3.5 w-3.5 text-gray-500" />
                先免费试用 14 天
              </div>
              <p className="text-[11.5px] text-gray-500">
                无需注册、无需绑卡，也不必先配置 AI 密钥——开启后即可完整体验离线白纸笔记、6 张示例灵感白板与知识库。
              </p>
            </div>
            <button
              type="button"
              disabled={startingTrial}
              onClick={handleStartTrial}
              className="apple-btn-primary h-9 px-4 text-[12.5px] shrink-0"
            >
              {startingTrial ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              开始 14 天免费试用
            </button>
          </div>
        )}

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {highlights.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="flex items-start gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3.5"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-elevated)] border border-[var(--border-hairline)] text-gray-700">
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-gray-900">{item.title}</div>
                  <p className="mt-0.5 text-[11.5px] leading-5 text-gray-500">{item.desc}</p>
                </div>
              </div>
            );
          })}
        </div>

        <form onSubmit={handleActivate} className="mt-6 space-y-3">
          <label className="block text-[12px] font-medium text-gray-700">
            已有激活码？输入后永久解锁
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                value={licenseKey}
                onChange={(e) => {
                  setLicenseKey(e.target.value);
                  if (error) setError('');
                }}
                placeholder="粘贴 NMPRO-... 激活码"
                className="apple-input h-10 pl-9 pr-3 font-mono text-[12.5px]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="apple-btn-secondary h-10 shrink-0 px-5 text-[13px] font-medium"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              立即激活
            </button>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200/70 bg-red-50 px-3.5 py-2 text-[12px] text-red-600">
              {error}
            </div>
          )}
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4 text-[12px] text-gray-500">
          <a
            href="https://wzyp.cn/item/h45d2l"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-gray-800 hover:underline"
          >
            获取永久激活码
            <ExternalLink className="h-3.5 w-3.5" />
          </a>

          <div className="flex items-center gap-2 flex-wrap">
            <a
              href="/api/backup?download=1"
              download
              className="apple-btn-secondary h-8 px-3 text-[11.5px]"
            >
              <HardDriveDownload className="h-3.5 w-3.5" />
              导出全部数据备份
            </a>
            {!canStartTrial && existingNoteCount > 0 && (
              <a
                href="/api/notes/export"
                download
                className="apple-btn-secondary h-8 px-3 text-[11.5px]"
              >
                <Download className="h-3.5 w-3.5" />
                导出 {existingNoteCount} 篇笔记
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
