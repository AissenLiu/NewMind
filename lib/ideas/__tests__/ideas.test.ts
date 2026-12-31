import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  compileSketchInput,
  extractSketchSummaryText,
  summarizeSketchElements,
} from '@/lib/ideas/excalidraw-schema';
import {
  applyDiagramCellPatches,
  createEmptyDiagramXml,
  extractDiagramSummaryText,
  normalizeAndValidateDrawioXml,
} from '@/lib/ideas/drawio-xml';

describe('Excalidraw sketch schema helpers', () => {
  it('compiles skeleton shapes with bound text labels and arrow bindings', () => {
    const res = compileSketchInput([
      { id: 'a', type: 'rectangle', x: 100, y: 100, width: 160, height: 70, label: '需求输入' },
      { id: 'b', type: 'ellipse', x: 360, y: 100, width: 160, height: 70, label: '方案设计' },
      { id: 'e1', type: 'arrow', x: 260, y: 135, fromId: 'a', toId: 'b', label: '推导' },
    ]);

    assert.ok(res.elementCount >= 5);
    assert.equal(res.summary.nodes.length, 2);
    assert.equal(res.summary.edges.length, 1);
    assert.equal(res.summary.edges[0].fromId, 'a');
    assert.equal(res.summary.edges[0].toId, 'b');
    assert.equal(res.summary.edges[0].label, '推导');

    const summaryText = extractSketchSummaryText(res.content);
    assert.ok(summaryText.includes('需求输入'));
    assert.ok(summaryText.includes('方案设计'));
  });

  it('appends new skeleton elements without losing existing ones', () => {
    const initial = compileSketchInput([
      { id: 'n1', type: 'rectangle', x: 50, y: 50, width: 140, height: 60, label: '第一步' },
    ]);
    const appended = compileSketchInput(
      [{ id: 'n2', type: 'rectangle', x: 50, y: 50, width: 140, height: 60, label: '第二步' }],
      initial.content,
      'append'
    );
    const summary = summarizeSketchElements(appended.content);
    assert.equal(summary.nodes.length, 2);
    assert.ok(summary.texts.includes('第一步'));
    assert.ok(summary.texts.includes('第二步'));
    const n1 = summary.nodes.find((n) => n.id === 'n1')!;
    const n2 = summary.nodes.find((n) => n.id === 'n2')!;
    assert.ok(n2.y > n1.y);
  });

  it('passes through raw native Excalidraw elements unchanged', () => {
    const rawEl = {
      id: 'raw_1',
      type: 'rectangle',
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      strokeWidth: 2,
      seed: 12345,
      versionNonce: 67890,
      version: 3,
      isDeleted: false,
    };
    const res = compileSketchInput([rawEl]);
    const parsed = JSON.parse(res.content);
    assert.equal(parsed.elements.length, 1);
    assert.equal(parsed.elements[0].id, 'raw_1');
    assert.equal(parsed.elements[0].versionNonce, 67890);
  });
});

describe('draw.io XML helpers', () => {
  it('normalizes markdown fenced mxGraphModel into full mxfile', () => {
    const raw = `\`\`\`xml
<mxGraphModel>
  <root>
    <mxCell id="n1" value="API Gateway" vertex="1" parent="1">
      <mxGeometry x="80" y="80" width="140" height="60" as="geometry" />
    </mxCell>
  </root>
</mxGraphModel>
\`\`\``;
    const res = normalizeAndValidateDrawioXml(raw);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.ok(res.xml.includes('<mxfile'));
      assert.ok(res.xml.includes('id="0"'));
      assert.ok(res.xml.includes('id="1"'));
      assert.equal(res.nodeCount, 1);
      assert.ok(extractDiagramSummaryText(res.xml).includes('API Gateway'));
    }
  });

  it('applies add/update/delete patches and blocks deleting root cells', () => {
    const base = createEmptyDiagramXml('测试图');
    const added = applyDiagramCellPatches(base, [
      {
        op: 'add',
        cell_id: 'n1',
        cell_xml:
          '<mxCell id="n1" value="旧标题" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry" /></mxCell>',
      },
      {
        op: 'add',
        cell_id: 'n2',
        cell_xml:
          '<mxCell id="n2" value="待删除" vertex="1" parent="1"><mxGeometry x="220" y="40" width="120" height="60" as="geometry" /></mxCell>',
      },
    ]);
    assert.equal(added.ok, true);
    if (!added.ok) return;

    const updated = applyDiagramCellPatches(added.xml, [
      {
        op: 'update',
        cell_id: 'n1',
        cell_xml:
          '<mxCell id="n1" value="新标题" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry" /></mxCell>',
      },
      { op: 'delete', cell_id: 'n2' },
    ]);
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    assert.equal(updated.nodeCount, 1);
    const summary = extractDiagramSummaryText(updated.xml);
    assert.ok(summary.includes('新标题'));
    assert.ok(!summary.includes('待删除'));

    const illegal = applyDiagramCellPatches(updated.xml, [{ op: 'delete', cell_id: '0' }]);
    assert.equal(illegal.ok, false);
  });

  it('rejects malformed or empty XML', () => {
    assert.equal(normalizeAndValidateDrawioXml('').ok, false);
    assert.equal(normalizeAndValidateDrawioXml('<mxfile><diagram></mxfile>').ok, false);
  });
});

