import { Suspense } from 'react';
import ContextGate from '@/components/context/ContextGate';
import ContextSourcesView from '@/components/context/ContextSourcesView';

export default function ContextSourcesPage() {
  return (
    <ContextGate>
      <Suspense fallback={null}>
        <ContextSourcesView />
      </Suspense>
    </ContextGate>
  );
}
