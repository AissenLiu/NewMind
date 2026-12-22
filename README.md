# NewMind

**你的本地 AI 第二大脑，五层个人上下文中枢（v3.0.0）。**

一个基于 `Next.js 15 + React 19 + Tauri 2 + SQLite` 的本地优先 AI 上下文治理工作台：**人管上下文，AI 用上下文**。所有核心数据默认保存在本机，零云端依赖，围绕**五层认知架构（L1~L4 四源输入 + L5 中枢大脑）**沉淀并融合你的个人上下文，通过 **Digest 主动注入** 与 **精简统一 MCP 窗口（`recall_context`）** 安全喂给 Claude Code、Cursor、Codex、Antigravity 等所有外部 AI Agent。

### 五层认知架构

- **L1 用户高频输入层（待办 / 剪切板 · 免费）**：高频碎片输入与当下实时工作态，保留为默认首页承接每日打开率；支持行内子任务、往期顺延、AI 文本/多图提取待办、快捷指令与提醒推送
- **L2 用户低频经验层（Obsidian 风格双链笔记 · Pro）**：三栏工作台、多标签页、CodeMirror 6 实时预览、`[[双向链接]]`、知识图谱、日记联动与整库 `.zip` 导入导出
- **L3 外部体系知识层（本地 AI 知识库 & 自动 Wiki · Pro）**：零 Docker 依赖，内置 SQLite FTS5 + 向量混合检索 + Rerank 重排，支持 PDF / Office / Markdown / 网页离线解析、自动 Wiki 词条图谱与笔记增量同步
- **L4 Agent 会话采集层（本地只读适配器 + 网页导入 · Pro）**：读写分离设计——不指望外部 Agent 自觉写记忆，由 NewMind 后台只读、按增量游标采集 Claude Code / Cursor / Codex / Antigravity / OpenCode / Cline 本机日志（支持 `Stop` Hook 近实时触发），并支持 ChatGPT / Claude 网页导出包、Magpie Memory 与 `claude-mem` 一键导入
- **L5 中枢大脑归属层（全局自我 + 项目/领域空间 · Pro）**：
  - **分级治理**：后台蒸馏出的高权记忆（`profile` / `rule` / `preference`）先入「待审核收件箱」由人拍板，丢弃项自动入防重复黑名单；客观事实与决策（`fact` / `episode` / `reference` / `procedure`）自动生效且可溯源，用户手写与置顶永不覆写
  - **自演化与跨层晋升**：30 天半衰期强化衰减、夜间整理（Dreaming）自动合并去重并支持一键撤销、高频流程/跨项目重复规则支持一键晋升为全局规则或 L2 双链笔记
  - **主动推 + 按需拉**：按字符预算编译 Digest 通过安全围栏块自动同步至 `CLAUDE.md` / `AGENTS.md` / `GEMINI.md`；内置 MCP 默认以 7 个核心工具提供统一召回窗口 `recall_context`（留空由中枢自动路由，传入 `layers` 可精准直达 L1~L5 任意层级）
- **效率扩展与桌面原生体验（免费）**：番茄钟、小组件（今日已赚、倒计时、喝水打卡、时间进度）收纳至侧栏「效率扩展」区；系统托盘常驻、6 套神经星芒图标、深浅色双主题

---

## 功能概览

### 1. 本地 AI 知识库（Pro）

- **零依赖内置混合检索引擎**：客户端自动托管本地进程（`127.0.0.1:38750`，支持空闲自动休眠与按需唤醒），底层采用 SQLite FTS5 全文检索 + 向量语义混合召回 + 可选 Rerank 重排，也支持切换连接外部自部署知识库服务
- **多模型预设与全离线模式**：设置页内置硅基流动（`bge-m3` + `bge-reranker-v2-m3`）、OpenAI、阿里云百炼与本机 Ollama（`bge-m3` / `nomic-embed-text`）预设，支持一键连通性测试、向量维度校验，以及可选 VLM 视觉模型配置
- **多格式文档解析与分块微调**：支持 PDF、Word（`.docx`）、Excel（`.xlsx`）、PPT（`.pptx`）、Markdown、TXT 拖拽导入及网页 URL 正文抓取；支持自定义分块大小/重叠度、标签分类与分块预览微调
- **自动 Wiki 词条沉淀与图谱探索**：按库开启自动 Wiki 后，由大模型将文档归纳为结构化 Wiki 词条与 `[[词条]]` 关系网络；提供分屏（图谱 + 阅读）/ 纯阅读 / 全屏图谱三视图，支持在线编辑、历史修订版本对比回滚与一键转存至 Pro 笔记
- **「我的笔记」增量同步 & 带引用问答**：基于内容哈希将 Pro 双链笔记增量同步进知识库（仅向量化变更内容）；支持无 Chat 模型直接调试召回分数，配置大模型后可发起带来源引用的本地问答并一键转为待办或保存为新笔记

