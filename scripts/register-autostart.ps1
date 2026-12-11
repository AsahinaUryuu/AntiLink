param(
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Host.UI.RawUI.WindowTitle = "AntiLink · 注册开机后台自启服务"

$TaskName = 'AntiLinkHost'
$root = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $root 'server'
$logDir = Join-Path $serverDir 'logs'
$pidFile = Join-Path $logDir 'host.pid'
$stopFlag = Join-Path $logDir 'stop.flag'
$launcherPy = Join-Path $PSScriptRoot 'daemon_launcher.py'
$entryJs = Join-Path $serverDir 'dist\index.js'

function Stop-ExistingHost {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    Set-Content -LiteralPath $stopFlag -Value 'stop' -Encoding Ascii -ErrorAction SilentlyContinue

    $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($existingTask -and $existingTask.State -eq 'Running') {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 600
    }

    if (Test-Path -LiteralPath $pidFile) {
        try {
            $pidData = Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($p in @($pidData.nodePid, $pidData.daemonPid)) {
                if ($p -and (Get-Process -Id $p -ErrorAction SilentlyContinue)) {
                    Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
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
                if ($proc -and $proc.CommandLine -and (($proc.CommandLine -like '*AntiLink*') -or ($proc.CommandLine -like "*$entryJs*"))) {
                    Stop-Process -Id $opid -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }

    Start-Sleep -Milliseconds 500
    Remove-Item -LiteralPath $stopFlag -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AntiLink · 注册 Windows 后台开机自启服务 ($TaskName)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

try {
    if (-not (Test-Path -LiteralPath $launcherPy)) {
        throw "未找到守护脚本: $launcherPy"
    }

    $pythonw = $null
    $cmd = Get-Command pythonw.exe -ErrorAction SilentlyContinue
    if ($cmd) { $pythonw = $cmd.Source }
    if (-not $pythonw) {
        $pyCmd = Get-Command python.exe -ErrorAction SilentlyContinue
        if ($pyCmd) {
            $sibling = Join-Path (Split-Path -Parent $pyCmd.Source) 'pythonw.exe'
            if (Test-Path -LiteralPath $sibling) { $pythonw = $sibling }
        }
    }
    if (-not $pythonw -or -not (Test-Path -LiteralPath $pythonw)) {
        throw "未找到 pythonw.exe，请先安装 Python 3 并加入 PATH。"
    }

    if (-not (Test-Path -LiteralPath $entryJs)) {
        Write-Host "[步骤 1/3] 正在编译宿主机服务..." -ForegroundColor Cyan
        Push-Location $serverDir
        try {
            npm run build
            if ($LASTEXITCODE -ne 0) { throw "服务端编译失败 (exit $LASTEXITCODE)" }
        } finally {
            Pop-Location
        }
    }

    $currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

    $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($existing -and $existing.Principal.UserId) {
        try {
            $existingSid = (New-Object Security.Principal.NTAccount($existing.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
            if ($existingSid -ne $currentSid) {
                throw "计划任务 $TaskName 已归属其他系统用户 ($($existing.Principal.UserId))，已中止操作。"
            }
        } catch {
            if ($_.Exception.Message -like '*已归属其他系统用户*') { throw }
        }
    }

    Write-Host "[步骤 1/3] 清理旧实例并准备日志目录..." -ForegroundColor Cyan
    Stop-ExistingHost

    Write-Host "[步骤 2/3] 注册 Windows 计划任务 ($TaskName)..." -ForegroundColor Cyan
    $action = New-ScheduledTaskAction -Execute $pythonw -Argument ('"' + $launcherPy + '"') -WorkingDirectory $root
    $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentSid
    $trigger.Delay = 'PT10S'
    $settings = New-ScheduledTaskSettingsSet `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -StartWhenAvailable

    $desc = 'AntiLink 宿主机无窗口后台守护服务：登录 Windows 桌面 10 秒后静默自启，保持本地 18789 与可选 VPS 反向隧道在线。'
    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $action `
        -Principal $principal `
        -Trigger $trigger `
        -Settings $settings `
        -Description $desc `
        -Force | Out-Null

    Write-Host "[步骤 3/3] 立即在后台启动服务并检查连通性..." -ForegroundColor Cyan
    Start-ScheduledTask -TaskName $TaskName

    $health = $null
    for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Milliseconds 500
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:18789/api/health' -TimeoutSec 2
            if ($health.ok -and ($health.tunnel.state -eq 'connected' -or $health.tunnel.state -eq 'disabled' -or $i -ge 12)) {
                break
            }
        } catch {}
    }

    $taskState = (Get-ScheduledTask -TaskName $TaskName).State
    Write-Host ""
    Write-Host "------------------------------------------------------------" -ForegroundColor Green
    Write-Host "  注册完成！AntiLink 已设为开机登录后静默后台运行" -ForegroundColor Green
    Write-Host "------------------------------------------------------------" -ForegroundColor Green
    Write-Host "  任务名称   : $TaskName"
    Write-Host "  运行账号   : $currentUser (保留当前用户 Antigravity 登录态)"
    Write-Host "  触发时机   : 登录 Windows 桌面后 10 秒自动无窗口启动"
    Write-Host "  任务状态   : $taskState"
    if ($health -and $health.ok) {
        Write-Host "  本机服务   : 正常 (http://127.0.0.1:18789)" -ForegroundColor Green
        Write-Host "  VPS 隧道   : $($health.tunnel.state) (节点: $($health.tunnel.nodeId))" -ForegroundColor $(if ($health.tunnel.state -eq 'connected') { 'Green' } else { 'Yellow' })
    } else {
        Write-Host "  本机服务   : 正在初始化，请稍后运行「查看AntiLink服务状态.bat」确认" -ForegroundColor Yellow
    }
    $lanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown'
    } | Select-Object -First 1 -ExpandProperty IPAddress)
    if ($lanIp) {
        Write-Host "  局域网地址 : http://${lanIp}:18789"
    }
    Write-Host "  运行日志   : $(Join-Path $logDir 'host.log')"
    Write-Host "------------------------------------------------------------" -ForegroundColor Green
} catch {
    Write-Host ""
    Write-Host "[失败] $($_.Exception.Message)" -ForegroundColor Red
    if (-not $NoPause) {
        Write-Host ""
        Read-Host "按回车键退出窗口"
    }
    exit 1
}

if (-not $NoPause) {
    Write-Host ""
    Read-Host "按回车键关闭窗口（服务将继续在后台静默运行）"
}
