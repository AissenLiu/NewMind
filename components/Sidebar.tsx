'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutList,
  Library,
  NotebookText,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Radar,
  Search,
  Settings,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ThemeToggle from '@/components/ThemeToggle';
import AppIconMark from '@/components/AppIconMark';
import { usePomodoro } from '@/components/PomodoroProvider';
import { openCommandPalette } from '@/components/CommandPalette';
import { openSettingsModal } from '@/components/settings/SettingsModal';
import { useResizablePane } from '@/hooks/useResizablePane';
import { DEFAULT_APP_ICON } from '@/lib/appIcons';
import { formatTimerSeconds } from '@/lib/pomodoro';
import { isMacDesktop } from '@/lib/notifications';
import { UPDATE_STATUS_EVENT, type UpdateStatusDetail } from '@/lib/updater';
import { fetchJsonCached } from '@/lib/client-cache';

const SIDEBAR_STORAGE_KEY = 'newmind-sidebar-collapsed';
const SIDEBAR_WIDTH_STORAGE_KEY = 'newmind-sidebar-width';
const COLLAPSED_SIDEBAR_WIDTH = 60;

type NavLink = {
  href: string;
  label: string;
  icon: LucideIcon;
  accentDot?: boolean;
};

const CORE_LINKS: NavLink[] = [
  { href: '/', label: '今日待办', icon: LayoutList },
  { href: '/notes', label: '笔记', icon: NotebookText },
  { href: '/knowledge', label: '知识库', icon: Library },
  { href: '/context', label: 'AI 连接', icon: Radar },
];

