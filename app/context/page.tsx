import { Suspense } from 'react';
import ContextGate from '@/components/context/ContextGate';
import ContextOverview from '@/components/context/ContextOverview';

export default function ContextOverviewPage() {
  return (
    <ContextGate>
      <Suspense fallback={null}>
        <ContextOverview />
      </Suspense>
    </ContextGate>
  );
}
