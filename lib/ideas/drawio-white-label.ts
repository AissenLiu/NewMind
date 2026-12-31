/**
 * White-labeling & read-only canvas lock helper for embedded 「思维」 (draw.io).
 * - Replaces exported filenames with board title / `NewMind` (removing `drawio` / `未命名绘图`).
 * - Suppresses runtime `?` help icons & external brand links, and normalizes iframe document title.
 * - Mounts a single Lock (锁定) button on the left of the floating dock: when locked, editing and
 *   node dragging are disabled, open floating panels hide for clean viewing, and left-drag pans
 *   the canvas smoothly.
 */

const UNTITLED_PLACEHOLDER_SET = new Set([
  '未命名绘图',
  'untitled diagram',
  '未命名',
  'untitled',
]);

const ICON_LOCK_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';

const ICON_LOCK_CLOSED =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';

export function sanitizeBoardTitleForFilename(title?: string | null): string {
  const cleaned = (title ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'NewMind';
  if (UNTITLED_PLACEHOLDER_SET.has(cleaned.toLowerCase())) return 'NewMind';
  return cleaned;
}

export function sanitizeExportFilename(
  rawFilename: string,
  fallbackBase?: string | null
): string {
  if (!rawFilename) return `${sanitizeBoardTitleForFilename(fallbackBase)}.xml`;
  const base = sanitizeBoardTitleForFilename(fallbackBase);

  let next = rawFilename.trim();
  // Replace draw.io untitled placeholder prefix with board title / NewMind
  next = next.replace(/^(未命名绘图|Untitled Diagram)(?=\.|$)/i, base);

  // Embedded `.drawio.<ext>` marker (e.g. `Foo.drawio.png`, `NewMind Foo.drawio.png`)
  next = next.replace(/\.drawio(?=\.[a-z0-9]+$)/i, (_match, offset, full: string) => {
    const prefix = full.slice(0, offset);
    return /newmind/i.test(prefix) ? '' : '.NewMind';
  });

  // Trailing `.drawio` extension (e.g. `未命名绘图.drawio`)
  next = next.replace(/\.drawio$/i, (_match, offset, full: string) => {
    const prefix = full.slice(0, offset);
    return /newmind/i.test(prefix) ? '.xml' : '.NewMind.xml';
  });

  // Replace any remaining literal brand strings in filename
  next = next.replace(/draw\.io|diagrams\.net|drawio/gi, 'NewMind');

  return next;
}

type DrawioGraph = {
  stopEditing?: (cancel?: boolean) => void;
  clearSelection?: () => void;
  setEnabled?: (enabled: boolean) => void;
  setPanning?: (panning: boolean) => void;
  panningHandler?: {
    ignoreCell?: boolean;
    useLeftButtonForPanning?: boolean;
  };
  container?: {
    classList?: {
      add?: (name: string) => void;
      remove?: (name: string) => void;
      toggle?: (name: string, force?: boolean) => void;
    };
  };
};

type DrawioFloatingWindow = {
  window?: {
    setVisible?: (visible: boolean) => void;
  };
};

type DrawioUiInstance = {
  editor?: {
    graph?: DrawioGraph;
    getOrCreateFilename?: () => string;
  };
  pages?: unknown[];
  currentPage?: { getName?: () => string };
  sidebarWindow?: DrawioFloatingWindow;
  formatWindow?: DrawioFloatingWindow;
};

type DrawioWindow = Window & {
  __NM_EXPORT_TITLE__?: string;
  __NM_EDITOR_UI__?: DrawioUiInstance;
  __NM_LOCKED__?: boolean;
  __NM_FORCE_READONLY__?: boolean;
  __NM_DOCK_OBSERVED__?: boolean;
  EditorUi?: {
    prototype?: {
      __nmExportPatched?: boolean;
      getBaseFilename?: (noPage?: boolean) => string;
      createHelpIcon?: (...args: unknown[]) => unknown;
      setFileData?: (...args: unknown[]) => unknown;
      saveData?: (...args: unknown[]) => unknown;
      saveLocalFile?: (...args: unknown[]) => unknown;
      saveRequest?: (...args: unknown[]) => unknown;
    };
  };
  ExportDialog?: {
    __nmExportPatched?: boolean;
    saveLocalFile?: (...args: unknown[]) => unknown;
  };
};

function syncDockButtonStates(dw: DrawioWindow) {
  const doc = dw.document;
  if (!doc?.querySelector) return;
  const locked = Boolean(dw.__NM_FORCE_READONLY__ || dw.__NM_LOCKED__);

  const lockBtn = doc.querySelector(
    'div.geButtonGroup[data-nm-tools="1"] a[data-nm-tool="lock"]'
  ) as HTMLElement | null;
  if (lockBtn) {
    lockBtn.classList?.toggle?.('nm-tool-active', locked);
    lockBtn.setAttribute?.('aria-pressed', locked ? 'true' : 'false');
    lockBtn.setAttribute?.(
      'title',
      dw.__NM_FORCE_READONLY__
        ? '当前为只读模式'
        : locked
        ? '画布已锁定（点击解锁编辑）'
        : '锁定画布（只读浏览并支持拖拽平移）'
    );
    if (dw.__NM_FORCE_READONLY__) {
      lockBtn.setAttribute?.('disabled', 'disabled');
    } else {
      lockBtn.removeAttribute?.('disabled');
    }
    const nextIcon = locked ? ICON_LOCK_CLOSED : ICON_LOCK_OPEN;
    if (lockBtn.innerHTML !== nextIcon) {
      lockBtn.innerHTML = nextIcon;
    }
  }
}

function applyCanvasLockState(dw: DrawioWindow, ui?: DrawioUiInstance) {
  const activeUi = ui ?? dw.__NM_EDITOR_UI__;
  const graph = activeUi?.editor?.graph;
  const locked = Boolean(dw.__NM_FORCE_READONLY__ || dw.__NM_LOCKED__);

  if (graph) {
    if (locked) {
      graph.stopEditing?.(false);
      graph.clearSelection?.();
      graph.setEnabled?.(false);
      graph.setPanning?.(true);
      if (graph.panningHandler) {
        graph.panningHandler.ignoreCell = true;
        graph.panningHandler.useLeftButtonForPanning = true;
      }
      graph.container?.classList?.add?.('gePanMode');
      activeUi?.sidebarWindow?.window?.setVisible?.(false);
      activeUi?.formatWindow?.window?.setVisible?.(false);
    } else {
      graph.setEnabled?.(true);
      if (graph.panningHandler) {
        graph.panningHandler.ignoreCell = false;
        graph.panningHandler.useLeftButtonForPanning = false;
      }
      graph.container?.classList?.remove?.('gePanMode');
    }
  }

  syncDockButtonStates(dw);
}

function buildToolsGroup(dw: DrawioWindow): HTMLElement | null {
  const doc = dw.document;
  if (!doc?.createElement) return null;

  const group = doc.createElement('div');
  group.className = 'geButtonGroup';
  group.setAttribute('data-nm-tools', '1');

  const lockBtn = doc.createElement('a');
  lockBtn.className = 'geButton nm-dock-btn';
  lockBtn.setAttribute('data-nm-tool', 'lock');
  lockBtn.setAttribute('role', 'button');
  lockBtn.setAttribute('tabindex', '0');
  lockBtn.innerHTML = ICON_LOCK_OPEN;
  lockBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (dw.__NM_FORCE_READONLY__) return;
    dw.__NM_LOCKED__ = !dw.__NM_LOCKED__;
    applyCanvasLockState(dw);
  });

  group.appendChild(lockBtn);
  return group;
}

