'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'newmind-theme';

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

export default function ThemeToggle({ collapsed = false }: { collapsed?: boolean }) {
  const [theme, setTheme] = useState<Theme>('light');

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const currentTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      setTheme(currentTheme);
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  const handleToggle = () => {
    setTheme(nextTheme);
    applyTheme(nextTheme);
    try {
      localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch {}
  };

  return (
    <button
      onClick={handleToggle}
      title={`切换为${nextTheme === 'dark' ? '深色' : '浅色'}模式`}
      className={`w-full flex items-center ${
        collapsed ? 'justify-center px-0' : 'justify-between px-2.5'
      } h-[34px] rounded-[var(--radius-sm)] text-[13px] font-medium text-gray-500 hover:bg-[var(--surface-sidebar-hover)] hover:text-gray-900 transition-colors cursor-pointer`}
      aria-label={`切换为${nextTheme === 'dark' ? '深色' : '浅色'}模式`}
    >
      <span className="flex items-center gap-2.5 min-w-0">
        {theme === 'dark' ? (
          <Sun className="w-4 h-4 shrink-0 text-gray-400" />
        ) : (
          <Moon className="w-4 h-4 shrink-0 text-gray-400" />
        )}
        {!collapsed && <span className="truncate">外观</span>}
      </span>
      {!collapsed && (
        <span className="text-[12px] text-gray-400 shrink-0">
          {theme === 'dark' ? '深色' : '浅色'}
        </span>
      )}
    </button>
  );
}
