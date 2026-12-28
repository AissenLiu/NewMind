type EscapeHandler = () => boolean | void;

interface OverlayEntry {
  id: number;
  onEscape: EscapeHandler;
}

let nextOverlayId = 1;
const stack: OverlayEntry[] = [];
let listenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  if (e.isComposing || e.keyCode === 229) return;
  if (stack.length === 0) return;

  // 从栈顶开始寻找第一个可响应的浮层，仅关闭栈顶一层，阻止下层浮层同时关闭
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i];
    const handled = entry.onEscape();
    if (handled !== false) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
  }
}

function ensureListener() {
  if (listenerAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', handleGlobalKeyDown, true);
  listenerAttached = true;
}

function maybeDetachListener() {
  if (!listenerAttached || stack.length > 0 || typeof window === 'undefined') return;
  window.removeEventListener('keydown', handleGlobalKeyDown, true);
  listenerAttached = false;
}

/**
 * 注册一个浮层到全局 Escape 栈顶；返回卸载函数。
 * onEscape 返回 false 表示当前浮层处于忙碌态暂不关闭（仍留在栈中并拦截下层或继续向下传递由调用方控制）。
 */
export function registerOverlayEscape(onEscape: EscapeHandler): () => void {
  ensureListener();
  const id = nextOverlayId++;
  stack.push({ id, onEscape });

  return () => {
    const idx = stack.findIndex((item) => item.id === id);
    if (idx !== -1) {
      stack.splice(idx, 1);
    }
    maybeDetachListener();
  };
}

/**
 * 判断当前是否有全局浮层打开（供底层页面快捷键判断是否应让出按键）。
 */
export function hasActiveOverlay(): boolean {
  return stack.length > 0;
}

export function getOverlayDepth(): number {
  return stack.length;
}
