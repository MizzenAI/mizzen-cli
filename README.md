<h1 align="center">Mizzen CLI</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@mizzenai/cli"><img src="https://img.shields.io/npm/v/@mizzenai/cli.svg" alt="npm version" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/@mizzenai/cli.svg" alt="license" /></a>
</p>

<p align="center">
  Mizzen 命令行工具 + AI Agent 技能包 — 通过命令行管理用户研究访谈与 AI Persona 画像，内置访谈设计与 Persona 研究方法论。
</p>

<p align="center">
  <a href="#安装">安装</a> · <a href="#快速开始">快速开始</a> · <a href="#ai-agent-技能">AI Agent 技能</a> · <a href="#命令参考">命令参考</a> · <a href="#自定义-agent-接入">自定义 Agent</a>
</p>

<p align="center">
  支持 Claude Code、Cursor、Windsurf 及所有兼容 <a href="https://www.npmjs.com/package/skills">open skills</a> 的 AI Agent。
</p>

---

## 安装

```bash
# 安装 CLI
npm install -g @mizzenai/cli

# 安装 AI Agent 技能包
npx skills add MizzenAI/mizzen-cli -g

# 配置 API Key（在 Mizzen 工作区设置中创建）
mizzen-cli auth set-key <your-api-key>
```

<details>
<summary>指定 Agent</summary>

```bash
npx skills add MizzenAI/mizzen-cli -a claude-code -g
npx skills add MizzenAI/mizzen-cli -a cursor -g
```

</details>

---

## 快速开始

### 让 AI Agent 创建访谈

安装完成后，直接告诉你的 AI Agent：

```
"帮我设计一个关于夏季饮料偏好的用户访谈"
"我想了解用户为什么流失，帮我设计访谈"
"创建一个新功能可用性测试的访谈大纲"
```

Agent 会按方法论分步引导：理解目标 → 设计大纲 → 确认 → 创建 → 发布 → 生成分享链接。

导入已有大纲时，`--description` 只填写受访者开始页可见的简介；原稿没有对外简介就省略。内部研究背景放 `--background`，内部备注、招募待确认事项和主持人执行规则不得混入对外简介、欢迎语或题目正文。

### 手动使用 CLI

```bash
# 查看访谈列表
mizzen-cli interview list

# 创建访谈
mizzen-cli interview create -t "产品体验调研" --mode audio

# 查看大纲
mizzen-cli outline show <slug>

# 添加题目
mizzen-cli outline question add <slug> <section-id> \
  --text "你上次使用这个产品是什么时候？" \
  --type open_ended --follow-up heavy

# 添加甄别题（+通过 / -筛除）
mizzen-cli outline question add <slug> <section-id> \
  --text "你的职业是？" \
  --type multiple_choice \
  --options "+软件工程师,-教师,-医生,-会计"

# 发布并生成分享链接
mizzen-cli interview publish <slug>
mizzen-cli interview share <slug>

# 查看对话数据
mizzen-cli conversation list <slug>
mizzen-cli conversation transcript <slug> 1
mizzen-cli fgd sessions <slug>
mizzen-cli fgd transcript <slug> <session_id>

# 生成洞察报告
mizzen-cli insight generate <slug>

# 查看与构建 Persona 画像、自动分群、对话与批量研究
mizzen-cli credits --json
mizzen-cli persona list
mizzen-cli persona sample projects
mizzen-cli persona sample search --project-id <project-id> --limit 20
mizzen-cli persona estimate --kind build --sample-ids <sample-id-1> <sample-id-2> --include-balance
mizzen-cli persona build --name "高频外卖白领" --sample-ids <sample-id-1> <sample-id-2> --wait
mizzen-cli persona portrait <persona-id>

# 自动分群（探索 → 启动分群 → 确认并批量构建）
mizzen-cli persona grouping explore --sample-ids <s1> <s2> <s3> <s4> --target-cluster-count 2
mizzen-cli persona grouping start --sample-ids <s1> <s2> <s3> <s4> --auto-explore --wait
mizzen-cli persona grouping get <grouping-task-id> --json

# S9 确认示例。替换 proposal_id 和 candidate_k，后者取有分组的推荐候选 k
mizzen-cli persona grouping confirm <grouping-task-id> --input '{"proposal_version":2,"proposal_id":"<64字符哈希>","candidate_k":2}' --wait
# 旧版 V1 确认示例。替换为完整分组，各组成员与未分配样本合计应覆盖全部样本且互不重复
mizzen-cli persona grouping confirm <grouping-task-id> --input '{"proposal_id":"<64字符哈希>","groups":[{"group_id":"G01","name":"高频用户","member_ids":["<s1>","<s2>"]}],"unassigned_ids":[]}' --wait

# 复用有效快照。update run 还需要当前基版及预览时使用的调整项
mizzen-cli persona update preview <persona-id> --json
mizzen-cli persona estimate --kind update --input '{"snapshot_id":"<snapshot-id>"}' --include-balance
mizzen-cli persona update run <persona-id> --base-version <version-id> --input '{"snapshot_id":"<snapshot-id>"}' --wait
mizzen-cli persona grouping start --input '{"snapshot_id":"<snapshot-id>"}' --target-cluster-count 9 --wait

# 1v1 / 群聊对话与只读分享（Share URL 格式：<site_url>/persona/share#token=<token>，默认 https://mizzen.top/persona/share#token=<token>）
mizzen-cli persona chat start <persona-id>
mizzen-cli persona chat group <persona-id-1> <persona-id-2> --kind group_discussion
mizzen-cli persona chat ask <session-id> "看到这个新包装你的第一反应是什么？" --attach package.png
mizzen-cli persona chat share create <session-id> --turns <turn-id>

# 批量研究（规划 / 批量问答 / 方案评测 / 模拟访谈）
mizzen-cli persona research plan --input '{"persona_ids":["<persona-id-1>","<persona-id-2>"],"spec":{"kind":"batch_qa","prompt":"评估会员年卡权益吸引力"}}' --json
mizzen-cli persona research ask --personas <persona-id-1> <persona-id-2> --prompt "评估会员年卡权益吸引力" --wait
mizzen-cli persona research review --personas <persona-id-1> <persona-id-2> --objective "对比两版包装" --question "你更倾向哪一版？" --mode compare --attach v1.png v2.png --wait
mizzen-cli persona research interview --project-id <research-project-id> --personas <persona-id-1> --wait
```

