'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  AppWindow,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  LayoutList,
  PieChart,
  Settings,
  TimerReset,
  ClipboardList,
  NotebookText,
  Bot,
  KeyRound,
  Terminal,
  Brain,
  Database,
  Library,
  Plug,
  Radar,
  Server,
  Sparkles,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ThemeToggle from '@/components/ThemeToggle';
import AppIconMark from '@/components/AppIconMark';
import { usePomodoro } from '@/components/PomodoroProvider';
import { useAppIcon } from '@/hooks/useAppIcon';
import { useResizablePane } from '@/hooks/useResizablePane';
import { formatTimerSeconds, getSessionLabel } from '@/lib/pomodoro';
import { isMacDesktop } from '@/lib/notifications';

const SIDEBAR_STORAGE_KEY = 'newmind-sidebar-collapsed';
const SIDEBAR_WIDTH_STORAGE_KEY = 'newmind-sidebar-width';
const LAST_WORKSPACE_ROUTE_KEY = 'newmind-last-workspace-route';
const LAST_CONTEXT_ROUTE_KEY = 'newmind-last-context-route';
const COLLAPSED_SIDEBAR_WIDTH = 60;

type NavLink = {
  href: string;
  label: string;
  icon: LucideIcon;
  count?: number;
  accentDot?: boolean;
};

const WORKSPACE_CORE_LINKS: NavLink[] = [
  { href: '/', label: '今日待办', icon: LayoutList },
  { href: '/notes', label: '笔记', icon: NotebookText },
  { href: '/knowledge', label: '知识库', icon: Library },
];

const WORKSPACE_RECORD_LINKS: NavLink[] = [
  { href: '/clipboard', label: '剪切板', icon: ClipboardList },
  { href: '/stats', label: '统计', icon: PieChart },
];

const WORKSPACE_EXTENSION_LINKS: NavLink[] = [
  { href: '/pomodoro', label: '番茄钟', icon: TimerReset },
  { href: '/widgets', label: '小组件', icon: LayoutGrid },
];

const CONTEXT_LINKS: NavLink[] = [
  { href: '/context', label: '概览', icon: Activity },
  { href: '/context/memory', label: '记忆', icon: Sparkles },
  { href: '/context/sources', label: '来源', icon: Database },
  { href: '/context/connect', label: '接入', icon: Plug },
  { href: '/context/observe', label: '观测', icon: Radar },
];

