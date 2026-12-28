# outline 大纲管理

查看大纲、管理板块、管理题目。

## outline show — 查看大纲

```bash
mizzen-cli outline show <slug>
mizzen-cli outline show <slug> --json
```

- **创建完题目后必须用这个命令验证**（工作流第七步）
- **修改前先用这个命令了解当前状态**，不要凭记忆操作
- 返回的数据包含每个 section 的 `id` 和每个 question 的 `id`，后续修改/删除需要用这些 ID
- 返回的选择题选项会显示 approve/reject/neutral 状态
- 默认表格和 `--json` 都会返回 option ID；修改已有选项时必须使用该 ID

---

## outline section — 板块管理

### Recommended Commands

```bash
# 添加普通板块
mizzen-cli outline section add <slug> -t "核心探索" --type flat

# 添加甄别板块
mizzen-cli outline section add <slug> -t "基本信息" --type screening

# 修改板块标题
mizzen-cli outline section update <slug> <section-id> -t "新标题"

# 删除板块（连同所有题目）
mizzen-cli outline section delete <slug> <section-id>

# 重新排序板块（按期望顺序传入所有板块 ID）
mizzen-cli outline section reorder <slug> <uuid1> <uuid2> <uuid3>
```

### Parameters

#### section add

| 参数 | 必填 | 说明 |
|------|------|------|
| `-t, --title <text>` | 是 | 板块标题 |
| `--type <type>` | 否 | 板块类型：`flat`（普通，默认）/ `screening`（甄别） |

#### section update

| 参数 | 说明 |
|------|------|
| `-t, --title <text>` | 新标题 |

#### section reorder

按期望顺序传入**所有**板块的 UUID。

### AI Usage Guidance

- **按方法论顺序添加板块**：甄别（如需要）→ 暖场 → 核心探索（可拆多个）→ 收尾
- **甄别板块只能有一个**，且必须放在最前面
- **每个板块 3-5 道题**，核心探索可拆成多个板块
- **删除板块会连同删除所有题目**，操作前确认
- **`section_id` 从 `outline show` 或 `section add` 返回值获取**，不要猜测

---

## outline question — 题目管理

这是 CLI 中最复杂的命令组，支持多种题型。

### Recommended Commands

