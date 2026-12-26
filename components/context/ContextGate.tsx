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
    title: '自动收集本机多端 AI 对话',
    desc: '只读整理 Claude Code、Cursor、Codex、Antigravity 等本机聊天记录，随时可查、绝不修改原文件',
  },
  {
    icon: Layers,
    title: '让所有外部 AI 读懂你的本地资料',
    desc: '将待办、笔记、知识库与历史 AI 对话安全连通，新开对话也不必重复介绍背景',
  },
  {
    icon: FileCode2,
    title: '一句话轻松接入外部 AI',
    desc: '无需手动改配置文件，复制一段话发给你的 AI 助手即可自动完成连接',
  },
  {
    icon: Wand2,
    title: '直观的访问权限与隐私保护',
    desc: '随时一键暂停或按内容控制开放范围，密码、密钥与隐私标签内容自动拦截保护',
  },
  {
    icon: Activity,
    title: '透明的访问记录',
    desc: '清楚看到外部 AI 最近查过什么、参考了哪些笔记和资料，一切尽在掌控',
  },
  {
    icon: Sparkles,
    title: '一次买断解锁全部 Pro 能力',
    desc: '含 14 天免费全功能试用，买断后永久拥有笔记、本地知识库与 AI 连接全套功能',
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
        ? `已在你的电脑检测到 ${previewCount} 段历史 AI 对话。激活 NewMind Pro 即可开启 AI 连接，把待办、笔记、知识库与历史对话安全开放给你常用的外部 AI。`
        : '一次买断、离线激活。开启 AI 连接，让 Claude Code、Cursor 等外部 AI 直接读懂你的待办、笔记与资料。';

    return (
      <ProLicenseGate
        title="开启 NewMind AI 连接"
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
