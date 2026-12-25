import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * 两条覆盖门禁，圈的是两层不同的东西。
 *
 * ① `packages/engine/src/**` 分支 ≥90（§8 验收第 5 条）。以前这条只写在文档里，谁也没测过。
 *    引擎是「纯函数、必须可测」的那一层，所以门禁卡死。2026-10-03 抽成 `@levango7/engine` 包之后
 *    路径从 `src/engine/**` 挪到这里 —— 门禁跟着资产走，不是跟着目录名走。
 *
 * ② `src/vue/**` 里**可单测的那几个纯模块** 分支 ≥90。这一条是 2026-10-03 补的：
 *    原来只有引擎有门禁，于是 `keyboard.ts`（键盘意图判定）、`backup.ts`（备份包解析）
 *    这种"判定逻辑"跟 DOM 胶水混在同一个目录里，也一样没有防线。
 *    **只圈下面列出的文件**，不圈整个 `src/vue` —— `useCanvasDrag` / `useFocusTrap` /
 *    `useBackup` 这些要真 DOM 与真事件，属于 E2E 的地盘（§10.3 的 19 条），
 *    把它们塞进单测门禁只会逼人写假测试。
 *
 * ── "余量故意不大"这句话，2026-10-13 修正 ────────────────────────────────
 * 这里原先写着「以后往这几个文件加带分支而没测到的代码，CI 就该红」。
 * **那句话当时不成立。** `thresholds.branches: 90` 卡的是下面这些文件的**聚合值**
 * （实测 94.12%），不是逐个文件 —— 于是有 7 个文件实际低于 90 而 CI 全绿：
 *
 *     src/vue/store.ts            82.22%（函数覆盖 66.66%）
 *     engine/breakpoints.ts       75.00%
 *     engine/shift.ts             75.00%
 *     engine/schemes.ts           79.24%
 *     engine/convert.ts           82.14%
 *     engine/downgrade.ts         83.33%
 *     engine/fitHeight.ts         83.33%
 *
 * 56 个高分文件（chord / keyboard / worldclock 那些 100%）在替它们兜底。
 * 这是"门禁脚本存在 ≠ 门禁在跑"的**同族问题**：上次是脚本根本没被 CI 调用，
 * 这次是调用被一句话解释了、但**判据与声明的语义不一致**。同一个坑换了件马甲。
 *
 * 修法：把承诺落到逐文件（见下面 `thresholds` 里的棘轮表），
 * 值取 2026-10-12 的实测值（整数下取整）。语义是**只往下锁、不往上抬** ——
 * 涨了不必改这张表，跌了必须补用例，**不许调低它**。
 *
 * 这张表**盖不住两件事**，写在这儿免得下一个人以为它全包了：
 *   1. 高于 90 的**引擎**文件没有逐文件锁 —— 从 95 掉到 91，聚合值与这张表都不会红。
 *      要不要逐个锁（引擎 56 个 + 这里 7 个 = 63 行）是个取舍，本轮没做。
 *   2. **新加进受测层的文件不会自动获得地板**，得同步在这张表里登记。
 *      这条与 `GATED_VUE_MODULES` 本身是同一种纪律：受测层是**显式清单**，不是扫出来的。
 *      引擎层另有一条兜底（下面那条 `packages/engine/src/**`）管新文件。
 *
 * 纳入门禁的判据不是"它在 src/vue 下"，而是"**它能在不开浏览器的情况下被断言**"。
 * `useWeather` 在 2026-10-04 补进来：它是**网络层**，而网络是会失败的那一半 ——
 * 引擎那半（`packages/engine/src/weather.ts`）有测试，不代表"发请求 + 存缓存"这半有。
 */
