import { NextResponse } from 'next/server';
import { getLicenseStatus } from '@/lib/license';
import { callLlmJson, LlmError } from '@/lib/llm';
import { getIdeaBoard, listIdeaBoardVersions, updateIdeaBoard } from '@/lib/services/ideas';
import { getNote } from '@/lib/services/notes';
import { readDocumentWindow } from '@/lib/weknora/service';
import { compileSketchInput, summarizeSketchElements } from '@/lib/ideas/excalidraw-schema';
import { normalizeAndValidateDrawioXml, summarizeDiagramXml } from '@/lib/ideas/drawio-xml';
import type { SketchSkeletonElement } from '@/lib/ideas/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DIAGRAM_SYSTEM_PROMPT = `你是 NewMind 内嵌的思维图表专家。
请根据用户的要求以及当前图表 XML（如果存在），生成或迭代修改一份美观、排版清晰、可直接渲染的图表 XML。

严格输出 JSON 对象（不要输出额外文字），格式如下：
{
  "explanation": "用 1-2 句简洁中文说明本次生成或修改了什么",
  "xml": "<mxfile host=\\"newmind\\">...</mxfile>"
}

XML 编写硬性规则：
1. 必须包含完整的 <mxfile><diagram id="page-1" name="Page-1"><mxGraphModel ...><root>...</root></mxGraphModel></diagram></mxfile> 结构。
2. <root> 内必须有且仅有 <mxCell id="0" /> 和 <mxCell id="1" parent="0" /> 作为根节点；所有图形与连线都设置 parent="1"。
3. 每个 mxCell 必须有唯一 id（例如 n1, n2, e1, e2）。
4. 使用清晰现代的配色和圆角样式（fillColor/strokeColor/fontColor/rounded=1/whiteSpace=wrap=1/html=1），连线使用 edgeStyle=orthogonalEdgeStyle;rounded=1;。
5. 合理计算 x/y/width/height，节点之间至少留出 60px~100px 间距，绝对不要互相重叠。
6. 中文标签简洁明确，换行用 &#xa;。
7. 如果提供了现有 XML 且用户要求局部修改，请保留原有未要求改动的部分，仅做精确增删改。`;

const SKETCH_SYSTEM_PROMPT = `你是 NewMind 内嵌的手绘白板助手。
请根据用户的想法生成结构清晰、留白舒适、具有手绘感的白板草图元素列表。

严格输出 JSON 对象（不要输出额外文字），格式如下：
{
  "explanation": "用 1-2 句简洁中文说明本次绘制内容",
  "elements": [
    {
      "id": "node_1",
      "type": "rectangle",
      "x": 100,
      "y": 140,
      "width": 180,
      "height": 76,
      "label": "核心模块",
      "strokeColor": "#4f46e5",
      "backgroundColor": "#eef2ff",
      "fillStyle": "solid"
    },
    {
      "id": "arr_1",
      "type": "arrow",
      "x": 280,
      "y": 178,
      "fromId": "node_1",
      "toId": "node_2",
      "label": "流向",
      "strokeColor": "#475569"
    }
  ]
}

