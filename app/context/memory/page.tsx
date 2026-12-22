import { Suspense } from 'react';
import ContextGate from '@/components/context/ContextGate';
import ContextMemoryView from '@/components/context/ContextMemoryView';

export default function ContextMemoryPage() {
  return (
    <ContextGate>
      <Suspense>
        <ContextMemoryView />
      </Suspense>
    </ContextGate>
  );
}
