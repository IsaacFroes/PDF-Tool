// How PDF Tool shows up in Windows: its identity in the taskbar, and its place in the
// right-click menu of files. Built into the installer and the uninstaller.

using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;

/// <summary>
/// The identity Windows groups windows, shortcuts and pinned buttons by. PDF Tool's
/// windows take the same one (desktop/main.js), so a pinned shortcut and the window it
/// opens share one button.
/// </summary>
static class AppIdentity
{
    const string Id = "PDFTool.App";

    public static void Mark(object shellLink)
    {
        var store = (IPropertyStore)shellLink;
        var key = new PropertyKey { Set = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 }; // System.AppUserModel.ID
        var value = new PropVariant { Type = 31 /* VT_LPWSTR */, Pointer = Marshal.StringToCoTaskMemUni(Id) };
        try
        {
            store.SetValue(ref key, ref value);
            store.Commit();
        }
        finally
        {
            PropVariantClear(ref value);
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey
    {
        public Guid Set;
        public int Id;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropVariant
    {
        public ushort Type, Reserved1, Reserved2, Reserved3;
        public IntPtr Pointer, Pointer2;
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    interface IPropertyStore
    {
        void GetCount(out int count);
        void GetAt(int index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }

    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVariant value);
}

/// <summary>
/// "Open in PDF Tool" in the right-click menu of the files PDF Tool opens, and PDF Tool
/// among the programs to open them with. For this Windows account only. It never becomes
/// the program that a double-click opens, unless the person chooses it.
/// </summary>
static class FileMenu
{
    const string Associations = @"Software\Classes\SystemFileAssociations\";
    const string AppKey = @"Software\Classes\Applications\" + Setup.ExeName;
    const string Verb = "PDFTool.Open";

    // What app/js/sources.js opens, except icons and SVG drawings, which are seldom pages.
    static readonly string[] Types =
    {
        ".pdf",
        ".jpg", ".jpeg", ".jfif", ".png", ".gif", ".webp", ".bmp", ".avif", ".heic", ".heif",
        ".docx", ".docm", ".dotx", ".doc", ".dot", ".odt", ".rtf",
    };

    /// dir: where PDF Tool is installed. label: the menu's text.
    public static void Add(string dir, string label)
    {
        string command = "\"" + Path.Combine(dir, Setup.HelperName) + "\" --open \"%1\""; // see helper.cs
        foreach (string type in Types)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(Associations + type + @"\shell\" + Verb))
            {
                key.SetValue("MUIVerb", label);
                key.SetValue("Icon", "\"" + Path.Combine(dir, Setup.ExeName) + "\",0");
                key.SetValue("MultiSelectModel", "Player"); // also with more than 15 files selected
                using (RegistryKey run = key.CreateSubKey("command")) run.SetValue("", command);
            }
        }
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(AppKey))
        {
            key.SetValue("FriendlyAppName", Setup.AppName);
            using (RegistryKey run = key.CreateSubKey(@"shell\open\command")) run.SetValue("", command);
            using (RegistryKey types = key.CreateSubKey("SupportedTypes"))
                foreach (string type in Types) types.SetValue(type, "");
        }
    }

    public static void Remove()
    {
        foreach (string type in Types)
        {
            Registry.CurrentUser.DeleteSubKeyTree(Associations + type + @"\shell\" + Verb, false);
            // Take away the keys made to hold it too, when nothing else uses them.
            DeleteIfEmpty(Associations + type + @"\shell");
            DeleteIfEmpty(Associations + type);
        }
        Registry.CurrentUser.DeleteSubKeyTree(AppKey, false);
    }

    static void DeleteIfEmpty(string path)
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(path))
            if (key == null || key.SubKeyCount > 0 || key.ValueCount > 0) return;
        Registry.CurrentUser.DeleteSubKey(path, false);
    }

    /// Have Windows read the menus again, and the icons of programs, which it keeps.
    public static void Refresh()
    {
        SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0, IntPtr.Zero, IntPtr.Zero);
    }

    [DllImport("shell32.dll")]
    static extern void SHChangeNotify(int change, int flags, IntPtr item1, IntPtr item2);
}
