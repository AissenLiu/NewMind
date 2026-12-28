import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { deepseekHarnessAdapter } from '@/lib/brain/sessions/adapters';
import {
  discoverDshSessionFilesInRoots,
  inspectZstdFrame,
  isDshSubagentHead,
  parseDshSessionFile,
  readDshSessionHead,
  resolveDshCandidateDirs,
  resolveDshDirIn,
} from '@/lib/brain/sessions/dsh';

function packZstdBatches(lines: string[], batchSize = 2): { bytes: Buffer; frameEnds: number[] } {
  const compress = (zlib as unknown as {
    zstdCompressSync: (input: Buffer, opts?: { params?: Record<number, number> }) => Buffer;
  }).zstdCompressSync;
  const crcParam = (zlib.constants as unknown as { ZSTD_c_checksumFlag: number })
    .ZSTD_c_checksumFlag;

  const chunks: Buffer[] = [];
  const frameEnds: number[] = [];
  let total = 0;

  const pushFrame = (text: string) => {
    const frame = compress(Buffer.from(text, 'utf8'), {
      params: { [crcParam]: 1 },
    });
    chunks.push(frame);
    total += frame.length;
    frameEnds.push(total);
  };

  // 与 DSH 真实落盘一致：第 1 帧为 header，后续每批事件一个独立 zstd 帧
  pushFrame(`${lines[0]}\n`);
  for (let i = 1; i < lines.length; i += batchSize) {
    pushFrame(`${lines.slice(i, i + batchSize).join('\n')}\n`);
  }

  return { bytes: Buffer.concat(chunks), frameEnds };
}

function makeSkippableFrame(payloadSize: number): Buffer {
  const buf = Buffer.alloc(8 + payloadSize);
  buf.writeUInt32LE(0x184d2a50, 0);
  buf.writeUInt32LE(payloadSize, 4);
  return buf;
}

const SAMPLE_DSH_LINES = [
  JSON.stringify({
    type: 'session',
    version: 4,
    id: 'session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c',
    createdAt: 1790503200000,
    cwd: 'D:\\work\\NewMind',
    isSeeded: false,
    delegationDepth: 0,
  }),
  JSON.stringify({
    type: 'user/message',
    seq: 1,
    time: 1790503201000,
    data: {
      id: 'm-1',
      role: 'user',
      content: [{ type: 'text', text: 'Instructions from AGENTS.md: be brief' }],
      source: { kind: 'agent-instructions' },
    },
    surfaceOp: 'append',
  }),
  JSON.stringify({
    type: 'user/message',
    seq: 2,
    time: 1790503201500,
    data: {
      id: 'm-2',
      role: 'user',
      content: [{ type: 'text', text: '帮我排查 Windows 下 DeepSeek Harness 会话扫描失败问题' }],
      source: { kind: 'user' },
    },
    surfaceOp: 'append',
  }),
  JSON.stringify({
    type: 'user/message',
    seq: 3,
    time: 1790503201600,
    data: {
      id: 'm-3',
      role: 'user',
      content: [{ type: 'text', text: 'Today is Monday' }],
      source: { kind: 'runtime-context' },
    },
    surfaceOp: 'append',
  }),
  JSON.stringify({
    type: 'assistant/message',
    seq: 4,
    time: 1790503202000,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'm-4',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'check zstd support in Node 20.19' },
          { type: 'text', text: '已定位根因：内置 Node 20.19 缺少 zlib.zstdDecompressSync。' },
          { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{"path":"adapters.ts"}' },
        ],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-pro' },
      },
    },
    surfaceOp: 'append',
  }),
  JSON.stringify({
    type: 'user/message',
    seq: 5,
    time: 1790503203000,
    data: {
      id: 'm-5',
      role: 'user',
      content: [{ type: 'text', text: 'Summary: compacted context' }],
      source: { kind: 'user' },
    },
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 4 },
  }),
  JSON.stringify({
    type: 'session/title',
    seq: 6,
    time: 1790503203500,
    data: { title: '修复 Windows DSH 会话扫描' },
  }),
  JSON.stringify({
    type: 'user/message',
    seq: 7,
    time: 1790503204000,
    data: {
      id: 'm-6',
      role: 'user',
      content: [{ type: 'text', text: '改完后跑一下测试验证' }],
      source: { kind: 'user' },
    },
    surfaceOp: 'append',
  }),
  JSON.stringify({
    type: 'assistant/message',
    seq: 8,
    time: 1790503205000,
    data: {
      turn: 2,
      step: 1,
      message: {
        id: 'm-7',
        role: 'assistant',
        content: [{ type: 'text', text: '好的，已完成纯 JS zstd 逐帧解压适配并通过测试。' }],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-pro' },
      },
    },
    surfaceOp: 'append',
  }),
];

