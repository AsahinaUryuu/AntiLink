$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit 0
}
try {
    $name = "AntiLink LAN 18789"
    if (Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue) {
        Remove-NetFirewallRule -DisplayName $name
    }
    New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort 18789 -RemoteAddress LocalSubnet -Action Allow -Profile Any | Out-Null
    Write-Host "✅ 已放行局域网入站 TCP 18789 端口（仅允许同网段设备访问）。" -ForegroundColor Green
} catch {
    Write-Host "❌ 放行失败：$($_.Exception.Message)" -ForegroundColor Red
}
Read-Host "按回车键退出"
