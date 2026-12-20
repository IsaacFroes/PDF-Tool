// PDF Tool setup and uninstaller.
//
// build.ps1 compiles this file twice:
//  * PDF-Tool-<version>-Setup.exe embeds the program files as a ZIP and installs
//    them for the current Windows user (no administrator rights needed).
//  * Uninstall.exe has nothing embedded. It is installed with the program and
//    removes it again (from Settings > Apps, or by running it).
//
// Command line:
//   Setup.exe      [/quiet] [/dir=<folder>] [/nodesktop] [/nomenu]
//   Uninstall.exe  [/quiet]
//
// PDF Tool updates itself with (see desktop/updates.js)
//   Setup.exe      /quiet /update /dir=<its folder> [/open]
// which waits for it to close and never closes it, leaves the desktop shortcut as it is
// (there or not), and with /open opens PDF Tool afterwards. Later versions must take these too.
//
// Versions before 1.7.2 could end up in a folder only administrators can change,
// such as C:\Program Files (by running setup as administrator). Updating such a
// copy installs for the current account instead, in the usual folder, and removes
// the old copy with administrator permission, asked once (Setup.exe /removeold=).

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("PDF Tool Setup")]
[assembly: AssemblyDescription("Installs PDF Tool")]

static class Setup
{
    public const string AppName = "PDF Tool";
    public const string ExeName = "PDF Tool.exe";
    public const string HelperName = @"resources\PDF Tool Helper.exe";
    const string UninstallerName = "Uninstall.exe";
    const string ManifestName = "install-manifest.txt";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PDFTool";
    const string PayloadResource = "PDFTool.payload.zip";
    const string LogoResource = "PDFTool.logo.png";

