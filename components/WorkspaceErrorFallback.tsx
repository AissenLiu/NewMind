'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Home, RotateCcw } from 'lucide-react';

export interface WorkspaceErrorFallbackProps {
  workspaceName?: string;
  error: Error & { digest?: string };
  reset: () => void;
}

export default function WorkspaceErrorFallback({
  workspaceName = '当前工作区',
  error,
  reset,
}: WorkspaceErrorFallbackProps) {
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    console.error(`[NewMind:${workspaceName}] Uncaught render error:`, error);
  }, [workspaceName, error]);

  return (
    <div className="flex flex-1 min-w-0 min-h-0 items-center justify-center bg-[var(--surface-canvas)] p-6">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-elevated,var(--surface-canvas))] p-6 shadow-sm">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">
              {workspaceName}遇到了意外错误
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-gray-500 dark:text-gray-400">
              你的本地数据未受影响。可以尝试重新加载当前页面，或先返回今日待办继续工作。
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-gray-800 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重试当前页面
          </button>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3.5 py-2 text-[13px] font-medium text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/5"
          >
            <Home className="h-3.5 w-3.5" />
            回到今日待办
          </Link>
        </div>

        <div className="mt-4 border-t border-[var(--border-hairline)] pt-3">
          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[12px] text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-300"
          >
            {showDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {showDetails ? '隐藏错误详情' : '查看错误详情'}
          </button>
          {showDetails ? (
            <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-gray-50 p-2.5 text-[11px] leading-relaxed text-gray-600 dark:bg-black/30 dark:text-gray-300">
              {error?.message || 'Unknown error'}
              {error?.digest ? `\nDigest: ${error.digest}` : ''}
            </pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}
