param(
    [switch]$NoPause
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Host.UI.RawUI.WindowTitle = "AntiLink · 后台服务运行状态"

$TaskName = 'AntiLinkHost'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'server\logs'
$pidFile = Join-Path $logDir 'host.pid'
$logFile = Join-Path $logDir 'host.log'

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AntiLink · 后台开机自启服务状态" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Host "  计划任务   : 已注册 ($TaskName)" -ForegroundColor Green
    Write-Host "  任务状态   : $($task.State)"
    Write-Host "  运行用户   : $($task.Principal.UserId)"
    if ($info) {
        Write-Host "  上次启动   : $($info.LastRunTime)"
    }
} else {
    Write-Host "  计划任务   : 未注册（可双击「注册开机后台自启.bat」注册）" -ForegroundColor Yellow
}

if (Test-Path -LiteralPath $pidFile) {
    try {
        $p = Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $dAlive = [bool](Get-Process -Id $p.daemonPid -ErrorAction SilentlyContinue)
        $nAlive = [bool](Get-Process -Id $p.nodePid -ErrorAction SilentlyContinue)
        Write-Host "  守护进程   : PID $($p.daemonPid) ($(if ($dAlive) { '运行中' } else { '已退出' }))"
        Write-Host "  Node 进程  : PID $($p.nodePid) ($(if ($nAlive) { '运行中' } else { '已退出' }))"
    } catch {}
}

$listener = Get-NetTCPConnection -LocalPort 18789 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    Write-Host "  端口 18789 : 监听中 (PID $(($listener | Select-Object -First 1).OwningProcess))" -ForegroundColor Green
} else {
    Write-Host "  端口 18789 : 未监听" -ForegroundColor Red
}

try {
    $localHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:18789/api/health' -TimeoutSec 3
    Write-Host "  本机接口   : 正常 (宿主机: $($localHealth.hostName), 隧道: $($localHealth.tunnel.state))" -ForegroundColor Green
} catch {
    Write-Host "  本机接口   : 无法访问 ($($_.Exception.Message))" -ForegroundColor Red
}

# If VPS_RELAY_URL is configured in server/.env, probe its /relay/health endpoint
$envPath = Join-Path $root 'server\.env'
$vpsRelayUrl = ''
$agyProxy = ''
if (Test-Path -LiteralPath $envPath) {
    foreach ($line in (Get-Content -LiteralPath $envPath -Encoding UTF8)) {
        if ($line -match '^\s*VPS_RELAY_URL\s*=\s*(.+?)\s*$') { $vpsRelayUrl = $Matches[1].Trim() }
        if ($line -match '^\s*AGY_PROXY\s*=\s*(.+?)\s*$') { $agyProxy = $Matches[1].Trim() }
    }
}
if ($vpsRelayUrl) {
    $relayHealthUrl = ($vpsRelayUrl -replace '^wss://', 'https://' -replace '^ws://', 'http://' -replace '/tunnel/?$', '') + '/relay/health'
    $proxyArgs = @()
    if ($agyProxy) { $proxyArgs = @('-x', $agyProxy) }
    try {
        $relayRaw = & curl.exe -sS --max-time 6 @proxyArgs $relayHealthUrl 2>$null
        if ($relayRaw) {
            $relay = $relayRaw | ConvertFrom-Json
            $onlineText = if ($relay.hostOnline) { "在线 (节点: $($relay.nodeId))" } else { "宿主机离线" }
            Write-Host "  VPS 中继   : $onlineText" -ForegroundColor $(if ($relay.hostOnline) { 'Green' } else { 'Yellow' })
        } else {
            Write-Host "  VPS 中继   : 检测超时（请检查网络或 AGY_PROXY 配置）" -ForegroundColor Yellow
        }
    } catch {
        Write-Host "  VPS 中继   : 检测失败" -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "--- 最近运行日志 ($logFile) ---" -ForegroundColor Cyan
if (Test-Path -LiteralPath $logFile) {
    Get-Content -LiteralPath $logFile -Tail 20 -Encoding UTF8 | ForEach-Object { Write-Host "  $_" }
} else {
    Write-Host "  (暂无日志文件)"
}

if (-not $NoPause) {
    Write-Host ""
    Read-Host "按回车键退出窗口"
}