    public static string DefaultDir
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", AppName); }
    }

    static string StartMenuShortcut
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName + ".lnk"); }
    }

    static string DesktopShortcut
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"); }
    }

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        bool quiet = false, desktop = true, menu = WantsMenu(), offscreen = false, update = false, open = false;
        string dir = null, screenshot = null, removeOld = null;
        foreach (string arg in args)
        {
            string a = arg.ToLowerInvariant();
            if (a == "/quiet" || a == "/silent" || a == "/s" || a == "--quiet") quiet = true;
            else if (a == "/nodesktop") desktop = false;
            else if (a == "/nomenu") menu = false;
            else if (a == "/update") update = true;
            else if (a == "/open") open = true;
            else if (a.StartsWith("/dir=")) dir = arg.Substring(5).Trim('"');
            else if (a.StartsWith("/removeold=")) removeOld = arg.Substring(11).Trim('"'); // run as administrator by RemoveOldCopy
            else if (a.StartsWith("/screenshot=")) screenshot = arg.Substring(12).Trim('"'); // used by build checks
            else if (a == "/offscreen") offscreen = true; // used by build checks
            else if (a.StartsWith("/lang=")) Lang.Use(a.Substring(6)); // es, pt-BR or en instead of Windows' language
        }

        try
        {
            if (removeOld != null) return RemoveCopy(removeOld) ? 0 : 1;
            if (!HasResource(PayloadResource)) return Uninstall(quiet);

            // An installed copy this account can't change is replaced by one in the
            // usual folder (see the top of this file).
            string installed = InstalledDir();
            string oldCopy = dir == null && installed != null && !CanWrite(installed) ? Normalize(installed) : null;
            string target = dir ?? (oldCopy == null ? installed : null) ?? DefaultDir;
            if (quiet)
            {
                bool removed;
                try
                {
                    Install(target, update ? File.Exists(DesktopShortcut) : desktop, menu, null, oldCopy, update, out removed);
                }
                finally
                {
                    // Also when it couldn't be updated: the old version is still there.
                    if (open && !IsRunning(target)) Launch(target);
                }
                return 0;
            }
            using (var form = new SetupForm(target, menu, oldCopy))
            {
                if (screenshot != null)
                {
                    form.SaveScreenshot(screenshot);
                    return 0;
                }
                if (offscreen) form.MoveOffscreen();
                Application.Run(form);
                return form.Succeeded ? 0 : 1;
            }
        }
        catch (Exception ex)
        {
            if (!quiet) MessageBox.Show(ex.Message, Lang.T("{0} Setup", AppName), MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // ---- Install ----

    /// Install into dir. fileMenu: add PDF Tool to the right-click menu of files. oldCopy: a
    /// copy elsewhere to remove afterwards (see the top of this file), or null; oldRemoved
    /// says whether it's gone. update: PDF Tool is updating itself: wait for it to close.
    public static void Install(string dir, bool desktopShortcut, bool fileMenu, Action<int, string> progress, string oldCopy, bool update, out bool oldRemoved)
    {
        dir = Normalize(dir);
        oldRemoved = true;
        if (!CanWrite(dir))
            throw new UnauthorizedAccessException(Lang.T("PDF Tool can't be installed in {0}: only administrators can change that folder. Choose a folder of your own, such as {1}.", dir, DefaultDir));
        Directory.CreateDirectory(dir);
        RemoveWorkFolders(dir);

        // Everything is unpacked beside the previous version first, and then takes its
        // place, so that running out of space, say, leaves that one as it was.
        string fresh = Path.Combine(dir, WorkFolder + Guid.NewGuid().ToString("N"));
        long bytes;
        List<string> installed;
        try
        {
            installed = Unpack(fresh, progress, out bytes);
            Report(progress, 90, Lang.T("Closing PDF Tool if it's open\u2026"));
            if (update) WaitUntilClosed(dir);
            else StopRunning(dir);
            Replace(dir, fresh, installed);
        }
        finally
        {
            RemoveWorkFolders(dir);
        }

        Report(progress, 92, Lang.T("Creating shortcuts\u2026"));
        string exe = Path.Combine(dir, ExeName);
        CreateShortcut(StartMenuShortcut, exe, dir);
        if (desktopShortcut) CreateShortcut(DesktopShortcut, exe, dir);
        else DeleteShortcutIfOurs(DesktopShortcut, dir);
        FileMenu.Remove();
        if (fileMenu) FileMenu.Add(dir, Lang.T("Open in PDF Tool"));
        FileMenu.Refresh();

        Report(progress, 96, Lang.T("Adding PDF Tool to Settings > Apps\u2026"));
        Register(dir, bytes, fileMenu);
        if (oldCopy != null && !string.Equals(Normalize(oldCopy), dir, StringComparison.OrdinalIgnoreCase))
        {
            Report(progress, 98, Lang.T("Removing the old version…"));
            oldRemoved = RemoveOldCopy(Normalize(oldCopy));
        }
        Report(progress, 100, Lang.T("Done"));
    }

    // Folders within PDF Tool's, only while it's being installed.
    const string WorkFolder = ".pdftool-setup-";

    /// Delete the folders installing needs, also those of an installation that was cut short.
    static void RemoveWorkFolders(string dir)
    {
        for (int tries = 0; tries < 8; tries++)
        {
            string[] folders = Directory.GetDirectories(dir, WorkFolder + "*");
            if (folders.Length == 0) return;
            if (tries > 0) Thread.Sleep(250);
            foreach (string folder in folders)
            {
                try
                {
                    Directory.Delete(folder, true);
                }
                catch (IOException) { } // in use, such as an uninstaller that's open: next time
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    /// Put the program's files in a new folder. Returns their names, the manifest included.
    static List<string> Unpack(string folder, Action<int, string> progress, out long bytes)
    {
        var names = new List<string>();
        bytes = 0;
        Directory.CreateDirectory(folder);
        using (Stream payload = OpenResource(PayloadResource))
        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            long all = 1;
            foreach (ZipArchiveEntry entry in zip.Entries) all += entry.Length;
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string target = Path.GetFullPath(Path.Combine(folder, entry.FullName));
                if (!IsInside(target, folder)) throw new InvalidDataException(Lang.T("Unexpected file in setup data: {0}", entry.FullName));
                if (entry.Name.Length == 0)
                {
                    Directory.CreateDirectory(target);
                }
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    entry.ExtractToFile(target, true);
                    names.Add(target.Substring(folder.Length + 1));
                    bytes += entry.Length;
                }
                Report(progress, (int)(2 + bytes * 88 / all), Lang.T("Copying files\u2026"));
            }
        }
        names.Add(ManifestName);
        File.WriteAllLines(Path.Combine(folder, ManifestName), names.ToArray());
        return names;
    }

    /// Move the new files from their folder into dir, and the previous version's out of it,
    /// so nothing stale is left behind. If any can't be moved, all go back where they were.
    static void Replace(string dir, string fresh, List<string> files)
    {
        string previous = Path.Combine(dir, WorkFolder + Guid.NewGuid().ToString("N"));
        var moved = new List<string[]>(); // from, to
        Action<string, string> move = (from, to) =>
        {
            Directory.CreateDirectory(Path.GetDirectoryName(to));
            Move(from, to);
            moved.Add(new[] { from, to });
        };
        List<string> old = InstalledFiles(dir);
        try
        {
            foreach (string name in old)
                if (File.Exists(Path.Combine(dir, name))) move(Path.Combine(dir, name), Path.Combine(previous, name));
            foreach (string name in files)
            {
                string target = Path.Combine(dir, name);
                if (File.Exists(target)) move(target, Path.Combine(previous, name)); // there without being in the manifest
                move(Path.Combine(fresh, name), target);
            }
        }
        catch (Exception)
        {
            moved.Reverse();
            foreach (string[] m in moved)
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(m[0]));
                    Move(m[1], m[0]);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            throw;
        }
        finally
        {
            RemoveEmptyFolders(dir, old);
            RemoveEmptyFolders(dir, files);
        }
    }

    /// Antivirus programs hold new files for a moment, so it's tried for a few seconds.
    static void Move(string from, string to)
    {
        for (int tries = 0; ; tries++)
        {
            try
            {
                File.Move(from, to);
                return;
            }
            catch (IOException)
            {
                if (tries == 20) throw;
            }
            catch (UnauthorizedAccessException)
            {
                if (tries == 20) throw;
            }
            Thread.Sleep(250);
        }
    }

    /// Wait for PDF Tool to close. If it's open after a while, the person opened it again,
    /// and it isn't taken from them: it updates the next time.
    static void WaitUntilClosed(string dir)
    {
        for (int tries = 0; IsRunning(dir); tries++)
        {
            if (tries == 40) throw new InvalidOperationException("PDF Tool is open.");
            Thread.Sleep(250);
        }
    }

    /// Add PDF Tool to Settings > Apps.
    static void Register(string dir, long bytes, bool fileMenu)
    {
        string exe = Path.Combine(dir, ExeName);
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            string uninstaller = Path.Combine(dir, UninstallerName);
            key.SetValue("DisplayName", AppName);
            key.SetValue("DisplayVersion", BuildInfo.Version);
            key.SetValue("Publisher", AppName);
            key.SetValue("DisplayIcon", exe + ",0");
            key.SetValue("InstallLocation", dir);
            key.SetValue("UninstallString", "\"" + uninstaller + "\"");
            key.SetValue("QuietUninstallString", "\"" + uninstaller + "\" /quiet");
            key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
            key.SetValue("EstimatedSize", (int)(bytes / 1024), RegistryValueKind.DWord);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            key.SetValue("FileMenu", fileMenu ? 1 : 0, RegistryValueKind.DWord);
        }
    }

    /// Remove a copy of PDF Tool this account can't change, as an administrator: Windows
    /// asks for permission. False when it isn't gone (permission refused, or other files in it).
    static bool RemoveOldCopy(string dir)
    {
        if (!File.Exists(Path.Combine(dir, ManifestName))) return true; // nothing of ours there
        StopRunning(dir);
        if (CanWrite(dir)) return RemoveCopy(dir);
        var start = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "/removeold=\"" + dir + "\"");
        start.Verb = "runas";
        start.UseShellExecute = true;
        start.WindowStyle = ProcessWindowStyle.Hidden;
        try
        {
            using (Process helper = Process.Start(start))
            {
                helper.WaitForExit();
                return helper.ExitCode == 0;
            }
        }
        catch (Win32Exception) { return false; } // permission refused
    }

    /// Remove a copy of PDF Tool: only a folder with PDF Tool's install manifest and
    /// program in it, and only the files the manifest lists (then the folder, if empty).
    static bool RemoveCopy(string dir)
    {
        dir = Normalize(dir);
        if (!File.Exists(Path.Combine(dir, ManifestName)) || !File.Exists(Path.Combine(dir, ExeName))) return false;
        StopRunning(dir);
        RemoveInstalledFiles(dir);
        try
        {
            File.Delete(Path.Combine(dir, ManifestName)); // older manifests don't list themselves
            if (Directory.GetFileSystemEntries(dir).Length == 0) Directory.Delete(dir);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return !Directory.Exists(dir);
    }

    static bool IsAdministrator()
    {
        using (WindowsIdentity me = WindowsIdentity.GetCurrent())
            return new WindowsPrincipal(me).IsInRole(WindowsBuiltInRole.Administrator);
    }

    /// Whether this program may create files in dir (or, if it doesn't exist yet,
    /// in the nearest folder above it that does).
    static bool CanWrite(string dir)
    {
        string probe;
        try
        {
            probe = Normalize(dir);
        }
        catch (Exception) { return false; }
        while (probe != null && !Directory.Exists(probe)) probe = Path.GetDirectoryName(probe);
        if (probe == null) return false;
        try
        {
            string test = Path.Combine(probe, "pdftool-" + Guid.NewGuid().ToString("N") + ".tmp");
            using (new FileStream(test, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }
            return true;
        }
        catch (UnauthorizedAccessException) { return false; }
        catch (IOException) { return false; }
    }

    public static void Launch(string dir)
    {
        var start = new ProcessStartInfo(Path.Combine(Normalize(dir), ExeName));
        start.WorkingDirectory = Normalize(dir);
        start.UseShellExecute = true;
        Process.Start(start);
    }

    static void Report(Action<int, string> progress, int percent, string message)
    {
        if (progress != null) progress(percent, message);
    }

    // ---- Uninstall ----

    static int Uninstall(bool quiet)
    {
        string dir = Normalize(AppDomain.CurrentDomain.BaseDirectory);
        if (!File.Exists(Path.Combine(dir, ManifestName)))
        {
            if (!quiet) MessageBox.Show(Lang.T("PDF Tool isn't installed in this folder."), AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 1;
        }
        if (!CanWrite(dir) && !IsAdministrator())
        {
            // Installed where only administrators can make changes: run again as one.
            var elevated = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, quiet ? "/quiet" : "");
            elevated.Verb = "runas";
            elevated.UseShellExecute = true;
            try
            {
                using (Process again = Process.Start(elevated))
                {
                    again.WaitForExit();
                    return again.ExitCode;
                }
            }
            catch (Win32Exception)
            {
                if (!quiet) MessageBox.Show(Lang.T("Removing PDF Tool from {0} needs administrator permission.", dir), AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 1;
            }
        }
        if (!quiet)
        {
            string question = Lang.T("Remove PDF Tool and its settings from this computer?\n\nYour PDF files aren't affected.");
            if (IsRunning(dir)) question += " " + Lang.T("PDF Tool is open and will be closed; unsaved changes in it will be lost.");
            if (MessageBox.Show(question, Lang.T("Uninstall {0}", AppName), MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 1;
        }

        StopRunning(dir);
        DeleteShortcutIfOurs(StartMenuShortcut, dir);
        DeleteShortcutIfOurs(DesktopShortcut, dir);
        if (InstalledDir() != null && string.Equals(Normalize(InstalledDir()), dir, StringComparison.OrdinalIgnoreCase))
        {
            Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
            FileMenu.Remove();
            FileMenu.Refresh();
            RemoveSettings();
        }
        RemoveInstalledFiles(dir);
        if (!quiet) MessageBox.Show(Lang.T("PDF Tool has been removed."), AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);

        // This program can't delete itself while running, so a short-lived helper
        // removes it once it has exited, then the folder (rmdir only removes it if
        // empty). Started last: an open message would keep this program running.
        string self = Assembly.GetExecutingAssembly().Location;
        var cleanup = new ProcessStartInfo(
            Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            string.Format("/d /c ping 127.0.0.1 -n 3 >nul & del /f /q \"{0}\" & rmdir \"{1}\"", self, dir));
        cleanup.CreateNoWindow = true;
        cleanup.UseShellExecute = false;
        cleanup.WorkingDirectory = Path.GetTempPath();
        Process.Start(cleanup);
        return 0;
    }

    /// Delete what PDF Tool keeps for this account: its settings, the signature's picture
    /// and the engine's cache (Electron's userData folder, see desktop/main.js).
    static void RemoveSettings()
    {
        string settings = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), AppName);
        try
        {
            if (Directory.Exists(settings)) Directory.Delete(settings, true);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    /// Delete the files listed in the install manifest, then any folders left empty.
    static void RemoveInstalledFiles(string dir)
    {
        List<string> files = InstalledFiles(dir);
        foreach (string name in files)
        {
            try
            {
                File.Delete(Path.Combine(dir, name));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { } // e.g. the running uninstaller
        }
        RemoveEmptyFolders(dir, files);
        RemoveWorkFolders(dir);
    }

    /// The files the install manifest lists, by their names within dir.
    static List<string> InstalledFiles(string dir)
    {
        var files = new List<string>();
        string manifest = Path.Combine(dir, ManifestName);
        if (!File.Exists(manifest)) return files;
        foreach (string line in File.ReadAllLines(manifest))
        {
            if (line.Trim().Length == 0) continue;
            string path = Path.GetFullPath(Path.Combine(dir, line.Trim()));
            if (IsInside(path, dir)) files.Add(path.Substring(dir.Length + 1));
        }
        return files;
    }

    /// Delete the folders within dir that files were in, where they're empty now.
    static void RemoveEmptyFolders(string dir, List<string> files)
    {
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string name in files)
        {
            for (string parent = Path.GetDirectoryName(Path.Combine(dir, name)); parent.Length > dir.Length; parent = Path.GetDirectoryName(parent))
                folders.Add(parent);
        }
        var deepestFirst = new List<string>(folders);
        deepestFirst.Sort((a, b) => b.Length.CompareTo(a.Length));
        foreach (string folder in deepestFirst)
        {
            try
            {
                if (Directory.Exists(folder) && Directory.GetFileSystemEntries(folder).Length == 0) Directory.Delete(folder);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    // ---- Helpers ----

    public static string InstalledDir()
    {
        return RegistryValue("InstallLocation");
    }

    public static string InstalledVersion()
    {
        return RegistryValue("DisplayVersion");
    }

    /// Whether to add PDF Tool to the right-click menu: yes, unless the installed copy was
    /// set up without it.
    static bool WantsMenu()
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
            return key == null || !0.Equals(key.GetValue("FileMenu"));
    }

    static string RegistryValue(string name)
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
        {
            string value = key == null ? null : key.GetValue(name) as string;
            return string.IsNullOrEmpty(value) ? null : value;
        }
    }

    public static string Normalize(string dir)
    {
        return Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
    }

    static bool IsInside(string path, string dir)
    {
        return path.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsRunning(string dir)
    {
        return ForEachRunningCopy(Normalize(dir), null);
    }

    static void StopRunning(string dir)
    {
        ForEachRunningCopy(dir, p =>
        {
            p.Kill();
            p.WaitForExit(5000);
        });
    }

    static bool ForEachRunningCopy(string dir, Action<Process> action)
    {
        bool found = false;
        var programs = new List<Process>(Process.GetProcessesByName(Path.GetFileNameWithoutExtension(ExeName)));
        programs.AddRange(Process.GetProcessesByName(Path.GetFileNameWithoutExtension(HelperName)));
        foreach (Process p in programs)
        {
            try
            {
                if (!IsInside(p.MainModule.FileName, dir)) continue;
                found = true;
                if (action != null) action(p);
            }
            catch (Exception) { } // belongs to someone else, or already gone
            finally { p.Dispose(); }
        }
        return found;
    }

    static bool HasResource(string name)
    {
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) return s != null;
    }

    static Stream OpenResource(string name)
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (s == null) throw new InvalidDataException(Lang.T("Setup data is missing ({0}). The download may be damaged.", name));
        return s;
    }

    public static Image Logo(int size)
    {
        using (Stream s = OpenResource(LogoResource))
        using (var source = Image.FromStream(s))
        {
            var bitmap = new Bitmap(size, size);
            using (Graphics g = Graphics.FromImage(bitmap))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(source, 0, 0, size, size);
            }
            return bitmap;
        }
    }

    // ---- Shortcuts (Windows shell link COM objects) ----

    static void CreateShortcut(string linkPath, string target, string workingDir)
    {
        var link = (IShellLinkW)new ShellLink();
        try
        {
            link.SetPath(target);
            link.SetWorkingDirectory(workingDir);
            link.SetDescription(Lang.T("Merge, split, reorder and rotate PDF pages"));
            link.SetIconLocation(target, 0);
            AppIdentity.Mark(link);
            Directory.CreateDirectory(Path.GetDirectoryName(linkPath));
            ((IPersistFile)link).Save(linkPath, true);
        }
        finally
        {
            Marshal.ReleaseComObject(link);
        }
    }

    static void DeleteShortcutIfOurs(string linkPath, string dir)
    {
        if (!File.Exists(linkPath)) return;
        var link = (IShellLinkW)new ShellLink();
        string target;
        try
        {
            ((IPersistFile)link).Load(linkPath, 0);
            var buffer = new StringBuilder(1024);
            link.GetPath(buffer, buffer.Capacity, IntPtr.Zero, 0);
            target = buffer.ToString();
        }
        finally
        {
            Marshal.ReleaseComObject(link);
        }
        if (IsInside(target, dir)) File.Delete(linkPath);
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink { }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int maxPath, IntPtr findData, int flags);
        void GetIDList(out IntPtr idList);
        void SetIDList(IntPtr idList);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int maxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int maxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int maxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out short hotkey);
        void SetHotkey(short hotkey);
        void GetShowCmd(out int showCmd);
        void SetShowCmd(int showCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder iconPath, int maxIconPath, out int iconIndex);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string iconPath, int iconIndex);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string relativePath, int reserved);
        void Resolve(IntPtr hwnd, int flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
    }
}

