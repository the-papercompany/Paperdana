using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("페이퍼다나 제거")]
[assembly: AssemblyDescription("페이퍼다나 제거")]
[assembly: AssemblyProduct("페이퍼다나")]

namespace PaperdanaUninstaller
{
    internal static class UninstallEngine
    {
        public const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Paperdana";

        public static string ReadAppVersion(string installRoot, bool isDefaultInstall)
        {
            // 1. Live SSOT: installed app/backend/version.py (updated by in-app web updater)
            try
            {
                if (!string.IsNullOrWhiteSpace(installRoot))
                {
                    string verFile = Path.Combine(installRoot, "app", "backend", "version.py");
                    if (File.Exists(verFile))
                    {
                        string text = File.ReadAllText(verFile, Encoding.UTF8);
                        var m = Regex.Match(text, @"__version__\s*=\s*[""']([^""']+)[""']");
                        if (m.Success && !string.IsNullOrWhiteSpace(m.Groups[1].Value))
                            return m.Groups[1].Value.Trim();
                    }
                }
            }
            catch { }

            // 2. Registry DisplayVersion synced by update_paperdana.ps1
            if (isDefaultInstall)
            {
                try
                {
                    using (var key = Registry.CurrentUser.OpenSubKey(UninstallRegKey))
                    {
                        if (key != null)
                        {
                            string dv = Convert.ToString(key.GetValue("DisplayVersion") ?? "").Trim();
                            if (!string.IsNullOrEmpty(dv))
                                return dv;
                        }
                    }
                }
                catch { }
            }

            // 3. Fallback: Uninstaller binary's own embedded ProductVersion
            string appVersion = "0.12.0";
            try
            {
                var fvi = FileVersionInfo.GetVersionInfo(Application.ExecutablePath);
                if (!string.IsNullOrWhiteSpace(fvi.ProductVersion))
                {
                    string pv = fvi.ProductVersion.Trim();
                    string[] segs = pv.Split('.');
                    if (segs.Length == 4 && segs[3] == "0")
                        pv = segs[0] + "." + segs[1] + "." + segs[2];
                    appVersion = pv;
                }
            }
            catch { }
            return appVersion;
        }

        public static string ResolveHostConfigDir(string installRoot, bool isDefaultInstall)
        {
            if (isDefaultInstall)
            {
                string envDir = Environment.GetEnvironmentVariable("PAPERDANA_HOST_CONFIG_DIR");
                if (!string.IsNullOrWhiteSpace(envDir))
                    return envDir.Trim();
                string envCfg = Environment.GetEnvironmentVariable("PAPERDANA_SERVER_CONFIG_FILE");
                if (!string.IsNullOrWhiteSpace(envCfg))
                    return Path.GetDirectoryName(envCfg.Trim());
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return Path.Combine(localAppData, "Paperdana", "host_config");
            }
            return Path.Combine(installRoot, "host_config");
        }

        public static void StopRunningProcesses(string installRoot, bool isDefaultInstall)
        {
            string hcDir = ResolveHostConfigDir(installRoot, isDefaultInstall);
            string pidFile = Path.Combine(hcDir, "paperdana.pid");

            if (isDefaultInstall)
            {
                try
                {
                    if (File.Exists(pidFile))
                    {
                        string raw = File.ReadAllText(pidFile, Encoding.UTF8).Trim();
                        int pid;
                        if (int.TryParse(raw.Split(':')[0], out pid) && pid > 0)
                        {
                            try { Process.GetProcessById(pid).Kill(); } catch { }
                        }
                    }
                }
                catch { }
            }

            try
            {
                string normRoot = installRoot.TrimEnd(Path.DirectorySeparatorChar).ToLowerInvariant();
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process WHERE Name='python.exe' OR Name='pythonw.exe' OR Name='Paperdana.exe'"))
                {
                    foreach (ManagementObject obj in searcher.Get())
                    {
                        string exe = Convert.ToString(obj["ExecutablePath"] ?? "").ToLowerInvariant();
                        string cmd = Convert.ToString(obj["CommandLine"] ?? "").ToLowerInvariant();
                        if ((exe.Length > 0 && exe.StartsWith(normRoot)) || (cmd.Length > 0 && cmd.Contains(normRoot)))
                        {
                            int procId = Convert.ToInt32(obj["ProcessId"]);
                            if (procId != Process.GetCurrentProcess().Id)
                            {
                                try { Process.GetProcessById(procId).Kill(); } catch { }
                            }
                        }
                    }
                }
            }
            catch { }

            Thread.Sleep(600);
            if (isDefaultInstall)
            {
                try { if (File.Exists(pidFile)) File.Delete(pidFile); } catch { }
                string portFile = Path.Combine(hcDir, "paperdana.port");
                try { if (File.Exists(portFile)) File.Delete(portFile); } catch { }
            }
        }

        private static void DeleteDirectoryNoReparse(string dirPath)
        {
            if (!Directory.Exists(dirPath)) return;
            FileAttributes dirAttr = File.GetAttributes(dirPath);
            if ((dirAttr & FileAttributes.ReparsePoint) != 0)
            {
                // NAT-07: 정션/심볼릭 링크는 내부 순회 없이 링크 자체만 제거해 설치 루트 밖 파일 변조를 차단한다.
                Directory.Delete(dirPath, false);
                return;
            }
            foreach (string file in Directory.GetFiles(dirPath))
            {
                try
                {
                    FileAttributes fa = File.GetAttributes(file);
                    if ((fa & FileAttributes.ReparsePoint) == 0 && (fa & FileAttributes.ReadOnly) != 0)
                    {
                        File.SetAttributes(file, FileAttributes.Normal);
                    }
                }
                catch { }
                File.Delete(file);
            }
            foreach (string subDir in Directory.GetDirectories(dirPath))
            {
                DeleteDirectoryNoReparse(subDir);
            }
            try
            {
                if ((dirAttr & FileAttributes.ReadOnly) != 0)
                    File.SetAttributes(dirPath, FileAttributes.Normal);
            }
            catch { }
            Directory.Delete(dirPath, false);
        }

