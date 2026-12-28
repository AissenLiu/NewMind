'use client';

import { useCallback, useEffect, useState } from 'react';
import type { LicenseStatus } from '@/lib/license';
import NotesWorkspace from '@/components/notes/NotesWorkspace';
import ProLicenseGate from '@/components/notes/ProLicenseGate';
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

export default function NotesPageClient() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [noteCount, setNoteCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [readOnlyBrowse, setReadOnlyBrowse] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const [licRes, notesRes] = await Promise.all([
        fetch('/api/license', { cache: 'no-store' }),
        fetch('/api/notes?meta=1', { cache: 'no-store' }),
      ]);
      if (licRes.ok) {
        setStatus((await licRes.json()) as LicenseStatus);
      } else {
        setStatus(FALLBACK_LICENSE);
      }
      if (notesRes.ok) {
        const data = (await notesRes.json()) as { notes?: unknown[] } | unknown[];
        const list = Array.isArray(data) ? data : Array.isArray(data?.notes) ? data.notes : [];
        setNoteCount(list.length);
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
        正在打开笔记...
      </div>
    );
  }

  if (!status?.active) {
    if (status?.readOnlyFallback && readOnlyBrowse) {
      return (
        <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--surface-canvas)]">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--apple-orange-soft)] px-4 py-2 text-[12px] text-[var(--apple-orange)]">
            <span>
              14 天试用已到期，当前为只读保护模式：可自由查阅与导出已有笔记，编辑与新建需激活 NewMind Pro。
            </span>
            <div className="flex items-center gap-2">
              <a
                href="/api/notes/export"
                className="apple-btn-secondary h-7 px-2.5 text-[11.5px]"
              >
                导出全部笔记 (.zip)
              </a>
              <button
                type="button"
                onClick={() => openSettingsModal('license')}
                className="apple-btn-primary h-7 px-2.5 text-[11.5px] cursor-pointer"
              >
                激活 Pro
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1">
            <NotesWorkspace />
          </div>
        </div>
      );
    }

    return (
      <div className="relative h-full w-full">
        <ProLicenseGate
          existingNoteCount={noteCount}
          onActivated={(next) => setStatus(next)}
        />
        {status?.readOnlyFallback && noteCount > 0 && (
          <div className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2">
            <button
              type="button"
              onClick={() => setReadOnlyBrowse(true)}
              className="apple-btn-secondary h-9 px-4 text-[12.5px] shadow-md cursor-pointer"
            >
              以只读模式浏览已有的 {noteCount} 篇笔记
            </button>
          </div>
        )}
      </div>
    );
  }

  return <NotesWorkspace />;
}
