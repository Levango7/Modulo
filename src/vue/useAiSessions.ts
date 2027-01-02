/**
 * AI 会话列表的**共享层**（改天换地 PR-D）。
 *
 * 为什么单独一个文件：会话的「列表 / 切换 / 删除」此前是 ChatDock 的私有实现
 * （历史面板），左栏要做 Session 列表就得第二份实现——两份清单迟早不一致。
 * 抽到这里之后，坞（发送 / 续聊）与左栏（列表 / 切换 / 删除）共用同一份状态。
 *
 * 纪律（与 ChatDock 原实现逐条相同，只是搬家）：
 * ① **不探测、不预加载**：列表只在挂载 / 显式刷新时拉（`ai_history_list`），
 *    与 provider 列表"现读镜像"同一条理由；
 * ② **删除的两步确认在 UI 层**，这里只做真删；删的是当前会话 ⇒ `activeId` 归零
 *    （下一条消息由后端生成新的 conv-xxx，与坞的 `newConversation` 同一语义）；
 * ③ 错误一律落 `error`（人话字符串），不静默吞——坞原来把 err 直接 String() 展示，
 *    这里保持同一口径。
 *
 * 后端命令（Rust `ai` 模块，E2E 走 tauri-stub 的同形实现）：
 *   `ai_history_list` → HistoryItem[]（id / title / updatedAt / messageCount，不带消息体）
 *   `ai_history_get`  → { id, messages, trimmed? }（HistoryMsg[]；F-64 trimmed = 累计裁剪条数）
 *   `ai_history_delete` / `ai_history_clear`
 *   F-47：`ai_history_corrupt_list` / `ai_history_corrupt_read` / `ai_history_corrupt_restore`
 *         （坏档留档的提示 / 导出 / 恢复；不改变正常历史命令的返回形状）
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { HistoryItem, HistoryMsg } from './aiChat'
import { downloadText } from './fileIo'

/** F-47：一份坏档留档（文件名只认 `history.corrupt-<数字>.json`，由 Rust 校验） */
export interface CorruptHistory {
  name: string
  /** 从文件名取出的 Unix 秒时间戳 */
  at: number
  /** 文件字节数 */
  size: number
}

/** F-47：`ai_history_corrupt_restore` 返回（Rust serde camelCase；restored 已扣掉 trim 丢掉的新增） */
export interface HistoryRestoreResult {
  restored: number
  existing: number
  dropped: number
  malformed: number
  total: number
}

/** F-64：`ai_history_get` 返回（trimmed = 累计因 500 条上限被裁掉的旧消息条数；旧档缺省） */
export interface HistoryLoaded {
  id: string
  messages: HistoryMsg[]
  trimmed?: number
}

export interface AiSessionsApi {
  /** 会话清单（updatedAt 倒序由后端保证；这里不再排一遍） */
  items: Ref<HistoryItem[]>
  /** 最近一次 `load` 的结果（消息体）。坞 watch 它把气泡换掉 —— 栏只管"选"，不碰 turns */
  lastLoaded: Ref<HistoryLoaded | null>
  /** 当前会话 id；null = 新会话（下一条消息由后端生成 conv-xxx）——坞直接写它 */
  activeId: Ref<string | null>
  /** 最近一次操作的人话错误；null = 没出错 */
  error: Ref<string | null>
  /** 列表请求在途（防双击重复拉，UI 据此禁用刷新钮） */
  loading: Ref<boolean>
  /**
   * 单条会话的消息体在途（C9）：与 `loading` 分开 —— 列表刷新与「打开一条会话」是两种
   * 语义，混用会让 `send` 在刷新列表时被误拦，也会让「继续任务」的载入窗口漏拦。
   */
  loadingConversation: Ref<boolean>
  /**
   * 「开新会话」的次数（C9）：`startNew` 每次 +1。坞监听它清掉一次性交接指针 ——
   * 会话栏的「新对话」只调 `startNew`，拿不到坞里的局部变量，需要这条共享信号。
   */
  newChatEpoch: Ref<number>
  /**
   * 每次 `load` / `startNew` 自增（C9 reviewer I-1）：调用方可在 await 后比对，
   * 判断「我这一笔之后是否又有人发起过载入 / 新对话」——旧结果不许交付。
   */
  loadEpoch: Ref<number>
  /** F-47：坏档留档清单（新→旧；空 = 没有坏档） */
  corrupt: Ref<CorruptHistory[]>
  /** F-47：坏档恢复/导出在途（按钮据此禁用） */
  historyBusy: Ref<boolean>
  /** F-47：坏档相关的结果 / 失败提示（null = 不显示；由 UI 关闭或下一次操作覆盖） */
  historyNotice: Ref<string | null>
  refresh(): Promise<void>
  /** F-47：只刷新坏档留档清单（启动时在 `refresh()` 之后调用——列表读取会先触发隔离） */
  refreshCorrupt(): Promise<void>
  /** F-47：尝试把一份坏档留档恢复进当前历史（能解析才合并；同 id 以当前为准） */
  restoreCorrupt(name: string): Promise<void>
  /** F-47：把一份坏档留档原文下载到本机（不改历史） */
  exportCorrupt(name: string): Promise<void>
  /** 取一条会话的消息体；调用方（坞）负责把 turns 换成返回值并把 active 指过去由这里做 */
  load(id: string): Promise<HistoryLoaded>
  remove(id: string): Promise<void>
  clearAll(): Promise<void>
  /** 开新会话：只把 active 归零，不调后端（后端在收到首条消息时才建） */
  startNew(): void
}

