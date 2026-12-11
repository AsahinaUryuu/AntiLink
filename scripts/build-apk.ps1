# ==============================================================================
# Build AntiLink Android APK (Requires Node.js, JDK 21, and Android SDK 35)
# ==============================================================================
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
$mobileDir = Join-Path $root "mobile-app"
$androidDir = Join-Path $mobileDir "android"
$outDir = Join-Path $root "releases"

if (-not $env:JAVA_HOME) {
    $jdk = Get-ChildItem "C:\Program Files\Microsoft\jdk-21*","C:\Program Files\Eclipse Adoptium\jdk-21*","C:\Program Files\Java\jdk-21*" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($jdk) {
        $env:JAVA_HOME = $jdk.FullName
        $env:Path = "$($env:JAVA_HOME)\bin;$env:Path"
    }
}
if (-not $env:ANDROID_HOME) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
    if (Test-Path $defaultSdk) { $env:ANDROID_HOME = $defaultSdk }
}

Write-Host "[1/3] 编译前端资源..." -ForegroundColor Cyan
Set-Location $mobileDir
if (-not (Test-Path (Join-Path $mobileDir "node_modules"))) {
    npm install --no-audit --no-fund
}
npm run build

Write-Host "[2/3] 同步 Capacitor Android 工程..." -ForegroundColor Cyan
npx cap sync android

Write-Host "[3/3] 编译 Android APK..." -ForegroundColor Cyan
Set-Location $androidDir
& .\gradlew.bat assembleDebug --no-daemon

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$apkSrc = Join-Path $androidDir "app\build\outputs\apk\debug\app-debug.apk"
$apkDst = Join-Path $outDir "AntiLink-v1.5.0.apk"
Copy-Item -Path $apkSrc -Destination $apkDst -Force
Write-Host "✅ APK 编译完成：$apkDst" -ForegroundColor Green