/// The setup window: choose a folder, install, and optionally open PDF Tool.
sealed class SetupForm : Form
{
    readonly TextBox folder = new TextBox();
    readonly Button browse = new Button();
    readonly CheckBox desktop = new CheckBox();
    readonly CheckBox menu = new CheckBox();
    readonly CheckBox launch = new CheckBox();
    readonly ProgressBar progress = new ProgressBar();
    readonly Label status = new Label();
    readonly Button install = new Button();
    readonly Button cancel = new Button();
    readonly PictureBox logo = new PictureBox();
    bool busy;
    bool finished;
    string installedTo;
    readonly string oldCopy; // see Setup.Install

    public bool Succeeded { get; private set; }

    // PDF Tool's colours (app/css/styles.css)
    static readonly Color Ink = Color.FromArgb(0x1d, 0x1f, 0x24);
    static readonly Color InkDeep = Color.FromArgb(0x14, 0x16, 0x19); // the bar in the app's dark mode
    static readonly Color Paper = Color.FromArgb(0xf4, 0xf3, 0xef);
    static readonly Color InkText2 = Color.FromArgb(0xb9, 0xbc, 0xc3);
    static readonly Color InkLine = Color.FromArgb(0x50, 0x54, 0x5e);
    static readonly Color Amber = Color.FromArgb(0xe0, 0xa1, 0x00);
    static readonly Color AmberHover = Color.FromArgb(0xee, 0xb2, 0x1a);
    static readonly Color AmberEdge = Color.FromArgb(0xc4, 0x8d, 0x00);

