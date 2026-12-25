import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import {
  createScheduledRunner,
  pendingScheduledApprovals,
  startScheduledApprovalTimeout,
  SCHEDULED_APPROVAL_TIMEOUT_MS,
  type ScheduledHost,
} from '../../src/vue/scheduledAgent'
import { createAgentRunControl } from '../../src/vue/agentRun'

/**
 * 调度统一第 2 小步：后台 agent 宿主的串行队列（2026-12-21）。
 * 用假宿主钉：FIFO / 并发度 1 / 等 busy 回 false 才读结果 / 出错不卡队列 / 每次 reset。
 */

const assistant = (content: string, status: 'done' | 'streaming' | 'error' = 'done', error: string | null = null) => ({
  role: 'assistant' as const,
  content,
  status,
  error,
})

describe('createScheduledRunner：后台队列', () => {
  it('串行 FIFO：a 结束前 b 不开始；running / pending 计数；每次 run 前 reset、设 providerId', async () => {
    const turns = ref<unknown[]>([])
    const busy = ref(false)
    const providerId = ref('')
    const notice = ref<string | null>(null)
    const calls: string[] = []
    const releases: Array<() => void> = []
    const reset = vi.fn(() => {
      turns.value = []
      notice.value = null
    })
    const host = {
      turns,
      busy,
      providerId,
      notice,
      reset,
      runTurn: vi.fn((prompt: string) => {
        calls.push(prompt)
        busy.value = true
        turns.value = [
          { role: 'user', content: prompt, status: 'done', error: null },
          assistant(`答复:${prompt}`, 'streaming'),
        ]
        return new Promise<void>((resolve) => {
          releases.push(() => {
            turns.value = (turns.value as Array<Record<string, unknown>>).map((t) =>
              t.role === 'assistant' ? { ...t, status: 'done' } : t,
            )
            busy.value = false
            resolve()
          })
        })
      }),
      currentConversationId: () => 'conv-x',
    } as unknown as ScheduledHost

    const runner = createScheduledRunner(host)
    const pa = runner.run('a', 'p1')
    const pb = runner.run('b', 'p2')
    expect(calls).toEqual(['a'])
    expect(runner.running.value).toBe(true)
    expect(runner.pending.value).toBe(1)
    expect(providerId.value).toBe('p1')

    releases.shift()!()
    await vi.waitFor(() => expect(calls).toEqual(['a', 'b']))
    expect(runner.running.value).toBe(true)
    expect(runner.pending.value).toBe(0)
    expect(providerId.value).toBe('p2')

    releases.shift()!()
    expect(await pa).toEqual({ text: '答复:a', conversationId: 'conv-x' })
    expect(await pb).toEqual({ text: '答复:b', conversationId: 'conv-x' })
    expect(runner.running.value).toBe(false)
    expect(runner.pending.value).toBe(0)
    expect(reset).toHaveBeenCalledTimes(2)
  })

  it('runTurn 抛错 → { error } 结果，队列不卡；后续 job 照常', async () => {
    const turns = ref<unknown[]>([])
    const busy = ref(false)
    const providerId = ref('')
    const notice = ref<string | null>(null)
    const host = {
      turns,
      busy,
      providerId,
      notice,
      reset: () => {
        turns.value = []
      },
      runTurn: vi.fn(async (prompt: string) => {
        if (prompt === 'bad') throw new Error('炸了')
        busy.value = true
        turns.value = [assistant('好了')]
        busy.value = false
      }),
      currentConversationId: () => null,
    } as unknown as ScheduledHost
    const runner = createScheduledRunner(host)
    const r1 = await runner.run('bad', 'p1')
    expect(r1.text).toBe('')
    expect(r1.error).toContain('炸了')
    const r2 = await runner.run('ok', 'p1')
    expect(r2).toEqual({ text: '好了', conversationId: null })
    expect(runner.running.value).toBe(false)
  })

  it('runTurn resolve 后 busy 仍 true ⇒ 等 busy 回 false 才读结果', async () => {
    const turns = ref<unknown[]>([])
    const busy = ref(false)
    const providerId = ref('')
    const notice = ref<string | null>(null)
    let finish!: () => void
    const host = {
      turns,
      busy,
      providerId,
      notice,
      reset: () => {
        turns.value = []
      },
      runTurn: vi.fn(async () => {
        busy.value = true
        turns.value = [assistant('先写一半', 'streaming')]
        finish = () => {
          turns.value = [assistant('最终', 'done')]
          busy.value = false
        }
      }),
      currentConversationId: () => 'conv-y',
    } as unknown as ScheduledHost
    const runner = createScheduledRunner(host)
    const p = runner.run('x', 'p1')
    let settled = false
    void p.then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(busy.value).toBe(true))
    await Promise.resolve()
    expect(settled).toBe(false)
    finish()
    expect(await p).toEqual({ text: '最终', conversationId: 'conv-y' })
  })

  it('没跑起来（空 turns）→ notice 当 error / 无 notice 给兜底文案；错误 turn 的 error 透出', async () => {
    const build = (runTurn: () => Promise<void>, noticeValue: string | null) => {
      const turns = ref<unknown[]>([])
      const busy = ref(false)
      const providerId = ref('')
      const notice = ref<string | null>(noticeValue)
      return {
        turns,
        busy,
        providerId,
        notice,
        reset: () => {
          turns.value = []
          notice.value = null
        },
        runTurn: vi.fn(runTurn),
        currentConversationId: () => null,
      } as unknown as ScheduledHost
    }
    // 1) runTurn 没起来 → notice 原因
    const h1 = build(async () => {
      ;(h1 as unknown as { notice: { value: string | null } }).notice.value = '还没配置模型服务'
    }, null)
    const r1 = await createScheduledRunner(h1).run('x', 'p1')
    expect(r1.error).toBe('还没配置模型服务')
    // 2) 空 turns 且 notice 空 → 兜底
    const h2 = build(async () => {}, null)
    const r2 = await createScheduledRunner(h2).run('x', 'p1')
    expect(r2.error).toBe('后台运行未启动（模型服务不可用或宿主忙碌）')
    // 3) 最后 assistant 是 error 状态 → 透出 error；无 error 字段给默认
    const h3 = build(async () => {
      ;(h3 as unknown as { turns: { value: unknown[] } }).turns.value = [assistant('', 'error', '限流了')]
    }, null)
    const r3 = await createScheduledRunner(h3).run('x', 'p1')
    expect(r3.error).toBe('限流了')

    const h4 = build(async () => {
      ;(h4 as unknown as { turns: { value: unknown[] } }).turns.value = [assistant('', 'error', null)]
    }, null)
    const r4 = await createScheduledRunner(h4).run('x', 'p1')
    expect(r4.error).toBe('模型调用失败')
  })
})

