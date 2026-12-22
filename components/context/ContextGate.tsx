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
    desc: '待办、双链笔记、本地资料知识库与多端 AI 会话统一增量入湖，自动提炼个人长期记忆',
  },
  {
    icon: Layers,
    title: 'One Brain 统一个人大脑与百科',
    desc: '免手动管理重型空间，自动识别项目软加权防串台，内置列表、图谱与个人百科三视图',
  },
  {
    icon: FileCode2,
    title: '一键安全接入 MCP 与提示词围栏',
    desc: '带 Diff 预览与 .bak 备份安全写入 Claude Code / Cursor / Antigravity / Codex',
  },
  {
    icon: Wand2,
    title: '键盘流分诊与可撤销整理',
    desc: '高权记忆先审后用、手写内容受主权保护，支持一键回滚与 72 小时零重算撤销',
  },
  {
    icon: Activity,
    title: '全链路遥测与成本账本',
    desc: '实时追踪外部 AI 检索命中与耗时，后台蒸馏可独立绑定低价模型或免费本机 Ollama',
  },
  {
    icon: Sparkles,
    title: '一次买断解锁全部 Pro 模块',
    desc: '含 14 天免费全功能试用，买断后永久拥有笔记、知识库与完整 Context Lake',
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
