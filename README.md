# @gooftoken/dsh-proactive-compact

DeepSeek Harness 插件：提供一个 `summary` 工具，第一次调用只预览上下文占用，紧接的下一个 assistant 步骤再次调用才把较早历史压缩成摘要，同一轮继续执行。

## 用法

模型自行决定调用时机，会话内无需操作。需要立即压缩时用内置 `/compact`。

- `handoff`（≤2000 字符）：续跑备注，以 `Resume:` 回显在结果中，不参与摘要。
- `focus`（≤1000 字符）：摘要重点，仅 `compaction-basic` 后端支持，其他后端不暴露该参数。
- `handoff` 与 `focus` 可在预览时传入，确认调用省略时沿用预览值；传入不同值会覆盖预览值并在结果中返回 `warning`。

工具返回 `status`（`preview` / `compacted` / `unchanged`）、`message`；预览返回 `usedTokens`、`contextWindow`、`percent`，压缩成功返回 `shadowedItems`、`shadowedTokens`、`handoff`，未压缩时返回 `reason`（`no-range` / `busy`）。

## 系统提示词

在系统提示词的 `2100` 位置固定插入一段摘要指导。文本内置在包内，不受配置或面板控制；固定文本让前缀缓存保持稳定。

## 面板

右侧栏 `+` → Guide → Proactive compact。显示本会话的调用、预览、执行、错误计数，以及逐次记录的类型、状态与上下文占比。

## 安装

```sh
dsh plugin --profile web add @gooftoken/dsh-proactive-compact
```

需要可用的压缩后端：standard / ptc / minimal / cordis 预设默认挂载 `compaction` 服务。本地开发可 link 本目录，改代码后重新 build 并重启 DSH。

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 为 `false` 时不注册工具 |
| `summaryInstruction` | `''` | 部署级摘要指导，仅支持的后端生效 |

## 限制

- 预览不生成摘要、不消耗摘要请求；未在下一步确认会自动过期，需要重新预览。每次实际生成摘要消耗一次模型调用；无安全可压缩区间或已有压缩在跑时不生成摘要，但超大工具结果可能已被修剪。
- 只保留当前步骤原文，更早历史换成摘要；连续调用会叠加摘要，可能丢失细节。
- `summaryInstruction` 与 `focus` 仅对支持摘要指导的后端生效，当前为 `compaction-basic`。
- 摘要期间该工具调用阻塞当前步骤；用户 Stop 会中止摘要请求，可见 surface 不变。
- 仅宿主端，无运行时 UI；自动压缩不受影响。

Apache-2.0
