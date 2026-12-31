import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAWIO_NEWMIND_THEME_CSS,
  DRAWIO_THEME_STYLE_ID,
} from '../drawio-theme-css';

test('DRAWIO_NEWMIND_THEME_CSS is non-empty and has balanced braces', () => {
  assert.ok(DRAWIO_THEME_STYLE_ID.length > 0);
  assert.ok(DRAWIO_NEWMIND_THEME_CSS.length > 500);

  let depth = 0;
  for (const ch of DRAWIO_NEWMIND_THEME_CSS) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'Unexpected closing brace in theme CSS');
  }
  assert.equal(depth, 0, 'Unbalanced braces in theme CSS');
});

test('DRAWIO_NEWMIND_THEME_CSS preserves white-labeling selectors', () => {
  for (const selector of [
    '.geFooterContainer',
    '.geStatusAlert',
    'diagrams.net',
    'draw.io',
  ]) {
    assert.ok(
      DRAWIO_NEWMIND_THEME_CSS.includes(selector),
      `Missing white-label selector: ${selector}`
    );
  }
});

test('DRAWIO_NEWMIND_THEME_CSS covers core NewMind-themed draw.io regions', () => {
  for (const selector of [
    '.geMenubarContainer',
    '.geTabContainer',
    '.mxPopupMenu',
    '.mxWindow',
    '.gePrimaryBtn',
    '.geDarkMode',
    '.geStyleButton',
    'td.mxPopupMenuIcon + td.mxPopupMenuItem',
    'top: 0px !important',
    '--nm-island-shadow',
    'translateX(-50%)',
    '--nm-pill-bg',
    '.geButtonGroup a.geButton',
    '--ge-panel-color',
    '.geInlineToolbarUi',
    '.geFormatTitle',
    '.geZoomInput',
    '.geHelpIcon',
    'drawio.com',
    '.nm-dock-btn',
    '.nm-tool-active',
  ]) {
    assert.ok(
      DRAWIO_NEWMIND_THEME_CSS.includes(selector),
      `Missing themed token/selector: ${selector}`
    );
  }
});
