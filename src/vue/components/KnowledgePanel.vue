<script setup lang="ts">
/**
 * 知识库资料面板（视觉刀 2b 第一刀）。
 *
 * 从会话栏「资料」节**整段迁出**（2026-11-29）：资料是**一级目的地**（侧栏「知识库」），
 * 挤在 224px 的会话栏里既放不下预览也放不下长文；迁出后会话栏只剩会话相关的东西，
 * 资料在知识库页有**唯一的 DOM 宿主**（同选择器一义多主会让 E2E 假绿）。
 *
 * 行为与迁出前**逐字一致**（会话栏那份就是原实现），只把闸门收紧
 * （2026-11-29 独立 security 审查后的 Important 修复）：
 * - **体积 / 份数预算 / 单次选择的数量都在读进内存之前拦**（读完再拒收，内存已经吃穿）；
 * - 非 UTF-8 的文件当场拒收（`File.text()` 对坏字节不抛错，只留一屏 U+FFFD）；
 * - 拒收理由**逐条**回给用户，且只列前 5 条（一次框选几百个文件会把页面撑开）；
 * - 删除两步（双击的第二下不算确认）、预览显示的是**喂给模型的同一段摘录**。
 *
 * 执行面：没有 invoke、没有进程、没有外部服务 —— 浏览器内 `<input type=file>` 读文本
 * + `StorageAdapter` 落盘，符合「协调层与 UI 层不得持执行工具」的边界。
 */
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import { FilePlus, Trash2 } from 'lucide-vue-next'
import { charsLabel } from '../aiChat'
import {
  docExcerpt,
  KNOWLEDGE_EXCERPT_MAX,
  screenPickedFiles,
  type PickedDoc,
} from '../knowledge'
import type { KnowledgeApi } from '../useKnowledge'

/**
 * 资料清单的唯一拥有者在 App（`provide('knowledge')`）—— 面板只读它，不复制状态。
 * 泛型带上 `| null`：Vue 的 `inject(key, defaultValue)` 只有在 defaultValue 与 T
 * 同型时才落到「有默认值」那个重载上，写 `inject<KnowledgeApi>('knowledge', null)`
 * 反而会被类型检查判成「null 不能当 KnowledgeApi 用」。
 */
const knowledge = inject<KnowledgeApi | null>('knowledge', null)
/**
 * provider 缺失时的降级口径：给空清单、这一页显示「资料功能不可用」，
 * 而不是 `inject(...)!` 那种一渲染就白屏（`!` 只是骗过类型检查）。
 */
const docs = computed(() => knowledge?.docs.value ?? [])

const fileEl = ref<HTMLInputElement | null>(null)
const openDoc = ref<string | null>(null)
const docNotice = ref<string | null>(null)
const confirmDoc = ref<string | null>(null)
/** 拒收理由最多列这么多条，多出来的折叠成一句（一次框选几百个文件会把页面撑开） */
const NOTICE_MAX = 5
/** 「再点一次确认移除」的武装态多久过期（毫秒）：不能一直挂着 */
const CONFIRM_TTL = 4_000
let confirmTimer: ReturnType<typeof setTimeout> | null = null
/** 与 composer 的「＋ 文件」同一份扩展名提示（收不收由 `addDocs` 判，扩展名能骗人） */
const DOC_ACCEPT =
  '.txt,.md,.markdown,.json,.csv,.tsv,.log,.yml,.yaml,.toml,.ini,.xml,.html,.css,.js,.ts,.vue,.py,.rs,.go,.java,.sh'

function pickDoc(): void {
  fileEl.value?.click()
}

async function onPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  // 清 value：同一个文件再选一次也要能触发 change
  input.value = ''
  // **读进内存之前**先筛：体积 / 份数预算 / 单次选择的数量 / 同名。
  // 原来的份数闸门是「读完才判」—— 一次框选几百个日志会先把内存吃穿，
  // 用户看到的是应用无响应，而不是「最多 12 份」。
  const screen = screenPickedFiles(
    docs.value,
    files.map((f) => ({ name: f.name, size: f.size })),
  )
  const read: PickedDoc[] = []
  for (const i of screen.readIdx) {
    const f = files[i]
    try {
      read.push({ name: f.name, text: await f.text() })
    } catch {
      screen.rejected.push(`${f.name} 读不出来（可能不是文本文件）`)
    }
  }
  const why = [...screen.rejected, ...((await knowledge?.add(read)) ?? [])]
  if (!why.length) {
    docNotice.value = null
    return
  }
  // 理由只列前 5 条，多出来的折叠成一句（一次框选几百个文件会把页面撑开）
  const head = why.slice(0, NOTICE_MAX).join('；')
  const rest = why.length - NOTICE_MAX
  docNotice.value = rest > 0 ? `${head}；另有 ${rest} 条没入库` : head
}

function toggleDoc(id: string): void {
  openDoc.value = openDoc.value === id ? null : id
  disarm()
}

