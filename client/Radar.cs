using System;
using System.Collections.Generic;
using System.IO.Ports;
using Microsoft.Win32;
using Newtonsoft.Json.Linq;

namespace Castboard.Client
{
    /// <summary>
    /// HLK-LD2450 毫米波雷达读取（CH340E 虚拟 COM 口，256000 8N1）。
    ///
    /// 上报帧（雷达→主机，每秒 10 帧，固定 30 字节）：
    ///   帧头 AA FF 03 00 (4B)
    ///   目标0/1/2 各 8 字节 = x,y,speed,resolution 各 u16 小端
    ///   帧尾 55 CC (2B)
    ///   x/y/speed 为「符号+幅值」编码：bit15=1 表示正、=0 表示负，低 15 位为幅值；
    ///   x、y 单位 mm，speed 单位 cm/s，resolution 为距离分辨率(无符号, mm)。
    ///   目标块全 0 表示该槽位无目标。
    /// </summary>
    public class Radar
    {
        private const int FrameLen = 30;   // 4 头 + 3*8 目标 + 2 尾
        private const int TargetCount = 3;
        private const int TargetBlock = 8; // 每个目标 4 个 u16

        public void Start(Server server)
        {
            string port = FindCh340();
            if (port == null) return;

            try
            {
                var sp = new SerialPort(port, 256000, Parity.None, 8, StopBits.One);
                sp.Open();
                var buf = new List<byte>();

                sp.DataReceived += (s, e) =>
                {
                    try
                    {
                        int n = sp.BytesToRead;
                        var b = new byte[n];
                        sp.Read(b, 0, n);
                        buf.AddRange(b);
                        while (buf.Count >= FrameLen && TryParseOne(server, buf)) { }
                    }
                    catch { }
                };
            }
            catch { /* 没接雷达就静默跳过 */ }
        }

        /// <summary>通过注册表定位 CH340（VID_1A86&amp;PID_7523）对应的 COM 口，避免误选蓝牙虚拟串口。</summary>
        private static string FindCh340()
        {
            try
            {
                using (var root = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\USB"))
                {
                    if (root == null) return Fallback();
                    foreach (var vid in root.GetSubKeyNames())
                    {
                        if (!vid.StartsWith("VID_1A86&PID_7523", StringComparison.OrdinalIgnoreCase))
                            continue;
                        using (var dev = root.OpenSubKey(vid))
                        {
                            if (dev == null) continue;
                            foreach (var inst in dev.GetSubKeyNames())
                            {
                                using (var dp = dev.OpenSubKey(inst + @"\Device Parameters"))
                                {
                                    var port = dp?.GetValue("PortName") as string;
                                    if (!string.IsNullOrEmpty(port)) return port;
                                }
                            }
                        }
                    }
                }
            }
            catch { }
            return Fallback();
        }

        private static string Fallback()
        {
            var names = SerialPort.GetPortNames();
            // 蓝牙虚拟串口通常排前面，CH340 常是最后一个；更稳的做法还是上面的注册表匹配。
            return names.Length > 0 ? names[names.Length - 1] : null;
        }

        /// <summary>尝试从缓冲区解析出一帧；成功处理一帧返回 true（可继续解析下一帧）。</summary>
        private static bool TryParseOne(Server server, List<byte> buf)
        {
            // 1) 定位帧头 AA FF 03 00
            int h = -1;
            for (int i = 0; i + 4 <= buf.Count; i++)
            {
                if (buf[i] == 0xAA && buf[i + 1] == 0xFF && buf[i + 2] == 0x03 && buf[i + 3] == 0x00)
                { h = i; break; }
            }

            if (h < 0)
            {
                // 没找到帧头：只保留末尾 3 字节（可能是残缺帧头），其余丢弃。
                if (buf.Count > 3) buf.RemoveRange(0, buf.Count - 3);
                return false;
            }
            if (h > 0) buf.RemoveRange(0, h); // 丢弃帧头前的垃圾字节

            if (buf.Count < FrameLen) return false; // 等更多数据

            // 2) 校验帧尾 55 CC
            if (buf[28] != 0x55 || buf[29] != 0xCC)
            {
                buf.RemoveAt(0); // 帧头匹配但帧尾不对，丢弃首字节重找
                return true;
            }

            var frame = buf.GetRange(0, FrameLen).ToArray();
            buf.RemoveRange(0, FrameLen);
            HandleFrame(server, frame);
            return true;
        }

        private static void HandleFrame(Server server, byte[] f)
        {
            var track = new JArray();
            int nearest = int.MaxValue;

            for (int t = 0; t < TargetCount; t++)
            {
                int o = 4 + t * TargetBlock; // 跳过 4 字节帧头
                int x = DecodeSigned(LeU16(f, o));
                int y = DecodeSigned(LeU16(f, o + 2));
                int speed = DecodeSigned(LeU16(f, o + 4));
                int res = LeU16(f, o + 6); // 距离分辨率，无符号

                bool present = x != 0 || y != 0 || speed != 0 || res != 0;
                if (!present) continue;

                track.Add(new JObject { ["x"] = x, ["y"] = y, ["speed"] = speed });
                // 目标距离 = √(x²+y²)；resolution 是雷达固定的距离分辨率(≈360mm)，不是目标距离。
                int dist = (int)Math.Sqrt((long)x * x + (long)y * y);
                if (dist < nearest) nearest = dist;
            }

            bool any = track.Count > 0;
            server.Publish("sensor.set", new JObject
            {
                ["key"] = "presence",
                ["value"] = any ? "home" : "away",
                ["targets"] = any ? 1 : 0,          // 是否有目标（兼容镜子雷达控件）
                ["count"] = track.Count,            // 实际跟踪目标数
                ["track"] = track,                  // [{x,y,speed}]，x/y 单位 mm、speed cm/s，供雷达图绘制
                ["distance_mm"] = any ? nearest : (int?)null
            });
        }

        private static int LeU16(byte[] b, int o) => b[o] | (b[o + 1] << 8);

        /// <summary>LD2450 的 x/y/speed 为「符号+幅值」：bit15=1→正，bit15=0→负，低 15 位为幅值。</summary>
        private static int DecodeSigned(int raw)
        {
            int mag = raw & 0x7FFF;
            return (raw & 0x8000) != 0 ? mag : -mag;
        }
    }
}
