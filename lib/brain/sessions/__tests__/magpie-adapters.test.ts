import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  clineAdapter,
  codexAdapter,
  cursorAdapter,
  droidAdapter,
  getCodexHomes,
  getT3StateDbPaths,
  kimiAdapter,
  piAdapter,
  qoderAdapter,
  qoderCnAdapter,
} from '@/lib/brain/sessions/adapters';
import {
  buildWslUncHomePath,
  decodeWslCommandOutput,
  isOnWslShare,
} from '@/lib/brain/sessions/wsl';

function zstdCompress(text: string): Buffer {
  const compress = (zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer })
    .zstdCompressSync;
  return compress(Buffer.from(text, 'utf8'));
}

function encodeVarint(n: number): Buffer {
  const bytes: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodePbBytes(fieldNum: number, data: Buffer): Buffer {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(data.length);
  return Buffer.concat([tag, len, data]);
}

test('WSL helpers decode UTF-16LE/UTF-8 and construct UNC paths accurately', () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Ubuntu\r\nDebian\r\n', 'utf16le')]);
  assert.equal(decodeWslCommandOutput(utf16).trim(), 'Ubuntu\r\nDebian');
  assert.equal(decodeWslCommandOutput(Buffer.from('Ubuntu\n', 'utf8')).trim(), 'Ubuntu');
  assert.equal(buildWslUncHomePath('Ubuntu', '/home/alice'), '\\\\wsl.localhost\\Ubuntu\\home\\alice');
  assert.equal(isOnWslShare('\\\\wsl.localhost\\Ubuntu\\home\\alice\\.codex\\state_1.sqlite'), true);
  assert.equal(isOnWslShare('\\\\wsl$\\Ubuntu\\home\\alice\\.claude'), true);
  assert.equal(isOnWslShare('C:\\Users\\alice\\.codex\\state_1.sqlite'), false);
});

