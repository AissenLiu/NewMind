import ContextGate from '@/components/context/ContextGate';
import ContextOverview from '@/components/context/ContextOverview';

export default function ContextOverviewPage() {
  return (
    <ContextGate>
      <ContextOverview />
    </ContextGate>
  );
}
