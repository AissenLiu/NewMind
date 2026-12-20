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
    title: '内置 WeKnora Lite 混合检索引擎',
    desc: '零外部依赖，SQLite FTS5 + 向量混合召回 + 可选 Rerank 重排，数据完全留在本地',
  },
  {
    icon: FileText,
    title: '多格式离线文档解析与分块管理',
    desc: '支持 PDF、Word、Excel、PPT、Markdown、TXT、网页抓取入库与分块预览微调',
  },
  {
    icon: Bot,
    title: '统一 /api/mcp 面向外部 Agent 读写',
    desc: 'Claude Code / Cursor 可直接检索知识、分段读原文，并将调研沉淀自动写入可写库',
  },
  {
    icon: Lock,
    title: '知识库级 MCP 细粒度权限与审计',
    desc: '每个知识库独立控制「私密 / 只读 / 可写」，MCP 来源可追溯，禁止远程静默删除',
  },
  {
    icon: RefreshCw,
    title: '专属「我的笔记」增量自动同步',
    desc: '基于内容哈希按需增量同步笔记，省向量 Token，支持检索问答结果一键转待办/存笔记',
  },
  {
    icon: FileSearch,
    title: '检索召回调试 & 轻量引用问答',
    desc: '无 Chat 模型也能直接模拟外部 Agent 视角测试召回分数与原文分块命中质量',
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
        title="激活本地知识库与 MCP 知识中枢"
        description="基于 Tencent/WeKnora Lite 引擎打造的本地优先知识库。一次买断离线激活，同步解锁双链笔记与知识库全套能力。"
        highlights={KB_PRO_HIGHLIGHTS}
        onActivated={(next) => setLicense(next)}
      />
    );
  }

  return <KnowledgeWorkspace />;
}