const GATED_VUE_MODULES = [
  // AI 配置（F-12 一期，2026-10-29）：地址判据 / 文档清洗 / 增删改 / 密钥草稿全是不碰 IO 的
  // 判定，单独成文件才满足纳入判据。地址判据与 Rust 那张表同源，组件那半（invoke + 表单）留给 E2E。
  'src/vue/aiSettings.ts',
  // 对话坞（F-12 二期，2026-10-29）：流式三态归并 / @ 触发词 / 引用块预算 / 历史气泡过滤 /
  // 出场条件全是纯判定，单独成文件才满足纳入判据。组件那半（Channel / invoke / 焦点）留给 E2E。
  'src/vue/aiChat.ts',
  // 历史预算策略（C12）：默认 / 夹取 / 轮数映射纯函数；三处共用的唯一口径。
  'src/vue/historyPolicy.ts',
  'src/vue/appearance.ts',
  'src/vue/backup.ts',
  'src/vue/cardData.ts',
  'src/vue/cardDataLimits.ts',
  'src/vue/cardDataSanitize.ts',
  'src/vue/chord.ts',
  'src/vue/commandBus.ts',
  'src/vue/commands.ts',
  'src/vue/keyboard.ts',
  'src/vue/meetings.ts',
  // 会议转写导出（2026-10-28）：导出文案 / 安全文件名的判定层 —— 同 meetings.ts 的
  // 分工理由，胶水（取数 + Blob 下载）留在组件，留给 E2E。
  'src/vue/meetingExport.ts',
  'src/vue/minutesLive.ts',
  // MCP 工具消费（第二十七笔，2026-11-17）：工具清单合并 / 调用分流 / 结果回喂人话全是纯判定
  // —— 真正 invoke `mcp_list_tools` / `mcp_call` / `mcp_confirm` 的胶水半（J1 执行半）留给接线笔。
  'src/vue/mcpTools.ts',
  // 「智囊笔」（第三十九笔，2026-11-23）：定时任务的只读版面简报 —— 列表折叠 / 码点截断 /
  // 预算封顶 / 只读边界文案全是纯函数；真正弹 ai_chat 与带不带 system 的路径留在 useCron 测试。
  'src/vue/aiBrief.ts',
  // β1 织布机运行时（可选组件）：清单清洗 / 路径守卫 / 校验人话 / 可删列表 / MCP 配置片段
  // 全是纯判定 —— 真正 invoke 的下载 / 解压 / 切版本在 Rust（loom.rs），组件那半留给真机冒烟。
  'src/vue/loomRuntime.ts',
  // 工具注册表（通用 agent 应用转型 C1，2026-11-30）：13 条内置工具的元数据唯一真相 ——
  // `toolSpecs()` 与 `TOOL_LABELS` 都从它投影。纯数据 + 两个查表入口，锁满的语义同 openUI：
  // 以后这里长出分类分支而没测，当场红。**wire 逐字节不变**由黄金夹具另钉（不在覆盖率里）。
  'src/vue/toolRegistry.ts',
  // 工具审批判定（通用 agent 应用转型 C2，2026-11-30）：哪一步要用户点头是**表驱动**的
  // 纯判定（写与 MCP/未知逐次、只读自动、bypass 语义边界），单测穷举；执行与 await 在组件（E2E）。
  'src/vue/toolExec.ts',
  // 任务账本（通用 agent 应用转型 C3，2026-11-30）：文档清洗 / 状态机 / 上限 / 排序全是纯判定；
  // 落盘与 provide 在 `useTasks` 胶水半（同样可断言，一起进受测层）。
  'src/vue/tasks.ts',
  'src/vue/useTasks.ts',
  // C11.1 执行控制原语（2026-12-04）：token / 审批等待者 / 停止标志的共享闸门 ——
  // bump 顺序与「同一 id 只 resolve 一次」都是可断言语义，锁 100。
  'src/vue/agentRun.ts',
  // 一轮 ai_chat 的传输层（C11.2）：Channel / 归一 / token 过滤 / done 记账。
  // 它不碰业务判定，但「token 作废后还回调」「done 没收全」都会直接写错别人的对话 ——
  // 默认依赖与注入依赖两条路都锁满。
  'src/vue/agentStream.ts',
  // C11.3 运行循环：流 → 工具 → 回灌 → 续跑。用 fake deps 钉住 done{tool} 交棒、
  // 无步骤失败结算、origin:auto 不建任务、迟到 resolve；浏览器路径仍由 E2E。
  'src/vue/agentTurn.ts',
  // F-20（2026-12-15）：该不该自动补一轮的纯判定 —— 核验码 / 盖章 / 工具与写证据边界
  // 全是不碰 IO 的纯函数；补跑时序留在 agentTurn 的 fake deps 测试，浏览器路径留 E2E。
  'src/vue/selfCorrect.ts',
  // 只读旁路（C11.4a）：App 级 lane 宿主 + 一次性只读 runner。结构上不持任务/队列/执行器，
  // 单测覆盖启动校验、单 lane、停止/取消隔离与无 tools 请求；首版分支 81/94，按实测定地板。
  'src/vue/agentLane.ts',
  'src/vue/agentRuntime.ts',
  // 只读上下文读取器（C11.4b）：从 ChatDock 抽出的 read/search 纯依赖注入面，
  // 主对话 context.read 与只读旁路共用；首版分支 69%，按实测定地板。
  'src/vue/contextRead.ts',
  // 工具/动作结果回灌格式（C11.4b 下沉的中性叶子）：原有 aiActions 用例覆盖满，锁 100。
  'src/vue/actionResult.ts',
  // 动作执行服务（B1，2026-12-05）：从 ChatDock 抽出的校验上下文 / 唯一写入口 / 工具路由装配。
  // 它不依赖组件，单测用假 store/API 驱动各写路径与 scope 隔离；组件那半（turns / 记账）留给 E2E。
  'src/vue/actionExec.ts',
  // B2a 前台运行宿主（2026-12-06）：从 ChatDock 搬出的 turns / 传输 / 运行循环 / 任务胶水 /
  // 工具委托 / 队列调度。用假 sessions/tasks/queue/stream 驱动发送、排队、停止、卸载、
  // 切会话与新对话；组件那半（渲染 + 用户点击）留给 E2E。
  'src/vue/agentForeground.ts',
  // 模块库搜索（F-09，2026-10-26）：判定层单独成文件就是为了能被断言 —— 本仓**没有组件测试
  // 设施**（无 @vue/test-utils / jsdom），判定留在组件里就只剩 E2E 一层兜底。
  'src/vue/moduleFilter.ts',
  // 浮窗清单（F-08，2026-10-26）：判定层同样是为了「不开浏览器也能断言」才单独成文件 ——
  // 组件里那半（顶栏那枚按钮）留给 E2E。锁 100 的语义同 openUI/moduleFilter。
  'src/vue/floatList.ts',
  // 按版面重摆的坐标映射（F-08「定位」收官，2026-10-29）：版面 → 屏幕的换算纯函数，
  // 同为「不开浏览器也能断言」单独成文件；搬运那半是 Rust `move_float`，整链由 E2E 钉。
  'src/vue/floatArrange.ts',
  // 按实例取数（F-01 阶段 2，2026-10-28）：「这是不是第二张便签 / 正文该读哪一份」是纯判定，
  // 一样为了不开浏览器也能断言才单独成文件；组件那半（v-model 接读写对）留给 E2E。
  'src/vue/instanceData.ts',
  // 设置分组与首启引导（F-10，2026-10-28）：两处判定抽成纯模块的理由同上 —— 「网页版不该出现
  // 『桌面』组」「跳过也要落盘」这两条恰好在组件里最难自己证明自己。锁 100。
  'src/vue/settingsNav.ts',
  'src/vue/onboarding.ts',
  // App.vue 拆分 Cut A（2026-10-24）：外点关闭判定 / 「打开界面」查表。两处判定原来长在
  // App.vue 里、只有 E2E 兜底；都满足「不开浏览器也能断言」的纳入判据（见各文件头注释）。
  'src/vue/openUI.ts',
  'src/vue/outsideClick.ts',
  'src/vue/paletteIndex.ts',
  // 提醒（P0-④ 阶段 1，2026-10-21）：判定层是纯函数（注入 now），胶水层可用 memoryStorage 驱动，
  // 都满足"不开浏览器也能断言"这条纳入判据。
  'src/vue/reminders.ts',
  'src/vue/notify.ts',
  'src/vue/migrate.ts',
  'src/vue/useReminders.ts',
  'src/vue/store.ts',
  'src/vue/useUpdateCheck.ts',
  'src/vue/useWeather.ts',
  'src/vue/winPreview.ts',
  // App.vue 拆分（2026-10-23，970 → ~270）抽出的三个纯模块：撤销路由 / 编辑事务差异 /
  // 舞台几何。抽它们的理由与 chord/keyboard 相同 —— 原来长在 App.vue 里，零断言。
  'src/vue/undoRouting.ts',
  'src/vue/editTransaction.ts',
  'src/vue/stageGeometry.ts',
  // App.vue 拆分②（2026-10-23）：三个 composable。纳入判据同 chord/keyboard ——
  // 判定逻辑能用 ref + spy + 假 ctx 驱动，不开浏览器也能断言。
  'src/vue/useEditTransaction.ts',
  'src/vue/useAppCommands.ts',
  'src/vue/useGlobalKeys.ts',
  // App.vue 拆分 Cut B（2026-10-24）：撤销/重做 composable。判定层在 undoRouting.ts，
  // 这里是执行层（两份历史的调用顺序 + lastUndoKind 记账）—— 用假 store / 假 contentHistory
  // / view ref 就能驱动，不开浏览器也能断言。
  'src/vue/useUndoRedo.ts',
  // App.vue 拆分③（2026-10-23）：顶栏搬进 AppToolbar.vue 后，「排布」这一项变成
  // 「顶栏发名字 → App 按名字取执行体」的跨文件映射，写成纯查表才能断言
  // （收紧与行重排在 E2E 里没人点，这五条是它们唯一的钉子）。
  'src/vue/arrangeActions.ts',
  // 多端同步（2026-10-25）：设置+各段戳的存储层，与「取远端→裁决→确认→落地/上传」的胶水层。
  // 两条都不开浏览器也能断言（假传输 + 内存存储驱动），符合纳入判据。
  'src/vue/syncStore.ts',
  'src/vue/useSync.ts',
  // 原生卡目录扫描（2026-10-28）：落袋循环是纯判定，同 moduleFilter/instanceData 的理由
  // 单独成文件 —— 组件那半（按钮 + invoke）在桌面态，E2E 注 Tauri 桩与本仓安全钩的
  // 动态执行禁令冲突，跑不了；Rust 侧 scan_cards_dir 由 cargo 单测兜底。
  'src/vue/extcardScan.ts',
  // 右栏产物面板（F-15 P0）：宽度夹取 / 存档逐字段回落 / 窄屏浮层 / 对话区保底 480 ——
  // 全是纯判定，而组件那半（拖拽 + 三个版面视图）只能靠 E2E。锁 100 的语义同 floatList：
  // 以后这里长出 if / 兜底而没测，当场红。
  'src/vue/artifactPanel.ts',
  // MCP 配置三层（§12.89 拆分后的门面 / 核心 / 文档清洗）：条目清洗、推导、增删改、
  // 坏档容错全是纯判定。第三十二笔（2026-11-19）随棘轮补账进受测层（backlog ②）。
  'src/vue/mcp.ts',
  'src/vue/mcpCore.ts',
  'src/vue/mcpDoc.ts',
  // 资料 / 技能 / 定时任务的判定层（§12.66 / §12.68 / F2）：文档清洗、引用块预算、
  // 名称闸门、时间解析全是纯函数，测试早就写好且一直在跑，但清单一直没加 ——
  // 长期只有聚合线兜着。第三十二笔（2026-11-19）补账（backlog ②）。
  'src/vue/knowledge.ts',
  'src/vue/skills.ts',
  'src/vue/cron.ts',
  // composable 层（第三十三笔，2026-11-20）：上面五个判定半已在第三十二笔进受测层，
  // 但这五个「落盘 + 响应式」胶水半此前只有 E2E 兜底 —— 现在逐个补了内存存储驱动的
  // 胶水单测（构造读档 / 拒收不空写 / gate 同源 / 会话状态机 / invoke mock），满足
  // 「不开浏览器也能被断言」这条纳入判据。
  'src/vue/useSkills.ts',
  'src/vue/useKnowledge.ts',
  'src/vue/useCron.ts',
  'src/vue/useMcp.ts',
  'src/vue/useAiSessions.ts',
  // 目的地三分类（视觉刀 2b，2026-11-29）：画布页 / 真实页 / 占位页 / 设置面板 ——
  // 判据全是纯函数，且**分类错了不报错、只白屏**（漏一个目的地 = 那个页渲染出空白；
  // 多一个目的地 = 两套渲染分支抢同一页）。所以它进受测层，分类改动当场被断言钉住。
  'src/vue/pages.ts',
  // 上下文预算 v2（2026-12-20）：离线 token 估算 + 窗口二分裁剪。
  // 纯函数、无 IO；是「发之前不发爆窗口」的唯一口径，必须锁住。
  'src/vue/tokenBudget.ts',
  // 本地用量台账 v3（2026-12-20）：按月桶累计、读档清洗、月预算状态。
  // 纯函数 + 一层内存存储胶水；坏了不报错只会算错月账，必须钉住。
  'src/vue/usageLedger.ts',
  'src/vue/useUsageLedger.ts',
]

