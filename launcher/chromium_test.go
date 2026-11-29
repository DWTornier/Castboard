package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestUnzipEmbeddedAndFindBrowser(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("Supermium/Application/chrome.exe")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w.Write([]byte("fake-chromium"))
	_ = zw.Close()

	dest := t.TempDir()
	if err := unzipEmbedded(buf.Bytes(), dest); err != nil {
		t.Fatal("解压失败：", err)
	}
	found := findBrowserExe(dest)
	if found == "" {
		t.Fatal("没有在解压目录里找到 chrome.exe")
	}
	data, err := os.ReadFile(found)
	if err != nil || string(data) != "fake-chromium" {
		t.Fatal("解压内容不正确")
	}
}

func TestSafeJoinRejectsTraversal(t *testing.T) {
	base := t.TempDir()
	if _, ok := safeJoin(base, "../evil.exe"); ok {
		t.Fatal("目录穿越没有被拦截")
	}
	if _, ok := safeJoin(base, "a/../../evil.exe"); ok {
		t.Fatal("深层目录穿越没有被拦截")
	}
	got, ok := safeJoin(base, "sub/chrome.exe")
	if !ok || filepath.Dir(got) != filepath.Join(base, "sub") {
		t.Fatal("正常路径被误拦")
	}
}

/* 构建时若把 vendor/chromium 压成了 assets/chromium.zip，
   这里验证内嵌包真的能解压出可用浏览器。未内嵌时跳过。 */
func TestEmbeddedChromiumZip(t *testing.T) {
	data, err := assetsFS.ReadFile("assets/chromium.zip")
	if err != nil {
		t.Skip("未内嵌 Chromium（vendor/chromium 为空）")
	}
	if len(data) < 1024 {
		t.Fatal("chromium.zip 体积异常")
	}
	dest := t.TempDir()
	if err := unzipEmbedded(data, dest); err != nil {
		t.Fatal("内嵌包解压失败：", err)
	}
	exe := findBrowserExe(dest)
	if exe == "" {
		t.Fatal("内嵌包里找不到 chrome.exe / supermium.exe")
	}
	if _, err := os.Stat(exe); err != nil {
		t.Fatal("浏览器文件不可读：", err)
	}
	t.Logf("内嵌浏览器：%s（zip %d bytes）", exe, len(data))
}
