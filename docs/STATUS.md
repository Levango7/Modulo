# Modulo 现状（STATUS）

> 更新：2027-01-02（master `6effaf2`，F-64 收口后）。**一页；先读这个。**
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
- 本地写路径：记忆、资料、技能、MCP 配置、AI 设置、任务队列的 `enqueue` / `remove` / `takeNext`，
  提醒文档 `modulo.reminders.v1`、工作流文档 `modulo.workflow.v1`、定时任务文档
  `modulo.cron.v1`（tasks + runs + day/fired/missed）、外观文档 `modulo.appearance.v1`
  （skin / mode / accent）、任务账本 `modulo.tasks.v1`（整份任务数组）、壳偏好
  `modulo.shell.v1`（hideOnClose + summon / ontop 键位）、方案册 `modulo.schemes.v1`
  （整份方案册信封）以及版面 `modulo.layout.v1`（整份版面信封）已下沉 Rust 命令
  （F-36..F-45、F-48、F-52、F-53、F-54、F-56、F-57；F-43 修复 #515 的 `contextWindow` / `maxOutputTokens` 在 AI 设置保存时被丢弃；
  F-44 顺手修设置面板时间输入 `@change` 未传事件而从未写入设置的缺陷；F-45 工作流写走
  `workflow_save`；F-48 定时任务写走 `cron_save`，业务拒收 / id 生成 / `clipRunError` 隐私收窄 /
  `clipRunText` 截断仍在 TS，NFKC 去重归一化未在 Rust 复刻；F-52 外观写走 `appearance_save`，
  非法字段回退默认，DOM 应用与首屏防闪脚本仍在前端；F-53 任务账本写走 `tasks_save`，状态机 /
  业务拒收仍在 TS；F-54 壳偏好写走 `shell_prefs_save`，快捷键注册 / 校验仍走 `set_shortcut`；
  F-56 方案册写走 `schemes_save`，信封清洗 / 上限 24，items 模块级深清洗与方案操作语义仍在 TS；
  F-57 版面写走 `layout_save`，信封清洗 / cols 归一，items / rows 深清洗与版面操作语义仍在 TS）；
  web 端保留同形本地实现，队列的 `paused` 状态仍不落盘。
- 成本控制：全局 / 月度 / 任务级 token 预算与费用估算（F-34）；用量随历史落盘。
- 不支持工具的 provider 走 `@@act` 文本动作协议（不注入两套协议）。
- 工具轮上限 **12**；到上限会再发一次不带工具的收尾总结请求，任务记 `failed` 并提示「继续任务」。
- 工具结果回灌：内存里的 turns 带工具状态的轮次 → 标准 `assistant.tool_calls` + `role:"tool"`
  （`applyNativeToolProtocol`，kept ↔ done turns 对齐）；**F-58** 起工具调用 / 步骤 / 结果随
  `history.json` 落盘（`tool_steps` 只走 IPC→历史，**不发进 provider 请求体**），刷新 / 点开
  会话后 `turnsFromHistory` 恢复工具时间线与 `tools` 状态，再发消息仍能重建标准工具协议；
  旧档没有工具字段照旧当普通 user/assistant 文本气泡。
- 工具幂等：同 `(round, call id)` + 恢复继承来的同名同参数签名键（`sig:`）命中就跳过执行；
  同一 run 内同名同参数的重复调用**照常执行**（评估集的连续 `context_read{}` 依赖这一点）。
  **F-62**：`sig:` 键从任务**所有更早 run** 收集（不再要求有 checkpoint / 不只看紧邻上一 run），
  新签名用双 32 位（约 64 位）hash，旧 32 位签名键仍可匹配。
- 任务账本：目标 / 运行 / 工具轨迹 / 计划 / 用量 / 验收 / 运行标签；任务页可回看。
- 上下文：`contextWindow` / `maxOutputTokens` 配置 + token-aware 裁剪；用量事件入 `TaskRun.usage`
  与本地月度台账。
