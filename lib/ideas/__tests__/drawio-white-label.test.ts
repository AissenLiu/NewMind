import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDrawioExportWhiteLabel,
  sanitizeBoardTitleForFilename,
  sanitizeExportFilename,
} from '../drawio-white-label';

test('sanitizeBoardTitleForFilename cleans unsafe characters and falls back to NewMind', () => {
  assert.equal(sanitizeBoardTitleForFilename(''), 'NewMind');
  assert.equal(sanitizeBoardTitleForFilename('   '), 'NewMind');
  assert.equal(sanitizeBoardTitleForFilename(null), 'NewMind');
  assert.equal(sanitizeBoardTitleForFilename('未命名绘图'), 'NewMind');
  assert.equal(sanitizeBoardTitleForFilename('Untitled Diagram'), 'NewMind');
  assert.equal(sanitizeBoardTitleForFilename('未命名'), 'NewMind');
  assert.equal(
    sanitizeBoardTitleForFilename('  用户/登录:流程*图?  '),
    '用户 登录 流程 图'
  );
  assert.equal(
    sanitizeBoardTitleForFilename('NewMind 本地优先系统架构图'),
    'NewMind 本地优先系统架构图'
  );
});

test('sanitizeExportFilename removes draw.io brand markers without duplicating NewMind', () => {
  assert.equal(sanitizeExportFilename('未命名绘图.drawio.png'), 'NewMind.png');
  assert.equal(
    sanitizeExportFilename('NewMind 本地优先系统架构图.drawio.png'),
    'NewMind 本地优先系统架构图.png'
  );
  assert.equal(
    sanitizeExportFilename('用户登录与鉴权流程图.drawio.png'),
    '用户登录与鉴权流程图.NewMind.png'
  );
  assert.equal(
    sanitizeExportFilename('用户登录与鉴权流程图.drawio.svg'),
    '用户登录与鉴权流程图.NewMind.svg'
  );
  assert.equal(
    sanitizeExportFilename('用户登录与鉴权流程图.drawio.xml'),
    '用户登录与鉴权流程图.NewMind.xml'
  );
  assert.equal(sanitizeExportFilename('未命名绘图.drawio'), 'NewMind.xml');
  assert.equal(sanitizeExportFilename('Untitled Diagram.drawio.pdf'), 'NewMind.pdf');
  assert.equal(
    sanitizeExportFilename('未命名绘图.drawio.png', '系统架构'),
    '系统架构.NewMind.png'
  );
});

test('applyDrawioExportWhiteLabel patches hooks idempotently and tracks title changes', () => {
  const calls: Record<string, string> = {};

  function MockEditorUi(this: { editor: { getOrCreateFilename?: () => string } }) {
    this.editor = { getOrCreateFilename: () => 'drawing-1.xml' };
  }
  MockEditorUi.prototype.getBaseFilename = () => '未命名绘图';
  MockEditorUi.prototype.setFileData = function () {
    return 'ok';
  };
  MockEditorUi.prototype.saveData = (filename: string) => {
    calls.saveData = filename;
  };
  MockEditorUi.prototype.saveLocalFile = (_data: string, filename: string) => {
    calls.saveLocalFile = filename;
  };
  MockEditorUi.prototype.saveRequest = (filename: string) => {
    calls.saveRequest = filename;
  };

  const mockWin = {
    EditorUi: MockEditorUi,
    ExportDialog: {
      saveLocalFile: (_ui: unknown, _data: string, filename: string) => {
        calls.exportDialog = filename;
      },
    },
  } as unknown as Window;

  applyDrawioExportWhiteLabel(mockWin, '用户登录与鉴权流程图');
  // Calling twice must be idempotent (no double-wrapping)
  applyDrawioExportWhiteLabel(mockWin, '用户登录与鉴权流程图');

  const ui = new (MockEditorUi as unknown as new () => {
    editor: { getOrCreateFilename: () => string };
    getBaseFilename: (noPage?: boolean) => string;
    setFileData: () => string;
    saveData: (filename: string) => void;
    saveLocalFile: (data: string, filename: string) => void;
    saveRequest: (filename: string) => void;
  })();

  assert.equal(ui.getBaseFilename(true), '用户登录与鉴权流程图');
  assert.equal(ui.setFileData(), 'ok');
  assert.equal(ui.editor.getOrCreateFilename(), '用户登录与鉴权流程图.xml');

  ui.saveData('用户登录与鉴权流程图.drawio.png');
  ui.saveLocalFile('<xml/>', '未命名绘图.drawio');
  ui.saveRequest('NewMind 架构.drawio.svg');
  (mockWin as unknown as { ExportDialog: { saveLocalFile: (u: unknown, d: string, f: string) => void } }).ExportDialog.saveLocalFile(
    ui,
    '<xml/>',
    'Untitled Diagram.drawio.xml'
  );

  assert.equal(calls.saveData, '用户登录与鉴权流程图.NewMind.png');
  assert.equal(calls.saveLocalFile, '用户登录与鉴权流程图.NewMind.xml');
  assert.equal(calls.saveRequest, 'NewMind 架构.svg');
  assert.equal(calls.exportDialog, '用户登录与鉴权流程图.NewMind.xml');

  // Renaming board immediately updates subsequent exports
  applyDrawioExportWhiteLabel(mockWin, 'NewMind 核心架构');
  assert.equal(ui.getBaseFilename(true), 'NewMind 核心架构');
  assert.equal(ui.editor.getOrCreateFilename(), 'NewMind 核心架构.xml');
});

