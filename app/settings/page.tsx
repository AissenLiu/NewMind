'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Loader2 } from 'lucide-react';
import SettingsContent, {
  SETTINGS_TABS,
  type SettingsTab,
} from '@/components/settings/SettingsContent';

function SettingsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get('tab') as SettingsTab | null;
  const queryTab: SettingsTab =
    rawTab && SETTINGS_TABS.some((t) => t.id === rawTab) ? rawTab : 'models';

  const [manualTab, setManualTab] = useState<{ base: SettingsTab; value: SettingsTab } | null>(
    null
  );
  const activeTab: SettingsTab =
    manualTab && manualTab.base === queryTab ? manualTab.value : queryTab;

  return (
    <div className="flex h-full w-full flex-col min-w-0 bg-[var(--surface-canvas)] overflow-hidden">
      <header
        data-tauri-drag-region
        className="h-12 px-6 border-b border-[var(--border-hairline)] flex items-center justify-between gap-4 shrink-0"
      >
        <h1 className="text-[14.5px] font-semibold tracking-[-0.015em] text-gray-900">设置</h1>
        <button
          type="button"
          onClick={() => router.back()}
          className="apple-btn-secondary h-8 px-3 text-[12px]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回
        </button>
      </header>
      <SettingsContent
        activeTab={activeTab}
        onSelectTab={(next) => setManualTab({ base: queryTab, value: next })}
      />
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
