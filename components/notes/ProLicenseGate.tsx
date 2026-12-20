'use client';

import { useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderTree,
  KeyRound,
  Link2,
  Loader2,
  Network,
  Sparkles,
} from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';

const PRO_HIGHLIGHTS = [
  {
    icon: FolderTree,
    title: '多级文件夹树与多标签页',
    desc: '自由拖拽整理目录层级，同时打开多篇笔记沉浸写作',
  },
  {
    icon: Sparkles,
    title: 'Obsidian 风格实时预览',
    desc: 'CodeMirror 6 内核，光标行显源码、其余行实时渲染与交互复选框',
  },
  {
    icon: Link2,
    title: '[[双向链接]] 与反向链接',
    desc: '输入 [[ 自动补全、一键新建关联笔记、重命名自动同步内链',
  },
  {
    icon: Network,
    title: '全局 & 局部知识关系图谱',
    desc: '交互式力导向画布直观浏览知识脉络与隐藏联系',
  },
  {
    icon: CalendarDays,
    title: '今日日记与当日待办联动',
    desc: '一键生成当日日记并实时同步 NewMind 待办与 AI 笔记助手',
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
  title = '激活 Obsidian 风格笔记与本地知识库',
  description = '一次买断、离线签名验证，无需登录云端账号。激活后同步解锁双链笔记与 WeKnora 本地知识库（含 MCP 外部 Agent 读写）。',
  highlights = PRO_HIGHLIGHTS,
  onActivated,
}: ProLicenseGateProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = licenseKey.trim();
    if (!cleaned) {
      setError('请先粘贴您的 NewMind Pro 激活码');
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

  return (
    <div className="flex h-full w-full flex-col items-center overflow-y-auto bg-[var(--surface-canvas)] p-6">
      <div className="apple-card my-auto w-full max-w-[780px] shrink-0 overflow-hidden p-7 sm:p-9">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/10 px-2.5 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
              <Sparkles className="h-3 w-3" />
              NewMind Pro 专属模块
            </span>
            <h1 className="mt-2.5 text-[22px] font-bold tracking-[-0.02em] text-gray-900">
              {title}
            </h1>
            <p className="mt-1.5 max-w-xl text-[13px] leading-6 text-gray-500">
              {description}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-2.5 text-right">
            <div className="text-[11px] text-gray-400">早鸟买断价</div>
            <div className="mt-0.5 flex items-baseline justify-end gap-1.5">
              <span className="text-[22px] font-bold tabular-nums text-gray-900">¥69</span>
              <span className="text-[12px] text-gray-400 line-through">¥129</span>
            </div>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {highlights.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="flex items-start gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)] p-3.5"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-elevated)] border border-[var(--border-hairline)] text-indigo-600 dark:text-indigo-400">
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
            输入您的 NewMind Pro 激活码（以 <code className="rounded bg-[var(--surface-subtle)] px-1 font-mono">NMPRO-</code> 开头）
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
              className="apple-btn-primary h-10 shrink-0 px-5 text-[13px]"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              立即离线激活
            </button>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200/70 bg-red-50 px-3.5 py-2 text-[12px] text-red-600">
              {error}
            </div>
          )}
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4 text-[12px] text-gray-500">
          <div className="flex flex-wrap items-center gap-3">
            <a
              href="https://wzyp.cn/item/h45d2l"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              前往发卡网购买激活码（自动秒发）
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          {existingNoteCount > 0 && (
            <a
              href="/api/notes/export"
              download
              className="apple-btn-secondary h-8 px-3 text-[11.5px]"
            >
              <Download className="h-3.5 w-3.5" />
              导出本地已有 {existingNoteCount} 篇笔记备份 (.zip)
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
