# interview 访谈管理

创建、查看、修改、删除、发布、分享访谈项目。

## 导入内容的字段边界

- `--description` 是受访者开始页展示的简介，只填写适合公开给受访者的内容；原稿未提供对外简介时省略此参数。
- `--background` 保存内部研究背景，不在受访者开始页展示。不要把整份原稿、内部备注、招募待确认事项或执行规则复制到 `--description`、欢迎语或题目正文。
- 开放题的追问指引使用 `--instructions`，见 [instructions.md](../rules/instructions.md)。条件展示和跳转需要独立的结构化条件逻辑，不能靠把规则放进简介或背景来完成配置。

## Recommended Commands

```bash
# 创建完整访谈
mizzen-cli interview create \
  -t "竞品用户流失分析" \
  --external-title "产品使用体验调研" \
  --background "近3个月用户流失率上升15%，需要了解原因" \
  --goal "挖掘用户放弃使用产品的核心原因和决策过程" \
  --welcome "你好！感谢参与本次调研。我们想了解你使用产品的真实体验，大概需要15分钟。" \
  --closing "感谢你的分享！你的反馈对我们非常有价值。" \
  --language zh \
  --available-languages zh,en,ja \
  --mode audio \
  --talk-mode manual

# 最简创建（仅标题）
mizzen-cli interview create -t "饮料偏好调研"

# 列出所有访谈
mizzen-cli interview list

# 按状态筛选
mizzen-cli interview list --status draft
mizzen-cli interview list --status active

# 搜索访谈
mizzen-cli interview list --search "饮料"

# 查看访谈详情（含管理链接和分享链接）
mizzen-cli interview get <slug>

# 修改访谈
mizzen-cli interview update <slug> -t "新标题"
mizzen-cli interview update <slug> --mode video --talk-mode auto --tts
mizzen-cli interview update <slug> --external-title "新的对外标题"

# 删除访谈
mizzen-cli interview delete <slug>

# 运行质量检查（可选）
mizzen-cli interview check <slug>

# 发布（draft → active，服务端直接校验大纲可执行性）
mizzen-cli interview publish <slug>

# 发布前先运行 AI 质量检查（有 error 时中止）
mizzen-cli interview publish <slug> --check

# 创建分享链接（必须先 publish，draft 状态会报错）
mizzen-cli interview share <slug>

# 查看统计数据
mizzen-cli interview stats <slug>
```

## Parameters

### interview create

| 参数 | 必填 | 说明 |
|------|------|------|
| `-t, --title <text>` | 是 | 内部标题（研究者管理用，受访者看不到） |
| `--external-title <text>` | 否 | 对外标题（受访者看到的）。不传则等于内部标题 |
| `--description <text>` | 否 | 对外简介，受访者开始页可见；不包含内部备注或执行规则 |
| `--background <text>` | 否 | 内部研究背景，不在受访者开始页展示 |
| `--goal <text>` | 否 | 研究目标 |
| `--welcome <text>` | 否 | 欢迎语（受访者进入时看到） |
| `--closing <text>` | 否 | 结束语（访谈结束时显示） |
| `--language <code>` | 否 | 研究者语言（默认 `zh`）。支持：`zh`、`zh-HK`、`zh-TW`、`en`、`ja`、`ko`、`fr`、`de`、`es`、`pt`、`ru`、`ar`、`it`、`hi`、`th`、`vi`、`id`、`ms`、`tr`、`pl`、`nl`、`sv`、`fil`、`te` |
| `--available-languages <list>` | 否 | 翻译目标语言（逗号分隔，例如 `zh,en,ja`）。同 `--language` 取值范围。设置后受访者可在多语言间切换 |
| `--allow-anonymous` / `--no-allow-anonymous` | 否 | 是否允许匿名作答（默认允许） |
| `--mode <mode>` | 否 | 访谈模式：`audio`（默认）/ `video` / `video_screen` / `text` |
| `--talk-mode <mode>` | 否 | 对话模式：`manual`（按键说话，默认）/ `auto`（自动语音检测） |
| `--tts` | 否 | 启用 AI 语音播报；发送对象结构 `config.tts.enabled` |

