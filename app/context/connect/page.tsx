import { redirect } from 'next/navigation';

export default function ContextConnectPage() {
  redirect('/context?connect=1');
}
