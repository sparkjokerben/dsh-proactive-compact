# @gooftoken/dsh-proactive-compact

DeepSeek Harness插件：给模型一个 `proactive_compact` 工具，让它在运行中**主动**触发上下文压缩并继续任务。

## 声明
- 本文档由AI生成，但所有模型可见的文案、提示词，全部由AI老资历手工编写。
- 在理想情况下，此插件会小幅降低缓存命中率，但同时会大幅降低token总消耗量，且模型能力可以获得较大提升

## 行为

- **两阶段**：第一次调用只报告当前上下文占用（上下文窗口与占比），不生成摘要；**只有当模型在紧接着的下一个 assistant 步骤里再次调用时**才执行压缩，不需要额外参数。
- 预览不会一直挂着：如果模型看完预览决定不压缩、或没有在下一步调用，预览就会失效；之后的调用会重新预览。执行压缩后（无论成功、无变化、busy 还是失败）也一样，下一次调用重新预览。
- 执行压缩的那次调用（预览后的下一步）会同步调用当前 agent 的压缩后端做一次强制缩减：**只有当前步骤保持原文**，更早历史被替换为摘要；回合继续，模型带着摘要继续任务。
- 上下文占用来自宿主 `ctx.tokenMeter`：有 provider 用量时以最近一次请求为锚，否则按固定启发式估算；没有该服务或测量失败时，预览会说明不可用，下一步的调用仍然执行压缩。
- 压缩后端解析顺序：智能体预设（preset）内隔离的 `compaction` 服务 → 宿主 `ctx.compaction`（宿主可回退）。都没有时工具对该 agent 隐藏。
- `handoff`（可选，≤2000 字符）：可以在**预览或执行**调用里传入。预览传入而执行省略时自动沿用；执行传入不同值时会覆盖预览，并在结果里附带 warning。以 `Resume:` 形式回显在成功结果里（首尾空白会被去掉），**不参与摘要**；适合写“下一步 / 必须保留的决策”。
- `focus`（可选，≤1000 字符）：同样可以在**预览或执行**调用里传入；预览值会被执行调用沿用，执行传入不同值时覆盖预览并附带 warning。它是摘要提示词补充，告诉这次压缩该重点保留/强调什么。**只有后端支持时才出现在工具参数里**（当前为 `compaction-basic`；其他后端不会暴露该参数）。通过 `llm/stream` 在压缩后端那次摘要请求末尾追加一段指导，不替换固定结构。
- 配置 `summaryInstruction`：部署级默认摘要指导，对该 agent 的每次 proactive 压缩生效（同样仅限支持的后端）。
- 系统提示词：默认在 order `500`（plan 之后）、`3100`（MCP/工具指导之后）、`5000`（工具 SDK 之前）、`10200`（persona 后缀之后）各追加一段 `promptInstruction`；静态文本，不破坏前缀缓存。`promptOrders` 可只保留部分位置做对比测试，建议从调试面板调整。

## 调试面板

右侧栏注册了一个 `Proactive compact` 页签（右侧栏 `+` → guide → Proactive compact；之后从页签栏打开）：

- 统计当前会话的调用数、预览数、执行数、错误数，以及每次调用的 turn/step、状态、上下文占比与备注（数据来自 Host 端 `proactiveCompact` session projection，跨重启保留）。
- 直接编辑 `promptInstruction` 与 `promptOrders`（四个预设位置勾选 + 自定义 order 逗号列表）；保存后由 DSH 设置服务写回 `cordis.patch.yml` 的 `proactive-compact` 配置。字段为 volatile，无需重启；order 变化从下一个模型步骤生效，内容变化从下一次提示词组装生效。
- 预览与执行传入的 handoff / focus 不一致时，执行值生效，结果带 `warning` 字段和 message 末尾的 `Warning:` 行。
- 没有安全范围时不会生成摘要；另一个压缩持锁时不等待。两种情况都可能已经修剪过超大工具结果，工具结果会如实说明。

