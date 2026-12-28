using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Paperdana")]
[assembly: AssemblyDescription("Paperdana: A Local Paper Management App for Humanities")]
[assembly: AssemblyProduct("Paperdana")]

namespace PaperdanaLauncher
{
    internal static class NativeWin32
    {
        public const uint MF_STRING = 0x0000;
        public const uint MF_SEPARATOR = 0x0800;
        public const int WM_SYSCOMMAND = 0x0112;
        public const int IDM_CONNECTION_SETTINGS = 0x1010;
        public const uint EM_SETCUEBANNER = 0x1501;
        public const uint WM_CLOSE = 0x0010;
        public const uint WM_PAPERDANA_SILENT_CLOSE = 0x8041; // WM_APP + 0x41
        public const int WM_CONTEXTMENU = 0x007B;
        public const int WM_NCLBUTTONDOWN = 0x00A1;
        public const int WM_NCRBUTTONUP = 0x00A5;
        public const int WM_ENTERSIZEMOVE = 0x0231;
        public const int WM_POPUPSYSTEMMENU = 0x0313;
        public const int HTCAPTION = 2;
        public const int HTTOP = 12;

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLengthW(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(int dwProcessId);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ReleaseCapture();

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int left;
            public int top;
            public int right;
            public int bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct NCCALCSIZE_PARAMS
        {
            public RECT rgrc0;
            public RECT rgrc1;
            public RECT rgrc2;
            public IntPtr lppos;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public int dwFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct WINDOWPOS
        {
            public IntPtr hwnd;
            public IntPtr hwndInsertAfter;
            public int x;
            public int y;
            public int cx;
            public int cy;
            public int flags;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct WINDOWPLACEMENT
        {
            public int length;
            public int flags;
            public int showCmd;
            public Point ptMinPosition;
            public Point ptMaxPosition;
            public RECT rcNormalPosition;
        }

        [DllImport("user32.dll")]
        public static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO lpmi);

        [DllImport("user32.dll")]
        public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

        [DllImport("dwmapi.dll")]
        public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        public static extern uint GetDpiForWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        public static extern int GetSystemMetricsForDpi(int nIndex, uint dpi);

        public static void GetResizeFrameMetrics(IntPtr hwnd, out int cx, out int cy)
        {
            int pad = 0;
            int smCx = 0;
            int smCy = 0;
            bool resolved = false;
            if (hwnd != IntPtr.Zero)
            {
                try
                {
                    uint dpi = GetDpiForWindow(hwnd);
                    if (dpi > 0)
                    {
                        pad = Math.Max(0, GetSystemMetricsForDpi(92 /* SM_CXPADDEDBORDER */, dpi));
                        smCx = Math.Max(0, GetSystemMetricsForDpi(32 /* SM_CXSIZEFRAME */, dpi));
                        smCy = Math.Max(0, GetSystemMetricsForDpi(33 /* SM_CYSIZEFRAME */, dpi));
                        resolved = true;
                    }
                }
                catch { }
            }
            if (!resolved)
            {
                pad = Math.Max(0, GetSystemMetrics(92 /* SM_CXPADDEDBORDER */));
                smCx = Math.Max(0, GetSystemMetrics(32 /* SM_CXSIZEFRAME */));
                smCy = Math.Max(0, GetSystemMetrics(33 /* SM_CYSIZEFRAME */));
            }
            cx = Math.Max(0, smCx + pad);
            cy = Math.Max(0, smCy + pad);
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr LoadImageW(IntPtr hInst, IntPtr lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "LoadImageW")]
        public static extern IntPtr LoadImageFromFileW(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

        [DllImport("user32.dll")]
        public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, string lParam);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SetCurrentProcessExplicitAppUserModelID(string AppID);

        [DllImport("user32.dll")]
        public static extern IntPtr GetSystemMenu(IntPtr hWnd, bool bRevert);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern bool AppendMenuW(IntPtr hMenu, uint uFlags, UIntPtr uIDNewItem, string lpNewItem);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr GetModuleHandleW(string lpModuleName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetCurrentPackageFullName(ref uint packageFullNameLength, StringBuilder packageFullName);

        [DllImport("gdi32.dll")]
        public static extern IntPtr AddFontMemResourceEx(IntPtr pbFont, uint cbFont, IntPtr pdv, [In] ref uint pcFonts);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);

        public static void ApplyTitleBarTheme(IntPtr hwnd, bool isDark, Color captionColor, Color textColor)
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                int darkFlag = isDark ? 1 : 0;
                int hr = DwmSetWindowAttribute(hwnd, 20, ref darkFlag, Marshal.SizeOf(typeof(int)));
                if (hr != 0)
                {
                    DwmSetWindowAttribute(hwnd, 19, ref darkFlag, Marshal.SizeOf(typeof(int)));
                }
                int capRef = ToColorRef(captionColor);
                int txtRef = ToColorRef(textColor);
                DwmSetWindowAttribute(hwnd, 35, ref capRef, Marshal.SizeOf(typeof(int)));
                DwmSetWindowAttribute(hwnd, 36, ref txtRef, Marshal.SizeOf(typeof(int)));
            }
            catch { }
        }

        public static bool ApplyRoundedDialogFrame(IntPtr hwnd, Color borderColor)
        {
            if (hwnd == IntPtr.Zero) return false;
            try
            {
                int cornerPref = 2; // DWMWCP_ROUND
                int hrCorner = DwmSetWindowAttribute(hwnd, 33, ref cornerPref, Marshal.SizeOf(typeof(int)));
                if (hrCorner == 0)
                {
                    if (borderColor != Color.Empty)
                    {
                        int borderRef = ToColorRef(borderColor);
                        DwmSetWindowAttribute(hwnd, 34, ref borderRef, Marshal.SizeOf(typeof(int)));
                    }
                    return true;
                }
            }
            catch { }
            return false;
        }