```bash
# 添加开放题（深度追问）
mizzen-cli outline question add <slug> <section-id> \
  --text "你上次使用这款产品是什么时候？当时在做什么？" \
  --type open_ended \
  --follow-up heavy \
  --instructions "追问具体的使用场景和遇到的问题"

# 添加限时开放题（5 分钟）
mizzen-cli outline question add <slug> <section-id> \
  --text "请完整讲述你上次购买这类产品的过程。" \
  --type open_ended \
  --follow-up timed \
  --time-budget 5

# 添加选择题（单选）
mizzen-cli outline question add <slug> <section-id> \
  --text "你目前的工作状态是？" \
  --type multiple_choice \
  --options "全职上班,兼职,自由职业,学生,退休"

# 添加甄别选择题（+approve / -reject）
mizzen-cli outline question add <slug> <section-id> \
  --text "你使用过以下哪款产品？" \
  --type multiple_choice \
  --options "+我们的产品,-竞品A,-竞品B,-都没用过"

# 添加多选题
mizzen-cli outline question add <slug> <section-id> \
  --text "你喜欢的品类？（可多选）" \
  --type multiple_choice \
  --options "咖啡,奶茶,果汁,碳酸饮料,纯净水" \
  --multi-select

# 添加量表题
mizzen-cli outline question add <slug> <section-id> \
  --text "你对产品整体的满意程度？" \
  --type scale \
  --min-label "非常不满意" \
  --max-label "非常满意" \
  --min-value 0 \
  --max-value 10

# 添加上传题
mizzen-cli outline question add <slug> <section-id> \
  --text "请上传你工位的照片" \
  --type submission \
  --no-allow-text \
  --accepted-types image \
  --max-files 3

# 上传题高级配置必须传完整 submissionConfig
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"请提交使用截图并说明原因","questionType":"submission","submissionConfig":{"allowText":true,"allowMedia":true,"requireText":true,"requireMedia":true,"maxFiles":3,"maxFileSizeMb":20,"acceptedTypes":["image"],"required":true}}'

# 添加陈述/过渡语
mizzen-cli outline question add <slug> <section-id> \
  --text "接下来我们聊聊另一个话题。" \
  --type statement

# 插入到特定位置（在某题之后）
mizzen-cli outline question add <slug> <section-id> \
  --text "补充问题" \
  --type open_ended \
  --after <question-uuid>

# 修改题目
mizzen-cli outline question update <slug> <question-id> \
  --text "新的题目文本" \
  --follow-up light

# 修改选项的甄别状态
mizzen-cli outline question option update <slug> <question-id> <option-id> \
  --status reject

# 修改选项文案（UUID 保持不变）
mizzen-cli outline question option update <slug> <question-id> <option-id> \
  --text "新文案"

# 新增、删除、排序选项
mizzen-cli outline question option add <slug> <question-id> --text "新选项"
mizzen-cli outline question option delete <slug> <question-id> <option-id>
mizzen-cli outline question option reorder <slug> <question-id> <option-id-2> <option-id-1>

# 直接传 JSON body（复杂场景）
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"...","questionType":"multiple_choice","options":[{"text":"选项","status":"approve"}]}'

# 级联题：levels 2-10 层；节点 ID、level 和 children 必须组成完整树
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"请选择品牌和型号","questionType":"cascading","cascadingConfig":{"dataset_version":1,"levels":[{"key":"level_0","name":"品牌"},{"key":"level_1","name":"型号"}],"tree":[{"id":"n_a1b2c3","label":"品牌A","level":0,"children":[{"id":"n_d4e5f6","label":"型号1","level":1}]}]}}'

# 矩阵题：行列 ID 由调用方提供，至少 2 行 × 2 列
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"请评价以下方面","questionType":"matrix","matrixConfig":{"selectionMode":"single_per_row","required":true,"randomizeRowOrder":false,"rows":[{"id":"row_product","text":"产品"},{"id":"row_service","text":"服务"}],"columns":[{"id":"col_bad","text":"不满意"},{"id":"col_good","text":"满意"}]}}'

# 排序题：顶层 options 缺少 ID 时 CLI 自动生成 UUID
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"请排序","questionType":"ranking","options":[{"text":"价格"},{"text":"品质"}]}'

# 比重题：totalValue 必须是 step 的整数倍
mizzen-cli outline question add <slug> <section-id> \
  --payload '{"text":"请分配预算","questionType":"proportion","options":[{"text":"产品"},{"text":"营销"}],"proportionConfig":{"step":5,"totalValue":100,"unitSuffix":"%","minOptionsWithValue":1,"allowZero":true}}'

# 删除题目
mizzen-cli outline question delete <slug> <question-id>

# 重新排序题目
mizzen-cli outline question reorder <slug> <section-id> <uuid1> <uuid2> <uuid3>
```

### Parameters

#### question add

| 参数 | 必填 | 说明 |
|------|------|------|
| `--text <text>` | 是（使用 `--payload` 时除外） | 题目内容 |
| `--type <type>` | 否 | 题型：`open_ended`（默认）/ `multiple_choice` / `scale` / `submission` / `cascading` / `matrix` / `ranking` / `proportion` / `statement` |
| `--follow-up <level>` | 否 | 仅开放题支持：`none` / `light` / `heavy` / `timed`；开放题省略时默认 `light`，传了 `--time-budget` 则默认 `timed`；深访（deep interview）只接受 `timed` |
| `--time-budget <minutes>` | `timed` 必填 | 限时追问的分钟数，范围 0.1–60 |
| `--instructions <text>` | 否 | 仅开放题使用的 AI 追问引导（见 [instructions.md](../rules/instructions.md)） |
| `--options <list>` | 选择题必填 | 逗号分隔的选项；CLI 自动为每个选项生成 UUID。`+` 前缀=approve，`-` 前缀=reject，无前缀=neutral |
| `--multi-select` | 否 | 选择题改为多选（默认单选） |
| `--min-label <text>` | 量表题 | 量表最小值标签 |
| `--max-label <text>` | 量表题 | 量表最大值标签 |
| `--min-value <n>` | 量表题 | 整数量表最小值，默认 0；与最大值共形成 2–11 个点，值域 -100–100 |
| `--max-value <n>` | 量表题 | 整数量表最大值，默认 10；与最小值一起设置 |
| `--no-allow-text` | 否 | 上传题禁止文字回复 |
| `--accepted-types <type>` | 否 | 上传题接受的文件类型：`image` / `video` / `document`，可逗号分隔 |
| `--max-files <n>` | 否 | 上传题最大文件数 |
| `--after <uuid>` | 否 | 插入到指定题目之后 |
| `--payload <json>` | 否 | 直接传 JSON body（覆盖其他参数）；仅顶层 `options` 缺少 ID 时自动生成 UUID，已有 ID 保持不变 |