### 2. Obsidian 风格双链笔记（Pro）

- **三栏工作台与多标签页**：多级嵌套文件夹拖拽整理、多标签页（Tabs）并行对照、多级 `#标签树` 与 `⌘O` 快速模糊切换
- **CodeMirror 6 实时预览**：光标所在行显示 Markdown 源码、其余行即时渲染；支持交互式复选框直接勾选、粘贴截图自动保存至本地附件，支持实时预览 / 源码 / 阅读三模式切换
- **双向链接与关系图谱**：输入 `[[` 自动模糊补全并支持虚链一键新建，笔记重命名时自动同步全库引用；内置反向链接面板与原生 Canvas 全局/局部力导向知识图谱
- **日记联动、AI 助手与整库迁移**：一键创建今日日记并与当日待办双向联动；内置摘要、润色、续写与提取待办 AI 笔记助手；支持整库（含本地图片）标准 `.zip` 导入导出，无缝兼容 Obsidian

### 3. 待办管理与 AI 提取（免费）

- 按日期分组管理任务，支持置顶待办、折叠分组、右键菜单快速编辑
- 支持展开查看与编辑**行内子任务**，支持子任务拖拽与上下调整顺序
- 支持**往期未完成待办顺延**：一键全部顺延到今天，或展开勾选部分顺延
- 支持拖拽排序、跨日期分组移动、标签颜色、按关键词/标签/日期/完成状态筛选与每日已完成记录查看
- 支持 **AI 提取待办**：粘贴会议纪要、聊天记录或上传最多 4 张截图，自动解析为带日期、标签与子步骤的可勾选待办清单

### 4. 小组件与倒计时

- 内置 4 款可交互小组件，可在「小组件」页面配置并固定到首页右侧日历下方，支持**直接拖拽调整顺序**：
  - **今日已赚**：支持月薪 / 日薪 / 时薪配置、法定节假日自动识别、午休暂停、下班进度条与隐私打码开关
  - **倒计时**：支持指定日期、每周多选、每月某日周期，支持多种时间粒度显示，并支持**一键快捷添加下一个中国法定节假日**（兼容国务院放假安排与未来年份农历/节气自动推算）
  - **每日喝水打卡**：自定义目标杯数，跨天自动重置
  - **时间进度**：实时展示本年 / 本月 / 本周 / 今日时间进度

### 5. 快捷指令

- 支持定义带 `{arg}` 占位符的 `/命令` 模板（如 `/bb 3 月 20 日`）
- 在输入框输入 `/` 自动弹出补全列表，回车一键展开为多条预设流程待办

### 6. 全局提醒与 Webhook 机器人

- 全局常驻提醒中心，切换任意页面仍可准时触发
- 支持应用内弹窗、Tauri 桌面端系统原生通知以及企业微信 / 飞书 / 钉钉 Webhook 机器人定时推送

### 7. 全局番茄钟

- 全局跨页面常驻运行，切换视图不中断计时
- 支持工作 / 短休息 / 长休息阶段切换与时长自定义，自动记录专注会话历史

### 8. 剪切板历史 & 数据统计

- **剪切板历史**：桌面端后台自动监听系统剪切板文本历史，支持搜索、一键回填复制、删除与清空（仅在 Tauri 桌面端生效）
- **数据统计**：支持按天 / 周 / 月及完成状态查看任务趋势、24 小时分布与周期复盘总结

### 9. 界面定制与桌面体验

- 浅色 / 深色双主题切换，左侧导航栏与右侧日历/小组件栏均支持**拖拽调整宽度**（双击分隔线恢复默认）
- 右侧日历集成农历、节气与法定节假日信息
- **6 套桌面图标一键切换**：石墨极简、瓷白纯净、苹果蓝、极光翡翠、琥珀暖阳、午夜紫韵，切换后实时同步侧边栏、浏览器图标及 Tauri 窗口 / 托盘 / macOS Dock 图标
- 系统托盘常驻保活，关闭窗口默认隐藏至托盘后台运行

