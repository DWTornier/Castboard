# Castboard 启动器构建脚本（PowerShell 5.1，Win7 上也能跑）
# 用法：
#   .\build.ps1                      # 用工作区里的 Go 1.20 编译 amd64
#   .\build.ps1 -Arch 386            # 32 位 Win7
#   .\build.ps1 -GoExe C:\go1.20\bin\go.exe
#
# 「自带 Chromium」：把兼容 Win7 的 Supermium / Chrome 109 便携版解压到
#   launcher\vendor\chromium\
# 脚本会自动压成 assets\chromium.zip 并嵌进 exe。
# 不放也能构建，此时 exe 回退到系统里的 Chrome / Edge。
# 注意：Go 1.20 是最后一个支持 Windows 7 的版本，用更高版本编译会失去 Win7 兼容性。

param(
  [ValidateSet('amd64','386')] [string] $Arch = 'amd64',
  [string] $GoExe = '',
  [switch] $SkipWebSync
)

$ErrorActionPreference = 'Stop'
$Launcher = $PSScriptRoot
$Root = Split-Path -Parent $Launcher
$Workspace = Split-Path -Parent $Root
$Web = Join-Path $Launcher 'web'
$Assets = Join-Path $Launcher 'assets'
$Vendor = Join-Path $Launcher 'vendor\chromium'
$Zip = Join-Path $Assets 'chromium.zip'
$Dist = Join-Path $Launcher 'dist'

# ---- 1. 定位 Go 1.20 ----
if (-not $GoExe) {
  $candidates = @(
    (Join-Path $Workspace '.toolchain\go\bin\go.exe'),
    'C:\Go\bin\go.exe',
    (Join-Path $env:USERPROFILE 'go\bin\go.exe')
  )
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { $GoExe = $c; break } }
  if (-not $GoExe) {
    $cmd = Get-Command go.exe -ErrorAction SilentlyContinue
    if ($cmd) { $GoExe = $cmd.Source }
  }
}
if (-not $GoExe -or -not (Test-Path -LiteralPath $GoExe)) {
  throw "找不到 Go 工具链。请下载 go1.20.14.windows-amd64.zip 解压到 $Workspace\.toolchain\go\，或用 -GoExe 指定。"
}
$ver = & $GoExe version
Write-Host "[build] $ver"
if ($ver -notmatch 'go1\.20') {
  Write-Warning "当前不是 Go 1.20：编译出的 exe 可能无法在 Windows 7 上运行。"
}

# ---- 2. 同步网页资源（只用覆盖，不做递归删除）----
if (-not $SkipWebSync) {
  New-Item -ItemType Directory -Force -Path $Web | Out-Null
  foreach ($item in @('index.html','mirror-mask.js')) {
    $src = Join-Path $Root $item
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $Web -Force }
  }
  foreach ($dir in @('app','service')) {
    $src = Join-Path $Root $dir
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination $Web -Recurse -Force
    }
  }
  Write-Host "[build] 已同步 web/（index.html / app / service / mirror-mask.js）"
}

# ---- 3. 可选：打包自带 Chromium ----
if (Test-Path -LiteralPath $Vendor) {
  New-Item -ItemType Directory -Force -Path $Assets | Out-Null
  if (Test-Path -LiteralPath $Zip) { Remove-Item -LiteralPath $Zip -Force }
  Write-Host "[build] 正在压缩自带 Chromium（首次可能要一两分钟）..."
  # bsdtar 比 Compress-Archive 快很多；没有它时回退到内置 cmdlet
  $bsdtar = Get-Command bsdtar.exe -ErrorAction SilentlyContinue
  if ($bsdtar) {
    & $bsdtar.Source --format=zip -cf $Zip -C $Vendor .
    if ($LASTEXITCODE -ne 0) { throw "bsdtar 打包失败，退出码 $LASTEXITCODE" }
  } else {
    Compress-Archive -Path (Join-Path $Vendor '*') -DestinationPath $Zip -CompressionLevel Optimal -Force
  }
  $size = [math]::Round((Get-Item -LiteralPath $Zip).Length / 1MB, 1)
  Write-Host "[build] assets/chromium.zip = $size MB，最终 exe 会比这个略大"
} else {
  if (Test-Path -LiteralPath $Zip) { Remove-Item -LiteralPath $Zip -Force }
  Write-Host "[build] 未发现 vendor/chromium，exe 将回退到系统 Chrome / Edge"
}

# ---- 4. 编译 ----
New-Item -ItemType Directory -Force -Path $Dist | Out-Null
$env:GOOS = 'windows'
$env:GOARCH = $Arch
$env:CGO_ENABLED = '0'
Push-Location $Launcher
try {
  # -H windowsgui：无控制台窗口，双击不再弹黑窗
  & $GoExe build -trimpath -ldflags '-s -w -H windowsgui' -o (Join-Path $Dist 'castboard.exe') .
  if ($LASTEXITCODE -ne 0) { throw "go build 失败，退出码 $LASTEXITCODE" }
} finally { Pop-Location }

$out = Join-Path $Dist 'castboard.exe'
$mb = [math]::Round((Get-Item -LiteralPath $out).Length / 1MB, 1)
Write-Host "[build] 完成：$out ($mb MB, windows/$Arch)"
Write-Host "[build] 运行： .\dist\castboard.exe --group home:Tornier --hide-console"
