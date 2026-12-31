'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Excalidraw, MainMenu, WelcomeScreen } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

if (typeof window !== 'undefined') {
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
    '/sketch-assets/';
}

type ExcalidrawApi = {
  updateScene: (scene: {
    elements?: readonly Record<string, unknown>[];
    appState?: Record<string, unknown>;
    captureUpdate?: unknown;
  }) => void;
  scrollToContent: (
    target?: readonly Record<string, unknown>[],
    opts?: { fitToViewport?: boolean; animate?: boolean }
  ) => void;
  getSceneElementsIncludingDeleted?: () => readonly Record<string, unknown>[];
};

type Props = {
  boardId: string;
  title?: string;
  content: string;
  revision: number;
  readOnly?: boolean;
  onChangeContent: (nextContent: string) => void;
};

const SKETCH_LIBRARY_STORAGE_KEY = 'newmind-sketch-library';

function loadSavedLibraryItems(): readonly Record<string, unknown>[] {
  try {
    const raw = localStorage.getItem(SKETCH_LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLibraryItems(items: readonly unknown[]) {
  try {
    localStorage.setItem(SKETCH_LIBRARY_STORAGE_KEY, JSON.stringify(items));
  } catch {}
}

function parseScene(raw: string): {
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
} {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const elements = Array.isArray(parsed?.elements)
      ? (parsed.elements as Record<string, unknown>[])
      : [];
    const appState =
      parsed?.appState && typeof parsed.appState === 'object' && !Array.isArray(parsed.appState)
        ? { ...(parsed.appState as Record<string, unknown>) }
        : { viewBackgroundColor: '#ffffff', gridSize: null };
    const files =
      parsed?.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)
        ? { ...(parsed.files as Record<string, unknown>) }
        : {};
    return { elements, appState, files };
  } catch {
    return {
      elements: [],
      appState: { viewBackgroundColor: '#ffffff', gridSize: null },
      files: {},
    };
  }
}

function fingerprintElements(
  elements: readonly Record<string, unknown>[],
  bg: unknown,
  gridSize: unknown
): string {
  const parts = new Array<string>(elements.length);
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    parts[i] = `${String(el.id ?? '')}:${String(el.version ?? 0)}:${String(el.versionNonce ?? 0)}:${el.isDeleted ? 1 : 0}`;
  }
  return `${String(bg ?? '')}|${String(gridSize ?? '')}|${parts.join(',')}`;
}

export default function ExcalidrawCanvas({
  boardId,
  title,
  content,
  revision,
  readOnly = false,
  onChangeContent,
}: Props) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const apiRef = useRef<ExcalidrawApi | null>(null);
  const isApplyingRemoteRef = useRef(false);
  const lastFingerprintRef = useRef('');
  const lastAppliedKeyRef = useRef('');
  const initialSceneRef = useRef<{
    elements: Record<string, unknown>[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null>(null);

  if (!initialSceneRef.current) {
    initialSceneRef.current = parseScene(content);
    lastFingerprintRef.current = fingerprintElements(
      initialSceneRef.current.elements,
      initialSceneRef.current.appState.viewBackgroundColor,
      initialSceneRef.current.appState.gridSize
    );
    lastAppliedKeyRef.current = `${boardId}:${revision}`;
  }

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

  // 当切换白板、AI 生成、历史恢复或 MCP 外部更新时，同步到画布
  useEffect(() => {
    const nextKey = `${boardId}:${revision}`;
    if (lastAppliedKeyRef.current === nextKey) return;
    lastAppliedKeyRef.current = nextKey;

    const scene = parseScene(content);
    lastFingerprintRef.current = fingerprintElements(
      scene.elements,
      scene.appState.viewBackgroundColor,
      scene.appState.gridSize
    );

    const api = apiRef.current;
    if (!api) return;

    isApplyingRemoteRef.current = true;
    try {
      api.updateScene({
        elements: scene.elements,
        appState: {
          viewBackgroundColor: scene.appState.viewBackgroundColor ?? '#ffffff',
          gridSize: scene.appState.gridSize ?? null,
        },
      });
      if (scene.elements.length > 0) {
        window.setTimeout(() => {
          try {
            api.scrollToContent(scene.elements, { fitToViewport: true, animate: false });
          } catch {}
        }, 60);
      }
    } finally {
      window.setTimeout(() => {
        isApplyingRemoteRef.current = false;
      }, 150);
    }
  }, [boardId, revision, content]);

  const handleChange = useCallback(
    (
      elements: readonly Record<string, unknown>[],
      appState: Record<string, unknown>,
      files: Record<string, unknown>
    ) => {
      if (readOnly || isApplyingRemoteRef.current) return;
      const fp = fingerprintElements(
        elements,
        appState?.viewBackgroundColor,
        appState?.gridSize
      );
      if (fp === lastFingerprintRef.current) return;
      lastFingerprintRef.current = fp;

      const serialized = JSON.stringify({
        type: 'excalidraw',
        version: 2,
        source: 'newmind',
        elements,
        appState: {
          viewBackgroundColor: appState?.viewBackgroundColor ?? '#ffffff',
          gridSize: appState?.gridSize ?? null,
        },
        files: files ?? {},
      });
      onChangeContent(serialized);
    },
    [readOnly, onChangeContent]
  );

  const initialData = initialSceneRef.current;

  return (
    <div className="nm-sketch-canvas relative h-full w-full overflow-hidden">
      <Excalidraw
        name={title?.trim() || 'NewMind'}
        excalidrawAPI={(api) => {
          apiRef.current = api as unknown as ExcalidrawApi;
        }}
        initialData={{
          elements: initialData.elements as never,
          appState: {
            viewBackgroundColor: (initialData.appState.viewBackgroundColor as string) || '#ffffff',
            gridSize: (initialData.appState.gridSize as number | null | undefined) ?? undefined,
          },
          files: initialData.files as never,
          libraryItems: loadSavedLibraryItems() as never,
          scrollToContent: initialData.elements.length > 0,
        }}
        libraryReturnUrl={typeof window !== 'undefined' ? window.location.href : undefined}
        onLibraryChange={(items) => saveLibraryItems(items)}
        theme={theme}
        langCode="zh-CN"
        aiEnabled={false}
        viewModeEnabled={readOnly}
        onChange={(elements, appState, files) =>
          handleChange(
            elements as unknown as readonly Record<string, unknown>[],
            appState as unknown as Record<string, unknown>,
            files as unknown as Record<string, unknown>
          )
        }
        UIOptions={{
          canvasActions: {
            saveToActiveFile: false,
            toggleTheme: false,
          },
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Heading>
              自由手绘，随时捕捉灵感
            </WelcomeScreen.Center.Heading>
          </WelcomeScreen.Center>
        </WelcomeScreen>
      </Excalidraw>
    </div>
  );
}