---

## Free / Pro 授权机制

NewMind 采用**全平台单一完整安装包**（应用标识 `com.newmind.app`），安装即可永久免费使用 L1 日常工作台（待办、AI 提取、剪切板、快捷指令、提醒、统计、效率扩展与基础待办 MCP）；输入 `NMPRO-` 开头的离线激活码即可原地一次性解锁完整 **「AI 第二大脑」三件套**：**L2 双链笔记 + L3 本地 AI 知识库（含自动 Wiki）+ L4~L5 中枢大脑（多端 Agent 会话自动蒸馏、Digest 注入与五层统一召回 MCP）**，无需重装。

- **离线验签**：内置 Ed25519 非对称加密离线验签（公钥位于 `lib/license.ts`），激活全程无需联网或账号，支持本机解绑换机
- **开发者签发 CLI（`scripts/license-keygen.mjs`）**：
  ```bash
  # 1. 初始化 Ed25519 密钥对（私钥保存在 .license-secrets/private.pem，已加入 .gitignore，严禁提交）
  node scripts/license-keygen.mjs init

  # 2. 签发单枚 Pro 激活码
  node scripts/license-keygen.mjs issue --holder "alice@example.com" --order "ORD2026122001"

  # 3. 批量签发卡网专用卡密（每行 1 枚，输出至 .license-secrets/）
  node scripts/license-keygen.mjs batch --count 200 --prefix WZYP --holder "NewMind Pro 授权用户"

  # 4. 本地校验激活码
  node scripts/license-keygen.mjs verify "NMPRO-..."
  ```

---

## MCP 接入（AI Agent）

应用内置 MCP（Model Context Protocol）服务端，外部 AI Agent 可按模式安全查询与操作本地五层个人上下文湖：

- **传输协议**：Streamable HTTP，端点 `/api/mcp`
- **三种工具集模式**（可在设置页切换默认模式，或通过 URL 参数 `?mode=brain|readonly|full` 按客户端覆盖）：
  - **中枢精简模式（默认，`?mode=brain` · 7 工具）**：`recall_context`（五层统一召回，支持自动路由或显式指定 `layers`）、`read_item`（穿透直达任意层读原文）、`get_working_state`（一键读取 L1 待办与剪切板）、`brain_context`（查看空间与层级状态）、`save_memory`（兜底显式记住）、`capture_note`（沉淀至 L2 双链笔记）、`manage_tasks`（轻量 L1 待办操作）
  - **只读安全模式（`?mode=readonly` · 4 工具）**：仅暴露 `recall_context`、`read_item`、`get_working_state`、`brain_context`，绝不修改任何用户数据
  - **完整工作台模式（`?mode=full` · 54 工具）**：包含上述 7 个中枢工具 + 原有 10 个领域共 47 个底层 CRUD 工具

| 领域 | 工具数 | 工具列表 |
|---|---|---|
| 待办 | 7 | `list_tasks`、`get_task`、`create_task`、`create_tasks`、`update_task`、`set_task_completed`、`delete_task` |
| 双链笔记 | 9 | `list_notes`、`get_note`、`create_note`、`update_note`、`delete_note`、`list_note_folders`、`create_note_folder`、`get_note_backlinks`、`get_or_create_daily_note` |
| 本地 AI 知识库 & Wiki（Pro） | 12 | `list_knowledge_bases`、`search_knowledge`、`list_documents`、`read_document`、`ingest_text`、`ingest_url`、`ingest_file`、`tag_document`、`list_wiki_pages`、`read_wiki_page`、`search_wiki`、`get_wiki_graph` |
| 备忘录（兼容旧接口） | 5 | `list_memos`、`get_memo`、`create_memo`、`update_memo`、`delete_memo` |
| 倒计时 | 4 | `list_countdowns`、`create_countdown`、`update_countdown`、`delete_countdown` |
| 番茄钟 | 3 | `get_pomodoro_settings`、`update_pomodoro_settings`、`list_pomodoro_sessions` |
| 剪切板 | 3 | `search_clipboard`、`delete_clipboard_item`、`clear_clipboard` |
| 快捷指令 | 2 | `list_commands`、`run_command` |
| 统计 | 1 | `get_task_stats` |
| 应用设置 | 1 | `get_app_settings`（仅返回配置状态，永不暴露密钥） |

