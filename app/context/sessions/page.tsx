import { redirect } from 'next/navigation';

export default function ContextSessionsRedirectPage() {
  redirect('/context/observe?tab=ingest');
}