- 流式健壮性：SSE 流内错误帧不再吞；**空闲读超时 120s**（`aiStreamIdleMs`，只包住等下一块，不设整场
  超时）；**429 / 5xx 在读流前退避重试 2 次**（500ms / 1000ms，失败不重发，避免重复工具调用）。
- 任务中途崩溃的 **checkpoint**：`TaskRun.checkpoint = { round, pending, at }`（待回灌的工具结果行）。
  任务页 / `resumePrompt` 会提示「上次停在工具循环第 N 轮，有 M 条工具结果没回灌」。
  用户点「继续任务」发一句后，新 run 的首条 user 文本会带上这些 pending 结果（**文本提示**），
  并把上一 run 的 `executedCalls`（含 `sig:` 键）继承给新 run。
  **F-63**：checkpoint 恢复文本与继续任务草稿标注记录年龄；超过 24h 加「可能已过期、先用只读工具核对现状」
  提示（不自动过期 / 不丢弃，仍要用户手动继续）。
- 后台调度：cron / workflow 触发走同一个后台 agent 宿主（有自己的 turns / 会话 / 任务）；
  后台队列串行（并发 1）、起跑前等前台空闲；后台待审批显示在任务页 + 侧栏 / 侧坞角标，
  等 5 分钟没人处理按拒绝收尾。workflow 一整条是一条 task，每步一条 run 带 `label`。
- 对话历史：`ai/history.json` 由 Rust 单写，最多 **200 条对话 / 每对话 500 条消息 / 32 MiB**；
  坏档会改名 `history.corrupt-<ts>.json` 留档后按空历史继续；能逐条抢救的坏条目只丢那一条。
  **F-47**：坏档留档会在顶部提示条列出，可「尝试恢复」（能解析则按 id 合并且当前优先）或「导出原文」；
  坏 JSON 无法自动恢复时如实报错。**F-64**：因 500 条上限被裁掉的旧消息累计条数写入 `trimmed`，
  打开这类会话时提示省略条数（不生成内容摘要）。

## 现在不能做 / 明确边界

- **不是「通用 agent」**：没有网页读取、没有本地文件读写、没有 shell；只有 15 条内置工具 + MCP。
- **checkpoint 恢复不是回放 `tool_calls`**：pending 是 `toolResultLine` 文本；要用户手动「继续任务」，
  不会自动续跑；旧 checkpoint 不过期（F-63：超过 24h 仅提示可能已过期，不自动丢弃）；
  `(round,id)` 调用键只在上一 run 有 checkpoint 时继承。
- **语义级幂等边界**（F-62）：`sig:` 键从任务所有更早 run 继承（新签名约 64 位，兼容旧 32 位），
  只在本任务内且新 run 首轮是用户输入时收集；跨任务不共享；同一 run 内同名同参仍照常执行。
- **任务状态机只有四态**：running / done / failed / cancelled —— 没有 queued / paused /
  awaiting_approval；任务队列 `modulo.taskqueue.v1` 已落盘（FIFO、上限 5 条、单条 4000 码点），
  但 `paused` / `manualPaused` 仍不落盘，失败不自动重试。
- **没有通用 OS 沙箱**：本地 JS 写路径过前端审批，MCP 另有系统原生确认框；MCP 子进程在 Windows
  用 Job Object 收容并限制活动进程 64 / 作业内存 2 GiB（非 Windows fail closed）。MCP server 可配
  显式 `env`（KEY=VALUE，≤16 项、禁 `NODE_OPTIONS`），但没有文件系统 / 网络 / 令牌隔离 —— 不要宣称
  「绕过 UI 无效」。
- MCP 外部结果只在任务轨迹里存单行摘要（≤160 字），不存正文（本地内置工具存完整正文）；
  外部 MCP 工具的结果只在本会话内可用。
- **历史坏档已有提示 / 恢复入口，但不是万能恢复**（F-47）：顶部提示条列出留档，可「尝试恢复」
  （能解析则按 id 合并，当前优先）或「导出原文」；完全坏掉的 JSON 只能导出后手工抢救；trim
  丢掉的最旧消息没有内容摘要（**F-64**：累计省略条数落盘，打开会话时提示「更早的 N 条消息已被省略」）；
  写前已有 32 MiB 硬闸（F-50：超限拒绝写入并保留旧档）；**F-55**：写盘
  失败先发非终止 `warning` 事件再发 `done`，前台对话坞提示条显示原因（回复仍照常完成）；后台
  cron / workflow / 只读 lane 通道尚未接提示条，仍只在 stderr 留日志。
