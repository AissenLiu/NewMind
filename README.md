# NewMind

**专注、沉浸、简洁的本地个人效率工作台与 AI 连接中心（v3.0.0）**

> 100% 本地运行、零云端依赖、无账号绑定。  
> 用极简的五个核心工作区，把日常待办、白纸笔记、灵感白板、本地知识库与外部 AI 连接自然融为一体——**人专注工作，AI 懂你上下文。**

---

## 核心工作区

NewMind 遵循 **专注 · 沉浸 · 简洁** 三项原则，全站收敛为 **5 个纯净主入口 + 统一 `⌘K` 全局搜索 + 不打断心流的居中弹窗设置**：

| 入口 | 路由 | 定位 | 核心能力 |
| :--- | :--- | :--- | :--- |
| **今日待办** | `/` | 管「现在做什么」（永久免费） | 默认聚焦今日与置顶任务，历史日期自动折叠；支持往期未完成顺延、行内轻气泡改期/标签/提醒、子任务拆分与拖拽、AI 文本/截图提取、**单任务全屏沉浸专注模式**（`Space` 开始/暂停，`Esc` 最小化至侧栏胶囊）、桌面原生提醒及可折叠日历/小组件（`/widgets`）。 |
| **笔记** | `/notes` | 管「思考与沉淀」 | Notion 风格所见即所得白纸编辑器（TipTap 3 + `/` Slash 菜单）、打字自动渐隐顶栏、右侧极细悬浮大纲、多级文件夹树、`#标签` 自动归类、粘贴截图自动本地存储、标准 Markdown 导入与整库 `.zip` 无损导出。 |
| **灵感** | `/ideas` | 管「可视化发散与架构」 | 内置**手绘白板**（Excalidraw）与**思维图表**（draw.io）双向零延迟保活切换、一键沉浸全屏（`⌘⇧F`）、独立对话改图侧栏、版本快照与手动存档（`sync_rev` 与 `version` 分离，覆盖前自动保底备份）；支持离线资源打包与 MCP 双向读写。 |
| **知识库** | `/knowledge` | 管「外部资料与问答」 | 内嵌 WeKnora Lite 混合检索引擎，支持 PDF / Word / Excel / PPT / Markdown / TXT / 网页离线解析与原文预览、关键词 + 向量语义混合检索与可选重排、带引用问答、自动 Wiki 与知识图谱；每个知识库通过「允许 AI 检索」单开关直观控制权限。 |
| **AI 连接** | `/context` | 管「外部 AI 赋能」 | 只读汇聚本机多端 AI 历史对话（支持 Claude Code、Claude Desktop、Cursor、Antigravity、Codex、Cline、OpenCode 等及网页对话导入），通过本地 MCP 服务统一开放五类本地上下文，内置可视化流向画布、透明访问记录与隐私防线。 |

> **开箱即用体验**：首次启动会自动幂等初始化示例待办、示例笔记、6 张灵感演示白板（3 手绘 + 3 思维）与示例知识库（`lib/starter-seed.ts`），用户修改或删除后不会重复生成。

---

## 本地 MCP 服务与隐私防线

### 一句话接入外部 AI

NewMind 桌面端内置本地 MCP 服务，默认监听 `http://127.0.0.1:38749/api/mcp`（Web 开发模式为 `http://localhost:3000/api/mcp`），支持 Streamable HTTP 与 `npx -y mcp-remote` stdio 桥接。在「AI 连接 → 接入外部 AI」中复制一句话提示词发给外部 AI 即可完成接入，无需手动修改配置文件。

### 9 个核心工具

协议层永不提供删除类工具；开启「仅允许读取」模式后仅开放 5 个只读工具：

