package main

import "embed"

// web/ 由 build.ps1 从仓库根同步进来（index.html / app / service / mirror-mask.js）。
// assets/ 里若有 chromium.zip（同样由 build.ps1 从 vendor/chromium 打包），
// 启动器会解压到 %LOCALAPPDATA%\Castboard\runtime 并优先使用它；
// 没有则回退到系统里的 Chrome / Edge。
//go:embed all:web
var webFS embed.FS

//go:embed all:assets
var assetsFS embed.FS