function ensureDockToolsMounted(dw: DrawioWindow) {
  const doc = dw.document;
  if (!doc?.querySelector) return;
  const menubar = doc.querySelector('div.geMenubarContainer');
  if (!menubar) return;

  const first = menubar.firstElementChild as HTMLElement | null;
  if (first?.getAttribute?.('data-nm-tools') === '1') {
    syncDockButtonStates(dw);
    return;
  }

  // Remove any misplaced duplicate before inserting at index 0
  const stale = menubar.querySelector('div.geButtonGroup[data-nm-tools="1"]');
  stale?.parentNode?.removeChild?.(stale);

  const group = buildToolsGroup(dw);
  if (!group) return;
  menubar.insertBefore(group, menubar.firstChild ?? null);
  syncDockButtonStates(dw);
}

function mountFloatingDockTools(dw: DrawioWindow, ui?: DrawioUiInstance) {
  if (ui) {
    dw.__NM_EDITOR_UI__ = ui;
  }

  ensureDockToolsMounted(dw);

  const menubar = dw.document?.querySelector?.('div.geMenubarContainer');
  if (
    menubar &&
    !dw.__NM_DOCK_OBSERVED__ &&
    typeof (dw as unknown as { MutationObserver?: typeof MutationObserver })
      .MutationObserver === 'function'
  ) {
    dw.__NM_DOCK_OBSERVED__ = true;
    const ObserverCtor = (
      dw as unknown as { MutationObserver: typeof MutationObserver }
    ).MutationObserver;
    const observer = new ObserverCtor(() => {
      ensureDockToolsMounted(dw);
    });
    observer.observe(menubar, { childList: true });
  }
}

