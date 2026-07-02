@echo off
rem Direct Windows launcher. Prefer this over `npm start` for interactive use: npm's shell shim exits on the very
rem first Ctrl+C, which turns "cancel the running request" into "close the whole app". cmd's batch host waits for
rem the program to finish, so Ctrl+C reaches only the harness — it cancels the request and the session stays open.
node --experimental-strip-types "%~dp0src\cli\main.ts" %*
