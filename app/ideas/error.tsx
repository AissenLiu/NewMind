'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function IdeasError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="灵感白板" error={error} reset={reset} />;
}
