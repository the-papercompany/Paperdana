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
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("페이퍼다나 설치")]
[assembly: AssemblyDescription("페이퍼다나 설치")]
[assembly: AssemblyProduct("페이퍼다나")]

namespace PaperdanaSetup
{
    internal sealed class SubStream : Stream
    {
        private readonly Stream _inner;
        private readonly long _offset;
        private readonly long _length;
        private long _pos;

        public SubStream(Stream inner, long offset, long length)
        {
            _inner = inner;
            _offset = offset;
            _length = length;
            _pos = 0;
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return _length; } }

        public override long Position
        {
            get { return _pos; }
            set { Seek(value, SeekOrigin.Begin); }
        }

        public override void Flush() { }

        public override int Read(byte[] buffer, int offset, int count)
        {
            long rem = _length - _pos;
            if (rem <= 0) return 0;
            if (count > rem) count = (int)rem;
            _inner.Position = _offset + _pos;
            int n = _inner.Read(buffer, offset, count);
            _pos += n;
            return n;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            long target = _pos;
            if (origin == SeekOrigin.Begin) target = offset;
            else if (origin == SeekOrigin.Current) target = _pos + offset;
            else if (origin == SeekOrigin.End) target = _length + offset;
            if (target < 0) target = 0;
            if (target > _length) target = _length;
            _pos = target;
            return _pos;
        }

        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }

    internal static class InstallEngine
    {
        public const string MagicFooter = "PDSETUP1";
        public const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Paperdana";

        public static SubStream OpenPayloadZipStream(out FileStream outerStream, out string appVersion)
        {
            appVersion = "0.12.0";
            string exePath = Application.ExecutablePath;
            try
            {
                var fvi = FileVersionInfo.GetVersionInfo(exePath);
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

            outerStream = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (outerStream.Length < 32)
                throw new InvalidDataException("설치 패키지 데이터가 손상되었습니다 (크기 부족).");

            outerStream.Position = outerStream.Length - 16;
            var br = new BinaryReader(outerStream, Encoding.ASCII);
            long zipOffset = br.ReadInt64();
            string magic = Encoding.ASCII.GetString(br.ReadBytes(8));
            if (magic != MagicFooter || zipOffset <= 0 || zipOffset >= outerStream.Length - 16)
                throw new InvalidDataException("유효한 Paperdana 설치 패키지 서명을 찾을 수 없습니다.");

            long zipLen = (outerStream.Length - 16) - zipOffset;
            return new SubStream(outerStream, zipOffset, zipLen);
        }

        public static string ResolveHostConfigDir()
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

        private static int ComputeDirectorySizeKB(params string[] dirs)
        {
            long totalBytes = 0;
            foreach (string dir in dirs)
            {
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
                try
                {
                    foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                    {
                        try { totalBytes += new FileInfo(f).Length; } catch { }
                    }
                }
                catch { }
            }
            long kb = totalBytes / 1024L;
            if (kb < 1) kb = 1;
            if (kb > int.MaxValue) kb = int.MaxValue;
            return (int)kb;
        }

        public static void StopExistingProcesses(string installRoot)
        {
            string defaultRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Paperdana"
            );
            bool isDefaultInstall = string.Equals(
                installRoot.TrimEnd(Path.DirectorySeparatorChar),
                defaultRoot.TrimEnd(Path.DirectorySeparatorChar),
                StringComparison.OrdinalIgnoreCase
            );
            if (isDefaultInstall)
            {
                string hcDir = ResolveHostConfigDir();
                string pidFile = Path.Combine(hcDir, "paperdana.pid");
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

            Thread.Sleep(500);
        }

        private static void DeleteDirectoryNoReparse(string dirPath)
        {
            if (!Directory.Exists(dirPath)) return;
            FileAttributes dirAttr = File.GetAttributes(dirPath);
            if ((dirAttr & FileAttributes.ReparsePoint) != 0)
            {
                // NAT-07: 정션/심볼릭 링크 내부로 재귀 진입하지 않고 링크 자체만 제거한다.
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

        public static bool DeleteDirIfExists(string path)
        {
            if (!Directory.Exists(path)) return true;
            Exception lastErr = null;
            for (int i = 0; i < 4; i++)
            {
                try
                {
                    DeleteDirectoryNoReparse(path);
                    return true;
                }
                catch (Exception ex)
                {
                    lastErr = ex;
                    Thread.Sleep(350);
                }
            }
            return !Directory.Exists(path);
        }

        public static void DeleteDirIfExistsOrThrow(string path)
        {
            if (!DeleteDirIfExists(path))
            {
                throw new IOException(
                    "기존 설치 디렉터리를 정리할 수 없습니다 (다른 프로세스가 파일을 사용 중일 수 있습니다): " + path
                );
            }
        }

        private static int RunHiddenTool(string exePath, string arguments, string workingDir, out string stdErr)
        {
            var psi = new ProcessStartInfo
            {
                FileName = exePath,
                Arguments = arguments,
                WorkingDirectory = workingDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["UV_NO_CACHE"] = "1";
            psi.EnvironmentVariables["UV_PYTHON_DOWNLOADS"] = "never";
            psi.EnvironmentVariables["PIP_DISABLE_PIP_VERSION_CHECK"] = "1";

            using (var proc = Process.Start(psi))
            {
                // NAT-07: stdout/stderr 동기 순차 읽기 데드락 방지를 위해 stderr를 비동기 수신한다.
                var errBuf = new StringBuilder();
                proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null)
                    {
                        lock (errBuf)
                        {
                            errBuf.AppendLine(e.Data);
                        }
                    }
                };
                proc.BeginErrorReadLine();
                string stdout = proc.StandardOutput.ReadToEnd();
                proc.WaitForExit();
                string err;
                lock (errBuf)
                {
                    err = errBuf.ToString();
                }
                stdErr = (err + "\n" + stdout).Trim();
                return proc.ExitCode;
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

        [DllImport("shell32.dll")]
        private static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

        private static void RefreshShellIconCache()
        {
            try
            {
                const int shcneAssocChanged = 0x08000000;
                const uint shcnfIdList = 0x0000;
                const uint shcnfFlushNoWait = 0x2000;
                SHChangeNotify(shcneAssocChanged, shcnfIdList | shcnfFlushNoWait, IntPtr.Zero, IntPtr.Zero);
            }
            catch { }
        }

        public static void CreateShortcut(string lnkPath, string targetExe, string workingDir, string iconPath, string description, string arguments = null)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                if (!string.IsNullOrEmpty(arguments))
                    scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
                if (!string.IsNullOrEmpty(iconPath) && File.Exists(iconPath))
                    scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath });
                if (!string.IsNullOrEmpty(description))
                    scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                Marshal.FinalReleaseComObject(shortcut);
            }
            finally
            {
                Marshal.FinalReleaseComObject(shell);
            }
        }

        public static string GetStartupShortcutPath()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Paperdana.lnk");
        }

        public static string GetDefaultDocumentsLibrariesDir()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Paperdana");
        }

        private static Dictionary<string, object> ReadServerConfigDict()
        {
            try
            {
                string cfgPath = Path.Combine(ResolveHostConfigDir(), "server_config.json");
                if (!File.Exists(cfgPath)) return null;
                string raw = File.ReadAllText(cfgPath, Encoding.UTF8);
                var ser = new JavaScriptSerializer();
                return ser.Deserialize<Dictionary<string, object>>(raw);
            }
            catch
            {
                return null;
            }
        }

        private static void WriteServerConfigDict(Dictionary<string, object> dict)
        {
            string hcDir = ResolveHostConfigDir();
            Directory.CreateDirectory(hcDir);
            string cfgPath = Path.Combine(hcDir, "server_config.json");
            var ser = new JavaScriptSerializer();
            string jsonOut = ser.Serialize(dict);
            string tmpPath = cfgPath + ".setup.tmp";
            File.WriteAllText(tmpPath, jsonOut, new UTF8Encoding(false));
            if (File.Exists(cfgPath))
            {
                try { File.Replace(tmpPath, cfgPath, null); }
                catch
                {
                    File.Copy(tmpPath, cfgPath, true);
                    try { File.Delete(tmpPath); } catch { }
                }
            }
            else
            {
                File.Move(tmpPath, cfgPath);
            }
        }

        public static string ReadDefaultLibrariesDir()
        {
            string fallback = GetDefaultDocumentsLibrariesDir();
            try
            {
                var dict = ReadServerConfigDict();
                if (dict != null && dict.ContainsKey("default_libraries_dir") && dict["default_libraries_dir"] != null)
                {
                    string val = Convert.ToString(dict["default_libraries_dir"]).Trim();
                    if (!string.IsNullOrEmpty(val) && Path.IsPathRooted(val))
                        return Path.GetFullPath(val);
                }
            }
            catch { }
            return fallback;
        }

        public static bool ReadTelemetryEnabled(out bool hasSavedValue)
        {
            hasSavedValue = false;
            try
            {
                var dict = ReadServerConfigDict();
                if (dict != null && dict.ContainsKey("telemetry_enabled") && dict["telemetry_enabled"] != null)
                {
                    hasSavedValue = true;
                    return Convert.ToBoolean(dict["telemetry_enabled"]);
                }
            }
            catch { }
            return true;
        }

        public static void SaveTelemetryEnabled(bool enabled, bool onlyIfUnset = false)
        {
            try
            {
                var dict = ReadServerConfigDict() ?? new Dictionary<string, object>();
                if (onlyIfUnset && dict.ContainsKey("telemetry_enabled"))
                    return;
                dict["telemetry_enabled"] = enabled;
                WriteServerConfigDict(dict);
            }
            catch { }
        }

        public static bool IsIndividualLibraryDir(string candidate)
        {
            if (string.IsNullOrWhiteSpace(candidate)) return false;
            try
            {
                string full = Path.GetFullPath(candidate.Trim());
                return File.Exists(Path.Combine(full, "data", "paperdana.db"));
            }
            catch
            {
                return false;
            }
        }

        public static bool IsUnsafeLibrariesDir(string candidate, string installRoot)
        {
            if (string.IsNullOrWhiteSpace(candidate)) return true;
            try
            {
                string norm = Path.GetFullPath(candidate).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string root = Path.GetPathRoot(norm).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                if (string.Equals(norm, root, StringComparison.OrdinalIgnoreCase)) return true;

                string normInstall = Path.GetFullPath(installRoot).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                if (string.Equals(norm, normInstall, StringComparison.OrdinalIgnoreCase) ||
                    norm.StartsWith(normInstall + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    normInstall.StartsWith(norm + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    return true;

                string[] protectedRoots = new[]
                {
                    Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                    Environment.GetFolderPath(Environment.SpecialFolder.System)
                };
                foreach (string pr in protectedRoots)
                {
                    if (string.IsNullOrWhiteSpace(pr)) continue;
                    string npr = Path.GetFullPath(pr).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                    if (string.Equals(norm, npr, StringComparison.OrdinalIgnoreCase) ||
                        norm.StartsWith(npr + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        return true;
                }
                return false;
            }
            catch
            {
                return true;
            }
        }

        public static void SaveDefaultLibrariesDir(string librariesDir)
        {
            if (string.IsNullOrWhiteSpace(librariesDir)) return;
            try
            {
                var dict = ReadServerConfigDict() ?? new Dictionary<string, object>();

                string normVal = Path.GetFullPath(librariesDir.Trim());
                string defaultDocs = Path.GetFullPath(GetDefaultDocumentsLibrariesDir());
                bool isDefault = string.Equals(
                    normVal.TrimEnd(Path.DirectorySeparatorChar),
                    defaultDocs.TrimEnd(Path.DirectorySeparatorChar),
                    StringComparison.OrdinalIgnoreCase
                );

                // 기본값과 다를 때 또는 기존 설정에 이미 키가 있을 때만 기록
                if (!isDefault || dict.ContainsKey("default_libraries_dir"))
                {
                    dict["default_libraries_dir"] = isDefault ? "" : normVal;
                    WriteServerConfigDict(dict);
                }
            }
            catch { }
        }

        public static void PerformInstall(
            string installRoot,
            bool createDesktopShortcut,
            bool createStartMenuShortcut,
            bool registerUninstall,
            Action<int, string> onProgress,
            string librariesDir = null,
            bool? telemetryEnabled = null,
            bool telemetryOnlyIfUnset = false,
            bool? createStartupShortcut = null)
        {
            installRoot = Path.GetFullPath(installRoot);
            bool isExistingInstall = Directory.Exists(Path.Combine(installRoot, "app"));
            if (isExistingInstall)
            {
                onProgress(3, "실행 중인 Paperdana 종료 중...");
            }
            else
            {
                onProgress(3, "설치 준비 중...");
            }
            StopExistingProcesses(installRoot);

            string appDir = Path.Combine(installRoot, "app");
            string runtimeDir = Path.Combine(installRoot, "runtime");
            string hcDir = ResolveHostConfigDir();

            if (isExistingInstall)
            {
                onProgress(7, "기존 프로그램 파일 정리 중 (서재와 설정은 유지됩니다)...");
            }
            DeleteDirIfExistsOrThrow(appDir);
            DeleteDirIfExistsOrThrow(runtimeDir);
            Directory.CreateDirectory(installRoot);
            Directory.CreateDirectory(hcDir);
            if (!string.IsNullOrWhiteSpace(librariesDir) && !IsUnsafeLibrariesDir(librariesDir, installRoot))
            {
                SaveDefaultLibrariesDir(librariesDir);
            }
            if (telemetryEnabled.HasValue)
            {
                SaveTelemetryEnabled(telemetryEnabled.Value, telemetryOnlyIfUnset);
            }

            FileStream outerFs = null;
            string appVersion;
            try
            {
                var sub = OpenPayloadZipStream(out outerFs, out appVersion);
                using (var archive = new ZipArchive(sub, ZipArchiveMode.Read))
                {
                    int total = Math.Max(1, archive.Entries.Count);
                    int idx = 0;
                    string normRoot = installRoot.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;

                    foreach (var entry in archive.Entries)
                    {
                        idx++;
                        if (string.IsNullOrEmpty(entry.Name) && entry.FullName.EndsWith("/"))
                            continue;

                        string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        string fullDest = Path.GetFullPath(Path.Combine(installRoot, rel));
                        if (!fullDest.StartsWith(normRoot, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("안전하지 않은 압축 경로가 차단되었습니다: " + entry.FullName);

                        string parent = Path.GetDirectoryName(fullDest);
                        if (!string.IsNullOrEmpty(parent))
                            Directory.CreateDirectory(parent);

                        using (var src = entry.Open())
                        using (var dst = new FileStream(fullDest, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            src.CopyTo(dst);
                        }

                        if (idx % 35 == 0 || idx == total)
                        {
                            int pct = 8 + (int)((idx * 58.0) / total);
                            onProgress(pct, "프로그램 파일 복사 중...");
                        }
                    }
                }
            }
            finally
            {
                if (outerFs != null) outerFs.Dispose();
            }

            onProgress(68, "실행 환경 구성 중...");
            string uvExe = Path.Combine(runtimeDir, "uv.exe");
            string pyExe = Path.Combine(runtimeDir, "python", "python.exe");
            string venvDir = Path.Combine(appDir, ".venv");
            string venvPy = Path.Combine(venvDir, "Scripts", "python.exe");
            string wheelsDir = Path.Combine(runtimeDir, "wheels");
            string reqFile = Path.Combine(appDir, "requirements.txt");

            string toolErr;
            int rc1 = RunHiddenTool(
                uvExe,
                string.Format("venv \"{0}\" --python \"{1}\" --no-project", venvDir, pyExe),
                appDir,
                out toolErr
            );
            if (rc1 != 0 || !File.Exists(venvPy))
                throw new InvalidOperationException("실행 환경 구성 실패:\n" + toolErr);

            onProgress(78, "필수 구성 요소 설치 중...");
            int rc2 = RunHiddenTool(
                uvExe,
                string.Format("pip install --python \"{0}\" --offline --no-index --find-links \"{1}\" pip -r \"{2}\"", venvPy, wheelsDir, reqFile),
                appDir,
                out toolErr
            );
            if (rc2 != 0)
                throw new InvalidOperationException("구성 요소 설치 실패:\n" + toolErr);

            string reqHash = ComputeSha256Hex(reqFile);
            File.WriteAllText(Path.Combine(venvDir, ".requirements.sha256"), reqHash, new UTF8Encoding(false));

            // Clean temporary wheel cache and uv installer to save disk space
            DeleteDirIfExists(wheelsDir);
            try { if (File.Exists(uvExe)) File.Delete(uvExe); } catch { }

            onProgress(93, "바로가기 및 앱 등록 중...");
            string launcherExe = Path.Combine(appDir, "Paperdana.exe");
            string iconIco = Path.Combine(appDir, "static", "favicon.ico");
            string uninstallerExe = Path.Combine(installRoot, "Uninstall-Paperdana.exe");

            if (createStartMenuShortcut)
            {
                string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Paperdana.lnk");
                CreateShortcut(startMenuLnk, launcherExe, appDir, iconIco, PaperBrand.ShortcutDescription);
            }
            if (createDesktopShortcut)
            {
                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Paperdana.lnk");
                CreateShortcut(desktopLnk, launcherExe, appDir, iconIco, PaperBrand.ShortcutDescription);
            }
            if (createStartupShortcut.HasValue)
            {
                string startupLnk = GetStartupShortcutPath();
                if (createStartupShortcut.Value)
                {
                    CreateShortcut(startupLnk, launcherExe, appDir, iconIco, PaperBrand.ShortcutDescription, "--no-browser");
                }
                else if (File.Exists(startupLnk))
                {
                    try { File.Delete(startupLnk); } catch { }
                }
            }

            if (registerUninstall)
            {
                int estimatedKb = ComputeDirectorySizeKB(appDir, runtimeDir);
                using (var key = Registry.CurrentUser.CreateSubKey(UninstallRegKey))
                {
                    if (key != null)
                    {
                        key.SetValue("DisplayName", "Paperdana");
                        key.SetValue("DisplayVersion", appVersion);
                        key.SetValue("Publisher", "PaperCompany");
                        key.SetValue("DisplayIcon", launcherExe);
                        key.SetValue("InstallLocation", installRoot);
                        key.SetValue("UninstallString", "\"" + uninstallerExe + "\"");
                        key.SetValue("QuietUninstallString", "\"" + uninstallerExe + "\" /silent");
                        key.SetValue("EstimatedSize", estimatedKb, RegistryValueKind.DWord);
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                }
            }

            RefreshShellIconCache();
            onProgress(100, "설치가 완료되었습니다.");
        }
    }

    internal static class PaperPalette
    {
        public static bool IsDark { get; private set; }

        // Paperdana Dana & Pepper - Latte Light / Dark tokens (tokens.css SSOT)
        public static Color BgPrimary = Color.FromArgb(253, 251, 248);      // #fdfbf8
        public static Color BgSecondary = Color.FromArgb(247, 242, 235);    // #f7f2eb (unified canvas)
        public static Color BgTrack = Color.FromArgb(232, 223, 211);        // #e8dfd3
        public static Color BorderSubtle = Color.FromArgb(223, 213, 200);   // #dfd5c8
        public static Color BorderBtn = Color.FromArgb(204, 192, 176);      // #ccc0b0

        public static Color TextBright = Color.FromArgb(40, 31, 26);        // #281f1a
        public static Color TextMain = Color.FromArgb(71, 58, 49);          // #473a31
        public static Color TextDim = Color.FromArgb(115, 96, 82);          // #736052

        public static Color AccentBlue = Color.FromArgb(150, 107, 78);      // #966b4e (Latte Light Primary)
        public static Color AccentBlueHover = Color.FromArgb(127, 87, 62);  // #7f573e
        public static Color AccentBlueDown = Color.FromArgb(107, 71, 48);   // #6b4730
        public static Color AccentBlueDisabled = Color.FromArgb(203, 182, 166);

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
                AccentBlueHover = Color.FromArgb(178, 132, 100);// #b28464
                AccentBlueDown = Color.FromArgb(133, 92, 66);   // #855c42
                AccentBlueDisabled = Color.FromArgb(102, 76, 59);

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
                AccentBlueHover = Color.FromArgb(127, 87, 62);  // #7f573e
                AccentBlueDown = Color.FromArgb(107, 71, 48);   // #6b4730
                AccentBlueDisabled = Color.FromArgb(203, 182, 166);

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
            SetupForm.PaintParentSurface(this, e.Graphics);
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

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            // Handled cleanly in OnPaint to eliminate flicker
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            SetupForm.PaintParentSurface(this, g);
            if (_wordmark == null) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;

            // Aspect-ratio preserving fit anchored left-bottom inside box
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
                if (_value != v)
                {
                    _value = v;
                    Invalidate();
                }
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
            SetupForm.PaintParentSurface(this, g);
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
        private readonly bool _primary;
        private bool _hover;
        private bool _pressed;
        private bool _isDefault;
        private DialogResult _dialogResult = DialogResult.None;

        public PaperButton(bool primary)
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
            if (_isDefault != value)
            {
                _isDefault = value;
                Invalidate();
            }
        }

        public void PerformClick()
        {
            if (CanSelect && Enabled)
                OnClick(EventArgs.Empty);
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
            if (Enabled && e.Button == MouseButtons.Left)
            {
                Focus();
                _pressed = true;
                Invalidate();
            }
            base.OnMouseDown(e);
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_pressed)
            {
                _pressed = false;
                Invalidate();
            }
            base.OnMouseUp(e);
        }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (Enabled && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return))
            {
                _pressed = true;
                Invalidate();
                e.Handled = true;
            }
            base.OnKeyDown(e);
        }
        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (Enabled && _pressed && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return))
            {
                _pressed = false;
                Invalidate();
                PerformClick();
                e.Handled = true;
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

            SetupForm.PaintParentSurface(this, g);

            Color fillColor;
            Color textColor;
            Color borderColor = Color.Transparent;

            if (_primary)
            {
                if (!Enabled) fillColor = PaperPalette.AccentBlueDisabled;
                else if (_pressed) fillColor = PaperPalette.AccentBlueDown;
                else if (_hover) fillColor = PaperPalette.AccentBlueHover;
                else fillColor = PaperPalette.AccentBlue;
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
                    using (var fpen = new Pen(_primary ? Color.FromArgb(180, 255, 255, 255) : PaperPalette.AccentBlue, 1f))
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
                _pressed = true;
                Invalidate();
                e.Handled = true;
            }
            base.OnKeyDown(e);
        }
        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (Enabled && _pressed && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Return))
            {
                _pressed = false;
                Invalidate();
                OnClick(EventArgs.Empty);
                e.Handled = true;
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

            SetupForm.PaintParentSurface(this, g);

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

            // Lucide-proportioned 18x18 stroke icon centered inside button
            float iconSize = 18f * scale;
            float ox = (Width - iconSize) / 2f;
            float oy = (Height - iconSize) / 2f;
            float u = iconSize / 24f; // 24x24 Lucide viewBox unit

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

            SetupForm.PaintParentSurface(this, g);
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

    internal sealed class PaperInfoBadge : Control
    {
        private bool _hover;

        public PaperInfoBadge()
        {
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.UserPaint |
                ControlStyles.SupportsTransparentBackColor,
                true
            );
            Size = new Size(16, 16);
            Cursor = Cursors.Help;
            TabStop = false;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            SetupForm.PaintParentSurface(this, g);

            float scale = g.DpiX / 96f;
            float pad = 1.5f * scale;
            float side = Math.Min(Width, Height) - (pad * 2f);
            if (side <= 4f) return;

            float ox = (Width - side) / 2f;
            float oy = (Height - side) / 2f;
            float u = side / 24f;
            Color stroke = _hover ? PaperPalette.AccentBlue : PaperPalette.TextDim;

            using (var pen = new Pen(stroke, Math.Max(1.3f, 1.5f * scale)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                g.DrawEllipse(pen, ox + 2f * u, oy + 2f * u, 20f * u, 20f * u);
                g.DrawLine(pen, ox + 12f * u, oy + 16f * u, ox + 12f * u, oy + 12f * u);
            }
            using (var dotBrush = new SolidBrush(stroke))
            {
                float dotR = Math.Max(1.0f, 1.15f * scale);
                float cx = ox + 12f * u;
                float cy = oy + 8f * u;
                g.FillEllipse(dotBrush, cx - dotR, cy - dotR, dotR * 2f, dotR * 2f);
            }
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            _hover = true;
            Invalidate();
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            _hover = false;
            Invalidate();
        }
    }

    internal sealed class SetupForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        private readonly string _installRoot;
        private readonly string _version;
        private readonly bool _isExistingInstall;
        private string _librariesDir;
        private readonly Label _valVaultLbl;
        private readonly PaperButton _btnChangeVault;
        private readonly PaperButton _btnResetVault;
        private readonly CheckBox _chkDesktop;
        private readonly CheckBox _chkLaunch;
        private readonly CheckBox _chkStartup;
        private readonly CheckBox _chkTelemetry;
        private readonly PaperInfoBadge _telemetryInfoBadge;
        private readonly Panel _progressPanel;
        private readonly SlimProgressBar _progressBar;
        private readonly Label _statusLabel;
        private readonly Label _percentLabel;
        private readonly PaperButton _btnInstall;
        private readonly PaperIconButton _btnHomeLink;
        private readonly PaperIconButton _btnGithubLink;
        private readonly WindowCaptionButton _btnWinClose;
        private readonly Image _wordmarkImage;
        private readonly Image _githubIconImage;
        private readonly Image _bgTextureImage;
        private bool _installing;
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
            var form = ctrl.FindForm() as SetupForm;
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
                cp.ClassStyle |= 0x00020000; // CS_DROPSHADOW (clean shadow on Win10 & Win11)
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
            if (keyData == Keys.Escape && !_installing)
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
                    if (stream != null)
                        return Image.FromStream(stream);
                }
            }
            catch { }
            return null;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // Windows 11: native rounded corners + subtle themed hairline border (with Win10 fallback)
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

        public SetupForm(string installRoot, string version)
        {
            _installRoot = installRoot;
            _version = version;
            _isExistingInstall = Directory.Exists(Path.Combine(installRoot, "app"));
            _librariesDir = InstallEngine.ReadDefaultLibrariesDir();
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
            const int titleBarH = 30;
            const int headerH = 108;
            const int footerH = 48;

            int optStartY = 314;
            int btnY = optStartY + 84;
            int formHeight = btnY + 44 + 24 + footerH;

            Text = "페이퍼다나 설치";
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

            var tooltip = new ToolTip { InitialDelay = 250, AutoPopDelay = 8000 };

            // 0. Minimal borderless caption bar (Minimize & Close ONLY — no disabled Maximize button)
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
            _btnWinClose.Click += (s, ev) => { if (!_installing) Close(); };
            tooltip.SetToolTip(_btnWinClose, "닫기");

            titleBar.Controls.Add(btnWinMin);
            titleBar.Controls.Add(_btnWinClose);

            // 1. Centered hero header band (Logo + Version + inset bottom divider)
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

            // 2. Box-free typographic path hierarchy (identical label->path rhythm for both entries)
            var keyInstallLbl = new Label
            {
                Text = "앱 설치 위치",
                Font = PaperTypography.Create(10.0F, FontStyle.Bold),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, 160),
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
                Location = new Point(marginX, 184),
                Size = new Size(contentW, 22)
            };
            tooltip.SetToolTip(valInstallLbl, _installRoot);

            var keyVaultLbl = new Label
            {
                Text = "서재 폴더 기본 위치",
                Font = PaperTypography.Create(10.0F, FontStyle.Bold),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                AutoSize = true,
                Location = new Point(marginX, 226)
            };
            var vaultInfoBadge = new PaperInfoBadge
            {
                Size = new Size(16, 16),
                Location = new Point(marginX + 132, 229)
            };
            tooltip.SetToolTip(
                vaultInfoBadge,
                "\u2022 새 서재 폴더를 만들 때 이 폴더 안에 저장됩니다.\n" +
                "\u2022 나중에 다른 위치나 외장하드의 서재도 자유롭게 추가할 수 있습니다."
            );
            _valVaultLbl = new Label
            {
                Text = _librariesDir,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextMain,
                BackColor = Color.Transparent,
                AutoEllipsis = true,
                TextAlign = ContentAlignment.MiddleLeft,
                Location = new Point(marginX, 250),
                Size = new Size(contentW - 126, 22)
            };
            tooltip.SetToolTip(_valVaultLbl, _librariesDir);

            string defaultDocsDir = Path.GetFullPath(InstallEngine.GetDefaultDocumentsLibrariesDir());
            Func<bool> isAtDefaultDir = () => string.Equals(
                Path.GetFullPath(_librariesDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                defaultDocsDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                StringComparison.OrdinalIgnoreCase
            );

            _btnChangeVault = new PaperButton(false)
            {
                Text = "변경",
                Size = new Size(52, 24),
                Location = new Point(marginX + contentW - 118, 249),
                Font = PaperTypography.Create(8.75F, FontStyle.Regular)
            };
            _btnResetVault = new PaperButton(false)
            {
                Text = "기본값",
                Size = new Size(60, 24),
                Location = new Point(marginX + contentW - 60, 249),
                Font = PaperTypography.Create(8.75F, FontStyle.Regular),
                Enabled = !isAtDefaultDir()
            };

            _btnResetVault.Click += (s, ev) =>
            {
                if (_installing) return;
                _librariesDir = defaultDocsDir;
                _valVaultLbl.Text = _librariesDir;
                tooltip.SetToolTip(_valVaultLbl, _librariesDir);
                _btnResetVault.Enabled = false;
            };

            _btnChangeVault.Click += (s, ev) =>
            {
                if (_installing) return;
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "새 서재 폴더가 기본적으로 저장될 상위 위치를 선택하세요.";
                    dlg.ShowNewFolderButton = true;
                    if (Directory.Exists(_librariesDir))
                        dlg.SelectedPath = _librariesDir;
                    else
                    {
                        string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                        if (Directory.Exists(docs)) dlg.SelectedPath = docs;
                    }
                    if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                    {
                        string chosen = Path.GetFullPath(dlg.SelectedPath.Trim());
                        if (InstallEngine.IsUnsafeLibrariesDir(chosen, _installRoot))
                        {
                            MessageBox.Show(
                                this,
                                "앱 설치 위치나 시스템 보호 폴더는 서재 기본 위치로 선택할 수 없습니다.\n별도의 사용자 폴더나 외장 드라이브를 선택해 주세요.",
                                "선택할 수 없는 폴더",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Warning
                            );
                            return;
                        }
                        if (InstallEngine.IsIndividualLibraryDir(chosen))
                        {
                            string parentDir = Path.GetDirectoryName(
                                chosen.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                            );
                            if (!string.IsNullOrWhiteSpace(parentDir) && !InstallEngine.IsUnsafeLibrariesDir(parentDir, _installRoot))
                            {
                                var dr = MessageBox.Show(
                                    this,
                                    "선택하신 폴더는 이미 개별 페이퍼다나 서재 폴더입니다.\n\n" +
                                    "'서재 폴더 기본 위치'는 여러 서재 폴더들이 담기는 상위 보관 폴더를 지정하는 곳입니다.\n" +
                                    "상위 폴더로 자동 지정할까요?\n\n" + parentDir,
                                    "개별 서재 폴더 감지",
                                    MessageBoxButtons.YesNo,
                                    MessageBoxIcon.Question
                                );
                                if (dr != DialogResult.Yes) return;
                                chosen = Path.GetFullPath(parentDir);
                            }
                            else
                            {
                                MessageBox.Show(
                                    this,
                                    "선택하신 폴더는 이미 개별 페이퍼다나 서재 폴더입니다.\n" +
                                    "개별 서재 폴더가 아닌, 서재 폴더들이 담길 상위 보관 폴더를 선택해 주세요.",
                                    "개별 서재 폴더 선택 불가",
                                    MessageBoxButtons.OK,
                                    MessageBoxIcon.Warning
                                );
                                return;
                            }
                        }
                        _librariesDir = chosen;
                        _valVaultLbl.Text = _librariesDir;
                        tooltip.SetToolTip(_valVaultLbl, _librariesDir);
                        _btnResetVault.Enabled = !isAtDefaultDir();
                    }
                }
            };

            // 3. Options 2x2 grid (hidden once install starts, replaced cleanly by progress area)
            const int col2Offset = 214;
            _chkDesktop = new CheckBox
            {
                Text = "바탕화면 바로가기 만들기",
                Checked = true,
                AutoSize = true,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, optStartY)
            };

            _chkLaunch = new CheckBox
            {
                Text = "설치 완료 후 바로 실행",
                Checked = true,
                AutoSize = true,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX + col2Offset, optStartY)
            };

            bool savedStartup = _isExistingInstall
                ? File.Exists(InstallEngine.GetStartupShortcutPath())
                : true;
            _chkStartup = new CheckBox
            {
                Text = "윈도우 부팅 시 자동 실행",
                Checked = savedStartup,
                AutoSize = true,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX, optStartY + 28)
            };

            bool hasSavedTelemetry;
            bool savedTelemetry = InstallEngine.ReadTelemetryEnabled(out hasSavedTelemetry);
            _chkTelemetry = new CheckBox
            {
                Text = "익명 사용 통계 보내기",
                Checked = hasSavedTelemetry ? savedTelemetry : true,
                AutoSize = true,
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                Location = new Point(marginX + col2Offset, optStartY + 28)
            };
            _telemetryInfoBadge = new PaperInfoBadge
            {
                Size = new Size(16, 16),
                Location = new Point(marginX + col2Offset + 155, optStartY + 29)
            };
            tooltip.SetToolTip(
                _telemetryInfoBadge,
                "하루 최대 1회 통계 전송\n" +
                "- 수집: 익명 ID(UUID), 앱 버전, OS 및 Docker 여부\n" +
                "- 비수집: IP 등 개인정보, 서재·논문·메모·첨부파일 등 서재 정보 일체"
            );

            // 4. Progress area (shown only during installation)
            _progressPanel = new PaperSurfacePanel
            {
                Location = new Point(marginX, optStartY),
                Size = new Size(contentW, 80),
                Visible = false
            };

            _statusLabel = new Label
            {
                Text = "설치 준비 중...",
                Font = PaperTypography.Create(9.5F, FontStyle.Regular),
                ForeColor = PaperPalette.TextBright,
                BackColor = Color.Transparent,
                AutoEllipsis = true,
                Location = new Point(0, 4),
                Size = new Size(contentW - 56, 22)
            };

            _percentLabel = new Label
            {
                Text = "0%",
                Font = PaperTypography.Create(9.5F, FontStyle.Bold),
                ForeColor = PaperPalette.AccentBlue,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleRight,
                Location = new Point(contentW - 54, 4),
                Size = new Size(54, 22)
            };

            _progressBar = new SlimProgressBar
            {
                Location = new Point(0, 32),
                Size = new Size(contentW, 8),
                Value = 0
            };

            _progressPanel.Controls.Add(_statusLabel);
            _progressPanel.Controls.Add(_percentLabel);
            _progressPanel.Controls.Add(_progressBar);

            // 5. Action row inside body (above bottom inset divider): [Home] [GitHub] + Primary [설치하기]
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

            _btnInstall = new PaperButton(true)
            {
                Text = _isExistingInstall ? "업데이트" : "설치하기",
                Size = new Size(contentW - 108, 44),
                Location = new Point(marginX + 108, btnY),
                Font = PaperTypography.Create(11.5F, FontStyle.Bold)
            };
            _btnInstall.Click += OnInstallClick;

            // 6. Quiet colophon footer band (inset top divider + tagline left + copyright right, same font)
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

            // Dock order matters in WinForms: later Top dock stacks above earlier Top dock,
            // so add headerPanel before titleBar so titleBar sits at the very top!
            Controls.Add(headerPanel);
            Controls.Add(titleBar);
            Controls.Add(keyInstallLbl);
            Controls.Add(valInstallLbl);
            Controls.Add(keyVaultLbl);
            Controls.Add(vaultInfoBadge);
            Controls.Add(_valVaultLbl);
            Controls.Add(_btnChangeVault);
            Controls.Add(_btnResetVault);
            Controls.Add(_chkDesktop);
            Controls.Add(_chkLaunch);
            Controls.Add(_chkStartup);
            Controls.Add(_chkTelemetry);
            Controls.Add(_telemetryInfoBadge);
            Controls.Add(_progressPanel);
            Controls.Add(_btnHomeLink);
            Controls.Add(_btnGithubLink);
            Controls.Add(_btnInstall);
            Controls.Add(footerPanel);

            AcceptButton = _btnInstall;

            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ResumeLayout(false);
            PerformLayout();

            // Align custom caption buttons, hero header, body CTA row, and colophon footer cleanly across DPI scales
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

                int bodyW = ClientSize.Width;
                int infoGap = (int)Math.Round(5f * dpiScale);
                int badgeY = keyVaultLbl.Top + Math.Max(0, (keyVaultLbl.Height - vaultInfoBadge.Height) / 2);
                vaultInfoBadge.Location = new Point(keyVaultLbl.Right + infoGap, badgeY);

                int col2X = inset + (int)Math.Round(214f * dpiScale);
                _chkDesktop.Location = new Point(inset, _chkDesktop.Location.Y);
                _chkStartup.Location = new Point(inset, _chkStartup.Location.Y);
                _chkLaunch.Location = new Point(col2X, _chkDesktop.Location.Y);
                _chkTelemetry.Location = new Point(col2X, _chkStartup.Location.Y);
                int telBadgeY = _chkTelemetry.Top + Math.Max(0, (_chkTelemetry.Height - _telemetryInfoBadge.Height) / 2);
                _telemetryInfoBadge.Location = new Point(_chkTelemetry.Right + infoGap, telBadgeY);

                int gapSmall = (int)Math.Round(8f * dpiScale);
                int gapGroup = (int)Math.Round(12f * dpiScale);
                int actY = _btnInstall.Location.Y;
                _btnHomeLink.Location = new Point(inset, actY);
                _btnGithubLink.Location = new Point(_btnHomeLink.Right + gapSmall, actY);
                int installX = _btnGithubLink.Right + gapGroup;
                _btnInstall.Location = new Point(installX, actY);
                _btnInstall.Width = Math.Max(140, (bodyW - inset) - installX);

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

            FormClosing += (s, e) => { if (_installing) e.Cancel = true; };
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

        private void OnInstallClick(object sender, EventArgs e)
        {
            _installing = true;
            _btnInstall.Enabled = false;
            _btnChangeVault.Enabled = false;
            _btnResetVault.Enabled = false;
            _btnWinClose.Enabled = false;
            _chkDesktop.Visible = false;
            _chkLaunch.Visible = false;
            _chkStartup.Visible = false;
            _chkTelemetry.Visible = false;
            _telemetryInfoBadge.Visible = false;
            _progressPanel.Visible = true;
            _btnInstall.Text = _isExistingInstall ? "업데이트 중..." : "설치 중...";

            bool makeDesktop = _chkDesktop.Checked;
            bool launchAfter = _chkLaunch.Checked;
            bool autoStartup = _chkStartup.Checked;
            bool sendTelemetry = _chkTelemetry.Checked;
            string chosenLibrariesDir = _librariesDir;

            var worker = new Thread(() =>
            {
                try
                {
                    InstallEngine.PerformInstall(
                        _installRoot,
                        makeDesktop,
                        true,
                        true,
                        UpdateProgressSafe,
                        chosenLibrariesDir,
                        sendTelemetry,
                        false,
                        autoStartup
                    );

                    Invoke(new Action(() =>
                    {
                        _installing = false;
                        if (launchAfter)
                        {
                            string launcher = Path.Combine(_installRoot, "app", "Paperdana.exe");
                            if (File.Exists(launcher))
                            {
                                try
                                {
                                    Process.Start(new ProcessStartInfo
                                    {
                                        FileName = launcher,
                                        WorkingDirectory = Path.Combine(_installRoot, "app"),
                                        UseShellExecute = false
                                    });
                                }
                                catch { }
                            }
                        }
                        else
                        {
                            MessageBox.Show(
                                this,
                                "Paperdana 설치가 완료되었습니다.\n바탕화면이나 시작 메뉴의 Paperdana 아이콘을 실행하면 웹 브라우저에서 서재 화면이 열립니다.",
                                "설치 완료",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Information
                            );
                        }
                        Close();
                    }));
                }
                catch (Exception ex)
                {
                    Invoke(new Action(() =>
                    {
                        _installing = false;
                        _btnInstall.Enabled = true;
                        _btnChangeVault.Enabled = true;
                        string defaultDocs = Path.GetFullPath(InstallEngine.GetDefaultDocumentsLibrariesDir());
                        _btnResetVault.Enabled = !string.Equals(
                            Path.GetFullPath(_librariesDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                            defaultDocs.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                            StringComparison.OrdinalIgnoreCase
                        );
                        _btnWinClose.Enabled = true;
                        _btnInstall.Text = _isExistingInstall ? "업데이트" : "설치하기";
                        _progressPanel.Visible = false;
                        _chkDesktop.Visible = true;
                        _chkLaunch.Visible = true;
                        _chkStartup.Visible = true;
                        _chkTelemetry.Visible = true;
                        _telemetryInfoBadge.Visible = true;
                        MessageBox.Show(
                            this,
                            "설치 중 오류가 발생했습니다:\n\n" + ex.Message,
                            "Paperdana 설치 오류",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                    }));
                }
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
            bool silent = false;
            bool noShortcuts = false;
            bool noLaunch = false;
            bool noRegistry = false;
            string customDir = null;
            string themeOverride = null;

            foreach (string a in args)
            {
                if (string.Equals(a, "/silent", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase))
                    silent = true;
                else if (string.Equals(a, "/no-shortcuts", StringComparison.OrdinalIgnoreCase))
                    noShortcuts = true;
                else if (string.Equals(a, "/no-launch", StringComparison.OrdinalIgnoreCase))
                    noLaunch = true;
                else if (string.Equals(a, "/no-registry", StringComparison.OrdinalIgnoreCase))
                    noRegistry = true;
                else if (a.StartsWith("/dir=", StringComparison.OrdinalIgnoreCase))
                    customDir = a.Substring(5).Trim('"');
                else if (a.StartsWith("/theme=", StringComparison.OrdinalIgnoreCase))
                    themeOverride = a.Substring(7).Trim('"');
            }

            string defaultRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Paperdana"
            );
            string installRoot = !string.IsNullOrWhiteSpace(customDir)
                ? Path.GetFullPath(customDir)
                : defaultRoot;

            if (silent)
            {
                try
                {
                    // AUD-P1-02: 기본 설치 경로 또는 기존 등록된 InstallLocation으로 /dir= 사일런트 업데이트 시
                    // Windows '설치된 앱'의 DisplayVersion이 영구 고정되지 않도록 레지스트리 등록을 갱신한다.
                    string normInstallRoot = installRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                    string normDefaultRoot = defaultRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                    bool isDefaultRoot = string.Equals(normInstallRoot, normDefaultRoot, StringComparison.OrdinalIgnoreCase);
                    bool matchesRegisteredLocation = false;
                    if (!isDefaultRoot)
                    {
                        try
                        {
                            using (var rk = Registry.CurrentUser.OpenSubKey(InstallEngine.UninstallRegKey))
                            {
                                string regLoc = rk != null ? (rk.GetValue("InstallLocation") as string) : null;
                                if (!string.IsNullOrWhiteSpace(regLoc))
                                {
                                    string normRegLoc = Path.GetFullPath(regLoc).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                                    matchesRegisteredLocation = string.Equals(normRegLoc, normInstallRoot, StringComparison.OrdinalIgnoreCase);
                                }
                            }
                        }
                        catch { }
                    }
                    bool registerUninstall = !noRegistry && (string.IsNullOrWhiteSpace(customDir) || isDefaultRoot || matchesRegisteredLocation);

                    InstallEngine.PerformInstall(
                        installRoot,
                        !noShortcuts,
                        !noShortcuts,
                        registerUninstall,
                        (pct, msg) => { },
                        null,
                        true,
                        true
                    );
                    if (!noLaunch && string.IsNullOrWhiteSpace(customDir))
                    {
                        string launcher = Path.Combine(installRoot, "app", "Paperdana.exe");
                        if (File.Exists(launcher))
                        {
                            Process.Start(new ProcessStartInfo
                            {
                                FileName = launcher,
                                WorkingDirectory = Path.Combine(installRoot, "app"),
                                UseShellExecute = false
                            });
                        }
                    }
                    return 0;
                }
                catch (Exception ex)
                {
                    try
                    {
                        Directory.CreateDirectory(installRoot);
                        File.WriteAllText(Path.Combine(installRoot, "install_error.log"), ex.ToString(), Encoding.UTF8);
                    }
                    catch { }
                    return 1;
                }
            }

            EnableHighDpi();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            PaperPalette.ApplyTheme(themeOverride);
            PaperTypography.Initialize();

            FileStream probeFs = null;
            string appVer = "0.12.0";
            try
            {
                InstallEngine.OpenPayloadZipStream(out probeFs, out appVer);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    ex.Message,
                    "Paperdana 설치 파일 오류",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }
            finally
            {
                if (probeFs != null) probeFs.Dispose();
            }

            Application.Run(new SetupForm(installRoot, appVer));
            return 0;
        }
    }
}