### 安全与权限隔离机制

- **`Origin` / `Host` 校验**：仅放行 `localhost` / `127.0.0.1` 来源，防止恶意网页通过 DNS 重绑定访问本机服务
- **知识库级权限隔离**：每个知识库独立配置 `private`（私密）/ `readonly`（只读）/ `readwrite`（可写）；私密库对 MCP 完全不可见，且协议不提供任何知识库删除类工具；写入文档自动标记「来自 MCP」以便追溯
- **本地文件读取保护**：`ingest_file` 上限 50MB，明确禁止读取 `.env`、密钥（`.pem`/`.key`/`.ssh`）、数据库（`database.sqlite`）等敏感文件
- **审计日志**：所有工具调用（成功 / 失败）自动写入 `mcp_audit_logs` 表，记录工具名、参数摘要与耗时
- **敏感数据保护**：应用设置中的 `API Key` 永不通过 MCP 返回；`clear_clipboard` 等破坏性操作需显式确认参数

### 连接配置

支持 Streamable HTTP 的客户端（Claude Code、Cursor 等）：

```json
{
  "mcpServers": {
    "newmind": {
      "url": "http://127.0.0.1:38749/api/mcp"
    }
  }
}
```

仅支持 stdio 的客户端（如部分版本的 Claude Desktop）可通过 `mcp-remote` 桥接：

```json
{
  "mcpServers": {
    "newmind": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:38749/api/mcp"]
    }
  }
}
```

> Web 开发模式下端口为 `3000`。设置页的「MCP 接入」面板会根据当前运行环境自动生成对应配置，可直接一键复制。

---

## 技术栈

- **前端框架**：Next.js 15、React 19、TypeScript、Tailwind CSS 4
- **编辑器与可视化**：CodeMirror 6（`@codemirror/*`）、Lucide React、Recharts、React Markdown（`remark-gfm`）、原生 Canvas 力导向图谱
- **工具库**：`lunar-typescript`（农历/节气/法定节假日）、`fflate`（整库 `.zip` 导入导出）
- **本地存储与检索引擎**：SQLite（`sqlite` + `sqlite3`）+ 内置本地知识库混合检索引擎（SQLite FTS5 + 向量检索）
- **桌面端**：Tauri 2（Rust、系统托盘、原生通知、剪切板监听、动态图标切换、内嵌服务端进程托管）
- **MCP 服务端**：`mcp-handler` + `@modelcontextprotocol/server`
- **离线授权**：Node.js 原生 `crypto` Ed25519 非对称签名验签

---

## 目录结构

```text
.
├── app/                          # Next.js App Router 页面与 API 路由
│   ├── knowledge/                # 本地 AI 知识库与自动 Wiki 工作台（Pro）
│   ├── notes/                    # Obsidian 风格双链笔记工作台（Pro）
│   ├── widgets/                  # 小组件画廊与倒计时管理页
│   ├── pomodoro/                 # 全局番茄钟页
│   ├── clipboard/                # 剪切板历史页
│   ├── stats/                    # 数据统计与复盘页
│   ├── settings/                 # 系统设置页（外观图标、大模型与知识库引擎、机器人、快捷指令、MCP、Pro 授权）
│   ├── memos/                    # 历史备忘录兼容路由
│   └── api/                      # REST API（tasks/notes/kb/license/ai/...）与 /api/mcp 端点
├── components/                   # 页面外壳、待办、双链笔记、知识库、小组件、设置等组件
├── hooks/                        # 自定义 Hooks（侧栏调宽、小组件配置、应用图标等）
├── lib/                          # 数据库、领域逻辑、节假日/小组件引擎与 Pro 授权
│   ├── db.ts                     # SQLite 初始化与增量迁移
│   ├── license.ts                # Ed25519 离线激活码验签与状态管理
│   ├── services/                 # 领域服务层（REST API 与 MCP 工具共用）
│   ├── weknora/                  # 本地知识库引擎进程托管、客户端封装与业务服务
│   └── mcp/                      # MCP 服务端组装、10 大领域工具注册与审计日志
├── public/icons/                 # 6 套 NewMind 神经星芒 SVG 图标资源
├── scripts/                      # 构建与运维脚本
│   ├── prepare-standalone.mjs    # 整理 Next.js standalone 桌面服务端资源
│   ├── build-weknora-lite.mjs    # 编译本地知识库无头引擎（产出至 .weknora-runtime/）
│   └── license-keygen.mjs        # Ed25519 离线激活码签发/批量发卡/验签 CLI
├── src-tauri/                    # Tauri 2 Rust 桌面端代码与多样式图标资源
├── .github/workflows/            # GitHub Actions macOS / Windows 构建与 R2 上传工作流
├── 启动.bat                      # Windows 便携包启动脚本（含 Node.js 20.17+ 版本检查）
├── database.sqlite               # 本地开发数据库（自动生成，已在 .gitignore 中排除）
└── weknora-data/                 # 本地开发知识库索引与文件目录（自动生成，已排除）
```

