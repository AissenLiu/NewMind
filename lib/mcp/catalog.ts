export interface McpToolCatalogItem {
  name: string;
  label: string;
  readOnly: boolean;
  description: string;
}

/**
 * NewMind Context Lake 唯一精简 MCP 工具清单（7 个核心工具；只读模式开放前 4 个）。
 * 由 Context「接入」页与「设置 → MCP 接入」共享展示。
 */
export const MCP_CORE_TOOLS_CATALOG: McpToolCatalogItem[] = [
  {
    name: 'recall_context',
    label: '跨源检索上下文',
    readOnly: true,
    description:
      '统一检索入口：留空 layers 由 Context Lake 自动跨待办、笔记、知识库、AI 会话与长期记忆联合召回并按权威度排序；传入 layers 可定向只查指定来源。',
  },
  {
    name: 'read_item',
    label: '读取完整原文',
    readOnly: true,
    description:
      '按 recall_context 返回的来源与 ID 穿透直达原文，读取整篇笔记、知识库分段原文、AI 会话轮次、记忆详情或待办详情。',
  },
  {
    name: 'get_working_state',
    label: '获取实时工作态',
    readOnly: true,
    description:
      '一键获取当前未完成待办清单与最近剪切板内容，帮助外部 AI 快速了解你此刻的手头重点。',
  },
  {
    name: 'brain_context',
    label: '查看湖区空间概览',
    readOnly: true,
    description:
      '列出 Context Lake 已建立的全局与各项目/领域空间、记忆数量及可用能力状态。',
  },
  {
    name: 'save_memory',
    label: '写入长期记忆',
    readOnly: false,
    description:
      '仅在对话中明确要求「记住某条规则/偏好/决策」时写入一条精炼长期记忆或技能（平时由后台自动入库）。',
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