    public SetupForm(string dir, bool wantsMenu, string oldCopy)
    {
        this.oldCopy = oldCopy;
        string previous = Setup.InstalledVersion();
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Segoe UI", 9F);
        Text = Lang.T("{0} Setup", Setup.AppName);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = SystemColors.Window;
        ClientSize = new Size(540, 398);

        // The app's ink bar across the top, and its amber main button (system colours in high contrast).
        bool brand = !SystemInformation.HighContrast;
        // When Windows paints classic windows dark, the bar takes the app's dark-mode ink
        // so it still reads as a band above the body.
        Color bar = SystemColors.Window.GetBrightness() < 0.5f ? InkDeep : Ink;
        var header = new Panel { Bounds = new Rectangle(0, 0, 540, 92), BackColor = brand ? bar : SystemColors.Window };
        logo.SetBounds(26, 20, 52, 52);
        logo.SizeMode = PictureBoxSizeMode.Zoom;
        logo.BackColor = header.BackColor;
        var title = new Label { Text = Setup.AppName, Font = new Font("Segoe UI Semibold", 15F), AutoSize = true, Location = new Point(92, 18), ForeColor = brand ? Paper : SystemColors.WindowText };
        var subtitle = new Label
        {
            Text = previous == null ? Lang.T("Version {0}", BuildInfo.Version)
                : previous == BuildInfo.Version ? Lang.T("Version {0} is already installed and will be reinstalled", previous)
                : Lang.T("Update from version {0} to {1}", previous, BuildInfo.Version),
            ForeColor = brand ? InkText2 : SystemColors.GrayText,
            AutoSize = true,
            Location = new Point(94, 50),
        };
        header.Controls.AddRange(new Control[] { logo, title, subtitle });
        // Keeps the header apart from a dark window body too (Windows' dark mode for classic apps).
        var rule = new Label { BackColor = brand ? InkLine : SystemColors.ControlLight, Bounds = new Rectangle(0, 92, 540, 1) };

        var intro = new Label
        {
            Text = Lang.T("Merge, split, reorder and rotate PDF pages. PDF Tool is installed for your Windows account only, needs no administrator rights, and never uploads your files."),
            Bounds = new Rectangle(26, 106, 490, 52), // room for three lines: translations run longer
        };
        var folderLabel = new Label { Text = Lang.T("Install to"), AutoSize = true, Location = new Point(26, 162) };
        folder.Text = dir;
        folder.Bounds = new Rectangle(28, 184, 390, 25);
        browse.Text = Lang.T("Browse\u2026");
        browse.Bounds = new Rectangle(426, 182, 90, 28);
        browse.Click += OnBrowse;
        desktop.Text = Lang.T("Create a desktop shortcut");
        desktop.Checked = true;
        desktop.AutoSize = true;
        desktop.Location = new Point(28, 222);
        menu.Text = Lang.T("Add \"Open in PDF Tool\" to the right-click menu of files");
        menu.Checked = wantsMenu;
        menu.AutoSize = true;
        menu.Location = new Point(28, 248);
        launch.Text = Lang.T("Open PDF Tool when setup finishes");
        launch.Checked = true;
        launch.AutoSize = true;
        launch.Location = new Point(28, 274);
        progress.Bounds = new Rectangle(28, 308, 488, 8);
        progress.Visible = false;
        status.Bounds = new Rectangle(26, 322, 490, 20);
        status.ForeColor = SystemColors.GrayText;

        var footer = new Panel { BackColor = SystemColors.Control, Bounds = new Rectangle(0, 350, 540, 48) };
        install.Text = Lang.T(previous == null ? "Install" : previous == BuildInfo.Version ? "Reinstall" : "Update");
        install.Bounds = new Rectangle(330, 10, 94, 28);
        install.Click += OnInstall;
        if (brand)
        {
            install.FlatStyle = FlatStyle.Flat;
            install.BackColor = Amber;
            install.ForeColor = Ink;
            install.FlatAppearance.BorderColor = AmberEdge;
            install.FlatAppearance.MouseOverBackColor = AmberHover;
            install.FlatAppearance.MouseDownBackColor = AmberEdge;
            install.Font = new Font("Segoe UI Semibold", 9F);
        }
        cancel.Text = Lang.T("Cancel");
        cancel.Bounds = new Rectangle(432, 10, 94, 28);
        cancel.Click += (s, e) => Close();
        footer.Controls.AddRange(new Control[] { install, cancel });

        Controls.AddRange(new Control[] { header, rule, intro, folderLabel, folder, browse, desktop, menu, launch, progress, status, footer });
        AcceptButton = install;
        CancelButton = cancel;
        ResumeLayout(false);
        PerformLayout();

        // At high DPI or with bigger text in Windows, the intro may need more lines
        // than its fixed height: measure it once scaled, and move the rest down.
        Load += (s, e) =>
        {
            intro.Width = Math.Min(intro.Width, ClientSize.Width - 2 * intro.Left);
            Size need = TextRenderer.MeasureText(intro.Text, intro.Font, new Size(intro.Width, 0), TextFormatFlags.WordBreak);
            int extra = intro.Top + need.Height + intro.Font.Height / 2 - folderLabel.Top;
            intro.Height = Math.Max(intro.Height, need.Height);
            if (extra <= 0) return;
            foreach (Control c in new Control[] { folderLabel, folder, browse, desktop, menu, launch, progress, status, footer }) c.Top += extra;
            ClientSize = new Size(ClientSize.Width, ClientSize.Height + extra);
        };
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // Draw the logo at the real pixel size after DPI scaling, so it stays sharp.
        logo.Image = Setup.Logo(logo.Width);
        // Start on the main button, not inside the folder box with its text highlighted.
        ActiveControl = install;
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (busy) e.Cancel = true;
        base.OnFormClosing(e);
    }