test('resolveDshDirIn matches Magpie DshDirIn precedence across Windows and POSIX', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-dsh-dir-'));
  try {
    const home = path.join(tmp, 'home');
    const appData = path.join(tmp, 'AppData', 'Roaming');
    await fs.mkdir(home, { recursive: true });
    await fs.mkdir(appData, { recursive: true });

    // 1. Default: ~/.dsh
    assert.equal(
      await resolveDshDirIn({ platform: 'darwin', home, appData, env: {} }),
      path.posix.join(home, '.dsh')
    );
    assert.equal(
      await resolveDshDirIn({ platform: 'win32', home: 'C:\\Users\\Alice', appData, env: {} }),
      'C:\\Users\\Alice\\.dsh'
    );

    // 2. DSH_DESKTOP_NEXT_HOME fallback when no location file exists
    assert.equal(
      await resolveDshDirIn({
        platform: 'win32',
        home: 'C:\\Users\\Alice',
        appData,
        env: { DSH_DESKTOP_NEXT_HOME: 'D:\\EnvNext\\.dsh' },
      }),
      'D:\\EnvNext\\.dsh'
    );

    // 3. DSH Desktop state.json (version 1)
    const statePath = path.join(appData, 'DSH Desktop', 'data-directory', 'state.json');
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({ version: 1, activeHome: 'E:\\DSHDesktopData' }),
      'utf8'
    );
    assert.equal(
      await resolveDshDirIn({ platform: 'win32', home: 'C:\\Users\\Alice', appData, env: {} }),
      'E:\\DSHDesktopData'
    );

    // 4. DSH NEXT desktop-next-location.json wins over state.json & DSH_DESKTOP_NEXT_HOME
    const nextLocPath = path.join(appData, 'DSH NEXT', 'home', 'desktop-next-location.json');
    await fs.mkdir(path.dirname(nextLocPath), { recursive: true });
    await fs.writeFile(nextLocPath, JSON.stringify({ home: 'D:\\MyData\\.dsh' }), 'utf8');
    assert.equal(
      await resolveDshDirIn({
        platform: 'win32',
        home: 'C:\\Users\\Alice',
        appData,
        env: { DSH_DESKTOP_NEXT_HOME: 'D:\\EnvNext\\.dsh' },
      }),
      'D:\\MyData\\.dsh'
    );

    // 5. Explicit DSH_HOME still overrides everything
    assert.equal(
      await resolveDshDirIn({
        platform: 'win32',
        home: 'C:\\Users\\Alice',
        appData,
        env: { DSH_HOME: 'F:\\ExplicitDsh' },
      }),
      'F:\\ExplicitDsh'
    );

    // 6. Relative / invalid location in DSH NEXT falls through cleanly to DSH Desktop state.json
    await fs.writeFile(nextLocPath, JSON.stringify({ home: 'relative/path' }), 'utf8');
    assert.equal(
      await resolveDshDirIn({ platform: 'win32', home: 'C:\\Users\\Alice', appData, env: {} }),
      'E:\\DSHDesktopData'
    );

    // 7. resolveDshCandidateDirs includes DataElement dsh-desktop/harness and ~/.dsh without dupes
    const defaultDotDsh = path.join(home, '.dsh');
    const dataElementHarness = path.join(appData, 'dsh-desktop', 'harness');
    await fs.mkdir(defaultDotDsh, { recursive: true });
    await fs.mkdir(dataElementHarness, { recursive: true });
    const candidates = await resolveDshCandidateDirs({
      platform: process.platform,
      home,
      appData,
      env: {},
    });
    assert.ok(candidates.includes(defaultDotDsh));
    assert.ok(candidates.includes(dataElementHarness));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('multi-frame .jsonl.zstd parses identically with native zstd AND pure-JS fzstd fallback (Node 20.19)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-dsh-zstd-'));
  try {
    const { bytes, frameEnds } = packZstdBatches(SAMPLE_DSH_LINES, 2);
    const withSkippable = Buffer.concat([
      bytes.subarray(0, frameEnds[0]),
      makeSkippableFrame(12),
      bytes.subarray(frameEnds[0]),
    ]);
    const filePath = path.join(tmp, 'session.v4.jsonl.zstd');
    await fs.writeFile(filePath, withSkippable);

    // Check inspectZstdFrame parses frame 1 cleanly
    const f1 = inspectZstdFrame(withSkippable, 0);
    assert.equal(f1.status, 'ok');
    assert.equal(f1.kind, 'zstd');
    assert.equal(f1.length, frameEnds[0]);

    for (const forceJsZstdFallback of [false, true]) {
      const head = await readDshSessionHead(filePath, { forceJsZstdFallback });
      assert.ok(head);
      assert.equal(head.id, 'session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c');
      assert.equal(head.cwd, 'D:\\work\\NewMind');
      assert.equal(isDshSubagentHead(head), false);

      const { parsed } = await parseDshSessionFile(filePath, { forceJsZstdFallback });
      assert.equal(parsed.title, '修复 Windows DSH 会话扫描');
      assert.equal(
        parsed.firstUserPrompt,
        '帮我排查 Windows 下 DeepSeek Harness 会话扫描失败问题'
      );
      assert.equal(parsed.turns.length, 4);
      assert.deepEqual(
        parsed.turns.map((t) => ({ role: t.role, text: t.text })),
        [
          { role: 'user', text: '帮我排查 Windows 下 DeepSeek Harness 会话扫描失败问题' },
          { role: 'assistant', text: '已定位根因：内置 Node 20.19 缺少 zlib.zstdDecompressSync。' },
          { role: 'user', text: '改完后跑一下测试验证' },
          { role: 'assistant', text: '好的，已完成纯 JS zstd 逐帧解压适配并通过测试。' },
        ]
      );
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('half-written trailing zstd frame preserves all prior complete frames (Magpie frames.go parity)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-dsh-partial-'));
  try {
    const { bytes, frameEnds } = packZstdBatches(SAMPLE_DSH_LINES, 3);
    const wholeBeforeLast = frameEnds[frameEnds.length - 2];

    const baselinePath = path.join(tmp, 'baseline.jsonl.zstd');
    await fs.writeFile(baselinePath, bytes.subarray(0, wholeBeforeLast));
    const baseline = await parseDshSessionFile(baselinePath, { forceJsZstdFallback: true });
    assert.ok(baseline.parsed.turns.length >= 2);

    // Cut the last frame at multiple byte offsets (header, mid-block, checksum)
    const cutOffsets = [
      wholeBeforeLast + 1,
      wholeBeforeLast + 4,
      wholeBeforeLast + 8,
      Math.floor((wholeBeforeLast + bytes.length) / 2),
      bytes.length - 1,
    ];
    for (const cut of cutOffsets) {
      const partialPath = path.join(tmp, `cut-${cut}.jsonl.zstd`);
      await fs.writeFile(partialPath, bytes.subarray(0, cut));
      const res = await parseDshSessionFile(partialPath, { forceJsZstdFallback: true });
      assert.ok(res.head, `cut ${cut} should still read header`);
      assert.equal(
        res.parsed.turns.length,
        baseline.parsed.turns.length,
        `cut ${cut} should preserve all turns from prior complete frames`
      );
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('oversized single line is skipped without dropping the session', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-dsh-bigline-'));
  try {
    const hugeLine = JSON.stringify({
      type: 'tool/result',
      seq: 2,
      time: 1790503201800,
      data: { payload: 'x'.repeat(20_000) },
    });
    const lines = [SAMPLE_DSH_LINES[0], SAMPLE_DSH_LINES[2], hugeLine, SAMPLE_DSH_LINES[4]];
    const { bytes } = packZstdBatches(lines, 2);
    const filePath = path.join(tmp, 'session.v4.jsonl.zstd');
    await fs.writeFile(filePath, bytes);

    const { head, parsed } = await parseDshSessionFile(filePath, {
      maxLineBytes: 8_192,
      forceJsZstdFallback: true,
    });
    assert.ok(head);
    assert.equal(parsed.turns.length, 2);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('deepseekHarnessAdapter discovers latest generations, keeps forks, filters subagents', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'newmind-dsh-e2e-'));
  const prevDshHome = process.env.DSH_HOME;
  try {
    const dshHome = path.join(tmp, 'dsh');
    process.env.DSH_HOME = dshHome;

    const projDir = path.join(dshHome, 'sessions', '--D-work-NewMind--');

    // 1. Main session with legacy v3 + newer v4.jsonl.zstd
    const mainDir = path.join(projDir, 'session-main-001');
    await fs.mkdir(mainDir, { recursive: true });
    await fs.writeFile(
      path.join(mainDir, 'session.v3.jsonl.zstd'),
      packZstdBatches([
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'session-main-001',
          createdAt: 1790503100000,
          cwd: 'D:\\work\\NewMind',
          delegationDepth: 0,
        }),
        JSON.stringify({
          type: 'session/title',
          seq: 1,
          time: 1790503101000,
          data: { title: '旧版 v3 标题不应被优先选中' },
        }),
      ]).bytes
    );
    await fs.writeFile(
      path.join(mainDir, 'session.v4.jsonl.zstd'),
      packZstdBatches(SAMPLE_DSH_LINES).bytes
    );

    // 2. Subagent session (delegationDepth: 1) -> must be filtered out
    const subDir = path.join(projDir, 'session-sub-002');
    await fs.mkdir(subDir, { recursive: true });
    await fs.writeFile(
      path.join(subDir, 'session.v4.jsonl.zstd'),
      packZstdBatches([
        JSON.stringify({
          type: 'session',
          version: 4,
          id: 'session-sub-002',
          createdAt: 1790503210000,
          cwd: 'D:\\work\\NewMind',
          parentSession: 'session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c',
          delegationDepth: 1,
          origin: 'subagent',
        }),
        JSON.stringify({
          type: 'user/message',
          seq: 1,
          time: 1790503211000,
          data: { content: [{ type: 'text', text: 'subagent task' }], source: { kind: 'user' } },
        }),
      ]).bytes
    );

    // 3. User-forked session (isSeeded: true, parentSession set, delegationDepth: 0) -> MUST BE KEPT
    const forkDir = path.join(projDir, 'session-fork-003');
    await fs.mkdir(forkDir, { recursive: true });
    await fs.writeFile(
      path.join(forkDir, 'session.v4.jsonl'),
      [
        JSON.stringify({
          type: 'session',
          version: 4,
          id: 'session-fork-003',
          createdAt: 1790503220000,
          cwd: 'D:\\work\\NewMind',
          parentSession: 'session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c',
          isSeeded: true,
          delegationDepth: 0,
        }),
        JSON.stringify({
          type: 'user/message',
          seq: 1,
          time: 1790503221000,
          data: { content: [{ type: 'text', text: '从主会话分叉出的方案 B 讨论' }], source: { kind: 'user' } },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const files = await discoverDshSessionFilesInRoots([dshHome]);
    assert.equal(files.length, 3);
    const mainPicked = files.find((f) => f.fullPath.includes('session-main-001'));
    assert.ok(mainPicked?.fullPath.endsWith('session.v4.jsonl.zstd'));

    const sessions = await deepseekHarnessAdapter.discover({ sinceMs: 0, maxSessions: 50 });
    const ids = sessions.map((s) => s.externalId);
    assert.ok(ids.includes('session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c'));
    assert.ok(ids.includes('session-fork-003'));
    assert.ok(!ids.includes('session-sub-002'));

    const mainSession = sessions.find(
      (s) => s.externalId === 'session-4f1c2a9e-6b3d-4e8a-9c71-2d5e8f0a1b3c'
    )!;
    assert.equal(mainSession.title, '修复 Windows DSH 会话扫描');
    assert.equal(mainSession.projectCwd, 'D:\\work\\NewMind');
    assert.equal(mainSession.messageCount, 4);

    const turns = await deepseekHarnessAdapter.readTurns(
      mainSession.filePath,
      mainSession.externalId
    );
    assert.equal(turns.length, 4);
    assert.equal(turns[0].text, '帮我排查 Windows 下 DeepSeek Harness 会话扫描失败问题');
  } finally {
    if (prevDshHome === undefined) {
      delete process.env.DSH_HOME;
    } else {
      process.env.DSH_HOME = prevDshHome;
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
