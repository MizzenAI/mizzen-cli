# fgd 焦点小组数据

读取 FGD（焦点小组）项目的场次、受访者、逐字稿和设备作答。只读；需工作空间已开通 FGD。

## Recommended Commands

```bash
# 列出全部场次及受访者数（拿 Session ID）
mizzen-cli fgd sessions <slug>

# 全部受访者：所属场次 + AI 总结；--json 输出题目列与逐题整理答案
mizzen-cli fgd respondents <slug>
mizzen-cli fgd respondents <slug> --json

# 单场记录（参与者、大纲、逐人逐题整理结果），JSON
mizzen-cli fgd session <slug> <session_id>

# 单场完整逐字稿（自动翻页）；--json 输出原始条目
mizzen-cli fgd transcript <slug> <session_id>

# 单场受访者在设备上提交的作答（选择、打分等），JSON
mizzen-cli fgd responses <slug> <session_id>
```

## Parameters

| 参数 | 说明 |
|------|------|
| `<slug>` | FGD 项目的 slug |
| `<session_id>` | 场次 ID（UUID，从 `fgd sessions` 获取） |
| `--locale <zh-CN\|en>` | 返回该语言的译文；省略返回原文 |

## Workflow

`fgd sessions` → 选场次 → `fgd transcript` / `fgd session`；跨场次汇总看 `fgd respondents --json`。
FGD 项目不要用 `conversation` 命令（那是一对一访谈数据）。
