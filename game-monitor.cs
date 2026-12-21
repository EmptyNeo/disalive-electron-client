using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

// Lightweight foreground window + Steam RunningAppID monitor for Disalive Game Activity.
internal static class GameMonitor
{
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);

    private static string EscapeJson(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    private static int ReadSteamRunningAppId()
    {
        try
        {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam"))
            {
                if (key == null) return 0;
                object val = key.GetValue("RunningAppID");
                if (val == null) return 0;
                int id;
                if (int.TryParse(val.ToString(), out id) && id > 0) return id;
            }
        }
        catch { }
        return 0;
    }

    private static int TryReadSteamAppIdFile(string exePath)
    {
        if (string.IsNullOrEmpty(exePath)) return 0;
        try
        {
            string dir = Path.GetDirectoryName(exePath);
            for (int depth = 0; depth < 3 && !string.IsNullOrEmpty(dir); depth++)
            {
                string candidate = Path.Combine(dir, "steam_appid.txt");
                if (File.Exists(candidate))
                {
                    string raw = File.ReadAllText(candidate).Trim();
                    int id;
                    if (int.TryParse(raw, out id) && id > 0) return id;
                }
                dir = Path.GetDirectoryName(dir);
            }
        }
        catch { }
        return 0;
    }

    private static string GetProcessPath(uint pid)
    {
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (handle == IntPtr.Zero) return "";
        try
        {
            var sb = new StringBuilder(1024);
            int size = sb.Capacity;
            if (QueryFullProcessImageName(handle, 0, sb, ref size))
            {
                return sb.ToString(0, size);
            }
        }
        catch { }
        finally
        {
            CloseHandle(handle);
        }
        return "";
    }

    private static string PollOnce()
    {
        int steamAppId = ReadSteamRunningAppId();
        string exePath = "";
        string exeName = "";
        string title = "";
        uint pid = 0;

        try
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd != IntPtr.Zero)
            {
                GetWindowThreadProcessId(hwnd, out pid);
                var titleBuf = new StringBuilder(256);
                int len = GetWindowText(hwnd, titleBuf, titleBuf.Capacity);
                if (len > 0) title = titleBuf.ToString(0, len).Trim();

                if (pid > 0)
                {
                    exePath = GetProcessPath(pid);
                    if (!string.IsNullOrEmpty(exePath))
                    {
                        exeName = Path.GetFileName(exePath);
                    }
                }
            }
        }
        catch { }

        if (steamAppId <= 0 && !string.IsNullOrEmpty(exePath))
        {
            steamAppId = TryReadSteamAppIdFile(exePath);
        }

        return "{\"steamAppId\":" + steamAppId
            + ",\"pid\":" + pid
            + ",\"exe\":\"" + EscapeJson(exeName) + "\""
            + ",\"path\":\"" + EscapeJson(exePath) + "\""
            + ",\"title\":\"" + EscapeJson(title) + "\"}";
    }

    private static void Main()
    {
        Console.OutputEncoding = Encoding.UTF8;
        var stdinWatcher = new Thread(() =>
        {
            while (Console.ReadLine() != null) { }
            Environment.Exit(0);
        }) { IsBackground = true };
        stdinWatcher.Start();

        string lastPayload = null;
        while (true)
        {
            string payload = PollOnce();
            if (payload != lastPayload)
            {
                lastPayload = payload;
                Console.WriteLine(payload);
                Console.Out.Flush();
            }
            Thread.Sleep(3000);
        }
    }
}
