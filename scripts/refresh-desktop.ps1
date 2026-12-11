param(
    [switch]$Force,
    [switch]$LaunchIfClosed,
    [int]$MinIdleSeconds = 0,
    [switch]$Json,
    [switch]$NoPause
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$root = Split-Path -Parent $PSScriptRoot
$syncPy = Join-Path $PSScriptRoot 'sync_desktop_conv.py'
$agExe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
$deskSummaryDb = Join-Path $env:USERPROFILE '.gemini\antigravity\conversation_summaries.db'

function Return-Result([bool]$ok, [bool]$refreshed, [string]$message) {
    if ($Json) {
        @{ ok = $ok; refreshed = $refreshed; message = $message } | ConvertTo-Json -Compress
    } else {
        Write-Host $message
        if (-not $NoPause) {
            Write-Host ""
            Read-Host "按回车键关闭窗口"
        }
    }
    exit $(if ($ok) { 0 } else { 1 })
}

# 1. Optional user-activity check (used by auto-sync so we never disturb an active PC user)
if ($MinIdleSeconds -gt 0 -and -not $Force) {
    try {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class IdleCheck {
    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    public static uint GetIdleSeconds() {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) return 0;
        uint tick = unchecked((uint)Environment.TickCount);
        uint diff = unchecked(tick - lii.dwTime);
        return diff / 1000;
    }
}
"@ -ErrorAction SilentlyContinue
        $idle = [IdleCheck]::GetIdleSeconds()
        if ($idle -lt $MinIdleSeconds) {
            Return-Result $true $false "检测到电脑端正在使用（空闲 ${idle}s < ${MinIdleSeconds}s），已写入磁盘，暂不打断桌面端窗口"
        }
    } catch {}
}

# 2. Check if PC Desktop currently has an actively running conversation
if (-not $Force -and (Test-Path -LiteralPath $syncPy)) {
    try {
        $chkRaw = & python -X utf8 $syncPy check-running
        $chk = $chkRaw | ConvertFrom-Json
        if ($chk -and [int]$chk.running -gt 0) {
            Return-Result $true $false "PC 桌面端当前有正在运行的对话任务，已跳过自动重启刷新（数据已写入磁盘）"
        }
    } catch {}
}

$agProcs = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
$wasRunning = ($agProcs -and $agProcs.Count -gt 0)

if (-not $wasRunning -and -not $LaunchIfClosed) {
    if (Test-Path -LiteralPath $syncPy) {
        & python -X utf8 $syncPy resync-all | Out-Null
    }
    Return-Result $true $false "PC 桌面端当前未运行，已同步所有对话索引，下次打开桌面端即可看到全部新消息"
}

# 3. Stop Antigravity.exe and its bundled language_server.exe (NEVER touching agy.exe!)
if ($wasRunning) {
    $agPids = @($agProcs | Select-Object -ExpandProperty Id)
    $lsProcs = Get-CimInstance Win32_Process -Filter "Name = 'language_server.exe'" -ErrorAction SilentlyContinue | Where-Object {
        ($agPids -contains $_.ParentProcessId) -or ($_.ExecutablePath -like '*\Programs\antigravity\*')
    }
    Stop-Process -Name 'Antigravity' -Force -ErrorAction SilentlyContinue
    foreach ($ls in $lsProcs) {
        Stop-Process -Id $ls.ProcessId -Force -ErrorAction SilentlyContinue
    }
    for ($i = 0; $i -lt 16; $i++) {
        Start-Sleep -Milliseconds 300
        if (-not (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) { break }
    }
    Start-Sleep -Milliseconds 400
}

# 4. Reconcile conversation_summaries.db -> agyhub_summaries_proto.pb cleanly while Desktop LS is stopped
if (Test-Path -LiteralPath $syncPy) {
    & python -X utf8 $syncPy resync-all | Out-Null
}

# 5. Relaunch Antigravity.exe cleanly outside any caller Job Object via one-shot user Scheduled Task
if (Test-Path -LiteralPath $agExe) {
    $tName = 'AntiLinkRefreshDesktopOnce'
    $currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $act = New-ScheduledTaskAction -Execute $agExe
    $prin = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName $tName -Action $act -Principal $prin -Settings $set -Force | Out-Null
    Start-ScheduledTask -TaskName $tName
    Start-Sleep -Seconds 3
    Unregister-ScheduledTask -TaskName $tName -Confirm:$false -ErrorAction SilentlyContinue
    Return-Result $true $true "已同步对话并刷新 PC 桌面端 Antigravity，手机端消息与新对话已立即可见"
} else {
    Return-Result $false $false "未找到 Antigravity.exe ($agExe)"
}
