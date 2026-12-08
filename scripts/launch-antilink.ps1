$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Host.UI.RawUI.WindowTitle = "AntiLink · Antigravity 远程控制宿主机"

$root = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $root "server"
$agyDir = Join-Path $env:LOCALAPPDATA "agy\bin"
if ((Test-Path $agyDir) -and ($env:Path -notlike "*$agyDir*")) {
    $env:Path = "$agyDir;$env:Path"
}

$lanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' -and $_.InterfaceAlias -notlike '*vEthernet*' } |
    Select-Object -First 1 -ExpandProperty IPAddress)
if (-not $lanIp) { $lanIp = "<你的电脑局域网IP>" }

$vpsLine = "未配置（可在 server\.env 填写 VPS_RELAY_URL 后启用外网穿透）"
$envFile = Join-Path $serverDir ".env"
if (Test-Path $envFile) {
    $m = Select-String -Path $envFile -Pattern '^VPS_RELAY_URL=(.+)$' | Select-Object -First 1
    if ($m -and -not [string]::IsNullOrWhiteSpace($m.Matches[0].Groups[1].Value)) {
        $vpsLine = $m.Matches[0].Groups[1].Value.Trim() -replace '^wss://', 'https://' -replace '/tunnel$', ''
    }
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AntiLink · Antigravity 远程控制宿主机服务" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  本机浏览器访问  : http://127.0.0.1:18789" -ForegroundColor Yellow
Write-Host "  局域网手机访问  : http://${lanIp}:18789" -ForegroundColor Green
Write-Host "  VPS 外网入口    : $vpsLine" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

try {
    $listening = Get-NetTCPConnection -LocalPort 18789 -State Listen -ErrorAction SilentlyContinue
    if ($listening) {
        Write-Host "[提示] AntiLink 宿主机已在运行中，正在打开本机界面..." -ForegroundColor Green
        if (-not $env:ANTILINK_NO_BROWSER) { Start-Process "http://127.0.0.1:18789" }
        Read-Host "按回车键关闭"
        exit 0
    }

    Set-Location $serverDir
    if (-not (Test-Path (Join-Path $serverDir "node_modules"))) {
        Write-Host "[首次启动] 正在安装服务端依赖..." -ForegroundColor Cyan
        npm install --no-audit --no-fund
    }
    if (-not (Test-Path (Join-Path $serverDir "dist\index.js"))) {
        Write-Host "[首次启动] 正在编译宿主机服务..." -ForegroundColor Cyan
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "服务端编译失败 (exit $LASTEXITCODE)" }
    }

    $authFile = Join-Path $serverDir "data\auth-store.json"
    if (-not (Test-Path $authFile)) {
        Write-Host "[首次使用] 尚未创建管理员账号，2 秒后将自动打开本机初始化页面..." -ForegroundColor Yellow
        Write-Host "           仅允许本机 127.0.0.1 初始化首个管理员账号，公网已自动拦截。" -ForegroundColor Yellow
        if (-not $env:ANTILINK_NO_BROWSER) {
            Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile -Command `"Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:18789'`""
        }
    } else {
        Write-Host "[就绪] 管理员账号已配置，手机打开 AntiLink App 即可连接。" -ForegroundColor Green
    }

    Write-Host ""
    Write-Host "[运行中] 保持此窗口开启即可远程操控 Antigravity（按 Ctrl+C 停止）" -ForegroundColor Cyan
    Write-Host ""

    & node "dist\index.js"
} catch {
    Write-Host ""
    Write-Host "[启动失败] $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ""
Read-Host "按回车键退出窗口"
