$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $root "server")
try {
    & npx tsx src/cli-user.ts
} catch {
    Write-Host "❌ 操作失败：$($_.Exception.Message)" -ForegroundColor Red
}
Write-Host ""
Read-Host "按回车键退出"
