'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function NotesError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="笔记工作区" error={error} reset={reset} />;
}