        public static bool DeleteDirectoryRobust(string dirPath)
        {
            if (!Directory.Exists(dirPath)) return true;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    DeleteDirectoryNoReparse(dirPath);
                    return true;
                }
                catch
                {
                    Thread.Sleep(450);
                }
            }
            return !Directory.Exists(dirPath);
        }

        private static void DeleteShortcutIfPresent(string lnkPath)
        {
            try { if (File.Exists(lnkPath)) File.Delete(lnkPath); } catch { }
        }

        public static bool PerformUninstall(
            string installRoot,
            bool isDefaultInstall,
            bool purgeConfig,
            Action<int, string> onProgress)
        {
            string hcDir = ResolveHostConfigDir(installRoot, isDefaultInstall);

            onProgress(12, "실행 중인 페이퍼다나 종료 중...");
            StopRunningProcesses(installRoot, isDefaultInstall);

            onProgress(38, "프로그램 파일 삭제 중...");
            bool appRemoved = DeleteDirectoryRobust(Path.Combine(installRoot, "app"));

            onProgress(68, "실행 환경 정리 중...");
            bool runtimeRemoved = DeleteDirectoryRobust(Path.Combine(installRoot, "runtime"));
            DeleteDirectoryRobust(Path.Combine(installRoot, "pre_update_backups"));
            if (isDefaultInstall)
            {
                string wvProfile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Paperdana", "webview2_profile");
                DeleteDirectoryRobust(wvProfile);
            }

            if (purgeConfig)
            {
                onProgress(82, "설정 및 검색 색인 파일 삭제 중...");
                DeleteDirectoryRobust(hcDir);
            }

            bool coreRemoved = appRemoved && runtimeRemoved;
            if (isDefaultInstall && coreRemoved)
            {
                onProgress(92, "바로가기 및 앱 등록 정리 중...");
                DeleteShortcutIfPresent(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Paperdana.lnk"));
                DeleteShortcutIfPresent(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Paperdana.lnk"));
                DeleteShortcutIfPresent(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Paperdana.lnk"));
                try { Registry.CurrentUser.DeleteSubKeyTree(UninstallRegKey, false); } catch { }
            }

            if (coreRemoved)
                onProgress(100, "제거가 완료되었습니다.");
            return coreRemoved;
        }

        public static void ScheduleSelfDeletion(string selfPath, string installRoot)
        {
            try
            {
                // NAT-07: cmd.exe 비이스케이프 명령 주입을 막기 위해 경로를 환경 변수로 전달하고 PowerShell -EncodedCommand로 실행한다.
                string cleanSelf = (selfPath ?? "").Trim();
                string cleanRoot = (installRoot ?? "").Trim().TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                if (string.IsNullOrEmpty(cleanSelf) || cleanSelf.IndexOf('\0') >= 0 || cleanRoot.IndexOf('\0') >= 0)
                    return;

                const string psScript =
                    "Start-Sleep -Seconds 2; " +
                    "$s = $env:PD_SELF_PATH; $r = $env:PD_INSTALL_ROOT; " +
                    "if ($s -and (Test-Path -LiteralPath $s)) { Remove-Item -LiteralPath $s -Force -ErrorAction SilentlyContinue }; " +
                    "if ($r -and (Test-Path -LiteralPath $r)) { " +
                    "  $left = @(Get-ChildItem -LiteralPath $r -Force -ErrorAction SilentlyContinue); " +
                    "  if ($left.Count -eq 0) { Remove-Item -LiteralPath $r -Force -ErrorAction SilentlyContinue } " +
                    "}";
                string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(psScript));
                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + encoded,
                    WorkingDirectory = Path.GetTempPath(),
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                psi.EnvironmentVariables["PD_SELF_PATH"] = cleanSelf;
                psi.EnvironmentVariables["PD_INSTALL_ROOT"] = cleanRoot;
                Process.Start(psi);
            }
            catch { }
        }
    }

    internal static class PaperPalette
    {
        public static bool IsDark { get; private set; }

        // Paperdana Dana & Pepper - Latte Light / Dark tokens (mirrors Setup.cs · tokens.css SSOT)
        public static Color BgPrimary = Color.FromArgb(253, 251, 248);      // #fdfbf8
        public static Color BgSecondary = Color.FromArgb(247, 242, 235);    // #f7f2eb (unified canvas)
        public static Color BgTrack = Color.FromArgb(232, 223, 211);        // #e8dfd3
        public static Color BorderSubtle = Color.FromArgb(223, 213, 200);   // #dfd5c8
        public static Color BorderBtn = Color.FromArgb(204, 192, 176);      // #ccc0b0

        public static Color TextBright = Color.FromArgb(40, 31, 26);        // #281f1a
        public static Color TextMain = Color.FromArgb(71, 58, 49);          // #473a31
        public static Color TextDim = Color.FromArgb(115, 96, 82);          // #736052

        public static Color AccentBlue = Color.FromArgb(150, 107, 78);      // #966b4e (Latte Light Primary)
        public static Color DangerRed = Color.FromArgb(184, 74, 66);        // #b84a42 (Latte Light Red)
        public static Color DangerRedHover = Color.FromArgb(158, 60, 53);   // #9e3c35
        public static Color DangerRedDown = Color.FromArgb(132, 48, 42);    // #84302a
        public static Color DangerRedDisabled = Color.FromArgb(212, 168, 164);

        public static Color BtnSecBg = Color.FromArgb(253, 251, 248);       // #fdfbf8
        public static Color BtnSecHover = Color.FromArgb(255, 255, 255);    // #ffffff
        public static Color BtnSecDown = Color.FromArgb(239, 231, 220);     // #efe7dc

        public static bool DetectSystemDarkTheme()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("AppsUseLightTheme");
                        if (val != null)
                        {
                            return Convert.ToInt32(val) == 0;
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        public static void ApplyTheme(string overrideMode = null)
        {
            bool dark;
            if (string.Equals(overrideMode, "dark", StringComparison.OrdinalIgnoreCase))
                dark = true;
            else if (string.Equals(overrideMode, "light", StringComparison.OrdinalIgnoreCase))
                dark = false;
            else
                dark = DetectSystemDarkTheme();

            IsDark = dark;
            if (dark)
            {
                // Dana & Pepper - Latte Dark (unified #231d1a canvas)
                BgPrimary = Color.FromArgb(25, 21, 19);         // #191513
                BgSecondary = Color.FromArgb(35, 29, 26);       // #231d1a
                BgTrack = Color.FromArgb(25, 21, 19);
                BorderSubtle = Color.FromArgb(60, 51, 45);      // #3c332d
                BorderBtn = Color.FromArgb(80, 69, 62);         // #50453e

                TextBright = Color.FromArgb(250, 245, 239);     // #faf5ef
                TextMain = Color.FromArgb(230, 220, 210);       // #e6dcd2
                TextDim = Color.FromArgb(179, 162, 147);        // #b3a293

                AccentBlue = Color.FromArgb(157, 112, 82);      // #9d7052 (Latte Dark Primary)
                DangerRed = Color.FromArgb(201, 77, 69);        // #c94d45
                DangerRedHover = Color.FromArgb(217, 94, 86);   // #d95e56
                DangerRedDown = Color.FromArgb(176, 62, 55);    // #b03e37
                DangerRedDisabled = Color.FromArgb(118, 62, 58);

                BtnSecBg = Color.FromArgb(43, 36, 32);          // #2b2420
                BtnSecHover = Color.FromArgb(54, 45, 40);       // #362d28
                BtnSecDown = Color.FromArgb(30, 25, 22);        // #1e1916
            }
            else
            {
                // Dana & Pepper - Latte Light (unified #f7f2eb canvas)
                BgPrimary = Color.FromArgb(253, 251, 248);      // #fdfbf8
                BgSecondary = Color.FromArgb(247, 242, 235);    // #f7f2eb
                BgTrack = Color.FromArgb(232, 223, 211);        // #e8dfd3
                BorderSubtle = Color.FromArgb(223, 213, 200);   // #dfd5c8
                BorderBtn = Color.FromArgb(204, 192, 176);      // #ccc0b0

                TextBright = Color.FromArgb(40, 31, 26);        // #281f1a
                TextMain = Color.FromArgb(71, 58, 49);          // #473a31
                TextDim = Color.FromArgb(115, 96, 82);          // #736052

                AccentBlue = Color.FromArgb(150, 107, 78);      // #966b4e (Latte Light Primary)
                DangerRed = Color.FromArgb(184, 74, 66);        // #b84a42
                DangerRedHover = Color.FromArgb(158, 60, 53);   // #9e3c35
                DangerRedDown = Color.FromArgb(132, 48, 42);    // #84302a
                DangerRedDisabled = Color.FromArgb(212, 168, 164);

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

    internal static class PaperTypography
    {
        [DllImport("gdi32.dll")]
        private static extern IntPtr AddFontMemResourceEx(IntPtr pbFont, uint cbFont, IntPtr pdv, [In] ref uint pcFonts);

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
                {
                    _uiFamily = _pfc.Families[0];
                }
            }
            catch
            {
                _uiFamily = null;
            }
        }

        private static bool LoadGzipFontResource(string resourceName)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var rawStream = asm.GetManifestResourceStream(resourceName))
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
                    AddFontMemResourceEx(ptr, (uint)data.Length, IntPtr.Zero, ref cFonts);
                    _pfc.AddMemoryFont(ptr, data.Length);
                    return true;
                }
            }
        }

        public static Font Create(float sizePt, FontStyle style = FontStyle.Regular)
        {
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

    internal sealed class PaperSurfacePanel : Panel
    {
        public PaperSurfacePanel()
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
            UninstallForm.PaintParentSurface(this, e.Graphics);
        }
    }

    internal sealed class WordmarkBox : Control
    {
        private readonly Image _wordmark;

        public WordmarkBox(Image wordmark)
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
            var g = e.Graphics;
            UninstallForm.PaintParentSurface(this, g);
            if (_wordmark == null) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;

            float scale = Math.Min((float)Width / _wordmark.Width, (float)Height / _wordmark.Height);
            float drawW = _wordmark.Width * scale;
            float drawH = _wordmark.Height * scale;
            float drawY = (Height - drawH) / 2f;
            g.DrawImage(_wordmark, new RectangleF(0f, drawY, drawW, drawH));
        }

        public int MeasureRenderedWidth()
        {
            if (_wordmark == null || _wordmark.Height <= 0) return Width;
            float scale = Math.Min((float)Width / _wordmark.Width, (float)Height / _wordmark.Height);
            return (int)Math.Ceiling(_wordmark.Width * scale);
        }
    }

    internal sealed class SlimProgressBar : Control
    {
        private int _value;

        public int Value
        {
            get { return _value; }
            set
            {
                int v = Math.Max(0, Math.Min(100, value));
                if (_value != v) { _value = v; Invalidate(); }
            }
        }

        public SlimProgressBar()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = PaperPalette.BgSecondary;
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            UninstallForm.PaintParentSurface(this, g);
            var trackRect = new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f);
            float radius = (Height - 1f) / 2f;
            using (var trackPath = PaperPalette.CreateRoundedRect(trackRect, radius))
            using (var trackBrush = new SolidBrush(PaperPalette.BgTrack))
            {
                g.FillPath(trackBrush, trackPath);
                if (_value > 0)
                {
                    float fillW = Math.Max(Height, (Width * _value) / 100f);
                    if (fillW > Width) fillW = Width;
                    var fillRect = new RectangleF(0.5f, 0.5f, fillW - 1f, Height - 1f);
                    g.SetClip(trackPath);
                    using (var fillPath = PaperPalette.CreateRoundedRect(fillRect, radius))
                    using (var fillBrush = new SolidBrush(PaperPalette.AccentBlue))
                    {
                        g.FillPath(fillBrush, fillPath);
                    }
                    g.ResetClip();
                }
            }
        }
    }

    internal sealed class PaperButton : Control, IButtonControl
    {
        private readonly bool _dangerPrimary;
        private bool _hover;
        private bool _pressed;
        private bool _isDefault;
        private DialogResult _dialogResult = DialogResult.None;

        public PaperButton(bool dangerPrimary)
        {
            _dangerPrimary = dangerPrimary;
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
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (Enabled && e.Button == MouseButtons.Left) { Focus(); _pressed = true; Invalidate(); }
            base.OnMouseDown(e);
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_pressed) { _pressed = false; Invalidate(); }
            base.OnMouseUp(e);
        }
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
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { _pressed = false; Invalidate(); base.OnLostFocus(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;
            float radius = 6f * scale;

            UninstallForm.PaintParentSurface(this, g);

            Color fillColor;
            Color textColor;
            Color borderColor = Color.Transparent;

            if (_dangerPrimary)
            {
                if (!Enabled) fillColor = PaperPalette.DangerRedDisabled;
                else if (_pressed) fillColor = PaperPalette.DangerRedDown;
                else if (_hover) fillColor = PaperPalette.DangerRedHover;
                else fillColor = PaperPalette.DangerRed;
                textColor = Color.White;
            }
            else
            {
                PaperPalette.ResolveSecondaryControlColors(Enabled, _hover, _pressed, out fillColor, out borderColor, out textColor);
                if (Enabled) textColor = PaperPalette.TextBright;
            }

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            using (var path = PaperPalette.CreateRoundedRect(rect, radius))
            using (var fill = new SolidBrush(fillColor))
            {
                g.FillPath(fill, path);
                if (borderColor != Color.Transparent)
                {
                    using (var pen = new Pen(borderColor, 1f))
                    {
                        g.DrawPath(pen, path);
                    }
                }
                if (Focused && ShowFocusCues && Enabled)
                {
                    var focusRect = new RectangleF(2.5f, 2.5f, Width - 5f, Height - 5f);
                    using (var fpath = PaperPalette.CreateRoundedRect(focusRect, Math.Max(2f, radius - 1.5f)))
                    using (var fpen = new Pen(_dangerPrimary ? Color.FromArgb(180, 255, 255, 255) : PaperPalette.AccentBlue, 1f))
                    {
                        g.DrawPath(fpen, fpath);
                    }
                }
            }

            TextRenderer.DrawText(
                g,
                Text,
                Font,
                ClientRectangle,
                textColor,
                TextFormatFlags.HorizontalCenter |
                TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine |
                TextFormatFlags.NoPrefix |
                TextFormatFlags.NoPadding
            );
        }
    }

    internal enum LinkIconKind
    {
        House,
        GitHub
    }

    internal sealed class PaperIconButton : Control
    {
        private readonly LinkIconKind _icon;
        private readonly Image _maskImage;
        private bool _hover;
        private bool _pressed;

        public PaperIconButton(LinkIconKind icon, Image maskImage = null)
        {
            _icon = icon;
            _maskImage = maskImage;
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

        protected override void OnEnabledChanged(EventArgs e)
        {
            if (!Enabled) { _hover = false; _pressed = false; }
            Cursor = Enabled ? Cursors.Hand : Cursors.Default;
            Invalidate();
            base.OnEnabledChanged(e);
        }
        protected override void OnMouseEnter(EventArgs e) { if (Enabled) { _hover = true; Invalidate(); } base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (Enabled && e.Button == MouseButtons.Left) { Focus(); _pressed = true; Invalidate(); }
            base.OnMouseDown(e);
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_pressed) { _pressed = false; Invalidate(); }
            base.OnMouseUp(e);
        }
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
                _pressed = false; Invalidate(); OnClick(EventArgs.Empty); e.Handled = true;
            }
            base.OnKeyUp(e);
        }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { _pressed = false; Invalidate(); base.OnLostFocus(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;
            float radius = 6f * scale;

            UninstallForm.PaintParentSurface(this, g);

            Color fillColor;
            Color borderColor;
            Color iconColor;
            PaperPalette.ResolveSecondaryControlColors(Enabled, _hover, _pressed, out fillColor, out borderColor, out iconColor);

            var rect = new RectangleF(1f, 1f, Width - 2f, Height - 2f);
            using (var path = PaperPalette.CreateRoundedRect(rect, radius))
            using (var fill = new SolidBrush(fillColor))
            using (var border = new Pen(borderColor, 1f))
            {
                g.FillPath(fill, path);
                g.DrawPath(border, path);
                if (Focused && ShowFocusCues && Enabled)
                {
                    var focusRect = new RectangleF(2.5f, 2.5f, Width - 5f, Height - 5f);
                    using (var fpath = PaperPalette.CreateRoundedRect(focusRect, Math.Max(2f, radius - 1.5f)))
                    using (var fpen = new Pen(PaperPalette.AccentBlue, 1f))
                    {
                        g.DrawPath(fpen, fpath);
                    }
                }
            }

            if (_maskImage != null)
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.CompositingQuality = CompositingQuality.HighQuality;
                float target = 19f * scale;
                float ratio = Math.Min(target / _maskImage.Width, target / _maskImage.Height);
                int drawW = Math.Max(1, (int)Math.Round(_maskImage.Width * ratio));
                int drawH = Math.Max(1, (int)Math.Round(_maskImage.Height * ratio));
                int dx = (Width - drawW) / 2;
                int dy = (Height - drawH) / 2;

                var cm = new ColorMatrix(new float[][]
                {
                    new float[] { iconColor.R / 255f, 0, 0, 0, 0 },
                    new float[] { 0, iconColor.G / 255f, 0, 0, 0 },
                    new float[] { 0, 0, iconColor.B / 255f, 0, 0 },
                    new float[] { 0, 0, 0, iconColor.A / 255f, 0 },
                    new float[] { 0, 0, 0, 0, 1 }
                });
                using (var ia = new ImageAttributes())
                {
                    ia.SetColorMatrix(cm, ColorMatrixFlag.Default, ColorAdjustType.Bitmap);
                    g.DrawImage(
                        _maskImage,
                        new Rectangle(dx, dy, drawW, drawH),
                        0, 0, _maskImage.Width, _maskImage.Height,
                        GraphicsUnit.Pixel,
                        ia
                    );
                }
                return;
            }

            float iconSize = 18f * scale;
            float ox = (Width - iconSize) / 2f;
            float oy = (Height - iconSize) / 2f;
            float u = iconSize / 24f;

            using (var pen = new Pen(iconColor, Math.Max(1.35f, 1.75f * scale)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;

                if (_icon == LinkIconKind.House)
                {
                    // Lucide House: 24x24 viewBox rounded roof silhouette + open-bottom door
                    using (var housePath = new GraphicsPath())
                    using (var doorPath = new GraphicsPath())
                    {
                        housePath.StartFigure();
                        housePath.AddArc(ox + 3f * u, oy + 8f * u, 4f * u, 4f * u, 180f, 49.4f);
                        housePath.AddArc(ox + 10f * u, oy + 2f * u, 4f * u, 4f * u, 229.4f, 81.2f);
                        housePath.AddArc(ox + 17f * u, oy + 8f * u, 4f * u, 4f * u, 310.6f, 49.4f);
                        housePath.AddArc(ox + 17f * u, oy + 17f * u, 4f * u, 4f * u, 0f, 90f);
                        housePath.AddArc(ox + 3f * u, oy + 17f * u, 4f * u, 4f * u, 90f, 90f);
                        housePath.CloseFigure();

                        doorPath.StartFigure();
                        doorPath.AddLine(ox + 9f * u, oy + 21f * u, ox + 9f * u, oy + 13f * u);
                        doorPath.AddArc(ox + 9f * u, oy + 12f * u, 2f * u, 2f * u, 180f, 90f);
                        doorPath.AddArc(ox + 13f * u, oy + 12f * u, 2f * u, 2f * u, 270f, 90f);
                        doorPath.AddLine(ox + 15f * u, oy + 13f * u, ox + 15f * u, oy + 21f * u);

                        g.DrawPath(pen, housePath);
                        g.DrawPath(pen, doorPath);
                    }
                }
            }
        }
    }

    internal sealed class InfoTipIcon : Control
    {
        private bool _hover;

        public InfoTipIcon()
        {
            Cursor = Cursors.Help;
            TabStop = false;
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );
            BackColor = PaperPalette.BgSecondary;
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;

            UninstallForm.PaintParentSurface(this, g);

            Color col = _hover ? PaperPalette.AccentBlue : PaperPalette.TextDim;
            float iconSize = 14f * scale;
            float ox = (Width - iconSize) / 2f;
            float oy = (Height - iconSize) / 2f;
            float u = iconSize / 24f;

            // Lucide Info icon: circle(12,12,r=10) + line(12,16->12,12) + dot(12,8)
            using (var pen = new Pen(col, Math.Max(1.25f, 1.8f * scale)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                g.DrawEllipse(pen, ox + 2f * u, oy + 2f * u, 20f * u, 20f * u);
                g.DrawLine(pen, ox + 12f * u, oy + 11.5f * u, ox + 12f * u, oy + 16.5f * u);
            }
            using (var dotBrush = new SolidBrush(col))
            {
                float d = Math.Max(1.8f, 2.4f * u);
                g.FillEllipse(dotBrush, ox + 12f * u - d / 2f, oy + 7.5f * u - d / 2f, d, d);
            }
        }
    }

    internal sealed class WindowCaptionButton : Control
    {
        private readonly bool _isClose;
        private bool _hover;
        private bool _pressed;

        public WindowCaptionButton(bool isClose)
        {
            _isClose = isClose;
            TabStop = false;
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );
            BackColor = PaperPalette.BgSecondary;
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            if (!Enabled) { _hover = false; _pressed = false; }
            Invalidate();
            base.OnEnabledChanged(e);
        }
        protected override void OnMouseEnter(EventArgs e) { if (Enabled) { _hover = true; Invalidate(); } base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (Enabled && e.Button == MouseButtons.Left) { _pressed = true; Invalidate(); }
            base.OnMouseDown(e);
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_pressed) { _pressed = false; Invalidate(); }
            base.OnMouseUp(e);
        }
        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            float scale = g.DpiX / 96f;

            UninstallForm.PaintParentSurface(this, g);
            Color glyph = Enabled ? PaperPalette.TextMain : PaperPalette.BorderBtn;
            if (Enabled && (_hover || _pressed))
            {
                Color overlay = _isClose
                    ? (_pressed ? Color.FromArgb(186, 40, 38) : Color.FromArgb(220, 50, 47))
                    : Color.FromArgb(140, _pressed ? PaperPalette.BtnSecDown : PaperPalette.BtnSecHover);
                glyph = _isClose ? Color.White : PaperPalette.TextBright;
                using (var bgBrush = new SolidBrush(overlay))
                {
                    g.FillRectangle(bgBrush, ClientRectangle);
                }
            }

            float cx = Width / 2f;
            float cy = Height / 2f;
            using (var pen = new Pen(glyph, Math.Max(1f, 1.15f * scale)))
            {
                if (_isClose)
                {
                    float r = 4.2f * scale;
                    g.DrawLine(pen, cx - r, cy - r, cx + r, cy + r);
                    g.DrawLine(pen, cx + r, cy - r, cx - r, cy + r);
                }
                else
                {
                    float r = 4.8f * scale;
                    g.DrawLine(pen, cx - r, cy + 0.5f, cx + r, cy + 0.5f);
                }
            }
        }
    }

    internal sealed class UninstallForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        private readonly string _installRoot;
        private readonly bool _isDefaultInstall;
        private readonly string _selfPath;
        private readonly bool _previewOnly;
        private readonly CheckBox _chkPurgeConfig;
        private readonly InfoTipIcon _purgeInfoIcon;
        private readonly Panel _progressPanel;
        private readonly SlimProgressBar _progressBar;
        private readonly Label _statusLabel;
        private readonly Label _percentLabel;
        private readonly PaperButton _btnUninstall;
        private readonly PaperIconButton _btnHomeLink;
        private readonly PaperIconButton _btnGithubLink;
        private readonly WindowCaptionButton _btnWinClose;
        private readonly Image _wordmarkImage;
        private readonly Image _githubIconImage;
        private readonly Image _bgTextureImage;
        private bool _uninstalling;
        private bool _hasNativeWin11Border;
        public bool CompletedSuccessfully { get; private set; }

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
            var form = ctrl.FindForm() as UninstallForm;
            if (form != null && form.PaintSurfaceBackground(g, ctrl))
                return;
            using (var bg = new SolidBrush(PaperPalette.BgSecondary))
            {
                g.FillRectangle(bg, ctrl.ClientRectangle);
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            if (!PaintSurfaceBackground(e.Graphics, this))
                base.OnPaintBackground(e);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.Style |= 0x00020000;      // WS_MINIMIZEBOX (taskbar minimize/restore)
                cp.ClassStyle |= 0x00020000; // CS_DROPSHADOW
                return cp;
            }
        }

        private void BeginWindowDrag(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                ReleaseCapture();
                SendMessage(Handle, 0x00A1 /* WM_NCLBUTTONDOWN */, (IntPtr)0x0002 /* HTCAPTION */, IntPtr.Zero);
            }
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape && !_uninstalling)
            {
                Close();
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        private static Image LoadEmbeddedImage(string resourceName)
        {
            try
            {
                var asm = Assembly.GetExecutingAssembly();
                using (var stream = asm.GetManifestResourceStream(resourceName))
                {
                    if (stream != null) return Image.FromStream(stream);
                }
            }
            catch { }
            return null;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int darkMode = PaperPalette.IsDark ? 1 : 0;
                DwmSetWindowAttribute(Handle, 20, ref darkMode, sizeof(int));
                int cornerPref = 2; // DWMWCP_ROUND
                int hrCorner = DwmSetWindowAttribute(Handle, 33, ref cornerPref, sizeof(int));
                if (hrCorner == 0)
                {
                    int borderBgr = (PaperPalette.BorderSubtle.B << 16) | (PaperPalette.BorderSubtle.G << 8) | PaperPalette.BorderSubtle.R;
                    DwmSetWindowAttribute(Handle, 34, ref borderBgr, sizeof(int));
                    _hasNativeWin11Border = true;
                }
                else
                {
                    Padding = new Padding(1);
                }
            }
            catch
            {
                Padding = new Padding(1);
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            if (!_hasNativeWin11Border)
            {
                using (var pen = new Pen(PaperPalette.BorderSubtle, 1f))
                {
                    e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
                }
            }
        }

        public UninstallForm(string installRoot, bool isDefaultInstall, string selfPath, bool hasHostConfig, string version, bool previewOnly)
        {
            _installRoot = installRoot;
            _isDefaultInstall = isDefaultInstall;
            _selfPath = selfPath;
            _previewOnly = previewOnly;
            _wordmarkImage = LoadEmbeddedImage(PaperPalette.IsDark ? "PaperdanaWordmarkDark" : "PaperdanaWordmark")
                ?? LoadEmbeddedImage("PaperdanaWordmark");
            _githubIconImage = LoadEmbeddedImage("PaperdanaGithubIconPng");
            _bgTextureImage = LoadEmbeddedImage(PaperPalette.IsDark ? "PaperdanaSetupBgDark" : "PaperdanaSetupBgLight");

            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );

            SuspendLayout();

            const int formW = 476;
            const int marginX = 32;
            const int contentW = formW - (marginX * 2); // 412
            const int subIndentX = 12;
            const int titleBarH = 30;
            const int headerH = 108;
            const int footerH = 48;

            int optStartY = 306;
            int btnY = (hasHostConfig ? optStartY + 34 : optStartY) + 20;
            int formHeight = btnY + 44 + 24 + footerH;

            Text = "페이퍼다나 제거";
            ClientSize = new Size(formW, formHeight);
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            MinimizeBox = true;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = PaperPalette.BgSecondary;
            Font = PaperTypography.Create(9.5F, FontStyle.Regular);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            var tooltip = new ToolTip { InitialDelay = 180, AutoPopDelay = 15000 };

            // 0. Minimal borderless caption bar (Minimize & Close ONLY)
            var titleBar = new PaperSurfacePanel
            {
                Dock = DockStyle.Top,
                Height = titleBarH
            };
            titleBar.MouseDown += BeginWindowDrag;

            var btnWinMin = new WindowCaptionButton(false)
            {
                Size = new Size(42, titleBarH),
                Location = new Point(formW - 84, 0)
            };
            btnWinMin.Click += (s, ev) => WindowState = FormWindowState.Minimized;
            tooltip.SetToolTip(btnWinMin, "최소화");

            _btnWinClose = new WindowCaptionButton(true)
            {
                Size = new Size(42, titleBarH),
                Location = new Point(formW - 42, 0)
            };
            _btnWinClose.Click += (s, ev) => { if (!_uninstalling) Close(); };
            tooltip.SetToolTip(_btnWinClose, "닫기");

            titleBar.Controls.Add(btnWinMin);
            titleBar.Controls.Add(_btnWinClose);

            // 1. Centered hero header band (Logo + Version/Action subtitle + inset bottom divider)
            var headerPanel = new PaperSurfacePanel
            {
                Dock = DockStyle.Top,
                Height = headerH
            };
            headerPanel.MouseDown += BeginWindowDrag;
            headerPanel.Paint += (s, ev) =>
            {
                int inset = (int)Math.Round((float)marginX * (ev.Graphics.DpiX / 96f));
                using (var pen = new Pen(PaperPalette.BorderSubtle, 1f))
                {
                    ev.Graphics.DrawLine(pen, inset, headerPanel.Height - 1, headerPanel.Width - inset, headerPanel.Height - 1);
                }
            };

            Control brandControl;
            WordmarkBox wmBox = null;
            int initialWmHeight = 42;
            int initialWmWidth = 226;
            if (_wordmarkImage != null)
            {
                initialWmWidth = Math.Max(140, (int)Math.Ceiling((double)initialWmHeight * _wordmarkImage.Width / _wordmarkImage.Height));
                wmBox = new WordmarkBox(_wordmarkImage)
                {
                    Location = new Point((formW - initialWmWidth) / 2, 18),
                    Size = new Size(initialWmWidth, initialWmHeight)
                };
                wmBox.MouseDown += BeginWindowDrag;
                brandControl = wmBox;
            }
            else
            {
                brandControl = new Label
                {
                    Text = "Paperdana",
                    Font = PaperTypography.Create(19.0F, FontStyle.Bold),
                    ForeColor = PaperPalette.AccentBlue,
                    BackColor = Color.Transparent,
                    AutoSize = true,
                    Location = new Point(150, 18)
                };
                brandControl.MouseDown += BeginWindowDrag;
            }

            var verLbl = new Label
            {
                Text = "v" + version,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextDim,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(200, 68)
            };
            verLbl.MouseDown += BeginWindowDrag;

            headerPanel.Controls.Add(brandControl);
            headerPanel.Controls.Add(verLbl);

            // 2. Box-free confirmation & vault preservation hierarchy (mirrors Setup.cs)
            var promptLbl = new Label
            {
                Text = "이 컴퓨터에서 페이퍼다나를 제거하시겠습니까?",
                Font = PaperTypography.Create(10.0F, FontStyle.Bold),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, 160),
                Size = new Size(contentW, 22)
            };

            var preserveLbl1 = new Label
            {
                Text = "\u2022 앱 본체, 실행 환경, 바로가기 등만 삭제됩니다.",
                Font = PaperTypography.Create(9.0F, FontStyle.Regular),
                ForeColor = PaperPalette.TextDim,
                BackColor = Color.Transparent,
                Location = new Point(marginX + subIndentX, 190),
                Size = new Size(contentW - subIndentX, 20)
            };

            var preserveLbl2 = new Label
            {
                Text = "\u2022 서재 폴더의 PDF 파일이나 메모, DB 데이터 등은 삭제되지 않습니다.",
                Font = PaperTypography.Create(9.0F, FontStyle.Bold),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX + subIndentX, 215),
                Size = new Size(contentW - subIndentX, 20)
            };

            var keyInstallLbl = new Label
            {
                Text = "제거할 앱 위치",
                Font = PaperTypography.Create(10.0F, FontStyle.Bold),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, 249),
                Size = new Size(contentW, 22)
            };
            var valInstallLbl = new Label
            {
                Text = _installRoot,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextMain,
                BackColor = Color.Transparent,
                AutoEllipsis = true,
                TextAlign = ContentAlignment.MiddleLeft,
                Location = new Point(marginX, 273),
                Size = new Size(contentW, 22)
            };
            tooltip.SetToolTip(valInstallLbl, _installRoot);

            // 3. Optional config purge checkbox + info icon tooltip
            _chkPurgeConfig = new CheckBox
            {
                Text = "이 PC의 앱 설정과 색인 파일도 함께 삭제",
                Checked = false,
                Visible = hasHostConfig,
                AutoSize = true,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, optStartY)
            };

            _purgeInfoIcon = new InfoTipIcon
            {
                Size = new Size(18, 18),
                Location = new Point(marginX + 260, optStartY),
                Visible = hasHostConfig
            };
            tooltip.SetToolTip(
                _purgeInfoIcon,
                "• 체크 해제(기본): 서재 목록·서버 설정·애드온·검색 색인이 남아 재설치 시 그대로 이어집니다.\n" +
                "• 체크 선택: 이 PC의 설정과 색인까지 모두 비웁니다. (서재 폴더의 PDF·메모·DB는 유지됩니다.)"
            );

            // 4. Progress area (replaces option area cleanly during uninstall)
            _progressPanel = new PaperSurfacePanel
            {
                Location = new Point(marginX, optStartY - 4),
                Size = new Size(contentW, 44),
                Visible = false
            };

            _statusLabel = new Label
            {
                Text = "제거 준비 중...",
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                AutoEllipsis = true,
                Location = new Point(0, 2),
                Size = new Size(contentW - 56, 20)
            };

            _percentLabel = new Label
            {
                Text = "0%",
                Font = PaperTypography.Create(9.5F, FontStyle.Bold),
                ForeColor = PaperPalette.AccentBlue,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleRight,
                Location = new Point(contentW - 54, 2),
                Size = new Size(54, 20)
            };

            _progressBar = new SlimProgressBar
            {
                Location = new Point(0, 28),
                Size = new Size(contentW, 8),
                Value = 0
            };

            _progressPanel.Controls.Add(_statusLabel);
            _progressPanel.Controls.Add(_percentLabel);
            _progressPanel.Controls.Add(_progressBar);

            // 5. Action row inside body (above bottom inset divider): [Home] [GitHub] + Primary [제거하기] (matches Setup.cs)
            Action<string> openUrlSafe = (url) =>
            {
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch { }
            };

            _btnHomeLink = new PaperIconButton(LinkIconKind.House)
            {
                Size = new Size(44, 44),
                Location = new Point(marginX, btnY)
            };
            _btnHomeLink.Click += (s, ev) => openUrlSafe(PaperBrand.HomepageUrl);
            tooltip.SetToolTip(_btnHomeLink, "공식 웹페이지로");

            _btnGithubLink = new PaperIconButton(LinkIconKind.GitHub, _githubIconImage)
            {
                Size = new Size(44, 44),
                Location = new Point(marginX + 52, btnY)
            };
            _btnGithubLink.Click += (s, ev) => openUrlSafe(PaperBrand.RepoUrl);
            tooltip.SetToolTip(_btnGithubLink, "GitHub 저장소 페이지로");

            _btnUninstall = new PaperButton(true)
            {
                Text = "제거하기",
                Size = new Size(contentW - 108, 44),
                Location = new Point(marginX + 108, btnY),
                Font = PaperTypography.Create(11.5F, FontStyle.Bold)
            };
            _btnUninstall.Click += OnUninstallClick;

            // 6. Quiet colophon footer band (identical to Setup.cs)
            var footerPanel = new PaperSurfacePanel
            {
                Dock = DockStyle.Bottom,
                Height = footerH
            };
            footerPanel.Paint += (s, ev) =>
            {
                int inset = (int)Math.Round((float)marginX * (ev.Graphics.DpiX / 96f));
                using (var pen = new Pen(PaperPalette.BorderSubtle, 1f))
                {
                    ev.Graphics.DrawLine(pen, inset, 0, footerPanel.Width - inset, 0);
                }
            };

            Font colophonFont = PaperTypography.Create(8.75F, FontStyle.Regular);
            var footerTagline = new Label
            {
                Text = PaperBrand.DescriptionKo,
                Font = colophonFont,
                ForeColor = PaperPalette.TextDim,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(marginX, 15)
            };

            var footerNote = new Label
            {
                Text = PaperBrand.Copyright,
                Font = colophonFont,
                ForeColor = PaperPalette.TextDim,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(320, 15)
            };

            footerPanel.Controls.Add(footerTagline);
            footerPanel.Controls.Add(footerNote);

            Controls.Add(headerPanel);
            Controls.Add(titleBar);
            Controls.Add(promptLbl);
            Controls.Add(preserveLbl1);
            Controls.Add(preserveLbl2);
            Controls.Add(keyInstallLbl);
            Controls.Add(valInstallLbl);
            Controls.Add(_chkPurgeConfig);
            Controls.Add(_purgeInfoIcon);
            Controls.Add(_progressPanel);
            Controls.Add(_btnHomeLink);
            Controls.Add(_btnGithubLink);
            Controls.Add(_btnUninstall);
            Controls.Add(footerPanel);

            AcceptButton = _btnUninstall;

            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ResumeLayout(false);
            PerformLayout();

            Action alignLayout = () =>
            {
                float dpiScale = 1f;
                using (var g = CreateGraphics()) { dpiScale = g.DpiX / 96f; }
                int inset = (int)Math.Round((float)marginX * dpiScale);

                int tbW = titleBar.ClientSize.Width;
                _btnWinClose.Location = new Point(tbW - _btnWinClose.Width, 0);
                btnWinMin.Location = new Point(_btnWinClose.Left - btnWinMin.Width, 0);

                int hw = headerPanel.ClientSize.Width;
                if (wmBox != null)
                {
                    int exactW = wmBox.MeasureRenderedWidth();
                    if (exactW > 0) wmBox.Width = exactW;
                }
                int yLogo = (int)Math.Round(18f * dpiScale);
                brandControl.Location = new Point(Math.Max(0, (hw - brandControl.Width) / 2), yLogo);

                int yVer = brandControl.Bottom + (int)Math.Round(8f * dpiScale);
                verLbl.Location = new Point(Math.Max(0, (hw - verLbl.Width) / 2), yVer);
                verLbl.BringToFront();

                int infoGap = (int)Math.Round(4f * dpiScale);
                _purgeInfoIcon.Location = new Point(
                    _chkPurgeConfig.Right + infoGap,
                    _chkPurgeConfig.Top + (_chkPurgeConfig.Height - _purgeInfoIcon.Height) / 2
                );

                int bodyW = ClientSize.Width;
                int gapSmall = (int)Math.Round(8f * dpiScale);
                int gapGroup = (int)Math.Round(12f * dpiScale);
                int actY = _btnUninstall.Location.Y;
                _btnHomeLink.Location = new Point(inset, actY);
                _btnGithubLink.Location = new Point(_btnHomeLink.Right + gapSmall, actY);
                int uninstallX = _btnGithubLink.Right + gapGroup;
                _btnUninstall.Location = new Point(uninstallX, actY);
                _btnUninstall.Width = Math.Max(140, (bodyW - inset) - uninstallX);

                int fw = footerPanel.ClientSize.Width;
                int fh = footerPanel.ClientSize.Height;
                int yFoot = Math.Max(4, (fh - footerTagline.Height) / 2);
                footerTagline.Location = new Point(inset, yFoot);
                footerNote.Location = new Point(Math.Max(inset, fw - inset - footerNote.Width), yFoot);
            };

            Shown += (s, e) => alignLayout();
            Resize += (s, e) => alignLayout();
            headerPanel.Resize += (s, e) => alignLayout();
            footerPanel.Resize += (s, e) => alignLayout();

            FormClosing += (s, e) => { if (_uninstalling) e.Cancel = true; };
            FormClosed += (s, e) =>
            {
                if (_wordmarkImage != null) _wordmarkImage.Dispose();
                if (_githubIconImage != null) _githubIconImage.Dispose();
                if (_bgTextureImage != null) _bgTextureImage.Dispose();
            };
        }

        private void UpdateProgressSafe(int pct, string msg)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<int, string>(UpdateProgressSafe), pct, msg);
                return;
            }
            int clamped = Math.Max(0, Math.Min(100, pct));
            _progressBar.Value = clamped;
            _percentLabel.Text = clamped + "%";
            _statusLabel.Text = msg;
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            if (_previewOnly)
            {
                MessageBox.Show(
                    this,
                    "UI 미리보기 모드입니다. 실제 파일은 삭제되지 않습니다.",
                    "페이퍼다나 제거 (미리보기)",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                return;
            }

            _uninstalling = true;
            _btnUninstall.Enabled = false;
            _btnWinClose.Enabled = false;
            _btnUninstall.Text = "제거 중...";
            _chkPurgeConfig.Visible = false;
            _purgeInfoIcon.Visible = false;
            _progressPanel.Visible = true;

            bool purge = _chkPurgeConfig.Checked;

            var worker = new Thread(() =>
            {
                bool ok = UninstallEngine.PerformUninstall(
                    _installRoot,
                    _isDefaultInstall,
                    purge,
                    UpdateProgressSafe
                );

                Invoke(new Action(() =>
                {
                    _uninstalling = false;
                    CompletedSuccessfully = ok;
                    if (ok)
                    {
                        MessageBox.Show(
                            this,
                            "페이퍼다나 제거가 완료되었습니다.",
                            "페이퍼다나 제거",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information
                        );
                        Close();
                    }
                    else
                    {
                        _btnUninstall.Enabled = true;
                        _btnWinClose.Enabled = true;
                        _btnUninstall.Text = "다시 시도";
                        _progressPanel.Visible = false;
                        MessageBox.Show(
                            this,
                            "일부 파일이 사용 중이어서 제거를 완료하지 못했습니다.\n" +
                            "열려 있는 브라우저나 폴더 창을 닫은 뒤 다시 시도해 주세요.",
                            "페이퍼다나 제거",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Warning
                        );
                    }
                }));
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private static void EnableHighDpi()
        {
            try
            {
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
                    return;
            }
            catch { }
            try { SetProcessDPIAware(); } catch { }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            EnableHighDpi();

            bool silent = false;
            bool purgeConfig = false;
            bool previewOnly = false;
            string customRoot = null;
            string themeOverride = null;

            foreach (string a in args)
            {
                if (string.Equals(a, "/silent", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase))
                    silent = true;
                else if (string.Equals(a, "/purge-config", StringComparison.OrdinalIgnoreCase))
                    purgeConfig = true;
                else if (string.Equals(a, "/preview", StringComparison.OrdinalIgnoreCase))
                    previewOnly = true;
                else if (a.StartsWith("/dir=", StringComparison.OrdinalIgnoreCase))
                    customRoot = a.Substring(5).Trim('"');
                else if (a.StartsWith("/theme=", StringComparison.OrdinalIgnoreCase))
                    themeOverride = a.Substring(7).Trim('"');
            }

            string selfPath = Application.ExecutablePath;
            if (Path.GetFileName(selfPath).IndexOf("-preview", StringComparison.OrdinalIgnoreCase) >= 0)
                previewOnly = true;
            string defaultRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Paperdana"
            );
            string installRoot = !string.IsNullOrEmpty(customRoot)
                ? Path.GetFullPath(customRoot)
                : (previewOnly ? defaultRoot : Path.GetDirectoryName(selfPath));

            bool isDefaultInstall = string.Equals(
                installRoot.TrimEnd(Path.DirectorySeparatorChar),
                defaultRoot.TrimEnd(Path.DirectorySeparatorChar),
                StringComparison.OrdinalIgnoreCase
            );
            string hcDir = UninstallEngine.ResolveHostConfigDir(installRoot, isDefaultInstall);

            if (silent && !previewOnly)
            {
                bool ok = UninstallEngine.PerformUninstall(
                    installRoot,
                    isDefaultInstall,
                    purgeConfig,
                    (pct, msg) => { }
                );
                if (!ok) return 1;
                UninstallEngine.ScheduleSelfDeletion(selfPath, installRoot);
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            PaperPalette.ApplyTheme(themeOverride);
            PaperTypography.Initialize();

            string appVersion = UninstallEngine.ReadAppVersion(installRoot, isDefaultInstall);
            bool hasHostConfig = previewOnly || Directory.Exists(hcDir);

            using (var form = new UninstallForm(installRoot, isDefaultInstall, selfPath, hasHostConfig, appVersion, previewOnly))
            {
                Application.Run(form);
                if (!form.CompletedSuccessfully || previewOnly)
                    return 0;
            }

            UninstallEngine.ScheduleSelfDeletion(selfPath, installRoot);
            return 0;
        }
    }
}
