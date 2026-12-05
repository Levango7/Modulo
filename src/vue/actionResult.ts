/**
 * C11.4b：工具/动作结果回灌的**中性格式层**。
 *
 * 原先这三样在 `aiActions.ts`，但只读旁路要复用回灌格式又不能 import 动作层
 * （动作层带校验/写入口族）。挪到叶子模块：aiActions 继续 re-export，旧调用方不变。
 */
export const ACTION_RESULT_MARK = '（工具结果）'

/** 这条 user 消息是不是系统合成的工具/动作结果（界面据此渲染小条，不显示成用户发言） */
export function isActionResult(content: string): boolean {
  return content.trimStart().startsWith(ACTION_RESULT_MARK)
}

/** 一批工具结果 → 回喂给模型的一条 user 消息正文 */
export function toolResultText(lines: readonly string[]): string {
  return [
    `${ACTION_RESULT_MARK}已处理完，结果如下：`,
    ...lines.map((l) => `- ${l}`),
    '如果还要继续调用工具，照常调用（不要重复已经做过的）；都完成了就用一两句话收尾。',
  ].join('\n')
}
