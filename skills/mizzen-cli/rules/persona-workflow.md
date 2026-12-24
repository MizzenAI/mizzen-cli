# Persona 全生命周期工作流与安全规则

本规则适用于所有 `mizzen-cli persona` 操作（样本检索、构建、更新、自动分群、对话、批量研究及生命周期管理）。执行任何 Persona 命令前，先确认 `mizzen-cli auth status` 已认证，并配合 [persona.md](../references/persona.md) 核对具体参数与 JSON 模板。

---

## 1. ID 来源规则（禁止编造 UUID）

所有 UUID 必须来自 CLI 真实返回值，严禁猜测、拼接或复用旧对话记忆中的失效 ID：

| 所需 ID | 唯一合法获取命令 |
|---------|------------------|
| 样本项目 `project_id` | `mizzen-cli persona sample projects --json` |
| 样本标签 `tag_id` 及选项值 | `mizzen-cli persona sample tags --json` |
| 样本 `sample_id` | `mizzen-cli persona sample search ... --json` |
| 画像 `persona_id` / `current_version_id` | `mizzen-cli persona list --json` / `mizzen-cli persona catalog --json` / `mizzen-cli persona get <persona-id> --json` |
| 历史版本 `version_id` | `mizzen-cli persona versions <persona-id> --json` |
| 模拟访谈 `project_id` | `mizzen-cli persona research projects --json` |
| 分群草案 `proposal_id` | `mizzen-cli persona grouping get <task-id> --json` |
| 会话 `session_id` / 轮次 `turn_id` / 溯源 `link_id` / 分享 `share_id` | `persona chat start/group/list`、`persona chat turns/ask`、`persona chat share create` |
| 异步任务 `task_id` | 异步提交命令返回值或 `mizzen-cli persona task list --json` |

---

## 2. 积分护栏（强制前置确认）

**以下所有会消耗积分的异步作业，执行前必须先完成预估并取得用户明确确认：**

- `persona build`（新建 Persona）
- `persona update run`（更新 Persona 版本）
- `persona grouping start`（自动分群）
- `persona grouping confirm`（确认分群并批量构建）
- `persona research run` / `interview` / `ask` / `review`（批量研究）

### 强制执行顺序

