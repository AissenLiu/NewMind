import type { Metadata } from 'next';
import './globals.css';
import Sidebar from '@/components/Sidebar';
import ReminderCenter from '@/components/ReminderCenter';
import ScrollbarAutoHide from '@/components/ScrollbarAutoHide';
import CommandPalette from '@/components/CommandPalette';
import ContextConnectModal from '@/components/context/ContextConnectModal';
import ContextAccessModal from '@/components/context/ContextAccessModal';
import SettingsModal from '@/components/settings/SettingsModal';
import AppUpdater from '@/components/AppUpdater';
import { PomodoroProvider } from '@/components/PomodoroProvider';

const themeInitScript = `
  (function () {
    try {
      var stored = localStorage.getItem('newmind-theme');
      var system = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      var theme = stored === 'dark' || stored === 'light' ? stored : system;
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    } catch (error) {
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.colorScheme = 'light';
    }
  })();
`;

export const metadata: Metadata = {
  title: 'NewMind — 本地个人工作台',
  description: '本地优先的个人工作台，整合今日待办、笔记、知识库与 AI 连接。',
  icons: {
    icon: '/icons/app-icon.svg',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body
        className="theme-shell font-sans flex h-screen overflow-hidden antialiased bg-[var(--surface-shell)]"
        suppressHydrationWarning
      >
        <PomodoroProvider>
          <ScrollbarAutoHide />
          <ReminderCenter />
          <CommandPalette />
          <ContextConnectModal />
          <ContextAccessModal />
          <SettingsModal />
          <AppUpdater />
          <Sidebar />
          <main className="flex-1 flex min-w-0 min-h-0 p-2 pl-0 overflow-hidden">
            <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden rounded-[var(--radius-xl)] bg-[var(--surface-canvas)] border border-[var(--border-canvas)] shadow-[var(--shadow-canvas)]">
              {children}
            </div>
          </main>
        </PomodoroProvider>
      </body>
    </html>
  );
}
