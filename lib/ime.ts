import type React from 'react';

type KeyboardLikeEvent =
  | KeyboardEvent
  | React.KeyboardEvent<HTMLElement>
  | {
      isComposing?: boolean;
      keyCode?: number;
      key?: string;
      nativeEvent?: { isComposing?: boolean; keyCode?: number; key?: string };
    };

/**
 * 统一判断键盘事件是否处于中文/日文/韩文输入法组词态。
 * macOS Tauri WKWebView 下部分按键仅暴露 keyCode === 229 而 isComposing 为 false，
 * Windows 部分 IME 会触发 key === 'Process'，因此同时检查三者。
 */
export function isImeComposing(event: KeyboardLikeEvent): boolean {
  const native = 'nativeEvent' in event && event.nativeEvent ? event.nativeEvent : event;
  return Boolean(native.isComposing || native.keyCode === 229 || native.key === 'Process');
}
