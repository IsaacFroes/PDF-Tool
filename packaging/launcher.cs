// PDF Tool.exe: serves the web app in the "app" folder next to this file on
// http://127.0.0.1 and opens it in its own browser window. It quits by itself
// shortly after the last PDF Tool window closes (see app/js/lifeline.js).
// It also signs PDFs with the person's certificates (see signing.cs).
//
// build.ps1 compiles this with the C# compiler that ships with Windows
// (C# 5 / .NET Framework 4.x), so nothing extra is needed to build or run it.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("PDF Tool")]
[assembly: AssemblyDescription("Merge, split, reorder and rotate PDF pages")]

static class Launcher
{
    const int DefaultPort = 8737;
    const string PingPath = "/__pdftool_ping";
    const string PingReply = "pdftool";
    const string SignPrefix = "/__pdftool_sign/";
    const int MaxSignRequest = 4 * 1024 * 1024; // a digest, or a .pfx file sent as base64
    const int MaxConvertRequest = 160 * 1024 * 1024; // a Word document sent as base64

    // How long to keep serving with no window open: before the first window has
    // loaded, and after the last one closed (long enough to survive a reload).
    static readonly TimeSpan BeforeFirstWindow = TimeSpan.FromMinutes(2);
    static readonly TimeSpan AfterLastWindow = TimeSpan.FromSeconds(15);
    // A window that hasn't checked in for this long is assumed gone (e.g. the browser crashed).
    static readonly TimeSpan WindowTimeout = TimeSpan.FromMinutes(30);

