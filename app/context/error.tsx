'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function ContextError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="AI 连接" error={error} reset={reset} />;
}
