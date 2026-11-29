把「自带 Chromium」打包进 castboard.exe 的方法：

1. 下载兼容 Windows 7 的 Chromium 便携版，例如 Supermium 的 Win7 版
   （Chrome 109 官方版也可以，但已停止安全更新，不推荐）。
2. 解压到 launcher/vendor/chromium/，保证里面能找到 chrome.exe 或
   supermium.exe（可在子目录里，启动器会递归找）。
3. 运行 build.ps1，脚本会把它压缩成 assets/chromium.zip 并嵌入 exe。

assets/chromium.zip 是生成物，不进 git。
不放 vendor/chromium 也能构建，此时 exe 会回退到系统安装的 Chrome / Edge。
Win7 上系统浏览器需为 Chrome 109 或 Supermium；Win10/11 可用 Edge/Chrome。

本机已按上述流程内嵌 Supermium 150.0.7871.289（v150-r3 64 位便携版），
构建出的 dist/castboard.exe 约 190 MB。但 chromium.zip / vendor/chromium /
dist/ 都在 .gitignore 里：clone 仓库后需要自己放一次便携版再运行 build.ps1，
才能复现自带内核的 exe。已验证该 zip 能解压出 Supermium/chrome.exe。