| 工具名 | 权限 | 说明 |
| :--- | :---: | :--- |
| `recall_context` | 只读 | 统一搜索待办、笔记、灵感白板、知识库与历史 AI 对话，支持按类型、日期或项目过滤 |
| `read_item` | 只读 | 读取单条搜索结果的完整正文（整篇笔记、灵感白板详情、文档内容、待办详情或对话原文） |
| `get_working_state` | 只读 | 获取未完成待办、置顶笔记、置顶灵感白板与近期 AI 对话，快速同步当前工作上下文 |
| `brain_context` | 只读 | 查看五类本地资料的统计概览、项目列表与当前访问权限策略 |
| `read_idea_board` | 只读 | 列出或读取「灵感」中的手绘白板与思维图表内容及结构摘要 |
| `capture_note` | 写入 | 将整理结果保存为本地笔记，支持归入指定文件夹 |
| `manage_tasks` | 写入 | 查看待办列表、新增待办或标记任务完成 |
| `write_sketch_board` | 写入 | 新建、覆盖或追加「灵感 → 手绘」白板元素与连线，并自动记录版本快照 |
| `write_diagram_board` | 写入 | 新建、替换 XML 或增量增删改「灵感 → 思维」架构图/流程图，并自动记录版本快照 |

### 本地隐私与安全边界

- **仅限本机回环**：MCP 服务仅监听 `127.0.0.1`，阻断外部网络与跨站访问。
- **密钥永久自动拦截**：外发前自动识别并替换 API Key（OpenAI / Anthropic / Google / AWS / GitHub / Slack）、私钥块、JWT、Bearer Token、数据库连接串、高熵凭据与敏感 `.env` 变量。
- **细粒度可视规则**：在「AI 连接 → 权限与隐私」中支持一键暂停 MCP、切换只读模式、按模块/项目控制开放范围、开启个人信息打码、屏蔽隐私笔记标签（默认 `#private`、`#机密`、`#no-ai`）、自定义敏感词与屏蔽目录。
- **全程透明审计**：每次外部 AI 的调用工具、查询关键词、命中来源与耗时均记录在「访问记录」中随时可查。

---

## 模型配置、授权与数据运维

- **极简 4 槽位模型池**：在「设置 → AI 模型」中可配置主力对话、向量（Embedding）、重排（Rerank）与视觉（VLM）四个槽位。默认只需设置一个主力对话模型即可使用，其余按需在高级选项中启用；兼容 OpenAI 协议服务商及本机 **Ollama** 完全离线运行。
- **免费 + 14 天主动试用 + 离线 Pro 授权**：
  - 今日待办、沉浸专注、提醒、日历与小组件**永久免费**。
  - 笔记、知识库与 AI 连接支持免注册主动开启 **14 天本地免费试用**（到期后所有数据永久可读、可导出，不锁数据）。
  - 支持基于 Ed25519 签名的 `NMPRO-` 离线激活码永久买断解锁，免联网校验，支持本机解绑换机。
- **整库一致性快照备份**：在「设置 → 数据备份」中支持一键下载整库快照（`.newmind-backup.zip`，含数据库与 `note-assets/` 图片附件）或备份至指定目录。
- **应用内自动更新**：桌面端集成 Tauri Updater（更新清单 `https://dl.aixiaopu.top/latest/latest.json`），支持自动检测与平滑升级。

---

## 技术栈与目录结构

- **桌面容器**：Tauri 2（Rust、系统托盘常驻、原生通知、自动更新）
- **前端与本地服务**：Next.js 15 + React 19 + TypeScript + Tailwind CSS 4 + TipTap 3
- **本地存储与检索**：SQLite（WAL + FTS5）+ 内嵌 WeKnora Lite
- **AI 连接协议**：MCP（`@modelcontextprotocol/server` + `mcp-handler`）

