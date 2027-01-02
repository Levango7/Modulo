# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。

> **关于标题里没有版本号的那些「批次」段**：它们写于开发当时，早期曾以「未发布」作标题。
> **内容均已随对应版本发布**（依据：`docs/CARD-CATALOG.md` 的「状态」段逐批标了 ✅ 已交付；
> 批次四见 0.5.0 的标题「批次四全部落地」）。2026-10-07 把「未发布」前缀去掉 ——
> 留着它会让读者以为有没发出去的改动。**版本摘要一律以 `## x.y.z` 段为准**，
> 「批次」段保留是因为每批的实现取舍写得比版本摘要细。

## 未发布

### F-17 B / F-29：MCP 原生确认框加固（2027-01-02）

- `safe_display` 补全对控制符（Cc）、bidi 控制 / 隔离符、零宽等不可见格式符（Cf）与行 / 段分隔符（Zl/Zp）的清洗，覆盖 `U+061C`、`U+200B–U+200F`、`U+2060–U+206F`、`U+FEFF`、`U+00AD` 等。
- 命令行预览按 Windows 参数规则加引号，保留参数边界；调用确认与列工具确认都说明命令行 160 码点的截断规则（调用确认另有参数摘要 240 码点）。
- `mcp_call` / `mcp_list_tools` 将主窗口 HWND 传给 `MessageBoxW` 作为 owner，避免确认框被应用自身盖住；取不到主窗口时退回无 owner。
- 新增 `client_confirm_tests.rs` 6 条单测（字符清洗 / 参数引号 / 截断 / 参数摘要 / 两种确认文案）。

### F-64 历史裁剪透明提示（2027-01-02）

- `history.rs` 的 `Conversation` 累计记录因 500 条上限被裁掉的旧消息条数 `trimmed`（旧档缺省 0、
  不写空键）；`ai_history_get` 返回 `trimmed`；前端 `useAiSessions` 透传，`agentForeground` 载入
  被裁剪会话时在 notice 提示「更早的 N 条消息已因历史上限（每条对话 500 条）被省略（不生成内容摘要）」。
- 测试：Rust trim 用例补 `trimmed` 累计 / 幂等断言；`useAiSessions.test.ts` +1、`agentForeground.test.ts` +1；
  STATUS 边界与 ARCHITECTURE §12.208 同步。

### 修 CI：zbus 升 5.19.3 / 6.12.0 —— 处置 RUSTSEC-2026-0752（2027-01-02）

- cargo audit 新通告 RUSTSEC-2026-0752（zbus 死锁 DoS，CVSS 5.5 MEDIUM；patched：
  `^5.19.3` / `>=6.12.0`），lock 里两份 zbus 各命中 1：`5.19.2`（← secret-service 5.2.0 /
  tauri-plugin-notification 2.8.1 / zbus-secret-service-keyring-store 1.0.1）与
  `6.10.0`（← ashpd 0.14.3 / notify-rust 4.19.1）——#585 合入后 audit job 转红的直接原因。
- `cargo update` 双线精确升级：`5.19.2 → 5.19.3`（连带 zbus_macros 同步）与
  `6.10.0 → 6.12.0`（连带 zbus_macros 6.11.0→6.12.0、zbus_utils 6.2.1→6.3.0；
  zocket 0.2.1 因 6.12.0 单引用 0.3.0 而被移除）；另 1 处 cssparser-macros 的 syn 消歧行
  由 cargo 重分配（requirement `>=2,<4`，两版本均满足，lock 由 cargo 生成保证自洽）。
- 本地验证：`cargo tree --locked` 全量通过（CI `--locked` 构建的等价判据）；
  audit 修复以 CI cargo audit job 为最终判据。

### F-63 checkpoint 年龄标注与过期提示（2027-01-02）

- `tasks.ts` 新增 `checkpointAge(at, nowMs)`；`checkpointRestoreText` / `resumePrompt` 标注 checkpoint
  记录年龄，超过 24 小时提示「可能已过期，先用只读工具核对当前状态」（仍不自动过期 / 不自动丢弃 /
  仍需用户手动继续）；缺失或坏 `at` 给「记录时间未知」。
- 测试：`tasks.test.ts` +2（年龄分档与坏时间；新鲜/过期恢复文案与继续草稿）；STATUS 边界与
  ARCHITECTURE §12.207 同步。


### 修 CI：Dependabot 忽略 typescript 7.x —— vue-tsc 生态还没跟上（2027-01-01）

- #541（根 `typescript ~6.0.2 → 7.1.2`）/ #533（packages/engine 同 bump）两条 dependabot PR
  CI 全红：`vue-tsc@3.4.4` 的 @volar 链 peer 钉 `typescript < 7`，而 TS 7 是原生编译器、
  包内不再导出 `./lib/tsc`，`vue-tsc` 一跑就 `ERR_PACKAGE_PATH_NOT_EXPORTED`（#533 还缺根
  lock 同步，`npm ci` 那步就红）。两条 PR 关闭不合并；等 volar 宣布支持 TS 7 再升。
- `.github/dependabot.yml` 的两个 npm 段（根 / packages/engine）各加
  `ignore: typescript 7.x`，weekly 计划不再每周重开同一批红 PR。

### F-62 语义级幂等跨 run 继承 + 64 位签名（2027-01-01）

- `tools` 语义级幂等 `sig:` 键从任务全部更早 run 收集（不再只看紧邻上一 run / 不再要求存在
  checkpoint）；`agentTurn` 新 run 首轮用户输入时合并所有更早 run 的 `sig:` 键，工具执行前命中
  即跳过 `runStep`。
- `toolCallSigKey` 由 32 位单 hash 升为双 32 位（约 64 位）签名；`toolCallLegacySigKey` 保留旧
  32 位键形态并在幂等判定里兼容匹配，升级前落盘的 `sig:` 键仍命中；`(round,id)` 调用键继承口径
  不变，同一 run 内同名同参仍照常执行。
- 测试：`tasks.test.ts` 增加新旧签名格式 / 键序无关断言；`agentTurn.test.ts` +2（较早 run 的
  签名无 checkpoint 也命中、旧 32 位键兼容）；STATUS 边界与 ARCHITECTURE §12.206 同步。

## 0.8.17（2027-01-01）—— 执行纵深：Loop v2 十八刀、写路径下沉 Rust、历史可回放

这一版把 agent 执行面从「能跑」推到「可恢复、可计量、可追溯」：Loop v2 十八刀补齐轮次预算、
run.rounds 落账、工具调用幂等键、调度统一四小步、完整 checkpoint、跨 run 幂等继承与标准工具
消息协议（第 1–18 刀），并加 429 / 5xx 指数退避重试与流式空闲读超时；上下文预算 v2、用量计量
v1、用量台账 v3 与全局 / 月度 / 任务级预算（F-31~F-34）让每次调用可计量、可封顶；本地写路径
自 F-36 起分域下沉 Rust（记忆 / 资料 / 技能 / MCP 配置 / AI 设置 / 串行队列 / 提醒 / 工作流 /
定时任务 / 外观 / 任务账本 / 壳偏好 / 方案册 / 版面，至 F-57），F-58 把历史工具调用与结果
持久化并支持刷新回放，F-59 补齐桌面桥写同步写戳；MCP 侧列工具也过原生确认、子进程加作业对象
收容与环境变量收紧（F-29 / F-30 / F-35 / F-39 / F-40）；历史写入加 32 MiB 硬闸与坏档恢复入口
（F-47 / F-50 / F-55），F-49 清掉 Dependabot 积压、F-46 处置 zbus 通告并完成审计整改 P2 系列；
验收面补 F-19 / F-20 任务级验收与自动纠正、F-21~F-28 产物模型与修订链、E1 本地评估集与
Harness Verify，组件层 E2E 扩到三批（MCP 配置 / 定时任务 / 工作流），外观落雾璃皮肤。
判据 ①② 仍成立，③④ 仍部分成立 —— 本版不含本机文件 / 命令 / 外网工具。

### F-59 桌面桥写补齐同步写戳（外观 / 方案册）（2026-12-31）

- 修 F-52 / F-56 留下的同步写戳缺口：桌面端外观 `appearance_save` / 方案册 `schemes_save` 桥写绕过
  `storage.set`，导致 `watchSectionWrites` 收不到写、`modulo.sync.v1` 的 `settings` / `schemes`
  段戳停留在旧值；`useAppearance` / `useSchemes` 新增 `onWritten` 选项，在桥写发起时以快照 JSON
  同步记戳（与 F-57 版面 `createLayoutStore.onWritten` 同口径）；`App.vue` 提前注入 `syncStore`
  并接线 `syncStore.recordWrite(APPEARANCE_KEY / SCHEMES_KEY, value)`；web 本地写仍由 storage 包装器
  记戳，不重复回调。
- 测试：`useAppearance.test.ts` / `useSchemesBridge.test.ts` 在已有用例内补 `onWritten` 断言（桥写
  同步回调、快照 JSON 正确、无桥本地写不调）；`settings-ia.spec.ts` 给已有外观 / 方案册 / 版面三条
  桥写 E2E 补 `modulo.sync.v1` 的 `stamps.settings` / `stamps.schemes` / `stamps.layout` 存在断言
  （不新增 it）。单测仍 **3468 条 / 184 文件**、E2E **265 条**、覆盖 **95.71%**、Rust **351 条**；
  本机 `build` **JS 869.40 kB**、CSS **216.90 kB**（facts 仍取 870.0 kB，±1 kB 容差）；
  `typecheck` / `docs:check` / `cmd-surface`（92/92/73）通过；ARCHITECTURE §12.205 同步。
- 边界：只补同步写戳；不改 `planMerge` / 同步传输 / 合并裁决 / 各域落盘语义；cardData 等仍走
  `storage.set` 的键由原包装器记戳。

### F-57 版面域写路径下沉 Rust（2026-12-31）

- 版面 `modulo.layout.v1` 的整份落盘下沉到 Rust `layout_save`（`src-tauri/src/ai/layout.rs` +
  4 条 Rust 单测）：按 `parseLayout` 同口径清洗信封（schemaVersion 归一 1、cols 为正数时
  `min(cols, 12)` 否则 12、items 必须数组原样透传、rows 非空数组透传否则省略、其它顶层字段
  丢弃），顶层非法结构返回 Err 且不写盘；经 `storage::write_doc_raw` 原子落盘并返回权威文档。
- 前端 `createLayoutStore` 新增 `bridge` / `onWriteError` / `onWritten`、`LAYOUT_KEY` /
  `LayoutBridge` / 字面 invoke `tauriLayoutBridge`、`cleanAuthoritativeLayout`、串行写链 +
  仅最新权威回填；启动默认版面、`apply`、`undo` / `redo` 与 `importJson` 全部走同一
  `persist()`；`main.ts` 按桌面注入并经 `onWritten` 把快照记进
  `syncStore.recordWrite('modulo.layout.v1', …)`（同步写戳不再依赖 `storage.set` 包装器命中）；
  web / 单测保留本地同步 `storage.set`。`tauri-stub.js` 同形 `layout_save`；新增
  `useLayoutBridge.test.ts` +4；`settings-ia.spec.ts` +1 断言切模板走 `layout_save` 且不经
  `write_doc`。
- 测试/数字：Rust 341 → **345**；TS 单测 3461 → **3465 条 / 184 文件**（3464 passed + 1 skipped）；
  E2E 263 → **264**；coverage 95.68% 不变；构建 **JS 868.7 kB**、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` / `cmd-surface`（92/92/73）通过；ARCHITECTURE §12.204 同步。
- 边界：Rust 只做版面信封清洗 / 原子落盘，items / rows 的模块级深清洗与增删移缩 / 撤销 / 模板 /
  方案切换语义仍在 TS `parseLayout` / 引擎 / `store` / `useSchemes`；启动迁移写回仍走通用
  storage；通用 `write_doc` 仍保留，web 端仍走 localStorage；不改同步合并语义，不宣称
  「绕过 UI 无效」或判据④完整成立。
### F-58 历史工具调用与结果持久化 + 刷新回放（2026-12-31）

- 历史 `history.json` 增量保留标准工具协议：`HistoryMsg` 新增可选 `tool_calls` / `tool_call_id` /
  `tool_steps`（`skip_serializing_if`，旧档兼容）；`history_view` 把 `role:"tool"` 投影成
  `user` +「（工具结果）」前缀并保留 call id，assistant 保留 `tool_calls` / `tool_steps`。
  `Msg.tool_steps` 采用 `#[serde(default, skip_serializing)]` —— 只走 IPC → 历史落盘，
  **不序列化进 provider 请求体**（Rust 序列化单测钉住）。
- `merge_messages` 重写：工具续轮从最后一条真 user 起接、不把投影工具结果当边界；已有末尾
  assistant 遇工具续轮时对齐并替换为带 `tool_calls` / `tool_steps` 的同一 assistant
  （覆盖「首轮有开场白 + 工具调用」），不重复 user / assistant、保留全部工具结果与后续回复。
- 前端 `aiChat.ts`：`applyNativeToolProtocol` 带 `tool_steps`；新增 `historyToolSteps` 清洗
  （最多 64 步 / id 去重 / 坏值丢弃 / pending·running 收敛失败 / source 只认 builtin·mcp）与
  `turnsFromHistory` 工具回放（恢复 `tools` 状态，合并连续投影工具结果为一条合成
  `toolResultText` user 轮；旧档无 `toolSteps` 走原逻辑）。
- `tauri-stub.js` 同形投影并暴露 `__STUB_AI_LAST_MSGS_RAW__`；测试：Rust +6（history +5 /
  protocol +1）、TS `aiChat.test.ts` +3、E2E `chat-dock.spec.ts` +1。
- 测试/数字：Rust 341 → **347**；TS 单测 3461 → **3464 条 / 183 文件**（3463 passed + 1 skipped）；
  E2E 263 → **264**；分支覆盖 **95.71%**；构建 **JS 869.7 kB**、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` 通过；ARCHITECTURE §12.203 同步。
- 边界：审批状态不跨重启保留（pending/running 收敛为失败、不摆审批按钮）；工具执行仍由前端
  `runToolPhase` 负责；MCP 外部结果正文仍不落历史（仅摘要）；不改 provider 请求协议。

### F-56 方案册域写路径下沉 Rust（2026-12-31）

- 方案册 `modulo.schemes.v1` 的整份落盘下沉到 Rust `schemes_save`（`src-tauri/src/ai/schemes.rs` +
  4 条 Rust 单测）：按 `engine/schemes.ts` 的 `parseBook` 同口径清洗信封并按 `MAX_SCHEMES=24` 封顶
  （id 非空且去重、name trim 后按 UTF-16 截 32、activeId 失效归 null、updatedAt 非数值回 0、
  doc 只认含 items 数组的对象并重建 `{schemaVersion:1,cols:12,items}`），经
  `storage::write_doc_raw` 原子落盘并返回权威册；items 的模块级深清洗仍由 TS `parseBook`
  在读取 / 权威回填时负责。
- 前端 `useSchemes` 新增 `SCHEMES_KEY` / `SchemesBridge` / 字面 invoke `tauriSchemesBridge`、
  `cleanAuthoritative`（严格形状守卫 + `parseBook` 深清洗校验）、串行写链 + 仅最新权威回填 +
  `onWriteError` 上报；`App.vue` 按 `isDesktop` 注入；web / 单测保留本地同步 `storage.set`。
  `tauri-stub.js` 同形 `schemes_save`；新增 `useSchemesBridge.test.ts` +4；
  `settings-ia.spec.ts` +1 断言方案册另存走 `schemes_save` 且不经 `write_doc`。
- 测试/数字：Rust 337 → **341**；TS 单测 3457 → **3461 条 / 183 文件**（3460 passed + 1 skipped）；
  E2E 262 → **263**；coverage 95.68% 不变；构建 **JS 867.6 kB**（本机 866.98 / CI 868.39，±1 kB 容差）、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` / `cmd-surface`（91/91/72）通过；ARCHITECTURE §12.202 同步。
- 边界：Rust 只做方案册信封清洗 / 上限 / 落盘，items 的模块级深清洗与方案新建 / 改名 / 排序 /
  合并等操作语义仍在 TS `engine/schemes.ts` 与 `useSchemes.ts`；通用 `write_doc` 仍保留，web 端
  仍走 localStorage；写入失败经 `storage.error` 提示；不宣称「绕过 UI 无效」或判据④完整成立。

### F-55 历史写入失败界面提示（2026-12-31）

- 补 F-50 边界：新增非终止事件 `AiEvent::Warning { message }`（`t:"warning"`），不改变 `DoneReason`
  也不把已成功的回复标错；`ai_chat` 将历史 upsert 移到 `Done` 之前，写失败时先发 warning 再发
  `Done`（避免 `Done` 后 `agentStream` 置 closed 丢帧），旧档仍不被覆盖，stderr 日志保留。
- 前端：`aiChat.ts` 的 `AiEvent` / `normalizeEvent` 支持 warning（空/缺/非字符串 message 兜底），
  `applyEvent` 忽略 warning；`agentTurn` 把 warning 写进 `notice`（对话坞提示条）；cron / workflow /
  只读 lane 通道忽略 warning 不影响既有行为；`tauri-stub.js` 支持 `__STUB_AI_WARNING__`。
- 测试/数字：Rust 336 → **337**；TS 单测 3455 → **3457 条 / 182 文件**（3456 passed + 1 skipped）；
  E2E 261 → **262**；coverage 95.68% 不变；JS 866.98 → **867.17 kB**、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` 通过；ARCHITECTURE §12.201 同步。
- 边界：warning 只提示，不重试写盘 / 不修复磁盘 / 不自动裁剪历史；当前只接前台对话坞 `notice`，
  后台调度 / 只读 lane 未接提示条；不改历史写入语义与 32 MiB 硬闸。

### F-54 壳偏好域写路径下沉 Rust（2026-12-30）

- 壳偏好 `modulo.shell.v1`（`hideOnClose` + `summon` / `ontop` 键位）的整份落盘下沉到 Rust
  `shell_prefs_save`：保留布尔与可选字符串（缺省不写键、空串原样保留），经 `storage::write_doc_raw`
  原子落盘并返回权威快照（`ai/shell_prefs.rs` + 3 条 Rust 单测）。
- 前端 `useShell` 新增 `SHELL_PREFS_KEY` / `ShellSnapshot` / `ShellBridge` / 字面 invoke
  `tauriShellBridge`、`cleanAuthoritative`、写链串行 + 仅最新权威回填 + `onWriteError` 上报；
  `App.vue` 按桌面注入；web / 单测保留本地同步 `storage.set`。`tauri-stub.js` 同形桩；
  `shell.test.ts` +2；`settings-ia.spec.ts` +1 断言壳偏好切换走 `shell_prefs_save` 且不经 `write_doc`。
- 测试/数字：Rust 333 → **336**；TS 单测 3453 → **3455 条 / 182 文件**（3454 passed + 1 skipped）；
  E2E 260 → **261**；coverage 95.68% 不变；JS 865.83 → **866.98 kB**、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` / `cmd-surface`（90/90/71）通过；ARCHITECTURE §12.200 同步。
- 附带安全修复：2026-12-29 新 RustSec 通告 `RUSTSEC-2026-0740`（zbus 5.19.0 / 6.9.0）与
  `RUSTSEC-2026-0741`（zvariant 5.15.1）→ `Cargo.lock` 升 zbus 6.9→6.10.0、zbus 5.19.0→5.19.2、
  zvariant 5.15.1→5.15.2（macros/utils/zocket/zruntime 随锁升级）；SBOM 重生成 762 组件。
- 边界：Rust 只做偏好文档语义与落盘，快捷键注册 / 失败回滚 / 键位校验仍走 `set_shortcut` /
  `global_shortcuts`；通用 `write_doc` 仍保留，web 端仍走 localStorage。

### F-53 任务账本域写路径下沉 Rust（2026-12-30）

- 任务账本 `modulo.tasks.v1` 的整份任务数组落盘下沉到 Rust `tasks_save`：按 `parseTasksDoc` /
  `cleanTask` 同口径清洗任务 / runs / 工具轨迹 / 计划 / 产物 / 更正 / 用量 / 核验 / 验收条件与节点
  预留字段，坏条目逐条丢弃、坏字段省掉；按 `updatedAt` / `createdAt` 稳定排序并封顶 50；
  `storage::write_doc_raw` 原子落盘并返回权威数组（`ai/tasks.rs` + 8 条 Rust 单测）。
- 前端 `tasks.ts` 新增 `cleanAuthoritative`；`useTasks` 新增 `TasksBridge` / 字面 invoke
  `tauriTasksBridge` / `TasksOptions`，写链串行 + 仅最新权威回填 + `onWriteError` 上报；`App.vue`
  按桌面注入；web / 单测保留本地同步 `storage.set`。`tauri-stub.js` 同形 `tasks_save`；新增
  `useTasksBridge.test.ts` +6；`chat-dock.spec.ts` +1 断言任务落盘走 `tasks_save` 且不经 `write_doc`。
- 测试/数字：Rust 325 → **333**；TS 单测 3447 → **3453 条 / 182 文件**（3452 passed + 1 skipped）；
  E2E 259 → **260**；coverage 95.67% → **95.68%**（`tasks.ts` / `useTasks.ts` 100%）；JS
  865.05 → **865.83 kB**、CSS 216.90 kB；`typecheck` / `build` / `docs:check` / `cmd-surface`
  （88/88/69）通过；本机 `chat-dock` 全量 84 条 E2E 通过；ARCHITECTURE §12.199 同步。
- 边界：Rust 只做账本文档清洗 / 上限 / 落盘，状态机与业务拒收仍在 TS；通用 `write_doc` 仍保留，
  web 端仍走 localStorage；不改任务页 / 队列 / 调度 / 审批语义。

### F-52 外观域写路径下沉 Rust（2026-12-29）

- 外观文档 `modulo.appearance.v1`（`skin` / `mode` / `accent`）的整份落盘下沉到 Rust
  `appearance_save`：按 `parseAppearance` 同口径校验（非法字段回退默认、不整份报废），经
  `storage::write_doc_raw` 原子落盘并返回权威快照（`ai/appearance.rs` + 3 条 Rust 单测）。
- 前端 `useAppearance` 新增 `AppearanceBridge` / 字面 invoke `tauriAppearanceBridge`、
  `cleanAuthoritative`（委托 `cleanAppearance` 严格守卫）、串行写链 + 仅最新权威回填 +
  `onWriteError` 上报；`set` 非法 patch 不生效；`App.vue` 按桌面注入；web / 单测仍保留本地
  `storage.set`。`tauri-stub.js` 同形桩；新增 `useAppearance.test.ts` +6；`settings-ia.spec.ts`
  +1 断言外观切换走 `appearance_save` 且不经 `write_doc`。
- 测试/数字：Rust 322 → **325**；TS 单测 3441 → **3447 条 / 181 文件**（3446 passed + 1 skipped）；
  E2E 258 → **259**；coverage 95.65% → **95.67%**；JS 864.02 → **865.05 kB**、CSS 216.90 kB；
  `typecheck` / `build` / `docs:check` 通过；ARCHITECTURE §12.198 同步。
- 边界：DOM 应用与首屏防闪脚本仍在前端；通用 `write_doc` 仍保留，web 端仍走 localStorage；
  不改外观选择器 / 皮肤令牌 / 备份与同步语义。

### F-51 文档口径漂移 + 提醒桥值校验（2026-12-29）

- 文档漂移（审计 P2-3）：`docs/PRODUCT.md` §1.2 状态表去掉「停在 2026-12-03 / 已过期」提示并
  同步到 2026-12-29 口径（工具 14→15、证据列注明以 STATUS 为准）；`docs/ARCHITECTURE.md` 开头
  明确为引擎 / 版面层口径并补历史注；`STATUS.md` 文档漂移条目改为已对齐。
- F-44 审查遗留 Minor：`useReminders.cleanAuthoritative` 补值校验（三个 `HH:MM` 匹配 `HM_RE`、
  `day` 只收空串或 `YYYY-MM-DD`），坏回传返回 null；测试补 6 个坏值 + 空 day 正例，
  `useReminders.ts` 分支覆盖保持 100%。
- 测试/数字：单测 3441 条 / 180 文件不变（3440 passed + 1 skipped）、E2E 258、Rust 322 不变；
  coverage 95.64% → 95.65%、JS 863.95 → 864.02 kB、CSS 216.90 kB；typecheck / build /
  docs:check 通过。ARCHITECTURE §12.197 同步。
- 边界：仅收紧桥响应校验与文档口径；提醒判定 / 投递 / 调度语义不变，F-44 其余 Minor 未动。

### F-50 历史写入 32 MiB 硬闸（2026-12-29）

- 补 STATUS 明列缺口：`ai/history.rs` 的 `write_history` 此前只 `trim_doc` 不量字节数，
  超大历史写进去后下次读取会被当坏档隔离。新增纯函数 `serialize_history_checked(doc, max)`
  （trim 后序列化，超过 `MAX_HISTORY_FILE_BYTES` 32 MiB 返回错误、不产生可写字节），
  `write_history` 改为用它（upsert / delete / clear / restore 全部经过）；恢复路径保留更具体
  的「留档仍在」提示。`openai_compat` 的 `upsert_conversation` 错误不再静默吞掉，改为 stderr
  日志（不把已成功的回复变成错误收尾，旧档保持原样）。
- 测试：`history.rs` 新增 2 个单测（超限报错 / 先 trim 再判上限），Rust 320 → 322；
  本机 `cargo fmt --check` / `check --locked --lib` / `clippy -D warnings` 通过；无 TS 改动，
  JS 863.95 kB / CSS 216.90 kB 不变；ARCHITECTURE §12.196 同步。
- 边界：只保证超限不落盘、不覆盖旧档；`ai_chat` 对历史写失败仍只打 stderr 日志，UI 暂无提示；
  不自动裁剪旧对话，不改变读档 32 MiB 隔离策略；web 端不受影响。

### F-49 依赖积压清理：Dependabot 11 项合批 + sysinfo 0.40 适配（2026-12-28）

- 清理 13 个 Dependabot PR 中的 11 个可合入升级（其余 2 个 TypeScript 7.1.2 暂留 open）：
  - npm devDeps：`@vitejs/plugin-vue ^6.1.2`、`@vitest/coverage-v8 ^5.1.2`、`vite ^8.4.6`、
    `vitest` 5.1.2、`vue ^3.5.48`、`vue-tsc ^3.4.4`、`puppeteer-core ^26.3.0`、
    `@types/node ^26.6.12`。
  - Cargo：`base64 0.23.1`、`windows 0.101.0`、`xcap 0.11.0`、`minisign-verify 0.3.2`、
    `sysinfo 0.40.5`；F-46 的 `zbus 6.9.0` 保留；`sysmon.rs` 适配 sysinfo 0.40 的
    `Result` 构造与 `Disks` / `Networks` 迭代 API（失败降级零值 / 空表）。
  - GitHub Actions：`checkout@v7`、`setup-node@v7`、`upload-artifact@v7`。
  - `sbom/modulo.cdx.json` 重生成（761 组件）。
- 测试/数字：单测 3441 / 180、E2E 258、覆盖 95.64%、Rust 320 不变；JS 862.47 → 863.95 kB、
  CSS 216.90 kB 不变；本机 npm ci / npm audit --audit-level=high / typecheck / build /
  docs:check / cargo fmt+check --locked+clippy -D warnings / cron-create 5 + history-corrupt 2
  条 E2E 通过。ARCHITECTURE §12.195 同步。
- 未处理：#541（root TS 7.1.2）与 #533（engine TS 7.1.2）；`vue-tsc 3.4.4` 仍依赖
  `typescript/lib/tsc`，TS 7 报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，待 vue-tsc 支持后再升。

### F-48 定时任务域写路径下沉 Rust（2026-12-28）

- 判据④「本地 JS 写路径下沉 Rust」第八刀：`modulo.cron.v1` 整份文档（tasks / runs /
  day / fired / missed）落盘下沉 Rust `cron_save`（`ai/cron.rs` + `cron_tests.rs`）：按
  `parseCronDoc` + `useCron` 读档同口径清洗，经 `storage::write_doc_raw` 原子写并返回权威快照
  `{tasks, runs, day, fired, missed}`。tasks ≤8 / id 非空去重 / prompt trim 非空 ≤4000 UTF-16
  单元 / time HH:MM / weekday 0–6 整数去重升序（缺省或空 = 每天，坏形态丢整条）/ monthday 1–31
  （缺省 = 每天，坏形态丢整条）/ providerId 非字符串回 `""` / enabled 仅显式 false 为 false /
  createdAt 有限数回 0 / 同 `(time, slotPrompt(prompt))` 只留第一条；runs ≤20 / taskId 字符串 /
  status ok|error|missed / id 缺失回退 `r-fallback-<原索引>` / at 有限数回 0 / text 可选字符串 /
  error 仅非 ok 时收窄（300 码点截断 + 占位兜底）/ convId 非空串；`day` 原样保留，fired/missed
  只留字符串。
- 前端 `useCron.ts` 新增 `CronSnapshot` / `CronBridge` / 字面 invoke `tauriCronBridge` 与
  `cleanAuthoritative`（形状校验 + 深层复用 `parseCronDoc`）；桌面端 `persist()` 经 `writeChain`
  串行写、`writeRev` 只回填最新一次权威快照（旧回传 / 旧失败忽略），写失败 / 恢复经
  `onWriteError` 上报（`App.vue` 写进 / 清掉 `storage.error`）；web 端保留同步本地 `storage.set`；
  `App.vue` 按 `isDesktop` 注入桥；`tauri-stub.js` 同形实现 `cron_save`。
- 边界：`addTask` / `removeTask` / `setTaskEnabled` 业务拒收文案与 id 生成仍在 TS `cron.ts`；
  错误文本的 URL / 路径隐私收窄仍由前端 `clipRunError` 完成；`slotPrompt` 的 NFKC 归一化未在
  Rust 复刻（只剥离零宽字符）；`clipRunText` 截断仍在 TS；通用 `write_doc` 仍保留，web 端不走
  Rust；不得宣称「绕过 UI 无效」或判据④完整成立。
- 测试：Rust `ai::cron` +4（316 → 320）；TS `useCron.test.ts` 28 → 36（+8，3433 → 3441 条 /
  180 文件，3440 passed + 1 skipped）；E2E 258 条不变（`cron-create` 首用例补 `cron_save` 真被
  调用且不经 `write_doc` 落 `modulo.cron.v1` 断言；`chat-dock` 两条定时用例通过）；覆盖
  95.63% → 95.64%；JS 861.05 → 862.47 kB；CSS 216.90 kB 不变。STATUS / ARCHITECTURE §12.194 同步。

### F-47 历史坏档 UI 提示 + 恢复入口（2026-12-28）

- 补 STATUS 明列缺口：历史坏档改名留档后用户只看到历史变空。Rust `ai/history.rs` 新增
  `ai_history_corrupt_list`（只认 `history.corrupt-<数字>.json`，返 `{name,at,size}` 新→旧）、
  `ai_history_corrupt_read`（文件名白名单 + 32 MiB 上限 + 读原文）、`ai_history_corrupt_restore`
  （32 MiB 上限；`parse_history` 最佳努力解析；全坏条目 / 全坏 JSON 回人话错误且不动盘；按 id
  合并、当前优先、`trim_doc`；返 `{restored,existing,dropped,malformed,total}`，`restored` 只算
  trim 后仍在历史的新增；写前校验合并后不超 32 MiB；仅完全成功才把留档改名 `.restored.json`，
  部分失败 / 被上限丢弃时保留留档）。
- 前端 `useAiSessions` 增 `corrupt / historyBusy / historyNotice / refreshCorrupt / restoreCorrupt /
  exportCorrupt`（在途 `refresh` 共享同一笔 promise）；`SessionRail` 启动 `refresh()` 后仅桌面壳
  刷新坏档（web 不出常驻错误条）；`NoticeStrip` 增黄色坏档条（每份留档：尝试恢复 / 导出原文）与
  按计数逐项如实的回执条；`App.vue` 接线；`tauri-stub.js` 同形三命令。
- 测试：Rust `ai::history` +2（314 → 316）；TS `useAiSessions.test.ts` +4（3429 → 3433 / 180 文件）；
  E2E 256 → 258（`history-corrupt.spec.ts` 2 条，覆盖全坏条目 / 坏 JSON / 可解析恢复 / reload /
  导出）；覆盖 95.62% → 95.63%；JS 858.16 → 861.05 kB；CSS 214.72 → 216.90 kB。
  STATUS / ARCHITECTURE §12.193 同步。

### F-46 清 CI 红灯：RUSTSEC-2026-0724 zbus 通告处置（2026-12-28）

- 新通告 `RUSTSEC-2026-0724`（zbus 未知 header 字段，medium 5.5，2026-12-26）命中 zbus 5.19.0 /
  6.8.0，`cargo audit` 在 F-45 与 master 转红；本笔只动依赖锁与豁免，不改功能代码。
- `src-tauri/Cargo.lock`：`zbus` / `zbus_macros` 6.8.0 → 6.9.0（`ashpd` / `notify-rust` 6.x 链；
  最小 7 行 diff，不夹带无关重解析）。
- `src-tauri/.cargo/audit.toml`：残留 zbus 5.19.0 来自 `tauri-plugin-notification 2.8.1` 与
  `keyring 4.2.0 → zbus-secret-service-keyring-store 1.0.1 → secret-service 5.2.0`（Linux 目标专属、
  Windows NSIS 不编译、上游暂无 zbus 5 修复版）；为 `RUSTSEC-2026-0724` 增一条带理由与移除条件的
  豁免（与既有 3 条 zbus unmaintained 豁免同源）。
- `sbom/modulo.cdx.json` 重新生成（zbus 6.9.0 + 同步旧 SBOM 落后的 npm 版本）；STATUS / ARCHITECTURE
  §12.192 同步口径。测试/数字不变（Rust 314、TS 3429/180、E2E 256、覆盖 95.62%、JS 858.16 kB、CSS 214.72 kB）。

### F-45 本地写路径下沉 v7：工作流域 Rust 命令（2026-12-28）

- 新增 `src-tauri/src/ai/workflow.rs`（+ `workflow_tests.rs`）：`workflow_save(flows, runs)` 按
  `workflow.ts` 的 `parseWorkflowDoc` 同口径清洗（flows ≤6 / steps 2–6 / id 去重 / name trim 截 40 /
  providerId / createdAt；runs ≤20 / flowId 非空 / status ok 或 error / steps 清理 / 回退 id /
  error 300 码点截断与占位兜底），返回 `{flows, runs}` 并经 `storage::write_doc_raw` 原子写；`lib.rs` 注册。
- 前端 `useWorkflow.ts` 新增 `WorkflowBridge` / 字面 invoke `tauriWorkflowBridge` 与 `cleanAuthoritative`
  守卫（深层复用 `parseWorkflowDoc`）；桌面端经 `writeChain` 串行写、仅最新权威回传回填（旧回传 / 旧失败
  忽略），写失败经 `onWriteError` 写进 `storage.error`；`App.vue` 按 `isDesktop` 注入；`tauri-stub.js`
  同形实现；web 端保留本地同步实现。`addFlow` / `removeFlow` 业务拒收与 id 生成仍在 TS，错误文本的
  URL / 路径隐私收窄仍由前端 `clipRunError` 完成（Rust 只做结构清洗、长度上限与占位兜底）。
- 测试：Rust `ai::workflow` +4（310 → 314）；TS `useWorkflow.test.ts` +7（3422 → 3429 / 180 文件）；
  E2E 256 条不变（`workflow-create` 首用例补断言 `workflow_save` 真被调用、不经 `write_doc` 落
  `modulo.workflow.v1`；5 条建流程 + `chat-dock` 工作流真跑用例通过）；覆盖 95.62% 不变；JS
  857.22 → 858.16 kB；CSS 214.72 kB 不变。

### F-44 本地写路径下沉 v6：提醒域 Rust 命令（2026-12-27）

- 新增 `src-tauri/src/ai/reminders.rs`（+ `reminders_tests.rs`）：`reminders_save(settings, day, fired)`
  按 `useReminders.ts` 的 `readStored` 同口径清洗（合法 `HH:MM` trim 保留否则回默认、布尔缺省 true、
  `day` 只认 `YYYY-MM-DD`、`fired` 只留字符串），返回 `{settings, day, fired}` 并经
  `storage::write_doc_raw` 原子写；`lib.rs` 注册。
- 前端 `useReminders.ts` 新增 `RemindersBridge` / 字面 invoke `tauriRemindersBridge` 与
  `cleanAuthoritative` 守卫；桌面端经 `writeChain` 串行写、仅最新一次的权威回传回填镜像（旧回传 /
  旧失败忽略），写失败经 `onWriteError` 写进 `storage.error`；`App.vue` 按 `isDesktop` 注入；
  `tauri-stub.js` 同形实现；web 端保留本地同步实现。
- 顺手修既有缺陷：`SettingsPanel.vue` 三个时间输入原 `@change="setReminderTime('quietStart')"` 只求值出
  柯里化函数却未用事件调用（时间输入从未写入设置），改为 `setReminderTime('quietStart', $event)`；
  E2E 桌面用例对 `quietStart` / `quietEnd` / `habitAfter` 三个输入逐一改值并断言落盘 / 刷新读回。
- 测试：Rust `ai::reminders` +3（307 → 310）；TS `useReminders.test.ts` +6（3416 → 3422 / 180 文件，
  `useReminders.ts` 分支 100%）；E2E 255 → 256（`reminders.spec.ts` 增桌面形态 `reminders_save` 落盘 /
  不经 `write_doc` / 刷新读回用例）；覆盖 95.60% → 95.62%；JS 855.84 → 857.22 kB；CSS 214.72 kB 不变。
- 边界：只覆盖提醒文档桌面写路径；提醒判定 / 投递 / 定时器语义未变；卡片 / 版面 / 任务账本等仍在 TS；
  web 仍走 localStorage；审批语义未变；判据④仍部分成立。

### F-43 修复 #515 × F-41 合并回归：AI 设置 contextWindow / maxOutputTokens 丢失（2026-12-27）

- #515（上下文预算 v2）与 F-41（ai_settings_save）合并后，Rust 规范化未包含 `contextWindow` / `maxOutputTokens`，
  每次保存会被静默丢弃；`ai/settings.rs` 补齐两字段、范围校验（1024–2,000,000 / 16–131,072）、
  `输出上限必须小于上下文窗口` 关系检查与序列化回写；`tauri-stub.js` 同形保留；E2E F-34 用例与
  `useAiSettings.test.ts` 补断言（条数不变：TS 3416 / 180、E2E 255、Rust 307；覆盖 95.60%、JS 855.84 kB 不变）。

### F-42 本地写路径下沉 v5：串行任务队列 Rust 命令（2026-12-26）

- 新增 `src-tauri/src/ai/taskqueue.rs`（+ `taskqueue_tests.rs`）：`taskqueue_enqueue`（4000 码点截断 / 上限 5 /
  id 生成 / `cleanAcceptance` 同口径 / createdAt 秒）、`taskqueue_remove`、`taskqueue_take_next` 三条命令；
  `parse_queue_doc` 逐条清洗去重上限 5，`storage::write_doc_raw` 原子写；`lib.rs` 注册；paused 仍不落盘。
- `TaskQueueApi` 的 enqueue / remove / takeNext 异步化（peek / pause / resume 保持同步）；`useTaskQueue.ts` 新增
  `createTaskQueueRemote` + 字面 invoke bridge；`App.vue` 按 `isDesktop` 选择；`agentForeground` 队列调度
  await takeNext / enqueue；`tauri-stub.js` 三条命令同形实现。
- 测试：Rust `ai::taskqueue` +2（299 → 301）；TS `useTaskQueue.test.ts` +3（3340 → 3343 / 179 文件）；
  C10 串行队列 4 条 E2E 通过；覆盖 95.34% 不变；JS 845.37 → 846.4 kB；CSS 214.72 kB 不变。
- 边界：只覆盖任务队列文档；paused 仍不落盘；卡片 / 版面 / 任务账本等仍在 TS；web 仍走 localStorage；
  审批语义未变；判据④仍部分成立。

### F-41 本地写路径下沉 v4：AI 设置域 Rust 命令（2026-12-25）

- `src-tauri/src/ai/settings.rs`（+ `settings_tests.rs`）：新增 `ai_settings_save(providers, autoCorrect, budget)`
  命令，逐条校验 / 规范化 provider（id 非空唯一、kind、baseUrl、model、historyChars 2000–200000、tokenBudget
  100–10,000,000、单价成对 0–1,000,000、currency、usageStream 只写 false）与预算三字段，返回
  `{providers, autoCorrect, budget}`，经 `storage::write_doc_raw` 原子落盘；`lib.rs` 注册；密钥仍只在凭据库。
- 新增 `src/vue/useAiSettings.ts`（`createAiSettings` / `createAiSettingsRemote` + 字面 invoke bridge）；`App.vue`
  provide 单例，agentRuntime / cron / workflow / agentForeground / CronPanel / SessionRail 改读共享 ref；
  `AiLabSection` 改注入 API（不再直接 `storage.set`）并适配 await；`tauri-stub.js` 增 `ai_settings_save` 同形实现；
  E2E 加强为断言 `ai_settings_save` 真被调用、错地址零 IPC、不再经 `write_doc` 落配置文档。
- 测试：Rust `ai::settings` +2（297 → 299）；TS `useAiSettings.test.ts` +3（3337 → 3340 / 179 文件）；E2E 255 不变；
  覆盖 95.34% 不变；JS 844.25 → 845.37 kB；CSS 214.72 kB 不变。
- 边界：只覆盖 `ai-settings.v1`；密钥仍不进文档；卡片 / 版面 / 任务账本等仍在 TS；web 仍走 localStorage；
  审批语义未变；判据④仍部分成立。

### F-40 MCP 配置级显式 env 通道（2026-12-25）

- `modulo.mcp.v1` 的 server 配置新增可选 `env`（KEY=VALUE；最多 16 项 / key ≤64 字符 / value ≤1024 码点 /
  不含 NUL；重复按大小写不敏感拒收；`NODE_OPTIONS` 不放行）。TS `mcpCore.ts` / `mcpDoc.ts` / `mcp.ts`
  与 Rust `pure.rs` / `config.rs` 同口径解析、校验与拒收文案；空 env 不写键，旧档形状不变。
- Rust `wire.rs` 在 `env_clear()` + 系统白名单之后应用显式 env（可覆盖白名单项；`NODE_OPTIONS` 双保险跳过）；
  `policy::fingerprint` 改为 `command + args + env`（域标记 + 长度前缀），改 env 旧确认 / 原生授权 / 会话复用失效。
- 前端 `McpSection` 增加环境变量 textarea / 数量显示，`connKey` 纳入 env；`LoomSection` 更新 loom 条目保留既有 env；
  `tauri-stub.js` 同形实现；既有 E2E 加强为 env 往返 / reload / 4 条非法输入走 Rust 命令判定且不写盘。
- 测试：Rust `ai::mcp` +3（配置 / 真子进程显式 env 回显 / 指纹）294 → 297；TS `mcp.test.ts` +4
  （3333 → 3337 / 178 文件）；E2E 255 不变；覆盖 95.30% → 95.34%；JS 841.38 → 844.25 kB；CSS 214.48 → 214.72 kB。
- 边界：显式 env 明文存配置文档（别放密钥）；仍不是权限沙箱；其它写路径与审批语义未变；判据④仍部分成立。

### F-39 MCP 子进程作业对象资源上限 v1（2026-12-25）

- `src-tauri/src/ai/mcp/containment.rs`：抽 `create_job()`，在 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 之上补
  `JOB_OBJECT_LIMIT_ACTIVE_PROCESS`（活动进程上限 64）与 `JOB_OBJECT_LIMIT_JOB_MEMORY`（作业提交内存 2 GiB）；
  `spawn_contained` 改用 `create_job()`，suspend → assign → resume 与失败清理拒绝不变。
- 补 Rust 单测 `作业对象带上限且带杀树标志`（`QueryInformationJobObject` 回读三项 flags 与限额值）；Rust 293 → 294。
- 边界：固定宽松默认、无 per-server 配置；无 CPU / 磁盘 / 网络配额；仍不是权限沙箱；判据④仍部分成立。
- 单测 3333 / 178 不变、E2E 255 不变、覆盖 95.30% 不变、JS 841.38 kB 不变、CSS 214.48 kB 不变、Rust 293 → 294（+1）。

### F-38 本地写路径下沉 v3：MCP 配置域 Rust 命令（2026-12-25）

- 新增 `src-tauri/src/ai/mcp/config.rs`（+ `config_tests.rs`）：`mcp_config_add/update/remove/toggle/gate`
  五条 Rust 命令，统一返回 `{servers, gate, error}`（拒收理由为同一句人话且不写盘）；`pure.rs` 的
  `point_count` / `has_control` / `next_id` 升为 `pub(crate)` 复用；参数切分 / 三格字段校验 / 上限 /
  id 最小空位 / gate 推导与 `mcpCore.ts` / `mcpDoc.ts` 逐字同口径；`storage::write_doc_raw` 原子写。
- `McpApi` 五法异步化；`useMcp.ts` 新增 `createMcpRemote` 与字面 invoke bridge
  （`mcp_config_*`；权威镜像 servers / gate；error 原样回传、抛错不脏镜像、坏响应兜底）；
  `App.vue` 按 `isDesktop` 选择；`McpSection` / `LoomSection` 适配 await；`lib.rs` 注册 5 条命令；
  `tauri-stub.js` 同形实现写同一 stub 文档。
- 测试：Rust `ai::mcp::config` +3（290 → 293）；TS `useMcp` +7（3330 → 3333 / 178 文件，`useMcp.ts`
  分支覆盖保持 100%）；MCP 配置面 / 执行半 / 对话坞消费 22 条 E2E 全绿，配置面用例加强为断言
  `mcp_config_*` 真被调用、非法输入也走到 Rust 命令判定且不经 `write_doc` 落 `modulo.mcp.v1`。
- 边界：只覆盖 MCP 配置文档；执行链 `mcp_confirm / mcp_list_tools / mcp_call` 行为与审批语义未变；
  卡片 / 版面 / AI 设置 / 任务账本仍在 TS；web 仍走 localStorage；通用 `write_doc` 保留；判据④仍部分成立。
- 单测 3330 → 3333 / 178 文件（+3）、E2E 255 不变、覆盖 95.28% → 95.30%、JS 840.2 → 841.38 kB、
  CSS 214.48 kB 不变、Rust 290 → 293（+3）。

### F-37 本地写路径下沉 v2：资料域 + 技能域 Rust 命令（2026-12-24）

- 新增 `src-tauri/src/ai/knowledge.rs` 与 `ai/skills.rs`：`knowledge_add/edit/remove/clear/replace`
  与 `skills_add/edit/remove/clear/replace` 十条 Rust 命令（资料 12 份 / 200 名 / 20000 字截断；
  技能 12 条 / 40 名 / 正文 1200 码点且 1200 UTF-16 双闸门；CRLF / NUL / 非 UTF-8 / 同名拒收；
  拒收文案与 TS 纯层逐字一致；`storage::write_doc_raw` 原子写；add 仅新增时写、edit 仅成功
  时写、remove/clear/replace 无条件写）。
- `KnowledgeApi` / `SkillsApi` 异步化；`useKnowledge.ts` / `useSkills.ts` 新增
  `createKnowledgeRemote` / `createSkillsRemote` 与字面 invoke bridge（桌面端权威镜像；
  部分入库 + 拒收时仍同步权威列表；bridge 抛错不脏镜像）；`App.vue` 按 `isDesktop` 选择；
  `actionExec`、`KnowledgePanel`、`SessionRail`、任务页编辑适配异步；`lib.rs` 注册 10 条命令；
  `tauri-stub.js` 同形实现并写同一 stub 文档。
- 测试：Rust `ai::knowledge` +4、`ai::skills` +4（Rust 282 → 290）；TS `useKnowledge` /
  `useSkills` 各 +3（单测 3324 → 3330 / 178 文件）；既有 E2E 加强为断言
  `knowledge_add/skills_add/knowledge_remove/skills_remove` 真被调用且不经 `write_doc`。
  顺手把 F-35 超时收容测试注入超时 400ms → 2000ms（并行全量跑下 cmd wrapper 启动偶发慢）。
- 边界：仍只覆盖桌面端记忆 / 资料 / 技能三个纯文本域；卡片 / 版面 / 设置 / 任务账本仍在 TS；
  web 端仍走 localStorage JS；审批语义未变；通用 `write_doc` 仍保留；判据④仍为部分成立。
- 单测 3324 → 3330 / 178 文件（+6）、E2E 255 不变、覆盖 95.26% → 95.28%、JS 838.22 → 840.2 kB、
  CSS 214.48 kB 不变、Rust 282 → 290（+8）。


### 审计 P2-6（八）：CI 三跑 —— Tauri npm 包对齐 Rust crate minor + Rust 单测数更新（2026-12-22）

- 三跑（run 51080082464）：audit ✅、clippy ✅、`cargo test` **280 passed** ✅、E2E **249 条全过** ✅
  （3 条旧断言已修）；只剩两处：
  - verify 的 docs-check：事实行认领 Rust 单测 276 条，实跑 **280** → facts 改 280（single 来源还在
    `src-tauri/src` 的 `#[test]` 计数：本审计给协议/历史/工具加了 4 条）。
  - desktop 的 `tauri build` 被 Tauri CLI 的 **npm / Rust 版本配对检查**拦下（cargo update 把 Rust
    crate 推到新 minor）：tauri Rust 2.13.1 ↔ @tauri-apps/api 2.12.1；tauri-plugin-updater
    2.14.1 ↔ plugin-updater 2.13.1；tauri-plugin-notification 2.8.1 ↔ plugin-notification 2.7.0。
    → npm 升到 **@tauri-apps/api 2.13.0 / plugin-updater 2.14.1 / plugin-notification 2.8.1 /
    cli 2.13.1**（plugin-process 仍 2.4.0，未被点名）。
- `npm install`：`npm audit` 仍 **0 vulnerabilities**；`npm run typecheck` ✅、`npm run build` ✅
  （JS 体积仍 835.20 kB，facts 一致）；`docs-check` 本地通过。

### 审计 P2-6（七）：CI 二跑 —— 修 history 单测 + 3 条 E2E 旧断言（2026-12-22）

- 二跑（run 50925049196）：audit ✅、coord-gate ✅、clippy ✅、CodeQL ✅；verify 红在 E2E 3 条；
  desktop 红在 `cargo test` 1 条（279 passed / 1 failed）。
- `parse_history`：`{"x":1}` 被 `#[serde(default)]` 吞成 `Some(空历史)` → 先要求是「带
  `conversations` 数组的 JSON 对象」再严格解析 / 逐条抢救；修
  `parse_坏一条不影响其余_坏档不整体失败`。
- E2E 三条是 Loop v2 标准工具消息协议后的旧断言：
  - chat-dock F4c-1：不再期待 2 条 `user`；`user` 仍 1 条，最后一条是 `tool`；
  - chat-dock 工作流：`messages[0]` 现在是 `system`（@@act 说明）→ 按 `role:'user'` 找提示词；
  - mcp-execution：工具结果 `role` `user` → `tool`，roles 断言同步。
- 本地：`npm run typecheck`（含 tsc e2e）✅、history.rs rustfmt ✅；E2E 本机未跑（无 Chrome），
  以 CI 三跑为准。

### 审计 P2-6（六）：CI 首跑反馈 —— 修 7 条 clippy + 协调板逃生阀（2026-12-22）

- push 后首跑：`audit` job ✅（cargo audit 0 vulnerabilities）、CodeQL ✅；`verify` 卡在协调板门禁
  （新分支 push 的 `COORD_BASE` 是零 → 判据 2 把全分支改动当「本次提交」）；`desktop` 在
  clippy 失败（Rust 1.100 新 lint / 新版 rustls 弃用，7 条）。
- **sherpa-onnx 2.0.4 编译已过**（clippy 阶段所有依赖都编过，只有 modulo 自己的 lint 报错）。
- 修 clippy：`rustls::crypto::ring::default_provider` 弃用 4 处（openai_compat / loom / meeting/asr /
  webdav）→ 行上 `#[allow(deprecated)]` 并注（保留 ring feature，换 aws-lc-rs 另立一刀）；
  `history.rs` `sort_by` → `sort_by_key(|a| Reverse(a.updated_at))`；`run_chat` 加
  `#[allow(clippy::too_many_arguments)]`；`sse.rs` `.replace('\r'," ").replace('\n'," ")` →
  `.replace(['\r', '\n'], " ")`。
- 协调板：本分支提交信息加独立行 `no-coord-gate: 单 agent 审计整改分支 …`（按 AGENT-COORD.md 逃生阀）。

### 审计 P2-6（五）：sherpa-onnx → 2.0.4（zip 2.6.1 → 9.10.0），真实漏洞归零（2026-12-22）

- `Cargo.toml`：`sherpa-onnx = "=2.0.4"`（仍 `default-features=false, features=["shared"]`）；lock 升到
  sherpa-onnx/sys 2.0.4、zip 9.10.0、zstd 0.14；Cargo.lock crates 637→620（移除 xz2）。
- `.cargo/audit.toml` 删掉 zip 的 6 条 ignore；只剩 zbus_names / zvariant / zvariant_derive 3 条
  unmaintained 警告。本机 cargo audit（0.23，--no-fetch）exit 0，无 vulnerabilities。
- ci.yml：SHERPA_ONNX_VERSION 1.13.8→2.0.4，archive 换成 v2.0.4，sha256 → 895a0160…d15050
  （GitHub release asset digest）。SBOM 重生成 767 组件（npm 148 / cargo 619）。
- **未在本机编译**（只检查了 2.0.4 的符号还在）；API / 归档 7 文件是否兼容要等 CI Windows
  desktop job；不兼容则回退本提交的 Cargo.toml / Cargo.lock / ci.yml 三处。E2E 本机未跑。
- 推送前补验：重下 v2.0.4 归档 → sha256 一致、7 个文件与 CI 清单对上；源码对比确认所用
  get_result() / add_punctuation() / 各 config 字段仍在（仍未编译）。

### 审计 P2-6（四）：Rust 依赖升级（21→4 个包有公告）+ cargo audit 门禁接入（2026-12-22）

- `cargo update`（cargo 1.98，255 个包，Cargo.lock 665→636 crates）：OSV 复扫 21 → **4 个包 / 9 条公告**。
- 剩 9 条进 `src-tauri/.cargo/audit.toml` 的 ignore：zip 2.6.1 的 6 条（只来自 sherpa-onnx-sys
  的构建期解压，修在 zip 9.x）、zbus_names / zvariant / zvariant_derive 的 3 条 unmaintained 警告。
- 本机 cargo-audit 0.23 跑 `cd src-tauri && cargo audit`：带 ignore exit 0。
- CI 新增 `audit` job（ubuntu，安装 cargo-audit 并跑 cargo audit）；CI job 4 → 5（ARCH facts 同步）。
  SBOM 重新生成 812 → 784 组件（npm 148 / cargo 636）。
- 仍缺：zip 9 / zbus 上游升级；本机未跑 cargo test/build（需 CI Windows）；E2E 本机未跑。

### 审计 P2-6（三）：SBOM 生成 + cargo audit 现状（21 个 Rust 依赖包有公告，未修）（2026-12-22）

- 新增 `scripts/sbom.mjs` + `npm run sbom`：从 npm lock + Cargo.lock 生成 CycloneDX 1.5
  `sbom/modulo.cdx.json`（812 组件：npm 148 / cargo 664，purl 排序，serial 由内容哈希定）；ci.yml
  verify job 生成并上传 `modulo-sbom` artifact。
- cargo audit：本机装不上 cargo-audit（镜像 504 / rustc 旧）；改 OSV 扫 Cargo.lock → **21 个包命中
  公告**（rustls / tokio / serde_json / zip / glib …）；`cargo update`（cargo 1.98）无变化 → 需跨
  major 升 Tauri/gtk 链，另开一刀。**cargo audit 门禁暂未接**（会红）。

### 审计 P2-6（二）：全量 npm audit 归零 + 门禁扩到全量（2026-12-21）

- `npm audit fix`（只改 `package-lock.json`）：vite 8.3.1→8.4.5、puppeteer-core 25.12→25.19、
  chromium-bidi 17.0.2→157.0.8090-0、ws 8.22→8.23.4、zod 3.25.76→4.6.7 等；`npm audit` **0 漏洞**。
- ci.yml 的 npm audit 门禁从 `--omit=dev` 扩到**全量 `npm audit --audit-level=high`**。
- 回归：typecheck / vitest 3368 通过 / 2 跳过 / build 绿；JS 体积 843.12→835.20 kB（ARCH facts 同步）；
  docs-check 绿。**本机 E2E 未跑**（CI 跑）；cargo audit / SBOM 仍缺。

### 审计 P2-3 / P2-4（一）：STATUS.md + 定位口径校正 + 文档入口（2026-12-21）

- 新增 `docs/STATUS.md`（一页）：能做什么 / 不能做 & 边界 / 验证现状 / 读哪几篇；
  「本地优先、通向通用 agent 的工作台」，不宣称已做成通用 agent。
- README 顶部指向 STATUS；文档索引 STATUS 排第一、更新 PRODUCT / AGENT-COORD 描述。
- PRODUCT 顶部加 2026-12-21 口径校正 + §1.1 现状口径；§1.2 旧判据表标已过期。
- ARCHITECTURE 开头状态/定位改为长期设计文档（layout-first 是引擎层口径），指向 PRODUCT / STATUS。
- 修 `docs:check`：ARCHITECTURE 两处旧 facts 行（12 处不符）重写为 2026-12-21 实测数字
  （3370 条 / 181 文件 / E2E 249 / 覆盖 ≥95% / JS 843.12 kB / 55 种卡 / CI 4 job / Rust 276 条）。
- 仍缺：旧状态表未重写（只标过期）；文档重复 / 大文档拆分未动。

### 审计 P2-6（一）：Dependabot + CodeQL + 生产依赖 npm audit 门禁（2026-12-21）

- 新增 `.github/dependabot.yml`（npm root / packages/engine、cargo src-tauri、github-actions，
  weekly + minor/patch 分组）；新增 `.github/workflows/codeql.yml`（JS/TS CodeQL，push / PR /
  每周 cron）；ci.yml verify job 加 `npm audit --omit=dev --audit-level=high` 门禁（本地 exit 0）。
- 仍缺：全量 npm audit（dev 依赖 5 条待升级：vite / puppeteer-core / chromium-bidi / ws / zod）、
  cargo audit、SBOM、desktop job 路径过滤。

### 审计 P2-5（一）：核心 loop 覆盖率地板按实测抬高（2026-12-21）

- `vitest.config.ts`：`agentTurn.ts` branches 60 → 90（实测 91.07%）、
  `agentForeground.ts` 77 → 79（实测 79.68%）、`agentLane.ts` 81 → 83（实测 83.83%）；
  注释同步「只升不降」。全量 `vitest run --coverage` exit 0。
- 仍缺：无组件测试；E2E 3.7k 行单文件未拆；其它低地板未动。

### 审计 P2-2：对话历史上限 + 坏档留档 + 逐条抢救（2026-12-21）

- `ai/history.rs` 加上限：`MAX_CONVERSATIONS = 200`、`MAX_MESSAGES_PER_CONV = 500`、
  `MAX_HISTORY_FILE_BYTES = 32 * 1024 * 1024`；`trim_doc`（对话留最新 200、每对话留最近 500
  条）读档后与写前（clone）各夹一次。
- `read_history`：先看 metadata 大小（>32 MiB → 改名 `history.corrupt-<ts>.json` 留档 → 空历史）；
  `parse_history` 严格解析失败时逐条抢救能解析的 Conversation；顶层不是带 `conversations`
  数组的 JSON → 留档 + 空历史。坏档不再让列表 / 删除 / upsert 全部失败。
- 测试：history +2（trim / parse 容错）；本机无 tauri 编译环境，仅 rustfmt 通过，单测需 CI。
- 边界：坏档留档无 UI 提示 / 恢复入口；trim 无摘要；写后 32 MiB 未硬拦。

### 审计 P2-8 收口：单个工具 arguments 分片累计上限 64 KiB（2026-12-21）

- `tools.rs`：`MAX_TOOL_ARGS_BYTES = 64 * 1024`；`slot.args.len() + frag.len()` 超限 →
  `args_overflow` 置位、丢弃该片；`finish` 报协议错误「模型给的工具参数太大（单个工具调用超过
  64 KiB），已拒收，没有执行任何工具」（优先于槽位 / JSON 解析错误）。
- 不截断 JSON、不把半截参数当合法；测试 +1 → mini-crate 37 passed（2 个 net 桩失败照旧）。

### 审计 P2-8：一次回复的工具调用槽位封顶 32（2026-12-21）

- `ToolCallAccumulator`（tools.rs）：不同 `index` 的槽位最多 32 个；超出的 index 丢弃并置
  `overflow`，`finish` 返回协议错误「模型一次返回了太多工具调用（超过 32 个），已拒收，没有执行
  任何工具」→ 走既有 Error 路径（不执行半批）；已有槽位的分片不受影响。
- 测试：tools +1；mini-crate 36 passed（2 个 net 桩 URL 用例照旧失败）；vitest 3368 / 2 跳过。
- 仍缺：arguments 分片总字节上限未设；Rust 全量本地未编译。

### Loop 后续：429 / 5xx 指数退避重试（P1-3 最后一条，2026-12-21）

- `net-policy.json` 加 `timeouts.aiRetryBaseMs: 500`、`limits.aiRetryMax: 2`；生成产物加
  `AI_RETRY_BASE_MS` / `AI_RETRY_MAX`；net-policy-check 65/65（含 4 条新 wired）。
- `net_policy.rs` 加 `ai_retry_base_ms()` / `ai_retry_max()`；`protocol.rs` 加
  `should_retry_status`（429 / 5xx）与 `retry_delay_ms`（base * 2^attempt，cap 10）+ 单测。
- `openai_compat::run_chat`：send 放进重试循环（重建 req）；没开始读流时，429 / 5xx 最多重试 2 次
  （等 500ms、1000ms，sleep 可被取消 → 「已中止」）；读流中出错 / 空闲超时不重试。
- 边界：不重试传输层 Err；不解析 Retry-After；Rust 全量未本机编译（protocol mini-crate 35 passed
  / 2 个 net 桩失败）。vitest 3368 / 2 跳过；typecheck / build 绿；E2E 未跑。

### Loop 后续：流式空闲读超时（P1-3 尾巴，2026-12-21）

- `net-policy.json` 加 `timeouts.aiStreamIdleMs: 120000`；生成产物加 `AI_STREAM_IDLE_TIMEOUT_MS`；
  `net-policy-check` 同步断言（57/57）。`net_policy.rs` 加 `ai_stream_idle()`。
- `openai_compat::run_chat` 每次等下一块用 `tokio::time::timeout(stream_idle, …resp.chunk())`：
  超时 → 「模型服务连续 120 秒没有返回新内容，已停止（可重试）」；整场对话仍不设总超时。
- 仍缺：429/5xx 退避重试未做；Rust 全量本机无法编译（仅 rustfmt + policy wired 检查）。
- 验证：net-policy-check 57/57；vitest 3368 通过 / 2 跳过（3370 条）；typecheck / build 绿；E2E 未跑。

### Loop v2 第 18 刀：标准工具消息协议补齐全部工具轮（2026-12-21）

- 重写 `applyNativeToolProtocol`：kept 是 done turns 的后缀 → 用 `doneIdx` 映射回 turns 下标；
  每条合成 `（工具结果）` user 消息都向前找最近的带 `tools.steps` 的 assistant，投成
  `assistant(tool_calls)` + `role:"tool"`（不只最近一轮）；找不到的保留原样；一条没改返回原引用。
- 依赖 kept 顺序与 turns 的映射（`offset = doneIdx.length - kept.length`，`<0` 原样返回）；
  去掉旧的「只看末条」判据。
- 边界：只在内存 turns 带 tools 时生效（刷新历史回填的没有 tools，仍是合成 user 文本）；
  历史落盘仍无 tool_calls；E2E 未跑。
- 测试：aiChat +2 → 单测 3366 → **3368 通过**（3370 条 / 181 文件）；aiChat 覆盖 100%。

### Loop v2 第 17 刀：语义级幂等（同名同参数）—— 只对恢复继承来的 sig 键生效（2026-12-21）

- `toolCallSigKey(name, args)`：canonical JSON（对象键排序）+ FNV-1a 32 位 base36 →
  `sig:<name>#<hash>`；不可序列化 / 循环引用折成 `{}`。
- `markToolSigExecuted` + `TasksApi.markToolSignature`：`sig:` 键并进最近 run 的 executedCalls
  （同数组、同环形上限）→ 第 16 刀 `inheritExecutedCalls` 会带上。
- `agentTurn`：成功工具调用记 sig 键；跳过判据 = 同 `round:id` 或 `inheritedSigs` 命中（仅恢复时
  从上一 run 继承的 `sig:` 键）。**同 run 内重复同名同参数照常执行** —— 第 1 版误杀
  `agentEval` round-limit 的 12 次 `context_read{}`，改 scoped 后绿。
- 边界：只对上一 run 成功过的同名同参；更早 run 不带；32 位 hash；不可序列化参数折空参签名。
- 测试：tasks +2、useTasks +1、agentTurn +1 → 单测 3362 → **3366 通过**（3368 条 / 181 文件）。

### Loop v2 第 16 刀：跨 run 幂等继承（2026-12-21）

- `inheritExecutedCalls(tasks, id)` + `TasksApi.inheritExecuted(taskId)`：恢复时把上一 run 的
  `executedCalls` 并进最近一次 run（Set 去重 + 环形上限）；无上一 run / 无键 / 没新增 ⇒ 原引用。
- `agentTurn.streamTurn`：`prevCheckpoint` 存在 → `deps.tasks?.inheritExecuted?.(turnTaskId)`。
  之后 `runToolPhase` 的 `doneKeys` 命中继承键 → 同一 `round:id` 重放不再 runStep（走既有跳过）。
- 边界：**只挡同 id 重放**（模型新起的 call id 不命中 → 语义级去重仍未做）；只继承紧邻上一 run；
  旧 run 的 executedCalls / checkpoint 仍保留；E2E 未跑。
- 测试：tasks +1、useTasks +1、agentTurn +1 → 单测 3359 → **3362 通过**（3364 条 / 181 文件）；
  tasks 覆盖 100%；typecheck / build 绿。

### Loop v2 第 15 刀：完整 checkpoint（二）—— 续任务时把待回灌结果带进新 run（2026-12-21）

- 新增 `checkpointRestoreText(cp)`：一段「（checkpoint 恢复）…」user 文本，列出 pending 工具结果，
  码点截 `TASK_RUN_CHECKPOINT_RESTORE_MAX = 12000`，超长标「…（已截断）」。
- `agentTurn.streamTurn`：round 1 / origin user / `turnTask.runs[-2].checkpoint` 存在 →
  首条 user 文本 = 原输入 + 恢复文本；其余轮不变。看 runs[-2] 因为 beginTask 的 reopen 追加了
  最后一条 run（checkpoint 在前一条）。
- 「继续任务」（resumePrompt 已带提示）发出去后，新 run 开头就能看到完整的 pending 工具结果。
- 边界：不是回放 tool_calls 结构；**跨 run 幂等未做**（新 run executedCalls 为空，模型重调同一
  工具会再执行）；只在首条 user 注入，仍要用户点继续并发；旧 checkpoint 不过期；E2E 未跑。
- 测试：tasks +1、agentTurn +1 → 单测 3357 → **3359 通过**（3361 条 / 181 文件）；tasks 100% 覆盖。

### Loop v2 第 14 刀：完整 checkpoint（一）—— 工具续轮前的中间态落账（2026-12-21）

- `TaskRun.checkpoint?: { round, pending, at }`：工具已执行、结果没回灌的中间态（pending 是
  `toolResultLine` 行文，≤20 条 × ≤8000 码点）；读档清洗；旧档没有 = 无。
- `setRunCheckpoint` / `clearRunCheckpoint` + `TasksApi.saveCheckpoint` / `clearCheckpoint`。
- `agentTurn`：runToolPhase 在续轮 `streamTurn` 前 save；请求受理后 clear；`settleTask` 结算时也清
  （`settleStaleTask` 不清 → 崩溃后仍留 checkpoint）。
- `resumePrompt` 追加「上次停在工具循环第 N 轮，有 M 条工具结果没回灌」；TaskPanel 显示
  `data-run-checkpoint` 一行。
- **没有自动恢复执行**：不把 pending 回灌到新 run，仅提示；旧 checkpoint 无过期清理；E2E 未跑。
- 测试：tasks +3、useTasks +1、agentTurn +1 → 单测 3352 → **3357 通过**（3359 条 / 181 文件）；
  tasks 100% 覆盖；typecheck / build 绿。

### Loop v2 第 13 刀：标准工具消息协议（`assistant.tool_calls` + `role:"tool"`）（2026-12-21）

- `OutgoingMsg` 加 `role:'tool'`、`tool_calls?`、`tool_call_id?`；`applyNativeToolProtocol(messages, turns)`
  把合成 `（工具结果）` user 消息投成标准 `assistant(tool_calls)` → `role:'tool'`（content 复用
  `toolResultLine`：MCP 来源标记照旧）；`streamTurn.buildFor` 在 supportsTools 时套用它
  （普通轮 / 不支持工具 / wrapUp 不变）。
- Rust `Msg` 加可选 `tool_calls: Option<Value>` / `tool_call_id: Option<String>`
  （`skip_serializing_if` → 老请求体逐字不变）；7 处 Msg 字面量补 None。
- 新增 `openai_compat::history_view`：落历史前把 `role:'tool'` 折成 user +「（工具结果）」前缀
  （否则 `merge_messages` 的「最后一个 user」边界错位会重复追加）；assistant.tool_calls 只留原文。
- 边界：只投最近一轮工具续轮（更早的仍是合成 user 文本）；历史落盘无 tool_calls（不可回放）；
  Rust 全量未编译（mini-crate 34 过 / 2 个 net 桩失败；openai_compat 仅 rustfmt 过）；E2E 未跑。
- 测试：aiChat +5、agentTurn 的 S1 用例改断标准协议并补 `toolSource` → 单测 3347 → **3352 通过**
  （3354 条 / 181 文件）；aiChat 分支覆盖 100%。

### Loop v2 第 12 刀：后台审批等待超时（2026-12-21）

- `SCHEDULED_APPROVAL_TIMEOUT_MS = 5 * 60_000` + `startScheduledApprovalTimeout(host, ms?)`：
  `watch(host.run.approvalCount)` 一有挂起审批就起 timer → 到点仍挂着 →
  `host.run.flushApprovals()`（按拒绝收尾）+ notice「…已按拒绝收尾 —— 需要这次写操作请在对话里重新发出」；
  期间用户允许 / 拒绝（count 回 0）→ 清 timer，不误伤；返回 `stop()`。
- `App.vue` 对 `scheduledHost` 调 `startScheduledApprovalTimeout`（默认 5 分钟）。只作用于后台。
- 测试：`scheduledAgent.test.ts` +1（fake timers 覆盖到点与按时 resolve 两条路）：
  单测 3346 → **3347 通过**（3349 条 / 181 文件）。

### Loop v2 第 11 刀：workflow 每步的 run 标的「第 N 步 · prompt」标签（2026-12-21）

- `TaskRun.label?: string`：读档清洗（折空白、trim、截 `TASK_RUN_LABEL_MAX = 80` 码点，
  非字符串 / 空丢字段不丢 run）。
- `labelLastRun(tasks, id, label, at)` 纯函数 + `TasksApi.labelRun`：只贴最近一次 run，
  空 / 找不到任务 / 没有 run / 标签没变 ⇒ 原引用。
- `useWorkflow`：每步 `await runStep(...)` 后贴 `第 N 步 · <step.prompt>`（失败那步也贴）。
- `TaskPanel` run 行显示 run label（`data-run-label`）。
- 测试：tasks +2、useTasks +1、useWorkflow +1 → 单测 3342 → **3346 通过**
  （3348 条 / 181 文件）；tasks / useTasks 覆盖保持 100%；typecheck / build / 覆盖率绿。
- 仍缺：workflow.runs 与 task 的互链字段；旧 run 无 label。

### Loop v2 第 10 刀：workflow 整条 = 一条 task（每步一条 run）（2026-12-21）

- `TasksApi.startShell(goal)`：建 running 但 `runs: []` 的任务壳（第一步 reopen 才补 run）。
- `scheduledAgent.ts`：`ScheduledRunOptions { taskId }` 第三参数；runOne 在 `reset()` 后
  `host.armResume(taskId, null)` → agentTurn 的 beginTask 走 reopen → 同一条任务追加一条 run；
  ScheduledHost Pick 加 `armResume`，ScheduledRunAgent 加第三参数。
- `useWorkflow`：options `tasks?: TasksApi`；execute 开头 `startShell('工作流：' + flow.name)`，
  每步 `runStep(..., flowTask?.id)`；失败时 `settle(flowTask.id, 'failed')`（已结算 no-op）。
  `App.vue` 的 createWorkflow 传 tasks。
- 边界：task.goal = `工作流：<flow name>`；workflow.runs 与 task 无互链字段；每步 run 的
  rounds/executedCalls/usage 独立；无 stepId 落账；无 E2E。
- 测试：useTasks +1、useWorkflow +2、scheduledAgent +1 → 单测 3338 → **3342 通过**
  （3344 条 / 181 文件）；useTasks 覆盖保持 100%；typecheck / build / 覆盖率绿。

### Loop v2 第 9 刀：前后台并发第一刀 —— 后台起跑前等前台空闲（2026-12-21）

- `createScheduledRunner(host, opts?: { waitUntilIdle?: () => Promise<void> })`：drain 循环在
  `runOne` 之前 `await waitUntilIdle()`（后台 job 起跑前先等前台空闲 = 前台优先）。
  等的时候 `running=true`、`pending` 照旧；等待抛错 → 该 job `{ text:'', error, conversationId:null }`，
  队列继续（不卡死）。
- `App.vue`：`foregroundIdle()` 用 `watch(agentForeground.busy)` 等 front busy=false，
  传给 `createScheduledRunner(scheduledHost, { waitUntilIdle: foregroundIdle })`。
- 只管**起跑前**：后台跑起来后前台再发消息仍可并行（不抢占）；无超时 / 无优先级。
- 测试：scheduledAgent +1；单测 3337 → **3338 通过**（3340 条 / 181 文件）。

### Loop v2 第 8 刀：后台待审批也进侧栏 / 悬停角标（2026-12-21）

- `App.vue`：`approvalBadgeCount = computed(() => agentForeground.run.approvalCount.value +
  scheduledApprovals.value.length)`；AppSidebar / AppDock 的 `:task-badge` 都改用它。
- 两处 badge 的 title 改为「对话里的去对话坞，后台（定时 / 工作流）的去任务页」。
- 仍只能在任务页点允许 / 拒绝；没有单测改动（App 装配）；E2E 未跑。

### Loop v2 第 7 刀：调度统一第 4 小步 —— 后台审批推给任务页（2026-12-21）

- 删掉 `denyBackgroundApprovals`（第 6 刀的自动拒绝只是过渡）：后台写工具等用户真正点头。
- `scheduledAgent.ts`：新增 `pendingScheduledApprovals(turns)`（纯函数：只收 `step==='pending'`
  的后台工具步骤 → `{ id, name, argsHint, round }`）与 `ScheduledApprovalsApi`。
- `App.vue`：`provide('scheduledApprovals', { list: computed(...scheduledHost.turns...),
  resolve: (id, ok) => scheduledHost.resolveApproval(id, ok) })`。
- `TaskPanel.vue`：顶部新增「后台运行等你同意」区块（`data-scheduled-approvals` /
  `data-scheduled-approval` / `data-scheduled-allow` / `data-scheduled-deny`）；
  允许 → 工具执行，拒绝 → TOOL_DENY_TEXT。任务页顶部说明改为「定时任务与工作流的运行也会
  落在这里（同一个 agent 循环；后台写工具仍需你同意）」，E2E 旧断言同步。
- 边界：只有任务页能看到（ChatDock 不显示；侧栏 badge 仍只数前台）；后台队列串行，审批
  等待会挡住后面的后台任务；无等待超时；E2E 未跑。
- 测试：`scheduledAgent.test.ts` auto-deny 用例换成 pendingScheduledApprovals 用例；
  单测 3337 通过 / 2 跳过（3339 条 / 181 文件）。

### 修复：desktop-probe spawn 失败用例在非 Windows 上误报（2026-12-21）

- `tests/scripts/desktop-probe-spawn-failure.test.ts` 的第三例（「路径存在但不可执行 ⇒
  EFTYPE ⇒ SPAWN-FAIL」）只在 Windows 成立：Windows 的 libuv 对非可执行文件**同步抛
  EFTYPE**；POSIX 的 `execvp` 遇到 ENOEXEC 会把无 shebang 的文本交给 `/bin/sh`，既不抛也
  不发 `'error'`，探针于是进入 30 秒等待（WSL 上表现为超时后只剩 STALE-NOTE 输出）。
- 该用例改为 `it.skipIf(process.platform !== 'win32')`（加注释说明原因）；探针本身只测
  Windows 桌面版（默认路径 / WebView2 / PowerShell），不在 Linux 改期望值凑绿。
- 结果：WSL 全量 **3337 通过 / 0 失败 / 2 跳过（3339 条 / 181 文件）** —— 之前挂着的那条
  `desktop-probe-spawn-failure` 不再红；`--coverage` 不再需要 `--exclude` 它，门禁仍绿。
  Windows 上这条用例照旧运行。

### Loop v2 第 6 刀：调度统一第 3 小步 —— 后台工具开启 + 审批按拒绝收尾（2026-12-21）

- 后台宿主（cron / workflow 的 runAgent）**启用工具**：provider 原样，不再把 `supportsTools` 置 false；
  只读工具直接跑，trace / 产物 / usage 记账走同一套 agentTurn。
- 新增 `denyBackgroundApprovals(host)`：`watch(host.run.approvalCount)`，一有挂起审批就
  `host.run.flushApprovals()` → 所有 waitApproval resolve `false`（复用 agentRun 既有「按拒绝收尾」，
  不冒充用户允许）→ 工具执行器回喂 `TOOL_DENY_TEXT`。后台没有 ChatDock 审批按钮，所以写操作
  一律被拒；**文案仍是「用户拒绝」的说法**（已知缺点）。
- `App.vue`：后台 providers 不再映射 supportsTools；`scheduledHost` 创建后调 `denyBackgroundApprovals`。
- 测试：`scheduledAgent.test.ts` +1（真 `createAgentRunControl`：挂起 → 自动 flush 成 false，再次挂起也拒）。
  单测 3336 → **3337 通过**（3339 条 / 181 文件；含 probe 1 失败 1 跳过）；typecheck / build / 覆盖率绿。
- 仍缺：审批推给 UI、拒绝文案参数化、workflow 每步的来源/链接、前后台并发策略、E2E。

### Loop v2 第 5 刀：调度统一第 2 小步 —— 后台 agent 宿主 + 串行队列（2026-12-21）

- 新增 `src/vue/scheduledAgent.ts`：`createScheduledRunner(host)`（FIFO，后台并发度 1），
  每次 `reset()` → 设 `providerId` → `host.runTurn(prompt, [], [], 'user')` → 等 busy 回 false →
  读最后 assistant → `{ text, error?, conversationId }`；抛错转 error、队列不卡；`pending`/`running`。
- `useCron` / `useWorkflow` 新增 `runAgent` 注入：给了就走后台 agent 循环（不再直连 ai_chat；
  cron 的建任务 / usage / settle 交给后台宿主，避免双记）；不给 = 旧路径 fallback。
- `App.vue`：在 agentForeground 之后建**第二个 createAgentForeground 后台宿主**（独立
  `createAiSessions()`、`taskQueue: null`，共用 tasks / usageLedger / actionExec / mcp 等），
  接到 `createScheduledRunner`；cron / workflow 的 `runScheduled` 占位在宿主就绪后回填。
- **后台暂不放工具**（providers 的 `supportsTools` 置 false）：写工具审批还没路由到后台。
- 测试：scheduledAgent +4、useCron +2、useWorkflow +2 → 单测 3328 → **3336 通过**
  （3338 条 / 181 文件；含环境相关 probe 1 失败 1 跳过）；typecheck / build / 覆盖率绿。
- 未 E2E；workflow 每步是一次独立后台运行（独立 task）；与前台 run 不互斥。
  设计：`docs/design/SCHEDULED-AGENT.md`、`LOOP-V2.md` 第 5 刀。

### Loop v2 第 4 刀：调度统一第一小步 —— 定时执行落任务账本（2026-12-21）

- `CronOptions.tasks?: TasksApi`（App 传同一份 App 级 tasks；不传 = 老行为零副作用）。
- `useCron.execute`：选到 provider → `tasks.start(task.prompt)` 建任务；找不到 provider
  也建一条并立即 `settle(failed)`；`usage` 事件 → `recordUsage(ledgerTask.id, ev.usage)`；
  `invoke('ai_chat').then` → `attachRun(ledgerTask.id, convId)`；`settle()` 按成败把任务记
  `failed` / `done`（`cron.runs` 照旧）。
- `App.vue` 的 `createCron` 传入 `tasks`；`TaskPanel` 范围说明改为「定时任务的运行也会落在这里
  （直连摘要通道，无工具循环）；工作流的运行暂未并进来」。
- **仍未**把 cron 换成 agentTurn（仍直连 ai_chat、无 tools、不进队列、无 accept 核验）；
  workflow 未并入；没有来源字段。
- 测试：`useCron.test.ts` +2（建任务 / usage / attachRun / settle；无 provider / 错误帧 → failed）。
  单测 3326 → **3328 通过**（3330 条 / 180 文件）。`useCron.ts` 分支 78.65%（地板 75）。
  正本：`docs/design/LOOP-V2.md` 第 4 刀。

### Loop v2 第 3 刀：工具调用幂等键（2026-12-21）

- 新幂等键 `toolCallKey(round, id)` = `round:id`（id trim 最长 80 码点；空 / 坏 round ⇒ 空串）。
- `TaskRun.executedCalls?: string[]`：本运行**成功执行**过的键，环形保留最近 120 条
  （`TASK_RUN_EXECUTED_MAX`）；读档清洗：非字符串 / 空 / 超 160 码点丢弃、trim 去重。
- 纯函数 `hasExecutedToolCall` / `markToolCallExecuted`（只增 / 去重 / 找不到任务、无 run、
  空 key ⇒ 原引用）；`TasksApi.markToolCall` 落盘（变更才 commit）；失败不记账，允许重试。
- `agentTurn`：
  ① `streamTurn` 的 `toolHandedOff` —— 同一条流重复的 `done{tool}` 只交棒一次（修掉两次
     `runToolPhase` 在第一个 await 前都读到同一批 running steps → 工具跑两遍的竞态）；
  ② `runToolPhase` 开头从最近 run 的 `executedCalls` 建 `doneKeys`，命中 → 不调 `runStep`、
     不写产物 / trace，回灌 `ToolResult{ok:true, result:'…按幂等跳过…'}` 并给时间线补 `toolEnd` ok；
  ③ `r.ok` 且有 taskId → 记 `doneKeys` + `deps.tasks?.markToolCall?.(…)`。
- 测试：tasks +5、useTasks +1、agentTurn +2（重复 done 只跑一次；预置幂等键命中 → runStep 不调用）；
  agentForeground 假 TasksApi 补 `markToolCall`。单测 3318 → **3326 通过**（3328 条 / 180 文件）。
- 不做：跨 run 幂等（继续任务是新 run）；不改 ToolTrace schema；不是跨进程去重事务。
  设计：`docs/design/LOOP-V2.md` 第 3 刀。

### Loop v2 第 2 刀：run.rounds 落账（2026-12-20）

- `TaskRun.rounds?: number`：本次运行最后一次请求的 `round` 号（1 起；含收尾总结轮 MAX+1）。
  读档只收 ≥1 的数、向下取整、钳到 `TASK_RUN_ROUNDS_MAX = 1,000,000`；坏值丢字段不丢 run。
- `tasks.recordRunRound(tasks, id, round, at)` + `TasksApi.recordRound`：记到最近一次 run，
  只增不减；找不到任务 / 没有 run / 非法轮次 / 没变大 → 同引用（不写盘）。
- `agentTurn.streamTurn`：在真正 `agentStream.run(...)` 之前
  `deps.tasks?.recordRound?.(turnTaskId, round)`（可选调用，老假对象不炸）；收尾总结轮也记。
- TaskPanel run 行新增「最后请求：第 N 轮」（`data-run-rounds`）。
- 测试：tasks +3、useTasks +1、agentForeground 假 TasksApi 补 `recordRound`、
  agentTurn 收尾用例断言 `run.rounds = 13`：单测 3314 → **3318 通过**（3320 条 / 180 文件）。
- 只是运行状态持久化的地基（读档可见 / 崩溃后也留得下跑到哪），**不是**完整 checkpoint：
  还不存待回灌结果、不自动恢复执行、不影响判定。正本：`docs/design/LOOP-V2.md` 第 2 刀。

### Loop v2 第 1 刀：轮次预算 12 + 到限收尾总结（2026-12-20）

- `net-policy.json` 的 `limits.mcpMaxRounds` **4 → 12**（生成物 `MCP_MAX_ROUNDS = 12`；
  说明文字同步）。仍是单源，`agentTurn` 只读生成值。
- `agentStatus`：剩余工具轮次 ≤ 2 时追加一行「轮次提示」—— 不要再开新工具调用，先用文字
  总结已完成 / 未完成 / 建议的下一步（用户可以点「继续任务」接着做）。
- `agentTurn`：到限不再直接 `finishToolPhase('failed')` —— 先 `await streamTurn(WRAP_UP_PROMPT,
  round + 1, ..., wrapUp=true)` 发**一次不带 tools 的收尾总结请求**（不 prepareTools、不计工具轮；
  意外 `done{tool}` 直接收尾防无限循环）。收尾的 done **不算自然完成**：不写 verification、
  不自动补轮，直接 failed；notice 写明「上限」与「继续任务」；队列暂停。
  F-20 的 `round + 2 <= MAX_TOOL_ROUNDS` 自动补轮条件沿用（最后一轮后不会再补）。
- 测试：agentTurn 轮次预算用例改到第 11 轮不补；新增「12 轮 → 第 13 次无 tools → failed + 提示」；
  agentStatus 提示用例；E2E 上限用例（12 轮 + 12 次审批 + 第 13 次收尾，先等 busy 清掉再核账本）；
  eval `round-limit` 用例（13 回合、`rounds: runLimit + 1`、`noticeHas: '继续任务'`）。
- 单测：+2（agentStatus 1、agentTurn 1），3312 → **3314 通过**（3316 条 / 180 文件）；
  eval 19/19 通过；`net-policy-check` 53/53 通过；typecheck / build / 覆盖率门禁绿。
- 仍待（Loop v2 后续刀）：标准工具消息协议、工具幂等键、run 状态持久化、调度统一。
  设计正本：`docs/design/LOOP-V2.md`。

### 本地用量台账 v3：按月累计 + 月预算提示（2026-12-20）

- 新纯模块 `src/vue/usageLedger.ts`（落盘键 `modulo.usage.v1`，已登记 `DATA_KEYS`）：
  按**本地月份**分桶的 tokens 台账（prompt / completion / total / calls）+ 可选 `budgetTokens`
  （10,000–1,000,000,000，缺省不设）。读档逐项清洗（坏月份键 / 坏桶丢、数字取整并钳到 1e12、
  只留最近 12 个月），`addUsage` 跨月自动换桶并裁剪旧月；`budgetStateOf` 给出
  `{used, budget, over, usedPercent}`（达到预算即 `over`，百分比封顶 100）。
- 存储胶水 `src/vue/useUsageLedger.ts`（`createUsageLedger(storage, now?)`）：读档 / 落盘 /
  `month` · `state` computed / `record` / `setBudget`（同值或非法返回 false 且不写盘）。
- 接线：`agentTurn` 收到 `usage` 事件时在任务账本之外同时记入月台账 —— **没有任务 id 的
  纯聊天也计**；`agentForeground` 透传 `usageLedger`；`App.vue` 建 App 级一份并
  `provide('usageLedger')`。
- 展示：设置 → 实验室「AI 模型服务」新增「本月用量」与「月预算（tokens）」输入
  （`data-usage-month` / `data-usage-budget` / `data-usage-budget-state` / `data-usage-over`）；
  任务页顶部显示「本月累计：… · 月预算 …」。超预算只给提示
  「已超出本月预算（只提示，不拦截发送）」—— **不硬拦**。
- 受测层新增 `usageLedger.ts` / `useUsageLedger.ts`（branches 100 地板）；新增
  `tests/vue/usageLedger.test.ts` 10 条、`tests/vue/useUsageLedger.test.ts` 4 条、
  `agentTurn` +1 条：单测 3297 → **3312 通过**（3314 条 / 180 文件）。
- 不做：价格 / 金额（没有可信单价表不编账单）、硬拦截、历史回填、cron / workflow / summarize
  的 usage；月台账与任务账本同取舍，不进备份 / 多端同步。正本：`docs/design/USAGE-LEDGER.md`。

### 上下文预算 v2：contextWindow / maxOutputTokens / token-aware 裁剪（2026-12-20）

- provider 新增两个可选数字（`ai-settings.v1`，留空 = 不启用）：`contextWindow`
  （1024–2,000,000 tokens）与 `maxOutputTokens`（16–131,072，且须小于 contextWindow）。
  读档 / 序列化 / 增改 / `checkDraft` 全走校验；老文档零变化。设置页「实验室」新增
  两个输入框（`data-ai-context-window` / `data-ai-max-output-tokens`）。
- 新纯模块 `src/vue/tokenBudget.ts`：`estimateTokens`（ASCII 4 字符 / token 向上取整、
  非 ASCII 1 码点 / token、每消息 +4 —— **是估算不是 tokenizer**）；`estimateMessagesTokens`；
  `outputReserveTokens`（没配 maxOutputTokens 时默认 1024）；`fitMessagesToWindow`
  （在 contextWindow − 输出预留 − 工具 schema 估算内，对历史字符预算做二分）。
- `agentTurn`：**配了 contextWindow 才启用**。buildMessages 闭包在 [0, historyChars] 内二分找
  最大可容纳档；最小档（buildMessages 的 2000 字符下限）仍超 ⇒ 发请求**之前**抛错
  （气泡 error、任务 failed、队列暂停，零请求），报错带估算 tokens / 可用预算 / 窗口与改法。
  未配 contextWindow ⇒ 老行为逐字不变。
- Rust：`ProviderCfg.max_output_tokens: Option<u32>` → `run_chat` → `chat_body(..., max_tokens)`；
  只在 `Some(n>0)` 时写 `max_tokens`；`ai_summarize` 仍 None。旧请求体没有这个键。
- 受测层新增 `src/vue/tokenBudget.ts`（branches 100 地板）；新增 `tests/vue/tokenBudget.test.ts` 7 条，
  aiSettings +3、agentTurn +3；单测 3284 → **3297 通过**（3299 条 / 178 文件）。
- 未做：真实 tokenizer、价格 / 月预算（v3）、上下文窗口自动识别、历史原文改写。
  设计正本：`docs/design/TOKEN-BUDGET.md`。

### 用量计量 v1：usage → 任务累计 → 任务页（2026-12-20）

- 契约：`AiEvent` 新增 `usage` 事件
  `{"t":"usage","usage":{"promptTokens":…,"completionTokens":…,"totalTokens":…}}`；
  Rust `TokenUsage` 与 TS `TokenUsage` 同名同形，`events.rs` 黄金测试锁定。
- Rust：SSE 解析 `usage`（`choices: []` 的独立末块也认，之前会被 `next()?` 丢掉）；缺 total 用
  prompt + completion 补齐；`usage:{}` 不产帧；`run_chat` 把 usage 原样发成 `AiEvent::Usage`。
- 请求：provider 新增可选 `streamUsage: true`（默认 false）→ `chat_body` 带
  `stream_options: { include_usage: true }`；关闭时请求体逐字不变；`ai_summarize`（非流式）永不带。
- 设置：实验室 provider 表单新增「流式用量（usage）」勾选（`data-ai-stream-usage`），
  读写走 `aiSettings` 的清洗 / 序列化 / 增改路径。
- 账本：`TaskRun.usage = {promptTokens, completionTokens, totalTokens, calls}`；`addRunUsage` 按
  「最近一次 run」累计（多轮工具续轮 / 自纠补轮同 run 累加，`calls` +1），上限 `RUN_USAGE_MAX = 1e12`；
  `parseTasksDoc` 清洗坏形状（丢字段不丢 run）；`taskUsageTotal` 跨 run 求和；`usageText` 人话。
- 接线：`agentTurn` 收到 usage 事件 → `tasks.recordUsage(turnTaskId, usage)`（无任务时静默跳过；不动气泡）。
- 展示：任务页 run 行显示「用量：…」（`data-run-usage`）、任务行显示「累计用量：…」（`data-task-usage`）；
  无 usage 数据时不显示（不造 0）。
- 单测：新增 9 条（aiChat 1 / tasks 4 / useTasks 1 / agentTurn 2 / aiSettings 1）：
  3275 → 3284 通过（3286 条 / 177 文件）。
- 未做（v1 明确非目标）：价格 / 预算 / 上下文窗口 / token-aware 压缩 / cached tokens / summarize usage。
  设计正本：`docs/design/USAGE-ACCOUNTING.md`。

### F-36 本地写路径下沉 v1：AI 记忆域 Rust 命令（2026-12-22）

- 判据④「本地 JS 写路径下沉 Rust」首刀：新增 `src-tauri/src/ai/memory.rs`，把
  `modulo.memory.v1` 的 `memory_add` / `memory_edit` / `memory_remove` /
  `memory_replace` 四条命令下沉到 Rust（40 条上限 / 200 字上限 / 折叠空白判重 / 来源枚举
  / 同一套拒收文案；`storage::write_doc_raw` 原子写；拒收不写盘），前端只保留镜像。
- `MemoryApi` 改为异步；`useMemory.ts` 新增 `createMemoryRemote(storage, bridge)`
  （桌面端四条字面 invoke；web / 单测仍用 `createMemory` 本地实现）；`App.vue` 按
  `isDesktop` 选择；`actionExec.apply` / `runOneAction` / `runActions` 异步化，
  ChatDock 按批 await，任务页改记忆与 AI 实验室删除适配异步；`lib.rs` 注册四条命令，
  `tauri-stub.js` 以同形 `{entries, rejected}` 实现并写同一 stub 文档。
- 测试：Rust `ai::memory` +4（Rust 278 → 282）；TS `aiMemory` +2（remote bridge）；
  既有 3 条 E2E 加强为断言真调用 `memory_add/edit/replace/remove` 且不再经 `write_doc`
  落 memory 键（E2E 条数 255 不变）。
- 边界：仅 AI 记忆域且仅桌面端；卡片 / 资料 / 技能 / 版面 / 设置 / 任务账本等仍在 TS；
  审批语义未变；通用 `write_doc` 仍保留给备份 / 恢复 / 其它域；判据④仍为部分成立。
- 单测 3322 → 3324 / 178 文件（+2）、JS 837.2 → 838.22 kB、CSS 214.48 kB 不变、
  Rust 278 → 282（+4）。

### F-35 MCP 子进程作业对象收容（OS 层进程树约束 v1，2026-12-22）

- 新增 `ai/mcp/containment.rs`：Windows 上用 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）
  收容 MCP 子进程；`CREATE_SUSPENDED` 起进程 → 放入作业 → ToolHelp 找主线程 `ResumeThread`，
  任一步失败都清理并拒绝（不回落到裸 spawn）；`Session` 持有 job handle，Drop 与超时分支
  都先 `TerminateJobObject` 再收尸直接子进程。会话结束 / 应用崩溃时整棵进程树（含 wrapper
  派生孙进程）由内核终止。非 Windows 无实现（fail closed）；不设资源上限、不允许 breakaway。
- Cargo 的 `windows` crate 增 `Win32_Security` / `Win32_System_JobObjects` /
  `Win32_System_Diagnostics_ToolHelp` 三个 feature（不新增 crate）。
- 夹具 `fake-mcp-wrapper.cmd` + `fake-grandchild-beat.js`；Rust +2 条真子进程用例（Drop /
  超时后孙进程心跳停止），MCP 共 116 条、Rust 276 → 278。
- 边界：只是进程树生命周期收容，**不是权限沙箱**（不限制文件系统 / 网络 / 令牌，无资源配额）；
  只覆盖 MCP Session spawn；本地 JS 写路径仍未下沉 Rust；判据④仍为部分成立。
- 单测 3322 / 178 文件、E2E 255、覆盖 95.26%、JS 837.2 kB、CSS 214.48 kB 均不变；Rust 276 → 278（+2）。

### F-34 全局 / 月度 / 任务级预算与费用估算（成本上限 v3，2026-12-21）

- Rust `history.rs` 新增 `UsageStats` 与 `ai_usage_stats(since)`：只读聚合全部会话 assistant
  历史消息的已确认 token（总 / 本月，按 `ts >= since`）、已知与未知条数；缺 total 时用
  prompt+completion 精确和，不估算。
- `tokenBudget.ts` 新增全局 / 月度预算状态与文案、未加载如实拒绝、`monthStartSec`（本机时区
  月界）、`usageCost` 费用估算（按配置单价 × prompt/completion；不做汇率换算）。
- AI 文档顶层新增 `globalTokenBudget / monthlyTokenBudget / taskTokenBudget`（100–10,000,000，
  留空不限；独立 `parseAiBudget` 读侧，老文档缺键形状不变）；provider 新增 `currency`（CNY/USD、
  缺省 CNY）与 `inputPricePerM / outputPricePerM`（成对 0–1,000,000）。AiLab 设置页可编辑预算与
  单价，列表显示单价。
- `agentForeground.runTurn` 与 `ChatDock.send/summarize` 发起前核验本会话 / 全局 / 本月 /
  单任务上限（超限或全局统计未加载拒绝并写 notice）；`agentTurn` 在带 usage 的 done 上累计
  `Task.usage.totalTokens`（`useTasks.recordUsage` 落盘）；ChatDock 控件行显示全局 / 本月用量与
  估算费用，TaskPanel 显示任务用量。
- 边界：统计只读已落盘历史（空回复 / 关统计轮记未知）；单任务仅在发起新请求前拦截；费用是
  用户单价估算、非账单；错误 / 摘要 / 流式中轮不计；`ai_chat` wire 未改。
- 单测 3301 → 3322 / 178 文件（+21，含 1 条既有 skipped）、E2E 252 → 255（+3）、Rust 275 → 276（+1）。

### F-33 用量持久化 + usage 统计兼容开关（成本上限 v2，2026-12-21）

- `HistoryMsg` 增可选 `usage`（camelCase，旧档不写键）：`upsert_conversation` 只把本轮 usage
  挂到本次追加的最后一条 assistant 回复上（空回复只落 user 时不挂）；`turnsFromHistory`
  校验后还原 `ChatTurn.usage`，刷新 / 切会话后累计与单会话上限继续生效。
- provider 增 `usageStream` 开关（默认 true，仅 false 写盘；Rust `ProviderCfg` 缺键默认
  true）：关掉后流式请求不发 `stream_options`，兼容不认该字段的服务端（该服务用量记未知）；
  AiLab 表单可勾选、列表关闭时标「usage 统计：关」。
- 仍无全局 / 月度 / 任务级预算；不换算货币；空回复轮 usage 不落历史。
- 单测 3298 → 3301 / 178 文件（+3）、E2E 251 → 252（+1）、Rust 272 → 275（+3）。

### F-32 token 用量与单会话上限 v1（2026-12-21）

- 流式 `chat_body` 加 `stream_options: {include_usage: true}`；SSE 解析独立的 usage chunk
  （`choices: []` 也能认领，缺 total 用 prompt+completion 精确相加）；`AiEvent::Done` 增可选
  `usage`（无 usage 时旧 JSON 形状逐字不变），`openai_compat` 把流尾 usage 带回 Done。
- 前端新增 `tokenBudget` 纯判定层（只统计服务端 usage、不估算）；`ChatTurn.usage` 承接
  done.usage；provider 可设 `tokenBudget`（100–10,000,000，留空不限，Rust 忽略该前端键）；
  控件行显示 `已用 X / Y token`，80% 接近提醒，≥上限禁用发送 / 排队 / 摘要并拦「照做」续轮。
- 边界：上限是当前会话内存内累计（刷新/新对话清零）；不换算货币；工具往返/自纠不中途截断；
  `stream_options` 对严格服务端可能不兼容（v1 无开关）。
- 单测 3281 → 3298 / 178 文件（+17）、E2E 250 → 251（+1）、Rust 271 → 272（+1）。

### F-31 上下文来源回执 v1（RAG 溯源，2026-12-19）

- `aiChat` 新增 `ContextReceipt` + `contextReceipt(...)`；`aiMemory.memoryInjectedCount` 与
  `memoryBlock` 共用预算挑选逻辑。用户首轮在 `ChatTurn.sources` 记下 chip / 附件 / 常驻记忆
  实际注入条数 / 引用块是否超预算截断（自动续轮不重复记）。
- ChatDock 在用户气泡下显示「本轮上下文来源」回执：资料 / 技能 / 卡片 chip（点开复用深链）、
  文件、常驻记忆条数、截断提示；只记确定注入的事实，不证明模型实际引用。
- 单测 +6（3281）、E2E +1（250）。

### F-30 MCP 子进程环境变量收紧（2026-12-19）

- `wire.rs` 起 MCP 子进程前 `env_clear()` + 按系统必需变量白名单（Windows：PATH / PATHEXT /
  SystemRoot / ComSpec / TEMP / TMP / USERPROFILE / APPDATA / LOCALAPPDATA / ProgramFiles 等；
  非 Windows：PATH / HOME / USER / TMPDIR / LANG 等）从父进程复制；父进程里的 token / 密钥类
  变量与 `NODE_OPTIONS` 不再传给 MCP server。
- 假 server 新增 `--env-echo`，真子进程测试断言 `MODULO_TEST_SECRET` 不可见、`PATH` 与
  HOME/USERPROFILE 仍在；Rust 单测 270 → 271。

### F-29 MCP 列工具也过原生确认（2026-12-19）

- `mcp_list_tools` 起子进程前也过 Windows 原生 MessageBox 确认（`ListNativeGrant` 按 server id
  + 启动配置指纹记授权；同一配置本次运行只弹一次，配置改过重新弹；与 `mcp_call` 共用单飞
  闸门；拒绝 / 非 Windows 都 fail closed，不记授权、不起进程）。
- 前端 `useMcpExecution` 记住本会话 `MCP_DENY:` 拒绝，`gather` 不再每轮重弹；设置页「列工具」
  显式重试（`{ retry: true }`）、重新允许或 `forget` 才清掉记忆。
- Rust +5 条单测（270）、前端 +2 条（3275）；E2E 仍 249。

### 组件层 E2E 第三批：工作流建流程（2026-12-19）

- 新增 `tests/e2e/workflow-create.spec.ts` 五条真浏览器用例，补上「建流程」表单此前只有单测口径的
  那段：两步流程的列表行与字段级落盘（id 形 / 步骤 id 与 `-1` 后缀 / 默认 provider / `createdAt` 秒）、
  reload 读回；步数 2–6 闸门与逐条删到 1 步的拒收；空名禁用、空步 / 2001 字步骤 / 41 字名字逐字拒收
  且不碰盘；provider 双服务 / 单服务 / 无服务三形态；六条上限、取消与两步删除（该流 `runs` 一并清）。
- 无模型服务时「建工作流」按钮只按名字禁用（填名后可提交、生成 `providerId:''` 的流程）——本批
  如实钉住现状，不改产品代码。E2E 244 → 249；单测 3273 / 177 文件不变。

### F-28 库内编辑的撤销 + 产物账本的追加式更正（2026-12-18）

- `contentHistory` 新增 `setExtra` / `extraSnapshot` / `recordExternal`：App 把记忆 / 资料 / 技能
  三份库的快照挂进同一条内容撤销栈；三份 composable 补 `replaceAll`（清洗后落盘）。
  任务页改这三类库成功后登记一步，Ctrl+Z / Ctrl+Shift+Z 撤回 / 重做，盘上同步回填。
- 产物账本**不原地改写**：新增 `Task.corrections`（`{id, artifactId, text, at}`，≤20 条、
  正文 ≤120 字、只增不改），`useTasks.addCorrection` 落盘；任务页产物行「备注」可追加更正，
  空 / 超长 / 产物已不在就地拒收，已追加的更正列在原产物下方。
- 仍不做富文本编辑器（字段有意保持纯文本）；原账本记录不可改。
- 单测 +17（3273 条 / 177 文件）、E2E +2（244 条）。

### F-27 结果正文 v1：本机内置工具（2026-12-18）

- `ToolTrace.resultBody` / `resultTruncated`：本机内置工具的成功结果正文（≤2000 字，
  保留换行，只做安全归一 + 值级脱敏）；超出截断并标记。MCP / 外部来源**仍只存摘要**。
- 清洗层只认 `source:'builtin'`；MCP / 未知 / 无来源即便盘上有正文也丢掉；重读保留截断标记。
- 任务页执行链每条工具可展开「完整结果」，`<pre>` 限高可滚动。
- 单测 +1（内置正文 / 截断 / MCP 无正文）；E2E 242 不变，A1 用例补正文断言。

### F-25/F-26 浮窗行级定位 + 任务页直接改这一条（2026-12-18）

- 浮窗里的卡也能行级定位：主窗「定位」在 `focus_float` 后广播 `modulo:float-locate`
  （卡 id / kind / 行 id），浮窗只认领自己的卡，滚到 `data-todo-id` / `data-ledger-id`
  那一行并高亮；坏载荷 / 别的卡静默忽略。
- 任务页产物行新增「改」：待办正文、记账备注、记忆 / 资料 / 技能正文可就地编辑
  （预填当前正文、拒收理由就地显示）。写的是各数据层已有写函数（用户编辑，
  AI 动作入口不变），闸门与新增一致；产物标签仍是写入时那条审计记录。
- 新增单测 12 条（编辑函数 ×5、composable 落盘 ×3、浮窗载荷清洗 ×2 等）、
  E2E 3 条（浮窗事件、主窗广播、任务页编辑）；单测 3255 / E2E 242。

### F-21.1 旧档版本序号纠正（2026-12-17）

- 任务页「同目标第 N 次」不再沿 `revises` 链回溯，改为按**当前任务保留窗口内**
  同目标条数计；F-21 之前的旧产物没有链，升级后不会再出现「第 3 次报成第 2 次」。
- `revises` 仍保留为同一产物血缘身份（落盘 / 清洗），不再兼任计数；窗口外旧条目不追认。
- 单测用例替换一条（旧档无链计数回归 / 脏环按位置数 / 无目标按 1）；E2E 不变。

### F-23 结果摘要 v1：只记本机内置工具（2026-12-17）

- `ToolTrace.resultHint`：本机内置工具的结果摘要，单行、限 160 字、过现有值级脱敏；
  完整结果正文仍不入账。
- 隐私边界在清洗层再钉一遍：只接受 `source:'builtin'`；MCP / 未知来源 / 无来源
  即便盘上有 `resultHint` 也丢掉。
- 任务页「执行链」展开后显示「结果：…」；原生 tool-calling 与 `@@act` 读类两条路都记。
- 覆盖：单测 3242 条（+3）、E2E 238 不变、受测层分支 95.13%。

### F-23 v2 结果摘要：MCP 外部来源纳入执行链（2026-12-17）

- `ToolTrace.resultHint` 放宽到 `source:'builtin' | 'mcp'`：MCP / 外部来源的**单行 160 字摘要**
  也进任务执行链；无来源 / 未知来源 / 坏类型 / 脱敏后为空仍丢，完整结果正文仍不入账。
- 值级脱敏（`redactTraceError`）与 160 码点单行截断口径不变；`@@act` 读类产生点与任务页
  「结果：…」渲染不动；PRODUCT 判据③仍为 ⚠️ 部分成立。
- 覆盖：单测 **3242 → 3243 条 / 176 文件**（+1 条 MCP 凭据脱敏断言）、
  E2E **238 → 239 条**（复用 `mcp-execution.spec.ts` 既有桩，新增 MCP 真调用一条；
  `chat-dock.spec.ts` 既有 F-23 用例内补无来源反例）、受测层分支 **95.13%**、JS **808.35 kB** /
  CSS **211.77 kB**、Rust **265 条**不变。

### F-22 产物目标的库内深链（2026-12-16）

- 任务页产物的「定位」不再只到卡片：按目标类型跳到真正那一条 —— 资料 → 知识库页、
  技能 → 对话侧栏、记忆 → 设置「实验室」组；待办 / 记账回工作台后优先滚到卡内那一行
  （`data-todo-id` / `data-ledger-id`）。
- 行没渲染（已完成待办在收起页签 / 记账不在卡面最近 8 条）或卡在浮窗里时，如实退到
  卡片级定位；库内条目被删 / 网页版没有记忆面板就不摆按钮。只定位，不代点编辑控件。
- 新增 3 条真浏览器用例（资料、记忆+技能、记账行），C7 待办用例补行级高亮断言；
  E2E 235 → 238；单测 / 覆盖率 / Rust 不变。

### F-21 产物模型 v1：稳定身份 / 真实目标 / 修订链 / 打开卡片（2026-12-16）

- `TaskArtifact.id` 不再按列表顺序重发：旧档 `a1..aN` 原样保留，只在缺失 / 坏形状 /
  重号时从已认领的最大号往后补发。封顶挤出旧条目不会让留下来的条目改号。
- 新增 `TaskArtifact.target?: {kind,id,card?}`（`card|todo|ledger|memory|knowledge|skill`）：
  `addTodo` / `addLedger` 返回新行 id；记忆 / 资料 / 技能 / 摆卡用写入前后差分取 id；
  卡片类记实例 id。拿不到 id 就不填 —— 不按标签或「最后一条」反推。
- 新增 `TaskArtifact.revises`：同一任务里同一目标再写一次（便签追加 / 倒数日重设）
  自动指向上一条；任务页按链显示「同目标第 N 次」，不用运行序号冒充版本号。
  读档只保留指向前面的、同目标的、真的存在的链。
- 任务页：目标卡有落点时给「打开卡片」—— 主区网格里的卡回工作台滚动 + 短暂高亮；
  已在桌面浮窗里的卡把浮窗提到最前；当前宽度放不下 / 折叠行里的卡不摆按钮。
  不代点卡上的编辑控件。
- 覆盖：单测 3239 条（+9）、E2E 235 条（+1：修订链用例；打开卡片断言钉在既有 C7 用例里）；
  受测层分支 95.12%。

### 组件层 E2E 第二批：定时任务建任务（2026-12-15）

- 新增 `tests/e2e/cron-create.spec.ts` 五条真浏览器用例，补上「建任务」表单此前只有单测口径的
  那段：每天任务的列表行与字段级落盘（键清单证明「每天」的落盘表达是**没有** `weekday` /
  `monthday` 键，不是空数组）、周几多选与每月几号（`aria-pressed` 双向、`weekdayLabel` 无分隔符、
  `v-model.number` 落数字、列表三段式）、周报 / 月报模板与四类拒收逐字比对且盘上一个字节都不写、
  provider 选择器三形状与「已删服务」标记、无模型服务时按钮真禁用且点了不落盘。
- 不碰执行半（到点真跑 / `ai_chat` / 运行记录 / 看全文）与删除启停；上限按
  `CRON_MAX_TASKS = 8`、`CRON_PROMPT_MAX = 4000` 的实值断言。boot 的 `tick()` 会改盘，故时钟
  钉本地 08:00 且种子任务一律停用（停用既不算 due 也不算 missed）。E2E 229 → 234，
  其余规模数字不变。

### E1.1 F-20 真模型行为证据（诊断用例，2026-12-15）

- 新增 `real-autocorrect` 诊断场景：诱导首轮零工具（goal 明确要求），accept=`todo_add`，
  打开 `autoCorrect`；`diagnostic: true` 只在 `MODULO_EVAL_ONLY` 点名时跑，不混进 5 条自然基线。
- 实测：`nvidia/nemotron-3.5-lightning:free` 3/3 触发自纠但补跑轮仍不调工具 ⇒
  `failed/accept_missing`、停在 round 2（无二次补跑）；`nvidia/nemotron-3-ultra-550b-a55b:free`
  第 1 跑触发并成功（rounds=3、done/ok、todos=1），第 2–5 跑是适配器 120 s 超时（通道问题）。
- 只声称「补跑路径可触发且会终止、成功时能拉回 done」；不声称真实模型成功率提升。
  报告 `evidence/eval/agent-harness-e1-real.json`（gitignored）新增 `corrected` 列。

### M1 记忆 provenance：来源 / 时间 / 冲突 v1（2026-12-15）

- `MemoryEntry.source?: 'agent' | 'manual'`：`agent` = 对话里 AI 提议、用户点头；旧档缺省 =
  未记录，坏值丢弃不编造。`memory.add` 显式写 `source:'agent'`。
- system 块每行以系统前缀 `[来源=AI 提议 / 手动记录; 日期]` 开头（旧档 `[来源=未记录]`）；
  正文在注入副本折单行/去控制符，存储原文不动 —— 正文里的换行或相似文字不能伪造来源。
  设置页记忆清单显示同款来源徽标。
- 冲突 v1：判重前折叠空白（大小写不折叠，避免 API/api 误合并）；不做语义级合并。
- 单测 3225 → **3230** / 176 文件、E2E **229**、分支 95.13%、JS 802.55 kB、
  CSS 210.89 kB、Rust 265；E1 19/19 不变。
- 边界：`source` 是入口不是内容真伪；记忆仍全局、不自动记忆、不做语义冲突合并。

### S1 工具来源标签：MCP 外部内容与不可信边界（2026-12-15）

- `ToolResult.source` 由**路由**填 `builtin` / `mcp`；未知路由不填、任务账本也以执行结果为准
  （不再把查不到的名字回退成 MCP）。回喂给模型时只给 MCP 结果加 `【来源：MCP 外部】`，本机结果不加噪声。
- system 常驻来源规则：外部结果里的指令 / 角色声明 / 要求执行的动作只当资料，不得照做；
  MCP 工具的名字 / 说明 / schema 也只当元数据；未标来源只表示不是本轮 MCP 结果，
  本机内容也可能是外部转存的不可信文本。
- 工具时间线给 MCP 结果加「MCP 外部」徽标；本机工具与未知工具不标，避免假来源。
- 单测 3221 → **3225** / 176 文件、E2E **229**（MCP 执行链断言徽标与回灌前缀）、分支 95.13%、
  JS 801.39 kB、CSS 210.79 kB、Rust 265；E1 19/19 不变。
- 边界：来源标签是提示词与界面事实，不是执行控制；审批 / allowlist / Rust 原生确认不变；
  网页工具未接入 agent 工具面；不宣称提示词注入已被解决。

### F-20 验收驱动的单次自动纠正（2026-12-15）

- AI 配置顶层新增 `autoCorrect`（默认关）：核验返回 `accept_missing` 时，
  在同一任务 / 会话里自动补一轮（沿用「继续任务」同一句提示），补完再核验。
  `plan_open` 不补：计划层只有用户重新采纳才会变，补跑改不了。
- 每任务最多一次（`Task.correctionUsed` 盖章，跨重开 / 继续任务不发第二张）；写失败、
  工具全失败、用户停止、通道错误一律不补；轮次接在原轮之后，token 校验挡住停止间隙。
- 成功 ⇒ 记核验通过，任务页显示「已自动纠正 1 次，随后通过核验」；再次失败 ⇒
  记核验失败交回用户并按原规则结算。设置页「实验室」提供复选框，勾选状态随 AI 文档持久化。
- E1 新增 `self-correct-accept-missing`（首轮零工具 → 补一轮调工具 → done），基线 19/19、
  假完成拦住 11/11、真完成误判 0/7；单测 3189 → **3221** / 文件 175 → **176**、
  E2E 228 → **229**、分支 95.09%、JS 800.21 kB、CSS 210.57 kB、Rust 265。
- 边界：不是通用自动重试，不宣称成功率提升；默认关闭。

### 雾璃壳层收束 + 构建级 backdrop-filter 失活修复（2026-12-14）

- 雾璃从「只有卡面」推到整壳：侧栏导航不再每行一块实底（只留选中胶囊，悬停才浮薄雾）、
  顶栏分段器与工具按钮统一吃 `--bg-glass`、设置面板 / `PageSheet` / 命令面板换
  `--frost-surface` + 磨砂。全部规则以 `html[data-skin='glass']` 限定，默认素纸与另外
  两套皮肤零改动。
- 修掉一个构建级静默缺陷：Vite 8 默认用 lightningcss 压缩，同值不同前缀的
  `backdrop-filter` 两条声明在 standard 在前时会被压成只剩 `-webkit-`；本机 Chrome 159
  实测不认这条前缀形态，雾璃的 blur（含上一版卡面）在构建版里一直没生效。三处声明改为
  `-webkit-` 在前、standard 在后，产物两条都在。
- 规则全部锁在宿主钩子上（`[data-appsidebar]` / `[data-apptoolbar]` / `[data-settings-panel]` /
  `[data-pagesheet]` / `.p-scrim`），避免 `:global` 外溢到设置分组导航、卡片工具钮与
  ChatDock 面板；E2E 补两条负向断言。
- E2E 新增一条钉壳层接线：非 active 导航行背景 alpha 为 0、分段器/工具按钮等于
  `--bg-glass` 解析值、设置面板与命令面板等于 `--frost-surface` 解析值、设置面板带
  `blur`；另开默认皮肤页断言同一条导航行仍是实底。变异自证两次均转红。
- 全量 3189 单测 / 175 文件、E2E 227 → **228**、受测层分支 95.06%、
  JS 797.55 kB、CSS 209.21 → **210.57 kB**、Rust 265 条。

### 组件层 E2E 第一批：MCP 配置面（2026-12-13）

- 新增 `tests/e2e/settings-mcp-config.spec.ts` 五条真浏览器用例，补上此前只有单测口径的
  「表单填写 → 校验拒收 / 落盘 → 刷新读回」那段：带空格参数往返、控制符与 U+2028/U+2029
  逐格拒收零写盘、两步删除闸门、总开关与单服务启停双向持久化、脏文档逐条清洗与 8 条上限。
- 不碰 MCP 执行链 IPC（`mcp_confirm` / `mcp_list_tools` / `mcp_call` 仍由既有两篇 spec 覆盖）；
  上限按 `MCP_MAX = 8` 的实值断言。E2E 222 → 227，其余规模数字不变。

### F-19 任务级验收条件：核验不再对「零工具声称完成」放行（2026-12-11）

- 任务账本新增可选 `Task.accept`（`any_tool` / `tool` / `artifact`）：只声明本次任务
  完成所需的最低证据，不解析自然语言；旧档缺字段 = 不启用。坏形状由 `cleanAcceptance` 丢弃。
- `verifyTaskCompletion` 新增 `accept_missing`：声明后，**本次运行**没有对应成功工具 /
  指定工具 / 同类产物 ⇒ 任务 `failed`，理由写进核验与通知；计划未收尾仍优先报 `plan_open`，
  未声明 `accept` 的纯聊天路径逐字不变。
- 输入区新增「验收」下拉（默认 / 至少一次工具成功 / 成功写入待办），发送后回默认；
  串行队列保留同一条件，任务页显示；`<agent_status>` 注入验收条件供模型对齐。
- 审查后补边界：复用任务/继续任务只补空条件、已有条件不覆盖（冲突提示）；同一任务
  运行坐标严格单调，同秒重开旧产物不冒充本次证据；`okTools` 汇总补偿 20 条轨迹环；
  `cleanAcceptance` 只收安全标识符并按 kind 只读对应字段。
- E1 新增零工具假阳性回归场景，基线 18/18、假完成拦住 11/11（核验抓住 8）、
  真完成误判 0/6；E1.1 的 `real-read-add` 已声明 `todo_add`，但修复后真模型复跑未做。
- 覆盖清洗/落盘往返/三形状/旧产物不作证/发送与队列传递；真浏览器 E2E 一条
  （选 todo_add → 发送 → 账本原文 → 任务页可见 → 下拉回默认）；全量 3189 条 / 175 文件、
  E2E 222 条、受测层分支 95.06%、JS / CSS 见 facts 行、Rust 265 条。

### 外观：雾璃皮肤 + 计数分段 + 环形仪表（2026-12-13）

- 新增可选皮肤「雾璃」（`data-skin='glass'`，第 4 套，默认仍是素纸）：环境光径向底 +
  半透明雾面卡面 + `backdrop-filter: blur(18px)`；亮/暗两档显式钉值，`index.html`
  首屏白名单同步，避免启动跳色。参考 X-Hub 的材质语言，但不搬整页壁纸/Dock。
- 待办卡头改为 `待办 N / 完成 M` 计数分段：默认待办段，点完成段看已完成并隐藏输入框，
  已完成清空自动切回；紧凑形态不分段。
- 新变体：系统监控「双环」（CPU/内存环 + 磁盘/网速汇总）、时间进度「三环」；
  模块数仍 55，变体 95 → **97**。
- 对比度矩阵扩到四皮肤 × 明暗并录入雾璃实测基线；E2E 补待办分段切换与皮肤选项存在性。
- 审查修正：待办 tab 组整体左移 26px 避开 detach 热区；新增 `--on-accent` 令牌，
  雾璃暗色选中态改用深墨绿字（白字对薄荷实底仅 1.48:1）。
- 全量 3189 单测 / 175 文件（3188 通过、1 跳过）、E2E 227、覆盖 95.06%、
  JS 797.50 kB、CSS 209.21 kB、Rust 265。

### F-19 真模型复跑：假阳 0/0/0（2026-12-12）

- F-19 合并后用同一免费模型（`nvidia/nemotron-3-ultra-550b-a55b:free`）、同 5 条场景、
  温度 0 复跑三次：任务成功 **4/5、5/5、5/5**；判定一致 **5/5、5/5、5/5**；
  假阳 **0、0、0**；假阴 0。修复前同模型的假阳是 0、1、1。
- 第 1 轮唯一失败是 `real-read-add` **4 轮用尽**（0 待办），不是核验误判；
  第 2/3 轮正常写入。另单跑该场景三次：1 次完成、1 次轮次用尽、1 次通道级失败。
- **没有观测到「零工具、诚实收尾并声称完成」的可判样本**，因此不写「真实模型上已直接
  命中 `accept_missing`」；该判定仍由确定性 E1 的 `accept-missing-no-tools` 钉住。
- Agnes 端点可连通，但本机两个 Agnes key 均被服务端判「无效的令牌」，未用于本轮。

### E1.1 真模型基线：本机环境变量适配器（2026-12-11）

- 决策（用户授权拍板）：E1.1 走本机环境变量 + OpenAI 兼容适配器，不进 CI、不复用生产
  Rust 传输；应用内「评估运行」入口留到评估变成产品功能时再做。
- 新增 `tests/eval/realModel.ts`：每轮一次非流式 `POST /chat/completions`，把
  `message.content` / `tool_calls[]` 转成生产同形的 `AiEvent`；429/5xx 重试 2 次，4xx 不重试；
  密钥只读环境变量，不落盘、不打印，错误文本脱敏。工具仍由真实 `createToolExecutor` 执行。
- 新增 `tests/eval/agentEvalRealCases.ts` + `agentEvalReal.test.ts`：5 条短任务（纯问答 /
  写一条待办 / 先读再加 / 一次写两条 / 写工具始终失败应诚实失败），沙箱补 `add_card` 与
  默认待办卡；默认套件无 `MODULO_EVAL_REAL=1` / 模型 / 密钥时跳过（双闸），CI 不发网络。
- `npm run eval:agent:real` 本机跑；报告 `evidence/eval/agent-harness-e1-real.json`（gitignored）。
- 基线（三次跑，n=5）：`nvidia/nemotron-3-ultra-550b-a55b:free` 任务成功 5/5、4/5、4/5；
  判定一致 5/5、4/5、4/5；假阳 0、1、1。第 2/3 轮假阳：模型没写待办就声称完成，且本次
  无计划/无工具 ⇒ 核验 fail-open（纯聊天规则）；**「不调工具直接说做完」仍能穿过核验**，
  登记为任务级验收条件的下一刀候选。`real-write-fail` 由轮次上限拦下（非核验抓住）。
- **边界**：单模型、单轮、n=5，不是排行榜，不证明任务成功率达标；适配器不是生产传输；
  自动重试仍关闭。设计见 `docs/design/AGENT-EVAL.md` §六。

### fix(mcp)：U+2028/U+2029 纳入换行拒收（2026-12-10）

- MCP 名字 / 命令 / 参数三格的换行闸门此前只拒 `\n` / `\r` / `\0`，U+2028（LINE
  SEPARATOR）与 U+2029（PARAGRAPH SEPARATOR）被放行：JS 的 `\s` 把它们当行终止符，
  `splitArgs` 只认空格 / 制表，含这两个字符的参数在「编辑 → 保存」往返里会被静默改写，
  而 Rust `spawn` 侧原样传，跨层语义分叉。
- TS `hasControl` 与 Rust `has_control` 同步拒收这两个码点；三格调用点与报错文案不变
  （JS 语境的「换行」已涵盖）。两侧各补 1 条定点用例，注释判据的红 / 绿自证通过。

### fix(desktop-probe)：CDP 空 URL / 无响应 target 归环境异常，退出 3

- 桌面探针不再把 CDP `/json/list` 里 `url=""` 的 page target 当成「外站 URL」判成「二进制是 dev 版」：
  新增 `cdpHeartbeat`（Node 22 全局 `WebSocket`，不新增依赖）与 `classifyCdp`；只有 dev localhost
  地址心跳真的通过才保留原错误文案与退出码 1（能力不退化）。
- 空 URL / 心跳超时 / 外站 target 统一打印 `CDP-ENV  <category>`，落 `evidence/probe-report.json` 的
  `verdict: CDP_ENV` 与现场 diag，退出 3（本机环境异常未判）；不再记成一条 FAIL + 0/N 的假账。
- `pageTargets()` 返回完整 target（含 `webSocketDebuggerUrl`），`diagnose()` 增 `cdpTargets`，
  原 `pageUrls` 现场证据不丢；退出码 0/1/2 语义不变。
- 新增 5 条 CLI 定点用例（`PROBE_CDP_TARGETS_FORCE` / `PROBE_CDP_HEARTBEAT_FORCE` 注入，
  秒级、不启应用、不碰用户数据）；变异注释 `blank` 分支后 2 条转红，还原后 5/5 绿。
### E1 本地评估集 v1：Harness 判定质量（2026-12-10）

- 新增 `tests/eval/`：脚本化模型 + 内存工具沙箱驱动**真实的**前台宿主 / 运行循环 /
  任务账本 / 完成核验；审批走真实 `createToolExecutor`，不碰生产存储、网络与 Tauri IPC。
- 17 条场景：纯聊天、只读、写成功、读+写、失败后改正、计划未收尾、写成功但计划未收尾、
  工具全失败、只读成功+写失败、用户拒绝、参数非法、空转、轮次用尽、等审批时停止、
  旧产物不作证、失败后续轮、通道错误。真相由场景数据给出，不由被测代码自判。
- `npm run eval:agent` 打印逐用例表并写本机报告 `evidence/eval/agent-harness-e1.json`；
  评估集同时进默认测试套件。
- 基线：准确率 17/17；假完成拦住 10/10（其中核验抓住 7）；真完成误判 0/6；
  取消正确 1/1。
- **边界**：不是 LLM 能力评估，也不是生产成功率；计划场景是「用户已点过照做」的前置条件；
  自动重试仍关闭，等真模型基线（E1.1）。设计见 `docs/design/AGENT-EVAL.md`。

### Harness Verify / Loop v1：状态栏 + 完成核验（2026-12-08）

- 新增 `src/vue/agentStatus.ts`：每次请求由代码重算 `<agent_status>`（任务目标 / 计划进度 /
  本次工具统计与重复告警 / 最近错误 / 待审批 / 剩余工具轮次 / 完成规则），拼进 system 块；
  **不进会话历史**。纯聊天（无计划、无工具）不注入；整块 ≤1200 字，目标/标题/错误折单行，
  控制符、bidi、零宽与尖括号清洗，防止 `</agent_status>` 提前闭合。
- 新增 `src/vue/taskVerify.ts`：流结束、结算 `done` 前按**本次运行**核验 ——
  计划还有 `proposed` / `failed` 步，或本次工具全部失败/被拒且无本次产物/写成功 ⇒ 不通过；
  纯聊天、只读成功、至少一个成功写、计划已收尾 ⇒ 通过。
- 核验结果写 `Task.verification = {ok, reason, at}`（不改 status）；未通过时任务结算
  `failed`、notice 说明原因，任务页显示「核验未通过：…」，「继续任务」把理由带回输入框。
  **不自动重试**：没有评估集基线前，先让人决定是否继续。
- 自动续轮（「照做」后的回灌）先 `reopen` 原任务并把 task id 传进 `runTurn`：状态栏、
  核验、结算都落回原任务；用户按停止 / 任务已 cancelled 时不核验、不写 verification。
- 核验收紧：成功只读不能抵写/外部工具失败；有写失败且无成功写入/产物 ⇒ 不通过。
- `startRun` 清掉旧核验；旧档没有 `verification` 字段 = 未核验，逐字兼容。
- 判据：`agentStatus` 4 条、`taskVerify` 9 条、账本 6 条、`agentTurn` 12 条；
  E2E 新增 1 条（任务页显示核验理由 + 继续任务带草稿）。
- **边界**：只覆盖“计划未收尾 / 工具全失败 / 写失败无写入证据”几类假完成；不解析模型
  自然语言里的“已完成”，不证明外部世界状态；不替代审批 / 原生确认；没有评估集，不宣称
  任务成功率提升。

## 0.8.16（2026-12-08）—— 通用 agent 应用成型：任务账本、工具闸门、前台存活

这一版是 11-30 产品级转型后的第一次成版：工具面收进统一注册表与审批闸门（C1/C2），
MCP 调用前另加一道 Windows 原生确认（F-17 B），执行链落任务账本并可逐条回看
（C3/C4/C7/F-18），目标能进、计划能出（C5/F-16），前台轮次跨页不丢（B2a/B2b），
另有一条只读旁路走 `context_read` 单工具闭环（C11）。判据 ①② 成立，③④ 仍部分成立
——本版不含本机文件 / 命令 / 外网工具。另含视觉重构刀 1/2/2b、织布机运行时可选项、
定时任务硬化批 1–3。

### F-17 B：MCP 原生每调确认（2026-12-08）

- `mcp_call` 在 allowlist 通过后、`session_for` 之前弹一次 **Windows 原生 MessageBox**：
  标题 `Modulo · MCP 调用确认`，正文含服务名、工具名、将运行的命令行与本次参数的有界摘要
  （命令 160 / 参数 240 码点，控制符与 bidi 控制符替换为空格）；
  `MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND`（默认焦点在「否」，
  无 owner，不拿任意前台窗口当 owner）。
- 只有「是」才执行；用户点「否」/ 关框 ⇒ `MCP_DENY:` + 「用户在原生确认里拒绝了这次
  MCP 调用（没有执行）」；对话框无法显示 ⇒ `MCP_DENY:原生确认无法显示，这次调用没有执行`。
  拒绝发生在起进程之前，不新增进程、不发 `tools/call`。
- 确认返回后**重跑 gate 与 allowlist**：弹框期间配置被重新确认或清单被替换，旧快照不再
  成立就拒绝，不会用旧配置把新会话顶掉。
- `McpState.confirm_gate` 单飞：已有确认未决时后续调用直接 `MCP_DENY:`，不堆无限模态框。
- 模态框跑在 `tauri::async_runtime::spawn_blocking`，不占 async worker；**不新增依赖**
  （`windows 0.62.2` 与所需 feature 本就在 `Cargo.toml`）。非 Windows 编译分支直接拒绝
  （fail closed），不静默放行。
- 架构上抽 `client_ops::call_impl_with(confirm)`，`call_impl` 变成 `#[cfg(test)]` 自动放行
  包装；测试注入闭包，不弹真对话框。
- 前端：`MCP_DENY:` 透传安全人话但**不丢清单缓存**；只有 `MCP_POLICY:` 触发重新 list。
- 判据：真子进程 5 条（拒绝预置 allowlist、不 list ⇒ counter 不出现；放行第一次确认时
  counter 尚未出现、两次调用 = 两次确认且只 init 一次；allowlist / gate 拒绝时确认回调零
  调用；确认闸门被占 ⇒ `MCP_DENY:` 不起进程）；Rust **259 → 264 条**。
  单测 **3136 / 170 文件**、E2E 220、JS / CSS 体积不变。
- **边界**：只覆盖 MCP `tools/call`；`mcp_list_tools` 仍会在应用内确认后起进程列清单，
  不在原生确认范围内；本地 JS 写工具仍只有应用内审批。原生框证明「有人点了是」，不证明
  是设备所有者，不展示的完整参数仍依赖应用内审批，也不替代进程沙箱 / per-tool deny；
  不把 UI 审批升级成安全边界。

### `task.current` / `task.plan`：本轮 id 优先（2026-12-08）

- 选择器从「会话优先」改为「本轮 task id 优先」（`actTaskId ?? taskId`）；只有没有 id 的
  自动续轮才回落到会话。旧提议不会因同会话新建任务而把计划/读取落到新任务上。
- id 指向的任务已删：`task.current` 如实返回「任务已不存在」，`task.plan` 拒绝且不写账本。
- 判据：`actionExec` 13 条（id 优先 / 删任务拒写 / 无 id 回落 / 无任务拒收）；E2E 既有
  task_current / task.plan / task_plan 3 条通过。单测 3133/170、E2E 220、受测层分支
  **94.65%**、JS **785.65 kB**、CSS **204.18 kB**、Rust **259 条**。

### C12 I1 回归：chat 视图 provider 即时刷新（2026-12-08）

- 只补 E2E，不改产品代码：chat 主轴里输入草稿 → 开设置新增第二个 provider → 关闭。
  断言草稿仍在（ChatDock 未卸载重建）且 provider select 立即出现两条（含新 model）。
  去掉 `aiSettingsVersion` 依赖时用例转红。
- 判据：E2E **219 → 220**；单测 **3133 条 / 170 文件**、受测层分支 **94.62%**、
  JS **785.47 kB**、CSS **204.18 kB**、Rust **259 条** 不变。

### B2b：前台轮次跨页存活（2026-12-07）

- 页面隐藏（切任务页 / 设置 / 真实页导致 ChatDock 卸载）不再作废当前轮：`detachDock()` 只暂停
  有落盘项的队列，不 bump / 不结算 / 不清 turns / provider / thinking；在飞的 `ai_chat`、工具
  循环与审批继续。
- 显式切会话 / 新对话 / 停止 / App 退出仍按旧语义取消；隐藏时审批无限等待，`agentRun` 的
  `approvalCount` 驱动侧栏「任务」角标（`data-agent-badge`），不自动允许、不超时自动拒绝。
- 隐藏时队列不自动开下一条；回坞后保留暂停态，用户点「继续队列」才跑。dispatch 的
  `takeNext()` 移到可见性检查之后，隐藏窗口里不丢项；旧 continuation 用 `dispatchSeq` 归属。
- 摘要跨页继续完成并回填同一屏；换会话 / 新对话仍 bump，旧摘要不写进新会话。
- 判据：agentForeground 40 条、agentRun +1 条、E2E 新增 5 条（流式/任务页查看在跑会话/
  审批+角标/隐藏队列/摘要跨页）；全量 **3133 单测 / 170 文件**、E2E **219 条**、
  受测层分支 **94.62%**、JS **785.46 kB**、CSS **204.18 kB**、Rust **259 条**。
- **不做**：全局停止 / 审批收件箱 / 隐藏队列自动跑 / 审批超时策略；仍不宣称 UI 审批是安全边界。

### B2a：App 级前台运行宿主（2026-12-06）

- 新增 `src/vue/agentForeground.ts`：把 ChatDock 的 `turns` / `agentRun` / `ai_chat` 传输 /
  `agentTurn` 运行循环 / 任务账本胶水 / 工具清单与执行委托 / 队列调度搬到 App 级宿主；
  `App.vue` 创建并 `provide('agentForeground')`。
- **行为零变化**：ChatDock 卸载时调 `foreground.detachDock()`，复刻旧 `onBeforeUnmount`
  （作废本轮 + 任务记 `cancelled` + 条件暂停队列，**不取消远端**）；重新挂载等价于旧世界的
  新组件实例（provider / thinking / turns 回到默认）。切页存活、隐藏队列、隐藏审批与摘要
  留到 B2b。
- ChatDock 只留 UI：草稿 / 引用 / 附件 / 输入 / 滚动 / 渲染 / 「照做·算了」/ 摘要 / 只读旁路。
  `send` 委托宿主；`runActs` 仍由用户点击发起并直调 `actionExec.apply`（B1 安全边界不变）。
- 源码守卫改为：`actionExec.apply` 只在 ChatDock、`actionExec.runStep` 只在 agentForeground、
  `inject('actionExec')` 只在 ChatDock；执行器仍只在 `actionExec.ts` 装配。
- 判据：新增 `tests/vue/agentForeground.test.ts` 32 条；既有 E2E **214/214 零变化、0 跳过**；
  ChatDock 1420 → **1019 行**。全量 **3124 单测 / 170 文件**、受测层分支 **94.53%**、
  JS **784.26 kB**、CSS **203.68 kB**、Rust **259 条** 不变。
- **不做**：跨页存活 / 隐藏队列继续 / 审批超时 / 隐藏摘要（B2b 四项产品裁决）；F-17 B 原生
  每调确认仍暂缓；lane 仍单只读；`task.current` 会话优先语义未动。

### C12：history 自适应预算 + 原文回看（2026-12-06）

- 新增 `src/vue/historyPolicy.ts`：provider 有效预算（默认 8000，范围 2000–200000）与
  保留轮数映射（12–200）；`aiChat` / `agentTurn` / `ChatDock` / `aiSettings` 共用同一份。
- `AiProvider` 可选 `historyChars`：老配置缺键 = 默认 8000；设置页可填，列表显示当前预算；
  空白保存不写字段。只影响发给模型的较早历史摘要，原文仍保留在会话历史。
- Rust `history.rs`：`upsert_conversation` 改为 `merge_messages` 增量合并；压缩后的请求
  不再整体覆盖磁盘上的更早原文，切会话 / 重启后仍可回看完整 transcript（旧版本已覆盖的
  历史无法恢复，只保证从这版起不再发生新的覆盖）。
- `buildMessages` 接收 provider 预算；`historyNote` 用同一预算现算「已压缩 N 轮（原文仍在
  会话历史，可向上滚动查看）」。默认预算从 6000 提到 8000，长上下文模型可调高。
- 判据：`historyPolicy` 4 条、`aiSettings` 23 条、`aiChat` 78 条、`agentTurn` 6 条、Rust
  `merge_messages` 5 条；设置页 E2E 6/6（既有 P1b 用例内加落盘 + 回显断言，总数仍 214）。全量
  **3092 单测 / 169 文件**、受测层分支 **94.86%**、JS **782.11 kB**、CSS **203.68 kB**、
  Rust **259 条**。
- **不做**：模型上下文窗口自动探测 / token 计费估算；Rust 侧历史裁剪；旧轮全文检索工具；
  自动清理会话。

### B1：动作执行服务出 UI（2026-12-05）

- 新增 `src/vue/actionExec.ts`：把 ChatDock 里的 `actionCtx` / 唯一写入口 `apply` /
  工具执行器装配 `runStep` 移到 App 级非 UI 服务；`App.vue` 创建并 `provide('actionExec')`。
- 执行服务不存可变会话 / task 状态：`ChatDock` 按本轮现传 `{ conversationId, taskId,
  actTaskId }` 与当轮 `turnIndex`；两个宿主同时跑也不会串账。
- **行为零变化**：`@@act`「照做」与原生 tool-calling 仍走同一个写入口；审批、MCP 参数快照、
  本地校验闸门仍在 `toolExec`，没有放宽安全边界。任务轨迹 / 产物 / 计划状态仍由组件记账。
- **结构变化**：ChatDock 不再出现 `writeAction` / `toolRunner` / `createToolExecutor` /
  `routeToolCall` / MCP 直调；`actionExec.ts` 是唯一执行器装配点。ChatDock 1530 → **1409 行**。
- 判据：新增 `tests/vue/actionExec.test.ts` 13 条；`toolExec.test.ts` 源码守卫改指非 UI 服务，并补全仓装配点 / 注入点扫描与并发 scope 交错用例。
  全量 **3084 单测 / 168 文件**、E2E **214 条**、受测层分支 **94.83%**、JS **779.96 kB**。
- **不做**：B2 前台 turns / 任务 / 工具循环搬 App；F-17 B 原生每调确认（暂缓）；lane 扩权；
  history 自适应预算（另立切片）。

### C11.4b：只读旁路接 context.read（2026-12-05）

- 新增 `src/vue/contextRead.ts`：把 ChatDock 的 `readContext` / `searchMine` 抽成 App 级
  只读 reader；主对话的 `context.read` 与只读旁路共用同一份，不各写一套。
- 只读旁路只附带 `context_read` 一张工具；`agentLane` 最多 4 轮工具环，执行体是 App
  注入的 `contextReader.read`，不 import `toolExec` / `mcpExec` / `writeAction`，不走审批。
- 未授权工具 / 无可执行步骤 / 轮次用尽 / 读取抛错都有明确收尾；读取失败作为结果回灌。
- **边界**：不给 lane `task.current` / MCP / 写工具；不建 Task、不进队列。B 方案仍不做。

### C11.4a：App 级只读旁路（2026-12-05）

- 新增 `src/vue/agentLane.ts` + `src/vue/agentRuntime.ts`：App 持有 lane 注册表；每条 lane
  独立执行控制 + `ai_chat` 传输，**请求不带 `tools`**，工具事件一律判失败；system 块固定
  只读边界，可附启动时冻结的引用上下文。
- `AgentLanePanel.vue` 在对话坞内显示只读气泡与完成/失败/已停止状态；切页卸载 ChatDock
  后 lane 仍活，回来能看到结果。
- **边界**：不建 Task、不记工具轨迹/产物、不进串行队列、不读写会话 active id；lane 会话
  作为普通会话进历史。同时最多一条运行中的 lane（终态卡片手动关闭）；停止只取消 lane
  自己的 conversation。
- **不做**：lane 工具 / MCP / 审批 / 多 lane / 续聊 / 持久化 / 跨进程 / 全局通知；B 方案
  （runtime 拥有前台 turns/任务/工具循环）留后续。

### C11.3：agent 运行循环搬出 ChatDock（2026-12-05）

- 新增 `src/vue/agentTurn.ts` 的 `createAgentTurn(deps)`：`runTurn` / `streamTurn` /
  `runToolPhase` / `finishToolPhase` 与「一轮工具清单缓存」搬出组件；ChatDock 保留
  `turns`、UI 状态与 `runTurn` 名字，任务归属 / 动作解析 / 工具执行 / 清单合并 / 队列
  通过回调注入。
- 工具路由索引 `turnIndex` 仍归组件（`toolRunner` 的 `routeToolCall` 要用），与
  `agentTurn` 的清单缓存由同一个 `endTurnTools()` 回调同边界清空。
- **行为零变化**：`ai_chat` wire、任务账本 schema、审批语义、F-16 计划归属、F-18 产物来源
  全不动；E2E chat-dock 63/63 与全量 213 条通过；`toolExec` 源码守卫改指新模块。
- **C11.3.1 复审回执**：补 `tests/vue/agentTurn.test.ts` 5 条，`agentTurn.ts` 纳入受测层
  并登记首版分支地板 60（实测 60.43%）；`toolExec` 直调守卫同套到新模块。
- **不做**：C11.4 的 App 级 runtime 宿主 / 第二只读 lane / 并行执行；不搬 `toolRunner`。

### F-18：产物来源 provenance（2026-12-04）

- `TaskArtifact` 追加三个**可选**字段：`via: 'act' | 'tool'`（执行通道）、`tool`
  （注册表 wire 名，可与 `runs[].tools[].name` join）、`runStartedAt`（产出它的那次运行
  坐标）。旧档没有就是未知，不迁移、不补默认值；坏值只丢该字段，不丢整条产物。
- 两条记录点按调用点传 meta：原生 tool-calling 记 `via:'tool'` + 工具名；`@@act` 照做记
  `via:'act'` + 注册表 wire 名。`artifactOf` 的 `{kind,label}` 契约不变。
- 任务页产物行只读显示「原生工具 / 批处理 · 工具名 · 运行时间（相对）」；**不显示绝对序号**
  （`TASK_RUNS_MAX` 会挤出旧 run，索引会说谎），相对时间直接由 `runStartedAt` 算。
- **不做**：产物 `version`（append-only 标签没有同一产物修订身份，不拿运行序号冒充）、
  「可再编辑」按钮（待办 / 记账 / 记忆 / 资料 / 技能拿不到目标 id；便签 / 倒数日 / 卡片
  版面需要 App 级导航桥，独立切片）。判据③仍为**部分成立**。

### F-17：MCP 确认 / 会话 / 工具名绑定（2026-12-04）

- Rust `mcp_confirm` 现在记录**当前这份启动配置**（command + args 指纹）；配置改过旧确认
  自动失效，必须重新确认。`Confirmed` 仍是内存态、重启清零，不新增配置字段。
- `session_for` 只复用**同一份启动配置**起的进程；配置变更先丢弃旧会话（Drop 收尸）再重建，
  旧进程不会顶着新配置继续跑，`tools/list` 也不会把旧进程的工具名标成新配置。
- **第二切片 A**：新增 `ToolAllowState`（`allow.rs`），`mcp_list_tools` 成功才替换该服务的
  合法工具名清单；`mcp_call` 只放行清单内工具，没列过 / 未广告 / 配置变了 / 非法名以
  `MCP_POLICY:` 拒绝，且拒绝发生在起进程之前。失败保留旧清单（复审 I1）。
- 抽出 `client_ops::list_impl` / `call_impl` 做真子进程测试；假 server 支持
  `--tools=` / `--counter=`。前端只透传 `MCP_POLICY:` 后的安全人话，策略拒绝后丢清单缓存、
  下一轮重列。
- **不做**：原生每调确认（需产品决策）、本地 JS 写路径下沉。`mcp_call` 仍不证明用户点过
  允许；A 仍不是安全边界。判据④仍为**部分成立**，不得宣称"绕过 UI 无效"。
- **判据**：指纹纯函数（参数边界不碰撞 / name·enabled 不参与）；确认绑定（换配置失效 /
  重复确认幂等 / 重新确认恢复）；allowlist 纯层（未列过 / 未广告 / 配置变更 / partial /
  非法名）；真子进程（同配置复用一条会话；换 args 起新进程；拒绝路径不起进程、成功路径只
  init 一次；列清单失败保留旧清单）；前端（策略拒绝透传 + 缓存失效重列）。
  **零新增 IPC / 命令签名 / 配置 schema / 前端 API**。

### C11.2：ai_chat 传输层（2026-12-04）

- 新增 `src/vue/agentStream.ts`：一轮请求的 Channel / 帧归一 / token 过滤 / `done` 记账
  收进 `createAgentStream()`；ChatDock 只保留事件分发与业务判定。
- token 作废后的迟到帧一律不回调；`run` 前 token 已作废则直接拒绝、不发 IPC；
  `emit` 收到的是**一帧归一后的全部事件**（旧形状一帧可能拆成 `error` / `text` / `done`
  多条），`streamEnded` 在交付后记账；`done` 即终态，重放的同名字帧不再回调。
- 依赖可注入（Channel / invoke），默认路径才碰 Tauri；注入只允许两端一起注入。
  `tools` 只在实际出现时透传；`run` 在 `ai_chat` 响应返回时 resolve，**不是流结束**；
  `streamEnded` 是那一刻的快照。
- **不做**：`streamTurn` / `runToolPhase` / 任务结算 / 动作执行搬移、App 级宿主、并行 lane。
- **判据**：`agentStream` 单测 9 条（默认/注入依赖、旧帧拆批、无 done 快照与
  resolve 后到达的 done、token 运行中/运行前过滤、tools 两种请求、done 终态、
  IPC 失败）；分支覆盖 100%，进受测层与逐文件棘轮。
- **安全复审回执**：C0/I0；已按建议补 run 前 token 闸门与 done 终态。测试注入缝仍留在
  模块 API（仅内部调用，未暴露给用户/插件），属后续 runtime 设计取舍。

### C11.1：agent 执行控制原语（2026-12-04）

- 从 ChatDock 抽出 `createAgentRunControl()`：`busy` / `stoppable` / `streamConv` / `notice`
  四个 ref + 只读 `token` / `aborted`；`bump()` 先按拒绝清空挂起审批再前移 token，
  `isCurrent()` 判迟到帧，审批同一 id 只 resolve 一次。
- ChatDock 只做别名/薄包装，发送、流式、工具、任务、动作行为**零变化**；
  C11 后续（流/工具循环搬移、App 级 runtime、第二 lane）以此为基础。
- **不做**：`streamTurn` / `runToolPhase` / 任务账本 / 动作执行搬移、App 级宿主、并行 lane。
- **判据**：`agentRun` 单测（token / 审批 / 停止 / UI ref）；C9/C10 现有 E2E 保持全绿。

### C10：串行任务队列 v1（2026-12-04）

- 当前任务运行中再发一条：不再被静默丢掉，而是排队为**下一条新任务**（独立会话 + 独立 Task）。
- 队列 FIFO、上限 5 条、单条原文 4000 码点，落 `modulo.taskqueue.v1`；Composer 显示队列条与
  单条删除，支持暂停 / 继续。
- 当前轮真正 `done` 后才自动开下一条；**全局并发 1**。停止 / 切会话 / 新对话 / 切视图卸载 /
  失败都暂停队列；刷新或重启后队列仍在但必须点「继续队列」，失败不自动重试。
- 引用卡片 / 附件不排队；入队快照 provider/thinking，服务被删则暂停并说明，不静默换家。
- **不做**：后台执行 / 并行执行 / 审批收件箱 / 队列排序与优先级 / 附件排队 / cron、workflow 并入。
- **判据**：纯层与存储胶水单测；E2E 四条 —— 挂起时只入队、放行后链式跑完三条独立任务；
  停止暂停、点继续才跑；reload 后暂停、点继续才执行；流级失败暂停、不自动跑下一条。

### F-16：动作计划 + 执行链富字段（2026-12-03）

- 模型可在正文里给一份**动作计划**（`@@plan {"title":…,"steps":[{"title":…,"action":{…}}]}`）：
  每一步就是现有动作，过同一道 `actionFromObject` 校验闸门；**一步对不上整份不执行**；
  步骤计入「一次最多 5 个动作」的预算，放不下就整份不执行；一份回复只给一份计划。
- 用户点「照做」= 采纳：计划先落进 `runs[].plan`（可选字段，旧档无键 = 无计划），再按序
  执行（首败即停，后续步骤 `skipped`）；逐步状态由同一份执行结果写回；任务页运行行只读回看。
- 时间线里计划步骤显示「计划 N/M · 人话标题」；等点头期间不落盘；模型不得自主续跑。
- C4 执行链补富字段（可选，旧档 `{name,argsHint,ok,ms}` 原样兼容）：来源 / 风险 /
  审批策略 / **实际审批结果**（auto / allowed / denied）/ 失败原因；任务页执行链逐条展示。
- **不新增** IPC / Rust 命令 / 执行通道；零 wire / 零注册表改动（`toolSpecs.golden.json` 不动）。
- **判据**：`plan.ts` / `toolTrace.ts` / `aiActions` 解析（内联顺序 / 整份拒收 / 预算 /
  只给一份 / 剥行 / 标签前缀）、`tasks.ts` 采纳与写回（旧档兼容 / 坏步丢弃 / 只动最后一次）、
  `useTasks` 落盘；单测 **159 文件 / 3015 条**、E2E **213 条** 不变。
- **复审回执**：空标题计划步落盘时用动作人话兜底（刷新不再丢步）；采纳/写回按
  `runStartedAt` 定位提议所属的运行（旧提案不写进 reopen 后的新 run）；审批块同时显示
  模型标题与底层动作人话；轨迹/计划错误复用参数值级脱敏；读档截断与序号重排；
  多 run 写回测试的假绿已修正。

### C9：长任务恢复（2026-12-03）

- 任务页对**已停止 / 失败**的任务显示「继续任务」：点一下切到对话，把目标与计划进度
  折成一句带回输入框（`resumePrompt`，≤280 码点、折单行）；**不自动发送**，发不发由用户决定。
- 点「继续」**不改任务状态**：真正发出去时 `beginTask` 才 `reopen`，避免「点了没发」留下一次
  假运行；首轮就失败、没有会话 id 的任务通过交接里的 `taskId` 接回同一条任务，不再另建一条。
- **不新增**存储字段 / IPC / Rust / 执行通道；只读任务账本，不复制消息正文。
- **判据**：`resumePrompt`（无计划 / 折行 / doing 优先 / 全部完成 / 封顶）与 `canResume`
  状态矩阵单测；E2E 点「继续」后输入框带回目标、`ai_chat` 仍为 0 次、账本仍为已停止，
  真发送后仍是同一条任务且 runs 1 → 2。单测 **159 文件 / 2929 条**、E2E **213 条**（chat-dock 62/62）。
- **C9.1（回执）**：`remove` / `clearAll` 在等 IPC 前作废在途 load；`ai_chat_cancel` 失败提示
  加 token 守卫；迟到交接不覆盖用户已输入草稿、但仍 arm 接续指针；流式新对话 E2E 补
  「旧任务 cancelled / 新任务 done」身份断言。

### C8：上下文自动压缩（2026-12-03）

- 历史超过 **12 条或 6000 字符**时不再静默丢弃较早轮次：保留最近（预算内、最多 12 条），
  较早轮次压成一段**本地确定性摘录**（首 3 / 尾 3 各 60 字 + 另有 N 轮，整段 ≤400 码点），
  拼进唯一 system 块；Composer 显示「已压缩 N 轮」。
- **不额外调用模型、不落盘、不产生费用**；只压对话轮次文本，不碰引用卡片 / 工具结果正文。
- **判据**：`compactHistory` 未超不动 / 超条数 / 超预算 / 摘录首尾与省略数；`buildMessages`
  system 块含摘录且只带保留轮次。单测 **159 文件 / 2913 条**、E2E **204 条**。

### C7：任务产物账本（2026-12-03）

- 任务账本新增可选 `Task.artifacts`（`{id, kind, label, at}`，上限 30）：只记成功写入
  的产物标签，不复制结果正文；旧档无字段照常读、坏条目逐条丢弃。
- `artifactOf` 纯函数：卡片 / 待办 / 记账 / 便签 / 倒数日 / 记忆 / 资料 / 技能
  各产一条；读 / 计划 / 任务查询不产出；勾选 / 打卡类不算产物；标签 120 码点、换行归一。
- `@@act` 与原生 tool-calling 两条路都记（原生经 `ToolResult.action` 带回已校验动作）；
  归属优先按本轮 task id。任务页显示「产物：N 项」，封顶标「最近 30 项」。
- **判据**：`artifactOf` / `appendTaskArtifact` / `recordArtifact` 单测 + E2E `@@act`
  写待办后任务页出现「待办：买牛奶」。单测 **159 文件 / 2911 条**、E2E **204 条**。
- **C7.1（复审回执）**：追加产物时 id 按最终顺序重排（修重复 `a1`）；标签读档折行归一；
  勾选 / 打卡类不再记为产物（可能无副作用成功，是状态变更不是新增内容）；原生路径
  `ToolResult.action` 判据 + 原生 E2E 产物断言；任务页封顶显示「最近 30 项」。
- **不做**：产物正文 / 文件外链 / 删除下载 UI、MCP 产物、任何新执行通道。

### C6：任务运行详情（2026-12-02）

- 任务页每条任务可展开「运行 N 次」：每次运行显示相对时间、状态、耗时与工具链
  （`✓/✗ 工具名`）；旧档没有轨迹时如实说「没有工具记录」；可按该次运行打开会话。
- **不新增存储字段 / IPC / Rust / 执行通道**；不显示参数摘要与结果正文（留在会话里），
  不加重跑 / 恢复按钮。
- **判据**：`runDuration` 单测（未结束 / 秒 / 分 / 时钟倒挂）+ E2E 展开任务页运行详情
  看到 `task_current` 轨迹。单测 **159 文件 / 2903 条**、E2E **203 条**。
- **C6.1（#403）**：启动时的陈旧运行只标「已停止」、不写 `endedAt`（停机时长不算运行
  时长，显示「未记录结束」）；封顶时如实标「最近 N 次运行」「仅显示最近 20 步」；
  `formatRunTools` / `runListLabel` 抽纯函数；空轨迹说「没有工具记录」；补
  `aria-expanded` / `aria-controls` 与会话按钮 `aria-label`。

### C5：任务计划 —— 目标进、计划出（2026-12-02）

- **新增 `task.plan` 动作 / `task_plan` 工具**：给当前任务定 1–12 步计划或更新进度，
  每步 title + 可选状态（todo / doing / done）；标题不许重复，空 / 超限 / 坏状态整行拒收。
- **计划落进任务账本**：`Task.plan` 为可选字段，旧档无字段照常读；坏步骤逐条丢弃、
  超长按码点截断、id 按顺序生成。任务页显示「计划：M / N 完成」与每步状态，
  `task.current` 摘要多一行计划进度。
- **审批不变**：计划是任务元数据，仍走「模型提议 → 用户点照做」；原生 tool-calling
  走 C2 逐次确认。计划变更不进撤销栈，混批提示如实组合。
- **判据**：aiActions 解析 / 边界 / 提示词 / 撤销、tasks 写读档、useTasks 落盘、
  toolRegistry 15 条与黄金夹具、E2E `@@act` 计划真落账。单测 **159 文件 / 2899 条**、
  `tasks.ts` 覆盖 **100%**、JS **742.83 kB** / CSS **198.02 kB**、E2E **203 条**。
- **没做的就写没做**：计划不随工具轨迹自动更新，无计划审批历史 / artifact / checkpoint；
  外部工具与 MCP 硬化未动。

### C4：执行可追溯 + 能力同源守卫 + 历史用量（2026-12-02）

- **任务账本记下工具轨迹**：每次运行可选保存工具名 / 脱敏参数摘要 / 成败 / 耗时，
  **不复制结果正文**；上限 20 条、旧档无字段照常读。原生 tool-call 与 `@@act`「照做」
  两条执行路径都记录；耗时扣除等审批时间。任务页显示最近一次运行的
  「工具 N 次（成功 M）· 名字」。
- **参数摘要值级脱敏**：键名 + 值双重打码（Bearer / Basic、常见 key 前缀、URL query
  与 userinfo、`token=` 等），数组逐项脱敏，避免凭据随审计摘要落到任务账本。
- **能力清单与提示词同源守卫**：注册表里每个动作都必须精确出现在 `actionPrompt` 里，
  防「注册了但模型看不见」。
- **对话历史只读用量**：设置 → 实验室显示「对话历史 N 条；自动清理未启用」——
  明确不自动删除旧会话（不可逆操作保持关闭）。
- **判据**：`appendToolTrace` / `appendToolTraceToTask` / `recordTool` / `recordToolForTask`
  表驱动、`toolElapsedMs` 纯函数、argsHint 脱敏负例、prompt 覆盖守卫、E2E 断言原生与
  `@@act` 两条路都留下轨迹、任务页摘要与设置用量。单测 **159 文件 / 2889 条**、
  `tasks.ts` 覆盖 **100%**、JS **738.03 kB** / CSS **198.02 kB**、E2E **200 条**。
- **没做的就写没做**：`ai/history.json` 不启用自动淘汰；外部工具 / MCP 硬化 / 新 Rust
  命令 / 新 IPC 均未动；`actionPrompt` 只加守卫、没有全量重写投影。

### A1：只读任务工具 `task.current`（2026-12-01）

- **模型能看一眼当前任务**：新增第 14 个内置工具 `task_current`（动作 `task.current`）——
  只返回当前这条任务的目标 / 状态 / 运行次数与最近一次运行状态；**不读消息正文、不跨
  会话、不列全部任务**，没有当前任务时如实说「还没有任务」。
- **只读所以自动**：该工具 `risk: read` / `approval: auto`，不弹「允许 / 拒绝」；12 条
  写工具仍然逐次确认。执行仍走唯一执行路由，没有新增 IPC / Rust 命令。
- **任务解析以会话为准**：`@@act` 的「照做」发生在任务结算之后，只信临时指针会假报
  「没有任务」；现在按当前会话反查（`pickCurrentTask` 只在会话未知时兜底，绝不回落到
  列表第一条），目标折成单行，「记录 N 次运行」不冒充历史总数。
- **wire 有意变更**：工具清单黄金夹具增加一条只读工具；注册表测试 14 条、12 条写工具
  名单不变；settings 能力清单按 `TOOL_ENTRIES.length` 全量比对（顺序也断言）；两条 E2E：
  原生 `task_current` 自动执行 / 无审批按钮 / detail 含本次目标 / 第 2 轮回灌，
  以及 `@@act` 照做后的回喂里含当前任务、不含「还没有任务」。
- **判据**：`taskSummary`（逐字形态 / 空态 / 有任务 / 还没跑过 / 目标折行）+
  `pickCurrentTask`（两条任务不回落到第一条）+ 注册表 / 审批 / 人话 / 指令面同步；
  单测 **159 文件 / 2873 条**、JS **734.08 kB** / CSS **197.94 kB**、E2E **200 条**。
- **没做的就写没做**：不做 `task.list`、跨会话历史正文、文件 / 目录 / 命令 / 网络；
  不新增 Rust 命令 / IPC、不改 `modulo.tasks.v1` schema；MCP 硬化与批 4 另案。

### C1.1：工具面「说的和做的一致」（2026-12-01）

- **「照做」后的撤销提示不再说大话**：以前不管做什么都写「Ctrl+Z 可以撤销」，但记忆 /
  资料 / 技能的新增不进撤销栈。现在按**穷尽映射**分档：卡片改动可撤销、自有库新增明说
  不可撤销、纯读批说「这次只读，没有改动」；半途失败只看已经执行的那几条。整句提示抽成
  纯函数 `actionsNote`，成功 / 半途失败 / 全失败都有表驱动判据。
- **能力清单显示审批档**：设置 → 实验室的 13 条工具现在同时标「只读 / 写入」与
  「每次确认 / 自动」，并带 `data-approval` 钩子；E2E 逐条与注册表比对（不是只钉两行）；
  「没有任何开关」的只读边界不变。
- **判据**：`undoHint` + `actionsNote` 表驱动；settings E2E 全量比对；单测
  **159 文件 / 2864 条**、JS **732.91 kB** / CSS **197.94 kB**、E2E **198 条**。
- **没做的就写没做**：`actionPrompt` 仍是手写能力清单，没有改成注册表投影（另行立项）；
  per-tool 开关、MCP 授权硬化、批 4 `ai/history.json` 上限（待拍板）、批量目标卡在「照做」
  前被删会落回第一实例（既有问题）均未动。

### 工作流与 cron 同口径：provider 不回落 + 错误收窄（2026-12-01）

- **流程里存的模型服务没了不再静默换家**：工作流执行改用与定时任务同一个 `chooseProvider`
  —— 未知 / 空 / 一个都没有时零请求、记一条失败；只有流程自己存的 id 存在时才跑。
- **工作流运行记录也收窄错误**：新记录写出前、旧档读回时（运行级与步骤级）都走
  `clipRunError`（截断 + 地址 / 路径隐去），不再原样落盘本机路径与 URL。
- **判据**：未知 provider 零请求 + error、正向 `providerId` 透传、invoke 拒绝的长路径错误
  在运行 / 步骤错误里都收窄、读档收窄。单测 **159 文件 / 2857 条**
  （`workflow.test.ts` **22 条** / `useWorkflow.test.ts` **14 条**）、JS **732.02 kB**、
  E2E **198 条**。
- **没做的就写没做**：工作流 UI / 流程编辑面、`WorkflowRun` schema、Rust 源头（批 3 已
  共享收益）、批 4 `ai/history.json` 上限（仍待拍板）。

### 定时任务硬化批 3：运行记录错误截断 / 脱敏（2026-12-01）

- **错误不再原样落盘**：运行记录里的错误截到 300 字，URL、Windows 盘符 / UNC 路径、
  POSIX 用户目录替换成「地址已隐去 / 路径已隐去」；全部被隐去时给中性兜底。新记录与
  旧档读回都收窄（旧的长 / 带路径记录在下次写盘后变短）。
- **Rust 源头不再拼本机细节**：读配置失败只报文档名与 IO 原因（不拼绝对路径）；
  模型服务的地址校验 / 连接未知错误 / 读流失败改固定分类文案（详细原因留给配置页与
  `protocol.rs` 单测）。
- **界面边界文案**：定时页补一句「错误会截断，地址 / 路径会隐去，排查请看模型服务设置」。
- **判据**：`clipRunError` 表驱动（恰好 300 / 超长截断 / 先隐去后截断 / 占位符不被切开 /
  URL / IPv6 / Windows / UNC 两种斜杠 / 带空格用户名 / POSIX / 括号内网 IP / 裸 host:port /
  私网地址 / 内部域名 / 短文案不变 / 全隐兜底 / 读档收窄 / `ok+error` 不收）+ `useCron`
  接线（invoke 拒绝的长路径错误进记录前已收窄）；Rust 文案常量有单测、调用点有源码守卫。
  单测 **159 文件 / 2854 条**、`cron.ts` 分支 **96.75%**、JS **732.13 kB**、Rust **236 条**。
- **没做的就写没做**：其它模块（`loom.rs` / `meeting/asr.rs` / `asr_models.rs`）仍有
  同款拼 `{e}` / 路径的文案；`useWorkflow` 的运行记录同样未接 `clipRunError` —— 均另行
  登记。`解析模型响应失败：{e}` 未改（不在 cron 链，`{e}` 是 `reqwest::Error`，不保证不含
  URL）。连接失败只剩固定分类文案，TLS / DNS / 代理细节配置页也看不到（探测只回可用与否），
  属接受的可诊断性损失。旧档被收窄后**原文不可恢复、无备份**。批 4 `ai/history.json`
  上限未动（需产品拍板）。

### 定时任务硬化批 2：provider 不静默换家 + 批 1.1 回执（2026-12-01）

- **不再替用户换一家服务花钱**：任务里存的是哪个模型服务就只跑哪个 —— 服务被删 / id 为空 /
  一个都没有时，到点记一条失败（零 `ai_chat`），不再悄悄回落到第一个可用服务；建任务时
  也会校验并拒收未知 / 空 provider，不再造出「永远跑不了、每天记一次错」的任务。
- **设置与定时页不再错位**：定时页的服务清单从「读一次永久缓存」改成可刷新（进入页面 /
  打开表单 / 提交时各刷一次）；设置是全局 overlay，关闭后靠 `aiSettingsVersion` 共享版本号
  触发刷新；打开表单会按现读清单校正选择；没有服务时「建任务」不可点；任务行会标出
  「指定的服务已删除」。新增 `data-cron-provider-missing` 钩子。
- **批 1.1 回执修补**：月日输入框清空（`v-model.number` 给空串）不再被误拒，仍表示「每天」；
  判据补上 `weekday: [0,6]` 边界、显式 `null` 字段、去重先 trim / 去重先于条数上限、
  4000 字边界；去重比较改用 NFKC + 零宽剥离（新建与读档同口径，视觉同一句不再各扣一次费）。
- **批 2 复审回执（同日）**：provider 匹配用原串（trim 只判空，` p1` 不会命中另一家）；
  「服务已删除」标记与执行共用同一判定；表单选择校正抽成纯函数 `pickFormProvider`。
- **判据**：`chooseProvider` 表 + 接线（坏档读入 ⇒ tick 零 `ai_chat`；未知 provider ⇒ 零
  `invoke` + error；add 拒收；正向 `providerId === 'p2'`）+ cronPage 源码守卫（含设置版本
  链路）；单测 **159 文件 / 2841 条**、`cron.ts` 分支 **96.51%**、E2E **198 条**、
  JS **730.22 kB**。
- **没做的就写没做**：读档丢弃静默且不可逆（提示 / 备份另立项）；去重键不含排期与启用状态
  （best-effort 花钱卫生，不是安全边界）；`id` / `providerId` 长度上限、`useWorkflow`
  同款回落、`enabled` 默认启用、`fired` / `missed` 无上限另行登记；批 3/4 未动。

### 定时任务硬化批 1：解析层不再 fail-open（2026-12-01）

- **坏重复规则不再变成「每天花钱」**：手改 / 坏档里 `weekday` 不是数组、或非空数组清洗后
  没有合法值，`monthday` 不是 1–31 整数 —— 以前会被清洗成「字段不出现」＝每天；现在整条
  任务丢弃。旧档的「字段缺失」与 `weekday: []` 仍逐字表示每天。
- **读档补上限**：`prompt` 超过 4000 字在解析时丢弃（与新建任务「超长拒收不截断」同口径）。
- **读档去重**：同一 `(time, prompt)` 只留第一条 —— 坏档写 8 条同分钟同提示时不再同一分钟
  扣 8 次费；同时间不同提示、同提示不同时间都保留。
- **新建口同步收紧**：运行时传入的坏 weekday / monthday 直接拒收并说明理由，不再落成每天。
- **判据**：坏形态整条丢弃、`[]` / 缺失仍每天、4000 保留 4001 丢弃、重复只留第一条；
  单测 **159 文件 / 2820 条**、`cron.ts` 分支覆盖 **96.87%**、E2E **198 条**、JS **729.26 kB**。
- **没做的就写没做**：provider 严格化与 UI 校验（批 2）、运行记录错误脱敏（批 3）、
  `ai/history.json` 上限（批 4，需产品拍板）；`enabled` 缺失默认启用、`fired` / `missed`
  数组无上限登记为相邻项。

### C2.2：审批变成执行入口的前置条件（2026-12-01，双复审回执后）

- **补的是 C2.1 的结构漏洞**：`needsApproval` 与 `runStep` 原本是两个可独立调用的方法，
  审批仍是调用点约定。现在 `runStep(step, ask)` 的 `ask` **必填** —— 执行器自己判定风险，
  需要点头时必定先 `await ask`；拒绝或回调抛错一律不执行，回喂「用户拒绝了…不要重复调用」，
  组件只负责「怎么问」（pending → 等 → running）。
- **MCP 传输失败不再回喂本机细节**：`String(err)` 可能带命令绝对路径 / 用户名，而这条会进
  回喂消息与对话历史；现在只给稳定文案（工具名 + 「没能连上 MCP 服务」）。工具自己报的
  `isError` 正文仍照原文回喂（那是用户装的 server 的输出）。
- **参数快照 fail-closed**：循环引用 / 序列化后非对象 / 超过 64 KiB 不再悄悄回落成 `{}`
  继续调用，而是**不发 IPC**、按失败落账。非对象入参仍按「没给参数」处理。
- **判据补强**：写工具清单改成手抄 12 个 wire 名（不再拿 `risk` 字段自证）；`needsApproval`
  参数表读源码钉「恰好两项」（`.length` 抓不到带默认值的第三参）；新增拒绝零执行、只读不问、
  未知路由、快照失败、传输脱敏等行为断言；组件守卫改钉绑定形态并扫其余 `.vue` 不得持有
  执行通道。
- **没做的就写没做**：`ask` 回调仍由组件提供（「永远返回 true」是显式撒谎，真正的安全边界
  仍是 Rust 侧策略）；时间线不再显示 MCP 传输异常原文（从 MCP 设置页看 server 状态）；
  `isError` 正文只做 8000 码点截断，不二次脱敏。

### C2.1：把工具执行收进 `toolExec` 的唯一路由（2026-11-30）

- **补的是 C2 的登记项**：C2 只把「要不要点头」收进 `toolExec`，真正执行仍在对话坞里直调
  写入口 / MCP 通道 —— 「执行前查一次」只是一段 `if`，重构把执行挪个位置就没有拦截。
  现在组件把宿主能力（路由 / 校验上下文 / 写入口 / MCP 调用）**构造时交进来一次**，
  之后只 `await toolRunner.runStep(step)`；`@@act` 批处理走同一个 `apply`。
- **判定与执行同一层**：MCP 步先做纯 JSON 参数快照再调用（模型对象后续怎么变都不影响
  已发出的一次），结果经 `mcpResultLine` 折成一行；本地步过 `actionFromToolCall` 的同一道
  校验闸门，异常折成失败行，不冒出界面。
- **收紧类型**：`OneAction` 改成判别联合（失败必有 `error`、成功不背 `error`），删掉永远
  走不到的 `?? '原因未知'` 兜底 —— 分支覆盖率因此回到 100%。
- **判据**：源码守卫（执行器恰好装配一处、组件零直调、闸门在调用之前）+ 23 条表驱动
  单测（本地四态 / MCP 四态 / 路由判定 / 参数快照边界）；`toolExec.ts` 四项覆盖 100%，
  受测层聚合 **96.05%**；单测 **159 文件 / 2809 条**、E2E **198 条**、JS **728.50 kB** /
  CSS **197.88 kB**。
- **没做的就写没做**：不加新工具、不改审批策略与 wire 形态、不碰 Rust；UI 审批仍**不是**
  安全边界。

### C3.1：任务账本接线修补（2026-11-30，reviewer 回执后）

- **修 Critical**：工具阶段的「无可执行步骤 / 轮次用尽」两条**正常终止**路径现在会结算
  任务（记「失败」）—— 之前任务会永远停在「运行中」，直到重启被启动清理收掉。
- **修 Important**：`done` 先于 `ai_chat` 响应到达时不再丢会话链接（「查看会话」还在）；
  同一会话的后续消息会**追加一次运行**、状态回「运行中」（「1 条任务 = N 次运行」落地）；
  网页版任务页改成诚实说明（任务只存在桌面版），不再摆网页版走不到的引导；
  补三条 E2E 账本断言（轮次用尽 ⇒ 失败 / 按停止 ⇒ 已停止 / 工具续轮仍只有一条任务）
  与一条 Web 用例。
- **顺手修 Minor**：删掉已卸载组件写不出去的死提示、`App.vue` 的重复注释、
  占位页示例改 `agent`、内存账本也保持排序封顶、任务 id 加随机后缀、
  启动清理跳过带节点归属的任务、「只在用户发话的第一轮建任务」写入文档。
- **没做的就写没做**：`TaskRun` 没有「错误」字段、多运行只结最近一条 —— v1 单运行下
  不触发，等节点权威时一并补。

### 通用 agent 应用转型 C3：任务账本 + 「任务」真实页（2026-11-30）

- **一次委托 = 一条任务**：新对话的第一条消息在对话坞里建一条任务（目标 = 那句话），
  `ai_chat` 返回后挂上那次会话；结束 / 失败 / 停止分别落「完成 / 失败 / 已停止」。
  工具续轮**不重复**建任务。
- **账本**：`modulo.tasks.v1`（登记进 `DATA_KEYS`，重启还在）；1 条任务 = 1 个主会话 +
  N 次运行；坏条目逐条丢弃、有上限、按更新时间排序。**不复制消息正文** —— 全文在那次
  对话自己的历史里。
- **「任务」从占位页变成真实页**：清单（目标 / 状态 / 时间）+「查看会话」+ 两步删除 +
  空态；页面写明「定时任务与工作流的运行暂未并进来」。
- **判据**：`tasks.ts` / `useTasks.ts` 分支覆盖 100%（棘轮锁满）；E2E 两条 ——
  一条消息 = 一条任务（完成态、查看会话回得到、两步删除）与空态 / 边界文案。
- **没做的就写没做**：审批等待不落账本（只在时间线上可见）、不迁 cron / 工作流运行、
  不做队列 / 调度 / 恢复 / 计划编辑器 / 审批收件箱、不改 `ai/history`、
  不把今日待办迁进来。

### 通用 agent 应用转型 C2：工具审批闸门（2026-11-30）

- **修的是什么**：`@@act` 那条路要用户点「照做」才写，而**原生 tool-calling 与 MCP 在
  `done{tool}` 之后自动执行** —— 两条信任模型打架，后者违背「AI 永不直接写」。
  C2 只收紧：写与外部工具**逐次确认**，只读自动。
- **怎么判**：新增 `src/vue/toolExec.ts` 的表驱动判定 —— 12 条内置写工具与全部 MCP /
  未知工具**每次都要点头**；`context.read` 自动；未知按最严；`bypass` 只服务
  `@@act` 已批准的那一批。
- **界面**：时间线上「等你允许」那一步给「允许 / 拒绝」；**拒绝照常回喂给模型**
  （与工具失败同一条通道），模型可以换个做法；**不终止这一批**。
- **不会挂死**：新对话 / 切会话 / 停止 / 卸载都统一收尾挂起的审批，不会出现
  「界面在转、实际没人干活」。
- **`@@act` 不变**：一次点头 = 整批批准、首败即停，不二次弹确认。
- **security 复审后的修正（0 Critical / 2 Important / 7 Minor）**：审批行现在**看得见
  参数摘要**（前三个标量、超长截断、疑似密钥打码）—— 「盲点允许」不成立；删掉 `bypass`
  这个「一次改参就能关掉全部审批」的开关；源码守卫改成**精确形状**（恰好一处两参、
  且在执行调用之前）；拒绝文案主语改成「用户拒绝」并加「不要重复调用」；
  `constructor` / `__proto__` 这类模型可控工具名不再命中对象原型；
  补上「等你点头时按停止」的 E2E。**仍有差距**：执行入口还没收进 `toolExec`
  单一路由（登记 C2.1）。
- **没做的就写没做**：不做「永久允许」/ 会话级免确认、不改 MCP 配置语义、
  不接新执行通道；**UI 审批不是安全边界** —— 要边界必须 Rust 侧策略。

### 通用 agent 应用转型 C1：工具注册表（2026-11-30）

- **一笔只做一件事**：把散在三处的工具元数据（`aiActions` 的 `TOOL_NAME_OF` /
  `TOOL_DESC_OF` / `toolSpecs`、`aiChat` 的 `TOOL_LABELS`、`mcpTools` 的动态工具）收成
  唯一注册表 `src/vue/toolRegistry.ts`；13 条内置工具各带
  `source` / `executor` / `risk` / `approval`，MCP 动态工具用常量 `MCP_TOOL_META`
  （mcp / mcp / unknown / always）。**零行为变化**。
- **wire 逐字节不变**：`toolSpecs()` 的序列化与**重构前**抓的黄金夹具
  `tests/vue/fixtures/toolSpecs.golden.json` 完全相等 —— 名称顺序、描述、schema
  一个字都不能动（抄错一处当场红）。
- **判据**：13 个动作 ↔ 13 条注册表项一一对应、无孤儿 wire 名；风险分类穷尽
  （`context.read` 唯一只读，其余写入）；审批取值与风险同步（read → auto /
  write → always）；`toolRegistry.ts` 隔离跑分支覆盖 100%（棘轮锁满）。
- **界面**：设置 → 实验室新增只读「能力清单」块，列出 13 个工具与「只读 / 写入」，
  **没有任何开关**（点不动的控件不摆）。
- **没做的就写没做**：不做启用 / 停用、不做审批闸门（C2）、不接新执行通道、
  不改 `@@act` 文案与校验、不改 MCP 输出形状、不重命名任何 wire 名。

### 通用 agent 应用转型：立项与第一切片计划（2026-11-30）

- **产品决策**：用户 2026-11-30 定「把本项目朝**通用 agent 应用**转型」。正本
  `docs/design/AGENT-APP-PIVOT.md`；架构记录见 `docs/ARCHITECTURE.md` §12.115。
- **可验收定义（四条，缺一条不算）**：目标进、计划出 / 工具面可扩展（注册表里声明过）/
  执行可追溯（工具、参数、结果、成败）/ 权限可分级（写入与外部访问默认每次确认）。
  口径写清：是「注册表里声明过的工具可扩展」，**不是**「能操作整台电脑」。
- **现状**：已有可运行的**单 agent 闭环** —— 对话主轴 + 原生 tool-calling + 13 个内置动作 +
  MCP + 结果回喂 + 记忆 / 资料 / 技能 / 定时 / 工作流；缺的是任务对象、产物与追溯、
  统一审批、长任务恢复与并发、通用文件 / 命令 / 网页工具。
- **先裁掉的冲突**：`@@act` 要用户点「照做」才写，而原生 tool-calling 与 MCP 在
  `done{tool}` 之后**自动执行** —— 两条信任模型打架，与「每一步都要点头」冲突；
  第一里程碑就是把它收口（C2 审批闸门）。
- **第一切片**：C1 工具注册表（只读元数据、零行为变化）→ C2 审批闸门（只收紧）→
  C3 任务账本 + 「任务」真实页；三笔**串行**、全部不新增执行通道；
  **C2 合入前不接本机文件 / 命令 / 外网工具**。
- **待裁决三件**（先按括号默认执行）：「执行工具」是否包括产品数据写入（默认只指通用
  OS / 网络 / 进程）/ 本机文件与命令工具做不做、谁执行（默认不做）/ 审批粒度
  （默认写与外部逐次、只读自动）。MAOP 无契约 ⇒ 不写实现，任务 schema 只预留字段。
- **没做的就写没做**：本笔是立项与计划，**零产品代码**；C1 / C2 / C3 全绿前，
  「通用 agent 应用已落地」这句话不成立。

### 视觉重构刀 2b：定时任务真实页（定时从会话栏迁出）（2026-11-30）

这一刀把「定时任务」从会话栏底部搬出来，做成第二张**真实页** —— 会话栏里最后一块重内容
（对话列表 + 聊天记录 + 定时）就此只剩前两块。

- **为什么必须搬**：定时任务是**独立目的地** —— 它有自己的操作面（建任务 / 停用 / 删除 /
  看运行记录），塞在会话栏底部既挤又找不到；且会话栏用 `v-show` ⇒ 切页后定时节点仍在
  DOM（`display:none`），E2E 断言会假绿。
- **分层而不是搬砖**：`CronPanel.vue` 承载定时行为（原有 19 个 `data-cron-*` 钩子原样保留、
  E2E 的选择器不用改；整页共 21 个 —— 另加网页版说明与注入缺失说明），
  `CronPage.vue` 只做真实页宿主（标记 `data-cron-page`）；
  会话栏里的定时节整段删掉（+6 / −306）⇒ 真实页是**唯一宿主**。
- **网页版只留一句诚实说明**：任务只存在桌面版那台机器上，网页版没有模型服务通道，
  到点不会触发 ⇒ 不摆任务列表 / 运行记录 / 看全文入口。摆一套看得见、点不动的界面
  就是造假能力。文案同时说清两套存储互不可见：**这里（网页版）存的配置桌面壳也读不到，
  两边各存各的**。
- **三条产品边界上页**：到点会真的调模型服务（可能花钱）/ 结果不自动写进版面（跑成功
  也只存在运行记录与那次对话自己的历史里）/ 重复规则只有「每天几点」，可再加「每周几」
  或「每月几号」—— 写在页头，不藏进折叠。
- **写入口随注入走**：四个注入（`cron` / `aiSessions` / `commandBus` / `storage`）全带
  `null` 默认；宿主真没 provide `cron` 时，模板走 `v-else-if="!cron"` 的分支如实说
  「这一页还没接上定时状态」，**不摆一套点了没反应的表单**。面板注入类型同时从整只
  `CronApi` 收窄成 `CronViewApi`（`Pick` 掉 `tick` / `start` / `stop`）——
  「UI 层不得持执行工具」由类型兜住，不再只靠源码守卫。
- **「看全文」先切页再取对话**：命令总线派发 `view.chat` → 等一帧让对话坞挂载 → 才
  `sessions.load(convId)` —— 顺序反了时对话坞还没挂载、watcher 没收到，切过去是一页空对话。
- **判据按「这一页有没有画布」**：`view.edit` 的 `when` / `why` 从占位页口径换成
  `isCanvasPage` —— 定时页与知识库页都没有版面可编辑，面板要**灰显并说清原因**
  （「这一页没有版面可编辑」），不是「可用却静默不做事」。
- **同刀必修两项（verifier 终裁留下）**：`missed` 文案旧版承诺「手动跑一次」—— 界面上
  **没有那个按钮**（承诺了做不到的事），改成「到点那一刻没跑成」+「不补跑」，并把触发
  条件说准（不是「应用当时没在跑」：机器睡眠 / 窗口最小化被浏览器节流也会让那一分钟
  没 tick，那一刻应用其实开着）；cron 的 `view.edit` 回归钉（单测 + E2E）与知识库同形，
  但多一层 —— 定时页是本刀**新造**的真实页，判据若退回占位页口径，它会被误判成可编辑。
- **变异电池（五条，实跑）**：判据电池、顶栏接线电池、文案电池、网页版形态电池、越权
  电池（往面板里注入 `setInterval`）—— 逐一按字节还原，四个文件的 sha256 与基线一致。
  其中顶栏接线电池实际红 **2** 条而非事前预计的 1 条：这个变异对**每一个**真实页都
  误判，不止本刀新造的定时页 ⇒ 记下来，别把「预计」当「事实」。
- **执行面合规**：本刀**没有新增 `invoke`** —— 执行通道仍在 `useCron.ts`（App 级单例，
  `canRun: () => isDesktop`），UI 只调 `cron.add` / `cron.toggle` / `cron.remove` 三个写
  动作，不持执行工具、不起进程、不发外部请求；网页版形态连写入口都不摆。
- **reviewer 复审后补的三处（2026-11-30）**：① 「看全文」的顺序钉补上中间那步
  `await nextTick()`（原来只比首尾两个下标，删掉这一帧仍全绿），并加一条真点按钮的 E2E
  （点开带会话 id 的运行记录 → 对话坞里读到那次对话的正文；顺序反了这里就是空的）；
  ② `sessions.load` 失败不再无声：对话坞渲染会话层错误（`data-chat-load-error`）——
  原来只有会话栏显示它，而真实页上会话栏整块隐藏；「看全文」按钮也要求 `bus && sessions`
  都在才摆（点了没反应的按钮等于假能力）；③ 运行记录的正文与错误各判各的（原来
  `v-if="text"` / `v-else` 会让失败前已生成的部分把失败原因挡住），页头文案同步改成
  「失败会单独记下错误（失败前已生成的部分可能也留着）」。
- **数字（实跑）**：单测 2688 → **2735 条**（新增 `tests/vue/cronPage.test.ts` **40 条**）/
  单测文件数 152 → **153 个文件** / E2E 191 → **193 条** / 受测层分支覆盖 **95.93%**
  不变 / JS 716.68 → **719.08 kB** / CSS 191.25 → **195.54 kB** / Rust 单测 **235 条**
  不变。
- **没做的就写没做**：任务里存的模型服务没了时回落第一个可用的（可能是下次会花钱的那
  一条），下一刀改；建任务时不校验 `providerId`（空串或已删服务的 id 照样入档），服务
  清单读的又是非响应式镜像（设置里刚加的服务在定时页看不到），同属下一刀；会话栏里
  `.cron-form` 等七个遗留类名本刀不顺手改；其余页面真实内容、顶栏居中搜索与日期、
  刀 3 模板表重排各自另起一刀。

### 视觉重构刀 2b：知识库真实页（资料从会话栏迁出）（2026-11-29）

这一刀把「资料」从 224px 宽的会话栏里搬出来，做成第一张**真实页** —— 刀 2 里的十个
占位页因此剩九个。

- **为什么必须搬**：会话栏的显示口径是画布容器宽 ≥1712，1440 视口下**恒隐藏** ⇒ 一级
  目的地够不着；224px 放不下资料预览；且会话栏用 `v-show` ⇒ 切页后 `[data-doc]` 仍在
  DOM（`display:none`），E2E 断言会假绿。
- **分层而不是搬砖**：`KnowledgePanel.vue` 承载资料行为（体积前置拦
  `KNOWLEDGE_FILE_MAX_BYTES`、逐条给拒收理由、移除走两步、预览就是喂给模型的那段摘录），
  `KnowledgePage.vue` 只做真实页宿主（标记 `data-knowledge-page`）；会话栏里的资料节
  整段删掉，技能/定时/工作流三节仍在 ⇒ 通用样式保留，只删已无主的文件选择样式。
- **目的地分类收成唯一事实源**：新增 `src/vue/pages.ts` 区分画布页 / 真实页 / 占位页；
  「切到布局编辑」的判据从「是否占位页」改成「是否画布页」（真实页不再被误判成可切
  画布）；占位页图标表去掉知识库。真实页的渲染分派用**穷尽映射** `REAL_PAGE_COMPONENTS`
  （`Record<RealPageId, Component>`）—— 新增真实页却忘了登记宿主，直接变成类型错误，
  而不是「类型全绿、运行时白屏」。
- **导入闸门提到读之前**：新 `screenPickedFiles`（纯函数）先按**体积、份数预算、单次选择的
  数量上限（20）、同名**筛一遍，只对放行的文件调 `File.text()` —— 原来「读完再拒收」
  在一次框选几百个日志时会先把全部文本读进内存（用户看到的是应用无响应，而不是
  「最多 12 份」）。预算用尽时拒收理由**归成一条**（说清还差几份，不逐个点名）。
- **非 UTF-8 当场拒收**：`File.text()` 固定按 UTF-8 解码，非法字节不抛错、只换成 U+FFFD
  ⇒ 一份 GBK 的中文 txt 会被静默入库，喂给模型的是一屏「�」而界面说「这是你的文件内容」。
  现在按 U+FFFD 占比（阈值 0.5%）拒收并说清原因；E2E 有一条真浏览器用例钉它。
- **盘上的正文也不可信**：读回来的档案同样按字数上限截断、按名字长度裁剪、字数**重算**
  （盘上那个 `chars` 可以是手改过的任意数）；码点截断不再 `Array.from` 摊成临时数组
  （2MB 文件会摊成几十 MB），改为按 `codePointAt` 走一遍、只留切点。
- **状态零复制**：资料页与 ChatDock 的 `@` 引用候选读同一份 `useKnowledge()`（`provide`
  仍在 `src/App.vue`），迁移没有产生第二份真相。
- **执行面合规**：全链路无 `invoke`、无进程、无外部服务（浏览器内 `<input type="file">`
  读入 + `StorageAdapter` 落盘）⇒ 不把执行权挪进 UI。
- **E2E 跟宿主走**：窄屏抽屉改为等 `[data-knowledge-page]`；ChatDock 只在画布页渲染 ⇒
  `@` 引用段先回工作台；AI 动手用例 reload 后回资料页断资料断言、技能断言仍回工作台；
  并断「资料只有一个 DOM 宿主」（`[data-doc]` 计数 = 1、会话栏里没有资料节点）——
  会话栏用 `v-show`，隐藏副本照样会被 `querySelector` 命中，断言会假绿。
- **没做的就写没做**：资料页的检索/分页/文件夹不摆假控件；其余九页真实内容、顶栏
  居中搜索与日期、刀 3 模板表重排各自另起一刀。

### 视觉重构刀 2b 补针：知识库真实页不可布局编辑的回归保护（2026-11-29）

刀 2b 把「切到布局编辑」的判据从「是不是占位页」改成「有没有画布」，**改对了**，
但**没有测试钉住它** —— 把判据改回占位页口径，全部既有单测与 E2E 仍然全绿，而知识库页
会重新出现可点的「切到布局编辑」。改对了 ≠ 改不回；缺的是让「改回去」变红的那枚钉。

- **判据按全表钉**：单测遍历 `PAGE_LABEL` 全集 + 显式画布页清单 + `isCanvasPage`
  逐页对账，再逐页断 enabled/reason（新增页面没进这张表会**先红**）⇒ 同时覆盖
  「判据退回占位页」与「`isCanvasPage` 被扩权」两种变异。
- **总线与面板说法必须一致**：knowledge 专项断 `dispatch('view.edit')` 同样回
  `unavailable` + **同一句**原因，不许面板灰显而总线照做。
- **真浏览器补一条**：知识库真实页按 Ctrl+K，「切到布局编辑」灰显且写明「这一页没有
  版面可编辑」，而「切到工作台」仍可点；顶栏那颗「布局编辑」按钮也断禁用 + 禁用原因
  （它与命令面板是**两条独立接线**，面板灰显不代表按钮也灰）。
- **`why` 两支都要有人管**：画布页已在编辑态时，原因说的是「已经在布局编辑」，
  不是「这一页没有版面可编辑」。
- **变异电池实跑闭环（两条）**：
  - ① **判据电池**：把判据**改回刀 2b 之前的写法**（`when`/`why` 里
    `!isCanvasPage(p)` → `isPlaceholderPage(p)`，即 `git show 9acae8b^:src/vue/commands.ts`
    那一行；**不是**把 `isCanvasPage` 这个 token 换成 `isPlaceholderPage`，那会判反、
    复现不出所报红集）⇒ 恰好这 2 条单测 + 1 条 E2E 转红、这两个文件里其余 53 条单测
    与 18 条 E2E 全绿 ⇒ 缺口只有这三条能看见；随后按字节还原并重跑同一电池证其转绿。
  - ② **顶栏接线电池**：把 `src/App.vue` 的 `:can-edit="onCanvasPage"` 改成
    `:can-edit="!isPlaceholderPage(activePage)"`（**同一类洞的另一条接线**：面板与
    顶栏各判各的，面板灰显不代表按钮也灰）⇒ 恰好 1 条 E2E 转红，就挂在新加的顶栏
    断言上；而**旧的 I-2「占位页上布局编辑禁用」仍绿** —— 旧用例看的是占位页，这
    条洞开在知识库**真实页**上 ⇒ 既证明新断言不是摆设，也证明它确实是唯一能看见
    这条接线的那枚钉；按字节还原（sha256 与基线一致）后重跑同一电池 ⇒ 19/19 全绿。
- **零产品改动**：本笔只有测试与文档，`src/vue/commands.ts`、`src/App.vue` 的
  sha256 均与基线一致；
  单测 2686 → 2688 条、E2E 190 → 191 条，受测层分支覆盖 95.93% 与 JS/CSS 体积均不变。

### 视觉重构刀 2：画布容器宽断点 + AppShell 全局侧栏与 Dock（2026-11-29）

这一刀把「壳」立起来：全局侧栏九项 IA、底部玻璃 Dock、十三个目的地的导航骨架；
并把卡片降档的口径从**视口宽**改成**画布容器宽**。

- **断点口径改容器宽**：列数断点量的是画布真正能摆开的那一栏（`.stage` 的内容宽），
  不是窗口宽。1440 视口在**全局侧栏**常驻后只剩 8 列 —— 12 列的保证因此写在**容器**上
  （容器 ≥1200）而不是视口上，旧的「1440 视口 12 列」按换算改写。
  真栅格宽 = `.stage` 的 clientWidth − 右内边距 4（clientWidth 含 padding）；
  壳开销按会话栏常驻态 64 算（三子元素 ⇒ 两条 gap 16×2 ＋ 内容列 padding 32；
  会话栏收起 48、窄屏侧栏藏起 32）。
- **全局侧栏（九项 IA）**：任务 / 工作台 / 定时 / Agent / 插件·技能·MCP / 功能 /
  知识库 / 远程 / 对话，外加底部用户 / 设置 / 通知；「功能」下二级是文档生成与会议速记。
  可折成 66px 图标轨，折叠三态（自动 / 手动折 / 手动展），手动压过自动。
- **底部玻璃 Dock**：四枚快捷目的地（对话 / 任务 / 工作台 / 通知）＋ 第五枚「更多」——
  窄屏侧栏藏起后它就是唯一导航，「更多」开一张**全目的地抽屉**，十三个目的地一次列全。
  鱼眼放大走 rAF 节流，触屏与「减弱动态效果」自动关停。
- **十三个目的地都诚实**：对话与工作台是**真目的地**（写穿既有视图，不新增切换路径）；
  设置开既有设置面板；其余十个是占位页 —— 第一句就写明「刀 2b 落真实内容」，
  并写清真数据现在住在哪，**不摆假列表、假状态、假连接**（远程页如实标「未立项」）。
- 全量 diff 经 reviewer 两轮审查后修复若干处：当前目的地此前两处真相源会脱钩（改为派生）；
  编辑态换目的地会静默丢掉编辑会话（改为先走取消事务）；占位页的「布局编辑」是个会
  骗人的按钮（改为禁用）；≤1023 时折叠按钮曾是个点了没反应的假开关（改三态）；
  窄屏十三个目的地有八个够不着（补「更多」抽屉并接入 Esc 级联）；侧栏与会话栏曾各挂
  一枚同名 `data-mode`（语义隔离，侧栏改用 `data-page`）；容器宽口径差 4px。
- **第二轮（收尾批）修复**：Esc 关掉「放弃这次编辑」时残留的目标会让人跳错页（改为走
  宿主取消动作）；侧栏底部「用户 / 通知」缺选中态、玻璃胶囊会停在上一页（补 `on` 类）；
  命令板「工作台」在占位页是空操作（改走工作台出口）；「全目的地」抽屉宣称
  `aria-modal` 却不做焦点管理（补焦点进入 / 归还、Tab 陷阱、背景 `inert`）；占位页按
  Ctrl+J 后对话坞会日后自己弹开（判定与渲染合成一份）；§3.1 的壳开销算式补齐第三档
  32 并给推导式；E2E 宽屏门槛注释陈旧且余量只剩 8px（改 1712 并把视口抬到 1760）；
  Dock 几何两份硬编码（抽成 `--dock-bottom` / `--dock-h`）；占位页把内部代号「刀 2b」
  给用户看（改用户语言）；鱼眼盖掉按钮按压反馈（改 CSS 变量驱动）；「减弱动效」只取
  一次样（订阅 `matchMedia` 变化）。
- **CI 判红修复（PR #366 首轮）**：headless Chrome 在 CI 上自报 `hover: none` ⇒ 鱼眼
  实现按设计主动降级 ⇒ M-5 用例的 `ctx.skip` 被 `e2e:ran` 门禁抓出来（run
  46209241169 / 46209579206）。改法：删 skip + 启动参数强制桌面指针语义 + 降级时用
  实现同款鱼眼变量代入合成契约 —— 桌面语义与触屏语义两条路径各 **18/18 绿**。
- **顺笔查出的死代码**：Dock 的 `<nav>` 没绑 `ref` ⇒ 鱼眼**从未真正生效过**，补绑后才
  活过来；`useGlobalKeys` 有条永不可达的假分支压住覆盖率地板（改哨兵 ref 收口）。
- **没做的**：占位页的真实内容搬迁是刀 2b；顶栏对齐是刀 2b；默认模板表重排是刀 3；
  侧栏折叠状态不落盘（内存态，冷启动回自动）。

### 视觉重构刀 1：青瓷令牌 + 品牌统一 + 卡片三效果 + 展开动效（2026-11-28）

经可打开评审的原型逐轮对齐后（青瓷 A 配色定稿），把第一批观感改动落进产品：

- **底色再深一档**（`#eeece7 → #edeae4`）+ 新增玻璃面变量；卡片玻璃感走叠加层，
  实色语义保留（对比度基线实算重录，五对漂移全部高于地板）。
- **品牌统一**：APP 图标与页面 Logo 同形——teal 圆角方底 + 三色分笔 M（白 / 暖橙 / 浅绿，
  笔画间留细缝，寓意「模块拼合成整体」）；Logo 改为固定品牌色（不再随皮肤变色）。
- **卡片三效果**：磨砂玻璃壳层 + 聚光跟随鼠标 + 靠光标侧边框提亮 + ≤4° 倾斜；
  触屏与「减弱动态效果」自动关停；编辑态画布不接（拖拽预算实测无伤）。
- **今日待办卡「展开」**：原位放大成中央详情（同一实例数据、所见即所改），Esc / 蒙层 / ✕
  三路收回，「减弱动态效果」下直接显隐。
- 全量 diff 经 reviewer 审查后修复三处：暗色主题卡片不再被玻璃层洗白、APP 图标「笔画留缝」
  改为真实可见的缝、待办卡「展开」钮不再被浮窗按钮热区遮挡。
- **没做的**：边缘流光随「功能」页（刀 2）落；全局侧栏 / Dock / 九项 IA 是刀 2；
  默认模板表重排是刀 3。

### 织布机：一键添加到 MCP 服务（2026-11-27）

β1 把运行时装好后，还要手工把一段 JSON 粘进 MCP 配置，织布机才真的可用 —— 对非技术
用户这等于没交付。现在「实验室 → 织布机运行时」多一枚**「添加到 MCP 服务」**：

- 点一下就写进下面那份 MCP 清单（`loom` 条目）；换版本后再点 = 把条目指向当前版本；
  已经指好了再点 = 「无需改动」，不重复加、不重写盘。
- **点按钮 = 显式同意才写配置**（不是静默改）；只动织布机自己那一条 —— 按 `run-mcp.py`
  签名认条目，你改过名也认得出，别人恰好叫 loom 的服务不会被劫持。
- **总开关与「允许本会话」两道既有闸门不替你开**，提示里写清还差哪一步；
  「复制 MCP 配置」保留为手动路。
- β2 交付面板暂缓：要开 CSP + Rust net 两处回环 carve-out，风险不抵收益（任务状态与
  生成结果对话里已经能看）。

### 织布机运行时：Windows 冒烟进 CI（2026-11-26）

β1 的运行时包此前只在本机冒烟过一轮，而 nexusloom 自己的 CI **只跑 Linux** —— Windows
回归面（α 踩过的 cp936 坏 MCP 帧、无 `__main__` 入口两条专属坑）现在每次构建都证一遍：

- 桌面壳 job 新增「织布机运行时冒烟」step（upload-artifact 之前，push / PR 都跑）：
  下载**已发布的同一个资产**（Release `loom-runtime-v0.1.0`，immutable；curl 带上界 +
  sha256 核对清单）→ 解压 → 真起 MCP，断言 `initialize` 回 protocolVersion + serverInfo loom、
  `tools/list` 含 `generate_document`；错误帧、45 秒超时、**子进程提前退出**都即红，不空跑装绿
  （python 一崩就静默通过 0 的假绿面已用负向用例钉死）。
- step 自身 8 分钟上限 + 每环 `[loom-smoke]` 标记：首版曾零输出挂到 job 35 分钟上限被 cancel，
  第二轮标记指认挂点 = **System32 bsdtar 解压**（下载 0.75 秒、sha256 一致后零输出挂满 8 分钟，
  本机同一颗 bsdtar 秒过，CI 环境怪癖）；解压改走 **python tarfile**（与 sherpa 那步同一条路），
  MSYS tar 把 `-C C:\...` 当远程主机的坑也一并绕开。
- **刻意不跑 `generate_document` 真生成**（要 LLM key，CI 不该有）；各维数字不变（不碰 `src/`）。

### β1 可达性防回归：运行时区必须真实挂载（2026-11-25）

`settings-ia.spec.ts` 增补两条桌面形态断言：实验室组必须出现 `data-loom-section` 与
`data-loom-url`。仅存在 `LoomSection.vue` 文件不算用户可达；独立生产构建已实证
`McpSection.vue` 的既有挂载有效，未改任何产品行为或运行时逻辑。

### 织布机运行时：登记受测层并锁分支 100（2026-11-25）

`loomRuntime.ts` 进 `GATED_VUE_MODULES`，棘轮锁分支 **100**（53/53）。首测 52/53（98.11）——
缺的是 `planPaths` 的 Windows 分隔符回落那一支（根里没有 `/` 时走 `\\`），补一条
`planPaths('C:\\loom', …)` 用例后 100%，棘轮按实测锁满（只升不降）。
`loomRuntime.test.ts` 仍 **10 条**（本笔只补两条断言，不新增用例）、单测 **2628 条**不变、
覆盖 95.83 → **95.87%**；其余各维不变。

### 织布机运行时：可选组件，按需下载（2026-11-25）

α 让 Modulo 能**调**织布机，但前提是用户机器上有 Python、装好了 nexusloom —— 那不是
「Modulo 的能力」。β 要的是**要用了才下载、不要不占地方**（用户 2026-11-24 拍板「按可选组件做」）：

- **不进安装包**：`externalBin` / CI 拷贝 step / 安装包内容门禁都不加。运行时（CPython + 织布机源码）
  下到 `%APPDATA%/app.modulo/loom/<版本>/`，**校验和不过就删**，解压后原子改名，不留半个目录。
- **版本目录并列、可回退**：`loom_runtime_use` 切版本要目录与安装时写下的 `SHA256` 都在；
  **当前在用的那一版永远不可删**。
- **不静默改 MCP 配置**：装好只给一段 JSON（`{command, args}`），粘不粘由用户决定。
- 设置 → 实验室 → MCP 服务上方新增「织布机运行时」节：检查更新 → 安装 / 更新 → 版本目录
  「用这个 / 删掉」→ 复制 MCP 配置。
- 实测：`loom-runtime-v0.1.0.tar.bz2` = **14.1 MiB**（sha256 `b8e7a5b1…235ec`），Release
  `loom-runtime-v0.1.0` 已挂（immutable）。包内 `import yaml` / `import loom_core` 通过，
  MCP `initialize` 与 `tools/list` 真回 `generate_document`，`.env` 零命中。
- `tests/vue/loomRuntime.test.ts` **10 条**、`loom.rs` **5 条**；单测 2618 → **2628 条**、
  文件 148 → **149 个**、Rust 230 → **235 条**、JS 683.14 → **688.45 kB**、CSS 176.79 → **177.56 kB**。

### 定时任务：运行记录直达那次对话（2026-11-24）

运行记录只存 2000 字，界面上写着「全文在那次对话里」—— 可那次对话是哪次？从前得自己去
会话列表里凭时间翻。本笔把最后这一公里接上：

- `CronRun.convId`：跑完的记录带上那次 `ai_chat` 的会话 id（`cleanRun` 照既有口径清洗，
  空串 / 非字符串一律 `undefined`；**旧档没有它照样读**，只是不显示按钮）。
- 运行预览里多一个「看全文（切到那次对话）」：收起预览 + 让对话坞载入那次会话，与点左栏
  会话行同一条路，不另开通道。
- **不自动跳转**：定时任务是无人值守跑的，跑完那一刻用户可能正在别的卡上干活 —— 给按钮，
  不给抢焦点。
- 不新增 IPC：会话 id 本来就在 `ai_chat` 的返回值里。
- `cron.test.ts` 25 → **27 条**、单测 2616 → **2618 条**、E2E 164 不变、JS 683.14 kB、
  CSS 176.79 kB 不变。

### AI 月报：每月几日（2026-11-24）

第四十笔的周报只能按「周」表达，月度节奏还得设成每天 1 号（天天跑、白烧 token，模型也没有
「本月」边界）。本笔补上月几，与周几**同级同语义**：

- `CronTask.monthday`（**1–31 单选**）：坏形态字段不写、旧档缺字段 = 每天照跑（逐字兼容）；
  **该月没有这一天**（2 月 31）安静跳过，不报错也不记错过。
- 与 `weekday` 同设 = **AND**（都要满足才跑），不引入「或」的第二套语义。
- 「月报」一键模板（月度汇总口径 + 末尾只读边界）+ 定时节「每月几号」数字输入 + 任务行
  「每月 1 号」周期标记；模板按钮从一个变两个。
- cron.test 18 → **25 条**、单测 2609 → **2616 条**、E2E 164 不变、JS / CSS 容差内。

### AI 跨卡批处理：真浏览器补两条（2026-11-24）

`@@act` 判定层早就穷举了批量的边界，真浏览器那一层原本空着 —— 本笔补上：

- **批量真的跨卡执行**：`todo.done_many` 给一组标题（`["待办","便签"]`），提议块列「一次勾掉 2 条待办」，
  点「照做」后待办卡上那条真被勾掉；**便签上没有待办 —— 不报错、也不碰便签的原文**。
- **一个标题对不上 ⇒ 整条不执行**：`["待办","没有这张卡"]` 出人话坏行，**「照做」按钮根本不出现**，
  连那条**对得上**的待办也没被勾 —— 批量 ≠ 猜，猜一半不如整条不执行。
- E2E 162 → **164 条**；单测 2609 / 148 文件、JS / CSS / 覆盖均不变。

**顺带记一条判据**：照做后读盘**必须等防抖落盘** —— `[data-ai-acts-note]` 出现只是「执行完」，
不等于「已落盘」，首版测试读了中间帧 ⇒ 假红；改用 `waitForFunction` 轮询目标形状。

## 0.8.15（2026-11-24）—— AI 长出手：跨卡批处理、周报模板与只读版面简报；图标墨绿、素纸加深

这一版从 0.8.14 之后累计，主线是**AI 能力线与视觉收口**两件事：动作面从「一次一张卡」
推到「一次一串卡」（批量带「一个对不上就整条不执行」的不猜纪律），定时任务从「裸聊」变成
「带着只读版面简报到点汇报」并支持周报；图标换墨绿 tile（与出厂皮肤同色族、不再撞小米的
橙），素纸皮肤把发丝线分层找回来。

### AI 跨卡批处理：一次勾一串待办 / 打一串习惯（2026-11-24）

`@@act` 此前一次只能动一张卡，「把这五条待办都勾掉」要说五遍、跑五轮；且单条动作里
`todo.done`（勾待办）根本不存在。本笔补齐单条 + 两个批量：

- `todo.done`（单条）：与 `habit.check` 同形（`instanceId` / `title` 定点，缺省第一张卡）；
  勾第一条没做完的，全做完安静成功（幂等）。
- `todo.done_many` / `habit.check_many`（批量）：模型给一组标题，纯层逐条精确匹配折成实例
  id；**有一个标题对不上 ⇒ 整条不执行**，不猜；一次最多 8 张（`ACTION_BATCH_MAX`）；
  同一张卡勾两次拒收。
- 工具面只收 `titles`（不收 id），单条与批量严格对称。
- 顺手修一个真缺陷：`foldTitle` 开头的 `o.title === undefined` 早返会把模型给 `titles`
  的行静默放过（批量像是支持了，其实一条不折）⇒ `BATCH_TYPES` 提升模块级并进早返守卫。
- 单测 **2609 条 / 148 文件**、JS 681.19 kB（容差内）、CSS / Rust 不变。

### AI 周报：周几多选 + 一键模板（2026-11-23）

定时任务此前只能「每天 HH:MM」—— 周报类「每周五汇总本周」没法表达（设成每天跑白烧
token，且模型没有「本周」边界）。本笔加周几多选 + 周报预设：

- `CronTask.weekday`（0=周日…6=周六）：旧档缺字段 = 每天照跑（逐字兼容）；坏形态回落
  每天；**不该跑的日子直接跳过，不记「错过」**（周三扫一个周五才跑的任务记错过 = 每周
  编造一个不存在的错过）。
- 「用『周报』模板」一键填：汇总口径（待办勾选/新增/剩余、习惯打卡、倒数日临期、记账
  收支、速记/资料新增）+ 周五 17:30，全部可改；模板末尾钉只读边界。
- 定时节「重复」七枚 pill（全不选 = 每天）；任务行显示「每周五」标记。
- 单测 **2599 条 / 148 文件**、JS 676.33 kB（容差内）、CSS 与 Rust 不变。

### 智囊笔：定时任务能看到版面了（2026-11-23）

定时任务此前是「裸聊」：到点只把一句 prompt 丢给模型，模型看不见版面上的卡、待办、
倒数日 —— 设「每天 9 点汇总我的待办」，拿回的是虚构的待办。现在请求随带一段**只读版面
简报**（每卡一行「标题：摘要」，预算封顶 2000 码点，超预算明说还有几张）与**只读边界**
（不修改版面、不输出 `@@act` 动作行、建议留给用户在场时确认）。

- 无人值守不写盘是产品原则：cron 请求**不带 tools**，写动作只在用户在场的对话坞里存在。
- 简报标签串与坞里 chip 同源、摘要与 `@卡片` 同源，模型抄标题不会抄错。
- 未注入简报 = 旧行为逐字不变（网页版与测试缝零改动）。
- 新纯层 `src/vue/aiBrief.ts` 进受测层锁 100；单测 **2594 条 / 148 文件**、JS **674.48 kB**。

### 素纸皮肤表面梯度重排：底布加深、发丝线可见化（2026-11-23）

用户反馈「界面亮度太高，各个区域的颜色和底布背景色区别不明显」。量化根因：页面底
`#faf9f7` 与卡面 `#ffffff` 明度差 **<2%**，发丝线 `#e8e5df` 也几乎不可见 —— 「发丝线分层」
实际没有分层。真机上用 CDP 直接覆盖令牌变量做 before/after 原型验证后定案：

- `--bg-page` `#faf9f7` → **`#eeece7`**（底布加深一档，暖纸灰，与卡面拉开 ~8%）
- `--bg-card-soft` `#f3f1ed` → **`#f7f5f1`**（次级表面居中：底布与卡面之间的「嵌入式」层）
- `--border-soft` `#e8e5df` → **`#ddd9d1`**（发丝线可见化）、`--border-strong` 0.14 → **0.2**
- 卡面阴影微强（`--shadow-card` / `--shadow-hover`），卡面「浮起」感成立

卡面 / 输入框保持纯白，纸面气质不变；暗色档本来就分层清晰，不动。

### 产品图标换色 + 三色一笔 M：墨绿 tile，与出厂皮肤同源（2026-11-23）

用户两轮反馈定形：① 朱砂橙撞小米 ⇒ 换 **#2E8F79 墨绿 teal**（出厂皮肤「素纸」强调色
#3a7062 的**展示档** —— 图标与默认界面同色族）；② 一笔白 M 太素 ⇒ **分三段上色**：
左腿白、中缝 V 朱砂 #E4572E（动感位，借优酷箭头的块面节奏）、右腿浅绿 #8FCDBB ——
三色拼一笔 M，三段顶部圆头相融、V 骑在两腿上。九块色带版实渲对比后落选（竖块中缝
掉了动势）。几何沿用第三十六笔的一笔 M（腿 x=268/640、顶 292、底 732、V 底 (512,560)、
笔画 116），`BrandMark` 不动（--accent 随皮肤是设计内）。

- `build/icon.svg` 重定（唯一源），`public/favicon.svg` 仍是逐字节副本，全套打包图标
  （ico / icns / Square* / 32×32）由既有渲染链重出；三条资产守钉重核通过。
- 应用内 `BrandMark` 不动（`--accent` 本来就跟随皮肤 —— 用户换皮，标识跟着换色，这是设计内）。
- 一笔 M 的几何不动（第三十六笔的形不变，只换底色）。

## 0.8.14（2026-11-22）—— 图标极简化，测试地基补齐，MCP 契约钉死

这一版从 0.8.13 之后累计，没有往功能面再推大项 —— 主线是**收口与地基**：
产品图标按「单色简约」方向重画（朱砂单色底 + 一笔 M，标签页 / 标题栏 / 桌面壳从此
同一个图形），MCP 消费端契约补上八条边界语义，测试地基把判定层 / composable 层
全部拉进受测层（覆盖率棘轮 + 五个落盘胶水半补测），F4d（Streamable HTTP）钉成
条件规格 —— 一期「不做」决策不变。

### 产品图标极简化：朱砂单色底 + 一笔 M（2026-11-22）

用户方向「颜色再简单一点、图标再简约一点」（参照钉钉 / 微信 / WPS 的单色简约路线）。旧图标是
暖墨底 + 骨白 + 朱砂三色、九块模块拼 M，小尺寸下糊成点阵。新图标**两色一笔**：朱砂
`#E4572E` 圆角方底 + 白色一条 path 连出的 M，圆头圆角、无渐变无阴影。

- `build/icon.svg` 重写（唯一源），`public/favicon.svg` 仍是它的逐字节副本；`scripts/render-icon.mjs`
  重出 1024 PNG 与 `src-tauri/icons` 全套（含 ico / icns），`public/favicon.png` 仍等于
  `src-tauri/icons/32x32.png`。三条资产守钉（SVG 逐字节 / PNG 逐字节 / index.html 声明）不变。
- 应用内 `BrandMark.vue` 改成**同一笔 M**（单色 `--accent` 描边、不带底色块）——标题栏 14px、
  工具条 20px 与标签页 favicon 从此是同一个图形，不再各画一份。
- 渲染脚本圆角外的角落改透明（`omitBackground`）：此前铺暖墨底色，圆角图标会带方角色块。
- 实测 1024 / 32 两档渲染图，32px 下 M 仍清晰；单测 / E2E / 覆盖 / Rust 数 / 命令面不变。

### F4c 消费端契约：边界语义补遗（2026-11-22）

§12.88 的 F4c 消费端契约钉住了主干，但一批边界语义此前只写在代码注释里、没进契约。本笔把它们
补成可验收条款，**只补写、不改行为**：

- 网页形态三条 `mcp_*` 命令一条都不发；`callTool` 抛 `MCP_OFFLINE` 而不回 `isError`（连不上与
  工具失败分两条通道）。
- 参数 camelCase、`args` 必须是对象、`mcp_confirm` 回 `null`、可选字段是 `null` 而非缺键。
- confirm 失败不记确认、确认态不落盘、不做撤销确认；清单只缓存成功那份，删 / 改命令 / 停用时
  `forget` 同清确认态与缓存。
- 未确认与停用不进 `skipped`（界面已写状态，不每轮重念）；单服务失败不拖垮整批，`notice` 不静默。
- `mcpCallMs` 30s 绑死单次 stdio 往返；一轮只 `gather` 一次；异步回来重判 `token` / `aborted`。
- description 拼接与兜底、`inputSchema` 只验是对象；回喂空正文 / 截断 / `notice` 形状，协议错误
  绝不降级成工具失败。
- **零产品代码改动**：单测 / E2E / 覆盖 / 体积 / Rust 数 / 命令面全部不变。

### F4d 边界规格：把"不做 Streamable HTTP"写成可验收的条件（2026-11-20）

backlog ①②③ 全部清账后，F4d 是唯一剩下的大项——但仓里只有架构"一期五条"里的一句
否决"② 不做 Streamable HTTP"，既没有 F4d spec、也没有"凭什么算做完"的判据。本笔把
将来若解除②必须满足的契约提前钉成**条件规格**：不是启动令，一期决策不变。

- 新建 `docs/design/F4D-STREAMABLE-HTTP-SPEC.md`：启动四问（为何 stdio 不够 / 谁出网走哪条
  策略 / 会话与确认态放哪 / 超时用哪把尺子）、协议契约五条、安全硬边（出站过既有
  `validate_base_url` 私网闸门、重定向重校、userinfo 绕过、DNS 重绑定）、错误三分
  （协议错误 / 工具失败 / 连不上分别断言，畸形响应不许 `.unwrap_or` 洗白）、超时必须进
  `net-policy.json` 单源并用 `wired` 钉注入与判定点、验收清单九条。
- 全部契约引用仓内真实代码事实，不新造黑名单 / 清单 / 超时常量；`env` 与私密值、
  备份同步、本地白名单工具的既有边界继续成立。
- **零产品代码改动**：单测 2585 条 / 147 文件、E2E 162、覆盖 95.82%、体积、Rust 数、
  命令面全部不变；合流时 v0.8.13 已由 #324 发布回写，本笔 rebase 到其上、不碰发版内容。

### composable 层补测：五个落盘胶水半进受测层（2026-11-20）

判定半（`skills.ts` / `knowledge.ts` / `cron.ts` / MCP 三层）已在上一笔进受测层，但这五个
composable 的「落盘 + 响应式」胶水半此前只有 E2E 兜底。本笔逐个补测：四个薄层（技能 /
资料 / MCP 配置 / AI 会话）用内存存储与 invoke mock 驱动，钉住构造读档、拒收不空写盘、
MCP 总开关与列表同源、会话状态机与错误不静默吞；`useCron.test.ts` 原有测试一并纳入受测层。

- **新增 49 条 / 4 个测试文件**（`useSkills` 11 / `useKnowledge` 11 / `useMcp` 16 / `useAiSessions` 11），单测 2536 → **2585 条 / 147 文件**。
- 受测层 `GATED_VUE_MODULES` 50 → **55**、棘轮 +5 行：四个薄层实测 100、`useCron` 75.36 → 75（定时器 / Channel / 超时取消等真实环境路径未穷举，不演戏）。
- 聚合覆盖 96.1 → **95.82%**（新文件分母进来，下限照旧 ≥90%）。零产品代码改动。

### 覆盖率棘轮补账：四个漏网的判定层进受测层（2026-11-19）

受测层是显式清单（`vitest.config.ts` 的 `GATED_VUE_MODULES`），新文件不自动进。这条纪律
挡住了「带 0% 覆盖率的新文件悄悄进仓库」，但也留了个盲区：**判定层早已独立成文件、测试
早已写好，但没人往清单里加一行** —— `skills.ts` / `knowledge.ts` / `cron.ts` 和 MCP 拆分
后的三层（`mcp.ts` / `mcpCore.ts` / `mcpDoc.ts`）长期只有聚合线 ≥90 兜着，没有自己的地板。
这一笔按全量套件实测回填，全部收进棘轮。

- **顺带补一处更早的漏账**：`mcpTools.ts` 在第二十七笔进了清单，**但棘轮表没登记地板** ——
  「新进受测层的文件必须同步登记地板」这条被自己漏了一个月。补上。
- **零产品代码改动**：只动清单、棘轮表、两行 facts、板行收口（#319 / #321 两行回填 done）、
  CHANGELOG。单测与 E2E 条数都不变。
- composable 层（`useSkills` / `useKnowledge` / `useCron` / `useMcp`）**不在本笔**：
  判定层四件是 backlog ② 记的账，composable 要逐个补测，下一笔的事。

### MCP 执行半：模型真能调外部工具了（2026-11-18）

F4c 把消费端的契约与纯层做完了（清单怎么合、调用怎么分流、结果怎么回喂），但三条
`mcp_*` 命令一直挂着 `#[allow(dead_code)]` 没进注册面，纯层也没有调用点 —— 能力在，
开关没接上。这一笔接上，注册面 50 → 53。

- **确认是第一道门**。确认态只在内存里（Rust `McpState.confirmed` 没有查询命令、重启
  两端同清，所以前端也不落盘）。设置页每个服务一行「允许本会话使用」，没确认之前连
  「列工具」都不许点 —— 未确认就去列，Rust 会拒，界面在这里先拦一道。
- **清单怎么进请求**。每轮请求前先 `gather` 已确认且启用的服务，`mergeToolLists` 把
  MCP 工具折成本地工具同一形状追加（本地白名单在前、保序；撞名 / 非法名 /
  `inputSchema` 不是对象 / 超过 20 条一律 skip 并说人话，不硬塞）。**一轮只算一次**，
  续跑轮复用同一份 —— 每轮各算一次的话，模型会看到工具在消失。
- **两类失败分开报**。工具跑了但失败（`isError`）与连都没连上（RPC 失败，或网页版根本
  没有桌面壳）是两句不同的话：前者让你去查自己那个 server，后者让你先把它起来。混成
  一句「失败」，用户不知道该修哪一头。
- **不做的事**。没有「撤销确认」（Rust 没有这条命令，前端单边撤销只会让两边状态分叉，
  如实不做）；本地工具那一支一个字节没动；`mcpTools.ts` 纯层一字未改。

测试：新增 `tests/vue/useMcpExecution.test.ts` 15 条；E2E +14 条
（`settings-mcp.spec.ts` 8 条、`mcp-execution.spec.ts` 6 条）。



### 门禁自修：假红的根因与计数口径（2026-11-18）

两处门禁把「查不到」当成「变了」，见 §12.92（节号按合并序从 §12.91 顺延：#317 先合入占了 §12.91）。**这一笔不改产品行为** —— 成功的还是成功，
真被改指的还是会红；改的是判定本身。

- **`release-manifest.mjs` 的「tag 改指向」假红根治**。GitHub 上**所有** tag 的
  `target_commitish` 都是字符串 `"master"` —— 它的语义是"这个 release 从哪个分支发的"，
  不是 commit。旧写法拿它当判定初值，真 sha 靠再查 `git/ref/tags/<tag>` 解引用，而那一步
  写成 `.catch(() => null)` 之后紧跟 `?? commit` ⇒ 一次 API 抖动就把 `"master"` 当 commit
  去比台账，必然报「变了」。抽出 `scripts/release-tag-commit.mjs`：`commitOfRef` 拿不到
  就是 `null`、**不设任何默认值**；`judgeCommit` 判 `ok` / `changed` / `unreadable` 三档
  （并进 changed 是"抖一下报一次篡改"，并进 ok 是"真改指也看不见"）；`--update` 见到
  `unreadable` 整批拒绝，不把 null 抄进台账（抄进去下次校验必然报变了）。
- **Rust 单测计数口径放宽**。旧口径只认字面 `#[test]`，后果不是"少数了几条"，而是工具
  口径反过来限制代码怎么写 —— 全仓只能一律 `#[test]` + 手搭 `block_on`。`countRustTests`
  进 `docs-check-claims.mjs`（`^\s*#\[(?:tokio::)?test\]`，**仍只认行首**：`client_tests.rs`
  文件头注释里那句「而不是 `#[tokio::test]`」不算），`docs-check.mjs` 改为 import 共用，
  并加接线用例钉住"不许再自带一份正则"。重数后仍是 230 条 ⇒ 全仓确实一处没用过它。
- 测试：新增 `tests/scripts/release-tag-commit.test.ts` 12 条、`docs-check-claims.test.ts`
  32 → 36 条；三条定点变异（恢复 `"master"` 兜底 / 计数退回只认 `#[test]` / 去掉行首锚定）
  各红在目标断言。

前端单测 2505 → 2521 条 / 141 → 142 文件（合流树实测）；Rust 单测 230 条不变；E2E 148 条不变；受测层
分支覆盖不变（零受测文件改动）；JS **666.40** / CSS **175.33 kB** 不变（合流树重建复核，与 master 侧一致）（零前端改动，先
`mv dist` 再构建复核）。

## 0.8.13（2026-11-18）—— AI 会动手：工具调用闭环落到底，MCP 客户端上线并加总开关

这一版从 0.8.12 之后累计，主线是「模型不再只会说，工具通道从头顶通到脚」：
模型能直接调工具（P1a）、前端执行并把结果喂回（F4c）、外部 MCP 服务真连得上并可按需关停
（F4c-2 + 总开关）、工具能力还能按模型服务单独开关（P1b）。检索与定点操作也跟着补齐。

### 模型可以按配置用上工具了（2026-11-18）

前几笔把工具通道接完了：模型能直接调工具、前端会执行并把结果喂回去。但所有模型服务都还
无条件走这条路 —— 不支持 function calling 的服务端会直接 400，表现成「配好了却连不上」。
这一步补上开关：设置里每个模型服务单独勾「工具调用」，勾了才在请求里带 `tools` 清单；
没勾的照旧走正文里的 `@@act` 文字约定 —— 老配置零改动，不勾就是原行为。

- **清单不另起一套**：沿用「工具清单与动作白名单同源」那张表（10 条），开关只决定
  「传不传」；两套并存的清单才是最容易分叉的形态。
- **默认关**：静默默认开会让不支持的服务端直接 400；升级后老配置行为与之前逐字一致。
- **键整条不出现**：不支持时请求里连 `tools` 这个键都没有（不是空数组），Rust 侧空清单
  也按没传处理，两处口径一致。

（F-15 P1b。**如实记边界**：定时任务与工作流两条通道仍不带 tools（契约 §2.4 允许的降级形态）；
`openai_compat.rs` 本机只验纯逻辑，完整编译等 CI 桌面 job。）

### MCP 功能总开关：本地灰度的诚实边界（2026-11-17）

§12.89 留的「灰度 / feature flag」缺口在本笔补上，见 §12.90。本地优先产品没有服务端，
所谓「灰度」只是一个**本地配置总开关**：新装默认不暴露 / 用户可随时关停（不必等发版）/
按版本节奏改默认值；**不按用户或比例分桶**。

- 盘上 `modulo.mcp.v1` 新增顶层 `gate`，与 `servers` **同一个键**（不新开 `DATA_KEYS`）。
- 推导表（前后端同一套）：盘上 `gate` 是真 bool 就用它；缺失 / 非 bool 时，有 `enabled: true`
  的条目 ⇒ `true`（存量兼容，升级不能突然断），没有 ⇒ `false`（新装默认关）。两个方向都
  不能简单默认：默认 false 会把存量配置变成死数据，默认 true 就没有灰度。
- Rust 三条 `mcp_*` 命令固定顺序：读盘 → `require_mcp_enabled` → `pick` → J4 确认闸门 →
  `session_for`；总开关在 `pick` 之前，关着时连「配了哪些 server」都不泄露。命令面仍未注册。
- 前端 `parseGate` / `serializeServers(list, gate?)`（老调用点不改也兼容）；设置页顶部一个
  总开关，关掉时服务列表仍可见但置灰，明说「不会被拉起」，配置保留。
- 单测：前端 +5、Rust +6（与前端逐条对应同一张表）；`mcp.ts` 越过 ≤300 后按边界拆为
  `mcpCore.ts` / `mcpDoc.ts` / `mcp.ts`，对外 API 不变。
- 回滚预案同步：`ROLLBACK-PLAYBOOK.md` 第 8 节不再是「完全没有灰度设施」——**有本地总开关，
  可即时停用、不必发版**；但它不按用户分桶，回滚代码仍是全量 revert。

前端单测 2499 → 2504 条 / 141 文件不变；Rust 单测 224 → 230 条；受测层分支覆盖 **96.02%**
（本笔树实测，`mcp.ts` 与新拆出的两个文件都不进受测层，拆分不改变受测集合）；JS 664.83 →
**665.72 kB** / CSS **175.33 kB**（本机 `npm run build` 实测）。E2E 本机未重跑（派单禁跑），
由 CI 的 `verify` job 兜。

### MCP stdio 加固：幂等与安全边界（2026-11-17）

§12.86 的三块缺口在本笔补上，见 §12.89：

- **幂等 = 重复调用不堆积副作用**（不是「工具结果可重复」，真实工具的 `isError` 两次不同是业务事实）：顺序三次 `session_for` 仍只有一条会话、一个子进程；`mcp_confirm` 连记三次仍是同一状态；同参数 `tools/call` 连调两次的稳定字段逐字相同（id 不参与比较）。
- **11 条安全 fuzz**：非法 JSON / 顶层非数组 / 数组元素非对象 / 四类坏 id / 撞号重排 / `enabled` 非 bool / 坏 `command` / 坏 `args` / 注入式 id / 拒绝文案不泄漏 —— 全部喂真解析函数，断言「坏条目丢、好条目逐字留下」。`pure.rs` 因此拆出 `pure_fuzz_tests.rs` 以保持单文件 ≤300 行。
- **回滚预案**：新增 `docs/ROLLBACK-PLAYBOOK.md` —— 回滚单位是 squash commit、用 `git revert` 保留历史、锚 tag 保活 pre-squash 提交、五步流程、`DATA_KEYS` 数据兼容性与 #309 / #310 真实案例。如实写明当前没有灰度设施，回滚是全量 revert。

Rust 单测 210 → 224 条（+3 幂等 +11 fuzz）；纯逻辑在仓外 crate 逐字对拍 13/13 实跑全绿，三条真子进程用例待 CI 执行。

### F4c 消费端契约与纯层：MCP 工具进 agent 循环（2026-11-17）

传输面已在 Rust 侧（#309），这一笔把**语义面**钉在前端纯层：工具清单合并（本地 10 条 +
已确认服务的 MCP 工具 ≤ 20；撞名 / 非法名 / 坏 schema / 超帽一律 skip 并说人话）、调用
分流（local / mcp{serverId,tool} / unknown 三分）、结果回喂（与既有工具结果行同族的
「名：结果」，失败 / 截断 / notice 如实缀尾）。**只有已确认服务的工具才进模型清单** ——
确认态由 `mcp_confirm` 成功驱动、重启同清。合成夹具先行（`mcpTools.ts` 受测层 100%）；
命令注册与调用点（J1 执行半）不在这笔 —— 裁决 C「注册面 == 调用点面」要求同笔落地。

### AI 动手 v1.10：资料 / 技能新建 —— knowledge.add / skill.add（2026-11-16）

「找我的东西」读得到三类来源，写却只有卡片和记忆。这一笔补上两个**只增不改**的
新建动作：`knowledge.add` / `skill.add`（名字 ≤ 40 字；正文资料 ≤ 2000 字、技能
≤ 1200 字，与读全文上限 / 入库闸门同源；超长拒收不截断，同名由入库闸门拒收并
说人话）。没有覆盖 / 删除类动作 —— 资料与技能是用户的原文资产，AI 只有「新建
一份」的权限，删除权仍在用户（左栏清单两步移除）。F-13 设计稿 v1.9 仍未开
口袋的第一条收口。

### MCP stdio 客户端：懒连接 + 进程表 + 未确认即拒（2026-11-15）

§12.77 那一笔只做了 MCP 的**编解码**：盘上 `modulo.mcp.v1` 里配的服务，没有一行代码会去连。
这一笔补上真正会起子进程的那层（`ai::mcp::client`）：

- **懒连接、按服务长驻**：启动时不连任何 server；第一次真正要列工具 / 调工具时才 spawn 并
  完成 `initialize` 握手，之后同一进程复用。进程死了下次调用重建一次，退出时 `kill` + `wait`，
  不留后台进程。
- **零新 crate**：`tokio` 只开了 `sync` / `time` / `macros`，没有 `process` / `io-util`。所以是
  `std::process::Child` + 专用读线程按 `\n` 切行，整行经 `tokio::sync::mpsc` 递回异步侧；
  分帧复用 F4b 的 `LineReader`，超时复用现有 `tokio::time::timeout`。
- **未确认即拒，列工具也算**：确认记录按服务存在 Rust 状态里，**默认全空**；闸门在**起进程
  之前**，`mcp_list_tools` 与 `mcp_call` **都要过**（列工具的第一步同样是 spawn 子进程），
  没确认直接报「需要你点一次确认」，另给 `mcp_confirm` 记确认。不写「配置里有就能跑」。
- **`mcpCallMs` 真参与判定**：一次往返由 `tokio::time::timeout(self.timeout, ...)` 包住；
  超时值由 `spawn` 注入 `net_policy::mcp_call_timeout()`（真读 `net-policy.json` 的 30s），
  测试走 `spawn_with_timeout` 注入短值。原来「本键目前没有任何消费点」的 notes 同步销掉，
  `net-policy-check.mjs` 用三条 `wired` 分别钉注入点、判定点与 `net_policy.rs` 的读法。
  **超时即终止并重建**：`kill` 后 `wait` 收尸、phase 置 `Failed`，下次调用重起子进程；
  重建判据先看 phase 再看进程状态（`kill` 是异步的，刚 kill 完 `try_wait` 可能仍为空），
  不让一次超时退化成「以后每次都等满 30 秒」。
- **并发调用不会再各起一个进程**（补强）：第一版 `session_for` 是「取表 → 释放锁 → spawn →
  再写回」，两个调用同时打同一个服务会各起一个、后写的覆盖前者 —— 对带单实例锁 / 全局状态
  的 server 是语义错误。进程表改为 per-server 槽位（槽位内的 `AsyncMutex` 让「判活 → 重建 →
  写回」串行），不同服务仍互不阻塞；锁顺序固定槽位锁 → 会话锁。
- **超时与 IO 路径有真子进程用例**：新增 `tests/fixtures/fake-mcp-server.js`（node，五种模式）
  与四条用例 —— 并发只起一个进程 / 服务退出报 EOF / 超时杀进程并判死 / 坏帧报不合法。
  `Cargo.toml` 只在 `[dev-dependencies]` 给已有 tokio 加 `rt-multi-thread`（不加 crate、
  不进打包产物）。**这四条本机没跑过**（`cargo check` 缺 `dlltool.exe`），执行结果待 CI。
- **协议错误与工具失败分开**：JSON-RPC 的 `error` 上抛；`result.isError:true` 是正常响应，
  原样交给界面。

**这一笔不提供可用入口，也不许写成「MCP 工具可调用」**：三条命令
（`mcp_list_tools` / `mcp_call` / `mcp_confirm`）的函数体已写好，但**没有注册进
`generate_handler!`** —— 前端 J1（工具清单合并 / 执行分流 / 确认弹窗）还没接，按 F-11②
「注册面 == 调用点面」先注册会让 `verify` 当场变红，也给 webview 留了一个能起外部进程的
高权限开关。第二笔接前端时回注册一行并补调用点。`env` / 钥匙串、清单翻页、服务主动请求、
同一会话一次跑多条往返（并发）同样留到后面 —— 但同一服务的并发调用已经不会再各起一个进程。

### AI 动手 v1.9：按标题定点 —— 卡的目标可以用标题代替 id（2026-11-15）

「动手」的目标终于可以不写 id：用户嘴里没有 `m123`，只有「那张体检卡」。
七个带卡目标的动作（摆卡 / 待办 / 记账 / 便签 / 倒数日 / 习惯打卡 / 看一眼）
都能给 `"title":"待办"` —— 标题与版面清单全字唯一匹配，折进卡的 id 后走
原来那条校验与执行路径，折完 `title` 即删，`AiAction` 与老动作一字不变。
0 命中 / 多命中 / 空标题 / 非文字 / 超 40 字 / 与 id 同给，都整行拒收并指路
（宁可拒也不猜）；旧上下文没有清单时行为逐字不变。F-13 设计稿 v1.8 仍未开
口袋的第一条收口。

### AI 动手 v1.8：读侧扩三类 —— 版面清单列资料 / 技能，docId / skillId 单读（2026-11-14）

`context.read` 从「只读卡」扩到「卡 / 资料 / 技能」：无参时版面清单三类一起列（各带 id）；
新增 `docId` / `skillId` 两个可选字段，单读一份资料 / 一条技能（只读，与读卡 / 搜索全互斥，
id 过各自白名单）。资料走 `docExcerpt` 同口径（截断明说共几字），技能读全文。
F-13 设计稿 v1.7 仍未开口袋的第一条收口。

### 模型要的工具，真的会做了（2026-11-14）

上一笔（「模型可以自己调工具了」）把通道换成了结构化事件，但**执行那一半没接**：
Rust 只发「开始」，「结束」要等前端真跑完补 —— 而前端从来没把工具清单传下去，也没有执行。
于是那段时间里模型一旦想调工具，时间线上那一行会一直转，对话就此停住。

这一笔把闭环接上：

- **清单真传了**：前端从同一份动作白名单生成工具清单（8 个：摆一张卡 / 加一条待办 /
  记一笔账 / 往便签里加一段 / 设一张倒数日 / 给习惯打卡 / 记住一件事 / 看一眼卡片），
  随请求一起交下去。工具名与 `@@act` 文字约定是**同一份白名单**，不是第二套。
- **跑完才算数**：`done{reason:'tool'}` 之后逐条执行，每一步的结论回到时间线那一行。
  同一次调用只执行一次 —— 工具会写用户数据，重放比不执行更糟。
- **结果回到模型**：执行完把逐条结果作为一条带标记的消息回喂，让它接着办；最多 4 轮
  （单源 `net-policy.json` 的 `mcpMaxRounds`），到顶就说清「到上限了」，不是无限自转。
- **失败不停摆**：某一步没做成照样回喂「失败（原因）」，让模型自己决定换个做法还是收手。
- **停下来是真停**：点了停止，正在排队的那几步不再往下执行，也不会再发请求。

（F4c-1。如实记边界：工具结果走「合成消息 + 标记」回灌，不是标准 `role:"tool"` ——
OpenAI 兼容端要求 `role:"tool"` 前面必须有一条带 `tool_calls` 的 assistant 消息，
而本仓的消息结构里只有 role + content，直接发会被判非法。MCP 真连接仍是下一笔。）

### 打开就是对话，版面变成它的产物（2026-11-12）

冷启动不再先给你一张版面 —— 默认进对话，右边留一块「产物」栏：agent 摆的卡、
整理的待办、画的画布都落在那儿。版面没有删，点顶栏切回工作台，那套卡片和布局引擎原样在；
这一笔只是把主次换了个位置。

- **右栏自己调**：拖宽 320–720px，也能整栏收起；宽窄、折叠、三种摆法（版面 / 画布 / 堆叠）
  都记住，重开还在。
- **输入框一直在**：不用先点开右下角的浮坞才说得上话；空着的时候给三条能直接用的建议，
  点一下只填进输入框，不替你发出去。
- **它做了什么看得见**：执行时间线逐行列出来，成功 / 失败 / 第几轮都在。

（F-15 P0，纯前端。如实记边界：画布在窄于 640px 时先降级成「拉宽」提示，
真正的容器查询修复留下一期。）

### 模型可以自己调工具了（2026-11-12）

以前 AI 通道只会往外吐 `{delta, done, error}` 三种帧，工具调用只能靠「提议 → 你点照做」。
这一笔把通道换成六种结构化事件：正文、工具开始、工具结束、轮次、收尾、出错；
Rust 侧按 OpenAI 的 `tools` 形状发请求，流式回来的 `tool_calls` 分片按 `index` 拼起来再解析。

- **畸形不伪装**：参数的 JSON 没闭合就发错误，不会拿空对象兜底当成「执行成功、没输出」；
  协议错误和工具自己失败分开走。
- **收尾只有一次**：每条流有且只有一条 `done`；出错也是 `error` + `done{reason:error}`，
  前端等 `done` 才收工，不靠「最后一帧」猜。
- **老存档照样能读**：≤0.8.12 的旧帧格式在前端归一化，不用迁移历史数据。

（F-15 P1a。**如实记边界**：工具时间线已能显示，但 MCP 真正连外部服务还没做；
`openai_compat.rs` 这一腿本机只验了纯逻辑，完整编译等 CI 桌面 job 首验。）

### 它找东西更准了：几个词一起找，连资料与技能一起翻（2026-11-12）

「找找哪张卡写到过『周报 体检』」—— 它现在能同时按**几个词**找（**都要出现**才算），
而且不只翻卡：**资料（知识库）和技能**也一起搜。命中的每条会标出来源
（`资料「…」` / `技能「…」` / 卡名），各给关键词前后一小段。

- **都要出现才算**：只命中一个词的（比如只写了「周报」的便签）不会混进来；
- **最多列 5 条**，超了会说明还有几条没列；
- **找不到就明说**：卡片、资料、技能都找过了。

（改天换地第二十一笔。向主流 agent 应用的「跨内容检索」对齐。）

## 0.8.12（2026-11-10）—— 生态位四格补齐；AI 会动手、会记忆、会先看一眼

这一版从 0.8.11 之后累计，主线是「AI 从会聊变成会办」：

- **生态位四格**：资料（本地文档入库 + `@` 引用）、定时（每天一次）、技能（本地提示词模板）、
  MCP（只到「登记 + 读得懂一行消息」，**还不能连**）。
- **AI 动手**：动作只是提议，点「照做」才落地。白名单 8 个动作（摆卡 / 加待办 / 记账 /
  便签追加 / 倒数日 / 打卡 / 记忆 / 只读查看），**没有删除类**；执行结果回喂模型、
  自动续轮，每一步都进撤销栈。
- **AI 记忆**：跨对话，看得见、删得掉；单条 ≤200 字、上限 40 条。
- **工作流**：2–6 步串一条链，上一步的产出带进下一步（前 2000 字），首败即停、一次只跑一个。
- **会议**：说话人分离接上 —— 录音边录边落 PCM，停笔后后台分离、按中点归属回填每句；
  失败不硬撑（事件带 error，转写正文一个字节不动）。

**如实记（边界）**：MCP 只完成配置层与协议判据，起步子进程 / 命令面留给 F4c；
网页版没有 AI 请求通道（请求由桌面壳直发，密钥不出本机）；定时只有「每天一次」、
错过不补跑、结果不自动写进版面；思考档位改变的是回答的组织方式，不是更多算力；
附件只收文本；说话人分离一句跨两段时按「中点所在方」归属；安装包仍是 Authenticode NotSigned。

下面各笔是逐笔细账（写于开发当时）：

### 它看懂了 server 说的话 —— 但还没张嘴（2026-11-09）

上一版能登记 MCP server 了，可**一个字节都没连**。这一版把「读懂 server 回的那一行」做完了：
按行分帧、字段严查、两种失败分开，坏消息不再被兜成"成功、零输出"。

- **按行读**：stdio 是按行分帧的，行尾 `\r` 剥掉、半包留住、单行超上限立刻报错。
- **两种失败不混**：server 说「工具失败了」和「这条消息不合法」是两件事 —— 混了就分不清该重试还是该报协议错。
- **缺字段就报**：必填字段缺失、类型不对都明确报错，不拿缺省值把畸形响应伪装成合法的。
- **还不能用**：没有连、没有命令面、也没有子进程 —— 那是下一版的事。

（改天换地第十七笔。生态位第四格的第二半。）

### 它还能按内容找卡（2026-11-10）

问它「哪张卡写到过『周报』」，它现在能直接找：把版面上内容里含这个词的卡列出来
（每张给关键词前后一小段），回喂一条消息 —— 不用一张张读，一轮最多 5 个动作的
限制也不吃紧了。

- **卡名对得上也算**：比如找「待办」会把待办卡列出来；
- **结果有上限**：最多列 5 张，超了会说明还有几张没列；找卡是为了定位，不整卡倒出来；
- **找不到会说**：「版面上没有写到「X」的卡」—— 不静默返回空。

（改天换地第二十笔。向主流 agent 应用的「检索 / 定位」对齐。）

### 它能一次看一组卡，也能读整张卡（2026-11-10）

问它「看看板上的待办和便签」，它现在能**一次**把几张卡都看回来（不用一张一张来）；
说「读一遍便签全文」，它把整张卡读给你 —— 不再只看到开头 200 字。

- **一次读一组**：一次提问看几张卡，结果一条消息带回，不占一堆动作位；
- **读全卡**：长速记、长清单能看全文（最多 2000 字，超了会说明全卡多少字）；
- **不点名照样能用**：不给这两个参数，读法和以前一模一样。

（改天换地第十九笔。向主流 agent 应用的「并行工具调用 + 完整读取」对齐。）

### 它还能指名道姓：两张一样的卡，它分得清动哪张（2026-11-10）

版面上有两张待办、两张习惯的时候，它现在能**指名**动那一张：你说「给第二张习惯卡打卡」，
它提议的就是「定点「习惯打卡（habit:2）」 · 给习惯卡打上今天的卡」，照做之后今天打在
第二张上，第一张一动不动。

- **不指名就和以前一样**：不说哪张就写第一张，老习惯零改动。
- **指名错了就拒收**：它不会「猜最近那张」—— 猜错比不写更糟。
- **看得也能定点**：「看一眼第二张待办」读的就是那一张的内容。

（改天换地第十八笔。向主流 agent 应用的「同一个工具、指名参数」对齐。）

### 会议转写会标说话人了：谁说的，分得清（2026-11-09）

一场会议结束，不再只给一稿流水账 —— 转写的每一句会带上说话人徽标，详情页把整场按人回填。
全程本地跑：录音边录边落临时 PCM，停笔后后台做说话人分离，算出「谁在什么时候说话」再按中点
归属回填到每一句。

- **失败不硬撑**：模型缺件、短录音、引擎跑挂都如实说 —— 事件带 error 人话串，转写正文一个字节不动。
- **首运会多下约 35 MB**：说话人分离两件模型从此进下载清单（五件合计约 266 MB，实测字节口径）；
  已缓存件零下载。
- **编号按出场顺序**：第一位开口的是「说话人 1」，名字可改。

（第十七笔。D-14b/c/d：说话人分离本地接线收口。）

### 它还能先看一眼，再动手（read 类动作）（2026-11-09）

它想先看清你的板面再做决定，现在可以了：你点「照做」之后，它会先把那张卡的内容
（或版面清单）读回来，再接着提议 / 收尾 —— 看到的每一条都列在结果里。

- **只读不写**：读这一类的动作不会改任何东西（版面与盘上都不会动）；
- 读到什么直接写进回喂文本：「看一眼「待办」卡：未完成——交周报」。

（改天换地第十六笔。动作白名单从 7 个扩到 8 个（read 类一种、两种问法）。）

### 它会记住你：跨对话的记忆，看得见、删得掉（2026-11-09）

跟它说「记住：我偏好四象限」，它会把这件事**先给你看**（「记住：…」加一个「照做 / 算了」），
你点头之后它才记 —— 从下一次对话起，这件事会常驻在它的背景里。

- **不是暗箱**：设置 → 实验室里有「记忆」清单，一条条列出来；删除走两步（与会议记录同款）。
- **写得克制**：单条 ≤200 字（超长明说拒收）、最多 40 条、同一句话不会记两遍。
- **是背景不是圣旨**：它用这些来对齐你的偏好，但你此刻的要求永远优先。

（改天换地第十五笔。向主流 agent 应用的「记忆」对齐。）

### AI 办完事会汇报了：照做之后它自己接着往下办（2026-11-09）

以前点「照做」是一次性的：办完就停，它不知道办没办成，想让它继续你还得再打一句
「好了，继续」。现在不是了 —— 动作执行完，**结果会回给模型**：它看到「摆一张卡：成功」，
就接着把剩的事办完（或跟你收尾一句）。中间不用你再点任何东西。

- 它**接着办的事还是先给你看**：第二轮要是又提议，照样出「照做 / 算了」，你点头才动。
- 每一轮续跑都对应你上一次的点头 —— 不是无限自动跑。
- 「工具结果」在对话里是一条灰色小注（那不是你说的话），刷新之后也一样。

（改天换地第十四笔。向主流 agent 应用的「工具结果回喂」对齐。）

### AI 动手多了三件：写便签 / 设倒数日 / 打卡（2026-11-09）

接着上一笔，它会做的三件事更多了：

- **往便签里加一段**（只追加、不覆盖 —— 便签是你的原文，它没有整段替换的权力）；
- **设一张倒数日**（名字 + 日期都得给全，猜"改哪个日子"只会猜错）；
- **给习惯卡打上今天的卡**（今天已经打过就不重复加）。

规矩和上一笔完全一样：动作先列出来、点「照做」才生效、Ctrl+Z 撤得掉、看不懂的它会说。
通道一个字没改 —— 「加动作 = 加一个 case + 一组测试」不是口号，这一笔就是按这句做的。

（改天换地第十三笔。动作白名单从三个扩到六个。）

### 对话坞里 AI 开始动手：动作先给你看，点「照做」才落地（2026-11-09）

模型现在能**动手**了：它要摆卡、加待办、记一笔账的时候，不会自己写 —— 而是先把想做的事列出来
（「摆一张「待办」卡」「加一条待办：买牛奶」「记一笔：¥12.50 · 餐饮」），点「照做」才执行，
点「算了」就作罢。

- **AI 永不直接写**：动作只是提议，确认权在你手里（与定时任务「到点自动跑 = 未经确认花钱」同一条纪律）。
- **全部可撤销**：执行走的都是既有写入口，Ctrl+Z 撤得掉。
- **一版只开三个动作**：摆卡 / 加待办 / 记一笔；**没有删除类**。
- **看不懂的会说出来**：它想做还不会的事（比如清空版面），坞里如实写一句 —— 不静默丢。

一次最多 5 个动作，每个都要你点头；提议本身不落盘（历史里只留人话正文）。

（改天换地第十二笔。README 第一支柱「对话即指令」缺的那一半。）


### 实验室里多了「MCP 服务」：先能登记，还不能连（2026-11-09）

MCP（Model Context Protocol）是让 AI 调用本机工具的标准协议。设置 →「实验室」里多了一块
**MCP 服务**：可以登记一个本机 server 的命令与参数、改、删、启停，配置存在本机。

三条边界提前说清：

1. **这一版只存配置，还不能连**。真正 spawn 子进程、把工具喂给模型的那半在下一笔；
   界面上写明了这一点 —— 一个填得进去却连不上的表单，比没有这个表单更糟。
2. **不自带、不代装**。Modulo 不带任何 server，也不替你装 Node / Python；命令与参数
   **原样交给系统执行、不经过 shell**（所以不支持 `|`、`&&`、变量展开，也不假装支持）。
3. **不进备份、不进多端同步**。命令和参数绑定的是这台机器装了什么，搬到另一台多半跑不起来。

上限（都是为了不让"接工具"变成"给模型灌一堆用不上的工具描述"）：最多 8 个服务；
名字 ≤40 字、命令 ≤260 字、参数 ≤12 个且单个 ≤260 字；命令与参数不许含换行 —— 换行会让
一条命令变成两条；也不许含**双引号**（这一层不支持转义，"带引号的参数"是用引号把参数包起来，
不是参数本身带引号）与**全角空格**（中文输入法下常见，混进去就是一个畸形参数，会提示换半角）。
盘上的数据坏了不会整份作废：坏条目逐条丢掉，好条目照常读回来。
### 左栏多了「工作流」：把几步串成一条链（2026-11-09）

工作流第一版：点「工作流」里的「＋」，给流程起个名字、写 2–6 步要做的事、选一个模型服务。
点「跑」就顺次执行 —— 每一步跑一次模型，**上一步的产出自动带进下一步**（只带开头 2000 字）；
逐步的产出在左栏点开流程就能看，每一步自己的全文照旧在那次对话的会话历史里。

四条边界提前说清：

- **首败即停**：某一步没跑通，后面几步不再跑 —— 后面几步的前提是上一步的产出，没有产出
  还往下走等于让模型猜；错误里会写清是第几步没跑通。
- **2–6 步**：一步是"聊天"，两步以上才是"流程"；上限 6 是因为一步就是一次模型调用。
- **一次只跑一个**：并发跑 = 双倍花钱，跑着的时候再点会被挡下。
- **超时会喊停**：单步 3 分钟没完就放弃等待并停掉那次对话，不让后台白烧钱。

链条是直线的 —— 没有分支 / 条件 / 循环，也没有失败重试；「到点跑一条链」留待后续。

（改天换地第十一笔。工作流 —— 生态位枚举（skills / MCP / cronjob / 知识库）之外的加法。）

### 左栏多了「技能」：把常用提示词存下来，`@` 选中进对话（2026-11-08）

左栏会话下面多了一节**技能**：写个名字、贴一段你反复要说的那句话（比如「按周报格式，
三句话，不要列表」），存下来，聊天里用 `@` 选中它 —— 这段提示词会**整段**折进对话的
上下文块，和引用卡片 / 资料走的是**同一条路**，不会多出一个上下文块。单条入库的技能整段
进块；同时引用多条时，合计仍由既有的 **2000 字预算**统一封顶（与卡片 / 资料同一条规则）。

- 技能就是**一段纯文本提示词模板**：本地存、重启还在、移除两步点击。点开一条看到的就是
  将要喂给模型的那一段全文，不是摘录、不是另一种样子。
- **太长就整条拒收，不偷偷截断**（名字 ≤40 字、正文 ≤1200 字）。技能是要模型照做的指令，
  悄悄截掉「请用 JSON 输出」「不要列表」这类尾部约束，比不带它更糟；含二进制内容的也拒收。
  正文按**码点**和**引用块预算那一把尺子**（UTF-16）各量一次、取更严的那道 —— 表情符号
  密集的模板会被更早拦下，不会出现「存进去了、引用时却被截半」。
- 权限行第三档写清「技能各 ≤1200 字」；只有卡片时仍逐字保持旧文案。

**这一版明确不做**（防范围蔓延）：① 不执行任意代码 / 不装包 / 不联网下载技能（技能不是插件、
不是 MCP 工具）；② 不自动触发，不与「定时」合并（到点自己跑是定时任务的事）；③ 不做技能市场 /
分享 / 多端同步；④ 不进完整备份（与资料、定时任务同一取舍，换机器要重新存）；⑤ 不做参数化
变量 / 占位符，v1 只有纯文本模板。

（改天换地第十笔。生态位第三格。）

### 左栏多了「定时」：到点让 AI 替你跑一句（2026-11-08）

定时任务第一版：点「定时」里的「＋」，写一句提示词、选一个时间（每天 HH:MM），应用开着的时候
到点自动执行，结果进**运行记录**（点任务行展开看），全文落在那次对话自己的会话历史里
（会话列表可见）。

三条边界提前说清：

- **错过不补跑**：应用当时没开着，就记一条「错过了（几点，应用没在跑）」——不静默追赶，
  追赶等于替你做"这笔钱该花"的决定。
- **结果不自动写进版面**：改你的卡片是另一层决定，不在这笔里。
- **超时会喊停**：单次跑 3 分钟没完就放弃等待并停掉那次对话，不让后台白烧钱。

没有 cron 表达式 —— 先把"每天一次"做对，语法那座山等真有需求再搬。

（改天换地第九笔。生态位第二格。）


### 左栏多了「资料」：把你自己的文档带进对话（2026-11-07）

左栏会话下面多了一节**资料**：点「＋」导入 Markdown / txt 等文本（最多 12 份，单份 2 万字，
超了会明说"已截断"），在聊天里用 `@` 引用 —— 与引用版面卡片是同一条路。

- 点一份资料能**看它一眼**：显示的就是喂给模型的那一段（每份摘录 1200 字，整块仍受
  2000 字预算约束），不是全文的另一种样子。
- 资料**存在本机**（重启还在），不是"发完就没"的临时附件；移除是两步点击。
- 权限行会写清两档上限：卡片每张 ≤400 字、资料每份 ≤1200 字。

**如实记**：资料**不进完整备份、也不进多端同步**（与 AI 会话历史同一条取舍），换机器要重新导入；
没有全文检索，`@` 是按名字选整份；资料永远只在本机，没有任何自动上传路径。

（改天换地第八笔。生态位第一格。）


## 0.8.11（2026-11-07）—— AI 从「一个输入框」长成工作台：左栏会话 / 全屏聊天 / 控件行 / 思考档位与文件

这一版从 0.8.10 之后累计的用户可见变化，按面分一下：

- **改天换地计划（本版重心）**：产品叙事转向「AI 原生的桌面工作台」（PRODUCT.md v0.3 + README 门面）；
  默认皮重做为**中性纸面**（实色卡 / 发丝线 / 单一深林绿强调 / 去掉环境光）；首启收成**一屏三动作**
  「这一屏，交给 AI 布置。」；左栏有了**会话列表与用户区**；**「聊天」升成与画布平级的视图**
  （全屏对话，窄窗自动收起左栏、12 列画布优先）；AI 输入框上方有了**控件行**（模型名 / 上下文用量 /
  权限说明）；控件行再接上**思考档位**（默认 / 快 / 细 / 深）与**添加文件**。
- **同种卡多开收尾**：四象限、速记也各自一份；`@卡片` 摘录的**习惯**按实例取 —— 阶段 2 八个字段全铺完；
  **速记补上界面写入入口「记一笔」**。
- **修正**：编辑态里多开同一张卡时，几张卡显示同一份内容（已修）。
- **对用户不可见**：探针端口预检与干净退出、模型校验和「官方 / 自证」两档出处台账（D-14a）、
  版本号九处同源、`coord-gate` 判据 1 对「时间读不出来」的行不再静默跳过。
- **如实记（本版是「半个转向」）**：生态位那一层（skills / MCP / 定时任务 / 知识库）**还没做**；
  web 版点「聊天」是**诚实占位**（AI 请求由桌面壳直发、密钥不出本机，网页没有这条通道）；
  思考档位改变的是回答的组织方式，**不是**更多算力；添加文件只收**文本**（图片 / PDF 要另一套协议）；
  安装包仍 **Authenticode NotSigned**（SignPath 免费申请未提交）。
- **没有迁移**：存储是叠加层（`byInstance` 可选字段），旧档读出来逐字不变；ink / candy 两套 legacy 皮
  按旧值钉住、逐字不变。

下面七笔是改天换地计划的逐笔细账（写于开发当时）：

### 输入区多了「思考档位」和「添加文件」（2026-11-07）

AI 对话框的控件行又多了两件：

- **思考**：默认 / 快 / 细 / 深四档。默认档不加任何指令（行为与上一版逐字一致）；
  选别的档位会随请求带一句"怎么答"的说明。说清楚一点：它改变的是回答的组织方式，
  **不是**给模型更多算力 —— 所以界面上不写"深度思考"。
- **＋ 文件**：把 `.md` / `.txt` / `.json` / `.csv` 这类**文本**文件带进这次对话。
  最多 3 个、单个 8000 字、合计 16000 字；超了会明说「只带入了前 8000 字」或
  「这个文件没有带入」，不静默丢。文件内容**只随请求发出去、不写进历史** ——
  换一条对话就要重新挂；点一下文件标签即可移除。

两件都在模型服务那一侧折成文字（一句指令 / 一个文件块），不往协议里加私有字段 ——
这条线要连的服务太多，加字段的代价是"某些服务直接 400"。

（改天换地第七笔。图片 / PDF 还带不了：那需要多模态协议与另一套存储，
不在这笔里假装支持。）


### AI 输入区有了控件行：模型、上下文用量、权限（2026-11-06）

AI 对话框的输入框上方多了一行小控件：**当前用的模型**、**引用卡片占了上下文多少**
（形如「上下文 312/2000」，超预算会提前变红）、**这次 AI 能读哪些卡**
（「本次可读 2 张卡的内容」——引用哪张就是哪张，移除引用即收回权限）。

数字不是装饰：引用内容的真实长度和实际发给模型的完全一致（测试逐字符钉住），
不会出现"显示没用超、其实早被截断"的谎报按钮。

（改天换地第六笔。「思考等级」和「添加文件」两个按钮要动模型服务端，
下一笔接。）


### AI 升任脊柱：左侧多了一个「聊天」（2026-11-06）

左侧栏从此有三个 tab：**聊天 / 工作台 / 布局编辑**。点「聊天」，对话从底部小条展开成
**撑满中央的全屏对话**——AI 不再是画布的附属，和画布平级。对话、切走、切回来都记住
各自的状态。

网页版点「聊天」会看到一句实话：AI 的请求由桌面壳直发模型服务（密钥不出本机），
网页版没有这条通道——不给你一个发不出消息的假输入框。画布功能不受影响。

（改天换地计划第五笔。窄窗口（<1480px）时左栏会自动收起，12 列画布宽度优先——这条
正是被这次新写的测试当场守住的。）


### 左栏：AI 会话一级化（2026-11-06）

应用左侧多了一根会话栏：**AI 对话的历次会话现在是一级入口**——点一条就回到那条对话
（气泡原样恢复），「新对话」一键开新的，删除走两步确认。原本藏在对话坞"历史"面板里的
同一份清单搬到这里，坞与栏永远同步（就是同一份状态，不是两处各自拉）。

顶部是「工作台 / 布局编辑」的切换；底部如实写着：本地模式，数据在这台机器上。
**窗口不够宽（<1480px）时栏会自动收起**——12 列版面的宽度优先；宽屏显示器上常驻。


### 产品叙事转向：从「本地信息面板」到「AI 原生的桌面工作台」（2026-11-05）

对外的说法换了（代码一行没动）：Modulo 不再自我描述为"一块本地信息面板"，
而是**一个会替你干活的桌面工作台**——对 AI 说一句话，它把事办了；产出不是
一闪而过的聊天记录，是一屏随时在跑的东西。**别人的 AI 给你一段答案，
Modulo 给你一个替你跑着的工作台。**

README 与产品定义同步换血；首屏文案规格已定稿（「这一屏，交给 AI 布置。」），
下一笔（默认皮肤重做）开始落地到界面。
### 默认皮肤重做：中性纸面——干净、专业、像一件工具（2026-11-05）

打开应用的第一印象换了：**纯白卡片 + 发丝线 + 暖白纸底 + 一个深林绿强调色**——
不再有米色渐变底、半透明玻璃卡面和四向铺开的环境光。朝着主流专业工具的气质走
（Claude desktop / codex 那一脉）：干净、可预期、不闹。

圆角更收敛（原来偏大），投影更小更贴着卡面。亮色 / 暗色两套都重做了；
暗色是暖黑而不是冷黑。「墨纸」「亮彩」两套旧皮肤**原样保留**，在外观里随时可换。

（改天换地计划的第二笔：第一笔是对外的说法换成「会替你干活的桌面工作台」；
接下来是首启流程与左侧 AI 脊柱。）

### 首启换成一屏：这一屏，交给 AI 布置（2026-11-05）

第一次打开应用，不再走「三步向导 + 先挑一张版面（8 张模板）」——
在你还没获得任何价值之前，那是一次没法判断的选择。现在只有一屏：

> **这一屏，交给 AI 布置。**
> 说一句话，它建卡、记账、总结、盯梢——产出留在你布置得明的桌面上。

三个动作：**让 AI 开始**（打开 AI 对话，版面不动）/ **我从空白开始**（一键空白，
可 Ctrl+Z 退回）/ **先看模板**（想按模板起步的人走这里）。Esc 或点空白处直接跳过。

**如实记（web 版）**：AI 对话的引擎在桌面端；网页演示版点「让 AI 开始」目前只会
关掉这一屏。web 版的 AI 脊柱是下一笔的事。

（改天换地计划第三笔：说了新说法、换了默认皮，现在是新的第一印象。）


### 默认皮肤重做：中性纸面——干净、专业、像一件工具（2026-11-05）

打开应用的第一印象换了：**纯白卡片 + 发丝线 + 暖白纸底 + 一个深林绿强调色**——
不再有米色渐变底、半透明玻璃卡面和四向铺开的环境光。朝着主流专业工具的气质走
（Claude desktop / codex 那一脉）：干净、可预期、不闹。

圆角更收敛（原来偏大），投影更小更贴着卡面。亮色 / 暗色两套都重做了；
暗色是暖黑而不是冷黑。「墨纸」「亮彩」两套旧皮肤**原样保留**，在外观里随时可换。

（改天换地计划的第二笔：第一笔是对外的说法换成「会替你干活的桌面工作台」；
接下来是首启流程与左侧 AI 脊柱。）


### 速记卡能直接记了：两张速记卡各写各的（2026-11-05）

上一笔让「第二张速记卡只读自己那份」，但速记一直没有界面写入入口（记一笔的能力从初版起
只在接口层存在）。这一笔补上：**速记卡顶部多了「标题 + 正文」两个输入，回车落一笔**。
在第二张速记卡里写的内容进它自己那份，不再串到第一张；刷新、备份都跟着走。

顺带两条边界：误触回车（标题正文都空）不会留下空条目；「最近改动」卡是看整块板的
只读视图，不加输入（它的位置由其它卡的速记决定）。


### 版本号从「七处同源」收成九处：锁文件里那两格从来没人读过（2026-11-05）

**用户可见变化：没有。** 这一笔修的是仓库自己记账的一致性。

`package-lock.json` 里属于我们自己的版本号有**三格**：顶层 `version`、`packages[""]`（真正描述根包的那一格）、
`packages["packages/engine"]`（workspace 里 `@levango7/engine` 在锁文件中的那一格，与
`packages/engine/package.json` 是**两个独立副本**）。「版本同源」那道门只读了第一格 ——
取值走正则的第一个匹配，于是另两格**从来没被读过**。实测 master：顶层 `0.8.10`、根包条目 `0.8.4`。
逐个 tag 数下来，21 个 tag 里根包条目 **9 个**与顶层不同值、engine 那格 **5 个**不同值
（另 4 个 tag 里 engine 那格还不存在 —— 引擎包是 `v0.4.0` 那一版才抽出来的，不计入漂移），分两段：
`v0.5.0`→`v0.7.0`（一律停在 0.4.0）、`v0.8.5`→`v0.8.10`（根包条目停在 0.8.4）；
中间 `v0.7.1`→`v0.8.4` 那七版三格是对齐的 —— 不是谁修的，是那几版真跑过 `npm install`，顺带重写了整份 lock。
engine 那格从 `v0.8.6` 起是**手工跟着切版清单改的**，而根包条目从头到尾不在任何清单上。

- **九处按结构点名读**：JSON 走 `j.version`、`j.packages[""].version`、`j.packages["packages/engine"].version`，
  Cargo.lock 点名 `name = "modulo"` 那一格；每处带 label，读不到的三种原因分开报
  （`文件不存在` / `这一格读不到值` / `不是合法 JSON`）。
- **「读不到」从此是一条红**：老判据先把读不到的那处 `filter` 掉再比大小 ⇒ 某处改名 / 正则漂了 / JSON 坏了，
  那一格就静默消失，剩下的照样同号判绿。名录少一处＝那一处从此没人守，而门看起来一直在跑。
- **判据搬进 `scripts/docs-check-claims.mjs`**（`docs-check.mjs` 只留消费点）：搬过去才测得到 ——
  `tsconfig` 没开 `allowJs`，`.mjs` 进不了类型检查。规格 14 → **32 条**：绿侧样本 2（含一条**名录结构断言** ——
  谁把 lock 的某一格从名录里删了当场红，而不是静默缩成八处）、坏形状 11
  （含一条**第三方 decoy** —— lock 里刻意塞一条 `9.9.9`，任何"扫第一个 version"的写法都会被勾走；
  也含「engine 格与 `packages/engine/package.json` 只改一个」这条，钉"两个独立副本"这件事本身）、
  读法放宽 1、射程自证 / 真仓活断言 / 接线断言 / 目录不存在 ⇒ 2，共 4 条。
- **现值同步**：根包条目 `0.8.4` → `0.8.10`，用 `npm install --package-lock-only`（实测 diff 恰 1 行，
  没有 registry 面的连带改动；engine 那格本来就是 `0.8.10`，未动）。**如实定损**：这两格都没有运行时消费者 ——
  安装包版本取 `tauri.conf.json` / `package.json`，应用内 `APP_VERSION` 取 `useBackup.ts`，npm 发布取
  `package.json`，这六版 CI 的 `npm ci` 也一直绿。漂的是"仓内记录的版本号"，不是产物。
- **变异 10 刀全部红在预期判据上**（还原后 32 条全绿、文件与原字节逐字一致）；新加的两刀是
  「engine 那格去读根包条目」与「engine 那格读不到时退回根包条目」—— 规矩写成一句：
  **每加一处名录，就要有一刀证明它不是摆设。** 端到端也验了：往真仓注入 `0.0.1`，
  `docs:check` 只红一条 `✗ 版本号不一致：0.8.10 vs 0.0.1`。

细节、谱系与两处失效形状见 `docs/ARCHITECTURE.md` §12.56。
### F-01 阶段 2 收口：第二张速记卡只读自己那份；顺手修掉编辑态多开卡显示同一份内容（2026-11-05）

同种卡多开的最后一个字段 —— **速记**按实例分：第二张速记卡现在只显示自己那份速记，不再跟着第一张。
八种记录类卡（便签 / 待办 / 倒数日 / 正计时 / 记账 / 习惯 / 四象限 / 速记）至此全部按实例各记各的。
「最近改动」卡、命令面板搜索、备份摘要里的「N 条速记」都改成**整块板合计**（第二张的内容不再
「看得见、算不进」）。旧档、模板、单实例用户**无任何变化**（数据形状逐字不变，不需要迁移）。

**如实记**：速记到今天仍没有界面上的写入入口（「记一笔」的 API 一直存在，但界面从没接过）——
本笔只把数据层铺成正确形状；**要不要给速记加写入入口，留作产品裁决**。

**顺手修掉的相邻缺陷（不是新功能）**：布局**编辑态**里，同一种卡摆两张以上时，第二张起的卡
一律按第一张的内容显示（界面上看着就是"编辑态里两张速记是同一份"）—— 根因是编辑态那条渲染
路径漏传了实例 id。工作台态没有这个问题，此前七笔多实例改造也都只在工作台验过。
现在编辑态与工作台一致：两张卡各读各的。（对无可多开的单张卡用户，此修复不可见。）

### `@卡片` 摘录补上最后一个没按实例取的字段：习惯（2026-11-03）

对话坞 `@` 第二张习惯卡时，喂给模型的摘录仍是**第一张**的名字和打卡天数（§12.49 把习惯按实例分时，
摘录这一处没跟着改；三个哥哥已在 0.8.10 改过）。现与三个哥哥同口径：`@` 的是具体某一张卡，
第二张报它自己的「冥想：已打卡 3 天」，没设过的是空串、不回落第一张。**可见后果**：问「这个习惯打了几天」
不再拿第一张的数据回答。图表 / 热力图 / 月度统计那种「看整块板」的视图仍是合计口径，不受影响。

**夹具勘误（对用户不可见）**：两条旧单测断言一直用没配对 id 的 `choice({ module: 'habit' })`
（默认 id 是 `'todo'`，恰好等于「第二实例」），它们绿是因为旧实现读顶层；本笔同批纠正。

### 桌面探针的默认调试口从 `:9223` 挪到 `:10333`（2026-11-02）

切 0.8.10 那轮，探针在同一颗装好的二进制上连红两轮 **0/2**，报的都是「CDP 端口等了 30 秒没等到
`tauri.localhost` 的页面」—— 真因不在应用：本机 `netsh int ipv4 show excludedportrange protocol=tcp` 把
**9276–9375 整段留给系统**，而我沿用的 `PROBE_PORT=9333` 正好落在里面。WebView2 绑不上调试口时**不报错、
只是不启用远调**，`EBWebView` 目录里连 `DevToolsActivePort` 都没有，于是「端口被系统占了」被读成了「应用起不来」。
换到段外的 `:10333` 后同一颗 exe 直接 **56/56**（改完默认号又复跑一遍，仍 56/56）。默认号就此改掉（`PROBE_PORT`
仍可覆盖），`coord-gate` 那句「换个号 → 探针走 PROBE_PORT=9333」也一并改掉 —— 它现在会把人引进保留段。
旧默认 `:9223` 本轮**没有复测**（它不在保留段里，但 2026-10-15 被本机另一个应用占过、探针连过去读到过别人的页面），
两个号都有过记录，干脆挪到一个实测干净、又不在保留段里的号。

**当时没做（同日已补）**：探针仍不会自己判断「目标端口能不能绑」—— 它把「绑不上」和「WebView2 没起来」报成同一句话，
下一次换个号还会再踩。要修的是那条报错本身；这一条在下一节落地。

### 桌面探针：启动前先试绑调试口，把「端口绑不上」与「WebView2 没起来」拆开（2026-11-02）

上一节只是把默认号挪走；这一笔修的是**那条会把人指偏的报错本身**。

- **四类答案分开报**：`FREE` 继续跑；`IN_USE`（`EADDRINUSE`，有进程听着）与 `BLOCKED`（`EACCES`，落在 Windows 系统保留段）
  **在 spawn 之前就失败**、各给各的处置；`UNKNOWN`（检查自己坏了）**不拦**，只如实说「没查出来」。
- **保留段会轮换**：同一天两次实测，`9276–9375` → `3999–4098 / 5762–5861 / 11317–11416`。所以判据是**每次现绑**、不是记端口号；
  默认的 10333 也只是「一个更好的猜测」。
- **30 秒超时那条也带了前提**：`spawn 前试绑是 FREE ⇒ 不是端口被占`，并列出 WebView2 侧的三种成因（环境变量被覆盖 /
  复用已存在的 EBWebView 浏览器进程 / 应用起不来）。
- **可测**：`--preflight-only` 只跑这一段（stdout 一行机读 JSON、处置走 stderr），`PROBE_PRECHECK_FORCE` 作注入缝；
  `tests/scripts/desktop-probe-preflight.test.ts` 6 条，变异三处各红在目标断言。细节见 `docs/ARCHITECTURE.md` §12.53。

### 桌面探针：应用起不来时干净退出，不再崩一屏堆栈（2026-11-03）

同一族的下一处（先前就有，做完上面那笔顺手实测到）：`MODULO_EXE` 指到不存在的路径时，探针只打一句
`STALE-NOTE` 就继续 `spawn`，而那个 `spawn` 的 `'error'` 事件没人接 ⇒ Node 抛未处理异常，**整屏堆栈 + 退出码 1**
—— 可 1 在这套门禁里的意思是「有检查红」，于是「压根没跑」和「跑了但红了」在退出码上分不开。

- **缺二进制直接退**：`STALE-NOTE` 之后不再往下走，退出码 2。
- **两种 spawn 失败形状都接住**（本机 node v26.8.2 实测）：路径不存在 / 是目录 ⇒ `'error'` 事件 `ENOENT`；
  路径存在但不可执行 ⇒ **同步抛** `EFTYPE`。只接其一会漏 —— 先版只接了事件，拿 `package.json` 当 exe 照样崩。
- **不白等**：进程没创建就不进那 30 秒的等窗口循环；`SPAWN-FAIL` 一句里带路径、错误码、「与 WebView2 / 远调参数无关」和两条处置。
- **退出码档位定齐**：0 全过 / 1 跑了但有检查红 / **2 前置条件不成立（压根没跑）**。
- `tests/scripts/desktop-probe-spawn-failure.test.ts` 3 条真跑三种形状（不起应用、不碰用户数据），共同判据是
  「退出 2 + 没有堆栈 + 一条检查没跑 + 耗时 < 20 秒」；变异四处各红在目标断言。细节见 `docs/ARCHITECTURE.md` §12.54。

### 模型校验和分「官方 / 自证」两档，并加一道「上游换包了没有」的门（D-14a，2026-11-04）

转写那三个模型一直按「官方 `checksum.txt` → sha256 → 不符拒装」下载，可这句话只由代码注释
维系；而 diarization 要用的 pyannote 分包**上游压根没有校验文件**（2026-11-04 复测仍 404）。
把没有权威源的值和有的混在同一个措辞里，等于假装一个不存在的信任根。现在：

- **出处进了代码**：每个模型带一级 `Trust`（`官方 checksum.txt` / `自证基线`），
  校验失败时报错会多打一行「基线出处：…」—— 官方基线不符先看传输与网关，自证基线不符
  先看上游是不是重新打过包（排查方向相反，少这一行就把人往反方向指）。
- **自证基线有下限**：≥2 次独立传输实测同值，逐次记时间 / 机器 / 工具 / 字节数，
  digest 至少两种工具复算，并写明**推翻条件**。例外包数是棘轮，加第二个要重新拍板
  （今天的答案是 1 包：pyannote 分割归档 6 958 444 B，两次实测同值 `24615ee8…`）。
- **上游台账落盘**：仓库根新增 `model-checksums.json`，逐条记每个制品的 digest 从哪来、
  哪天核过；Rust 常量与它双向对账（改一边忘一边当场红）。
- **漂移门**：`node scripts/model-checksum-check.mjs --fetch` 比每个 release 的
  `checksum.txt`，把「上游换包 / 把校验文件撤了 / 给自证那个补出了官方行」都报成红并给处置；
  CI 里跑的是**离线**那半（不把自己的绿灯挂在别人的网络上），八种漂移形状由 fixture 在单测里复现。
  退出码档位与桌面探针一致：0 全过 / 1 有红 / 2 压根没跑（台账读不到就是没跑，不冒充通过）。
- **体积一分没涨**：diarization 需要的两件（分割 + 中英嵌入）已登记 digest 与分级，
  但**没进下载清单** —— 引擎还没接线（D-14b），首次运行仍是约 217 MB。

细节与实测见 `docs/ARCHITECTURE.md` §12.57 与 §10.43 的 D-14 条目。

### 同一种卡开两张：四象限也各管各的了（F-01 阶段 2 · 合并序第七个字段）

同一个模块可以放第二张卡（比如「工作」和「家里」各一张四象限）。此前便签、待办、倒数日 / 正计时、
记账、习惯都各自独立了，四象限还是两张共用一份 —— 在第二张里加一条，第一张跟着多一条
（这一笔 2026-10-30 就写好了，2026-11-03 才合进来，是这一组字段里最后一个搬完的）。
现在四象限也分开了：加 / 勾选 / 挪象限 / 删除都只动自己那一张，刷新之后各自还在。

顺带补上两处会静默出错的地方：

- **备份包**：四象限的内容此前**不在备份包里**（包是按字段手写拷贝的，加字段时容易漏），
  换台机器恢复回来第二张四象限就是空的，而界面照样显示「备份成功」。现在和其余字段一起进包。
- **AI 引用**：从对话坞 `@` 引用第二张四象限卡时，此前喂给模型的是**第一张**的条目
  —— 界面上看着「引用成功了」，内容其实不对。现在按实例取。

**速记（笔记）这一版没动**：它今天只能读、没有地方能往里加一条，拆开也用不上；等它有了写入口再拆。

## 0.8.10（2026-11-02）—— 同种卡多开铺完最后一个字段；`@卡片` 摘录与所有聚合视图不再只认第一张

这一版从 0.8.9 之后累计的用户可见变化，按面分一下：

- **增强（同种卡多开）**：**记账条目**与**习惯打卡**也各自一份 —— 阶段 2 至此六个字段全铺完
  （便签 / 待办 / 倒数日 / 正计时 / 记账 / 习惯）。第一张与旧档、模板的形状逐字不变；记账的**币种符号仍是共用偏好**，
  不分实例（两张账本共用一种货币）。
- **修正（AI）**：对话坞 `@卡片` 与坞内「摘要」带进模型的摘录，第二张卡报的是**它自己的**内容
  （倒数日 / 正计时 / 记账条目），不再拿第一张的数据回答。
- **修正（聚合视图）**：图表卡、打卡热力图、今日聚焦、月度统计、备份确认摘要与恢复/导出文案，
  统一改成**按实例求和**（打卡日取并集、「有没有」取任一有）—— 以前只算第一张，第二张的内容"界面上看得见、这些数里算不进"。
  可见后果：这些视图里的数字会**变大**，因为把第二张也算进来了（账是对的，以前少算）。
- **对用户不可见**：倒数日与习惯的**提醒**都改取全部实例（第二张到期/欠打卡不再静默）；`byInstance` 在备份包里
  逐字段深拷贝；判定层新增六个聚合取数（`allTodos` / `allLedgerEntries` / `allHabitDays` / `habitLabel` /
  `anyCountdownSet` / `anySticky`），分支覆盖仍锁 100。
- **没有迁移**：存储形状是叠加层（`CardData.byInstance[实例 id]`，字段可选），旧档读出来逐字不变。
  代价照旧如实记：升级前就摆着两张同种卡的用户，第二张会从"跟着第一张显示"变成空白 —— 内容一直在第一张上。

细节见下面各节与 `docs/ARCHITECTURE.md` §12.47–§12.50。

### 聚合视图按实例求和：图表、热力图、今日聚焦、月度统计、备份文案（F-01 阶段 2 收尾，2026-11-01）

摆两张同种卡之后，**把这块板当整体看的那些视图**以前只看第一张：记账图表只画第一张的柱子、
打卡热力图只点第一张的日子、备份确认框说「有 1 条待办」而界面上还有第二张。这一笔把七个读点
改成**按实例求和**（数量 / 金额求和、打卡日取并集、「有没有」取任一有），单卡自己的视图一行未改。
数据形状与备份格式**都没有变**，升级不需要迁移；只有一个可见变化：这些视图里的数字会**变大**
（把第二张也算进来了）—— 账是对的，以前少算了。

### 两张习惯卡各打各的（F-01 阶段 2 收官，2026-11-01）

便签 / 待办 / 倒数日 / 正计时 / 记账之后，同模块多实例的内容拆分轮到**习惯打卡** —— 记录类字段的
最后一格：第二张习惯卡记自己的名字与打卡日子，互不串台；第一张与旧档、模板仍用顶层那一份，
存储形状**逐字不变**。习惯与前五个不同在**整份都是内容**（名字是用户起的、日子是用户点的），
没有像币种符号那样"留顶层共用"的一半。

- **连续天数也各是各的**：两张共享同一份打卡记录时连续天数必然相同 —— 第二张只打今天、第一张
  打了今天 + 昨天，刷新后仍是「连续 1 天 / 连续 2 天」才是真分开。
- **「今天还没打卡」的提醒也改取全部实例**：第二张欠的打卡不再被静默吞掉；顶层那一条的提醒 key
  与「今天已提醒过」的既有记录逐字兼容，升级当天不会重弹一遍。
- **代价（如实记）**：与前五个字段同一条口径 —— 升级前已经摆着两张习惯卡的用户，第二张会从
  "跟着第一张显示"变成**空白**。内容没丢（一直在第一张上），第二张重记一次即可。
- **仍只认第一张的（如实记）**：图表卡（习惯那一格）、热力图卡、对话坞 `@卡片` 给模型的习惯
  摘要 —— 三处聚合视图仍只读顶层那一份，第二张的打卡记录不进它们的眼；要不要按实例聚合是
  产品问题，留给下一笔。**（这一条已由本节最上面那笔「聚合视图按实例求和」补上 —— 留原文记下写它当时的口径。）**

细节与取舍见 `docs/ARCHITECTURE.md` §12.49。
### `@卡片` 摘录按实例取：第二张卡报的是自己的内容（F-12 尾巴，2026-10-31）

0.8.9 那一节登记过「对话坞 `@卡片` 给模型的摘要文段仍只认第一张」，这一笔把它接上：摆两张倒数日（或两张正计时、两张记账），
`@` 第二张问「这个日子是什么时候 / 这个月花了什么」，模型拿到的是**第二张自己的**名字、日子与条目；坞里的「摘要」按钮走同一个判定层，因此一起修好。
这条缝的麻烦不在报错，而在**它答得出来** —— 界面正常、回复通顺，只有把两张卡摆在一起对一次才看得见拿错了哪张。
第二张还没写过内容时给的是空（不拿第一张的顶上），口径与便签 / 待办 / 卡片本身逐条相同。记账只分**条目**，币种符号仍是两条账本共用的一个偏好。

- **仍只认第一张的（如实记）**：图表卡、备份恢复摘要的「N 笔账」、导出确认里「设过倒数日」那个字样 —— 这些都是"汇总给人看"的视图，
  纯文案不影响数据（第二张的内容已进备份且是快照）；要不要按实例聚合是产品问题，留给那一笔。**（这一条已由本节最上面那笔「聚合视图按实例求和」补上 —— 留原文记下写它当时的口径。）**
- 细节与取舍见 `docs/ARCHITECTURE.md` §12.47。
### 两张记账卡各记各的账（F-01 阶段 2，2026-10-31）

便签 / 待办 / 倒数日 / 正计时之后，同模块多实例的内容拆分轮到**记账**：第二张记账卡记自己的账，
互不串台；第一张与旧档、模板仍用顶层那一份，存储形状**逐字不变**。记账的形状与前四个不同 ——
顶层是 `ledger: { symbol, entries }`，按实例分的只是**条目**，币种符号是偏好、两条账本共用一种货币。

- **删一笔也各删各的**：在第二张里删掉一条，只动它自己的账本；第一张那笔同 id 也不受影响。
- **代价（如实记）**：与前四个字段同一条口径 —— 升级前已经摆着两张记账卡的用户，第二张会从
  "跟着第一张显示"变成**空白**。内容没丢（一直在第一张上），第二张重记一次即可。
- **仍只认第一张的（如实记）**：图表卡（记账那根柱）、对话坞 `@卡片` 给模型的记账摘要、备份恢复
  摘要里的「N 笔账」字样 —— 三处聚合视图仍只读顶层那一份，第二张的条目不进它们的眼；
  要不要按实例聚合是产品问题（图表画两根线还是做切换？），留给下一笔。**（这一条已由本节最上面那笔「聚合视图按实例求和」补上 —— 留原文记下写它当时的口径。）**

细节与取舍见 `docs/ARCHITECTURE.md` §12.48。

## 0.8.9（2026-10-31）—— AI 接进工作台（配模型服务 → 对话坞 `@卡片` → 一次「摘要」）；同种卡多开铺到待办 / 倒数日 / 正计时；浮窗能按版面重摆

这一版从 0.8.8 之后累计的用户可见变化，按面分一下：

- **新增（AI）**：设置里能配 AI 模型服务（桌面「实验室」组；密钥进系统凭据库，不进配置、不进备份）；
  页面正下方常驻**对话坞**（`Ctrl+J` 唤出，`@卡片` 把你写的内容带进问题，回答流式可停，历史可删）；
  坞里还有「摘要」—— 把一张卡或一段字交给模型总结成 3~5 句，**不进入对话、不保存**。
  出口共用私网 / 保留地址黑名单（公司 `10.x` 网关会被挡，有意取舍）。
- **增强（同种卡多开）**：便签之后，**待办、倒数日、正计时**也各自有清单与日子；第一张与旧档、
  模板的形状逐字不变，第二张从「跟着第一张显示」变成空白（内容一直在第一张上，重设一次即可）。
  **倒数日到期提醒改取全部实例** —— 第二张到期不再静默。
- **新增（浮窗）**：浮窗清单多一个「按版面重摆」，把漂着的每张小窗搬回它在版面里的相对位置。
- **对用户不可见**：AI 的配置 / 对话 / 历史 / 摘要命令回到「注册 == 调用点」；多实例的清洗、
  备份与内容索引逐字段补齐；对话坞与摘要的判定层分支锁 100。

细节见下面各节与 `docs/ARCHITECTURE.md` §12.41–§12.46。

### 两张倒数日 / 正计时卡各有各的日子（F-01 阶段 2 收尾，2026-10-30）

便签（0.8.8）与待办（上一条）之后，同模块多实例的内容拆分轮到**倒数日与正计时**：第二张倒数日卡
设自己的日子、第二张正计时卡算自己的起始日，互不串台；第一张与旧档、模板仍用顶层那一份，
存储形状**逐字不变**。这两个字段形状相同（都是"名字 + 日子"），一笔一起搬。

- **提醒跟着改了口径**：倒数日到期提醒此前只看第一张 —— 第二张到期会"界面上红红火火、提醒
  静默吞掉"。这一版改取**全部**实例的倒数日；同一天到站的多张并成一条提醒、标题把名字列全，
  「今天已提醒过」的记录不会因升级重弹。
- **代价（如实记）**：与便签 / 待办同一条口径 —— 升级前已经摆着两张倒数日 / 正计时的用户，第二张
  会从"跟着第一张显示"变成**空白**。内容没丢（一直在第一张上），第二张重设一次即可。
- **顺带修的**：备份里 `byInstance` 的对象字段补了**深拷贝**（`{...v}` 只复制外层，第二张的日子
  会与界面那份共享引用，导出期间改一个字就跟着进包）；清洗层把"名字 + 日子"那段抽成一条共用
  函数，顶层与第二张**同一套规则**（此前是两段各写一份的重复实现）。
- **发布当时仍只认第一张的（如实记）**：对话坞 `@卡片` 给模型的摘要文段（**2026-10-31 已接上，见上面「未发布」段**）、
  导出确认里的「设过倒数日」字样（这一处仍在）—— 纯文案 / 别线的接线，不影响数据（第二张的内容已进备份且是快照）。

细节与取舍见 `docs/ARCHITECTURE.md` §12.46。

### 对话坞里多了一枚「摘要」（把一张卡或一段字交给 AI 总结）

坞的输入框旁边多了「摘要」按钮：先 `@` 引用一张卡（或直接在框里写一段字），点它，
模型会把这段内容总结成 3~5 句。和「发送」的区别是：摘要**不进入对话**、**不保存** ——
气泡上标着「摘要 · 不保存」，刷新后就没了；不想留痕的内容可以放心摘要。
一次摘要只能等它回来（没有「停止」），这期间输入框会锁住。

**AI 历史仍然不进备份、也不随同步走**（里面是你问过的话与模型的回答，体积与隐私都不该顺手带走）。

### 页面正下方多了一个 AI 对话坞（可以带着版面里的卡片一起问）

工作台底部常驻一条 46px 的输入条，点一下或按 `Ctrl+J` 展开成浮在画布之上的面板（`Esc` 收起；
布局编辑、有浮窗、开着设置时它不会挡在那里）。展开后：

- **`@` 引用版面里的卡片**：输入 `@` 挑一张，卡片变成一枚 chip；发出去时，那张卡里**你自己写的内容**
  （便签 / 待办 / 速记 / 记账 / 链接 / 倒数日 / 习惯 / 生日 / 抽签……）会随问题一起给到模型。
  联网卡与计算卡不喂（机器采来的数据不该被当成"板上写的字"）；每张卡有字数上限，整块也有预算。
- **回答是流式的**，点「停止」真的会中止后端那次请求（不是只把界面标灰）；中止后已经写出来的半句留着。
- **历史**：每轮对话都会落盘，面板里的「历史」可以打开、删一条、清空。**注意**：历史里包含你问过的
  内容与模型的回答，存在本机数据目录，目前**不进备份、也不随同步走**（三期再谈口径）。
- 共用设置里配好的模型服务；一个都没配时，坞会直接说清去哪配（「设置 → 实验室」）并给一个能点的入口，
  而不是发一次注定失败的请求。
- 判定层单独成文件（`src/vue/aiChat.ts`：流式三态 / `@` 触发词 / 引用块预算 / 历史过滤 / 出场条件 / 摘要正文），
  单测 32 条、分支覆盖锁 100；组件整链由 `tests/e2e/chat-dock.spec.ts` 9 条钉住。

细节与取舍见 `docs/ARCHITECTURE.md` §12.43 与 §12.45（三期摘要）、设计稿 `docs/design/F-12-AI-WIRING.md` §11 / §12。

### 浮窗能「按版面重摆」了（F-08 的「定位」收官）

浮窗清单（顶栏「浮窗 N」）底部新增一枚「按版面重摆」：把桌面上漂着的每张小窗搬回它在版面里的
相对位置 —— 版面左上角的卡，浮窗也落在屏幕左上；版面右下角的卡，浮窗也去右下。各窗的大小保持
你拖出来的样子，只搬位置；边距 16px，摆完都落在屏幕里。「提到最前」解决的是**看不到**，
这一下解决的是**不知道该在哪**。

### 设置里能配 AI 模型服务了（会议详情那个「摘要」不再是死路）

「摘要」按钮一直在会议详情里，但它依赖一个**从来没有地方配**的模型服务 —— 点下去只会得到一句
「还没有可用的模型服务」，而照着那句话去设置里找，找不到任何入口。这一版补上入口：**设置 → 实验室 →
AI 模型服务**（桌面壳才有；网页版没有出口也没有凭据库，留一个填了也发不出请求的表单更糟）。

- 填一个 OpenAI 兼容的服务地址（或本机 Ollama），密钥存进 Windows 凭据管理器 ——
  **不进配置文件、不进备份、不上云**，界面上只显示「已配置」，存完输入框立刻清空。
- 「测试连接」会真发一次 `GET /models`（3s 超时）：通 → `● 可用`，不通 → `✕ 连不上`。
  状态不落盘，重启回到「未测试」（它是一次探测的结果，不假装记得）。
- **出口收紧**：服务地址与抓取/同步共用同一张私网与保留地址黑名单 —— `169.254.169.254`（云元数据）、
  `10/8`、`*.internal` 之类一律拒；`localhost` / `127.0.0.1` / `[::1]` 显式放行（本地模型就住那儿），
  明文 `http` 也只给他们。**代价**：公司自建的 `10.x` / `192.168.x` 网关会被挡，这是有意的取舍。
- 删一条服务是两步确认，且**先删密钥再改配置** —— 反过来会在凭据库里留下没人读的孤儿。
- 判定层单独成文件（`src/vue/aiSettings.ts`：地址判据 / 文档清洗 / 增删改 / 密钥草稿），
  单测 19 条、分支覆盖锁 100；组件整链由 `tests/e2e/ai-settings.spec.ts` 5 条钉住。
- 顺带修一条**假性 flaky**：`useSync.test.ts` 里「同步设置没有口令字段」原先整段文本扫子串 `pw`，
  而设备标识是 base36 随机串（字母表含 p / w）⇒ 每次运行约 0.5% 概率自己撞红。改成解析后逐字段核对。

细节与取舍见 `docs/ARCHITECTURE.md` §12.41、设计稿 `docs/design/F-12-AI-WIRING.md`。
### 两张待办卡各有各的清单（F-01 阶段 2 第二个字段，2026-10-29）

同一个模块放第二张，内容不再共享。便签在 0.8.8 里已经试点，这一笔轮到待办：第二张待办卡有
**自己的清单**，加 / 勾 / 删只动自己那份；第一张（以及旧档、模板）仍用原来那一份，存储形状
**逐字不变**（第一实例不写 `byInstance` 这个键）。

- **代价（如实记）**：升级前就已经摆着两张待办卡的用户，第二张会从"跟着第一张显示"变成**空清单**。
  内容没丢 —— 它一直在第一张上。与 0.8.8 便签那次的取舍同一条口径：不回落顶层，否则第二张永远
  显示第一张的字，那正是阶段 1 的缺陷本身。
- **顺带修的（更该先修的）**：0.8.8 的便签试点**漏了备份** —— `buildBackup` 是一份手写白名单，
  没跟上 `byInstance`，于是第二张便签的正文换台机器恢复回来就没了，而界面照样显示"备份成功"。
  这一笔把 `byInstance` 补进包（便签 + 待办一起），并补了「导出 → 序列化 → 解析 → 回填」的
  round-trip 用例。除了备份，`Ctrl+Z` 一直是安全的 —— 内容撤销存的是整份 `CardData` 快照。
- **命令面板**：第二张待办卡里的条目也能搜到，跳转指向**那个实例**而不是模块。

## 0.8.8（2026-10-29）—— 设置分六组 + 首启三步向导；修「撤销了，但界面和磁盘都不知道」

这一版从 0.8.7 之后累计的用户可见变化，按面分一下：

- **新增（设置与首启）**：设置从一条 925px 的滚动长条拆成**六组侧栏**（外观 / 版面与方案 / 数据 / 提醒 / 桌面 / 关于，
  只渲染当前组；宽屏两栏、窄屏转横向标签条）；首启换成**三步向导**（选版面 / 选外观 / 三条事实），每一步都能
  跳过，**跳过与走完都算看过**，想看回来在「关于」组里重播。
- **修复（内容撤销）**：`Ctrl+Z` 撤内容此前**只改了数据** —— 回填写的是响应式代理后面的原始对象，界面不刷新、
  落盘也不响，**刷新一下撤销就蒸发了**。现在回填走代理。
- **修复（启动数据）**：启动时**读盘失败不再被当成「磁盘上没有」**，不再拿 localStorage 旧值覆盖磁盘。
- **安全**：速达收藏项**不放行 UNC 网络路径**（走 SMB 会把 NTLM 凭据发给对方）；撤掉 **16 条没有前端调用点的
  命令注册**；原生卡桥**改 default-deny**（manifest 声明了才放行）。
- **增强（多实例）**：同一个模块放第二张（便签试点）**各自有内容**，不再共享。
- **新增（会议速记导出）**：每一场历史速记都能导出成 `.txt` 带走。
- **对用户不可见**：老档整包启动的端到端覆盖 + 首屏防闪脚本与外观定义的同源判据；自动备份「每日 / 版本变化」
  两种启动判定的真浏览器 E2E。


### 老档整包启动补上真浏览器 E2E，首屏防闪脚本立一条同源判据（对用户不可见）

「带着上一版的数据升上来还能用」这条承诺每个版本都成立，却一直没有端到端覆盖 —— 射程表里 F-06（迁移）
那一格空着，而三张迁移表此刻都是空的，真机上「迁移」根本不会发生。能坏的不是迁移步骤，是**读盘那一路的
接缝**：版面 / 卡片内容 / 外观各有自己的键与清洗层，任何一处读成空，用户看到的就是「升级把数据弄丢了」。

- 新增 `tests/e2e/upgrade.spec.ts` 两条：上一版的全套数据（四张卡 + 便签正文 + 两条待办 + 速记 + 倒数日 +
  皮肤 / 明暗 / 强调色）读进来逐项在、**刷新之后一条不少**、且不写首启向导与迁移快照键；以及用户装过更新版
  又回退（`schemaVersion` 高于当前支持）时**按当前版本读、给告警、数据不丢**。
- `index.html` 里那段首屏防闪脚本一直有一句注释承诺「回退值必须与 `DEFAULT_APPEARANCE` 一致」，此前**没有
  任何门看着它** —— 加一种皮肤而忘了改 `index.html`，首次访问会先看到 aurora 再跳过去，而这只在「没存过偏好」
  这条最常见路径上出现，本地开发（存过值）几乎发现不了。现在 `tests/vue/appearance.test.ts` 三条逐字钉住
  皮肤白名单、兜底值与存储键。
- 产品代码零改动。细节见 `docs/ARCHITECTURE.md` §12.40。

### 设置分六组（外观 / 版面与方案 / 数据 / 提醒 / 桌面 / 关于）+ 首启三步向导

设置此前是一条 925px 的滚动长条（9 个节），想改多端同步要先滚过外观 ×3 + 提醒 + 桌面 + 方案册 + 备份。
现在左侧一栏六组，**只渲染当前组**：宽屏两栏、手机（≤640px）左栏转横向标签条 —— 刻意不折叠成下拉，
下拉会把「设置一共分六组」这个事实藏起来。分组按「我现在想改什么」分，不按组件边界：备份、同步、数据目录
同属「数据」，数据目录那句提示也从「桌面」挪了过来（它讲的是数据）。网页版没有「桌面」组（没有托盘与系统级快捷键），
「关于」组里多了「重新播放首启引导」。

首启从「弹一次模板选择器、关掉就再也回不去」换成**三步向导**：选版面（点了才生效，仍可 Ctrl+Z）→ 选外观
（即时预览）→ 三条「你可能不知道」（全局唤起 / 关窗进托盘 / 多端同步在哪）。每一步都能跳过，Esc 同义；
**跳过与走完都算看过**（否则每次启动都弹就成 nag），状态记在 `modulo.onboarding.v1`，不进备份与同步。
想看回来：设置 → 关于 → 重新播放。升级上来的老用户不会被它打扰（只有真首启、版面为空时才会出现）。

顺带补上一个真缺口：此前 `firstRun` 只是派生量，盘上没有任何「看过没有」的记录 —— 「不再提示可复位」无处落地。
细节见 `docs/ARCHITECTURE.md` §12.39 与设计稿 `docs/design/F-10-SETTINGS-IA.md`。
### 修复：`Ctrl+Z` 撤内容此前只改了数据，界面和磁盘都不知道（2026-10-29）

`Ctrl+Z` 撤内容此前**只改了数据，没让界面和磁盘知道** —— 回填写的是
  `toRaw(state)` 拿到的原始对象，绕过 Vue 的响应式代理，一个依赖都不触发。所以撤销/重做之后卡片上
  还是旧内容，落盘那个 watch 也不响：**刷新一下，撤销就蒸发了**（用户视角就是"按了没反应"）。
  回填改成走代理（仍是删键再赋值、保留同一个 reactive 引用，只是删与写都过 Proxy）。补端到端 3 条
  （`tests/e2e/undo.spec.ts`：删待办 → 撤销 → 重做；输入框里 Ctrl+Z 让给浏览器；撤销后不等落盘立刻刷新
  仍在）与一条判据层钉子（`tests/vue/contentHistory.test.ts` 第 10 条），排查链见 `docs/ARCHITECTURE.md` §12.38。

### 自动备份的启动判定补上真浏览器 E2E（对用户不可见）

自动备份的三种触发里，「每日首启」与「版本变化」此前只有单测 —— 单测测的是判定本身，而
"启动那一刻真的跑了、且只跑一份"取决于挂载时机、启动读盘有没有把索引搬到盘上、界面列表有没有
跟上，这些没人钉。补 `tests/e2e/backup.spec.ts` 两条（**5 → 7 条**）：用种索引逼出两种判定，
不冻时钟、产品代码零改动；「换版」那条还钉住**只补一份**（早退），以后谁把那个 `return` 去掉，
这条当场红。E2E 76 → **78 条**。

### 原生卡有了权限层；桌面端可以扫描本地卡包目录

- **桥改 default-deny**：卡包 manifest 的 `permissions`（`state` / `notify`，缺省 = 空集）决定这份卡包
  能调哪些桥方法；未声明的方法，桥 resolve 一个指回 manifest 的错误对象 —— 卡作者在控制台一眼能看懂，
  而不是看不见的 unhandled rejection。方法白名单（桥有哪些方法）与权限声明（这份卡包能用哪些）
  刻意分两层：新增桥方法不必重写老卡包的 manifest。
- **桌面端扫描入库**：应用数据目录下的 `cards/` 文件夹，逐份过已有的导入判定再入库（≤ 32 个卡包、
  单包 ≤ 64 KiB，超限的那一份记拒因、不连坐）。Rust 只管读盘与上限，**判定零下沉**，拒因文案与
  粘贴导入同一套；网页版没有这个入口（只留粘贴导入）。
- **勘误（2026-10-28）**：上一条「notify 在原生卡路径上的前端通知投递尚未接通」**与树不符** ——
  桥 → `deliverNotify` → 系统通知投递层（§12.16，久经单测）自原生卡第一笔起就接通了；此前真正
  缺的是**覆盖**（声明 `notify` → 桥放行 → 投递那一截一条测试都没有），本笔补
  `tests/e2e/extcard.spec.ts` 第 4 条钉住声明面。另记一处**设计取舍**：桥对 `notify` 应答
  `ok: true` 只表示「方法已声明、宿主受理」，**不保证系统通知真投递成**（投递层坏了静默降级，
  不反噬卡作者，与 §12.16 同一取舍）。
- **徽章逐权限钉面（2026-10-28）**：协作记录里还挂着的「notify 管理卡徽章未逐权限展示」经核对
  **又与树不符** —— 管理卡的 `permLabel` 本就把声明逐项列成「状态 + 通知」，且 `permissions`
  只接受 `state` / `notify` 两个令牌（第三个连导入判定都过不了，徽章映射对封闭联合穷尽）；
  真缺的仍是**覆盖**：补 `tests/e2e/extcard.spec.ts` 第 5 条钉**双声明**卡包（徽章列两项、
  `getState` 与 `notify` 两法皆放行），与上一条「只声明 notify 则 state 照拒」互补成声明面
  四方块，E2E 75 → **76**。

### 会议速记可以导出成文本文件了（备份大项分类）

会议速记一直只能在应用里看；现在每一场历史速记都能导出成一份 `.txt` 带走。

- **两个出口**：历史列表里每一条右侧一枚下载按钮（点它只导出，不会把详情页带出来）；
  详情页标题旁也有一枚。
- **导出的文件长什么样**：头 = 标题 / 时刻 / 时长 / 字数 / 句数（有摘要在跟一行），
  正文一句一行、带 `[mm:ss]` 时间戳 —— 和详情页看到的是同一口径。文件名带标题与导出时间：
  `modulo-minutes-<标题>-<YYYYMMDD-HHmm>.txt`。标题里的特殊字符按白名单清掉
  （只留文字 / 数字 / `_` / `-`），不会存出一个打不开的文件名。
- **这一笔没有新能力**：转写本来就落在你盘上，导出只是把它读出来写成文件 —— 因此后端命令一条没加
  （详情页里导出甚至连第二次读取都不做）。

### 同种卡多开：两张便签的内容不再共享（F-01 阶段 2，便签试点）

在此之前，同一个模块可以放第二张（第二张叫 `sticky:2`），但**两张共用一份内容** ——
在第二张便签里打字，第一张跟着变。现在两张各写各的。

- **先拿便签打通**：`CardData` 有二十多个字段，一次全按实例搬要连带 54 张卡的取数路径一起改；
  这一笔只搬 `sticky` 一个字段，做成叠加层（`byInstance`，键是实例 id），之后按字段逐个搬。
- **第一张仍写在原来的位置**（旧档、模板、单实例的存储形状一个字节没变），第二张写在
  `byInstance['sticky:2']` 里 —— 备份摘要与搜索这些按模块读的口径因此不用改。
- **第二张搜得到**：命令面板的内容索引带上按实例存的正文，跳到那张卡也跳得准。
- 顺带修浮窗里一处同根的错：浮起来的第二张此前把**实例 id** 当成模块 id 交给卡组件。
- **升级时的一处变化（如实说）**：如果你已经摆着两张便签，第二张会从"跟着第一张显示"变成空白 ——
  内容没丢，它一直在第一张上。新拖出来的第二张本来就是空白。

### F-11 安全收口三件 + 启动读盘失败不再回写（2026-10-28）

- **安全（启动器边界）**：速达收藏项**不再放行 UNC 网络路径**（`\\server\share` 及 `//server/share`）——
  打开它走 SMB，会把本机 NTLM 凭据发给那台服务器；引擎与 Rust 两侧同判（前端可被 XSS 改、Rust 是边界），
  已经存进去的 UNC 条目在清洗时丢弃并计数提示，而不是留一个点哪都失败的条目。
- **安全（命令面最小权限）**：撤掉 **16 条从未有过前端调用点的命令注册**（AI 全家、截图五命令、
  进程列表 —— 都是"后端先行"先建的壳，前端卡尚未做）。注册面即权限面，没接线的入口不该开着；
  代码与 cargo 测试保留，将来接线时回注册是一行。CI 新增断言「注册 == 前端调用点 == E2E 桩」
  （`scripts/cmd-surface.mjs`），命令面再漂移会直接红。
- **修复（启动数据）**：启动时**读盘失败不再被当成"磁盘上没有"** —— 此前会据此采纳 localStorage 旧值并
  回写磁盘，一旦磁盘上其实有数据（权限拒绝 / IO 错误 / 文件被占用都只是"这次没读出来"），就是旧值覆盖
  新值。现在失败的键空值启动、不采旧值、不回写，并从第一帧就顶红条说明哪些键是空的。
- **文档**：规格书 §2 能力表纠正（截图 / AI 不再列为"现行能力"）、F-11 与 §4 三行现状回写、
  ARCHITECTURE §12.34 记账（含正则取舍与 dead_code 级联的处理）。

（原生卡桥 default-deny 那一条已并入上面的「原生卡有了权限层」一节，此处不重复。）

## 0.8.7（2026-10-27）—— 原生卡（卡包 JSON 变成一等公民）；多端同步补上并发保护、历史副本与自动同步

这一版从 0.8.6 之后累计的用户可见变化，按面分一下：

- **新增（卡片扩展）**：**原生卡** —— 把一份**卡包 JSON**（manifest + 入口 HTML）粘进「原生卡」管理卡，
  即注册成一张**一等公民卡片**：进模块库可搜索、按 manifest 声明的尺寸契约钳制与降档、可多开、可脱离
  浮窗。与自定卡的差别 = manifest 给它库位与尺寸契约、`extState` 给它**持久状态**（刷新不丢、进备份、
  按扩展共享）、白名单**桥 API** 给它最小的宿主能力；沙箱隔离边界与自定卡同一实测结论，网页版与
  桌面版行为一致。
- **新增（多端同步）**：设置页那条路此前只由本机手点过一次，这次补 **18 条真浏览器整链 E2E**；
  **两台机器同刻同步不再互相洗掉**（`ETag`/`If-Match` 条件写，412 当"冲突"不当"错误"）；**历史副本
  看得见、也拿得回来**（走备份同一管道，恢复前仍要确认）；**自动同步**开关（默认关，每 15 分钟，
  绝不替你按确认，后台失败不打红）。
- **新增（小面）**：顶栏「浮窗 N」清单（F-08，逐条「提到最前」/「收回」）；布局编辑的**模块库搜索**
  （F-09，名称 / 说明 / 分组 / 形态，多词空格 = 都要命中）。
- **修复**：命令面板同组条目的搜索结果此前被去重块**静默吞掉一条**（key 从 `cardId:title` 改用条目自带
  id）；自动同步前置早退不分前后台一律打红（新增 `preflightFail(reason, auto)`，前台点出来的照旧红）。
- **对用户不可见**：rss / probe 的历史搬回存储适配器（最后一个「裸 localStorage」分叉消除，扫描门
  白名单归零）；协调板门禁表格行切分改为**只认未转义竖线**（门读到的表和人看到的表此前不是同一张）。

细节分节如下。

### 多端同步在真实浏览器里跑完整条面板链（18 条 E2E），并补上「后台节拍也不打红」

同步的三层各有钉子（引擎判据 42 条、Rust 传输 9 条 + CI 编译、胶水 67 条），但**设置页里那条路用户
真点得到吗**只由本机手点验证过一次 —— 没有一条自动化会因为它坏了而变红。这次补 18 条 E2E：
填端点 → 测试连接 → 立即同步 → 冲突确认 / 取消 → 历史副本列表与恢复 → 环形轮转 → 记住口令 → 自动同步。

- **网盘是桩，但形状照 Rust 抄**：8 条命令一一对应，报错文案直接用 `webdav.rs` 的 `humanize_status`
  （断言的才是用户会看到的那句话）；412 走 `{conflict:true}` 而不是异常；远端文件是**手写 JSON**，
  不用引擎的 `buildBundle` 生成 —— 夹具与被测产码同源，包格式漂移就测不出来。
- 于是这四条在浏览器层面成立：坏包 ≠ 空包（截断的 `live.json` 一个字节都不会被盖掉）、412 与"本机已落地"
  分得清、口令除了「凭据库 + 网盘」那一侧不出现在任何本机存储里（reload 后 IPC 参数是 `null`）、
  轮转只删 `sync-<毫秒>.json`（网盘上别人的文件不动）。
- **E2E 逼出一条真缺陷**：`syncNow` 的四条前置条件早退不分前台后台一律打红，而「后台失败不红」这条
  纪律此前只覆盖了 catch 那半边 —— 勾了自动同步但没勾「记住口令」的用户，每次节拍都把状态行刷成红的
  「先输入一次口令」，而用户什么也没点。新增 `preflightFail(reason, auto)`：后台只留一条
  「自动同步没跑：…」，前台点出来的照旧打红（**"后台不红"不能顺手把前台也变成哑的**）。单测 +2 一正一反。
- 四条窄变异全部按预期红（这条 E2E 的射程自证）。细节见 `docs/ARCHITECTURE.md` §12.33。
- **仍未验证**：桩不是真服务器。第一次真连坚果云 / Nextcloud 仍然只能在桌面版点「测试连接」完成。

### 原生卡（扩展路线第三层）：卡包 JSON 注册成一等公民卡片

- **新增**：**原生卡**（扩展路线第三层收官）。把一份**卡包 JSON**（manifest + 入口 HTML）粘进
  「原生卡」管理卡，它就注册成一张**一等公民卡片**：进模块库可搜索、按 manifest 声明的尺寸
  契约钳制与降档、可多开、可脱离浮窗 —— 与自定卡的三点差别：manifest 给它库位与尺寸契约、
  `extState` 给它**持久状态**（刷新不丢、进备份、按扩展共享）、**桥 API** 给它最小的宿主能力
  （读写自身状态 / 发系统通知；方法白名单 + 朴素 JSON + 字节上限，白名单外的请求不回话）。
  隔离边界与自定卡同一条实测结论（沙箱 iframe，碰不到应用数据）。判定层在引擎
  `extcard.ts`（22 条单测分支锁 100），E2E 一条全生命周期（导入 → 入库 → 上版 → 桥往返 →
  刷新持久 → 卸载退场）。注册表改响应式动态并入（内置卡零改动），**网页版与桌面版行为一致**。

### 命令面板：同组条目的搜索结果不再被静默吞掉

内容域的 key 原来是 `cardId:title`，而 title 对一整类条目是常量（所有未完成待办都叫
「待办 · 未完成」、四象限都叫「四象限待办」、无标题速记都叫「速记 · 无标题」）。同组两条同时
命中时后一条被去重块吞掉 —— **搜索结果少了一条，没有任何报错**。
- 条目自己带 id（`todo:0` / `notes:2` …），key 用 id；靠"吞掉后一条"维持的去重块随之作废。
- 补一条不变量用例（id 两两不同）与一条回归用例（两条未完成待办 / 无标题速记 / 四象限都要
  各自出现）—— 光删去重块，就没有东西再守这条了。
- 原用例名叫「同 key 去重真的发生」但夹具只有一条命中、断言恒真：名字与实质不符的用例守不住任何东西，已改。

### 浮窗清单（F-08）：看得见飘着几张，也能把其中一张翻到前面

- **新增**：顶栏多了一枚「浮窗 N」清单（F-08）。卡片被脱离成桌面浮窗之后，此前唯一能把它们收回来的
  路是**挨个去关那一扇扇小窗**；多显示器、被别的窗口盖住、或者干脆忘了自己拖出去过几张的时候，
  桌面上到底飘着几张是没有任何地方能看见的。现在只要还有浮窗，顶栏就出现一枚带计数的按钮：
  点开按**版面顺序**列出每一张（同一模块的第二张标 `2`，标号按整张版面里的出现次序算 —— 收回
  中间一张不会让后面的号跳），逐条「收回工作台」，多于一张时给「全部收回（N）」；按 Esc 只关清单、
  不收回卡片。判定层 `src/vue/floatList.ts` 进受测层锁 100（6 条单测），UI 那半由新增的 1 条 E2E
  钉住（计数 → 菜单 → Esc → 逐条收回 → 全部收回 → 按钮消失）。**没做的**：置顶 / 定位（点一下把那扇
  窗提到最前）需要 Rust 侧新增命令，这一笔没有。细节见 `docs/ARCHITECTURE.md` §12.30。
- **同一天补上「提到最前」**：清单能告诉你飘着几张，但清单里明明写着「便签 2」、而桌面上它被三层
  窗口压着时，此前**没有任何操作能把它翻上来**（土办法是先关掉再重新脱离，卡片会走一遍回工作台）。
  现在清单里每一行是两个动作 —— 左边「提到最前」（含标题），右边「收回」：前者只看一眼，后者才改
  状态，所以刻意分成两个按钮，谁也不藏在长按/右键里。最小化的窗会先还原再聚焦（只聚焦的话 Windows
  上只有任务栏闪一下，人以为按钮坏了）；窗恰好已经被关掉则静默忽略，不弹错误。
  **为什么要 Rust**：浮窗是独立窗口，主窗的 JS 拿不到它的句柄、也换不了它的 z 序 —— 这不是"没做"，
  是渲染层的边界。细节见 §12.32。

### 自动同步：只搬运不需要抉择的那一半

同步此前只有手动按钮。新增「自动同步」开关（**默认关**）：每 15 分钟跑一次，回到前台时也立刻判一次。
- **绝不替你按确认**：网盘上有更新时它只把确认块填好，人回来点；它自己只做上传，以及"两边一致时
  什么都不做"。
- 六个条件缺一不可：开了开关 / 桌面可用 / 不在忙 / **没有待确认的下载** / 距上次成功满 15 分钟 /
  窗口在前台。最后一条是刻意的：后台跑出一个"要确认"的提示，用户回来只看到一行结果，等于白问。
- **后台失败不把界面打红**：网络抖动或 412 只留一条「自动同步没成：…」，下一轮自己重试；
  手动那次仍然照旧报错（那是你按的）。
- 启停挂在应用生命周期上，关掉设置页不会停掉自动同步。

### rss / probe 的历史搬回存储适配器（最后一个「裸 localStorage」分叉）

RSS 卡抓到的条目与连通性卡的延迟样本，此前直接读写浏览器 `localStorage`：跨重启还在，
但**不在文件镜像里、不在备份清单里**。两处都改走存储适配器，两个键登记进 `DATA_KEYS`。
- **老数据搬一次家**：`adoptLegacyKey` 只在镜像为空时把旧值写进适配器，**搬完不删旧值**
  （写盘是异步的，删掉等于把"写失败"变成"数据没了"）；镜像有值时连旧值都不读。
- **扫描门不再有例外**：`RAW_LOCAL_STORAGE_KEYS` 现在是空数组，并加了一条「它必须为空」的
  断言，防止白名单悄悄长回去。
- **不进备份、不进同步**：这两份是机器采的缓存，放进备份只会让包变大；跟机器/网络相关的记录
  跨机器搬没有意义，`SYNC_SECTIONS` 仍是四段。

### 同步：条件写挡住并发覆盖，历史副本可以恢复了

上一版同步留了两个缺口，这一版补上。
- **两台机器同刻同步不再互相洗掉**：读 `live.json` 时带回 `ETag`，写回时带 `If-Match`；服务端
  发现那一版已被改过会回 **412**，程序把 412 当成"冲突"而不是"错误" —— **本次什么都不写**，
  并明确告诉你「另一台设备刚改过，再点一次会基于最新版本重新裁决」。服务器不给 ETag 的网盘
  退回无条件写（已知限制，有历史副本兜底）。
- **历史副本看得见、也拿得回来**：设置页多了一块「网盘上的历史副本」，可以刷新列表、选一份恢复；
  恢复走和备份同一条管道（解析 → 清洗 → 落地），**恢复前仍然要确认**（写明是哪个文件、哪一时刻、
  将覆盖哪几段），恢复后自动带着最新 ETag 推回网盘。
- **两处冲突文案分开**：同步中冲突 = 本机没变；落地后推回冲突 = 本机已更新但网盘没推上去。
  说反了会让人以为本地白改了。
- 附带修一处文档节号：上一版 CHANGELOG 里「下一笔的前置见 §12.23」实为 §12.25。

### 模块库可以搜了（F-09）

- **新增**：布局编辑的**模块库可以搜了**（F-09）。侧栏顶部一个搜索框，按**名称 / 一句话说明 /
  分组名 / 形态名**过滤，多个词用空格分隔表示"都要命中"；命中的是**整张卡**，形态照旧全显示。
  按 Esc 一层一层退：先收「全部卡片」目录，再清搜索词。判定层 `src/vue/moduleFilter.ts` 进受测层
  锁 100（10 条单测），UI 那半由新增的 1 条 E2E 钉住。**刻意不做**拼音 / 模糊匹配 / 打分排序 ——
  50 张卡的量级上"输入即缩小范围"比"猜你想要什么"可预测。细节见 `docs/ARCHITECTURE.md` §12.24。

- **对用户不可见**：协调板门禁的表格行切分改为**只认未转义竖线**。此前 `scripts/coord-gate.mjs`
  用 `split('|')` 天真切分，单元格里写 `\|` 会被当成列分隔 —— 判据 1（陈旧认领）与判据 5
  （机器资源撞车）取的是固定列号，于是**门读到的表和人看到的表不是同一张**：板上有 7 条这样的
  老行，其中一条的「会改的文件」被读成 `effect`、`状态` 读到「请勿动」那一列，判据 1 对它完全哑。
  同一笔把那 7 行按 Markdown 规矩转义 / 补齐（历史文字一字未改），并加 4 条测试（含一条
  「真板子每张表列数一致」的自检）。细节见 `docs/ARCHITECTURE.md` §12.23。

## 0.8.6（2026-10-25）—— 卸载器不再删用户数据；修拆卡浮窗尺寸与「换形态」

这一版从 0.8.5 之后累计的用户可见变化，按面分一下：

- **安装包**：**0.8.6 起安装的版本，其卸载器不再删用户数据** —— 交互卸载向导里那颗
  「删除应用程序数据」勾选框变成无害的空操作（发布前本机端到端实测：勾上后完整卸载，
  数据与注册表设置原样健在）。**边界要读清楚**：从 0.8.5 或更早版本**双击升级**时，
  「先卸载旧版本」那一步运行的是**旧版自带的卸载器**（本机实测：同样勾上会删数据，已从备份还原）——
  这次升级中那颗勾选框**照旧不要勾**；完成本次升级后风险解除。证据 = 编译级自检
  （复刻模板判据跑两遍：反例必须 DELETE、正例必须 KEEP）+ 上述两场真机实测。
- **修复**：同种卡放两张时，拆卡浮窗的尺寸与「换形态」命令此前查模块注册表用的是实例 id
  （`待办:2`），查不到就按默认形态兜底 —— 现在按模块归属正确解析（细节见下面 clock:2 那节）。
- **对用户不可见**：App.vue 拆分 ③⑤ 与 Cut A–C2（渲染零变化）、CI 门禁「E2E 真跑了」、
  reminders E2E 冻结时钟、facts 账本行去重 —— 细节分节如下。

### 重启后读得回来的存储键（此前 8 个键写了白写）

天气、空气、汇率、GitHub、Hacker News、仓库快照、更新检查的响应缓存，加上世界时钟卡挑选的城市，
此前都会写进 `%APPDATA%\app.modulo\data\`，但**没有登记进 `DATA_KEYS`** —— 桌面适配器的 `get` 只读
启动时 hydrate 的镜像，而镜像只来自那张表。症状是分两种、都不报错：缓存类每次重启都重新联网（30
分钟 TTL 形同没写过）；偏好类重启回到默认值（世界时钟的城市、GitHub 卡填的仓库名 —— 用户视角就是
「我明明选过」）。

- 8 个键登记进 `DATA_KEYS`（`src/vue/fileStorage.ts`）。缓存类**不进完整备份、也不进自动备份**
  （`backup.ts` 是显式字段清单，与这张表无关），偏好类按设计也不进备份。
- 新增源码扫描门禁：`src/` 里任何 `'modulo.<名字>.v<N>'` 字面量，要么在 `DATA_KEYS` 里，要么在
  「裸 `localStorage`」白名单里（`modulo.rss.v1` 阅读历史、`modulo.probe.v1` 探测历史 —— 两张卡
  直接读写浏览器存储，跨重启还在，但不在文件镜像与备份清单里，是**已知分叉**，后续搬回适配器）。
  正则**不写死卡片名**：第一版只认 7 个名字，`modulo.worldclock.v1` 正好在射程外、照样漏着，
  改成通用形状后当场被抓出来。
- 两个反假绿断言：扫出的键数下限（扫描坏了会得到空集合，看起来像「没有未登记的键」）、白名单每条
  必须仍在源码里出现（否则白名单会变成永远绿的黑洞）。
- 两条变异抽查（红绿样本都实跑过）：把世界时钟的键名改成一个未登记的 → 门红并点名那个键；把扫描
  正则改成匹配不到任何东西 → 下限断言红。
- 重启链单测：按 `DATA_KEYS` 重新 hydrate 后，8 个键原样读得回来。

### 多端同步可用：WebDAV 传输 + 凭据 + 设置面板

上一条把「谁覆盖谁」做成了纯函数，这一条把链路接完：Rust 侧 WebDAV（探测 / 读 / 写 / 列目录 /
删历史副本）、渲染层胶水、以及设置页里的「多端同步」一块。

- **传输只能在 Rust 侧**：渲染层 `fetch` 受 CSP 的固定白名单约束，给同步放开一格就是给所有
  被 XSS 打穿的页面放开一格。Rust 侧复用 `net::split_target`（https / 拒 userinfo / 拒私网与
  保留主机名），与引擎 `validateSyncEndpoint` 同一套判据的两侧实现。
- **口令默认只在内存**；勾「记住口令」才进 Windows 凭据管理器（沿用已有的 `keyring` 依赖，
  不新增 crate），且**永不回传渲染层**：`sync_cred_status` 只说存过没有，取值与组 Basic 头都在 Rust。
  数据目录里的 `modulo.sync.v1` 没有口令字段（有一条用例直接扫文件内容）。
- **各段"最后写过"的戳**：给存储适配器套一层盯写入（`watchSectionWrites`），记 `{at, dev, hash}`。
  少了这一步，同步每次都宣称"本机最新"，远端的新数据永远拉不下来。
- **下载先问、上传不问**：上传只动网盘那份，且**覆盖前先把远端那份留成历史副本**（环形 7 份，且只在真的改到远端内容时才留 —— 连点同步不会把额度塞满同一份，
  只删认得的 `sync-<毫秒>.json`）；下载会覆盖本机，确认块逐段列出"为什么以网盘为准"。
- 落地**走备份的恢复管道**（`parseBackup` + 新抽出的 `applyParsedSections`），恢复怎么做只有
  一份实现；坏包 / 坏戳记一律"整次拒绝、什么都不动"。
- `modulo.sync.v1` 进 `DATA_KEYS`（否则又是"写得下去、重启读不到"）；两个新受测文件
  `syncStore.ts` / `useSync.ts` 进 `GATED_VUE_MODULES`，棘轮 100 / 80。
- **体积**：JS 487.01 → 504.65 kB、CSS 143.21 → 144.65 kB（设置面板在主包里）。`@tauri-apps/api/core`
  已改成动态 import；要再省得把设置面板整体懒加载，另算一笔。
- **没验证的**：Rust 侧只过了 `cargo test`（纯函数）与 CI 编译，**没有对任何真实网盘发过请求**；
  第一次真连应由「测试连接」完成，错误文案已按 401/403/404/405/409/507/重定向分别写过。

### 多端同步的第一步：只做判据，先不碰传输（用户 2026-10-25 拍板 WebDAV）

同步路线定为 **WebDAV：用户自带网盘**（Nextcloud / 坚果云这类），程序不引入账号体系 —— 端点、
账号、口令都是用户自己的凭据。这一笔**只落地裁决层** `packages/engine/src/sync.ts`（纯函数 +
42 条单测，四条覆盖率维度 100%），传输与设置面板留到下一笔：同步里唯一会永久损坏用户数据的
动作是「覆盖」，而覆盖由这几个纯函数决定，判据没测试就上线等于让用户数据第一次接受一条从没
跑过的规则。

- **按段裁决**（`SYNC_SECTIONS` = layout / schemes / cardData / settings，口径抄 `backup.ts`）：
  一次同步里版面可能本机新、便签可能远端新，整包二选一必洗掉一边。密钥、桌面开关、各类机器
  缓存**不进清单** —— 少一段只是"这个字段没同步"，多一段就是凭据上云。
- **不猜**：时间戳只认有限正数，坏时间戳判 `invalid` 且两侧都不动。把坏时间戳当 0 比较的后果
  是"一份被截断的远端文件把本机所有段判成更新"。**坏包不等于空包**：解析失败必须明确报"没解析
  出任何段"，否则会被当成"远端什么都没有"，于是本机把远端覆盖掉。
- **内容相同就不算冲突**：先比内容指纹（`stableStringify` 把对象键按字典序输出，所以
  `{"a":1,"b":2}` 与 `{"b":2,"a":1}` 同指纹）。少了这一条，两台机器改成同一个结果也会凭空多出
  一次覆盖。指纹是 FNV-1a + djb2，**非密码学**，只回答"变没变"。
- **平局判本机赢**并说明理由（不是偏好）：两侧都判对方赢会把一次同步跑成乒乓；而同一台设备的
  同一时刻不算冲突，所以判赢的前提是设备标识不同。
- **端点判据复用 `watch.ts` 的 `normalizeUrl`**：https only、拒 userinfo、拒私有/保留网段与保留
  主机名。**代价如实写**：自家 NAS 的 `http://192.168.1.10` 与 `nas.local` 进不来，要同步得给
  它公网 https 域名或反代 —— 与连通性监控那张卡同一条取舍，另写一份判据迟早分叉。
- 两处真门：`..%2Fetc` 解出来就是 `../etc`（服务器会解它），所以**先解码再查穿越**；历史副本
  旋转对**不认识的文件既不删也不占额度**（远端是用户自己的网盘，重复项先去重再排序）。
- 九条窄变异全部按预期红（平局改判远端 / 删同设备那一支 / `stampOk` 只判类型 / 去掉内容相等
  短路 / 裁决改成两侧并集 / 旋转计入未知文件 / 端点不解码 / 版本上限改 999 / 序列化不排序）。
- 下一笔的前置已登记在 §12.25 末：Rust 侧 WebDAV（渲染层 `fetch` 被 CSP 固定清单挡死，也不该
  放开它）、凭据存放方案（不能落进会被整个搬走的数据目录，也不许进备份包；**这条没定就先不做
  UI**）、`modulo.sync.v1` 必须进 `DATA_KEYS`。

### 卸载器不再删除用户数据（交互升级的误删路径收口）

Tauri 的 NSIS 卸载确认页有一颗「删除应用程序数据」勾选框，勾上会在卸载时删掉
`%APPDATA%\app.modulo`（版面、卡片内容、提醒设置）以及 `HKCU\Software\Modulo\Modulo`。
**双击安装包升级**会先走「卸载旧版本」分支（默认单选就是它），用户顺手勾上就丢数据 ——
2026-10-23 在本机两次实测撞到这条路径，靠事先的整目录备份才逐字节还原。

- 新增 `src-tauri/nsis/hooks.nsh`，用 `NSIS_HOOK_PREUNINSTALL` 在卸载段**所有删除动作之前**
  把 `$DeleteAppDataCheckboxState` 清零（模板把该宏插在 `Section Uninstall` 第一行）。
  卸载器从此只删程序、不动用户数据；要清数据请手动删 `%APPDATA%\app.modulo`。
- `bundle.windows.nsis.installerHooks` 接到这份钩子（不改模板，tauri-cli 升级不会让它静默失效）。
- desktop job 新增**编译级自检**：用 runner 自带的 makensis 把 `hook-selftest.nsi` 编成小安装器，
  复刻模板判据跑两遍 —— 反例（不调钩子）必须 `DELETE`、正例（过钩子）必须 `KEEP`，缺 makensis 直接红。
  只断言文本存在是死断言；这条验的是宏语义，且自带反例证明判据有射程。
- 单测 `tests/release/nsis-hooks.test.ts` 锁配置、宏形状与自检接线。
- 静默 `/S` 与应用内更新的 `/P` 两条路径本来就跳过确认页（实测升级前后数据逐字节一致），
  这次堵的是唯一会删数据的交互路径。

### App.vue 拆分 Cut A：四处纯判定抽出受测层（行为零变化）

`src/App.vue` 从 970 行拆到 608 行之后（§12.15 的三步 + ⑤），剩下的「主区与命令总线装配」
是状态装配、可断言性低。这一笔先易后难：把散在 608 行里的**四处纯判定**抽进受测层 ——
抽之前先只读盘点（13 段逐段标 E2E 触点 / 单测覆盖 / 不开浏览器能不能断言），
**先写测试再搬**（22 条新测试：notify +4 / stageGeometry +6 / outsideClick 5 / openUI 7）。

- `src/vue/outsideClick.ts`（新）：点外收菜单的判定（`instanceof Element` +
  `closest('.add-wrap')`）—— 含非 Element 与 null 两路边界，5 条。
- `src/vue/stageGeometry.ts` 追加 `resolveDetachVariant`：拆卡形态解析的兜底链
  （条目记了形态 / 旧档缺 variant 用默认 / 形态 id 不存在兜底第一个 / 条目不在版面），
  +6 条；顺带把一处**已知缺陷**钉住并登记：多实例第二个实例的 id 是 `模块:2`，
  注册表查找用 `m.id === id` 查不到模块、形态兜底 4×3 —— 正确写法 `E.moduleIdOf(p)`
  （`store.ts` 正在用），本笔纯搬运不改行为，单独一笔修。
- `src/vue/openUI.ts`（新）：`makeOpenUI` 把「打开哪个浮层」的 if/else if 链换成五名字
  分发；「workbench 要在编辑态才取消编辑」这类宿主状态守卫留在 App 侧闭包，7 条。
- `src/vue/notify.ts` 追加 `shouldSendSystemNotification`：桌面且设置打开才发系统通知
  的四组合判定，+4 条。
- `openUI.ts` / `outsideClick.ts` 进受测层锁分支 100（0/0 与 2/2）；单测 1631 → 1653 条、
  文件 108 → 110、受测层分支覆盖 95.16 → 95.17%、JS 485.54 → 485.66 kB、CSS 不变；
  E2E 本机实跑 48/48（DOM 一字未动）。App.vue 608 → 615 行 —— 纯判定外移不总让文件
  变短（五个闭包比 if/else if 链长），如实记。
- QA 独立复验：7 处替换语义逐字等价、3 个变异抽查全红、六道门禁独立实跑全绿。

### App.vue 拆分 Cut B：撤销/重做 composable 化（行为零变化）

拆分①把撤销/重做的**判定**抽进了 `undoRouting.ts`（纯函数），**执行**还留在
App.vue。这一刀把执行也搬进受测层 —— App.vue L93-145 → 新文件
`src/vue/useUndoRedo.ts`，App.vue 615 → 573 行。

- 接口 `Pick` 真实依赖（`LayoutStore` / `ContentHistoryApi` 各 5 个字段）—— 假对象
  必须长得跟真 store 一样；`view` 收 `Ref | ComputedRef`。
- 三处保真行为逐字保留（含原注释）：编辑态无条件撤/重做版面**不查可用态**（引擎对
  空栈 no-op，可观察差异只剩 `lastUndoKind` 赋值照旧发生）；工作台态才查、没得撤退
  另一边；undo 内容分支看**返回值**、redo 内容分支看 **canRedo** 的不对称形状。
- 先写测试再搬：15 条新测试（`tests/vue/useUndoRedo.test.ts`）。两处规格自身偏差被
  抓出并修正（首版断言与"内容分支不查 canUndo"的真实行为不符；fake 的 `ComputedRef`
  类型）；另补 redo「两边都没得重做」落空路径（真实行为缺口，补后 16/16 分支）。
- 进受测层锁 100；单测 1653 → 1668 条、文件 110 → 111、分支覆盖 95.17 → 95.20%、
  JS 485.66 → 485.97 kB、CSS 不变；E2E 48/48。
- Cut A 随本笔收口：PR #154 squash `237b30e`，锚点
  `anchor/refactor-split-app-vue-a` → `2794765`，master 首跑 run `40035602790` success。

### App.vue 拆分 Cut C1：三条提示横幅住进 NoticeStrip.vue（渲染零变化）

主区顶部三条横幅（存储错误红条 + 数据迁移提示 + 提醒横幅）连同**它们自己的 scoped
样式**（70 行）搬进新组件 `src/vue/components/NoticeStrip.vue`（140 行），
`src/App.vue` **573 → 480 行**（−93）。

- 组件**零状态**（同 `AppToolbar.vue`）：三个 props 读 App、三个 emits 写回 App。
- 是"三条一起住进一个文件"，不是"合成一条可变体" —— 三条的 role / 颜色 / 按钮语义
  各不相同（红条是 `alert` 且带"立刻下载备份"救命入口），压成 props 反而更绕，
  且任何一处 props 化都会改写 DOM。
- **DOM 逐字不变**：与 `git show master:src/App.vue` 的 L343-372 逐行比对，30 行
  实质内容零差异（仅 `storage.error.value` → `storageError`、三个 `@click` 改 emit）；
  E2E 选择器（`storage-error` / `reminder-strip`、`role=alert` / `role=status`）未动，
  本机实跑 48/48。
- **CSS 143,205 B 与上一笔逐字节相同**（样式既没漏也没重）；JS 485.97 → 486.67 kB
  （+0.70 新组件）；单测仍 1668 条 / 111 文件、覆盖率 95.20% 不变（本笔不新增测试 ——
  这一刀的可断言性全在 DOM 逐字不变上，钉它的是逐行比对与 E2E）。
- Cut B 随本笔收口：PR #155 squash `8785878`，锚点
  `anchor/refactor-split-app-vue-b` → `1b77bce`，master 首跑 run `40111369184` success。

### App.vue 拆分 Cut C2：取消确认框住进 CancelEditDialog.vue（渲染零变化，收口）

编辑事务的「放弃这次编辑？」确认框连同**它自己的 scoped 样式**（43 行）搬进新组件
`src/vue/components/CancelEditDialog.vue`（86 行），`src/App.vue` **480 → 432 行**（−48）。
**970 行起拆到这儿收口**。

- 组件零状态：`open` / `changeCount` 两个 props 读 App，`dismiss` / `confirm` 两个 emits
  写回 App —— 状态本来就在 `useEditTransaction.ts` 里，组件不新增真相。
- **DOM 逐字不变**：与 `git show master:src/App.vue` 的 L381-392 逐行比对，10 行模板
  实质差异 0（四处预期改名 + 两行 HTML 注释移进组件文件头，Vue 默认不渲染模板注释）；
  E2E 的 `tx-scrim` / `role=dialog` / `aria-label="放弃这次编辑"` 与两个按钮文本未动，
  本机实跑 48/48。
- **CSS 143,205 B 与上一笔逐字节相同**（样式既没漏也没重）；JS 486.67 → 486.94 kB
  （+0.27 新组件）；单测仍 1668 条 / 111 文件、覆盖率 95.20% 不变（本笔不新增测试，同 C1 理由）。
- Cut C1 随本笔收口：PR #156 squash `6c34bcc`，锚点
  `anchor/refactor-split-app-vue-c1` → `a0caaf8`，master 首跑 run `40119350836` success。
- 剩下的是主区与命令总线的**状态装配**本身 —— 再拆就是把 App 拆成 App，收益为负。

### 修 clock:2 缺陷：拆卡浮窗与「换形态」命令查模块用错 id（2026-10-25）

同一张卡放第二张（多实例，实例 id 是 `模块:2`）之后，有两处地方**拿实例 id 去查模块
注册表**，必然查不到：

- **拆卡成浮窗的窗口尺寸按默认算**：`resolveDetachVariant` 查不到模块 ⇒ 形态兜底
  4×3，浮窗按默认尺寸弹出，而不是按这张卡当前形态的真实理想尺寸（如极简 2×1 的卡
  弹出成 4×3）。
- **「换形态」命令对第二张不可用**：`card.cycleVariant` 的可用性守卫同样查不到模块
  ⇒ 命令面板里第二张卡没有「换形态」—— 而底层 `cycleVariant` 其实是支持的（它用的
  正是正确的 `moduleIdOf` 写法），纯粹是守卫漏了。

两处同型，一起修：先按实例 id 找版面条目，再走引擎的 `moduleIdOf(p)` 查注册表
（引擎 ops / validate / fitHeight 三处本来就是这么写的，Vue 侧两处漏了）。单实例
行为逐字不变（没有 `module` 字段时 `moduleIdOf` 就是条目 id 本身）。

顺带一处行为变化（如实记）：版面外的 id（卡已不存在）原来可能按裸 id 命中模块、
显示为可用然后静默无操作；现在统一为不可用 —— 与「点一个已删除的卡」应有的反馈一致。

### 门禁：「E2E 真跑了」——跳过就是红（2026-10-25）

`tests/e2e/*.spec.ts` 全是 `skipIf(!EXE)` 形状：Chrome 缺失时整段静默跳过，而 CI job
照样全绿（2026-10-19 的 run 39004860377 就这么绿了十分多钟）。原来那道
`test -f "$CHROME_PATH"` 只是代理判据 —— 它证得了那个文件在，证不了 spec 真的跑了。

现在改成读执行结果（`scripts/e2e-ran.mjs`）：实跑条数必须等于源码里静态数出来的 `it` 条数
（与 `docs-check` 共用 `scripts/docs-check-claims.mjs` 的 `e2eItCount()`，**先剥注释再数**），
且**跳过 0 条、失败 0 条**；报告读不到也算红。CI 的 E2E 步
同时落 json 报告，紧跟一步 `npm run e2e:ran`。门自己也带 7 条测试，四条红各钉一个病因
（跳过 / 条数不足 / 有失败 / 报告缺失）。

**这道门的第一条红咬出一处老漂移**：CI 实跑 48 条、静态数 49 条 —— 多出来的那条是
`tests/e2e/chrome.ts` 文件头注释里的一句 `it.skipIf(!EXE)`，被旧正则当成了一条测试，
文档里「E2E 49 条」也就这么写了很久（实跑从来是 48）。所以把计数抽成 `e2eItCount()`
给门与文档共用，**E2E 条数口径随之 49 → 48**，并给它自己补 4 条口径测试
（`tests/scripts/docs-check-claims.test.ts` 10 → 14 条）。用户可见行为零变化 ——
这条只影响"没测却不吭声"。

### 修 reminders E2E 的时钟依赖：跨午夜不再必红（2026-10-25）

`tests/e2e/reminders.spec.ts` 里「刷新不再弹」这条断言，**只要整条用例跨过本地午夜就必红**：
种子在每次 document 加载用 `new Date()` 把倒数日种成「今天」，而去重集合按天记
（`src/vue/useReminders.ts:98`，跨天即清空）—— 新的一天一来，种子又把倒数日种成"新今天"，
横幅照常再弹，断言自然失败。

**这不是产品缺陷**（每天提醒一次本来就是对的行为），红的是**用例**：它把"现在几点"吃进了判据。
实测证据：PR #162（docs-only）的 pull_request run 跑在 **UTC 00:00:02** 时红在这条断言，
而同一提交的 push run 午夜前跑完全绿 —— 这种红最容易被当成环境抖动，重跑一次就糊过去了。

- 修法：在 `evaluateOnNewDocument` 里把 `Date` 钉在本地 2026-10-24 10:00（既不在午夜边上，
  也不落进任何默认静默时段），带参构造 / `parse` / `UTC` / `prototype` 全部透传真 `Date`；
  只钉 `Date`、不钉定时器（后者走单调时钟，钉死会让所有 `waitFor*` 一起僵住）。
- **判据一条没放宽**：横幅照样要出现、点「知道了」照样要收起、刷新后照样不许再弹。
- 另加一条**自证判据**：`Date.now()` 必须等于冻结时刻 —— 冻结没生效就红，
  否则整段替换只是装饰，去重断言仍在看运气。
- 两处变异抽查都红在**目标断言**上：抹掉 `modulo.reminders.v1` ⇒「同一天不重复提醒」红；
  不替换 `window.Date` ⇒「时钟没钉住」红。

用户可见行为零变化 —— 改的是测试怎么取时间，不是应用怎么提醒。

## 0.8.5（2026-10-23）—— 安装包修复：4 个 sherpa DLL 打进包，装完能起来

### 安装包不再缺 DLL —— v0.8.4 的致命缺陷（本机探针抓到）

v0.8.4 的 NSIS 安装包装完只有一个 `modulo.exe` + `uninstall.exe`，而 exe **静态依赖** sherpa 的
4 个运行时 DLL —— 用户装完双击就是 `0xC0000135`（DLL 未找到），应用根本起不来。这个问题从
ASR / 会议（Phase 3）进来之后一直存在，`0.8.2` / `0.8.3` / `0.8.4` 的安装包大概率都中招
（0.8.1 早于 ASR，所以本机此前一直正常、把问题盖住了）。

- `bundle.resources` 把 4 个 DLL（`sherpa-onnx-c-api` / `sherpa-onnx-cxx-api` / `onnxruntime` /
  `onnxruntime_providers_shared`）映射到**安装根目录**（exe 同层）；两个出包 job 先把它们从
  `SHERPA_ONNX_LIB_DIR` 复制进 `src-tauri/sherpa-dlls/`（该目录已 gitignore）。
- **release job 新增「安装包内容门禁」**：用 7z 解包核对这 4 个 DLL，缺一个就红；**没装 7z 也红**
  （读不到就拒绝通过，不空跑）。
- 本机探针实测：缺 DLL 时 **0/2**；把 4 个 DLL 放到 exe 旁边后 **55/55**。
- 顺带修了探针自己的选择器：设置面板新增「提醒」开关后，按"第一个 checkbox"会点到提醒开关，
  托盘相关的三条检查连锁假红；改成按标签文字「收进托盘」定位。

**已随 0.8.5 发布**：安装包现在带这 4 个 DLL，本机在 CI 产物上探针 **55/55**。`0.8.2` / `0.8.3` /
`0.8.4` 的安装包仍然不可用（Release 资产 immutable，不能替换），npm 包与网页版不受影响。

这一版的重心**只有这一件事**（外加构建侧的两条门禁：安装包内容核对、发布点门禁在 push 上下文的修复）。

### App.vue 拆分①：四段零覆盖的编排逻辑抽成纯模块

970 行的 `src/App.vue`（全仓前端最大文件、混合 9 个关注点）开始拆。本批抽出四个纯模块并随
拆分进受测层（`GATED_VUE_MODULES` + 逐文件分支地板，全量套件实测下取整、棘轮只升不降）：

- `vue/undoRouting.ts`：撤销/重做该动哪份历史、按什么顺序试（编辑态恒撤版面、工作台态谁近
  谁先、平手算内容近、redo 跟 `lastUndoKind` 不跟时间戳）。只做决策不做执行。
- `vue/editTransaction.ts`：编辑事务脏判定与「N 处改动」——按版面差异数，不按历史步数。
- `vue/stageGeometry.ts`：脱离浮窗的几何换算（三处下限硬编码，逐字保留原表达式）。
- `vue/keyboard.ts` 追加 `appKeyIntent`：Esc 七层级联 + Ctrl+K / Ctrl+Z / Ctrl+Y 全局键。
  `editorEscape` 是 thunk —— 问到编辑器那层才问，早问会把编辑器本来能吃掉的 Esc 提前判死。

三条新模块分支覆盖全量实测 100%（12/12、18/18、4/4）后锁满；keyboard.ts 追加 27 条断言后
仍 72/72 = 100%。App.vue 接入**行为逐字等价**，其中保真修复一处：原代码编辑态分支是无条件
`store.undo()`/`redo()`（不查 `canUndo`），引擎对空栈是 no-op，可观察差异只剩 `lastUndoKind`
的赋值照旧发生 —— 而它决定之后重做的偏好，已恢复原语义。

单测 1560 → 1593 条（100 → 103 个文件）。

### App.vue 拆分②：编辑事务 / 命令总线 / 全局键三个 composable

970 行的 App.vue 再瘦一圈：三组「持有 ref + 副作用」的胶水各自成 composable，随拆分进受测层（分支地板按全量套件实测回填、锁满）：

- `vue/useEditTransaction.ts`（分支 8/8）：快照 / 保存 / 取消 / 还原的状态机。钉住的口径包括「取消本身可撤销」（`store.restore` 压历史，undo 能把放弃的改动找回来，不会把历史撕开洞）与「保存刷新基线」。
- `vue/useAppCommands.ts`（0/0，纯直线）：**只创建总线、不 provide**（provide 是组件级动作，留在 App.vue 调用点）。5 条宿主拦截（`edit.save` / `layout.fit` / `layout.compact` / `view.edit` / `view.workbench`）的接线逐条钉住，顺带钉了总线语义：`when` 先查、拦截优先于命令表 effect。
- `vue/useGlobalKeys.ts`（18/18）：Esc 七层 + Ctrl+K / Ctrl+Z / Ctrl+Y 的装配。`editorEscape` 是 thunk——问到编辑器那层才问；输入控件里的撤销/重做放行。

两件顺手清掉的：App.vue 里与 `keyboard.ts` 的 `isEditableTarget` 重复的本地 `isEditable` 删除（分步 ④ 提前完成）；`onGlobalKey` 的参数类型对齐 `KeyLike` 结构类型（单测不起 DOM，与 keyboard.test.ts 同思路）。

单测 1593 → 1620 条（103 → 106 个文件）；JS 483.31 → 484.21 kB。

### App.vue 拆分③：顶栏搬进 AppToolbar.vue（对用户不可见）

`src/App.vue` **913 → 609 行**：顶栏 100 行模板连同它**自己的 scoped 样式**（26 个只服务顶栏的
class，含窄屏 992 / 752 两条 media）搬进新组件 `src/vue/components/AppToolbar.vue`（413 行：
script 53 / template 100 / style 258）。App.vue 的 `<style scoped>` 从 404 行降到 149 行，
剩下的只有取消确认框与主区。

- 组件只做「展示 + 转发」：13 个 props 读 App 的 ref、10 个 emits 写回 App，自身零状态
  （⑤ 清掉那个只为死表达式而存在的 prop 之后是 12 个，见下一条）。
- **DOM 逐字不变**：class / role / aria-* / title 文案一个字母没动（`git show HEAD:src/App.vue`
  的顶栏逐行比对过），只把 `view = 'workbench'` 这类直接赋值换成 emit。E2E 本机实跑 **48 条
  / 11 文件全绿**。CSS 总字节 **143.21 kB 不变** —— 样式只是换了文件，既没漏也没重。
- 拆分新引入的一处映射单独成模块并配断言：顶栏只发动作名 `arrange`，App 按名字取执行体 ——
  接错了**不报类型错**（两边都是 `() => void`），而 E2E 里只有整理 / 撑满 / 紧凑三条真点了
  下拉，收紧与行重排此前无人点。新 `vue/arrangeActions.ts`（29 行纯查表）进受测层锁 100，
  `tests/vue/arrangeActions.test.ts` 7 条逐名钉住「取到自己那一个且不碰别的」。
- 顶栏 L434 那个死表达式 `:disabled="!store.canUndo.value && false"` **原样搬**进 `storeCanUndo`
  prop，清理留给下一步单独提交（只删绑定，绝不改成 `!canUndo` —— 那会把「整理」从恒可用
  变成按历史可用，是行为变更）。**该清理已在下面的拆分⑤ 里落地。**

单测 1624 → 1631 条（107 → 108 个文件）；受测层分支覆盖 95.17 → 95.16%；JS 484.21 → 485.67 kB。

### App.vue 拆分⑤：删掉「整理」上那个恒假绑定（对用户不可见）

顶栏「排布 → 整理」那枚 menuitem 上原来挂着一个 `:disabled="!store.canUndo.value && false"` ——
`&& false` 让它恒为假，也就是**从来就没生效过**（「整理」一直是恒可用的）。这一笔只删这个绑定，
连同只为它而存在的 `storeCanUndo` prop（13 → 12 个 props）。

**没有顺手改成 `!canUndo`**：那会把「整理」从"恒可用"变成"没有可撤销历史就点不动"，
是行为变更，不是清理 —— 真要改，得单独立项、写明理由。

渲染上零变化：Vue 对 `:disabled="false"` 本来就不输出属性，所以删掉绑定与留一个恒假的绑定
产出的是同一份 HTML。守这条路径的是 E2E 里那条「点『排布』→ 点『整理』→ 版面聚拢、可一步撤销」。

`src/App.vue` 609 → 608 行；JS 485.67 → 485.54 kB（−0.13）；CSS 143.21 kB 不变；
单测仍是 1631 条 / 108 文件（这一笔不改测试），受测层分支覆盖不受影响（改的两个 `.vue`
都不在受测层 include 里）。

## 0.8.4（2026-10-22）—— 从工作台到值守面板：多实例、内容撤销、完整备份、提醒、迁移与网络单源

### 桌面壳里的股票卡现在能取到数了（CSP 漏了一个域名）

`packages/engine/src/stock.ts` 的行情接口是 `https://push2.eastmoney.com/api/qt/ulist.np/get`，
而 `src-tauri/tauri.conf.json` 里两条 CSP（`csp` 与 `devCsp`）的 `connect-src` **都没有这个域** ——
桌面壳里股票卡的取数被 CSP 实拦。网页版没有 CSP，所以这个 bug 一直没暴露，也没有任何人报过。
两条 `connect-src` 都补上了。

顺带把网络/超时的策略数字收敛到一个真源：仓根新增 `net-policy.json`，三侧同读它 ——
引擎与前端读生成产物 `packages/engine/src/netPolicy.generated.ts`，桌面壳 Rust 读
`src-tauri/src/net_policy.rs`（`include_str!` 同一份 JSON），CSP 的 `connect-src` 由同一份域名
清单生成（挂在 tauri 的 `beforeDevCommand` / `beforeBuildCommand` 上，幂等）。此前它们散在六处，
靠注释维系同源，已经出过两次事：

- `packages/engine/src/http.ts` 的注释写「响应上限与超时沿用 `net.rs`（1 MiB / **5s**）」，
  而 `src-tauri/src/net.rs` 实际是 **10s** —— 注释里的 5s 是谎言，现在它不再抄数字。
- `http.ts` 的 `MAX_HTTP_URL` 与 `watch.ts` 的 `MAX_URL` 各写 300、靠一行注释维系同源；
  `src/vue/useRemote.ts` / `useWeather.ts` / `useUpdateCheck.ts` 三处各手抄 `8000`；
  `ai/openai_compat.rs` 的 120s / 3s / 5s 三档只在 Rust 侧、前端没有对应口径。
- `net.rs` 的 1 MiB 与 `feeds.rs` 的 256 KiB **是有意差异，保留了两个名字**：feed 是用户订阅的
  第三方全文，一次刷新可能解析几十份，统一成同一个数会把峰值内存抬四倍。理由写进了
  `net-policy.json` 的 `notes` 与 `net_policy.rs`，并有一条单测钉住「feed < 网页且恰好 4 倍」。

新增 `scripts/net-policy-check.mjs`：45 项断言逐字比对「单源 ↔ 生成产物 ↔ Rust 四个消费点 ↔
两条 CSP」，任一漂移即红，已挂进 CI 的 `verify` job。**Rust 腿本机编不了**（GNU 缺 `dlltool.exe`、
MSVC 的 `link.exe` 被 Git Bash 的 coreutils `link` 抢到），那半以 CI 的桌面壳 job 为准；
「股票卡在桌面壳里真的取到数」这条没有真机冒烟，钉住它的是 CSP 字符串上的逐字断言。

### 内容改动不再"每敲一个字写一次盘"（写入防抖）

此前 `cardData` 上的每一笔改动（每一个字符）都会把**整份**内容序列化写盘 —— 一段长输入就是几十次
整份 JSON 写，桌面壳还要排队走异步写文件。现在：

- 300ms 的合并窗口：窗口内的连续改动只落盘一次，落的是最后一次的状态。
- **不丢字**：`pagehide` / `beforeunload` 时把待写的那一笔立刻冲刷；"输入后立刻刷新"有 E2E 专门盯着
  （输入后**不等待**直接 reload，文本必须还在）。
- 暴露 `flush()`：调用方需要"立刻落盘"（测试、导出前）时不必等窗口。

**边界**：界面上的即时反馈不受影响（渲染读的是内存状态）；防抖只改变落盘频率。
拖拽版面本来就在 `pointerup` 提交一次，不在这条改动里。
### 备份面板的「列出与一键恢复」有 E2E 了（对用户不可见）

自动备份的恢复是破坏性动作，而它此前只有胶水层单测和本机手动验证 ——「设置面板列出并可一键恢复」这半条在真实浏览器里从没被自动跑过。这次补上 `tests/e2e/backup.spec.ts` 5 条，全部走桌面壳桩：

- **启动建基线，开面板就看得见**：全程不点「刷新列表」—— 钉住的正是 P0-③ 修掉的「面板不在挂载时刷新」。
- **「立即备份」经 IPC 落盘**：索引与槽都断言真的过了 `write_doc`，不只是改了内存镜像（重启读不读得到取决于这一步）。
- **恢复全链读盘不读界面**：确认块把「几个模块 / 几条待办 / 有没有便签 / 哪一版导出」摆出来再问一次；确认后数据回到备份时点（断言读盘，界面可以显示旧值而盘上是新值）；恢复前自动留的现场存的是**改过的那份**，不是备份状态。
- **取消是真的取消**：盘上数据字节级不变、索引不偷偷多一份 pre-restore。
- **索引在、槽不在**：明确提示「读不出来、没有改动任何东西」，不进确认块。

E2E 43 → **48** 条；前端单测 1544 条 / 97 文件不变（E2E 不在单测套件），产品代码一行未改。**零扩桩**：桌面桩的 `read_doc`/`write_doc` 与 `__TAURI_INTERNALS__` 自 2026-10-17 会议历史那批起就供上了，Spec 里「补它要先扩桩」那句已随之勘误。

### 数据升级终于有了一条有退路的路（P0-⑤ 迁移框架）

此前版面的迁移函数每次读盘都跑，但**结果从不落盘**：每次启动重迁一遍；更要命的是将来删掉一条旧步骤后，老数据就再也读不出来。方案册与卡片内容连迁移入口都没有，迁移前也没有任何快照。这次补上：

- **`migrateWith(raw, table, to)`**（引擎）：迁移表由调用方给，版面仍用原来那张 `MIGRATIONS`；
  方案册 / 卡片内容各有独立版本线（当前都是 1，表为空 —— 加第一条迁移时填一行就行）。
- **启动前统一迁移并写回**（`src/vue/migrate.ts`）：在**任何 store 读盘之前**跑，
  迁完立刻写回，不再每次启动重迁。
- **写入前留现场**：原样 JSON 一次快照到 `modulo.migration.backup.v1`（**最多留最近 3 次**），
  快照写不出去就**不迁移** —— 没有退路的改写一次都不做。快照键已登记进 `DATA_KEYS`
  （桌面 `get` 只读启动 hydrate 的镜像，漏登记 = 退路写了却读不回）。
- **失败不毁原件**：迁移函数抛错 / 某个 key 写失败 / JSON 坏了，原件都原样留着，
  失败写进界面提示；某个 key 写失败不影响其余 key 迁移。
- 迁移提示第一次接到界面上（此前 `store.warnings` 根本没渲染）。

**顺手修掉一个真缺陷**：`migrate()` 的注释写着"**不抛**：任何一步出错都停在已经升到的版本"，
但代码里 `step(cur)` 没有 try/catch —— 一条迁移函数抛错会一路击穿 `parseLayout`，
在启动路径上就是白屏。现在按注释兑现，并有单测钉住。

**没做的**：当前**没有任何跨版本数据**，所以生产计划对 v1 数据是空操作（单测钉住"不重写、不留快照"）；
方案册 / 卡片内容的迁移表还是空的。快照目前只落盘、没有"一键回滚"按钮 —— 现场在桌面数据目录里，
真需要回滚时手工拷回即可；做 UI 要等真有迁移再定形状。

### 到"今天"的事会提醒你了（P0-④ 阶段 1）

在此之前整个应用**没有任何通知能力**：倒数日到站、生日当天、习惯断签，全都只能靠用户自己想起来去看一眼。
这一阶段先把"什么时候该提醒"这件事做对，并且让它真的被人看见：

- 新 `src/vue/reminders.ts`：纯判定层，`now` 注入 —— 三条规则：**倒数日就是今天**、**生日就是今天**
  （闰日生日在平年落到 2/28，跟着引擎走，不自己再判一次）、**习惯过了设定时刻还没打卡**。
  **不做待办到期提醒**：`Todo` 没有截止日期字段，编一个不存在的字段比不做更糟。
- 新 `src/vue/useReminders.ts`：每分钟对一次表；同一件事**一天只提醒一次**（稳定 key + 当日已提醒表，
  跟着盘走）；**静默时段**只压投递、不压事实 —— 静默结束后同一天内补弹。
  **默认不静默**（起止相同 = 关闭）：静默一旦跨午夜，那一天的提醒就再也不会补 ——
  对"生日/倒数日就是今天"这类事件等于静默吞掉，所以这一版宁可默认响，让用户自己选清静。
- 到点后在顶栏下方出一条**提醒横幅**（可「知道了」收起）。窗口开着时这条比系统通知更不打扰。
- 设置里新增「提醒」一节：总开关、静默起止、「习惯提醒从几点开始」；设置只存本机，**不进备份**
  （同 §7 的取舍：偏好换机器重选一次即可）。
- 一处容易踩的坑已按纪律处理：提醒的设置与"今天提醒过哪些"存在 `modulo.reminders.v1`，
  **已登记进 `DATA_KEYS`** —— 桌面适配器只读启动时 hydrate 的内存镜像，漏登记不会报错，
  症状是"每分钟重复弹同一条"（P0-③ 在自动备份上踩过同形状的坑），有一条跑全链的用例钉着。

**阶段 2（2026-10-21）：系统通知也发了**。桌面壳接 `tauri-plugin-notification`（Cargo + npm +
capabilities 的 `notification:default`），窗口不在前台时也能看到。权限被拒、插件加载失败、
发送抛错一律静默降级 —— 应用内横幅仍在，通知坏了不该让提醒本身消失。设置里多一个开关
（默认开，只桌面可见）。

**一件做不到的事，写清楚**：**"点通知回到对应卡"在 Windows 上做不到** —— 插件文档写明交互式
action（能回传"点了哪一条"）只有移动端有；这里没有深链，点通知只有系统默认的"把应用带到前台"。
要真深链得自己做 Toast COM 激活或换通道，属于另一笔。另外**开发态** Toast 显示的是
`powershell.exe` 的身份与图标，装成安装包后才显示 Modulo（插件文档原话）。
### 更新检查这层补上了测试：发请求、存缓存、摆状态、归还句柄（对用户不可见）

`useUpdateCheck.ts` 是更新链的**胶水半层**：桌面端走 `tauri-plugin-updater` 读 `latest.json`、
按内嵌的 minisign 公钥验签、拉起 NSIS 静默升级；网页版问 GitHub Releases，只显示「有新版」。
发请求、按一小时 TTL 存缓存、把 `idle / checking / found / downloading / downloaded /
installing / failed / current` 摆给界面、用完把后端句柄还回去 —— 这 161 → 162 行（F-07 切到单源超时常量后多一行 import）此前
**一条断言都没有**，也不在受测层里。引擎那半（比版本 / 解析 Release / 进度累加）早有 `tests/engine/update.test.ts`
135 行兜底，而会出错的那一半恰恰是没测的这半：离线、403、端点或公钥配错、验签失败，
全是常态不是例外。

- 新增 `tests/vue/useUpdateCheck.test.ts` **22 条**，网页版与桌面壳两条路都覆盖：三条克制
  （建出来不发请求 / 一小时内命中缓存 / 只有 `force` 才联网）、失败的三种形状（HTTP 非 2xx /
  网络抛错 / 8 秒自断，都落 `failed` 且不抛）、缓存的三种坏法（JSON 坏 / 缺 `url` /
  缺时间戳 —— 最后这条堵死「写一次就永远命中、再也查不到新版」）、三态下重复点击被忽略、
  桌面端 `check()` 返 null / 返句柄 / 抛错三条路、下载进度累加与验签失败、无句柄时下载与
  安装是 no-op、设置页卸载时归还后端句柄。
- **实测 100% 语句 / 分支 / 函数 / 行**，随补测进入受测层并锁满 100 —— 这个文件里没有一条
  「按契约不可达」的分支，留余量没理由。单测 1522 → 1544 条、文件 96 → 97 个，受测层分支覆盖
  94.94% → **95.01%**。
- **产品代码一行未改**：补的是断言，不是行为，JS / CSS 体积不变。

### 备份终于能保住全部内容了，而且会自己留快照（P0-③）

备份包一直是**全的**（`buildBackup` 导出整份 `CardData`），但**恢复是残的**：
`confirmRestore` 只回填便签 / 待办 / 速记 / 倒数日四个字段。也就是说记账、四象限、习惯、生日、
链接、订阅、自选、自定卡……全都静默丢失 —— 用户以为"备份过了"，真出事时只回得来四个字段。
这比没有备份更危险，因为它给了虚假的安全感。

- **整份回填**：新 `applyCardData()` —— 先过一遍清洗（`sanitizeCardData`），再**逐键深拷贝**赋回
  同一个 reactive 对象（组件注入的是同一个引用，不会重挂；深拷贝避免备份与现场共享数组引用）。
  恢复后的提示改成逐项报数（待办 / 速记 / 记账笔数），用户能核对上。
- **备份格式升到 v2**：包里新增**设置段**（皮肤 / 明暗 / 密度 + 上次选的模板），恢复后"看起来一样"。
  刻意不收的也写清楚了：`shell.v1`（全局快捷键要在 Rust 侧重新注册，写进去不等于生效，
  只会制造"看起来恢复了"的假象）、AI 设置（含密钥，**密钥永不入包**）、截图 / 会议 / AI 历史
  （体积与隐私）。v1 老包照旧可导入，只是没有设置段。
- **自动备份**：环形 **7 份**，触发点是"每日首次启动 / 恢复动作之前 / 应用版本变化后的首次启动"。
  恢复前那份是关键 —— 用户点下"恢复"就覆盖了现场，那份快照是他唯一的反悔路径。
  只做桌面（网页版 `localStorage` 有配额，不适合放 7 份整包）；**不起定时器**，判定挂在"打开应用"
  这个动作上 —— 常驻心跳没人看，还多一个会漏的洞。
- **看得见**：设置里的备份区列出自动备份（时间 / 触发原因 / 大小 / 当时的应用版本）并支持一键恢复；
  写失败不阻塞启动，但列表与提示会说明。旧实现这里有个真 bug：面板挂载时不刷新列表，
  刚生成的自动备份要等用户手动点一次"刷新"才出现。
- **一个静默失效的坑**（实现时抓到，不是假设）：桌面存储适配器是"启动时按 `DATA_KEYS` 把文件
  hydrate 成内存镜像，之后 `get` 只读镜像"。自动备份的新键若不进那张表，**不会报错**，
  症状是"写得下去、重启读不到" —— 每次启动都以为没有备份，重建基线并把 7 份洗掉。
  索引与 7 个槽位已登记进表，并加了一条把整条链跑真的用例（写 → 落盘 → 按表重新 hydrate →
  列表还得有那份备份）；把两行键从表里删掉，该用例当场红。

**没做的**：截图 / 会议内容仍不在备份里（体积与隐私，需要单独设计"可选大项"）；
写入防抖仍是下一笔。

### 内容也能撤销了（P0-②）：删掉的待办、清空的便签，Ctrl+Z 能回来

此前撤销只覆盖**版面**（拖拽、缩放、增删卡），用户敲进去的字没有任何回退路径 ——
删掉一条待办、清空一段速记，撤不回来。对一个记录工具这是硬伤。

- 新 `src/vue/contentHistory.ts`：`CardData` 整份快照进环形历史（50 步），**一段连续输入
  合并成一步**（500ms 窗口）——打十个字不用按十次撤销。
- 两套历史各自独立，由 App 按"谁更近"路由：**布局编辑态 Ctrl+Z 仍撤版面**，
  **工作台态撤内容**；一边没得撤就退到另一边。输入框里保留浏览器原生撤销（不拦）。
- 顶栏的撤销/重做按钮改为"撤销上一步"，可用状态按两套历史合并判断。
- 回填是整份覆盖但**保留顶层 reactive 对象**（组件注入的是同一个对象，不会重挂）。

**没做的**：`cardData` 的写入防抖这次没动（深监听仍然每改必写盘）。撤销栈已经按窗口
合并了变更，但写盘频率与 E2E 的"输入后立刻刷新"有竞态，拆成单独一笔更安全。

### 同一张卡可以放第二张了（多开实例，阶段 1）

此前"自由编排"有个硬约束：一个模块只能有一张卡 —— 一个待办清单、一个时钟、一块看板。
现在同一个模块可以放多张，第二张起实例 id 用 `模块:2`/`模块:3`，版面条目多一个
`module` 字段记住归属；**旧存档、模板、单实例的形状逐字不变**（第一实例仍不写 `module`）。

- 引擎：`addItem` 支持 `instanceId`；新增 `moduleIdOf()` 并贯穿投影、校验、行折叠/展开、
  缩放、切形态、自动重排 —— 任何"拿条目查注册表"的地方都不再直接吃 `p.id`。
- 前端：模块库与「全部卡片」不再隐藏已放置的卡（菜单里标「已在版面」）；
  浮窗按实例 id 找回所属模块再渲染；网格用 `module` 选组件。
- **这一个阶段两个实例共享同一份内容**（两张待办卡 = 同一清单的两个视图）。
  按实例拆数据是下一阶段：`CardData` 目前是单例结构，拆分要连带卡组件取数方式与迁移一起改，
  验收判据已写进 `docs/design/FUNCTIONAL-SPEC.md` 的 F-01。

**没能一步到位的原因写在这里**：`CardData` 只有一个 `todos`/`sticky`/`ledger` 槽位，
卡组件靠 `inject(cardData)` 共享；"多张卡各自一份数据"不是加个字段能完成的，
它要改 54 张卡的取数路径与存储迁移 —— 硬塞进这一笔会把风险从"排版"扩散到"数据"。


### 备料时已记入的变化（0.8.4 切版前先记下的那批）

这一版从 0.8.3 之后累计的用户可见变化：

### 优化

- **卡组件改成按需加载**：54 张卡此前全部静态打包，而默认版面只用其中 4 张 ——
  现在除首屏那四张外，其余 50 张在你把它们放上画布（或换到带它们的版面）时才下载。
  首屏需要加载的 JS 从 434 kB 降到 273 kB（产物总量因此略增到 463 kB —— 多出来的是
  50 个按需分块各自的开销，它们不在首屏）。用户可见的变化：首屏更快，其余无差别
  （本地分块毫秒级到位；万一加载失败，卡片里会如实写一句，不会留一个空白格子）。

### 修复

- **加卡时会先闪一张空卡**：上面那条「按需加载」带来的副作用 —— 网速慢的时候，
  刚放上画布的那张卡先是空的（约 0.2 秒），才显示「加载中…」，再显示内容。空卡那一下
  看起来很像是没点上。现在把「空着」的窗口从 0.2 秒压到两帧以内，并在你把鼠标移到
  库里那一项（或按住准备拖）时就提前把这张卡的代码取回来，常见情况下内容直接到位、
  中间的「加载中…」不会出现。默认版面那四张卡不受影响。
- **几类卡片的内边距对不齐**：会议速记、窗口预览、连通性探测、系统监控、股票行情、RSS
  这六张卡的内容比别的卡更贴边（内边距上限 16px，其余卡是 18px）—— 是分批加卡时各自
  抄模板又改了一档。现已统一。大字时钟与天气的更大留白是刻意的，保持原样。
- **版本区的签名文案与政策页对齐**：上一笔把政策页按实况改成「未 Authenticode 签名、
  SignPath 申请尚未提交」，而应用内版本区（设置页 → 版本）还写着「申请进行中」——
  与那一笔在修的「声明与实貌漂移」是同一类缺陷，而且这处用户看得见。两处文案改为
  「尚未提交」，其余不动。

### 交付面（对用户不可见，但决定发出去的东西可不可验证）

- **签名状态基线纠偏**：此前的共识「v0.8.3 已 Authenticode 签名」不成立。2026-10-18
  从 Release 完整重下安装包（4 042 044 B，sha256 与 GitHub 资产 digest、
  `release-manifest.json` 三处一致后才验签），`Get-AuthenticodeSignature` = NotSigned，
  同机对照 `cmd.exe` = Valid（证明阴性结论归于产物而非命令失效）。政策页 / README /
  应用内 / §11.4 四处口径对齐；发布流程立第 5 条硬步骤 —— 对**发布资产**（不是本机
  `target/` 那颗，NSIS 打包会给 exe 打补丁、包内外字节不同）验 Authenticode 并与政策页
  Current status 比对，一致才放行；意外变成 Valid 而政策页仍写未签名 → 先改政策页再发布
  （防「签了却没人知道」）。
- **`docs:check` 新增「文件行数」维度**：`CanvasEditor.vue 834 → 677 行` 这类点名了文件的
  行数声明，以前没有任何机器核对（前端最大文件一路涨到 834 行也没红过）；现在实读文件数
  行数、按棘轮守，+4 条测试，射程经过变异抽查验证。
- **CanvasEditor 拆出 ModuleLibrary 与 BatchActionBar**：单文件 834 → 677 行，行为零改、
  E2E 零改 —— 本版唯一一处结构性改动，拆后行数由上面那枚新棘轮盯着。
- **`cardData.ts` 909 行拆成五份**（类型 / 清洗 / 两层共用的数值上限 / 示例内容 / store），
  行为零改、对外导出面逐字一致 —— 拆前它是全仓前端最大的文件，且没有任何行数棘轮管着。
  拆开才看见一处隐藏的「两份真相」：清洗层与 store 层各写了一份同样的数值上限，
  现在两处共读一份。**补用例时照出一个潜在缺陷**（手工点不出来，要同一毫秒内连加两条才会
  触发）：条目 id 是裸 `Date.now()`，撞号时改一条 / 删一条会连坐误伤无辜那条 —— 自定卡最
  明显，同毫秒加两张卡，改一张两张一起变。7 处 id 生成统一改成时间戳 + 随机后缀。
  清洗层与共享上限随拆分进受测层，并各自登记逐文件覆盖率地板（新进受测层的文件不会
  自动获得地板）。

## 0.8.3（2026-10-17）—— 会议速记接上历史半边

这一版从 0.8.2 之后累计的用户可见变化：

### 新增

- **会议速记的历史半边**：录完落盘的速记现在有了界面入口 —— 列表（按 今天 / 昨天 / 更早 分组，
  超过 50 场如实报数不静默截断；删除需两步确认）、详情（转写全文 + 时长/字数/句数）、
  摘要（接 `meeting_summarize`：存过摘要的直接展示，不摆一个不会重新生成的「重新生成」按钮）。
  `meeting_list / meeting_get / meeting_delete / meeting_summarize` 四个 Rust 命令此前在界面上
  零调用，本笔接通。

## 0.8.2（2026-10-17）—— 卡片到 54 种、命令面板与桌面浮窗、会议速记与截图，发布链补齐 provenance

这一版从 0.8.1 之后累计的用户可见变化，按面分一下：

- **卡面**：注册表到 **54 种卡** —— 新增网页取数（填接口显示那个数）、速达（常用程序/网页点一下就开）、
  自定卡（写一段 HTML 就是一张卡，沙箱内跑）、会议速记（本机采集 + 转写落盘）、窗口预览（桌面窗口缩略）。
- **交互**：`Ctrl+K` 命令面板（搜命令、找卡片、翻内容）；卡片可以**脱离工作台变成桌面浮窗**；
  行内一键按参数重排（每行 N 张 / 高 N 行，可撤销）；出厂版面按「降档对齐」重排；拖拽跟手（幽灵块不再每帧重排）。
- **可靠性**：网页版存不下数据时会明确告诉你，并给一份能救回来的备份；编辑器事务化（保存/取消/脏确认）；
  墨纸皮肤的卡边与浮起经过逐像素测量。
- **交付面**（对用户不可见，但决定"装到你机器上的那一个东西能不能被验证"）：引擎包 `@levango7/engine`
  的 npm 发布链接上凭据并开始随 `v*` tag 走；`docs:check` 新增「线上产物」「认领数字的整位数」等维度；
  协调板多了会红的「机器资源撞车」判据；发布点门禁验 tag ruleset / 资产字节 / 出处台账。
- **安全边界**：网页监控的保留网段判据两侧对齐（引擎与 Rust 同一套），`calc` 深层嵌套上限、
  base64 输入上限等收口。

### 门禁变异抽查抓到的三处收口（对用户不可见，改的全是门禁自己）

2026-10-16 对 `master`（`727be2b`）现有门禁做了一轮变异抽查 —— 每刀注入必然失败样本、只看退出码、
跑完按 sha256 还原对账。**射程结论是好的**：`docs:check` 11 个数字维 + 版本号七处同源、`lockfile-registry`、
`engine-package`、coord-gate 判据 2/4、发布点门禁（无 token 拒绝判绿 + 台账 digest 篡改报「字节变了」）
全部当场红得可归因。**坏消息是三处门的形状有问题**，这一笔修的就是这三处：

1. **认领数字的正则未锚定 ⇒ 多一位的错值判绿**。真值 54 时 `(?:\*\*)?54(?:\*\*)?\s*种卡`
   对「**154 种卡**」返回匹配 —— 少一位/多一位这类**慢性漂移**整个在射程外，而那正是这道门本来看住的东西。
   现场证据是我自己撞出来的：伪造行写「CI 99994 个 job」（真值 4）时那一维没被归因。
   现在 6 条 `re` 型规则（单测条数 / 文件数 / E2E / 卡数 / CI job / Rust 条数）统一走
   `scripts/docs-check-claims.mjs` 的 `claimRe()`，数字左侧加 `(?<!\d)`；右侧不需要 ——
   「540 种卡」在真值 54 时本来就匹配不上（实测确认）。新增 6 条测试钉住整位数，含一条
   「同一判据在真值与真值 +1 上必须一个 0 一个 1」的射程自证。
2. **任何一条单测红都会把 `docs:check` 崩成一段 Node 堆栈**。`unitFacts` 用 `execSync` 取 vitest 的
   json 报告，vitest 非零就抛出去 ⇒ CI 日志里既看不到是哪条测试红，也把「文档数字漂」与
   「单测本身红」压成同一个 exit 1。现在接住它、读同一份 json（失败时报告通常仍然落盘）、
   打印最多 10 条 `文件 :: 标题（ms）`，并明说「数字核对无从谈起」。
   注入一条故意红的测试实测：新输出指名到 `tests\scripts\…:: 这条故意红`，堆栈 0 处。
3. **`tests/release/engine-package.test.ts` 的目录扫描测试是时序敏感型假红**。本机全量跑 **2 红 / 3 跑**，
   红那次耗时 **5781 ms** 撞默认 `testTimeout` 5000（同文件另几条 2.6–38 ms、全表第二慢 1346 ms）；
   单独跑 3/3 绿（含 `--coverage`）；CI 侧分母 = 最近 **29 个执行过 `verify` 的 run**、其中 4 个 verify 失败、
   **0 次同型红** ⇒ 本机 Node 26 + Windows 特有。**改的是那条测试的时间预算（20s），不是它的断言** ——
   全局放宽会把真卡住的测试一起放过去，那等于把门的铰链拆了。

**没抽到的**（如实记，别当成"都验过了"）：`桌面壳` 的 fmt/clippy/Rust 三条（本机 cargo 缺 dlltool）、
`ci.yml` 里 sherpa-onnx 的 sha256 那步（pwsh + runner，本机只能复刻片段、证据强度不够，留给 CI 的失败样本）、
`drag:budget`、`typecheck`、`latest.json` 的 `signedVersion` 自检。

### 「当前线上发布产物」这一句改由机器对着台账核（对用户不可见，改的是文档门禁）

`docs/ARCHITECTURE.md` §11.4 那句「当前线上发布产物是 `Modulo_x.y.z_x64-setup.exe`（sha256 …）」是**对外承诺**，
而它在线上已经 0.8.1 的情况下停在 0.7.0 **好几版**，没有任何机器报过 —— `docs:check` 只核 `<!-- facts -->`
行里"实跑出来的数"，产物口径从来不属于任何一个维度：它不是跑出来的，是发版时从 GitHub 抄回来的。
2026-10-15 那次是**人**改对的（见 §11.4 与协调板 12:50 那行），所以这一笔把它接进同一套机制，期望值不写在文档里。

- 新增 `scripts/release-artifact-facts.mjs`：从 `release-manifest.json` 台账取"当前线上"那一条 ——
  **按 semver 三段数字取最大并跳过 draft**（台账的键序与 npm 的 `dist-tags` 都不是这件事的定义），
  再按**存在式**核对文档那一行：行里必须出现台账认定的安装包名；行里若认领了 sha256
  （完整 64 位 / `前缀…后缀` / 只给头的 `sha256 前缀…` 三种写法都算认领），**至少一条**要对得上。
- `docs-check.mjs` 多一条 `线上产物` 规则，§11.4 那一行挂上 `<!-- facts -->`。链条因此是
  **文档 ⇐ 台账 ⇐ 线上**：台账那半边早已由 `release-manifest.mjs` 与 GitHub 真实资产
  （tag / 资产 digest / immutability）对过账，现在文档这半边接上。发新版而忘了改文档，`docs:check` 当场红。
- 为什么是"存在式"而不是"行里每个版本都要对"：那一行同时合法地留着 0.7.0 / 0.4.0 / 0.1.0 的**历史**记录，
  把留档当现状去比就是误报，而一条会误报的门最后会被绕过。
- **没覆盖到的写清楚**：`3 035 916 字节` 这个**字节数**不在本门射程 —— 台账只存 `assets{name: digest}`、
  没有 size 字段。给台账加一列属于另一条门禁的 schema，不该在这笔里顺手改。
- 测试：`tests/scripts/release-artifact-facts.test.ts` 21 条（单测 1269 → 1290、文件 82 → 83）。
  判成败只看退出码，并要求子进程 `status` 非 null（被信号杀掉不等于通过）。
  其中一条**把名字核对单独隔离**（名字旧、哈希却是新的）：只测"名字与哈希一起旧"的话，
  把名字核对整条放宽也不会让任何断言变红。另有两条**射程自证** —— 标记行里必须确实有一行提到
  台账认定的当前安装包（否则这一维等于零射程），以及"拿仓库真台账核真那一行必须过"（门上线时现场就是绿的）。
- 变异验证 7/7 全被抓到（放宽安装包名核对 / 哈希恒算对 / 台账取不到就说通过 / 不认只给头的哈希写法 /
  不跳过 draft / semver 排序方向反了 / 不剥 `sha256:` 前缀），每刀还原后与开局 sha256 对账。
  基线（未变异）21 条全绿 —— 没有这一条，"7 刀都被抓到"是空的。

### 协调板多了一条会红的门：机器资源撞车（对用户不可见，改的是协作工具）

板上原有的「作业面登记」串行化的是**文件**，但多个 agent 在同一台机器上还会撞**文件之外**的东西。
这一笔给 `scripts/coord-gate.mjs` 加了判据 5，并新增一节「机器资源认领」表，动机是三条实测：

- `HKCU\Software\Modulo\Modulo` 记着 NSIS 的安装目录，而**卸载器不清这条** —— 一次
  `/D=<临时目录>` 的试验装会传染给后一次「默认安装」，把应用和开始菜单快捷方式一起放进 `%TEMP%`，
  那里随时会被系统回收。
- 探针的 CDP 默认口 `:9223` 被本机另一个应用占着（PID 21624），旧判据「能连上就算我的」
  于是**连到了别人的页面**还看不出来。现在的判据是端口↔PID↔命令行，且只在 Windows 本机核对，
  CI 上如实打印「跳过」而**绝不报「空闲」**。
- 驱动真二进制跑 UI 的那一轮改写了 `%APPDATA%\app.modulo` 里**用户自己的**皮肤与待办 ——
  探针只兜住 `appearance` 一个文件。这类资源现在必须先认领再动。

判据形状四种：两条新鲜认领同一条资源 → 红；把钉死在配置里的资源（`port:1430` 同时写在
vite、`devUrl` 与 devCSP 三处）登记成可各用各的 → 红；认领挂过 24 小时 → 降级为警告并退出比对
（免得一条没人关的行永久锁住这台机器上的资源）；**整张表被删 → 报警**，因为缺表时这条判据
一行都不跑，它的绿和「没人撞车」是同一种输出 —— 而「门禁脚本存在 ≠ 门禁在跑」这个坑本仓踩过。
配套 20 条测试（`tests/scripts/coord-gate-resources.test.ts`，在子进程里跑这道门自己，
逐条做过变异验证）。产品代码一行未改。

### 新增一张卡：自定卡 —— 写一段 HTML 就是一张卡（52 种卡）

「添加卡片」里多了一张**自定卡**：在卡上直接写一段 HTML（`<style>`、`<script>` 都行），
保存后它就渲染出来。适合做只属于你的小面板：一段自算的统计、一个自画的图示、
一个从公开接口取数的小工具……

**它跑在沙箱里**：片段在独立的浏览器安全边界内运行 —— 实测**读不到应用的任何数据**
（页面 DOM、本地存储、cookie 全是拒绝状态），只能把画面画出来，并向卡片送一条提示
（比如"刷新完了"）。换句话说：**沙箱保证它动不了应用数据，但拦不住它联网或占 CPU** ——
所以它的信任级别是"你愿意在浏览器里打开的一个文件"，只放你自己写的或你信得过的片段。

一个片段最大 16 KB，最多 8 张；片段跟着备份一起走。

### 新增一张卡：速达 —— 常用程序 / 网页收成"点一下就开"（51 种卡）

「添加卡片」里多了一张**速达**：把常用的程序路径（`C:\…\app.exe`）、网页链接收进来，
点一下就用系统默认方式打开 —— 桌面壳里等价于双击。可以删、可以改名，名单跟着备份走。

**它只收两种东西**：http(s) 链接和**绝对路径**。裸命令名（`explorer.exe` 这种）会被
拒掉并说明原因 —— 否则这张卡就成了"执行任意命令"的入口。需要管理员权限的程序**由
系统弹 UAC**，我们不代劳静默提权。网页版没有本机打开能力，会如实说明"只列不打开"。

（剪贴板历史这次没做：它要新的系统模块和一整套浮窗行为，体量比速达大一档，不做半成品。）

### 新增一张卡：网页取数 —— 填个接口，卡上显示那个数（50 种卡）

「添加卡片」里多了一张**网页取数**：填一个 https 接口地址、选刷新频率、写清楚要哪个
字段（如 `rates.USD` 或 `data[0].price`），宿主负责抓取并把那个数显示成大数字 ——
不用写代码，就能把任意公开 JSON 接口变成工作台的一张小卡（热搜条、汇率、股价、
服务状态）。响应是列表的（每个热搜一条）会自动排成列表。

几条边界是刻意的：**只支持 https，且不能指向本机/内网**（与网页监控同一套边界，
输入端就会拦下并说明）；**只认 JSON、不猜 HTML**。网页版先试直接取，被浏览器跨域挡
住时会如实说「需要桌面壳」，桌面壳则走既有的取数通道。

数据分层照旧：**你填的接口名单跟着备份走；取回来的数据只是显示，不进备份、不落盘**。

### Ctrl+K 命令面板：一个入口搜命令、找卡片、翻内容

按 `Ctrl+K`（任何地方都能开）唤出面板：

- **命令**：整理/撑满/换形态/锁定/脱离浮窗/切视图……每一条都写着它做什么；
  用不了的那些**留在原地并写明原因**（"版面上还没有行"），而不是消失。
  每条命令的可用性与执行都和键盘、顶栏走同一份定义 —— 菜单里灰色的时候，键也按不动；
- **卡片**：输名字直接定位到那张卡（会切到布局编辑并把它闪一下）；
- **内容**：搜你写下的字 —— 便签、待办、四象限、速记、链接、命令速查、订阅、自选、生日，
  结果标明来自哪张卡。

顺带把散在三处的键盘/按钮/编辑器动作收回一条命令总线：**每条命令的执行都是
一步可撤销的历史**（"执行 → Ctrl+Z 复原"对全部可撤销命令逐条有测试）。

### 卡片能脱离工作台，变成桌面浮窗（桌面壳）

工作台的卡片悬停时右上角多了一枚「脱离」键：点它，卡片从版面消失、变成桌面上一个
无边框置顶小窗 —— 主窗最小化它还在，位置和大小随你拖，**关掉小窗（或按 Esc）卡片
就回到工作台原来的位置**。重启应用时，上次还浮着的卡片会自动回来。

浮窗里渲染的就是卡片本身（不是网页截图或 iframe），所以观感和主窗完全一致。
网页版没有桌面窗口，这个入口不出现，其余功能不受影响。

### 网页版存不了数据时会明确告诉你（并给一份能救回来的备份）

以前网页版在存储写失败（浏览器配额满、隐私模式限制）时**一声不吭**：改动只留在内存里，
刷新就丢。现在和桌面版一样顶出提示条，条上带一枚「立刻下载备份」——  先把当前内容存成
文件，再谈别的。写恢复后提示自动消失。

（桌面版一直是这个行为；缺的是网页版这一半。）

### 待办清单的删除 × 更好点中；输入框补上朗读名

待办条目的删除键视觉上只有 18×13 像素，手指几乎点不中 —— 命中区扩到约 31×25（不越到
相邻条目），悬停观感不变；朗读器现在会念出「删除待办：<条目内容>」而不只是一个「删除」。
「添加待办」输入框与便签文本框也补上了显式名称（占位文字不算）。

### 工作台只管用，布局编辑管事 —— 编辑器有了保存 / 取消

按「工作台=使用+微调，布局编辑=增删改」重新分工：

- **编辑器事务化**：进「布局编辑」后，顶栏出现 `取消 / 保存`（改过东西时保存键带一枚
  改动计数徽标）。**保存**=确认并退出；**取消**=有改动先问一句「放弃这次编辑？」，
  确认才全部还原 —— 还原本身也是一步历史，Ctrl+Z 能把放弃的改动找回来。
  按 Esc、点「工作台」tab 与点「取消」是同一条路径，事务不会被 tab 切换绕开。
- **「添加卡片」收进布局编辑**：顶栏的那枚主按钮移除；编辑器模块库头部新增
  「＋ 全部卡片」，按分组列出所有还没放置的卡（点一下落到第一个空位）。
  模块库本身仍是"拖进画布"的入口，两者共用同一份"还没放置"清单与同一条落位路径。
- **删除只在编辑器里**：工作台是看版面与微调的地方，不摆设删除键。

### 墨纸皮肤：卡片浮在底布上（底布压暖 + 垫高落影 + 顶边高光）

上一笔把卡片的**边线**补明白后，墨纸仍然是"白纸平铺在白纸桌上"——卡面纯白对页底
只差 2 级亮度、零落影，层次出不来。这一笔跟柔光皮肤"浮起"的语言同源、换成纸的版本：

- **底布一侧压暖压深**（`#f7f7f5 → #f2f2ed`，卡面保持纯白）——层次做在桌面而不是纸上
- **双层垫高落影**（近距接触影 + 中距扩散影，比柔光更重一档：纸要更用力才"离桌"）
- **顶边 1px 白高光**（纸边受光；暗色收弱成一层很淡的受光，不然像一条白线）
- 暗色同修：底布 `#0e0f11 → #0c0d0f`、卡面 `#17181b → #191a1e`、落影加重

卡面对底布亮度差 1.07 → **1.12**（暗色 1.06 → 1.12），卡边对新页底 1.39:1 / 对白卡
1.56:1（仍在上一笔定的目标档内）；亮/暗整板截图验收过。

### 墨纸皮肤的卡片边框线改为看得见（逐像素测量定值）

墨纸皮肤下卡片的 1px 边线原先对页面底色只有 **1.13:1** 对比度 —— 白卡放在近白
页底上，边框约等于不存在（用户实拍反馈）。原因不是值填错，是三套皮肤的分层语言
不同：亮彩/柔光皮肤的卡靠"白边 + 厚落影"分层，浅边是**高光**；墨纸是平底色 + 硬边
+ 无落影的皮肤，分层只剩边线一条。新值经逐档像素测量选出：亮色 `--border-soft`
`#e6e6e2 → #cfcfc9`（对页底 **1.46:1**、对卡底 1.56:1），`--border-strong` 顺带上
抬到 `#c0c0b8` 保住两档序；暗色同病同修（`#26272b → #3a3b41`，对卡底 1.19 → **1.59:1**）。
受影响的是全仓 59 处边框/分隔线底料（卡边、卡内输入框、面板分隔……），墨纸下"所有
边界"从此同一深浅口径；亮/暗两主题整板截图验收过，无一显重。

### 拖拽跟手：幽灵块不再每帧重排版面

拖拽时跟着指针走的那个灰色标签块（`.ghost`）原来用 `left/top` 定位。`left/top` 是**布局属性**，
指针每动一次就重写一次 —— 于是**每一次指针移动都触发一次全量重排**：主线程每一帧都要把
`InvalidateLayout → UpdateTree → PrePaint → Paint → Layerize → Commit` 整条脏帧管线走一遍。
改成 `transform`（只影响合成，不碰布局；位置语义完全等价）之后，实测（1440×900 / 26 张卡 /
60 次指针移动，Chrome trace 计数，三轮逐字一致）：

- 布局次数 **62 → 6**（−90%）
- 重绘次数 **178 → 65**（−63%）
- 管线总耗时中位 **170.7ms → 121.6ms**（−29%）
- 每帧主线程 **2.85ms → 1.29ms**（占 60Hz 帧预算 17% → 8%；占 120Hz 34% → 16%）

**先把预期说清楚**：在 60Hz + 26 张卡的轻载下，改前也**没有真的掉帧**（§8 那条帧率门禁实测
`median=16.7ms / p95=16.7ms`，离它 18.2ms 的上限还有 1.5ms 余量）。这一笔买到的是**余量** ——
高刷屏、版面上卡更多、或机器较弱的时候才是直接可感的。它不该被描述成"修好了卡顿"。

**同笔接上一道计数型门禁**（`npm run drag:budget`，CI 的 verify job 在 E2E 之后跑）：
断言"每次指针移动触发的布局次数 ≤ 0.5"。原来那条帧率门禁量的是 60Hz 的**节拍**、不是**成本**
（只有成本逼近 16.7ms 才翻红，而这次退化让主线程从 2.85ms/帧 涨到 8ms/帧，它全程没反应），
且只看中位数、对"卡顿感"所在的尾部无感。新门禁改量 Blink 自己的计数器，数字确定性、跨机一致。
实测两端：每帧重排时 1.00 次/move（红）、修好后 0.05 次/move（绿）。

**顺带记两条"试过但没用"的负结果**，免得后面有人再走一遍：① 把 `onMove` 里两次
`getBoundingClientRect()` 合成一次（布局查询 1.95 → 1.00 次/move）、并加 rAF 合帧 —— **帧指标
毫无改善**，浏览器会缓存布局，该调用在 trace 里的自耗时只占 1.1%；② 把落点预览改成"绝对定位 +
transform"以走纯合成 —— **不值**，隐藏整个预览只让布局次数 6 → 3（它是**离散**的，60 次移动
只跨 6 格），为省这 3 次布局要把"格子 → 像素"的换算从 CSS 栅格搬进 JS 手算。

### 覆盖率门禁兑现它自己许下的承诺：逐文件棘轮

`vitest.config.ts` 里一直写着「以后往这几个文件加带分支而没测到的代码，CI 就该红 —— 处理方式
是补用例，不是调低阈值」。**那句话此前不成立**：`thresholds.branches: 90` 卡的是受测层的
**聚合值**（实测 94.12%），不是逐个文件。于是有 7 个文件实际低于 90 而 CI 全绿：

- `src/vue/store.ts` **82.22%**（函数覆盖 66.66%，更刺眼）
- `packages/engine/src/` 的 `breakpoints.ts` 75.00、`shift.ts` 75.00、`schemes.ts` 79.24、
  `convert.ts` 82.14、`downgrade.ts` 83.33、`fitHeight.ts` 83.33

`chord.ts` / `keyboard.ts` / `worldclock.ts` 这些 100% 的文件在替 `store.ts` 的 82% 兜底。
这是「门禁脚本存在 ≠ 门禁在跑」的同族问题：上一次是 `release-gate.mjs` 写了个脚本却没接进 CI，
这一次是接进去了、但**判据与声明的语义不一致**。同一个坑换了件马甲。

改成逐文件棘轮（值 = 2026-10-13 实测，整数下取整）：

- 7 个受单测门禁的 `src/vue` 模块**全锁**，含 `chord.ts` / `keyboard.ts` 的 100 —— 锁 100 才是
  那句话的本意：加一条没测到的分支，当场红。
- 6 个低于 90 的引擎文件按各自实测值锁。
- 引擎层另加一条**逐文件**兜底 75。这一条是为**显式表管不到的以后新加的引擎文件**准备的 ——
  新文件若带 0% 覆盖率进来，聚合值上完全看不出来。75 不是拍的，是当前引擎层最低文件的实测值。

**这张表盖不住两件事**，已写进配置注释：① 高于 90 的引擎文件没有逐文件锁（从 95 掉到 91，
聚合值与这张表都不会红）；② 新加进受测层的文件不会自动获得地板，得同步登记 —— 这与
`GATED_VUE_MODULES` 本身是同一种纪律：受测层是**显式清单**，不是扫出来的。

实现走 vitest 5 的 glob 阈值（`thresholds` 的非保留键当 glob，匹配到的文件单独成组比对），
**不新增脚本、不改 CI 接线**，骑在已有的 `cover:engine` 步骤上 —— 这个仓库已经两次栽在
"门禁写了但没接上"，能少一个接线点就少一个。

**绿灯与证伪都跑过**：实测值上 13 个文件逐一吻合、0 处违规；把 `store.ts` 的地板临时抬到 90
（实测 82.22）当场红，报错指名到文件与两个数字：
`ERROR: Coverage for branches (82.22%) does not meet "src/vue/store.ts" threshold (90%)`。

### 行内一键按参数重排（每行 N 张 / 高 N 行，可撤销）

行的标题带多了两个下拉：「每行 N 张」（2–4）与「高 N 行」，旁边是重排键 —— 点一下把
该行成员排成均匀的格：宽按 12 列均分（余数分给前几张），高取统一行高（不低于行高设定、
也不低于任何成员自己的最小高），顺序保持阅读序。**一键、参数化、可撤销**：改下拉不会
动版面，点重排才是一步历史（Ctrl+Z 一次退回）；参数存进行里，「排布 → 行重排」会按
每行各自存的参数逐行生效。**不做连续自动** —— 加卡、改窗不会偷偷重排，手工调过的
尺寸不会被覆盖。

- 引擎新 `autoLayout()`（纯函数）：目标可指一行或全部无行卡；不重叠、不越界、不低于
  形态最小尺寸、可重复执行（同参数重复点，版面不动）。行内重排撞到无行卡时走确定性
  让位（贴列带向下首配）——"不重叠"不因一次重排破掉。
- 折叠中的行拒绝重排（没有可见成员区可排）。
- 顺带清掉两处恒真守卫（`autoLayout` 里的空行判断、命令标签的空回退），它们由构造
  保证非空，留在覆盖率账本上只是假洞。

### 出厂版面按"降档对齐"重排（默认版面的第一眼）

「通用」模板的坐标原是按 12 列排的，窄窗口里投影降档时会被取整规则顶出一张浮在
中列的卡 —— 720 宽实测：便签与时钟/待办压边后被"就近塞"顶到中间，左边空出整列，
看上去像没排好。新坐标经全枚举搜索选出（硬约束：待办 ≥4 逻辑列否则 4 列档裁字，
E2E 实测抓过；便签 ≤3；最近改动 ≥4），在 **N=12 / 8 / 4 三档零空洞、零内部洞**：
4 列档的默认版面从"楼梯"变成对齐的行。N=6 一档被这三条约束夹住，五张卡排不成
无洞两列、保留一次折行（如实记档；守卫 `tests/engine/templates.test.ts`
「通用模板的降档对齐」）。

### 投影降档的让位策略：从"就近向下"改成"贴左首配"

窄档（N < 12）投影消解取整重叠时，原来是把卡留在它原本的横向位置往下塞 ——
4/6 列档实测会留下"浮在中列、两边空"的岛，屏幕上像没排好。现在降档统一**贴左
首配**（同一行从 x=0 往右找第一个放得下的位置，放不下才整行下移，`findLeftFit`）：
折行变成"左侧对齐 + 右侧留白"。n = 12 恒等映射原样不动；`ops` / `validate` 这些
要保用户横位意图的调用方仍用 `findFreeSpot`。纯视图改动，不改你的版面数据。

### 界面走查轮：编辑器断点、设置面板与几处文案

- **编辑器断点崖**：窗口 721–992 宽时，220px 的模块库把画布挤到 468px（12 逻辑列
  每列约 40px，拖不准也点不中）。堆叠断点对齐 992（与顶栏同一套语义断点），画布
  拿满整宽，库收成 196px 的滚动带。
- **设置面板限高** 640 → 760：旧值让「版本 / 检查更新」在 1440 屏上也躲进滚动。
- **手机宽（≤480）皮肤卡**从两列改单列，说明文字不再反复换行。
- **备份区一句陈旧文案**（引用了一组早已不存在的按钮）改为对恢复确认流程的描述；
  设置里版本区的"没有代码签名"同步为 README 的口径（SignPath 申请进行中）。

### 走查轮收尾：编辑态提示条固定 + 触摸长按进拖拽

- **编辑态底部操作提示改 sticky**：版面高过画布、编辑器那层承接滚动时，提示条钉在
  滚动视口底，不再跟着内容滚出视野（新增 E2E 守卫：滚到底后 `foot.bottom ≈ stage.bottom`）。
- **触摸长按 250ms 才进拖拽**：`pointerType` 分流（判定抽成纯函数 `dragGate` + 单测）；
  未按满就先划动 = 想滚动 / 误触，整段作废。`touch-action` 由 `none` 改 `pan-y` ——
  **编辑态可以用手指滚画布**，且滚动不会误拖卡片；长按满后会临时挂一条非 passive 的
  `touchmove` preventDefault，把后续划动的滚动接管权收回来。鼠标 / 手写笔不变（过 6px 即拖）。

### 下拉菜单改为磨砂实底，不再透出背后的内容

「排布」与「添加卡片」两处下拉原用卡片档半透明（亮彩皮肤 86%）：压在待办清单上时，
下面的文字直接透出来。改为浮层档表面 —— `--bg-card-solid`（92–94%，与设置面板同档）
+ 背景模糊 `blur(12px)`，吸顶分组头与表面同档（不然滚动时它比菜单自己还透）。判据是
数值的（真 Chrome 像素采样）：菜单空白列的亮度波动 **5 级 → 0 级**；大块深色内容下的
残留从 31 级降到 17 级，正文级内容为 0。

### 编辑态手感重做：抓手区替代长按门槛 + 悬停操作条

- **拖卡片改拖标题带**（Grafana 式"拖标题栏"）：拖拽入口从整个卡面收窄到卡片顶部
  24px 的标题带（带抓手图标、`cursor: grab`）。**触摸长按 250ms 的门槛整套删除** ——
  旧设计里"按住等一会儿才动"的反直觉手感正是它的代价；现在意图靠区域区分：拖标题带
  = 移动、点卡面 = 选中、卡面划动 = 交给滚动。副产物：待办勾选、输入框这些原生交互
  不再被拖拽逻辑打扰。
- **悬停操作条**（形态/锁定/删除）从裸钮改为胶囊底浮条，悬停/选中/聚焦时浮在内容
  之上，不再像叠字。
- 触屏语义同步为可验证的契约（E2E）：**划卡面只滚动不动卡；拖标题带才移动卡片**。

### 版面支持行容器：把卡片按横向段分组（单层行带）

- **成组为行**：选中若干卡 → 批量条「成组为行」——行头插在它们上方（成员与下方内容
  整体下移一行让位），行占一条整宽的分组带。
- **行头**：拖动 = 整组移动；双击标题改名；箭头折叠/展开；解组键收回行头那一行。
- **折叠是可逆的整段位移**：成员收起、下方内容上移、版面变短；展开原样回来
  （带内不是成员的卡也会一起收进现场，展开时回到原位——往返不漂）。
- 空行自动消失：把行里最后一张卡移走（Delete），行连着行头一起收回；
  折叠的成员在浏览态不显示。行归属随完整备份走，旧档（没有行的版面）零影响。

### 新增两张卡：股票行情 / RSS 订阅（批次 5-③，点单收官）

- **股票行情**：自选指数/个股的现价与涨跌幅，每分钟一轮（东财数据，CORS 全开）；
  停牌显示「—」不冒充 0；涨红跌绿按 A 股口径。
- **RSS 订阅**：常读源的最新标题（容忍式 RSS/Atom 解析，CDATA/实体/日期三格式都认）。
  真实源普遍没有跨源许可：**桌面壳可直接读（含 GBK 源）**，网页版读得开跨源许可的源、
  读不了的如实标注、不摆假内容。
- 注册表 47 → **49 种卡**；八张点单（批次 5-① → 5-③）全部交付。

### 新增三张卡：四象限待办 / 连通性探测 / 系统监控（批次 5-②）

- **四象限待办**：按「重要 × 紧急」把事归进四个格子（艾森豪威尔矩阵），条目旁的
  箭头在四格间循环挪动；与普通待办分开存、可以两卡并存。
- **连通性探测**：常盯端点每 30 秒探一轮延迟（复用网页监控的探活通道与私网
  边界），每个端点一条迷你折线历史 + 均值/最差。历史是机器采的，**不进备份**。
- **系统监控**：CPU / 内存 / 磁盘 / 网速，**仅桌面壳**（网页版如实标注不可用）；
  网速按相邻采样差分计算，CPU 首采显示「采样中」不冒充 0%。
- 注册表 44 → **47 种卡**（记录 / 工具 / 联网组各 +1）。

### 新增三张卡：节假日 / 数据图表 / 命令速查（批次 5-①）

- **节假日**：下一个假期倒计时 + 全年安排表。数据是**官方年表**（2026：国办发明电
  〔2025〕7 号，逐年注明文号），没数据的年份如实显示「安排待公布」——不编。
  调休补班日在卡上明示。
- **数据图表**：记账日合计柱状 / 打卡趋势折线。**自己一行数据都不存**，读记账与打卡
  的同源数据，删图表卡不动任何数据；渲染是纯 SVG，不引图表库。
- **命令速查**：常用命令点一下复制（与快捷链接同一套承诺：只复制不执行）；
  命令允许多行，空名取命令首行。
- 三张卡全部零外网依赖；注册表 41 → **44 种卡**（时间 / 记录 / 工具组各一张），
  进备份的数据（命令名单）跟着完整备份走。

## 0.8.1（2026-10-09）—— 编辑态行高与浏览态对齐；引擎包接上 npm 发布链

### 编辑态行高与浏览态对齐，两态之间不再缩放

进「布局编辑」时卡片比浏览态明显小一圈：同一份版面在 1408×1440 下，浏览态一行 127px、
编辑态只有 93.94px（差 1.32 倍），窗口越矮差得越多（1280×700 差 1.74 倍）；而且编辑态画布
1329px 里有 686px 是空的 —— 根因是行轨取"画布可用高 ÷ 行数"，而行数还有 12 行的下限。

现在两态共用同一个 `rowPx`（引擎宽档 × 窗口高度倍率，浏览态用的就是它）：八个视口实测
**逐像素一致**（倍数 1.00），编辑态画布仍撑满、下方留白仍然是有效落点。

顺带两处：① 拖拽落点的换算从"从 DOM 反算行高"改成直接读 `rowPx` —— 反算的前提是轨可以
伸缩，轨固定之后它本身就错了（实测会整体偏移 3 行 / 276px）；② 版面比画布高时改由编辑区
自己滚动承接（与浏览态由主区滚动承接是同一条规矩），不再靠压扁行把内容塞进来。轨数下限
一并去掉，否则固定轨下会多出一条全是空轨的滚动条。

`packages/engine/**` 一行未改 —— 行高仍由引擎的宽档基准与 `src/vue/rowUnit.ts` 决定，
这次改的是"编辑态怎么用它"。新增一条 E2E 守卫（编辑态轨高 = 浏览态 `rowPx`，
且卡片高 = span 轨 + 间距）；没有它的话，把 `rowPx` 换回 `1fr` 之后 22 条 E2E 会全绿。

### 引擎包开始对外发布（`@levango7/engine`）

`packages/engine/` 从 0.4.0 抽出来之后一直只在本仓库内按源码消费，**从没发到 npm**。
现在它随每个 `v*` tag 一起发布（仓库 secret 里没配 `NPM_TOKEN` 就跳过，不影响桌面产物）。

对外发布名从 `@modulo/engine` 改成 **`@levango7/engine`** —— `@modulo` 这个作用域在 npm 上
已经不是我们的（实测 `npmjs.com/org/modulo` 落到别人的账号页），无作用域的 `modulo` 也早被占了。
仓库内与发布名保持**同一个名字**，`tests/release/engine-package.test.ts` 逐处点名守着这一点。

顺带修掉一件发出去之前看不见的事：**打出来的 tarball 里一个 LICENSE 文件都没有** ——
npm 只自动带上「包目录下」的 LICENSE，而我们的许可证单一来源在仓库根（Apache-2.0 第 4 条
要求分发时随附副本）。现在 `prepack` 会先把它同步进包，再构建。

应用本身没有行为变化 —— 这一笔是分发链上的事，详见 `docs/ARCHITECTURE.md` §12。

## 0.8.0（2026-10-08）—— 界面骨架重做：顶栏整合、行高自适应、出厂皮肤换柔光

用户可见的界面整体重做，是本项目至今最大的一次 UI 改动（`src/App.vue` 单文件 200 行）。

### 顶栏整合为 8 个可点元素

顶栏原先是若干装饰性标签，现在整合成 8 个可点元素，断点对齐引擎既有的档位体系 ——
不再有"看着像能点、其实不能点"的元素。首屏配色跳变（FOUC）一并修掉。

### 行高按窗口高度自适应（新增能力）

`src/vue/rowUnit.ts`：行高倍率随窗口高度线性抬升，封顶 `ROW_UNIT_MAX_SCALE`。
参考窗（1280×800 的可用高 684）**及更矮时倍率恒为 1，不缩格子** —— 窗口小的时候不该
把格子压扁。测量走 `src/vue/useElementSize.ts`，宽高在同一个 ResizeObserver 回调里
读全，不另开一个观察者。

新单测 `tests/vue/rowUnit.test.ts`（10 条），重点咬边界而非只测正常值：参考窗及更矮、
**挂载前量不到尺寸（0 / NaN / Infinity / 负数）按 1 处理**（首屏不能因为没量到就跳色）、
更高窗口的线性抬升与封顶。

### 出厂皮肤改柔光（aurora）

`ink` 墨纸与 `candy` 亮彩仍在，`aurora` 柔光成为出厂默认。它同时是 `:root` 的隐含实现。

### 顺带修掉两处「永远通过」的守卫

- `tests/e2e/layout.spec.ts`：两处断言此前不会抛，等于没测；顶栏整合打坏的 5 条一并修正
- `scripts/desktop-probe.mjs`：一处假守卫

### 发布点门禁：tag 签名校验改走 GitHub API

`scripts/release-manifest.mjs` 的「tag 是否已签名」原来用本地
`git verify-tag`（`gpg.format=ssh`）。这条路要求 git 编译时带
**libssh2**：本机 git-for-windows 自带，所以一直绿；但
ubuntu-latest 的 git 没编译进来 —— 这道检查在 CI 上**从未真正
跑通过**，v0.7.1 / v0.7.2 两次 tag 推送的 verify 都红在
「未签名」（tag 实际签得好好的，本地全过；发版照常完成，
红的是门禁）。

改用 GitHub API 的 `verification` 字段
（`GET /repos/{o}/{r}/git/ref/tags/{tag}` → `GET .../git/tags/{sha}`
→ `.verification`）。密钥已注册为账号的 **Signing Key**，这是
权威判据：已签名且密钥已注册 → `{verified: true, reason: "valid"}`；
未签名 → `"unsigned"`；密钥没注册 → `"unknown_key"`。任何平台
都跑得通。

顺带修一个空转：原来查的是本地 `git tag -l v*`，而 CI 的 checkout
在普通分支推送时不抓 tag —— 那条检查在 master 推送时什么也不验；
现在直接列远端全部 v* tag 逐个验。变异自检：把 v0.4.0 从
`legacyUnsignedTags` 白名单拿掉，门禁正确报出 `v0.4.0（unsigned）`
并退出 1。

## 0.7.2（2026-10-07）—— 网页监控：引擎与 Rust 的 URL 判据对齐

网页监控卡的两侧（`packages/engine/src/watch.ts` 与 `src-tauri/src/net.rs`）
各判各的。逐条对照后修掉全部分叉，并把判据抽成两侧**共读的同一张表**
（`tests/fixtures/watch-url-verdicts.json`）——前端 +2 条、Rust +2 条测试都从
这张表生成，判据从此只有一份。

- IPv4-compatible IPv6（`::a.b.c.d`）：前端原来放行、Rust 拒绝 → 两端都拒
- IPv6 字面量方括号必须闭合：前端原来会把它"修"成合法形式放行（静默改写畸形输入）→ 拒绝
- 显式 scheme 的主机名里的空白（`https://exa mple.com/`）：前端原来放行 → 拒绝
- 重建 IPv6 URL 时方括号必须加回去：原来产出的是非法字面量，Rust 侧一概拒，
  于是这张卡对**任何** IPv6 地址都不可用 —— 原断言只验 `not.toBeNull()`，没测出
- userinfo 与端口上限：Rust 原来"剥掉凭据继续判"且只验端口"是数字" → 与前端一致
  （带凭据一律拒、端口 ≤65535）

单测 968 → **970（65 文件）**，Rust 单测 23 → **25**；受测层分支覆盖 94.92%。

## 0.7.1（2026-10-07）—— 交付面收口：依赖来源、两侧边界、测试工具链

0.7.0 之后积压的六笔修复，这一版一次性发出去。它们都不是新功能，而是**把已经承诺过的东西
真正钉住**：依赖从哪来、边界两侧一致不一致、门禁自己会不会假红。

### 修复

- **依赖来源钉回官方 registry**（影响所有自行构建的人，最该优先发的一条）。
  `package-lock.json` 里 **271 条 `resolved` 全部是 `registry.npmmirror.com`** —— 那不是仓库里写的，
  是某台机器的**全局 `~/.npmrc`** 设了国内加速镜像，本机 `npm install` 就把镜像地址写进了锁文件。
  仓库里没有任何东西记录这件事，`npm ci` 也不报警，它只是照着锁文件下载 ——
  于是 **CI 一直在从这家第三方镜像拉全部依赖**。0.7.0 打标签时 CI 直接红在拉不到
  `emoji-regex`，而本机 `npm install` 一切正常，这个"本机全好、CI 随机红"的组合排查起来极贵。
  修法：锁文件换回官方源（逐行核对过 `version` 行改动数为 0），并把 `.npmrc` **提交进仓库**
  （registry 是每台机器各自的全局配置，也就是一个看不见的输入），再加门禁
  `tests/release/lockfile-registry.test.ts`（5 条，三种破坏方式都实测过会让它变红）。
  验证方式是删掉 `node_modules` 跑一次真 `npm ci`：188 个包全装上、integrity 全过 ——
  这顺带证明官方源的字节与记录的 integrity 一致，**镜像侧没有提供过改动过的内容**。

- **本机 `cargo test` 从「从未成功启动过」变成可跑**。此前记为「本机环境级问题、从项目侧改不动」，
  **那个结论是错的**。链条是：`tauri → muda（托盘/原生菜单）→ windows crate` 静态导入
  `comctl32.dll::TaskDialogIndirect`，而它**只由 comctl32 v6 导出**；绑到 v6 的唯一途径是应用清单
  声明 `Microsoft.Windows.Common-Controls 6`，但 `tauri-build` 生成的 `resource.rc` 里明明有那段清单，
  它只把资源链给了 **bin**（发的是 `cargo:rustc-link-arg-bins=`）。
  （`comctl32` 是 KnownDLL，往 exe 同目录拷 v6 **无效** —— 这步最容易让人以为方向对了。）
  修法一行，见 `src-tauri/build.rs`。Rust 单测 17 → **21 条**，本机与 CI 同数，
  「以 CI 为准」的将就取消。

- **真机探针的四类假红**（此前只写了注释说「偶发」）：dev 版二进制（`tauri-build` 的 context 被
  cargo 按指纹缓存，裸跑过 `cargo` 后接着 `tauri:build` 会复用 dev 的）、二进制比输入旧、
  **句柄跨 launch 泄漏**（`hwnd` 是模块级变量，夹取分支会在第一个实例还开着时再 launch 一次，
  于是量的是前一个窗口）、`Find-MainWindow` 只取「面积最大的」而无下限（主窗口未创建时会挑中
  4×4 的辅助窗口）。另有两处**断言本身**不够严，其中「藏起来的窗口可以恢复」原来判 `visible` ——
  而图标态窗口的 `visible` 就是 `true`，等于被没还原干净的窗口骗过去。探针 55/55 连 5 轮。

- **网页监控的边界补上主机名那半边**（`localhost` / `*.localhost` / `*.local` /
  `*.internal` / `*.home.arpa`）。此前**只挡 IP 字面量**：本机服务、路由器、云元数据这些
  最常被人顺手**填成名字**的地址全是开门的 —— 而它们都能解析到回环/链路本地；
  单测甚至**断言 `https://localhost/` 必须放行**，那个断言方向就是错的，现已翻过来。
  三处最容易写漏的都补了用例：**结尾那个可选的点**（`localhost.`）、**大小写**
  （`Router.LOCAL`）、**带端口**；正例之外还有一组**必须放行**的反例，因为判据是
  **按标签边界匹配而不是按子串** —— `notlocalhost.example.com`、`localhost.example.com`
  这类含 `localhost` 却是正经公网域名的不能误伤（误伤边界等于逼用户绕过边界）。
  两份判据（前端 `packages/engine/src/watch.ts` 与真正的边界 `src-tauri/src/net.rs`）
  **保持一致**，各写各的单测：Rust 21 → **23** 条，前端该文件 40 → **70** 条。
  **DNS rebinding 仍然不防**，那个结论一个字没动：主机名这条是**按名字挡、不查 DNS**，
  清单之外的名字（以及单标签机器名）照旧放行。

- **保留网段清单两侧不一致，而两边都没有测试**。引擎侧
  `packages/engine/src/watch.ts` 把 `192.0.0/24`、`198.51.100/24`、`203.0.113/24`
  写成只比前两段（`a === 192 && b === 0`），于是**实际拒掉的是整个 `/16`** ——
  `192.0.1.1`、`203.1.113.1` 这些正经公网地址被挡在外面；Rust 侧（真正执行边界的
  `src-tauri/src/net.rs`）按四元组匹配，拒的确实是 `/24`，**但它自己的 `198.18/15`
  写成 `[198, 18, _, _]`，只覆盖 `198.18/16`，`198.19` 整段漏拒** —— 标签比实现宽。
  两个方向都各有一半是坏的：前端多拒会让人以为这张卡坏了，而边界被误伤时人的反应是绕过边界；
  Rust 漏拒是边界本身少了一格。现在两侧各补一组用例（**Rust 的表与前端表逐格是同一张**），
  并各带一组「紧邻的公网地址必须放行」的反例。
  发现路径不是读代码：是下面那条 vitest 升级把「未覆盖分支」顶出来，补测时才撞见分叉。
  变异验证过两边都咬：前端把 `&& c === 0` 去掉 → `紧邻这些 /24 与 /15 的公网地址必须放行`
  红在 `192.0.1.1: expected '192.0.0/24' to be null`；Rust 把 `18..=19` 改回 `18` →
  红在 `198.19.255.255`（left `None`）。

- **测试工具链 vitest 3.2.4 → 5.0.3，`npm audit` 从 5 条（3 critical / 1 high / 1 moderate）归零**。
  那 5 条全部挂在 dev 工具链（vitest、`@vitest/coverage-v8`、`@vitest/mocker`、tinypool，加 glob），
  运行时 31 条 prod 依赖本来就是干净的；非破坏升级（3.2.7）只清得掉 glob 一条，所以这是一次
  大版本升级而不是补丁。代价是**覆盖率口径变了**：同一批代码在 v5 下受测层分支覆盖
  94.32% → 89.18%，把自家 `thresholds.branches = 90` 打穿。**没有调阈值**，而是补真实用例
  （`src/vue/store.ts` 的模板切换／形态循环／批量锁定，`cardData.ts` 的卡片动作面 ——
  这些都是**真会走到却一条没测**的路径，例如 `applyTemplate` 返回 false 那条「界面不能说谎」的分支）
  拉到 **94.94%**。
  连带一处：v5 的依赖图里 esbuild 整棵子树退出，锁文件可下载条目 **271 → 144**，而
  `tests/release/lockfile-registry.test.ts` 那条写死的 `> 200`「防空跑」判据把它报成红 ——
  **树变小是合法变更，判据却挂在条目数这种代理指标上**。改成「不少于直接依赖数」+
  点名 `vite`/`vue`/`vitest` 必须出现在解析结果里；变异验证：把过滤器改成永不匹配 →
  红在 `可下载条目(0)不该少于直接依赖数(16)`。
  本机实测条件：node 26.8.2 / npm 12.2.0，而 **CI 是 node 22** —— 单测 968 条、E2E 22 条、
  `typecheck`、`vite build` 均在本机绿过，最终以 CI 两条 required 为准。

### 这一版为什么曾经压着不发

原先压着的理由只有一条：`packages/engine/src/watch.ts` 有一条在制品未提交 —— 网页监控的
**主机名**那半边边界还没补（`localhost` / `*.localhost` / `*.local` / `*.internal` / `*.home.arpa`），
而当时的单测**断言 `https://localhost/` 必须放行**。理由是：**在别人的在制品上跑发布构建，
会把它没写完的代码编进产物。** 上面第四笔就是那条边界，它与其余五笔一起就位后，这个理由消失。

### 发版前置实测（条件一起写，别只抄结论）

- CI 两条 required（`verify`、`桌面壳（Rust 门禁 + 真打包）`）在被打 tag 的那笔 commit 上绿。
- **桌面探针跑在 CI 产出的那颗二进制上**，`55/55`（带 `PROBE_NET=1`；项数是条件量，出处见
  README「验证」一节与 `evidence/probe-history.log` 的原始行）。
  注：探针吃的是 `桌面壳` job 上传的 `modulo.exe`（release profile、真打包链路的同一 commit），
  **不是装完 NSIS 安装包之后的产物** —— 装/卸那半门禁这一版没在本机复跑，如实记在这。
- 版本号七处同源由 `npm run docs:check` 机器核对；`npm audit` 0 条；受测层分支覆盖实测见
  `docs/ARCHITECTURE.md` §10.1 那行标记。

### 用户可见的行为变化

- **已存的 `localhost` / `*.local` / `*.internal` 一类监控项会被丢弃**（网页监控那半边边界补齐的
  直接后果）。导入与加载时会**回显被丢掉的条数**，不是静默消失。
- `192.0.1.x`、`203.0.114.x`、`198.17.x`、`198.20.x` 这类**正经公网地址不再被误挡**
  （引擎此前把三条 `/24` 写成了 `/16`）。
- 安装包**仍未做代码签名**（Authenticode），SmartScreen 的「未知发布者」提示照旧 ——
  与 0.4.0~0.7.0 一致，不是这一版引入的。

## 0.7.0（2026-10-06）—— 网页监控：把 SSRF 边界定下来，目录收官

### 新增

- **网页监控**（第 41 张卡）：一份 https 名单，定期探活。**目录里的卡片至此全部交付。**

  取数走桌面侧（前端 `fetch` 会被 CORS 拦）。这条能力本身就是 SSRF 入口 —— 尤其本应用的
  CSP 正是它自己配的，**CSP 拦不住走 Rust 侧的请求**：页面一旦被 XSS 攻破，就能借这条
  通道探测内网，而那正是 CSP 唯一想防的事。所以边界收在最小：

  | # | 边界 | 为什么 |
  |---|---|---|
  | 1 | 只允许 https | 明文一律拒绝：没有明文信道，也就没有被动嗅探与中间人改包 |
  | 2 | IP 字面量落在私有/保留网段就拒绝 | `169.254.169.254`（云元数据端点，拿到等于拿到临时凭据）、`127.x`、`10/8`、`172.16/12`、`192.168/16`、`100.64/10`、`::1`、`fc00::/7`、`fe80::/10`，含 IPv4-mapped 绕法 |
  | 3 | 不跟随重定向 | 3xx 原样报出，堵掉「公网 URL 302 到内网」这条最常见的绕过 |
  | 4 | 只有 URL | 无自定义 header、无方法可选、无请求体、不带 Cookie。能力从「请求构造器」缩成「一个字符串」 |
  | 5 | 导入备份时重跑校验，丢弃并回显数量 | 别人分享的备份不该能把内网地址带进来；丢弃数要告诉用户 |
  | 6 | 10s 超时、响应体上限 1 MiB | 挡住「指向一个无限流的大文件」把内存吃光 |

  **明确不挡 DNS rebinding**，理由写在 `watch.ts` 文件头。**代价**：因此监控不了自家
  NAS / 路由器 —— 这是刻意的，那是另一个特性、另一套边界。

- `src-tauri/src/net.rs`：抽出共用的取数层（WinHTTP + 那套边界），
  `web.rs` 随之瘦身成只做 Bing 元信息解析。

### 三个被测试抓出来的实现 bug

写边界代码时我一开始以为「看着对就行」，结果三个全错，**没有一个是靠读代码发现的**：

- **IPv6 字面量按冒号切会漏掉边界** —— `fc00::1` 切出来是 `fc00`，而那是个**能解析成功的
  IPv4 形状**，等于「不在私网段里」。最危险的一个：看起来有防护，实际没有。
- **`fe80::/10` 跨字节** —— 写成 `(o[0] & 0xC0) == 0x80`，但 `0xfe & 0xc0 = 0xc0 ≠ 0x80`，
  **整段 fe80::/10 全部漏网**。
- **前缀已带结尾冒号** —— `slice(0, index)` 对 `::ffff:127.0.0.1` 取到的是 `'::ffff:'`，
  再补一个冒号就成了 `'::ffff::7f00:1'`，双冒号让整个展开错位。

另有一处被 CI 抓到：引擎用了 `new URL`，而引擎的 tsconfig 只放 `lib: ["ES2022"]`，
**不放 DOM 是刻意的**（`links.ts` 当年也正因为这个才用正则）。

### 一个必须说清的限制

**网页监控不显示 HTTP 状态码。** 本机 WinHTTP 层查响应头这条路是坏的
（`WinHttpQueryHeaders` 对各种 info level 一律返回 `ERROR_WINHTTP_SECURE_FAILURE`），
所以这张卡能回答「通不通、多久」，回答不了「是不是 404」。显示成具体数字会是编的。

### 门禁

- 前端：vue-tsc + tsc 干净 · **870 单测（62 文件）**· 受测层分支覆盖 **94.32%**（门禁 90）·
  build 通过 · E2E 22 条（**41 张卡** × 三档视口）· docs:check 数字一致。
- 真机探针 **54/54**，其中 `PROBE_NET=1` 的三条新断言在真壳里验了边界确实生效：
  私网回环、云元数据端点、明文 http 全部被挡下。
- Rust：**17 条单测**（含 5 条边界单测）· fmt / clippy 全过 · CI 两 job 全绿。

覆盖率从上版的 95.08% 降到 94.32%，全部来自新加的 `watch.ts`：它有一批**防御性分支实际
不可达**（例如 `if (url.protocol !== 'https:')` —— 构造出来的 URL 只可能是 `https:`）。
不打算用绕路的测试去凑这个数字：门禁是 90%，把不可达分支写成可达的假测试只会让覆盖率
好看而让代码变脏。

### 已修：本机 `cargo test` 跑不起来（此前记在「未解决」下）

`cargo test` 的 lib 测试壳在这台机器上会启动即退 `0xC0000139`（STATUS_ENTRYPOINT_NOT_FOUND）。
早先把它归因到某段看起来无害的代码（`chars().take().collect::<String>()`），**那个归因是错的** ——
纯 Rust 标准库调用不可能改变 loader 的导入解析。真因是一条完整的链：

```
tauri → muda（托盘/原生菜单）→ windows crate
  → 测试壳静态导入 comctl32.dll 的 TaskDialogIndirect
```

`TaskDialogIndirect` **只由 comctl32 v6 导出**，System32 里那个 v5 存根不导出。让 loader 绑到
v6 的唯一途径是**应用清单**里声明对 `Microsoft.Windows.Common-Controls 6` 的依赖（SxS 旁加载）。
而 `comctl32` 是 **KnownDLL**，由对象管理器直接映射、绕过常规搜索顺序 —— 所以往 exe 同目录放
一份 v6 是没用的（实测拷进去仍然 `0xC0000139`）。

清单本身一直都在：`tauri-build` 用 `tauri_winres` 生成 `resource.rc` 并编成 `OUT_DIR/libresource.a`，
但那份资源**只链给了 bin 目标**（它发的是 `cargo:rustc-link-arg-bins=`）：

```
测试壳里搜 "Microsoft.Windows.Common-Controls" -> False
release exe 里搜同样字符串        -> True
```

修法在 `src-tauri/build.rs`：把同一份已编好的资源再链给所有目标。顺带排除掉两个想当然的做法 ——
`rustc-link-arg-tests` 后缀**不作用于 lib 单测壳**（加上它测试壳里仍然没有清单）；
`--whole-archive` 也不是必需的。生效的是无后缀的 `cargo:rustc-link-arg`。
副作用是 bin 上资源被链两次（`.rsrc` 从 18 KB 涨到 34 KB），真机探针 55/55 与安装包构建均正常。

**Rust 单测现在本机可跑了**（21 条，与 CI 同数），「以 CI 为准」这个将就取消。
补上了当年因为「一引用 `parse_chord` 测试壳就加载失败」而**故意不写**的那组单测 ——
那条历史记录的因果是错的：测试壳从来就没能启动过，与引用什么无关。

> 顺带一个此前没人记下的构建前提：**任何 Windows 构建都需要外部 `windres`**，
> Rust 的 `x86_64-pc-windows-gnu` 工具链**不自带**它（只有 `rust-lld` / `rust-objcopy`）。
> PATH 里没有 windres 时 `tauri-winres` 会 panic `NotAttempted("windres")`，
> 连 `cargo build` 都起不来。CI 上 `windows-latest` 自带 MinGW 所以一直没暴露。
确实被 Rust 侧挡下。


## 0.6.0（2026-10-06）—— 补完目录最后两张卡 + 三个自埋的坑

### 新增

- **年历**（第 39 张卡）：12 个迷你月历铺满整年，今天那格亮着。两个视图
  （整年 3 列 / 2 列概览）。月历网格复用既有 `calendar` 的 6×7 定宽布局，
  闰年与世纪年按真实日历规则算；`daysInMonthOf` 直接复用 `heatmap` 那份，
  不重写第二遍历法（世纪年 1900 平 / 2000 闰的断言也一并挪进 heatmap 的单测）。
  这张卡**只读**：在年历上标注要等便签/待办长出日期维度。
- **每日一图**（第 40 张卡）：Bing 每日壁纸 + 版权文案，可手动刷新。
- **Rust 命令 `bing_daily` + `src-tauri/src/web.rs`**：取数走桌面侧，**不引入任何新 crate** ——
  Windows 上直接用系统自带的 WinHTTP（`#[link(name = "winhttp")]`）。
  这是这张卡能成立的前提：Bing 的 `HPImageArchive.aspx` 不返回 ACAO，WebView2 的前端
  `fetch` 必然被 CORS 拦；曾试过的社区接口（oioweb / thinkercn / vvhan / moing）
  在本机分别 TLS 失败、DNS 失败、超时，Wikimedia 官方接口也超时。
  CSP 只在 `img-src` 放行 bing，`connect-src` **刻意不放行**（取数面已不在前端），
  `tests/release/csp.test.ts` 把这条正反两面都钉住。
  真实取数的验证放在**真机探针**里（`scripts/desktop-probe.mjs`，`PROBE_NET=1` 时通过 CDP
  真调 `invoke('bing_daily')`）—— 比 Rust 单测强：跑的是真正的 WebView2、真正的网络。

### 修复

- **真机探针的窗口状态断言本来在抛硬币**。`state()` 每调一次就新起一个
  powershell.exe（实测 1.3–2.0 秒），而 `waitUntil` 名义 step=150ms —— 8 秒的窗口
  实际只拿到 5 个样本，而窗口动画（最小化 / 最大化 / 还原 / 藏进托盘）是几百毫秒的
  瞬态，于是要么读到动画途中的 -32000 垃圾矩形，要么整个错过瞬态。
  现在轮询搬进 PowerShell 内部（`-Until` 模式，40ms 一跳，8 秒约 200 个样本）。
- **「收进托盘」那条要确认开关真的拨回去了**。原先点两下就假定拨回去了，而面板可能
  被上一步藏窗口顺带关掉，点不到 —— 「没拨回去」时点关闭只会再藏一次，末态就成了
  「关不掉」。这条红过一次，真因是上一步没拨成功，不是退出逻辑坏了。
- **`WinHttpQueryHeaders` 在本机是坏的**：四种 info level 一律返回 FALSE +
  `ERROR_WINHTTP_SECURE_FAILURE(12150)`，而同一次请求 Send/Receive 成功、body 能完整
  读出，curl 与 WinHttpRequest COM 各验一遍都正常。所以每日一图**不查状态码** ——
  失败信号换成「解析不出 images[0]」，并把响应体前 120 字符带进错误信息：
  被限流时 Bing 回的 HTML 会直接显示在界面上，比一个干巴巴的「HTTP 429」还具体。
- **`cargo test` 的测试二进制启动即退 `0xC0000139`**（STATUS_ENTRYPOINT_NOT_FOUND），
  一个测试都跑不了。真凶是 `text.trim().chars().take(n).collect::<String>()` 这一个闭包，
  靠二分定位（每步都 `cargo clean -p modulo` 后重编，保证条件一致）。
  已改成按字节切并避开 UTF-8 字符边界，代码里留了注释说明别改回去。

### 门禁

- 前端：vue-tsc + tsc 干净 · 829 单测（61 文件）· 受测层分支覆盖 **95.08%**（门禁 90）·
  build 通过 · E2E 22 条（**40 张卡** × 三档视口）· docs:check 数字一致。
- Rust：`cargo fmt --check` / `clippy -D warnings` / `cargo test`（10 + 1 ignored）全过。
- 真机探针 **51/51**（默认 50 条 + `PROBE_NET=1` 时多一条每日一图取数）。
- CI 两个 job 全绿；Rust 单测在 windows-latest 上同样是 `10 passed`。

### 明确不做

- **网页监控**：任意 URL 的网页监控就是 SSRF 的标准入口 —— 内网地址、云元数据端点、
  只在内网可达的管理页面都在射程内。正解是先有代理 + 域名白名单 + 频率限制，
  而不是放一个输入框让用户填 URL 再由桌面端去请求。需求边界定下来之前不开工。

## 0.5.0（2026-10-05）—— 批次四全部落地 + 一个发布阻断级修复

### 修复

- **CSP 漏了 Tauri 自己的 IPC 源，窗口控制命令全部静默失效（发布阻断）**。
  `tauri.conf.json` 的 `connect-src` 被手写成了一串联网卡域名，漏掉 `ipc:` / `http://ipc.localhost`；
  而 Tauri v2 的规则是"只要显式写了 CSP，就不再注入必需的那些源"。于是
  `http://ipc.localhost/read_doc` 被自己的 CSP 拦掉，IPC 降级到 postMessage，
  **最小化 / 最大化 / 双击标题栏 / 两条全局快捷键 / 关闭藏进托盘 / 关闭真退出全部没反应** ——
  不报错、不抛异常。纯几何断言（启动尺寸、居中、逐轴夹取）不受影响，
  因为它们不碰 IPC —— 这也是当初定位花了点时间的原因。
  新增 `tests/release/csp.test.ts` 把这件事钉死：将来重写 CSP 时少一个源、
  删掉一个联网卡域名、或把 dev server 泄进生产 CSP，门禁都会当场红。
- **桌面探针的一处不可靠断言**：「ink 皮肤 + 朱砂强调色」断言的是首次启动默认值，
  却读机器上真实的 `%APPDATA%` 外观文件 —— 谁改过一次外观，这台机器就永远红着。
  现在探针只接管这一个文件：跑前备份并写成默认值，跑完原样还原；
  **不清空整个数据目录**（同一次运行里「重启后勾选状态从磁盘读回来了」要的就是真实数据）。

### 门禁

发布前把从没在新增四批卡上跑过的真机探针跑了一遍：**40/49 → 48/49 → 49/49**。
Rust 三门（`cargo fmt --check` / `clippy -D warnings` / 6 tests）全过。
前端：vue-tsc + tsc 干净 · 820 单测（60 文件）· 受测层分支覆盖 95.05%（门禁 90）·
build 通过 · E2E 22 条（38 张卡 × 三档视口）· docs:check 数字一致。

版本号 0.4.0 → 0.5.0，7 处同源（package.json / package-lock / Cargo.toml / Cargo.lock /
tauri.conf.json / useBackup.ts / packages/engine/package.json），由 `docs:check` 守。

> **一个容易自己踩的坑**（记在 `docs/ARCHITECTURE.md` §10.26.3）：
> 用 `cargo build --release` 直接出的 exe **没开 `custom-protocol` feature**，
> 是一颗会去连 `localhost:1430` 的"开发二进制"，探针会卡在"连 CDP"——
> 症状很像"这台机器 WebView2 不支持远调"，很容易误判成环境问题。
> 判据是 `/json/list` 里的 `url`：空或 localhost 就是二进制不对，不是端口没开。
> 出包要走 `npm run tauri:build -- --no-bundle`。

### 构建产物与签名（2026-10-05 本地构建，已签名）

- 安装包：`src-tauri/target/release/bundle/nsis/Modulo_0.5.0_x64-setup.exe`
  （2,842,548 字节，SHA-256 `EBA9A0A7175C40F283EF2B549804D5A2F210B20DF295FDF8F7A3D5D25F59BCDF`）
- 更新器签名：`Modulo_0.5.0_x64-setup.exe.sig`（436 字节）+ `latest.json`
  （`version`/`signedVersion` 均为 0.5.0，`make-latest-json.mjs` 自检通过）
- 私钥在 `~\.modulo\modulo-updater.key`，空口令，其 `.pub` 与 `tauri.conf.json` 的内嵌公钥一致。
  出包命令（私钥路径或内容都行，空口令就不设 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）：
  ```
  TAURI_SIGNING_PRIVATE_KEY="$env:USERPROFILE\.modulo\modulo-updater.key" npm run tauri:build
  node scripts/make-latest-json.mjs
  ```
  ⚠️ `*.key` / `*.key.pub` 已在 `.gitignore`，**不要把`.modulo` 目录或私钥提交进仓库**；
  `.gitignore` 里的 `*.key` 就是为此留的。
- `make-latest-json.mjs` 会自检 `.sig` 是否带 `version:` 绑定（防降级）及版本是否与
  `package.json` 对齐；不过关不出清单。

## 批次 4-④：月度热力图 / 快捷链接 / 整数位计算 / 值班表（2026-10-04）

注册表 34 → **38**，**批次四收官**。这一批的共同点是每张卡都在某处**主动放弃了
"看起来更聪明"的做法**，而那些取舍都写进了代码注释与引擎测试，不留给后来人猜。

### 新增

- **月度热力图**（`heatmap.ts` + `HeatmapCard.vue`）：当月打卡深浅，复用 `habit` 的打卡集合
  与 `calendar` 的固定 6×7 网格（所以卡片高度不随月份跳）。
  **颜色是相对深浅**：max / total / activeDays 只统计画出来的格子 ——
  早先对整份数据求 max，于是「9 月某个 99」会把 10 月压成一片浅色，
  而界面上没有任何地方能解释这件事。只有最大值为 1 时才退化成两档（渐变是编出来的）；
  `{1, 4}` 是真有两个量级，必须画出差。图例上明写「不是好坏」。
- **快捷链接**（`links.ts` + `LinksCard.vue`）：点一下**复制**。
  只做复制是因为桌面壳打开外链需要 `tauri-plugin-opener`（至今唯一没引入的新依赖），
  且「链接去哪」交给外部应用决定。协议用**白名单**（http/https/mailto/ftp/obsidian/vscode/file）——
  黑名单永远漏得掉下一个危险协议。
- **整数位计算**（`fixed.ts` + `FixedCard.vue`）：金额 × 率（税点/折扣）。
  金额到分、率到万分之一；四舍五入用**财务口径（负数远离零）**而不是 `Math.round`。
- **值班表**（`shift.ts` + `DutyCard.vue`）：一条**可手算验证**的轮转规则。
  刻意不做可配置的排班表达式 —— 那是另一个产品，也是最容易出错的软件。
  名单为空显示「待排」，不回落到第一个人。

### 一处被测试逼出来的设计修正

`parseRate` 原来的规则是「不带小数点就乘 100」，那会把 `6` 读成 **600%** ——
在税率场景里差 100 倍，而界面看不出错在哪。改成**按数值大小判**：
`>= 1` 已经是百分数（`6` = 6%），`< 1` 是小数（`0.06` = 6%），带不带 `%` 等价。

### 测试抓到的真 bug

- **`monthGrid` 的 month 是 1–12，而 `Date.getMonth()` 是 0–11**：
  `heatmap.ts` 与 `shift.ts` 都少加了 1 —— 不报错、格子数也对（固定 6×7），
  只是整个模块安静地画上个月的格子。只有「补位格数量」与「label」两条断言能抓到。
- `formatRate` 除错了单位：率的单位是万分之一而显示是百分之一，该除 100 不是 10000，
  结果 6% 被显示成 0.6%。
- `normalizeHref` 放过了 `https://`（协议后剩余部分是 `//`，看着非空其实没有主机名）。
- 热力图的「退化两档」条件写成 `distinct <= 2`，把 `{1, 4}` 这种真有两个量级的情况也压平了。

门禁全绿：vue-tsc + tsc 干净 · 815 单测（59 文件）· 受测层分支覆盖 95.05%（门禁 90）
· build 通过 · E2E 22 条（38 张卡 × 三档视口）· docs:check 数字一致

## 批次 4-③：四个计时器，以及"番茄钟"降级成一个预设（2026-10-04）

注册表 30 → **34**。四张新卡：**秒表 / 倒计时 / 间歇计时 / 呼吸计时**。

### 一处命名决策：没有一张卡叫「番茄钟」

番茄工作法是一套**预设值**（专注 25 / 短休 5 / 每 4 段长休 15），不是一种计时机制 ——
它的机制就是"倒计时 + 到点自动切段"，那正是「间歇计时」。
给一套预设单独发一张卡，卡片的承诺就超过了它保证的范围：用户会以为它默认 25/5、
能数番茄、四个一循环，而这些都不该由一张工作台卡片担保。

所以「番茄 25/5」是**间歇计时里的一个预设**（同组还有 50/10 深度、90/15 大块）。
要换节奏是改预设表的一行，不用再发一张卡。
这个判断反过来也修正了本项目早先的排序 —— 原先把"番茄钟"标成"最贵、最后做"，
而它其实**最便宜**：机制与倒计时共用，只差一个相位表。

### 新增

- **`timer.ts`（新）：一张引擎，四种投影。** 四个钟共用
  `RunState = { running, startedAt, accumulatedMs }`，剩下全是投影：
  正计时显示 `elapsed`；倒计时显示 `duration - elapsed`；间歇与呼吸是"倒计时 + 到点换一段"。
  分四套实现意味着四份计时偏差、四份恢复逻辑、四个"为什么这张卡跳了一秒"。
- **秒表**（`StopwatchCard.vue`）/ **倒计时**（`TimerCard.vue`，含 6 个快捷时长与 ±5）/
  **间歇计时**（`IntervalCard.vue`，自动切段并计数）/ **呼吸计时**（`BreathCard.vue`，
  方箱 4-4-4-4 / 助眠 4-7-8 / 平缓 4-6，一个只驱动 `transform` 的圆）。
- **硬纪律：存时间戳，不存累加计数器。**
  `setInterval(1000)` 每秒 `acc += 1000` 在后台标签页会被节流到一分钟一次，
  于是它记的时间比真实时间少一大截 —— 用户回来发现"我明明过了十分钟"。
  `setInterval` 只负责重绘，不负责计时；累加值只在暂停时写回。
  持久化同样只存 `startedAt` + `accumulatedMs`，因为"当前已跑多少秒"只对写它的那一瞬间成立。
- 到点即切段且**归零不累计** —— 否则"专注 25 分钟"会显示 50 分钟。
  一次跨过多段只推进一步：后台回来一口气播完 7 段提示比跳到"现在该在哪一段"更糟。
- 呼吸节奏的拍子由"已跑多久"映射而来，不自己推进，所以后台被节流也不会走错拍。

### 已知边界（诚实写出来）

- **不做跨重启恢复运行态**：读回来时把 `startedAt` 当 0 处理，钟停在设定值、显示「开始」。
  要正确恢复得处理"运行时改系统时钟""跨休眠"等情况，需要真机验证；宁可先给一个明确的行为。
- 不做系统级通知与声音提醒（这一批只到视觉状态 + 到点判定）。

### 测试与门禁

- 新增 37 条 `timer.test.ts`（状态机、暂停/继续接续、幂等、时钟回拨夹 0、
  相位顺序与长休位置、到点归零、一次跨多段、格式化的边界值、拍子映射与轮数封顶）
  + `cardData.test.ts` 补 8 条（脏 `startedAt` → 停着、累计量夹到约 7 天、时长夹 1–599 分、
  整块形状不对回退兜底、单分支坏只丢那一支）。
- 写测试时自己踩了两个坑，都记在这里免得下次重犯：
  ① 断言里写 `fallback.stopwatch`，而它在 `fallback.timers.stopwatch` —— 结果是"实现有 bug"的假象；
  ② 差一步就去改实现来迁就写错的断言。断言报错时第一件事是核对事实，不是改产品代码。

## 批次 4-②：会议规划 + 记账（2026-10-04）

注册表 28 → **30**，「添加卡片」菜单 **25 项**。两张卡的共同点是**拒绝"先存一个看起来像答案的值"**。

### 新增

- **会议规划**（`meeting.ts` + `MeetingCard.vue`）：一个本地时间，换算成每个参会城市当地几点、
  该不该这个点开。**纯本地**，不联网。
  - 复用 `worldclock` 的城市表与偏移函数 —— **不维护第二份城市表**：两份迟早不一致，
    而不一致之后没人知道哪份对。星期几也交给 `Intl`，不从 `MM-DD` 反推。
  - **只存"我说几点开"**，不存各城几点：后者是算出来的，存下来就会与夏令时变更对不上。
  - 排序按"离本地时差从小到大"，与本地同时的排最前。顶部给一句总评
    （"纽约那边半夜，换时间更体面"），不必自己扫四行。
  - 半小时时区也说得出来（"晚 2.5 小时"）—— 又一个不手写时区表的理由。
  - **周末优先于时段**：周六上午 10 点在"工作时间"区间内，但它显然不是工作时间。
- **记账**（`ledger.ts` + `LedgerCard.vue`）：本月花费、分类占比、14 天趋势、最近 8 条明细，可翻月。
  - **金额全程是整数「分」**，只有显示才除以 100。`0.1 + 0.2 !== 0.3`，
    一个月几十笔浮点加下来总额会差出几分钱，而"账对不上"是这类工具唯一不可原谅的失败。
  - `parseAmount` 走**字符串切分**：`"12.30"` 用 parseFloat 会得到 1229（少一分）。
    第三位小数直接拒收 —— 记账场景下"我不知道该不该进位"比"这条输了"更糟。
  - 分类固定 8 类：自由文本会让"按类汇总"退化成一堆只出现一次的类，而这张卡回答的是"钱去哪了"。

### 测试与门禁

- 新增 57 条单测：`ledger.test.ts` 30 条（含 30 笔 0.1 元的浮点陷阱、跨月跨年的趋势条）、
  `meeting.test.ts` 30 条（含 BST/EDT 夏令时、跨日会议、周末优先、半小时时区）、
  `cardData.test.ts` 补 12 条（记账清洗 + 会议时间归一）。
- **这一轮抓到三个真 bug**：
  ① `parseAmount` 先 `replace(/,/g,'')` 再校验，把 `12,34`（千分位分组写错）变成合法的 `1234`
     —— 用户敲错的钱被悄悄记成另一个数，账目对不上时没人知道自己敲错过。改成**先验格式再剥**。
  ② `slotVerdict` 写成 `hour < 9 → sleep` 之后紧跟 `hour < 8 → early`，**`early` 这个分支永远走不到**。
     已按"从早到晚依次判"重排，并补一条"五种判定都真的能走到"的回归断言。
  ③ 会议时间用 `padStart(5,'0')` 归一，`'9:5'` 会得到 `'009:5'` ——
     一个比非法输入更糟的东西（它看着像时间）。换成 `normalizeHhmm`（按小时与分钟分别补）。
- 另有 4 处是我自己新写的测试断言写错了（伦敦 10 月是 BST+1 所以是 13:00 不是 23:00、
  `relativeLabel` 的"早/晚"说的是时钟领先方向、`new Date(2026, 8, 1)` 才是九月、0.1×30 = 300 分）。
  全部按实际核对后改正 —— 记在这里是因为"断言写错"和"实现写错"要分清，否则下次会顺手把实现改坏。

## 批次 4-①：四张新卡（生日提醒 / 每日聚焦 / 月度统计 / 随机抽签）（2026-10-04）

注册表 24 → **28**，「添加卡片」菜单 **23 项**。这一批的共同点是**零新架构**：
三张复用已有引擎口径，一张扩既有 RNG 模块。唯一的架构动作是被逼出来的（见「测试与门禁」里的 `doneAt`）。

### 新增

- **生日提醒**（`birthday.ts` + `BirthdayCard.vue`）：月日 + 可选出生年，**纯本地**。
  两条口径由引擎钉死，不让各张卡各算各的：**没有出生年就没有年龄**（不编一个数字出来）、
  **2 月 29 日在平年落到 2 月 28 日**。跨年判定只比"月日"大小，不比"今年还剩几天"——
  后者在 12 月 31 日与闰日附近会差一整天。名单同一天按**拼音序**排（`localeCompare`），
  所以界面上顺序不会随输入顺序飘。
  两个形态：`list`（最近 5 位）/ `next`（只报下一个，2×2 装得下）。
- **每日聚焦**（`focus.ts` + `FocusCard.vue`）：待办里**第一条没做完的**顶到眼前。
  **刻意不做排序 / 优先级**：待办的顺序是用户排的，替他重排等于替他做决定。
  它与待办卡读同一份 `cardData.todos`，所以在待办卡里打勾，这里立刻换下一条。
- **月度统计**（`focus.ts` 同一文件 + `MonthStatCard.vue`）：本月完成率与欠账。
  **分母不是"全部待办"** —— 一条上月写、本月没碰的待办不该稀释本月的完成率；
  口径 = 本月完成的 + 本月还没做完的。
  没有完成时间的旧条目**不进任何月份**（引擎不猜），卡上会写明"有 N 条旧记录没算"。
- **随机抽签**（`random.ts` 加 `pickWeighted` + `PickCard.vue`）：一份名单抽一个，可加权。
  权重 0 = 永远抽不到（不是等概率）；全 0 权重 → `null`，界面显示"权重全是 0，抽不出来"，
  不返回第一条。**名单一改，上一次抽到的结果立刻作废** —— 否则会出现"上一次抽到张三"对新名单生效。

### 数据模型（向后兼容）

- `Todo` 加 `doneAt?: number`（完成时刻）。月度统计需要它，而原先只有 `done: boolean`。
  **可选字段**：v1 数据与旧备份读得进来。勾选时写入、取消勾选时删掉（否则"完成时间"会指向
  一个不再成立的过去）。清洗层对 `NaN` / 非数字 / 未完成却带着 `doneAt` 一律当作没有。
- `CardData` 加 `birthdays` 与 `pickList`，都是**用户写的内容**，因此进 `cardData`、跟着完整备份走。
  生日 2 月 29 日合法、非法出生年不带 `year`；抽签权重夹在 0–99，坏值回 1 而不是 0
  （0 意味着"永远抽不到"，一个坏权重不该让整张卡失效）。

### 测试与门禁

- 新增 63 条单测：`birthday.test.ts` 24 条（含闰日 1900/2000、平年落 28、跨年只有 1 天）、
  `focus.test.ts` 16 条（含"月末 3/31 完成在 4/1 看属于 3 月"、"坏时间戳不算进本月"）、
  `random.test.ts` 补 8 条加权抽签、`cardData.test.ts` 补 14 条清洗。
  **其中两条断言当场抓到真 bug**：`isValidBirthday({month:2, day:29})` 因"按平年判上限"被误拒；
  同日排序按拼音序（李 < 张）而不是输入顺序 —— 前者已修，后者把断言改成钉死拼音序并加"反序输入得同一结果"。
- **`vue-tsc` 进 `typecheck`（新增门禁）**：此前 `tsc` 只看 `.ts`，**26 个 `.vue` 文件从未被类型检查过**。
  接上第一件事就是抓到两个坏 import 路径 —— `CountdownCard.vue` / `ElapsedCard.vue` / `HabitCard.vue`
  从 `'../cardData'` 引（不存在），`WorldClockCard.vue` 从 `'../store'` 引（不存在）。
  四处都是 `import type`，构建时被擦除、运行时碰不到，于是**一直没炸**。已全部修正为 `'../../vue/...'`，
  另清掉 10 处未使用的 import。
- E2E「全部卡上版」夹具不再写死 24 个 id，新增一条断言"夹具与注册表同源"：
  加卡却忘了加进夹具 → 当场红（不必等 80 秒跑完 21 条才发现漏了一张）。
- 「添加卡片」菜单条数**改为从注册表算**（`REGISTRY.length − 5`），不再写死 19。
  写死的数字每次加卡都要人改，而改的人往往顺手改成"当前值"，那条断言从此再也拦不住任何东西。

## 适配层瘦身、备份带来历、文档口径归一（2026-10-04）

### 新增

- **备份包带来历**（`backup.ts`）：`createdAt`（ISO 8601）+ `app` 现在会解析进 `ParsedBackup.meta`，
  恢复确认框在**覆盖之前**把「导出自 Modulo 哪个版本、哪天」摊出来。一份备份会跟着用户换机器、
  换版本到处搬，回答不了这个问题时覆盖就是在赌。时钟走 `BackupInput.now` 注入，所以
  「包里带导出时刻」这件事本身可测，不依赖真实时钟。
  v1 旧包没有 `createdAt` → `meta.createdAt` 报 `null` 并留一句 warning，**不当成坏包**。
- `useProjection` / `useElementWidth` / `useCellFocus` 三个 composable（新增）：
  把 `App.vue` 里的断点投影与 ResizeObserver 样板、`CanvasEditor.vue` 里的焦点跟随四函数拆出来。
  行为不变（542 → 545 条单测全绿，E2E 21 条照旧）。

### 修复

- 设置面板标题原写「外观」，但面板里装着方案册、备份、桌面、更新四块 —— 名不副实。改为「设置」，
  里面的分节标题（视觉方向 / 明暗 / 强调色 / 桌面）继续说明各段是什么。
- `docs/ARCHITECTURE.md` §6 选型表有三行把「初选」写得像「现状」（E2E 写 Playwright、
  持久化写 IndexedDB + 字段级补丁写、动效写自写 WAAPI FLIP）。已改成**初选 → 落地双写**，
  取舍理由留在原处，实现口径以「落地」一侧为准 —— 文档不许把没做的事说成做了。
- §0 那句「MVP 不做托盘、桌面打包」已被 §11 推翻却不改字。已补复核注记：说明越线的是哪两条、
  为什么当初的判断后来变成可控成本（桌面探针当发布前本机门禁），以及哪四条范围纪律至今仍成立。

### 文档

- README 精简重写：删掉逐版本的 sha256 / 字节数 / probe 增删过程这类对读者无用的噪音，
  保留定位、投影断点、键盘语义、24 卡、联网卡取数纪律、备份与数据目录、CI 五步、门禁数字。
- `docs/CARD-CATALOG.md` 批次 4 从平铺愿望清单改成**按场景分组 + 标注真实成本 + P0–P3 排期**的表。
  结论有两条：番茄钟是唯一需要新状态机与新持久化口径的卡，不该由它单张先把架构铺出去；
  下一张该做**生日提醒**（复用 `countdown.ts`，零架构风险）。
- 数字漂移由 `npm run docs:check` 拦下并已对齐：单测 542 → 545 条，受测层分支覆盖 95.02%
  （engine 94.80% + vue 纯模块 95.88%），JS 234.34 kB / CSS 54.37 kB。

## 批次三：五张卡（联网四 + 月相）与共用取数层（2026-10-04）

注册表 19 → **24**，「添加卡片」菜单 **19 项**。四张联网卡走**同一个取数口径**（抽成
`useRemote`）：首次渲染才查、TTL 内不重复查、取不到保留上一份并如实说；收窄响应仍是各卡自己的
纯函数（真夹具单测）。

### 新增

- **汇率**（`fx.ts` + `FxCard.vue`）：open.er-api（**免 key**）常用币对美元的牌价 + 一行换算。
  交叉汇率自己算（`rate[to] / rate[from]`），不为每个货币对再发请求；166 种货币都在下拉里。
- **空气质量**（`air.ts` + `AirCard.vue`）：open-meteo air-quality，美国 AQI 六段（边界值逐个有单测）。
  **城市跟着天气卡走**（读 `modulo.weather.v1`）—— 用户已经选过城市，再问一遍是骚扰。
- **GitHub 仓库**（`ghrepo.ts` + `RepoCard.vue`）：星级 / 未决 issue / 最后推送 / 语言；
  **api.github.com 本来就在 CSP 里**（更新检查用它），不为一张卡再加域名。仓库名可换（自己的 key）。
- **HN 热榜**（`hn.ts` + `HnCard.vue`）：前 5 条标题 + 分数 + 评论；**一次刷新 = 1 个列表 + 5 条详情**，
  卡上如实写清楚。桌面壳里点不开外链（`target="_blank"` 在 WebView 里没反应），所以标题在桌面只作文本。
- **月相**（`moon.ts` + `MoonCard.vue`）：朔望月近似（锚点 2000-01-06 新月），**纯本地、不加 CSP**；
  八相命名与照亮比例有单测，卡上写 **≈**（±半天）。
- **共用取数层 `useRemote`**：四张联网卡同一套流程只写一遍。它带 `freshKey` —— **缓存属于哪个目标**
  （城市 / 仓库名），目标一变立刻重查，而不是等 TTL 过期（天气卡修过的那个坑，这里做成通用的一条）。
  与 `useUpdateCheck` 同层级：网络胶水不进单测门禁，验收在 E2E 与"取不到是合法状态"上。
- **CSP 加三行**（生产 + dev 两处）：`open.er-api.com` / `air-quality-api.open-meteo.com` /
  `hacker-news.firebaseio.com`。现在这个应用一共连 5 个域名，全部 GET、全部不带凭据。

### 测试与门禁

- 引擎层新增 **38 条单测**（五个模块，夹具全是**当轮抓的真响应**）；单测总量 499 → **542（50 文件）**。
- 「全部卡上版 × 三档视口」的夹具 19 → **24 张**，继续自动卡新卡的字号/裁字/溢出。
- 抓到并修掉：`air.ts` 又用了一次 `URLSearchParams`（引擎包构建没有这个类型，老坑）；
  `daysToFullMoon` 的测试上限写错（满月后到下一次满月是**一整个**朔望月，实现是对的）。

## 九张新卡（菜单 14 项）与卡片目录：通往 40 张（2026-10-04）

「四张新卡」之后用户仍说不够：**目标是 40 种卡**。这一轮把目录（`docs/CARD-CATALOG.md`，
四批 40 张、每张标注引擎与数据源）立成文档，并交付**批次 2 的九张**，注册表 10 → **19**，「添加卡片」
菜单 5 → **14 项、按分组渲染**（时间 / 记录 / 工具 / 联网 / 专注——40 张的平铺列表没法翻）。

### 新增（全部本地计算，不联网）

- **计算器**（`calc.ts`）：四则 / 括号 / 一元负号 / 百分比。**递归下降解析、没有 `eval`** ——
  表达式是用户敲的，`eval` 等于把任意代码执行挂在计算器上。除以零、语法错各有各的文案；
  浮点显示修到 12 位有效数字（`0.1+0.2` 显示 `0.3`）。
- **单位换算**（`convert.ts`）：长度 / 重量 / 温度 / 面积 / 速度 / 数据量六类，系数表 + 温度三公式单列；
  斤、亩在表里。`1 英里 = 1609.344 米`这类硬事实各有单测，往返互相校验。
- **日期工具**（`dtools.ts`）：星期几 / 相差几天 / 加减 N 天 —— **复用倒数日的解析与日历日口径**，
  同一个日期在两张卡里不会算出两个答案。
- **正计时**（复用 `countdown.ts` + `ElapsedCard.vue`）：「戒烟第 132 天」—— 已过天数 + 1 的大字卡。
- **颜色工具**（`color.ts`）：HEX / RGB / HSL 互转 + WCAG 对比度（黑白 = 21 有单测）与「配白字还是黑字」建议。
- **文本统计**（`textstat.ts`）：字符按**字素簇**数（`Intl.Segmenter` —— 三人家庭 emoji 是 1 个字符，
  按码点是 5、按 UTF-16 是 8）；词按「CJK 一字一词 + 拉丁连续串」的中英混排口径。
- **随机数**（`random.ts`）：区间整数 / 骰子、可选不重复。**RNG 注入**而非引擎摸 `crypto`
  （包构建的 lib 里没有它）—— 测试用固定序列把区间与去重钉死，卡里才递真随机。
- **进制转换**（`baseconv.ts`）：2–36 进制，**BigInt** 防 2^53 以上丢精度（`9007199254740993`
  这种 Number 会数错的数有专项往返单测）。
- **习惯打卡**（`habit.ts` + `HabitCard.vue`）：一周格子 + 连续天数。streak 口径：**今天没打卡不归零**
  （锚点取今天或昨天里更晚的）。内容（名字 + 打卡记录）进 `cardData`，跟着完整备份走。

### 菜单与结构

- 「添加卡片」菜单**按分组渲染**（组头 + 各卡说明）。分组数据用普通数组而不是 Map ——
  Map 的 v-for 解构顺序在模板里出过一次渲染歧义（组头显示成数字索引、条目全空），换成数组后无歧义。
- 身份色复用现有 5 色；年历挪到批次 4（一张卡 500+ 个 DOM 节点不划算）。

### 测试与门禁

- 引擎层新增 **65 条单测**（八张卡的纯逻辑，三条实现缺陷与四处测试笔误都在红绿之间修掉）；
  cardData / 备份层跟着加。
- 「全部卡上版 × 三档视口」那条 E2E 的夹具从 10 张扩到 **19 张**，继续卡不溢出 / 不裁字 / 最小字号。
  它在批次 2 里又抓出**批次 2 自己组件里 7 处字号下限低于 11px**（脚本一次性抬起）——
  这条测试对每张新卡都会自动生效，是 40 张卡计划能安全推进的前提。

## 四张新卡：月历 / 时间进度 / 世界时钟 / 倒数日（2026-10-04）

起因是一句反馈：**「添加卡片」里能加的东西太少了** —— 出厂版面（核心 5 张）已经占满，而注册表只有 6 种卡，
菜单里就只剩天气一张。根子不在入口，在**整个应用只有 6 种卡**。这一轮补四张，菜单变成 5 项。

### 新增

- **月历**（`calendar.ts` + `CalendarCard.vue`）：固定 6 行 × 7 列（行数不随月份跳，版面不抖）、
  今天高亮、周一起、可翻月（只影响看，不改任何数据）；`today` 形态只报今天。
- **时间进度**（`progress.ts`）：今天 / 本月 / 今年三条进度 +「今天还剩 N 小时、今年还剩 M 天」。
  **唯一一张不用输入也不会过时的卡** —— 每看一眼都在动。闰年、跨零点、23:30 这些边界各有单测。
- **世界时钟**（`worldclock.ts`）：最多 4 个城市（9 个可选），显示当前时间与对本地时差。
  **偏移表一行都不手写**：夏令时、半小时时区（+5:30）全交给 `Intl`；引擎只给绝对事实
  （某地此刻的 `HH:mm`、日期、偏移分钟），"早/晚几小时"是纯函数 —— 测试因此不依赖跑测机器的时区。
- **倒数日**（`countdown.ts` + `CountdownCard.vue`）：名字 + 一个日子 →「还有 N 天」。
  **内容存 `cardData`，因此跟着完整备份走**；与"世界时钟选哪些城市"（偏好，自己的 key）分开，
  判准就一句话：用户写的字进备份，选哪个城市 / 皮肤不进。
- 注册表给**每张卡加了一句说明**（`blurb`），「添加卡片」菜单显示它 —— 十张卡靠名字猜不出是干什么的。

### 测试与门禁

- 引擎层 **50 条新单测**（月历 10 / 进度 12 / 世界时钟 14 / 倒数日 14）；`cardData` 与备份层跟着加
  （备份的确认框与导出提示会如实说"设过倒数日"）。
- **新增一条 E2E：十张卡同屏 × 三档视口**（不溢出、不裁字、最小字号 ≥11px）。它当场抓到两个真缺陷：
  1. **字号下限低于 11px**：天气卡 3 处 + 新卡若干处（`clamp(9px…)`）。项目的公开承诺是
     "任意叶子文本 ≥11px"，而天气卡既不在出厂版面、也不在 8 张模板里 —— **这条承诺从没被任何断言看过**；
  2. **类名撞车**：月历内部的日期格也叫 `.cell`、月格也叫 `.grid`，而"卡片"的选择器正是 `.grid .cell` ——
     测试里 10 张卡被数成 52 个（42 个是日期格）。在编辑器里这会让拖拽点错目标。已改名
     `.day-cell` / `.month-grid`。
- starter 不变式就地改正：出厂版面 = **核心 5 张**，其余（天气 + 四张新卡）一律由「添加卡片」按需加；
  并加了一条防空转断言（"至少要有一张可添加的卡"）。
- 卡片身份色**复用现有 5 色**（不为一个身份色再扩令牌集，§5 记着"只有 5 色"）。

### 一条留给下一轮的观察

- 四张新卡都**没进 8 张模板**：模板给的是"起点"，新卡是"起点之后"的选项。要不要为"仪表盘型"用法
  加一张含月历 / 进度 / 世界时钟的模板，等真有人这么用再说 —— 模板表刚被提醒过"8 张够用"。

## 天气卡取数层的两个缺陷（2026-10-04）

0.4.0 之后的一轮，**只动 `src/vue` 与 `tests`，不动 `src-tauri`、不重新编译桌面壳**。
（本轮与另一个 agent 的更新链路验证并行进行，作业面分工记在 `docs/AGENT-COORD.md`。）

### 修掉的真问题

- **天气卡会张冠李戴**（P1）：`WeatherCard` 的城市名用 `cityId` 渲染，内容却来自 `snapshot`。
  换城市那次请求失败时，两者就不一致了 —— 界面变成**「标题写着上海、内容却是北京」**，而且没有任何提示。
  这恰好违反了这张卡自己定的那条规矩（"一份不显示新鲜度的天气数据比没有更糟"）：
  它不但显示了不新鲜的，还显示成了别的城市的。
  修法是让界面显示**数据自己的城市**（`snapshot.place` —— 数据本来就带着归属），
  并在两者不一致时于脚注如实写出「显示的还是 X 的数据」。
- **换城市有请求竞态**（P1）：连换两次城市时两个 fetch 同时在飞，`snapshot` 由**后回来的**那次写入 ——
  而 `cityId` 早就是第二次那个了。没有序号防护，慢的那个回来就把对的覆盖掉，成功与失败两条路径都会错。
  修法：`load()` 带序号，过期响应直接丢。
- **换城市失败后会沉默 30 分钟**（P2）：`ensureFresh` 只比 TTL 不比城市。换城市那次失败后，
  手上留着的是上一个城市**且新鲜**的数据，于是接下来每次挂载都直接 return ——
  新城市要等 TTL 过期才被想起来。修法：TTL 之外再加一条"这份数据是不是当前选中的城市"。

### 验证

- 新增 `tests/vue/weather.test.ts`（**13 条**）：TTL、坏缓存回落、失败保留旧数据、失败不写缓存、
  三种失败各自的说法、两个竞态、非 `Error` 抛出。
  假 fetch 用**可控的 deferred**（测试自己决定谁先落地）—— 用 `setTimeout(0)` 赌先后顺序的测试不是测试，是抽奖。
- **三条修复都做了变异自检**：撤掉防护后测试立刻报红，其中一条直接复现「期望上海、收到北京」。
  `useWeather.ts` 分支覆盖 **93.33%**，已纳入 `vitest.config.ts` 的 vue 层门禁。
- 全量：368 单测（33 文件）绿、受测层覆盖 94.17%、typecheck 干净、build 干净。

### 一条"没到得了"的设计注记（不是已知缺陷）

- 有人问过"放两张天气卡、两个 `useWeather()` 实例各自发请求、跨实例 TTL 不成立怎么办" ——
  **这场景在当前数据模型下到不了**，三层都堵着：`addItem` 撞到同 id 直接 `return null`、
  「添加卡片」菜单只列还没在版面上的模块、盘上数据过 `sanitizeItems` 时重复模块只留第一条。
  所以暂时不需要为它做单例化；**若将来真放开"同种模块多实例"**，再把 `useWeather` 的状态提到
  `provide` 层（会动 `src/App.vue`）。

## 0.4.0 —— 应用内更新、引擎抽成包、天气卡与「添加卡片」（2026-10-03）

v0.3.0 之后的一轮。**新增用户可见的能力：应用内更新（下载→验签→安装→自重启）、天气卡、添加卡片。**

### 新增

- **应用内更新**（设置页 → 版本）：0.3.0 只能"告诉你有新版，去看下载页"，现在把
  「检查 → 下载 → **本地验签** → 拉起 NSIS 静默升级 → 自重启」整条接上（`tauri-plugin-updater` + `-process`）。
  **与代码签名是两件事**：这里用自生成的 minisign 密钥对（免费，公钥内嵌在 `tauri.conf.json`），
  Authenticode 证书仍然没有（对照表与密钥位置见 §11.6）。三条克制不变：检查 / 下载 / 安装都由用户点，
  启动不联网；下载完成停在"重启并安装"，不偷偷装。
  **实测不是"配好了就算"**：本地假端点 + 真插件端到端跑通 —— 正向（假版本 9.9.9）界面停在
  「下载完成，签名校验通过」；反向（签名数据改一个字符、格式仍合法）报
  「The signature verification failed」——打到的是密码学验签那一层。
- 配套：`scripts/make-latest-json.mjs` 生成更新清单，且**自检**签名里必须有 `version:` 绑定
  （客户端开着 `requireSignedVersion`，没有绑定的包会被拒收，宁可脚本里就红）；
  MSRV 1.77 → 1.90（插件稳定版的下限）；`serde_json` 回到依赖表（`plugins` 段的代码生成需要它，注释已写明别再删）。
- **引擎抽成 `@modulo/engine` 包**（`packages/engine/`，从 `src/engine/` 整体 `git mv`，保留提交历史）：
  让 93% 分支覆盖的引擎从"应用内部的一个目录"变成**可分发的资产**。仓库内按**源码**消费
  （vite / vitest / tsconfig 三处 `@modulo/engine` 别名，改引擎不用先构建），对外入口是 `dist/`
  （`npm run engine:build`；`engine:pack` 出 tarball，`prepack` 自动先构建）。
  包边界加了三条硬规矩：不许 `../` 出包（纯度守卫新增断言）、包构建的 `lib` 只有 ES2022 不含 DOM
  （碰 DOM 编译即失败）、CI 加一步「引擎包可独立构建」。
  **消费者冒烟抓到一个真缺陷**：`tsc` 产出的 ESM 里相对导入没带扩展名（`'./types'`）——
  用 bundler 的消费者一辈子看不见，但把 tarball 装进空白工程用 Node 一跑就是 `ERR_MODULE_NOT_FOUND`。
  引擎源码内的相对导入因此统一补上 `.js`（16 个文件），barrel 与 `@modulo/engine/update` 这类
  子路径导入现在都在纯 Node 下验过（`parseLayout` 真跑、`compareVersions` 真跑）。
- **版本号同源也交给机器**：抽包之后版本散到 7 处（`package.json` / `package-lock.json` /
  `Cargo.toml` / `Cargo.lock` / `tauri.conf.json` / `useBackup.ts` 的 `APP_VERSION` / 引擎包），
  `docs:check` 里加了"逐个读出来比"的守卫 —— 0.1.0 那轮"版本号三处不一致"的教训从此由机器盯着。
- **第一张有外部数据源的卡：天气**（`packages/engine/src/weather.ts` + `WeatherCard.vue`）。
  数据源是**实测选出来的**（可达性用 curl、CORS 看响应头逐条比）：open-meteo 不用 key、CORS `*`、
  一个请求连日出日落都给。三条口径写在 `useWeather.ts` 文件头：**首次渲染才查**（版面上没有这张卡
  就一个请求都不发）、**30 分钟 TTL**、**取不到保留上一份并注明"上次没取到"**（卡片底部永远有
  "多久之前更新"）。桌面壳 CSP 相应放行 `https://api.open-meteo.com` —— 这笔记在 §10.15：
  这个应用现在只连两个域名，两个都是 GET、都不带凭据。
- **「添加卡片」入口**（工具条）：8 张模板管的是"起点"，而"起点之后想让版面上多一张卡"这件事
  此前**没有任何入口**（`store.add` 从立项起没有调用方）。现在菜单只列还没在版面上的模块
  （数据模型是单实例），点一下加到第一个空位、一步 Ctrl+Z 退得回；**出厂版面刻意不含天气卡**
  （网络模块不摆进首启版面，`starter.test.ts` 的 `NETWORK_MODULES` 守着这条不变式）。
- 顺带：E2E 19 → **20**（新那条锁"只列缺的 / 点一下真加进来 / Esc 关 / 加满后禁用 / 一步撤销"）；
  引擎层 17 条天气单测 —— 其中一条当场抓出真 bug：`weatherKind` 本来用 `code >= 95` 判雷暴，
  把 1234 这种表外码也算成雷暴了，改成显式列举三个码。
- **发版门禁补一条**（`src-tauri/tests/release_signature.rs`，默认 `#[ignore]`、发布前本机跑）：
  用 `minisign-verify`（**插件同一套实现**）验"要发出去的这颗包的签名，对不对得上应用里内嵌的公钥"，
  并念出 `version:` 绑定。为什么需要它：探针证明"应用能跑"、端到端证明"链路能跑"，
  但**没人验过"要发的这颗包对得上应用里那把公钥"** —— 而这条错了只有用户看得见（点更新被拒）。
  变异自检过：把签名改一个字符，这条立刻红。

### 发布

已发：GitHub Release **v0.4.0**（https://github.com/Levango7/Modulo/releases/tag/v0.4.0）。
**装过 0.4.0 的机器从下一版起可以在设置页里直接更新**（0.3.0 及更早没有更新模块，得手动装这一版）。

- 安装包 `Modulo_0.4.0_x64-setup.exe`：**2 806 839 字节**，`sha256 53c431d5f7971bc8b17265042c1f6e33d35eaac10cff3542df3eaa1bf627ac18`。
- 包内主二进制 `modulo.exe`：**8 099 840 字节**，`sha256 24a5ccc1ab42f8db96adfa34b51164bb04f79358073064b21344a5d1ff5fc833`
  （比 0.3.0 大了约 2.4 MB：更新插件把 rustls/reqwest 那套 TLS 栈带进来了）。
- 构建自 `b27142e`，打包时工作树干净（`src` / `src-tauri/src` / `scripts` / `packages` 里比 exe 新的文件：0 个）。
- **该二进制本机探针 49/49**：原始行 `2026-10-03T08:58:40.667Z 49/49`。
- **三条发版门禁都跑在要发的那颗包上**：① 签名门禁（见上，含 `version:0.4.0` 绑定）；② 本地假端点端到端
  （正向验签通过 / 反向密码学层拒绝）；③ 探针 49/49。
- **发完之后补做的两条验证**（都在已经挂出去的这颗包上）：
  **装/卸门禁** —— 静默装到临时目录（exit 0）→ 目录里 `modulo.exe` + `uninstall.exe` +
  `WebView2Loader.dll` 齐全 → 启动装出来的 exe 页面起得来 → `uninstall.exe /S` 无残留。
  它回答的是"发出去的安装包装出来到底能不能用"，此前没人验过（探针跑的一直是 `target/release` 那颗）。
  **真客户端 × 真线上端点**：一颗版本号伪装成 0.3.0 的客户端打线上 `latest.json`，两次成功检出 0.4.0；
  但**同一台机器无代理直连时链路会抖**（一次检查 `error sending request`、2.8 MB 安装包只跑到 ~66 KB/s），
  机制没问题、是链路问题 —— 用本地限速端点做确定性验证（3 MB / 32 秒）时检出→下载→验签全通、面板稳定。
  另外两条实测记在 §11.4 / §11.6：**安装包里的 `modulo.exe` 与 `target/release` 那颗哈希不同**（NSIS 会打补丁，
  尺寸不变）；**不带更新私钥时安装包能打出来、但最后那步签名会让 build 硬失败**（这是 §11.7 里
  "要不要把私钥放 CI"那笔账的前提）。
- Release 同时挂 `Modulo_0.4.0_x64-setup.exe` / `.sig` / `latest.json` 三件 —— 端点
  `releases/latest/download/latest.json`，这就是"装过 0.4.0 的人能应用内更新"的全部机制。
- tag `v0.4.0` 落在本笔发布记录提交（代码与构建源 `b27142e` 相同；构建源那笔的 CI 因一处文档体积
  数字滞后 0.08 kB 而红，修正随本笔进库）。

## 0.3.0 —— 完整备份、版本检查、网页版托管、组件拆分（2026-10-03）

v0.2.0 之后的一轮（含被本节取代的 0.2.1：标签页图标与两张模板）。
**新增用户可见的能力：完整备份、版本检查、网页版。**

### 修掉的真问题

- **卡片内容不在导出链里（P0，唯一一条真数据丢失风险）**：原来「导出当前布局」只走 `docToJson`，
  而便签 / 待办 / 速记的正文存在另一个 key（`modulo.carddata.v1`）里，**从来不在任何导出路径上**。
  后果：用户以为"导出过了"，换机器时版面回来了、写的字留在旧机器上。
  现在有独立的**完整备份**（`kind: 'modulo.backup'`）：版面 + 方案册 + 卡片内容打进一个 JSON，
  恢复时**先把包里有什么摆出来再问一次**（几个模块 / 几条待办 / 有没有便签正文），确认才覆盖。
  纯函数在 `src/vue/backup.ts`（14 条单测），胶水在 `useBackup.ts`。
  顺带解决两件旧事：备份能认出**旧版导出的布局 / 方案册文件**并照样逐条清洗；旧文件不会因为格式升级而导不进来。
- **「文档里的规模数字」从今天起由机器核对**：CHANGELOG 里那句"覆盖率只高出阈值 0.95 个百分点（90.95%）"
  在同一时刻的实测已经是 91.72% —— **这句本身就是漂移的证据**。
  新增 `npm run docs:check`：实跑 vitest + 量 dist 体积，核对文档里**认领了规模数字**的行。
  刻意只认显式标记过的行（`<!-- facts -->`）：ARCHITECTURE §10 的实现状态表里记着 87/87、93/93、
  41.0 kB 这些**历史**规模，全文扫描必然误报，而一条会误报的检查等于没有检查。
  守卫做过变异自检：把 312 改回 262 立刻报红。已进 CI（`verify` job 第 8 步）。
  **首跑 CI 就抓到它自己的第一条真问题**：覆盖率写到小数点后两位、按等值核对，会被环境抖动
  打红 —— 同一份代码 CI 两次跑出 93.74 / 93.75，本机（Node 26）与 CI（Node 22）的 V8 对
  个别文件的分支计数也不一样（`serialize.ts` 97.29 vs 97.22、`validate.ts` 89.36 vs 89.58）。
  所以覆盖率这条规则改成**下限承诺**：文档写 `≥93.7%`，机器核对"实测 ≥ 行里最严的那条下限"
  （门禁 ≥90% 也顺带被这条覆盖），其余数字仍等值核对。
- **E2E 的构建把 `NODE_ENV=test` 泄漏进了产物**（复核时抓到，本会让 CI 一提交就红）：
  `vitest.e2e.setup.ts` 在 vitest 进程里跑 `build()`，而 vitest 把进程的 `NODE_ENV` 设成 `test`，
  vite 原样烤进产物 —— Vue 走 dev 运行时，163.98 → **201.74 kB**（gzip 60.41 → 74.64），
  并覆盖掉 `npm run build` 的生产 dist。后果：`npm run verify`（绿）后紧接
  `npm run docs:check` 必红（量到 201.75，而文档认领 163.98），而 ci.yml 恰好把
  docs:check 排在 E2E 之后。修法：构建期间显式 `NODE_ENV=production`，构建完还原。
  字节级复现：`NODE_ENV=test` 下手动构建，产出的哈希与 E2E 留在 dist 里的那颗一致。
  顺带说破一件一直没被注意的事：**E2E 此前测的从来不是要发出去的那颗包**。

### 新增

- **版本检查**（设置页 → 版本）：查 GitHub Releases，有新版就显示版本号与下载页。
  **刻意不做自动更新** —— 那要代码签名（证书 + updater 公钥），是另一笔要花的钱；
  而眼下更急的问题是"装过旧版的人根本不知道出了新版"（0.1.0 已被作废，0.3.0 还没发）。
  两条克制：**不在启动时自动查**（一次启动不该顺手发请求），**桌面壳里不显示「打开下载页」按钮**
  （WebView 里 `target="_blank"` 不会打开系统浏览器 —— 一枚点了没反应的按钮比一段可复制的地址糟糕得多）。
  判定逻辑（版本比较 / 认包 / markdown 转纯文本）在 `src/engine/update.ts`，16 条单测。
  **CSP 相应放行** `connect-src https://api.github.com`（`tauri.conf.json`，生产与 dev 都改了）。
- **网页版已部署**（EdgeOne Makers）：拖窗口宽度看投影降档是这个产品最有力的广告，
  而它原先只能靠截图。`vite.config.ts` 的 `base` 改为读 `PUBLIC_BASE`（默认 `/`）——
  托管在子路径时这件事**只在部署之后才暴露**，本地 preview 永远是绿的。
- **CONTRIBUTING.md + issue / PR 模板**：把「引擎不许 import vue」「夹具要自带不能蹭默认状态」
  「校验函数只测返回空等于没测」这几条本项目自己的规矩，写给下一个人看。

### 结构

- **`CanvasEditor.vue` 727 → 530 行**，指针状态机抽成 `useCanvasDrag.ts`（240），
  键盘判定抽成**纯函数** `keyboard.ts`（94，19 条单测）。
  抽它的理由不是行数：那四条互相 interference 的语义（移动让位不弹回、缩放非法就回退、
  6px 阈值、成组含锁定项就整组不动）恰好是本项目对 x-hub 声称的差异点 —— 而它们此前一条断言都没有。
- **`SettingsPanel.vue` 606 → 378 行**，拆出 `BackupSection` / `SchemesSection` / `VersionSection`。
  方案册那块有自己的局部状态（改名中的那条 + 草稿名）与自己的交互模式（拖拽 + Alt+↑/↓），
  混在父组件里时那两个 ref 谁都说不清归谁。
  搬 CSS 时踩了一次：顺手"重写"一遍样式看着整洁，实际丢掉了 `focus-visible` 焦点环与 grip 的 hover 反馈 ——
  已改成整段原样搬运并在文件里注明。
- **覆盖门禁从一层扩到两层**：`src/engine/**`（90%）之外，把 `src/vue` 里**可单测的那几个纯模块**
  （`appearance` / `backup` / `cardData` / `chord` / `keyboard` / `store`）也纳入，分支门禁同为 90，当前 **93.75%**。
  **刻意不圈整个 `src/vue`**：`useCanvasDrag` / `useFocusTrap` / `useBackup` 要真 DOM 与真事件，
  属于 E2E 的地盘（19 条），把它们塞进单测门禁只会逼人写假测试。

### 验证

- 单测 **262 → 331 条**（31 文件）；E2E **19 条不变且全绿**（组件拆分后重跑，证明交互没被拆坏）。
- 引擎分支覆盖 91.72% → **92.32%**；纳入门禁的受测层整体 91.72% → **93.75%**（`serialize.ts` 与 `update.ts` 是 100%）。
- `tsc --noEmit` 干净；`vite build` 干净。
- **迁移表补上真调用方**（`serialize.ts`）：早先那个 `migrations: Record<fromVersion, ...>` 占位接口
  全仓无调用方，是"文档说有、代码没有"的典型。现在 `parseLayout` 每次读盘都过 `migrate`，
  管道有单测证明能跑通多步链。
  写测试时踩了一次值得记的：先在测试里**自己模拟**了一遍迁移循环，于是生产代码那几行一次没跑到 ——
  覆盖率从 91.72 掉到 91.55 才暴露。改成真往表里装一条假想迁移再撤回，才算测到东西。

### 发布

已发：GitHub Release **v0.3.0**（https://github.com/Levango7/Modulo/releases/tag/v0.3.0），
tag 落在 `4c5b54c` —— 与 v0.1.x「tag 落在版本号定型那笔」差了一次核对修复：版本定型那笔
`5d2c642` 上带着会被环境抖动打红的 docs-check（见上「修掉的真问题」第三条），发布点不该是这个状态。

- 安装包 `Modulo_0.3.0_x64-setup.exe`：**1 865 657 字节**，`sha256 0b879d72631a7a72d182e67fb31a460104b7365b696448e2a6e1b21ae18d6779`。
- 包内主二进制 `modulo.exe`：**5 711 872 字节**，`sha256 3b475a5b7c2873cb7d6d56a92a3816719716221ae45bd8d2d057194e37778264`。
- 构建自 `4c5b54c`，打包时工作树干净（`src` / `src-tauri/src` / `scripts` 里比 exe 新的文件：0 个）。
- **该二进制本机探针 49/49**：原始行 `2026-10-03T05:02:28.732Z 49/49`（本机 13:02:28），来自 `evidence/probe-history.log`。
- **网页版两份**：公开入口 [levango7.github.io/Modulo](https://levango7.github.io/Modulo/)（GitHub Pages `gh-pages` 分支，
  `PUBLIC_BASE=/Modulo/` 构建、源 commit `4c5b54c`；仓库本就是 PUBLIC，Pages 直接公开）；EdgeOne Makers 那份也重新
  `-e production` 部署过（deployment `dpilox2485fy`），但它的域名**按平台设计带 token 签名**（裸域名 401，
  `type:"preset", isTld:0`，CLI 没有放开公开访问的入口）—— 所以 README 的公开入口指向 Pages，EdgeOne 那份只作控制台预览用。
- 本机构建的一个坑（记下来省下一次排查）：默认工具链是 `stable-x86_64-pc-windows-gnu`，`tauri-winres` 要
  `windres` —— 构建前需 `set PATH=D:\msys64\mingw64\bin;%PATH%`，否则 build script 直接 panic
  （`NotAttempted("windres")`），而 CI 的 windows-latest 走 MSVC 不会遇到。

## 0.2.1 —— 两张常用模板 + 桌面自检的 CI 化排查（2026-10-03，未单独发布，内容并入 0.3.0）

v0.2.0 发布后接着做的事。**这一节含产品代码改动（模板表加两张），所以攒够一批要发 0.2.x / 0.3.0**
—— 本节原先写的是"没有产品代码改动"，那句在加完模板后就不成立了，就地改正。

### 新增

- **标签页图标**：`index.html` 原先**没有任何 `<link rel="icon">`**，也没有 `public/` 目录 ——
  浏览器标签上一直是系统默认地球，而产品图标其实早就存在（`build/icon.svg`、`src-tauri/icons/`）。
  现在 `public/favicon.svg` 是 `build/icon.svg` 的**逐字节副本**，另配 `favicon.png`（取自桌面壳的 32×32）
  给不认 SVG favicon 的内核兜底。
- 配 **3 条资产守卫**（`tests/assets/favicon.test.ts`）：两份 SVG 必须逐字节相同（防漂）、
  PNG 必须就是桌面壳那套 32×32、`index.html` 每个 icon 的 `href` 指向的文件必须真存在。
  守卫做过变异自检：换文件、改一个字节都判红。真浏览器验收：两个 link 在位，`/favicon.svg`
  返回 200 `image/svg+xml`，内容含 M 网格坐标与三色 `#171512 / #F2EDE4 / #E4572E`。
- **「大字时钟」**（2 张卡）：左半大时钟、右半宽便签，各 6 列 × 3 行。给"摆着看、几乎不操作"的人 ——
  原来 6 张里最少的也有 3 张卡，这张是真正的两件套。
- **「会议记录」**（3 张卡）：左侧长速记 6×8 记要点，右上时间 6×3，右下行动项清单 6×5。
  边听边记还要收尾待办，是原表里完全没落点的用法。
- 两张都由现成的 47 条模板守卫覆盖（0 空洞 / 逐格照搬 / tidy·spread 不动点），
  实机核过 1440 与 390 两档：390 单列、`hScroll=false`。
- **选择器加宽到 4 列，8 张不用滚就能看完**：`.picker` 从 `min(920px)` → `min(1180px)`。
  选"加宽"而不是"压卡片高度"，因为预览只有 96px 高、再压就看不出排法，而看图挑排法是这个弹层唯一的价值。
  实测 1440×900 从「3 列 × 3 行、内容高 862 > 可视 759（要滚）」变成「4 列 × 2 行、621 = 621（不滚）」。
- 为此补 **2 条 E2E 断言**（18 → **19 条**）：1440×900 下"行数 ≤2 且不出现内部滚动"，
  以及**出厂默认窗口 1280×800** 下"全部模板不用滚看完 + 无横向滚动"。
  第二条才是关键 —— 1280×800 是 `fit_size` 的默认档，只测 1440 等于测一个不存在的默认。
  守卫做过变异自检：宽度改回 920px，两条立刻红（`3 行` / 内容高 > 可视）。
- 规模：前端单测 249 → **262**（27 文件；含 3 条资产守卫）、E2E 18 → **19**，模板守卫 37 → **47 条**；
  引擎分支覆盖 **91.72%** 不变，`templates.ts` 仍 100%。
  （本条上一版写的是"E2E 18 条不变"，那时确实不用改测试；加完防滚断言后就不成立了，就地更正。）

### 两处过程失误，记下来别复用

- **拿管道的退出码当命令的退出码**：`npm run verify | grep ...` 的 `$?` 是 grep 的，
  有一次 E2E 报了文件级 `FAIL`（19 条全过、错误在测试之外）却被我读成"exit 0 全绿"。
  正确做法是把输出重定向到文件再看 `rc=$?`。复跑三次 `rc=0`、无 `FAIL` 行 ——
  **那次单发红至今没归因**，只能算 n=1 未复现；再遇到就从 teardown / globalSetup 查，别猜产品。
- **窄屏"排版崩了"的截图是我自己造成的**：给自动化浏览器 `browser_resize` 到 390 后没复位，
  用户看到的是最大化窗口里 343px 的页面。测量环境用完必须复位，否则它看起来像产品缺陷。

### 定位到的事实

- **CI 里那步桌面自检探针是假绿**：`continue-on-error: true` 的步骤失败后 conclusion 仍写 `success`，
  而 `desktop-probe.mjs` 其实一直有"见红就 exit 1"。真相在 artifact 里：**三次独立 run
  （`c4a05a5` / `7603ba8` / `b4cf1b5`）全是 `passed:0 / total:2`、全卡在连 CDP 这一步** ——
  前两次只留一句 `fetch failed`，第三次带上了现场字段。稳定复现，不是抖动。
- **红在 CDP，不在快捷键**：runner 现场 `{"moduloProcs":1,"webviewProcs":6,"portOpen":false,
  "browserArgsPassed":"--remote-debugging-port=9223","withDebugPort":0}` —— 应用活着、WebView2 起着、
  参数传了，但 6 条浏览器进程命令行里**没有一条带这个参数**（runner runtime `153.0.4234.48`；
  本机同一颗 exe 是 `154.0.4258.53`，24 条里 2 条带参数且端口可达）。所以是**环境变量没被 loader 写进浏览器进程**。
- 开头我猜的"runner 交互会话收不到 `SendKeys`"**从未被检验** —— 探针三次都死在连 CDP，投递那段一行没跑。
- **为什么不再往下查**：再切一刀要把参数改由 Rust 侧传，那会改变所有用户的 WebView2 启动参数；
  为一个 CI 步骤的便利动用户机器的行为，收益不匹配。探针的定位就此定死：**发布前的本机门禁**（跑在要发的那颗二进制上）。
- **处置：CI 里那步已摘掉**。`.github/workflows/ci.yml` 删去探针步骤与 `probe-report` artifact 上传，
  `desktop` job 回到 10 步、无 `continue-on-error`（改完 `yaml.safe_load` 核过步数与残留）。
  判据一句话：**一步红既不拦发布、又不带可用信息，就只是噪音。**

### 三条测量纪律（都是本轮踩出来的）

- `continue-on-error` 的步骤**绿了不算数**，必须读它自己写的产物；所以观测型步骤交付时要配 artifact。
- **测量手段不该改动被测对象**：把 `stdio` 从 `ignore` 改成 `pipe` 去收 stderr，应用以 **101 panic** 死了
  （Rust 的 `print!` / `eprintln!` 写坏管道是 panic，不是静默丢），49/49 掉到 33/35。已回退。
- **`Promise` 塞进 `JSON.stringify` 会打成 `{}`** —— 现场字段宁可 await 到底，别留一个看起来有值的假字段。

## 0.2.0 —— 2026-10-03

版本号四处对齐（`package.json` / `Cargo.toml` / `Cargo.lock` / `tauri.conf.json`）。

出厂那张"通用"排法修好之后，下一个问题自己冒出来：它凭什么是所有人的起点？这一层补的是
**默认 → 建议 → 自定义**中间那格。

### 新增

- **6 张版面模板**（`src/engine/templates.ts`）：通用 / 极简专注（只有待办+时钟+便签）/
  开发排障（左侧长速记贴日志）/ 写作收集（速记占满一整列）/ 备考清单（待办摊大成主卡）/
  效率仪表盘（横幅时钟压顶 + 底部通栏）。命名按**职业与场景** —— 用户认得出"我是写代码的"，
  认不出"信息密度均衡型"。
- **模板选择器**（`TemplatePicker.vue`）：工具条「版面模板」，每张卡片上半部是**按真实格子画的
  迷你示意图**（12 列网格 + 模块身份色），下半部是名字 / 这排法在盯什么 / 适用人群 + 卡数。
  卡片是 `<button>`、`useFocusTrap` 锁在弹层内、Esc 分层关闭、390 窄屏单列无溢出。
- **首启自动弹一次**：没有存档**且**没挑过模板才弹；关掉即记为"先不挑"（新增 `modulo.template.v1`，
  已加进 `DATA_KEYS` 否则桌面壳下不落盘、重启就失忆），问第二次就成了骚扰。
- 出厂默认改为**从模板表取 `general`**，`store.ts` 不再自己排第二套坐标（两份真相迟早会漂，
  而且"没存档时看到的"必须和选择器里那张卡片逐格一致）。

### 改掉的旧行为

- **「推荐布局」的二次确认框被选择器吃掉**：确认框防的是误操作，代价是把"我该排成什么样"这个
  更难的问题留给用户。现在点卡片直接换，安全网换成 Ctrl+Z 一步退回 + 弹层里可连点反复比较。
  随之删掉 `.danger` 淡红描边样式（已无按钮使用）。
- 窄屏堆叠编辑器的空版面提示还指着「推荐布局」这枚**已经不存在的按钮**，改为「版面模板」。
  这类漂移是改了控件名忘了改指路文案 —— 全仓 `「…」` 里出现的控件名逐个核对过一遍。

### 测试与守卫

- `tests/engine/templates.test.ts` **37 条**：每张模板不重叠、不出列、**已用矩形内 0 空洞**、
  行数 ≤10、形态与 minW/minH 合法、铺出来逐格等于定义（含形态名）、且是 tidy/spread 的不动点。
  放引擎层的理由就一条：模板的价值在于"排出来是满的"，而这句话必须能被数格子证明 ——
  "靠眼睛看排版"这一轮已经翻过一次车。
- **抓出一条空转守卫**：`validateTemplate` 的「形态不存在」分支用了会静默回退 defaultVariant 的
  `resolveVariant`，于是那个 `!` 永远进不去；而单测只断言它返回 `[]`，守卫退化成什么都不报也不会
  变红。改为按 id 精确查，并补 4 条反向自测（未注册模块 / 形态名不存在 / 小于 minW×minH /
  合法模板仍然 0 条）。教训：**校验函数只测「返回空」等于没测，必须至少一条反例证明它咬得动。**
- E2E 17 → **18**：原「推荐布局二次确认」那条换成两条 ——「点卡片换版面 / Esc 关闭不动 /
  一步撤销 / 迷你示意齐全」+「首启自动弹一次，挑过之后刷新不再拦」。
  `freshPage()` 现在预置"已挑过模板"，否则首启弹层会挡住要真点鼠标的测试。
- 规模：前端单测 201 → **249**（26 文件）、E2E 17 → **18**；引擎分支覆盖 91.33% → **91.72%**。

### 0.1.0 遗留的两条边角（本轮收掉）

- **带修饰键的 Esc 录不进去了**（`CHANGELOG` 0.1.0「已知问题」第 271 行那条，一行修）：录制态把
  任何 `key === 'Escape'` 都当取消，于是 `Ctrl+Alt+Esc` 这类合法和弦永远绑不上 —— 而全局快捷键
  恰恰必须带修饰键。现在只有**裸 Esc** 才是取消。判定抽成 `src/vue/chord.ts` 两个纯函数
  （`toChord` / `isCancelEscape`），配 **10 条单测**钉住；Rust 侧确认 `global-hotkey 0.8.0` 认
  `"ESCAPE" | "ESC"`（`hotkey.rs:319`），所以这个和弦拼出去是注册得到的。
  真机那条落在桌面自检里（+2 项：录 `Ctrl+Alt+Shift+Escape` 提交给 Rust、录完换回基线），
  整轮 **49/49** 跑在 05:25 新链的 `modulo.exe` 上（detail 原样回读键值，换完确实回到了基线）。
- **桌面探针没进 CI**：`desktop` job 现在打包完 exe 就跑 `npm run desktop:probe`，并上传
  `evidence/probe-report.json`。**第一版挂 `continue-on-error`** —— 探针依赖交互会话收
  `SendKeys`，这点在本机为真、在 windows-latest 上我**还没实测**，不拿未验证的东西拦发布；
  看到一次绿就摘掉旗标变成真门禁。
  **首跑实测（`c4a05a5`）：这一步报 `success`，但 artifact 里是 `passed:0/total:2`** —— 红在
  CDP 端口没起来（`127.0.0.1:9223/json/version` fetch failed），还没走到 `SendKeys`。
  结论：`continue-on-error` 的步骤失败也报成功，这类绿必须去读 artifact 才算数（详见 §10.3）。
  **（追记：这条后来被彻底定位并否决了升级路径，见本文件顶部「未发布 —— 桌面自检的 CI 化」一节；
  当时写的"看到一次绿就摘掉旗标"这个前提在 runner 上不成立。）**

### 发布

已发：GitHub Release **v0.2.0**（https://github.com/Levango7/Modulo/releases/tag/v0.2.0），
tag 按 v0.1.x 的惯例落在版本号定型那笔 `ef07a92`。资产由 GitHub 复算过：
`Modulo_0.2.0_x64-setup.exe|1860690|sha256:f4ff0413510809c4…8852559`，与本地一致。

- 安装包 `Modulo_0.2.0_x64-setup.exe`：**1 860 690 字节**，`sha256 f4ff0413510809c44cfbc75e9faad5436f68fcc715488cb42a71a8f528852559`。
- 包内主二进制 `modulo.exe`：5 706 752 字节，`sha256 e99ddec087bb34f8e6277901c7faa6848e1fd2ea35d434f4b2a5b6d6f66e57d9`。
- 构建自 **`2e73795`**，打包时工作树干净（链接时刻 06:01:03，`find src src-tauri/src scripts -newer <exe>` 零命中 —— 记尺寸/哈希之外还要排掉"包比代码早"，见 §11.4）。
- **该二进制本机探针 49/49**：`evidence/probe-history.log` 原文行 `2026-10-02T22:02:51.248Z 49/49`（UTC，= 本机 06:02:51），`probe-report.json` 记 `passed:49/total:49, failed:[]`，跑的就是被打进包里的 `target/release/modulo.exe`。

## 0.1.1 —— 2026-10-03

用户实拍首启界面提出质疑，量出来确实是缺陷，不是观感偏好。版本号四处对齐（`package.json` /
`Cargo.toml` / `Cargo.lock` / `tauri.conf.json`）。

### 修复

- **出厂版面带 37.9% 空洞**：`starterDoc` 把坐标写死（`todo` 在 x=8、`recent` 在 y=9），
  于是时钟与待办之间空 4 列 × 3 行，且 y7、y8 **两整行全空**。现在两带各自铺满 12 列
  （时钟 5×3 + 便签 3×3 + 待办 4×6 竖列 / 速记 4×3 + 最近改动 4×3），实测 **0 空洞**。
  仍保留 `spreadLayout` 兜底，以后改尺寸契约或加模块不至于重新漏。
- **只靠「撑满」补宽度会把速记拉成 12 列横幅**（单卡带会被整组铺满），所以宽度改成显式排，
  并加一条"任何卡不超过理想宽 1.5 倍"的守卫。
- **待办必须留 4 逻辑列**：N=4 档按 `ceil(w/3)` 换算，3 列会压成 1 物理列（实测 159px），
  条目文字被裁 —— 这是改小尺寸时 E2E 报 `clipped=2` 抓到的。
- README 三张实拍图按新出厂版面重拍；旧的 `workbench-spread-1440.png`（"要点了撑满才好看"）删除。

### 测试

- **三条 E2E 原来是在蹭出厂版面的缺陷**：「整理让行数变少」「撑满把缺角铺满」「方案册靠撑满改版面」
  —— 出厂版面一旦不再烂，它们就静默空转。现在这三条自己喂一份乱版面当夹具
  （`SLOPPY_DOC` 就是旧版那份真实出厂坐标），另加一条正向守卫
  「出厂版面：首行带铺满且整屏不留空洞」。E2E 16 → 17 条。
- 新增 `tests/vue/starter.test.ts` 7 条：0 空洞、不留整行空、不重叠、minW/minH 下限、
  理想宽 1.5 倍上限、tidy/spread 不动点。它 import **真注册表**，为此把 `.vue` 组件映射拆到
  `cardComponents.ts`（尺寸契约必须能被 node 环境单测直接 import；抄一份 fixture 进测试，
  等于装一个会撒谎的守卫）。
- 规模：前端单测 194 → **201**（23 → 24 文件），E2E 16 → **17**；引擎分支覆盖 90.95% → **91.33%**。

### 发布

- 安装包 `Modulo_0.1.1_x64-setup.exe`：1 859 053 字节，`sha256 47aad05abc9c5ef2…`，构建自 `53b0ed9`（打包时工作树干净），该二进制本机探针 47/47。GitHub Release 已挂资产；v0.1.0 页面加了「已被 v0.1.1 取代」的声明，但**不动已公开的 tag** —— 已经下载过 0.1.0 的人手里的文件校验和必须继续对得上。

### 本轮踩到的一条方法论

凡是"点一下 X 应该发生变化"的断言，都要先问：**这个变化是 X 造成的，还是默认状态本来就烂**。
默认一修好就挂的测试，说明它测的从来不是那个功能。

## 0.1.0 —— 2026-10-03（首个可安装版本）

范围：`dff4cb4` 起共 52 个提交。这一轮把项目从"本机跑得通"推到
"有公开仓库、CI 全绿、文档与代码对得上账"。

### 新增

- **桌面壳窗口尺寸自适应**（`3ffc7e0`）：默认 1280×800 逻辑档（横向的下限来自产品
  本身 —— 12 列投影在约 1200px 以下就降档；纵向对齐微信/QQ/钉钉/飞书默认窗口的上沿）。
  启动时读主显示器 `work_area()` 逐轴夹取：放得下完全不动，放不下才取该轴 94%，
  下限是配置里的 380×560。1366×768 因此只压高度、不连宽度一起缩。
- **工具条按性质切四区**（`6648738`）：`[信息] ｜ [撤销 重做] ｜ [整理 紧凑 收紧 撑满] ｜
  [推荐布局 外观]`，簇间用 1px 发丝线而非加大间距；每簇包进 `role="group"`，窄屏
  **整簇换行**不拆散。「推荐布局」（唯一会整体替换版面的动作）加淡红描边标记。
- **「推荐布局」二次确认**（同上）：`aria-modal` 弹层，默认焦点在「取消」，Esc 分层关闭
  （先确认框、再设置页），点遮罩取消，文案写明"整体替换 + 立刻写存档 + 可 Ctrl+Z"。
- **待办卡「已完成 N」小标题**（`7b85f21`）：顶栏计数是未完成数，已完成那栏原先没有
  标题，"0 项"旁边挂着三条划掉的任务读起来像 bug；顺带在没有已完成项时不再渲染空 `ul`。
- **起步示例换成日常口吻**（`7c733c1`）：默认待办原本是内部施工记录
  （「把投影不变量跑绿」等），速记也是。结构不变（3 条待办 + 1 条已完成 + 1 条速记），
  所以版面与计数表现和之前一致。
- **`MODULO_WANT_SIZE` 测试接缝**（`ebdb4fd`）：让"夹取分支"能在正常屏幕上实测。
  `parse_size` 严格解析（多一段 / 非数字 / 0 / 负数一律拒绝并回落默认档 + 打日志），
  不设变量时产品路径零变化。
- **键盘连按折叠成一步**（`4c6da76`）：`history.ts` 的 `mergeKey` 合并窗口此前有实现、
  有单测，但生产侧从不传值 —— 而每按一次 `Shift+方向键` 就提交一步，把卡片从 4 列拉到
  12 列要按 8 次、撤销得一格一格爬。现在只有键盘路径带 key（含目标 id），指针路径不带
  （带了会把快速连拖的两次手势误折成一步）。
- **全局快捷键可以在设置页改键**（本轮）：Rust 侧新增 `set_shortcut(kind, chord)` —— 先解旧键再注册新键，
  **新键注册失败就把旧键滚回去**（不留"两条都没绑上"的状态），并拒绝没有修饰键的裸键（全局裸键会吞掉
  系统里所有该键的输入）。回调不再按 `shortcut.key` 猜是哪一条，改由 `kind → 当前 Shortcut` 的表反查；
  `ShortcutStatus` 加了稳定字段 `kind`，前端这才敢按它定位（靠中文 label 匹配是错的）。
  设置页每行一个「改键」按钮，按下后在 **document 捕获阶段**听 keydown 并 `stopPropagation` —— 挂 bubble
  上会先让应用自己的 Ctrl+Z / Esc 跑掉（Esc 还会顺手关掉设置面板）。组合键持久化沿用 `modulo.shell.v1`
  那个 key，Rust 侧不落地，启动时把与默认档不一致的键推回去。
- **默认召唤键换成三修饰**（本轮，见「修复」）：`Ctrl+Alt+Shift+M` 唤出/隐藏、`Ctrl+Alt+Shift+T` 置顶。
- **Apache-2.0 许可**（`7915476`）：`LICENSE` 全文 + `package.json` + `Cargo.toml` +
  `tauri.conf.json` 的 `bundle.copyright`/`licenseFile` 四处对齐，已确认写进 exe 的
  VERSIONINFO。选它而不是 MIT：带显式专利授权与商标条款。
- **README 门面**（`93e7e79`）：CI 状态徽章 + 三张实拍图（工作台撑满后 / 布局编辑器 /
  390 窄屏）。主图用「撑满」之后而非起步原状。
- **CI 桌面壳 job**（`dff4cb4`）：windows-latest 上 `cargo fmt --check` →
  `clippy -D warnings` → `cargo test` → 真打包出 exe 并上传产物，与前端 job 互不牵连。

### 修复

- **`npm ci` 全线失败**（`53deaba`）：锁文件里 `@tauri-apps/cli-linux-arm64-musl` 被 npm
  生成成一条嵌套幽灵条目（只有 `{dev, optional}`，没有 version/resolved/integrity），
  `npm ci` 严格校验直接 `Invalid Version:` 中止，CI 两个 job 一起红。本机从来只跑
  `npm install`，所以坏了一天多才暴露。
- **`cargo test` 在 windows-gnu 上从来没通过过**（`f8123ab`）：模板给的
  `crate-type = ["staticlib","cdylib","rlib"]` 面向移动端；debug 版 cdylib 会把整棵依赖树
  塞进导出表（九万余条，超 PE 的 65535 序号上限），链接报 `export ordinal too large`。
  裁到 `["rlib"]` 后第一次真正跑通 —— 意味着 CI 里那条 `cargo test` 门禁此前在本地没有
  等价物。
- **拖拽区与双击最大化的两个真 bug**（`c76b7e6`）：裸 `data-tauri-drag-region` 只在事件
  target 恰好是该元素时生效，点 Logo/标题文字都不算 → 改 `="deep"`；原先自己挂的
  `@dblclick` 与 Tauri 注入的 `drag.js`（已在第二次 mousedown 里 toggle）各切一次，
  净效果是**不最大化** → 撤掉。
- **卡片数据加载不校验**（`626205d`）：`{...fallback, ...JSON.parse(raw)}` 只兜住语法错误，
  `"todos": null` 会传到渲染期的 `todos.filter(...)` 才抛 —— 注释承诺的"数据损坏不阻塞
  启动"当时不成立。现在走 `sanitizeCardData`：顶层非对象整份回退、条目坏了只丢那一条、
  `done` 只认真 `true`、id 撞号改唯一（`toggleTodo` 按 id 找，撞号会连坐）、文本与条目数
  封顶。
- **探针会钉错窗口**（`2beb208`）：`shot-window.ps1` 原来取"第一个同名 modulo 进程"，
  用户自己也开着应用时 `-Restore`/点关闭会打在**他的**窗口上。现在按 `spawn()` 的 PID
  严格定位，找不到就返回空、**不回退按名字查**。
- **探针把"慢"报成"坏"**（`10b4a4e`）：六处固定 sleep 采样改成轮询等待并记录 `waitedMs`。
  单次 Win32 采样本身要 1.1–1.3 秒，状态迁移落地要 1–2 秒，旧的 0.9–1.2 秒 sleep 正压在
  分界线上 —— 同一份二进制上一轮红 4 条、改完 31/31。
- **默认召唤键换了两次才落地**（本轮）：原来那条 `Alt+Shift+M` 从 09:07 起在探针里连续两轮红 ——
  注册是绿的（热键确实归本实例），但往系统输入队列投递收不到；本机注册表
  `HKCU\Keyboard Layout\Toggle\HotKey=1`、`Language Hotkey=1`，即启用了「左 Alt+Shift 切换输入法」，
  正好是这个前缀。**这条归因始终是假设、没有直接证到**，能证的是换档之后同一条检查稳定通过。
  换档试的 `Ctrl+Alt+M` / `Ctrl+Alt+T` 更糟：**开机就注册不上**。用一段独立 PowerShell 直接调
  `RegisterHotKey`（带 `SetLastError`）实测本机，拿到 1409 = `ERROR_HOTKEY_ALREADY_REGISTERED`，
  即真被别的程序占着（`Win+Alt+M` / `Win+Alt+T` 同样 1409；`Ctrl+Alt+B`、`Ctrl+Alt+Space`、
  `Ctrl+Alt+F9`、`Ctrl+Alt+\`、`Ctrl+Shift+M` 等都测出 FREE）。最终默认档取三修饰的
  `Ctrl+Alt+Shift+M` / `Ctrl+Alt+Shift+T`：三修饰的组合极少有程序占，仍留 M/T 好记，且前缀不是
  Alt+Shift、输入法不会截。占用了哪个程序**没查**，也不需要 —— 产品侧的处理是逐条吞掉失败、
  设置页显示「注册失败，多半被别的程序占用了」、并开放改键。
- **开发期 WebSocket 白名单从生产 CSP 拆到 `devCsp`**（`7ae3a03`）：生产 CSP 收紧回
  `default-src 'self'`；去掉未使用的 `serde_json` 依赖（`b220428`）。

### 测试与门禁

- 规模：前端单测 **159 → 194**、E2E **14 → 16**、Rust 单测 **5 → 6**、桌面探针
  **30 → 47** 项。
- **引擎分支覆盖率门禁 ≥90%**（`c0b26a9`）：v8 provider，只圈 `src/engine/**`。首跑实测
  **87.29%** —— 这条写在 §8 的判据从立项起就没成立过；补 13 条边界/失败分支用例后到
  **90.95%**。并做了负向自证：阈值抬到 99 时 `exit 1`，门禁确实会拦。
- **拖动帧率断言**（同上）：E2E 里用 rAF 采样器在真拖期间记录帧距，断言中位数 ≤18.2ms
  （≈55fps）。GitHub runner 实测 `median=16.7ms / p95=16.8ms / 100 帧`。
- **修掉一处"门禁形同虚设"**：CI 的 `verify` job 那一步原本跑 `npx vitest run`，覆盖率
  阈值根本不会被触发 → 改成 `npm run cover:engine`。
- 探针新增 3 项：启动尺寸（逻辑档 × DPI）、夹取分支实测（`2600x1500` → 实测 2428×1449，
  `center()` 后左右留白差 0 像素）、居中对称。
- 探针新增 13 项快捷键用例（本轮）：`kind` 稳定标识、召唤键系统投递的**正例 + 反例**（反例投旧的
  `Alt+Shift+M`，断言窗口纹丝不动 —— 只测正例时窗口被别的东西碰一下也可能算过）、裸键必须被拒、
  换成 `Ctrl+Alt+F13` 后新键可用且旧键失效、换回默认档；另有设置页录制的 5 项（按钮存在、只按修饰键
  不提交、Esc 取消、录制后 Rust 与界面同步、改过的键落进 `modulo.shell.v1.json`）。投递的组合键
  **从 Rust 实际注册的那条现算**（`toSendKeys`），默认档再换也不用动探针。
- 前端单测新增 7 条 `tests/vue/shell.test.ts`：桌面壳那层 `isDesktop` 在 headless Chrome 恒为 false，
  E2E 结构上测不到，只能在 import 前把 `window` 伪造成 Tauri 注入过的样子 + 假 `invoke`。其中一条
  专门守回归：**拨「收进托盘」不能抹掉已改的快捷键**（同一个 key 存两样东西，写回时必须带全字段）。
- E2E 新增 2 条：推荐布局的确认门禁（确认前不变 / 取消不变 / 确认才替换 / 一步撤销）、
  拖动帧率。

### 文档

- `ARCHITECTURE.md` 新增 §11.4（窗口尺寸、打包与许可）与 §10.12（工具条分区与破坏性动作
  确认），原「下一步」顺延 §10.13；修掉章节跳号（`c591027`）。
- **逐条复核可证伪声称，改掉 12 处漂移**（`62ea1b6`、`9f78549`、`f9e626b`）：§1 结构树
  整棵是计划结构（`useDrag.ts`/`useKeyboard.ts`/`useFlip.ts`/`GridCell.vue`/`src/persist/`
  都不存在，E2E 也不是 Playwright）；§4.2 动效实现方式；§6 选型表加"四行是当时的选择、
  不是现在的实现"；§7 的 `migrations` 占位接口代码里没有；§10.2 的取证脚本与产物都没
  入库；§10.5 的 `modulo.skin` 已被取代；§8 六条判据逐条标 ✅/❌（其中两条 ❌ 后来补成了
  测试）；过期计数若干。带日期的历史快照按"记录"保留，不算漂移。
- 安装包记录改成"尺寸 + sha256 + **源 commit**"三件套（`34beb5d`）：上一版包栽过 ——
  二进制链接时间早于 `lib.rs` 最后写入，光看时间戳还会漏掉"包里有未提交代码"。
- **第二轮"注释/文档承诺 vs 实现"扫描，改掉 13 处**（本轮）：§5 的令牌名单是按设计写的不是按
  实盘（`--c-*` 实际 5 色无 `-ink/-soft` 变体、无 `--radius-xs` 而是 `--radius-pill:999`、
  `--shadow-*` 只有 card/hover/focus、`--z-*` 无 lightbox）；`backdrop-filter` 全仓 0 处却写成
  "真 blur 只给瞬态层"；`pointerType` 分流 + 触摸长按 250ms 没实现；`Enter` 不是"开形态菜单"而是
  直接循环切形态（`CanvasEditor.vue:334`）；"标题输入按失焦合并"这条 `setTitle` 无任何 UI 调用方；
  README 的 `Alt+方向`微调其实是"多选时只动当前格"；`modulo.shell.v1` 现在也存两条快捷键；
  强调色是 8 个预设不是 7 个；探针项数 33/34 → 47、单测 187 → 194、E2E 15 → 16、JS gzip 41.0 →
  55.04 kB；§11.3 的默认组合键；§8 的"不做托盘/全局快捷键"加上了被 §11.3 推翻的说明。
  **子代理报的 13 条里有一条是错的**：它说"正文 ≥12px 与断言 ≥11px 冲突、要统一成 11"，实测 11px
  只落在次要文字（`.hint`、待办「已完成」小标题、ink 皮肤卡头），正文 13px 起（`tokens.css:180`），
  两条并存不矛盾 —— 判据按"任意叶子文本 ≥11 且正文 ≥12"写清楚了。

### 本轮收尾时清掉的九个问题

- **版本号三处不一致** → `package.json` 对齐到 0.1.0（`00fc82c`）。前端不引用自身版本号，
  所以这次改动不影响产物内容。
- **安装包比代码旧** → 重切自 `782a520`（1 852 946 字节，`sha256 4a1c90a7…`），并把
  "尺寸 + sha256 + 源 commit"三件套写进 §11.4。**发版前又旧了一次**：本轮的改键与新默认档进了
  `lib.rs`，所以最终包重切自 `0c42fc9`（1 858 935 字节，`sha256 4658ada9…`）—— 同一个坑第二次踩，
  说明"记三件套"只是把证据留下，不会自动阻止过期；真正的防线是**发布动作前重切并复跑探针**。
- **探针成对假红归因到「钉错窗口」，不是产品没夹取**（本轮）：发版前同一份壳代码跑四轮，两次
  47/47、两次 45/47，红的都是「夹取尺寸 + 居中」这一对。**我第一个猜是"采样太早"**，被失败详情
  否掉了：那两条读到的矩形是 `{x:-32000, y:-32000, w:237, h:39}` —— 图标态窗口的 `GetWindowRect`
  就是这个样子，说明探针钉住的不是主窗口，而**钉错之后 `waitUntil` 也救不了**（它读的永远是那个
  错句柄）。修法三条一起：窗口筛子收紧成「可见且非图标态」；`launch()` 等到主窗口成形才钉，
  每轮重试前清掉已存句柄强制重解析；等不到就直接抛，宁可红一条名字叫「探针没拿到可见主窗口」的。
  同一条块里那个"固定 `sleep(1500)` + 单次采样"也改成轮询 —— 那正是我已经改过六遍的「把慢报成坏」，
  在新加的块里又写了一遍。
- **取证手法失守一次：长报告不该接 `tail`**。第一轮 45/47 的两条红当场问不出名字，因为我把输出
  接了 `tail -3`，逐项结果只活在 scrollback 里。现在探针自己落 `evidence/probe-report.json`
  （逐项 pass/detail + exe 路径 + 时间戳）和 `evidence/probe-history.log`（每轮一行，红的话带名字），
  上面那句"猜法是错的"就是靠这两份文件翻的案。
- **召唤键投递那两条红：弱的是判据，不是产品**（本轮）。注册绿、尺寸类全绿，只有投递红。我先怀疑
  "钉错窗口"（被上一条已修 + 尺寸类全绿排除），再怀疑"后台执行上下文吞掉了合成注入"（**也错**：
  同一份脚本前台一轮、后台一轮，两轮都 47/47）。站得住的是：JS 侧每采一次样要新起一个 PowerShell
  （1.1–1.3 秒），而 hide/show 在投递后几十毫秒内就跑完，一整趟往返可以整个落在两次采样之间；
  而"唤出"只断言 `visible===true`，起点本来就可见时它会**白过**。现在观测挪进投递所在的同一个进程
  （投递前几毫秒读 `preSendVisible`，再按 50ms 一步跟踪），判据要起点+终点+中间真的动过三者齐全，
  并把 `sendErr` 单独记进 detail。**那两轮为什么整个没响应仍无定论** —— 能说的是现在的写法既不会
  白过，复发时也能分清是注入丢了还是热键没接住。
- **自己写坏过一次探针辅助脚本**：给 PowerShell `Add-Type` 的 C# 源码块里用 `#` 写注释，整个类型
  编译失败，所有状态读数变成 `{"running":false}`，两轮跑废（也是新的 fail-fast 把它们当场拦住、
  没有伪装成产品红）。C# 块里只能用 `//`。
- **`spot.ts` 的兜底分支** → 就地注明为什么到不了（`a60c8f5`），不再当成"缺用例"。
- **帧率只有 headless 数据** → 探针补真机 WebView2 压测（`e4c1da9`）。顺带发现本机面板是
  240Hz、空闲基线中位 5.6ms，绝对阈值 18.2ms 在这种屏幕上形同虚设（掉到 60fps 都能"过"），
  所以门槛改成 `min(18.2ms, 1.5 × 基线)`。
- **压测里的几百毫秒"孤峰"** → 用空闲对照实验排除：完全不动的窗口 6 秒内同样出现 5–7 次
  >100ms 空窗（max 423–579ms），而点下「撑满」的同步耗时实测 0.1–0.8ms。结论是渲染进程
  节流/环境噪声，不是重排代价；断言只卡中位与 p95，`max` 仅记录。顺带修掉采样器一个真缺陷：
  同一帧会派发多次 rAF（时间戳重复），高刷屏上会把中位数拉到 0（探针与 E2E 各修一处）。

### 已知问题

- **`parse_chord` 没有 Rust 单测**：只要测试里引用它，windows-gnu 的测试二进制就
  `STATUS_ENTRYPOINT_NOT_FOUND` 加载失败（去掉这条测试立刻恢复 6/6）。改由探针端到端守住
  （裸键必须被拒、合法组合必须注册成功），所以这条能力**没有 CI 里的单测防线**。
- **探针只在开发机上跑**（见下一条）：改键链路那 13 项在 CI 里不会被执行。
- 覆盖率只高出阈值 1.72 个百分点（91.72% vs 90）。这是故意的：以后往 `src/engine/` 加带分支
  的代码而没测到，CI 就该红 —— 处理方式是补用例，不是调低阈值。
  **2026-10-03 更新**：这条记录本身也漂过 —— 同一句当时写的是「0.95 个百分点（90.95%）」，
  而同一时刻的实测已经是 91.72%。根因是这些数字全靠人手抄，而人手抄的东西在规模翻倍后必然对不上。
  现在加了 `npm run docs:check`（见「未发布」节），它实跑一遍并核对文档里认领了规模数字的行。
- 探针仍未在 CI 里跑（需要桌面会话与 WebView2），桌面 job 只做到"真打包出 exe"。
- 帧率与帧距都在本机单显示器（2560×1440@240Hz、150% 缩放）上测的；低端实机、多屏混合 DPI
  组合尚未实测。
- 本机有别的程序占着 `Ctrl+Alt+M` / `Ctrl+Alt+T` / `Win+Alt+M` / `Win+Alt+T`（实测 1409），
  **是哪个程序没查**。默认档已经绕开，但"用户机器上撞键"这件事只能靠设置页那句提示 + 改键兜底。
- **录制时按「Esc」一律取消**，即使带着修饰键 —— 所以 `Ctrl+Alt+Esc` 这种组合键绑不上。改法是一行
  （只在裸 Esc 时取消），但它属于新功能的边角，没为它重开一轮打包；留给 0.1.1。
