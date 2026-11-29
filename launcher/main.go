package main

/* Castboard 启动器（单文件 exe）
   用 Go 1.20 编译 —— 这是最后一个支持 Windows 7 / 8 的 Go 版本。
   运行后：内嵌网页 + 局域网事件服务 + 自带 Chromium，一次启动全部就位。

   常用参数：
     --port 8787 --udp-port 8788 --group home:Tornier --name 浴室镜
     --browser D:\chromium\chrome.exe     指定浏览器（覆盖内嵌包）
     --no-browser                          只跑服务，不开窗口
     --service                             浏览器退出后仍保持服务
     --hide-console                        隐藏控制台窗口
     --install-autostart / --remove-autostart
*/

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
)

type LaunchOptions struct {
	Browser       string
	NoBrowser     bool
	Service       bool
	HideConsole   bool
}

func autostart(install bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	key := `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
	if !install {
		cmd := exec.Command("reg", "delete", key, "/v", "Castboard", "/f")
		out, err := cmd.CombinedOutput()
		fmt.Println(string(out))
		return err
	}
	value := `"` + exe + `" --hide-console`
	cmd := exec.Command("reg", "add", key, "/v", "Castboard", "/t", "REG_SZ", "/d", value, "/f")
	out, err := cmd.CombinedOutput()
	fmt.Println(string(out))
	return err
}

func main() {
	var (
		port         = flag.Int("port", 8787, "HTTP 端口")
		udpPort      = flag.Int("udp-port", 8788, "UDP 发现端口")
		group        = flag.String("group", "home:default", "同步组键")
		name         = flag.String("name", "Castboard", "本节点名称")
		dataDir      = flag.String("data-dir", "", "数据目录（默认 exe 同目录 data/）")
		browser      = flag.String("browser", "", "指定 Chromium 可执行文件")
		noBrowser    = flag.Bool("no-browser", false, "只启动服务")
		service      = flag.Bool("service", false, "浏览器退出后继续提供 LAN 服务")
		hideConsoleFlag = flag.Bool("hide-console", false, "隐藏控制台窗口")
		installAuto  = flag.Bool("install-autostart", false, "写入开机自启")
		removeAuto   = flag.Bool("remove-autostart", false, "移除开机自启")
		quiet        = flag.Bool("quiet", false, "减少日志")
	)
	flag.Parse()

	if *installAuto || *removeAuto {
		if err := autostart(*installAuto); err != nil {
			fmt.Println("开机自启设置失败：", err)
			os.Exit(1)
		}
		return
	}

	dir := *dataDir
	if dir == "" {
		exe, _ := os.Executable()
		dir = filepath.Join(filepath.Dir(exe), "data")
	}
	cfg := Config{
		Port: *port, UDPPort: *udpPort, Group: *group, Name: *name,
		DataDir: dir, Quiet: *quiet,
	}
	n, err := NewNode(cfg)
	if err != nil {
		fmt.Println("启动失败：", err)
		os.Exit(1)
	}
	defer n.close()

	maps := NewMapManager(n)
	srv := &Server{node: n, maps: maps}
	httpSrv := srv.Listen("0.0.0.0:" + strconv.Itoa(cfg.Port))
	n.startUDP()

	n.logf("节点 %s · 组 %s", n.nodeID, cfg.Group)
	n.logf("本机打开 http://127.0.0.1:%d/", cfg.Port)
	for _, u := range n.localURLs {
		n.logf("  局域网可用：%s", u)
	}
	n.logf("地图服务：/api/map/config（仅本机） · /api/route（自动按备选顺序降级）")

	opts := LaunchOptions{
		Browser: *browser, NoBrowser: *noBrowser, Service: *service, HideConsole: *hideConsoleFlag,
	}
	var cmd *exec.Cmd
	if !opts.NoBrowser {
		cmd, err = launchBrowser(n, opts)
		if err != nil {
			n.logf("浏览器启动失败：%v", err)
			n.logf("服务仍在运行，可手动打开上面的地址")
		}
	}
	if *hideConsoleFlag {
		hideConsole()
	}

	ch := make(chan os.Signal, 1)
	signal.Notify(ch, os.Interrupt, syscall.SIGTERM)

	if cmd != nil && !opts.Service {
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case <-ch:
		case <-done:
		}
	} else {
		<-ch
	}
	_ = httpSrv.Close()
	n.logf("已退出")
}
