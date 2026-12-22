import { redirect } from 'next/navigation';

export default function LegacySessionsRedirect() {
  redirect('/context/observe?tab=ingest');
}
