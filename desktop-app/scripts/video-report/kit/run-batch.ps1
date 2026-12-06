<#
run-batch.ps1 — 影片報告批次（遠端執行套件用）。
兩階段：先跑 -Only（預設 2-*），再跑其餘（-RestSkip，預設略過 0-*、1-*、2-*）。
每一階段都會寫進同一份記錄檔（輸出資料夾底下的 run-batch.log）。
續跑：CLI 會略過輸出都已存在的影片，所以中途停掉之後重新執行即可接著跑。

範例（在套件資料夾裡執行）：
  powershell -ExecutionPolicy Bypass -File .\run-batch.ps1 -VideoDir "D:\影片" -Out "D:\輸出" -Model large-v3 -Device cuda
  powershell -ExecutionPolicy Bypass -File .\run-batch.ps1 -VideoDir "D:\影片" -DryRun
#>
param(
  [Parameter(Mandatory = $true)] [string]$VideoDir,
  [string]$Out = '',
  [string]$Model = 'base',
  [ValidateSet('auto', 'cpu', 'cuda')] [string]$Device = 'auto',
  [string]$Python = 'python',
  [string]$Only = '2-*',
  [string]$RestSkip = '0-*,1-*,2-*',
  [switch]$DryRun
)

$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot

if (-not $Out) { $Out = Join-Path $VideoDir '逐字稿投影片報告' }
if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $Out | Out-Null }
$log = Join-Path $Out 'run-batch.log'

function Write-Log([string]$msg) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  if (-not $DryRun) { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 }
}

function Invoke-Phase([string]$name, [string[]]$extra) {
  $cmdArgs = @('scripts/video-report.js', $VideoDir, '--out', $Out, '--model', $Model, '--device', $Device, '--python', $Python) + $extra
  Write-Log ('開始 ' + $name + '：node ' + ($cmdArgs -join ' '))
  if ($DryRun) { return 0 }
  & node @cmdArgs 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath $log -Append | Out-Host
  $code = $LASTEXITCODE
  Write-Log ('結束 ' + $name + '：結束碼 ' + $code)
  return $code
}

$r1 = Invoke-Phase 'only' @('--only', $Only)
$r2 = Invoke-Phase 'rest' @('--skip', $RestSkip)
$worst = [Math]::Max([int]$r1, [int]$r2)
Write-Log ('全部結束：第一階段 ' + $r1 + '、第二階段 ' + $r2 + '（0 為全部成功）')
exit $worst
