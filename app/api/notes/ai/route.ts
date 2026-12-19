import { NextRequest, NextResponse } from 'next/server';
import { loadLlmSettings } from '@/lib/llm';

type NoteAiAction = 'summarize' | 'polish' | 'continue' | 'outline';

const PROMPTS: Record<NoteAiAction, string> = {
  summarize:
    '你是专业知识管理助手。请将用户的笔记提炼为结构清晰、简洁精炼的中文摘要（使用 Markdown 要点列表），保留关键结论、数字与行动项，不要编造原文不存在的信息。',
  polish:
    '你是专业写作编辑。请在不改变原意和 Markdown 结构（如标题、列表、[[双链]]、#标签、代码块）的前提下，优化用户的笔记表达，使其更通顺、清晰、专业。直接输出润色后的 Markdown 正文，不要附带额外寒暄。',
  continue:
    '你是高效的知识写作助手。请顺着用户当前笔记的语气、主题与 Markdown 格式，自然续写下一段有价值的内容（约 150-300 字）。直接输出续写内容，不要重复前文。',
  outline:
    '你是信息架构专家。请根据用户笔记的主题和内容，生成一份清晰可扩展的 Markdown 多级大纲（## / ### / 要点），帮助进一步深化写作。直接输出 Markdown。',
};

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: NoteAiAction;
      title?: string;
      content?: string;
      selection?: string;
    };

    const action: NoteAiAction =
      body.action === 'polish' || body.action === 'continue' || body.action === 'outline'
        ? body.action
        : 'summarize';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const selection = typeof body.selection === 'string' ? body.selection.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const targetText = selection || content;

    if (!targetText && !title) {
      return NextResponse.json({ error: '笔记内容为空，无法执行 AI 操作' }, { status: 400 });
    }

    const { apiBase, apiKey, model } = await loadLlmSettings();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);

    try {
      const userPrompt = title
        ? `笔记标题：${title}\n\n${selection ? '选中片段：' : '笔记正文：'}\n${targetText}`
        : targetText;

      const response = await fetch(`${apiBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: action === 'summarize' ? 0.2 : 0.5,
          messages: [
            { role: 'system', content: PROMPTS[action] },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`大模型接口错误 (${response.status}): ${errText.slice(0, 160)}`);
      }

      const data = await response.json();
      const rawContent = data?.choices?.[0]?.message?.content;
      const result =
        typeof rawContent === 'string'
          ? rawContent.trim()
          : Array.isArray(rawContent)
          ? rawContent
              .map((p: unknown) =>
                p && typeof p === 'object' && 'text' in p && typeof p.text === 'string' ? p.text : ''
              )
              .join('\n')
              .trim()
          : '';

      if (!result) {
        throw new Error('大模型返回内容为空');
      }

      return NextResponse.json({ result, action });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'AI 处理失败';
    const status = msg.includes('API 密钥') ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
