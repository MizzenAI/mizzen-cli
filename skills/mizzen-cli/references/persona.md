# persona 用户画像（Persona）全生命周期参考

管理 Persona 资产、版本与对话背景、样本查询与积分预估、构建/更新/自动分群、附件直传、1v1 与群聊对话、溯源与分享、批量研究及异步任务。

> 执行扣费或破坏性操作前，务必先阅读 [persona-workflow.md](../rules/persona-workflow.md)。

## 通用约定

- **权限与开通前提**：工作区需开启 Persona 功能（未开通返回 `404 persona_not_enabled`）；API Key 需具备对应 scope（`persona:read` / `persona:write` / `persona:delete` 或全权限 Key，缺失时返回 `403 api_scope_missing`），只读工作空间禁止写操作（返回 `403 company_readonly` 或 `403 READONLY_MODE`）。
- **双优先输出**：所有 `persona` 命令默认输出简洁人类可读摘要/表格，全部支持 `--json`（除 `persona background set --json` 为避免污染动态映射键名而直接输出纯 JSON 外，其余通过 `printJsonDocument` 输出完整合法 JSON 并合并 `_notice`）；进度与提示统一写 `stderr`，`--json` 模式下 `stdout` 保持纯 JSON 且不向 `stderr` 打印多余成功提示。
- **JSON 输入**：支持 `--input '<json>'` 或 `--file <path>`（`<path>` 为 `-` 时从 `stdin` 读取 JSON），两者互斥。
- **幂等键**：`build`、`update run`、`grouping start`、`research plan/run/interview/ask/review` 自动生成 UUIDv4 `idempotency_key`（可用 `--idempotency-key` 覆盖）；`chat ask` 自动生成 UUIDv4 `request_id`（可用 `--request-id` 覆盖）。
- **受理回执**　不加 `--wait` 时仅报告受理和返回的 ID，有实际状态才显示。幂等重放可返回旧任务 ID，请用 `task get` 查询进度。
- **异步等待**：异步提交命令均支持 `--wait`、`--poll-interval <seconds>`（默认 `2`）、`--wait-timeout <seconds>`（默认 `600`）。轮询开始前会先在 `stderr` 打印 `Task ID`，遇瞬态错误（`429/502/503/504`/网络抖动）自动有界退避重试，最终失败或超时也会附带 `task_id` 与 `mizzen-cli persona task get <task-id>` 恢复指引。其中 `grouping start --wait --json` 与 `research run|interview|ask|review --wait --json` 会在拉取结果对象不含 `task_id` 时自动补带 `task_id`，便于直接串联 `task usage`、`research rounds`、`research material`、`grouping confirm` 等后续命令。

---

## 1. 资产、版本与对话背景

### 命令清单

```bash
# 列出 Persona
mizzen-cli persona list [--name <name>] [--after <cursor>] [--limit <n>] [--sample-ids <ids...>] [--json]

# 检索与筛选 Persona 目录（--project-id 可重复传入）
mizzen-cli persona catalog \
  [--search <query>] [--project-id <id>] [--stale [true|false]] [--sort <recent|newest|name>] \
  [--tag-id <id>] [--tag-value <val>] [--tag-op <eq|contains|gte|lte|gt|lt|between>] [--tag-max <val>] \
  [--tag-rules '<json>'] [--tag-relation <and|or>] [--current-only [true|false]] \
  [--page <n>] [--page-size <n>] [--json]

# 查看 Persona 详情
mizzen-cli persona get <persona-id> [--json]

# 查看版本历史（返回 [{ id, version_no, created_at }]）
mizzen-cli persona versions <persona-id> [--limit <n>] [--json]

# 查看画像详情（省略 version-id 时自动取 current_version_id）
mizzen-cli persona portrait <persona-id> [version-id] [--include-sources] [--json]

# 停用 / 删除 Persona（必须显式传 --yes，缺省直接拒绝；返回 { persona_id, status }）
mizzen-cli persona disable <persona-id> --yes [--json]
mizzen-cli persona delete <persona-id> --yes [--json]

# 查看 / 设置对话背景
# get 返回 { revision, content, enabled } 或 null（未配置时）
# set 单个走单条 PUT、多个走批量 PUT，均返回 { "<persona_id>": revision }
mizzen-cli persona background get <persona-id> [--json]
mizzen-cli persona background set <persona-ids...> [--content <text> | --file <path>] [--enabled | --disabled] [--json]
```

