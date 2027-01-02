'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function KnowledgeError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="知识库" error={error} reset={reset} />;
}
