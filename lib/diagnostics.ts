import fs from 'node:fs';
import os from 'node:os';
import { getDb, getDbPath } from '@/lib/db';
import { getBackupEnvironmentInfo } from '@/lib/backup';
import { getLicenseStatus } from '@/lib/license';
import { listAiProviders, listSceneBindings, type AiScene } from '@/lib/models/registry';
import { getEngineStatus } from '@/lib/weknora/runtime';
import { getSchedulerStatus } from '@/lib/brain/scheduler';
import { redactHardSecrets } from '@/lib/brain/privacy';

export interface DiagnosticReportResult {
  generatedAt: string;
  filename: string;
  markdown: string;
  summary: {
    appVersion: string;
    platform: string;
    nodeVersion: string;
    dbDriver: string;
    dbSizeKb: number;
    trialState: string;
    weknoraHealthy: boolean;
  };
}

/**
 * 脱敏本地路径中的系统用户名与家目录，同时经过 L0 硬密钥过滤，确保诊断包可安全发给售后排查。
 */
export function sanitizeDiagnosticText(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = String(raw);
  const home = os.homedir();
  if (home && home.length > 1) {
    const escapedHome = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escapedHome, 'gi'), '~');
  }
  text = text.replace(/\/Users\/[^/\s]+/g, '/Users/<user>');
  text = text.replace(/\/home\/[^/\s]+/g, '/home/<user>');
  text = text.replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<user>');
  return redactHardSecrets(text).text;
}

export async function generateDiagnosticReport(): Promise<DiagnosticReportResult> {
  const generatedAt = new Date().toISOString();
  const db = await getDb();

  const [
    backupInfo,
    license,
    providers,
    bindings,
    engineStatus,
    scheduler,
    counts,
    ftsHealthy,
  ] = await Promise.all([
    getBackupEnvironmentInfo(),
    getLicenseStatus(),
    listAiProviders().catch(() => []),
    listSceneBindings().catch(() => ({
      chat_main: null,
      embedding: null,
      rerank: null,
      vlm: null,
    })),
    getEngineStatus().catch(() => null),
    getSchedulerStatus().catch(() => null),
    Promise.all([
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`).catch(() => ({ c: 0 })),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`).catch(() => ({ c: 0 })),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM idea_boards`).catch(() => ({ c: 0 })),
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM agent_sessions`).catch(() => ({ c: 0 })),
    ]),
    db
      .get<{ c: number }>(`SELECT COUNT(*) AS c FROM fts_notes`)
      .then(() => true)
      .catch(() => false),
  ]);

  const dbPath = getDbPath();
  const walBytes = fs.existsSync(`${dbPath}-wal`)
    ? fs.statSync(`${dbPath}-wal`).size
    : 0;
  const dbSizeKb = Math.max(0, Math.round(backupInfo.dbSizeBytes / 1024));
  const walSizeKb = Math.max(0, Math.round(walBytes / 1024));

  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const scenes: AiScene[] = ['chat_main', 'embedding', 'rerank', 'vlm'];
  const modelLines = scenes.map((scene) => {
    const binding = bindings[scene];
    if (!binding) return `- ${scene}: 未配置`;
    const prov = providerMap.get(binding.provider_id);
    const kind = prov?.kind ?? 'unknown';
    const localTag = prov?.is_local ? 'local' : 'remote';
    return `- ${scene}: ${binding.model_name} (${kind}, ${localTag})`;
  });

  const jobLines = (scheduler?.jobs ?? []).map((j) => {
    const errPart = j.last_error ? ` | error: ${sanitizeDiagnosticText(j.last_error)}` : '';
    return `- ${j.job_key}: status=${j.last_status}, lastRun=${j.last_run_at ?? 'never'}${errPart}`;
  });

  const lines = [
    '# NewMind 脱敏环境诊断报告',
    '',
    `- 生成时间: ${generatedAt}`,
    `- 应用版本: 3.0.0`,
    `- 运行环境: ${process.platform} (${process.arch}) / Node ${process.version}`,
    `- 进程运行时长: ${Math.floor(process.uptime())}s`,
    '',
    '## 数据库与存储健康',
    `- SQLite 驱动: ${db.driverKind}`,
    `- 数据库路径: ${sanitizeDiagnosticText(backupInfo.dbPath)}`,
    `- 数据库体积: ${dbSizeKb} KB (WAL: ${walSizeKb} KB)`,
    `- FTS5 全文索引: ${ftsHealthy ? '正常' : '异常'}`,
    `- 内容规模: 待办 ${counts[0]?.c ?? 0} · 笔记 ${counts[1]?.c ?? 0} · 灵感 ${counts[2]?.c ?? 0} · 会话 ${counts[3]?.c ?? 0}`,
    `- 附件规模: 笔记图片 ${backupInfo.assetsCount} 个 · 知识库原文档 ${backupInfo.kbFilesCount} 个`,
    '',
    '## 自动备份状态',
    `- 已启用: ${backupInfo.autoBackup.enabled ? '是' : '否'} (保留最近 ${backupInfo.autoBackup.keepCount} 份, 含知识库原文档: ${backupInfo.autoBackup.includeKbFiles ? '是' : '否'})`,
    `- 目标目录: ${sanitizeDiagnosticText(backupInfo.autoBackup.targetDir || backupInfo.autoBackup.defaultDir)}`,
    `- 上次自动备份: ${backupInfo.autoBackup.lastBackupAt ?? '从未执行'}`,
    ...(backupInfo.autoBackup.lastError
      ? [`- 上次错误: ${sanitizeDiagnosticText(backupInfo.autoBackup.lastError)}`]
      : []),
    '',
    '## 授权状态（已脱敏）',
    `- 当前状态: ${license.trialState} (active=${license.active}, readOnlyFallback=${license.readOnlyFallback})`,
    '',
    '## 模型槽位配置（不含密钥）',
    ...modelLines,
    '',
    '## 本地知识库引擎（WeKnora Lite）',
    `- 模式: ${engineStatus?.mode ?? 'unknown'}`,
    `- 组件就绪: binaryFound=${Boolean(engineStatus?.binaryFound)}, healthy=${Boolean(engineStatus?.healthy)}`,
    ...(engineStatus?.lastError
      ? [`- 最近错误: ${sanitizeDiagnosticText(engineStatus.lastError)}`]
      : []),
    '',
    '## 后台任务状态',
    `- Daemon 运行中: ${scheduler?.daemonRunning ? '是' : '否'}`,
    ...(jobLines.length > 0 ? jobLines : ['- 暂无后台任务记录']),
    '',
  ];

  const markdown = sanitizeDiagnosticText(lines.join('\n'));
  const stamp = generatedAt.replace(/[:T]/g, '-').slice(0, 19);

  return {
    generatedAt,
    filename: `newmind-diagnostics-${stamp}.md`,
    markdown,
    summary: {
      appVersion: '3.0.0',
      platform: `${process.platform}/${process.arch}`,
      nodeVersion: process.version,
      dbDriver: db.driverKind,
      dbSizeKb,
      trialState: license.trialState,
      weknoraHealthy: Boolean(engineStatus?.healthy),
    },
  };
}