---

## 本地开发

### 环境要求

- `Node.js 20.17+` 与 `npm`
- 桌面端开发与打包额外需要：
  - `Rust stable` 工具链与对应平台的 Tauri 构建依赖
- 本地编译内置知识库引擎需要：
  - `Go 1.26+`（若本机未安装或版本过低，`npm run kb:build-engine` 会自动下载指定版本 Go 至本地缓存目录）

### 启动 Web 开发模式

```bash
npm install
npm run kb:build-engine   # 首次使用本地 AI 知识库前编译内置引擎（产物输出至 .weknora-runtime/）
npm run dev
```

默认访问 `http://localhost:3000`。

### 启动 Tauri 桌面开发模式

```bash
npm run tauri:dev
```

开发模式下 Next.js 监听 `3000` 端口，Tauri 窗口直接加载本地开发服务；本地知识库引擎按需自动拉起并监听 `127.0.0.1:38750`。

---

## 桌面打包与分发

### 本地构建

1. 构建 Next.js standalone 服务端资源：
   ```bash
   npm run build:desktop-web
   ```
2. 构建内置本地知识库引擎：
   ```bash
   npm run kb:build-engine
   ```
3. 构建 Tauri 桌面可执行文件（`tauri build --no-bundle`）：
   ```bash
   npm run tauri:build
   ```

- 桌面打包版运行时由 Tauri 拉起内置 Next.js standalone `server.js`（监听 `127.0.0.1:38749`），并按需托管内置知识库引擎（监听 `127.0.0.1:38750`）
- 构建产物位于 `src-tauri/target/release/`

### Windows 便携版说明

Windows 分发包为 `NewMind-windows-x64.zip`，包含：

- `NewMind.exe`
- `server/`（Next.js standalone 目录）
- `weknora/`（内置本地知识库引擎运行时）
- `启动.bat`

使用前需确认目标机器已安装 `Node.js 20.17+`，完整解压后双击 `启动.bat` 即可运行。

### macOS 分发说明

macOS 分发包为 `.dmg` 镜像（包含自包含的 `NewMind.app`，已将 `server/` 与 `weknora/` 内嵌于 `Contents/Resources/`）：

- **Apple Silicon（M1/M2/M3/M4）**：`NewMind-macos-arm64.dmg`
- **Intel Mac**：`NewMind-macos-x64.dmg`

使用前需确认本机已安装 `Node.js 20.17+`，拖入「应用程序」即可运行（未经过 Apple 公证，首次打开如遇系统拦截，可执行 `xattr -cr /Applications/NewMind.app`）。

### GitHub Actions 手动发布与 Cloudflare R2 同步

仓库提供两套手动触发工作流：

- Windows：`.github/workflows/build-windows.yml`（**构建 Windows 桌面客户端**）
- macOS：`.github/workflows/build-macos.yml`（**构建 macOS 桌面客户端**，支持选择 `all` / `arm64` / `x64`）

发布步骤：

1. 本地打 Tag 并推送：
   ```bash
   git tag v2.0.0
   git push origin v2.0.0
   ```
