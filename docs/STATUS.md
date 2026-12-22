# Modulo 现状（STATUS）

> 更新：2026-12-21（审计工作树 `audit/agent-review-1220`）。**一页；先读这个。**
> 本文只写「现在真实能做什么 / 不能做什么」，不写历史与愿景。定位正本是 [PRODUCT.md](PRODUCT.md)，
> 架构是 [ARCHITECTURE.md](ARCHITECTURE.md)，逐刀变更见 [LOOP-V2.md](design/LOOP-V2.md) 与
> [CHANGELOG.md](../CHANGELOG.md)。文中的判据与旧状态表（PRODUCT §1.2 等）**以本文为准**。

## 一句话

Modulo 是一个**本地优先的桌面工作台**（Tauri 桌面壳 + 网页版同源）：卡片式版面 + 可对话的
agent + 任务账本。**它是「通向通用 agent 的本地工作台」**——不是已经做成的「通用 agent 应用」：
能办事的范围仍主要是本机的 15 条内置工具加 MCP，没有网页 / 本地文件那类通用工具。

## 现在能做什么

**工作台 / 版面**

- 55 种卡片；12 列逻辑版面投影成 12 / 8 / 6 / 4 / 1 档；键盘可完成增 / 移 / 缩 / 切形态 / 删 / 撤销。
- 卡片可脱离成桌面浮窗；桌面端与网页端共用引擎（`@levango7/engine` 独立发布）。
- 数据在本机；没有账号、没有云同步。

**AI / agent loop**

- 任意 OpenAI 兼容 provider（可自填 base URL / key）；流式输出、thinking 档位。
- 支持原生 tool-calling 的 provider：**15 条内置工具**（摆卡、待办、记账、便签、记忆、资料、
  技能等，登记表 `src/vue/toolRegistry.ts`）+ MCP 动态工具（`mcp_list_tools` / `mcp_call`）。
  写操作逐次确认；MCP 另有系统原生确认框。
- 不支持工具的 provider 走 `@@act` 文本动作协议（不注入两套协议）。
- 工具轮上限 **12**；到上限会再发一次不带工具的收尾总结请求，任务记 `failed` 并提示「继续任务」。
- 工具结果回灌：内存里的 turns 带工具状态的轮次 → 标准 `assistant.tool_calls` + `role:"tool"`
  （`applyNativeToolProtocol`，kept ↔ done turns 对齐）。
- 工具幂等：同 `(round, call id)` + 恢复继承来的同名同参数签名键（`sig:`）命中就跳过执行；
  同一 run 内同名同参数的重复调用**照常执行**（评估集的连续 `context_read{}` 依赖这一点）。
- 任务账本：目标 / 运行 / 工具轨迹 / 计划 / 用量 / 验收 / 运行标签；任务页可回看。
- 上下文：`contextWindow` / `maxOutputTokens` 配置 + token-aware 裁剪；用量事件入 `TaskRun.usage`
  与本地月度台账。
- 流式健壮性：SSE 流内错误帧不再吞；**空闲读超时 120s**（`aiStreamIdleMs`，只包住等下一块，不设整场
  超时）；**429 / 5xx 在读流前退避重试 2 次**（500ms / 1000ms，失败不重发，避免重复工具调用）。
- 任务中途崩溃的 **checkpoint**：`TaskRun.checkpoint = { round, pending, at }`（待回灌的工具结果行）。
  任务页 / `resumePrompt` 会提示「上次停在工具循环第 N 轮，有 M 条工具结果没回灌」。
  用户点「继续任务」发一句后，新 run 的首条 user 文本会带上这些 pending 结果（**文本提示**），
  并把上一 run 的 `executedCalls`（含 `sig:` 键）继承给新 run。
- 后台调度：cron / workflow 触发走同一个后台 agent 宿主（有自己的 turns / 会话 / 任务）；
  后台队列串行（并发 1）、起跑前等前台空闲；后台待审批显示在任务页 + 侧栏 / 侧坞角标，
  等 5 分钟没人处理按拒绝收尾。workflow 一整条是一条 task，每步一条 run 带 `label`。
- 对话历史：`ai/history.json` 由 Rust 单写，最多 **200 条对话 / 每对话 500 条消息 / 32 MiB**；
  坏档会改名 `history.corrupt-<ts>.json` 留档后按空历史继续；能逐条抢救的坏条目只丢那一条。

## 现在不能做 / 明确边界

- **不是「通用 agent」**：没有网页读取、没有本地文件读写、没有 shell；只有 15 条内置工具 + MCP。
- **标准工具消息只在内存 turns 带 `tools` 时生效**：刷新 / 历史回填的 turns 没有工具状态，历史里
  只留投影出来的 `（工具结果）…` 文本；`HistoryMsg` 不存 `tool_calls`，不能回放。
- **checkpoint 恢复不是回放 `tool_calls`**：pending 是 `toolResultLine` 文本；要用户手动「继续任务」，
  不会自动续跑；旧 checkpoint 不过期；只带紧邻上一 run 的幂等键 / 信号。
