export interface McpToolCatalogItem {
  name: string;
  label: string;
  readOnly: boolean;
  description: string;
}

/**
 * NewMind 精简 MCP 工具清单（6 个核心工具；只读模式开放前 4 个）。
 * 由「AI 连接」接入弹窗共享展示。
 */
export const MCP_CORE_TOOLS_CATALOG: McpToolCatalogItem[] = [
  {
    name: 'recall_context',
    label: '搜索全部本地资料',
    readOnly: true,
    description:
      '统一搜索你的待办、笔记、知识库和历史 AI 对话，也支持按需只查其中指定类别。',
  },
  {
    name: 'read_item',
    label: '查看完整内容',
    readOnly: true,
    description:
      '打开查看搜索结果的完整正文，包括整篇笔记、知识库文档、待办详情和历史 AI 对话。',
  },
  {
    name: 'get_working_state',
    label: '查看当前工作',
    readOnly: true,
    description:
      '获取未完成待办、置顶笔记和最近的 AI 对话，让外部 AI 快速了解你手头正在做的事。',
  },
  {
    name: 'brain_context',
    label: '查看资料与项目概览',
    readOnly: true,
    description:
      '查看待办、笔记、知识库和 AI 对话的数量统计、项目列表与当前访问权限。',
  },
  {
    name: 'capture_note',
    label: '保存为笔记',
    readOnly: false,
    description:
      '将整理好的内容直接保存为笔记，支持自动归入指定文件夹。',
  },
  {
    name: 'manage_tasks',
    label: '管理待办',
    readOnly: false,
    description:
      '查看待办列表、新增待办或标记完成。',
  },
];
