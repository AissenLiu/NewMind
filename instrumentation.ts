export async function register() {
  // 仅在 Node.js 服务端运行时拉起常驻 BrainDaemon（跳过 Edge Runtime 与构建阶段）
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEWMIND_DISABLE_DAEMON === '1') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  try {
    const { startBrainDaemon } = await import('@/lib/brain/scheduler');
    startBrainDaemon();
  } catch (err) {
    console.error('[instrumentation] 启动 BrainDaemon 失败:', err);
  }
}