test('applyDrawioExportWhiteLabel suppresses createHelpIcon, sets title, and mounts Lock-only tool', () => {
  type FakeEl = {
    tagName: string;
    className: string;
    style: Record<string, string>;
    innerHTML: string;
    attrs: Record<string, string>;
    children: FakeEl[];
    listeners: Record<string, Array<(e: { preventDefault: () => void; stopPropagation: () => void }) => void>>;
    firstElementChild: FakeEl | null;
    firstChild: FakeEl | null;
    parentNode: FakeEl | null;
    classList: {
      add: (n: string) => void;
      remove: (n: string) => void;
      toggle: (n: string, force?: boolean) => void;
      contains: (n: string) => boolean;
    };
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    removeAttribute: (k: string) => void;
    appendChild: (c: FakeEl) => FakeEl;
    insertBefore: (c: FakeEl, ref: FakeEl | null) => FakeEl;
    removeChild: (c: FakeEl) => FakeEl;
    addEventListener: (ev: string, fn: (e: { preventDefault: () => void; stopPropagation: () => void }) => void) => void;
    click: () => void;
    querySelector: (sel: string) => FakeEl | null;
  };

  function makeEl(tag: string): FakeEl {
    const classes = new Set<string>();
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      className: '',
      style: {},
      innerHTML: '',
      attrs: {},
      children: [],
      listeners: {},
      parentNode: null,
      get firstElementChild() {
        return el.children[0] ?? null;
      },
      get firstChild() {
        return el.children[0] ?? null;
      },
      classList: {
        add: (n) => classes.add(n),
        remove: (n) => classes.delete(n),
        toggle: (n, force) => {
          const next = force === undefined ? !classes.has(n) : force;
          if (next) classes.add(n);
          else classes.delete(n);
        },
        contains: (n) => classes.has(n),
      },
      setAttribute: (k, v) => {
        el.attrs[k] = v;
      },
      getAttribute: (k) => el.attrs[k] ?? null,
      removeAttribute: (k) => {
        delete el.attrs[k];
      },
      appendChild: (c) => {
        c.parentNode = el;
        el.children.push(c);
        return c;
      },
      insertBefore: (c, ref) => {
        c.parentNode = el;
        if (!ref) el.children.push(c);
        else {
          const idx = el.children.indexOf(ref);
          if (idx >= 0) el.children.splice(idx, 0, c);
          else el.children.push(c);
        }
        return c;
      },
      removeChild: (c) => {
        const idx = el.children.indexOf(c);
        if (idx >= 0) el.children.splice(idx, 1);
        c.parentNode = null;
        return c;
      },
      addEventListener: (ev, fn) => {
        (el.listeners[ev] ||= []).push(fn);
      },
      click: () => {
        for (const fn of el.listeners.click || []) {
          fn({ preventDefault: () => {}, stopPropagation: () => {} });
        }
      },
      querySelector: (sel) => {
        if (sel === 'div.geButtonGroup[data-nm-tools="1"] a[data-nm-tool="lock"]') {
          const grp = el.querySelector('div.geButtonGroup[data-nm-tools="1"]');
          return grp?.children.find((c) => c.attrs['data-nm-tool'] === 'lock') ?? null;
        }
        if (sel === 'div.geButtonGroup[data-nm-tools="1"] a[data-nm-tool="hand"]') {
          const grp = el.querySelector('div.geButtonGroup[data-nm-tools="1"]');
          return grp?.children.find((c) => c.attrs['data-nm-tool'] === 'hand') ?? null;
        }
        if (sel === 'div.geButtonGroup[data-nm-tools="1"]') {
          return el.children.find((c) => c.attrs['data-nm-tools'] === '1') ?? null;
        }
        if (sel === 'div.geMenubarContainer') {
          return menubar;
        }
        return null;
      },
    };
    return el;
  }

  const menubar = makeEl('div');
  menubar.className = 'geMenubarContainer';
  const existingGroup = makeEl('div');
  existingGroup.className = 'geButtonGroup';
  menubar.appendChild(existingGroup);

  const state = {
    enabled: true,
    panning: false,
    sidebarVisible: true,
    formatVisible: true,
  };
  const graphContainer = makeEl('div');
  const mockGraph = {
    stopEditing: () => {},
    clearSelection: () => {},
    setEnabled: (v: boolean) => {
      state.enabled = v;
    },
    setPanning: (v: boolean) => {
      state.panning = v;
    },
    panningHandler: { ignoreCell: false, useLeftButtonForPanning: false },
    container: graphContainer,
  };

  function MockEditorUi(this: {
    editor: { graph: typeof mockGraph; getOrCreateFilename?: () => string };
    sidebarWindow: { window: { setVisible: (v: boolean) => void } };
    formatWindow: { window: { setVisible: (v: boolean) => void } };
  }) {
    this.editor = { graph: mockGraph, getOrCreateFilename: () => 'drawing-1.xml' };
    this.sidebarWindow = { window: { setVisible: (v: boolean) => (state.sidebarVisible = v) } };
    this.formatWindow = { window: { setVisible: (v: boolean) => (state.formatVisible = v) } };
  }
  MockEditorUi.prototype.createHelpIcon = () => makeEl('a');
  MockEditorUi.prototype.setFileData = () => 'ok';

  const doc = {
    title: 'draw.io',
    createElement: (tag: string) => makeEl(tag),
    querySelector: (sel: string) => menubar.querySelector(sel),
  };

  const mockWin = {
    document: doc,
    EditorUi: MockEditorUi,
  } as unknown as Window;

  applyDrawioExportWhiteLabel(mockWin, '测试图表');
  assert.equal(doc.title, '思维图表');

  const helpStub = (MockEditorUi.prototype.createHelpIcon as unknown as () => FakeEl)();
  assert.equal(helpStub.className, 'geHelpIcon');
  assert.equal(helpStub.style.display, 'none');
  assert.equal(helpStub.getAttribute('title'), null);

  const ui = new (MockEditorUi as unknown as new () => { setFileData: () => string })();
  ui.setFileData();

  // Dock group inserted as firstChild ahead of existing group with ONLY Lock button
  assert.equal(menubar.children.length, 2);
  assert.equal(menubar.children[0].getAttribute('data-nm-tools'), '1');
  assert.equal(menubar.children[0].children.length, 1);

  const lockBtn = doc.querySelector('div.geButtonGroup[data-nm-tools="1"] a[data-nm-tool="lock"]')!;
  const handBtn = doc.querySelector('div.geButtonGroup[data-nm-tools="1"] a[data-nm-tool="hand"]');
  assert.ok(lockBtn);
  assert.equal(handBtn, null);

  // Toggle Lock on -> disables editing, enables read-only panning, hides floating panels
  lockBtn.click();
  assert.equal(state.enabled, false);
  assert.equal(state.panning, true);
  assert.equal(mockGraph.panningHandler.ignoreCell, true);
  assert.equal(mockGraph.panningHandler.useLeftButtonForPanning, true);
  assert.equal(graphContainer.classList.contains('gePanMode'), true);
  assert.equal(state.sidebarVisible, false);
  assert.equal(state.formatVisible, false);
  assert.equal(lockBtn.classList.contains('nm-tool-active'), true);

  // Toggle Lock off -> restores editing and clears panning flags
  lockBtn.click();
  assert.equal(state.enabled, true);
  assert.equal(mockGraph.panningHandler.ignoreCell, false);
  assert.equal(mockGraph.panningHandler.useLeftButtonForPanning, false);
  assert.equal(graphContainer.classList.contains('gePanMode'), false);
  assert.equal(lockBtn.classList.contains('nm-tool-active'), false);

  // Forced read-only prevents unlocking
  applyDrawioExportWhiteLabel(mockWin, '只读图表', { readOnly: true });
  assert.equal(state.enabled, false);
  assert.equal(lockBtn.getAttribute('disabled'), 'disabled');
  lockBtn.click();
  assert.equal(state.enabled, false);
});
