'use client';

import dynamic from 'next/dynamic';

const CommandPalette = dynamic(() => import('@/components/CommandPalette'), { ssr: false });
const ContextConnectModal = dynamic(
  () => import('@/components/context/ContextConnectModal'),
  { ssr: false }
);
const ContextAccessModal = dynamic(
  () => import('@/components/context/ContextAccessModal'),
  { ssr: false }
);
const SettingsModal = dynamic(
  () => import('@/components/settings/SettingsModal'),
  { ssr: false }
);
const AppUpdater = dynamic(() => import('@/components/AppUpdater'), { ssr: false });

/**
 * 延迟加载默认关闭的全局弹窗层，显著降低全站所有路由的初始 JS 包体积。
 */
export default function GlobalOverlays() {
  return (
    <>
      <CommandPalette />
      <ContextConnectModal />
      <ContextAccessModal />
      <SettingsModal />
      <AppUpdater />
    </>
  );
}
