<p align="center">
  <img src="https://mizzen.top/logo.svg" alt="Mizzen" width="100" />
</p>

<h1 align="center">Mizzen CLI Skill</h1>

<p align="center">
  <a href="https://github.com/MizzenAI/mizzen-cli">Mizzen CLI</a> 的 AI Agent 技能包 — 让你的 Agent 掌握用户访谈设计方法论与 AI Persona 画像研究工作流。
</p>

<p align="center">
  <a href="#安装">安装</a> · <a href="#技能内容">技能内容</a> · <a href="#自定义-agent-接入">自定义 Agent</a>
</p>

<p align="center">
  支持 Claude Code、Cursor、Windsurf 及所有兼容 <a href="https://www.npmjs.com/package/skills">open skills</a> 的 AI Agent。
</p>

---

## 安装

**1. 安装 Skill + CLI：**

```bash
# 安装 CLI + 技能包
npm install -g @mizzenai/cli
npx skills add MizzenAI/mizzen-cli -g
```

<details>
<summary>指定 Agent</summary>

```bash
npx skills add MizzenAI/mizzen-cli -a claude-code -g
npx skills add MizzenAI/mizzen-cli -a cursor -g
```

</details>

**2. 配置：**

```bash
mizzen-cli auth set-key <your-api-key>
```

API Key 在 [Mizzen 工作区设置](https://mizzen.top) 中创建。

**3. 让 Agent 开始工作：**

```
"帮我设计一个关于夏季饮料偏好的用户访谈"
"我想了解用户为什么流失，帮我设计访谈"
"创建一个新功能可用性测试的访谈大纲"
"查看工作区样本并先预估积分，确认后构建一个高频外卖白领 Persona"
"用已有 Persona 对比评测这两个产品方案，先估分再执行批量研究"
```

Agent 会分步引导你完成整个过程 — 理解目标、设计大纲、确认后创建、发布。你始终掌控全局。

---

## 技能内容

这个技能包教会你的 AI Agent **访谈设计方法论**与 **Persona 研究工作流** — 不只是怎么调命令，而是怎么设计出专业的用户研究访谈并安全规范地开展 Persona 构建、对话与批量研究。

| 技能 | 内容 |
|------|------|
| **工作流** | 分步创建流程：研究目标 → 大纲设计 → 用户确认 → 创建 → 发布 |
| **题目设计** | 开放、选择、量表、上传、级联、矩阵、排序、比重和陈述题的契约与设计原则 |
| **甄别设计** | 意图伪装、选项分散、陷阱选项，防止受访者作弊 |
| **追问策略** | 开放题支持 none / light / heavy / timed；timed 可设置时间预算 |
| **访谈指引** | 开放题的 AI 主持人追问方向引导 |
| **Persona 研究工作流** | ID 溯源、积分预估护栏、破坏性操作确认、API Key 隔离与异步任务模式 |
| **CLI 参考** | 完整命令参考，覆盖访谈、题目、条件逻辑、素材、协作者、积分、对话、洞察报告、Persona |

### CLI 命令概览

| 类别 | 命令 |
|------|------|
| 📋 访谈管理 | `create`, `update`, `delete`, `check`, `publish`, `share`, `get`, `list`, `stats`, `duplicate`, `pause`, `resume`, `archive`, `languages`, `translate` |
| 🤝 协作者 | `interview collab show/set/reset-password` |
| 📝 大纲管理 | `show`, `section add/update/delete/reorder`, `question add/update/delete/reorder`（含 `--logic` 条件逻辑、`--attach` 附件）, `question option add/update/delete/reorder` |
| 🖼️ 素材 | `media upload` |
| 💰 积分 | `credits` |
| 💬 对话数据 | `list`, `get`, `transcript`, `answers`, `export`, `hide`, `unhide` |
| 📊 洞察报告 | `get`, `generate` |
| 🧑 Persona | `persona list/catalog/get/versions/portrait/disable/delete`, `background`, `sample`, `estimate`, `build`, `update`, `grouping`, `attachment`, `chat`, `research`, `task` |
| 🔑 认证 | `set-key`, `status`, `clear` |
| ⚙️ 配置 | `show`, `set`, `reset` |

---

## 自定义 Agent 接入

如果你在开发自己的 Agent，可以直接 clone 本仓库。整个技能包是纯 Markdown 文件，不依赖任何框架。

```
SKILL.md                      # 入口：核心原则 + 规则索引
rules/workflow.md             # 分步创建工作流
rules/question-design.md      # 题型选择与写作规范
rules/screening.md            # 甄别题设计与意图伪装
rules/follow-up.md            # 追问深度策略
rules/instructions.md         # 条件逻辑与追问引导
rules/persona-workflow.md     # Persona 全生命周期工作流与积分护栏
references/                   # CLI 命令参考 (interview/outline/conversation/insight/persona/auth-config)
```

---

## 相关项目

- [Mizzen](https://mizzen.top) — AI 用户访谈平台

---

<p align="center">
  <a href="https://mizzen.top">mizzen.top</a> · MIT License
</p>