- **语义级幂等只覆盖「恢复时继承自上一 run」的 `sig:` 键**：模型新起的同名同参调用只有当上一 run
  成功过同签名才跳过；更早 run 不带；32 位 hash 碰撞理论存在。
- **任务状态机只有四态**：running / done / failed / cancelled —— 没有 queued / paused /
  awaiting_approval；队列（`taskQueue`）是内存里的，不落盘、失败不自动重试。
- **审批只在应用内**（本地 JS 写路径过前端审批；MCP 有系统原生框）；**没有 OS 沙箱**，没有配置级
  env 通道 —— 不要宣称「绕过 UI 无效」。
- MCP 外部结果只在任务轨迹里存单行摘要（≤160 字），不存正文（本地内置工具存完整正文）；
  外部 MCP 工具的结果只在本会话内可用。
- **历史坏档没有 UI 提示 / 恢复入口**：用户只会看到历史变空（文件已改名留档）；trim 丢掉的最旧
  消息没有摘要；写后超 32 MiB 没有硬拦（靠条数上限约束）。
- 任务页的「继续任务」只是把 `resumePrompt` 填进输入框，仍要用户点发送。
- **Windows 安装包没有 Authenticode 签名**（SmartScreen 会提示未知发布者；更新包另有 minisign）。
- 桌面自检探针不在 CI 跑（release 前本机门禁）；E2E 在 CI 跑（本审计工作树本机未跑）。
- 文档漂移未尽：PRODUCT §1.2 的判据状态表停在 2026-12-03，ARCHITECTURE 开头仍是 layout-first
  旧定位（已加指针，正文未重写）；`docs/AGENT-COORD.md` 是给多 agent 并行用的作业面，不是入门材料。

## 验证现状（2026-12-21，本审计工作树）

- `npx vitest run`：**3368 通过 / 2 跳过**（3370 条 / 181 文件）；`typecheck` / `build` 绿；
  `npx vitest run --coverage` 全量 exit 0（All files 98.01% statements / 95.45% branches）。
- 覆盖率地板（branch）：agentTurn 90（实测 91.07）、agentForeground 79（79.68）、
  agentLane 83（83.83）；tasks / useTasks / aiChat 等锁 100。
- `node scripts/net-policy-check.mjs`：65/65。
- **Rust**：本机没有可用的 Tauri 全量编译环境 —— 只把 ai/protocol.rs、tools.rs、request.rs 等纯模块
  在 mini-crate 里跑过单测（37 passed，2 个 URL 用例因 net 是桩失败）；history.rs / net_policy.rs /
  openai_compat.rs 只过了 rustfmt。CI 的 Windows desktop job 才跑 cargo fmt / clippy / test。
- 未跑 E2E（本机无 Chrome/Tauri 运行环境）；CI 有（2026-12-22 二跑：3 条 Loop v2 前的旧断言已
  按标准工具消息协议改，等三跑；desktop 的 cargo test 1 条 history 单测也同日修）。
- **Rust 依赖安全**：2026-12-22 `cargo update`（255 个包）+ **sherpa-onnx 1.13.8 → 2.0.4**
  （sherpa-onnx-sys 2.0.4 改依赖 zip ^9，zip 2.6.1 → 9.10.0）：有公告的包 **21 → 4 → 3**
  （只剩 zbus_names / zvariant / zvariant_derive 的 3 条 **unmaintained 警告**，不是漏洞；记在
  `src-tauri/.cargo/audit.toml` 的 ignore）。cargo-audit 0.23 本机 **exit 0**，无 vulnerabilities；
  CI 新增 `audit` job（job 数 5），ci.yml 的预编译库版本 + sha256 同步到 2.0.4。
  **未跑 cargo test / cargo build**（本机仍无 Tauri 编译环境）—— 2.0.4 的 API / 归档文件兼容性
  待 CI Windows desktop job 验证（2026-12-22 首跑：sherpa 2.0.4 已被 clippy 阶段编译通过，
  clippy/cargo test（280）/E2E（249）已过；三跑只剩 Tauri npm 包与 Rust crate minor 对齐
  与 Rust 测试数 facts 已改、待四跑）；不兼容要回退该升级。SBOM：`npm run sbom` →
  `sbom/modulo.cdx.json`（CycloneDX 1.5，767 组件：npm 148 / cargo 619）。

## 读哪几篇

1. 本文（现状 / 边界）
2. [PRODUCT.md](PRODUCT.md)（定位正本；注意 2026-12-03 的旧状态表）
3. [ARCHITECTURE.md](ARCHITECTURE.md)（引擎 / 架构；开头旧定位）
4. [design/LOOP-V2.md](design/LOOP-V2.md)（agent loop 逐刀设计与边界）
5. [CHANGELOG.md](../CHANGELOG.md)（逐刀变更）
