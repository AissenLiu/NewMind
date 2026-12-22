'use client';

import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  History,
  Loader2,
  NotebookPen,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
} from 'lucide-react';
import type {
  WeKnoraWikiPage,
  WeKnoraWikiPageRevision,
  WeKnoraWikiStats,
} from '@/lib/weknora/types';

type WikiOverviewPayload = {
  kbId: string;
  initialized: boolean;
  stats: WeKnoraWikiStats | null;
  pages: WeKnoraWikiPage[];
  snapshotsCount: number;
  lastSyncedAt: string | null;
};

export default function ContextWikiView({ onNotify }: { onNotify: (msg: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [overview, setOverview] = useState<WikiOverviewPayload | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedSlug, setSelectedSlug] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('slug')?.trim() || null;
  });
  const [pageDetail, setPageDetail] = useState<WeKnoraWikiPage | null>(null);
  const [revisions, setRevisions] = useState<WeKnoraWikiPageRevision[]>([]);
  const [loadingPage, setLoadingPage] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [revertingVer, setRevertingVer] = useState<number | null>(null);

  const loadOverview = useCallback(async (q?: string) => {
    try {
      const url = q?.trim()
        ? `/api/brain/wiki?q=${encodeURIComponent(q.trim())}`
        : '/api/brain/wiki';
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as WikiOverviewPayload;
        setOverview(data);
        if (!selectedSlug && data.pages.length > 0) {
          setSelectedSlug(data.pages[0].slug);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [selectedSlug]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!selectedSlug) {
      setPageDetail(null);
      setRevisions([]);
      return;
    }
    let active = true;
    setLoadingPage(true);
    fetch(`/api/brain/wiki?slug=${encodeURIComponent(selectedSlug)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active || !d) return;
        setPageDetail(d.page || null);
        setRevisions(d.revisions || []);
      })
      .finally(() => {
        if (active) setLoadingPage(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSlug]);

  const handleSyncWiki = async (force = false) => {
    try {
      setSyncing(true);
      const res = await fetch('/api/brain/wiki', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync', force }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '编译百科失败');
      await loadOverview(searchQuery);
      onNotify(
        `个人百科已更新：刷新 ${json.updatedSnapshots} 篇，未变更 ${json.skippedSnapshots} 篇`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '编译失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleAdoptToNote = async () => {
    if (!pageDetail) return;
    try {
      setAdopting(true);
      const res = await fetch('/api/brain/wiki', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'adopt_note', slug: pageDetail.slug }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '采纳失败');
      onNotify(`已另存为笔记「${json.title}」（不会覆盖已有手写笔记）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '采纳失败');
    } finally {
      setAdopting(false);
    }
  };

  const handleRevert = async (version: number) => {
    if (!pageDetail) return;
    try {
      setRevertingVer(version);
      const res = await fetch('/api/brain/wiki', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revert', slug: pageDetail.slug, version }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || '回滚失败');
      setPageDetail(json.page);
      onNotify(`已回滚词条至版本 v${version}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setRevertingVer(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const pages = overview?.pages ?? [];

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* 顶部百科状态与控制条 */}
      <div className="px-5 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/40 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 text-[11.5px] text-gray-500">
          <span className="inline-flex items-center gap-1.5 font-medium text-gray-800">
            <BookOpen className="h-3.5 w-3.5 text-gray-400" />
            个人百科
          </span>
          <span className="font-mono text-[11px] text-gray-400">
            {pages.length} 个词条
          </span>
          {overview?.lastSyncedAt && (
            <span className="hidden sm:inline font-mono text-[10.5px] text-gray-400">
              上次更新 {new Date(overview.lastSyncedAt).toLocaleString('zh-CN')}
            </span>
          )}
        </div>

        {pages.length > 0 && (
          <div className="flex items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadOverview(searchQuery);
              }}
              className="relative w-44"
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索百科词条..."
                className="apple-input h-7.5 pl-8 pr-2 text-[11.5px]"
              />
            </form>
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncWiki(false)}
              className="apple-btn-primary h-7.5 px-3 text-[11.5px]"
            >
              {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              更新百科
            </button>
          </div>
        )}
      </div>

      {pages.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center max-w-md mx-auto space-y-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-gray-500">
            <Sparkles className="h-5 w-5" />
          </div>
          <h3 className="text-[14.5px] font-semibold text-gray-900">
            尚未生成个人百科词条
          </h3>
          <p className="text-[12px] text-gray-400 leading-relaxed">
            个人百科会把你的通用原则与各项目活跃记忆自动归纳成结构化词条，方便随时查阅，也绝不会修改你手写的笔记。
          </p>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncWiki(false)}
            className="apple-btn-primary h-8.5 px-4 text-[12px]"
          >
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            生成我的个人百科
          </button>
        </div>
      ) : (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
          {/* 左侧词条列表 */}
          <div className="lg:col-span-4 overflow-y-auto divide-y divide-[var(--border-hairline)]">
            {pages.map((p) => {
              const active = selectedSlug === p.slug;
              return (
                <button
                  key={p.slug}
                  type="button"
                  onClick={() => {
                    setSelectedSlug(p.slug);
                    setShowRevisions(false);
                  }}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active
                      ? 'bg-[var(--surface-sidebar-active)]'
                      : 'hover:bg-[var(--surface-inspector)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-gray-900 truncate">{p.title}</span>
                    <span className="font-mono text-[10px] text-gray-400 shrink-0">
                      v{p.version ?? 1}
                    </span>
                  </div>
                  {p.summary && (
                    <p className="mt-1 text-[11.5px] text-gray-400 line-clamp-2 leading-relaxed">
                      {p.summary}
                    </p>
                  )}
                </button>
              );
            })}
          </div>

          {/* 右侧词条阅读与采纳 */}
          <div className="lg:col-span-8 flex flex-col min-h-0 overflow-hidden bg-[var(--surface-canvas)]">
            {loadingPage ? (
              <div className="flex flex-1 items-center justify-center text-gray-400">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : !pageDetail ? (
              <div className="flex flex-1 items-center justify-center text-[12.5px] text-gray-400">
                点击左侧词条查看百科正文
              </div>
            ) : (
              <>
                <div className="px-6 py-3.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold text-gray-900 truncate">
                      {pageDetail.title}
                    </h2>
                    <div className="text-[11px] font-mono text-gray-400 mt-0.5">
                      版本 v{pageDetail.version ?? 1}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowRevisions((v) => !v)}
                      className="apple-btn-secondary h-7.5 px-2.5 text-[11.5px]"
                    >
                      <History className="h-3.5 w-3.5" />
                      历史 ({revisions.length})
                    </button>
                    <button
                      type="button"
                      disabled={adopting}
                      onClick={handleAdoptToNote}
                      className="apple-btn-primary h-7.5 px-3 text-[11.5px]"
                    >
                      {adopting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <NotebookPen className="h-3.5 w-3.5" />
                      )}
                      存为笔记
                    </button>
                  </div>
                </div>

                {showRevisions && revisions.length > 0 && (
                  <div className="px-6 py-3 border-b border-[var(--border-hairline)] bg-[var(--surface-inspector)]/60 space-y-2 shrink-0 max-h-48 overflow-y-auto">
                    <div className="text-[11px] font-medium text-gray-500">修订历史</div>
                    {revisions.map((rev) => (
                      <div
                        key={rev.version}
                        className="flex items-center justify-between gap-2 text-[11.5px]"
                      >
                        <div className="min-w-0 truncate text-gray-600">
                          <span className="font-mono text-gray-900 mr-2">v{rev.version}</span>
                          <span>{rev.summary || rev.title || '百科更新'}</span>
                        </div>
                        <button
                          type="button"
                          disabled={revertingVer === rev.version}
                          onClick={() => void handleRevert(rev.version)}
                          className="inline-flex items-center gap-1 text-[11px] text-gray-600 hover:text-gray-900 shrink-0"
                        >
                          <RotateCcw className="h-3 w-3" />
                          回滚
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex-1 overflow-y-auto px-6 py-5">
                  <article className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {pageDetail.content || '（暂无正文内容）'}
                    </ReactMarkdown>
                  </article>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