### interview list

| 参数 | 说明 |
|------|------|
| `--status <status>` | 按状态筛选：`draft` / `active` / `paused` |
| `--search <keyword>` | 按标题搜索 |

### interview update

与 `create` 相同的参数，只传需要修改的字段。

### interview publish

| 参数 | 说明 |
|------|------|
| `--check` | 可选：发布前先调用 `/check` 运行 AI 质量检查（有 `error` 时以退出码 1 中止） |
| `--no-auto-translate` | 严格模式：目标语言译文缺失时直接报错，不自动触发补齐 |
| `--check-language <lang>` | `--check` 的输出语言（zh、en，默认 zh） |
| `--confirm-quota-changes <token>` | 确认上次发布列出的配额变更（`quota_preview_token`）；须先经用户确认 |

## Workflow

### 创建访谈

1. 先完成方法论设计（见 [workflow.md](../rules/workflow.md) 第一到四步），大纲和配置都确认后再创建
2. 执行 `mizzen-cli interview create ...`，记下返回的 **slug**
3. 用 slug 继续添加板块和题目（见 [outline.md](outline.md)）

### 发布并分享

1. 确认大纲无误：`mizzen-cli outline show <slug>`
2. （推荐，可选）运行质量检查：`mizzen-cli interview check <slug>`
3. 建议用户测试：展示测试链接让用户预览
4. 用户确认后发布：`mizzen-cli interview publish <slug>`（服务端直接执行大纲可执行性硬校验；如需发布前跑 AI 检查加 `--check`）
5. 生成分享链接：`mizzen-cli interview share <slug>`
6. 将分享链接展示给用户

### 修改访谈

1. 查看当前状态：`mizzen-cli interview get <slug>`
2. 执行修改：`mizzen-cli interview update <slug> --field "新值"`
3. 确认修改结果：`mizzen-cli interview get <slug>`

更新命令支持 `--tts` / `--no-tts`。CLI 只修改 `tts.enabled`，保留已有的语速、音色和语言音色映射；旧版 CLI 写入的布尔值会在更新时迁移为对象结构。

## AI Usage Guidance

- **不要跳过方法论设计直接创建**。必须先理解研究目标、设计大纲、向用户展示确认后再执行创建命令
- **内部标题 vs 对外标题**：内部标题可以直接表达研究意图（如"竞品流失分析"），对外标题应中性、不暴露研究目的（如"产品使用体验调研"）
- **欢迎语不能泄露甄别标准**。比如研究"流失用户"，欢迎语不能说"我们想了解你为什么不用了"
- **结束语不能再提新问题**
- **访谈模式必须问用户**，不要自己决定
- **已发布的访谈修改后需要重新发布才生效**。修改题目、板块、访谈配置后，提醒用户需要重新发布，但不要主动执行发布
- **禁止自作主张发布**。发布是重操作，永远不要自动发布。只能询问用户"是否需要发布？"，等用户明确说"发布"才执行。即使修改完成、check 通过，也不要主动发布
- **`share` 不会自动发布**。访谈必须先 `publish` 再 `share`，draft 状态的访谈调 `share` 会报错。按顺序：可选 check → 建议 test → 确认后 publish → share
- **修改后主动提醒用户重新发布**。完成修改操作后，告知用户需要执行 `interview publish` 使修改生效
- **`get` 返回管理链接和分享链接**。用户问"访谈链接"时用 `get` 查看
- **`stats` 查看访谈统计**。用户问"有多少人参与了"时用 `stats`
- **删除操作不可恢复**，必须向用户确认

## Common Errors

| 错误 | 原因 | 解决 |
|------|------|------|
| `401 Unauthorized` | API Key 未配置或无效 | 运行 `mizzen-cli auth set-key <key>` |
| `title is required` | 缺少 `-t` 参数 | 必须传标题 |
| `Interview not found` | slug 不正确 | 用 `interview list` 查找正确的 slug |
| `Interview is already active` | 访谈已是 active 状态 | 这不影响重新发布，修改内容后仍需 `publish` 使变更生效 |
| `RANKING_NEEDS_TWO_OPTIONS` / `EMPTY_ANSWER_OPTIONS` / `UNREACHABLE_QUESTION` | 发布时大纲可执行性硬校验失败 | 按报错中的题号（`readable_id`）和 `item_id` 修复对应题目选项或条件逻辑后重新发布 |

