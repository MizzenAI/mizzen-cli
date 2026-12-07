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

# 生成洞察报告
mizzen-cli insight generate <slug>

# 查看与构建 Persona 画像、对话与批量研究
mizzen-cli credits --json
mizzen-cli persona list
mizzen-cli persona sample projects
mizzen-cli persona estimate --kind build --sample-ids <sample-id-1> <sample-id-2> --include-balance
mizzen-cli persona build --name "高频外卖白领" --sample-ids <sample-id-1> <sample-id-2> --wait
mizzen-cli persona chat start <persona-id>
mizzen-cli persona chat group <persona-id-1> <persona-id-2> --kind group_discussion
mizzen-cli persona chat ask <session-id> "看到这个新包装你的第一反应是什么？"
mizzen-cli persona research plan --input '{"persona_ids":["<persona-id-1>","<persona-id-2>"],"spec":{"kind":"batch_qa","prompt":"评估会员年卡权益吸引力"}}' --json
```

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
| 🧑 Persona | `persona list/catalog/get/versions/portrait/disable/delete`, `background get/set`, `sample projects/tags/search`, `estimate`, `build`, `update preview/run`, `grouping explore/start/get/confirm`, `attachment upload`, `chat start/group [--kind]/list/get/turns/turn/ask/link/share`, `research projects/plan/run/interview/ask/review/get/rounds/material`, `task list/get/usage/retry/cancel` |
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

<p align="center">
  <a href="https://mizzen.top">mizzen.top</a> · MIT License
</p>
