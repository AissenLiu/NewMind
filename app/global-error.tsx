'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[NewMind:GlobalError]', error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body className="flex min-h-screen items-center justify-center bg-[#f6f6f7] p-6 text-[#18181b] antialiased dark:bg-[#141416] dark:text-[#f4f4f5]">
        <div className="w-full max-w-md rounded-2xl border border-black/10 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#1c1c1f]">
          <h1 className="text-[16px] font-semibold">NewMind 遇到意外异常</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-black/60 dark:text-white/60">
            你的本地数据库与文件安全无损。点击下方按钮重新加载界面，若问题持续出现，可在设置中导出诊断报告。
          </p>
          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={reset}
              className="rounded-lg bg-[#18181b] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 dark:bg-white dark:text-[#18181b]"
            >
              重新加载
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a
              href="/"
              className="rounded-lg border border-black/10 px-4 py-2 text-[13px] font-medium hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/10"
            >
              返回首页
            </a>
          </div>
          {error?.message ? (
            <pre className="mt-4 max-h-32 overflow-auto rounded-lg bg-black/5 p-2.5 text-[11px] text-black/70 dark:bg-white/5 dark:text-white/70">
              {error.message}
              {error.digest ? `\nDigest: ${error.digest}` : ''}
            </pre>
          ) : null}
        </div>
      </body>
    </html>
  );
}
