'use client';

import { useEffect, useState } from 'react';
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

const KB_PRO_HIGHLIGHTS: ProHighlightItem[] = [
  {
    icon: Database,
    title: '内置本地智能检索引擎',
    desc: '零外部依赖，本地全文与语义混合搜索，资料完全留在你的电脑里',
  },
  {
    icon: FileText,
    title: '多格式离线文档解析与管理',
    desc: '支持 PDF、Word、Excel、PPT、Markdown、TXT 与网页直接入库阅读',
  },
  {
    icon: Bot,
    title: '无缝连接外部 AI 助手',
    desc: 'Claude Code、Cursor 等常用 AI 工具可直接检索并阅读你授权的知识资料',
  },
  {
    icon: Lock,
    title: '清晰直观的隐私控制',
    desc: '每个知识库一键开关「允许 AI 检索」，私密资料仅自己可见',
  },
  {
    icon: RefreshCw,
    title: '自动整理 Wiki 与知识图谱',
    desc: '将零散文档自动归纳为结构化词条与关系图谱，方便回顾与理解',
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

  useEffect(() => {
    let active = true;
    fetch('/api/license')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        setLicense((data as LicenseStatus | null) ?? null);
      })
      .catch(() => {})
      .finally(() => {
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
    return (
      <ProLicenseGate
        title="激活本地知识库与 AI 资料问答"
        description="专为本地优先打造的个人资料库。一次买断离线激活，同步解锁笔记、本地知识库与 AI 连接全套能力。"
        highlights={KB_PRO_HIGHLIGHTS}
        onActivated={(next) => setLicense(next)}
      />
    );
  }

  return <KnowledgeWorkspace />;
}
