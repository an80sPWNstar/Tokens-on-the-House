@echo off
setlocal
title Stop RTX LLM
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-llm-100-qwen38-q6.ps1" -Stop
if errorlevel 1 pause