绘图规则：
1. 可用 type：rectangle、ellipse、diamond、text、arrow、line、frame。
2. 所有节点 id 必须唯一；arrow 尽量通过 fromId 和 toId 连接已有或新建的节点 id，系统会自动计算锚点。
3. 节点间留出充足间距（横向至少 70px，纵向至少 60px），保持排版易读不重叠。
4. 配色柔和优雅（如靛蓝 #eef2ff/#4f46e5、暖橙 #fff7ed/#ea580c、翠绿 #ecfdf5/#059669、灰白 #f8fafc/#334155）。
5. 文本框如果独立放置，使用 type="text" 和 text 字段；矩形/椭圆/菱形内部文字直接用 label 字段。`;

type IdeaAiReferenceInput = {
  type?: 'note' | 'kb_doc';
  id?: string;
  title?: string;
};

const MAX_REFERENCES = 4;
const MAX_REF_EXCERPT_CHARS = 4_000;
const MAX_REF_TOTAL_CHARS = 12_000;

async function loadReferenceContexts(rawRefs: unknown): Promise<string> {
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) return '';

  const seen = new Set<string>();
  const unique: Array<{ type: 'note' | 'kb_doc'; id: string; title?: string }> = [];
  for (const item of rawRefs) {
    if (!item || typeof item !== 'object') continue;
    const ref = item as IdeaAiReferenceInput;
    const type = ref.type === 'note' || ref.type === 'kb_doc' ? ref.type : null;
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (!type || !id) continue;
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      type,
      id,
      title: typeof ref.title === 'string' ? ref.title.trim() : undefined,
    });
    if (unique.length >= MAX_REFERENCES) break;
  }

  if (unique.length === 0) return '';

  const resolvedList = await Promise.all(
    unique.map(async (ref): Promise<{ label: string; content: string } | null> => {
      if (ref.type === 'note') {
        try {
          const note = await getNote(ref.id);
          const content = note?.content?.trim() ?? '';
          if (!note || !content) return null;
          const title = note.title?.trim() || ref.title || '未命名笔记';
          return { label: `【笔记：${title}】`, content };
        } catch {
          return null;
        }
      }

      try {
        const detail = await readDocumentWindow({
          knowledgeId: ref.id,
          page: 1,
          pageSize: 20,
        });
        const joined = detail.chunks
          .map((c) => c.content?.trim() ?? '')
          .filter(Boolean)
          .join('\n\n');
        const content = joined || detail.document?.description?.trim() || '';
        if (!content) return null;
        const title = detail.document?.title?.trim() || ref.title || '知识库文档';
        return { label: `【知识库文档：${title}】`, content };
      } catch {
        // 知识库引擎离线或文档不可用时优雅跳过
        return null;
      }
    })
  );

  const blocks: string[] = [];
  let totalChars = 0;

  for (const item of resolvedList) {
    if (!item) continue;
    const remaining = MAX_REF_TOTAL_CHARS - totalChars;
    if (remaining <= 0) break;
    const charCap = Math.min(MAX_REF_EXCERPT_CHARS, remaining);
    const excerpt = item.content.slice(0, charCap);
    blocks.push(`${item.label}\n${excerpt}`);
    totalChars += excerpt.length;
  }

  if (blocks.length === 0) return '';
  return `参考资料（用户主动引用的笔记与知识库文档，请结合其核心结构与要点进行绘制）：\n${blocks.join('\n\n---\n\n')}\n`;
}

export async function POST(request: Request) {
  try {
    const license = await getLicenseStatus();
    if (!license.active) {
      return NextResponse.json(
        { error: '使用白板 AI 助手需要开启 NewMind Pro 或 14 天免费试用' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      boardId?: string;
      kind?: 'sketch' | 'diagram';
      prompt?: string;
      currentContent?: string;
      mode?: 'replace' | 'append';
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      modelOverride?: string;
      references?: IdeaAiReferenceInput[];
    };

    const boardId = body.boardId?.trim();
    const prompt = body.prompt?.trim();
    const modelOverride =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : undefined;
    if (!boardId || !prompt) {
      return NextResponse.json({ error: '请先选择白板并输入你想画的内容' }, { status: 400 });
    }

    const board = await getIdeaBoard(boardId);
    if (!board) {
      return NextResponse.json({ error: '未找到对应的灵感白板' }, { status: 404 });
    }

    const historyText = Array.isArray(body.history) && body.history.length > 0
      ? body.history
          .slice(-6)
          .map((h) => `${h.role === 'user' ? '用户' : '助手'}：${h.content}`)
          .join('\n')
      : '';

    const currentContent = body.currentContent ?? board.content;
    const referenceContext = await loadReferenceContexts(body.references);

    if (board.kind === 'diagram') {
      const userPrompt = [
        historyText ? `近期对话上下文：\n${historyText}\n` : '',
        referenceContext,
        `当前图表 XML（如果为空表示新建）：\n${currentContent.slice(0, 24000)}\n`,
        `用户指令：${prompt}`,
      ]
        .filter(Boolean)
        .join('\n');

      const aiRes = await callLlmJson<{ explanation?: string; xml?: string }>({
        systemPrompt: DIAGRAM_SYSTEM_PROMPT,
        userPrompt,
        temperature: 0.2,
        timeoutMs: 90_000,
        modelOverride,
      });

      const rawXml = String(aiRes?.xml ?? '');
      const validated = normalizeAndValidateDrawioXml(rawXml);
      if (!validated.ok) {
        return NextResponse.json(
          { error: `AI 生成的图表 XML 格式异常：${validated.error}，请重试或换一种描述` },
          { status: 422 }
        );
      }

      const updated = await updateIdeaBoard(boardId, {
        content: validated.xml,
        source: 'ai',
        note: prompt.slice(0, 80),
        recordVersion: true,
      });
      if (!updated) {
        return NextResponse.json({ error: '保存 AI 生成图表失败' }, { status: 500 });
      }
      const versions = await listIdeaBoardVersions(boardId, 25);
      return NextResponse.json({
        board: updated,
        versions,
        summary: summarizeDiagramXml(updated.content),
        explanation: aiRes?.explanation?.trim() || '已根据你的描述更新思维图表。',
      });
    }

    // sketch (Excalidraw)
    const sketchMode: 'replace' | 'append' = body.mode === 'append' ? 'append' : 'replace';
    const existingSummary = summarizeSketchElements(currentContent);
    const userPrompt = [
      historyText ? `近期对话上下文：\n${historyText}\n` : '',
      referenceContext,
      `操作模式：${sketchMode === 'append' ? '在现有画布上追加新元素（请尽量避开已有坐标，或用已有节点 id 连线）' : '重新绘制整张草图'}`,
      existingSummary.elementCount > 0
        ? `当前画布已有元素摘要：\n${JSON.stringify(existingSummary).slice(0, 4000)}\n`
        : '当前画布为空。\n',
      `用户指令：${prompt}`,
    ]
      .filter(Boolean)
      .join('\n');

    const aiRes = await callLlmJson<{
      explanation?: string;
      elements?: SketchSkeletonElement[];
    }>({
      systemPrompt: SKETCH_SYSTEM_PROMPT,
      userPrompt,
      temperature: 0.35,
      timeoutMs: 90_000,
      modelOverride,
    });

    const elements = Array.isArray(aiRes?.elements) ? aiRes.elements : [];
    if (elements.length === 0) {
      return NextResponse.json(
        { error: 'AI 未返回有效的手绘元素，请尝试把描述写得更具体一些' },
        { status: 422 }
      );
    }

    const compiled = compileSketchInput(elements, currentContent, sketchMode);
    const updated = await updateIdeaBoard(boardId, {
      content: compiled.content,
      source: 'ai',
      note: prompt.slice(0, 80),
      recordVersion: true,
    });
    if (!updated) {
      return NextResponse.json({ error: '保存 AI 手绘草图失败' }, { status: 500 });
    }
    const versions = await listIdeaBoardVersions(boardId, 25);
    return NextResponse.json({
      board: updated,
      versions,
      summary: compiled.summary,
      explanation: aiRes?.explanation?.trim() || '已根据你的描述生成手绘草图。',
    });
  } catch (err) {
    if (err instanceof LlmError) {
      const status = err.code === 'UNCONFIGURED' ? 400 : 502;
      return NextResponse.json({ error: err.message, code: err.code }, { status });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'AI 绘图失败，请稍后重试' },
      { status: 500 }
    );
  }
}
