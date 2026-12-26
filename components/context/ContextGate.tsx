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
    title: '14 端本机 AI 对话全文索引',
    desc: '自动只读扫描 Claude Code、Cursor、Codex、Antigravity、WorkBuddy 等本机对话，全文直入 SQLite FTS5，0 Token 毫秒检索',
  },
  {
    icon: Layers,
    title: '四类本机数据统一 MCP 出口',
    desc: '待办、双链笔记、本地知识库与本机 AI 会话各司其职，通过一个标准 MCP 接口供所有外部 AI 联合检索',
  },
  {
    icon: FileCode2,
    title: '一句话提示词轻松接入外部 AI',
    desc: '无需手动改配置文件，复制一段提示词发给任意支持 MCP 的客户端即可自配并验证连通性',
  },
  {
    icon: Wand2,
    title: '细粒度权限管控与出站脱敏',
    desc: '支持全局熔断、全局只读、数据源白名单、项目隔离，密钥硬拦截 + 隐私标签与自定义敏感词自动打码',
  },
  {
    icon: Activity,
    title: '实时调用追踪与命中观测',
    desc: '清晰追踪每个外部 AI 的每次检索请求、命中来源与响应耗时，数据流向完全透明可控',
  },
  {
    icon: Sparkles,
    title: '一次买断解锁全部 Pro 模块',
    desc: '含 14 天免费全功能试用，买断后永久拥有双链笔记、百科图谱知识库与完整 Context 网关',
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
        ? `已在你的电脑检测到 ${previewCount} 段本机 AI 对话记录。激活 NewMind Pro 即可开启上下文网关，把待办、笔记、知识库与 14 端本机对话通过本地全文检索统一开放给你的外部 AI。`
        : '一次买断、离线激活。开启上下文网关，将待办、笔记、本地知识库与多端 AI 会话通过纯本地全文检索统一接入所有外部 AI。';

    return (
      <ProLicenseGate
        title="开启 NewMind 上下文网关"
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
