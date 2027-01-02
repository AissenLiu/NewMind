'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="今日待办" error={error} reset={reset} />;
}
