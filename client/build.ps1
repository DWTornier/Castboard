# Castboard 独立客户端构建脚本（CefSharp 109 + net48，Win7 兼容）
# 优先用 dotnet CLI（一条命令）；没有 dotnet 再回退 msbuild。
# 前置：dotnet SDK（或 VS2022）+ 联网还原 CefSharp.WinForms 109.1.110
# 注意：Server 监听 http://+:8787/ 需要先授权一次（管理员）：
#   netsh http add urlacl url=http://+:8787/ user=Everyone

param([switch] $SkipWebSync)

$ErrorActionPreference = 'Stop'
$Client = $PSScriptRoot
$Root = Split-Path -Parent $Client
$Web = Join-Path $Client 'web'
$Proj = Join-Path $Client 'Castboard.Client.csproj'

if (-not $SkipWebSync) {
  New-Item -ItemType Directory -Force -Path $Web | Out-Null
  Copy-Item (Join-Path $Root 'index.html') $Web -Force
  foreach ($dir in @('app', 'service')) { Copy-Item (Join-Path $Root $dir) $Web -Recurse -Force }
  Write-Host "[build] 已同步前端到 client\web"
}

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
if ($dotnet) {
  & $dotnet.Source restore $Proj
  if ($LASTEXITCODE -ne 0) { throw "dotnet restore 失败" }
  & $dotnet.Source build $Proj -c Release -p:Platform=x64
  if ($LASTEXITCODE -ne 0) { throw "dotnet build 失败" }
} else {
  $msbuild = Get-Command msbuild -ErrorAction SilentlyContinue
  if (-not $msbuild) { throw "找不到 dotnet 或 msbuild，请安装 .NET SDK 或 VS Build Tools" }
  & $msbuild.Source $Proj /p:Configuration=Release /p:Platform=x64 /restore /m
  if ($LASTEXITCODE -ne 0) { throw "msbuild 失败" }
}
Write-Host "[build] 完成：bin\Release\Castboard.exe"
