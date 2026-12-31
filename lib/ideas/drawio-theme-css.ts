/**
 * NewMind + Excalidraw-inspired floating-island theme stylesheet injected into
 * the embedded 「思维」 (draw.io v33.x) iframe.
 * Aligns 「思维」 with 「手绘」: full-bleed canvas, seamless centered floating
 * tool dock with 34×34 rounded buttons & soft lavender hover, compact
 * bottom-left pill (Zoom + Page tabs), and floating island panels & inline
 * selection toolbar across both Light and Dark modes.
 */

export const DRAWIO_THEME_STYLE_ID = 'nm-drawio-theme';

const CHEVRON_UP_LIGHT = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23111113' stroke-opacity='0.58' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m18 15-6-6-6 6'/%3E%3C/svg%3E")`;
const CHEVRON_UP_DARK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23f5f5f7' stroke-opacity='0.68' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m18 15-6-6-6 6'/%3E%3C/svg%3E")`;

export const DRAWIO_NEWMIND_THEME_CSS = `
/* ==================== 1. Design Tokens ==================== */
:root {
  --nm-font-sans:
    -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", sans-serif;
  --nm-font-mono:
    ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  /* Light mode tokens (matched to Excalidraw 「手绘」 + NewMind) */
  --nm-surface-bar: #fafafa;
  --nm-surface-canvas: #ffffff;
  --nm-surface-elevated: #ffffff;
  --nm-surface-popover: #ffffff;
  --nm-surface-subtle: rgba(0, 0, 0, 0.036);
  --nm-surface-hover: rgba(0, 0, 0, 0.055);
  --nm-surface-active: rgba(0, 0, 0, 0.085);
  --nm-border-hairline: rgba(0, 0, 0, 0.075);
  --nm-border-control: rgba(0, 0, 0, 0.115);
  --nm-text-primary: #111113;
  --nm-text-secondary: rgba(17, 17, 19, 0.64);
  --nm-text-tertiary: rgba(17, 17, 19, 0.44);
  --nm-btn-primary-bg: #111113;
  --nm-btn-primary-hover: #27272a;
  --nm-btn-primary-fg: #ffffff;

  /* Floating island & soft pill tokens */
  --nm-island-bg: #ffffff;
  --nm-island-border: rgba(0, 0, 0, 0.06);
  --nm-island-shadow:
    0 0 0.93px rgba(0, 0, 0, 0.17),
    0 0 3.13px rgba(0, 0, 0, 0.08),
    0 7px 14px rgba(0, 0, 0, 0.05);
  --nm-pill-bg: #ececf4;
  --nm-pill-hover: #e3e2f0;
  --nm-pill-border: rgba(0, 0, 0, 0.04);
  --nm-pill-shadow:
    0 0 0.5px rgba(0, 0, 0, 0.08),
    0 2px 6px rgba(0, 0, 0, 0.04);
  --nm-hover-soft: #f1f0ff;
  --nm-accent-soft: #e0dfff;

  --nm-shadow-card:
    0 0.5px 1px rgba(0, 0, 0, 0.035),
    0 1px 2px rgba(0, 0, 0, 0.025);
  --nm-shadow-popover: var(--nm-island-shadow);
  --nm-shadow-sheet:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 24px 60px -12px rgba(0, 0, 0, 0.18),
    0 4px 14px rgba(0, 0, 0, 0.05);
  --nm-shadow-page:
    0 1px 3px rgba(0, 0, 0, 0.06),
    0 0 0 1px rgba(0, 0, 0, 0.04);
  --nm-ring-focus: 0 0 0 3px rgba(0, 0, 0, 0.07);
  --nm-scrollbar-thumb: rgba(0, 0, 0, 0.16);
  --nm-scrollbar-thumb-hover: rgba(0, 0, 0, 0.3);

  /* Override draw.io v26 & v33 native root variables (Light) */
  --panel-color: #ffffff;
  --ge-panel-color: #ffffff;
  --toolbar-color: #ffffff;
  --workspace-color: #ffffff;
  --inactive-color: #f4f4f8;
  --active-color: #e0dfff;
  --primary-color: #111113;
  --primary-hover-color: #27272a;
  --accent-color: #f1f0ff;
  --accent-hover-color: #e0dfff;
  --accent-text-color: #111113;
  --highlight-color: #f1f0ff;
  --dialog-color: #ffffff;
  --card-color: #ffffff;
  --field-color: #f4f4f8;
  --field-border-color: rgba(0, 0, 0, 0.1);
  --soft-color: #ececf4;
  --soft-hover-color: #e3e2f0;
  --selected-color: #e0dfff;
  --selected-hover-color: #d5d3fc;
  --border-color: rgba(0, 0, 0, 0.08);
  --text-color: #111113;

  /* Override draw.io v26 & v33 native root variables (Dark) */
  --dark-color: #1c1e22;
  --dark-panel-color: #232329;
  --ge-dark-panel-color: #232329;
  --dark-toolbar-color: #232329;
  --dark-dialog-color: #232329;
  --dark-card-color: #232329;
  --dark-field-color: rgba(255, 255, 255, 0.06);
  --dark-field-border-color: rgba(255, 255, 255, 0.12);
  --dark-soft-color: #2b2b33;
  --dark-soft-hover-color: #34343e;
  --dark-highlight-color: #1c1e22;
  --dark-border-color: rgba(255, 255, 255, 0.1);
  --dark-text-color: #f5f5f7;
  --dark-header-color: #232329;
  --dark-accent-color: #403e6a;
  --dark-active-accent-color: #4d4b7d;
}

html body.geEditor:not(.geDarkMode) {
  --nm-surface-bar: #fafafa;
  --nm-surface-canvas: #ffffff;
  --nm-surface-elevated: #ffffff;
  --nm-surface-popover: #ffffff;
  --nm-surface-subtle: rgba(0, 0, 0, 0.036);
  --nm-surface-hover: rgba(0, 0, 0, 0.055);
  --nm-surface-active: rgba(0, 0, 0, 0.085);
  --nm-border-hairline: rgba(0, 0, 0, 0.075);
  --nm-border-control: rgba(0, 0, 0, 0.115);
  --nm-text-primary: #111113;
  --nm-text-secondary: rgba(17, 17, 19, 0.64);
  --nm-text-tertiary: rgba(17, 17, 19, 0.44);
  --nm-btn-primary-bg: #111113;
  --nm-btn-primary-hover: #27272a;
  --nm-btn-primary-fg: #ffffff;

  --nm-island-bg: #ffffff;
  --nm-island-border: rgba(0, 0, 0, 0.06);
  --nm-island-shadow:
    0 0 0.93px rgba(0, 0, 0, 0.17),
    0 0 3.13px rgba(0, 0, 0, 0.08),
    0 7px 14px rgba(0, 0, 0, 0.05);
  --nm-pill-bg: #ececf4;
  --nm-pill-hover: #e3e2f0;
  --nm-pill-border: rgba(0, 0, 0, 0.04);
  --nm-pill-shadow:
    0 0 0.5px rgba(0, 0, 0, 0.08),
    0 2px 6px rgba(0, 0, 0, 0.04);
  --nm-hover-soft: #f1f0ff;
  --nm-accent-soft: #e0dfff;

  --nm-shadow-popover: var(--nm-island-shadow);
  --nm-shadow-sheet:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 24px 60px -12px rgba(0, 0, 0, 0.18),
    0 4px 14px rgba(0, 0, 0, 0.05);
  --nm-shadow-page:
    0 1px 3px rgba(0, 0, 0, 0.06),
    0 0 0 1px rgba(0, 0, 0, 0.04);
  --nm-ring-focus: 0 0 0 3px rgba(0, 0, 0, 0.07);
  --nm-scrollbar-thumb: rgba(0, 0, 0, 0.16);
  --nm-scrollbar-thumb-hover: rgba(0, 0, 0, 0.3);
}

html body.geEditor.geDarkMode {
  --nm-surface-bar: #18191d;
  --nm-surface-canvas: #1c1e22;
  --nm-surface-elevated: #232329;
  --nm-surface-popover: #232329;
  --nm-surface-subtle: rgba(255, 255, 255, 0.062);
  --nm-surface-hover: rgba(255, 255, 255, 0.09);
  --nm-surface-active: rgba(255, 255, 255, 0.14);
  --nm-border-hairline: rgba(255, 255, 255, 0.08);
  --nm-border-control: rgba(255, 255, 255, 0.135);
  --nm-text-primary: #f5f5f7;
  --nm-text-secondary: rgba(245, 245, 247, 0.68);
  --nm-text-tertiary: rgba(245, 245, 247, 0.46);
  --nm-btn-primary-bg: #f5f5f7;
  --nm-btn-primary-hover: #e4e4e7;
  --nm-btn-primary-fg: #111113;

  --nm-island-bg: #232329;
  --nm-island-border: rgba(255, 255, 255, 0.08);
  --nm-island-shadow:
    0 0 0 0.5px rgba(255, 255, 255, 0.06),
    0 6px 20px rgba(0, 0, 0, 0.48);
  --nm-pill-bg: #232329;
  --nm-pill-hover: #2f2f38;
  --nm-pill-border: rgba(255, 255, 255, 0.07);
  --nm-pill-shadow: 0 2px 10px rgba(0, 0, 0, 0.36);
  --nm-hover-soft: #31303b;
  --nm-accent-soft: #403e6a;

  --nm-shadow-popover: var(--nm-island-shadow);
  --nm-shadow-sheet:
    0 1px 0 rgba(255, 255, 255, 0.075) inset,
    0 24px 64px -10px rgba(0, 0, 0, 0.68);
  --nm-shadow-page:
    0 2px 10px rgba(0, 0, 0, 0.35),
    0 0 0 1px rgba(255, 255, 255, 0.06);
  --nm-ring-focus: 0 0 0 3px rgba(255, 255, 255, 0.12);
  --nm-scrollbar-thumb: rgba(255, 255, 255, 0.22);
  --nm-scrollbar-thumb-hover: rgba(255, 255, 255, 0.38);

  --panel-color: #232329;
  --ge-dark-panel-color: #232329;
  --dark-toolbar-color: #232329;
  --dark-dialog-color: #232329;
  --dark-card-color: #232329;
  --dark-field-color: rgba(255, 255, 255, 0.06);
  --dark-field-border-color: rgba(255, 255, 255, 0.12);
  --dark-soft-color: #2b2b33;
  --dark-soft-hover-color: #34343e;
  --dark-highlight-color: #1c1e22;
  --dark-accent-color: #403e6a;
  --dark-active-accent-color: #4d4b7d;
  --border-color: rgba(255, 255, 255, 0.1);
  --text-color: #f5f5f7;
  --dark-color: #1c1e22;
  --dark-panel-color: #232329;
  --dark-border-color: rgba(255, 255, 255, 0.1);
  --dark-text-color: #f5f5f7;
  --dark-header-color: #232329;
}

/* v33 inline selection floating toolbar tokens */
html body.geEditor .geInlineToolbarUi {
  --sm-surface: #ffffff;
  --sm-raised: #ffffff;
  --sm-surface-2: #ececf4;
  --sm-surface-3: #e3e2f0;
  --sm-border: rgba(0, 0, 0, 0.08);
  --sm-accent: #111113;
  --sm-accent-hover: #27272a;
  --sm-accent-soft: #f1f0ff;
}

html body.geEditor.geDarkMode .geInlineToolbarUi {
  --sm-surface: #232329;
  --sm-raised: #232329;
  --sm-surface-2: #2c2c34;
  --sm-surface-3: #35353f;
  --sm-border: rgba(255, 255, 255, 0.09);
  --sm-accent: #f5f5f7;
  --sm-accent-soft: #31303b;
}

/* ==================== 2. White-labeling ==================== */
.geStatusAlert,
.geFooterContainer,
.geAppIcon,
.geSmallAppIcon,
.geHelpIcon,
.geMenubar a.geItem[title*="Help"],
.geMenubar a.geItem[title*="帮助"],
[title*="drawio.com"],
[title*="diagrams.net"],
[title*="draw.io"],
[title*="jgraph"],
a[href*="drawio.com"],
a[href*="diagrams.net"],
a[href*="draw.io"],
a[href*="drawio"],
a[href*="jgraph"] {
  display: none !important;
}

/* ==================== 3. Base Typography & Full-Bleed Canvas ==================== */
html body.geEditor {
  font-family: var(--nm-font-sans) !important;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  font-size: 13px !important;
  color: var(--nm-text-primary) !important;
  background: var(--nm-surface-canvas) !important;
}

html body.geEditor .geDiagramContainer {
  top: 0px !important;
  bottom: 0px !important;
  left: 0px !important;
  right: 0px !important;
  background-color: var(--nm-surface-canvas) !important;
}

html body.geEditor .geBackground,
html body.geEditor .geDiagramBackdrop {
  background-color: var(--nm-surface-canvas) !important;
}

html body.geEditor .geBackgroundPage {
  box-shadow: var(--nm-shadow-page) !important;
}

/* ==================== 4. Top-Center Floating Tool Dock ==================== */
html body.geEditor.geSimple div.geMenubarContainer {
  position: absolute !important;
  top: 14px !important;
  left: 50% !important;
  right: auto !important;
  transform: translateX(-50%) !important;
  width: max-content !important;
  max-width: calc(100% - 32px) !important;
  height: 44px !important;
  box-sizing: border-box !important;
  margin: 0 !important;
  padding: 4px 6px !important;
  display: flex !important;
  align-items: center !important;
  gap: 0 !important;
  border-radius: 10px !important;
  background: var(--nm-island-bg) !important;
  border: 1px solid var(--nm-island-border) !important;
  box-shadow: var(--nm-island-shadow) !important;
  z-index: 2 !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scrollbar-width: none !important;
}

html body.geEditor.geSimple div.geMenubarContainer::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}

/* Keep the centered dock visually symmetric */
html body.geEditor.geSimple .geMenubarContainer > a.geStatus,
html body.geEditor.geSimple .geMenubarContainer > div:not(.geMenuItem):not(.geButtonGroup):empty {
  display: none !important;
}

/* Flatten inner group boxes into divider-separated sections (v26 geMenuItem + v33 geButtonGroup) */
html body.geEditor.geSimple .geMenubarContainer > div.geMenuItem,
html body.geEditor.geSimple .geMenubarContainer > div.geButtonGroup {
  display: inline-flex !important;
  align-items: center !important;
  gap: 2px !important;
  height: 34px !important;
  padding: 0 !important;
  margin: 0 !important;
  top: 0 !important;
  border: none !important;
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  opacity: 1 !important;
  filter: none !important;
  flex-shrink: 0 !important;
}

html body.geEditor.geSimple.geDarkMode .geMenubarContainer > div.geMenuItem,
html body.geEditor.geSimple.geDarkMode .geMenubarContainer > div.geButtonGroup {
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
  filter: none !important;
}

html body.geEditor.geSimple .geMenubarContainer > div.geMenuItem + div.geMenuItem,
html body.geEditor.geSimple .geMenubarContainer > div.geButtonGroup + div.geButtonGroup {
  margin-left: 5px !important;
  padding-left: 6px !important;
  border-left: 1px solid var(--nm-border-hairline) !important;
}

/*
 * Keep dock button foreground dark (#111113) in both modes:
 * in .geDarkMode, draw.io applies filter: invert(1) to a.geMenuItem and .geButton so
 * monochrome icons turn white, which automatically flips #111113 -> #eeeeec
 * and subtle black alpha hovers -> subtle white highlights over #232329.
 */
html body.geEditor.geSimple .geMenubarContainer a.geMenuItem,
html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  height: 34px !important;
  padding: 0 10px !important;
  margin: 0 !important;
  top: 0 !important;
  border-radius: 8px !important;
  border: none !important;
  box-shadow: none !important;
  background-color: transparent !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  line-height: 1 !important;
  color: #111113 !important;
  opacity: 0.82 !important;
  white-space: nowrap !important;
  transition: background-color 140ms ease, opacity 140ms ease !important;
}

html body.geEditor.geSimple .geMenubarContainer a.geMenuItem[style*="background-size: 24px"],
html body.geEditor.geSimple .geMenubarContainer a.geMenuItem[style*="width: 34px"],
html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton:empty {
  width: 34px !important;
  min-width: 34px !important;
  padding: 0 !important;
  background-size: 17px 17px !important;
  background-position: center center !important;
  background-repeat: no-repeat !important;
}

html body.geEditor.geSimple .geMenubarContainer a.geMenuItem[style*="padding-right: 22px"] {
  padding: 0 22px 0 10px !important;
  background-position: right 7px center !important;
  background-size: 11px 11px !important;
}

/* Light mode: Excalidraw soft lavender hover/active */
html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer a.geMenuItem:hover:not([disabled]):not(.mxDisabled),
html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer .geButtonGroup a.geButton:hover:not([disabled]):not(.mxDisabled) {
  opacity: 1 !important;
  background-color: #f1f0ff !important;
}

html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer a.geMenuItem:active:not([disabled]):not(.mxDisabled),
html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer .geButtonGroup a.geButton:active:not([disabled]):not(.mxDisabled) {
  background-color: #e0dfff !important;
}

/* Dark mode: inverted black-alpha becomes soft white highlight */
html body.geEditor.geSimple.geDarkMode .geMenubarContainer a.geMenuItem:hover:not([disabled]):not(.mxDisabled),
html body.geEditor.geSimple.geDarkMode .geMenubarContainer .geButtonGroup a.geButton:hover:not([disabled]):not(.mxDisabled) {
  opacity: 1 !important;
  background-color: rgba(0, 0, 0, 0.1) !important;
}

html body.geEditor.geSimple.geDarkMode .geMenubarContainer a.geMenuItem:active:not([disabled]):not(.mxDisabled),
html body.geEditor.geSimple.geDarkMode .geMenubarContainer .geButtonGroup a.geButton:active:not([disabled]):not(.mxDisabled) {
  background-color: rgba(0, 0, 0, 0.18) !important;
}

html body.geEditor.geSimple .geMenubarContainer a.geMenuItem[disabled],
html body.geEditor.geSimple .geMenubarContainer a.geMenuItem.mxDisabled,
html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton[disabled],
html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton.mxDisabled {
  opacity: 0.28 !important;
  background-color: transparent !important;
  cursor: default !important;
}

/* Injected Lock & Hand floating dock tools (inline SVG uses theme tokens directly; never invert) */
html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn,
html body.geEditor.geSimple.geDarkMode .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn {
  width: 34px !important;
  min-width: 34px !important;
  height: 34px !important;
  padding: 0 !important;
  margin: 0 !important;
  border-radius: 8px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  color: var(--nm-text-primary) !important;
  opacity: 0.78 !important;
  background-color: transparent !important;
  filter: none !important;
  cursor: pointer !important;
  transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease !important;
}

html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn:hover:not([disabled]):not(.nm-tool-active) {
  background-color: #f1f0ff !important;
  opacity: 1 !important;
}

html body.geEditor.geSimple.geDarkMode .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn:hover:not([disabled]):not(.nm-tool-active) {
  background-color: rgba(255, 255, 255, 0.09) !important;
  opacity: 1 !important;
}

html body.geEditor.geSimple:not(.geDarkMode) .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn.nm-tool-active {
  background-color: #e0dfff !important;
  color: #111113 !important;
  opacity: 1 !important;
}

html body.geEditor.geSimple.geDarkMode .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn.nm-tool-active {
  background-color: #403e6a !important;
  color: #f5f5f7 !important;
  opacity: 1 !important;
}

html body.geEditor.geSimple .geMenubarContainer .geButtonGroup a.geButton.nm-dock-btn[disabled] {
  opacity: 0.45 !important;
  cursor: default !important;
}

/* ==================== 5. Bottom-Left Floating Pill (Zoom + Pages) ==================== */
/* Legacy v26 standalone zoom button fallback */
html body.geEditor a.geTabItem {
  position: absolute !important;
  left: 16px !important;
  right: auto !important;
  bottom: 14px !important;
  width: 74px !important;
  height: 36px !important;
  box-sizing: border-box !important;
  padding: 0 22px 0 10px !important;
  border-radius: 8px !important;
  background-color: var(--nm-pill-bg) !important;
  background-image: ${CHEVRON_UP_LIGHT} !important;
  background-position: right 8px center !important;
  background-size: 11px 11px !important;
  background-repeat: no-repeat !important;
  border: 1px solid var(--nm-pill-border) !important;
  box-shadow: var(--nm-pill-shadow) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  cursor: pointer !important;
  z-index: 2 !important;
  transition: background-color 140ms ease !important;
}

html body.geEditor a.geTabItem:hover {
  background-color: var(--nm-pill-hover) !important;
}

html body.geEditor.geDarkMode a.geTabItem {
  background-color: var(--nm-pill-bg) !important;
  background-image: ${CHEVRON_UP_DARK} !important;
  color: var(--nm-text-primary) !important;
}

html body.geEditor.geDarkMode a.geTabItem:hover {
  background-color: var(--nm-pill-hover) !important;
}

html body.geEditor .geTabContainer {
  position: absolute !important;
  left: 16px !important;
  right: auto !important;
  bottom: 14px !important;
  width: auto !important;
  max-width: calc(100% - 32px) !important;
  height: 36px !important;
  box-sizing: border-box !important;
  padding: 3px 4px !important;
  display: flex !important;
  align-items: center !important;
  gap: 2px !important;
  border-radius: 8px !important;
  background: var(--nm-pill-bg) !important;
  border: 1px solid var(--nm-pill-border) !important;
  box-shadow: var(--nm-pill-shadow) !important;
  z-index: 2 !important;
}

/* v33.0.2 merges the zoom input directly inside .geTabContainer — place on far left like Excalidraw */
html body.geEditor.geSimple div.geTabContainer input.geButton.geZoomInput,
html body.geEditor.geSimple.geDarkMode div.geTabContainer input.geButton.geZoomInput {
  order: -1 !important;
  width: 54px !important;
  height: 28px !important;
  margin: 0 2px 0 0 !important;
  padding: 0 6px !important;
  text-align: center !important;
  border: none !important;
  border-radius: 6px !important;
  background-color: transparent !important;
  box-shadow: none !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  filter: none !important;
  cursor: pointer !important;
  transition: background-color 140ms ease !important;
}

html body.geEditor.geSimple div.geTabContainer input.geButton.geZoomInput:hover,
html body.geEditor.geSimple.geDarkMode div.geTabContainer input.geButton.geZoomInput:hover {
  background-color: var(--nm-surface-hover) !important;
}

html body.geEditor.geSimple div.geTabContainer input.geButton.geZoomInput:focus,
html body.geEditor.geSimple.geDarkMode div.geTabContainer input.geButton.geZoomInput:focus {
  background-color: var(--nm-island-bg) !important;
  box-shadow: var(--nm-ring-focus) !important;
}

/* v33 + and menu buttons inside bottom-left pill */
html body.geEditor .geTabContainer > .geButton {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  margin: 0 !important;
  padding: 0 !important;
  border-radius: 6px !important;
  background-size: 16px 16px !important;
  background-position: center center !important;
  background-repeat: no-repeat !important;
  transition: background-color 140ms ease !important;
}

html body.geEditor:not(.geDarkMode) .geTabContainer > .geButton:hover:not([disabled]) {
  background-color: var(--nm-surface-hover) !important;
}

html body.geEditor.geDarkMode .geTabContainer > .geButton:hover:not([disabled]) {
  background-color: rgba(0, 0, 0, 0.1) !important;
}

html body.geEditor .geTabContainer .geTabScroller {
  display: inline-flex !important;
  align-items: center !important;
  height: 100% !important;
  margin: 0 2px !important;
  max-width: calc(100% - 120px) !important;
  gap: 2px !important;
}

html body.geEditor .geTabContainer .geTab {
  height: 28px !important;
  border-radius: 6px !important;
  border: none !important;
  background: transparent !important;
  color: var(--nm-text-secondary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  transition: background-color 140ms ease, color 140ms ease !important;
}

html body.geEditor .geTabContainer .gePageTab {
  padding: 0 6px 0 10px !important;
  gap: 2px !important;
}

html body.geEditor .geTabContainer .gePageTab > div.geButton {
  width: 20px !important;
  height: 20px !important;
  border-radius: 5px !important;
  margin-left: 2px !important;
}

html body.geEditor .geTabContainer .geControlTab {
  padding: 0 7px !important;
  border: none !important;
}

html body.geEditor .geTabContainer .geTab:hover:not(.geActivePage) {
  background: var(--nm-surface-hover) !important;
  color: var(--nm-text-primary) !important;
}

html body.geEditor .geTabContainer .geTab.geActivePage {
  background: var(--nm-island-bg) !important;
  color: var(--nm-text-primary) !important;
  font-weight: 600 !important;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08) !important;
}

/* ==================== 6. Dropdown & Context Menus ==================== */
html body.geEditor div.mxPopupMenu {
  background: var(--nm-island-bg) !important;
  border: 1px solid var(--nm-island-border) !important;
  border-radius: 10px !important;
  padding: 4px !important;
  box-shadow: var(--nm-island-shadow) !important;
}

html body.geEditor table.mxPopupMenu {
  border-collapse: separate !important;
  border-spacing: 0 !important;
}

html body.geEditor table.mxPopupMenu tr.mxPopupMenuItem {
  color: var(--nm-text-primary) !important;
}

html body.geEditor table.mxPopupMenu td.mxPopupMenuItem {
  font-family: var(--nm-font-sans) !important;
  font-size: 12.5px !important;
  color: var(--nm-text-primary) !important;
  padding: 6px 10px 6px 8px !important;
  line-height: 1.35 !important;
}

/* Reserve left gutter for draw.io's absolute-positioned checkmark (left: 6px, width: 22px) */
html body.geEditor table.mxPopupMenu td.mxPopupMenuIcon + td.mxPopupMenuItem {
  padding: 6px 16px 6px 30px !important;
}

html body.geEditor table.mxPopupMenu tr.mxPopupMenuItemHover {
  background-color: var(--nm-hover-soft) !important;
}

html body.geEditor table.mxPopupMenu tr.mxPopupMenuItemHover td:first-child {
  border-radius: 7px 0 0 7px;
}

html body.geEditor table.mxPopupMenu tr.mxPopupMenuItemHover td:last-child {
  border-radius: 0 7px 7px 0;
}

html body.geEditor table.mxPopupMenu tr.mxPopupMenuItemHover td.mxPopupMenuItem {
  color: var(--nm-text-primary) !important;
}

html body.geEditor table.mxPopupMenu td.mxPopupMenuItem span,
html body.geEditor table.mxPopupMenu tr.mxPopupMenuItemHover td.mxPopupMenuItem span {
  color: var(--nm-text-tertiary) !important;
  font-size: 11px !important;
}

html body.geEditor table.mxPopupMenu hr {
  background-color: var(--nm-border-hairline) !important;
  height: 1px !important;
  margin: 4px 6px !important;
  border: none !important;
}

/* ==================== 7. Floating Island Windows & Sidebars ==================== */
html body.geEditor div.mxWindow {
  border-radius: 10px !important;
  border: 1px solid var(--nm-island-border) !important;
  background: var(--nm-island-bg) !important;
  box-shadow: var(--nm-island-shadow) !important;
  overflow: hidden !important;
}

html body.geEditor td.mxWindowTitle {
  background: var(--nm-island-bg) !important;
  border-bottom: 1px solid var(--nm-border-hairline) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  height: 36px !important;
  line-height: 36px !important;
  padding: 0 36px 0 12px !important;
}

html body.geEditor .geSidebarContainer {
  background: var(--nm-island-bg) !important;
  border-color: var(--nm-border-hairline) !important;
}

html body.geEditor .geSearchSidebar {
  padding: 10px 8px 6px 8px !important;
  min-height: 46px !important;
}

html body.geEditor .geSearchSidebar input {
  border-radius: 8px !important;
  border: 1px solid transparent !important;
  background: var(--nm-pill-bg) !important;
  color: var(--nm-text-primary) !important;
  padding: 6px 24px 6px 10px !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  outline: none !important;
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease !important;
}

html body.geEditor .geSearchSidebar input:focus {
  background: var(--nm-island-bg) !important;
  border-color: var(--nm-border-control) !important;
  box-shadow: var(--nm-ring-focus) !important;
}

html body.geEditor .geSidebarContainer .geTitle {
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  padding: 7px 12px !important;
  background: transparent !important;
  color: var(--nm-text-primary) !important;
  border-bottom: 1px solid var(--nm-border-hairline) !important;
}

html body.geEditor .geSidebarContainer .geTitle:hover {
  background: var(--nm-hover-soft) !important;
}

html body.geEditor .geSidebar .geItem {
  border-radius: 8px !important;
}

html body.geEditor .geSidebar .geItem:hover {
  background-color: var(--nm-hover-soft) !important;
}

html body.geEditor .geSidebarTooltip,
html body.geEditor .geShapePicker,
html body.geEditor div.mxTooltip,
html body.geEditor .geHint {
  border-radius: 10px !important;
  border: 1px solid var(--nm-island-border) !important;
  background: var(--nm-island-bg) !important;
  box-shadow: var(--nm-island-shadow) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
}

html body.geEditor .geSidebarFooter {
  background: var(--nm-surface-bar) !important;
  border-top: 1px solid var(--nm-border-hairline) !important;
}

/* Soften + 更多图形 primary button in Dark mode so it blends into the dark island */
html body.geEditor.geDarkMode .geSidebarFooter .gePrimaryBtn {
  background: rgba(255, 255, 255, 0.11) !important;
  color: #f5f5f7 !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
}

html body.geEditor.geDarkMode .geSidebarFooter .gePrimaryBtn:hover:not([disabled]) {
  background: rgba(255, 255, 255, 0.16) !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
}

/* ==================== 8. Format Inspector & Dialogs ==================== */
html body.geEditor .geFormatContainer {
  background: var(--nm-island-bg) !important;
  border-left: 1px solid var(--nm-border-hairline) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
}

/* v33 Format Panel tab strip */
html body.geEditor .geFormatTitleContainer {
  height: 34px !important;
  margin-bottom: 8px !important;
  border-bottom: 1px solid var(--nm-border-hairline) !important;
}

html body.geEditor .geFormatTitle {
  background: var(--nm-surface-bar) !important;
  color: var(--nm-text-secondary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  border-color: var(--nm-border-hairline) !important;
}

html body.geEditor .geFormatTitle[style*="border-bottom-width: 0px"],
html body.geEditor .geFormatTitle.geActiveTab {
  background: var(--nm-island-bg) !important;
  color: var(--nm-text-primary) !important;
  font-weight: 600 !important;
}

html body.geEditor .geFormatSection {
  border-color: var(--nm-border-hairline) !important;
  color: var(--nm-text-primary) !important;
}

html body.geEditor div > .geFormatSection[style*="display: inline-block"] {
  font-weight: 500 !important;
  font-size: 12px !important;
  border-color: var(--nm-border-hairline) !important;
  padding-top: 7px !important;
  height: 26px !important;
}

html body.geEditor div > .geFormatSection[style*="display: inline-block"][style*="background-color"] {
  background-color: var(--nm-surface-bar) !important;
  color: var(--nm-text-secondary) !important;
}

html body.geEditor div > .geFormatSection[style*="display: inline-block"][style*="border-bottom-width: 0px"] {
  background-color: var(--nm-island-bg) !important;
  color: var(--nm-text-primary) !important;
  font-weight: 600 !important;
}

html body.geEditor input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),
html body.geEditor textarea {
  border-radius: 7px !important;
  border: 1px solid var(--nm-border-control) !important;
  background: var(--nm-surface-subtle) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  outline: none !important;
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease !important;
}

html body.geEditor input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):focus,
html body.geEditor textarea:focus {
  background: var(--nm-island-bg) !important;
  border-color: var(--nm-border-control) !important;
  box-shadow: var(--nm-ring-focus) !important;
}

html body.geEditor select,
html body.geEditor button:not(.gePrimaryBtn):not(.geBigButton):not(.geColorBtn):not(.geAdaptiveAsset):not(.geStyleButton),
html body.geEditor .geBtn:not(.gePrimaryBtn) {
  border-radius: 7px !important;
  border: 1px solid var(--nm-border-control) !important;
  background: var(--nm-island-bg) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-weight: 500 !important;
  box-shadow: none !important;
  transition: background-color 140ms ease, border-color 140ms ease !important;
}

html body.geEditor select:hover:not([disabled]),
html body.geEditor button:not(.gePrimaryBtn):not(.geBigButton):not(.geColorBtn):not(.geAdaptiveAsset):not(.geStyleButton):hover:not([disabled]),
html body.geEditor .geBtn:not(.gePrimaryBtn):hover:not([disabled]) {
  background: var(--nm-hover-soft) !important;
}

/* Preserve inline preset fill, gradient, and border on .geStyleButton */
html body.geEditor button.geStyleButton {
  border-radius: 6px !important;
  box-shadow: none !important;
  cursor: pointer !important;
}

/* Preserve swatch colors on .geColorBtn */
html body.geEditor .geColorBtn {
  border-radius: 6px !important;
  border: 1px solid var(--nm-border-control) !important;
  box-shadow: none !important;
}

/* Preserve dark-mode icon inversion on adaptive asset buttons */
html body.geEditor button.geAdaptiveAsset {
  border-radius: 6px !important;
}

html body.geEditor .gePrimaryBtn,
html body.geEditor button.geBigButton {
  background: var(--nm-btn-primary-bg) !important;
  color: var(--nm-btn-primary-fg) !important;
  border: none !important;
  border-radius: 8px !important;
  font-family: var(--nm-font-sans) !important;
  font-weight: 500 !important;
  box-shadow: none !important;
  transition: background-color 140ms ease, opacity 140ms ease !important;
}

html body.geEditor .gePrimaryBtn:hover:not([disabled]),
html body.geEditor button.geBigButton:hover:not([disabled]) {
  background: var(--nm-btn-primary-hover) !important;
  box-shadow: none !important;
  border: none !important;
}

html body.geEditor .geDialog {
  border-radius: 16px !important;
  border: 1px solid var(--nm-island-border) !important;
  background: var(--nm-island-bg) !important;
  box-shadow: var(--nm-shadow-sheet) !important;
  color: var(--nm-text-primary) !important;
}

html body.geEditor .geDialogTitle {
  background: var(--nm-island-bg) !important;
  border-bottom: 1px solid var(--nm-border-hairline) !important;
  color: var(--nm-text-primary) !important;
  font-family: var(--nm-font-sans) !important;
  font-size: 14px !important;
  font-weight: 600 !important;
}

html body.geEditor .geDialogFooter {
  background: var(--nm-surface-bar) !important;
  border-top: 1px solid var(--nm-border-hairline) !important;
}

html body.geEditor .geBtn,
html body.geEditor .mxWindow .geBtn {
  height: 30px !important;
  padding: 0 12px !important;
  border-radius: 8px !important;
  font-size: 12.5px !important;
}

/* ==================== 9. Scrollbars ==================== */
html body.geEditor ::-webkit-scrollbar {
  width: 6px !important;
  height: 6px !important;
}

html body.geEditor ::-webkit-scrollbar-track {
  background: transparent !important;
}

html body.geEditor ::-webkit-scrollbar-thumb {
  background-color: var(--nm-scrollbar-thumb) !important;
  border-radius: 9999px !important;
}

html body.geEditor ::-webkit-scrollbar-thumb:hover {
  background-color: var(--nm-scrollbar-thumb-hover) !important;
}
`.trim();
