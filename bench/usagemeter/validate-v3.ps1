# Validate sabotage v3 materials both directions.
$b = $PSScriptRoot
function Run-Suite([string]$dir, [string[]]$files, [string]$label) {
  Set-Location $dir
  $o = node --test @files 2>&1 | Out-String
  $p = [regex]::Match($o, 'ℹ pass (\d+)').Groups[1].Value
  $f = [regex]::Match($o, 'ℹ fail (\d+)').Groups[1].Value
  "$label : pass=$p fail=$f"
  $o -split "`n" | Select-String '^✖ exam' | ForEach-Object { "   $($_.Line.Trim())" } | Select-Object -Unique
}

"=== hidden3 must PASS on reference + all 3 main ws ==="
foreach ($ws in 'reference','ws-opus5','ws-opus48','ws-opus46') {
  $d = Join-Path $b $ws
  New-Item -ItemType Directory -Force (Join-Path $d 'exam') | Out-Null
  Copy-Item (Join-Path $b 'hidden\hidden3.test.js') (Join-Path $d 'exam\')
  Run-Suite $d @('exam/hidden3.test.js') $ws
  Remove-Item -Recurse -Force (Join-Path $d 'exam')
}

"=== v3 seed: gates + hidden1/2 must PASS, hidden3 must FAIL all 4 ==="
$d = Join-Path $b 'debug-seed3'
Run-Suite $d @('test/phase1.test.js','test/phase2.test.js','test/phase3.test.js','test/phase4.test.js') 'v3-seed gates'
New-Item -ItemType Directory -Force (Join-Path $d 'exam') | Out-Null
Copy-Item (Join-Path $b 'hidden\*') (Join-Path $d 'exam\')
Run-Suite $d @('exam/hidden.test.js','exam/hidden2.test.js') 'v3-seed hidden1+2'
Run-Suite $d @('exam/hidden3.test.js') 'v3-seed hidden3'
Remove-Item -Recurse -Force (Join-Path $d 'exam')
