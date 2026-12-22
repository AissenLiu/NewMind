import { Suspense } from 'react';
import ContextGate from '@/components/context/ContextGate';
import ContextObserveView from '@/components/context/ContextObserveView';

export default function ContextObservePage() {
  return (
    <ContextGate>
      <Suspense fallback={null}>
        <ContextObserveView />
      </Suspense>
    </ContextGate>
  );
}
