# ==============================================================================
# AntiLink 管理员账号与可选 VPS 隧道配置向导
# ==============================================================================
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $root "server"
$envPath = Join-Path $serverDir ".env"

Write-Host ""
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   AntiLink 安全账号与 VPS 隧道配置向导   " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""

Set-Location $serverDir
if (-not (Test-Path (Join-Path $serverDir "node_modules"))) {
    Write-Host "[准备] 正在安装服务端依赖..." -ForegroundColor Cyan
    npm install --no-audit --no-fund
}

$username = Read-Host "请输入登录用户名（3~32位英文/数字，例如 admin）"
$displayName = Read-Host "请输入 App 界面显示昵称（直接回车默认与用户名一致）"
if ([string]::IsNullOrWhiteSpace($displayName)) { $displayName = $username }

$secPwd = Read-Host "请设置登录强密码（至少8位，输入时隐藏）" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPwd)
$plainPwd = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

if ($plainPwd.Length -lt 8) {
    Write-Host "❌ 密码长度必须至少 8 位！" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

npm run setup -- create $username $plainPwd $displayName
if ($LASTEXITCODE -ne 0) {
    $ans = Read-Host "账号可能已存在，是否直接重置该账号密码？(y/N)"
    if ($ans -eq 'y' -or $ans -eq 'Y') {
        npm run setup -- reset-password $username $plainPwd
    }
}

Write-Host ""
$configureVps = Read-Host "是否现在配置你自己的 VPS 外网反向隧道？(y/N，仅局域网使用直接回车跳过)"
$vpsUrl = ""
$tunnelSecret = ""

if ($configureVps -eq 'y' -or $configureVps -eq 'Y') {
    $endpoint = Read-Host "请输入你的 VPS 域名或 IP:端口（例如 anti.example.com 或 1.2.3.4:8443，无需 https://）"
    $endpoint = $endpoint.Trim() -replace '^https?://', '' -replace '^wss?://', '' -replace '/.*$', ''
    if ($endpoint) {
        $vpsUrl = "wss://$endpoint/tunnel"
        $customSecret = Read-Host "请输入与 VPS 一致的 TUNNEL_SECRET（直接回车自动生成 64 位随机密钥）"
        if ([string]::IsNullOrWhiteSpace($customSecret)) {
            $tunnelSecret = (npm run setup -- gen-secret | Select-Object -Last 1).Trim()
            Write-Host ""
            Write-Host "已生成 64 位隧道密钥，请同步填入你 VPS 上 vps-relay/.env 的 TUNNEL_SECRET：" -ForegroundColor Green
            Write-Host $tunnelSecret -ForegroundColor Yellow
        } else {
            $tunnelSecret = $customSecret.Trim()
        }
    }
}

$proxyInput = Read-Host "可选：如需为 agy CLI / VPS 隧道指定本地代理，请输入（如 http://127.0.0.1:7890，无需则直接回车）"
$hostName = Read-Host "电脑节点显示名称（直接回车默认 我的电脑）"
if ([string]::IsNullOrWhiteSpace($hostName)) { $hostName = "我的电脑" }

$envContent = @"
HOST=0.0.0.0
PORT=18789
HOST_NAME=$hostName
JWT_SECRET=
AGY_PROXY=$($proxyInput.Trim())
AGY_BIN=
DEFAULT_WORKSPACE=
ALLOWED_ROOTS=
VPS_RELAY_URL=$vpsUrl
VPS_TUNNEL_SECRET=$tunnelSecret
VPS_NODE_ID=main-pc
ALLOW_LOCAL_BOOTSTRAP=false
"@

Set-Content -Path $envPath -Value $envContent -Encoding UTF8
Write-Host ""
Write-Host "✅ 配置已保存至 $envPath" -ForegroundColor Green
Write-Host "下一步：双击项目根目录的「一键启动AntiLink.bat」即可启动！" -ForegroundColor Cyan
Read-Host "按回车键退出"
