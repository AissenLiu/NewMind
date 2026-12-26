# NewMind

**个人消费级 Context Lake · 100% 本地一体化 AI 第二大脑（v3.0.0）**

> **先让 AI 懂你，再让 AI 干活。**  
> 阿里云提出了面向企业的 **企业级 Context Lake（上下文湖）**；而 **NewMind 是属于每个人的「个人消费级 Context Lake」**——用一个 100% 本地、零云端、无账号的桌面平台，把你工作与生活的全部上下文汇聚在一起，实现 **人管上下文，AI 用上下文**，让任何外部 AI 真正懂你、持续替你把活干好。

---

## 目录

1. [为什么是个人消费级 Context Lake？](#1-为什么是个人消费级-context-lake)
2. [个人 Context Lake 五层金字塔设计原则](#2-个人-context-lake-五层金字塔设计原则)
3. [L5 Context Lake 三合一底层架构详设](#3-l5-context-lake-三合一底层架构详设)
   - [3.1 三家架构取长避短与五大架构铁律](#31-三家架构取长避短与五大架构铁律)
   - [3.2 One Brain 总体架构与数据流图](#32-one-brain-总体架构与数据流图)
   - [3.3 事务性 Outbox 与 1.2s 冷启竞速召回时序](#33-事务性-outbox-与-12s-冷启竞速召回时序)
   - [3.4 存储真源与 WeKnora 4 大隐藏系统托管库](#34-存储真源与-weknora-4-大隐藏系统托管库)
   - [3.5 统一召回、项目软加权防串台与全层直达原文](#35-统一召回项目软加权防串台与全层直达原文)
   - [3.6 隐私脱敏、4 槽位统一模型池与常驻调度](#36-隐私脱敏4-槽位统一模型池与常驻调度)
4. [一句话零入侵 MCP 接入（7 个精炼工具）](#4-一句话零入侵-mcp-接入7-个精炼工具)
5. [完整功能概览](#5-完整功能概览)
6. [Free / Pro、14 天主动试用与整库快照备份](#6-free--pro14-天主动试用与整库快照备份)
7. [技术栈与目录结构](#7-技术栈与目录结构)
8. [本地开发、桌面端内嵌运行时打包与发布](#8-本地开发桌面端内嵌运行时打包与发布)
9. [数据存储与常见问题排查](#9-数据存储与常见问题排查)

---

## 1. 为什么是个人消费级 Context Lake？

### AI 时代的第一性原理：模型已经足够聪明，真正卡住 AI 的是你的上下文

大模型的能力正在以月为单位跃升，但今天每个重度 AI 用户都有相同的挫败感：

- 每次新开一个对话窗口，AI 依然像刚入职第一天的实习生；
- 它不知道你上周定了什么架构决策，不记得你的编码与表达偏好；
- 它看不到你今天完成了哪些待办、哪篇笔记记过某个方案、硬盘里的 PDF 规范写了什么；
- 它更不知道你昨天在 Claude Code、Cursor、Antigravity、Codex 或网页端 ChatGPT 里刚刚讨论过什么。

**当 AI 拥有了你的全部上下文之后，才能真正懂你，才能把活干好。**

### 从企业级 Context Lake 到个人消费级 Context Lake

- **企业级 Context Lake（阿里云提出）**：把企业分散在 ERP、文档库、工单与业务日志里的组织上下文统一治理，持续喂给企业 Agent。
- **个人消费级 Context Lake（NewMind 定位）**：面向个人开发者、产品经理、知识工作者与重度多 AI 用户，用**一个 100% 本地的桌面软件**替代「待办工具 + Obsidian 双链笔记 + 本地 RAG 知识库 + 多 Agent 记忆拼接」，把你**工作与生活的全部上下文**自然汇聚在自己的电脑里，通过统一 MCP 协议赋能所有外部 AI。

### 四大反过度设计主张

1. **统一个人大脑（One Brain），不切重型空间**：彻底取消繁琐的“空间 / 工作区（Space）”容器与手动目录绑定，底层是一片有机统一的个人记忆湖，靠轻量 `project` 元数据软加权防串台。
2. **模糊语义联想 + 精准结构化溯源**：既能换种说法做向量语义联想，也能按日期、AI 工具、项目精确过滤，并且**每条结果附带可点击直达链接**，一键回到原始待办、笔记、文档预览或完整 AI 对话。
3. **零入侵接入，一句提示词连所有 AI**：不修改外部客户端配置文件（不碰 `~/.claude.json` / `~/.cursor/mcp.json`），也不往项目里塞规则文档（不改 `CLAUDE.md` / `AGENTS.md`）；复制一句通用提示词发给任意支持 MCP 的 AI 即可接通。
4. **双形态隔离（`工作台 | Context`，`⌘⇧K` 瞬切）**：日常记待办、写笔记、查资料时界面极致纯净、零 AI 弹窗干扰；需要审核记忆、管理多端会话或观测用量时再切进 Context。

---

## 2. 个人 Context Lake 五层金字塔设计原则

个人上下文不该靠“刻意整理”来喂给 AI，而应该在每天的工作与生活中**自底向上自然产生、逐层沉淀提炼，最终汇聚至塔尖统一赋能所有外部 AI**：

```text
                       ▲  赋能所有外部 AI（Claude Code / Cursor / Antigravity / Codex / 任意 MCP）
                       │
                 ┌─────┴─────┐
                 │  L5 塔尖   │  One Brain 统一记忆湖 · 个人百科 · 精简 7 工具 MCP 出口
                ┌┴───────────┴┐
                │   L4 对话层  │  8 大本机 AI 工具只读会话汇聚 + 网页对话导入 + 脱敏原文回看
               ┌┴─────────────┴┐
               │   L3 资料层    │  纯粹本地外部资料知识库（PDF / Office / 网页解析与混合检索）
              ┌┴───────────────┴┐
              │    L2 思考层     │  Obsidian 风格双链笔记（[[双链]] / 图谱 / 日记，写作直入湖）
             ┌┴─────────────────┴┐
             │   L1 日常底座      │  纯净效率工作台（待办 / 日历 / 剪切板 / 番茄钟 / 小组件 · 免费）
             └───────────────────┘
                  工作 × 生活所有一手上下文 · 100% 留在本机 · 零云端依赖
```

### 五层职责与零重叠边界

| 层级 | 模块名称 | 定位与职责 | 版本归属 | 设计原则与边界约束 |
| :--- | :--- | :--- | :--- | :--- |
| **L1** | **高频日常效率工作台** | 今日待办、农历日历、子任务、AI 文本/截图提取、剪切板、番茄钟、4 款小组件、快捷指令、Webhook 提醒、统计 | **永久免费** | 承接每天最高频打开率，保持纯净零干扰；作为热态工作态直接供 AI 按日期精确查询，**0 向量化成本**。 |
| **L2** | **Obsidian 风格双链笔记** | 三栏多标签、CodeMirror 6 实时预览、`[[双向链接]]`、关系图谱、今日日记联动、`.zip` 整库迁移 | **Pro** | 个人手写认知资产，永远由人类掌握主权；改动自动防抖汇入 L5，支持 `#private` 隐私屏蔽，**绝不反向覆写手写笔记**。 |
| **L3** | **纯粹本地资料知识库** | PDF / Word / Excel / PPT / Markdown / 网页离线解析、分块微调、混合检索与带引用问答 | **Pro** | 极致瘦身、职责纯粹：**只管外部参考资料入库与检索查询**，彻底移除冗余的「笔记同步」与独立 L3 Wiki。 |
| **L4** | **多端 AI 历史会话采集** | 本机只读扫描 8 大 AI 工具会话 + 网页端 AI 对话包导入 + 脱敏完整原文预览 | **Pro** | 覆盖 Claude Code、Cursor、Antigravity、Codex、WorkBuddy、CodeBuddy、OpenCode、Cline；只读不改原文件，支持隐私目录黑名单。 |
| **L5** | **One Brain 统一记忆湖** | 7 类原子记忆治理、键盘流审核、30 天半衰期衰减、可撤销 Dreaming、统一「个人百科」、跨源召回与 MCP 出口 | **Pro** | 个人消费级 Context Lake 核心底座：不建重型 Space、不做易过时的独立 Skill 模块，聚焦永不过时的个人上下文、决策与偏好沉淀。 |

---

## 3. L5 Context Lake 三合一底层架构详设

### 3.1 三家架构取长避短与五大架构铁律

NewMind v3.0 融合了 **阿里云 Context Lake**、**WeKnora Lite** 与 **Magpie Memory** 三家架构之所长，并坚决裁掉不适合个人本地软件的过度设计：

| 维度 | 阿里云 Context Lake | WeKnora Lite | Magpie Memory | **NewMind L5 融合落地策略** |
| :--- | :--- | :--- | :--- | :--- |
| **取其所长** | 1. **湖库热冷分离**（Lakebase 管热态治理 + OpenLake 管全模态检索）；<br>2. **L1~L4 全域上下文统一入湖**；<br>3. 带溯源 Citation 的上下文交付与持续进化。 | 1. 单机零 Docker 内嵌 **FTS5 + 向量 + Rerank** 混合检索；<br>2. 多格式文档离线解析；<br>3. **Auto-Wiki** 个人百科自动编织与版本回滚。 | 1. 7 类原子记忆与 `why` 归因；<br>2. 键盘流人审收件箱、`[FIXED]` 人类主权保护与 `brain_dismissed` 防重复黑名单；<br>3. 30 天半衰期衰减、极性护栏、可撤销 Dreaming 与精简 7 工具 MCP。 | **Magpie 治理大脑 + 阿里云热冷湖库观 + WeKnora 统一语义与百科底座**，共同服务一片统一的 **One Brain**。 |
| **避其所短** | 抛弃重云端多租户集群与独立 `Skill` 脚本体系（模型迭代会淘汰固定流程脚本，只沉淀永不过时的个人上下文）。 | 禁止 WeKnora 充当唯一真源（只作可随时删库重建的派生索引）；禁止逐条触发 Wiki 烧钱；消除休眠冷启阻塞。 | 补齐跨源语义向量检索、Rerank、多格式文档解析与统一百科合成；去除侵入式外部配置文件写入。 | **双引擎协同、零空间负担、三档无感降级、零外部文件入侵**。 |

#### 五大架构铁律

1. **One Brain 零容器铁律**：全系统只有一片统一的个人记忆湖（彻底删除 `brain_spaces`）。每条记忆仅带轻量可选字段 `project_key` / `project_name` / `project_root`（空字符串代表通用个人记忆）与 `tags_json`。
2. **唯一真源铁律（SSOT）**：`database.sqlite`（强制开启 `WAL` + `busy_timeout = 5000`）是 L1/L2/L4 元数据与 L5 记忆治理态的绝对唯一真源；WeKnora 中的 4 个系统托管库均为**可随时一键清空重建的派生索引**。
3. **三档无感降级铁律**：
   - **Tier 2（全栈语义态）**：WeKnora 在线 + 已配置向量模型（+ 可选重排模型）→ 向量混合检索 + Rerank + SQLite FTS5 精确补充；
   - **Tier 1（轻量混合态）**：仅本机 Ollama 或仅配置对话模型 → 自动适配可用能力；
   - **Tier 0（零 Key 离线态）**：零 API Key 或语义引擎离线/休眠超时 → 100% 走 `database.sqlite` 原生双语 **FTS5**（`< 15ms` 毫秒级全量检索）+ 结构化精确查询，绝不阻塞 MCP 与主流程。
4. **人类主权与本地三层隐私红线**：手写 L2 笔记与 `[FIXED]` 记忆永不被后台篡改；外发远端模型前强制经由 `lib/brain/privacy.ts` 完成 **L0 硬密钥拦截 → L1 PII 脱敏 → L2 `#private` 与隐私目录黑名单**。
5. **预算可控与数据永不锁死**：Outbox 防抖合并 + SHA-256 幂等 + 72 小时软删免重算 + 后台每日用量软上限；多机迁移统一走 SQLite `VACUUM INTO` 一致性快照包（严禁将活 WAL 放入网盘）；14 天试用过期自动休眠后台，前端永久保留完整只读与全量导出。

---

### 3.2 One Brain 总体架构与数据流图

```mermaid
flowchart TB
    subgraph SOURCES["L1~L4 四源输入层（职责纯粹、零重叠）"]
        L1["L1 日常效率工作台（免费）\ntasks + clipboard_history"]
        L2["L2 双链笔记（Pro）\nnotes + note_links + note_tags"]
        L3["L3 纯粹外部资料知识库（Pro）\nPDF / Office / Markdown / URL 入库与检索"]
        L4["L4 多端 AI 会话（Pro）\n8 大本地工具只读扫描 + 网页对话导入"]
    end

    subgraph PIPELINE["本地脱敏与增量管道（Node 常驻 BrainDaemon）"]
        PRIV["PrivacyRedactor 本地三层脱敏\nL0 硬密钥拦截 / L1 PII / L2 隐私黑名单"]
        INGEST["四源增量入湖与蒸馏引擎\nSHA-256 幂等 / 游标续传 / 预算护栏"]
        MODEL["ModelRegistry 统一 4 槽位模型池\n对话 / 向量 / 重排 / 视觉 + 自动拉取列表 + 单向同步"]
    end

    subgraph L5_CORE["L5 Context Lake 热冷双引擎底座（One Brain）"]
        subgraph LAKEBASE["热态治理真源 — Lakebase 思想 (database.sqlite WAL)"]
            SSOT["唯一真源表\nbrain_memories (含轻量 project/tags)\nbrain_dismissed / brain_dream_logs"]
            FTS["原生双语 FTS5 降级与精确索引\nfts_brain_memories / fts_notes\nfts_tasks / fts_sessions"]
            OUTBOX["一致性与观测层\nbrain_sync_queue (Outbox)\nbrain_index_bindings / brain_token_ledger"]
        end

        subgraph OPENLAKE["语义检索与百科底座 — OpenLake 思想 (WeKnora Lite)"]
            SYS_MEM["隐藏库: sys:l5_memories\n全量活跃原子记忆"]
            SYS_NOTE["隐藏库: sys:l5_notes\nL2 双链笔记分块向量"]
            SYS_SESS["隐藏库: sys:l5_sessions\nL4 会话阶段摘要卡"]
            SYS_WIKI["隐藏库: sys:l5_wiki\n统一「个人百科」Auto-Wiki 网络"]
            USER_KB["用户自建 L3 外部资料库\n多格式解析 + 向量 + FTS5 + Rerank"]
        end
    end

    subgraph CONSUME["统一召回、溯源直达与自进化"]
        RECALL["L5 统一召回与精排引擎\n模糊语义 + 日期/AI工具精确过滤 + 项目软加权 + open_url"]
        MCP["精简 MCP (/api/mcp · 固定端口 38749)\n一句通用提示词接入 · 7 核心工具 / 4 只读工具"]
        EVOLVE["后台自进化\n可撤销 Dreaming (72h 零重算) / 个人百科按需编译"]
    end

    L1 -->|"精确日期直查 + 重点提炼"| INGEST
    L2 -->|"15s 防抖入 Outbox + 蒸馏"| PRIV
    L3 -->|"解析入用户资料库"| USER_KB
    L3 -->|"文档元数据与摘要入湖"| PRIV
    L4 -->|"增量游标切片"| PRIV

    PRIV --> INGEST
    MODEL -.->|"按槽位分发模型与凭据"| INGEST & OPENLAKE
    INGEST -->|"同事务写真源 + FTS5 + Outbox"| SSOT
    SSOT --- FTS
    SSOT --- OUTBOX

    OUTBOX -->|"SyncWorker 微批幂等同步"| SYS_MEM & SYS_NOTE & SYS_SESS
    EVOLVE -->|"按全局/项目分篇增量编译"| SYS_WIKI

    L1 -->|"亚毫秒日期/状态直查"| RECALL
    FTS -->|"精确补分 / Tier 0 毫秒降级"| RECALL
    SYS_MEM & SYS_NOTE & SYS_SESS & SYS_WIKI & USER_KB -->|"Hybrid Search + Rerank"| RECALL
    SSOT -->|"回表水合 + 项目软加权 + 黑名单过滤"| RECALL

    RECALL --> MCP
    RECALL -->|"异步 30 天半衰期强化"| SSOT
    SSOT --> EVOLVE
```

---

### 3.3 事务性 Outbox 与 1.2s 冷启竞速召回时序

```mermaid
sequenceDiagram
    autonumber
    participant Client as 外部 AI / UI
    participant API as NewMind Server (127.0.0.1:38749)
    participant Priv as PrivacyRedactor
    participant DB as database.sqlite (SSOT + FTS5 + Outbox)
    participant Worker as SyncWorker (BrainDaemon)
    participant WK as WeKnora Lite (127.0.0.1:38750)

    rect rgb(240, 248, 255)
        note over Client,WK: 链路 A：事务性写入与 Outbox 幂等同步（Read-Your-Writes）
        Client->>API: 新增/编辑记忆或笔记 / 键盘流批准 Candidate
        API->>Priv: L0 硬密钥拦截 + 隐私分级判定
        API->>DB: BEGIN TX: 写业务真源 + 实时更新 FTS5 + UPSERT brain_sync_queue
        DB-->>API: COMMIT 成功（毫秒级响应，即刻可被 FTS5 搜到）
        API-->>Client: 立即返回成功
        Worker->>DB: 轮询到期任务 (debounce_until <= now)
        Worker->>Priv: 外发前二次脱敏 (local_only 跳过远端向量)
        Worker->>WK: 幂等同步至对应隐藏系统托管库
        WK-->>Worker: 返回 knowledge_id
        Worker->>DB: 更新 brain_index_bindings + 记账 brain_token_ledger
    end

    rect rgb(245, 252, 245)
        note over Client,WK: 链路 B：模糊 + 精准双路召回、1.2s 冷启竞速与 open_url 溯源
        Client->>API: MCP recall_context(query?, date_from?, date_to?, agent_type?, project?, layers?)
        par 并发召回
            API->>DB: L1 tasks 精确日期/状态直查 + 目标层 SQLite FTS5 BM25
        and 语义召回（含 1.2s 冷启竞速与 KB 标题兜底）
            API->>WK: 并发混合检索（隐藏系统库 + 非私密用户 L3 资料库）
            alt WeKnora 热态返回 (Tier 2)
                WK-->>API: 返回 Vector + FTS5 + Rerank 候选片段
            else 休眠冷启超时 (>1200ms) / 离线 / 未配向量 (Tier 0)
                WK-->>API: 异步后台预热，本次无缝回退 FTS5 + L3 文档列表标题兜底
            end
        end
        API->>DB: 批量回表水合真源治理字段 (status / is_pinned / project / strength)
        API->>API: 过滤非 active -> 施加项目软加权 -> 注入可点击 open_url 溯源链接
        API-->>Client: 返回精排结果 + engine_tier + 原始出处直达链接
        API--)DB: 异步 touchMemoriesOnRecall() 强化半衰期
    end
```

---

### 3.4 存储真源与 WeKnora 4 大隐藏系统托管库

#### 双库职责边界

| 数据层 | `database.sqlite`（唯一真源 · Lakebase） | WeKnora `weknora.db`（派生检索与百科 · OpenLake） | 仲裁与容灾规则 |
| :--- | :--- | :--- | :--- |
| **L1 待办与剪切板** | **唯一存储 + `fts_tasks`**（支持中文日期归一化精确匹配） | **绝不入库**（0 Embedding 成本） | SQLite 唯一权威 |
| **L2 双链笔记** | **唯一原文真源**（含双链、标签、`fts_notes`） | `sys:l5_notes` 派生分块向量副本 | 永远以 SQLite 为准，15s 防抖单向同步 |
| **L3 外部资料知识库** | `kb_document_meta`（元数据与摘要记录） | **原始文件（`files/`）+ 多格式解析 + 用户自建 KB 向量/FTS5** | 原始文件归 WeKnora；L3 彻底移除笔记同步与独立 Wiki |
| **L4 多端 AI 会话** | `agent_sessions`（游标、来源项目、`summary_text`、`fts_sessions`） | `sys:l5_sessions` 仅存蒸馏产出的**会话阶段摘要卡** | 原始 JSONL 留本机各工具目录，绝不全量向量化原始日志 |
| **L5 原子记忆** | **绝对真源**：`brain_memories`（`project`、`tags`、`status`、`is_pinned`、`strength`、`fts_brain_memories`） | `sys:l5_memories` 仅存 `status='active'` 且非 `local_only` 的投影 | **召回必经 SQLite 回表水合**，非 active 当场丢弃 |
| **L5 个人百科** | 快照 Hash 与编译日志 | `sys:l5_wiki` 存储全脑统一百科词条、关系图谱与修订历史 | 仅用户手动点击「采纳为笔记」时单向复制进 `notes` |

#### 4 个 UI 隐藏的系统托管库

因为采用 **One Brain** 模型，语义底座内部固定维护 **4 个 `is_hidden_in_ui = 1` 的系统托管库**，彻底与用户的 L3 外部资料库界面隔离：

- `system_memories`（`__nm_sys_l5_memories__`）：全量活跃原子记忆（单记忆 = 单 Chunk）。
- `system_notes`（`__nm_sys_l5_notes__`）：L2 双链笔记分块向量（自动排除 `#private` 笔记）。
- `system_sessions`（`__nm_sys_l5_sessions__`）：L4 多端会话高密度阶段摘要卡。
- `system_wiki`（`__nm_sys_l5_wiki__`）：全脑统一「个人百科」，按「通用自我 + 各活跃项目」分篇增量快照喂料，避免全量重编译烧 Token。

#### Transactional Outbox 与 72 小时软删宽限期

- 审核通过、编辑正文等写操作在同一 SQLite 事务内同步更新业务表 + FTS5 + `brain_sync_queue`，通过内容 `sha256` 幂等去重；
- 仅修改 `project`、置顶或强化计数时，直接在 SQLite 回表实时生效，**0 次触发向量重算**；
- 归档或 Dreaming 合并淘汰采用 **72 小时软删宽限期**（SQLite 回表即时硬拦截，向量暂留 72 小时），因此 Dreaming 一键撤销在 72 小时内实现 **0 Embedding 重算、零损复原**。

---

### 3.5 统一召回、项目软加权防串台与全层直达原文

核心实现位于 [lib/brain/recall.ts](lib/brain/recall.ts)：

1. **双模检索（模糊语义 + 精准过滤）**：
   - 支持纯语义自然语言查询，也支持省略 `query`、仅按 `date_from` / `date_to`（自动归一化中文日期格式 `"2026 年 12 月 18 日"` → `"2026-12-18"`）与 `agent_type`（如 `claude_code` / `cursor`）精确筛选。
   - 当未配置向量模型或语义召回为 0 命中时，L3 资料库自动触发 WeKnora 文档列表标题兜底检索，确保外部 PDF / Office 文档依然可被精准找到。
2. **融合精排与项目软加权防串台**：
   - 相关性互补分：$S_{\text{rel}} = 0.72 \cdot S_{\text{wk}} + 0.28 \cdot S_{\text{fts}}$（Tier 0 离线态平滑回退至双语 FTS5 BM25）。
   - Magpie 治理乘子：$W_{\text{gov}} = W_{\text{pin}} \times W_{\text{proj}} \times W_{\text{strength}} \times W_{\text{fixed}}$，其中项目软加权 $W_{\text{proj}}$ 在外部 AI 传入当前 `project` / `cwd` 时：
     - 精确命中当前项目：`×1.28`
     - 通用个人记忆（`project_key === ''`）：`×1.08`
     - 其他不相关项目：`×0.65`（既防张冠李戴，又允许高相关跨项目排错灵感浮现）
   - 终排融合：$S_{\text{final}} = 0.70 \cdot \min(1.30,\; S_{\text{rel}} \cdot W_{\text{gov}}) + 0.22 \cdot A_{\text{auth}} + 0.08 \cdot R_{\text{recency}}$。
3. **全层 `open_url` 一键溯源直达原文**：
   - 通过 `AsyncLocalStorage`（[lib/mcp/client-context.ts](lib/mcp/client-context.ts)）自动感知当前运行源地址，为 `recall_context` 与 `read_item` 返回的每一条命中自动拼装可点击直达链接：
     - 待办 → `/?date=YYYY-MM-DD`
     - 双链笔记 → `/notes?noteId=<id>`（自动定位并打开该笔记）
     - 本地资料知识库 → `/knowledge?kbId=<kbId>&docId=<docId>`（自动切库并弹出文档预览）
     - 多端 AI 历史会话 → `/context/sources?source=sessions&sessionId=<id>`（直接展开脱敏后的完整多轮原文，支持 `read_item` 1-based 分页读取）
     - 记忆与个人百科 → `/context/memory?memoryId=<id>` / `/context/memory?view=wiki&slug=<slug>`（且 `brain` 记忆携带 `provenance.open_url` 溯源回原始笔记/会话/文档）。

---

### 3.6 隐私脱敏、4 槽位统一模型池与常驻调度

- **本地三层隐私脱敏网关（[lib/brain/privacy.ts](lib/brain/privacy.ts)）**：
  - **L0 硬密钥强制拦截（不可关闭）**：自动拦截 OpenAI / Anthropic / GitHub / AWS API Key、PEM 私钥块、JWT、Bearer Token、含密码数据库连接串与高熵密钥，替换为 `[REDACTED:SECRET_KEY]`。
  - **L1 个人 PII 可配脱敏**：手机号、身份证号、银行卡号及自定义敏感词表。
  - **L2 来源级隐私黑名单**：含 `#private` / `#机密` / `#no-ai` 标签的笔记永不上云；命中隐私目录黑名单的项目会话直接跳过扫描。
- **统一 4 槽位模型池（[lib/models/registry.ts](lib/models/registry.ts)）**：
  - 支持硅基流动、DeepSeek、阿里云百炼、OpenAI 兼容中转与本机 Ollama 自动探测；填写 API 后点击即可**自动拉取该供应商的完整模型列表供搜索勾选**。
  - UI 极简收敛为 4 个清晰槽位并按类型严格过滤（禁止把对话模型误选到向量/重排槽位）：**对话模型 / 向量模型 / 重排模型 / 视觉模型**。
  - 模型变更保存时自动单向同步凭据至本地语义引擎，彻底杜绝多套 Key 不同步导致的 401。
- **Node 服务端常驻调度与用量保护（[instrumentation.ts](instrumentation.ts)、[lib/brain/scheduler.ts](lib/brain/scheduler.ts)）**：
  - 由 Next.js 15 `instrumentation.ts` 拉起单例 `BrainDaemon`，窗口藏入系统托盘时后台依然稳定执行 Outbox 同步、四源增量入湖与周期整理；14 天试用过期自动休眠停跑。
  - 所有后台 LLM 与 Embedding 消耗实时记账至 `brain_token_ledger`，在「Context → 观测 → 后台任务与用量」可直观查看近 7 天用量并配置每日用量上限保护。

---

## 4. 一句话零入侵 MCP 接入（7 个精炼工具）

NewMind 内置符合 Model Context Protocol 标准的 Streamable HTTP 服务端（桌面打包版固定监听 `http://127.0.0.1:38749/api/mcp`，Web 开发模式为 `http://127.0.0.1:3000/api/mcp`）。

### 极简接入原则：不改配置文件，不污染规则文档

打开应用内 **「Context → 接入外部 AI」**，点击 **「复制提示词发给 AI」**，直接粘贴到 Claude Code、Cursor、Antigravity、Codex 或任意支持 MCP 的客户端对话框即可完成连接：

```text
请为我接入本地的 NewMind MCP 服务（地址：http://127.0.0.1:38749/api/mcp）。接入后，当你需要回忆我的偏好、历史决策、项目背景、待办、笔记、资料库或过往 AI 对话时，先调用 recall_context 检索；需要看全文时再调用 read_item，并尽量把每条结果附带的打开链接发给我。
```

> 也支持直接复制地址手动添加，或通过 `npx -y mcp-remote http://127.0.0.1:38749/api/mcp` 桥接仅支持 stdio 的旧客户端；同时页面内置全局 **「仅允许读取」** 一键开关。

### 7 个精炼标准 MCP 工具（[lib/mcp/tools/brain.ts](lib/mcp/tools/brain.ts)）

| 工具名 | 权限 | 用途说明 |
| :--- | :--- | :--- |
| `recall_context` | 只读 | 五层统一召回：支持模糊语义 + 按 `date_from` / `date_to` / `agent_type` / `project` 精确过滤，返回结果自带 `open_url` 直达原文链接 |
| `read_item` | 只读 | 按需钻取原文：读取完整笔记、知识库文档分块、个人百科词条或脱敏后的完整 AI 历史会话（支持 1-based 分页） |
| `get_working_state` | 只读 | 获取今日待办、近期未完成事项、剪切板热态与当前项目置顶红线规则 |
| `brain_context` | 只读 | 查看个人大脑概览、引擎档位、活跃项目摘要与待确认记忆数量 |
| `save_memory` | 写入 | 将对话中确认的新决策、偏好或规则沉淀为长期记忆（受「仅允许读取」总开关与 L0 硬脱敏约束） |
| `capture_note` | 写入 | 将复盘或调研沉淀为双链笔记或追加到今日日记 |
| `manage_tasks` | 写入 | 创建、更新或勾选完成今日待办与子任务 |

### 4 大高频实战场景

1. **按日期精准查待办**：「我 12 月 18 号完成了哪些事？还有哪些未完成？」→ 精确命中当日待办并附直达当日列表链接。
2. **找笔记并直达原文**：「我哪篇笔记里记过离线激活和 14 天试用方案？原文是什么？」→ 召回记忆线索、读取 Markdown 全文并给出直达编辑器链接。
3. **搜知识库关联文档并打开预览**：「知识库里哪些 PDF 或技术文档跟当前方案有关？」→ 混合检索（无向量模型时自动标题兜底）返回具体文档名并附带一键打开预览链接。
4. **跨 8 大 AI 查历史对话全文**：「我什么时候和 Claude Code 聊过脱敏规则？具体聊了什么？」→ 按工具与关键词定位会话，按需分页读取脱敏后的完整多轮记录并可跳转回看。

### 安全与审计保障

- **Origin / Host 严格校验**：仅放行 `localhost` / `127.0.0.1`，阻断恶意网页通过 DNS 重绑定访问本机接口。
- **永不开放远程删除**：协议层不提供任何知识库、笔记或数据的远程删除工具；每个 L3 资料库独立配置 `private` / `readonly` / `readwrite`。
- **完整调用审计**：每次工具调用（名称、参数摘要、耗时、命中层与状态）均写入本地 `mcp_audit_logs`，可在「Context → 观测」可视化审查。

---

## 5. 完整功能概览

### 工作台形态（默认入口，纯净零干扰）

1. **今日待办与 AI 提取（免费）**：按日期分组、置顶、行内子任务拆解与拖拽、往期未完成一键顺延、多维筛选；支持粘贴聊天记录或上传最多 4 张截图由 AI 自动拆解待办。
2. **桌面小组件与倒计时（免费）**：4 款可固定至右侧栏并自由拖拽排序的小组件（今日已赚 / 法定节假日倒计时 / 每日喝水打卡 / 时间进度），集成农历与二十四节气日历。
3. **效率套件（免费）**：全局跨页常驻番茄钟、`/快捷指令` 流程模板、桌面剪切板历史自动记录、全局提醒中心（系统原生通知 + 企微 / 飞书 / 钉钉 Webhook 机器人）、多维统计看板与 6 套圆角桌面图标切换。
4. **Obsidian 风格双链笔记（Pro）**：全幅三栏多标签工作台、CodeMirror 6 实时预览、交互复选框、粘贴截图自动存本地、`[[双向链接]]` 自动补全与改名同步、反向链接、关系图谱、今日日记与当日待办双向联动、AI 笔记助手、标准 `.zip` 整库迁移（兼容 Obsidian）。
5. **纯粹本地资料知识库（Pro）**：PDF / Word / Excel / PPT / Markdown / TXT / 网页 URL 离线解析、分块查看微调、混合检索与带引用问答、每库独立 MCP 权限控制。

### Context 形态（5 页极简中台，`⌘⇧K` 瞬切）

1. **概览（`/context`）**：数据流向可视化大屏 + 首次使用 3 步引导卡。
2. **记忆（`/context/memory`）**：`列表 | 知识图谱 | 个人百科` 三视图，支持按全部 / 通用 / 活跃项目 / 标签轻量筛选，待确认收件箱支持键盘流高速分诊（`↑/↓`、`Enter`、`E`、`P`、`X`）。
3. **来源（`/context/sources`）**：待办 / 笔记 / 资料库 / 8 大 AI 会话四源采集状态、脱敏对话原文浏览器、网页 AI 对话包导入与隐私目录黑名单。
4. **接入（`/context/connect`）**：一句通用提示词一键复制、`仅允许读取` 安全总开关、以及跨源检索效果实时演练场（命中卡片直接可点击跳转原文）。
5. **观测（`/context/observe`）**：MCP 工具调用遥测日志、近 7 天模型用量透明账本与后台每日用量上限保护。

> 任意页面按下 `⌘K`（Windows `Ctrl+K`）可随时呼出全脑秒搜命令面板，直达五层任意内容或执行快捷操作。

---

## 6. Free / Pro、14 天主动试用与整库快照备份

- **全平台单一完整安装包**：应用标识 `com.newmind.app`，安装后永久免费使用 L1 日常效率工作台全部功能。
- **主动触发式 14 天全功能免费试用**：首次点进 Pro 模块展示极简欢迎卡，仅在用户主动点击「免费开启 14 天全功能试用」后开始计时（免注册、免绑卡）；到期后后台自动停跑，**全部已有数据永久可读、支持一键导出整库快照与全部 Markdown 笔记，绝不绑架用户数据**。
- **离线 Ed25519 买断激活**：输入 `NMPRO-` 开头的离线激活码 3 秒原地无损解锁，全程无需联网或登录账号，支持本机一键解绑换机。
- **整库一致性快照备份（[lib/backup.ts](lib/backup.ts)）**：
  - 在「设置 → 数据备份」使用 SQLite `VACUUM INTO` 生成完整一致性快照包（`.newmind-backup.zip`，含数据库、笔记图片附件与资料库源文件，自动排除派生索引与本地临时密钥），支持新电脑一键导入无损还原。
  - **重要安全规范**：严禁将运行中的活 SQLite WAL 数据库目录直接放入 iCloud / 坚果云 / OneDrive 同步；如需网盘备份，请将导出的静态 `.newmind-backup.zip` 快照归档至网盘文件夹。

### 开发者离线激活码签发 CLI（`scripts/license-keygen.mjs`）

```bash
# 1. 初始化 Ed25519 密钥对（私钥存于 .license-secrets/private.pem，已在 .gitignore 中排除，严禁提交）
node scripts/license-keygen.mjs init

# 2. 签发单枚 Pro 激活码
node scripts/license-keygen.mjs issue --holder "alice@example.com" --order "ORD2026122201"

# 3. 批量签发卡网专用卡密（每行 1 枚，输出至 .license-secrets/）
node scripts/license-keygen.mjs batch --count 200 --prefix WZYP --holder "NewMind Pro 授权用户"

# 4. 本地校验激活码
node scripts/license-keygen.mjs verify "NMPRO-..."
```

---

## 7. 技术栈与目录结构

### 技术栈

- **前端框架**：Next.js 15（App Router + Standalone）、React 19、TypeScript、Tailwind CSS 4
- **编辑器与可视化**：CodeMirror 6（`@codemirror/*`）、Lucide React、Recharts、React Markdown（`remark-gfm`）、原生 Canvas 关系图谱
- **工具库**：`lunar-typescript`（农历/节气/中国法定节假日）、`fflate`（`.zip` 整库导出与快照打包）
- **热冷存储与检索引擎**：SQLite（`sqlite` + `sqlite3` WAL + 原生双语 FTS5）+ 内置 WeKnora Lite 本地语义混合检索与百科引擎
- **桌面端壳与运行时**：Tauri 2（Rust、单实例锁、系统托盘常驻、原生通知、剪切板监听、动态图标切换、内嵌同 ABI 便携 Node.js 运行时与子进程级联退出）
- **MCP 与离线授权**：`mcp-handler` + `@modelcontextprotocol/server`；Node.js 原生 `crypto` Ed25519 验签

### 目录结构

```text
.
├── instrumentation.ts             # Next.js 15 服务端启动钩子，拉起常驻 BrainDaemon
├── app/                           # App Router 页面与 API 路由
│   ├── page.tsx                   # L1 今日待办与右侧日历/小组件工作台
│   ├── notes/                     # L2 Obsidian 风格双链笔记工作台（Pro）
│   ├── knowledge/                 # L3 纯粹外部资料知识库（Pro）
│   ├── context/                   # L5 Context 5 页中台（overview / memory / sources / connect / observe）
│   ├── widgets/                   # 桌面小组件与倒计时
│   ├── pomodoro/                  # 全局番茄钟
│   ├── clipboard/                 # 桌面剪切板历史
│   ├── stats/                     # 数据统计与周期复盘
│   ├── settings/                  # 独立分页式设置中心（AI 模型 / 授权与试用 / 外观 / 数据备份 / 机器人与指令）
│   └── api/                       # REST API（tasks/notes/kb/brain/models/backup/license/...）与 /api/mcp
├── components/                    # UI 组件（context / notes / knowledge / settings / 公共壳与命令面板）
├── hooks/                         # 自定义 Hooks（侧栏调宽、小组件、图标主题等）
├── lib/
│   ├── db.ts                      # SQLite WAL 初始化、Clean Schema 与双语 FTS5 虚表
│   ├── license.ts                 # 14 天主动试用三态管理与 Ed25519 离线验签
│   ├── backup.ts                  # 基于 VACUUM INTO 的一致性整库快照导出与恢复
│   ├── llm.ts                     # 统一大模型调用与 Token 账本记账
│   ├── models/registry.ts         # 统一 4 槽位模型池、自动拉取供应商模型列表与 WeKnora 单向同步
│   ├── brain/                     # L5 Context Lake 核心引擎
│   │   ├── recall.ts              # 模糊 + 精准双路召回、项目软加权精排、1.2s 冷启竞速与 open_url 溯源
│   │   ├── memory-service.ts      # 7 类原子记忆 CRUD、审核分诊与防重复黑名单
│   │   ├── fts.ts                 # 原生双语 FTS5 索引维护与毫秒级 BM25 检索
│   │   ├── lake-sync.ts           # Transactional Outbox、4 大隐藏系统库同步与 72h 软删 GC
│   │   ├── ingest.ts              # 四源增量入湖编排
│   │   ├── distiller.ts           # 会话/笔记/资料原子记忆与阶段摘要蒸馏
│   │   ├── dreamer.ts             # 周期整理合并与 72h 零重算一键撤销
│   │   ├── wiki-bridge.ts         # 全脑统一「个人百科」分篇增量编译与单向采纳
│   │   ├── privacy.ts             # 本地 L0/L1/L2 三层隐私脱敏与黑名单网关
│   │   ├── scheduler.ts           # Node 常驻 BrainDaemon 后台调度器
│   │   ├── ledger.ts              # 近 7 天用量账本与每日后台预算上限护栏
│   │   ├── graph.ts               # 全脑关系图谱构建
│   │   └── sessions/              # 8 大本地 AI 工具只读扫描适配器与网页对话包导入
│   ├── weknora/                   # WeKnora Lite 进程托管、HTTP 客户端与 L3 资料服务
│   ├── mcp/                       # MCP 服务端、AsyncLocalStorage 上下文、7 精炼工具与审计日志
│   └── services/                  # L1/L2 领域服务层
├── scripts/
│   ├── prepare-standalone.mjs     # 整理 Next.js standalone 桌面服务端资源
│   ├── build-weknora-lite.mjs     # 编译本地语义检索引擎（产出至 .weknora-runtime/）
│   └── license-keygen.mjs         # Ed25519 激活码签发/批量发卡/验签 CLI
├── src-tauri/                     # Tauri 2 Rust 桌面壳、单实例锁、托盘保活与多套图标
└── .github/workflows/             # macOS / Windows 自动化构建（内嵌便携 Node.js）与 R2 分发工作流
```

---

## 8. 本地开发、桌面端内嵌运行时打包与发布

### 本地开发环境要求

- `Node.js 20.19+` 与 `npm`
- 桌面端开发与打包额外需要：`Rust stable` 工具链与对应平台 Tauri 构建依赖
- 本地编译内置语义引擎需要：`Go 1.26+`（未安装时 `npm run kb:build-engine` 会自动下载至本地缓存）

### 常用命令

```bash
npm install               # 安装依赖
npm run kb:build-engine   # 首次使用语义引擎前编译产物至 .weknora-runtime/
npm run dev               # 启动 Web 开发服务（默认端口 3000）
npm run tauri:dev         # 启动 Tauri 桌面开发环境
npm run build             # 构建 Next.js 生产版本
npm run build:desktop-web # 构建桌面端 standalone 服务端资源
npm run tauri:build       # 构建 Tauri 桌面可执行文件（--no-bundle）
npm run lint              # 代码检查
```

### 桌面端内嵌便携 Node.js 与零依赖分发

v3.0 起，GitHub Actions 构建工作流（`.github/workflows/build-macos.yml` 与 `.github/workflows/build-windows.yml`）已将与构建环境**严格同版本同 ABI 的便携 Node.js（`20.19.0`）**打包进安装包，并在 CI 末尾自动执行「用内嵌 Node 启动 `server.js` 并验证 `sqlite3` ABI 与 `/api/license`」冒烟测试——**最终用户无需预装 Node.js 或 Docker，下载双击即可运行**：

- **macOS 分发包**：`NewMind-macos-arm64.dmg`（Apple Silicon M1–M4）与 `NewMind-macos-x64.dmg`（Intel），以及供应用内自动更新使用的 `NewMind-macos-{arm64,x64}.app.tar.gz` + `.sig`，自包含 `runtime/node`、`server/` 与 `weknora/`。首次打开如遇 Gatekeeper 提示，终端执行 `xattr -cr /Applications/NewMind.app` 即可放行。
- **Windows 分发包**：推荐使用支持应用内自动更新的 NSIS 安装包 `NewMind-windows-x64-setup.exe`（自包含 `runtime/node.exe`、`server/` 与 `weknora/`），同时保留便携免安装版 `NewMind-windows-x64.zip`。

### 发布、Tauri Updater 自动更新与 Cloudflare R2 同步

1. **一次性配置更新签名私钥（首次启用自动更新）**：
   - 将本地生成的私钥文件 `.license-secrets/updater.key`（已在 `.gitignore` 排除，严禁提交）全文粘贴至 GitHub 仓库 Secrets 的 `TAURI_SIGNING_PRIVATE_KEY`；若设置了私钥密码，再配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（公钥已内置于 `src-tauri/tauri.conf.json`）。
   - 更新源已默认指向 Cloudflare R2 公网域名 `https://dl.aixiaopu.top/latest/latest.json`（如需更换域名，同步更新 `src-tauri/tauri.conf.json` 与可选 Secret `R2_PUBLIC_BASE_URL`）。
2. **发布新版本**：
   - 同步递增 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 与 `lib/updater.ts` 的版本号后打 Tag 并推送：
   ```bash
   git tag v3.1.0
   git push origin v3.1.0
   ```
3. 在 GitHub Actions 触发 macOS / Windows 构建工作流并填入 Tag；工作流会自动签名更新包、直接覆盖上传至 R2 `latest/`（不累积历史版本占用免费额度），并通过 `scripts/update-latest-manifest.mjs` 从 R2 拉取并合并跨平台 `latest/latest.json`（下载 URL 自动附加 `?v=<tag>` 穿透 Cloudflare CDN 缓存避免签名错配）。桌面端启动后每 6 小时自动静默检查更新，也可在「设置 → 软件更新」或系统托盘「检查更新...」手动触发一键升级。

---

## 9. 数据存储与常见问题排查

### 本机数据目录

- **开发环境**：项目根目录 `database.sqlite` + `weknora-data/`（已在 `.gitignore` 排除，严禁提交）
- **macOS 桌面端**：`~/Library/Application Support/com.newmind.app/`
- **Windows 桌面端**：`%APPDATA%\com.newmind.app\`

主要数据表：

- **L1 日常效率**：`tasks`、`commands`、`reports`、`bots`、`countdowns`、`widget_state`、`pomodoro_settings`、`pomodoro_sessions`、`clipboard_history`
- **L2 双链笔记**：`note_folders`、`notes`、`note_links`、`note_tags`
- **L3 本地资料库**：`kb_settings`、`kb_permissions`、`kb_document_meta`
- **L4/L5 Context Lake**：`agent_sessions`、`brain_memories`、`brain_dismissed`、`brain_dream_logs`、`brain_index_bindings`、`brain_sync_queue`、`brain_scheduler_state`、`brain_token_ledger`、`brain_settings`、`fts_brain_memories`、`fts_notes`、`fts_tasks`、`fts_sessions`
- **模型池、授权与审计**：`ai_providers`、`ai_scene_bindings`、`settings`、`mcp_audit_logs`、`app_migrations`

### 常见问题

1. **填写模型供应商后自动拉取模型列表失败**：请确认 API Base 包含完整路径（通常以 `/v1` 结尾）且 Key 有效；若中转站未开放 `/models` 接口，可直接在弹窗底部手动输入模型名添加。
2. **不配向量模型或断网离线能用吗？**：完全可以。无向量模型时自动平滑运行在 Tier 0（原生双语 FTS5 毫秒检索 + 按日期/AI 工具精确查询 + L3 文档标题兜底）；连接本机 Ollama 后可 100% 断网启用全套语义检索与自动整理。
3. **外部 AI 连不上本地 MCP**：确认 NewMind 正在运行（系统托盘在线），桌面版固定端口为 `38749`（开发模式为 `3000`），可先在「Context → 接入外部 AI → 检索效果测试」中直接测试本机召回。
4. **本地开发中调整了数据库 Schema 后接口报错**：重启 `npm run dev` 并刷新页面即可重新初始化 SQLite 连接与表结构。
