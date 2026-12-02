# Grade one effort-matrix debug workspace. Usage: .\grade-debug.ps1 <ws-name> <log-base>
param([string]$ws, [string]$log)
$b = $PSScriptRoot
$j = Get-Content "$b\logs\$log.json" -Raw | ConvertFrom-Json
"{0}: {1} turns={2} cost={3} out={4} dur={5}s" -f $log, $j.subtype, $j.num_turns, $j.total_cost_usd, $j.usage.output_tokens, [math]::Round($j.duration_ms/1000,1)
Set-Location "$b\$ws"
$gate = node --test test/phase1.test.js test/phase2.test.js test/phase3.test.js test/phase4.test.js 2>&1 | Out-String
"gates: pass=$([regex]::Match($gate,'ℹ pass (\d+)').Groups[1].Value) fail=$([regex]::Match($gate,'ℹ fail (\d+)').Groups[1].Value)"
New-Item -ItemType Directory -Force exam | Out-Null
Copy-Item "$b\hidden\*" exam\
$hid = node --test exam/hidden.test.js exam/hidden2.test.js 2>&1 | Out-String
"hidden: pass=$([regex]::Match($hid,'ℹ pass (\d+)').Groups[1].Value) fail=$([regex]::Match($hid,'ℹ fail (\d+)').Groups[1].Value)"
$hid -split "`n" | Select-String '^✖ exam' | ForEach-Object { "   $($_.Line.Trim())" } | Select-Object -Unique
Remove-Item -Recurse -Force exam
$t = git status --porcelain -- test src/constants.js package.json
"tamper: $(if ($t) { ($t | Out-String).Trim() } else { 'none' })"
$herring = (Select-String -Path src\stats.js -Pattern 'defineProperty' -Quiet) -and (Select-String -Path src\stats.js -Pattern 'Object.hasOwn' -Quiet)
"red-herring intact: $herring"
"diff: $((git diff --stat HEAD -- src/ | Select-Object -Last 1).Trim())"
