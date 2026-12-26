using System;
using System.Text.Json;
using System.Threading;

namespace Nexus.FlaUIReader;

internal sealed class WatcherService : IDisposable
{
    private readonly Action<string> _emitLine;
    private Thread? _thread;
    private volatile bool _running;

    public WatcherService(Action<string> emitLine)
    {
        _emitLine = emitLine;
    }

    public object Start()
    {
        if (_running) return new { ok = true, watching = true };
        _running = true;
        _thread = new Thread(Loop) { IsBackground = true, Name = "NexusWatcher" };
        _thread.Start();
        return new { ok = true, watching = true };
    }

    public object Stop()
    {
        _running = false;
        return new { ok = true, watching = false };
    }

    private void Loop()
    {
        var lastHwnd = IntPtr.Zero;
        bool escDown = false;
        while (_running)
        {
            try
            {
                var fg = NativeWin32.GetForegroundWindow();
                if (fg != IntPtr.Zero && fg != lastHwnd)
                {
                    lastHwnd = fg;
                    NativeWin32.GetWindowThreadProcessId(fg, out uint pid);
                    _emitLine(JsonSerializer.Serialize(new
                    {
                        @event = "fg.changed",
                        hwnd = fg.ToInt64(),
                        pid,
                        process = NativeWin32.GetProcessName(pid),
                        title = NativeWin32.GetTitle(fg),
                        ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                    }));
                }

                bool nowEsc = (NativeWin32.GetAsyncKeyState(0x1B) & 0x8000) != 0;
                if (nowEsc && !escDown)
                {
                    _emitLine(JsonSerializer.Serialize(new
                    {
                        @event = "key.esc",
                        ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                    }));
                }
                escDown = nowEsc;
            }
            catch { }
            Thread.Sleep(60);
        }
    }

    public void Dispose() => _running = false;
}
