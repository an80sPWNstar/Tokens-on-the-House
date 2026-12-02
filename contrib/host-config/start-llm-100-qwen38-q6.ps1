# Qwen3.8-27B UD-Q6_K_XL on .100 -- 3090 + 5070 Ti ONLY.
#
# The 5060 Ti (llama.cpp CUDA2) is deliberately left alone so ComfyUI and games
# keep a whole 16 GB card. Device order below is llama.cpp's, which is the
# REVERSE of nvidia-smi's on this machine -- verified with --list-devices:
#
#   CUDA0 = RTX 3090    24 GB   (nvidia-smi index 2)
#   CUDA1 = RTX 5070 Ti 16 GB   (nvidia-smi index 0)
#   CUDA2 = RTX 5060 Ti 16 GB   (nvidia-smi index 1)  <-- untouched
#
# This is the config that scored best of any local model in the 2026-08-23 arena
# run: 39/39 + 24/24 hidden on the Flappy bench, and 5/5 phases with 84/84 +
# 24/25 hidden on the spreadsheet-engine bench -- the only local model that
# finished that one.
#
#   usage:  .\start-llm-100-qwen38-q6.ps1              # start, default context
#           .\start-llm-100-qwen38-q6.ps1 -Ctx 65536   # smaller context
#           .\start-llm-100-qwen38-q6.ps1 -Stop        # shut it down
#
# On-demand by design: nothing autostarts it, so the GPUs stay free until asked.

[CmdletBinding()]
param(
  [int]$Ctx = 131072,
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'

$Root     = 'C:\Users\<you>\llama-server'
$Exe      = Join-Path $Root 'mainline-b10603\llama-server.exe'
$Model    = 'D:\models\Qwen3.8-27B\Qwen3.8-27B-UD-Q6_K_XL.gguf'
$Template = Join-Path $Root 'qwen38-sharp-template.jinja'
$Mmproj   = 'D:\models\Qwen3.8-27B\mmproj-F16.gguf'
$LogFile  = Join-Path $Root 'qwen38-q6-100.log'
$Port     = 8080

function Test-Server {
  try {
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/v1/models" -TimeoutSec 3
    return $true
  } catch {
    # A 503 means the server is up but still loading the model -- that is not down.
    if ($_.Exception.Response) { return $true }
    return $false
  }
}

if ($Stop) {
  $procs = Get-Process llama-server -ErrorAction SilentlyContinue
  if (-not $procs) { Write-Host 'Not running.' -ForegroundColor Yellow; exit 0 }
  $procs | Stop-Process -Force
  # Stop-Process returns before the process is gone: a 24 GB model takes a few
  # seconds to unmap, and during that window the port is closed but the PID and
  # its VRAM are still live. Reporting success there is how "stopped" gets
  # followed by "port already in use" on the next start.
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process llama-server -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
  if (Get-Process llama-server -ErrorAction SilentlyContinue) {
    Write-Host 'Sent the kill, but llama-server is still alive after 30s.' -ForegroundColor Red
    Write-Host 'Check it by hand before starting again: Get-Process llama-server' -ForegroundColor Red
    Read-Host 'press enter'
    exit 1
  }
  Write-Host 'Stopped. GPUs released.' -ForegroundColor Green
  Start-Sleep -Seconds 2
  exit 0
}

foreach ($p in @($Exe, $Model, $Template, $Mmproj)) {
  if (-not (Test-Path $p)) { throw "missing: $p" }
}

if (Test-Server) {
  Write-Host "Already serving on port $Port -- nothing to do." -ForegroundColor Yellow
  Write-Host "  http://box.lan:$Port/v1/models"
  Start-Sleep -Seconds 3
  exit 0
}

$args = @(
  '-m', $Model
  '--alias', 'qwen38-q6'
  '--chat-template-file', $Template
  # Vision. The projector lands on the first device in --device, i.e. the 3090,
  # and costs about 1 GB there. --mmproj-offload keeps it on the GPU rather than
  # running the vision tower on CPU, which is the difference between a couple of
  # seconds per image and most of a minute.
  '--mmproj', $Mmproj
  '--mmproj-offload'
  '--ctx-size', $Ctx
  '--fit', 'on'
  '--fit-ctx', $Ctx
  '--device', 'CUDA0,CUDA1'      # 3090 + 5070 Ti; 5060 Ti stays free
  '--tensor-split', '24,16'      # proportional to those two cards
  '--flash-attn', 'on'
  '-ctk', 'q8_0'
  '-ctv', 'q8_0'                 # quantized V needs flash-attn, which these cards have
  '--parallel', '1'
  '--host', '0.0.0.0'            # so .70 and lanllm's host-a entry can reach it
  '--port', $Port
  '--no-warmup'
)

Write-Host ''
Write-Host 'Qwen3.8-27B  UD-Q6_K_XL' -ForegroundColor Cyan
Write-Host "  cards    : 3090 + 5070 Ti   (5060 Ti left free)"
Write-Host "  context  : $Ctx  (q8_0 KV, flash-attn on)"
Write-Host "  endpoint : http://box.lan:$Port"
Write-Host "  log      : $LogFile"
Write-Host ''
Write-Host 'Loading -- a 24 GB model takes a minute or two...' -ForegroundColor DarkGray

Start-Process -FilePath $Exe -ArgumentList $args `
  -RedirectStandardOutput $LogFile -RedirectStandardError "$LogFile.err" `
  -WindowStyle Hidden

$deadline = (Get-Date).AddMinutes(6)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 5
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/v1/models" -TimeoutSec 4
    if ($r.models) {
      Write-Host ''
      Write-Host "READY -- serving $($r.models[0].name)" -ForegroundColor Green
      nvidia-smi --query-gpu=index,name,memory.used --format=csv,noheader
      Write-Host ''
      Write-Host 'Stop it later with:  .\start-llm-100-qwen38-q6.ps1 -Stop' -ForegroundColor DarkGray
      Start-Sleep -Seconds 6
      exit 0
    }
  } catch {
    if (-not (Get-Process llama-server -ErrorAction SilentlyContinue)) {
      Write-Host ''
      Write-Host 'FAILED to start. Last lines of the log:' -ForegroundColor Red
      Get-Content "$LogFile.err" -Tail 12 -ErrorAction SilentlyContinue
      Read-Host 'press enter'
      exit 1
    }
    Write-Host '.' -NoNewline -ForegroundColor DarkGray
  }
}

Write-Host ''
Write-Host 'Timed out waiting for the model to load. Check the log.' -ForegroundColor Red
Read-Host 'press enter'
exit 1
