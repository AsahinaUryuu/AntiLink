param(
    [switch]$NoPause,
    [int]$WaitForAgyPid = 0,
    [string]$SelfUnregisterTaskName = '',
    [string]$PostSyncConversationId = '',
    [string]$PostSyncWorkspace = '',
    [string]$PostSyncTitle = '',
    [switch]$RefreshDesktopAfterSync
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Host.UI.RawUI.WindowTitle = "AntiLink · 重启后台服务"

$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'server\logs'
$pidFile = Join-Path $logDir 'host.pid'
$reloadLog = Join-Path $logDir 'reload.log'
$TaskName = 'AntiLinkHost'

function Write-ReloadLog($msg) {
    try {
        New-Item -ItemType Directory -Force -Path $logDir | Out-Null
        $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
        Add-Content -LiteralPath $reloadLog -Value "[$ts] $msg" -Encoding UTF8
    } catch {}
}

if ($WaitForAgyPid -gt 0) {
    Write-ReloadLog "Waiting for agy PID $WaitForAgyPid to finish..."
    $deadline = (Get-Date).AddSeconds(240)
    while ((Get-Process -Id $WaitForAgyPid -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 1
    }
    Write-ReloadLog "agy PID $WaitForAgyPid exited; waiting 5s for reply stream flush..."
    Start-Sleep -Seconds 5
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AntiLink · 平滑重启宿主机后台服务" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

$daemonAlive = $false
$oldNodePid = 0

if (Test-Path -LiteralPath $pidFile) {
    try {
        $p = Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($p.daemonPid -and (Get-Process -Id $p.daemonPid -ErrorAction SilentlyContinue)) {
            $daemonAlive = $true
        }
        if ($p.nodePid) { $oldNodePid = [int]$p.nodePid }
    } catch {}
}

if ($daemonAlive -and $oldNodePid -gt 0) {
    Write-Host "检测到守护进程运行中，正在停止旧版 Node 进程 (PID $oldNodePid)..." -ForegroundColor Yellow
    Write-ReloadLog "Stopping old Node PID $oldNodePid (daemon alive)..."
    Stop-Process -Id $oldNodePid -Force -ErrorAction SilentlyContinue
    Write-Host "等待守护进程自动拉起新版服务..." -ForegroundColor Cyan
} else {
    Write-Host "守护进程未在运行，正在通过计划任务启动..." -ForegroundColor Yellow
    Write-ReloadLog "Daemon not alive; starting scheduled task $TaskName..."
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
        Start-ScheduledTask -TaskName $TaskName
    } else {
        & (Join-Path $PSScriptRoot 'register-autostart.ps1') -NoPause
    }
}

$ok = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        $h = Invoke-RestMethod -Uri 'http://127.0.0.1:18789/api/health' -TimeoutSec 2
        $curNode = 0
        if (Test-Path -LiteralPath $pidFile) {
            try { $curNode = [int]((Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json).nodePid) } catch {}
        }
        if ($h.ok -and ($oldNodePid -eq 0 -or $curNode -ne $oldNodePid)) {
            $ok = $true
            Write-Host "✅ 重启成功！新 Node PID: $curNode · 隧道状态: $($h.tunnel.state)" -ForegroundColor Green
            Write-ReloadLog "Restart succeeded! New Node PID: $curNode, tunnel: $($h.tunnel.state)"
            break
        }
    } catch {}
}

if (-not $ok) {
    Write-Host "⚠️ 仍在重连中，可稍后运行「查看AntiLink服务状态.bat」确认。" -ForegroundColor Yellow
    Write-ReloadLog "Health check timed out waiting for new Node PID."
}

if ($PostSyncConversationId) {
    $syncPy = Join-Path $PSScriptRoot 'sync_desktop_conv.py'
    if (Test-Path -LiteralPath $syncPy) {
        Write-ReloadLog "Post-turn migrating/syncing $PostSyncConversationId into Desktop store..."
        $pyArgs = @('-X', 'utf8', $syncPy, 'sync', '--id', $PostSyncConversationId, '--migrate-from-cli')
        if ($PostSyncWorkspace) { $pyArgs += @('--workspace', $PostSyncWorkspace) }
        if ($PostSyncTitle) { $pyArgs += @('--title', $PostSyncTitle) }
        $syncOut = & python @pyArgs 2>&1
        Write-ReloadLog "Sync output: $syncOut"
    }
    if ($RefreshDesktopAfterSync) {
        $refreshPs = Join-Path $PSScriptRoot 'refresh-desktop.ps1'
        if (Test-Path -LiteralPath $refreshPs) {
            Write-ReloadLog "Refreshing idle PC Antigravity Desktop UI..."
            $refOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $refreshPs -Json -NoPause 2>&1
            Write-ReloadLog "Refresh output: $refOut"
        }
    }
}

if ($SelfUnregisterTaskName) {
    try {
        Unregister-ScheduledTask -TaskName $SelfUnregisterTaskName -Confirm:$false -ErrorAction SilentlyContinue
        Write-ReloadLog "Unregistered one-shot task $SelfUnregisterTaskName"
    } catch {}
}

if (-not $NoPause) {
    Write-Host ""
    Read-Host "按回车键关闭窗口"
}
