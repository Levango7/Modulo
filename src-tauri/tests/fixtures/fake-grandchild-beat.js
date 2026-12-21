// F-35：假 MCP server 的孙进程夹具。
// 每 40ms 往 argv[2] 指定的文件 append 一行 `beat`；只要进程活着，文件就会继续变大。
// 用来验证 Session 结束 / 超时后 Windows Job Object 把整棵进程树收掉。

import fs from 'node:fs'

const beatFile = process.argv[2]
if (beatFile) {
  fs.appendFileSync(beatFile, 'beat\n')
  setInterval(() => fs.appendFileSync(beatFile, 'beat\n'), 40)
}