### 题型配置要求

| 题型 | 必要配置 |
|------|----------|
| `open_ended` | `followUp`: `none` / `light` / `heavy` / `timed`；只有 `timed` 同时设置 `timeBudget`（0.1–60 分钟） |
| `multiple_choice` | 至少两个 `options`；多选可配置 `multiSelect`、`minSelect`、`maxSelect`，互斥项在 option 上设置 `isExclusive` |
| `scale` | 完整 `scaleConfig`: `minLabel`、`maxLabel`、`minValue`、`maxValue` |
| `submission` | 完整 `submissionConfig`: `allowText`、`allowMedia`、`requireText`、`requireMedia`、`maxFiles`、`maxFileSizeMb`、`acceptedTypes`、`required` |
| `cascading` | 完整 `cascadingConfig`: `dataset_version`、2–10 个 `levels`、合法 `tree` |
| `matrix` | 完整 `matrixConfig`: `selectionMode`、`required`、`randomizeRowOrder`、至少两个 `rows` 和两个 `columns` |
| `ranking` | 至少两个带稳定 ID 的 `options` |
| `proportion` | 至少两个带稳定 ID 的 `options` 和完整 `proportionConfig` |

常规 submission 参数会生成前端默认完整配置：文字和媒体均允许、文字必填、媒体非必填、最多 5 个文件、单文件 50 MB、接受 image/video/document、题目本身非必填。需要其他组合时使用完整 `submissionConfig` payload。

#### question update

只传需要修改的字段，`question-id` 从 `outline show` 获取。更新量表配置时四个量表参数必须一起传入。切换为 submission 或修改其配置时，使用包含完整八字段 `submissionConfig` 的 `--payload`；update 不接受局部 submission 配置。

`question update --options` 会整组替换选项，并为传入选项生成新的 UUID。修改已有选项时应使用 `question option update/delete/reorder`，这些命令按 option ID 操作并保留其他选项的 UUID。不要根据文本猜测或恢复 ID。

#### question reorder

按期望顺序传入该板块内**所有**题目的 UUID。

### AI Usage Guidance

- **甄别题的 `+/-` 前缀是核心功能**。甄别选项必须在创建时通过 `--options "+通过,-拒绝"` 设置，不需要去网页操作
- **追问深度选择**：仅开放题使用 `none` / `light` / `heavy` / `timed`；`timed` 同时传 `--time-budget`，结构题省略这两个参数。详见 [follow-up.md](../rules/follow-up.md)
- **`--instructions` 仅用于开放题的追问方向**。它不配置结构题追问，也不等同于可执行条件路由。详见 [instructions.md](../rules/instructions.md)
- **选择题默认单选**，需要多选时加 `--multi-select`
- **题目设计必须遵循方法论**。详见 [question-design.md](../rules/question-design.md) 和 [screening.md](../rules/screening.md)
- **`question-id` 从 `outline show` 获取**，不要猜测或编造 UUID
- **级联、矩阵、排序、比重题使用 `--payload`**。CLI 只自动补齐顶层 `options` 的 UUID；`matrixConfig` 行列 ID 和 `cascadingConfig.tree` 节点 ID 由调用方提供
- **修改已发布访谈的大纲后，必须重新发布**。完成修改后提醒用户执行 `interview publish <slug>`

---

## Common Errors

