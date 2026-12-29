@echo off
:: The product's command on Windows: this version's bin\cli.ts, with the Node setup found (NODE_BIN in config.env, two
:: folders up when installed: APP\current\bin\..\..), else the node on PATH. The last line ends the script in the same
:: line it runs node, so cmd.exe never reads this file again afterwards (an uninstall removes it); `call` reads errorlevel
:: after node ends, so its exit code is the command's.
setlocal
set "BRUCE_NODE=node"
if exist "%~dp0..\..\config.env" for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0..\..\config.env") do if "%%a"=="NODE_BIN" set "BRUCE_NODE=%%~b"
"%BRUCE_NODE%" "%~dp0cli.ts" %* & call exit /b %%errorlevel%%
