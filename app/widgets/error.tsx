'use client';

import WorkspaceErrorFallback from '@/components/WorkspaceErrorFallback';

export default function WidgetsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <WorkspaceErrorFallback workspaceName="小组件工作区" error={error} reset={reset} />;
}