| 错误 | 原因 | 解决 |
|------|------|------|
| `Section not found` | section-id 不正确 | 用 `outline show <slug>` 查看正确的 ID |
| `Question not found` | question-id 不正确 | 用 `outline show <slug>` 查看正确的 ID |
| `options is required for multiple_choice` | 选择题没传 `--options` | 选择题必须提供选项 |
| `reorder` 缺少项目 | 没有传入所有 ID | reorder 必须包含所有 UUID |

## References

- [question-design.md](../rules/question-design.md) — 题型选择与写作规范
- [screening.md](../rules/screening.md) — 甄别题设计
- [follow-up.md](../rules/follow-up.md) — 追问深度策略
- [instructions.md](../rules/instructions.md) — 访谈指引（条件逻辑、追问引导）

## 条件逻辑、段落说明与素材

### 条件逻辑（跳题 / 显示条件）

`conditionalLogic` 会引用其他题目和选项的 ID，所以**先建好全部题目，再用 `question update --logic` 写入**。规则和条件的 `id` 可省略，由服务端生成 UUID。写入时与网页编辑器使用同一套校验，引用不存在的题目或选项会返回 400。

新建项目默认使用 V2 条件协议，规则如下（不满足会返回 400）：

- **分支到某题**：不要用 `jump` 指向题目，而是在目标题上写 `showIf`（条件不满足时该题被跳过）。
- `jump` 的 `targetItemId` 只能是 `__END_INTERVIEW__`（结束访谈）或 `__SCREEN_OUT__`（甄别淘汰）。
- 每题最多 1 条 `showIf` 规则；`selected_option_ids` 仅支持 `contains_any` / `contains_none`，且 `values` 只放 1 个选项 ID。

```bash
# 只有 Q1 选了选项 A 才显示本题（hard = 按结构化答案确定性判断）
mizzen-cli outline question update <slug> <question-id> --logic '{
  "executionMode": "hard",
  "showIf": [{"condition": {"logic": "all", "criteria": [{
    "evaluator": "deterministic", "sourceItemId": "<q1-id>",
    "selector": "selected_option_ids", "operator": "contains_any", "values": ["<option-a-id>"]
  }]}}]
}'
# 提前结束 / 甄别淘汰：答完本题满足条件时结束访谈
mizzen-cli outline question update <slug> <question-id> --logic '{"executionMode":"hard","jump":[{"condition":{...},"targetItemId":"__END_INTERVIEW__"}]}'
# 清空条件逻辑
mizzen-cli outline question update <slug> <question-id> --clear-logic
# 查看已写入的逻辑
mizzen-cli outline show <slug> --json
```

### 段落说明与计划时长

```bash
mizzen-cli outline section add <slug> -t "使用体验" --instruction "每题控制在 3 分钟内"
mizzen-cli outline section update <slug> <section-id> --clear-instruction
# 仅 FGD（焦点小组）项目可设置计划时长
mizzen-cli outline section add <slug> -t "热身" --planned-minutes 10
```

量表题的逐分描述 `scaleConfig.valueLabels` 仅 FGD 项目可用，需通过 `--payload` 写入；用 `--min-label` 等参数改量表时，CLI 会保留仍在新范围内的逐分描述。

### 素材（题目附件、选项图片）

```bash
# 新建题目时直接上传并附加图片 / mp4 视频 / PDF
mizzen-cli outline question add <slug> <section-id> --text "看完这张概念图，你的第一印象是？" --follow-up light --attach concept.png
# 给已有题目追加附件
mizzen-cli outline question update <slug> <question-id> --attach demo.mp4
# 只上传，拿到 {url,name,type}，用于选项图片（仅图片）或自定义 payload
mizzen-cli media upload <slug> a.png b.png
```

选项图片：把 `media upload` 返回的对象放进选项的 `image` 字段，例如 `"options":[{"text":"包装 A","image":{"url":"...","name":"a.png","type":"image"}}]`，再通过 `--payload` 提交。仅 V2 大纲的选择题、排序题、比重题支持选项图片。

### 暂不支持

概念测试段（概念卡片轮换）、知识库、术语表、筛选配额仍需在网页端配置。可先在网页端做好模板项目，再用 `mizzen-cli interview duplicate <slug>` 复制后修改文案。
