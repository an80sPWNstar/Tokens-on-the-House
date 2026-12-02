@echo off
setlocal
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-llm-100-qwen38-q6.ps1" %*
if errorlevel 1 pause
