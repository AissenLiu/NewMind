'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, WifiOff } from 'lucide-react';
import {
  DRAWIO_NEWMIND_THEME_CSS,
  DRAWIO_THEME_STYLE_ID,
} from '@/lib/ideas/drawio-theme-css';
import { applyDrawioExportWhiteLabel } from '@/lib/ideas/drawio-white-label';

type Props = {
  boardId: string;
  title?: string;
  xml: string;
  revision: number;
  readOnly?: boolean;
  onChangeXml: (nextXml: string) => void;
};

type EngineStatus = {
  offlineReady: boolean;
  embedUrl: string;
};

export default function DrawioCanvas({
  boardId,
  title,
  xml,
  revision,
  readOnly = false,
  onChangeXml,
}: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [ready, setReady] = useState(false);
  const [loadTimeout, setLoadTimeout] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const latestXmlRef = useRef(xml);
  const latestTitleRef = useRef(title);
  const lastLoadedHashRef = useRef('');
  const suppressSaveUntilRef = useRef(0);
  const lastAppliedKeyRef = useRef('');

  useEffect(() => {
    latestXmlRef.current = xml;
  }, [xml]);

  useEffect(() => {
    latestTitleRef.current = title;
    applyDrawioExportWhiteLabel(iframeRef.current?.contentWindow, title, { readOnly });
  }, [title, readOnly, ready]);

  useEffect(() => {
    const readTheme = () => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    };
    readTheme();
    const observer = new MutationObserver(readTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/ideas/drawio-status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: EngineStatus | null) => {
        if (!active) return;
        setStatus(
          d ?? {
            offlineReady: false,
            embedUrl: 'https://embed.diagrams.net',
          }
        );
      })
      .catch(() => {
        if (active) {
          setStatus({
            offlineReady: false,
            embedUrl: 'https://embed.diagrams.net',
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const iframeSrc = useMemo(() => {
    if (!status) return '';
    const params = new URLSearchParams({
      embed: '1',
      proto: 'json',
      configure: '1',
      splash: '0',
      spin: '0',
      libraries: '1',
      noSaveBtn: '1',
      noExitBtn: '1',
      saveAndExit: '0',
      lang: 'zh',
      ui: 'min',
      dark: theme === 'dark' ? '1' : '0',
      ...(readOnly ? { chrome: '0' } : {}),
    });
    return `${status.embedUrl}?${params.toString()}`;
  }, [status, theme, readOnly]);

  const injectSameOriginThemeStyle = () => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (!doc?.head) return;
      let styleEl = doc.getElementById(DRAWIO_THEME_STYLE_ID) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = DRAWIO_THEME_STYLE_ID;
      }
      styleEl.textContent = DRAWIO_NEWMIND_THEME_CSS;
      // Always append to the end of <head> so NewMind overrides sit after grapheditor.css
      doc.head.appendChild(styleEl);
    } catch {
      // Cross-origin fallback (embed.diagrams.net) relies on postMessage configure CSS
    }
    applyDrawioExportWhiteLabel(iframeRef.current?.contentWindow, latestTitleRef.current, {
      readOnly,
    });
  };

  const sendLoadXml = (targetXml: string) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    suppressSaveUntilRef.current = Date.now() + 900;
    lastLoadedHashRef.current = targetXml;
    win.postMessage(
      JSON.stringify({
        action: 'load',
        autosave: readOnly ? 0 : 1,
        xml: targetXml,
      }),
      '*'
    );
  };

  useEffect(() => {
    setReady(false);
    setLoadTimeout(false);
    if (!iframeSrc) return;
    const timer = window.setTimeout(() => {
      setLoadTimeout(true);
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [iframeSrc, reloadNonce]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (!event.data) return;

      let msg: { event?: string; xml?: string } | null = null;
      if (typeof event.data === 'string') {
        if (event.data === 'ready') {
          msg = { event: 'init' };
        } else {
          try {
            msg = JSON.parse(event.data) as { event?: string; xml?: string };
          } catch {
            return;
          }
        }
      } else if (typeof event.data === 'object') {
        msg = event.data as { event?: string; xml?: string };
      }

      if (!msg?.event) return;

      if (msg.event === 'configure') {
        iframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({
            action: 'configure',
            config: {
              css: DRAWIO_NEWMIND_THEME_CSS,
              hideMenuItems: ['help', 'about', 'quickStart', 'support', 'downloadDesktop'],
              hideMenus: ['help'],
            },
          }),
          '*'
        );
        return;
      }

      if (msg.event === 'init') {
        injectSameOriginThemeStyle();
        setReady(true);
        setLoadTimeout(false);
        lastAppliedKeyRef.current = `${boardId}:${revision}`;
        sendLoadXml(latestXmlRef.current);
        return;
      }

      if ((msg.event === 'autosave' || msg.event === 'save') && typeof msg.xml === 'string') {
        if (readOnly) return;
        if (Date.now() < suppressSaveUntilRef.current) return;
        if (!msg.xml.trim() || msg.xml === lastLoadedHashRef.current) return;
        lastLoadedHashRef.current = msg.xml;
        onChangeXml(msg.xml);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, readOnly, onChangeXml]);

  // 外部更新（切换图表、AI 生图、恢复历史或 MCP 写入）时重新加载
  useEffect(() => {
    if (!ready) return;
    const nextKey = `${boardId}:${revision}`;
    if (lastAppliedKeyRef.current === nextKey) return;
    lastAppliedKeyRef.current = nextKey;
    sendLoadXml(xml);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, boardId, revision, xml]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--surface-canvas)]">
      {iframeSrc && (
        <iframe
          key={`${iframeSrc}:${reloadNonce}`}
          ref={iframeRef}
          src={iframeSrc}
          onLoad={injectSameOriginThemeStyle}
          title="思维图表编辑器"
          className="h-full w-full border-0"
          allow="clipboard-read; clipboard-write"
        />
      )}

      {/* 加载中遮罩 */}
      {!ready && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)]/95 px-6 text-center">
          {loadTimeout ? (
            <>
              <WifiOff className="h-6 w-6 text-gray-400" />
              <div className="space-y-1">
                <p className="text-[13.5px] font-medium text-gray-900">
                  思维画布加载超时
                </p>
                <p className="max-w-sm text-[12px] leading-relaxed text-gray-500">
                  画布资源未能正常响应，请点击重新加载。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="apple-btn-secondary h-8 px-3.5 text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重新加载
              </button>
            </>
          ) : (
            <>
              <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
              <p className="text-[12.5px] text-gray-400">正在加载思维画布...</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