export function createAiSessions(): AiSessionsApi {
  const items = ref<HistoryItem[]>([])
  const lastLoaded = ref<HistoryLoaded | null>(null)
  const activeId = ref<string | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  const loadingConversation = ref(false)
  const newChatEpoch = ref(0)
  const loadEpoch = ref(0)
  const corrupt = ref<CorruptHistory[]>([])
  const historyBusy = ref(false)
  const historyNotice = ref<string | null>(null)
  /** 最近一次 load 的序号：并发 load 时只有最后发起的那次能写 activeId / lastLoaded */
  let loadSeq = 0

  let refreshing: Promise<void> | null = null
  function refresh(): Promise<void> {
    // 在途时重复调用等同一笔（restore 之后 await refresh 不能因 loading 被提前丢回）
    if (refreshing) return refreshing
    loading.value = true
    refreshing = (async () => {
      try {
        items.value = await invoke<HistoryItem[]>('ai_history_list')
        error.value = null
      } catch (err) {
        error.value = String(err)
      } finally {
        loading.value = false
        refreshing = null
      }
    })()
    return refreshing
  }

  async function refreshCorrupt(): Promise<void> {
    try {
      corrupt.value = await invoke<CorruptHistory[]>('ai_history_corrupt_list')
    } catch (err) {
      corrupt.value = []
      historyNotice.value = `坏档留档列表读取失败：${String(err)}`
    }
  }

  async function restoreCorrupt(name: string): Promise<void> {
    historyBusy.value = true
    try {
      const out = await invoke<HistoryRestoreResult>('ai_history_corrupt_restore', { name })
      let notice: string
      if (out.restored > 0) notice = `已从留档恢复 ${out.restored} 条对话`
      else if (out.existing > 0 && out.malformed === 0 && out.dropped === 0) notice = '留档里的对话都已存在'
      else notice = '没有并入新对话'
      notice += `（当前共 ${out.total} 条）`
      if (out.existing > 0 && (out.restored > 0 || out.malformed > 0 || out.dropped > 0)) {
        notice += out.restored > 0 ? `，另有 ${out.existing} 条已存在` : `，其中 ${out.existing} 条已存在`
      }
      if (out.malformed > 0) notice += `，${out.malformed} 条解析失败`
      if (out.dropped > 0) notice += `，${out.dropped} 条因 200 条上限被丢弃`
      if (out.malformed > 0 || out.dropped > 0) notice += '；留档仍保留，可导出原文'
      historyNotice.value = notice
      error.value = null
      await refresh()
      await refreshCorrupt()
    } catch (err) {
      historyNotice.value = `恢复留档失败：${String(err)}`
    } finally {
      historyBusy.value = false
    }
  }

  async function exportCorrupt(name: string): Promise<void> {
    historyBusy.value = true
    try {
      const raw = await invoke<string>('ai_history_corrupt_read', { name })
      // 原文可能就是坏 JSON，标 text/plain 更诚实；文件名保留 .json 方便用户找回
      downloadText(name, raw, 'text/plain;charset=utf-8')
      historyNotice.value = `已导出坏档留档：${name}`
    } catch (err) {
      historyNotice.value = `导出留档失败：${String(err)}`
    } finally {
      historyBusy.value = false
    }
  }

  async function load(id: string): Promise<HistoryLoaded> {
    const seq = ++loadSeq
    loadEpoch.value += 1
    loadingConversation.value = true
    try {
      const d = await invoke<HistoryLoaded>('ai_history_get', { id })
      // 并发 load：先发后到的旧响应不许覆盖最后一次选择（C9 安全回执 N-2）
      if (seq !== loadSeq) return d
      activeId.value = d.id
      // F-64：trimmed 原样透传给坞（载入时提示被省略的旧消息条数）
      lastLoaded.value = { ...d }
      error.value = null
      return d
    } catch (err) {
      if (seq === loadSeq) error.value = String(err)
      throw err
    } finally {
      // 只有最后一次 load 负责归位；旧请求提前清 false 会让「载入期禁发」漏窗
      if (seq === loadSeq) loadingConversation.value = false
    }
  }

  async function remove(id: string): Promise<void> {
    // C9：删除是明确的会话动作 —— **先**作废在途 load，再等 IPC；
    // 否则旧 load 可能抢在 delete 返回前把 activeId 写回来。
    loadSeq += 1
    loadEpoch.value += 1
    loadingConversation.value = false
    try {
      await invoke('ai_history_delete', { id })
      if (activeId.value === id) activeId.value = null
      error.value = null
      await refresh()
    } catch (err) {
      error.value = String(err)
    }
  }

  async function clearAll(): Promise<void> {
    // 清空历史同理：先作废在途 load
    loadSeq += 1
    loadEpoch.value += 1
    loadingConversation.value = false
    try {
      await invoke('ai_history_clear')
      activeId.value = null
      error.value = null
      await refresh()
    } catch (err) {
      error.value = String(err)
    }
  }

  function startNew(): void {
    activeId.value = null
    // C9：新对话必须让在途 load 失效（否则它回来还会把 activeId 写回旧会话）
    loadSeq += 1
    loadEpoch.value += 1
    loadingConversation.value = false
    // 两个「新对话」入口共用这条信号，坞据此清一次性交接
    newChatEpoch.value += 1
  }

  return {
    items,
    lastLoaded,
    activeId,
    error,
    loading,
    loadingConversation,
    newChatEpoch,
    loadEpoch,
    corrupt,
    historyBusy,
    historyNotice,
    refresh,
    refreshCorrupt,
    restoreCorrupt,
    exportCorrupt,
    load,
    remove,
    clearAll,
    startNew,
  }
}