```text
.
├── app/
│   ├── page.tsx                         # 今日待办主工作区
│   ├── notes/                           # Notion 风格白纸笔记
│   ├── ideas/                           # 双模式灵感白板（手绘 + 思维）
│   ├── knowledge/                       # 本地知识库、原文预览与自动 Wiki
│   ├── context/                         # AI 连接流向画布、对话汇总与访问记录
│   ├── widgets/                         # 桌面小组件视图
│   └── api/                             # tasks / notes / ideas / kb / brain / mcp / models / backup / license 等本地 API
├── components/
│   ├── context/                         # AI 连接画布、接入弹窗、权限隐私、历史对话与审计日志
│   ├── ideas/                           # 双画布保活工作台、手绘/思维编辑器、对话面板与版本弹窗
│   ├── knowledge/                       # 知识库列表、文档工具栏、Wiki 与知识图谱
│   ├── notes/                           # TipTap 白纸编辑器、目录树与 Pro 引导门禁
│   ├── settings/                        # 居中弹窗设置（AI 模型 / 授权与试用 / 数据备份 / 软件更新）
│   └── ...                              # 侧边栏、全局 ⌘K 搜索、全屏专注浮层、AI 提取待办等
├── lib/
│   ├── brain/                           # 统一召回、FTS5 索引、多端对话扫描、隐私脱敏与访问策略
│   ├── ideas/                           # 手绘元素编译、思维 XML 校验 patch、演示数据与类型
│   ├── mcp/                             # 本地 MCP Server、9 工具注册清单与调用审计
│   ├── models/                          # 统一 4 槽位模型注册与拉取
│   ├── services/                        # 待办、笔记、灵感白板、倒计时与专注服务层
│   ├── weknora/                         # 内嵌 WeKnora Lite 运行时托管与客户端封装
│   ├── db.ts                            # SQLite WAL 初始化与 Schema 迁移
│   ├── starter-seed.ts                  # 首次启动幂等示例数据注入
│   ├── license.ts                       # Ed25519 离线激活与 14 天试用状态机
│   └── backup.ts                        # SQLite 一致性快照与 .zip 打包导出
├── scripts/
│   ├── build-weknora-lite.mjs           # 构建内嵌 WeKnora Lite 便携运行时
│   ├── prepare-drawio-assets.mjs        # 构建灵感白板离线静态资源与字体
│   ├── prepare-standalone.mjs           # 整理 Next.js Standalone 桌面端产物
│   ├── update-latest-manifest.mjs       # 生成 Tauri 自动更新 latest.json 清单
│   └── license-keygen.mjs               # 离线激活码签发脚本
├── src-tauri/                           # Tauri 2 Rust 宿主（托盘、端口 38749 服务托管、自动更新）
└── .github/workflows/                   # macOS (arm64/x64) 与 Windows (x64) 自动构建发布工作流
```

---

## 本地开发与构建

### 环境要求

- `Node.js 20+` 与 `npm`
- 如需运行或打包桌面端：安装 `Rust` 工具链（`cargo`）与对应平台的 Tauri 2 构建依赖

### 常用命令

```bash
# 安装依赖
npm install

# 启动 Web 开发服务（http://localhost:3000）
npm run dev

# 类型检查与生产构建
./node_modules/.bin/tsc --noEmit
npm run build

# 构建内嵌知识库运行时 / 灵感白板离线资源（可选，桌面打包前执行）
npm run kb:build-engine
npm run ideas:build-drawio

# 启动桌面端开发 / 打包桌面端（先生成 standalone 产物）
npm run tauri:dev
npm run build:desktop-web && npm run tauri:build
```

### 环境变量

参考 [`.env.example`](.env.example)：

- `DATABASE_PATH`（可选）：SQLite 数据库绝对路径；开发模式默认使用项目根目录下的 `database.sqlite`，桌面打包版由 Tauri 自动注入至用户应用数据目录。
- `PORT` / `HOSTNAME`：由 Tauri 宿主自动注入（默认 `127.0.0.1:38749`），本地开发无需手动配置。
- 大模型 `api_base` / `api_key` / `model` 均在应用内「设置 → AI 模型」中可视化配置并本地保存，不依赖环境变量。

### 桌面端 CI/CD 发布

仓库提供两个手动触发（`workflow_dispatch`）的构建工作流，输入目标 Git Tag（如 `v3.0.0`）即可自动构建对应架构安装包并更新发布清单：

- `.github/workflows/build-macos.yml`：构建 `NewMind-macos-arm64.dmg` 与 `NewMind-macos-x64.dmg`
- `.github/workflows/build-windows.yml`：构建 `NewMind-windows-x64-setup.exe`（支持自动更新）与 `NewMind-windows-x64.zip`

---

## 数据存储与常见问题

- **切勿直接网盘同步运行中目录**：SQLite 在 WAL 模式下会持续写入 `-wal` / `-shm` 文件，请始终通过「设置 → 数据备份」导出 `.newmind-backup.zip` 快照进行异地归档或迁移。
- **macOS 首次打开遇安全拦截**：在终端运行以下命令移除隔离属性后重新打开即可：
  ```bash
  xattr -cr /Applications/NewMind.app
  ```
- **外部 AI 无法连接本地 MCP**：确认 NewMind 桌面端正在运行、地址为 `http://127.0.0.1:38749/api/mcp`，且「AI 连接 → 权限与隐私」中未暂停服务。