## References

- [workflow.md](../rules/workflow.md) — 完整创建工作流
- [question-design.md](../rules/question-design.md) — 题目设计方法论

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

发布时服务端直接执行大纲可执行性校验，不再强制先运行 AI Study Check（需要时传 `--check`）。发布默认发送 `auto_translate: true`。后端返回 `TRANSLATIONS_IN_PROGRESS` 时，CLI 每 2 秒读取语言状态并展示进度，全部完整后再次发布。发布和轮询共用 10 分钟上限。超时后后台任务可能仍在运行，可重新执行发布命令。失败或仍缺段时，CLI 显示各语言缺失段数、任务错误和失败段落，并以退出码 1 终止。

`--no-auto-translate` 发送 `auto_translate: false`。收到 `TRANSLATIONS_INCOMPLETE` 时，CLI 显示各语言缺失段数并以退出码 1 终止。

配额调整：大纲改动影响已配置的配额（如删除了配额题选项）时，服务端返回 `QUOTA_CHANGE_CONFIRMATION_REQUIRED`（或预览过期时返回 `QUOTA_PREVIEW_STALE`）。CLI 会列出受影响的题目和 `quota_preview_token`，并以退出码 1 终止。**先把影响告知用户并获得确认**，再执行 `mizzen-cli interview publish <slug> --confirm-quota-changes <token>`。`QUOTA_PUBLISH_BLOCKED` 无法确认，须先修改大纲或配额。

编辑大纲（`outline section update/delete`、`outline question update/delete`、`outline question option ...`）也可能返回 `QUOTA_CHANGE_CONFIRMATION_REQUIRED`：CLI 列出将被移除配额的题目 ID（不带 token）。同样先告知用户并获确认，再在原命令后加 `--confirm-quota-changes`（无参数）重跑。

## 复制、暂停与归档

```bash
mizzen-cli interview duplicate <slug>   # 复制为新的草稿（大纲与项目设置）
mizzen-cli interview pause <slug>       # 暂停回收
mizzen-cli interview resume <slug>      # 恢复回收
mizzen-cli interview archive <slug>     # 归档
```

## 研究模式与高级设置

```bash
# FGD（焦点小组）项目
mizzen-cli interview create -t "新品座谈" --research-mode fgd
# 真人主持的 1v1 深访（陪访）
mizzen-cli interview create -t "用户深访" --research-mode idi_live
# 其他设置用 --config 传原始 JSON，会合并进项目设置（顶层键整体替换，如 advancedSettings 需传完整对象）
mizzen-cli interview update <slug> --config '{"advancedSettings":{"showProgress":true}}'
```

`--mode`、`--talk-mode`、`--tts` 与 `--config` 中的同名键冲突时，以前三个参数为准。

## 多语言翻译

```bash
mizzen-cli interview languages <slug>        # 各语言翻译进度
mizzen-cli interview translate <slug> en     # 机翻补齐缺失段落
mizzen-cli interview translate <slug> en --all  # 全部重新机翻
```

## 协作者邀请链接

邀请其他人协作编辑或查看项目：开启协作链接后，把链接和 6 位密码发给对方。

```bash
mizzen-cli interview collab show <slug>                              # 查看链接、权限与密码
mizzen-cli interview collab set <slug> --enable --permission edit    # 开启，加入者可编辑
mizzen-cli interview collab set <slug> --permission view             # 之后加入者只能查看
mizzen-cli interview collab set <slug> --disable                     # 关闭链接
mizzen-cli interview collab reset-password <slug>                    # 重置密码，旧密码立即失效
```

未开启过链接时，只改 `--permission` 会返回 409，需要同时带 `--enable`。密码属于敏感信息，只发给需要协作的人。

## 积分余额

```bash
mizzen-cli credits
mizzen-cli credits --json
```