describe('createScheduledRunner.run({ taskId })：挂到已有任务（workflow 整条一条 task）', () => {
  it('reset → armResume(taskId, null) → runTurn（顺序对）', async () => {
    const order: string[] = []
    const turns = ref<unknown[]>([])
    const busy = ref(false)
    const providerId = ref('')
    const notice = ref<string | null>(null)
    const armResume = vi.fn((id: string) => {
      order.push(`arm:${id}`)
    })
    const host = {
      turns,
      busy,
      providerId,
      notice,
      reset: () => {
        order.push('reset')
      },
      armResume,
      runTurn: vi.fn(async () => {
        order.push('run')
        turns.value = [assistant('好了')]
      }),
      currentConversationId: () => null,
    } as unknown as ScheduledHost
    const runner = createScheduledRunner(host)
    const r = await runner.run('x', 'p1', { taskId: 't1' })
    expect(r).toEqual({ text: '好了', conversationId: null })
    expect(order).toEqual(['reset', 'arm:t1', 'run'])
    expect(armResume).toHaveBeenCalledWith('t1', null)
  })
})

describe('startScheduledApprovalTimeout：后台审批等太久 → 按拒绝收尾', () => {
  it('到点还挂着 → flush 成 false + notice；按时 resolve 则清计时器不误伤', async () => {
    vi.useFakeTimers()
    try {
      const control = createAgentRunControl()
      const notice = ref<string | null>(null)
      const stop = startScheduledApprovalTimeout({ run: control, notice }, SCHEDULED_APPROVAL_TIMEOUT_MS)
      const p = control.waitApproval('w1')
      await Promise.resolve()
      await Promise.resolve()
      vi.advanceTimersByTime(SCHEDULED_APPROVAL_TIMEOUT_MS)
      expect(await p).toBe(false)
      expect(control.pendingApprovals()).toBe(0)
      expect(notice.value ?? '').toContain('按拒绝收尾')

      notice.value = null
      const q = control.waitApproval('w2')
      await Promise.resolve()
      expect(control.resolveApproval('w2', true)).toBe(true)
      expect(await q).toBe(true)
      vi.advanceTimersByTime(SCHEDULED_APPROVAL_TIMEOUT_MS)
      expect(notice.value).toBe(null)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('pendingScheduledApprovals：后台待审批步骤（推给任务页）', () => {
  it('只收 step === "pending" 的步，带 id / name / argsHint / round', () => {
    const turns = [
      {
        tools: {
          round: 2,
          steps: [
            { id: 'a', name: 'todo_add', label: '', round: 1, step: 'pending', result: null, error: null, args: { text: '买菜' } },
            { id: 'b', name: 'context_read', label: '', round: 1, step: 'ok', result: '读到了', error: null, args: {} },
            { id: 'c', name: 'todo_remove', label: '', round: 2, step: 'pending', result: null, error: null, args: {} },
          ],
        },
      },
      { role: 'user' },
    ] as unknown as Parameters<typeof pendingScheduledApprovals>[0]
    const out = pendingScheduledApprovals(turns)
    expect(out.map((x) => x.id)).toEqual(['a', 'c'])
    expect(out[0]!.name).toBe('todo_add')
    expect(out[0]!.round).toBe(1)
    expect(out[0]!.argsHint).toBeTruthy()
    expect(pendingScheduledApprovals([])).toEqual([])
  })
})

describe('createScheduledRunner.waitUntilIdle：前台优先的起跑前等待', () => {
  it('前台忙时先等；等完才 runTurn；等待抛错 → error 结果且后续 job 继续', async () => {
    const turns = ref<unknown[]>([])
    const busy = ref(false)
    const providerId = ref('')
    const notice = ref<string | null>(null)
    const runTurn = vi.fn(async (prompt: string) => {
      turns.value = [assistant(`答:${prompt}`)]
    })
    const host = {
      turns,
      busy,
      providerId,
      notice,
      reset: () => {
        turns.value = []
      },
      runTurn,
      currentConversationId: () => null,
    } as unknown as ScheduledHost

    let release!: () => void
    let calls = 0
    const waitUntilIdle = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return Promise.reject(new Error('等前台炸了'))
    })
    const runner = createScheduledRunner(host, { waitUntilIdle })
    const p = runner.run('a', 'p1')
    expect(runTurn).not.toHaveBeenCalled()
    expect(runner.running.value).toBe(true)
    await vi.waitFor(() => expect(waitUntilIdle).toHaveBeenCalledTimes(1))
    release()
    expect(await p).toEqual({ text: '答:a', conversationId: null })
    expect(runTurn).toHaveBeenCalledTimes(1)

    const r2 = await runner.run('b', 'p1')
    expect(r2.error).toContain('等前台炸了')
    expect(runTurn).toHaveBeenCalledTimes(1)
    expect(runner.running.value).toBe(false)
  })
})
