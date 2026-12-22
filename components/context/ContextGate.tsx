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
import ProLicenseGate, { type ProHighlightItem } from '@/components/notes/ProLicenseGate';

const CONTEXT_HIGHLIGHTS: ProHighlightItem[] = [
  {
    icon: MessageSquare,
    title: '四源统一入湖管道',
    desc: '待办、笔记、本地知识库与多端本机 AI 会话统一增量入库，自动提炼长期记忆与可复用技能（Skill）',
  },
  {
    icon: Layers,
    title: '全局知识图谱与空间治理',
    desc: '跨项目与个人空间编织全局 Context 图谱，重要规则经你确认后生效，手写内容永久受保护',
  },
  {
    icon: FileCode2,
    title: '提示词与 MCP 统一接入',
    desc: '一键同步至 CLAUDE.md / AGENTS.md / GEMINI.md，并通过精简 MCP 统一窗口供所有外部 AI 检索',
  },
  {
    icon: Wand2,
    title: '智能去重与跨层沉淀',
    desc: '自动合并重复记忆、随时撤销回滚，高频经验一键转为长期笔记',
  },
  {
    icon: Activity,
    title: 'Context Lake 实时洞察',
    desc: '一目了然查看待办、笔记、知识库与会话的汇聚状态，实时追踪外部 AI 的上下文检索记录',
  },
  {
    icon: Sparkles,
    title: '一次买断解锁全部 Pro 模块',
    desc: '同步包含笔记、本地知识库与完整 Context Lake（记忆、知识图谱与观测）',
  },
];

export default function ContextGate({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [previewCount, setPreviewCount] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch('/api/license').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/brain/overview?preview=1').then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([lic, ov]) => {
        if (!active) return;
        setLicense((lic as LicenseStatus | null) ?? null);
        setPreviewCount(Number(ov?.localPreview?.totalFound || 0));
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
    const desc =
      previewCount > 0
        ? `已在你的电脑检测到 ${previewCount} 段本机 AI 对话记录。激活 NewMind Pro 即可开启 Context Lake，把待办、笔记、知识库与多端会话汇集成 AI 的个人记忆中台。`
        : '一次买断、离线激活。开启 Context 模式，将待办、笔记、本地知识库与多端 AI 会话统一汇入个人上下文湖。';

    return (
      <ProLicenseGate
        title="开启 NewMind Context Lake"
        description={desc}
        highlights={CONTEXT_HIGHLIGHTS}
        onActivated={(next) => setLicense(next)}
      />
    );
  }

  return <>{children}</>;
}