describe('SQLite ideas service + FTS5 round-trip', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-ideas-test-'));
  const prevDbPath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tmpDir, 'test.sqlite');

  after(async () => {
    const { closeDbConnection } = await import('@/lib/db');
    await closeDbConnection();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates, updates with version snapshots, searches via FTS5, and restores', async () => {
    const { closeDbConnection } = await import('@/lib/db');
    await closeDbConnection();

    const {
      createIdeaBoard,
      updateIdeaBoard,
      saveIdeaBoardSnapshot,
      listIdeaBoardVersions,
      restoreIdeaBoardVersion,
      deleteIdeaBoard,
    } = await import('@/lib/services/ideas');
    const { searchFtsLayer } = await import('@/lib/brain/fts');

    const created = await createIdeaBoard({
      kind: 'sketch',
      title: '产品脑图测试',
      content: compileSketchInput([
        { id: 'c1', type: 'rectangle', x: 0, y: 0, label: '初始创意模块' },
      ]).content,
      source: 'mcp',
      note: 'MCP v1',
    });
    assert.equal(created.version, 1);
    assert.equal(created.sync_rev, 1);

    // 普通手动自动保存：sync_rev 递增，但 version 和快照数不增长
    const manualContent = compileSketchInput([
      { id: 'c1', type: 'rectangle', x: 0, y: 0, label: '手动草稿修改' },
    ]).content;
    const manualSaved = await updateIdeaBoard(created.id, {
      content: manualContent,
      source: 'manual',
    });
    assert.ok(manualSaved);
    assert.equal(manualSaved.version, 1);
    assert.equal(manualSaved.sync_rev, 2);
    assert.equal((await listIdeaBoardVersions(created.id)).length, 1);

    // 手动改标题/置顶同样只增 sync_rev，不增 version
    const renamed = await updateIdeaBoard(created.id, { title: '重命名测试', is_pinned: true });
    assert.ok(renamed);
    assert.equal(renamed.version, 1);
    assert.equal(renamed.sync_rev, 3);

    // 显式手动存档 -> 生成 v2，且重复空备注存档去重
    const snap2 = await saveIdeaBoardSnapshot(created.id, '手工里程碑');
    assert.ok(snap2);
    assert.equal(snap2.created, true);
    assert.equal(snap2.board.version, 2);

    const dupSnap = await saveIdeaBoardSnapshot(created.id, '');
    assert.ok(dupSnap);
    assert.equal(dupSnap.created, false);
    assert.equal(dupSnap.board.version, 2);

    // 再次手动编辑后触发 AI 写入 -> 先自动保底备份 v3，再生成 AI 快照 v4
    await updateIdeaBoard(created.id, {
      content: compileSketchInput([
        { id: 'c1', type: 'rectangle', x: 0, y: 0, label: '未存档手改' },
      ]).content,
      source: 'manual',
    });
    const updated = await updateIdeaBoard(created.id, {
      content: compileSketchInput([
        { id: 'c1', type: 'rectangle', x: 0, y: 0, label: '升级架构模块' },
      ]).content,
      source: 'ai',
      note: 'AI 优化',
    });
    assert.ok(updated);
    assert.equal(updated.version, 4);

    const versions = await listIdeaBoardVersions(created.id);
    assert.equal(versions.length, 4);
    assert.ok(versions.some((v) => v.version === 3 && v.note.includes('自动备份')));
    const v1 = versions.find((v) => v.version === 1)!;
    assert.ok(v1);

    const hits = await searchFtsLayer('ideas', '升级架构');
    assert.ok(hits.some((h) => h.entity_id === created.id));

    const restored = await restoreIdeaBoardVersion(created.id, v1.id);
    assert.ok(restored);
    assert.ok(restored.summary_text.includes('初始创意模块'));
    assert.equal(restored.version, 5);

    const deleted = await deleteIdeaBoard(created.id);
    assert.equal(deleted, true);
  });

  it('validates all starter demos and seeds them idempotently on fresh DB', async () => {
    const { STARTER_IDEA_DEMOS } = await import('@/lib/ideas/starter-demos');
    assert.equal(STARTER_IDEA_DEMOS.filter((d) => d.kind === 'sketch').length, 3);
    assert.equal(STARTER_IDEA_DEMOS.filter((d) => d.kind === 'diagram').length, 3);

    for (const demo of STARTER_IDEA_DEMOS) {
      if (demo.kind === 'sketch') {
        assert.ok(demo.sketchElements && demo.sketchElements.length >= 5);
        const compiled = compileSketchInput(demo.sketchElements);
        assert.ok(compiled.elementCount >= 5);
        assert.ok(extractSketchSummaryText(compiled.content).length > 0);
      } else {
        assert.ok(demo.diagramXml);
        const res = normalizeAndValidateDrawioXml(demo.diagramXml);
        assert.equal(res.ok, true);
        if (res.ok) {
          assert.ok(res.nodeCount >= 4);
        }
      }
    }

    const { closeDbConnection, getDb } = await import('@/lib/db');
    await closeDbConnection();
    const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newmind-ideas-seed-'));
    const savedPath = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = path.join(freshDir, 'fresh.sqlite');

    try {
      const { resetStarterSeedMemoryFlags } = await import('@/lib/starter-seed');
      resetStarterSeedMemoryFlags();
      const db = await getDb();
      const { listIdeaBoards, deleteIdeaBoard, listIdeaBoardVersions, ensureStarterIdeasSeeded } =
        await import('@/lib/services/ideas');

      const all = await listIdeaBoards();
      assert.equal(all.filter((b) => b.kind === 'sketch').length, 3);
      assert.equal(all.filter((b) => b.kind === 'diagram').length, 3);

      for (const b of all) {
        const vers = await listIdeaBoardVersions(b.id);
        assert.equal(vers.length, 1);
        assert.equal(vers[0].version, 1);
      }

      // 删除其中一张后再次调用 ensureStarterIdeasSeeded 不会重新生成
      await deleteIdeaBoard(all[0].id);
      resetStarterSeedMemoryFlags();
      const seededAgain = await ensureStarterIdeasSeeded(db);
      assert.equal(seededAgain, false);
      const after = await listIdeaBoards();
      assert.equal(after.length, 5);
    } finally {
      await closeDbConnection();
      process.env.DATABASE_PATH = savedPath;
      fs.rmSync(freshDir, { recursive: true, force: true });
    }
  });

  it('supports nested idea folders, cycle prevention, and safe non-destructive delete', async () => {
    const { closeDbConnection } = await import('@/lib/db');
    await closeDbConnection();
    const {
      createIdeaFolder,
      listIdeaFolders,
      updateIdeaFolder,
      deleteIdeaFolder,
      createIdeaBoard,
      getIdeaBoard,
      updateIdeaBoard,
      deleteIdeaBoard,
    } = await import('@/lib/services/ideas');

    const rootFolder = await createIdeaFolder({ kind: 'sketch', name: '产品方案' });
    const childFolder = await createIdeaFolder({
      kind: 'sketch',
      name: '原型草图',
      parent_id: rootFolder.id,
    });
    assert.equal(childFolder.parent_id, rootFolder.id);

    // 防止循环嵌套（不能把父文件夹移入子文件夹）
    const cycled = await updateIdeaFolder(rootFolder.id, { parent_id: childFolder.id });
    assert.ok(cycled);
    assert.equal(cycled.parent_id, null);

    // 在子文件夹下创建白板，再测试移动与安全删除
    const board = await createIdeaBoard({
      kind: 'sketch',
      title: '目录测试白板',
      folder_id: childFolder.id,
    });
    assert.equal(board.folder_id, childFolder.id);

    // 移动白板只增加 sync_rev，不增加 version
    const moved = await updateIdeaBoard(board.id, { folder_id: rootFolder.id });
    assert.ok(moved);
    assert.equal(moved.folder_id, rootFolder.id);
    assert.equal(moved.version, 1);
    assert.equal(moved.sync_rev, 2);

    // 删除 rootFolder 后，childFolder 与 board 自动上移至根目录，内容不丢失
    const deletedFolder = await deleteIdeaFolder(rootFolder.id);
    assert.equal(deletedFolder, true);
    const remainingFolders = await listIdeaFolders('sketch');
    const liftedChild = remainingFolders.find((f) => f.id === childFolder.id);
    assert.ok(liftedChild);
    assert.equal(liftedChild.parent_id, null);
    const liftedBoard = await getIdeaBoard(board.id);
    assert.ok(liftedBoard);
    assert.equal(liftedBoard.folder_id, null);

    await deleteIdeaFolder(childFolder.id);
    await deleteIdeaBoard(board.id);
  });
});
