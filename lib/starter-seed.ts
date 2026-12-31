import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getNoteAssetsDir, type NewMindDb } from '@/lib/db';
import { bumpDomainVersion } from '@/lib/cache';
import { formatTaskGroupDate } from '@/lib/taskDates';
import { serializeSubtasks, type SubtaskItem } from '@/lib/taskTypes';
import { countNoteWords, extractNoteTags } from '@/lib/notes';
import { buildBilingualSearchTokens } from '@/lib/brain/fts';
import {
  ensureStarterIdeasSeeded,
  resetStarterIdeasSeedFlag,
} from '@/lib/services/ideas';

const STARTER_WORKSPACE_MIGRATION_KEY = 'seed_starter_workspace_v1';
const STARTER_KB_MIGRATION_KEY = 'seed_starter_kb_v1';

let starterWorkspaceChecked = false;
let starterWorkspacePromise: Promise<boolean> | null = null;
let starterKbChecked = false;
let starterKbPromise: Promise<boolean> | null = null;

/**
 * 供测试或重置工具在同进程内重置一次性检查缓存。
 */
export function resetStarterSeedMemoryFlags(): void {
  starterWorkspaceChecked = false;
  starterWorkspacePromise = null;
  starterKbChecked = false;
  starterKbPromise = null;
  resetStarterIdeasSeedFlag();
}

type StarterTaskSpec = {
  text: string;
  completed?: boolean;
  tag_text?: string;
  tag_color?: string;
  subtasks?: Array<{ text: string; completed?: boolean }>;
};

const STARTER_TASKS: StarterTaskSpec[] = [
  {
    text: '花 3 分钟熟悉 NewMind 工作台',
    tag_text: '入门',
    tag_color: '#3b82f6',
    subtasks: [
      { text: '点击左侧圆圈勾选完成，或右键开启番茄专注' },
      { text: '前往「笔记」阅读《欢迎使用 NewMind》示例笔记' },
      { text: '前往「灵感」体验手绘白板与思维图表演示' },
      { text: '进入「知识库」查看示例文档与本地检索体验' },
    ],
  },
  {
    text: '点击右上角「AI 拆解」，试试把一段模糊想法转成可执行待办',
    tag_text: '技巧',
    tag_color: '#8b5cf6',
  },
  {
    text: '拖入一份常用的 PDF 或 Markdown 到「知识库」体验离线解析',
    tag_text: '知识库',
    tag_color: '#10b981',
  },
  {
    text: '打开左下角「设置 → AI 模型」，确认对话与语义搜索模型状态',
    tag_text: '配置',
    tag_color: '#f59e0b',
  },
  {
    text: '完成安装并首次打开 NewMind',
    completed: true,
    tag_text: '入门',
    tag_color: '#3b82f6',
  },
];

const STARTER_FOLDER_NAME = '快速开始';
const STARTER_SUBFOLDER_NAME = '模板示例';
const STARTER_ASSET_FILENAME = 'starter-workflow.svg';