        public static bool HandleBorderlessNcCalcSize(IntPtr hwnd, ref Message m)
        {
            if (m.Msg != 0x0083 || m.WParam == IntPtr.Zero || hwnd == IntPtr.Zero)
                return false;
            if (IsIconic(hwnd))
                return false;

            try
            {
                var nc = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                if (IsZoomed(hwnd))
                {
                    IntPtr hMon = MonitorFromWindow(hwnd, 2 /* MONITOR_DEFAULTTONEAREST */);
                    var mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
                    if (hMon != IntPtr.Zero && GetMonitorInfoW(hMon, ref mi))
                    {
                        nc.rgrc0 = mi.rcWork;
                        if (mi.rcWork.left == mi.rcMonitor.left &&
                            mi.rcWork.top == mi.rcMonitor.top &&
                            mi.rcWork.right == mi.rcMonitor.right &&
                            mi.rcWork.bottom == mi.rcMonitor.bottom)
                        {
                            nc.rgrc0.bottom = Math.Max(nc.rgrc0.top + 100, nc.rgrc0.bottom - 1);
                        }
                    }
                }
                else
                {
                    int cx;
                    int cy;
                    GetResizeFrameMetrics(hwnd, out cx, out cy);
                    nc.rgrc0.left += cx;
                    nc.rgrc0.right -= cx;
                    nc.rgrc0.bottom -= cy;
                }
                Marshal.StructureToPtr(nc, m.LParam, false);
                m.Result = IntPtr.Zero;
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static int ToColorRef(Color c)
        {
            return (c.B << 16) | (c.G << 8) | c.R;
        }

        public static string ResolveStaticIconPath(string fileName)
        {
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath) ?? "";
                if (string.IsNullOrEmpty(exeDir)) return null;

                // 디버깅 앱 모드에서는 실사용 앱과 작업표시줄·창 아이콘을 즉시 구분하기 위해
                // dev/runtime/bin/dev_favicon.ico(노랑/검정 경고 띠)를 최우선 사용한다.
                // (스크린샷 모드 PAPERDANA_HIDE_DEBUG_UI=1 에서는 일반 브랜드 아이콘 유지)
                if (Program.ShouldShowDebugUi(exeDir))
                {
                    string devLocal = Path.Combine(exeDir, "dev_" + fileName);
                    if (File.Exists(devLocal)) return devLocal;
                }

                string directPath = Path.Combine(exeDir, "static", fileName);
                if (File.Exists(directPath)) return directPath;

                string trimmed = exeDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string parent = Path.GetDirectoryName(trimmed);
                if (!string.IsNullOrEmpty(parent) &&
                    string.Equals(Path.GetFileName(trimmed), "bin", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(Path.GetFileName(parent), "runtime", StringComparison.OrdinalIgnoreCase))
                {
                    string devDir = Path.GetDirectoryName(parent);
                    string wsRoot = !string.IsNullOrEmpty(devDir) ? Path.GetDirectoryName(devDir) : null;
                    if (!string.IsNullOrEmpty(wsRoot))
                    {
                        string devPath = Path.Combine(wsRoot, "app", "static", fileName);
                        if (File.Exists(devPath)) return devPath;
                    }
                }
            }
            catch { }
            return null;
        }

        public static Icon CreatePreferredAppIcon()
        {
            try
            {
                string icoPath = ResolveStaticIconPath("favicon.ico");
                if (!string.IsNullOrEmpty(icoPath))
                    return new Icon(icoPath);
            }
            catch { }
            try
            {
                return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                return null;
            }
        }

        public static void ApplyHighResWindowIcons(IntPtr hwnd, ref IntPtr bigHandle, ref IntPtr smallHandle)
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                const uint imageIcon = 1;
                const uint lrLoadFromFile = 0x0010;
                const uint wmSetIcon = 0x0080;

                int smallPx = Math.Max(24, GetSystemMetrics(49));
                string icoPath = ResolveStaticIconPath("favicon.ico");
                IntPtr hInst = GetModuleHandleW(null);

                if (!string.IsNullOrEmpty(icoPath))
                {
                    bigHandle = LoadImageFromFileW(IntPtr.Zero, icoPath, imageIcon, 64, 64, lrLoadFromFile);
                    smallHandle = LoadImageFromFileW(IntPtr.Zero, icoPath, imageIcon, smallPx, smallPx, lrLoadFromFile);
                }
                if (bigHandle == IntPtr.Zero && hInst != IntPtr.Zero)
                    bigHandle = LoadImageW(hInst, (IntPtr)32512, imageIcon, 64, 64, 0);
                if (smallHandle == IntPtr.Zero && hInst != IntPtr.Zero)
                    smallHandle = LoadImageW(hInst, (IntPtr)32512, imageIcon, smallPx, smallPx, 0);

                if (bigHandle != IntPtr.Zero)
                    SendMessage(hwnd, wmSetIcon, (IntPtr)1, bigHandle);
                if (smallHandle != IntPtr.Zero)
                    SendMessage(hwnd, wmSetIcon, IntPtr.Zero, smallHandle);
            }
            catch { }
        }
    }

    internal sealed class ClientRemoteEntry
    {
        public string Url;
        public string Label;
    }

    internal sealed class ClientTargetConfig
    {
        public string Mode = "local";
        public string RemoteUrl = "";
        public string RemoteLabel = "";
        public List<ClientRemoteEntry> RecentRemotes = new List<ClientRemoteEntry>();
    }

    internal static class ClientTargetStore
    {
        public static ClientTargetConfig Load(string hostConfigDir)
        {
            var cfg = new ClientTargetConfig();
            try
            {
                string path = Path.Combine(hostConfigDir, "client_target.json");
                if (!File.Exists(path)) return cfg;
                string raw = File.ReadAllText(path, Encoding.UTF8);
                var data = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (data == null) return cfg;

                object obj;
                if (data.TryGetValue("mode", out obj))
                {
                    string m = Convert.ToString(obj ?? "").Trim().ToLowerInvariant();
                    if (m == "remote") cfg.Mode = "remote";
                }
                if (data.TryGetValue("remote_url", out obj))
                {
                    cfg.RemoteUrl = Convert.ToString(obj ?? "").Trim();
                }
                if (data.TryGetValue("remote_label", out obj))
                {
                    cfg.RemoteLabel = Convert.ToString(obj ?? "").Trim();
                }
                if (data.TryGetValue("recent_remotes", out obj))
                {
                    var arr = obj as object[];
                    if (arr != null)
                    {
                        foreach (object item in arr)
                        {
                            var d = item as Dictionary<string, object>;
                            if (d == null) continue;
                            object uo, lo;
                            string u = d.TryGetValue("url", out uo) ? Convert.ToString(uo ?? "").Trim() : "";
                            string l = d.TryGetValue("label", out lo) ? Convert.ToString(lo ?? "").Trim() : "";
                            if (!string.IsNullOrEmpty(u))
                            {
                                cfg.RecentRemotes.Add(new ClientRemoteEntry { Url = u, Label = l });
                            }
                        }
                    }
                }
                if (cfg.Mode == "remote" && string.IsNullOrEmpty(cfg.RemoteUrl))
                {
                    cfg.Mode = "local";
                }
            }
            catch { }
            return cfg;
        }

        public static void Save(string hostConfigDir, ClientTargetConfig cfg)
        {
            if (cfg == null) return;
            Directory.CreateDirectory(hostConfigDir);
            string path = Path.Combine(hostConfigDir, "client_target.json");

            string cleanRemoteUrl = (cfg.RemoteUrl ?? "").Trim().TrimEnd('/');
            if (cfg.Mode == "remote" && !string.IsNullOrWhiteSpace(cleanRemoteUrl))
            {
                var nextRecent = new List<ClientRemoteEntry>();
                nextRecent.Add(new ClientRemoteEntry
                {
                    Url = cleanRemoteUrl,
                    Label = (cfg.RemoteLabel ?? "").Trim()
                });
                foreach (var item in cfg.RecentRemotes)
                {
                    if (item == null || string.IsNullOrWhiteSpace(item.Url)) continue;
                    string itemClean = item.Url.Trim().TrimEnd('/');
                    if (string.Equals(itemClean, cleanRemoteUrl, StringComparison.OrdinalIgnoreCase)) continue;
                    nextRecent.Add(new ClientRemoteEntry { Url = itemClean, Label = (item.Label ?? "").Trim() });
                    if (nextRecent.Count >= 8) break;
                }
                cfg.RecentRemotes = nextRecent;
            }

            var recentPayload = new List<Dictionary<string, object>>();
            foreach (var r in cfg.RecentRemotes)
            {
                var d = new Dictionary<string, object>();
                d["url"] = (r.Url ?? "").Trim().TrimEnd('/');
                d["label"] = r.Label ?? "";
                recentPayload.Add(d);
            }

            var root = new Dictionary<string, object>();
            root["mode"] = (cfg.Mode == "remote") ? "remote" : "local";
            root["remote_url"] = cleanRemoteUrl;
            root["remote_label"] = (cfg.RemoteLabel ?? "").Trim();
            root["recent_remotes"] = recentPayload;

            string json = new JavaScriptSerializer().Serialize(root);
            AtomicWriteAllText(path, json);
        }

        internal static void AtomicWriteAllText(string path, string content)
        {
            string tmp = path + ".tmp." + Guid.NewGuid().ToString("N");
            File.WriteAllText(tmp, content, Encoding.UTF8);
            try
            {
                if (File.Exists(path))
                {
                    File.Replace(tmp, path, null, true);
                }
                else
                {
                    File.Move(tmp, path);
                }
            }
            catch
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                throw;
            }
        }

        public static void RemoveRecentRemote(string hostConfigDir, string targetUrl)
        {
            if (string.IsNullOrWhiteSpace(hostConfigDir) || string.IsNullOrWhiteSpace(targetUrl)) return;
            string cleanTarget = targetUrl.Trim().TrimEnd('/');
            try
            {
                ClientTargetConfig cfg = Load(hostConfigDir);
                bool removed = false;
                var kept = new List<ClientRemoteEntry>();
                foreach (var item in cfg.RecentRemotes)
                {
                    if (item == null || string.IsNullOrWhiteSpace(item.Url)) continue;
                    string u = item.Url.Trim().TrimEnd('/');
                    if (string.Equals(u, cleanTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        removed = true;
                        continue;
                    }
                    kept.Add(item);
                }
                if (removed)
                {
                    cfg.RecentRemotes = kept;
                    // Write directly without re-inserting cfg.RemoteUrl if it was the deleted item
                    Directory.CreateDirectory(hostConfigDir);
                    string path = Path.Combine(hostConfigDir, "client_target.json");
                    var recentPayload = new List<Dictionary<string, object>>();
                    foreach (var r in cfg.RecentRemotes)
                    {
                        var d = new Dictionary<string, object>();
                        d["url"] = r.Url;
                        d["label"] = r.Label ?? "";
                        recentPayload.Add(d);
                    }
                    var root = new Dictionary<string, object>();
                    root["mode"] = (cfg.Mode == "remote") ? "remote" : "local";
                    root["remote_url"] = (cfg.RemoteUrl ?? "").Trim();
                    root["remote_label"] = (cfg.RemoteLabel ?? "").Trim();
                    root["recent_remotes"] = recentPayload;
                    string json = new JavaScriptSerializer().Serialize(root);
                    AtomicWriteAllText(path, json);
                }
            }
            catch { }
            ClientRemoteKeyStore.DeleteKey(hostConfigDir, targetUrl);
        }

        public static bool TryNormalizeRemoteUrl(string raw, out string normalized, out bool needsPlainHttpConfirm, out string errMsg)
        {
            normalized = "";
            needsPlainHttpConfirm = false;
            errMsg = "";

            string candidate = (raw ?? "").Trim();
            if (string.IsNullOrEmpty(candidate))
            {
                errMsg = "원격 서버 주소를 입력해 주세요.";
                return false;
            }

            if (candidate.IndexOf("://", StringComparison.Ordinal) < 0)
            {
                if (LooksLikeLocalOrIpHost(candidate))
                    candidate = "http://" + candidate;
                else
                {
                    errMsg = "http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.";
                    return false;
                }
            }

            Uri uri;
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out uri))
            {
                errMsg = "올바른 URL 형식이 아닙니다.";
                return false;
            }
            if (!string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            {
                errMsg = "http:// 또는 https:// 주소만 지원합니다.";
                return false;
            }
            if (string.IsNullOrWhiteSpace(uri.Host))
            {
                errMsg = "서버 호스트 이름을 확인할 수 없습니다.";
                return false;
            }

            if (string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
                !IsLocalOrPrivateNetworkHost(uri.Host))
            {
                needsPlainHttpConfirm = true;
            }

            normalized = uri.AbsoluteUri.TrimEnd('/');
            return true;
        }

        private static bool LooksLikeLocalOrIpHost(string text)
        {
            string hostPart = text.Split('/')[0];
            if (hostPart.StartsWith("localhost", StringComparison.OrdinalIgnoreCase) || hostPart.StartsWith("[", StringComparison.Ordinal))
                return true;
            string withoutPort = hostPart.Split(':')[0];
            IPAddress ip;
            if (IPAddress.TryParse(withoutPort, out ip)) return true;
            return withoutPort.IndexOf('.') < 0 ||
                   withoutPort.EndsWith(".local", StringComparison.OrdinalIgnoreCase) ||
                   withoutPort.EndsWith(".lan", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsLocalOrPrivateNetworkHost(string host)
        {
            string h = (host ?? "").Trim().Trim('[', ']').ToLowerInvariant();
            if (h == "localhost" || h == "::1" || h.EndsWith(".local") || h.EndsWith(".lan") || h.IndexOf('.') < 0)
                return true;
            IPAddress ip;
            if (!IPAddress.TryParse(h, out ip)) return false;
            if (IPAddress.IsLoopback(ip)) return true;
            if (ip.AddressFamily == AddressFamily.InterNetwork)
            {
                byte[] b = ip.GetAddressBytes();
                if (b[0] == 10 || b[0] == 127) return true;
                if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
                if (b[0] == 192 && b[1] == 168) return true;
                if (b[0] == 169 && b[1] == 254) return true;
                if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;
                return false;
            }
            if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            {
                if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal) return true;
                byte[] b = ip.GetAddressBytes();
                return (b[0] & 0xFE) == 0xFC;
            }
            return false;
        }
    }

    internal static class ClientRemoteKeyStore
    {
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("Paperdana.RemoteKey.DPAPI.v1");

        private static string GetStorePath(string hostConfigDir)
        {
            return Path.Combine(hostConfigDir, "client_remote_keys.dat");
        }

        private static string ComputeUrlHash(string rawUrl)
        {
            string clean = (rawUrl ?? "").Trim().TrimEnd('/').ToLowerInvariant();
            if (string.IsNullOrEmpty(clean)) return "";
            using (var sha = SHA256.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(clean));
                var sb = new StringBuilder(bytes.Length * 2);
                for (int i = 0; i < bytes.Length; i++) sb.Append(bytes[i].ToString("x2"));
                return sb.ToString();
            }
        }

        private static Dictionary<string, string> ReadMap(string hostConfigDir)
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                if (string.IsNullOrWhiteSpace(hostConfigDir)) return result;
                string path = GetStorePath(hostConfigDir);
                if (!File.Exists(path)) return result;
                string raw = File.ReadAllText(path, Encoding.UTF8);
                var data = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (data == null) return result;
                foreach (var kv in data)
                {
                    string v = Convert.ToString(kv.Value ?? "").Trim();
                    if (!string.IsNullOrEmpty(kv.Key) && !string.IsNullOrEmpty(v))
                        result[kv.Key] = v;
                }
            }
            catch { }
            return result;
        }

        private static void WriteMap(string hostConfigDir, Dictionary<string, string> map)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(hostConfigDir)) return;
                Directory.CreateDirectory(hostConfigDir);
                string path = GetStorePath(hostConfigDir);
                if (map == null || map.Count == 0)
                {
                    if (File.Exists(path)) File.Delete(path);
                    return;
                }
                string json = new JavaScriptSerializer().Serialize(map);
                ClientTargetStore.AtomicWriteAllText(path, json);
            }
            catch (Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("[ClientRemoteKeyStore] WriteMap failed: " + ex.Message);
            }
        }

        public static bool HasKey(string hostConfigDir, string normalizedUrl)
        {
            string key = ComputeUrlHash(normalizedUrl);
            if (string.IsNullOrEmpty(key)) return false;
            var map = ReadMap(hostConfigDir);
            return map.ContainsKey(key);
        }

        public static string LoadKey(string hostConfigDir, string normalizedUrl)
        {
            byte[] plain = null;
            try
            {
                string key = ComputeUrlHash(normalizedUrl);
                if (string.IsNullOrEmpty(key)) return "";
                var map = ReadMap(hostConfigDir);
                string b64;
                if (!map.TryGetValue(key, out b64) || string.IsNullOrEmpty(b64)) return "";
                byte[] cipher = Convert.FromBase64String(b64);
                plain = ProtectedData.Unprotect(cipher, Entropy, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(plain);
            }
            catch (Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("[ClientRemoteKeyStore] LoadKey failed: " + ex.Message);
                return "";
            }
            finally
            {
                if (plain != null) Array.Clear(plain, 0, plain.Length);
            }
        }

        public static void SaveKey(string hostConfigDir, string normalizedUrl, string plainKey)
        {
            string trimmed = (plainKey ?? "").Trim();
            if (string.IsNullOrEmpty(trimmed))
            {
                DeleteKey(hostConfigDir, normalizedUrl);
                return;
            }
            byte[] plain = null;
            try
            {
                string key = ComputeUrlHash(normalizedUrl);
                if (string.IsNullOrEmpty(key)) return;
                plain = Encoding.UTF8.GetBytes(trimmed);
                byte[] cipher = ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
                var map = ReadMap(hostConfigDir);
                map[key] = Convert.ToBase64String(cipher);
                WriteMap(hostConfigDir, map);
            }
            catch (Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("[ClientRemoteKeyStore] SaveKey failed: " + ex.Message);
            }
            finally
            {
                if (plain != null) Array.Clear(plain, 0, plain.Length);
            }
        }

        public static void DeleteKey(string hostConfigDir, string normalizedUrl)
        {
            try
            {
                string key = ComputeUrlHash(normalizedUrl);
                if (string.IsNullOrEmpty(key)) return;
                var map = ReadMap(hostConfigDir);
                if (map.Remove(key))
                {
                    WriteMap(hostConfigDir, map);
                }
            }
            catch { }
        }
    }

    internal enum RemoteServerProbeKind
    {
        VerifiedPaperdana = 0,
        AuthGate = 1,
        HostNotAllowed = 2,
        NotPaperdanaServer = 3,
        Unreachable = 4
    }

    internal sealed class RemoteServerProbeResult
    {
        public RemoteServerProbeKind Kind;
        public string Message;
    }

    internal static class RemoteServerVerifier
    {
        internal static bool IsKnownAuthGateUrl(Uri target, Uri originalBase)
        {
            if (target == null) return false;
            string host = (target.Host ?? "").Trim().ToLowerInvariant();
            if (host.EndsWith(".cloudflareaccess.com") || host == "cloudflareaccess.com" ||
                host == "login.cloudflare.com" || host == "sso.cloudflare.com" ||
                host.EndsWith(".auth0.com") || host.EndsWith(".okta.com") ||
                host.EndsWith(".duosecurity.com") || host.EndsWith(".onelogin.com") ||
                host.EndsWith(".pingidentity.com") || host.EndsWith(".jumpcloud.com") ||
                host == "accounts.google.com" || host == "accounts.youtube.com" ||
                host == "login.microsoftonline.com" || host == "login.live.com" ||
                host == "appleid.apple.com" || host == "idmsa.apple.com")
            {
                return true;
            }
            if (host == "dash.cloudflare.com")
            {
                string path = target.AbsolutePath.ToLowerInvariant();
                if (path.StartsWith("/login") || path.StartsWith("/oauth") || path.StartsWith("/sso") ||
                    path.StartsWith("/sign-up") || path.StartsWith("/two-factor") || path.StartsWith("/cdn-cgi"))
                {
                    return true;
                }
            }
            if (host == "github.com")
            {
                string path = target.AbsolutePath.ToLowerInvariant();
                if (path.StartsWith("/login") || path.StartsWith("/sessions"))
                    return true;
            }
            if (originalBase != null &&
                string.Equals(target.Host, originalBase.Host, StringComparison.OrdinalIgnoreCase) &&
                target.AbsolutePath.StartsWith("/cdn-cgi/access", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }

        private static bool TryParsePaperdanaJson(string body, out bool isPaperdana)
        {
            isPaperdana = false;
            if (string.IsNullOrWhiteSpace(body)) return false;
            string trimmed = body.Trim();
            if (!trimmed.StartsWith("{")) return false;
            try
            {
                var ser = new JavaScriptSerializer();
                var dict = ser.DeserializeObject(trimmed) as Dictionary<string, object>;
                if (dict == null) return false;
                object appObj;
                if (dict.TryGetValue("app", out appObj) &&
                    string.Equals(Convert.ToString(appObj), "Paperdana", StringComparison.OrdinalIgnoreCase))
                {
                    object verObj;
                    if (dict.TryGetValue("version", out verObj) && !string.IsNullOrWhiteSpace(Convert.ToString(verObj)))
                    {
                        isPaperdana = true;
                        return true;
                    }
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static RemoteServerProbeResult ProbeSingleEndpoint(string endpointUrl, Uri baseUri, string cookieHeader = null)
        {
            Uri currentUri;
            if (!Uri.TryCreate(endpointUrl, UriKind.Absolute, out currentUri))
            {
                return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.NotPaperdanaServer, Message = "잘못된 주소입니다." };
            }

            for (int hop = 0; hop < 3; hop++)
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(currentUri);
                req.Method = "GET";
                req.AllowAutoRedirect = false;
                req.Timeout = 3500;
                req.ReadWriteTimeout = 3500;
                req.UserAgent = "Paperdana-Client/1.0";
                req.Accept = "application/json";
                if (!string.IsNullOrEmpty(cookieHeader))
                {
                    req.Headers[HttpRequestHeader.Cookie] = cookieHeader;
                }

                HttpWebResponse resp = null;
                try
                {
                    resp = (HttpWebResponse)req.GetResponse();
                }
                catch (WebException wex)
                {
                    resp = wex.Response as HttpWebResponse;
                    if (resp == null)
                    {
                        return new RemoteServerProbeResult
                        {
                            Kind = RemoteServerProbeKind.Unreachable,
                            Message = "서버에 연결할 수 없습니다."
                        };
                    }
                }

                using (resp)
                {
                    int code = (int)resp.StatusCode;
                    string cfDomain = resp.Headers["CF-Access-Domain"];
                    if (!string.IsNullOrWhiteSpace(cfDomain))
                    {
                        return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.AuthGate };
                    }

                    if (code >= 300 && code < 400)
                    {
                        string loc = resp.Headers["Location"] ?? "";
                        Uri nextUri;
                        if (Uri.TryCreate(currentUri, loc, out nextUri))
                        {
                            if (IsKnownAuthGateUrl(nextUri, baseUri))
                            {
                                return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.AuthGate };
                            }
                            bool schemeDowngrade = string.Equals(currentUri.Scheme, "https", StringComparison.OrdinalIgnoreCase) &&
                                string.Equals(nextUri.Scheme, "http", StringComparison.OrdinalIgnoreCase);
                            if (!schemeDowngrade &&
                                string.Equals(nextUri.Host, currentUri.Host, StringComparison.OrdinalIgnoreCase) &&
                                nextUri.Port == currentUri.Port)
                            {
                                currentUri = nextUri;
                                continue;
                            }
                        }
                        return new RemoteServerProbeResult
                        {
                            Kind = RemoteServerProbeKind.NotPaperdanaServer,
                            Message = "이 주소는 Paperdana 서버가 아닙니다."
                        };
                    }

                    if (code == 421)
                    {
                        return new RemoteServerProbeResult
                        {
                            Kind = RemoteServerProbeKind.HostNotAllowed,
                            Message = "Paperdana 서버에 연결되었으나, 호스트 서버의 '허용 도메인'에 이 주소가 등록되지 않았습니다."
                        };
                    }

                    if (code == 401 || code == 403)
                    {
                        string wwwAuth = resp.Headers["WWW-Authenticate"] ?? "";
                        if (!string.IsNullOrWhiteSpace(wwwAuth))
                        {
                            return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.AuthGate };
                        }
                    }

                    string body = "";
                    try
                    {
                        using (Stream stream = resp.GetResponseStream())
                        {
                            if (stream != null)
                            {
                                using (var sr = new StreamReader(stream, Encoding.UTF8))
                                {
                                    char[] buf = new char[4096];
                                    int n = sr.Read(buf, 0, buf.Length);
                                    if (n > 0) body = new string(buf, 0, n);
                                }
                            }
                        }
                    }
                    catch { }

                    if (code == 200)
                    {
                        bool isPaperdana;
                        if (TryParsePaperdanaJson(body, out isPaperdana) && isPaperdana)
                        {
                            return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.VerifiedPaperdana };
                        }
                        bool hasCfAccessMarker =
                            (body.IndexOf("cdn-cgi/access", StringComparison.OrdinalIgnoreCase) >= 0) ||
                            (body.IndexOf("cloudflareaccess.com", StringComparison.OrdinalIgnoreCase) >= 0 &&
                             body.IndexOf("Cloudflare Access", StringComparison.OrdinalIgnoreCase) >= 0);
                        if (hasCfAccessMarker)
                        {
                            return new RemoteServerProbeResult { Kind = RemoteServerProbeKind.AuthGate };
                        }
                    }

                    return new RemoteServerProbeResult
                    {
                        Kind = RemoteServerProbeKind.NotPaperdanaServer,
                        Message = "이 주소는 Paperdana 서버가 아닙니다. Paperdana가 실행 중인 주소를 입력해 주세요."
                    };
                }
            }

            return new RemoteServerProbeResult
            {
                Kind = RemoteServerProbeKind.NotPaperdanaServer,
                Message = "이 주소는 Paperdana 서버가 아닙니다."
            };
        }

        public static RemoteServerProbeResult ProbePaperdanaServer(string normalizedBaseUrl, string cookieHeader = null)
        {
            Uri baseUri;
            if (!Uri.TryCreate(normalizedBaseUrl, UriKind.Absolute, out baseUri))
            {
                return new RemoteServerProbeResult
                {
                    Kind = RemoteServerProbeKind.NotPaperdanaServer,
                    Message = "올바른 URL 형식이 아닙니다."
                };
            }

            string cleanBase = normalizedBaseUrl.TrimEnd('/');
            RemoteServerProbeResult verRes = ProbeSingleEndpoint(cleanBase + "/api/version", baseUri, cookieHeader);
            if (verRes.Kind == RemoteServerProbeKind.VerifiedPaperdana ||
                verRes.Kind == RemoteServerProbeKind.AuthGate ||
                verRes.Kind == RemoteServerProbeKind.HostNotAllowed ||
                verRes.Kind == RemoteServerProbeKind.Unreachable)
            {
                return verRes;
            }

            RemoteServerProbeResult pingRes = ProbeSingleEndpoint(cleanBase + "/api/system/ping", baseUri, cookieHeader);
            if (pingRes.Kind == RemoteServerProbeKind.VerifiedPaperdana ||
                pingRes.Kind == RemoteServerProbeKind.AuthGate ||
                pingRes.Kind == RemoteServerProbeKind.HostNotAllowed)
            {
                return pingRes;
            }
            return verRes;
        }
    }

    internal static class LauncherTypography
    {
        private static PrivateFontCollection _pfc;
        private static FontFamily _uiFamily;
        private static readonly List<IntPtr> _pinnedBuffers = new List<IntPtr>();
        private static bool _initialized;

        public static void Initialize()
        {
            if (_initialized) return;
            _initialized = true;
            try
            {
                _pfc = new PrivateFontCollection();
                bool loadedReg = LoadGzipFontResource("PaperdanaFontRegGz");
                LoadGzipFontResource("PaperdanaFontBoldGz");
                if (loadedReg && _pfc.Families != null && _pfc.Families.Length > 0)
                    _uiFamily = _pfc.Families[0];
            }
            catch
            {
                _uiFamily = null;
            }
        }

        private static bool LoadGzipFontResource(string resourceName)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream rawStream = asm.GetManifestResourceStream(resourceName))
            {
                if (rawStream == null) return false;
                using (var gz = new GZipStream(rawStream, CompressionMode.Decompress))
                using (var ms = new MemoryStream())
                {
                    gz.CopyTo(ms);
                    byte[] data = ms.ToArray();
                    if (data.Length == 0) return false;
                    IntPtr ptr = Marshal.AllocCoTaskMem(data.Length);
                    Marshal.Copy(data, 0, ptr, data.Length);
                    _pinnedBuffers.Add(ptr);
                    uint cFonts = 1;
                    NativeWin32.AddFontMemResourceEx(ptr, (uint)data.Length, IntPtr.Zero, ref cFonts);
                    _pfc.AddMemoryFont(ptr, data.Length);
                    return true;
                }
            }
        }

        public static Font Create(float sizePt, FontStyle style)
        {
            Initialize();
            if (_uiFamily != null)
            {
                try
                {
                    if (_uiFamily.IsStyleAvailable(style))
                        return new Font(_uiFamily, sizePt, style, GraphicsUnit.Point);
                    return new Font(_uiFamily, sizePt, FontStyle.Regular, GraphicsUnit.Point);
                }
                catch { }
            }
            return new Font("Malgun Gothic", sizePt, style, GraphicsUnit.Point);
        }
    }

    internal static class LauncherPalette
    {
        public static bool IsDark { get; private set; }
        public static Color BgPrimary { get; private set; }
        public static Color BgSecondary { get; private set; }
        public static Color BorderSubtle { get; private set; }
        public static Color BorderBtn { get; private set; }
        public static Color TextBright { get; private set; }
        public static Color TextMain { get; private set; }
        public static Color TextDim { get; private set; }
        public static Color AccentBlue { get; private set; }
        public static Color AccentBlueHover { get; private set; }
        public static Color AccentBlueDown { get; private set; }
        public static Color AccentBlueDisabled { get; private set; }
        public static Color BtnSecBg { get; private set; }
        public static Color BtnSecHover { get; private set; }
        public static Color BtnSecDown { get; private set; }
        public static Color DangerRed { get; private set; }

        public static bool DetectOsDarkTheme()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("AppsUseLightTheme");
                        if (val != null)
                            return Convert.ToInt32(val) == 0;
                    }
                }
            }
            catch { }
            return false;
        }

        public static void LoadFromHostConfig(string hostConfigDir)
        {
            bool isDark = DetectOsDarkTheme();
            try
            {
                if (!string.IsNullOrWhiteSpace(hostConfigDir))
                {
                    string prefsFile = Path.Combine(hostConfigDir, "host_display_prefs.json");
                    if (File.Exists(prefsFile))
                    {
                        string raw = File.ReadAllText(prefsFile, Encoding.UTF8);
                        var root = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                        if (root != null && root.ContainsKey("prefs"))
                        {
                            var prefs = root["prefs"] as Dictionary<string, object>;
                            object tObj;
                            if (prefs != null && prefs.TryGetValue("paperdana_theme", out tObj))
                            {
                                string tv = Convert.ToString(tObj ?? "");
                                if (string.Equals(tv, "dark", StringComparison.OrdinalIgnoreCase)) isDark = true;
                                else if (string.Equals(tv, "light", StringComparison.OrdinalIgnoreCase)) isDark = false;
                            }
                        }
                    }
                }
            }
            catch { }

            IsDark = isDark;

            // Paperdana Dana & Pepper - Latte Light / Dark tokens (tokens.css SSOT)
            if (isDark)
            {
                BgPrimary = Color.FromArgb(25, 21, 19);         // #191513
                BgSecondary = Color.FromArgb(35, 29, 26);       // #231d1a
                BorderSubtle = Color.FromArgb(60, 51, 45);      // #3c332d
                BorderBtn = Color.FromArgb(80, 69, 62);         // #50453e
                TextBright = Color.FromArgb(250, 245, 239);     // #faf5ef
                TextMain = Color.FromArgb(230, 220, 210);       // #e6dcd2
                TextDim = Color.FromArgb(179, 162, 147);        // #b3a293
                AccentBlue = Color.FromArgb(157, 112, 82);      // #9d7052 (Latte Dark Primary)
                AccentBlueHover = Color.FromArgb(178, 132, 100);// #b28464
                AccentBlueDown = Color.FromArgb(133, 92, 66);   // #855c42
                AccentBlueDisabled = Color.FromArgb(102, 76, 59);
                DangerRed = Color.FromArgb(217, 104, 96);       // #d96860
                BtnSecBg = Color.FromArgb(43, 36, 32);          // #2b2420
                BtnSecHover = Color.FromArgb(54, 45, 40);       // #362d28
                BtnSecDown = Color.FromArgb(30, 25, 22);        // #1e1916
            }
            else
            {
                BgPrimary = Color.FromArgb(253, 251, 248);      // #fdfbf8
                BgSecondary = Color.FromArgb(247, 242, 235);    // #f7f2eb
                BorderSubtle = Color.FromArgb(223, 213, 200);   // #dfd5c8
                BorderBtn = Color.FromArgb(204, 192, 176);      // #ccc0b0
                TextBright = Color.FromArgb(40, 31, 26);        // #281f1a
                TextMain = Color.FromArgb(71, 58, 49);          // #473a31
                TextDim = Color.FromArgb(115, 96, 82);          // #736052
                AccentBlue = Color.FromArgb(150, 107, 78);      // #966b4e (Latte Light Primary)
                AccentBlueHover = Color.FromArgb(127, 87, 62);  // #7f573e
                AccentBlueDown = Color.FromArgb(107, 71, 48);   // #6b4730
                AccentBlueDisabled = Color.FromArgb(203, 182, 166);
                DangerRed = Color.FromArgb(184, 74, 66);        // #b84a42
                BtnSecBg = Color.FromArgb(253, 251, 248);       // #fdfbf8
                BtnSecHover = Color.FromArgb(255, 255, 255);    // #ffffff
                BtnSecDown = Color.FromArgb(239, 231, 220);     // #efe7dc
            }
        }

        public static void ResolveSecondaryControlColors(
            bool enabled,
            bool hover,
            bool pressed,
            out Color fillColor,
            out Color borderColor,
            out Color contentColor)
        {
            if (IsDark)
            {
                if (!enabled)
                {
                    fillColor = Color.FromArgb(70, 38, 34, 30);
                    borderColor = Color.FromArgb(95, 92, 82, 72);
                    contentColor = TextDim;
                    return;
                }
                fillColor = pressed
                    ? Color.FromArgb(175, 20, 18, 16)
                    : (hover ? Color.FromArgb(165, 52, 46, 40) : Color.FromArgb(115, 38, 34, 30));
                borderColor = Color.FromArgb(hover || pressed ? 170 : 120, 145, 134, 122);
                contentColor = (hover || pressed) ? TextBright : TextMain;
                return;
            }

            if (!enabled)
            {
                fillColor = Color.FromArgb(80, 251, 249, 245);
                borderColor = Color.FromArgb(95, 168, 159, 147);
                contentColor = TextDim;
                return;
            }
            fillColor = pressed
                ? Color.FromArgb(155, 232, 224, 206)
                : (hover ? Color.FromArgb(195, 255, 255, 255) : Color.FromArgb(135, 251, 249, 245));
            borderColor = Color.FromArgb(hover || pressed ? 170 : 125, 160, 148, 130);
            contentColor = (hover || pressed) ? TextBright : TextMain;
        }

        public static GraphicsPath CreateRoundedRect(RectangleF r, float radius)
        {
            var path = new GraphicsPath();
            float d = Math.Max(1f, radius * 2f);
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal static class ThemePaletteHelper
    {
        public static Color ParseThemeColor(string hex, Color fallback)
        {
            try
            {
                if (!string.IsNullOrWhiteSpace(hex) && hex.StartsWith("#", StringComparison.Ordinal))
                    return ColorTranslator.FromHtml(hex.Trim());
            }
            catch { }
            return fallback;
        }

        public static Color ResolveCaptionColor(bool isDark, string style)
        {
            string st = (style ?? "latte").Trim().ToLowerInvariant();
            if (isDark)
            {
                if (st == "obsidian") return ColorTranslator.FromHtml("#12141c");
                if (st == "dana") return ColorTranslator.FromHtml("#1c1917");
                if (st == "solarized") return ColorTranslator.FromHtml("#073642");
                return ColorTranslator.FromHtml("#231d1a");
            }
            if (st == "clean") return ColorTranslator.FromHtml("#ffffff");
            if (st == "dana") return ColorTranslator.FromHtml("#f7f3e9");
            if (st == "solarized") return ColorTranslator.FromHtml("#eee8d5");
            return ColorTranslator.FromHtml("#f7f2eb");
        }

        public static Color ResolveTextColor(bool isDark, string style)
        {
            string st = (style ?? "latte").Trim().ToLowerInvariant();
            if (isDark)
            {
                if (st == "obsidian") return ColorTranslator.FromHtml("#f8fafc");
                if (st == "dana") return ColorTranslator.FromHtml("#fbf9f5");
                if (st == "solarized") return ColorTranslator.FromHtml("#eee8d5");
                return ColorTranslator.FromHtml("#faf5ef");
            }
            if (st == "clean") return ColorTranslator.FromHtml("#0f172a");
            if (st == "dana") return ColorTranslator.FromHtml("#1c1917");
            if (st == "solarized") return ColorTranslator.FromHtml("#073642");
            return ColorTranslator.FromHtml("#281f1a");
        }

        public static void ResolveInitialTitleTheme(string hostConfigDir, out bool isDark, out Color captionColor, out Color textColor)
        {
            string dummyStyle;
            ResolveInitialTitleTheme(hostConfigDir, out isDark, out captionColor, out textColor, out dummyStyle);
        }

        public static void ResolveInitialTitleTheme(string hostConfigDir, out bool isDark, out Color captionColor, out Color textColor, out string style)
        {
            isDark = false;
            style = "latte";
            try
            {
                string prefsFile = Path.Combine(hostConfigDir, "host_display_prefs.json");
                if (File.Exists(prefsFile))
                {
                    string raw = File.ReadAllText(prefsFile, Encoding.UTF8);
                    var root = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                    if (root != null && root.ContainsKey("prefs"))
                    {
                        var prefs = root["prefs"] as Dictionary<string, object>;
                        if (prefs != null)
                        {
                            object tObj;
                            if (prefs.TryGetValue("paperdana_theme", out tObj))
                                isDark = !string.Equals(Convert.ToString(tObj ?? ""), "light", StringComparison.OrdinalIgnoreCase);

                            string scopedKey = isDark ? "paperdana_theme_style_dark" : "paperdana_theme_style_light";
                            object sObj;
                            if (prefs.TryGetValue(scopedKey, out sObj) || prefs.TryGetValue("paperdana_theme_style", out sObj))
                                style = Convert.ToString(sObj ?? "latte");
                        }
                    }
                }
            }
            catch { }
            captionColor = ResolveCaptionColor(isDark, style);
            textColor = ResolveTextColor(isDark, style);
        }
    }

    internal sealed class LauncherSurfacePanel : Panel
    {
        public LauncherSurfacePanel()
        {
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );
            BackColor = Color.Transparent;
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            ConnectionTargetDialog.PaintParentSurface(this, e.Graphics);
        }
    }

    internal sealed class LauncherWordmarkBox : Control
    {
        private readonly Image _wordmark;

        public LauncherWordmarkBox(Image wordmark)
        {
            _wordmark = wordmark;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            BackColor = Color.Transparent;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            ConnectionTargetDialog.PaintParentSurface(this, g);
            if (_wordmark == null) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;

            float scale = Math.Min((float)Width / _wordmark.Width, (float)Height / _wordmark.Height);
            float drawW = _wordmark.Width * scale;
            float drawH = _wordmark.Height * scale;
            float drawX = (Width - drawW) / 2f;
            float drawY = (Height - drawH) / 2f;
            g.DrawImage(_wordmark, new RectangleF(drawX, drawY, drawW, drawH));
        }
    }

    internal sealed class LauncherButton : Control, IButtonControl
    {
        private readonly bool _primary;
        private bool _hover;
        private bool _pressed;
        private bool _isDefault;
        private DialogResult _dialogResult = DialogResult.None;

        public LauncherButton(bool primary)
        {
            _primary = primary;
            Cursor = Cursors.Hand;
            TabStop = true;
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.Selectable,
                true
            );
        }

        public DialogResult DialogResult
        {
            get { return _dialogResult; }
            set { _dialogResult = value; }
        }

        public void NotifyDefault(bool value)
        {
            if (_isDefault != value) { _isDefault = value; Invalidate(); }
        }

        public void PerformClick()
        {
            if (CanSelect && Enabled) OnClick(EventArgs.Empty);
        }

        protected override void OnTextChanged(EventArgs e) { Invalidate(); base.OnTextChanged(e); }
        protected override void OnEnabledChanged(EventArgs e)
        {
            if (!Enabled) { _hover = false; _pressed = false; }
            Cursor = Enabled ? Cursors.Hand : Cursors.Default;
            Invalidate();
            base.OnEnabledChanged(e);
        }
        protected override void OnMouseEnter(EventArgs e) { if (Enabled) { _hover = true; Invalidate(); } base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (Enabled && e.Button == MouseButtons.Left) { Focus(); _pressed = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { if (_pressed) { _pressed = false; Invalidate(); } base.OnMouseUp(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { _pressed = false; Invalidate(); base.OnLostFocus(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (Enabled && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return))
            {
                _pressed = true; Invalidate(); e.Handled = true;
            }
            base.OnKeyDown(e);
        }

        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (Enabled && _pressed && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return))
            {
                _pressed = false; Invalidate(); PerformClick(); e.Handled = true;
            }
            base.OnKeyUp(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;
            float radius = 6f * scale;

            ConnectionTargetDialog.PaintParentSurface(this, g);

            Color fillColor;
            Color textColor;
            Color borderColor = Color.Transparent;
            if (_primary)
            {
                if (!Enabled) fillColor = LauncherPalette.AccentBlueDisabled;
                else if (_pressed) fillColor = LauncherPalette.AccentBlueDown;
                else if (_hover) fillColor = LauncherPalette.AccentBlueHover;
                else fillColor = LauncherPalette.AccentBlue;
                textColor = Color.White;
            }
            else
            {
                LauncherPalette.ResolveSecondaryControlColors(Enabled, _hover, _pressed, out fillColor, out borderColor, out textColor);
                if (Enabled) textColor = LauncherPalette.TextBright;
            }

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            using (GraphicsPath path = LauncherPalette.CreateRoundedRect(rect, radius))
            using (var fill = new SolidBrush(fillColor))
            {
                g.FillPath(fill, path);
                if (borderColor != Color.Transparent)
                {
                    using (var pen = new Pen(borderColor, 1f))
                        g.DrawPath(pen, path);
                }
                if (Focused && ShowFocusCues && Enabled)
                {
                    var focusRect = new RectangleF(2.5f, 2.5f, Width - 5f, Height - 5f);
                    using (GraphicsPath fp = LauncherPalette.CreateRoundedRect(focusRect, Math.Max(2f, radius - 1.5f)))
                    using (var fpen = new Pen(_primary ? Color.FromArgb(180, 255, 255, 255) : LauncherPalette.AccentBlue, 1f))
                        g.DrawPath(fpen, fp);
                }
            }

            TextRenderer.DrawText(
                g,
                Text,
                Font,
                ClientRectangle,
                textColor,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding
            );
        }
    }

    internal sealed class LauncherCaptionCloseButton : Control
    {
        private bool _hover;
        private bool _pressed;

        public LauncherCaptionCloseButton()
        {
            TabStop = false;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { _pressed = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { if (_pressed) { _pressed = false; Invalidate(); } base.OnMouseUp(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;

            ConnectionTargetDialog.PaintParentSurface(this, g);
            Color glyph = LauncherPalette.TextMain;
            if (_hover || _pressed)
            {
                Color bg = _pressed ? Color.FromArgb(186, 40, 38) : Color.FromArgb(220, 50, 47);
                glyph = Color.White;
                using (var brush = new SolidBrush(bg))
                    g.FillRectangle(brush, ClientRectangle);
            }

            float cx = Width / 2f;
            float cy = Height / 2f;
            float r = 4.2f * scale;
            using (var pen = new Pen(glyph, Math.Max(1f, 1.15f * scale)))
            {
                g.DrawLine(pen, cx - r, cy - r, cx + r, cy + r);
                g.DrawLine(pen, cx + r, cy - r, cx - r, cy + r);
            }
        }
    }

    internal sealed class LauncherInputBox : Control
    {
        public readonly TextBox InnerBox;
        private bool _focused;

        public LauncherInputBox(Font font, string cueText, Color parentBg)
        {
            BackColor = parentBg;
            TabStop = false;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

            InnerBox = new TextBox
            {
                BorderStyle = BorderStyle.None,
                Font = font,
                BackColor = LauncherPalette.BgPrimary,
                ForeColor = LauncherPalette.TextBright
            };
            InnerBox.GotFocus += delegate { _focused = true; Invalidate(); };
            InnerBox.LostFocus += delegate { _focused = false; Invalidate(); };
            if (!string.IsNullOrEmpty(cueText))
            {
                InnerBox.HandleCreated += delegate
                {
                    try { NativeWin32.SendMessage(InnerBox.Handle, NativeWin32.EM_SETCUEBANNER, (IntPtr)1, cueText); } catch { }
                };
            }
            Controls.Add(InnerBox);
        }

        public override string Text
        {
            get { return InnerBox.Text; }
            set { InnerBox.Text = value ?? ""; }
        }

        public void SetCueText(string cueText)
        {
            try
            {
                if (InnerBox.IsHandleCreated)
                {
                    NativeWin32.SendMessage(InnerBox.Handle, NativeWin32.EM_SETCUEBANNER, (IntPtr)1, cueText ?? "");
                }
            }
            catch { }
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            InnerBox.Enabled = Enabled;
            InnerBox.BackColor = Enabled ? LauncherPalette.BgPrimary : LauncherPalette.BgSecondary;
            InnerBox.ForeColor = Enabled ? LauncherPalette.TextBright : LauncherPalette.TextDim;
            Invalidate();
            base.OnEnabledChanged(e);
        }

        protected override void OnLayout(LayoutEventArgs levent)
        {
            base.OnLayout(levent);
            float scale = DeviceDpiFallback();
            int padX = Math.Max(8, (int)Math.Round(10 * scale));
            int tbH = InnerBox.PreferredHeight;
            InnerBox.Bounds = new Rectangle(padX, Math.Max(2, (Height - tbH) / 2), Math.Max(20, Width - padX * 2), tbH);
        }

        private float DeviceDpiFallback()
        {
            try
            {
                using (Graphics g = CreateGraphics()) { return g.DpiX / 96f; }
            }
            catch { return 1f; }
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;
            float radius = 6f * scale;

            ConnectionTargetDialog.PaintParentSurface(this, g);

            Color fill = Enabled ? LauncherPalette.BgPrimary : LauncherPalette.BgSecondary;
            Color border = !Enabled ? LauncherPalette.BorderSubtle : (_focused ? LauncherPalette.AccentBlue : LauncherPalette.BorderBtn);

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            using (GraphicsPath path = LauncherPalette.CreateRoundedRect(rect, radius))
            using (var fillBrush = new SolidBrush(fill))
            using (var pen = new Pen(border, _focused ? Math.Max(1.2f, 1.35f * scale) : 1f))
            {
                g.FillPath(fillBrush, path);
                g.DrawPath(pen, path);
            }
        }
    }

    internal sealed class LauncherRadioOption : Control
    {
        private bool _checked;
        private bool _hover;

        public event EventHandler CheckedChanged;

        public bool Checked
        {
            get { return _checked; }
            set
            {
                if (_checked == value) return;
                _checked = value;
                Invalidate();
                if (CheckedChanged != null) CheckedChanged(this, EventArgs.Empty);
            }
        }

        public LauncherRadioOption(Font font, Color backColor)
        {
            Font = font;
            BackColor = backColor;
            Cursor = Cursors.Hand;
            TabStop = true;
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.Selectable,
                true
            );
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                Focus();
                Checked = true;
            }
            base.OnMouseDown(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return)
            {
                Checked = true;
                e.Handled = true;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;

            ConnectionTargetDialog.PaintParentSurface(this, g);

            float d = 16f * scale;
            float cy = Height / 2f;
            float cx = d / 2f + 1f;
            RectangleF outer = new RectangleF(cx - d / 2f, cy - d / 2f, d, d);

            Color ringColor = _checked ? LauncherPalette.AccentBlue : (_hover || Focused ? LauncherPalette.TextMain : LauncherPalette.BorderBtn);
            using (var fill = new SolidBrush(LauncherPalette.BgPrimary))
                g.FillEllipse(fill, outer);
            using (var pen = new Pen(ringColor, _checked ? Math.Max(1.4f, 1.6f * scale) : 1.15f))
                g.DrawEllipse(pen, outer);

            if (_checked)
            {
                float innerD = 8f * scale;
                RectangleF inner = new RectangleF(cx - innerD / 2f, cy - innerD / 2f, innerD, innerD);
                using (var dot = new SolidBrush(LauncherPalette.AccentBlue))
                    g.FillEllipse(dot, inner);
            }

            int textX = (int)Math.Ceiling(d + 10f * scale);
            Rectangle textRect = new Rectangle(textX, 0, Math.Max(20, Width - textX), Height);
            TextRenderer.DrawText(
                g,
                Text,
                Font,
                textRect,
                LauncherPalette.TextBright,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding
            );
        }
    }

    internal sealed class LauncherSelectBox : Control
    {
        private readonly List<ClientRemoteEntry> _entries;
        private readonly ContextMenu _menu;
        private bool _hover;

        public ClientRemoteEntry SelectedEntry { get; private set; }
        public event EventHandler<ClientRemoteEntry> ItemChosen;

        public LauncherSelectBox(Font font, Color parentBg, List<ClientRemoteEntry> entries)
        {
            Font = font;
            BackColor = parentBg;
            _entries = new List<ClientRemoteEntry>();
            _menu = new ContextMenu();
            Cursor = Cursors.Hand;
            TabStop = true;
            Text = "최근 접속 기록에서 선택";
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.Selectable,
                true
            );
            RefreshEntries(entries);
        }

        public void RefreshEntries(List<ClientRemoteEntry> entries)
        {
            _entries.Clear();
            _menu.MenuItems.Clear();
            SelectedEntry = null;
            if (entries != null)
            {
                foreach (ClientRemoteEntry entry in entries)
                {
                    if (entry == null || string.IsNullOrWhiteSpace(entry.Url)) continue;
                    ClientRemoteEntry captured = entry;
                    _entries.Add(captured);
                    string caption = string.IsNullOrWhiteSpace(captured.Label)
                        ? captured.Url
                        : string.Format("{0} ({1})", captured.Label, captured.Url);
                    var mi = new MenuItem(caption, delegate
                    {
                        SelectedEntry = captured;
                        Text = caption;
                        Invalidate();
                        if (ItemChosen != null) ItemChosen(this, captured);
                    });
                    _menu.MenuItems.Add(mi);
                }
            }
            Text = _entries.Count > 0 ? "최근 접속 기록에서 선택" : "저장된 최근 기록이 없습니다";
            Invalidate();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _menu != null)
            {
                try { _menu.Dispose(); } catch { }
            }
            base.Dispose(disposing);
        }

        protected override void OnMouseEnter(EventArgs e) { if (Enabled) { _hover = true; Invalidate(); } base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnEnabledChanged(EventArgs e)
        {
            if (!Enabled) _hover = false;
            Cursor = Enabled ? Cursors.Hand : Cursors.Default;
            Invalidate();
            base.OnEnabledChanged(e);
        }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (Enabled && e.Button == MouseButtons.Left && _entries.Count > 0)
            {
                Focus();
                _menu.Show(this, new Point(0, Height));
            }
            base.OnMouseDown(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (Enabled && _entries.Count > 0 && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return || e.KeyCode == Keys.Down))
            {
                _menu.Show(this, new Point(0, Height));
                e.Handled = true;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;
            float radius = 6f * scale;

            ConnectionTargetDialog.PaintParentSurface(this, g);

            Color fill;
            Color border;
            Color unusedText;
            LauncherPalette.ResolveSecondaryControlColors(Enabled, _hover, false, out fill, out border, out unusedText);
            if (Enabled && Focused) border = LauncherPalette.AccentBlue;
            Color textColor = !Enabled ? LauncherPalette.TextDim : (Text == "최근 접속 기록에서 선택" ? LauncherPalette.TextDim : LauncherPalette.TextBright);

            RectangleF rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            using (GraphicsPath path = LauncherPalette.CreateRoundedRect(rect, radius))
            using (var fillBrush = new SolidBrush(fill))
            using (var pen = new Pen(border, Focused ? Math.Max(1.2f, 1.35f * scale) : 1f))
            {
                g.FillPath(fillBrush, path);
                g.DrawPath(pen, path);
            }

            int padX = Math.Max(8, (int)Math.Round(10 * scale));
            int rightReserve = Math.Max(24, (int)Math.Round(28 * scale));
            Rectangle textRect = new Rectangle(padX, 0, Math.Max(20, Width - padX - rightReserve), Height);
            TextRenderer.DrawText(
                g,
                Text,
                Font,
                textRect,
                textColor,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding
            );

            float cx = Width - (rightReserve / 2f) - 1f;
            float cy = Height / 2f;
            float dx = 4.2f * scale;
            float dy = 2.4f * scale;
            using (var chevPen = new Pen(Enabled ? LauncherPalette.TextDim : LauncherPalette.BorderBtn, Math.Max(1.2f, 1.5f * scale)))
            {
                chevPen.StartCap = LineCap.Round;
                chevPen.EndCap = LineCap.Round;
                chevPen.LineJoin = LineJoin.Round;
                g.DrawLines(chevPen, new[]
                {
                    new PointF(cx - dx, cy - dy / 2f),
                    new PointF(cx, cy + dy),
                    new PointF(cx + dx, cy - dy / 2f)
                });
            }
        }
    }

    internal sealed class ConnectionTargetDialog : Form
    {
        private readonly string _hostConfigDir;
        private readonly LauncherRadioOption _rbLocal;
        private readonly LauncherRadioOption _rbRemote;
        private readonly LauncherSelectBox _selectRecent;
        private readonly LauncherButton _btnDeleteRecent;
        private readonly LauncherInputBox _inputUrl;
        private readonly LauncherInputBox _inputLabel;
        private readonly LauncherInputBox _inputKey;
        private readonly LauncherButton _btnToggleKey;
        private readonly LauncherButton _btnClearKey;
        private readonly LauncherButton _btnApply;
        private readonly Label _lblError;
        private readonly ClientTargetConfig _workingCfg;
        private bool _clearKeyRequested;
        private readonly Image _wordmarkImage;
        private readonly Image _bgTextureImage;
        private bool _hasNativeWin11Border;

        internal bool PaintSurfaceBackground(Graphics g, Control target)
        {
            if (_bgTextureImage == null) return false;
            int cw = ClientSize.Width;
            int ch = ClientSize.Height;
            if (cw <= 0 || ch <= 0 || _bgTextureImage.Width <= 0 || _bgTextureImage.Height <= 0)
                return false;

            Point offset = Point.Empty;
            Control cur = target;
            while (cur != null && cur != this)
            {
                offset.Offset(cur.Left, cur.Top);
                cur = cur.Parent;
            }

            float scale = Math.Max((float)cw / _bgTextureImage.Width, (float)ch / _bgTextureImage.Height);
            float drawW = _bgTextureImage.Width * scale;
            float drawH = _bgTextureImage.Height * scale;
            float drawX = ((cw - drawW) / 2f) - offset.X;
            float drawY = ((ch - drawH) / 2f) - offset.Y;

            var oldInterp = g.InterpolationMode;
            g.InterpolationMode = InterpolationMode.HighQualityBilinear;
            g.DrawImage(_bgTextureImage, new RectangleF(drawX, drawY, drawW, drawH));
            g.InterpolationMode = oldInterp;
            return true;
        }

        internal static void PaintParentSurface(Control ctrl, Graphics g)
        {
            var form = ctrl.FindForm() as ConnectionTargetDialog;
            if (form != null && form.PaintSurfaceBackground(g, ctrl))
                return;
            using (var bg = new SolidBrush(LauncherPalette.BgSecondary))
            {
                g.FillRectangle(bg, ctrl.ClientRectangle);
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            if (!PaintSurfaceBackground(e.Graphics, this))
                base.OnPaintBackground(e);
        }

        public ClientTargetConfig ResultConfig { get; private set; }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x00020000;
                return cp;
            }
        }

        private static Image LoadEmbeddedImage(string resourceName)
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream stream = asm.GetManifestResourceStream(resourceName))
                {
                    if (stream != null) return Image.FromStream(stream);
                }
            }
            catch { }
            return null;
        }

        private void BeginWindowDrag(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                NativeWin32.ReleaseCapture();
                NativeWin32.SendMessage(Handle, 0x00A1, (IntPtr)0x0002, IntPtr.Zero);
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int dummy = LauncherPalette.IsDark ? 1 : 0;
            try { NativeWin32.DwmSetWindowAttribute(Handle, 20, ref dummy, Marshal.SizeOf(typeof(int))); } catch { }
            _hasNativeWin11Border = NativeWin32.ApplyRoundedDialogFrame(Handle, LauncherPalette.BorderSubtle);
            if (!_hasNativeWin11Border) Padding = new Padding(1);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            if (!_hasNativeWin11Border)
            {
                using (var pen = new Pen(LauncherPalette.BorderSubtle, 1f))
                    e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
            }
        }

        public ConnectionTargetDialog(string hostConfigDir, ClientTargetConfig currentCfg)
        {
            _hostConfigDir = hostConfigDir;
            LauncherPalette.LoadFromHostConfig(hostConfigDir);
            _workingCfg = new ClientTargetConfig
            {
                Mode = currentCfg != null ? currentCfg.Mode : "local",
                RemoteUrl = currentCfg != null ? currentCfg.RemoteUrl : "",
                RemoteLabel = currentCfg != null ? currentCfg.RemoteLabel : "",
                RecentRemotes = currentCfg != null ? new List<ClientRemoteEntry>(currentCfg.RecentRemotes) : new List<ClientRemoteEntry>()
            };
            _wordmarkImage = LoadEmbeddedImage(LauncherPalette.IsDark ? "PaperdanaWordmarkDark" : "PaperdanaWordmark")
                ?? LoadEmbeddedImage("PaperdanaWordmark");
            _bgTextureImage = LoadEmbeddedImage(LauncherPalette.IsDark ? "PaperdanaSetupBgDark" : "PaperdanaSetupBgLight");

            float dpiScale = 1f;
            using (Graphics g = CreateGraphics()) { dpiScale = Math.Max(1f, g.DpiX / 96f); }
            Func<int, int> S = delegate(int px) { return (int)Math.Round(px * dpiScale); };

            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );

            SuspendLayout();
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            Text = "서버 연결 설정";
            BackColor = LauncherPalette.BgSecondary;
            ForeColor = LauncherPalette.TextBright;
            Font = LauncherTypography.Create(9.5F, FontStyle.Regular);

            try
            {
                Icon preferred = NativeWin32.CreatePreferredAppIcon();
                if (preferred != null) Icon = preferred;
            }
            catch { }

            int formW = S(464);
            int marginX = S(32);
            int contentW = formW - marginX * 2;
            int titleBarH = S(30);
            int headerH = S(86);

            var titleBar = new LauncherSurfacePanel
            {
                Location = new Point(0, 0),
                Size = new Size(formW, titleBarH)
            };
            titleBar.MouseDown += BeginWindowDrag;

            var btnWinClose = new LauncherCaptionCloseButton
            {
                Size = new Size(S(42), titleBarH),
                Location = new Point(formW - S(42), 0)
            };
            btnWinClose.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };
            titleBar.Controls.Add(btnWinClose);
            Controls.Add(titleBar);

            var headerPanel = new LauncherSurfacePanel
            {
                Location = new Point(0, titleBarH),
                Size = new Size(formW, headerH)
            };
            headerPanel.MouseDown += BeginWindowDrag;
            headerPanel.Paint += delegate(object s, PaintEventArgs ev)
            {
                using (var pen = new Pen(LauncherPalette.BorderSubtle, 1f))
                    ev.Graphics.DrawLine(pen, marginX, headerPanel.Height - 1, formW - marginX, headerPanel.Height - 1);
            };

            if (_wordmarkImage != null)
            {
                int wmH = S(34);
                int wmW = Math.Max(S(140), (int)Math.Ceiling((double)wmH * _wordmarkImage.Width / _wordmarkImage.Height));
                var wmBox = new LauncherWordmarkBox(_wordmarkImage)
                {
                    Location = new Point((formW - wmW) / 2, S(10)),
                    Size = new Size(wmW, wmH)
                };
                wmBox.MouseDown += BeginWindowDrag;
                headerPanel.Controls.Add(wmBox);
            }
            else
            {
                var brandLbl = new Label
                {
                    Text = "Paperdana",
                    Font = LauncherTypography.Create(17.0F, FontStyle.Bold),
                    ForeColor = LauncherPalette.AccentBlue,
                    BackColor = Color.Transparent,
                    TextAlign = ContentAlignment.MiddleCenter,
                    Location = new Point(marginX, S(8)),
                    Size = new Size(contentW, S(34))
                };
                brandLbl.MouseDown += BeginWindowDrag;
                headerPanel.Controls.Add(brandLbl);
            }

            var subLbl = new Label
            {
                Text = "서버 연결 설정",
                Font = LauncherTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = LauncherPalette.TextDim,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleCenter,
                Location = new Point(marginX, S(50)),
                Size = new Size(contentW, S(22))
            };
            subLbl.MouseDown += BeginWindowDrag;
            headerPanel.Controls.Add(subLbl);
            Controls.Add(headerPanel);

            int y = titleBarH + headerH + S(22);

            Font boldFont = LauncherTypography.Create(10.0F, FontStyle.Bold);
            Font regFont = LauncherTypography.Create(9.5F, FontStyle.Regular);
            Font smallFont = LauncherTypography.Create(8.75F, FontStyle.Regular);

            int optH = S(28);
            _rbLocal = new LauncherRadioOption(regFont, LauncherPalette.BgSecondary)
            {
                Text = "내 PC 로컬 서재",
                Checked = (_workingCfg.Mode != "remote"),
                Location = new Point(marginX, y),
                Size = new Size(contentW, optH)
            };
            Controls.Add(_rbLocal);
            y += optH + S(4);

            _rbRemote = new LauncherRadioOption(regFont, LauncherPalette.BgSecondary)
            {
                Text = "원격 서버 접속",
                Checked = (_workingCfg.Mode == "remote"),
                Location = new Point(marginX, y),
                Size = new Size(contentW, optH)
            };
            Controls.Add(_rbRemote);

            _rbLocal.CheckedChanged += delegate
            {
                if (_rbLocal.Checked) _rbRemote.Checked = false;
            };
            _rbRemote.CheckedChanged += delegate
            {
                if (_rbRemote.Checked) _rbLocal.Checked = false;
            };
            y += optH + S(16);

            var lblUrl = new Label
            {
                Text = "서버 주소",
                Font = boldFont,
                ForeColor = LauncherPalette.TextBright,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(marginX, y)
            };
            Controls.Add(lblUrl);
            y += Math.Max(S(24), lblUrl.PreferredHeight + S(6));

            _inputUrl = new LauncherInputBox(
                regFont,
                "https://paperdana.example.org 또는 http://192.168.0.10:8282",
                LauncherPalette.BgSecondary
            );
            int inputH = Math.Max(S(36), _inputUrl.InnerBox.PreferredHeight + S(16));
            _inputUrl.Location = new Point(marginX, y);
            _inputUrl.Size = new Size(contentW, inputH);
            _inputUrl.Text = _workingCfg.RemoteUrl ?? "";
            Controls.Add(_inputUrl);
            y += inputH + S(16);

            var lblAlias = new Label
            {
                Text = "서버 별칭 (선택)",
                Font = boldFont,
                ForeColor = LauncherPalette.TextBright,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(marginX, y)
            };
            Controls.Add(lblAlias);
            y += Math.Max(S(24), lblAlias.PreferredHeight + S(6));

            _inputLabel = new LauncherInputBox(regFont, "예: 연구실 PC", LauncherPalette.BgSecondary);
            _inputLabel.Location = new Point(marginX, y);
            _inputLabel.Size = new Size(contentW, inputH);
            _inputLabel.Text = _workingCfg.RemoteLabel ?? "";
            Controls.Add(_inputLabel);
            y += inputH + S(14);

            var lblKey = new Label
            {
                Text = "접속 키 (선택)",
                Font = boldFont,
                ForeColor = LauncherPalette.TextBright,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(marginX, y)
            };
            Controls.Add(lblKey);
            y += Math.Max(S(24), lblKey.PreferredHeight + S(6));

            int keyGap = S(6);
            int keyToggleW = S(54);
            int keyClearW = S(62);
            int keyInputW = Math.Max(S(140), contentW - keyToggleW - keyClearW - keyGap * 2);
            bool initialHasSavedKey = ClientRemoteKeyStore.HasKey(_hostConfigDir, _workingCfg.RemoteUrl);

            _inputKey = new LauncherInputBox(
                regFont,
                initialHasSavedKey ? "저장된 접속 키 있음 (변경 시 입력)" : "미입력 시 접속 후 직접 입력",
                LauncherPalette.BgSecondary
            );
            _inputKey.InnerBox.UseSystemPasswordChar = true;
            _inputKey.Location = new Point(marginX, y);
            _inputKey.Size = new Size(keyInputW, inputH);
            Controls.Add(_inputKey);

            _btnToggleKey = new LauncherButton(false)
            {
                Text = "표시",
                Font = smallFont,
                Location = new Point(marginX + keyInputW + keyGap, y),
                Size = new Size(keyToggleW, inputH)
            };
            _btnToggleKey.Click += delegate
            {
                bool masked = _inputKey.InnerBox.UseSystemPasswordChar;
                _inputKey.InnerBox.UseSystemPasswordChar = !masked;
                _btnToggleKey.Text = masked ? "숨김" : "표시";
            };
            Controls.Add(_btnToggleKey);

            _btnClearKey = new LauncherButton(false)
            {
                Text = "지우기",
                Font = smallFont,
                Location = new Point(marginX + keyInputW + keyGap + keyToggleW + keyGap, y),
                Size = new Size(keyClearW, inputH),
                Enabled = initialHasSavedKey
            };
            _btnClearKey.Click += delegate
            {
                _clearKeyRequested = true;
                _inputKey.Text = "";
                _inputKey.SetCueText("저장된 접속 키가 삭제됩니다");
                _btnClearKey.Enabled = false;
            };
            Controls.Add(_btnClearKey);

            Action refreshKeyHintForUrl = delegate
            {
                _clearKeyRequested = false;
                bool hasSaved = ClientRemoteKeyStore.HasKey(_hostConfigDir, _inputUrl.Text);
                _inputKey.SetCueText(hasSaved ? "저장된 접속 키 있음 (변경 시 입력)" : "미입력 시 접속 후 직접 입력");
                _btnClearKey.Enabled = _rbRemote.Checked && (hasSaved || !string.IsNullOrEmpty(_inputKey.Text));
            };
            _inputUrl.InnerBox.TextChanged += delegate { refreshKeyHintForUrl(); };
            _inputKey.InnerBox.TextChanged += delegate
            {
                if (!string.IsNullOrEmpty(_inputKey.Text)) _clearKeyRequested = false;
                bool hasSaved = ClientRemoteKeyStore.HasKey(_hostConfigDir, _inputUrl.Text);
                _btnClearKey.Enabled = _rbRemote.Checked && (hasSaved || !string.IsNullOrEmpty(_inputKey.Text));
            };
            y += inputH + S(14);

            Label lblRecent = null;
            if (_workingCfg.RecentRemotes.Count > 0)
            {
                lblRecent = new Label
                {
                    Text = "최근 기록",
                    Font = boldFont,
                    ForeColor = LauncherPalette.TextBright,
                    BackColor = Color.Transparent,
                    AutoSize = true,
                    Location = new Point(marginX, y)
                };
                Controls.Add(lblRecent);
                y += Math.Max(S(24), lblRecent.PreferredHeight + S(6));

                int delRecentW = S(38);
                int recentGap = S(6);
                _selectRecent = new LauncherSelectBox(regFont, LauncherPalette.BgSecondary, _workingCfg.RecentRemotes)
                {
                    Location = new Point(marginX, y),
                    Size = new Size(contentW - delRecentW - recentGap, inputH)
                };
                _btnDeleteRecent = new LauncherButton(false)
                {
                    Text = "×",
                    Font = boldFont,
                    Location = new Point(marginX + contentW - delRecentW, y),
                    Size = new Size(delRecentW, inputH),
                    Enabled = false
                };

                Action syncDeleteRecentBtn = delegate
                {
                    bool remoteOn = _rbRemote.Checked;
                    string curUrl = (_inputUrl.Text ?? "").Trim().TrimEnd('/');
                    bool matchesRecent = false;
                    if (_selectRecent.SelectedEntry != null)
                    {
                        matchesRecent = true;
                    }
                    else if (!string.IsNullOrEmpty(curUrl))
                    {
                        foreach (var r in _workingCfg.RecentRemotes)
                        {
                            if (r != null && string.Equals((r.Url ?? "").Trim().TrimEnd('/'), curUrl, StringComparison.OrdinalIgnoreCase))
                            {
                                matchesRecent = true;
                                break;
                            }
                        }
                    }
                    _btnDeleteRecent.Enabled = remoteOn && _workingCfg.RecentRemotes.Count > 0 && matchesRecent;
                };

                _selectRecent.ItemChosen += delegate(object s, ClientRemoteEntry chosen)
                {
                    _rbRemote.Checked = true;
                    _inputUrl.Text = chosen.Url ?? "";
                    _inputLabel.Text = chosen.Label ?? "";
                    _inputKey.Text = "";
                    refreshKeyHintForUrl();
                    syncDeleteRecentBtn();
                };
                _inputUrl.InnerBox.TextChanged += delegate { syncDeleteRecentBtn(); };

                _btnDeleteRecent.Click += delegate
                {
                    string targetUrl = (_selectRecent.SelectedEntry != null && !string.IsNullOrWhiteSpace(_selectRecent.SelectedEntry.Url))
                        ? _selectRecent.SelectedEntry.Url
                        : (_inputUrl.Text ?? "").Trim();
                    if (string.IsNullOrWhiteSpace(targetUrl)) return;

                    ClientTargetStore.RemoveRecentRemote(_hostConfigDir, targetUrl);
                    string cleanTarget = targetUrl.Trim().TrimEnd('/');
                    _workingCfg.RecentRemotes.RemoveAll(r =>
                        r != null && string.Equals((r.Url ?? "").Trim().TrimEnd('/'), cleanTarget, StringComparison.OrdinalIgnoreCase));
                    _selectRecent.RefreshEntries(_workingCfg.RecentRemotes);
                    if (string.Equals((_inputUrl.Text ?? "").Trim().TrimEnd('/'), cleanTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        _inputUrl.Text = "";
                        _inputLabel.Text = "";
                        _inputKey.Text = "";
                    }
                    refreshKeyHintForUrl();
                    syncDeleteRecentBtn();
                };

                Controls.Add(_selectRecent);
                Controls.Add(_btnDeleteRecent);
                syncDeleteRecentBtn();
                y += inputH + S(12);
            }

            _lblError = new Label
            {
                Text = "",
                Font = smallFont,
                ForeColor = LauncherPalette.DangerRed,
                BackColor = Color.Transparent,
                AutoEllipsis = true,
                Location = new Point(marginX, y),
                Size = new Size(contentW, S(34))
            };
            Controls.Add(_lblError);
            y += S(38);

            int btnH = S(40);
            int btnGap = S(10);
            int cancelW = S(96);
            int applyW = contentW - cancelW - btnGap;

            var btnCancel = new LauncherButton(false)
            {
                Text = "취소",
                Font = regFont,
                Size = new Size(cancelW, btnH),
                Location = new Point(marginX, y),
                DialogResult = DialogResult.Cancel
            };
            btnCancel.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };

            _btnApply = new LauncherButton(true)
            {
                Text = "적용 및 연결",
                Font = LauncherTypography.Create(10.5F, FontStyle.Bold),
                Size = new Size(applyW, btnH),
                Location = new Point(marginX + cancelW + btnGap, y)
            };
            _btnApply.Click += OnApplyClicked;

            Controls.Add(btnCancel);
            Controls.Add(_btnApply);
            AcceptButton = _btnApply;
            CancelButton = btnCancel;

            ClientSize = new Size(formW, y + btnH + S(26));
            ResumeLayout(false);
            PerformLayout();

            EventHandler syncEnabled = delegate
            {
                bool remoteOn = _rbRemote.Checked;
                Color fieldLabelColor = remoteOn ? LauncherPalette.TextBright : LauncherPalette.TextDim;
                lblUrl.ForeColor = fieldLabelColor;
                lblAlias.ForeColor = fieldLabelColor;
                lblKey.ForeColor = fieldLabelColor;
                if (lblRecent != null) lblRecent.ForeColor = fieldLabelColor;
                _inputUrl.Enabled = remoteOn;
                _inputLabel.Enabled = remoteOn;
                _inputKey.Enabled = remoteOn;
                _btnToggleKey.Enabled = remoteOn;
                bool hasSaved = ClientRemoteKeyStore.HasKey(_hostConfigDir, _inputUrl.Text);
                _btnClearKey.Enabled = remoteOn && (hasSaved || !string.IsNullOrEmpty(_inputKey.Text));
                if (_selectRecent != null) _selectRecent.Enabled = remoteOn && _workingCfg.RecentRemotes.Count > 0;
                if (_btnDeleteRecent != null) _btnDeleteRecent.Enabled = remoteOn && _workingCfg.RecentRemotes.Count > 0 && (_selectRecent != null && _selectRecent.SelectedEntry != null);
                _btnApply.Text = remoteOn ? "적용 및 연결" : "로컬 서재로 전환";
                _lblError.Text = "";
            };
            _rbLocal.CheckedChanged += syncEnabled;
            _rbRemote.CheckedChanged += syncEnabled;
            syncEnabled(this, EventArgs.Empty);

            FormClosed += delegate
            {
                if (_wordmarkImage != null) _wordmarkImage.Dispose();
                if (_bgTextureImage != null) _bgTextureImage.Dispose();
            };
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape)
            {
                DialogResult = DialogResult.Cancel;
                Close();
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        private bool _isProbingRemote = false;

        private async void OnApplyClicked(object sender, EventArgs e)
        {
            if (_isProbingRemote) return;
            _lblError.Text = "";
            if (_rbLocal.Checked)
            {
                _workingCfg.Mode = "local";
                ResultConfig = _workingCfg;
                DialogResult = DialogResult.OK;
                Close();
                return;
            }

            string normalized;
            bool needsHttpWarn;
            string err;
            if (!ClientTargetStore.TryNormalizeRemoteUrl(_inputUrl.Text, out normalized, out needsHttpWarn, out err))
            {
                _lblError.Text = err;
                _inputUrl.InnerBox.Focus();
                return;
            }

            if (needsHttpWarn)
            {
                DialogResult warnAns = MessageBox.Show(
                    this,
                    "외부 인터넷 주소에 암호화되지 않은 HTTP로 연결하려고 합니다.\n" +
                    "HTTPS 연결을 권장합니다. 그래도 계속할까요?",
                    "Paperdana 보안 확인",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning
                );
                if (warnAns != DialogResult.Yes)
                {
                    _inputUrl.InnerBox.Focus();
                    return;
                }
            }

            _isProbingRemote = true;
            _btnApply.Enabled = false;
            _btnApply.Text = "서버 확인 중...";
            _lblError.Text = "";

            RemoteServerProbeResult probe = null;
            try
            {
                probe = await System.Threading.Tasks.Task.Run(delegate
                {
                    return RemoteServerVerifier.ProbePaperdanaServer(normalized);
                });
            }
            catch
            {
                probe = new RemoteServerProbeResult
                {
                    Kind = RemoteServerProbeKind.Unreachable,
                    Message = "서버에 연결할 수 없습니다."
                };
            }
            finally
            {
                _isProbingRemote = false;
                if (!IsDisposed && !Disposing)
                {
                    _btnApply.Enabled = true;
                    _btnApply.Text = _rbRemote.Checked ? "적용 및 연결" : "로컬 서재로 전환";
                }
            }

            if (IsDisposed || Disposing) return;

            if (probe.Kind == RemoteServerProbeKind.NotPaperdanaServer ||
                probe.Kind == RemoteServerProbeKind.HostNotAllowed)
            {
                _lblError.Text = probe.Message;
                _inputUrl.InnerBox.Focus();
                return;
            }

            if (probe.Kind == RemoteServerProbeKind.Unreachable)
            {
                DialogResult offlineAns = MessageBox.Show(
                    this,
                    "입력한 서버에 지금 연결할 수 없습니다. (꺼져 있거나 네트워크 오류)\n" +
                    "그래도 이 주소를 저장하고 연결을 시도할까요?",
                    "Paperdana 서버 확인",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question
                );
                if (offlineAns != DialogResult.Yes)
                {
                    _inputUrl.InnerBox.Focus();
                    return;
                }
            }

            _workingCfg.Mode = "remote";
            _workingCfg.RemoteUrl = normalized;
            _workingCfg.RemoteLabel = (_inputLabel.Text ?? "").Trim();
            string typedKey = (_inputKey.Text ?? "").Trim();
            if (!string.IsNullOrEmpty(typedKey))
            {
                ClientRemoteKeyStore.SaveKey(_hostConfigDir, normalized, typedKey);
            }
            else if (_clearKeyRequested)
            {
                ClientRemoteKeyStore.DeleteKey(_hostConfigDir, normalized);
            }
            ResultConfig = _workingCfg;
            DialogResult = DialogResult.OK;
            Close();
        }
    }

    internal sealed class AuthPopupForm : Form
    {
        private readonly WebView2 _popupWebView;
        private readonly Uri _targetBaseUri;
        private readonly Action<string> _onAuthenticatedReturn;

        public AuthPopupForm(CoreWebView2Environment env, Uri targetBaseUri, Color bgColor, Action<string> onAuthenticatedReturn)
        {
            _targetBaseUri = targetBaseUri;
            _onAuthenticatedReturn = onAuthenticatedReturn;

            Text = "Paperdana 인증";
            Size = new Size(560, 720);
            StartPosition = FormStartPosition.CenterParent;
            BackColor = bgColor;
            try
            {
                Icon preferred = NativeWin32.CreatePreferredAppIcon();
                if (preferred != null) Icon = preferred;
            }
            catch { }

            _popupWebView = new WebView2();
            _popupWebView.Dock = DockStyle.Fill;
            _popupWebView.DefaultBackgroundColor = bgColor;
            Controls.Add(_popupWebView);
        }

        public WebView2 WebViewControl { get { return _popupWebView; } }

        public async System.Threading.Tasks.Task<CoreWebView2> InitPopupCoreAsync(CoreWebView2Environment env)
        {
            await _popupWebView.EnsureCoreWebView2Async(env);
            CoreWebView2 core = _popupWebView.CoreWebView2;
            core.WindowCloseRequested += delegate { try { Close(); } catch { } };
            core.NavigationCompleted += delegate
            {
                try
                {
                    string src = core.Source ?? "";
                    Uri u;
                    if (Uri.TryCreate(src, UriKind.Absolute, out u) &&
                        PaperdanaWebViewForm.IsActiveTargetOrigin(src, _targetBaseUri) &&
                        !u.AbsolutePath.StartsWith("/cdn-cgi/access", StringComparison.OrdinalIgnoreCase))
                    {
                        if (_onAuthenticatedReturn != null) _onAuthenticatedReturn(src);
                        Close();
                    }
                }
                catch { }
            };
            return core;
        }
    }

    internal enum ActiveTasksCloseChoice
    {
        Cancel,
        HideToTray,
        ForceExit
    }

    internal sealed class ActiveTasksCloseDialog : Form
    {
        public ActiveTasksCloseChoice Choice { get; private set; }

        public ActiveTasksCloseDialog(string hostConfigDir, List<string> taskLabels)
        {
            Choice = ActiveTasksCloseChoice.Cancel;
            LauncherPalette.LoadFromHostConfig(hostConfigDir);

            Text = "Paperdana 종료 확인";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            BackColor = LauncherPalette.BgSecondary;
            ForeColor = LauncherPalette.TextMain;
            Font = new Font("Malgun Gothic", 9.5f, FontStyle.Regular);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(460, 232);

            try
            {
                Icon preferred = NativeWin32.CreatePreferredAppIcon();
                if (preferred != null) Icon = preferred;
            }
            catch { }

            HandleCreated += delegate
            {
                try
                {
                    NativeWin32.ApplyTitleBarTheme(Handle, LauncherPalette.IsDark, LauncherPalette.BgSecondary, LauncherPalette.TextBright);
                }
                catch { }
            };

            var lblTitle = new Label
            {
                Text = "진행 중인 작업이 있습니다",
                Font = new Font("Malgun Gothic", 11.5f, FontStyle.Bold),
                ForeColor = LauncherPalette.TextBright,
                BackColor = Color.Transparent,
                AutoSize = false,
                Bounds = new Rectangle(24, 22, 412, 26)
            };

            var sb = new StringBuilder();
            sb.AppendLine("앱을 완전히 종료하면 진행 중인 작업이 중단됩니다.");
            sb.AppendLine();
            int shown = 0;
            if (taskLabels != null)
            {
                foreach (string t in taskLabels)
                {
                    if (string.IsNullOrWhiteSpace(t)) continue;
                    if (shown >= 4)
                    {
                        sb.AppendFormat("• 외 {0}건\r\n", taskLabels.Count - shown);
                        break;
                    }
                    sb.AppendFormat("• {0}\r\n", t.Trim());
                    shown++;
                }
            }
            if (shown == 0)
            {
                sb.AppendLine("• 백그라운드 작업");
            }

            var lblBody = new Label
            {
                Text = sb.ToString().TrimEnd(),
                Font = new Font("Malgun Gothic", 9.25f, FontStyle.Regular),
                ForeColor = LauncherPalette.TextMain,
                BackColor = Color.Transparent,
                AutoSize = false,
                Bounds = new Rectangle(24, 56, 412, 108)
            };

            var btnHide = new LauncherButton(true)
            {
                Text = "트레이로 숨기기",
                Font = new Font("Malgun Gothic", 9.25f, FontStyle.Bold),
                Bounds = new Rectangle(24, 178, 152, 34)
            };
            btnHide.Click += delegate
            {
                Choice = ActiveTasksCloseChoice.HideToTray;
                DialogResult = DialogResult.Yes;
                Close();
            };

            var btnForce = new LauncherButton(false)
            {
                Text = "강제 종료",
                Font = new Font("Malgun Gothic", 9.25f, FontStyle.Regular),
                Bounds = new Rectangle(186, 178, 120, 34)
            };
            btnForce.Click += delegate
            {
                Choice = ActiveTasksCloseChoice.ForceExit;
                DialogResult = DialogResult.No;
                Close();
            };

            var btnCancel = new LauncherButton(false)
            {
                Text = "취소",
                Font = new Font("Malgun Gothic", 9.25f, FontStyle.Regular),
                Bounds = new Rectangle(316, 178, 120, 34)
            };
            btnCancel.Click += delegate
            {
                Choice = ActiveTasksCloseChoice.Cancel;
                DialogResult = DialogResult.Cancel;
                Close();
            };

            Controls.Add(lblTitle);
            Controls.Add(lblBody);
            Controls.Add(btnHide);
            Controls.Add(btnForce);
            Controls.Add(btnCancel);

            AcceptButton = btnHide;
            CancelButton = btnCancel;
        }
    }

    internal sealed class PaperdanaWebViewForm : Form
    {
        private readonly string _initialUrl;
        private readonly Uri _baseUri;
        private readonly string _hostConfigDir;
        private readonly string _userDataFolder;
        private readonly string _boundsPath;
        private readonly bool _isMainWindow;
        private readonly bool _isRemoteMode;
        private readonly string _remoteLabel;
        private readonly Action _releaseWindowMutexAction;
        private readonly WebView2 _webView;
        private CoreWebView2Environment _sharedEnv;
        private string _lastDownloadDir;
        private string _autoLoginAttemptedUrl;
        private readonly HashSet<string> _recentDownloadPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly Queue<string> _recentDownloadOrder = new Queue<string>();
        private bool _showingInternalErrorPage = false;
        private string _errorPageNonce = "";
        private IntPtr _bigIconHandle = IntPtr.Zero;
        private IntPtr _smallIconHandle = IntPtr.Zero;
        private bool _isDarkTheme = true;
        private string _themeStyle = "latte";
        private readonly bool _isDebugMode = Program.ShouldShowDebugUi(AppDomain.CurrentDomain.BaseDirectory ?? "");
        private bool _dragStartedFromMaximized = false;
        private bool _inSizeMove = false;
        private bool _restoringNormal = false;
        private FormWindowState _prevWindowState = FormWindowState.Normal;
        private Rectangle _lastGoodNormalBounds = Rectangle.Empty;
        private bool _isWindowActive = true;
        private bool _useBorderlessChrome = false;
        private bool _wasMinimized = false;
        private int _currentZoomPercent = 100;
        private NotifyIcon _remoteTrayIcon;
        private ContextMenu _remoteTrayMenu;
        private string _verifiedRemoteOrigin = "";
        private bool _suppressExitSignal = false;
        private int _lastTitlebarMenuTick = 0;
        private string _remoteVerifyNonce = "";
        private System.Windows.Forms.Timer _remoteVerifyTimer;
        private bool _inAuthGateFlow = false;
        private bool _downloadStartedForCurrentNav = false;
        private DateTime _lastDownloadStartedUtc = DateTime.MinValue;

        public PaperdanaWebViewForm(
            string initialUrl,
            string hostConfigDir,
            string userDataFolder,
            bool isMainWindow,
            bool isRemoteMode,
            string remoteLabel,
            Action releaseWindowMutexAction,
            CoreWebView2Environment sharedEnv)
        {
            _initialUrl = initialUrl;
            Uri.TryCreate(initialUrl, UriKind.Absolute, out _baseUri);
            _hostConfigDir = hostConfigDir;
            _userDataFolder = userDataFolder;
            _boundsPath = Path.Combine(hostConfigDir, "webview2_window.json");
            _isMainWindow = isMainWindow;
            // 초기 로딩/리다이렉트/인증 게이트 동안 OS 제목표시줄이 사라지지 않도록 기본값은 false로 두고,
            // 웹 DOM에서 #desktopTitlebar 가 실제로 그려진 뒤에만 borderless로 전환한다.
            _useBorderlessChrome = false;
            _isRemoteMode = isRemoteMode;
            _remoteLabel = (remoteLabel ?? "").Trim();
            _releaseWindowMutexAction = releaseWindowMutexAction;
            _sharedEnv = sharedEnv;

            string downloadsDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            _lastDownloadDir = Directory.Exists(downloadsDir) ? downloadsDir : Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);

            Text = FormatWindowTitle("Paperdana");
            StartPosition = FormStartPosition.Manual;
            Size = new Size(1280, 840);
            MinimumSize = new Size(820, 560);
            KeyPreview = true;

            Color initCap;
            Color initTxt;
            ThemePaletteHelper.ResolveInitialTitleTheme(hostConfigDir, out _isDarkTheme, out initCap, out initTxt);
            BackColor = initCap;

            try
            {
                Icon preferred = NativeWin32.CreatePreferredAppIcon();
                if (preferred != null) Icon = preferred;
            }
            catch { }

            if (_isMainWindow)
                RestoreBoundsFromDisk();
            else
                CenterToScreenBounds();

            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = initCap;
            Controls.Add(_webView);

            Load += delegate
            {
                InitRemoteTrayIconIfNeeded();
                InitializeWebViewAsync();
            };
            if (_isMainWindow)
            {
                _prevWindowState = WindowState;
                SizeChanged += delegate
                {
                    FormWindowState curState = WindowState;
                    if (curState == FormWindowState.Minimized)
                    {
                        _wasMinimized = true;
                    }
                    else if (_wasMinimized)
                    {
                        _wasMinimized = false;
                        if (curState == FormWindowState.Normal)
                            _restoringNormal = true;
                        BeginInvoke(new Action(RefreshBorderlessFrameAfterRestore));
                    }
                    else if (curState == FormWindowState.Normal && _prevWindowState == FormWindowState.Maximized)
                    {
                        _restoringNormal = true;
                        BeginInvoke(new Action(RefreshBorderlessFrameAfterRestore));
                    }
                    else if (!_restoringNormal && curState == FormWindowState.Normal &&
                             IsHandleCreated && !NativeWin32.IsIconic(Handle) && !NativeWin32.IsZoomed(Handle))
                    {
                        CaptureGoodNormalBounds();
                    }
                    _prevWindowState = curState;
                    NotifyWindowStateToWeb();
                };
                Activated += delegate { _isWindowActive = true; NotifyWindowStateToWeb(); };
                Deactivate += delegate { _isWindowActive = false; NotifyWindowStateToWeb(); };
                SystemEvents.DisplaySettingsChanged += OnDisplaySettingsChanged;
            }
            FormClosing += OnFormClosingSaveBounds;
        }

        private static string ReadAppVersionText()
        {
            try
            {
                FileVersionInfo fvi = FileVersionInfo.GetVersionInfo(Application.ExecutablePath);
                string ver = (fvi.ProductVersion ?? "").Trim();
                if (!string.IsNullOrEmpty(ver)) return ver;
            }
            catch { }
            return "0.12";
        }

        private string GetRemoteTargetSummary()
        {
            if (!string.IsNullOrEmpty(_remoteLabel)) return _remoteLabel;
            if (_baseUri != null && !string.IsNullOrWhiteSpace(_baseUri.Host)) return _baseUri.Host;
            return "원격 서버";
        }

        private Icon ResolveTrayIconForTaskbar()
        {
            try
            {
                string icoPath = NativeWin32.ResolveStaticIconPath("favicon.ico");
                if (!string.IsNullOrEmpty(icoPath))
                    return new Icon(icoPath);
            }
            catch { }
            return null;
        }

        private void InitRemoteTrayIconIfNeeded()
        {
            if (!_isMainWindow || !_isRemoteMode) return;
            try
            {
                Icon trayIco = ResolveTrayIconForTaskbar() ?? Icon ?? NativeWin32.CreatePreferredAppIcon();
                if (trayIco == null) return;

                string verText = ReadAppVersionText();
                string targetSummary = GetRemoteTargetSummary();
                string copyAddr = (_baseUri != null && !string.IsNullOrWhiteSpace(_baseUri.Host))
                    ? _baseUri.Authority
                    : targetSummary;

                _remoteTrayMenu = new ContextMenu();
                _remoteTrayMenu.MenuItems.Add(new MenuItem("Paperdana - v" + verText) { Enabled = false });
                _remoteTrayMenu.MenuItems.Add(new MenuItem("서버: " + targetSummary) { Enabled = false });
                _remoteTrayMenu.MenuItems.Add(new MenuItem("원격 서버 연결 설정...", delegate
                {
                    BeginInvoke(new Action(OpenConnectionTargetDialog));
                }));
                _remoteTrayMenu.MenuItems.Add(new MenuItem("내 PC 로컬 서버로 연결 및 전환", delegate
                {
                    BeginInvoke(new Action(SwitchToLocalModeAndRelaunch));
                }));
                _remoteTrayMenu.MenuItems.Add(new MenuItem("-"));

                var openItem = new MenuItem("Paperdana 앱 열기", delegate { BringWindowToFront(); });
                openItem.DefaultItem = true;
                _remoteTrayMenu.MenuItems.Add(openItem);

                _remoteTrayMenu.MenuItems.Add(new MenuItem("-"));
                _remoteTrayMenu.MenuItems.Add(new MenuItem("앱 재시작", delegate
                {
                    BeginInvoke(new Action(RelaunchWithSavedTarget));
                }));
                _remoteTrayMenu.MenuItems.Add(new MenuItem("앱 종료", delegate { Close(); }));

                string tip = "Paperdana - v" + verText + "\n서버: " + targetSummary;
                if (tip.Length > 60) tip = tip.Substring(0, 60);

                _remoteTrayIcon = new NotifyIcon
                {
                    Icon = trayIco,
                    Text = tip,
                    ContextMenu = _remoteTrayMenu,
                    Visible = true
                };
                _remoteTrayIcon.DoubleClick += delegate { BringWindowToFront(); };
            }
            catch { }
        }

        private void CaptureGoodNormalBounds()
        {
            if (IsDisposed || !IsHandleCreated || _restoringNormal || _wasMinimized)
                return;
            if (WindowState != FormWindowState.Normal || NativeWin32.IsIconic(Handle) || NativeWin32.IsZoomed(Handle))
                return;
            Rectangle cur = Bounds;
            if (cur.Width >= 200 && cur.Height >= 200)
                _lastGoodNormalBounds = cur;
        }

        private void RefreshBorderlessFrameAfterRestore()
        {
            if (IsDisposed || !IsHandleCreated || WindowState == FormWindowState.Minimized)
            {
                _restoringNormal = false;
                return;
            }
            try
            {
                // WinForms는 borderless WM_NCCALCSIZE 창을 최소화/최대화에서 복원할 때
                // 기본 제목표시줄 높이(SM_CYCAPTION + frame)를 더해 RestoreBounds를 부풀리는 버그가 있다.
                // 복원 직후 저장해 둔 실제 Normal Bounds로 되돌리고 rcNormalPosition도 동기화한다.
                if (WindowState == FormWindowState.Normal && !_inSizeMove && !_lastGoodNormalBounds.IsEmpty && Bounds != _lastGoodNormalBounds)
                {
                    NativeWin32.SetWindowPos(
                        Handle,
                        IntPtr.Zero,
                        _lastGoodNormalBounds.Left,
                        _lastGoodNormalBounds.Top,
                        _lastGoodNormalBounds.Width,
                        _lastGoodNormalBounds.Height,
                        0x0014 /* SWP_NOZORDER | SWP_NOACTIVATE */
                    );
                }
                if (_useBorderlessChrome)
                {
                    NativeWin32.ApplyRoundedDialogFrame(Handle, Color.Empty);
                    // SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
                    NativeWin32.SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0037);
                }
                EnsureTitleBarOnScreen();
                if (WindowState == FormWindowState.Normal && !_inSizeMove && !_lastGoodNormalBounds.IsEmpty)
                {
                    Rectangle cur = Bounds;
                    if (cur.Width >= 200 && cur.Height >= 200)
                    {
                        _lastGoodNormalBounds = cur;
                        var wp = new NativeWin32.WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(NativeWin32.WINDOWPLACEMENT)) };
                        if (NativeWin32.GetWindowPlacement(Handle, ref wp))
                        {
                            wp.rcNormalPosition = new NativeWin32.RECT
                            {
                                left = cur.Left,
                                top = cur.Top,
                                right = cur.Right,
                                bottom = cur.Bottom
                            };
                            NativeWin32.SetWindowPlacement(Handle, ref wp);
                        }
                    }
                }
                PerformLayout();
                if (_webView != null && !_webView.IsDisposed)
                {
                    // 최대화→최소화→복원 직후 WebView2 컨트롤러가 빈 화면으로 남는 현상 방지:
                    // Dock=Fill 상태에서 실제 WM_SIZE를 한 번 강제 전달해 스왑체인을 재동기화한다.
                    Rectangle cr = ClientRectangle;
                    if (cr.Width > 2 && cr.Height > 2)
                    {
                        _webView.Dock = DockStyle.None;
                        _webView.Bounds = new Rectangle(cr.X, cr.Y, cr.Width - 1, cr.Height);
                        _webView.Bounds = cr;
                        _webView.Dock = DockStyle.Fill;
                    }
                    _webView.PerformLayout();
                    _webView.Invalidate();
                    _webView.Update();
                }
                Invalidate(true);
                Update();
                NotifyWindowStateToWeb();
            }
            catch { }
            finally
            {
                _restoringNormal = false;
            }
        }

        private void OnDisplaySettingsChanged(object sender, EventArgs e)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(new Action(EnsureTitleBarOnScreen)); } catch { }
        }

        private void SyncWebViewBoundsAfterMoveSize(bool forceKick)
        {
            if (IsDisposed || !IsHandleCreated || WindowState == FormWindowState.Minimized)
                return;
            try
            {
                PerformLayout();
                if (_webView != null && !_webView.IsDisposed)
                {
                    Rectangle cr = ClientRectangle;
                    if (cr.Width > 2 && cr.Height > 2 && (forceKick || _webView.Bounds != cr))
                    {
                        _webView.Dock = DockStyle.None;
                        _webView.Bounds = new Rectangle(cr.X, cr.Y, cr.Width - 1, cr.Height);
                        _webView.Bounds = cr;
                        _webView.Dock = DockStyle.Fill;
                        _webView.PerformLayout();
                        _webView.Invalidate();
                        _webView.Update();
                    }
                }
                NotifyWindowStateToWeb();
            }
            catch { }
        }

        private void EnsureTitleBarOnScreen()
        {
            if (IsDisposed || WindowState != FormWindowState.Normal)
                return;
            try
            {
                Rectangle cur = Bounds;
                Screen sc = Screen.FromRectangle(cur);
                Rectangle area = (sc != null ? sc.WorkingArea : (Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 840)));

                // Windows 스냅(좌/우 절반 등) 시 보이지 않는 리사이즈 테두리(좌·우 cx, 하단 cy)만큼
                // Bounds가 WorkingArea 바깥으로 확장되므로, 이를 잘라내지 않도록 허용 여유에 포함한다.
                int frameX;
                int frameY;
                NativeWin32.GetResizeFrameMetrics(IsHandleCreated ? Handle : IntPtr.Zero, out frameX, out frameY);

                int w = Math.Min(cur.Width, Math.Max(MinimumSize.Width, area.Width + frameX * 2));
                int h = Math.Min(cur.Height, Math.Max(MinimumSize.Height, area.Height + frameY));
                int x = cur.Left;
                int y = cur.Top;

                // 제목표시줄 상단이 모니터 작업 영역 위로 나가거나 하단 작업표시줄 아래로 숨지 않도록 보정
                if (y < area.Top)
                    y = area.Top;
                if (y > area.Bottom - 44)
                    y = Math.Max(area.Top, area.Bottom - 44);

                // 제목표시줄 가로 최소 160px 이상이 항상 클릭 가능하도록 보정
                int minVisibleX = Math.Min(160, w);
                if (x + minVisibleX > area.Right)
                    x = area.Right - minVisibleX;
                if (x + w - minVisibleX < area.Left)
                    x = area.Left - w + minVisibleX;

                // 제목표시줄이 모니터 상단에 붙어 있는 스냅/전체 높이 상태에서 실제 DWM 가시 하단이
                // 작업표시줄(area.Bottom) 아래로 넘어간 경우, 넘친 높이만큼 보정한다.
                // (사용자가 작은 일반 창을 작업표시줄 아래로 일부러 내린 경우는 건드리지 않는다.)
                if (IsHandleCreated)
                {
                    try
                    {
                        NativeWin32.RECT extRect;
                        if (NativeWin32.DwmGetWindowAttribute(Handle, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out extRect, Marshal.SizeOf(typeof(NativeWin32.RECT))) == 0)
                        {
                            int curOverflow = extRect.bottom - area.Bottom;
                            if (extRect.top <= area.Top + 4 && curOverflow > 1)
                            {
                                int clampedH = Math.Max(MinimumSize.Height, cur.Height - curOverflow);
                                if (clampedH < h)
                                    h = clampedH;
                            }
                        }
                    }
                    catch { }
                }

                if (x != cur.Left || y != cur.Top || w != cur.Width || h != cur.Height)
                {
                    Bounds = new Rectangle(x, y, w, h);
                }
            }
            catch { }
        }

        private void BringWindowToFront()
        {
            try
            {
                if (!Visible) Show();
                if (WindowState == FormWindowState.Minimized)
                    NativeWin32.ShowWindow(Handle, 9);
                EnsureTitleBarOnScreen();
                NativeWin32.AllowSetForegroundWindow(-1);
                NativeWin32.SetForegroundWindow(Handle);
                Activate();
            }
            catch { }
        }

        private string FormatWindowTitle(string docTitle)
        {
            string baseTitle = _isRemoteMode
                ? ("Paperdana [" + GetRemoteTargetSummary() + "]")
                : "Paperdana";
            if (_currentZoomPercent != 100)
                return baseTitle + " (" + _currentZoomPercent + "%)";
            return baseTitle;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyEmbeddedHighResIcons();
            bool isDark;
            Color initCap;
            Color initTxt;
            ThemePaletteHelper.ResolveInitialTitleTheme(_hostConfigDir, out isDark, out initCap, out initTxt);
            _isDarkTheme = isDark;
            NativeWin32.ApplyTitleBarTheme(Handle, isDark, initCap, initTxt);

            if (_isMainWindow)
            {
                NativeWin32.ApplyRoundedDialogFrame(Handle, Color.Empty);
                NativeWin32.SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0037 /* SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE */);
                try
                {
                    IntPtr sysMenu = NativeWin32.GetSystemMenu(Handle, false);
                    if (sysMenu != IntPtr.Zero)
                    {
                        NativeWin32.AppendMenuW(sysMenu, NativeWin32.MF_SEPARATOR, UIntPtr.Zero, null);
                        NativeWin32.AppendMenuW(
                            sysMenu,
                            NativeWin32.MF_STRING,
                            new UIntPtr((uint)NativeWin32.IDM_CONNECTION_SETTINGS),
                            "원격 서버 연결 설정...\tCtrl+Shift+L"
                        );
                    }
                }
                catch { }
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == (int)NativeWin32.WM_PAPERDANA_SILENT_CLOSE)
            {
                _suppressExitSignal = true;
                try { Close(); } catch { }
                return;
            }
            if (_isMainWindow && _useBorderlessChrome)
            {
                if (NativeWin32.HandleBorderlessNcCalcSize(Handle, ref m))
                {
                    return;
                }
                if (m.Msg == NativeWin32.WM_NCRBUTTONUP && m.WParam.ToInt32() == NativeWin32.HTCAPTION)
                {
                    NotifyTitlebarContextMenu(ExtractScreenPoint(m.LParam));
                    return;
                }
                if (m.Msg == NativeWin32.WM_POPUPSYSTEMMENU)
                {
                    Point pt = (m.LParam == IntPtr.Zero) ? Control.MousePosition : ExtractScreenPoint(m.LParam);
                    NotifyTitlebarContextMenu(pt);
                    return;
                }
                if (m.Msg == NativeWin32.WM_CONTEXTMENU && m.LParam.ToInt64() != -1L)
                {
                    Point screenPt = ExtractScreenPoint(m.LParam);
                    Point clientPt = (_webView != null) ? _webView.PointToClient(screenPt) : PointToClient(screenPt);
                    float dpiScale = GetWindowDpiScale();
                    if (clientPt.Y >= 0 && clientPt.Y <= (int)Math.Ceiling(44f * dpiScale))
                    {
                        NotifyTitlebarContextMenu(screenPt);
                        return;
                    }
                }
                if (m.Msg == NativeWin32.WM_NCLBUTTONDOWN || m.Msg == NativeWin32.WM_ENTERSIZEMOVE)
                {
                    if (m.Msg == NativeWin32.WM_ENTERSIZEMOVE)
                    {
                        _inSizeMove = true;
                        if (WindowState == FormWindowState.Maximized)
                            _dragStartedFromMaximized = true;
                    }
                    NotifyCloseContextMenus();
                }
            }
            if (_isMainWindow && _useBorderlessChrome && m.Msg == 0x0046 /* WM_WINDOWPOSCHANGING */ &&
                _restoringNormal && !_lastGoodNormalBounds.IsEmpty && IsHandleCreated &&
                !NativeWin32.IsIconic(Handle) && !NativeWin32.IsZoomed(Handle))
            {
                try
                {
                    var wp = (NativeWin32.WINDOWPOS)Marshal.PtrToStructure(m.LParam, typeof(NativeWin32.WINDOWPOS));
                    if ((wp.flags & 0x0001 /* SWP_NOSIZE */) == 0 && (wp.flags & 0x0002 /* SWP_NOMOVE */) == 0)
                    {
                        if (!_inSizeMove)
                        {
                            wp.x = _lastGoodNormalBounds.Left;
                            wp.y = _lastGoodNormalBounds.Top;
                            wp.cx = _lastGoodNormalBounds.Width;
                            wp.cy = _lastGoodNormalBounds.Height;
                            Marshal.StructureToPtr(wp, m.LParam, false);
                        }
                        else if (wp.cx == _lastGoodNormalBounds.Width && wp.cy > _lastGoodNormalBounds.Height)
                        {
                            wp.cy = _lastGoodNormalBounds.Height;
                            Marshal.StructureToPtr(wp, m.LParam, false);
                        }
                    }
                }
                catch { }
            }
            if (m.Msg == NativeWin32.WM_SYSCOMMAND &&
                (m.WParam.ToInt32() & 0xFFF0) == NativeWin32.IDM_CONNECTION_SETTINGS)
            {
                OpenConnectionTargetDialog();
                return;
            }
            base.WndProc(ref m);
            if (_isMainWindow && m.Msg == 0x0047 /* WM_WINDOWPOSCHANGED */ &&
                !_restoringNormal && !_wasMinimized && IsHandleCreated &&
                !NativeWin32.IsIconic(Handle) && !NativeWin32.IsZoomed(Handle) &&
                WindowState == FormWindowState.Normal)
            {
                CaptureGoodNormalBounds();
            }
            if (_isMainWindow && m.Msg == 0x0232 /* WM_EXITSIZEMOVE */)
            {
                bool forceKick = _dragStartedFromMaximized && WindowState == FormWindowState.Normal;
                _dragStartedFromMaximized = false;
                _inSizeMove = false;
                EnsureTitleBarOnScreen();
                CaptureGoodNormalBounds();
                if (IsHandleCreated && !IsDisposed)
                {
                    try
                    {
                        bool kick = forceKick;
                        BeginInvoke(new Action(delegate { SyncWebViewBoundsAfterMoveSize(kick); }));
                    }
                    catch { }
                }
            }
        }

        private static Point ExtractScreenPoint(IntPtr lParam)
        {
            long v = lParam.ToInt64();
            int x = unchecked((short)(v & 0xFFFF));
            int y = unchecked((short)((v >> 16) & 0xFFFF));
            return new Point(x, y);
        }

        private float GetWindowDpiScale()
        {
            try
            {
                using (Graphics g = CreateGraphics())
                {
                    if (g.DpiX > 0) return g.DpiX / 96f;
                }
            }
            catch { }
            return 1f;
        }

        private void NotifyTitlebarContextMenu(Point screenPt)
        {
            int now = Environment.TickCount;
            if (unchecked(now - _lastTitlebarMenuTick) < 120)
                return;
            _lastTitlebarMenuTick = now;
            try
            {
                if (_webView == null || _webView.CoreWebView2 == null)
                    return;
                Point clientPt = _webView.PointToClient(screenPt);
                float dpiScale = GetWindowDpiScale();
                bool maximized = (WindowState == FormWindowState.Maximized);
                string json = string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"type\":\"paperdana:titlebar_contextmenu\",\"clientX\":{0},\"clientY\":{1},\"dpiScale\":{2:0.####},\"maximized\":{3}}}",
                    clientPt.X,
                    clientPt.Y,
                    dpiScale,
                    maximized ? "true" : "false"
                );
                _webView.CoreWebView2.PostWebMessageAsJson(json);
            }
            catch { }
        }

        private void NotifyCloseContextMenus()
        {
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    _webView.CoreWebView2.PostWebMessageAsJson("{\"type\":\"paperdana:close_context_menus\"}");
                }
            }
            catch { }
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (_isMainWindow && keyData == (Keys.Control | Keys.Shift | Keys.L))
            {
                OpenConnectionTargetDialog();
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_isMainWindow)
                {
                    try { SystemEvents.DisplaySettingsChanged -= OnDisplaySettingsChanged; } catch { }
                }
                if (_remoteTrayIcon != null)
                {
                    try { _remoteTrayIcon.Visible = false; _remoteTrayIcon.Dispose(); } catch { }
                    _remoteTrayIcon = null;
                }
                if (_remoteTrayMenu != null)
                {
                    try { _remoteTrayMenu.Dispose(); } catch { }
                    _remoteTrayMenu = null;
                }
                StopRemoteVerifyTimer();
                if (_bigIconHandle != IntPtr.Zero)
                {
                    try { NativeWin32.DestroyIcon(_bigIconHandle); } catch { }
                    _bigIconHandle = IntPtr.Zero;
                }
                if (_smallIconHandle != IntPtr.Zero)
                {
                    try { NativeWin32.DestroyIcon(_smallIconHandle); } catch { }
                    _smallIconHandle = IntPtr.Zero;
                }
            }
            base.Dispose(disposing);
        }

        private void ApplyEmbeddedHighResIcons()
        {
            NativeWin32.ApplyHighResWindowIcons(Handle, ref _bigIconHandle, ref _smallIconHandle);
        }

        private async void InitializeWebViewAsync()
        {
            try
            {
                if (_sharedEnv == null)
                {
                    Directory.CreateDirectory(_userDataFolder);
                    _sharedEnv = await CoreWebView2Environment.CreateAsync(null, _userDataFolder);
                }
                await _webView.EnsureCoreWebView2Async(_sharedEnv);

                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = true;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.Settings.AreDevToolsEnabled = true;
                core.Settings.IsBuiltInErrorPageEnabled = false;
                if (_isMainWindow)
                {
                    // app-region: drag 대신 JS mousedown → paperdana:win_drag(WM_NCLBUTTONDOWN/HTCAPTION)로
                    // 네이티브 드래그·스냅을 처리해, Chromium이 제목표시줄 우클릭 시 OS 기본 시스템 메뉴를
                    // 직접 가로채 띄우는 현상을 원천 차단하고 Paperdana 커스텀 #titlebarContextMenu를 노출한다.
                    try { core.Settings.IsNonClientRegionSupportEnabled = false; } catch { }
                }

                core.WebMessageReceived += OnWebMessageReceived;
                core.PermissionRequested += OnPermissionRequested;
                core.NewWindowRequested += OnNewWindowRequested;
                core.NavigationStarting += OnNavigationStarting;
                core.NavigationCompleted += OnNavigationCompleted;
                core.DownloadStarting += OnDownloadStarting;
                core.DocumentTitleChanged += OnDocumentTitleChanged;
                _webView.ZoomFactorChanged += OnZoomFactorChanged;

                string shellBootstrap = _isMainWindow
                    ? ("window.__PAPERDANA_DESKTOP_SHELL__={customTitlebar:true,isChildWindow:false,downloadEvents:true,clipboardBridge:true,nativeShareBridge:true,platform:\"win32\",isRemote:" +
                       (_isRemoteMode ? "true" : "false") +
                       ",isDebug:" + (_isDebugMode ? "true" : "false") +
                       ",remoteText:" + new JavaScriptSerializer().Serialize(_isRemoteMode ? GetRemoteTargetSummary() : "") +
                       "};")
                    : ("window.__PAPERDANA_DESKTOP_SHELL__={customTitlebar:false,isChildWindow:true,downloadEvents:true,clipboardBridge:true,nativeShareBridge:true,platform:\"win32\",isDebug:" +
                       (_isDebugMode ? "true" : "false") + "};");

                await core.AddScriptToExecuteOnDocumentCreatedAsync(
                    shellBootstrap +
                    "window.addEventListener('keydown',function(e){" +
                    "if(e.ctrlKey&&e.shiftKey&&(e.key==='L'||e.key==='l')){e.preventDefault();try{window.chrome.webview.postMessage({type:'paperdana:open_connect'});}catch(_){}}" +
                    "else if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&(e.key==='0'||e.code==='Digit0'||e.code==='Numpad0')){e.preventDefault();try{window.chrome.webview.postMessage({type:'paperdana:reset_zoom'});}catch(_){}}" +
                    "},true);"
                );

                core.Navigate(_initialUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Paperdana WebView2 창을 초기화하지 못했습니다:\n" + ex.Message,
                    "Paperdana",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                _suppressExitSignal = true;
                Close();
            }
        }

        private void OnDocumentTitleChanged(object sender, object e)
        {
            try
            {
                string title = _webView.CoreWebView2 != null ? _webView.CoreWebView2.DocumentTitle : null;
                if (!string.IsNullOrWhiteSpace(title))
                {
                    Text = FormatWindowTitle(title);
                }
            }
            catch { }
        }

        private void OnZoomFactorChanged(object sender, EventArgs e)
        {
            try
            {
                if (_webView == null) return;
                int pct = (int)Math.Round(_webView.ZoomFactor * 100.0);
                if (pct < 10) pct = 10;
                _currentZoomPercent = pct;
                Text = FormatWindowTitle(null);
                NotifyZoomChangedToWeb();
            }
            catch { }
        }

        private void NotifyZoomChangedToWeb()
        {
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    double factor = _webView.ZoomFactor;
                    if (factor < 0.1) factor = 1.0;
                    string factorStr = factor.ToString("0.######", CultureInfo.InvariantCulture);
                    _webView.CoreWebView2.PostWebMessageAsJson(
                        "{\"type\":\"paperdana:zoom_changed\",\"percent\":" + _currentZoomPercent + ",\"factor\":" + factorStr + "}"
                    );
                }
            }
            catch { }
        }

        private void NotifyWindowStateToWeb()
        {
            if (!_isMainWindow) return;
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    bool maximized = (WindowState == FormWindowState.Maximized);
                    _webView.CoreWebView2.PostWebMessageAsJson(
                        "{\"type\":\"paperdana:win_state\",\"maximized\":" +
                        (maximized ? "true" : "false") +
                        ",\"active\":" +
                        (_isWindowActive ? "true" : "false") +
                        "}"
                    );
                }
            }
            catch { }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string raw = e.WebMessageAsJson;
                if (string.IsNullOrWhiteSpace(raw)) return;
                var msg = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (msg == null) return;
                object typeObj;
                if (!msg.TryGetValue("type", out typeObj)) return;
                string msgType = Convert.ToString(typeObj ?? "");

                // NAT-02: 엄격한 메시지 출처 검증 — 내장 에러 페이지(nonce 일치) 또는 신뢰된 _baseUri 오리진(비-auth-gate)만 허용
                string msgSource = "";
                try { msgSource = e.Source ?? ""; } catch { }
                string msgNonce = msg.ContainsKey("nonce") ? Convert.ToString(msg["nonce"] ?? "") : "";
                bool isInternalErrorSource = _showingInternalErrorPage &&
                    !string.IsNullOrEmpty(_errorPageNonce) &&
                    string.Equals(msgNonce, _errorPageNonce, StringComparison.Ordinal) &&
                    (string.IsNullOrEmpty(msgSource) ||
                     msgSource.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
                     msgSource.StartsWith("data:", StringComparison.OrdinalIgnoreCase));

                if (string.Equals(msgType, "paperdana:nav_action", StringComparison.Ordinal))
                {
                    if (!isInternalErrorSource) return;
                    string action = msg.ContainsKey("action") ? Convert.ToString(msg["action"] ?? "") : "";
                    if (action == "retry")
                    {
                        if (_webView != null && _webView.CoreWebView2 != null)
                        {
                            _showingInternalErrorPage = false;
                            _errorPageNonce = "";
                            _webView.CoreWebView2.Navigate(_initialUrl);
                        }
                    }
                    else if (action == "open_connect")
                    {
                        OpenConnectionTargetDialog();
                    }
                    else if (action == "switch_local")
                    {
                        SwitchToLocalModeAndRelaunch();
                    }
                    return;
                }

                bool isErrorWindowCmd = isInternalErrorSource &&
                    (string.Equals(msgType, "paperdana:win_drag", StringComparison.Ordinal) ||
                     string.Equals(msgType, "paperdana:win_resize_top", StringComparison.Ordinal) ||
                     string.Equals(msgType, "paperdana:win_minimize", StringComparison.Ordinal) ||
                     string.Equals(msgType, "paperdana:win_toggle_maximize", StringComparison.Ordinal) ||
                     string.Equals(msgType, "paperdana:win_close", StringComparison.Ordinal));

                bool isRemoteOriginVerified = !_isRemoteMode;
                if (_isRemoteMode && !string.IsNullOrEmpty(_verifiedRemoteOrigin) && !string.IsNullOrEmpty(msgSource))
                {
                    Uri srcUri;
                    if (Uri.TryCreate(msgSource, UriKind.Absolute, out srcUri))
                    {
                        string srcOrigin = srcUri.GetLeftPart(UriPartial.Authority);
                        isRemoteOriginVerified = string.Equals(_verifiedRemoteOrigin, srcOrigin, StringComparison.OrdinalIgnoreCase);
                    }
                }

                bool isTrustedAppSource = !string.IsNullOrEmpty(msgSource) &&
                    IsActiveTargetOrigin(msgSource, _baseUri) &&
                    !IsCloudflareAccessUrl(msgSource, _baseUri) &&
                    isRemoteOriginVerified;

                if (!isTrustedAppSource && !isErrorWindowCmd)
                {
                    return;
                }

                if (string.Equals(msgType, "paperdana:theme", StringComparison.Ordinal))
                {
                    string theme = msg.ContainsKey("theme") ? Convert.ToString(msg["theme"] ?? "light") : "light";
                    string style = msg.ContainsKey("style") ? Convert.ToString(msg["style"] ?? "dana") : "dana";
                    string capHex = msg.ContainsKey("captionColor") ? Convert.ToString(msg["captionColor"] ?? "") : "";

                    _isDarkTheme = string.Equals(theme, "dark", StringComparison.OrdinalIgnoreCase);
                    _themeStyle = string.IsNullOrWhiteSpace(style) ? "dana" : style.Trim().ToLowerInvariant();
                    Color cap = ThemePaletteHelper.ParseThemeColor(capHex, ThemePaletteHelper.ResolveCaptionColor(_isDarkTheme, _themeStyle));
                    Color txt = ThemePaletteHelper.ResolveTextColor(_isDarkTheme, _themeStyle);
                    BackColor = cap;
                    if (_webView != null) _webView.DefaultBackgroundColor = cap;
                    NativeWin32.ApplyTitleBarTheme(Handle, _isDarkTheme, cap, txt);
                    return;
                }

                if (string.Equals(msgType, "paperdana:open_connect", StringComparison.Ordinal))
                {
                    if (_isMainWindow) OpenConnectionTargetDialog();
                    return;
                }

                if (string.Equals(msgType, "paperdana:reset_zoom", StringComparison.Ordinal))
                {
                    if (_webView != null)
                    {
                        _webView.ZoomFactor = 1.0;
                        _currentZoomPercent = 100;
                        Text = FormatWindowTitle(null);
                        NotifyZoomChangedToWeb();
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:get_zoom", StringComparison.Ordinal))
                {
                    NotifyZoomChangedToWeb();
                    return;
                }

                if (string.Equals(msgType, "paperdana:get_win_state", StringComparison.Ordinal))
                {
                    NotifyWindowStateToWeb();
                    return;
                }

                if (string.Equals(msgType, "paperdana:win_drag", StringComparison.Ordinal))
                {
                    if (_isMainWindow && (Control.MouseButtons & MouseButtons.Left) != 0)
                    {
                        try
                        {
                            _dragStartedFromMaximized = (WindowState == FormWindowState.Maximized);
                            Point pt = Control.MousePosition;
                            IntPtr lParam = new IntPtr(((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF));
                            NativeWin32.ReleaseCapture();
                            NativeWin32.SendMessage(Handle, (uint)NativeWin32.WM_NCLBUTTONDOWN, (IntPtr)NativeWin32.HTCAPTION, lParam);
                        }
                        catch { }
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:win_resize_top", StringComparison.Ordinal))
                {
                    if (_isMainWindow && WindowState != FormWindowState.Maximized && (Control.MouseButtons & MouseButtons.Left) != 0)
                    {
                        try
                        {
                            Point pt = Control.MousePosition;
                            IntPtr lParam = new IntPtr(((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF));
                            NativeWin32.ReleaseCapture();
                            NativeWin32.SendMessage(Handle, (uint)NativeWin32.WM_NCLBUTTONDOWN, (IntPtr)NativeWin32.HTTOP, lParam);
                        }
                        catch { }
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:win_minimize", StringComparison.Ordinal))
                {
                    if (_isMainWindow) WindowState = FormWindowState.Minimized;
                    return;
                }

                if (string.Equals(msgType, "paperdana:win_toggle_maximize", StringComparison.Ordinal))
                {
                    if (_isMainWindow)
                    {
                        WindowState = (WindowState == FormWindowState.Maximized)
                            ? FormWindowState.Normal
                            : FormWindowState.Maximized;
                        NotifyWindowStateToWeb();
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:win_close", StringComparison.Ordinal))
                {
                    Close();
                    return;
                }

                if (string.Equals(msgType, "paperdana:clipboard_read", StringComparison.Ordinal))
                {
                    string reqId = msg.ContainsKey("id") ? Convert.ToString(msg["id"] ?? "") : "";
                    string clipText = "";
                    bool clipOk = TryReadNativeClipboardText(out clipText);
                    if (_webView != null && _webView.CoreWebView2 != null)
                    {
                        var ser = new JavaScriptSerializer();
                        string payload = ser.Serialize(new Dictionary<string, object>
                        {
                            { "type", "paperdana:clipboard_read_result" },
                            { "id", reqId },
                            { "ok", clipOk },
                            { "text", clipText ?? "" }
                        });
                        _webView.CoreWebView2.PostWebMessageAsJson(payload);
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:clipboard_write", StringComparison.Ordinal))
                {
                    string reqId = msg.ContainsKey("id") ? Convert.ToString(msg["id"] ?? "") : "";
                    string clipText = msg.ContainsKey("text") ? Convert.ToString(msg["text"] ?? "") : "";
                    bool clipOk = TryWriteNativeClipboardText(clipText);
                    if (_webView != null && _webView.CoreWebView2 != null)
                    {
                        var ser = new JavaScriptSerializer();
                        string payload = ser.Serialize(new Dictionary<string, object>
                        {
                            { "type", "paperdana:clipboard_write_result" },
                            { "id", reqId },
                            { "ok", clipOk }
                        });
                        _webView.CoreWebView2.PostWebMessageAsJson(payload);
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:open_download_folder", StringComparison.Ordinal))
                {
                    string targetPath = msg.ContainsKey("path") ? Convert.ToString(msg["path"] ?? "") : "";
                    if (!string.IsNullOrWhiteSpace(targetPath) && _recentDownloadPaths.Contains(targetPath))
                    {
                        try
                        {
                            if (File.Exists(targetPath))
                            {
                                Process.Start(new ProcessStartInfo
                                {
                                    FileName = "explorer.exe",
                                    Arguments = "/select,\"" + targetPath + "\"",
                                    UseShellExecute = true
                                });
                            }
                            else
                            {
                                string parentDir = Path.GetDirectoryName(targetPath);
                                if (!string.IsNullOrEmpty(parentDir) && Directory.Exists(parentDir))
                                {
                                    Process.Start(new ProcessStartInfo
                                    {
                                        FileName = "explorer.exe",
                                        Arguments = "\"" + parentDir + "\"",
                                        UseShellExecute = true
                                    });
                                }
                            }
                        }
                        catch { }
                    }
                    return;
                }

                if (string.Equals(msgType, "paperdana:copy_files", StringComparison.Ordinal) ||
                    string.Equals(msgType, "paperdana:reveal_files", StringComparison.Ordinal))
                {
                    string reqId = msg.ContainsKey("id") ? Convert.ToString(msg["id"] ?? "") : "";
                    List<string> validPaths = ExtractSafeSharePaths(msg);
                    bool ok = false;
                    string errCode = "";

                    if (_isRemoteMode)
                    {
                        errCode = "remote_not_supported";
                    }
                    else if (validPaths.Count == 0)
                    {
                        errCode = "no_valid_files";
                    }
                    else if (string.Equals(msgType, "paperdana:copy_files", StringComparison.Ordinal))
                    {
                        ok = TryWriteNativeClipboardFiles(validPaths);
                        if (!ok) errCode = "clipboard_failed";
                    }
                    else if (string.Equals(msgType, "paperdana:reveal_files", StringComparison.Ordinal))
                    {
                        ok = TryRevealFilesInExplorer(validPaths);
                        if (!ok) errCode = "reveal_failed";
                    }

                    PostNativeShareResult(reqId, msgType, ok, errCode);
                    return;
                }
            }
            catch { }
        }

        private void OnPermissionRequested(object sender, CoreWebView2PermissionRequestedEventArgs e)
        {
            try
            {
                if (e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                    !string.IsNullOrEmpty(e.Uri) &&
                    IsActiveTargetOrigin(e.Uri, _baseUri) &&
                    !IsCloudflareAccessUrl(e.Uri, _baseUri))
                {
                    e.State = CoreWebView2PermissionState.Allow;
                    e.Handled = true;
                }
            }
            catch { }
        }

        private static bool TryReadNativeClipboardText(out string text)
        {
            text = "";
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    text = Clipboard.ContainsText() ? Clipboard.GetText() : "";
                    return true;
                }
                catch
                {
                    if (attempt < 4) Thread.Sleep(10);
                }
            }
            return false;
        }

        private static bool TryWriteNativeClipboardText(string text)
        {
            string safe = text ?? "";
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    if (safe.Length == 0) Clipboard.Clear();
                    else Clipboard.SetText(safe);
                    return true;
                }
                catch
                {
                    if (attempt < 4) Thread.Sleep(10);
                }
            }
            return false;
        }

        private void PostNativeShareResult(string reqId, string action, bool ok, string errorCode)
        {
            if (_webView == null || _webView.CoreWebView2 == null) return;
            try
            {
                var ser = new JavaScriptSerializer();
                string payload = ser.Serialize(new Dictionary<string, object>
                {
                    { "type", "paperdana:native_share_result" },
                    { "id", reqId ?? "" },
                    { "action", action ?? "" },
                    { "ok", ok },
                    { "error", errorCode ?? "" }
                });
                _webView.CoreWebView2.PostWebMessageAsJson(payload);
            }
            catch { }
        }

        private static List<string> ExtractSafeSharePaths(Dictionary<string, object> msg)
        {
            var valid = new List<string>();
            if (msg == null || !msg.ContainsKey("paths")) return valid;
            var rawArr = msg["paths"] as System.Collections.IEnumerable;
            if (rawArr == null) return valid;
            foreach (object item in rawArr)
            {
                string rawPath = Convert.ToString(item ?? "").Trim();
                if (string.IsNullOrEmpty(rawPath)) continue;
                try
                {
                    string fullPath = Path.GetFullPath(rawPath);
                    if (!File.Exists(fullPath)) continue;
                    string ext = (Path.GetExtension(fullPath) ?? "").ToLowerInvariant();
                    if (ext != ".pdf" && ext != ".zip") continue;
                    string norm = fullPath.Replace('/', '\\').ToLowerInvariant();
                    if (norm.IndexOf("\\.cache\\share_staging\\", StringComparison.Ordinal) < 0 &&
                        norm.IndexOf("\\papers\\", StringComparison.Ordinal) < 0)
                    {
                        continue;
                    }
                    valid.Add(fullPath);
                }
                catch { }
            }
            return valid;
        }

        private static bool TryWriteNativeClipboardFiles(List<string> paths)
        {
            if (paths == null || paths.Count == 0) return false;
            var col = new StringCollection();
            foreach (string p in paths) col.Add(p);
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    Clipboard.SetFileDropList(col);
                    return true;
                }
                catch
                {
                    if (attempt < 4) Thread.Sleep(15);
                }
            }
            return false;
        }

        private static bool TryRevealFilesInExplorer(List<string> paths)
        {
            if (paths == null || paths.Count == 0) return false;
            try
            {
                if (paths.Count == 1 && File.Exists(paths[0]))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "explorer.exe",
                        Arguments = "/select,\"" + paths[0] + "\"",
                        UseShellExecute = true
                    });
                    return true;
                }
                string dir = Path.GetDirectoryName(paths[0]);
                if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "explorer.exe",
                        Arguments = "\"" + dir + "\"",
                        UseShellExecute = true
                    });
                    return true;
                }
            }
            catch { }
            return false;
        }

        private void OpenConnectionTargetDialog()
        {
            try
            {
                ClientTargetConfig current = ClientTargetStore.Load(_hostConfigDir);
                if (_isRemoteMode && string.IsNullOrEmpty(current.RemoteUrl))
                {
                    current.Mode = "remote";
                    current.RemoteUrl = _initialUrl;
                    current.RemoteLabel = _remoteLabel;
                }
                ClientTargetConfig saved = Program.ShowSingleConnectionTargetDialog(this, _hostConfigDir, current);
                if (saved == null) return;
                RelaunchWithSavedTarget();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "연결 설정 변경에 실패했습니다:\n" + ex.Message, "Paperdana", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void SwitchToLocalModeAndRelaunch()
        {
            try
            {
                ClientTargetConfig current = ClientTargetStore.Load(_hostConfigDir);
                current.Mode = "local";
                ClientTargetStore.Save(_hostConfigDir, current);
                Program.ClearStopLocalTraySignal(_hostConfigDir);
                RelaunchWithSavedTarget();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "로컬 모드로 전환하지 못했습니다:\n" + ex.Message, "Paperdana", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void RelaunchWithSavedTarget()
        {
            _suppressExitSignal = true;
            Hide();
            if (_releaseWindowMutexAction != null)
            {
                try { _releaseWindowMutexAction(); } catch { }
            }
            try
            {
                string mainExe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Paperdana.exe");
                Process.Start(new ProcessStartInfo
                {
                    FileName = File.Exists(mainExe) ? mainExe : Application.ExecutablePath,
                    Arguments = "--relaunch",
                    WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
                    UseShellExecute = false
                });
            }
            catch { }
            Close();
        }

        private bool IsCurrentlyAtAuthGate()
        {
            try
            {
                if (_webView == null || _webView.CoreWebView2 == null) return false;
                string cur = _webView.CoreWebView2.Source;
                if (string.IsNullOrWhiteSpace(cur) || cur.StartsWith("about:", StringComparison.OrdinalIgnoreCase))
                    return false;
                if (IsCloudflareAccessUrl(cur, _baseUri)) return true;
                return !IsActiveTargetOrigin(cur, _baseUri);
            }
            catch
            {
                return false;
            }
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            string target = e.Uri;
            if (string.IsNullOrWhiteSpace(target))
            {
                e.Handled = true;
                return;
            }

            if (IsActiveTargetOrigin(target, _baseUri) && !IsCloudflareAccessUrl(target, _baseUri))
            {
                e.Handled = true;
                try
                {
                    var child = new PaperdanaWebViewForm(target, _hostConfigDir, _userDataFolder, false, _isRemoteMode, _remoteLabel, null, _sharedEnv);
                    child.Show();
                }
                catch
                {
                    try { _webView.CoreWebView2.Navigate(target); } catch { }
                }
                return;
            }

            bool isAuthContext = _isRemoteMode &&
                (IsCloudflareAccessUrl(target, _baseUri) || IsTrustedAuthRedirectUrl(target));
            if (isAuthContext)
            {
                bool hasPopupShape = e.WindowFeatures != null && (e.WindowFeatures.HasSize || e.WindowFeatures.HasPosition);
                if (hasPopupShape && _sharedEnv != null)
                {
                    CoreWebView2Deferral deferral = e.GetDeferral();
                    var popup = new AuthPopupForm(_sharedEnv, _baseUri, BackColor, delegate(string authUrl)
                    {
                        try
                        {
                            if (_webView != null && _webView.CoreWebView2 != null)
                                _webView.CoreWebView2.Navigate(authUrl);
                        }
                        catch { }
                    });
                    popup.Show(this);
                    AttachPopupWindowAsync(popup, e, deferral);
                    return;
                }

                e.Handled = true;
                try { _webView.CoreWebView2.Navigate(target); } catch { }
                return;
            }

            e.Handled = true;
            OpenExternalBrowser(target);
        }

        private async void AttachPopupWindowAsync(AuthPopupForm popup, CoreWebView2NewWindowRequestedEventArgs e, CoreWebView2Deferral deferral)
        {
            try
            {
                CoreWebView2 popupCore = await popup.InitPopupCoreAsync(_sharedEnv);
                e.NewWindow = popupCore;
                e.Handled = true;
            }
            catch
            {
                e.Handled = true;
                try { popup.Close(); } catch { }
            }
            finally
            {
                try { deferral.Complete(); } catch { }
            }
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            _downloadStartedForCurrentNav = false;
            string target = e.Uri;
            if (string.IsNullOrWhiteSpace(target)) return;
            if (target.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
                target.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ||
                target.StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            if (IsActiveTargetOrigin(target, _baseUri))
            {
                _showingInternalErrorPage = false;
                _errorPageNonce = "";
                if (_isRemoteMode && IsCloudflareAccessUrl(target, _baseUri))
                    _inAuthGateFlow = true;
                else
                    _inAuthGateFlow = false;
                return;
            }
            if (_isRemoteMode && (IsCloudflareAccessUrl(target, _baseUri) || IsTrustedAuthRedirectUrl(target)))
            {
                _showingInternalErrorPage = false;
                _errorPageNonce = "";
                _inAuthGateFlow = true;
                return;
            }

            e.Cancel = true;
            OpenExternalBrowser(target);
        }

        private static bool IsGatewayOrTunnelErrorStatus(int httpCode)
        {
            return httpCode == 502 || httpCode == 503 || httpCode == 504 || (httpCode >= 520 && httpCode <= 530);
        }

        private void SetBorderlessChrome(bool enable)
        {
            bool next = _isMainWindow && enable;
            if (_useBorderlessChrome == next) return;
            _useBorderlessChrome = next;
            if (IsHandleCreated)
            {
                if (_useBorderlessChrome)
                {
                    NativeWin32.ApplyRoundedDialogFrame(Handle, Color.Empty);
                }
                else
                {
                    bool isDark;
                    Color initCap;
                    Color initTxt;
                    ThemePaletteHelper.ResolveInitialTitleTheme(_hostConfigDir, out isDark, out initCap, out initTxt);
                    NativeWin32.ApplyTitleBarTheme(Handle, isDark, initCap, initTxt);
                }
                NativeWin32.SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0037 /* SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE */);
            }
        }

        private async void EnsureBorderlessChromeMatchesDomAsync()
        {
            if (!_isMainWindow || _webView == null || _webView.CoreWebView2 == null) return;
            try
            {
                string src = _webView.CoreWebView2.Source ?? "";
                if (!src.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                    !src.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                {
                    SetBorderlessChrome(true);
                    return;
                }
                string res = await _webView.CoreWebView2.ExecuteScriptAsync(
                    "(function(){var el=document.getElementById('desktopTitlebar');if(!el)return false;var s=getComputedStyle(el);return s.display!=='none'&&s.visibility!=='hidden'&&el.getBoundingClientRect().height>0;})()"
                );
                bool hasTitlebar = string.Equals((res ?? "").Trim(), "true", StringComparison.OrdinalIgnoreCase);
                SetBorderlessChrome(hasTitlebar);
            }
            catch
            {
                SetBorderlessChrome(false);
            }
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled)
                return;

            // Content-Disposition: attachment 응답이 다운로드로 전환되면서 중단된 내비게이션(ConnectionAborted)은
            // 서버 장애가 아니므로 오프라인 오류 화면으로 덮어쓰지 않는다.
            if (e.WebErrorStatus == CoreWebView2WebErrorStatus.ConnectionAborted &&
                (_downloadStartedForCurrentNav || (DateTime.UtcNow - _lastDownloadStartedUtc).TotalSeconds < 2.0))
            {
                _downloadStartedForCurrentNav = false;
                return;
            }

            int httpStatus = e.HttpStatusCode;
            bool isGatewayErr = IsGatewayOrTunnelErrorStatus(httpStatus);
            if (e.IsSuccess && !isGatewayErr)
            {
                NotifyZoomChangedToWeb();
                NotifyWindowStateToWeb();
                EnsureBorderlessChromeMatchesDomAsync();
                if (_isRemoteMode)
                {
                    VerifyRemotePaperdanaPageAsync();
                }
                return;
            }

            StopRemoteVerifyTimer();
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    string curSrc = _webView.CoreWebView2.Source ?? "";
                    if (e.IsSuccess && (curSrc.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
                                        curSrc.StartsWith("data:", StringComparison.OrdinalIgnoreCase)))
                    {
                        return;
                    }
                    ShowConnectionErrorPage(_initialUrl, e.WebErrorStatus, httpStatus, null, null);
                }
            }
            catch { }
        }

        private void TryDispatchAutoLoginToWeb()
        {
            if (!_isMainWindow || !_isRemoteMode || string.IsNullOrWhiteSpace(_initialUrl)) return;
            if (_webView == null || _webView.CoreWebView2 == null) return;
            if (string.Equals(_autoLoginAttemptedUrl, _initialUrl, StringComparison.OrdinalIgnoreCase)) return;

            try
            {
                string curSrc = _webView.CoreWebView2.Source ?? "";
                Uri curUri;
                if (!Uri.TryCreate(curSrc, UriKind.Absolute, out curUri) || _baseUri == null) return;
                if (!string.Equals(curUri.Scheme, _baseUri.Scheme, StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(curUri.Host, _baseUri.Host, StringComparison.OrdinalIgnoreCase) ||
                    curUri.Port != _baseUri.Port)
                {
                    // 외부 SSO / Cloudflare Access 인증 게이트 등 타 출처 페이지에는 절대 키를 전달하지 않는다.
                    return;
                }
                if (IsCloudflareAccessUrl(curSrc, _baseUri) || RemoteServerVerifier.IsKnownAuthGateUrl(curUri, _baseUri))
                {
                    // NAT-01: 동일 오리진 /cdn-cgi/access 인증 게이트 페이지에는 키를 송출하거나 플래그를 소진하지 않는다.
                    return;
                }
                string curOrigin = curUri.GetLeftPart(UriPartial.Authority);
                if (string.IsNullOrEmpty(_verifiedRemoteOrigin) ||
                    !string.Equals(_verifiedRemoteOrigin, curOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    // NAT-01: 네이티브 검증이 Paperdana 서버로 확정되기 전에는 키를 송출하지 않는다.
                    return;
                }

                string savedKey = ClientRemoteKeyStore.LoadKey(_hostConfigDir, _initialUrl);
                _autoLoginAttemptedUrl = _initialUrl;
                if (string.IsNullOrEmpty(savedKey))
                {
                    var nonePayload = new Dictionary<string, object>();
                    nonePayload["type"] = "paperdana:auto_login_none";
                    string noneJson = new JavaScriptSerializer().Serialize(nonePayload);
                    _webView.CoreWebView2.PostWebMessageAsJson(noneJson);
                    return;
                }

                var payload = new Dictionary<string, object>();
                payload["type"] = "paperdana:auto_login";
                payload["key"] = savedKey;
                string json = new JavaScriptSerializer().Serialize(payload);
                _webView.CoreWebView2.PostWebMessageAsJson(json);
            }
            catch { }
        }

        private void StopRemoteVerifyTimer()
        {
            try
            {
                if (_remoteVerifyTimer != null)
                {
                    _remoteVerifyTimer.Stop();
                    _remoteVerifyTimer.Dispose();
                    _remoteVerifyTimer = null;
                }
            }
            catch { }
        }

        private void ShowConnectionErrorPage(
            string targetUrl,
            CoreWebView2WebErrorStatus status,
            int httpStatus,
            string customTitle,
            string customDetail)
        {
            try
            {
                if (_webView == null || _webView.CoreWebView2 == null)
                    return;

                bool isDark;
                Color capColor;
                Color txtColor;
                string themeStyle;
                ThemePaletteHelper.ResolveInitialTitleTheme(_hostConfigDir, out isDark, out capColor, out txtColor, out themeStyle);
                _isDarkTheme = isDark;
                _errorPageNonce = Guid.NewGuid().ToString("N");
                _showingInternalErrorPage = true;
                string html = BuildConnectionErrorHtml(
                    targetUrl,
                    _isRemoteMode,
                    _isMainWindow,
                    _isDebugMode,
                    GetRemoteTargetSummary(),
                    status,
                    httpStatus,
                    isDark,
                    capColor,
                    themeStyle,
                    true,
                    customTitle,
                    customDetail,
                    _errorPageNonce);
                if (Encoding.UTF8.GetByteCount(html) >= 1950000)
                {
                    html = BuildConnectionErrorHtml(
                        targetUrl,
                        _isRemoteMode,
                        _isMainWindow,
                        _isDebugMode,
                        GetRemoteTargetSummary(),
                        status,
                        httpStatus,
                        isDark,
                        capColor,
                        themeStyle,
                        false,
                        customTitle,
                        customDetail,
                        _errorPageNonce);
                }
                try
                {
                    _webView.CoreWebView2.NavigateToString(html);
                }
                catch
                {
                    string liteHtml = BuildConnectionErrorHtml(
                        targetUrl,
                        _isRemoteMode,
                        _isMainWindow,
                        _isDebugMode,
                        GetRemoteTargetSummary(),
                        status,
                        httpStatus,
                        isDark,
                        capColor,
                        themeStyle,
                        false,
                        customTitle,
                        customDetail,
                        _errorPageNonce);
                    _webView.CoreWebView2.NavigateToString(liteHtml);
                }
            }
            catch { }
        }

        private static string FormatVerifyFailDisplayUrl(string rawUrl)
        {
            if (string.IsNullOrEmpty(rawUrl)) return rawUrl;
            Uri u;
            if (Uri.TryCreate(rawUrl, UriKind.Absolute, out u))
            {
                string clean = u.GetLeftPart(UriPartial.Path);
                if (!string.IsNullOrEmpty(u.Query) && rawUrl.Length <= 140)
                    clean = rawUrl;
                return clean;
            }
            return rawUrl.Length > 140 ? (rawUrl.Substring(0, 140) + "...") : rawUrl;
        }

        private void ShowNotPaperdanaErrorPage(string failedUrl)
        {
            string target = string.IsNullOrEmpty(failedUrl) ? _initialUrl : failedUrl;
            string displayTarget = FormatVerifyFailDisplayUrl(target);
            ShowConnectionErrorPage(
                displayTarget,
                CoreWebView2WebErrorStatus.UnexpectedError,
                0,
                "Paperdana 서버가 아닙니다",
                string.Format("{0} · 유효한 Paperdana 서버 응답(/api/version)을 확인할 수 없어 연결을 차단했습니다.", displayTarget));
        }

        private async void VerifyRemotePaperdanaPageAsync()
        {
            try
            {
                if (!_isRemoteMode || _webView == null || _webView.CoreWebView2 == null || _baseUri == null)
                    return;

                string curSrc = _webView.CoreWebView2.Source ?? "";
                if (string.IsNullOrEmpty(curSrc) ||
                    curSrc.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
                    curSrc.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ||
                    curSrc.StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }

                if (IsCloudflareAccessUrl(curSrc, _baseUri))
                {
                    _inAuthGateFlow = true;
                    return;
                }

                if (!IsActiveTargetOrigin(curSrc, _baseUri))
                {
                    if (IsTrustedAuthRedirectUrl(curSrc))
                    {
                        _inAuthGateFlow = true;
                        return;
                    }
                    return;
                }
                _inAuthGateFlow = false;

                Uri curUri;
                string curOrigin = "";
                if (!Uri.TryCreate(curSrc, UriKind.Absolute, out curUri)) return;
                if (RemoteServerVerifier.IsKnownAuthGateUrl(curUri, _baseUri))
                {
                    _inAuthGateFlow = true;
                    return;
                }
                curOrigin = curUri.GetLeftPart(UriPartial.Authority);

                if (!string.IsNullOrEmpty(_verifiedRemoteOrigin) &&
                    !string.IsNullOrEmpty(curOrigin) &&
                    string.Equals(_verifiedRemoteOrigin, curOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    TryDispatchAutoLoginToWeb();
                    return;
                }

                StopRemoteVerifyTimer();
                string nonce = Guid.NewGuid().ToString("N");
                _remoteVerifyNonce = nonce;

                // NAT-01: 페이지 JS fetch 주입 대신 WebView2 쿠키 스토어(CF_Authorization 등) 연동 네이티브 HTTP 검증 수행
                string cookieHeader = "";
                try
                {
                    var cookies = await _webView.CoreWebView2.CookieManager.GetCookiesAsync(curOrigin);
                    if (cookies != null && cookies.Count > 0)
                    {
                        var pairs = new List<string>(cookies.Count);
                        foreach (var c in cookies)
                        {
                            if (c != null && !string.IsNullOrEmpty(c.Name))
                                pairs.Add(c.Name + "=" + (c.Value ?? ""));
                        }
                        cookieHeader = string.Join("; ", pairs.ToArray());
                    }
                }
                catch { }

                RemoteServerProbeResult probe = await Task.Run(() => RemoteServerVerifier.ProbePaperdanaServer(curOrigin, cookieHeader));
                if (IsDisposed || !string.Equals(nonce, _remoteVerifyNonce, StringComparison.Ordinal))
                    return;

                string srcNow = "";
                try
                {
                    if (_webView != null && _webView.CoreWebView2 != null)
                        srcNow = _webView.CoreWebView2.Source ?? "";
                }
                catch { }

                if (probe != null && probe.Kind == RemoteServerProbeKind.VerifiedPaperdana)
                {
                    _verifiedRemoteOrigin = curOrigin;
                    NotifyWindowStateToWeb();
                    NotifyZoomChangedToWeb();
                    TryDispatchAutoLoginToWeb();
                    return;
                }
                if (probe != null && probe.Kind == RemoteServerProbeKind.AuthGate)
                {
                    _inAuthGateFlow = true;
                    return;
                }
                _verifiedRemoteOrigin = "";
                ShowNotPaperdanaErrorPage(string.IsNullOrEmpty(srcNow) ? curSrc : srcNow);
            }
            catch { }
        }

        private static string HtmlEncode(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            return raw.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
        }

        private static string ToCssHex(Color c)
        {
            return string.Format("#{0:x2}{1:x2}{2:x2}", c.R, c.G, c.B);
        }

        private static string LoadEmbeddedResourceDataUri(string resourceName, string mimeType)
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream stream = asm.GetManifestResourceStream(resourceName))
                {
                    if (stream == null) return "";
                    using (var ms = new MemoryStream())
                    {
                        stream.CopyTo(ms);
                        byte[] bytes = ms.ToArray();
                        if (bytes.Length == 0) return "";
                        return "data:" + mimeType + ";base64," + Convert.ToBase64String(bytes);
                    }
                }
            }
            catch { return ""; }
        }

        private static string _cachedOfflineFontCss;

        private static string GetOfflineFontFaceCss()
        {
            if (_cachedOfflineFontCss != null)
                return _cachedOfflineFontCss;

            var css = new StringBuilder();
            string korUri = LoadEmbeddedResourceDataUri("PaperdanaWebFontKorWoff2", "font/woff2");
            string latinUri = LoadEmbeddedResourceDataUri("PaperdanaWebFontLatinWoff2", "font/woff2");

            if (!string.IsNullOrEmpty(korUri))
            {
                css.Append("@font-face{font-family:'Pretendard GOV';font-style:normal;font-weight:100 900;font-display:swap;");
                css.Append("src:url('").Append(korUri).Append("') format('woff2');");
                css.Append("unicode-range:U+AC00-D7A3;}");
            }
            if (!string.IsNullOrEmpty(latinUri))
            {
                css.Append("@font-face{font-family:'Pretendard GOV';font-style:normal;font-weight:100 900;font-display:swap;");
                css.Append("src:url('").Append(latinUri).Append("') format('woff2');");
                css.Append("unicode-range:U+0020-007E,U+00A0-02FF,U+2000-206F,U+2190-21FF,U+3000-303F,U+3131-318E;}");
            }
            _cachedOfflineFontCss = css.ToString();
            return _cachedOfflineFontCss;
        }

        private static string DescribeWebErrorStatusKo(CoreWebView2WebErrorStatus status, int httpStatus)
        {
            if (httpStatus == 504 || httpStatus == 522 || httpStatus == 524)
                return "응답 시간 초과";
            if (httpStatus == 525 || httpStatus == 526)
                return "보안 연결 오류";
            if (httpStatus == 502 || httpStatus == 503 || (httpStatus >= 520 && httpStatus <= 530))
                return "서버 응답 없음";

            switch (status)
            {
                case CoreWebView2WebErrorStatus.Timeout:
                    return "응답 시간 초과";
                case CoreWebView2WebErrorStatus.HostNameNotResolved:
                    return "서버 주소를 찾을 수 없음";
                case CoreWebView2WebErrorStatus.ServerUnreachable:
                case CoreWebView2WebErrorStatus.CannotConnect:
                case CoreWebView2WebErrorStatus.ConnectionAborted:
                case CoreWebView2WebErrorStatus.ConnectionReset:
                case CoreWebView2WebErrorStatus.Disconnected:
                    return "서버 응답 없음";
                case CoreWebView2WebErrorStatus.CertificateCommonNameIsIncorrect:
                case CoreWebView2WebErrorStatus.CertificateExpired:
                case CoreWebView2WebErrorStatus.CertificateIsInvalid:
                case CoreWebView2WebErrorStatus.ClientCertificateContainsErrors:
                case CoreWebView2WebErrorStatus.ErrorHttpInvalidServerResponse:
                    return "보안 연결 오류";
                default:
                    return "";
            }
        }

        private static string BuildConnectionErrorHtml(
            string targetUrl,
            bool isRemote,
            bool isMainWindow,
            bool isDebug,
            string remoteTargetSummary,
            CoreWebView2WebErrorStatus status,
            int httpStatus,
            bool isDark,
            Color capColor,
            string themeStyle,
            bool includeEmbeddedFonts,
            string customTitle = null,
            string customDetail = null,
            string errorNonce = "")
        {
            string st = string.IsNullOrWhiteSpace(themeStyle) ? "latte" : themeStyle.Trim().ToLowerInvariant();
            string tbBg = ToCssHex(capColor);
            string bg;
            string fg;
            string muted;
            string divider;
            string secBg;
            string secHover;
            string secBorder;
            string accent;
            string accentHover;
            string accentActive;
            string brandGrad0;
            string brandGrad1;
            string closeHover;

            if (isDark)
            {
                if (st == "obsidian")
                {
                    bg = "#0b0d14";
                    fg = "#f8fafc";
                    muted = "#94a3b8";
                    divider = "rgba(255,255,255,0.10)";
                    secBg = "#12141c";
                    secHover = "#1b1f2b";
                    secBorder = "rgba(255,255,255,0.14)";
                    accent = "#2563eb";
                    accentHover = "#3b82f6";
                    accentActive = "#1d4ed8";
                    brandGrad0 = "#2563eb";
                    brandGrad1 = "#8b5cf6";
                    closeHover = "#ef4444";
                }
                else if (st == "solarized")
                {
                    bg = "#002b36";
                    fg = "#eee8d5";
                    muted = "#93a1a1";
                    divider = "rgba(147,161,161,0.20)";
                    secBg = "#073642";
                    secHover = "#0c4655";
                    secBorder = "rgba(147,161,161,0.26)";
                    accent = "#268bd2";
                    accentHover = "#389ce0";
                    accentActive = "#1e76b5";
                    brandGrad0 = "#268bd2";
                    brandGrad1 = "#6c71c4";
                    closeHover = "#dc322f";
                }
                else if (st == "dana")
                {
                    // Dana & Pepper - Red Dark
                    bg = "#141210";
                    fg = "#fbf9f5";
                    muted = "#a89c8e";
                    divider = "rgba(222,214,195,0.14)";
                    secBg = "#1c1917";
                    secHover = "#292420";
                    secBorder = "rgba(222,214,195,0.18)";
                    accent = "#c2410c";
                    accentHover = "#ea580c";
                    accentActive = "#9a3412";
                    brandGrad0 = "#ea580c";
                    brandGrad1 = "#9a3412";
                    closeHover = "#ef4444";
                }
                else
                {
                    // Dana & Pepper - Latte Dark (기본)
                    st = "latte";
                    bg = "#191513";
                    fg = "#faf5ef";
                    muted = "#b3a293";
                    divider = "rgba(232,217,202,0.14)";
                    secBg = "#231d1a";
                    secHover = "#2f2723";
                    secBorder = "rgba(232,217,202,0.18)";
                    accent = "#9d7052";
                    accentHover = "#b28464";
                    accentActive = "#855c42";
                    brandGrad0 = "#d1a482";
                    brandGrad1 = "#916649";
                    closeHover = "#eb938c";
                }
            }
            else
            {
                if (st == "clean")
                {
                    bg = "#f8fafc";
                    fg = "#0f172a";
                    muted = "#475569";
                    divider = "rgba(15,23,42,0.10)";
                    secBg = "#ffffff";
                    secHover = "#f1f5f9";
                    secBorder = "rgba(148,163,184,0.45)";
                    accent = "#2563eb";
                    accentHover = "#1d4ed8";
                    accentActive = "#1e40af";
                    brandGrad0 = "#2563eb";
                    brandGrad1 = "#0284c7";
                    closeHover = "#dc2626";
                }
                else if (st == "solarized")
                {
                    bg = "#fdf6e3";
                    fg = "#073642";
                    muted = "#586e75";
                    divider = "rgba(101,123,131,0.22)";
                    secBg = "#eee8d5";
                    secHover = "#e6dfcd";
                    secBorder = "rgba(101,123,131,0.32)";
                    accent = "#268bd2";
                    accentHover = "#389ce0";
                    accentActive = "#1e76b5";
                    brandGrad0 = "#268bd2";
                    brandGrad1 = "#2aa198";
                    closeHover = "#dc322f";
                }
                else if (st == "dana")
                {
                    // Dana & Pepper - Red Light
                    bg = "#fbf9f5";
                    fg = "#1c1917";
                    muted = "#574c3f";
                    divider = "rgba(222,214,195,0.85)";
                    secBg = "#f7f3e9";
                    secHover = "#efe9da";
                    secBorder = "rgba(168,159,147,0.48)";
                    accent = "#9a3412";
                    accentHover = "#b45309";
                    accentActive = "#7c2d12";
                    brandGrad0 = "#c2410c";
                    brandGrad1 = "#6b220a";
                    closeHover = "#b91c1c";
                }
                else
                {
                    // Dana & Pepper - Latte Light (기본)
                    st = "latte";
                    bg = "#fdfbf8";
                    fg = "#281f1a";
                    muted = "#736052";
                    divider = "rgba(181,163,146,0.42)";
                    secBg = "#f7f2eb";
                    secHover = "#efe7dc";
                    secBorder = "rgba(181,163,146,0.52)";
                    accent = "#966b4e";
                    accentHover = "#80573d";
                    accentActive = "#6d4832";
                    brandGrad0 = "#bc8d6b";
                    brandGrad1 = "#7f573e";
                    closeHover = "#b84a42";
                }
            }

            string wmUri = (st == "latte")
                ? (LoadEmbeddedResourceDataUri(isDark ? "PaperdanaWordmarkDark" : "PaperdanaWordmark", "image/png"))
                : "";
            if (st == "latte" && string.IsNullOrEmpty(wmUri))
                wmUri = LoadEmbeddedResourceDataUri("PaperdanaWordmark", "image/png");

            string title = !string.IsNullOrEmpty(customTitle)
                ? customTitle
                : (isRemote ? "원격 서버에 연결할 수 없음" : "로컬 서버에 연결할 수 없음");
            string statusKo = DescribeWebErrorStatusKo(status, httpStatus);
            string targetLine = !string.IsNullOrEmpty(customDetail)
                ? customDetail
                : (string.IsNullOrEmpty(statusKo)
                    ? targetUrl
                    : string.Format("{0} · {1}", targetUrl, statusKo));

            var sb = new StringBuilder();
            sb.Append("<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\">");
            sb.Append("<title>Paperdana</title>");
            sb.Append("<style>");
            if (includeEmbeddedFonts)
                sb.Append(GetOfflineFontFaceCss());
            sb.Append("*{box-sizing:border-box;}");
            sb.Append("body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 24px;");
            sb.Append("font-family:'Pretendard GOV','Pretendard','Segoe UI','Malgun Gothic',sans-serif;");
            sb.Append("background:").Append(bg).Append(";color:").Append(fg).Append(";-webkit-font-smoothing:antialiased;}");
            sb.Append(".sheet{width:100%;max-width:380px;}");
            sb.Append(".brand-row{display:flex;align-items:center;gap:10px;padding-bottom:16px;margin-bottom:22px;border-bottom:1px solid ").Append(divider).Append(";}");
            sb.Append(".brand-wm{display:block;height:26px;width:auto;}");
            sb.Append(".brand-text{font-size:20px;font-weight:700;letter-spacing:-0.025em;background:linear-gradient(135deg,").Append(brandGrad0).Append(" 0%,").Append(brandGrad1).Append(" 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;}");
            sb.Append("h1{margin:0 0 8px 0;font-size:18px;font-weight:600;line-height:1.38;letter-spacing:-0.02em;color:").Append(fg).Append(";}");
            sb.Append(".target{margin:0 0 24px 0;font-size:13.5px;line-height:1.5;color:").Append(muted).Append(";word-break:break-all;}");
            sb.Append(".actions{display:flex;flex-direction:column;gap:8px;width:100%;}");
            sb.Append("button{display:flex;align-items:center;justify-content:center;width:100%;height:40px;padding:0 16px;");
            sb.Append("border-radius:6px;font-family:inherit;font-size:13.5px;font-weight:600;cursor:pointer;");
            sb.Append("background:").Append(secBg).Append(";color:").Append(fg).Append(";border:1px solid ").Append(secBorder).Append(";");
            sb.Append("transition:background-color .14s ease,border-color .14s ease;}");
            sb.Append("button:hover{background:").Append(secHover).Append(";}");
            sb.Append("button.primary{background:").Append(accent).Append(";border-color:").Append(accent).Append(";color:#ffffff;}");
            sb.Append("button.primary:hover{background:").Append(accentHover).Append(";border-color:").Append(accentHover).Append(";}");
            sb.Append("button.primary:active{background:").Append(accentActive).Append(";border-color:").Append(accentActive).Append(";}");
            sb.Append("button.primary:focus-visible,button:focus-visible{outline:2px solid ").Append(accent).Append(";outline-offset:2px;}");
            if (isMainWindow)
            {
                sb.Append("body{padding:0;flex-direction:column;justify-content:flex-start;align-items:stretch;}");
                sb.Append(".tb{height:34px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;padding-left:10px;background:").Append(tbBg).Append(";border-bottom:1px solid ").Append(divider).Append(";-webkit-app-region:drag;user-select:none;}");
                sb.Append(".tb-left{display:flex;align-items:center;gap:8px;min-width:0;}");
                sb.Append(".tb-brand{display:inline-flex;align-items:center;gap:6px;flex-shrink:0;pointer-events:none;}");
                sb.Append(".tb-brand-word{font-size:13px;font-weight:700;letter-spacing:-0.02em;background:linear-gradient(135deg,").Append(brandGrad0).Append(" 0%,").Append(brandGrad1).Append(" 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;}");
                string pillShadow = isDark ? "0 4px 12px rgba(0,0,0,0.40)" : "0 2px 6px rgba(28,25,23,0.10)";
                sb.Append(".tb-debug-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:9999px;border:1px solid ").Append(divider).Append(";background:").Append(bg).Append(";color:").Append(fg).Append(";box-shadow:").Append(pillShadow).Append(";font-size:11.5px;font-weight:600;line-height:1;white-space:nowrap;pointer-events:none;}");
                sb.Append(".tb-debug-pill svg{flex-shrink:0;color:").Append(muted).Append(";}");
                sb.Append(".tb-center{flex:1;height:100%;min-width:12px;pointer-events:none;}");
                sb.Append(".tb-remote-pill{display:inline-flex;align-items:center;gap:5px;height:22px;min-width:0;max-width:340px;padding:0 8px;border-radius:9999px;border:1px solid ").Append(divider).Append(";background:").Append(bg).Append(";color:").Append(fg).Append(";box-shadow:").Append(pillShadow).Append(";font-size:11.5px;font-weight:600;line-height:1;overflow:hidden;white-space:nowrap;cursor:pointer;pointer-events:auto;-webkit-app-region:no-drag;font-family:inherit;}");
                sb.Append(".tb-remote-pill:hover{border-color:").Append(accent).Append(";background:").Append(secHover).Append(";}");
                sb.Append(".tb-remote-pill:focus,.tb-win-btn:focus{outline:none;}");
                sb.Append(".tb-remote-pill:focus-visible{outline:none;border-color:").Append(accent).Append(";}");
                sb.Append(".tb-remote-pill svg{flex-shrink:0;color:").Append(accent).Append(";}");
                sb.Append(".tb-remote-pill span{overflow:hidden;text-overflow:ellipsis;}");
                sb.Append(".tb-right{display:flex;align-items:stretch;height:100%;-webkit-app-region:no-drag;}");
                sb.Append(".tb-win-btn{width:42px;height:100%;border:none;background:transparent;color:").Append(muted).Append(";padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:0;cursor:pointer;}");
                sb.Append(".tb-win-btn:hover{background:").Append(secHover).Append(";color:").Append(fg).Append(";}");
                sb.Append(".tb-win-btn:focus-visible{outline:none;box-shadow:inset 0 0 0 1.5px ").Append(accent).Append(";}");
                sb.Append(".tb-win-btn.close:hover{background:").Append(closeHover).Append(";color:#ffffff;}");
                sb.Append(".err-wrap{flex:1;display:flex;align-items:center;justify-content:center;padding:32px 24px;}");
            }
            sb.Append("</style></head><body>");
            if (isMainWindow)
            {
                // v0.15 Dana 접힌 한지 브랜드 아이콘 (favicon.svg 동일 경로 + 활성 테마 그라디언트 동기화)
                sb.Append("<header class=\"tb\" id=\"desktopTitlebar\"><div class=\"tb-left\"><span class=\"tb-brand\" aria-hidden=\"true\">");
                sb.Append("<svg width=\"20\" height=\"20\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"pdg\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"100%\"><stop offset=\"0%\" stop-color=\"")
                  .Append(brandGrad0).Append("\"/><stop offset=\"100%\" stop-color=\"").Append(brandGrad1).Append("\"/></linearGradient></defs>");
                sb.Append("<path d=\"M20 0 H72 L100 28 V80 A20 20 0 0 1 80 100 H20 A20 20 0 0 1 0 80 V20 A20 20 0 0 1 20 0 Z\" fill=\"url(#pdg)\"/>");
                sb.Append("<g fill=\"#fffdf9\"><path d=\"M23 65 V55 H32.2 Q34.1 55 35.6 54.3 Q37.1 53.6 38.0 52.3 Q38.9 51.0 38.9 49.5 Q38.9 48.0 38.0 46.8 Q37.1 45.6 35.6 45.0 Q34.1 44.5 32.2 44.5 H23 V35 H34.4 Q39.0 35 42.6 36.8 Q46.1 38.5 48.1 41.8 Q50.1 45.0 50.1 49.6 Q50.1 54.1 48.1 57.4 Q46.1 60.7 42.6 62.8 Q39.0 65.0 34.4 65.0 Z M15 80 V35 H25 V80 Z\"/>");
                sb.Append("<path d=\"M67.0 80.5 Q62.3 80.5 58.8 78.4 Q55.3 76.2 53.3 72.5 Q51.3 68.8 51.3 64.0 Q51.3 59.2 53.3 55.5 Q55.3 51.8 58.8 49.7 Q62.2 47.6 67.0 47.6 Q70.0 47.6 72.6 48.7 Q75.2 49.8 76.9 51.7 Q78.6 53.6 79.0 56.1 V71.4 Q78.6 73.8 76.9 76.0 Q75.2 78.1 72.6 79.3 Q70.0 80.5 67.0 80.5 Z M69.0 70.5 Q70.9 70.5 72.3 69.7 Q73.7 68.8 74.5 67.4 Q75.3 65.9 75.3 64.0 Q75.3 62.1 74.5 60.7 Q73.7 59.3 72.3 58.4 Q70.9 57.5 69.1 57.5 Q67.3 57.5 65.9 58.4 Q64.5 59.3 63.7 60.7 Q62.9 62.2 62.9 64.0 Q62.9 65.9 63.7 67.3 Q64.4 68.8 65.9 69.6 Q67.3 70.5 69.0 70.5 Z M85 80 H75 V71.4 L76.6 63.6 L75 56.0 V34 H85 Z\"/></g>");
                sb.Append("<path d=\"M72 0 V20 A8 8 0 0 0 80 28 H100 V31.5 H79 A9.5 9.5 0 0 1 69.5 22 V3 Z\" fill=\"#523421\" fill-opacity=\"0.13\"/>");
                sb.Append("<path d=\"M72 0 V20 A8 8 0 0 0 80 28 H100 Z\" fill=\"#fffdf9\"/></svg>");
                sb.Append("<span class=\"tb-brand-word\">Paperdana</span></span>");
                if (isDebug)
                {
                    sb.Append("<span class=\"tb-debug-pill\" aria-label=\"개발 디버그 모드\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m14 13-8.381 8.38a1 1 0 0 1-3.001-3L11 9.999\"/><path d=\"M15.973 4.027A13 13 0 0 0 5.902 2.373c-1.398.342-1.092 2.158.277 2.601a19.9 19.9 0 0 1 5.822 3.024\"/><path d=\"M16.001 11.999a19.9 19.9 0 0 1 3.024 5.824c.444 1.369 2.26 1.676 2.603.278A13 13 0 0 0 20 8.069\"/><path d=\"M18.352 3.352a1.205 1.205 0 0 0-1.704 0l-5.296 5.296a1.205 1.205 0 0 0 0 1.704l2.296 2.296a1.205 1.205 0 0 0 1.704 0l5.296-5.296a1.205 1.205 0 0 0 0-1.704z\"/></svg><span>디버그</span></span>");
                }
                if (isRemote)
                {
                    sb.Append("<button type=\"button\" class=\"tb-remote-pill\" onclick=\"send('open_connect')\" aria-label=\"서버 연결 설정\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"16\" y=\"16\" width=\"6\" height=\"6\" rx=\"1\"/><rect x=\"2\" y=\"16\" width=\"6\" height=\"6\" rx=\"1\"/><rect x=\"9\" y=\"2\" width=\"6\" height=\"6\" rx=\"1\"/><path d=\"M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3\"/><path d=\"M12 12V8\"/></svg><span>")
                      .Append(HtmlEncode(remoteTargetSummary ?? "원격 서버"))
                      .Append("</span></button>");
                }
                sb.Append("</div><div class=\"tb-center\"></div>");
                sb.Append("<div class=\"tb-right\">");
                sb.Append("<button type=\"button\" class=\"tb-win-btn\" onclick=\"winCmd('paperdana:win_minimize')\" aria-label=\"최소화\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><line x1=\"5\" y1=\"12\" x2=\"19\" y2=\"12\"/></svg></button>");
                sb.Append("<button type=\"button\" class=\"tb-win-btn\" onclick=\"winCmd('paperdana:win_toggle_maximize')\" aria-label=\"최대화\"><svg width=\"11\" height=\"11\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"1\"/></svg></button>");
                sb.Append("<button type=\"button\" class=\"tb-win-btn close\" onclick=\"winCmd('paperdana:win_close')\" aria-label=\"닫기\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><line x1=\"18\" y1=\"6\" x2=\"6\" y2=\"18\"/><line x1=\"6\" y1=\"6\" x2=\"18\" y2=\"18\"/></svg></button>");
                sb.Append("</div></header><div class=\"err-wrap\">");
            }
            sb.Append("<main class=\"sheet\">");
            sb.Append("<div class=\"brand-row\">");
            if (!string.IsNullOrEmpty(wmUri))
                sb.Append("<img class=\"brand-wm\" src=\"").Append(wmUri).Append("\" alt=\"Paperdana\">");
            else
                sb.Append("<span class=\"brand-text\">Paperdana</span>");
            sb.Append("</div>");
            sb.Append("<h1>").Append(HtmlEncode(title)).Append("</h1>");
            sb.Append("<p class=\"target\">").Append(HtmlEncode(targetLine)).Append("</p>");
            sb.Append("<div class=\"actions\">");
            sb.Append("<button class=\"primary\" onclick=\"send('retry')\">다시 시도</button>");
            sb.Append("<button onclick=\"send('open_connect')\">원격 서버 연결 설정...</button>");
            if (isRemote)
                sb.Append("<button onclick=\"send('switch_local')\">내 PC 로컬 서버로 연결</button>");
            sb.Append("</div></main>");
            if (isMainWindow)
                sb.Append("</div>");
            string safeNonce = (errorNonce ?? "").Replace("'", "").Replace("\\", "");
            sb.Append("<script>var _EN='" + safeNonce + "';function send(a){try{window.chrome.webview.postMessage({type:'paperdana:nav_action',action:a,nonce:_EN});}catch(e){}}function winCmd(t){try{window.chrome.webview.postMessage({type:t,nonce:_EN});}catch(e){}}(function(){var tb=document.getElementById('desktopTitlebar');if(!tb)return;var lt=0,lx=0,ly=0;tb.addEventListener('contextmenu',function(e){e.preventDefault();});tb.addEventListener('mousedown',function(e){if(e.button!==0)return;var btn=e.target.closest('button,a,input');if(btn){if(btn.matches('button')){e.preventDefault();if(document.activeElement&&tb.contains(document.activeElement)&&document.activeElement.blur)document.activeElement.blur();}return;}if(document.activeElement&&tb.contains(document.activeElement)&&document.activeElement.blur)document.activeElement.blur();e.preventDefault();var now=Date.now();if(now-lt<400&&Math.hypot(e.clientX-lx,e.clientY-ly)<=6){lt=0;winCmd('paperdana:win_toggle_maximize');return;}lt=now;lx=e.clientX;ly=e.clientY;winCmd('paperdana:win_drag');});})();</script>");
            sb.Append("</body></html>");
            return sb.ToString();
        }

        private void PostDownloadEventToWeb(Dictionary<string, object> payload)
        {
            try
            {
                if (_webView == null || _webView.CoreWebView2 == null) return;
                string json = new JavaScriptSerializer().Serialize(payload);
                if (InvokeRequired)
                {
                    BeginInvoke(new Action(delegate
                    {
                        try
                        {
                            if (_webView != null && _webView.CoreWebView2 != null)
                            {
                                _webView.CoreWebView2.PostWebMessageAsJson(json);
                            }
                        }
                        catch { }
                    }));
                }
                else
                {
                    _webView.CoreWebView2.PostWebMessageAsJson(json);
                }
            }
            catch { }
        }

        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            _downloadStartedForCurrentNav = true;
            _lastDownloadStartedUtc = DateTime.UtcNow;
            e.Handled = true;
            CoreWebView2Deferral deferral = e.GetDeferral();
            string suggestedPath = e.ResultFilePath;
            CoreWebView2DownloadOperation op = e.DownloadOperation;
            string downloadId = Guid.NewGuid().ToString("N");

            BeginInvoke(new Action(delegate
            {
                string suggestedName = !string.IsNullOrWhiteSpace(suggestedPath)
                    ? Path.GetFileName(suggestedPath)
                    : "download";
                try
                {
                    string ext = Path.GetExtension(suggestedName);
                    string filter = string.IsNullOrEmpty(ext)
                        ? "모든 파일 (*.*)|*.*"
                        : string.Format("{0} 파일 (*{1})|*{1}|모든 파일 (*.*)|*.*", ext.TrimStart('.').ToUpperInvariant(), ext);

                    using (var dlg = new SaveFileDialog())
                    {
                        dlg.Title = "다른 이름으로 저장";
                        dlg.InitialDirectory = _lastDownloadDir;
                        dlg.FileName = suggestedName;
                        dlg.Filter = filter;
                        dlg.AddExtension = !string.IsNullOrEmpty(ext);
                        dlg.OverwritePrompt = true;

                        if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.FileName))
                        {
                            string chosenPath = dlg.FileName;
                            string chosenName = Path.GetFileName(chosenPath);
                            e.ResultFilePath = chosenPath;
                            string chosenDir = Path.GetDirectoryName(chosenPath);
                            if (!string.IsNullOrEmpty(chosenDir) && Directory.Exists(chosenDir))
                            {
                                _lastDownloadDir = chosenDir;
                            }
                            if (_recentDownloadPaths.Add(chosenPath))
                            {
                                _recentDownloadOrder.Enqueue(chosenPath);
                                while (_recentDownloadOrder.Count > 50)
                                {
                                    string evicted = _recentDownloadOrder.Dequeue();
                                    _recentDownloadPaths.Remove(evicted);
                                }
                            }

                            long totalBytes = (op != null && op.TotalBytesToReceive.HasValue) ? (long)op.TotalBytesToReceive.Value : 0;
                            PostDownloadEventToWeb(new Dictionary<string, object>
                            {
                                { "type", "paperdana:download_started" },
                                { "id", downloadId },
                                { "filename", chosenName },
                                { "totalBytes", totalBytes }
                            });

                            if (op != null)
                            {
                                bool terminalSent = false;
                                DateTime lastProgressUtc = DateTime.MinValue;
                                Action checkTerminalState = delegate
                                {
                                    if (terminalSent) return;
                                    if (op.State == CoreWebView2DownloadState.Completed)
                                    {
                                        terminalSent = true;
                                        PostDownloadEventToWeb(new Dictionary<string, object>
                                        {
                                            { "type", "paperdana:download_completed" },
                                            { "id", downloadId },
                                            { "filename", chosenName },
                                            { "path", chosenPath }
                                        });
                                    }
                                    else if (op.State == CoreWebView2DownloadState.Interrupted)
                                    {
                                        terminalSent = true;
                                        if (op.InterruptReason == CoreWebView2DownloadInterruptReason.UserCanceled)
                                        {
                                            PostDownloadEventToWeb(new Dictionary<string, object>
                                            {
                                                { "type", "paperdana:download_canceled" },
                                                { "id", downloadId },
                                                { "filename", chosenName }
                                            });
                                        }
                                        else
                                        {
                                            PostDownloadEventToWeb(new Dictionary<string, object>
                                            {
                                                { "type", "paperdana:download_failed" },
                                                { "id", downloadId },
                                                { "filename", chosenName },
                                                { "reason", op.InterruptReason.ToString() }
                                            });
                                        }
                                    }
                                };

                                op.BytesReceivedChanged += delegate
                                {
                                    try
                                    {
                                        if (terminalSent) return;
                                        DateTime now = DateTime.UtcNow;
                                        long rec = op.BytesReceived;
                                        long tot = op.TotalBytesToReceive.HasValue ? (long)op.TotalBytesToReceive.Value : 0;
                                        if ((now - lastProgressUtc).TotalMilliseconds < 120 && (tot <= 0 || rec < tot))
                                        {
                                            return;
                                        }
                                        lastProgressUtc = now;
                                        PostDownloadEventToWeb(new Dictionary<string, object>
                                        {
                                            { "type", "paperdana:download_progress" },
                                            { "id", downloadId },
                                            { "filename", chosenName },
                                            { "bytesReceived", rec },
                                            { "totalBytes", tot }
                                        });
                                    }
                                    catch { }
                                };

                                op.StateChanged += delegate
                                {
                                    try { checkTerminalState(); }
                                    catch { }
                                };
                                try { checkTerminalState(); } catch { }
                            }
                        }
                        else
                        {
                            e.Cancel = true;
                            PostDownloadEventToWeb(new Dictionary<string, object>
                            {
                                { "type", "paperdana:download_canceled" },
                                { "id", downloadId },
                                { "filename", suggestedName }
                            });
                        }
                    }
                }
                catch
                {
                    e.Cancel = true;
                    PostDownloadEventToWeb(new Dictionary<string, object>
                    {
                        { "type", "paperdana:download_failed" },
                        { "id", downloadId },
                        { "filename", suggestedName },
                        { "reason", "저장 대화상자 오류" }
                    });
                }
                finally
                {
                    try { deferral.Complete(); } catch { }
                }
            }));
        }

        public static bool IsActiveTargetOrigin(string candidateUrl, Uri baseUri)
        {
            Uri target;
            if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out target)) return false;
            if (!string.Equals(target.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(target.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            if (baseUri == null) return target.IsLoopback;
            if (!string.Equals(target.Scheme, baseUri.Scheme, StringComparison.OrdinalIgnoreCase)) return false;
            if (target.Port != baseUri.Port) return false;
            return string.Equals(target.Host, baseUri.Host, StringComparison.OrdinalIgnoreCase) ||
                   (target.IsLoopback && baseUri.IsLoopback);
        }

        private static bool IsCloudflareAccessUrl(string candidateUrl, Uri baseUri)
        {
            Uri target;
            if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out target)) return false;
            string host = (target.Host ?? "").Trim().ToLowerInvariant();
            if (host.EndsWith(".cloudflareaccess.com") || host == "cloudflareaccess.com")
                return true;
            if (IsActiveTargetOrigin(candidateUrl, baseUri) &&
                target.AbsolutePath.StartsWith("/cdn-cgi/access", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }

        private static bool IsTrustedAuthRedirectUrl(string candidateUrl)
        {
            Uri target;
            if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out target)) return false;
            if (!string.Equals(target.Scheme, "https", StringComparison.OrdinalIgnoreCase)) return false;
            return RemoteServerVerifier.IsKnownAuthGateUrl(target, null);
        }

        private static void OpenExternalBrowser(string url)
        {
            try
            {
                Uri uri;
                if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return;
                if (!string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(uri.Scheme, "ms-windows-store", StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }
                Process.Start(new ProcessStartInfo
                {
                    FileName = uri.AbsoluteUri,
                    UseShellExecute = true
                });
            }
            catch { }
        }

        private void CenterToScreenBounds()
        {
            Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 840);
            int w = Math.Min(1280, Math.Max(820, area.Width - 80));
            int h = Math.Min(840, Math.Max(560, area.Height - 80));
            Location = new Point(area.Left + (area.Width - w) / 2, area.Top + (area.Height - h) / 2);
            Size = new Size(w, h);
        }

        private void ApplyDefaultMaximizedBounds()
        {
            CenterToScreenBounds();
            WindowState = FormWindowState.Maximized;
        }

        private void RestoreBoundsFromDisk()
        {
            try
            {
                if (!File.Exists(_boundsPath))
                {
                    ApplyDefaultMaximizedBounds();
                    return;
                }
                string raw = File.ReadAllText(_boundsPath, Encoding.UTF8);
                var data = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (data == null)
                {
                    ApplyDefaultMaximizedBounds();
                    return;
                }

                int x = ReadInt(data, "left", 80);
                int y = ReadInt(data, "top", 60);
                int w = Math.Max(820, ReadInt(data, "width", 1280));
                int h = Math.Max(560, ReadInt(data, "height", 840));
                bool max = ReadBool(data, "maximized", true);

                var rect = new Rectangle(x, y, w, h);
                bool visibleOnAny = false;
                foreach (Screen sc in Screen.AllScreens)
                {
                    Rectangle inter = Rectangle.Intersect(sc.WorkingArea, rect);
                    if (inter.Width >= 120 && inter.Height >= 80)
                    {
                        visibleOnAny = true;
                        break;
                    }
                }
                if (!visibleOnAny)
                {
                    CenterToScreenBounds();
                }
                else
                {
                    Location = new Point(x, y);
                    Size = new Size(w, h);
                    EnsureTitleBarOnScreen();
                }
                if (max) WindowState = FormWindowState.Maximized;
            }
            catch
            {
                ApplyDefaultMaximizedBounds();
            }
        }

        private void OnFormClosingSaveBounds(object sender, FormClosingEventArgs e)
        {
            if (!_isMainWindow) return;

            bool shouldSignalFullExit = false;
            if (!_isRemoteMode && !_suppressExitSignal && e.CloseReason == CloseReason.UserClosing)
            {
                string closeBehavior = Program.ReadCloseBehaviorSetting(_hostConfigDir);
                if (string.Equals(closeBehavior, "exit", StringComparison.OrdinalIgnoreCase))
                {
                    List<string> activeTasks = Program.QueryActiveBackgroundTasks(_baseUri);
                    if (activeTasks.Count > 0)
                    {
                        ActiveTasksCloseChoice choice = ActiveTasksCloseChoice.Cancel;
                        using (var dlg = new ActiveTasksCloseDialog(_hostConfigDir, activeTasks))
                        {
                            dlg.ShowDialog(this);
                            choice = dlg.Choice;
                        }
                        if (choice == ActiveTasksCloseChoice.Cancel)
                        {
                            e.Cancel = true;
                            return;
                        }
                        if (choice == ActiveTasksCloseChoice.ForceExit)
                        {
                            shouldSignalFullExit = true;
                        }
                    }
                    else
                    {
                        shouldSignalFullExit = true;
                    }
                }
            }

            try
            {
                Rectangle r = (WindowState == FormWindowState.Normal)
                    ? Bounds
                    : (!_lastGoodNormalBounds.IsEmpty ? _lastGoodNormalBounds : RestoreBounds);
                var payload = new Dictionary<string, object>();
                payload["left"] = r.Left;
                payload["top"] = r.Top;
                payload["width"] = Math.Max(820, r.Width);
                payload["height"] = Math.Max(560, r.Height);
                payload["maximized"] = (WindowState == FormWindowState.Maximized);
                Directory.CreateDirectory(Path.GetDirectoryName(_boundsPath));
                string json = new JavaScriptSerializer().Serialize(payload);
                ClientTargetStore.AtomicWriteAllText(_boundsPath, json);
            }
            catch { }

            if (shouldSignalFullExit)
            {
                Program.SignalStopLocalTray(_hostConfigDir, "window_close");
            }
        }

        private static int ReadInt(Dictionary<string, object> d, string key, int fallback)
        {
            object v;
            int n;
            if (d.TryGetValue(key, out v) && v != null && int.TryParse(Convert.ToString(v), out n))
                return n;
            return fallback;
        }

        private static bool ReadBool(Dictionary<string, object> d, string key, bool fallback)
        {
            object v;
            bool b;
            if (d.TryGetValue(key, out v) && v != null && bool.TryParse(Convert.ToString(v), out b))
                return b;
            return fallback;
        }
    }

    internal static class Program
    {
        private static void EnableHighDpi()
        {
            try
            {
                if (NativeWin32.SetProcessDpiAwarenessContext(new IntPtr(-4)))
                    return;
            }
            catch { }
            try { NativeWin32.SetProcessDPIAware(); } catch { }
        }

        private static bool IsMsixPackaged(string appDir)
        {
            try
            {
                if (!string.IsNullOrEmpty(appDir) &&
                    (File.Exists(Path.Combine(appDir, "store_channel.json")) ||
                     File.Exists(Path.Combine(appDir, ".store_channel"))))
                    return true;
            }
            catch { }
            try
            {
                uint len = 0;
                int rc = NativeWin32.GetCurrentPackageFullName(ref len, null);
                // 0 = ERROR_SUCCESS, 122 = ERROR_INSUFFICIENT_BUFFER (패키지 ID 보유)
                if (rc == 0 || rc == 122)
                    return true;
            }
            catch { }
            return false;
        }

        private static string ResolveHostConfigDir(string appDir)
        {
            string envDir = Environment.GetEnvironmentVariable("PAPERDANA_HOST_CONFIG_DIR");
            if (!string.IsNullOrWhiteSpace(envDir))
                return envDir.Trim();

            string envCfg = Environment.GetEnvironmentVariable("PAPERDANA_SERVER_CONFIG_FILE");
            if (!string.IsNullOrWhiteSpace(envCfg))
                return Path.GetDirectoryName(envCfg.Trim());

            string trimmed = appDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string parent = Path.GetDirectoryName(trimmed);
            if (!string.IsNullOrEmpty(parent) &&
                string.Equals(Path.GetFileName(trimmed), "app", StringComparison.OrdinalIgnoreCase) &&
                Directory.Exists(Path.Combine(parent, "dev")) &&
                Directory.Exists(Path.Combine(parent, ".git")))
            {
                return Path.Combine(parent, "dev", "runtime", "host_config");
            }
            if (!string.IsNullOrEmpty(parent) &&
                string.Equals(Path.GetFileName(trimmed), "bin", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(Path.GetFileName(parent), "runtime", StringComparison.OrdinalIgnoreCase))
            {
                string devDir = Path.GetDirectoryName(parent);
                string wsRoot = !string.IsNullOrEmpty(devDir) ? Path.GetDirectoryName(devDir) : null;
                if (!string.IsNullOrEmpty(wsRoot) && Directory.Exists(Path.Combine(wsRoot, ".git")))
                    return Path.Combine(parent, "host_config");
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "Paperdana", "host_config");
        }

        private static string ResolveDevWorkspaceRoot(string exeDir)
        {
            try
            {
                string trimmed = (exeDir ?? "").TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string parent = Path.GetDirectoryName(trimmed);
                if (!string.IsNullOrEmpty(parent) &&
                    string.Equals(Path.GetFileName(trimmed), "bin", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(Path.GetFileName(parent), "runtime", StringComparison.OrdinalIgnoreCase))
                {
                    string devDir = Path.GetDirectoryName(parent);
                    string wsRoot = !string.IsNullOrEmpty(devDir) ? Path.GetDirectoryName(devDir) : null;
                    if (!string.IsNullOrEmpty(wsRoot) &&
                        Directory.Exists(Path.Combine(wsRoot, ".git")) &&
                        Directory.Exists(Path.Combine(wsRoot, "app", "backend")))
                    {
                        return wsRoot;
                    }
                }
            }
            catch { }
            return null;
        }

        private static string ResolveWebView2UserDataDir(string appDir, string hostConfigDir)
        {
            string trimmed = appDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string parent = Path.GetDirectoryName(trimmed);
            if (!string.IsNullOrEmpty(parent) &&
                string.Equals(Path.GetFileName(trimmed), "bin", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(Path.GetFileName(parent), "runtime", StringComparison.OrdinalIgnoreCase))
            {
                return Path.Combine(parent, "webview2_profile");
            }
            string hcParent = Path.GetDirectoryName(hostConfigDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
            if (!string.IsNullOrEmpty(hcParent))
                return Path.Combine(hcParent, "webview2_profile");
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "Paperdana", "webview2_profile");
        }

        private static int ReadPortFile(string portFile, int fallbackPort)
        {
            try
            {
                if (File.Exists(portFile))
                {
                    string raw = File.ReadAllText(portFile, Encoding.UTF8).Trim();
                    string first = raw.Split(new[] { '\r', '\n', ':' }, StringSplitOptions.RemoveEmptyEntries)[0].Trim();
                    int p;
                    if (int.TryParse(first, out p) && p >= 1 && p <= 65535)
                        return p;
                }
            }
            catch { }
            return fallbackPort;
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var ar = client.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(TimeSpan.FromMilliseconds(350));
                    if (!ok) return false;
                    client.EndConnect(ar);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static string ComputeSha256Hex(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash)
                    sb.Append(b.ToString("X2"));
                return sb.ToString();
            }
        }

        private static void OpenBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                });
            }
            catch { }
        }

        private static bool IsMatchingPaperdanaTitle(string title, string cls)
        {
            if (cls.StartsWith("WindowsForms10.", StringComparison.Ordinal))
            {
                return string.Equals(title, "Paperdana", StringComparison.Ordinal) ||
                       string.Equals(title, "페이퍼다나", StringComparison.Ordinal) ||
                       title.StartsWith("Paperdana (", StringComparison.Ordinal) ||
                       title.StartsWith("페이퍼다나 (", StringComparison.Ordinal) ||
                       title.StartsWith("Paperdana [", StringComparison.Ordinal) ||
                       title.StartsWith("페이퍼다나 [", StringComparison.Ordinal);
            }
            if (cls.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal))
            {
                return string.Equals(title, "Paperdana", StringComparison.Ordinal) ||
                       string.Equals(title, "페이퍼다나", StringComparison.Ordinal);
            }
            return false;
        }

        internal static bool IsDevSandboxRuntime(string appDir)
        {
            if (string.Equals(Environment.GetEnvironmentVariable("PAPERDANA_DEV_SANDBOX"), "1", StringComparison.Ordinal))
                return true;
            return !string.IsNullOrEmpty(ResolveDevWorkspaceRoot(appDir));
        }

        internal static bool ShouldShowDebugUi(string appDir)
        {
            if (!IsDevSandboxRuntime(appDir))
                return false;
            if (string.Equals(Environment.GetEnvironmentVariable("PAPERDANA_HIDE_DEBUG_UI"), "1", StringComparison.Ordinal))
                return false;
            return true;
        }

        private static string ResolveScopedMutexName(string baseName)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory ?? "";
            return IsDevSandboxRuntime(baseDir) ? (baseName + "_Dev") : baseName;
        }

        private static bool IsWindowFromMatchingRuntime(IntPtr hWnd)
        {
            try
            {
                string curExeDir = (AppDomain.CurrentDomain.BaseDirectory ?? "").TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                bool curIsDev = IsDevSandboxRuntime(curExeDir);
                uint pid = 0;
                NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                if (pid == 0) return !curIsDev;
                string procExe = "";
                using (Process proc = Process.GetProcessById((int)pid))
                {
                    procExe = proc.MainModule != null ? (proc.MainModule.FileName ?? "") : "";
                }
                string procDir = (Path.GetDirectoryName(procExe) ?? "").TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                bool targetIsDev = procExe.IndexOf(Path.Combine("dev", "runtime", "bin"), StringComparison.OrdinalIgnoreCase) >= 0;
                if (curIsDev)
                    return targetIsDev || string.Equals(procDir, curExeDir, StringComparison.OrdinalIgnoreCase);
                return !targetIsDev;
            }
            catch
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory ?? "";
                return !IsDevSandboxRuntime(baseDir);
            }
        }

        private static List<IntPtr> FindExistingAppWindows()
        {
            var found = new List<IntPtr>();
            try
            {
                NativeWin32.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    if (!NativeWin32.IsWindowVisible(hWnd))
                        return true;
                    int len = NativeWin32.GetWindowTextLengthW(hWnd);
                    if (len <= 0 || len > 128)
                        return true;
                    var titleBuf = new StringBuilder(len + 1);
                    NativeWin32.GetWindowTextW(hWnd, titleBuf, titleBuf.Capacity);
                    string title = titleBuf.ToString().Trim();
                    var clsBuf = new StringBuilder(128);
                    NativeWin32.GetClassNameW(hWnd, clsBuf, clsBuf.Capacity);
                    string cls = clsBuf.ToString();
                    if (IsMatchingPaperdanaTitle(title, cls) && IsWindowFromMatchingRuntime(hWnd))
                        found.Add(hWnd);
                    return true;
                }, IntPtr.Zero);
            }
            catch { }
            return found;
        }

        private static bool FocusExistingAppWindow()
        {
            try
            {
                List<IntPtr> hwnds = FindExistingAppWindows();
                if (hwnds.Count == 0)
                    return false;
                IntPtr found = hwnds[0];

                if (NativeWin32.IsIconic(found))
                    NativeWin32.ShowWindow(found, 9);
                NativeWin32.AllowSetForegroundWindow(-1);
                NativeWin32.SetForegroundWindow(found);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static void CloseExistingAppWindows()
        {
            try
            {
                List<IntPtr> hwnds = FindExistingAppWindows();
                if (hwnds.Count == 0) return;
                foreach (IntPtr hWnd in hwnds)
                {
                    try { NativeWin32.PostMessage(hWnd, NativeWin32.WM_PAPERDANA_SILENT_CLOSE, IntPtr.Zero, IntPtr.Zero); } catch { }
                    try { NativeWin32.PostMessage(hWnd, NativeWin32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero); } catch { }
                }
                for (int i = 0; i < 15; i++)
                {
                    bool anyVisible = false;
                    foreach (IntPtr hWnd in hwnds)
                    {
                        if (NativeWin32.IsWindowVisible(hWnd)) { anyVisible = true; break; }
                    }
                    if (!anyVisible) break;
                    Thread.Sleep(40);
                }
            }
            catch { }
        }

        public static void SignalStopLocalTray(string hostConfigDir, string reason = "remote")
        {
            try
            {
                Directory.CreateDirectory(hostConfigDir);
                string payload = string.IsNullOrWhiteSpace(reason) ? "remote" : reason.Trim();
                File.WriteAllText(Path.Combine(hostConfigDir, "stop_local_tray.signal"), payload, new UTF8Encoding(false));
            }
            catch { }
        }

        public static string ReadCloseBehaviorSetting(string hostConfigDir)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(hostConfigDir))
                    return "exit";
                string cfgPath = Path.Combine(hostConfigDir, "server_config.json");
                if (!File.Exists(cfgPath))
                    return "exit";
                string json = File.ReadAllText(cfgPath, Encoding.UTF8);
                var dict = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>;
                object valObj;
                if (dict != null && dict.TryGetValue("close_behavior", out valObj) && valObj != null)
                {
                    string v = Convert.ToString(valObj).Trim().ToLowerInvariant();
                    if (v == "exit" || v == "tray")
                        return v;
                }
            }
            catch { }
            return "exit";
        }

        public static List<string> QueryActiveBackgroundTasks(Uri baseUri)
        {
            var labels = new List<string>();
            if (baseUri == null || !baseUri.IsLoopback)
                return labels;
            try
            {
                string endpoint = baseUri.Scheme + "://" + baseUri.Authority + "/api/system/active-tasks";
                var req = (HttpWebRequest)WebRequest.Create(endpoint);
                req.Method = "GET";
                req.Timeout = 600;
                req.ReadWriteTimeout = 600;
                req.Proxy = null;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var stream = resp.GetResponseStream())
                using (var reader = new StreamReader(stream, Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    var root = new JavaScriptSerializer().DeserializeObject(body) as Dictionary<string, object>;
                    if (root == null) return labels;
                    object hasObj;
                    bool hasActive = root.TryGetValue("has_active_tasks", out hasObj) && hasObj is bool && (bool)hasObj;
                    if (!hasActive) return labels;
                    object tasksObj;
                    if (root.TryGetValue("tasks", out tasksObj))
                    {
                        var arr = tasksObj as object[];
                        if (arr != null)
                        {
                            foreach (object item in arr)
                            {
                                var dict = item as Dictionary<string, object>;
                                if (dict == null) continue;
                                object lbl;
                                if (dict.TryGetValue("label", out lbl) && lbl != null)
                                {
                                    string s = Convert.ToString(lbl).Trim();
                                    if (!string.IsNullOrEmpty(s)) labels.Add(s);
                                }
                            }
                        }
                    }
                    if (labels.Count == 0)
                        labels.Add("백그라운드 작업");
                }
            }
            catch { }
            return labels;
        }

        public static void ClearStopLocalTraySignal(string hostConfigDir)
        {
            try
            {
                string sig = Path.Combine(hostConfigDir, "stop_local_tray.signal");
                if (File.Exists(sig)) File.Delete(sig);
            }
            catch { }
        }

        private static readonly string[] ChromiumExeNames = new[]
        {
            "msedge.exe",
            "chrome.exe",
            "brave.exe",
            "whale.exe",
            "vivaldi.exe"
        };

        private static bool ReadOpenInAppWindowSetting(string hostConfigDir)
        {
            try
            {
                string cfgPath = Path.Combine(hostConfigDir, "server_config.json");
                if (!File.Exists(cfgPath))
                    return true;
                string json = File.ReadAllText(cfgPath, Encoding.UTF8);
                var dict = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>;
                object valObj;
                if (dict != null && dict.TryGetValue("open_in_app_window", out valObj) && valObj != null)
                {
                    if (valObj is bool) return (bool)valObj;
                    string s = Convert.ToString(valObj).Trim();
                    if (string.Equals(s, "true", StringComparison.OrdinalIgnoreCase)) return true;
                    if (string.Equals(s, "false", StringComparison.OrdinalIgnoreCase)) return false;
                }
            }
            catch { }
            return true;
        }

        private static string ExtractExePath(string rawCommand)
        {
            if (string.IsNullOrWhiteSpace(rawCommand))
                return string.Empty;
            string cmd = rawCommand.Trim();
            if (cmd.StartsWith("\"", StringComparison.Ordinal))
            {
                int closeIdx = cmd.IndexOf('"', 1);
                if (closeIdx > 1)
                    return cmd.Substring(1, closeIdx - 1).Trim();
            }
            int exeIdx = cmd.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
            if (exeIdx > 0)
                return cmd.Substring(0, exeIdx + 4).Trim();
            return cmd.Split(' ')[0].Trim();
        }

        private static bool IsSupportedChromiumExe(string exePath)
        {
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath))
                return false;
            string file = Path.GetFileName(exePath).ToLowerInvariant();
            foreach (string name in ChromiumExeNames)
            {
                if (file == name)
                    return true;
            }
            return false;
        }

        private static string FindDefaultBrowserExe()
        {
            try
            {
                string progId = null;
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice"))
                {
                    if (k != null)
                        progId = k.GetValue("ProgId") as string;
                }
                if (string.IsNullOrWhiteSpace(progId))
                    return string.Empty;

                string sub = progId.Trim() + @"\shell\open\command";
                using (RegistryKey k = Registry.ClassesRoot.OpenSubKey(sub))
                {
                    if (k != null)
                    {
                        string exe = ExtractExePath(k.GetValue("") as string);
                        if (!string.IsNullOrEmpty(exe) && File.Exists(exe))
                            return exe;
                    }
                }
            }
            catch { }
            return string.Empty;
        }

        private static string FindWindowsChromiumBrowser()
        {
            string defaultExe = FindDefaultBrowserExe();
            if (IsSupportedChromiumExe(defaultExe))
                return defaultExe;

            foreach (string exeName in ChromiumExeNames)
            {
                foreach (RegistryKey root in new[] { Registry.CurrentUser, Registry.LocalMachine })
                {
                    try
                    {
                        using (RegistryKey k = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName))
                        {
                            if (k != null)
                            {
                                string candidate = (k.GetValue("") as string ?? string.Empty).Trim().Trim('"');
                                if (File.Exists(candidate))
                                    return candidate;
                            }
                        }
                    }
                    catch { }
                }
            }

            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] relPaths = new[]
            {
                @"Microsoft\Edge\Application\msedge.exe",
                @"Google\Chrome\Application\chrome.exe",
                @"BraveSoftware\Brave-Browser\Application\brave.exe",
                @"Naver\Naver Whale\Application\whale.exe",
                @"Vivaldi\Application\vivaldi.exe"
            };
            foreach (string rootDir in new[] { pf86, pf, local })
            {
                if (string.IsNullOrEmpty(rootDir))
                    continue;
                foreach (string rel in relPaths)
                {
                    string candidate = Path.Combine(rootDir, rel);
                    if (File.Exists(candidate))
                        return candidate;
                }
            }
            return string.Empty;
        }

        private static bool IsWebView2Available(string appDir)
        {
            try
            {
                if (!File.Exists(Path.Combine(appDir, "WebView2Loader.dll")))
                    return false;
                string ver = CoreWebView2Environment.GetAvailableBrowserVersionString();
                return !string.IsNullOrEmpty(ver);
            }
            catch
            {
                return false;
            }
        }

        private static void RunWebViewWindow(
            string url,
            string appDir,
            string hostConfigDir,
            bool isMainWindow,
            bool isRemoteMode,
            string remoteLabel,
            bool bypassFocusCheck)
        {
            if (isMainWindow && !bypassFocusCheck && FocusExistingAppWindow())
                return;

            bool createdWinMutex = false;
            Mutex winMutex = null;
            Action releaseMutex = delegate
            {
                if (winMutex != null)
                {
                    try { winMutex.Dispose(); } catch { }
                    winMutex = null;
                }
            };
            try
            {
                if (isMainWindow)
                {
                    string winMutexName = ResolveScopedMutexName("Local\\Paperdana_WebViewWindow_Mutex");
                    for (int attempt = 0; attempt < 15; attempt++)
                    {
                        winMutex = new Mutex(false, winMutexName, out createdWinMutex);
                        if (createdWinMutex || !bypassFocusCheck)
                            break;
                        try { winMutex.Dispose(); } catch { }
                        winMutex = null;
                        Thread.Sleep(50);
                    }
                    if (!createdWinMutex)
                    {
                        FocusExistingAppWindow();
                        return;
                    }
                }
                string userDataDir = ResolveWebView2UserDataDir(appDir, hostConfigDir);
                Application.Run(
                    new PaperdanaWebViewForm(url, hostConfigDir, userDataDir, isMainWindow, isRemoteMode, remoteLabel, releaseMutex, null)
                );
            }
            finally
            {
                releaseMutex();
            }
        }

        private static void OpenPaperdana(
            string url,
            string appDir,
            string hostConfigDir,
            bool forceApp,
            bool forceBrowser,
            bool isRemoteMode,
            string remoteLabel,
            bool bypassFocusCheck)
        {
            bool useApp = forceApp || (!forceBrowser && ReadOpenInAppWindowSetting(hostConfigDir));
            if (useApp)
            {
                if (!bypassFocusCheck && FocusExistingAppWindow())
                    return;

                if (IsWebView2Available(appDir))
                {
                    RunWebViewWindow(url, appDir, hostConfigDir, true, isRemoteMode, remoteLabel, bypassFocusCheck);
                    return;
                }

                string exe = FindWindowsChromiumBrowser();
                if (!string.IsNullOrEmpty(exe))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = exe,
                            Arguments = "\"--app=" + (url ?? "").Replace("\"", "") + "\"",
                            UseShellExecute = false
                        });
                        return;
                    }
                    catch { }
                }
            }
            OpenBrowser(url);
        }

        private static ConnectionTargetDialog _activeConnectDialog;

        private static bool FocusExistingConnectDialogWindow()
        {
            try
            {
                if (_activeConnectDialog != null && !_activeConnectDialog.IsDisposed)
                {
                    NativeWin32.AllowSetForegroundWindow(-1);
                    NativeWin32.SetForegroundWindow(_activeConnectDialog.Handle);
                    _activeConnectDialog.Activate();
                    return true;
                }
                IntPtr found = IntPtr.Zero;
                NativeWin32.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    if (!NativeWin32.IsWindowVisible(hWnd)) return true;
                    int len = NativeWin32.GetWindowTextLengthW(hWnd);
                    if (len <= 0 || len > 64) return true;
                    var titleBuf = new StringBuilder(len + 1);
                    NativeWin32.GetWindowTextW(hWnd, titleBuf, titleBuf.Capacity);
                    string title = titleBuf.ToString().Trim();
                    if (!string.Equals(title, "서버 연결 설정", StringComparison.Ordinal) &&
                        !string.Equals(title, "Paperdana 서버 연결 설정", StringComparison.Ordinal))
                    {
                        return true;
                    }
                    var clsBuf = new StringBuilder(128);
                    NativeWin32.GetClassNameW(hWnd, clsBuf, clsBuf.Capacity);
                    if (!clsBuf.ToString().StartsWith("WindowsForms10.", StringComparison.Ordinal) || !IsWindowFromMatchingRuntime(hWnd))
                        return true;
                    found = hWnd;
                    return false;
                }, IntPtr.Zero);
                if (found == IntPtr.Zero) return false;
                NativeWin32.AllowSetForegroundWindow(-1);
                NativeWin32.SetForegroundWindow(found);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static ClientTargetConfig ShowSingleConnectionTargetDialog(
            IWin32Window owner,
            string hostConfigDir,
            ClientTargetConfig seed)
        {
            if (_activeConnectDialog != null && !_activeConnectDialog.IsDisposed)
            {
                FocusExistingConnectDialogWindow();
                return null;
            }

            bool createdMutex = false;
            Mutex dlgMutex = null;
            try
            {
                dlgMutex = new Mutex(false, ResolveScopedMutexName("Local\\Paperdana_ConnectDialog_Mutex"), out createdMutex);
                if (!createdMutex)
                {
                    FocusExistingConnectDialogWindow();
                    return null;
                }

                ClientTargetConfig current = seed ?? ClientTargetStore.Load(hostConfigDir);
                using (var dlg = new ConnectionTargetDialog(hostConfigDir, current))
                {
                    dlg.StartPosition = (owner != null) ? FormStartPosition.CenterParent : FormStartPosition.CenterScreen;
                    _activeConnectDialog = dlg;
                    DialogResult res = (owner != null) ? dlg.ShowDialog(owner) : dlg.ShowDialog();
                    if (res != DialogResult.OK || dlg.ResultConfig == null)
                        return null;
                    ClientTargetStore.Save(hostConfigDir, dlg.ResultConfig);
                    if (string.Equals(dlg.ResultConfig.Mode, "remote", StringComparison.OrdinalIgnoreCase))
                        SignalStopLocalTray(hostConfigDir);
                    else
                        ClearStopLocalTraySignal(hostConfigDir);
                    return dlg.ResultConfig;
                }
            }
            finally
            {
                _activeConnectDialog = null;
                if (dlgMutex != null)
                {
                    try { dlgMutex.Dispose(); } catch { }
                }
            }
        }

        private static bool CanRunPythonExe(string exePath)
        {
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath))
                return false;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = exePath,
                    Arguments = "-c \"import sys\"",
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (Process p = Process.Start(psi))
                {
                    if (p == null)
                        return false;
                    if (!p.WaitForExit(3000))
                    {
                        try { p.Kill(); } catch { }
                        return false;
                    }
                    return p.ExitCode == 0;
                }
            }
            catch
            {
                return false;
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch { }
            EnableHighDpi();
            try
            {
                string bootDir = AppDomain.CurrentDomain.BaseDirectory ?? "";
                if (ShouldShowDebugUi(bootDir))
                    NativeWin32.SetCurrentProcessExplicitAppUserModelID("PaperCompany.Paperdana.Dev");
            }
            catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool noBrowser = false;
            bool forceApp = false;
            bool forceBrowser = false;
            bool windowOnly = false;
            bool forceLocal = false;
            bool openConnectDialog = false;
            bool bypassFocusCheck = false;
            string explicitUrl = "";
            string remoteUrlArg = "";

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "--no-browser", StringComparison.OrdinalIgnoreCase))
                    noBrowser = true;
                else if (string.Equals(a, "--app", StringComparison.OrdinalIgnoreCase))
                    forceApp = true;
                else if (string.Equals(a, "--browser", StringComparison.OrdinalIgnoreCase))
                    forceBrowser = true;
                else if (string.Equals(a, "--local", StringComparison.OrdinalIgnoreCase))
                    forceLocal = true;
                else if (string.Equals(a, "--connect", StringComparison.OrdinalIgnoreCase))
                    openConnectDialog = true;
                else if (string.Equals(a, "--relaunch", StringComparison.OrdinalIgnoreCase))
                    bypassFocusCheck = true;
                else if (string.Equals(a, "--remote", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
                        remoteUrlArg = args[++i];
                }
                else if (string.Equals(a, "--window", StringComparison.OrdinalIgnoreCase))
                {
                    windowOnly = true;
                    if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
                        explicitUrl = args[++i];
                }
            }

            // AUD-P1-05: MSIX StartupTask는 실행 인자를 지정할 수 없으므로 PaperdanaStartup.exe 엔트리로 기동 시
            // 일반 설치본 시작프로그램 바로가기(--no-browser)와 동일하게 트레이 전용 백그라운드로 시작한다.
            try
            {
                string exeStem = Path.GetFileNameWithoutExtension(Application.ExecutablePath) ?? "";
                if (!noBrowser && !windowOnly && !forceApp && !forceBrowser && !openConnectDialog && !bypassFocusCheck &&
                    string.Equals(exeStem, "PaperdanaStartup", StringComparison.OrdinalIgnoreCase))
                {
                    noBrowser = true;
                }
            }
            catch { }

            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string hostConfigDir = ResolveHostConfigDir(appDir);
            try { Directory.CreateDirectory(hostConfigDir); } catch { }

            string portFile = Path.Combine(hostConfigDir, "paperdana.port");
            string errFile = Path.Combine(hostConfigDir, "paperdana_error.log");

            if (openConnectDialog)
            {
                ClientTargetConfig saved = ShowSingleConnectionTargetDialog(null, hostConfigDir, null);
                if (saved == null)
                    return 0;
                CloseExistingAppWindows();
                bypassFocusCheck = true;
            }

            if (windowOnly)
            {
                int activePort = ReadPortFile(portFile, 8282);
                string targetUrl = !string.IsNullOrWhiteSpace(explicitUrl) ? explicitUrl.Trim() : ("http://localhost:" + activePort);
                Uri parsedWinUri;
                if (!Uri.TryCreate(targetUrl, UriKind.Absolute, out parsedWinUri) ||
                    (!string.Equals(parsedWinUri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
                     !string.Equals(parsedWinUri.Scheme, "https", StringComparison.OrdinalIgnoreCase)))
                {
                    MessageBox.Show("허용되지 않은 URL 스킴입니다. http:// 또는 https:// 주소만 열 수 있습니다.", "Paperdana", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
                bool isWinRemote = !parsedWinUri.IsLoopback;
                bool isMainEntry = string.IsNullOrWhiteSpace(explicitUrl) || !explicitUrl.Contains("#");
                if (IsWebView2Available(appDir))
                {
                    RunWebViewWindow(targetUrl, appDir, hostConfigDir, isMainEntry, isWinRemote, "", bypassFocusCheck);
                }
                else
                {
                    OpenPaperdana(targetUrl, appDir, hostConfigDir, true, false, isWinRemote, "", bypassFocusCheck);
                }
                return 0;
            }

            if (!string.IsNullOrWhiteSpace(remoteUrlArg))
            {
                string normUrl;
                bool dummyWarn;
                string errMsg;
                if (!ClientTargetStore.TryNormalizeRemoteUrl(remoteUrlArg, out normUrl, out dummyWarn, out errMsg))
                {
                    MessageBox.Show(errMsg, "Paperdana 원격 연결 오류", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
                if (!noBrowser)
                    OpenPaperdana(normUrl, appDir, hostConfigDir, forceApp, forceBrowser, true, "", bypassFocusCheck);
                return 0;
            }

            ClientTargetConfig clientTarget = ClientTargetStore.Load(hostConfigDir);
            if (!forceLocal && string.Equals(clientTarget.Mode, "remote", StringComparison.OrdinalIgnoreCase) &&
                !string.IsNullOrWhiteSpace(clientTarget.RemoteUrl))
            {
                string normRemote;
                bool needsConfirm;
                string remoteErr;
                if (ClientTargetStore.TryNormalizeRemoteUrl(clientTarget.RemoteUrl, out normRemote, out needsConfirm, out remoteErr))
                {
                    if (!noBrowser)
                    {
                        OpenPaperdana(normRemote, appDir, hostConfigDir, forceApp, forceBrowser, true, clientTarget.RemoteLabel, bypassFocusCheck);
                    }
                    return 0;
                }
            }

            ClearStopLocalTraySignal(hostConfigDir);

            int defaultPort = IsDevSandboxRuntime(appDir) ? 8283 : 8282;
            string singleMutexName = ResolveScopedMutexName("Local\\Paperdana_SingleInstance_Mutex");
            string startupMutexName = ResolveScopedMutexName("Local\\Paperdana_LauncherStartup_Mutex");
            Mutex startupMutex = null;
            bool startupMutexOwned = false;
            Action releaseStartupMutex = () =>
            {
                if (startupMutexOwned && startupMutex != null)
                {
                    try { startupMutex.ReleaseMutex(); } catch { }
                    startupMutexOwned = false;
                }
                if (startupMutex != null)
                {
                    try { startupMutex.Dispose(); } catch { }
                    startupMutex = null;
                }
            };
            try
            {
                startupMutex = new Mutex(false, startupMutexName);
                try { startupMutexOwned = startupMutex.WaitOne(8000); }
                catch (AbandonedMutexException) { startupMutexOwned = true; }
            }
            catch { }

            try
            {
            int existingActivePort = defaultPort;
            bool existingServerHealthy = false;
            try
            {
                // 종료·전환 중인 구 트레이가 뮤텍스를 놓거나 기동 중인 트레이가 포트를 열 때까지 최대 6초 대기
                for (int probe = 0; probe < 30; probe++)
                {
                    bool createdNew = false;
                    using (var probeMutex = new Mutex(false, singleMutexName, out createdNew))
                    {
                        if (createdNew)
                        {
                            existingServerHealthy = false;
                            break;
                        }
                    }

                    existingActivePort = ReadPortFile(portFile, defaultPort);
                    if (File.Exists(portFile) && IsPortListening(existingActivePort))
                    {
                        existingServerHealthy = true;
                        break;
                    }
                    Thread.Sleep(200);
                }

                if (existingServerHealthy)
                {
                    releaseStartupMutex();
                    if (!noBrowser) OpenPaperdana("http://localhost:" + existingActivePort, appDir, hostConfigDir, forceApp, forceBrowser, false, "", bypassFocusCheck);
                    return 0;
                }
            }
            catch { }

            bool isStorePackage = IsMsixPackaged(appDir);
            bool isDevSandbox = IsDevSandboxRuntime(appDir);
            string devRoot = ResolveDevWorkspaceRoot(appDir);
            string launchAppDir = !string.IsNullOrEmpty(devRoot) ? Path.Combine(devRoot, "app") : appDir;
            string venvRoot = (!string.IsNullOrEmpty(devRoot) && File.Exists(Path.Combine(devRoot, ".venv", "Scripts", "python.exe")))
                ? devRoot
                : launchAppDir;

            string venvPython = Path.Combine(venvRoot, ".venv", "Scripts", "python.exe");
            string bundledPython = Path.Combine(launchAppDir, "runtime", "python", "python.exe");
            string trayScript = Path.Combine(launchAppDir, "backend", "tray_app.py");
            string reqFile = Path.Combine(launchAppDir, "requirements.txt");
            string reqHashFile = Path.Combine(venvRoot, ".venv", ".requirements.sha256");

            string selectedPython = null;
            bool canDirectLaunch = false;
            if (isDevSandbox && File.Exists(trayScript))
            {
                string envPy = (Environment.GetEnvironmentVariable("PAPERDANA_PYTHON") ?? "").Trim().Trim('"');
                string userVenvPy = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    ".venvs",
                    "paperdana",
                    "Scripts",
                    "python.exe"
                );
                if (!string.IsNullOrEmpty(envPy) && CanRunPythonExe(envPy))
                {
                    selectedPython = envPy;
                    canDirectLaunch = true;
                }
                else if (CanRunPythonExe(venvPython))
                {
                    selectedPython = venvPython;
                    canDirectLaunch = true;
                }
                else if (CanRunPythonExe(userVenvPy))
                {
                    selectedPython = userVenvPy;
                    canDirectLaunch = true;
                }
            }
            if (!canDirectLaunch && File.Exists(venvPython) && File.Exists(trayScript) && (!isDevSandbox || CanRunPythonExe(venvPython)))
            {
                selectedPython = venvPython;
                canDirectLaunch = true;
                if (File.Exists(reqFile) && !isDevSandbox)
                {
                    try
                    {
                        string curHash = ComputeSha256Hex(reqFile);
                        string savedHash = File.Exists(reqHashFile) ? File.ReadAllText(reqHashFile, Encoding.UTF8).Trim() : "";
                        if (!string.Equals(curHash, savedHash, StringComparison.OrdinalIgnoreCase))
                            canDirectLaunch = false;
                    }
                    catch
                    {
                        canDirectLaunch = false;
                    }
                }
            }
            else if (!canDirectLaunch && File.Exists(bundledPython) && File.Exists(trayScript))
            {
                // MSIX 등 사전 패키징된 이식형 Python 런타임 (site-packages 포함, 설치 시점 스크립트 불필요)
                selectedPython = bundledPython;
                canDirectLaunch = true;
            }

            if (!canDirectLaunch)
            {
                if (isStorePackage)
                {
                    MessageBox.Show(
                        "Paperdana 실행 런타임을 찾을 수 없습니다.\nMicrosoft Store에서 앱 복구 또는 재설치를 진행해 주세요.",
                        "Paperdana 실행 오류",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }
                string runPs1 = Path.Combine(launchAppDir, "scripts", "run_paperdana.ps1");
                if (!File.Exists(runPs1))
                {
                    MessageBox.Show(
                        "Paperdana 실행 파일을 찾을 수 없습니다:\n" + runPs1,
                        "Paperdana 실행 오류",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }
                string extraPsArgs = noBrowser ? " -NoBrowser -NonInteractive" : " -NonInteractive";
                Process.Start(new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + runPs1 + "\"" + extraPsArgs,
                    WorkingDirectory = launchAppDir,
                    UseShellExecute = false,
                    CreateNoWindow = true
                });
                return 0;
            }

            int preLaunchPort = ReadPortFile(portFile, defaultPort);
            if (File.Exists(portFile) && IsPortListening(preLaunchPort))
            {
                releaseStartupMutex();
                if (!noBrowser) OpenPaperdana("http://localhost:" + preLaunchPort, appDir, hostConfigDir, forceApp, forceBrowser, false, "", bypassFocusCheck);
                return 0;
            }
            bool trayMutexHeld = false;
            try
            {
                bool createdNew = false;
                using (var checkMutex = new Mutex(false, singleMutexName, out createdNew))
                {
                    trayMutexHeld = !createdNew;
                }
            }
            catch { }
            if (trayMutexHeld)
            {
                // 다른 인스턴스의 tray_app.py가 이미 기동 중이면 port/err 파일을 지우지 않고 대기 후 연결한다.
                int waitPort = defaultPort;
                for (int i = 0; i < 60; i++)
                {
                    waitPort = ReadPortFile(portFile, defaultPort);
                    if (File.Exists(portFile) && IsPortListening(waitPort))
                    {
                        releaseStartupMutex();
                        if (!noBrowser) OpenPaperdana("http://localhost:" + waitPort, appDir, hostConfigDir, forceApp, forceBrowser, false, "", bypassFocusCheck);
                        return 0;
                    }
                    Thread.Sleep(250);
                }
                return 0;
            }
            try { if (File.Exists(portFile)) File.Delete(portFile); } catch { }
            try { if (File.Exists(errFile)) File.Delete(errFile); } catch { }

            Process proc;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = selectedPython,
                    Arguments = "\"" + trayScript + "\"",
                    WorkingDirectory = launchAppDir,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                psi.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
                psi.EnvironmentVariables["PAPERDANA_HOST_CONFIG_DIR"] = hostConfigDir;
                if (isDevSandbox)
                {
                    psi.EnvironmentVariables["PAPERDANA_DEV_SANDBOX"] = "1";
                    if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("PAPERDANA_ADDON_DEV")))
                        psi.EnvironmentVariables["PAPERDANA_ADDON_DEV"] = "1";
                    if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("PAPERDANA_DISABLE_TELEMETRY")))
                        psi.EnvironmentVariables["PAPERDANA_DISABLE_TELEMETRY"] = "1";
                }
                if (isStorePackage && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("PAPERDANA_DISTRIBUTION_CHANNEL")))
                {
                    psi.EnvironmentVariables["PAPERDANA_DISTRIBUTION_CHANNEL"] = "msstore";
                }
                proc = Process.Start(psi);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Paperdana를 시작하지 못했습니다:\n" + ex.Message,
                    "Paperdana 실행 오류",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            int port = isDevSandbox ? 8283 : 8282;
            bool ready = false;
            bool exitedCleanly = false;
            for (int i = 0; i < 80; i++)
            {
                Thread.Sleep(350);
                port = ReadPortFile(portFile, port);
                if (File.Exists(portFile) && IsPortListening(port))
                {
                    ready = true;
                    break;
                }
                if (proc != null && proc.HasExited)
                {
                    try { exitedCleanly = (proc.ExitCode == 0); } catch { }
                    break;
                }
            }

            if (!ready && exitedCleanly)
            {
                // 동시 실행 경합으로 신규 tray_app이 기존 인스턴스에 위임하고 정상 종료(ExitCode=0)한 경우
                for (int j = 0; j < 20; j++)
                {
                    port = ReadPortFile(portFile, port);
                    if (File.Exists(portFile) && IsPortListening(port))
                    {
                        ready = true;
                        break;
                    }
                    Thread.Sleep(250);
                }
            }

            if (ready)
            {
                releaseStartupMutex();
                if (!noBrowser) OpenPaperdana("http://localhost:" + port, appDir, hostConfigDir, forceApp, forceBrowser, false, "", bypassFocusCheck);
                return 0;
            }

            string errDetail = "";
            try
            {
                if (File.Exists(errFile))
                    errDetail = "\n\n" + File.ReadAllText(errFile, Encoding.UTF8).Trim();
            }
            catch { }

            releaseStartupMutex();
            MessageBox.Show(
                "Paperdana가 응답하지 않아 시작하지 못했습니다." + errDetail,
                "Paperdana 시작 오류",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
            }
            finally
            {
                releaseStartupMutex();
            }
        }
    }
}