const SETTINGS_LINKS: NavLink[] = [
  { href: '/settings?tab=models', label: '模型池与引擎', icon: Brain },
  { href: '/settings?tab=license', label: '授权与试用', icon: KeyRound },
  { href: '/settings?tab=appearance', label: '外观与图标', icon: AppWindow },
  { href: '/settings?tab=backup', label: '快照备份', icon: Server },
  { href: '/settings?tab=automation', label: '机器人与指令', icon: Bot },
];

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const isSettings = pathname.startsWith('/settings');
  const isContextMode = pathname.startsWith('/context');

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [hash, setHash] = useState('');
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [pendingInboxCount, setPendingInboxCount] = useState(0);
  const [hasLiveMcp, setHasLiveMcp] = useState(false);
  const [todayMcpCalls, setTodayMcpCalls] = useState(0);

  const isExtensionRoute = pathname.startsWith('/pomodoro') || pathname.startsWith('/widgets');
  const showExtensions = extensionsOpen || isExtensionRoute;

  const { currentType, timerStatus, remainingSeconds, startOrResume, pause } = usePomodoro();
  const { appIcon } = useAppIcon();
  const { width, isResizing, handlePointerDown, resetWidth } = useResizablePane({
    storageKey: SIDEBAR_WIDTH_STORAGE_KEY,
    defaultWidth: 224,
    minWidth: 184,
    maxWidth: 340,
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

  // Remember last visited route in each mode for effortless switching
  useEffect(() => {
    if (isSettings) return;
    try {
      if (isContextMode) {
        localStorage.setItem(LAST_CONTEXT_ROUTE_KEY, pathname);
      } else {
        localStorage.setItem(LAST_WORKSPACE_ROUTE_KEY, pathname);
      }
    } catch {}
  }, [pathname, isContextMode, isSettings]);

  const switchMode = useCallback(
    (target: 'workspace' | 'context') => {
      try {
        if (target === 'context') {
          const last = localStorage.getItem(LAST_CONTEXT_ROUTE_KEY);
          router.push(last && last.startsWith('/context') ? last : '/context');
        } else {
          const last = localStorage.getItem(LAST_WORKSPACE_ROUTE_KEY);
          router.push(last && !last.startsWith('/context') && !last.startsWith('/settings') ? last : '/');
        }
      } catch {
        router.push(target === 'context' ? '/context' : '/');
      }
    },
    [router]
  );

  // Keyboard shortcut: Cmd+Shift+K / Ctrl+Shift+K toggles Workspace <-> Context
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        switchMode(isContextMode ? 'workspace' : 'context');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isContextMode, switchMode]);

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
    const sync = () => {
      const sp = new URLSearchParams(window.location.search);
      setHash(sp.get('tab') || 'models');
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('popstate', sync);
    };
  }, [pathname]);

  useEffect(() => {
    let active = true;
    fetch('/api/brain/overview')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setPendingInboxCount(data?.proActive ? Number(data?.counts?.candidateMemories || 0) : 0);
        setTodayMcpCalls(data?.proActive ? Number(data?.counts?.todayMcpCalls || 0) : 0);
        setHasLiveMcp(
          Boolean(
            data?.proActive &&
              Array.isArray(data?.mcpClients) &&
              data.mcpClients.some((c: { isLive?: boolean }) => c.isLive)
          )
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  const backLink: NavLink = { href: '/', label: '返回工作台', icon: ArrowLeft };

  const renderLink = (link: NavLink, isSection: boolean) => {
    const Icon = link.icon;
    const isActive = isSection
      ? link.href.includes('?tab=')
        ? hash === link.href.split('?tab=')[1]
        : false
      : pathname === link.href;

    return (
      <Link
        key={link.href}
        href={link.href}
        onClick={() => {
          if (isSection && link.href.includes('?tab=')) {
            setHash(link.href.split('?tab=')[1]);
          }
        }}
        title={isCollapsed ? link.label : undefined}
        className={`flex items-center ${
          isCollapsed ? 'justify-center px-0' : 'px-2.5'
        } py-[7px] rounded-[9px] text-[13px] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400/50 ${
          isActive
            ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
            : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
        }`}
      >
        <Icon
          className={`w-[16px] h-[16px] shrink-0 ${isActive ? 'text-gray-900' : 'text-gray-400'}`}
          strokeWidth={isActive ? 2.2 : 1.9}
        />
        {!isCollapsed && (
          <span className="ml-2.5 flex-1 truncate flex items-center justify-between gap-1.5">
            <span className="truncate">{link.label}</span>
            {typeof link.count === 'number' && link.count > 0 ? (
              <span className="flex items-center gap-1 font-mono text-[11px] text-gray-400 tabular-nums shrink-0">
                {link.accentDot && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                {link.count}
              </span>
            ) : link.accentDot ? (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            ) : null}
          </span>
        )}
      </Link>
    );
  };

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
          <Link href={isContextMode ? '/context' : '/'} className="flex items-center gap-2.5 min-w-0 group">
            <AppIconMark
              iconId={appIcon}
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

      {/* 双形态切换器：工作台 | Context（⌘⇧K 瞬切） */}
      {!isSettings && (
        <div className={`px-2.5 pb-2 pt-0.5 shrink-0`}>
          {isCollapsed ? (
            <button
              type="button"
              onClick={() => switchMode(isContextMode ? 'workspace' : 'context')}
              title={isContextMode ? '切换至工作台 (⌘⇧K)' : '切换至 Context 模式 (⌘⇧K)'}
              className={`mx-auto flex h-8 w-8 items-center justify-center rounded-[9px] border transition-all ${
                isContextMode
                  ? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-elevated)] text-gray-600 hover:text-gray-900'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
          ) : (
            <div
              title="快捷键 ⌘⇧K 切换形态"
              className="grid grid-cols-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-[3px]"
            >
              <button
                type="button"
                onClick={() => switchMode('workspace')}
                className={`rounded-[7px] py-1 text-[12px] font-medium transition-all ${
                  !isContextMode
                    ? 'bg-[var(--surface-elevated)] text-gray-900 shadow-[0_1px_2px_rgba(15,23,42,0.06)] font-semibold'
                    : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                工作台
              </button>
              <button
                type="button"
                onClick={() => switchMode('context')}
                className={`flex items-center justify-center gap-1.5 rounded-[7px] py-1 text-[12px] font-medium tracking-[-0.01em] transition-all ${
                  isContextMode
                    ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900 shadow-[0_1px_2px_rgba(15,23,42,0.12)] font-semibold'
                    : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                <span>Context</span>
                {pendingInboxCount > 0 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 导航区 */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5">
        {isSettings ? (
          <div className="space-y-1">
            {renderLink(backLink, false)}
            <div className="pt-3 mt-3 border-t border-gray-200/70 space-y-0.5">
              {!isCollapsed && (
                <div className="px-2.5 pb-1.5 text-[11px] font-medium text-gray-400">
                  设置分区
                </div>
              )}
              {SETTINGS_LINKS.map((link) => renderLink(link, true))}
            </div>
          </div>
        ) : isContextMode ? (
          /* ===== 形态二：Context Lake 极简中台导航 ===== */
          <div className="space-y-0.5">
            {!isCollapsed && (
              <div className="px-2.5 pb-1.5 text-[10.5px] font-mono uppercase tracking-[0.06em] text-gray-400">
                Context Lake
              </div>
            )}
            {CONTEXT_LINKS.map((link) => {
              if (link.href === '/context/memory') {
                return renderLink(
                  { ...link, count: pendingInboxCount, accentDot: pendingInboxCount > 0 },
                  false
                );
              }
              if (link.href === '/context/observe') {
                return renderLink({ ...link, accentDot: hasLiveMcp }, false);
              }
              return renderLink(link, false);
            })}
          </div>
        ) : (
          /* ===== 形态一：纯净个人效率工作台 ===== */
          <>
            <div className="space-y-0.5">
              {!isCollapsed && (
                <div className="px-2.5 pb-1.5 text-[11px] font-medium text-gray-400">
                  日常
                </div>
              )}
              {WORKSPACE_CORE_LINKS.map((link) => renderLink(link, false))}
            </div>

            <div className="space-y-0.5">
              {!isCollapsed && (
                <div className="px-2.5 pb-1.5 text-[11px] font-medium text-gray-400">
                  记录
                </div>
              )}
              {WORKSPACE_RECORD_LINKS.map((link) => renderLink(link, false))}
            </div>

            <div className="space-y-0.5">
              {!isCollapsed ? (
                <button
                  type="button"
                  onClick={() => setExtensionsOpen((v) => !v)}
                  className="w-full flex items-center justify-between px-2.5 pb-1.5 text-[11px] font-medium text-gray-400 hover:text-gray-600 transition-colors"
                >
                  <span>效率扩展</span>
                  {showExtensions ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>
              ) : null}
              {(isCollapsed || showExtensions) &&
                WORKSPACE_EXTENSION_LINKS.map((link) => renderLink(link, false))}
            </div>
          </>
        )}
      </nav>

      {/* 底部：Context 模式下显示极简 MCP 状态条 + 番茄钟保活 + 主题 + 设置 */}
      <div className="px-2.5 pb-3 pt-2 shrink-0 space-y-1">
        {isContextMode && !isCollapsed && (
          <Link
            href="/context/connect"
            className="mb-2 flex items-center justify-between rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2.5 py-2 text-[11px] text-gray-500 hover:text-gray-900 transition-colors"
          >
            <span className="flex items-center gap-1.5 font-medium">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  hasLiveMcp
                    ? 'bg-emerald-500 animate-pulse'
                    : todayMcpCalls > 0
                    ? 'bg-emerald-500/70'
                    : 'bg-gray-300 dark:bg-gray-600'
                }`}
              />
              MCP 服务
            </span>
            <span className="font-mono text-[10.5px] text-gray-400">
              {hasLiveMcp
                ? '调用中'
                : todayMcpCalls > 0
                ? `今日 ${todayMcpCalls} 次`
                : '去接入 →'}
            </span>
          </Link>
        )}

        {timerStatus !== 'idle' && (
          <div
            className={`mb-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
              isCollapsed ? 'p-1.5 flex flex-col items-center gap-1' : 'px-3 py-2.5'
            }`}
          >
            {isCollapsed ? (
              <Link
                href="/pomodoro"
                className="text-[10px] font-bold tabular-nums text-gray-900"
                title={`${getSessionLabel(currentType)} · ${formatTimerSeconds(remainingSeconds)}`}
              >
                {formatTimerSeconds(remainingSeconds)}
              </Link>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <Link href="/pomodoro" className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[11px] text-gray-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        timerStatus === 'running'
                          ? 'bg-emerald-500 animate-pulse'
                          : 'bg-amber-500'
                      }`}
                    />
                    <span className="truncate">{getSessionLabel(currentType)}</span>
                  </div>
                  <div className="text-[14px] font-bold tabular-nums text-gray-900 mt-0.5 leading-none">
                    {formatTimerSeconds(remainingSeconds)}
                  </div>
                </Link>
                <button
                  onClick={timerStatus === 'running' ? pause : startOrResume}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-700 hover:bg-gray-200 hover:text-gray-900 transition-colors"
                  title={timerStatus === 'running' ? '暂停番茄钟' : '继续番茄钟'}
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

        <Link
          href="/settings"
          title={isCollapsed ? '设置' : undefined}
          className={`flex items-center ${
            isCollapsed ? 'justify-center px-0' : 'px-2.5'
          } py-[7px] rounded-[9px] text-[13px] transition-all ${
            isSettings
              ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
              : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 font-medium'
          }`}
        >
          <Settings
            className={`w-[16px] h-[16px] shrink-0 ${isSettings ? 'text-gray-900' : 'text-gray-400'}`}
            strokeWidth={isSettings ? 2.2 : 1.9}
          />
          {!isCollapsed && <span className="ml-2.5 truncate">设置</span>}
        </Link>
      </div>
    </aside>
  );
}