### Persona 使用前提、边界与常见问题

#### 使用前提与边界

- **功能开通**：Persona 为工作区级功能，需单独开通（与订阅套餐无关）；未开通时任意 Persona 命令会返回 `404 persona_not_enabled`，请联系工作区管理员或客户成功开通。
- **API Key 与环境**：API Key 需由工作空间 Owner / Admin 在 [Mizzen 工作区设置](https://mizzen.top) 中创建（`mk_` 前缀，仅展示一次），通过 `mizzen-cli auth set-key <your-api-key>` 保存到 `~/.mizzen/credentials.json`（也支持环境变量 `MIZZEN_API_KEY`）；默认连接 `https://api.mizzen.top`。只读工作空间不允许执行写入、构建、对话或研究命令。
- **API Key 隔离与只读分享**：通过 CLI / API Key 创建的会话、批量研究与自动分群任务按 API Key 隔离，与 Web 控制台不互通（已发布的 Persona 资产在工作空间内共享可见）。如需向团队成员分享对话结果，请使用 `mizzen-cli persona chat share create <session-id> --turns <turn-id>` 生成只读分享链接（格式 `<site_url>/persona/share#token=<token>`，默认 `https://mizzen.top/persona/share#token=<token>`）。
- **计费、估分与安全确认**：构建、更新、自动分群、批量研究和对话均消耗工作空间积分。大任务前建议先运行 `mizzen-cli persona estimate` 预估积分（注意：`--include-balance` 仅适用于 `build` / `update` / `grouping_confirm`，`grouping_start` 与 `research` 请改用 `mizzen-cli credits` 查询余额）；`persona disable` / `persona delete` 需显式传 `--yes` 确认。
- **样本来源**　`build`、`grouping explore/start` 可用样本 ID、`sample_query` 或 `snapshot_id`，三选一。`update run` 只接受 ID 或快照。快照 ID 可从更新预览或分群结果获取，使用 `--input` 或 `--file` 提交。分群目标数范围为 2–20。
- **受理与确认**　HTTP 202 只表示受理。幂等重放可能返回已有任务，用 `task get` 查询状态。分群任务成功后另看 `proposal.status`。仅对待确认的提案执行对应版本的确认。S9 使用 `proposal.recommended_k` 对应的非空分组，不能由人数推测成员。V2 需服务端 Open API 支持。
- **附件**　`attachment upload`、`chat ask`、`research review` 支持 MP4、MOV 和视频 WebM，单视频 ≤100 MiB，服务端限制 180 秒。WebM 按轨道区分音视频。非视频附件 ≤20 MiB。聊天每轮最多 1 个视频，评测每对象最多 1 个、整任务最多 2 个，每次最多 16 个附件。`research ask` 仅可给 `--prompt` 附非视频文件。详见 [Persona 参考](skills/mizzen-cli/references/persona.md)。
- **让 AI Agent 执行 Persona 研究**：安装 [Persona Skill（`skills/mizzen-cli/`）](https://github.com/MizzenAI/mizzen-cli/tree/main/skills/mizzen-cli) 后，可直接用自然语言驱动 Agent：
  ```
  "查看工作区里的样本，帮我先预估积分，确认后基于这些样本构建一个高频外卖白领 Persona"
  "用已有的两类用户 Persona 对比评测这两个包装方案，先做积分预估再执行"
  ```

#### Persona 常见报错速查

| 状态 / 错误码 | 常见原因 | 处理建议 |
|--------------|----------|----------|
| `401` | 未配置 API Key、Key 无效或已吊销 | 运行 `mizzen-cli auth set-key <your-api-key>` 或检查 `MIZZEN_API_KEY` |
| `402` / `insufficient_credits` | 工作空间积分余额不足 | 运行 `mizzen-cli credits` 查看余额并充值后重试 |
| `403 company_readonly` / `READONLY_MODE` | 工作空间处于只读模式 | 仅可执行只读查询，解除只读后再执行写/构建/对话/研究操作 |
| `403 api_scope_missing` | API Key 缺少对应权限范围 | 在工作区设置中补齐 `persona:read` / `persona:write` / `persona:delete` 权限 |
| `404 persona_not_enabled` | 当前工作区未开通 Persona 功能 | 联系工作区管理员或客户成功开通 Persona 权限 |
| `404 persona_not_found` | Persona ID 不存在或已删除 | 运行 `mizzen-cli persona list` 或 `persona catalog` 核对真实 ID |
| `409 persona_disabled` | Persona 已停用，不可发起新对话/研究 | 运行 `mizzen-cli persona list` 选择 `ready` 状态的 Persona |
| `409 persona_has_active_task` | 该 Persona 有进行中的构建或更新任务 | 运行 `mizzen-cli persona task list` 等待任务结束后重试 |
| `409 persona_turn_in_progress` | 同一会话已有提问正在生成中 | 等待当前轮次完成后再发送下一轮问题 |
| `422` | 请求体或参数不符合约束（如对 `research` 传 `--include-balance`） | 核对命令 `--help` 或 [Persona CLI 参考](https://github.com/MizzenAI/mizzen-cli/blob/main/skills/mizzen-cli/references/persona.md) |
| `--wait` 超时或网络中断 | 异步任务仍在后台运行 | 使用报错输出的 Task ID 运行 `mizzen-cli persona task get <task-id>` 续查进度 |

---

## AI Agent 技能

技能包（`skills/mizzen-cli/`）教会你的 AI Agent **访谈设计方法论** — 不只是怎么调命令，而是怎么设计出专业的用户研究访谈。

| 技能 | 内容 |
|------|------|
| **工作流** | 分步创建流程：研究目标 → 大纲设计 → 用户确认 → 创建 → 发布 |
| **题目设计** | 开放、选择、量表、上传、级联、矩阵、排序、比重和陈述题的契约与设计原则 |
| **甄别设计** | 意图伪装、选项分散、陷阱选项，防止受访者作弊 |
| **追问策略** | 开放题支持 none / light / heavy / timed；timed 可设置时间预算 |
| **访谈指引** | 开放题的 AI 主持人追问方向引导 |
| **Persona 研究工作流** | ID 溯源、积分预估护栏、破坏性操作确认、API Key 隔离与异步任务模式 |
| **CLI 参考** | 完整命令参考，覆盖访谈、题目、对话、洞察报告与 Persona 全生命周期 |

---

## 命令参考

| 类别 | 命令 |
|------|------|
| 📋 访谈管理 | `create`, `update`, `delete`, `check`, `publish`, `share`, `get`, `list`, `stats`, `duplicate`, `pause`, `resume`, `archive`, `languages`, `translate` |
| 🤝 协作者 | `interview collab show/set/reset-password` |
| 📝 大纲管理 | `show`, `section add/update/delete/reorder`, `question add/update/delete/reorder`（含 `--logic` 条件逻辑、`--attach` 附件）, `question option add/update/delete/reorder` |
| 🖼️ 素材 | `media upload` |
| 💰 积分 | `credits [--json]` |
| 💬 对话数据 | `list`, `get`, `transcript`, `answers`, `export`, `hide`, `unhide` |
| 📊 洞察报告 | `get`, `generate` |
| 🧑 Persona | `persona list/catalog/get/versions/portrait/disable/delete`, `background get/set`, `sample projects/tags/search`, `estimate`, `build`, `update preview/run`, `grouping explore/start/get/confirm`, `attachment upload`, `chat start/group [--kind]/list/get/turns/turn/ask/link/share create/revoke`, `research projects/plan/run/interview/ask/review/get/rounds/material`, `task list/get/usage/retry/cancel` |
| 🔑 认证 | `set-key`, `status`, `clear` |
| ⚙️ 配置 | `show`, `set`, `reset` |

```bash
# 查看帮助
mizzen-cli --help
mizzen-cli interview --help
mizzen-cli outline question add --help
```

---

## 自定义 Agent 接入

如果你在开发自己的 Agent，可以直接使用 `skills/mizzen-cli/` 目录下的内容。整个技能包是纯 Markdown 文件，不依赖任何框架。

```
skills/mizzen-cli/
  SKILL.md                           # 入口：核心原则 + 规则索引
  rules/
    workflow.md                      # 分步创建工作流
    question-design.md               # 题型选择与写作规范
    screening.md                     # 甄别题设计与意图伪装
    follow-up.md                     # 追问深度策略
    instructions.md                  # 条件逻辑与追问引导
    persona-workflow.md              # Persona 全生命周期工作流与积分护栏
  references/
    interview.md                     # 访谈管理 CLI 命令参考
    outline.md                       # 大纲/题目 CLI 命令参考
    conversation.md                  # 对话数据 CLI 命令参考
    fgd.md                           # 焦点小组数据 CLI 命令参考
    insight.md                       # 洞察报告 CLI 命令参考
    persona.md                       # Persona 全生命周期 CLI 命令参考
    auth-config.md                   # 认证与配置 CLI 命令参考
```

---

## 相关

- [Mizzen](https://mizzen.top) — AI 用户访谈平台

---

## 原文语言与多语言发布

创建时默认自动识别原文语言；更新时省略语言设置参数会保留当前模式。只有用户明确要求固定原文语言时，才使用 `--source-language <lang>`。要求编写英文大纲本身不代表固定原文语言。`--language` 仍表示研究者语言。

```bash
# 创建时固定原文语言为英语
mizzen-cli interview create -t "产品体验调研" --source-language en
# 更新时固定原文语言
mizzen-cli interview update <slug> --source-language en
# 恢复自动识别（create 也支持此参数）
mizzen-cli interview update <slug> --auto-source-language
# 查看返回的原文语言及 auto / manual 模式
mizzen-cli interview get <slug>
# 默认直接执行服务端大纲校验，并补齐全部目标语言后原子发布
mizzen-cli interview publish <slug>
# 可选：发布前先运行 AI 质量检查（有 error 时中止）
mizzen-cli interview publish <slug> --check
# 严格模式：译文缺失就退出，不启动补齐
mizzen-cli interview publish <slug> --no-auto-translate
```

`--source-language` 和 `--auto-source-language` 互斥，同时使用会以退出码 1 终止。前者发送 `source_language`，由服务端固定为 manual 模式；后者发送 `source_language_mode: "auto"`。

发布时服务端直接执行大纲可执行性校验（如排序题选项数量、不可达题目、空选项等）；不再强制要求先运行 AI Study Check，需要时可传 `--check` 或单独执行 `interview check`。发布默认发送 `auto_translate: true`。后端返回 `TRANSLATIONS_IN_PROGRESS` 时，CLI 每 2 秒读取语言状态并展示进度，全部完整后再次发布。发布和轮询共用 10 分钟上限。超时后后台任务可能仍在运行，可重新执行发布命令。失败或仍缺段时，CLI 显示各语言缺失段数、任务错误和失败段落，并以退出码 1 终止。

`--no-auto-translate` 发送 `auto_translate: false`。收到 `TRANSLATIONS_INCOMPLETE` 时，CLI 显示各语言缺失段数并以退出码 1 终止。

配额调整：大纲改动影响已配置的配额（如删除了配额题选项）时，服务端返回 `QUOTA_CHANGE_CONFIRMATION_REQUIRED`（或预览过期时返回 `QUOTA_PREVIEW_STALE`）。CLI 会列出受影响的题目和 `quota_preview_token`，并以退出码 1 终止。**先把影响告知用户并获得确认**，再执行 `mizzen-cli interview publish <slug> --confirm-quota-changes <token>`。`QUOTA_PUBLISH_BLOCKED` 无法确认，须先修改大纲或配额。

编辑大纲（`outline section update/delete`、`outline question update/delete`、`outline question option ...`）也可能返回 `QUOTA_CHANGE_CONFIRMATION_REQUIRED`：CLI 列出将被移除配额的题目 ID（不带 token）。同样先告知用户并获确认，再在原命令后加 `--confirm-quota-changes`（无参数）重跑。

<p align="center">
  <a href="https://mizzen.top">mizzen.top</a> · MIT License
</p>
