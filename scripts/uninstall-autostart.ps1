param(
    [switch]$NoPause
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Host.UI.RawUI.WindowTitle = "AntiLink · 停止并取消开机自启"

$TaskName = 'AntiLinkHost'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'server\logs'
$pidFile = Join-Path $logDir 'host.pid'
$stopFlag = Join-Path $logDir 'stop.flag'

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AntiLink · 停止后台服务并取消开机自启" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

New-Item -ItemType Directory -Path $logDir -Force | Out-Null
Set-Content -LiteralPath $stopFlag -Value 'stop' -Encoding Ascii -ErrorAction SilentlyContinue

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    if ($task.State -eq 'Running') {
        Write-Host "[1/3] 正在停止计划任务 $TaskName..." -ForegroundColor Cyan
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 600
    }
    Write-Host "[2/3] 正在注销开机自启计划任务 $TaskName..." -ForegroundColor Cyan
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
} else {
    Write-Host "[提示] 未发现已注册的 $TaskName 计划任务。" -ForegroundColor Yellow
}

Write-Host "[3/3] 正在清理后台守护与 Node 进程..." -ForegroundColor Cyan
if (Test-Path -LiteralPath $pidFile) {
    try {
        $p = Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($procId in @($p.nodePid, $p.daemonPid)) {
            if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
                Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

$listeners = Get-NetTCPConnection -LocalPort 18789 -State Listen -ErrorAction SilentlyContinue
if ($listeners) {
    $owningPids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($opid in $owningPids) {
        try {
            $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $opid" -ErrorAction SilentlyContinue
            if ($proc -and $proc.CommandLine -and (($proc.CommandLine -like '*AntiLink*') -or ($proc.CommandLine -like '*server\dist\index.js*'))) {
                Stop-Process -Id $opid -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
}

Start-Sleep -Milliseconds 400
Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $stopFlag -Force -ErrorAction SilentlyContinue

$stillListening = Get-NetTCPConnection -LocalPort 18789 -State Listen -ErrorAction SilentlyContinue
Write-Host ""
if (-not $stillListening) {
    Write-Host "[完成] AntiLink 后台服务已停止，且开机自启已取消。" -ForegroundColor Green
} else {
    Write-Host "[注意] 计划任务已取消，但端口 18789 仍有其他进程占用。" -ForegroundColor Yellow
}

if (-not $NoPause) {
    Write-Host ""
    Read-Host "按回车键退出窗口"
}
