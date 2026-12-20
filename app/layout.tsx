import type { Metadata } from 'next';
import './globals.css';
import Sidebar from '@/components/Sidebar';
import ClipboardWatcher from '@/components/ClipboardWatcher';
import ReminderCenter from '@/components/ReminderCenter';
import AppIconSync from '@/components/AppIconSync';
import ScrollbarAutoHide from '@/components/ScrollbarAutoHide';
import { PomodoroProvider } from '@/components/PomodoroProvider';

const themeInitScript = `
  (function () {
    try {
      var stored = localStorage.getItem('focusflow-theme');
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
  title: 'NewMind — 本地 AI 第二大脑与个人上下文工作台',
  description: '你的本地第二大脑，也是 AI 的个人上下文湖：集待办执行、番茄钟、小组件、双链笔记、本地 AI 知识库与 MCP 协议于一体。',
  icons: {
    icon: '/icons/app-icon-graphite.svg',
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
          <AppIconSync />
          <ScrollbarAutoHide />
          <ClipboardWatcher />
          <ReminderCenter />
          <Sidebar />
          <main className="flex-1 flex min-w-0 min-h-0 p-2 pl-0 overflow-hidden">
            <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden rounded-2xl bg-[var(--surface-canvas)] border border-[var(--border-canvas)] shadow-[var(--shadow-canvas)]">
              {children}
            </div>
          </main>
        </PomodoroProvider>
      </body>
    </html>
  );
}