> `persona background set` 仅传单个 `persona-id` 且只传 `--enabled` / `--disabled` 时，会先读取当前背景保留现有 `content`（若尚未配置背景则会报错提示提供 `--content` 或 `--file`）；批量设置多个 Persona 时必须提供 `--content` 或 `--file`。

---

## 2. 样本辅助查询、搜索与积分预估

```bash
# 列出可用样本项目（{ items: [{ id, title }] }）与标签定义（{ items: [{ id, version, official, source_version, name, theme, value_type, options, definition, allow_inference }] }）
mizzen-cli persona sample projects [--json]
mizzen-cli persona sample tags [--json]

# 搜索样本（支持快捷参数与完整 SampleQuery JSON）
mizzen-cli persona sample search \
  [--search <query>] [--project-id <id>] [--sample-ids <ids...>] \
  [--match <all|any>] [--include-inferred [true|false]] \
  [--after <cursor>] [--limit <n>] [--input '<json>' | --file <path>] [--json]

# 积分预估（快捷模式或任意估分 JSON；返回 CreditEstimate：kind/min_credits/max_credits/available_credits/sufficient 等）
# 注意：--include-balance 仅适用于 build / update / grouping_confirm；grouping_start 与 research 勿传 --include-balance（本地拦截），请改用 `mizzen-cli credits` 查余额
mizzen-cli persona estimate \
  --kind <build|update|grouping_confirm> --sample-ids <ids...> [--group-count <n>] [--include-balance] [--json]
mizzen-cli persona estimate --input '<json>' [--json]
mizzen-cli persona estimate --file estimate.json [--json]
```

### `persona estimate --input` JSON 模板

`build`、`update`、`grouping_confirm` 可将 `sample_ids` 换成 `snapshot_id`。`grouping_start` 可传 `sample_count` 或 `snapshot_id`，同时传时按人数估算。样本搜索的 `SampleQuery` 不接受 `snapshot_id`。

> **重要约束**：只有 `build`、`update`、`grouping_confirm` 支持 `include_balance` 字段（及 `--include-balance` 选项）；`grouping_start` 与 `research` 严格禁止该字段，请配合 `mizzen-cli credits` 查询余额。

#### 1) 构建 / 更新 / 分群确认（`build` / `update` / `grouping_confirm`）
```json
{
  "kind": "build",
  "sample_ids": [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102"
  ],
  "include_balance": true
}
```
```json
{
  "kind": "update",
  "sample_ids": [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102"
  ],
  "include_balance": true
}
```
```json
{
  "kind": "grouping_confirm",
  "sample_ids": [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102",
    "00000000-0000-4000-8000-000000000103"
  ],
  "group_count": 3,
  "include_balance": true
}
```

#### 2) 自动分群启动（`grouping_start`，勿传 `--include-balance`）
```json
{
  "kind": "grouping_start",
  "sample_count": 20
}
```

#### 3) 批量研究（`research`：`batch_qa` / `product_review` / `interview`，勿传 `--include-balance`）
```json
{
  "kind": "research",
  "persona_ids": ["00000000-0000-4000-8000-000000000301"],
  "spec": {
    "kind": "batch_qa",
    "questions": ["你为什么会在工作日点外卖？"]
  }
}
```
```json
{
  "kind": "research",
  "persona_ids": ["00000000-0000-4000-8000-000000000301"],
  "spec": {
    "kind": "product_review",
    "objective": "评估两版首页首屏转化吸引力",
    "question": "对比方案 A 和方案 B，你更倾向点击哪一个？",
    "target_mode": "compare"
  }
}
```
```json
{
  "kind": "research",
  "persona_ids": ["00000000-0000-4000-8000-000000000301"],
  "spec": {
    "kind": "interview",
    "project_id": "00000000-0000-4000-8000-000000000401"
  }
}
```

### `SampleQuery` JSON 模板

```json
{
  "search": "咖啡",
  "project_ids": ["00000000-0000-4000-8000-000000000001"],
  "match": "all",
  "include_inferred": true,
  "conditions": [
    {
      "tag_id": "00000000-0000-4000-8000-000000000010",
      "operator": "eq",
      "value": "25-34"
    }
  ]
}
```

---

## 3. 构建、更新与自动分群