- **定时任务写路径已下沉 Rust，但不是完整迁移**（F-48）：`modulo.cron.v1` 的整份落盘走
  `cron_save`（结构清洗 / 上限 / 原子写），但 `addTask` / `removeTask` / `setTaskEnabled` 的
  业务拒收文案与 id 生成仍在 TS `cron.ts`；错误文本的 URL / 路径隐私收窄仍在 TS `clipRunError`
  （Rust 只做 300 码点截断与占位兜底）；`slotPrompt` 的 NFKC 归一化未在 Rust 复刻（只剥离零宽
  字符）；运行结果 `clipRunText` 截断仍在 TS；通用 `write_doc` 仍保留，web 端不走 Rust。
- **外观写路径已下沉 Rust，但不是完整迁移**（F-52）：`modulo.appearance.v1` 的整份落盘走
  `appearance_save`（skin / mode / accent 同口径校验 + 非法字段回退默认 + 原子写），但 DOM 应用、
  首屏防闪脚本与外观选择器仍在 TS / `index.html`；通用 `write_doc` 仍保留，web 端仍走 localStorage，
  写入失败经 `storage.error` 提示。
- **任务账本写路径已下沉 Rust，但不是完整迁移**（F-53）：`modulo.tasks.v1` 的整份任务数组落盘走
  `tasks_save`（任务 / runs / 工具轨迹 / 计划 / 产物 / 更正 / 用量 / 核验 / 验收条件同口径清洗 +
  排序封顶 + 原子写），但状态机（start / settle / reopen / record*）与业务拒收仍在 TS
  `tasks.ts` / `useTasks.ts`；通用 `write_doc` 仍保留，web 端仍走 localStorage，写入失败经
  `storage.error` 提示。
- **壳偏好写路径已下沉 Rust，但不是完整迁移**（F-54）：`modulo.shell.v1` 的整份偏好落盘走
  `shell_prefs_save`（hideOnClose + summon / ontop 键位，缺省不写键、空串保留、原子写），但快捷键
  注册 / 失败回滚 / 键位校验仍走桌面壳既有 `set_shortcut` / `global_shortcuts`；通用 `write_doc`
  仍保留，web 端仍走 localStorage，写入失败经 `storage.error` 提示。
- **方案册写路径已下沉 Rust，但不是完整迁移**（F-56）：`modulo.schemes.v1` 的整份方案册信封落盘走
  `schemes_save`（按 `parseBook` 同口径清洗信封并按 `MAX_SCHEMES=24` 封顶 + 原子写），但 items 的
  模块级深清洗依赖前端模块注册表，仍由 TS `parseBook` 在读取 / 权威回填时负责；方案的新建 / 改名 /
  排序 / 合并等操作语义仍在引擎与 `useSchemes`；通用 `write_doc` 仍保留，web 端仍走 localStorage，
  写入失败经 `storage.error` 提示。
- **版面写路径已下沉 Rust，但不是完整迁移**（F-57）：`modulo.layout.v1` 的整份版面信封落盘走
  `layout_save`（schemaVersion / cols 归一、items 数组透传、非空 rows 透传、原子写；顶层非法拒绝写入），
  但 items 的模块级清洗（模块注册表 / 几何 / 重叠消解）与 rows / stash 深清洗仍由 TS `parseLayout`
  在读取 / 权威回填时负责；增删移缩 / 撤销 / 模板 / 方案切换语义仍在引擎与 `store` / `useSchemes`；
  启动迁移 / legacy 迁移写回仍走通用 storage；通用 `write_doc` 仍保留，web 端仍走 localStorage，
  写入失败经 `storage.error` 提示；桥写发起时经 `onWritten` 记 `modulo.sync.v1` 版面段写戳。
