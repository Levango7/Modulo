#!/usr/bin/env node
// 假 MCP stdio server：只给 `ai/mcp/client_tests.rs` 的四条真子进程用例用。
//
// 为什么不用 Rust 里的 mock：这四条要验的正是「真起进程、真写管道、真收 EOF、真超时后
// kill」—— 换成替身就只剩自证。脚本放在 `tests/fixtures/` 下：Cargo 只把 `tests/*.rs`
// 当集成测试，子目录里的 `.js` 不会被收集；根目录 `tests/**/*.test.ts` 的条数统计也不受影响。
//
// 模式（argv 里的 `--mode=`）：
//   counter=<file>  每收到一行 initialize 就往 <file> append 一行 init，然后正常回 result
//   ok              正常回 initialize / tools/list（空清单）/ tools/call（固定的 text 结果）
//   hang            读到行也不回，挂住等父进程杀
//   eof             读到第一行（initialize）后立刻退出，制造 EOF
//   garbage         对 initialize 回一行非 JSON 文本
//   list-once       第一次 tools/list 正常回，第二次直接退出（模拟"列过一次后服务坏了"）
//
// F-17 A 追加（可选参数，可与任意模式组合）：
//   --tools=ping,echo    tools/list 广告这些工具；tools/call 回 `called <name>`。
//                       缺省仍是空清单 + 固定 `ok`（既有用例口径不变）。
//   --counter=<file>     initialize 记 `init`，每次 tools/call 记 `call <name>`；
//                        拒绝路径是否起过进程、成功路径起了几次，都靠它取证。
//
// F-30 追加（可选参数，可与任意模式组合）：
//   --env-echo           tools/call 的文本结果改成环境快照 JSON（证明密钥不继承、PATH 还在）。
//
// F-35 追加（可选参数，可与任意模式组合）：
//   --grandchild=<file>  启动一个孙进程，每 40ms 往 <file> append 一行 `beat`；
//                        用来验证会话结束 / 超时后 Windows Job Object 把整棵进程树收掉。
//
// 协议取 `state.rs` 的固定 id：initialize 的 id 是数字 1，回包必须带同一个 id 与 jsonrpc 2.0。

// 注意：仓根 `package.json` 是 `"type": "module"`，这里必须用 ESM import —— 写 `require`
// 会当场 `ReferenceError: require is not defined in ES module scope`（本机踩过）。

import fs from 'node:fs'
import readline from 'node:readline'

const arg = process.argv.slice(2).find((a) => a.startsWith('--mode=')) || '--mode=ok'
const spec = arg.slice('--mode='.length)
const eq = spec.indexOf('=')
const mode = eq === -1 ? spec : spec.slice(0, eq)

const toolsArg = process.argv.slice(2).find((a) => a.startsWith('--tools='))
const toolNames = toolsArg
  ? toolsArg
      .slice('--tools='.length)
      .split(',')
      .filter((n) => n.length > 0)
  : []

const counterArg = process.argv.slice(2).find((a) => a.startsWith('--counter='))
const counterFile = counterArg
  ? counterArg.slice('--counter='.length)
  : eq === -1
    ? ''
    : spec.slice(eq + 1)

function note(line) {
  if (counterFile) fs.appendFileSync(counterFile, line + '\n')
}

// F-30：--env-echo 让 tools/call 回一份环境快照（不写文件，只走协议结果）。
// 按不区分大小写取键：Windows 的环境变量名大小写不敏感。
const envEcho = process.argv.slice(2).includes('--env-echo')
const pickEnv = (name) => {
  const hit = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
  return hit === undefined ? null : process.env[hit]
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}

let listCount = 0

rl.on('line', (line) => {
  if (mode === 'hang') return // 一个字节都不回，等父进程的超时把它杀掉
  if (mode === 'eof') process.exit(0) // 已经读到 initialize ⇒ 父进程写成功了，现在退出制造 EOF

  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return // 父进程只会写合法 JSON；读不懂就当噪声，别把测试本身搞崩
  }

  if (msg.method === 'initialize') {
    if (mode === 'garbage') {
      process.stdout.write('not json\n')
      return
    }
    note('init')
    reply(msg.id, {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-mcp', version: '0.0.0' },
    })
    return
  }
  if (msg.method === 'tools/list') {
    listCount += 1
    if (mode === 'list-once' && listCount > 1) process.exit(0)
    const tools = toolNames.map((name) => ({
      name,
      description: '假工具 ' + name,
      inputSchema: { type: 'object', properties: {} },
    }))
    reply(msg.id, { tools })
  }
  // 固定结果：连续两次 tools/call 的稳定字段必须逐字相同（id 每次不同，不参与比较）。
  if (msg.method === 'tools/call') {
    const name = String(msg.params && msg.params.name ? msg.params.name : '')
    note('call ' + name)
    const text = envEcho
      ? JSON.stringify({
          name,
          secret: pickEnv('MODULO_TEST_SECRET'),
          path: pickEnv('PATH'),
          home: pickEnv('USERPROFILE') ?? pickEnv('HOME'),
          nodeOptions: pickEnv('NODE_OPTIONS'),
          // F-40：配置级显式 env 验证（只有 env 里显式给了才会出现）
          explicit: pickEnv('MODULO_EXPLICIT'),
        })
      : toolNames.length > 0
        ? 'called ' + name
        : 'ok'
    reply(msg.id, { content: [{ type: 'text', text }], isError: false })
  }
})