```bash
# 构建新 Persona（异步 202）
mizzen-cli persona build \
  --name "高频外卖白领" --sample-ids <s1> <s2> <s3> \
  [--purpose "<研究目的>"] [--focus "<重点关注>"] \
  [--input '<json>' | --file <path>] [--idempotency-key <key>] \
  [--wait] [--poll-interval 2] [--wait-timeout 600] [--json]

# 预览 Persona 更新样本差异
mizzen-cli persona update preview <persona-id> \
  [--include <ids...>] [--exclude <ids...>] [--include-sources] \
  [--input '<json>' | --file <path>] [--json]

# 执行 Persona 更新（异步 202）
mizzen-cli persona update run <persona-id> \
  --base-version <version-id> --sample-ids <s1> <s2> \
  [--purpose "<目的>"] [--focus "<重点>"] \
  [--input '<json>' | --file <path>] [--idempotency-key <key>] [--wait] [--json]

# 同步探索原型聚类（后端最长 135s，CLI 自动设置 180s 超时）
mizzen-cli persona grouping explore \
  --sample-ids <s1> <s2> <s3> <s4> \
  [--focus-dimensions "价格敏感度" "使用频次"] [--target-cluster-count 3] \
  [--tag-ids <t1>] [--request "<方向>"] [--allow-outliers true] \
  [--input '<json>' | --file <path>] [--json]

# 启动异步自动分群（--wait 完成后自动拉取分群草案）
mizzen-cli persona grouping start \
  --sample-ids <s1> <s2> <s3> <s4> [--request "<分群需求>"] [--auto-explore] \
  [--tag-ids <t1>] [--focus-dimensions "..."] [--target-cluster-count 3] [--allow-outliers [true|false]] \
  [--input '<json>' | --file <path>] [--idempotency-key <key>] [--wait] [--json]

# 查看分群草案与状态
mizzen-cli persona grouping get <task-id> [--json]

# 确认分群并批量构建 Persona（异步 202，返回 { task_id }）
mizzen-cli persona grouping confirm <task-id> (--input '<json>' | --file <path>) [--wait] [--json]
```

### 快照输入

从 `update preview` 或 `grouping get` 的结果获取 `snapshot_id`，仅使用当前工作空间内有权限、已就绪且未过期的快照。Open API 不提供独立的创建快照命令。

```bash
mizzen-cli persona build --name "高频用户" --input '{"snapshot_id":"<snapshot-id>"}'
mizzen-cli persona grouping explore --input '{"snapshot_id":"<snapshot-id>"}' --target-cluster-count 9
mizzen-cli persona grouping start --input '{"snapshot_id":"<snapshot-id>"}' --wait
mizzen-cli persona update run <persona-id> --base-version <version-id> --input '{"snapshot_id":"<snapshot-id>"}'
```

- 构建和更新可传 1–500 个唯一 ID，分群可传 2–500 个唯一 ID。更新仅接受样本 ID 或快照，需使用当前基版，预览时如有手动调整请一并传入 `adjustments`。
- 用快照构建单个组时还需同时提供 `grouping_task_id`、`candidate_k` 和 `group_id`，省略全部三个字段将使用整张快照。

### `BuildRequest` JSON 模板

> 后端 `BuildBrief` 严格校验 `extra=forbid` 且 `strict=True`，仅允许 `purpose` 与 `focus` 两个字符串键（均默认 `""`，最长 2000 字符）；`sample_ids`、`sample_query` 与 `snapshot_id` 三选一。

```json
{
  "name": "高频外卖白领",
  "sample_ids": [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102"
  ],
  "brief": {
    "purpose": "探索工作日晚餐外卖决策",
    "focus": "配送时效与满减敏感度"
  },
  "idempotency_key": "可选，不传由 CLI 自动生成 UUIDv4"
}
```

### `GroupingRequest` JSON 模板

分群探索和启动均从 `sample_ids`、`sample_query` 与 `snapshot_id` 中选一项，`target_cluster_count` 为 2–20 的整数。只有查询可指定 `sample_limit`，`sample_strategy` 还需搭配该上限。快照可单独启动自动探索，不可与 `confirmed_archetypes` 同传。用样本 ID 或查询启动时，至少提供有效的 `confirmed_archetypes`、`auto_explore: true` 或非空 `request` 之一。

```json
{
  "sample_ids": [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102",
    "00000000-0000-4000-8000-000000000103",
    "00000000-0000-4000-8000-000000000104"
  ],
  "request": "按消费频次和价格敏感度分层",
  "auto_explore": true,
  "target_cluster_count": 3,
  "focus_dimensions": ["消费频次", "价格敏感度"],
  "allow_outliers": true
}
```