1. 先查看可用余额（可选但推荐）：`mizzen-cli credits`。
2. 调用预估 / 规划接口（完整 JSON 模板见 [persona.md](../references/persona.md#persona-estimate---input-全类型-json-模板)）：
   - 构建 / 更新 / 分群确认：`mizzen-cli persona estimate --kind build|update|grouping_confirm --sample-ids <ids...> [--group-count <n>] --include-balance --json`（或 `--input/--file` 传完整预估体，返回 `min_credits` / `max_credits` / `available_credits` / `sufficient`）。
   - 自动分群启动（`grouping_start`）与批量研究（`research`）：调用 `mizzen-cli persona estimate --input '<json>' --json` 预估积分（**切勿传 `--include-balance`**，这两个类型由后端禁止该字段且 CLI 会本地拦截，改用 `mizzen-cli credits` 查余额）；若为自然语言 `batch_qa`，另可调用 `mizzen-cli persona research plan --input '{"persona_ids":["<p1>","<p2>"],"spec":{"kind":"batch_qa","prompt":"..."}}' --json` 预览拆题规划（CLI 会自动补齐 `idempotency_key`，返回 `action` 与 `questions`）。
3. **向用户清晰展示**：目标样本数 / 画像数、预计消耗积分区间（`min_credits` ~ `max_credits`）、当前可用积分余额（`available_credits`）与是否充足（`sufficient`）。
4. **等待用户明确同意后**，再执行真正的提交命令。严禁跳过估分或替用户自动拍板扣费。

> 若接口返回 `402` 或余额不足错误码，不要盲目重试，立即提示用户检查 `mizzen-cli credits` 并充值。

---

## 3. 破坏性操作护栏（`disable` / `delete`）

- `persona disable <persona-id> --yes`：停用 Persona，停用后不可用于新对话或研究。
- `persona delete <persona-id> --yes`：永久删除 Persona 资产，不可恢复。

CLI 会主动拦截缺少 `--yes` 的调用。Agent 必须先向用户展示即将操作的 `persona_id`、名称和影响范围，**在用户明确确认后才能附加 `--yes` 执行**。

---

## 4. API Key 隔离与结果分享语义

- 通过 Open API / CLI 使用 API Key 创建的**对话会话（`persona chat`）、自动分群与批量研究（`persona research`）与 Web 控制台相互隔离**，默认不会出现在 Web 端个人对话/研究列表中。
- 若用户希望把 CLI 中某次 Persona 对话结果分享给团队成员只读查看，必须显式创建分享凭据（人类输出直接给出 `Share URL: <site_url>/persona/share#token=<token>`，默认 `https://mizzen.top/persona/share#token=<token>`；`--json` 返回 `{ id, token }`）：
  ```bash
  mizzen-cli persona chat share create <session-id> --turns <turn-id-1> <turn-id-2>
  ```
- 如需撤回公开访问，执行（需要 `persona:delete` 权限）：
  ```bash
  mizzen-cli persona chat share revoke <session-id> <share-id>
  ```

---

## 5. 异步任务与幂等重试模式

- `build`、`update run`、`grouping start`、`grouping confirm`、`research run/interview/ask/review` 均为异步任务（HTTP `202`），默认立即返回 `task_id`，构建和更新还返回 `persona_id`。受理回执不代表当前状态，幂等重放可能返回已经完成的任务。
- **两种等待方式**：
  1. **阻塞等待**：追加 `--wait`（默认每 2s 轮询 `GET /personas/tasks/{task_id}`，最长等待 600s，可用 `--poll-interval` / `--wait-timeout` 调整）。轮询开始前会先在 `stderr` 打印 `Task ID`，遇到瞬态 `429/502/503/504` 或网络抖动会自动退避重试；任务成功时会自动拉取最终结果（`grouping start --wait` 自动拉取分群草案，`research * --wait` 自动拉取研究结果）；失败或超时打印 `task_id` 与 `persona task get <task-id>` 恢复命令并以退出码 1 退出。
  2. **非阻塞查询**：不加 `--wait`，稍后通过 `persona task get <task-id>`、`persona task usage <task-id>`、`persona grouping get <task-id>` 或 `persona research get <task-id>` 查询，必要时用 `persona task retry/cancel <task-id>` 控制。
- **任务状态枚举**：`queued` → `running` → `succeeded` / `failed` / `cancelled`。其中 `grouping` 任务达到 `succeeded` 后，调用 `persona grouping get <task-id>` 查看业务状态（如 `awaiting_confirmation`）及 `proposal_id`，再与用户确认后执行 `persona grouping confirm <task-id>`。
- **幂等保护**：支持该选项的命令会为未指定 `--idempotency-key`（或 `chat ask` 的 `--request-id`）的请求自动生成 UUIDv4；遇到网络超时需要安全重试时，复用同一 `--idempotency-key` / `--request-id` 可避免重复扣费或重复生成。

---

## 6. 典型端到端流程

### A. 查样本 → 估分 → 构建 Persona
```bash
mizzen-cli persona sample projects --json
mizzen-cli persona sample tags --json
mizzen-cli persona sample search --project-id <project-id> --limit 50 --json
# 向用户展示估分并等待确认
mizzen-cli persona estimate --kind build --sample-ids <s1> <s2> <s3> --include-balance --json
# 用户确认后构建
mizzen-cli persona build --name "一线城市效率型用户" --sample-ids <s1> <s2> <s3> \
  --purpose "验证订阅定价策略" --focus "付费动机与阻力" --wait --json
```

### B. 自动分群 → 审核草案 → 确认批量构建

- `build`、`grouping explore/start` 只选样本 ID、查询或快照中的一个。`update run` 仅选样本 ID 或快照。不应把不完整的分组选择条件用于整张快照构建。
- 先检查 `proposal.status`。旧版 V1 用完整且互斥的 `member_ids` 和 `unassigned_ids`。S9 用 V2，取 `recommended_k` 匹配的候选，核对人数、定义和待分配数。推荐项缺失、分组为空或状态未到 `awaiting_confirmation` 时停止确认。详见 [确认模板](../references/persona.md)。

```bash
# 可选：先同步探索原型（180s 超时）
mizzen-cli persona grouping explore --sample-ids <s1> <s2> <s3> <s4> --target-cluster-count 3 --json
# 估分 grouping_start（勿传 --include-balance，另用 credits 查余额）并获用户确认后启动分群
mizzen-cli credits --json
mizzen-cli persona estimate --input '{"kind":"grouping_start","sample_count":4}' --json
mizzen-cli persona grouping start --sample-ids <s1> <s2> <s3> <s4> --auto-explore --wait --json
# 向用户展示 proposal_id 与各分组，估分 grouping_confirm 并获用户确认
# S9 示例，替换快照、推荐 k 和实际组数。旧版可改用 --sample-ids
mizzen-cli persona estimate --kind grouping_confirm --input '{"snapshot_id":"<snapshot-id>","candidate_k":2,"group_count":2}' --include-balance --json
mizzen-cli persona grouping confirm <task-id> --file confirm.json --wait --json
```

### C. 1v1 / 群聊对话与分享
```bash
mizzen-cli persona list --json
mizzen-cli persona chat start <persona-id> --json
# 注意：<question> 必须写在 --attach / --personas 之前（或使用 '--' 分隔）；每轮最多 16 个附件，包括至多 1 个视频（MP4/MOV/WebM ≤100 MiB，≤180 秒），非视频 ≤20 MiB
mizzen-cli persona chat ask <session-id> "看到这个新包装你的第一反应是什么？" --attach concept.png --json
# 如需外部分享给团队查看（非 --json 会直接打印 Share URL：<site_url>/persona/share#token=<token>）
mizzen-cli persona chat share create <session-id> --turns <turn-id> --json
```

### D. 批量研究（模拟访谈 / 批量问答 / 产品评测）
```bash
# 1. 选定 persona_id（及模拟访谈所需 project_id）
mizzen-cli persona list --json
mizzen-cli persona research projects --json
# 2. 先预览拆题规划（传入完整 ResearchRequest）与积分预估并向用户确认
mizzen-cli persona research plan --input '{"persona_ids":["<p1>","<p2>"],"spec":{"kind":"batch_qa","prompt":"评估会员年卡权益吸引力"}}' --json
# 3. 用户确认后提交并等待结果
mizzen-cli persona research interview --project-id <project-id> --personas <p1> <p2> --wait --json
# 或批量问答（--prompt 与 --question 互斥）
mizzen-cli persona research ask --personas <p1> <p2> --prompt "评估会员年卡权益吸引力" --format rating --wait --json
# 或产品评测
mizzen-cli persona research review --personas <p1> <p2> --objective "对比两版落地页" --question "哪一版更让你愿意下单？" --mode compare --attach v1.png v2.png --wait --json
# 下载研究产物素材
mizzen-cli persona research material <task-id> 0 --output ./material-0.png
```