## 返回值

工具返回结构化结果；`message` 只是由这些字段渲染出的模型可读文本：

| 字段 | 出现时机 | 含义 |
| --- | --- | --- |
| `status` | 总是 | `preview` / `compacted` / `unchanged` |
| `message` | 总是 | 模型看到的文本，由下列字段生成 |
| `usedTokens` | 预览且可测量 | 下一次请求的估算 token |
| `contextWindow` | 预览且路由报告窗口 | 上下文窗口 |
| `percent` | 预览且窗口已知 | `usedTokens / contextWindow` 的整数百分比 |
| `shadowedItems` | 压缩成功 | 被摘要替换的会话项数 |
| `shadowedTokens` | 压缩成功 | 被替换项的估算 token |
| `handoff` | 压缩成功且非空 | 实际使用的 Resume 备注（含预览沿用值） |
| `reason` | 未压缩 | `no-range`（无安全范围）或 `busy` |
| `warning` | 预览/执行参数冲突 | 执行值覆盖预览值的说明 |

预览测量不可用时 `usedTokens` / `contextWindow` / `percent` 缺失；路由不报窗口时 `contextWindow` / `percent` 缺失。

## 使用

由模型自行决定调用时机。

需要立即手动压缩时，仍可用内置 `/compact`。

## 安装

从 npm 安装：

```sh
dsh plugin --profile web add @gooftoken/dsh-proactive-compact
```

本地开发时也可以直接 link 本目录：`dsh plugin --profile web add /path/to/repo/packages/dsh-proactive-compact`。link 安装后改代码只需重新 build 并重启 DSH，不必重装。需要压缩后端：standard / ptc / minimal / cordis 默认挂载，自定义预设只要挂载 `compaction` 服务即可。

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 为 `false` 时不注册工具 |
| `summaryInstruction` | `''` | 部署级摘要指导，追加到支持的后端的每次 proactive 摘要请求 |
| `promptInstruction` | 强硬指令 | volatile；追加到系统提示词的模型可见指导，空字符串关闭；面板可编辑 |
| `promptOrders` | `[500, 3100, 5000, 10200]` | volatile；指导的插入位置，同一 order 只注册一次；面板可编辑 |

## 限制

- 第一次预览调用不生成摘要、不消耗摘要请求；预览若未在下一步确认会自动过期，之后需要重新预览；每次**实际生成摘要**消耗一次摘要请求。无安全范围 / busy 不生成摘要，但超大工具结果可能已被修剪。
- 通过压缩 seam 的 `context-overflow` 分支实现“低于阈值强制缩减”；该路径只保留当前步骤（及其平衡尾部），其余较早历史由摘要承载，摘要可能丢失细节。连续调用会叠加摘要。
- `focus` / `summaryInstruction` 依赖后端把摘要调用发到 `ctx.llm.stream` 且带 `purpose: 'compaction'`、`sessionId`（`compaction-basic` 满足）。自定义后端不满足时 `focus` 参数不会暴露，配置里的指导也不会生效。
- 摘要提示词只能**追加**指导；固定 Markdown 结构由后端保证，不能换成自定义模板。
- 压缩期间该工具调用会阻塞当前步骤；用户 Stop 会中止摘要请求，可见 surface 不会被摘要替换，但压缩事务与已发生的工具结果修剪仍记录在会话日志中，不回滚。
- 摘要 / 提交失败会作为工具错误返回（默认 `compaction-basic` 后端），重试会重新计费；自定义后端若不抛 `ManualCompactionError`，busy 会表现为普通错误。
- 仅 Host 端，无运行时 UI（仍有插件管理页）；自动压缩保持不变。

## 开发

```sh
pnpm install
pnpm run typecheck
pnpm run test:run
pnpm run build
pnpm run test:dist
```

## License

MIT
