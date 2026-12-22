'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowUpRight,
  Bot as BotIcon,
  Check,
  Cpu,
  HardDriveDownload,
  KeyRound,
  Loader2,
  LogOut,
  Palette,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import AppIconMark from '@/components/AppIconMark';
import { useCommands } from '@/hooks/useCommands';
import { useAppIcon } from '@/hooks/useAppIcon';
import { APP_ICONS, type AppIconId } from '@/lib/appIcons';
import type { LicenseStatus } from '@/lib/license';
import CommandEditor from '@/components/CommandEditor';
import BotEditor, { Bot } from '@/components/BotEditor';
import ModelPoolSettingsCard from '@/components/settings/ModelPoolSettingsCard';
import KnowledgeEngineSettingsCard from '@/components/settings/KnowledgeEngineSettingsCard';

type SettingsTab = 'models' | 'license' | 'appearance' | 'backup' | 'automation';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: typeof Cpu; hint: string }> = [
  { id: 'models', label: '模型池与引擎', icon: Cpu, hint: '供应商池、场景绑定与语义引擎' },
  { id: 'license', label: '授权与试用', icon: ShieldCheck, hint: 'NewMind Pro 离线激活码' },
  { id: 'appearance', label: '外观与图标', icon: Palette, hint: '桌面与托盘图标风格' },
  { id: 'backup', label: '快照备份', icon: HardDriveDownload, hint: '整库一致性备份与容灾' },
  { id: 'automation', label: '机器人与指令', icon: BotIcon, hint: 'Webhook 提醒与 / 快捷指令' },
];

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get('tab') as SettingsTab | null;
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    tabParam && SETTINGS_TABS.some((t) => t.id === tabParam) ? tabParam : 'models'
  );

  const { commands, isLoaded, addCommand, updateCommand, deleteCommand } = useCommands();
  const { appIcon, selectAppIcon } = useAppIcon();
  const [iconSavedTip, setIconSavedTip] = useState(false);
  const [isAdding, setIsAdding] = useState(false);

  // Bot state
  const [bots, setBots] = useState<Bot[]>([]);
  const [isAddingBot, setIsAddingBot] = useState(false);
  const [isLoadedBots, setIsLoadedBots] = useState(false);

  // Pro License state
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseInput, setLicenseInput] = useState('');
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseMsg, setLicenseMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  useEffect(() => {
    if (tabParam && SETTINGS_TABS.some((t) => t.id === tabParam)) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);

  useEffect(() => {
    fetch('/api/bots')
      .then((res) => res.json())
      .then((data) => {
        setBots(Array.isArray(data) ? data : []);
        setIsLoadedBots(true);
      })
      .catch(() => setIsLoadedBots(true));

    fetch('/api/license')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setLicenseStatus(data as LicenseStatus);
      })
      .catch(() => {});
  }, []);

  const handleSelectIcon = async (nextId: AppIconId) => {
    await selectAppIcon(nextId);
    setIconSavedTip(true);
    window.setTimeout(() => setIconSavedTip(false), 1800);
  };

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseInput.trim()) {
      setLicenseMsg({ text: '请先输入 NMPRO- 开头的激活码', isError: true });
      return;
    }
    try {
      setLicenseBusy(true);
      setLicenseMsg(null);
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: licenseInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || '激活失败');
      setLicenseStatus(data as LicenseStatus);
      setLicenseInput('');
      setLicenseMsg({ text: 'NewMind Pro 激活成功！' });
    } catch (err) {
      setLicenseMsg({
        text: err instanceof Error ? err.message : '激活失败',
        isError: true,
      });
    } finally {
      setLicenseBusy(false);
    }
  };

  const handleDeactivateLicense = async () => {
    try {
      setLicenseBusy(true);
      setLicenseMsg(null);
      const res = await fetch('/api/license', { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        setLicenseStatus(data as LicenseStatus);
        setLicenseMsg({ text: '已在本机解绑激活码' });
      }
    } finally {
      setLicenseBusy(false);
    }
  };

  const addBot = async (b: Bot) => {
    try {
      await fetch('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(b),
      });
      setBots([...bots, b]);
    } catch {}
  };

  const updateBot = async (id: string, b: Bot) => {
    try {
      await fetch(`/api/bots/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(b),
      });
      setBots(bots.map((x) => (x.id === id ? b : x)));
    } catch {}
  };

  const deleteBot = async (id: string) => {
    try {
      await fetch(`/api/bots/${id}`, { method: 'DELETE' });
      setBots(bots.filter((x) => x.id !== id));
    } catch {}
  };

  const currentTabMeta = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0];

  return (
    <div className="flex h-full w-full min-w-0 bg-[var(--surface-canvas)] overflow-hidden">
      {/* 左侧分区导航栏 */}
      <aside className="hidden md:flex w-[220px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--surface-inspector)] flex-col overflow-hidden">
        <div className="h-14 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between shrink-0">
          <span className="text-[14px] font-semibold tracking-[-0.02em] text-gray-900">设置</span>
          <span className="font-mono text-[10.5px] text-gray-400">v3.0</span>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-1">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`w-full text-left flex items-center gap-2.5 rounded-xl px-3 py-2 text-[12.5px] transition-colors ${
                  active
                    ? 'bg-[var(--surface-sidebar-active)] text-gray-900 font-semibold'
                    : 'text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-gray-900' : 'text-gray-400'}`} />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 指向 Context 接入页的极简快捷链接（消除设置页重复 MCP 入口） */}
        <div className="p-3 border-t border-[var(--border-hairline)]">
          <Link
            href="/context/connect"
            className="flex items-center justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-2 text-[11.5px] text-gray-600 hover:text-gray-900 transition-colors"
          >
            <span>外部 AI / MCP 接入</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-gray-400" />
          </Link>
        </div>
      </aside>

      {/* 右侧主设置内容区 */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="h-14 px-6 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900">
              {currentTabMeta.label}
            </h1>
          </div>
          <span className="text-[12px] text-gray-400 hidden sm:inline truncate">
            {currentTabMeta.hint}
          </span>
        </header>

        {/* 窄屏顶部切换胶囊 */}
        <div className="flex md:hidden items-center gap-1 overflow-x-auto px-4 py-2 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 shrink-0">
          {SETTINGS_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-3 py-1 text-[12px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl space-y-5 pb-10">
            {/* Tab 1: 模型池与引擎 */}
            {activeTab === 'models' && (
              <>
                <ModelPoolSettingsCard />
                <KnowledgeEngineSettingsCard />
              </>
            )}

            {/* Tab 2: 授权与试用 */}
            {activeTab === 'license' && (
              <section id="license-settings" className="apple-card p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                      NewMind Pro 离线授权
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-0.5">
                      离线 Ed25519 验签，一次买断永久解锁双链笔记、本地资料知识库与 L5 Context Lake 全套能力
                    </p>
                  </div>
                  {licenseStatus?.active ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-600">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      已激活 Pro
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-gray-500">
                      未激活
                    </span>
                  )}
                </div>

                {licenseStatus?.active ? (
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1 text-[12.5px]">
                      <div className="font-semibold text-gray-900">
                        授权持有人：{licenseStatus.holder}
                      </div>
                      <div className="text-[11.5px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                        {licenseStatus.order && <span>订单：{licenseStatus.order}</span>}
                        {licenseStatus.issuedAt && <span>签发：{licenseStatus.issuedAt}</span>}
                        {licenseStatus.maskedKey && <span>密钥：{licenseStatus.maskedKey}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={licenseBusy}
                      onClick={() => void handleDeactivateLicense()}
                      className="apple-btn-secondary h-8 px-3 text-[12px]"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      解绑本机
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleActivateLicense} className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                      <input
                        value={licenseInput}
                        onChange={(e) => setLicenseInput(e.target.value)}
                        placeholder="输入 NMPRO-... 离线激活码"
                        className="apple-input h-9 pl-9 pr-3 font-mono text-[12px]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={licenseBusy}
                      className="apple-btn-primary h-9 px-4 text-[12.5px] shrink-0"
                    >
                      {licenseBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      立即激活
                    </button>
                  </form>
                )}

                {licenseMsg && (
                  <div
                    className={`rounded-xl px-3 py-2 text-[12px] ${
                      licenseMsg.isError
                        ? 'bg-red-50 text-red-600 border border-red-200/70'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                    }`}
                  >
                    {licenseMsg.text}
                  </div>
                )}
              </section>
            )}

            {/* Tab 3: 外观与图标 */}
            {activeTab === 'appearance' && (
              <section id="icon-settings" className="apple-card p-6 space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                      桌面图标
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-0.5">
                      切换应用图标样式，实时同步至侧边栏、浏览器标签页与桌面端窗口 / 托盘 / Dock
                    </p>
                  </div>
                  {iconSavedTip && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-600 animate-apple-pop">
                      <Check className="w-3 h-3" />
                      已应用
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {APP_ICONS.map((item) => {
                    const selected = appIcon === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void handleSelectIcon(item.id)}
                        className={`group relative flex flex-col items-center gap-2.5 rounded-2xl border p-4 text-center transition-all active:scale-[0.98] ${
                          selected
                            ? 'border-gray-900 bg-[var(--surface-elevated)] shadow-[var(--shadow-card-float)]'
                            : 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] hover:border-[var(--border-control)] hover:bg-[var(--surface-elevated)]'
                        }`}
                      >
                        {selected && (
                          <span className="absolute top-2.5 right-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-gray-900 text-white animate-apple-check">
                            <Check className="w-3 h-3" strokeWidth={3} />
                          </span>
                        )}
                        <AppIconMark
                          iconId={item.id}
                          size={56}
                          className="group-hover:scale-[1.05] transition-transform"
                        />
                        <div className="min-w-0 w-full">
                          <div className="text-[13px] font-semibold text-gray-900">{item.name}</div>
                          <div className="text-[11px] text-gray-400 mt-0.5 truncate">
                            {item.tagline}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Tab 4: 快照备份 */}
            {activeTab === 'backup' && (
              <section className="apple-card p-6 space-y-4">
                <div>
                  <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                    一致性整库快照备份与容灾
                  </h2>
                  <p className="text-[12px] text-gray-400 mt-1 leading-relaxed">
                    NewMind 100% 运行于本机 SQLite WAL 数据库。为避免网盘同步冲突损坏活数据库，请勿将运行中的 <code className="font-mono">database.sqlite</code> 直接放入 iCloud / 坚果云同步目录。
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 p-4 text-[12px] text-gray-600 leading-relaxed space-y-1.5">
                  <div className="font-medium text-gray-900">本地数据安全架构（已启用）</div>
                  <p>• SQLite WAL 并发事务日志 + 5 秒忙锁缓冲，防止后台调度与前端读写冲突。</p>
                  <p>• 笔记与资产支持随时在「笔记」页一键导出完整 Markdown + 附件包。</p>
                  <p>• 一键整库 <code className="font-mono">VACUUM INTO</code> 快照包（<code className="font-mono">.newmind-backup.zip</code>）导出与跨机恢复将在下一里程碑上线。</p>
                </div>
              </section>
            )}

            {/* Tab 5: 机器人与快捷指令 */}
            {activeTab === 'automation' && (
              <>
                <section id="bot-settings" className="apple-card p-6 space-y-5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                        机器人设置
                      </h2>
                      <p className="text-[12px] text-gray-400 mt-0.5">
                        配置企业微信 / 飞书 / 钉钉 Webhook，用于任务到期推送提醒
                      </p>
                    </div>
                    <button
                      onClick={() => setIsAddingBot(true)}
                      className="apple-btn-secondary shrink-0 px-3 py-1.5 text-[12px]"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增机器人
                    </button>
                  </div>

                  <div className="space-y-3">
                    {isAddingBot && (
                      <BotEditor
                        bot={{ id: '', name: '', webhook: '' }}
                        initiallyEditing={true}
                        onSave={(b) => {
                          void addBot(b);
                          setIsAddingBot(false);
                        }}
                        onCancel={() => setIsAddingBot(false)}
                        onDelete={() => setIsAddingBot(false)}
                      />
                    )}

                    {isLoadedBots &&
                      bots.map((bot) => (
                        <BotEditor
                          key={bot.id}
                          bot={bot}
                          onSave={(updated) => void updateBot(bot.id, updated)}
                          onDelete={() => void deleteBot(bot.id)}
                        />
                      ))}

                    {!isLoadedBots && (
                      <div className="text-[13px] text-gray-400 py-4 animate-pulse">加载中...</div>
                    )}

                    {isLoadedBots && bots.length === 0 && !isAddingBot && (
                      <div className="rounded-xl border border-dashed border-[var(--border-control)] py-8 text-center text-gray-400 text-[12.5px]">
                        暂无机器人配置，点击右上角「新增机器人」创建
                      </div>
                    )}
                  </div>
                </section>

                <section id="command-settings" className="apple-card p-6 space-y-5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-gray-900">
                        快捷指令
                      </h2>
                      <p className="text-[12px] text-gray-400 mt-0.5">
                        在任务输入框键入 / 触发，一键展开为一组常用待办模板
                      </p>
                    </div>
                    <button
                      onClick={() => setIsAdding(true)}
                      className="apple-btn-secondary shrink-0 px-3 py-1.5 text-[12px]"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增快捷指令
                    </button>
                  </div>

                  <div className="space-y-3">
                    {isAdding && (
                      <CommandEditor
                        command={{
                          id: '',
                          name: '/',
                          description: '',
                          tasks: [''],
                        }}
                        initiallyEditing={true}
                        onSave={(cmd) => {
                          addCommand(cmd);
                          setIsAdding(false);
                        }}
                        onCancel={() => setIsAdding(false)}
                        onDelete={() => setIsAdding(false)}
                      />
                    )}

                    {isLoaded &&
                      commands.map((cmd) => (
                        <CommandEditor
                          key={cmd.id}
                          command={cmd}
                          onSave={(updated) => updateCommand(cmd.id, updated)}
                          onDelete={() => deleteCommand(cmd.id)}
                        />
                      ))}

                    {!isLoaded && (
                      <div className="text-[13px] text-gray-400 py-4 animate-pulse">加载中...</div>
                    )}

                    {isLoaded && commands.length === 0 && !isAdding && (
                      <div className="rounded-xl border border-dashed border-[var(--border-control)] py-8 text-center text-gray-400 text-[12.5px]">
                        暂无快捷指令，点击右上角「新增快捷指令」创建
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full w-full items-center justify-center text-gray-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      }
    >
      <SettingsPageInner />
    </Suspense>
  );
}
