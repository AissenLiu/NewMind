'use client';

import { useEffect, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FolderTree,
  HardDriveDownload,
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
    title: 'Obsidian 风格双链笔记',
    desc: '多级文件夹树、CodeMirror 6 实时预览、[[双向链接]] 与关系图谱，本地实时可搜',
  },
  {
    icon: Sparkles,
    title: '本地知识库 · 百科与图谱',
    desc: '支持 PDF / Office / Markdown / 网页解析、向量混合检索，并内置自动百科与实体关系图谱',
  },
  {
    icon: Network,
    title: '四源统一 Context MCP 出口',
    desc: '聚合待办、笔记、知识库与 14 端本机 AI 对话原文，纯本地 SQLite FTS5 0 Token 毫秒检索',
  },
  {
    icon: Link2,
    title: '一句话接入全部外部 AI',
    desc: '复制提示词即可接入 Claude Code / Cursor / Antigravity / Codex，免改配置文件',
  },
  {
    icon: CalendarDays,
    title: '100% 本地优先 + 权限与脱敏防线',
    desc: '全局只读 / 熔断 / 项目隔离 + 密钥硬拦截与隐私标签屏蔽，数据始终留在你的电脑',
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
  title = '开启 NewMind Pro 一体化第二大脑',
  description = '一次买断、离线签名验证，无需账号与云端订阅。支持先免费体验 14 天全功能，到期数据永久可读可导出，绝不绑架你的知识。',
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

  const isExpired = currentStatus?.trialState === 'expired';
  const canStartTrial = !currentStatus || currentStatus.trialState === 'not_started';

  return (
    <div className="flex h-full w-full flex-col items-center overflow-y-auto bg-[var(--surface-canvas)] p-6">
      <div className="apple-card my-auto w-full max-w-[780px] shrink-0 overflow-hidden p-7 sm:p-9">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] border border-[var(--border-hairline)] px-2.5 py-1 text-[11px] font-semibold text-gray-700">
              <Sparkles className="h-3 w-3" />
              NewMind v3.0 Pro
            </span>
            <h1 className="mt-2.5 text-[22px] font-bold tracking-[-0.02em] text-gray-900">
              {isExpired ? '14 天全功能试用已结束' : title}
            </h1>
            <p className="mt-1.5 max-w-xl text-[13px] leading-6 text-gray-500">
              {isExpired
                ? '后台自动入湖与跨层 MCP 召回已安全暂停。你的全部笔记、记忆与资料仍完整保存在本机，可随时一键导出整库快照备份；输入 NMPRO- 离线激活码即刻原地无损恢复。'
                : description}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-2.5 text-right">
            <div className="text-[11px] text-gray-400">v3.0 早鸟买断价</div>
            <div className="mt-0.5 flex items-baseline justify-end gap-1.5">
              <span className="text-[22px] font-bold tabular-nums text-gray-900">¥99</span>
              <span className="text-[12px] text-gray-400 line-through">¥199</span>
            </div>
          </div>
        </div>

        {/* 主动触发式 14 天全功能试用横幅（未开启时高亮呈现） */}
        {canStartTrial && (
          <div className="mt-5 rounded-xl border border-gray-900/15 dark:border-white/15 bg-[var(--surface-inspector)] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-gray-900">
                <Clock className="h-3.5 w-3.5 text-gray-500" />
                先深度自用 14 天，顺手再决定买断
              </div>
              <p className="text-[11.5px] text-gray-500">
                无需注册、无需绑卡，仅在你点击右侧按钮后开始计时；到期绝不锁死数据，支持完整导出。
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
              免费开启 14 天全功能试用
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
            已有激活码？输入 <code className="rounded bg-[var(--surface-subtle)] px-1 font-mono">NMPRO-</code> 离线激活码永久解锁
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
          <a
            href="https://wzyp.cn/item/h45d2l"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-gray-800 hover:underline"
          >
            前往获取永久买断激活码（自动秒发）
            <ExternalLink className="h-3.5 w-3.5" />
          </a>

          <div className="flex items-center gap-2 flex-wrap">
            <a
              href="/api/backup?download=1"
              download
              className="apple-btn-secondary h-8 px-3 text-[11.5px]"
            >
              <HardDriveDownload className="h-3.5 w-3.5" />
              导出整库快照 (.zip)
            </a>
            {existingNoteCount > 0 && (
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
