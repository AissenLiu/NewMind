import { redirect } from 'next/navigation';

export default async function ContextObserveRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ client?: string; tab?: string }>;
}) {
  const sp = await searchParams;
  const qs = new URLSearchParams({ observe: '1' });
  if (sp.client) qs.set('client', sp.client);
  if (sp.tab) qs.set('tab', sp.tab);
  redirect(`/context?${qs.toString()}`);
}
