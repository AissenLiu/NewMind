export async function register() {
  // 必须使用正向 if (process.env.NEXT_RUNTIME === 'nodejs') 包裹动态导入，
  // 这样 Next.js 15 Webpack 在构建 Edge instrumentation 产物时才会彻底裁剪掉 Node-only 依赖。
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NEWMIND_DISABLE_DAEMON === '1') return;
    if (process.env.NEXT_PHASE === 'phase-production-build') return;

    try {
      const { startBrainDaemon } = await import('@/lib/brain/scheduler');
      startBrainDaemon();
    } catch (err) {
      console.error('[instrumentation] 启动 BrainDaemon 失败:', err);
    }
  }
}