### 分群确认

先执行 `mizzen-cli persona grouping get <task-id> --json`。任务 `succeeded` 后仍需确认提案处于 `awaiting_confirmation`。下列两种请求择一保存为 `confirm.json`，替换所有示例值后用 `grouping confirm <task-id> --file confirm.json --wait` 提交。

#### 分片 S9 / V2

查找 `proposal.candidates` 中 `k === proposal.recommended_k` 的项，核对 `groups[].size`、`definition` 和 `pending_count`。若该项缺失或组为空，请勿确认。不可用首项、实际组数或猜测的成员代替 `candidate_k`。服务端 Open API 需支持 V2，旧版可能返回 422。可选 `overrides` 支持 `rename`、`drop_groups`、`merge`、`move_members`。

```json
{
  "proposal_version": 2,
  "proposal_id": "<64-char proposal_id from persona grouping get>",
  "candidate_k": 2,
  "overrides": {}
}
```

#### 旧版 V1

从 `proposal.groups` 取下列字段，不要回传展示用字段。所有成员与未分配样本必须互斥且覆盖完整样本集合。

> 每组需包含 `group_id`（格式 `^G[0-9]{2,3}$`，如 `G01`）、`name`、`member_ids`；`proposal_id` 取自 `persona grouping get <task-id>` 返回的 64 位哈希字符串。

```json
{
  "proposal_id": "<64-char proposal_id from persona grouping get>",
  "groups": [
    {
      "group_id": "G01",
      "name": "高性价比实用派",
      "member_ids": [
        "00000000-0000-4000-8000-000000000101",
        "00000000-0000-4000-8000-000000000102"
      ]
    },
    {
      "group_id": "G02",
      "name": "品质尝鲜派",
      "member_ids": [
        "00000000-0000-4000-8000-000000000103",
        "00000000-0000-4000-8000-000000000104"
      ]
    }
  ],
  "unassigned_ids": [],
  "brief": {
    "purpose": "新品上市人群定位",
    "focus": "购买触发点与替代方案"
  }
}
```

---

## 4. 附件直传、1v1 与群聊对话、溯源与分享

### 附件限制

每次最多 16 个附件，单文件非空，非视频 ≤20 MiB，视频 ≤100 MiB。WebM 从前 1 MiB 读取轨道，含视频轨时按视频处理，仅有音轨按音频处理，无法判断时拒绝上传。视频时长由服务端限制为 180 秒，实际支持取决于部署开关和聊天模式（r5 拒绝视频）。

- `chat ask` 每轮最多 1 个视频。`research review` 每对象最多 1 个，无 `objects` 时顶层按一个对象，整任务最多 2 个视频、16 个唯一附件，包含 JSON 引用和本次上传。`research ask` 只有 `--prompt` 可附文件，禁止视频。
- 视频：`.mp4` (`video/mp4`)、`.mov` (`video/quicktime`)、`.webm` (`video/webm`)
- 图片：`.jpg`/`.jpeg` (`image/jpeg`)、`.png` (`image/png`)、`.webp` (`image/webp`)
- 音频：`.mp3` (`audio/mpeg`)、`.m4a` (`audio/mp4`)、`.wav` (`audio/wav`)、`.webm` (`audio/webm`)
- 文档：`.pdf` (`application/pdf`)、`.doc` (`application/msword`)、`.docx` (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`)、`.xlsx` (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`)、`.pptx` (`application/vnd.openxmlformats-officedocument.presentationml.presentation`)、`.txt` (`text/plain`)、`.csv` (`text/csv`)、`.md` (`text/markdown`)

### 命令清单

