package main

/* 自带 Chromium：首次运行把内嵌的 assets/chromium.zip 解压到
   %LOCALAPPDATA%\Castboard\runtime，然后用 --app 启动。
   不放内嵌包时回退到系统里的 Chrome / Edge（Win7 上需 Chrome 109 / Supermium）。
   刻意不用 --kiosk：保留 ESC 退出全屏与页面里的 Fullscreen API。 */

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func hideConsole() {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	user32 := syscall.NewLazyDLL("user32.dll")
	getConsoleWindow := kernel32.NewProc("GetConsoleWindow")
	showWindow := user32.NewProc("ShowWindow")
	hwnd, _, _ := getConsoleWindow.Call()
	if hwnd != 0 {
		_, _, _ = showWindow.Call(hwnd, 0) // SW_HIDE
	}
}

func runtimeDir() string {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = os.Getenv("APPDATA")
	}
	if base == "" {
		exe, _ := os.Executable()
		base = filepath.Dir(exe)
	}
	return filepath.Join(base, "Castboard", "runtime")
}

func safeJoin(base, name string) (string, bool) {
	clean := filepath.Clean(filepath.FromSlash(name))
	if clean == "." || strings.HasPrefix(clean, "..") || filepath.IsAbs(clean) {
		return "", false
	}
	full := filepath.Join(base, clean)
	rel, err := filepath.Rel(base, full)
	if err != nil || strings.HasPrefix(rel, "..") {
		return "", false
	}
	return full, true
}

func unzipEmbedded(data []byte, dest string) error {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	for _, f := range zr.File {
		target, ok := safeJoin(dest, f.Name)
		if !ok {
			continue
		}
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(target, 0755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, f.Mode())
		if err != nil {
			_ = rc.Close()
			return err
		}
		_, cpErr := io.Copy(out, rc)
		_ = out.Close()
		_ = rc.Close()
		if cpErr != nil {
			return cpErr
		}
	}
	return nil
}

func findBrowserExe(root string) string {
	names := map[string]int{
		"chrome.exe": 0, "supermium.exe": 1, "chromium.exe": 2, "msedge.exe": 3,
	}
	best, bestRank := "", 99
	_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil || info == nil || info.IsDir() {
			return nil
		}
		rank, ok := names[strings.ToLower(info.Name())]
		if ok && rank < bestRank {
			best, bestRank = path, rank
		}
		return nil
	})
	return best
}

func systemBrowserExe() string {
	candidates := []string{}
	for _, env := range []string{"LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "ProgramW6432"} {
		if v := os.Getenv(env); v != "" {
			candidates = append(candidates,
				filepath.Join(v, "Google", "Chrome", "Application", "chrome.exe"),
				filepath.Join(v, "Microsoft", "Edge", "Application", "msedge.exe"),
				filepath.Join(v, "Supermium", "supermium.exe"),
			)
		}
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	for _, name := range []string{"chrome.exe", "msedge.exe"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	return ""
}

func launchBrowser(n *Node, opts LaunchOptions) (*exec.Cmd, error) {
	exe := strings.TrimSpace(opts.Browser)
	if exe == "" {
		data, err := assetsFS.ReadFile("assets/chromium.zip")
		if err == nil && len(data) > 1024 {
			dest := filepath.Join(runtimeDir(), "chromium")
			marker := filepath.Join(dest, ".unpacked")
			if _, err := os.Stat(marker); err != nil {
				n.logf("首次运行，解压自带 Chromium 到 %s", dest)
				if err := unzipEmbedded(data, dest); err != nil {
					n.logf("解压失败：%v，改用系统浏览器", err)
				} else {
					_ = os.WriteFile(marker, []byte("ok"), 0644)
				}
			}
			if found := findBrowserExe(dest); found != "" {
				exe = found
			}
		} else {
			n.logf("未内嵌 Chromium，尝试系统浏览器")
		}
	}
	if exe == "" {
		exe = systemBrowserExe()
	}
	if exe == "" {
		return nil, fmt.Errorf("找不到 Chromium：请把 Supermium/Chrome 便携版放进 vendor/chromium 后重新构建，或用 --browser 指定")
	}

	profile := filepath.Join(runtimeDir(), "profile")
	_ = os.MkdirAll(profile, 0755)
	args := []string{
		"--app=http://127.0.0.1:" + fmt.Sprint(n.cfg.Port) + "/",
		"--start-fullscreen",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-networking",
		"--disable-component-update",
		"--disable-sync",
		"--disable-features=TranslateUI,MediaRouter",
		"--user-data-dir=" + profile,
	}
	cmd := exec.Command(exe, args...)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	n.logf("已启动浏览器：%s", exe)
	return cmd, nil
}
