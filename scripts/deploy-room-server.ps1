#requires -Version 5.1
<#
.SYNOPSIS
  把 room-server 代码发布到线上（备份 → 上传 4 个文件 → 重启 pm2 → 健康检查）。

.DESCRIPTION
  只上传 index.js / admin.js / flags.js / package.json，**不动** config/、users.db、rooms.json 等运行时数据。
  上线前会先在线上建 ~/room-server-backup-<时间戳>/ 备份旧文件，方便回滚：
    cp ~/room-server-backup-<时间戳>/* ~/room-server/ && pm2 restart room-server

.EXAMPLE
  pwsh scripts/deploy-room-server.ps1
  pwsh scripts/deploy-room-server.ps1 -SkipRestart
#>
param(
  [string]$SshHost = '106.52.9.146',
  [string]$User = 'ubuntu',
  [int]$Port = 22,
  [string]$KeyPath = "$env:USERPROFILE\.ssh\dakemusic_webroom",
  [string]$RemoteRoot = '/home/ubuntu/room-server',
  [string]$Pm2Name = 'room-server',
  [string]$HealthUrl = 'https://dkyy.top/api/health',
  [switch]$SkipRestart
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$repo = Split-Path -Parent $PSScriptRoot
$srcDir = Join-Path $repo 'room-server'
$files = @('index.js', 'admin.js', 'flags.js', 'package.json')

foreach ($f in $files) {
  if (-not (Test-Path (Join-Path $srcDir $f))) { throw "找不到 room-server/$f" }
}
if (-not (Test-Path $KeyPath)) { throw "找不到 SSH 私钥：$KeyPath（用 -KeyPath 指定）" }

Write-Host '==> 本地语法检查' -ForegroundColor Cyan
& node --check (Join-Path $srcDir 'index.js')
if ($LASTEXITCODE -ne 0) { throw 'room-server/index.js 语法检查失败' }
foreach ($f in @('admin.js', 'flags.js')) {
  $target = Join-Path $srcDir $f
  if (Select-String -Path $target -Pattern '^\s*import\s' -Quiet) {
    & node --check $target
    if ($LASTEXITCODE -ne 0) { throw "room-server/$f 语法检查失败" }
  }
}

$target = "$User@$SshHost"
$sshOpts = @('-i', $KeyPath, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new')
$sshArgs = $sshOpts + @('-p', $Port)
$scpArgs = $sshOpts + @('-P', $Port)

Write-Host '==> 线上备份' -ForegroundColor Cyan
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "/home/$User/room-server-backup-$stamp"
$backupCmd = "mkdir -p $backup && cp $RemoteRoot/index.js $RemoteRoot/admin.js $RemoteRoot/flags.js $RemoteRoot/package.json $backup/ && echo BACKUP_OK"
$backupOut = (& ssh @sshArgs $target $backupCmd) -join "`n"
if ($LASTEXITCODE -ne 0 -or $backupOut -notmatch 'BACKUP_OK') { throw "远端备份失败：$backupOut" }
Write-Host "    $backup" -ForegroundColor Green

Write-Host '==> 上传代码文件' -ForegroundColor Cyan
foreach ($f in $files) {
  & scp @scpArgs (Join-Path $srcDir $f) "${target}:$RemoteRoot/$f"
  if ($LASTEXITCODE -ne 0) { throw "上传失败：$f" }
  Write-Host "    $f"
}

if ($SkipRestart) {
  Write-Host '已跳过重启（-SkipRestart）' -ForegroundColor Yellow
  return
}

Write-Host '==> 重启 pm2' -ForegroundColor Cyan
$restartOut = (& ssh @sshArgs $target "pm2 restart $Pm2Name --update-env >/dev/null 2>&1; sleep 2; pm2 list | grep '$Pm2Name' || true") -join "`n"
Write-Host $restartOut
if ($restartOut -notmatch 'online') { throw "pm2 重启后状态异常：$restartOut" }

Write-Host '==> 健康检查' -ForegroundColor Cyan
$health = (& ssh @sshArgs $target "curl -sS -m 10 $HealthUrl") -join "`n"
Write-Host "    $health"
if ($health -notmatch '"ok":\s*true') { throw "健康检查未通过：$health" }

Write-Host '发布完成' -ForegroundColor Green