export function applyDrawioExportWhiteLabel(
  win: Window | null | undefined,
  boardTitle?: string | null,
  options?: { readOnly?: boolean }
): void {
  if (!win) return;
  const dw = win as DrawioWindow;
  try {
    dw.__NM_EXPORT_TITLE__ = sanitizeBoardTitleForFilename(boardTitle);
    if (dw.document) {
      dw.document.title = '思维图表';
    }
    const forceReadOnly = Boolean(options?.readOnly);
    dw.__NM_FORCE_READONLY__ = forceReadOnly;
    if (typeof dw.__NM_LOCKED__ !== 'boolean') {
      dw.__NM_LOCKED__ = forceReadOnly;
    }

    const uiProto = dw.EditorUi?.prototype;
    if (uiProto && !uiProto.__nmExportPatched) {
      uiProto.__nmExportPatched = true;

      // Suppress all runtime `?` help icons pointing to drawio.com / diagrams.net
      uiProto.createHelpIcon = function () {
        const doc = dw.document;
        const stub = doc.createElement('span');
        stub.className = 'geHelpIcon';
        stub.style.display = 'none';
        return stub;
      };

      if (typeof uiProto.getBaseFilename === 'function') {
        uiProto.getBaseFilename = function (this: DrawioUiInstance, noPage?: boolean) {
          let name = dw.__NM_EXPORT_TITLE__ || 'NewMind';
          if (
            !noPage &&
            Array.isArray(this?.pages) &&
            this.pages.length > 1 &&
            typeof this?.currentPage?.getName === 'function'
          ) {
            const pageName = sanitizeBoardTitleForFilename(this.currentPage.getName());
            if (pageName && pageName !== 'NewMind') {
              name = `${name}-${pageName}`;
            }
          }
          return name.replace(/draw\.io|diagrams\.net|drawio/gi, 'NewMind');
        };
      }

      if (typeof uiProto.setFileData === 'function') {
        const origSetFileData = uiProto.setFileData;
        uiProto.setFileData = function (this: DrawioUiInstance, ...args: unknown[]) {
          const result = origSetFileData.apply(this, args);
          if (dw.document) {
            dw.document.title = '思维图表';
          }
          if (this?.editor && typeof this.editor.getOrCreateFilename === 'function') {
            this.editor.getOrCreateFilename = () =>
              `${dw.__NM_EXPORT_TITLE__ || 'NewMind'}.xml`;
          }
          mountFloatingDockTools(dw, this);
          applyCanvasLockState(dw, this);
          return result;
        };
      }

      if (typeof uiProto.saveData === 'function') {
        const origSaveData = uiProto.saveData;
        uiProto.saveData = function (this: unknown, ...args: unknown[]) {
          if (typeof args[0] === 'string') {
            args[0] = sanitizeExportFilename(args[0], dw.__NM_EXPORT_TITLE__);
          }
          return origSaveData.apply(this, args);
        };
      }

      if (typeof uiProto.saveLocalFile === 'function') {
        const origSaveLocalFile = uiProto.saveLocalFile;
        uiProto.saveLocalFile = function (this: unknown, ...args: unknown[]) {
          if (typeof args[1] === 'string') {
            args[1] = sanitizeExportFilename(args[1], dw.__NM_EXPORT_TITLE__);
          }
          return origSaveLocalFile.apply(this, args);
        };
      }

      if (typeof uiProto.saveRequest === 'function') {
        const origSaveRequest = uiProto.saveRequest;
        uiProto.saveRequest = function (this: unknown, ...args: unknown[]) {
          if (typeof args[0] === 'string') {
            args[0] = sanitizeExportFilename(args[0], dw.__NM_EXPORT_TITLE__);
          }
          return origSaveRequest.apply(this, args);
        };
      }
    }

    const exportDialog = dw.ExportDialog;
    if (exportDialog && !exportDialog.__nmExportPatched) {
      exportDialog.__nmExportPatched = true;
      if (typeof exportDialog.saveLocalFile === 'function') {
        const origDialogSave = exportDialog.saveLocalFile;
        exportDialog.saveLocalFile = function (this: unknown, ...args: unknown[]) {
          if (typeof args[2] === 'string') {
            args[2] = sanitizeExportFilename(args[2], dw.__NM_EXPORT_TITLE__);
          }
          return origDialogSave.apply(this, args);
        };
      }
    }

    mountFloatingDockTools(dw);
    if (dw.__NM_EDITOR_UI__) {
      applyCanvasLockState(dw, dw.__NM_EDITOR_UI__);
    }
  } catch {
    // Ignore cross-origin window access errors (e.g., online embed.diagrams.net fallback)
  }
}