test('Codex supports .jsonl.zst compressed rollouts, plain twin preference, and multi-home discovery', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-codex-'));
  const prevCodexHome = process.env.CODEX_HOME;
  try {
    const primaryHome = path.join(tmp, '.codex');
    const siblingHome = path.join(tmp, '.codex-work');
    process.env.CODEX_HOME = primaryHome;

    // Primary home: compressed .jsonl.zst rollout
    const zstDir = path.join(primaryHome, 'sessions', '2026', '12', '27');
    await fs.mkdir(zstDir, { recursive: true });
    const zstId = '11111111-2222-3333-4444-555555555555';
    const zstLines = [
      JSON.stringify({ type: 'session_meta', payload: { cwd: 'D:\\work\\codex-app' } }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-27T10:00:00.000Z',
        payload: { role: 'user', content: [{ type: 'input_text', text: '排查 Codex zst 历史扫描' }] },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-27T10:00:05.000Z',
        payload: { role: 'assistant', content: [{ type: 'output_text', text: '已支持 .jsonl.zst 流式解压。' }] },
      }),
    ].join('\n') + '\n';
    await fs.writeFile(
      path.join(zstDir, `rollout-2026-12-27T10-00-00-${zstId}.jsonl.zst`),
      zstdCompress(zstLines)
    );

    // Sibling multi-account home: .codex-work with plain + zst twin (plain must win!)
    const sibDir = path.join(siblingHome, 'sessions', '2026', '12', '27');
    await fs.mkdir(sibDir, { recursive: true });
    await fs.writeFile(path.join(siblingHome, 'auth.json'), '{}', 'utf8');
    const twinId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const twinBase = path.join(sibDir, `rollout-2026-12-27T11-00-00-${twinId}.jsonl`);
    await fs.writeFile(
      twinBase,
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'user_message', message: '来自工作账号的 Codex 会话' },
      }) + '\n',
      'utf8'
    );
    await fs.writeFile(`${twinBase}.zst`, Buffer.from('corrupt-in-progress-zst'));

    const homes = await getCodexHomes();
    assert.ok(homes.includes(primaryHome));
    assert.ok(homes.includes(siblingHome));

    const discovered = await codexAdapter.discover({ sinceMs: 0, maxSessions: 50 });
    const zstSess = discovered.find((s) => s.externalId === zstId);
    const twinSess = discovered.find((s) => s.externalId === twinId);
    assert.ok(zstSess, 'should discover compressed .jsonl.zst Codex session');
    assert.equal(zstSess.projectCwd, 'D:\\work\\codex-app');
    assert.equal(zstSess.title, '排查 Codex zst 历史扫描');

    assert.ok(twinSess, 'should discover sibling multi-account Codex session');
    assert.ok(twinSess.filePath.endsWith('.jsonl'), 'should prefer plain twin over .jsonl.zst');

    const turns = await codexAdapter.readTurns(zstSess.filePath, zstSess.externalId);
    assert.equal(turns.length, 2);
    assert.equal(turns[1].text, '已支持 .jsonl.zst 流式解压。');
  } finally {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('T3 Code resolves $T3CODE_HOME over $T3_HOME and includes userdata + dev sqlite paths', () => {
  const prevT3Code = process.env.T3CODE_HOME;
  const prevT3 = process.env.T3_HOME;
  try {
    process.env.T3CODE_HOME = '/tmp/custom-t3code';
    process.env.T3_HOME = '/tmp/legacy-t3';
    const paths = getT3StateDbPaths();
    assert.equal(paths[0], path.join('/tmp/custom-t3code', 'userdata', 'statev2.sqlite'));
    assert.equal(paths[1], path.join('/tmp/custom-t3code', 'dev', 'statev2.sqlite'));
  } finally {
    if (prevT3Code === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = prevT3Code;
    if (prevT3 === undefined) delete process.env.T3_HOME;
    else process.env.T3_HOME = prevT3;
  }
});

test('Cline CLI scanner reads <id>.messages.json + manifest, filters subagents and internal notices', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-cline-'));
  const prevClineDir = process.env.CLINE_SESSION_DATA_DIR;
  try {
    process.env.CLINE_SESSION_DATA_DIR = tmp;
    const sessId = 'cline-sess-001';
    const dir = path.join(tmp, sessId);
    await fs.mkdir(dir, { recursive: true });

    await fs.writeFile(
      path.join(dir, `${sessId}.json`),
      JSON.stringify({
        session_id: sessId,
        cwd: 'C:\\projects\\demo',
        metadata: { title: 'Cline CLI 标题测试' },
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(dir, `${sessId}.messages.json`),
      JSON.stringify([
        {
          role: 'user',
          metadata: { displayRole: 'system' },
          content: [{ type: 'text', text: 'system notice should skip' }],
        },
        {
          role: 'user',
          metadata: { userRunSpan: 0 },
          content: [{ type: 'text', text: 'internal reminder without user_input' }],
        },
        {
          role: 'user',
          ts: 1790503201000,
          content: [
            {
              type: 'text',
              text: '<mode_notice>act</mode_notice>\n<user_input mode="act">帮我生成发布脚本</user_input>',
            },
          ],
        },
        {
          role: 'assistant',
          ts: 1790503202000,
          content: [
            { type: 'thinking', thinking: 'internal thought' },
            { type: 'text', text: '已为你生成发布脚本。' },
          ],
        },
      ]),
      'utf8'
    );
    // Subagent file in same folder must be ignored
    await fs.writeFile(
      path.join(dir, 'agent-sub-1.messages.json'),
      JSON.stringify([{ role: 'user', content: 'subagent prompt' }]),
      'utf8'
    );

    const sessions = await clineAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    const hit = sessions.find((s) => s.externalId === sessId);
    assert.ok(hit);
    assert.equal(hit.title, 'Cline CLI 标题测试');
    assert.equal(hit.projectCwd, 'C:\\projects\\demo');
    assert.equal(hit.messageCount, 2);

    const turns = await clineAdapter.readTurns(hit.filePath, hit.externalId);
    assert.deepEqual(
      turns.map((t) => ({ role: t.role, text: t.text })),
      [
        { role: 'user', text: '帮我生成发布脚本' },
        { role: 'assistant', text: '已为你生成发布脚本。' },
      ]
    );
  } finally {
    if (prevClineDir === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
    else process.env.CLINE_SESSION_DATA_DIR = prevClineDir;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Cursor CLI scanner reads store.db hex meta + protobuf blobs and filters subagents', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-cursor-cli-'));
  const prevCursorCfg = process.env.CURSOR_CONFIG_DIR;
  const prevCursorData = process.env.CURSOR_DATA_DIR;
  try {
    process.env.CURSOR_CONFIG_DIR = tmp;
    process.env.CURSOR_DATA_DIR = tmp;

    const sqliteSpec = `node:${'sqlite'}`;
    const nodeSqlite = (await import(sqliteSpec)) as {
      DatabaseSync: new (p: string) => {
        exec(sql: string): void;
        prepare(sql: string): { run(...args: unknown[]): void };
        close(): void;
      };
    };

    const chatDir = path.join(tmp, 'chats', 'deadbeef', 'cursor-chat-001');
    await fs.mkdir(chatDir, { recursive: true });
    await fs.writeFile(
      path.join(chatDir, 'meta.json'),
      JSON.stringify({ title: 'Cursor CLI 会话', cwd: 'D:\\repo\\cursor-demo', isSubagent: false }),
      'utf8'
    );

    const db = new nodeSqlite.DatabaseSync(path.join(chatDir, 'store.db'));
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB);');

    const msg1Id = Buffer.from('aa11bb22', 'hex');
    const msg2Id = Buffer.from('cc33dd44', 'hex');
    const rootIdHex = 'ff00ee11';
    const rootPb = Buffer.concat([encodePbBytes(1, msg1Id), encodePbBytes(1, msg2Id)]);

    const metaHex = Buffer.from(
      JSON.stringify({
        agentId: 'cursor-chat-001',
        name: 'Cursor CLI 会话',
        createdAt: 1790503200000,
        latestRootBlobId: rootIdHex,
      }),
      'utf8'
    ).toString('hex');

    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('0', metaHex);
    const insBlob = db.prepare('INSERT INTO blobs (id, data) VALUES (?, ?)');
    insBlob.run(rootIdHex, rootPb);
    insBlob.run(
      msg1Id.toString('hex'),
      Buffer.from(
        JSON.stringify({
          role: 'user',
          content: '<user_info>win</user_info><user_query>重构扫描器模块</user_query>',
        }),
        'utf8'
      )
    );
    insBlob.run(
      msg2Id.toString('hex'),
      Buffer.from(
        JSON.stringify({
          role: 'assistant',
          content: [{ type: 'text', text: '好的，已完成重构。' }],
        }),
        'utf8'
      )
    );
    db.close();

    const sessions = await cursorAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    const hit = sessions.find((s) => s.externalId === 'cursor-chat-001');
    assert.ok(hit);
    assert.equal(hit.title, 'Cursor CLI 会话');
    assert.equal(hit.projectCwd, 'D:\\repo\\cursor-demo');
    assert.equal(hit.messageCount, 2);

    const turns = await cursorAdapter.readTurns(hit.filePath, hit.externalId);
    assert.deepEqual(
      turns.map((t) => ({ role: t.role, text: t.text })),
      [
        { role: 'user', text: '重构扫描器模块' },
        { role: 'assistant', text: '好的，已完成重构。' },
      ]
    );
  } finally {
    if (prevCursorCfg === undefined) delete process.env.CURSOR_CONFIG_DIR;
    else process.env.CURSOR_CONFIG_DIR = prevCursorCfg;
    if (prevCursorData === undefined) delete process.env.CURSOR_DATA_DIR;
    else process.env.CURSOR_DATA_DIR = prevCursorData;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('New Magpie adapters: Kimi Code, Qoder/Qoder CN, Pi, and Factory Droid', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-extra-agents-'));
  const prevEnv = {
    KIMI_CODE_HOME: process.env.KIMI_CODE_HOME,
    QODER_CONFIG_DIR: process.env.QODER_CONFIG_DIR,
    QODERCN_CONFIG_DIR: process.env.QODERCN_CONFIG_DIR,
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
    FACTORY_HOME_OVERRIDE: process.env.FACTORY_HOME_OVERRIDE,
  };

  try {
    // 1. Kimi Code
    const kimiHome = path.join(tmp, 'kimi');
    process.env.KIMI_CODE_HOME = kimiHome;
    const kimiMainDir = path.join(kimiHome, 'sessions', 'proj-slug', 'kimi-s1', 'agents', 'main');
    const kimiSubDir = path.join(kimiHome, 'sessions', 'proj-slug', 'kimi-s1', 'agents', 'agent-1');
    await fs.mkdir(kimiMainDir, { recursive: true });
    await fs.mkdir(kimiSubDir, { recursive: true });
    await fs.writeFile(
      path.join(kimiHome, 'session_index.jsonl'),
      JSON.stringify({ sessionId: 'kimi-s1', workDir: 'D:\\work\\kimi-proj' }) + '\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(kimiHome, 'sessions', 'proj-slug', 'kimi-s1', 'state.json'),
      JSON.stringify({ title: 'Kimi 代码审查', updatedAt: 1790503210000 }),
      'utf8'
    );
    await fs.writeFile(
      path.join(kimiMainDir, 'wire.jsonl'),
      [
        JSON.stringify({
          type: 'turn.prompt',
          time: 1790503201000,
          origin: { kind: 'user' },
          input: [{ type: 'text', text: '检查并发安全问题' }],
        }),
        JSON.stringify({
          type: 'loop',
          time: 1790503202000,
          event: { type: 'content.part', part: { type: 'text', text: '发现两处' } },
        }),
        JSON.stringify({
          type: 'loop',
          time: 1790503202500,
          event: { type: 'content.part', part: { type: 'text', text: '竞态风险。' } },
        }),
        // Timed context.append_message must be skipped (1.4/1.5 duplicate)
        JSON.stringify({
          type: 'context.append_message',
          time: 1790503203000,
          message: { role: 'assistant', content: [{ type: 'text', text: 'DUPLICATE' }] },
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    await fs.writeFile(path.join(kimiSubDir, 'wire.jsonl'), '{"type":"turn.prompt"}\n', 'utf8');

    const kimiSessions = await kimiAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    assert.equal(kimiSessions.length, 1);
    assert.equal(kimiSessions[0].title, 'Kimi 代码审查');
    assert.equal(kimiSessions[0].projectCwd, 'D:\\work\\kimi-proj');
    const kimiTurns = await kimiAdapter.readTurns(kimiSessions[0].filePath, kimiSessions[0].externalId);
    assert.deepEqual(
      kimiTurns.map((t) => ({ role: t.role, text: t.text })),
      [
        { role: 'user', text: '检查并发安全问题' },
        { role: 'assistant', text: '发现两处竞态风险。' },
      ]
    );

    // 2. Qoder & Qoder CN
    const qoderDir = path.join(tmp, 'qoder');
    const qoderCnDir = path.join(tmp, 'qoder-cn');
    process.env.QODER_CONFIG_DIR = qoderDir;
    process.env.QODERCN_CONFIG_DIR = qoderCnDir;
    await fs.mkdir(path.join(qoderDir, 'projects', 'p1'), { recursive: true });
    await fs.mkdir(path.join(qoderCnDir, 'projects', 'p1'), { recursive: true });
    const claudeStyleLine = [
      JSON.stringify({ type: 'ai-title', aiTitle: 'Qoder 架构讨论', cwd: '/work/qoder' }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: '对比两个方案' } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: '推荐方案 A。' } }),
    ].join('\n') + '\n';
    await fs.writeFile(path.join(qoderDir, 'projects', 'p1', 'q1.jsonl'), claudeStyleLine, 'utf8');
    await fs.writeFile(path.join(qoderCnDir, 'projects', 'p1', 'qcn1.jsonl'), claudeStyleLine, 'utf8');

    const qSessions = await qoderAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    const qCnSessions = await qoderCnAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    assert.equal(qSessions.length, 1);
    assert.equal(qSessions[0].title, 'Qoder 架构讨论');
    assert.equal(qCnSessions.length, 1);
    assert.equal(qCnSessions[0].externalId, 'qcn1');

    // 3. Pi
    const piDir = path.join(tmp, 'pi-agent');
    process.env.PI_CODING_AGENT_DIR = piDir;
    const piSessDir = path.join(piDir, 'sessions', 'proj-a');
    await fs.mkdir(piSessDir, { recursive: true });
    await fs.writeFile(
      path.join(piSessDir, '2026-12-27T01-00-00_pi-uuid-1.jsonl'),
      [
        JSON.stringify({ type: 'session', id: 'pi-uuid-1', cwd: '/work/pi-proj' }),
        JSON.stringify({ type: 'session_info', name: 'Pi 性能优化' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: '优化冷启动耗时' } }),
        JSON.stringify({ type: 'message', message: { role: 'assistant', content: '建议延迟初始化模块。' } }),
      ].join('\n') + '\n',
      'utf8'
    );
    const piSessions = await piAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    assert.equal(piSessions.length, 1);
    assert.equal(piSessions[0].title, 'Pi 性能优化');
    assert.equal(piSessions[0].projectCwd, '/work/pi-proj');

    // 4. Factory Droid (keep main, skip subagent with callingSessionId, strip system tags)
    const factoryHome = path.join(tmp, 'factory-home');
    process.env.FACTORY_HOME_OVERRIDE = factoryHome;
    const droidProjDir = path.join(factoryHome, '.factory', 'sessions', 'proj-d');
    await fs.mkdir(droidProjDir, { recursive: true });
    await fs.writeFile(
      path.join(droidProjDir, 'droid-main.jsonl'),
      [
        JSON.stringify({
          type: 'session_start',
          id: 'droid-main',
          title: 'Droid 部署排障',
          cwd: '/work/droid-app',
        }),
        JSON.stringify({
          type: 'message',
          message: { role: 'user', visibility: 'llm_only', content: 'hidden internal prompt' },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: '<system-reminder>ignore</system-reminder>修复 CI 构建失败',
          },
        }),
        JSON.stringify({
          type: 'message',
          message: { role: 'assistant', content: [{ type: 'text', text: '已更新 lockfile。' }] },
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(droidProjDir, 'droid-sub.jsonl'),
      [
        JSON.stringify({
          type: 'session_start',
          id: 'droid-sub',
          title: 'subagent',
          callingSessionId: 'droid-main',
        }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: 'sub task' } }),
      ].join('\n') + '\n',
      'utf8'
    );

    const droidSessions = await droidAdapter.discover({ sinceMs: 0, maxSessions: 20 });
    assert.equal(droidSessions.length, 1);
    assert.equal(droidSessions[0].externalId, 'droid-main');
    assert.equal(droidSessions[0].title, 'Droid 部署排障');
    const droidTurns = await droidAdapter.readTurns(
      droidSessions[0].filePath,
      droidSessions[0].externalId
    );
    assert.deepEqual(
      droidTurns.map((t) => ({ role: t.role, text: t.text })),
      [
        { role: 'user', text: '修复 CI 构建失败' },
        { role: 'assistant', text: '已更新 lockfile。' },
      ]
    );
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