const STARTER_WORKFLOW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="236" viewBox="0 0 840 236" fill="none">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="840" y2="236" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="100%" stop-color="#f1f5f9"/>
    </linearGradient>
    <filter id="cardShadow" x="-4%" y="-8%" width="108%" height="124%">
      <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#0f172a" flood-opacity="0.06"/>
    </filter>
  </defs>
  <rect x="0.5" y="0.5" width="839" height="235" rx="16" fill="url(#bg)" stroke="#e2e8f0"/>
  <text x="32" y="38" fill="#0f172a" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif" font-size="14" font-weight="600">NewMind 本地优先工作流</text>
  <text x="32" y="58" fill="#64748b" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif" font-size="11.5">数据全部保存在本机 SQLite，无需上云，随时可导出备份</text>

  <!-- Step 1 -->
  <g filter="url(#cardShadow)">
    <rect x="32" y="84" width="166" height="114" rx="12" fill="#ffffff" stroke="#e2e8f0"/>
  </g>
  <rect x="46" y="98" width="28" height="28" rx="8" fill="#eff6ff"/>
  <circle cx="60" cy="112" r="6" stroke="#3b82f6" stroke-width="2"/>
  <path d="M57.5 112L59.3 113.8L62.8 110.2" stroke="#3b82f6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="46" y="148" fill="#0f172a" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="13.5" font-weight="600">今日待办</text>
  <text x="46" y="167" fill="#64748b" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="11">子任务拆解 · 番茄专注</text>
  <text x="46" y="183" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="10.5">AI 拆解 · 提醒与小组件</text>

  <!-- Arrow 1 -->
  <path d="M206 141H228M223 136L228 141L223 146" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Step 2 -->
  <g filter="url(#cardShadow)">
    <rect x="236" y="84" width="166" height="114" rx="12" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.4"/>
  </g>
  <rect x="250" y="98" width="28" height="28" rx="8" fill="#fef3c7"/>
  <path d="M259 107H269M259 112H269M259 117H265" stroke="#d97706" stroke-width="1.8" stroke-linecap="round"/>
  <text x="250" y="148" fill="#0f172a" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="13.5" font-weight="600">专注笔记</text>
  <text x="250" y="167" fill="#64748b" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="11">所见即所得 · 斜杠菜单</text>
  <text x="250" y="183" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="10.5">多级目录 · 大纲 · 标签</text>

  <!-- Arrow 2 -->
  <path d="M410 141H432M427 136L432 141L427 146" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Step 3 -->
  <g filter="url(#cardShadow)">
    <rect x="440" y="84" width="166" height="114" rx="12" fill="#ffffff" stroke="#e2e8f0"/>
  </g>
  <rect x="454" y="98" width="28" height="28" rx="8" fill="#ecfdf5"/>
  <rect x="462" y="106" width="12" height="12" rx="2.5" stroke="#10b981" stroke-width="1.8"/>
  <path d="M465 110H471M465 114H469" stroke="#10b981" stroke-width="1.6" stroke-linecap="round"/>
  <text x="454" y="148" fill="#0f172a" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="13.5" font-weight="600">本地知识库</text>
  <text x="454" y="167" fill="#64748b" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="11">PDF / Office / 网页解析</text>
  <text x="454" y="183" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="10.5">混合检索 · 自动 Wiki</text>

  <!-- Arrow 3 -->
  <path d="M614 141H636M631 136L636 141L631 146" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Step 4 -->
  <g filter="url(#cardShadow)">
    <rect x="644" y="84" width="164" height="114" rx="12" fill="#ffffff" stroke="#e2e8f0"/>
  </g>
  <rect x="658" y="98" width="28" height="28" rx="8" fill="#f5f3ff"/>
  <circle cx="672" cy="112" r="5.5" stroke="#8b5cf6" stroke-width="1.8"/>
  <circle cx="672" cy="112" r="2" fill="#8b5cf6"/>
  <text x="658" y="148" fill="#0f172a" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="13.5" font-weight="600">上下文 (MCP)</text>
  <text x="658" y="167" fill="#64748b" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="11">Claude Code · Cursor</text>
  <text x="658" y="183" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif" font-size="10.5">权限可控 · 隐私自动脱敏</text>
</svg>
`;

const STARTER_NOTES: Array<{
  title: string;
  is_pinned: boolean;
  in_subfolder?: boolean;
  content: string;
}> = [
  {
    title: '欢迎使用 NewMind（笔记功能全览）',
    is_pinned: true,
    content: `# 欢迎使用 NewMind 专注笔记

> 你的所有笔记均以标准 Markdown 保存在本机数据库中，支持所见即所得编辑、悬浮大纲、多级目录与完整导入导出。

#入门指南 #功能示例 #工作流

---

## 1. 文本样式与悬浮格式栏

选中下方任意文字，即可自动弹出 **悬浮工具栏**，快速切换样式、添加链接，或点击左侧「正文」菜单把当前段落转换为标题、列表、引用或代码块：

