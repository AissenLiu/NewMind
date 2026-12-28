'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Database,
  FileSearch,
  FileText,
  Lock,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';
import ProLicenseGate, { type ProHighlightItem } from '@/components/notes/ProLicenseGate';
import KnowledgeWorkspace from '@/components/knowledge/KnowledgeWorkspace';
import { LICENSE_CHANGED_EVENT } from '@/components/settings/SettingsContent';
import { openSettingsModal } from '@/components/settings/SettingsModal';

const KB_PRO_HIGHLIGHTS: ProHighlightItem[] = [
  {
    icon: Database,
    title: '内置本地智能搜索',
    desc: '无需额外配置，支持关键词与语义智能搜索，资料完全留在本地',
  },
  {
    icon: FileText,
    title: '多格式文档离线整理',
    desc: '支持 PDF、Word、Excel、PPT、文本文档与网页链接直接导入阅读',
  },
  {
    icon: Bot,
    title: '无缝连接外部 AI 助手',
    desc: 'Claude Code、Cursor 等常用 AI 助手可直接查找并阅读你授权的资料',
  },
  {
    icon: Lock,
    title: '清晰直观的隐私控制',
    desc: '每个知识库一键开关「允许 AI 检索」，私密资料仅自己可见',
  },
  {
    icon: RefreshCw,
    title: '自动整理 Wiki 与知识图谱',
    desc: '将零散文档自动整理为结构化词条与知识图谱，方便回顾与理解',
  },
  {
    icon: FileSearch,
    title: '资料搜索与带引用问答',
    desc: '随时按关键词直查原文段落，或结合 AI 生成带出处引用的总结回答',
  },
];

export default function KnowledgePageClient() {
  const [loading, setLoading] = useState(true);
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [readOnlyBrowse, setReadOnlyBrowse] = useState(false);

  const loadLicense = useCallback(async () => {
    try {
      const res = await fetch('/api/license', { cache: 'no-store' });
      const data = res.ok ? ((await res.json()) as LicenseStatus) : null;
      setLicense(data);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLicense();
    const onLicenseChanged = () => {
      void loadLicense();
    };
    window.addEventListener(LICENSE_CHANGED_EVENT, onLicenseChanged);
    return () => {
      window.removeEventListener(LICENSE_CHANGED_EVENT, onLicenseChanged);
    };
  }, [loadLicense]);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!license?.active) {
    if (license?.readOnlyFallback && readOnlyBrowse) {
      return (
        <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--surface-canvas)]">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--apple-orange-soft)] px-4 py-2 text-[12px] text-[var(--apple-orange)]">
            <span>
              14 天试用已到期，当前为只读保护模式：可查阅已有知识库与文档，上传与修改需激活 NewMind Pro。
            </span>
            <button
              type="button"
              onClick={() => openSettingsModal('license')}
              className="apple-btn-primary h-7 px-2.5 text-[11.5px] cursor-pointer"
            >
              激活 Pro
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <KnowledgeWorkspace />
          </div>
        </div>
      );
    }

    return (
      <div className="relative h-full w-full">
        <ProLicenseGate
          title="激活本地知识库与 AI 资料问答"
          description="专为本地优先打造的个人资料库。一次买断离线激活，同步解锁笔记、本地知识库与 AI 连接全套能力。"
          highlights={KB_PRO_HIGHLIGHTS}
          onActivated={(next) => setLicense(next)}
        />
        {license?.readOnlyFallback && (
          <div className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2">
            <button
              type="button"
              onClick={() => setReadOnlyBrowse(true)}
              className="apple-btn-secondary h-9 px-4 text-[12.5px] shadow-md cursor-pointer"
            >
              以只读模式浏览已有知识库
            </button>
          </div>
        )}
      </div>
    );
  }

  return <KnowledgeWorkspace />;
}
