import { createHash } from 'node:crypto';
import type { TranscriptTurn } from '@/lib/brain/sessions/adapters';

function buildDeterministicExternalId(prefix: string, turns: TranscriptTurn[]): string {
  const hash = createHash('sha256');
  for (const t of turns) {
    hash.update(`${t.role}:${t.text}\n`);
  }
  return `${prefix}-${hash.digest('hex').slice(0, 24)}`;
}

export interface ParsedWebConversation {
  externalId: string;
  title: string;
  turns: TranscriptTurn[];
  updatedAt: string;
}

function epochToIso(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  const ms = Math.abs(raw) > 1e12 ? raw : raw * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return undefined;
  try {
    return d.toISOString();
  } catch {
    return undefined;
  }
}

function parseChatGptExport(items: unknown[]): ParsedWebConversation[] {
  const results: ParsedWebConversation[] = [];
  for (let i = 0; i < items.length; i++) {
    const conv = items[i] as Record<string, unknown>;
    if (!conv || typeof conv !== 'object' || !conv.mapping || typeof conv.mapping !== 'object') {
      continue;
    }
    const mapping = conv.mapping as Record<string, Record<string, unknown>>;
    const nodes = Object.values(mapping)
      .map((node) => {
        const msg = node?.message as Record<string, unknown> | undefined;
        const author = msg?.author as Record<string, unknown> | undefined;
        const role =
          author?.role === 'user' ? 'user' : author?.role === 'assistant' ? 'assistant' : null;
        if (!role) return null;
        const content = msg?.content as Record<string, unknown> | undefined;
        const parts = Array.isArray(content?.parts)
          ? content.parts.filter((p): p is string => typeof p === 'string').join('\n').trim()
          : '';
        if (!parts) return null;
        const createTime = typeof msg?.create_time === 'number' && Number.isFinite(msg.create_time)
          ? msg.create_time
          : 0;
        return { role, text: parts.slice(0, 6000), createTime };
      })
      .filter((x): x is { role: 'user' | 'assistant'; text: string; createTime: number } => Boolean(x))
      .sort((a, b) => a.createTime - b.createTime);

    if (nodes.length === 0) continue;
    const turns: TranscriptTurn[] = nodes.map((n, idx) => ({
      index: idx,
      role: n.role,
      text: n.text,
      timestamp: epochToIso(n.createTime),
    }));

    const title =
      typeof conv.title === 'string' && conv.title.trim()
        ? conv.title.trim()
        : `ChatGPT 导入对话 #${i + 1}`;
    const updatedAt = epochToIso(conv.update_time) ?? new Date().toISOString();

    results.push({
      externalId: conv.id ? String(conv.id) : buildDeterministicExternalId('chatgpt', turns),
      title,
      turns,
      updatedAt,
    });
  }
  return results;
}

function parseClaudeExport(items: unknown[]): ParsedWebConversation[] {
  const results: ParsedWebConversation[] = [];
  for (let i = 0; i < items.length; i++) {
    const conv = items[i] as Record<string, unknown>;
    if (!conv || typeof conv !== 'object' || !Array.isArray(conv.chat_messages)) continue;
    const turns: TranscriptTurn[] = [];
    for (const m of conv.chat_messages) {
      if (!m || typeof m !== 'object') continue;
      const obj = m as Record<string, unknown>;
      const sender = String(obj.sender || '').toLowerCase();
      const role = sender === 'human' || sender === 'user' ? 'user' : sender === 'assistant' ? 'assistant' : null;
      if (!role) continue;
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) continue;
      turns.push({
        index: turns.length,
        role,
        text: text.slice(0, 6000),
        timestamp: typeof obj.created_at === 'string' ? obj.created_at : undefined,
      });
    }
    if (turns.length === 0) continue;
    results.push({
      externalId: conv.uuid ? String(conv.uuid) : buildDeterministicExternalId('claude-web', turns),
      title:
        typeof conv.name === 'string' && conv.name.trim()
          ? conv.name.trim()
          : `Claude 导入对话 #${i + 1}`,
      turns,
      updatedAt:
        typeof conv.updated_at === 'string' ? conv.updated_at : new Date().toISOString(),
    });
  }
  return results;
}

const MAX_CONVERSATION_CHARS = 200_000;

function capConversationTurns(turns: TranscriptTurn[]): TranscriptTurn[] {
  const capped: TranscriptTurn[] = [];
  let total = 0;
  for (const t of turns) {
    if (total >= MAX_CONVERSATION_CHARS) break;
    const remaining = MAX_CONVERSATION_CHARS - total;
    const text = t.text.length > remaining ? `${t.text.slice(0, remaining)}…` : t.text;
    capped.push({ ...t, index: capped.length, text });
    total += text.length;
  }
  return capped;
}

export function parseWebConversationPayload(
  rawText: string,
  fallbackTitle = '网页 AI 对话导入'
): ParsedWebConversation[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // Try structured JSON first (ChatGPT conversations.json / Claude conversations.json)
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const chatGpt = parseChatGptExport(list);
      if (chatGpt.length > 0) {
        return chatGpt.map((c) => ({ ...c, turns: capConversationTurns(c.turns) }));
      }
      const claude = parseClaudeExport(list);
      if (claude.length > 0) {
        return claude.map((c) => ({ ...c, turns: capConversationTurns(c.turns) }));
      }
    } catch {
      // fall through to plain text / markdown parsing
    }
  }

  // Plain text / Markdown transcript parsing (User:/Assistant:/我:/AI: markers or single block)
  const lines = trimmed.split('\n');
  const turns: TranscriptTurn[] = [];
  let currentRole: 'user' | 'assistant' = 'user';
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) {
      turns.push({ index: turns.length, role: currentRole, text: text.slice(0, 6000) });
    }
    buffer = [];
  };

  for (const line of lines) {
    const userMatch = line.match(/^(?:###\s*)?(?:User|Human|我|用户)\s*[:：]\s*(.*)$/i);
    const aiMatch = line.match(/^(?:###\s*)?(?:Assistant|AI|Claude|ChatGPT|DeepSeek|Kimi|模型)\s*[:：]\s*(.*)$/i);
    if (userMatch) {
      flush();
      currentRole = 'user';
      if (userMatch[1]?.trim()) buffer.push(userMatch[1].trim());
    } else if (aiMatch) {
      flush();
      currentRole = 'assistant';
      if (aiMatch[1]?.trim()) buffer.push(aiMatch[1].trim());
    } else {
      buffer.push(line);
    }
  }
  flush();

  const safeTurns = capConversationTurns(turns);
  if (safeTurns.length === 0) return [];
  const firstLine = safeTurns[0].text.split('\n')[0].trim();
  const title =
    fallbackTitle && fallbackTitle !== '网页 AI 对话导入'
      ? fallbackTitle
      : firstLine.length > 60
      ? `${firstLine.slice(0, 60)}…`
      : firstLine || fallbackTitle;

  return [
    {
      externalId: buildDeterministicExternalId('web', safeTurns),
      title,
      turns: safeTurns,
      updatedAt: new Date().toISOString(),
    },
  ];
}
