import { redirect } from 'next/navigation';

export default function LegacyBrainRedirect() {
  redirect('/context/memory');
}
