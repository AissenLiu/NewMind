'use client';

import { useCallback, useEffect, useState } from 'react';
import { GitBranch, PenTool, ShieldCheck, Sparkles } from 'lucide-react';
import type { LicenseStatus } from '@/lib/license';
import IdeasWorkspace from '@/components/ideas/IdeasWorkspace';
import ProLicenseGate, { type ProHighlightItem } from '@/components/notes/ProLicenseGate';
import { LICENSE_CHANGED_EVENT } from '@/components/settings/SettingsContent';
import { openSettingsModal } from '@/components/settings/SettingsModal';

const FALLBACK_LICENSE: LicenseStatus = {
  active: false,
  licensed: false,
  trialState: 'not_started',
  trialStartedAt: null,
  trialExpiresAt: null,
  trialDaysRemaining: 14,
  readOnlyFallback: false,
  edition: 'pro',
  holder: null,
  order: null,
  issuedAt: null,
  activatedAt: null,
  maskedKey: null,
};

const IDEAS_HIGHLIGHTS: ProHighlightItem[] = [
  {
    icon: PenTool,
    title: '手绘白板',
    desc: '自由草图、卡片连线与头脑风暴，极简手绘风格，100% 本地离线存储',
  },
  {
    icon: GitBranch,
    title: '思维图表',
    desc: '系统架构图、流程图、时序图与 ER 图，内置 AI 对话生图与版本回滚',
  },
  {
    icon: Sparkles,
    title: 'MCP 双向读写互通',
    desc: 'Claude Code、Cursor、Codex 可直接读取或绘制你的手绘与思维白板',
  },
  {
    icon: ShieldCheck,
    title: '数据留在本地',
    desc: '所有白板与历史快照保存在本机 SQLite，随整库 .zip 无损备份导出',
  },
];

export default function IdeasPageClient() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [boardCount, setBoardCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [readOnlyBrowse, setReadOnlyBrowse] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const [licRes, ideasRes] = await Promise.all([
        fetch('/api/license', { cache: 'no-store' }),
        fetch('/api/ideas?limit=200', { cache: 'no-store' }),
      ]);
      if (licRes.ok) {
        setStatus((await licRes.json()) as LicenseStatus);
      } else {
        setStatus(FALLBACK_LICENSE);
      }
      if (ideasRes.ok) {
        const data = (await ideasRes.json()) as { boards?: unknown[] };
        setBoardCount(Array.isArray(data?.boards) ? data.boards.length : 0);
      }
    } catch {
      setStatus(FALLBACK_LICENSE);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
    const onLicenseChanged = () => {
      void loadState();
    };
    window.addEventListener(LICENSE_CHANGED_EVENT, onLicenseChanged);
    return () => {
      window.removeEventListener(LICENSE_CHANGED_EVENT, onLicenseChanged);
    };
  }, [loadState]);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-gray-400">
        正在打开灵感...
      </div>
    );
  }

  if (!status?.active) {
    if (status?.readOnlyFallback && readOnlyBrowse) {
      return (
        <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--surface-canvas)]">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--apple-orange-soft)] px-4 py-2 text-[12px] text-[var(--apple-orange)]">
            <span>
              14 天试用已到期，当前为只读保护模式：可自由查看已有白板，新建、编辑与 AI 生成需激活 NewMind Pro。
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
            <IdeasWorkspace readOnly />
          </div>
        </div>
      );
    }

    return (
      <div className="relative h-full w-full">
        <ProLicenseGate
          title="开启灵感双模式白板"
          description="融合自由手绘白板与专业思维图表，支持本地 AI 对话生图与 MCP 双向读写。可先免费试用 14 天，到期后数据依然完整可读。"
          highlights={IDEAS_HIGHLIGHTS}
          onActivated={(next) => setStatus(next)}
        />
        {status?.readOnlyFallback && boardCount > 0 && (
          <div className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2">
            <button
              type="button"
              onClick={() => setReadOnlyBrowse(true)}
              className="apple-btn-secondary h-9 px-4 text-[12.5px] shadow-md cursor-pointer"
            >
              以只读模式浏览已有的 {boardCount} 张灵感白板
            </button>
          </div>
        )}
      </div>
    );
  }

  return <IdeasWorkspace />;
}
