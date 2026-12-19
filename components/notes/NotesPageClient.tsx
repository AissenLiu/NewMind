'use client';

import { useEffect, useState } from 'react';
import type { LicenseStatus } from '@/lib/license';
import NotesWorkspace from '@/components/notes/NotesWorkspace';
import ProLicenseGate from '@/components/notes/ProLicenseGate';

export default function NotesPageClient() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [noteCount, setNoteCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [licRes, notesRes] = await Promise.all([
          fetch('/api/license'),
          fetch('/api/notes?limit=1'),
        ]);
        if (cancelled) return;
        if (licRes.ok) {
          setStatus((await licRes.json()) as LicenseStatus);
        } else {
          setStatus({
            active: false,
            edition: 'pro',
            holder: null,
            order: null,
            issuedAt: null,
            activatedAt: null,
            maskedKey: null,
          });
        }
        if (notesRes.ok) {
          const list = await notesRes.json();
          if (Array.isArray(list)) setNoteCount(list.length);
        }
      } catch {
        if (!cancelled) {
          setStatus({
            active: false,
            edition: 'pro',
            holder: null,
            order: null,
            issuedAt: null,
            activatedAt: null,
            maskedKey: null,
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-gray-400">
        正在校验本地授权...
      </div>
    );
  }

  if (!status?.active) {
    return (
      <ProLicenseGate
        existingNoteCount={noteCount}
        onActivated={(next) => setStatus(next)}
      />
    );
  }

  return <NotesWorkspace />;
}
