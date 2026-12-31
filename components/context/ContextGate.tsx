'use client';

import { useEffect, useState } from 'react';
import {
  Activity,
  FileCode2,
  Layers,
  Loader2,
  MessageSquare,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';
import { fetchJsonCached, peekClientCache, setClientCache } from '@/lib/client-cache';
import ProLicenseGate, { type ProHighlightItem } from '@/components/notes/ProLicenseGate';

const CONTEXT_HIGHLIGHTS: ProHighlightItem[] = [
  {
    icon: MessageSquare,
    title: '自动汇总多端 AI 对话',
    desc: '自动收集 Claude Code、Cursor、Codex 等本机对话，随时回顾，不修改原文件',
  },
  {
    icon: Layers,
    title: '让外部 AI 读懂你的本地资料',
    desc: '打通待办、笔记、灵感白板、知识库与历史对话，新开对话不必重复交代背景',
  },
  {
    icon: FileCode2,
    title: '复制一句话即可接入',
    desc: '无需手动改配置，把连接说明发给 AI 工具，它就能自己连好',
  },
  {
    icon: Wand2,
    title: '访问权限与隐私保护',
    desc: '随时一键暂停或限制可见范围，密码、密钥与隐私笔记自动隐藏保护',
  },
  {
    icon: Activity,
    title: '访问记录一目了然',
    desc: '清楚查看外部 AI 最近搜过什么、引用了哪些笔记和资料',
  },
  {
    icon: Sparkles,
    title: '一次买断，永久使用',
    desc: '含 14 天免费试用，解锁笔记、灵感白板、本地知识库与上下文全部功能',
  },
];

export default function ContextGate({ children }: { children: React.ReactNode }) {
  const cachedLicense = peekClientCache<LicenseStatus>('/api/license');
  const [loading, setLoading] = useState(!cachedLicense);
  const [license, setLicense] = useState<LicenseStatus | null>(cachedLicense);
  const [previewCount, setPreviewCount] = useState(0);

  useEffect(() => {
    let active = true;
    fetchJsonCached<LicenseStatus>('/api/license', 60_000)
      .then((lic) => {
        if (!active) return;
        setLicense(lic);
        setLoading(false);
        // 仅在未激活 Pro 时按需拉取本机对话预览数，已激活 Pro 彻底跳过 500ms 扫盘
        if (!lic?.active) {
          void fetchJsonCached<{ localPreview?: { totalFound?: number } }>(
            '/api/brain/overview?preview=1',
            30_000
          ).then((ov) => {
            if (!active || !ov) return;
            setPreviewCount(Number(ov?.localPreview?.totalFound || 0));
          });
        }
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!license?.active) {
    const desc =
      previewCount > 0
        ? `已在电脑中发现 ${previewCount} 段历史 AI 对话。开启 NewMind Pro 后，可将待办、笔记、灵感白板、知识库与历史对话安全开放给常用外部 AI。`
        : '开启上下文，让 Claude Code、Cursor 等外部 AI 直接读懂并协同你的待办、笔记、灵感白板与本地资料。';

    return (
      <ProLicenseGate
        title="开启 NewMind 上下文"
        description={desc}
        highlights={CONTEXT_HIGHLIGHTS}
        onActivated={(next) => {
          setClientCache('/api/license', next, 60_000);
          setLicense(next);
        }}
      />
    );
  }

  return <>{children}</>;
}
