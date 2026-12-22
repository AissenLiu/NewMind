import ContextGate from '@/components/context/ContextGate';
import ContextConnectView from '@/components/context/ContextConnectView';

export default function ContextConnectPage() {
  return (
    <ContextGate>
      <ContextConnectView />
    </ContextGate>
  );
}