    void OnBrowse(object sender, EventArgs e)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = Lang.T("Choose where to install PDF Tool. A \"PDF Tool\" folder is created inside the folder you pick.");
            dialog.ShowNewFolderButton = true;
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            string chosen = dialog.SelectedPath;
            folder.Text = string.Equals(Path.GetFileName(chosen.TrimEnd('\\')), Setup.AppName, StringComparison.OrdinalIgnoreCase)
                ? chosen
                : Path.Combine(chosen, Setup.AppName);
        }
    }

    void OnInstall(object sender, EventArgs e)
    {
        if (finished)
        {
            if (launch.Checked) Setup.Launch(installedTo);
            Close();
            return;
        }

        string dir;
        try
        {
            dir = Setup.Normalize(folder.Text.Trim());
        }
        catch (Exception)
        {
            MessageBox.Show(this, Lang.T("That folder name isn't valid."), Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        if (Setup.IsRunning(dir) &&
            MessageBox.Show(this, Lang.T("PDF Tool is open. Setup needs to close it, and unsaved changes in its window will be lost.\n\nClose PDF Tool and continue?"),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
            return;

        SetBusy(true);
        bool makeDesktop = desktop.Checked, addMenu = menu.Checked;
        var worker = new Thread(() =>
        {
            Exception error = null;
            bool oldRemoved = true;
            try
            {
                Setup.Install(dir, makeDesktop, addMenu, (percent, message) => BeginInvoke((Action)(() =>
                {
                    progress.Value = percent;
                    status.Text = message;
                })), oldCopy, false, out oldRemoved);
            }
            catch (Exception ex)
            {
                error = ex;
            }
            BeginInvoke((Action)(() => Finish(dir, error, oldRemoved)));
        });
        worker.IsBackground = true;
        worker.SetApartmentState(ApartmentState.STA); // the shell link objects want an STA thread
        worker.Start();
    }

    void SetBusy(bool on)
    {
        busy = on;
        install.Enabled = cancel.Enabled = browse.Enabled = folder.Enabled = desktop.Enabled = menu.Enabled = !on;
        progress.Visible = on;
        UseWaitCursor = on;
    }

    void Finish(string dir, Exception error, bool oldRemoved)
    {
        SetBusy(false);
        if (error != null)
        {
            status.Text = "";
            MessageBox.Show(this, Lang.T("Setup couldn't finish:\n\n{0}", error.Message), Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        finished = true;
        Succeeded = true;
        installedTo = dir;
        status.ForeColor = SystemColors.ControlText;
        status.Text = Lang.T("PDF Tool is installed. You'll find it in the Start menu.");
        install.Text = Lang.T("Finish");
        cancel.Visible = false;
        browse.Enabled = folder.Enabled = desktop.Enabled = menu.Enabled = false;
        install.Focus();
        if (!oldRemoved)
            MessageBox.Show(this, Lang.T("PDF Tool is now installed in {0}. The old version in {1} couldn't be removed completely: it no longer opens from your shortcuts, and an administrator can delete that folder.", dir, oldCopy),
                Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    /// Keep the window off screen and invisible (used by automated checks).
    public void MoveOffscreen()
    {
        ShowInTaskbar = false;
        Opacity = 0;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-20000, -20000);
    }

    /// Render the window to a PNG without showing it on screen (used by build checks).
    public void SaveScreenshot(string path)
    {
        MoveOffscreen();
        Show();
        Application.DoEvents();
        using (var bitmap = new Bitmap(Width, Height))
        {
            DrawToBitmap(bitmap, new Rectangle(0, 0, Width, Height));
            bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
        }
        Close();
    }
}

/// <summary>
/// The language of this program's texts: Spanish or Portuguese when Windows uses
/// one of them (or /lang= says so), English otherwise. Texts are looked up by
/// their English wording; {0}, {1}… are filled in from args.
/// </summary>
static class Lang
{
    static string code = Pick(CultureInfo.CurrentUICulture.Name);

    /// <summary>"es", "pt" or null (English) for a language tag such as es-ES or pt-BR.</summary>
    public static string Pick(string tag)
    {
        string l = (tag ?? "").ToLowerInvariant();
        return l.StartsWith("es") ? "es" : l.StartsWith("pt") ? "pt" : null;
    }

    public static void Use(string tag) { code = Pick(tag); }

    public static string T(string english, params object[] args)
    {
        string[] found;
        string text = english;
        if (code != null && Texts.TryGetValue(english, out found)) text = code == "es" ? found[0] : found[1];
        return args.Length == 0 ? text : string.Format(CultureInfo.InvariantCulture, text, args);
    }

    /// <summary>Texts by their English wording: { Spanish (Spain), Portuguese (Brazil) }.</summary>
    static readonly Dictionary<string, string[]> Texts = new Dictionary<string, string[]>
    {
        { "{0} Setup", new[] { "Instalación de {0}", "Instalação do {0}" } },
        { "Closing PDF Tool if it's open\u2026", new[] { "Cerrando PDF Tool si está abierto\u2026", "Fechando o PDF Tool, se estiver aberto\u2026" } },
        { "Unexpected file in setup data: {0}", new[] { "Archivo inesperado en los datos de instalación: {0}", "Arquivo inesperado nos dados de instalação: {0}" } },
        { "Copying files\u2026", new[] { "Copiando archivos\u2026", "Copiando arquivos\u2026" } },
        { "Creating shortcuts\u2026", new[] { "Creando accesos directos\u2026", "Criando atalhos\u2026" } },
        { "Adding PDF Tool to Settings > Apps\u2026", new[] { "Añadiendo PDF Tool a Configuración > Aplicaciones\u2026", "Adicionando o PDF Tool a Configurações > Aplicativos\u2026" } },
        { "Done", new[] { "Listo", "Pronto" } },
        { "PDF Tool isn't installed in this folder.", new[] { "PDF Tool no está instalado en esta carpeta.", "O PDF Tool não está instalado nesta pasta." } },
        { "Remove PDF Tool and its settings from this computer?\n\nYour PDF files aren't affected.", new[] { "¿Quitar PDF Tool y sus ajustes de este equipo?\n\nTus archivos PDF no se verán afectados.", "Remover o PDF Tool e suas configurações deste computador?\n\nSeus arquivos PDF não serão afetados." } },
        { "Open in PDF Tool", new[] { "Abrir en PDF Tool", "Abrir no PDF Tool" } },
        { "Add \"Open in PDF Tool\" to the right-click menu of files", new[] { "Añadir «Abrir en PDF Tool» al menú contextual de los archivos", "Adicionar “Abrir no PDF Tool” ao menu de contexto dos arquivos" } },
        { "PDF Tool is open and will be closed; unsaved changes in it will be lost.", new[] { "PDF Tool está abierto y se cerrará; se perderán los cambios que no hayas guardado.", "O PDF Tool está aberto e será fechado; as alterações não salvas serão perdidas." } },
        { "Uninstall {0}", new[] { "Desinstalar {0}", "Desinstalar o {0}" } },
        { "PDF Tool has been removed.", new[] { "Se ha quitado PDF Tool.", "O PDF Tool foi removido." } },
        { "Setup data is missing ({0}). The download may be damaged.", new[] { "Faltan datos de instalación ({0}). Puede que la descarga esté dañada.", "Faltam dados de instalação ({0}). O download pode estar danificado." } },
        { "Merge, split, reorder and rotate PDF pages", new[] { "Une, divide, reordena y gira páginas de PDF", "Junte, divida, reordene e gire páginas de PDF" } },
        { "Version {0}", new[] { "Versión {0}", "Versão {0}" } },
        { "Version {0} is already installed and will be reinstalled", new[] { "La versión {0} ya está instalada y se volverá a instalar", "A versão {0} já está instalada e será reinstalada" } },
        { "Update from version {0} to {1}", new[] { "Actualizar de la versión {0} a la {1}", "Atualizar da versão {0} para a {1}" } },
        { "Merge, split, reorder and rotate PDF pages. PDF Tool is installed for your Windows account only, needs no administrator rights, and never uploads your files.", new[] { "Une, divide, reordena y gira páginas de PDF. PDF Tool se instala solo para tu cuenta de Windows, no necesita permisos de administrador y nunca sube tus archivos.", "Junte, divida, reordene e gire páginas de PDF. O PDF Tool é instalado só para a sua conta do Windows, não precisa de permissões de administrador e nunca envia seus arquivos." } },
        { "Install to", new[] { "Instalar en", "Instalar em" } },
        { "Browse\u2026", new[] { "Examinar\u2026", "Procurar\u2026" } },
        { "Create a desktop shortcut", new[] { "Crear un acceso directo en el escritorio", "Criar um atalho na área de trabalho" } },
        { "Open PDF Tool when setup finishes", new[] { "Abrir PDF Tool al terminar la instalación", "Abrir o PDF Tool ao concluir a instalação" } },
        { "Install", new[] { "Instalar", "Instalar" } },
        { "Reinstall", new[] { "Reinstalar", "Reinstalar" } },
        { "Update", new[] { "Actualizar", "Atualizar" } },
        { "Cancel", new[] { "Cancelar", "Cancelar" } },
        { "Choose where to install PDF Tool. A \"PDF Tool\" folder is created inside the folder you pick.", new[] { "Elige dónde instalar PDF Tool. Se creará una carpeta «PDF Tool» dentro de la que elijas.", "Escolha onde instalar o PDF Tool. Uma pasta “PDF Tool” será criada dentro da pasta escolhida." } },
        { "That folder name isn't valid.", new[] { "Ese nombre de carpeta no es válido.", "Esse nome de pasta não é válido." } },
        { "PDF Tool is open. Setup needs to close it, and unsaved changes in its window will be lost.\n\nClose PDF Tool and continue?", new[] { "PDF Tool está abierto. La instalación tiene que cerrarlo y se perderán los cambios no guardados de su ventana.\n\n¿Cerrar PDF Tool y continuar?", "O PDF Tool está aberto. A instalação precisa fechá-lo, e as alterações não salvas na janela dele serão perdidas.\n\nFechar o PDF Tool e continuar?" } },
        { "Setup couldn't finish:\n\n{0}", new[] { "No se pudo completar la instalación:\n\n{0}", "Não foi possível concluir a instalação:\n\n{0}" } },
        { "PDF Tool is installed. You'll find it in the Start menu.", new[] { "PDF Tool está instalado. Lo encontrarás en el menú Inicio.", "O PDF Tool está instalado. Você o encontra no menu Iniciar." } },
        { "Finish", new[] { "Finalizar", "Concluir" } },
        { "PDF Tool can't be installed in {0}: only administrators can change that folder. Choose a folder of your own, such as {1}.", new[] { "PDF Tool no se puede instalar en {0}: solo los administradores pueden cambiar esa carpeta. Elige una carpeta tuya, como {1}.", "O PDF Tool não pode ser instalado em {0}: só administradores podem alterar essa pasta. Escolha uma pasta sua, como {1}." } },
        { "Removing the old version…", new[] { "Quitando la versión anterior…", "Removendo a versão anterior…" } },
        { "Removing PDF Tool from {0} needs administrator permission.", new[] { "Para quitar PDF Tool de {0} se necesita permiso de administrador.", "Para remover o PDF Tool de {0} é preciso permissão de administrador." } },
        { "PDF Tool is now installed in {0}. The old version in {1} couldn't be removed completely: it no longer opens from your shortcuts, and an administrator can delete that folder.", new[] { "PDF Tool ya está instalado en {0}. No se pudo quitar del todo la versión anterior de {1}: ya no se abre desde tus accesos directos, y un administrador puede borrar esa carpeta.", "O PDF Tool agora está instalado em {0}. Não foi possível remover por completo a versão anterior em {1}: ela não abre mais pelos seus atalhos, e um administrador pode apagar essa pasta." } },
    };
}