2. 在 GitHub Actions 中选择对应平台工作流 → 点击 **Run workflow** → 填入对应 Tag（如 `v2.0.0`）
3. 构建完成后自动：
   - 上传 Actions Artifact
   - 发布 `.zip` / `.dmg` 至对应 Tag 的 GitHub Release
   - 若仓库配置了 `R2_ACCOUNT_ID`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`，自动覆盖上传至 Cloudflare R2 的 `latest/` 路径供官网直链下载

---

## 数据存储

- **开发环境**：主数据库默认位于项目根目录 `database.sqlite`，知识库数据位于同级 `weknora-data/`，首次启动自动建表并执行增量迁移
- **桌面打包版**：由 Tauri 自动注入 `DATABASE_PATH`，统一保存在系统应用数据目录（`com.newmind.app`）：
  - macOS：`~/Library/Application Support/com.newmind.app/`
  - Windows：`%APPDATA%\com.newmind.app\`
  - 目录内包含 `database.sqlite`（主数据）与 `weknora-data/`（本地知识库索引、原文文件与引擎密钥）

> `database.sqlite`、`weknora-data/` 与 `.license-secrets/` 包含个人隐私数据、API 密钥与签名私钥，**严禁提交到版本库**（均已在 `.gitignore` 中排除）。

主要数据表：

- **日常效率**：`tasks`（待办与子任务）、`commands`（快捷指令）、`reports`（周期复盘）、`bots`（Webhook 机器人）、`countdowns`（倒计时）、`widget_state`（小组件配置与排序）、`pomodoro_settings` / `pomodoro_sessions`（番茄钟）、`clipboard_history`（剪切板历史）、`memos`（历史备忘录兼容）
- **双链笔记（Pro）**：`note_folders`、`notes`、`note_links`、`note_tags`
- **本地知识库（Pro）**：`kb_settings`、`kb_permissions`、`kb_document_meta`、`kb_note_sync`
- **系统与审计**：`settings`（AI 配置、桌面图标、Pro 激活码等）、`mcp_audit_logs`（MCP 工具调用审计日志）、`app_migrations`（迁移记录）

---

## AI 与知识库模型配置说明

- **对话大模型（Chat LLM）**：兼容标准 OpenAI `chat/completions` 接口（配置 `API Base`、`API Key`、`Model`），驱动 AI 提取待办、AI 笔记助手、自动 Wiki 词条提炼与知识库问答
- **知识库 Embedding / Rerank / VLM**：在「设置 → 知识库引擎」中可一键套用硅基流动、OpenAI、阿里云百炼或本机 Ollama 预设，支持自定义向量维度与连通性测试；纯检索召回调试无需配置 Chat 模型即可使用

---

## 常用命令

```bash
npm install               # 安装依赖
npm run dev               # 启动 Web 开发服务（端口 3000）
npm run build             # 构建 Next.js 生产版本
npm run build:desktop-web # 构建桌面端所需的 standalone 服务端资源
npm run kb:build-engine   # 编译本地知识库无头引擎（产出至 .weknora-runtime/）
npm run tauri:dev         # 启动 Tauri 桌面开发环境
npm run tauri:build       # 构建 Tauri 可执行文件（--no-bundle）
npm run lint              # 代码检查
```

---

## 常见问题

### 1. AI 提取待办或知识库问答失败

优先检查设置页中：

- `API Key` 是否已填写且有效
- `API Base` 是否可访问且兼容 OpenAI `chat/completions`
- `Model` 名称是否正确（截图提取待办需选用支持视觉输入的模型）

### 2. 本地开发时提示未找到内置知识库引擎

执行一次 `npm run kb:build-engine` 编译本地引擎至 `.weknora-runtime/`，或在「设置 → 知识库引擎」中切换为连接外部自部署知识库服务。

### 3. Windows 便携版无法启动

优先检查：

- 是否已安装 `Node.js 20.17+`
- zip 是否完整解压，且 `server/`、`weknora/` 目录与 `NewMind.exe`、`启动.bat` 位于同一级
- 是否通过双击 `启动.bat` 启动

### 4. 剪切板历史没有自动记录

请确认当前运行在 Tauri 桌面端（而非普通浏览器页面），已授予系统剪切板读取权限，且复制的是文本内容。

### 5. AI Agent 连不上 MCP

优先检查：

- NewMind 应用是否正在运行（MCP 服务随应用进程托管）
- 端口是否匹配：桌面版为 `38749`，Web 开发模式为 `3000`
- 配置地址是否为 `http://127.0.0.1:<端口>/api/mcp`
- 仅支持 stdio 的客户端是否已通过 `mcp-remote` 桥接
- 访问知识库类工具前，确认已激活 NewMind Pro 且目标知识库未设为「私密」

### 6. 本地开发中修改数据库结构后接口异常

请重启 `npm run dev` 并刷新页面，避免热更新保留旧的数据库连接状态。
