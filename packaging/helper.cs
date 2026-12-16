// PDF Tool Helper.exe: what PDF Tool needs from Windows itself.
//
//   PDF Tool Helper.exe                 answers signing requests (signing.cs) that PDF
//                                       Tool sends through its input (desktop/helper.js)
//   PDF Tool Helper.exe --open <file>   "Open in PDF Tool" in the right-click menu
//
// Windows runs the second once for each file selected. They wait for each other, so the
// whole selection opens in one window, and PDF Tool itself starts only once.
//
// build.ps1 compiles this with the C# compiler that ships with Windows (C# 5 / .NET
// Framework 4.x).

using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("PDF Tool Helper")]
[assembly: AssemblyDescription("Signs PDFs with the certificates in Windows")]

static class Helper
{
    const int MaxBody = 160 * 1024 * 1024; // a Word document sent as base64
    static readonly object Writing = new object();

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        if (args.Length == 2 && args[0] == "--open") return Open(args[1]);
        Answer(Console.OpenStandardInput(), Console.OpenStandardOutput());
        return 0;
    }

    // ---- Signing requests ----

    /// Answer requests until PDF Tool closes its end.
    static void Answer(Stream input, Stream output)
    {
        while (true)
        {
            string line = ReadLine(input);
            if (line == null) return;
            string[] parts = line.Split(' '); // id, action, length of the body
            int length = int.Parse(parts[2]);
            if (length < 0 || length > MaxBody) return;
            var body = new byte[length];
            for (int have = 0; have < length; )
            {
                int n = input.Read(body, have, length - have);
                if (n <= 0) return;
                have += n;
            }
            string id = parts[0], action = parts[1];
            // At the same time: a check online doesn't wait for a PIN.
            ThreadPool.QueueUserWorkItem(_ =>
            {
                string json;
                int status = PdfToolSigning.SigningService.Handle(action, Encoding.ASCII.GetString(body), out json);
                byte[] reply = Encoding.UTF8.GetBytes(json);
                byte[] head = Encoding.ASCII.GetBytes(id + " " + status + " " + reply.Length + "\n");
                try
                {
                    lock (Writing)
                    {
                        output.Write(head, 0, head.Length);
                        output.Write(reply, 0, reply.Length);
                        output.Flush();
                    }
                }
                catch (IOException) { } // PDF Tool has closed
            });
        }
    }

    static string ReadLine(Stream input)
    {
        var line = new StringBuilder();
        while (true)
        {
            int c = input.ReadByte();
            if (c < 0 || line.Length > 200) return null;
            if (c == '\n') return line.ToString();
            line.Append((char)c);
        }
    }

    // ---- Opening files from the right-click menu ----

    // How long without another file until the selection is complete.
    static readonly TimeSpan Quiet = TimeSpan.FromMilliseconds(400);

    static int Open(string file)
    {
        string list = Path.Combine(Path.GetTempPath(), "PDFTool-open.txt");
        using (var collecting = new Mutex(false, @"Local\PDFTool.Open.Collecting"))
        {
            bool first = false;
            Alone(() =>
            {
                // Whoever collects takes the list while alone too, so it can't miss this one.
                first = Take(collecting, 0);
                if (first) File.Delete(list); // left by one that was cut short
                File.AppendAllText(list, file + "\n");
            });
            if (!first) return 0;

            string ready = null;
            while (ready == null)
            {
                Thread.Sleep(50);
                Alone(() =>
                {
                    if (DateTime.UtcNow - File.GetLastWriteTimeUtc(list) < Quiet) return;
                    ready = Path.Combine(Path.GetTempPath(), "PDFTool-open-" + Guid.NewGuid().ToString("N") + ".txt");
                    File.Move(list, ready);
                    collecting.ReleaseMutex();
                });
            }
            string folder = Path.GetDirectoryName(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)); // above "resources"
            var start = new ProcessStartInfo(Path.Combine(folder, "PDF Tool.exe"), "\"--files=" + ready + "\"");
            start.UseShellExecute = false;
            start.WorkingDirectory = folder;
            Process.Start(start).Dispose();
        }
        return 0;
    }

    /// Run work while no other helper does.
    static void Alone(Action work)
    {
        using (var mutex = new Mutex(false, @"Local\PDFTool.Open"))
        {
            Take(mutex, Timeout.Infinite);
            try
            {
                work();
            }
            finally
            {
                mutex.ReleaseMutex();
            }
        }
    }

    static bool Take(Mutex mutex, int wait)
    {
        try
        {
            return mutex.WaitOne(wait);
        }
        catch (AbandonedMutexException)
        {
            return true; // the one that had it was cut short
        }
    }
}