```bash
# 签名并直传附件：默认输出人类可读表格（成功提示写 stderr），传 --json 时 stdout 仅输出 { attachments: [{ filename, media_type, object_key }] } 且 stderr 无多余提示
mizzen-cli persona attachment upload <files...> [--json]

# 开启 1v1 / 群聊会话（群聊 --kind 默认 group_discussion，可选 multi）
mizzen-cli persona chat start <persona-id> [--json]
mizzen-cli persona chat group <persona-ids...> [--kind <group_discussion|multi>] [--json]

# 查看会话与历史轮次
mizzen-cli persona chat list [--persona-id <id>] [--before-id <id>] [--limit <n>] [--json]
mizzen-cli persona chat get <session-id> [--json]
mizzen-cli persona chat turns <session-id> [--after-seq <n>] [--limit <n>] [--full] [--json]
mizzen-cli persona chat turn <session-id> <turn-id> [--json]

# 提问（默认 SSE 流式保活，进度输出到 stderr；<question> 必须放在 --attach / --personas 之前或使用 '--' 分隔；传 '-' 从 stdin 读问题，空白且无 --attach 本地报错）
mizzen-cli persona chat ask <session-id> "<question>" \
  [--attach <files...>] [--personas <ids...>] [--request-id <uuid>] \
  [--no-stream] [--timeout <seconds>] [--json]

# 查看回答中的原始访谈溯源引用
mizzen-cli persona chat link <session-id> <turn-id> <link-id> [--json]

# 创建与撤销只读分享凭据
# 默认人类输出包含 Share ID、可直接打开的 Share URL（<site_url>/persona/share#token=<token>，默认 https://mizzen.top/persona/share#token=<token>）与 Token；--json 返回 { id, token }；revoke 返回 204
mizzen-cli persona chat share create <session-id> --turns <turn-ids...> [--json]
mizzen-cli persona chat share revoke <session-id> <share-id> [--json]
```

> 使用 `--attach <files...>` 或 `--personas <ids...>` 时，**必须把 `<question>` 写在它们之前**（或在其后使用 `--` 分隔），避免多值参数贪婪吞并问题文本。
> `persona chat share create --json` 返回 `{ id, token }`；团队成员只读访问链接格式为 `<site_url>/persona/share#token=<token>`（默认 `https://mizzen.top/persona/share#token=<token>`，非 `--json` 模式下 CLI 会直接打印 `Share URL`）。

---

## 5. 批量研究（Research）

```bash
# 列出可用于模拟访谈的项目
mizzen-cli persona research projects [--after <cursor>] [--limit <n>] [--json]

# 预览批量问答提问规划（传入合法 ResearchRequest，未填 idempotency_key 时由 CLI 自动补全 UUIDv4；返回 { action: "run_batch_answer", questions } 或 { action: "reply", reply }；积分预估请用 persona estimate）
mizzen-cli persona research plan (--input '<json>' | --file <path>) [--idempotency-key <key>] [--json]
# 示例：
mizzen-cli persona research plan \
  --input '{"persona_ids":["<persona-id-1>","<persona-id-2>"],"spec":{"kind":"batch_qa","prompt":"评估会员年卡权益吸引力"}}' --json

# 完整 JSON 提交批量研究
mizzen-cli persona research run (--input '<json>' | --file <path>) \
  [--idempotency-key <key>] [--wait] [--poll-interval 2] [--wait-timeout 600] [--json]

# 快捷入口 1：模拟访谈。保留两个线程参数以兼容已有脚本，当前 Open API 仅支持续接 prompt 型问答与产品评测，模拟访谈传入会返回 422。
mizzen-cli persona research interview \
  --project-id <uuid> --personas <ids...> [--focus <questions...>] \
  [--batch-thread-id <uuid>] [--previous-round-id <uuid>] [--idempotency-key <key>] [--wait] [--json]

# 快捷入口 2：批量问答（--prompt 与 --question 互斥；--format/--reply-only/--attach 仅限 --prompt）
mizzen-cli persona research ask \
  --personas <ids...> (--prompt "<text>" | --question "<q1>" "<q2>") \
  [--format <auto|open|single|multiple|rating|numeric|ranking>] [--reply-only] [--attach <files...>] \
  [--batch-thread-id <uuid>] [--previous-round-id <uuid>] [--idempotency-key <key>] [--wait] [--json]

# 快捷入口 3：产品评测
mizzen-cli persona research review \
  --personas <ids...> --objective "<text>" --question "<text>" \
  [--mode <single|compare|version>] [--discuss] [--attach <files...>] \
  [--batch-thread-id <uuid>] [--previous-round-id <uuid>] \
  [--input '<json>' | --file <path>] [--idempotency-key <key>] [--wait] [--json]

# 查询研究结果（ResearchResults）、多轮线程（{ research_kind, persona_ids, participants, rounds: [{ id, prompt, objective, status, progress, error }], can_continue }；仅 prompt 模式 batch_qa 与 product_review 建线程）与下载二进制素材（--output --json 仅在 stdout 输出元数据 JSON，stderr 保持纯净）
mizzen-cli persona research get <task-id> [--json]
mizzen-cli persona research rounds <task-id> [--json]
mizzen-cli persona research material <task-id> <index> [-o, --output <path>] [--json]
```