- **加粗强调**，用来突出核心结论
- *斜体标注*，适合补充术语或轻声提示
- ~~删除线文本~~，记录已作废或已迭代的旧想法
- ==荧光高亮文本==，用双等号 \`==重点==\` 标记最关键的信息
- \`行内代码片段\`，方便书写命令、文件名或配置项，例如 \`/api/notes\`
- [带悬浮预览的超链接](https://github.com) — 点击链接即可弹出快捷气泡，支持直接打开、修改网址或移除链接

### 三级标题与右侧悬浮大纲

这篇笔记同时包含 **一级标题**、**二级标题** 与 **三级标题**。将鼠标移至编辑器右侧的目录指示条，即可展开悬浮大纲并一键平滑跳转到任意章节。

---

## 2. 列表与可交互待办清单

### 待办清单（可直接点击复选框）

- [x] 完成安装并首次打开 NewMind
- [x] 查看左侧「收藏」分组与「快速开始 / 模板示例」多级目录
- [ ] 在下方空白行输入 \`/\` 呼出斜杠插入菜单，试试插入标题、表格或代码块
- [ ] 点击下方示意图，体验全屏灯箱放大查看（按 \`ESC\` 退出）
- [ ] 按 \`⌘K\`（Windows 为 \`Ctrl+K\`）体验全局快速搜索与笔记切换

### 多级无序列表与有序步骤

- 左侧目录树支持灵活整理：
  - **多级文件夹**：可创建子文件夹并随时展开/折叠
  - **拖拽移动**：直接拖动笔记或文件夹调整层级结构
  - **收藏置顶**：点击笔记右侧 \`···\` 即可置顶到「收藏」区
- 导入与导出完全开放：
  - 支持导入单个 \`.md\` 文件、整个 Markdown 文件夹或 \`.zip\` 压缩包
  - 点击右上角或左下角菜单可将全部笔记连同图片按目录结构一键导出

1. 在空白行输入 \`# \`、\`## \`、\`### \` 可直接触发各级标题。
2. 输入 \`- \`、\`1. \`、\`[] \`、\`> \`、\`---\` 可即时转换为列表、待办、引用或分割线。
3. 直接粘贴整段 Markdown 文本时，编辑器会自动识别并渲染为富文本排版。

---

## 3. 表格与悬浮行列工具条

点击下方表格中的任意单元格，表格上方会自动浮现 **行列操作条**，支持随时插入/删除行与列，或删除整张表格：

| 功能入口 | 触发方式 | 说明 |
| --- | --- | --- |
| **斜杠命令菜单** | 空白行输入 \`/\` | 快速插入标题、待办、列表、引用、分割线、图片、表格、代码块 |
| **悬浮格式栏** | 选中任意文本 | 快捷切换粗体、斜体、删除线、高亮、行内代码、超链接与块类型 |
| **全局搜索切换** | \`⌘K\` / \`Ctrl+K\` | 秒级检索全部待办、笔记、灵感白板、标签与知识库 |
| **专注打字模式** | 持续输入正文 | 自动淡出顶部与边缘干扰元素，安静沉浸写作 |

---

## 4. 语法高亮代码块

支持 13 种常见语言语法高亮。将鼠标移到代码块右上角，可**切换编程语言**或**一键复制代码**；编辑代码时支持 \`Tab\` / \`Shift+Tab\` 快捷缩进：

\`\`\`typescript
// NewMind 笔记示例：用标签与本地优先工作流沉淀个人知识
type NotePrivacyTag = '#private' | '#机密' | '#no-ai';

export function shouldExposeToExternalAi(tags: string[]): boolean {
  const blocked: NotePrivacyTag[] = ['#private', '#机密', '#no-ai'];
  return !tags.some((tag) => blocked.includes(tag as NotePrivacyTag));
}

console.log('Local-First ready:', shouldExposeToExternalAi(['#入门指南', '#工作流']));
\`\`\`

---

## 5. 本地图片与全屏灯箱

支持通过 \`/图片\` 选择上传、直接粘贴剪贴板截图，或将图片文件拖入编辑器。图片会保存在本地 \`note-assets/\` 目录中，点击下方图片可全屏放大，悬停右上角可放大或删除：

![NewMind 本地工作流示意图](/api/notes/assets/${STARTER_ASSET_FILENAME})

---

## 6. 标签分类与隐私边界

> 在正文任意位置输入 \`#标签名\`（如本篇顶部的 \`#入门指南\`），系统会自动提取标签供搜索筛选；若笔记包含敏感内容，只需添加 \`#private\`、\`#机密\` 或 \`#no-ai\`，外部 AI 检索将自动跳过该笔记。

这篇示例笔记可随意编辑、体验或删除，删除后不会再次自动生成。
`,
  },
  {
    title: '每周复盘模板',
    is_pinned: false,
    in_subfolder: true,
    content: `# 每周复盘模板

#模板 #复盘

> 建议每周五下班前花 10 分钟快速记录。这篇笔记位于「快速开始 → 模板示例」子文件夹中，用于演示多级文件夹结构，你可以直接拖拽它移动到任意位置。

## 本周关键成果

- [ ] 完成了哪件最重要、最推进目标的事？
- [ ] 有哪些超出预期的进展或亮点？

## 卡点与复盘

- 哪些事情耗费了过多时间？下次如何提前规避？

## 下周三件大事

1. **优先级 1**：
2. **优先级 2**：
3. **优先级 3**：

## 值得沉淀的资料

- 把本周有用的网页或 PDF 拖进「知识库」，日后随时可以带引用提问回顾。
`,
  },
];