/** 解除「再点一次确认」的武装态（顺手把定时器收掉） */
function disarm(): void {
  confirmDoc.value = null
  if (confirmTimer !== null) {
    clearTimeout(confirmTimer)
    confirmTimer = null
  }
}

/** 武装：先点一下移除，武装态只活 CONFIRM_TTL，过期自动解除 */
function armConfirm(id: string): void {
  confirmDoc.value = id
  if (confirmTimer !== null) clearTimeout(confirmTimer)
  confirmTimer = setTimeout(() => {
    confirmDoc.value = null
    confirmTimer = null
  }, CONFIRM_TTL)
}

/** 两步移除（与会话行、会议详情删稿同一手法） */
function dropDoc(id: string, e: MouseEvent): void {
  // 双击的第二下不算确认：否则「双击删除」会把两步移除变成一步（用户根本来不及反应）
  if (e.detail > 1) return
  if (confirmDoc.value !== id) {
    armConfirm(id)
    return
  }
  disarm()
  if (openDoc.value === id) openDoc.value = null
  void knowledge?.remove(id)
}

onBeforeUnmount(disarm)
</script>

<template>
  <section class="kp" aria-label="知识库资料">
    <template v-if="knowledge">
      <div class="kp-bar">
        <span class="kp-count">{{ docs.length }} 份资料</span>
        <button class="kp-add" title="导入资料（文本文件）" aria-label="导入资料" data-add-doc @click="pickDoc">
          <FilePlus :size="14" />
          <span class="kp-add-t">导入</span>
        </button>
        <input
          ref="fileEl"
          type="file"
          multiple
          class="file-input"
          data-doc-file
          :accept="DOC_ACCEPT"
          @change="onPicked"
        />
      </div>
      <p v-if="docNotice" class="err" data-doc-notice aria-live="polite">{{ docNotice }}</p>
      <p v-if="!docs.length" class="empty">
        还没有资料。导入 Markdown / txt 等文本，聊天里就能用 @ 引用它。
      </p>
      <ul v-else class="doc-list">
        <li v-for="d in docs" :key="d.id">
          <div class="doc-line">
            <button
              class="item"
              :data-doc="d.id"
              :data-open="openDoc === d.id"
              :title="d.name"
              :aria-expanded="openDoc === d.id"
              :aria-controls="`doc-preview-${d.id}`"
              @click="toggleDoc(d.id)"
            >
              <span class="t">{{ d.name }}</span>
              <span class="m">{{ charsLabel(d.chars) }}{{ d.truncated ? ' · 已截断' : '' }}</span>
            </button>
            <button
              class="del"
              :data-confirm="confirmDoc === d.id"
              :title="confirmDoc === d.id ? '再点一次确认移除' : '移除资料'"
              :aria-label="`移除资料：${d.name}`"
              @click.stop="dropDoc(d.id, $event)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
          <div v-if="openDoc === d.id" class="preview-wrap">
            <p class="preview-hint">喂给模型的就是这一段（摘录上限 {{ KNOWLEDGE_EXCERPT_MAX }} 字）</p>
            <pre class="preview" :id="`doc-preview-${d.id}`" data-doc-preview>{{ docExcerpt(d) }}</pre>
          </div>
        </li>
      </ul>
      <p class="note">
        资料以明文存在这台机器上；只有你在聊天里 @ 引用它时，那一段才会发给模型。
      </p>
    </template>
    <p v-else class="empty">资料功能不可用：这一页没有挂上资料清单。</p>
  </section>
</template>

<style scoped>
.kp {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.kp-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.kp-count {
  font-size: 12px;
  color: var(--text-3);
}
.kp-add {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  font-size: 12px;
  color: var(--text-1);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-card-soft);
}
.kp-add:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.kp-add-t {
  line-height: 1;
}
.file-input {
  display: none;
}
.err,
.empty {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.6;
}
.err {
  color: var(--c-red);
}
.note {
  margin: 0;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
}
.doc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.doc-line {
  display: flex;
  align-items: stretch;
  gap: 2px;
}
.item {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-soft);
  background: var(--bg-card);
}
.item:hover {
  border-color: var(--accent);
}
.item[data-open='true'] {
  background: var(--bg-card-soft);
  border-color: var(--accent);
}
.item .t {
  width: 100%;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item .m {
  font-size: 11px;
  color: var(--text-3);
}
.del {
  border: none;
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  opacity: 0;
}
.doc-line:hover .del,
.doc-line:focus-within .del,
.del[data-confirm='true'] {
  opacity: 1;
}
.del:hover {
  color: var(--c-red);
}
.del[data-confirm='true'] {
  color: var(--c-red);
  background: var(--bg-card-soft);
}
.preview-wrap {
  padding: 6px 4px 2px;
}
.preview-hint {
  margin: 0 0 4px;
  font-size: 11px;
  color: var(--text-3);
}
.preview {
  margin: 0;
  max-height: 220px;
  overflow: auto;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-card-soft);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
}
</style>
