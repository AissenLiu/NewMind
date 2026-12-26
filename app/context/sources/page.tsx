import { redirect } from 'next/navigation';

export default async function ContextSourcesRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const sessionId = typeof sp.sessionId === 'string' ? sp.sessionId.trim() : '';
  if (sessionId) {
    redirect(`/context?sessions=1&sessionId=${encodeURIComponent(sessionId)}`);
  }
  redirect('/context?sessions=1');
}