export const STARTER_KB_SPEC = {
  name: 'NewMind 入门指南',
  description:
    '首次安装附带的示例知识库，包含核心用法、本地检索与 AI 协作说明。可随时体验检索问答，或直接删除。',
  tags: [
    { key: 'guide', name: '入门指南', color: '#3b82f6' },
    { key: 'ai', name: 'AI 协作', color: '#8b5cf6' },
  ],
  documents: [
    {
      title: 'NewMind 核心功能与本地工作流',
      tagKey: 'guide',
      content: `# NewMind 核心功能与本地工作流

NewMind 是一款本地优先（Local-First）的个人工作台，将日常执行、长期笔记、多格式资料库与外部 AI 工具连接整合在一个桌面应用中。

## 1. 本地优先与数据掌控

- **数据只存在你的电脑里**：待办、笔记、标签与索引均存储在本地 SQLite 数据库中，无需注册账号，也不强制上云。
- **随时完整导出**：可在「设置 → 数据备份」一键导出包含数据库与图片资源的完整快照压缩包，笔记也支持按文件夹结构导出为标准 Markdown。

## 2. 资料知识库能做什么

你可以把工作中沉淀的参考文档直接拖入知识库：

- **支持格式**：PDF、Word（docx）、Excel（xlsx）、PPT（pptx）、Markdown、纯文本以及网页链接。
- **双模式检索**：配置语义搜索模型（Embedding）后，支持语义理解 + 关键词混合检索，并可结合对话模型生成**带原文引用编号**的回答。
- **自动 Wiki 与知识图谱**：在知识库详情页开启 Wiki 后，系统可将零散文档自动整理为结构化词条与关联图谱。

## 3. 推荐的日常使用节奏

1. **早上**：在「今日待办」确认今天最重要的 3 件事，用子任务拆解复杂任务。
2. **白天**：在「笔记」中快速记录想法、会议纪要与草稿；在「灵感」中用手绘白板与思维图表梳理结构；参考文档与长资料统一拖进「知识库」。
3. **需要 AI 帮忙时**：在知识库里直接提问查原文，或通过「上下文」让 Claude Code / Cursor 直接检索你授权的笔记、灵感白板与资料。
`,
    },
    {
      title: '用 MCP 让外部 AI 助手读懂你的本地资料',
      tagKey: 'ai',
      content: `# 用 MCP 让外部 AI 助手读懂你的本地资料

NewMind 内置了本地 MCP（Model Context Protocol）服务，能够把你的待办、笔记、灵感白板、知识库与本机历史 AI 对话，以受控方式开放给常用的外部 AI 工具。

## 支持接入的常见客户端

- Claude Code / Claude Desktop
- Cursor
- OpenAI Codex CLI
- 其他支持标准 MCP 协议的客户端

## 如何保护隐私边界

你对开放给 AI 的内容拥有完全控制权：

1. **知识库级别权限**：每个知识库都可以单独切换「允许 AI 检索」或「仅自己可见」。私密资料设为「仅自己可见」后，外部 AI 完全不可见。
2. **隐私标签自动屏蔽**：带有 \`#private\`、\`#机密\`、\`#no-ai\` 标签的笔记会自动排除在外部 AI 检索之外。
3. **敏感信息自动脱敏**：可在「上下文」页面开启外发脱敏与访问范围限制，并随时查看每一条外部 AI 的查询审计记录。

## 接入后可以这样向 AI 提问

- 「帮我查一下我在 NewMind 里记录的本周待办和复盘笔记。」
- 「读取我「灵感」里的系统架构图，帮我补充缓存层并写回画布。」
- 「从我的知识库里找一下关于 NewMind 本地工作流的说明，总结出 3 个重点。」
- 「回顾一下我最近在这个项目里的历史 AI 对话，接着上次的方案继续。」
`,
    },
  ],
} as const;