export default function Sidebar() {
  const pathname = usePathname();

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [hasLiveMcp, setHasLiveMcp] = useState(false);
  const [hasAppUpdate, setHasAppUpdate] = useState(false);

  useEffect(() => {
    const onUpdateStatus = (e: Event) => {
      const detail = (e as CustomEvent<UpdateStatusDetail>).detail;
      if (detail) setHasAppUpdate(Boolean(detail.available));
    };
    window.addEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
    return () => window.removeEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
  }, []);

  const {
    focusedTask,
    timerStatus,
    remainingSeconds,
    startOrResume,
    pause,
    openFocusOverlay,
  } = usePomodoro();

  const { width, isResizing, handlePointerDown, resetWidth } = useResizablePane({
    storageKey: SIDEBAR_WIDTH_STORAGE_KEY,
    defaultWidth: 220,
    minWidth: 184,
    maxWidth: 320,
    direction: 'right',
  });

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setIsMac(isMacDesktop());
      try {
        const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);
        if (saved === '1') setIsCollapsed(true);
      } catch {}
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const toggleCollapse = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    let active = true;
    fetchJsonCached<{
      proActive?: boolean;
      hasLiveMcp?: boolean;
    }>('/api/brain/badge', 15_000)
      .then((data) => {
        if (!active || !data) return;
        setHasLiveMcp(Boolean(data.proActive && data.hasLiveMcp));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  return (
    <aside
      style={{ width: isCollapsed ? COLLAPSED_SIDEBAR_WIDTH : width }}
      className={`${
        isResizing ? 'transition-none' : 'transition-[width] duration-200'
      } relative flex flex-col h-screen shrink-0 bg-[var(--surface-shell)] select-none`}
    >
      {!isCollapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左侧边栏宽度"
          title="拖拽调整宽度，双击恢复默认"
          onPointerDown={handlePointerDown}
          onDoubleClick={resetWidth}
          className="group/resize absolute right-0 top-0 bottom-0 w-[6px] translate-x-1/2 z-30 cursor-col-resize flex items-center justify-center"
        >
          <span
            className={`h-full w-[2px] rounded-full transition-colors ${
              isResizing
                ? 'bg-gray-400/80'
                : 'bg-transparent group-hover/resize:bg-gray-300/80'
            }`}
          />
        </div>
      )}

      {/* macOS 原生透明标题栏红绿灯安全拖拽区 */}
      {isMac && <div data-tauri-drag-region className="h-8 shrink-0 w-full" />}

      {/* 顶部品牌 + 折叠开关 */}
      <div
        data-tauri-drag-region
        className={`h-12 flex items-center ${
          isCollapsed ? 'justify-center px-2' : 'justify-between px-3.5'
        } shrink-0`}
      >
        {!isCollapsed && (
          <Link href="/" className="flex items-center gap-2.5 min-w-0 group">
            <AppIconMark
              iconId={DEFAULT_APP_ICON}
              size={25}
              className="group-hover:scale-[1.04] transition-transform"
            />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-gray-900 truncate">
              NewMind
            </span>
          </Link>
        )}
        <button
          onClick={toggleCollapse}
          className="flex h-7 w-7 items-center justify-center rounded-[9px] text-gray-400 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 active:scale-95 transition-all shrink-0"
          title={isCollapsed ? '展开侧边栏' : '收起侧边栏'}
          aria-label={isCollapsed ? '展开侧边栏' : '收起侧边栏'}
        >
          {isCollapsed ? (
            <PanelLeftOpen className="w-[16px] h-[16px]" strokeWidth={1.9} />
          ) : (
            <PanelLeftClose className="w-[16px] h-[16px]" strokeWidth={1.9} />
          )}
        </button>
      </div>

      {/* 全局搜索入口 (⌘K) */}
      <div className="px-2.5 pb-2 shrink-0">
        <button
          type="button"
          onClick={openCommandPalette}
          title="全局搜索与快捷操作 (⌘K)"
          className={`w-full flex items-center ${
            isCollapsed ? 'justify-center px-0' : 'justify-between px-2.5'
          } h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-elevated)]/70 text-[12.5px] text-gray-400 hover:text-gray-700 hover:border-[var(--border-control)] transition-all cursor-pointer`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!isCollapsed && <span className="truncate">搜索...</span>}
          </span>
          {!isCollapsed && (
            <kbd className="font-mono text-[10px] text-gray-400/90 shrink-0">⌘K</kbd>
          )}
        </button>
      </div>

      {/* 极简 4 入口主导航 */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-1 space-y-0.5">
        {CORE_LINKS.map((link) => {
          const Icon = link.icon;
          const isActive =
            link.href === '/'
              ? pathname === '/' || pathname.startsWith('/widgets')
              : link.href === '/context'
              ? pathname === '/context' || pathname.startsWith('/context/')
              : pathname === link.href || pathname.startsWith(`${link.href}/`);
          const accentDot = link.href === '/context' && hasLiveMcp;

          return (
            <Link
              key={link.href}
              href={link.href}
              title={isCollapsed ? link.label : undefined}
              className={`flex items-center ${
                isCollapsed ? 'justify-center px-0' : 'px-2.5'
              } py-[7.5px] rounded-[9px] text-[13px] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 ${
                isActive
                  ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                  : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
              }`}
            >
              <Icon
                className={`w-[16px] h-[16px] shrink-0 ${
                  isActive ? 'text-gray-900' : 'text-gray-400'
                }`}
                strokeWidth={isActive ? 2.2 : 1.9}
              />
              {!isCollapsed && (
                <span className="ml-2.5 flex-1 truncate flex items-center justify-between gap-1.5">
                  <span className="truncate">{link.label}</span>
                  {accentDot && (
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  )}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* 底部：专注中胶囊 + 主题 + 设置弹窗 */}
      <div className="px-2.5 pb-3 pt-2 shrink-0 space-y-1">
        {timerStatus !== 'idle' && (
          <div
            className={`mb-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
              isCollapsed ? 'p-1.5 flex flex-col items-center gap-1' : 'px-3 py-2.5'
            }`}
          >
            {isCollapsed ? (
              <button
                type="button"
                onClick={openFocusOverlay}
                className="text-[10px] font-bold tabular-nums text-gray-900 cursor-pointer"
                title={`点击返回沉浸专注 · ${formatTimerSeconds(remainingSeconds)}`}
              >
                {formatTimerSeconds(remainingSeconds)}
              </button>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={openFocusOverlay}
                  className="min-w-0 flex-1 text-left cursor-pointer group"
                  title="点击回到沉浸专注视图"
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-gray-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                        timerStatus === 'running'
                          ? 'bg-emerald-500 animate-pulse'
                          : 'bg-amber-500'
                      }`}
                    />
                    <span className="truncate group-hover:text-gray-700 transition-colors">
                      {focusedTask?.text || '沉浸专注中'}
                    </span>
                  </div>
                  <div className="text-[14px] font-bold tabular-nums text-gray-900 mt-0.5 leading-none">
                    {formatTimerSeconds(remainingSeconds)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={timerStatus === 'running' ? pause : startOrResume}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--surface-subtle)] text-gray-700 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 transition-colors cursor-pointer"
                  title={timerStatus === 'running' ? '暂停专注' : '继续专注'}
                >
                  {timerStatus === 'running' ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        <ThemeToggle collapsed={isCollapsed} />

        <button
          type="button"
          onClick={() => openSettingsModal('models')}
          title={isCollapsed ? '设置' : undefined}
          className={`w-full flex items-center ${
            isCollapsed ? 'justify-center px-0' : 'px-2.5'
          } py-[7px] rounded-[9px] text-[13px] font-medium text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-all cursor-pointer`}
        >
          <span className="relative shrink-0">
            <Settings className="w-[16px] h-[16px] text-gray-400" strokeWidth={1.9} />
            {isCollapsed && hasAppUpdate && (
              <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500" />
            )}
          </span>
          {!isCollapsed && (
            <span className="ml-2.5 flex-1 truncate flex items-center justify-between gap-1.5 text-left">
              <span className="truncate">设置</span>
              {hasAppUpdate && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0"
                  title="有新版本可更新"
                />
              )}
            </span>
          )}
        </button>
      </div>
    </aside>
  );
}
