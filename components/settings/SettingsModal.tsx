'use client';

import { useCallback, useEffect, useState } from 'react';
import { Settings, X } from 'lucide-react';
import SettingsContent, {
  SETTINGS_TABS,
  type SettingsTab,
} from '@/components/settings/SettingsContent';

export const OPEN_SETTINGS_MODAL_EVENT = 'newmind:open-settings-modal';

export function openSettingsModal(tab: SettingsTab = 'models') {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_MODAL_EVENT, { detail: { tab } }));
}

export default function SettingsModal() {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>('models');

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = (e as CustomEvent<{ tab?: SettingsTab }>).detail?.tab;
      if (tab && SETTINGS_TABS.some((t) => t.id === tab)) {
        setActiveTab(tab);
      }
      setOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_MODAL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SETTINGS_MODAL_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4 sm:p-6 animate-apple-backdrop"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
        className="apple-sheet animate-apple-sheet flex flex-col w-full max-w-4xl h-[min(84vh,680px)] overflow-hidden bg-[var(--surface-canvas)]"
      >
        <header className="h-[52px] px-6 border-b border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.018em] text-gray-900">
            <Settings className="h-4 w-4 text-gray-500" />
            <span>设置</span>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="关闭设置"
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-gray-400 hover:bg-[var(--surface-subtle)] hover:text-gray-900 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <SettingsContent activeTab={activeTab} onSelectTab={setActiveTab} />
      </div>
    </div>
  );
}