async function hasMigration(db: NewMindDb, key: string): Promise<boolean> {
  const row = await db.get<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = ?`,
    [key]
  );
  return Boolean(row?.key === key);
}

/**
 * 首次安装时幂等注入示例待办、示例文件夹与示例笔记。
 * - 仅在未执行过 `seed_starter_workspace_v1` 且对应业务表为空时写入，绝不影响已有老用户；
 * - 用户后续删光示例内容后也不会再次重新生成。
 */
export async function ensureStarterWorkspaceSeeded(db: NewMindDb): Promise<boolean> {
  if (starterWorkspaceChecked) return false;
  if (starterWorkspacePromise) {
    return starterWorkspacePromise;
  }

  starterWorkspacePromise = (async () => {
    try {
      if (await hasMigration(db, STARTER_WORKSPACE_MIGRATION_KEY)) {
        starterWorkspaceChecked = true;
        return false;
      }

      const now = new Date();
      const todayLabel = formatTaskGroupDate(now);
      const seededNoteIds: string[] = [];
      let didSeed = false;

      await db.transaction(async (tx) => {
        if (await hasMigration(tx, STARTER_WORKSPACE_MIGRATION_KEY)) {
          return;
        }

        const [taskCountRow, noteCountRow, folderCountRow] = await Promise.all([
          tx.get<{ c: number }>(`SELECT COUNT(*) AS c FROM tasks`),
          tx.get<{ c: number }>(`SELECT COUNT(*) AS c FROM notes`),
          tx.get<{ c: number }>(`SELECT COUNT(*) AS c FROM note_folders`),
        ]);

        const taskCount = Number(taskCountRow?.c ?? 0);
        const noteCount = Number(noteCountRow?.c ?? 0);
        const folderCount = Number(folderCountRow?.c ?? 0);

        if (taskCount === 0) {
          didSeed = true;
          for (let i = 0; i < STARTER_TASKS.length; i++) {
            const spec = STARTER_TASKS[i];
            const id = randomUUID();
            const createdIso = new Date(now.getTime() - (STARTER_TASKS.length - i) * 1000).toISOString();
            const completed = Boolean(spec.completed);
            const completedAt = completed ? createdIso : null;
            const subtasks: SubtaskItem[] = (spec.subtasks ?? []).map((s, idx) => ({
              id: `starter-sub-${i}-${idx}`,
              text: s.text,
              completed: Boolean(s.completed),
            }));

            await tx.run(
              `INSERT INTO tasks (
                id, text, completed, date, sort_order, created_at, completed_at, subtasks,
                reminder_time, reminder_type, is_reminded, is_pinned, tag_text, tag_color
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?)`,
              [
                id,
                spec.text,
                completed ? 1 : 0,
                todayLabel,
                i,
                createdIso,
                completedAt,
                serializeSubtasks(subtasks),
                spec.tag_text ?? null,
                spec.tag_color ?? null,
              ]
            );

            const bodyText = [
              spec.text,
              spec.tag_text || '',
              subtasks.map((s) => s.text).join(' '),
            ]
              .filter(Boolean)
              .join('\n');
            const searchTokens = buildBilingualSearchTokens(bodyText);
            await tx.run(
              `INSERT INTO fts_tasks (entity_id, completed, date_str, body_text, search_tokens)
               VALUES (?, ?, ?, ?, ?)`,
              [id, completed ? '1' : '0', todayLabel, bodyText, searchTokens]
            );
          }
        }

        if (noteCount === 0 && folderCount === 0) {
          didSeed = true;
          const folderId = randomUUID();
          const subFolderId = randomUUID();
          const folderTime = new Date(now.getTime() - 3000).toISOString();
          const subFolderTime = new Date(now.getTime() - 2000).toISOString();

          await tx.run(
            `INSERT INTO note_folders (id, name, parent_id, sort_order, is_expanded, created_at, updated_at)
             VALUES (?, ?, NULL, 0, 1, ?, ?)`,
            [folderId, STARTER_FOLDER_NAME, folderTime, folderTime]
          );

          await tx.run(
            `INSERT INTO note_folders (id, name, parent_id, sort_order, is_expanded, created_at, updated_at)
             VALUES (?, ?, ?, 0, 1, ?, ?)`,
            [subFolderId, STARTER_SUBFOLDER_NAME, folderId, subFolderTime, subFolderTime]
          );

          for (let i = 0; i < STARTER_NOTES.length; i++) {
            const spec = STARTER_NOTES[i];
            const noteId = randomUUID();
            const targetFolderId = spec.in_subfolder ? subFolderId : folderId;
            const noteTime = new Date(now.getTime() - i * 1000).toISOString();
            const wordCount = countNoteWords(spec.content);
            const tags = extractNoteTags(spec.content);

            await tx.run(
              `INSERT INTO notes (
                id, title, content, folder_id, is_pinned, word_count, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                noteId,
                spec.title,
                spec.content,
                targetFolderId,
                spec.is_pinned ? 1 : 0,
                wordCount,
                noteTime,
                noteTime,
              ]
            );

            for (const tag of tags) {
              await tx.run(
                `INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)`,
                [noteId, tag]
              );
            }

            const tagsText = tags.join(' ');
            const bodyText = spec.content.slice(0, 24000);
            const searchTokens = buildBilingualSearchTokens(
              `${spec.title} ${tagsText} ${bodyText}`
            );
            await tx.run(
              `INSERT INTO fts_notes (entity_id, folder_id, title_text, body_text, tags_text, search_tokens)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [noteId, targetFolderId, spec.title, bodyText, tagsText, searchTokens]
            );

            seededNoteIds.push(noteId);
          }
        }

        await tx.run(
          `INSERT OR IGNORE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
          [STARTER_WORKSPACE_MIGRATION_KEY]
        );
      });

      if (didSeed) {
        bumpDomainVersion('tasks', 'notes');
      }

      if (seededNoteIds.length > 0) {
        try {
          const assetsDir = getNoteAssetsDir();
          await fs.mkdir(assetsDir, { recursive: true });
          const assetPath = path.join(assetsDir, STARTER_ASSET_FILENAME);
          await fs.writeFile(assetPath, STARTER_WORKFLOW_SVG, 'utf8');
        } catch (err) {
          console.warn('[starter-seed] 写入示例笔记示意图失败:', err);
        }

        try {
          const { enqueueLakeSync } = await import('@/lib/brain/lake-sync');
          for (const noteId of seededNoteIds) {
            void enqueueLakeSync({
              entityType: 'note',
              entityId: noteId,
              op: 'upsert',
              priority: 3,
              debounceSec: 10,
            });
          }
        } catch {
          // 忽略后台索引入队异常，不影响首次启动
        }
      }

      try {
        await ensureStarterIdeasSeeded(db);
      } catch (err) {
        console.warn('[starter-seed] 初始化示例灵感白板跳过:', err);
      }

      starterWorkspaceChecked = true;
      return didSeed;
    } catch (err) {
      console.error('[starter-seed] 初始化示例待办与笔记失败:', err);
      return false;
    } finally {
      starterWorkspacePromise = null;
    }
  })();

  return starterWorkspacePromise;
}