### 3 种 `ResearchRequest` JSON 模板

#### 1) 模拟访谈（`kind: "interview"`）
```json
{
  "persona_ids": ["00000000-0000-4000-8000-000000000301"],
  "spec": {
    "kind": "interview",
    "project_id": "00000000-0000-4000-8000-000000000401",
    "report_focus_questions": ["价格接受区间是多少？", "最看重哪项核心权益？"]
  }
}
```

#### 2) 批量问答（`kind: "batch_qa"`）
> `questions` 与 `prompt` 互斥二选一；`answer_format`、`confirmed_questions`、`reply_only`、`attachments` 仅在传 `prompt` 时允许。`questions` 数组元素支持三种形式：纯字符串（开放题）、选择/排序题对象（`mode: "single"|"multiple"|"ranking"`，`options` 2..7 项且不得包含 `"依据不足"`）、打分/数值题对象（`mode: "rating"|"numeric"`，`rating` 必须传 `minimum < maximum`）。

```json
{
  "persona_ids": [
    "00000000-0000-4000-8000-000000000301",
    "00000000-0000-4000-8000-000000000302"
  ],
  "spec": {
    "kind": "batch_qa",
    "questions": [
      "你为什么会在工作日点外卖？",
      {
        "question": "你最看重哪一项优惠方式？",
        "mode": "single",
        "options": ["满减券", "免配送费", "会员折扣"]
      },
      {
        "question": "你对 19 元/月免配送会员的购买意愿打几分？",
        "mode": "rating",
        "minimum": 1,
        "maximum": 5
      }
    ]
  }
}
```

#### 3) 产品评测（`kind: "product_review"`）
```json
{
  "persona_ids": [
    "00000000-0000-4000-8000-000000000301",
    "00000000-0000-4000-8000-000000000302"
  ],
  "spec": {
    "kind": "product_review",
    "objective": "评估两版首页首屏转化吸引力",
    "question": "对比方案 A 和方案 B，你更倾向点击哪一个？原因是什么？",
    "target_mode": "compare",
    "discuss": true,
    "attachments": [
      {
        "filename": "home-a.png",
        "media_type": "image/png",
        "object_key": "personas/attachments/..."
      }
    ]
  }
}
```

---

## 6. 异步任务与用量

```bash
mizzen-cli persona task list [--limit <n>] [--research-only] [--json]
mizzen-cli persona task get <task-id> [--json]
mizzen-cli persona task usage <task-id> [--json]
# retry / cancel 返回 { task_id, status, generation }
mizzen-cli persona task retry <task-id> [--json]
mizzen-cli persona task cancel <task-id> [--json]
```

## 常见错误码指引

| 错误码 / 状态 | 含义 | 处理建议 |
|--------------|------|----------|
| `persona_not_enabled` | 当前工作区未开通 Persona 功能 | 联系工作区管理员或客户成功开通 Persona 权限 |
| `company_readonly` / `READONLY_MODE` | 工作区处于只读模式 | 当前禁止写入、构建、对话和研究操作，待解除只读后重试 |
| `api_scope_missing` | API Key 缺少对应 scope 权限 | 在工作区设置中补齐 `persona:read` / `persona:write` / `persona:delete` |
| `persona_not_found` | Persona 不存在或已被删除 | 运行 `mizzen-cli persona list` 或 `persona catalog` 核对 ID |
| `persona_disabled` / `persona_deleted` / `persona_not_available` | Persona 已停用、已删除或尚未就绪 | 运行 `mizzen-cli persona list` 核对可用画像及状态 |
| `persona_has_active_task` | 该 Persona 有进行中的构建或更新任务 | 运行 `mizzen-cli persona task list` 等待当前任务完成后重试 |
| `persona_turn_in_progress` | 同一会话已有提问正在进行中 | 等待上一轮回答完成后再继续提问 |
| `persona_attachment_video_unsupported` / `video_limit` / `video_too_large` | 视频附件不被当前接口支持或超出数量/大小限制 | 改用支持的 15 类非视频附件或缩减视频数量/大小后重试 |
| `402` / `insufficient_credits` | 积分余额不足 | 运行 `mizzen-cli credits` 检查余额并充值 |
