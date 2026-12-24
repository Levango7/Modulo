/**
 * 「技能」的共享状态（PR-F3）：左栏列它、聊天里 `@` 它 —— 两处必须同一份。
 *
 * 与 `useKnowledge` 逐字同一手法：薄薄一层 API 管落盘与响应式，判定全在 `skills.ts`
 * 的纯函数里（那半不开浏览器也能断言）。落盘走 `StorageAdapter` —— 与资料、定时任务、
 * 卡片数据同一条闸门，测试给内存实现、桌面/网页各走各的真实实现。
 * 不自造状态层：这一格没有定时调度、没有执行通道，就是一份清单。
 *
 * F-37：桌面端 add / editText / remove / clearAll / replaceAll 下沉 Rust 命令
 * （`skills_*`），Rust 为权威、前端异步镜像；web / 单测保留本地 `createSkills`。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  addSkills,
  editSkillText,
  SKILL_DOC_KEY,
  parseSkills,
  removeSkill,
  serializeSkills,
  type Skill,
  type PickedSkill,
} from './skills'

export interface SkillsResult {
  skills: Skill[]
  rejected: string[]
}

export interface SkillsBridge {
  add(picked: readonly PickedSkill[]): Promise<SkillsResult>
  editText(id: string, text: string): Promise<SkillsResult>
  remove(id: string): Promise<SkillsResult>
  clearAll(): Promise<SkillsResult>
  replaceAll(skills: readonly Skill[]): Promise<SkillsResult>
}

export interface SkillsApi {
  skills: Ref<Skill[]>
  /** 存入并落盘；**拒收理由逐条回给调用方**（界面负责说出来） */
  add(picked: readonly PickedSkill[]): Promise<string[]>
  /** F-26：改正文；拒收理由逐条回给调用方，空数组 = 改好了 */
  editText(id: string, text: string): Promise<string[]>
  /** F-28：整份替换并落盘（撤销 / 重做回填用；清洗仍走 serialize→parse） */
  replaceAll(list: readonly Skill[]): Promise<void>
  remove(id: string): Promise<void>
  clearAll(): Promise<void>
}

/** 本地 / web 实现：判定在 `skills.ts` 纯层，落盘走 StorageAdapter（单测与网页版）。 */
export function createSkills(storage: StorageAdapter): SkillsApi {
  // 盘上的技能不可信：解析与逐条清洗都在 parseSkills 里（坏条目丢弃，不整份报废）
  const skills = ref<Skill[]>(parseSkills(storage.get(SKILL_DOC_KEY)))
  const save = (): void => storage.set(SKILL_DOC_KEY, serializeSkills(skills.value))
  return {
    skills,
    async add(picked) {
      const before = skills.value.length
      const r = addSkills(skills.value, picked, Date.now())
      skills.value = r.skills
      // 有实际入库才落盘（一次全是拒收的导入不必空写一遍）
      if (skills.value.length !== before) save()
      return r.rejected
    },
    async editText(id, text) {
      const r = editSkillText(skills.value, id, text)
      if (!r.rejected.length) {
        skills.value = r.skills
        save()
      }
      return r.rejected
    },
    async replaceAll(list) {
      skills.value = parseSkills(serializeSkills(list))
      save()
    },
    async remove(id) {
      skills.value = removeSkill(skills.value, id)
      save()
    },
    async clearAll() {
      skills.value = []
      save()
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriSkillsBridge: SkillsBridge = {
  add: (picked) => invoke<SkillsResult>('skills_add', { picked }),
  editText: (id, text) => invoke<SkillsResult>('skills_edit', { id, text }),
  remove: (id) => invoke<SkillsResult>('skills_remove', { id }),
  clearAll: () => invoke<SkillsResult>('skills_clear'),
  replaceAll: (skills) => invoke<SkillsResult>('skills_replace', { skills }),
}

function normalizeSkills(raw: unknown): Skill[] {
  const skills =
    raw && typeof raw === 'object' && 'skills' in raw
      ? (raw as { skills?: unknown }).skills
      : undefined
  return parseSkills(JSON.stringify({ skills: Array.isArray(skills) ? skills : [] }))
}

function rejectedOf(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || !('rejected' in raw)) return []
  const list = (raw as { rejected?: unknown }).rejected
  return Array.isArray(list) ? list.map(String) : []
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** F-37：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威 skills。 */
export function createSkillsRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: SkillsBridge = tauriSkillsBridge,
): SkillsApi {
  const skills = ref<Skill[]>(parseSkills(storage.get(SKILL_DOC_KEY)))
  const sync = (raw: unknown): void => {
    skills.value = normalizeSkills(raw)
  }
  return {
    skills,
    async add(picked) {
      try {
        const raw = await bridge.add(picked)
        sync(raw)
        return rejectedOf(raw)
      } catch (e) {
        return [errText(e)]
      }
    },
    async editText(id, text) {
      try {
        const raw = await bridge.editText(id, text)
        sync(raw)
        return rejectedOf(raw)
      } catch (e) {
        return [errText(e)]
      }
    },
    async replaceAll(list) {
      try {
        sync(await bridge.replaceAll(list))
      } catch {
        // 写失败时保持旧镜像（不假装替换成功）
      }
    },
    async remove(id) {
      try {
        sync(await bridge.remove(id))
      } catch {
        // 写失败时保持旧镜像
      }
    },
    async clearAll() {
      try {
        sync(await bridge.clearAll())
      } catch {
        // 写失败时保持旧镜像
      }
    },
  }
}