/**
 * 首次进入知识库（且 WeKnora 引擎可用）时，幂等创建 1 个示例知识库及 2 篇示例文档。
 * - 若用户已配置语义搜索模型（Embedding），文档直接发布并完成向量 + 关键词索引；
 * - 若尚未配置语义搜索模型，仍会创建示例知识库并以草稿态保存示例文档（可完整预览正文，无报错），
 *   待日后配置语义搜索模型后由 `syncModelsToWeKnora` 自动升级索引。
 */
export async function ensureStarterKnowledgeBaseSeeded(): Promise<boolean> {
  if (starterKbChecked) return false;
  if (starterKbPromise) {
    return starterKbPromise;
  }

  starterKbPromise = (async () => {
    try {
      const { getDb } = await import('@/lib/db');
      const db = await getDb();

      if (await hasMigration(db, STARTER_KB_MIGRATION_KEY)) {
        starterKbChecked = true;
        return false;
      }

      const [
        { wkCreateKnowledgeBase, wkCreateManualKnowledge, wkCreateTag, wkListKnowledgeBases },
        { getAllKbPermissions, getKbSettings, recordDocumentMeta, setKbPermission },
        { ANYDOC_LOCAL_FILE_TYPES, syncModelsToWeKnora },
        { readWeKnoraManifest, resolveWeKnoraRuntimeDir },
      ] = await Promise.all([
        import('@/lib/weknora/client'),
        import('@/lib/weknora/settings'),
        import('@/lib/weknora/service'),
        import('@/lib/weknora/runtime'),
      ]);

      const [allKbs, perms] = await Promise.all([
        wkListKnowledgeBases(),
        getAllKbPermissions(),
      ]);

      const existingUserKbs = allKbs.filter((kb) => {
        const perm = perms.get(kb.id);
        const role = perm?.kbRole ?? 'user';
        const hidden = Boolean(perm?.isHiddenInUi || role !== 'user');
        return !hidden;
      });

      if (existingUserKbs.length > 0) {
        await db.run(
          `INSERT OR IGNORE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
          [STARTER_KB_MIGRATION_KEY]
        );
        starterKbChecked = true;
        return false;
      }

      let synced: { embeddingModelId: string; chatModelId: string } = {
        embeddingModelId: '',
        chatModelId: '',
      };
      try {
        synced = await syncModelsToWeKnora();
      } catch (err) {
        console.warn('[starter-seed] 同步模型到 WeKnora 跳过:', err);
      }

      const kbSettings = await getKbSettings();
      let parserRules: Array<{ file_types: string[]; engine: string }> | undefined;
      if (kbSettings.engineMode !== 'external') {
        const manifest = readWeKnoraManifest(resolveWeKnoraRuntimeDir());
        if (manifest.anydoc) {
          parserRules = [{ file_types: ANYDOC_LOCAL_FILE_TYPES, engine: 'anydoc' }];
        }
      }

      const createdKb = await wkCreateKnowledgeBase({
        name: STARTER_KB_SPEC.name,
        description: STARTER_KB_SPEC.description,
        embedding_model_id: synced.embeddingModelId || '',
        summary_model_id: synced.chatModelId || undefined,
        chunking_config: {
          chunk_size: 512,
          chunk_overlap: 100,
          separators: ['\n\n', '\n', '。', '！', '？', '.', '!', '?', ' '],
          parser_engine_rules: parserRules,
        },
      });

      await setKbPermission(createdKb.id, 'readonly', {
        kbRole: 'user',
        isHiddenInUi: false,
      });

      const tagIdByKey = new Map<string, string>();
      for (const tagSpec of STARTER_KB_SPEC.tags) {
        try {
          const createdTag = await wkCreateTag(createdKb.id, {
            name: tagSpec.name,
            color: tagSpec.color,
          });
          if (createdTag?.id) {
            tagIdByKey.set(tagSpec.key, createdTag.id);
          }
        } catch {
          // 标签创建失败不阻塞示例文档写入
        }
      }

      const docStatus: 'publish' | 'draft' = synced.embeddingModelId ? 'publish' : 'draft';

      for (const docSpec of STARTER_KB_SPEC.documents) {
        try {
          const createdDoc = await wkCreateManualKnowledge(createdKb.id, {
            title: docSpec.title,
            content: docSpec.content,
            tagId: tagIdByKey.get(docSpec.tagKey),
            channel: 'web',
            status: docStatus,
          });
          if (createdDoc?.id) {
            await recordDocumentMeta({
              knowledgeId: createdDoc.id,
              kbId: createdKb.id,
              sourceOrigin: 'ui',
              title: createdDoc.title || docSpec.title,
              fileType: 'manual',
            });
          }
        } catch (err) {
          console.error('[starter-seed] 写入示例知识库文档失败:', docSpec.title, err);
        }
      }

      await db.run(
        `INSERT OR IGNORE INTO app_migrations (key, applied_at) VALUES (?, datetime('now'))`,
        [STARTER_KB_MIGRATION_KEY]
      );
      bumpDomainVersion('kb');
      starterKbChecked = true;
      return true;
    } catch (err) {
      console.error('[starter-seed] 创建示例知识库失败:', err);
      return false;
    } finally {
      starterKbPromise = null;
    }
  })();

  return starterKbPromise;
}