/** 仓库内按源码解析引擎包（与 vite.config.ts 同一条约定） */
const engineSrc = join(dirname(fileURLToPath(import.meta.url)), 'packages/engine/src')

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@levango7\/engine$/, replacement: join(engineSrc, 'index.ts') },
      { find: /^@levango7\/engine\//, replacement: `${engineSrc}/` },
    ],
  },
  test: {
    include: ['tests/**/*.test.ts'],
    reporters: ['default'],
    coverage: {
      provider: 'v8',
      include: ['packages/engine/src/**/*.ts', ...GATED_VUE_MODULES],
      reporter: ['text', 'json-summary'],
      thresholds: {
        // 聚合线（原样保留）：受测层整体分支覆盖 ≥90。
        // 注意它**不能**代替下面的棘轮表 —— 聚合值会被高分文件抬起来。
        branches: 90,

        // 引擎层兜底：任何一个引擎文件都不得低于"当前引擎层最差文件"那条线。
        // 存在理由是**显式棘轮表管不到以后新加的文件**：新引擎文件若带 0% 覆盖率进来，
        // 聚合值上完全看不出来。75 不是拍的，是 2026-10-13 实测的最低值。
        'packages/engine/src/**/*.ts': { perFile: { branches: 75 } },

        // ── 逐文件棘轮：31 个受单测门禁的 src/vue 模块（其中 21 个锁 100）──────────
        // chord / keyboard 锁 100 才是那句话的本意：加一条没测到的分支，当场红。
        'src/vue/appearance.ts': { branches: 95 },
        // AI 配置（F-12 一期）：表驱动覆盖地址判据七行 + 黑名单 + 本机豁免，文档清洗的
        // 每一条丢弃分支（坏 JSON / 无 providers / 缺 id / 重复 id / 未知 kind）都有用例。
        // 隔离跑实测分支 100%，同 chord/settingsNav 锁满。
        'src/vue/aiSettings.ts': { branches: 100 },
        // 对话坞判定层（F-12 二期）：流式四态（增量/收尾/错误/空帧）、@ 的六条边界、
        // 每一类卡片的摘录与"没有内容"的空串、引用块预算、历史的 system 过滤与时间分档
        // 全部有用例；隔离跑实测**分支 100%**，同 aiSettings 锁满。
        'src/vue/aiChat.ts': { branches: 100 },
        // C12 历史预算策略：默认/边界/坏值/轮数映射全表驱动，锁 100。
        'src/vue/historyPolicy.ts': { branches: 100 },
        // backup.ts 原地板 95。P0-③（2026-10-20）把恢复改成整份回填、格式升 v2 并加了设置段清洗，
        // 补齐四条从未被执行过的分支（残缺包无版面段 / 导出时间读不懂 / settings 整段不是对象 /
        // template 显式为 null）—— 两个用例文件隔离跑实测**分支 100%**，棘轮只升不降，锁满。
        'src/vue/backup.ts': { branches: 100 },
        'src/vue/cardData.ts': { branches: 97 },
        // cardData 拆分（2026-10-20，#124）：清洗层与共享上限各自成模块，随拆分进受测层。
        // 地板按拆分后**全量套件**实测回填（棘轮只升不降）：
        //   cardData.ts      97.84 —— 原 97 地板复核通过，不动。剩的三个未覆盖分支全是
        //                     「按契约不可达」的防御（231 早退 / 310、319 的 `?? 兜底`），
        //                     不值得为覆盖率演戏；要覆盖得先改引擎契约。
        //   cardDataSanitize 99.58 —— 取整数下取整 99。缺口是同形状的 rejected>0 告警旁路
        //                     （launch 那条已被导入测试覆盖，其余是复制形状）。
        //   cardDataLimits   100   —— 纯数值函数，表驱动全覆盖，同 chord/keyboard 锁满。
        'src/vue/cardDataSanitize.ts': { branches: 99 },
        'src/vue/cardDataLimits.ts': { branches: 100 },
        // 提醒（P0-④ 阶段 1，2026-10-21）：规则表 + 胶水层两个文件都由注入时钟与内存存储驱动，
        // 隔离跑实测**分支 100%**（去重/静默/跨天/坏数据/写失败全有用例）。棘轮只升不降，锁满。
        'src/vue/reminders.ts': { branches: 100 },
        // 系统通知投递（P0-④ 阶段 2）：加载器失败（注入）、权限被拒、插件抛错、默认加载器在
        // 无 Tauri IPC 的 node 里返回 false 都有用例；隔离跑实测分支 100%（import 自身 reject
        // 那条 catch 没被执行，属真实环境才走得到的防御，不为覆盖率演戏）。
        'src/vue/notify.ts': { branches: 100 },
        // 数据迁移（P0-⑤）：隔离跑实测分支 80.76%（未覆盖的是三个默认参数兜底：默认计划 /
        // 默认时钟 / 缺步骤时的早退）；快照与写回的失败路径全部有用例。地板按实测回填，取 80。
        'src/vue/migrate.ts': { branches: 80 },
        'src/vue/useReminders.ts': { branches: 100 },
        'src/vue/chord.ts': { branches: 100 },
        'src/vue/keyboard.ts': { branches: 100 },
        // App.vue 拆分（2026-10-23，970 → ~270）抽出的三个纯模块：撤销路由 / 编辑事务差异 /
        // 舞台几何。抽它们的理由与 chord/keyboard 相同 —— 原来长在 App.vue 里，零断言。
        // 三条都按**全量套件实测**回填并锁满（棘轮只升不降）：
        //   undoRouting    12/12 分支 —— 顺序决策全部由固定输入穷举（编辑态恒版面 / 谁近谁先 /
        //                   平手算内容近 / redo 跟 lastUndoKind 不跟时间戳）。
        //   editTransaction 18/18 —— 注意 `a.rows ?? []` 的兜底是**真实分支**不是防御：
        //                   LayoutDoc.rows 是可选加法字段（types.ts：旧档缺键按空表处理），
        //                   已补"旧档缺 rows 键"三条断言钉住。
        //   stageGeometry   10/10 —— 三处下限（列宽 40 / 宽 240 / 高 160）表驱动全覆盖；
        //                   Cut A（2026-10-24）追加 resolveDetachVariant 兜底链 6 条后 8/8；
        //                   2026-10-25 修 clock:2 时该函数多一条 `p ? … : undefined`（版面外
        //                   id 找不到条目 ⇒ 无从得知模块），两侧都钉住后 10/10，锁 100 不变。
        'src/vue/undoRouting.ts': { branches: 100 },
        'src/vue/editTransaction.ts': { branches: 100 },
        'src/vue/stageGeometry.ts': { branches: 100 },
        // 多端同步（2026-10-25）：
        //   syncStore 100 —— 坏档容错 / 戳的取舍 / 代理透传全部有用例，锁满。
        //   useSync    84.7 —— 未覆盖的两处都是**按契约不可达**的防御：① 坏时间戳的兜底
        //              （parseBundle 已经把坏戳的段挡掉，planMerge 那道 invalid 是直接调用
        //              方的纵深防御）；② 设置里 deviceId 被手改成空（正常路径开箱就有）。
        //              地板按实测回填取 80，不为覆盖率演戏。
        'src/vue/syncStore.ts': { branches: 100 },
        'src/vue/useSync.ts': { branches: 80 },
        // App.vue 拆分 Cut A（2026-10-24）：四处「不开浏览器就能断言」的判定抽出受测层 ——
        // 两处新建文件（openUI / outsideClick）+ 两处追加进**已在**受测层的文件
        // （stageGeometry / notify，故棘轮表只为两个新文件加行）。
        //   openUI      0/0 —— 纯查表没有分支（同 useAppCommands / arrangeActions），锁 100 的
        //               语义是「保持无未测分支」：以后这里长出 if/兜底而没测，当场红。
        //               六个名字逐一命中 + 未知名静默无操作，8 条断言。
        //   outsideClick 2/2 —— instanceof 守卫的两侧（元素 target / 非元素与 null）全有用例，
        //               全量套件实测 100%。
        // 逐文件分支数可从留存产物 `coverage/coverage-summary.json` 的逐文件条目复核
        // （coverage-final.json 会被跑后清理删掉，summary 不会）。
        'src/vue/openUI.ts': { branches: 100 },
        // 工具注册表（通用 agent 应用转型 C1，2026-11-30）：纯数据 + 两个查表入口，
        // 13 条的风险/审批分类与覆盖穷尽全有用例，隔离跑实测分支 100%，锁满。
        'src/vue/toolRegistry.ts': { branches: 100 },
        // 工具审批判定（C2，2026-11-30）：路由 × 注册表 × bypass 的表驱动全覆盖，
        // 隔离跑实测分支 100%，锁满 —— 以后这里多一条"放行"分支而没测，当场红。
        'src/vue/toolExec.ts': { branches: 100 },
        // 任务账本（C3，2026-11-30）：全量套件实测分支 100（文档清洗 / 状态机 / 上限 /
        // 排序 / 回填全有用例），锁满 —— 以后这里多一条没测的分支，当场红。
        'src/vue/tasks.ts': { branches: 100 },
        // 任务账本的落盘胶水（C3）：读档 / 落盘 / 重开 / 坏档 / 默认时钟全覆盖，锁定 100。
        'src/vue/useTasks.ts': { branches: 100 },
        // C11.1 执行控制原语：重复 id / 无命中 / bump flush / 停止标志两侧全有用例，锁 100。
        'src/vue/agentRun.ts': { branches: 100 },
        // C11.2 传输层：默认/注入两条依赖、token 有效/作废、tools 带/不带、旧帧拆批全有用例，
        // 单独跑实测分支 100，锁满。
        'src/vue/agentStream.ts': { branches: 100 },
        // C11.3 运行循环：Loop v2 多刀补测后，2026-12-21 全量实测分支 91.07%；
        // 地板从 60 抬到 90（比实测低 1 点，留 V8 / 平台分支计数方差）。只升不降。
        'src/vue/agentTurn.ts': { branches: 90 },
        // F-20 纯层：两类核验码 / 默认关 / 盖章 / 非 running / 工具全失败 / 写证据边界
        // 全表驱动，锁 100（加一条没测到的触发条件，当场红）。
        'src/vue/selfCorrect.ts': { branches: 100 },
        // C11.4a 只读旁路：启动/终态/工具越界/停止取消与宿主校验均有用例，按实测定地板
        // （2026-12-21 全量实测分支 83.83%，地板 81 → 83）。只升不降。
        'src/vue/agentLane.ts': { branches: 83 },
        'src/vue/agentRuntime.ts': { branches: 94 },
        // C11.4b 上下文读取器：9 条用例实测 82.05%，按实测定地板（只升不降）。
        'src/vue/contextRead.ts': { branches: 82 },
        'src/vue/actionResult.ts': { branches: 100 },
        // B1 动作执行服务：隔离跑实测 86.17%（13 条用例覆盖 actionCtx / 各写路径 / scope 隔离 /
        // MCP / 未知路由；未覆盖的是 tasks 为 null 与 task.plan 的 conversationId=null 兜底），
        // 地板取 85 —— 比实测低 1 点，留 V8 / 平台分支计数方差；只升不降。
        'src/vue/actionExec.ts': { branches: 85 },
        // B2b 前台宿主：37 条用例覆盖发送/排队/停止/切页存活/审批跨页/隐藏队列/切会话
        // 仍取消/同会话「查看会话」不覆盖 live 轮/工具委托/审批挂起（2026-12-21 全量实测
        // 79.68%），地板 77 → 79；工具清单合并与 MCP 拉取边角仍由 E2E 兜底。
        'src/vue/agentForeground.ts': { branches: 79 },
        'src/vue/outsideClick.ts': { branches: 100 },
        // 模块库搜索（F-09，2026-10-26）：6/6 分支全满 —— 两个 `??`（缺 blurb / 缺 group 的模块，
        // 用例里刻意留了一个两样都没有的「便签」）+ 空查询早退的两侧。锁 100 的语义同 openUI：
        // 以后这里长出 if / 兜底而没测，当场红。
        'src/vue/moduleFilter.ts': { branches: 100 },
        // 浮窗清单（F-08，2026-10-26）：分支数在写完用例后由 `coverage-summary.json` 实测回填，
        // 锁 100 —— 以后这里长出 if / 兜底而没测，当场红。
        'src/vue/floatList.ts': { branches: 100 },
        // 按版面重摆的坐标映射（F-08，2026-10-29）：分支数在写完用例后由 `coverage-summary.json`
        // 实测回填，锁 100 —— 以后这里长出 if / 兜底而没测，当场红。
        'src/vue/floatArrange.ts': { branches: 100 },
        // 按实例取数（F-01 阶段 2，2026-10-28）：分支数在写完用例后由 `coverage-summary.json`
        // 实测回填，锁 100 —— 以后这里长出 if / 兜底而没测，当场红。
        'src/vue/instanceData.ts': { branches: 100 },
        // 原生卡目录扫描（2026-10-28）：落袋循环 5 条断言钉满（装 / 跳 / 空目录 / 摘要两支），
        // 分支数写完用例后由 `coverage-summary.json` 实测回填，锁 100。
        'src/vue/extcardScan.ts': { branches: 100 },
        // 右栏产物面板（F-15 P0）：分支数在写完用例后由 `coverage-summary.json` 实测回填，
        // 锁 100 —— 每一条都是"坏输入也必须给得出合法值"那一类，没有理由留余量。
        'src/vue/artifactPanel.ts': { branches: 100 },
        // 资料判定层（文档清洗 / 引用块预算 / 摘录截断，§12.66）：全量套件实测 100%，下取整（只升不降）。
        'src/vue/knowledge.ts': { branches: 100 },
        // 技能判定层（文档清洗 / 名称闸门 / 摘录判定，§12.68）：全量套件实测 100%，下取整（只升不降）。
        'src/vue/skills.ts': { branches: 100 },
        // 定时任务判定层（文档清洗 / 时间解析 / 触发判定，F2）：全量套件实测 95%，下取整（只升不降）。
        'src/vue/cron.ts': { branches: 95 },
        // 门面层：全量套件实测 88.88%（16/18），未覆盖的第 69、83 行分别是 updateServer
        // 与 toggleServer 的 map 里「其他条目原样透传」那条分支（用例里列表只有一条，
        // 命中项永远是它自己）。属真实缺口，按实测下取整锁 88，不为覆盖率演戏。
        'src/vue/mcp.ts': { branches: 88 },
        // MCP 核心判定层（条目清洗 / 推导 / 增删改，§12.89）：全量套件实测 96%，下取整（只升不降）。
        'src/vue/mcpCore.ts': { branches: 96 },
        // MCP 文档清洗层（§12.89）：全量套件实测 97%，下取整（只升不降）。
        'src/vue/mcpDoc.ts': { branches: 97 },
        // mcpTools.ts 是**既有缺口**：第二十七笔（#314）把它加进了清单但没登记地板 ——
        // 「新进受测层的文件必须同步登记地板」这条被自己漏了一个月，只有聚合线 ≥90 兜着。补上。
        'src/vue/mcpTools.ts': { branches: 100 },
        // 智囊笔简报层（第三十九笔）：全量套件实测 100%，下取整（只升不降）。
        'src/vue/aiBrief.ts': { branches: 100 },
        // β1 织布机运行时（可选组件）：全量套件实测 53/53 分支 100%（补一条 Windows
        // 分隔符回落分支后才锁满）—— 棘轮只升不降。
        'src/vue/loomRuntime.ts': { branches: 100 },
        // composable 层（第三十三笔，2026-11-20）：五个「落盘 + 响应式」胶水半逐个补测后
        // 按全量套件实测回填（下取整，只升不降）。前四个是薄层（构造读档 / 拒收不空写 /
        // gate 同源 / 会话状态机），实测分支全满，锁 100。
        'src/vue/useSkills.ts': { branches: 100 },
        'src/vue/useKnowledge.ts': { branches: 100 },
        'src/vue/useMcp.ts': { branches: 100 },
        'src/vue/useAiSessions.ts': { branches: 100 },
        // useCron 是复杂胶水：定时器 / Channel 事件流 / 3 分钟超时取消等真实环境路径
        // 未逐一穷举，实测 75.36%（52/69）⇒ 锁 75。真实缺口，不为覆盖率演戏。
        'src/vue/useCron.ts': { branches: 75 },
        // 设置分组 / 首启引导（F-10，2026-10-28）：两处都是显式清单 + 纯函数，分支在写完用例后
        // 由 `coverage-summary.json` 回填为 100 —— 以后长出没测的兜底，这里当场红。
        'src/vue/settingsNav.ts': { branches: 100 },
        'src/vue/onboarding.ts': { branches: 100 },
        // App.vue 拆分②（2026-10-23）：三个 composable，26 条断言，全量套件实测回填：
        //   useEditTransaction 8/8 —— 快照/保存/取消/还原状态机全钉住，含"快照已清"
        //                   时确认取消的防御路径（界面到不了、composable 层可达，不演戏）；
        //   useAppCommands    0/0 —— 纯直线（建总线 + 注册 5 条拦截），没有分支可测。
        //                   锁 100 的语义是"保持无未测分支"：以后加 if 而没测当场红；
        //   useGlobalKeys     18/18 —— Esc 七层透传 / 快捷键四种形状 / 输入控件放行。
        'src/vue/useEditTransaction.ts': { branches: 100 },
        'src/vue/useAppCommands.ts': { branches: 100 },
        'src/vue/useGlobalKeys.ts': { branches: 100 },
        // App.vue 拆分 Cut B（2026-10-24）：useUndoRedo，15 条断言，隔离跑实测回填：
        //   16/16 分支全满 —— undo 侧：编辑态恒撤版面（不查 canUndo，含空栈赋值照旧）/
        //                   工作台态谁近谁先 / 平手算内容近 / 内容 undo 返回 false 退到版面 /
        //                   工作台态查 canUndo 跳过 / 两边都没得撤（内容调一次落空、版面不调）；
        //                   redo 侧：内容分支查 canRedo（false 退版面）/ 编辑态无条件重做版面
        //                   （含空转）/ 两边都没得重做（两个 redo 都不调）。
        //                   注意 undo 内容分支看**返回值**、redo 内容分支看 **canRedo**，
        //                   这个不对称是拆分前就有的形状，逐字保留（测试文件头 ③）。
        'src/vue/useUndoRedo.ts': { branches: 100 },
        // App.vue 拆分③（2026-10-23）：排布动作名 → 执行体的查表。纯属性访问，
        // 0/0 分支（同 useAppCommands），锁 100 的语义是"保持无未测分支" ——
        // 以后这里长出 if/兜底而没测，当场红。五个名字各有一条例证（7 条断言）。
        'src/vue/arrangeActions.ts': { branches: 100 },
        // store.ts 是这张表存在的头号理由：82.22% 而 CI 绿了很久。
        'src/vue/store.ts': { branches: 82 },
        // 更新检查（2026-10-21）：161 行此前**零测试且不在受测层** —— 与 useWeather 同一种理由
        // （引擎那半 `tests/engine/update.test.ts` 有测试，"发请求 + 存缓存 + 摆状态 + 归还后端句柄"
        //  这半没有，而它恰好是会出错的那一半）。随补测进受测层：**实测 100%（22 条），同 chord /
        //  keyboard 锁满** —— 这个文件里没有一条分支是"按契约不可达"的，留余量没理由。
        'src/vue/useUpdateCheck.ts': { branches: 100 },
        'src/vue/useWeather.ts': { branches: 92 },
        // 命令层（2026-10-13 批 2）：新加进受测层的文件必须同步登记地板（见上面第 2 条纪律）。
        // 三条都被表驱动测试全覆盖，90 是"留一点呼吸"而不是现状回填。
        'src/vue/commands.ts': { branches: 90 },
        'src/vue/commandBus.ts': { branches: 90 },
        'src/vue/paletteIndex.ts': { branches: 90 },
        // Phase 3 前端批（2026-10-16）：两张新卡的判定逻辑各自抽成纯模块，随卡一起进受测层。
        // 两条都实跑 100%，锁 100 才是「加一条没测到的分支当场红」的写法 ——
        // 它们恰好都是"所有分支都靠卡片状态穷举出来的"那种模块，没有理由留余量。
        'src/vue/minutesLive.ts': { branches: 100 },
  // 会议历史（2026-10-17）：minutes 卡的「历史」半边抽成纯模块（列表截断 / 日界
  // 分组 / 字数），随本批进受测层。判定全部可由固定时钟穷举，同 minutesLive 锁 100。
  'src/vue/meetings.ts': { branches: 100 },
  // 会议转写导出（2026-10-28）：同 minutes 家族的分工 —— 导出文案与文件名的判定
  // 抽成纯函数才好钉死（白名单 / 空白句 / 时间戳同源），组件只留「取数 → 下载」胶水。
  'src/vue/meetingExport.ts': { branches: 100 },
        'src/vue/winPreview.ts': { branches: 100 },
        // 目的地分类（视觉刀 2b，2026-11-29）：三条守卫（isCanvasPage / isRealPage /
        // isPlaceholderPage）的分支被 13 个目的地穷举打满，实测 100% —— 锁满。
        // 语义同 openUI：以后这里长出 if / 兜底而没测，当场红。
        'src/vue/pages.ts': { branches: 100 },
        // 上下文预算 v2（2026-12-20）：估算是启发式（ASCII ÷4 / 非 ASCII 1），
        // fit 的二分与 over 两条路都被 tests/vue/tokenBudget.test.ts 钉住 —— 实测后锁满。
        'src/vue/tokenBudget.ts': { branches: 100 },
        // 本地用量台账 v3（2026-12-20）：洗档 / 跨月 / 裁剪 / 预算四态全覆盖后锁满。
        'src/vue/usageLedger.ts': { branches: 100 },
        'src/vue/useUsageLedger.ts': { branches: 100 },

        // ── 逐文件棘轮：6 个低于 90 的引擎文件 ─────────────────────────────
        'packages/engine/src/breakpoints.ts': { branches: 75 },
        'packages/engine/src/shift.ts': { branches: 75 },
        'packages/engine/src/schemes.ts': { branches: 79 },
        // convert.ts 归 #55（进制转换输入长度上限）在改，这条地板排在它之后取值；
        // 若那边补了用例把覆盖率抬上去，改高这张表是欢迎的。
        'packages/engine/src/convert.ts': { branches: 82 },
        'packages/engine/src/downgrade.ts': { branches: 83 },
        'packages/engine/src/fitHeight.ts': { branches: 83 },
      },
    },
  },
})
