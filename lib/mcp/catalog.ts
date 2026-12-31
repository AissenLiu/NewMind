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
      '统一搜索你的待办、笔记、灵感白板、知识库和历史 AI 对话，也支持按需只查其中指定类别。',
  },
  {
    name: 'read_item',
    label: '查看完整内容',
    readOnly: true,
    description:
      '打开查看搜索结果的完整正文，包括整篇笔记、灵感白板详情、知识库文档、待办详情和历史 AI 对话。',
  },
  {
    name: 'get_working_state',
    label: '查看当前工作',
    readOnly: true,
    description:
      '获取未完成待办、置顶笔记、置顶灵感白板和最近的 AI 对话，让外部 AI 快速了解你手头正在做的事。',
  },
  {
    name: 'brain_context',
    label: '查看资料与项目概览',
    readOnly: true,
    description:
      '查看待办、笔记、灵感白板、知识库和 AI 对话的数量统计、项目列表与当前访问权限。',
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
  {
    name: 'read_idea_board',
    label: '读取灵感白板',
    readOnly: true,
    description:
      '列出或读取「灵感」中的手绘白板和思维图表内容与结构摘要。',
  },
  {
    name: 'write_sketch_board',
    label: '写入手绘白板',
    readOnly: false,
    description:
      '新建、覆盖或追加「灵感 → 手绘」白板图形与连线，并自动记录历史版本。',
  },
  {
    name: 'write_diagram_board',
    label: '写入思维图表',
    readOnly: false,
    description:
      '新建、替换 XML 或增量增删改「灵感 → 思维」架构图与流程图，并自动记录历史版本。',
  },
];