- **桌面桥写已补同步写戳**（F-59）：外观（`appearance_save`）与方案册（`schemes_save`）的桥写与 F-57
  版面同口径，在发起时经 `onWritten` 同步记 `modulo.sync.v1` 对应段写戳（web 仍由 `storage.set`
  包装器记）；只修同步写戳，不改合并裁决 / 传输 / 各域落盘语义。
- **工具历史回放不是审批恢复**（F-58）：`history.json` 保留 assistant 的 `tool_calls` / `tool_steps`
  与投影的 `（工具结果）` user 消息（带 `tool_call_id`），刷新后可重放为标准工具协议，但 pending/running
  的历史步骤统一收敛成失败（不恢复审批按钮 / 不自动重跑）；MCP 外部结果正文仍不落历史（只有摘要）；
  旧档没有 `toolSteps` 的会话仍按普通文本气泡显示，无法还原工具时间线。
- 任务页的「继续任务」只是把 `resumePrompt` 填进输入框，仍要用户点发送。
- **Windows 安装包没有 Authenticode 签名**（SmartScreen 会提示未知发布者；更新包另有 minisign）。
- 桌面自检探针不在 CI 跑（release 前本机门禁）；E2E 在 CI 跑（2026-12-31 master CI 265 条通过）。
- 文档口径已于 F-51 对齐：PRODUCT §1.2 状态表同步到 2026-12-29、ARCHITECTURE 开头改为引擎层口径并保留历史注；`docs/AGENT-COORD.md` 是给多 agent 并行用的作业面，不是入门材料（F-52 / F-53 / F-54 / F-55 / F-56 / F-57 / F-58 / F-59 继续同步说明）。

## 验证现状（2027-01-02，master `6effaf2`）

- F-64 收口后的 master push run `53233846143` 全绿（verify / 桌面壳 / cargo audit；release / web 按设计 skipped；CodeQL `53233846171` success）。
- `verify`：typecheck、单测 **3474 条 / 184 文件**（3473 passed + 1 skipped）、E2E **265 条**、受测层分支覆盖 **95.72%**、
  构建 **JS 871.91 kB**、**CSS 216.90 kB**、docs-check、SBOM、拖拽预算、发布点门禁通过。
- `桌面壳`：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`
  （**351 条**，另有 2 条 `#[ignore]`）、`tauri build --no-bundle`、织布机运行时冒烟通过。
- `cargo audit`（2026-12-28 F-46 + 2026-12-30 F-54）：zbus 6.8 → 6.9 修复 6.x 链；F-54 再修
  2026-12-29 新通告 `RUSTSEC-2026-0740`（zbus 5.19.0 / 6.9.0）与 `RUSTSEC-2026-0741`
  （zvariant 5.15.1）：zbus 6.9 → **6.10.0**、zbus 5.19.0 → **5.19.2**、zvariant 5.15.1 →
  **5.15.2**（连同 zbus_macros / zbus_utils / zvariant_utils / zocket / zruntime 随锁升级）。
  残留 `RUSTSEC-2026-0724` 只在 Linux 专属的 zbus 5.19 链（tauri-plugin-notification /
  keyring→secret-service，Windows NSIS 不编译），已连同既有 3 条 zbus `unmaintained` 一并
  审阅豁免（见 `src-tauri/.cargo/audit.toml`，含移除条件）。
- 本机没有可直接编译 Tauri 的 Rust 工具链，Rust 编译 / clippy / 打包以 CI Windows desktop job
  为准；数字以本节的当前快照与 `docs/ARCHITECTURE.md` 的 facts 行为准。

## 读哪几篇

1. 本文（现状 / 边界）
2. [PRODUCT.md](PRODUCT.md)（定位正本；§1.2 状态表已按 F-51 对齐）
3. [ARCHITECTURE.md](ARCHITECTURE.md)（引擎 / 架构）
4. [design/LOOP-V2.md](design/LOOP-V2.md)（agent loop 逐刀设计与边界）
5. [CHANGELOG.md](../CHANGELOG.md)（逐刀变更）
