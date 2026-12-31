import { Suspense } from 'react';
import IdeasPageClient from '@/components/ideas/IdeasPageClient';

export default function IdeasPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full w-full items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-gray-400">
          正在打开灵感...
        </div>
      }
    >
      <IdeasPageClient />
    </Suspense>
  );
}
