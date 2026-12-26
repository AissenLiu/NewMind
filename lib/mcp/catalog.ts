export interface McpToolCatalogItem {
  name: string;
  label: string;
  readOnly: boolean;
  description: string;
}

/**
 * NewMind Context Lake 精简 MCP 工具清单（6 个核心工具；只读模式开放前 4 个）。
 * 由 Context「接入」弹窗与「设置 → MCP 接入」共享展示。
 */
export const MCP_CORE_TOOLS_CATALOG: McpToolCatalogItem[] = [
  {
    name: 'recall_context',
    label: '跨源全文检索',
    readOnly: true,
    description:
      '统一检索入口：留空 layers 自动跨 14 端本机 AI 会话原文、笔记、知识库与待办通过 SQLite 双语 FTS5（及可选语义索引）毫秒级联合召回；传入 layers 可定向只查指定来源。',
  },
  {
    name: 'read_item',
    label: '读取完整原文',
    readOnly: true,
    description:
      '按 recall_context 返回的来源与 ID 穿透直达原文，读取整篇笔记、知识库分段原文、AI 会话完整脱敏对话轮次或待办详情。',
  },
  {
    name: 'get_working_state',
    label: '获取实时工作态',
    readOnly: true,
    description:
      '一键获取当前未完成待办清单、最近剪切板、置顶笔记与最近 AI 会话，帮助外部 AI 快速了解你此刻的手头重点。',
  },
  {
    name: 'brain_context',
    label: '查看数据源与项目概览',
    readOnly: true,
    description:
      '列出 Context Lake 当前 4 个本机数据源的实时可搜条目数、自动识别的活跃项目清单与权限管控状态。',
  },
  {
    name: 'capture_note',
    label: '沉淀为笔记',
    readOnly: false,
    description:
      '将结构化调研、复盘或方案总结直接保存为工作台笔记，支持自动归入指定文件夹路径。',
  },
  {
    name: 'manage_tasks',
    label: '轻量管理待办',
    readOnly: false,
    description:
      '对工作台待办执行高频轻量操作：列出待办（list）、新增待办（create）与勾选完成（complete）。',
  },
];