    static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { ".html", "text/html; charset=utf-8" },
        { ".js", "text/javascript; charset=utf-8" },
        { ".mjs", "text/javascript; charset=utf-8" },
        { ".css", "text/css; charset=utf-8" },
        { ".json", "application/json" },
        { ".svg", "image/svg+xml" },
        { ".png", "image/png" },
        { ".ico", "image/x-icon" },
        { ".wasm", "application/wasm" },
        { ".ttf", "font/ttf" },
        { ".md", "text/plain; charset=utf-8" },
        { ".txt", "text/plain; charset=utf-8" },
    };

    static readonly string UrlFile = Path.Combine(Path.GetTempPath(), "PDFTool-launcher.url");
    static readonly object Gate = new object();
    static readonly Dictionary<string, DateTime> OpenWindows = new Dictionary<string, DateTime>();
    static DateTime lastRequest = DateTime.UtcNow;
    static bool hadWindow;
    static string appRoot;
    static int port;
    // A new secret each run. PDF Tool's windows get it in their address (#k=..., which
    // browsers never send over the network) and send it back with every signing request,
    // so other programs on this computer, and other people signed in to it, can't use
    // the person's certificates through this server.
    static string key;

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        try
        {
            return Run(args);
        }
        catch (Exception ex)
        {
            MessageBox.Show(Lang.T("PDF Tool couldn't start.\n\n{0}", ex.Message), "PDF Tool", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static int Run(string[] args)
    {
        int wantedPort = DefaultPort;
        string open = "app"; // "app" window, browser "tab", or "none"
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i].ToLowerInvariant();
            if (arg == "--port" && i + 1 < args.Length) wantedPort = int.Parse(args[++i]);
            else if (arg == "--browser") open = "tab";
            else if (arg == "--no-browser") open = "none";
        }

        appRoot = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app"));
        if (!File.Exists(Path.Combine(appRoot, "index.html")))
            throw new FileNotFoundException(Lang.T("The \"app\" folder next to PDF Tool.exe is missing. Reinstall PDF Tool, or unzip the whole folder before running it."));

        bool first;
        using (var mutex = new Mutex(true, @"Local\PDFTool.Launcher", out first))
        {
            if (!first)
            {
                // PDF Tool is already running (possibly on another port): open another window.
                string running = WaitForRunningUrl();
                if (running == null) throw new Exception(Lang.T("Another copy of PDF Tool is starting but isn't responding. Try again in a moment."));
                OpenWindow(running, open);
                return 0;
            }

            // Claim the port first: probing a free port for a server takes Windows ~2 s.
            TcpListener listener = Listen(wantedPort);
            if (listener == null)
            {
                // Taken: by PDF Tool's Python server (then use it), or by something else.
                string taken = "http://127.0.0.1:" + wantedPort + "/";
                if (Answers(taken))
                {
                    OpenWindow(taken, open);
                    return 0;
                }
                listener = Listen(0);
            }
            Serve(listener, open);
            mutex.ReleaseMutex();
        }
        return 0;
    }

    // ---- Serving ----

    static void Serve(TcpListener listener, string open)
    {
        port = ((IPEndPoint)listener.LocalEndpoint).Port;
        string url = "http://127.0.0.1:" + port + "/";
        var secret = new byte[32];
        using (var random = new System.Security.Cryptography.RNGCryptoServiceProvider()) random.GetBytes(secret);
        key = Convert.ToBase64String(secret).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        // In the person's own temp folder, which other accounts can't read: a second
        // PDF Tool.exe reads it to open another window.
        File.WriteAllText(UrlFile, url + "\n" + key);

        var acceptor = new Thread(() => AcceptLoop(listener));
        acceptor.IsBackground = true;
        acceptor.Start();

        OpenWindow(url + "#k=" + key, open);
        WaitUntilUnused();

        listener.Stop();
        try { File.Delete(UrlFile); } catch (IOException) { }
    }

    static TcpListener Listen(int wantedPort)
    {
        var listener = new TcpListener(IPAddress.Loopback, wantedPort);
        listener.ExclusiveAddressUse = true;
        try
        {
            listener.Start();
        }
        catch (SocketException)
        {
            if (wantedPort == 0) throw;
            return null;
        }
        // Don't let the browser we start inherit the socket; it would keep the port busy after we exit.
        SetHandleInformation(listener.Server.Handle, HandleFlagInherit, 0);
        return listener;
    }

    static void AcceptLoop(TcpListener listener)
    {
        while (true)
        {
            TcpClient client;
            try
            {
                client = listener.AcceptTcpClient();
            }
            catch (SocketException) { return; }
            catch (ObjectDisposedException) { return; }
            ThreadPool.QueueUserWorkItem(_ => Handle(client));
        }
    }

    /// Block until no window has used PDF Tool for a while.
    static void WaitUntilUnused()
    {
        DateTime lastTick = DateTime.UtcNow;
        while (true)
        {
            Thread.Sleep(1000);
            DateTime now = DateTime.UtcNow;
            lock (Gate)
            {
                if (now - lastTick > TimeSpan.FromSeconds(30))
                {
                    // The computer was asleep: give open windows time to check in again.
                    foreach (string id in new List<string>(OpenWindows.Keys)) OpenWindows[id] = now;
                    lastRequest = now;
                }
                foreach (string id in new List<string>(OpenWindows.Keys))
                    if (now - OpenWindows[id] > WindowTimeout) OpenWindows.Remove(id);
                if (OpenWindows.Count == 0 && now - lastRequest > (hadWindow ? AfterLastWindow : BeforeFirstWindow)) return;
            }
            lastTick = now;
        }
    }

    static void Handle(TcpClient client)
    {
        try
        {
            using (client)
            {
                client.ReceiveTimeout = 15000;
                client.SendTimeout = 60000;
                NetworkStream stream = client.GetStream();
                byte[] bodyStart;
                string head = ReadHead(stream, out bodyStart);
                if (head == null) return;
                string[] lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] request = lines[0].Split(' ');
                if (request.Length != 3)
                {
                    Reply(stream, 400, "Bad Request");
                    return;
                }
                string method = request[0], target = request[1];
                lock (Gate) lastRequest = DateTime.UtcNow;

                // Only serve pages addressed to this computer (blocks DNS-rebinding
                // tricks) and only take check-ins from PDF Tool's own pages.
                string self = "127.0.0.1:" + port, alias = "localhost:" + port;
                string host = HeaderValue(lines, "Host");
                string origin = HeaderValue(lines, "Origin");
                if ((host != self && host != alias) || (origin != null && origin != "http://" + self && origin != "http://" + alias))
                {
                    Reply(stream, 403, "Forbidden");
                    return;
                }

                string path = target, query = "";
                int q = target.IndexOf('?');
                if (q >= 0)
                {
                    path = target.Substring(0, q);
                    query = target.Substring(q + 1);
                }

                if (path == PingPath)
                    Reply(stream, 200, "OK", "text/plain", Encoding.ASCII.GetBytes(PingReply), method == "HEAD");
                else if (path.StartsWith(SignPrefix))
                    HandleSigning(stream, method, lines, path.Substring(SignPrefix.Length), bodyStart);
                else if (path.StartsWith("/__pdftool_"))
                {
                    CheckIn(path.Substring("/__pdftool_".Length), QueryValue(query, "id"));
                    Reply(stream, 204, "No Content");
                }
                else if (method != "GET" && method != "HEAD")
                    Reply(stream, 405, "Method Not Allowed");
                else
                    SendFile(stream, path, method == "HEAD");

                // Close politely so the browser always receives the whole response.
                client.Client.Shutdown(SocketShutdown.Send);
                client.ReceiveTimeout = 2000;
                var drain = new byte[1024];
                while (stream.Read(drain, 0, drain.Length) > 0) { }
            }
        }
        catch (IOException) { }
        catch (SocketException) { }
        catch (ObjectDisposedException) { }
    }

    static void HandleSigning(Stream stream, string method, string[] lines, string action, byte[] bodyStart)
    {
        // Web pages can't send this header to another site without a CORS preflight,
        // which this server never approves; and it must carry this run's secret, which
        // only PDF Tool's own windows know.
        int length;
        if (method != "POST")
        {
            Reply(stream, 403, "Forbidden");
            return;
        }
        if (!SameSecret(HeaderValue(lines, "X-PDFTool"), key))
        {
            Reply(stream, 403, "Forbidden", "application/json; charset=utf-8",
                Encoding.UTF8.GetBytes("{\"error\":\"This window doesn't have PDF Tool's key.\",\"code\":\"window\"}"), false);
            return;
        }
        if (!int.TryParse(HeaderValue(lines, "Content-Length") ?? "0", out length) || length < 0 || length > (action == "convert" ? MaxConvertRequest : MaxSignRequest))
        {
            Reply(stream, 413, "Payload Too Large");
            return;
        }
        var body = new byte[length];
        int have = Math.Min(length, bodyStart.Length);
        Array.Copy(bodyStart, body, have);
        while (have < length)
        {
            int n = stream.Read(body, have, length - have);
            if (n <= 0) return;
            have += n;
        }

        string json;
        int status = PdfToolSigning.SigningService.Handle(action, Encoding.ASCII.GetString(body), out json);
        string reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 404 ? "Not Found" : "Internal Server Error";
        Reply(stream, status, reason, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json), false);
    }

    /// Compare in constant time, so the answer's timing doesn't give the secret away.
    static bool SameSecret(string given, string expected)
    {
        if (given == null || expected == null || given.Length != expected.Length) return false;
        int difference = 0;
        for (int i = 0; i < given.Length; i++) difference |= given[i] ^ expected[i];
        return difference == 0;
    }

    static void CheckIn(string what, string id)
    {
        if (string.IsNullOrEmpty(id) || id.Length > 100) return;
        lock (Gate)
        {
            if (what == "bye")
            {
                OpenWindows.Remove(id);
            }
            else if ((what == "hello" || what == "alive") && (OpenWindows.ContainsKey(id) || OpenWindows.Count < 500))
            {
                OpenWindows[id] = DateTime.UtcNow;
                hadWindow = true;
            }
        }
    }

    static void SendFile(Stream stream, string urlPath, bool headOnly)
    {
        string relative = Uri.UnescapeDataString(urlPath).TrimStart('/');
        if (relative.Length == 0) relative = "index.html";
        string full;
        try
        {
            full = Path.GetFullPath(Path.Combine(appRoot, relative.Replace('/', Path.DirectorySeparatorChar)));
        }
        catch (Exception)
        {
            Reply(stream, 400, "Bad Request");
            return;
        }
        if (!full.StartsWith(appRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            Reply(stream, 404, "Not Found");
            return;
        }
        string type;
        if (!MimeTypes.TryGetValue(Path.GetExtension(full), out type)) type = "application/octet-stream";
        using (var file = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            WriteHead(stream, 200, "OK", type, file.Length);
            if (!headOnly) file.CopyTo(stream);
        }
    }

    static void Reply(Stream stream, int status, string reason)
    {
        if (status == 204) WriteHead(stream, status, reason, null, -1);
        else Reply(stream, status, reason, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes(reason), false);
    }

    static void Reply(Stream stream, int status, string reason, string type, byte[] body, bool headOnly)
    {
        WriteHead(stream, status, reason, type, body.Length);
        if (!headOnly) stream.Write(body, 0, body.Length);
    }

    static void WriteHead(Stream stream, int status, string reason, string type, long length)
    {
        var head = new StringBuilder();
        head.Append("HTTP/1.1 ").Append(status).Append(' ').Append(reason).Append("\r\n");
        if (type != null) head.Append("Content-Type: ").Append(type).Append("\r\n");
        if (length >= 0) head.Append("Content-Length: ").Append(length).Append("\r\n");
        head.Append("Cache-Control: no-store\r\n");
        head.Append("X-Content-Type-Options: nosniff\r\n");
        head.Append("Connection: close\r\n\r\n");
        byte[] bytes = Encoding.ASCII.GetBytes(head.ToString());
        stream.Write(bytes, 0, bytes.Length);
    }

    /// Read the request line and headers. bodyStart gets any body bytes read along with them.
    static string ReadHead(Stream stream, out byte[] bodyStart)
    {
        var buffer = new byte[16384];
        int length = 0;
        bodyStart = new byte[0];
        while (length < buffer.Length)
        {
            int n = stream.Read(buffer, length, buffer.Length - length);
            if (n <= 0) return null;
            length += n;
            string text = Encoding.ASCII.GetString(buffer, 0, length);
            int end = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (end >= 0)
            {
                bodyStart = new byte[length - end - 4];
                Array.Copy(buffer, end + 4, bodyStart, 0, bodyStart.Length);
                return text.Substring(0, end);
            }
        }
        return null;
    }

    static string HeaderValue(string[] lines, string name)
    {
        for (int i = 1; i < lines.Length; i++)
        {
            int colon = lines[i].IndexOf(':');
            if (colon > 0 && string.Equals(lines[i].Substring(0, colon).Trim(), name, StringComparison.OrdinalIgnoreCase))
                return lines[i].Substring(colon + 1).Trim();
        }
        return null;
    }

    static string QueryValue(string query, string name)
    {
        foreach (string pair in query.Split('&'))
        {
            int eq = pair.IndexOf('=');
            if (eq > 0 && pair.Substring(0, eq) == name) return Uri.UnescapeDataString(pair.Substring(eq + 1));
        }
        return null;
    }

    // ---- Finding a running copy ----

    static bool Answers(string url)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(url + PingPath.TrimStart('/'));
            request.Timeout = 1500;
            request.Proxy = null;
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                return reader.ReadToEnd() == PingReply;
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
    }

    static string WaitForRunningUrl()
    {
        for (int i = 0; i < 40; i++)
        {
            try
            {
                string[] saved = File.ReadAllText(UrlFile).Trim().Split('\n');
                string url = saved[0].Trim();
                if (Answers(url)) return saved.Length > 1 ? url + "#k=" + saved[1].Trim() : url;
            }
            catch (IOException) { }
            Thread.Sleep(250);
        }
        return null;
    }

    // ---- Opening a window ----

    /// Open PDF Tool as an app window in Edge or Chrome, falling back to a normal browser tab.
    static void OpenWindow(string url, string mode)
    {
        if (mode == "none") return;
        if (mode == "app")
        {
            string browser = FindAppBrowser();
            if (browser != null)
            {
                try
                {
                    var start = new ProcessStartInfo(browser, "--app=" + url + " --window-size=1400,900");
                    start.UseShellExecute = true;
                    Process.Start(start);
                    return;
                }
                catch (Exception) { /* fall back to the default browser */ }
            }
        }
        var tab = new ProcessStartInfo(url);
        tab.UseShellExecute = true;
        Process.Start(tab);
    }

    // Chromium-based browsers, which can show a page as its own app window (--app).
    static readonly HashSet<string> AppWindowBrowsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "msedge.exe", "chrome.exe", "brave.exe", "vivaldi.exe", "chromium.exe",
    };

    static string FindAppBrowser()
    {
        // Prefer the person's default browser; Edge is the fallback that every Windows PC has.
        string preferred = DefaultBrowser();
        if (preferred != null && AppWindowBrowsers.Contains(Path.GetFileName(preferred))) return preferred;

        foreach (string exe in new[] { "msedge.exe", "chrome.exe" })
        {
            foreach (RegistryKey hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                using (RegistryKey key = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                {
                    string path = key == null ? null : key.GetValue(null) as string;
                    if (string.IsNullOrEmpty(path)) continue;
                    path = path.Trim('"');
                    if (File.Exists(path)) return path;
                }
            }
        }
        foreach (Environment.SpecialFolder folder in new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles })
        {
            string edge = Path.Combine(Environment.GetFolderPath(folder), @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(edge)) return edge;
        }
        return null;
    }

    static string DefaultBrowser()
    {
        try
        {
            string progId;
            using (RegistryKey choice = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice"))
                progId = choice == null ? null : choice.GetValue("ProgId") as string;
            if (string.IsNullOrEmpty(progId)) return null;
            using (RegistryKey command = Registry.ClassesRoot.OpenSubKey(progId + @"\shell\open\command"))
            {
                // e.g. "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe" --single-argument %1
                string line = command == null ? null : command.GetValue(null) as string;
                if (string.IsNullOrEmpty(line)) return null;
                string exe = line.StartsWith("\"") ? line.Substring(1, line.IndexOf('"', 1) - 1) : line.Split(' ')[0];
                return File.Exists(exe) ? exe : null;
            }
        }
        catch (Exception)
        {
            return null;
        }
    }

    const uint HandleFlagInherit = 1;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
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
        { "PDF Tool couldn't start.\n\n{0}", new[] { "PDF Tool no se pudo iniciar.\n\n{0}", "Não foi possível iniciar o PDF Tool.\n\n{0}" } },
        { "The \"app\" folder next to PDF Tool.exe is missing. Reinstall PDF Tool, or unzip the whole folder before running it.", new[] { "Falta la carpeta «app» junto a PDF Tool.exe. Vuelve a instalar PDF Tool o descomprime la carpeta completa antes de ejecutarlo.", "A pasta “app” ao lado do PDF Tool.exe está faltando. Reinstale o PDF Tool ou descompacte a pasta inteira antes de executá-lo." } },
        { "Another copy of PDF Tool is starting but isn't responding. Try again in a moment.", new[] { "Otra copia de PDF Tool se está iniciando pero no responde. Vuelve a intentarlo en un momento.", "Outra cópia do PDF Tool está iniciando, mas não responde. Tente novamente em instantes." } },
    };
}
