@echo off
rem F-35 测试夹具：cmd.exe（直接子进程）派生子进程，验证 Session 结束时 Job Object 收掉整棵树。
rem 第一个参数是心跳文件；随后运行假 MCP server（协议走继承的 stdin/stdout）。
start "" /B node "%~dp0fake-grandchild-beat.js" "%~1"
node "%~dp0fake-mcp-server.js" --mode=%2
