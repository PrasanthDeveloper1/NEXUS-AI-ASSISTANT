using System;
using System.Text.Json;
using System.Text.Json.Nodes;
using FlaUI.UIA3;

namespace Nexus.FlaUIReader;

internal static class ProgramEntry
{
    private static readonly object WriteLock = new();

    private static void WriteLineThreadSafe(string jsonLine)
    {
        lock (WriteLock)
        {
            Console.WriteLine(jsonLine);
            Console.Out.Flush();
        }
    }

    private static void WriteJson(object result, JsonNode? reqIdNode = null)
    {
        if (reqIdNode != null)
        {
            var node = JsonSerializer.SerializeToNode(result)?.AsObject();
            if (node != null)
            {
                node["reqId"] = reqIdNode.DeepClone();
                WriteLineThreadSafe(node.ToJsonString());
                return;
            }
        }
        WriteLineThreadSafe(JsonSerializer.Serialize(result));
    }

    private static string? Str(JsonElement el, string prop) =>
        el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static int IntVal(JsonElement el, string prop, int fallback = 0) =>
        el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.Number ? p.GetInt32() : fallback;

    private static int? NullableInt(JsonElement el, string prop) =>
        el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.Number ? p.GetInt32() : null;

    private static long LongVal(JsonElement el, string prop, long fallback = 0) =>
        el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.Number ? p.GetInt64() : fallback;

    private static bool BoolVal(JsonElement el, string prop, bool fallback = false) =>
        el.TryGetProperty(prop, out var p) && (p.ValueKind == JsonValueKind.True || p.ValueKind == JsonValueKind.False)
            ? p.GetBoolean()
            : fallback;

    private static void Main(string[] args)
    {
        try { if (!NativeWin32.SetProcessDpiAwarenessContext(new IntPtr(-4))) NativeWin32.SetProcessDPIAware(); } catch { }
        using var automation = new UIA3Automation();
        using var watcher = new WatcherService(WriteLineThreadSafe);

        void Handle(string line)
        {
            JsonNode? reqIdNode = null;
            try
            {
                using var request = JsonDocument.Parse(line);
                var rootEl = request.RootElement;
                if (rootEl.TryGetProperty("reqId", out var rProp) && rProp.ValueKind != JsonValueKind.Null && rProp.ValueKind != JsonValueKind.Undefined)
                {
                    reqIdNode = JsonNode.Parse(rProp.GetRawText());
                }
                var op = Str(rootEl, "op") ?? "";

                object res = op switch
                {
                    "gpu" => SystemService.HandleGpu(),
                    "cpu.temp" => SystemService.HandleCpuTemp(),
                    "fg" => UiaService.HandleFg(),
                    "win.list" => UiaService.HandleWinList(LongVal(rootEl, "ignorePid")),
                    "win.find" => UiaService.HandleWinFind(Str(rootEl, "query"), Str(rootEl, "process"), LongVal(rootEl, "ignorePid")),
                    "win.activate" => UiaService.HandleWinActivate(LongVal(rootEl, "hwnd"), Str(rootEl, "query")),
                    "win.close" => UiaService.HandleWinClose(LongVal(rootEl, "hwnd")),
                    "win.snap" => UiaService.HandleWinSnap(Str(rootEl, "layout") ?? "left", LongVal(rootEl, "hwnd")),
                    "vdesktop.list" or "vdesktop.create" or "vdesktop.next" or "vdesktop.prev" or "vdesktop.rename" or "vdesktop.close"
                        => VirtualDesktopService.Execute(automation, op[(op.IndexOf('.') + 1)..], Str(rootEl, "name")),
                    "vdesktop" => VirtualDesktopService.Execute(automation, Str(rootEl, "action") ?? "list", Str(rootEl, "name")),
                    "uia.list" => UiaService.HandleUiaList(automation, LongVal(rootEl, "hwnd")),
                    "uia.frompoint" => UiaService.HandleUiaFromPoint(automation, IntVal(rootEl, "x"), IntVal(rootEl, "y")),
                    "uia.find" => UiaService.HandleUiaFind(automation, LongVal(rootEl, "hwnd"), Str(rootEl, "name"), Str(rootEl, "automationId"), Str(rootEl, "controlType")),
                    "uia.text" => UiaService.HandleUiaText(automation, LongVal(rootEl, "hwnd"), false),
                    "uia.selection" => UiaService.HandleUiaText(automation, LongVal(rootEl, "hwnd"), true),
                    "uia.act" => UiaService.HandleUiaAct(automation, LongVal(rootEl, "hwnd"), Str(rootEl, "action") ?? "invoke", Str(rootEl, "automationId"), Str(rootEl, "name"), Str(rootEl, "value")),
                    "app.inspect" => UiaService.HandleAppInspect(automation, LongVal(rootEl, "hwnd")),
                    "screen.capture" => UiaService.HandleScreenCapture(Str(rootEl, "path")),
                    "watch.start" => watcher.Start(),
                    "watch.stop" => watcher.Stop(),
                    "input.click" => InputService.Click(automation, IntVal(rootEl, "x"), IntVal(rootEl, "y"), Str(rootEl, "button") ?? "left", BoolVal(rootEl, "double")),
                    "input.move" => InputService.Move(automation, IntVal(rootEl, "x"), IntVal(rootEl, "y")),
                    "input.drag" => InputService.Drag(automation, IntVal(rootEl, "x1"), IntVal(rootEl, "y1"), IntVal(rootEl, "x2"), IntVal(rootEl, "y2"), IntVal(rootEl, "steps", 10)),
                    "input.scroll" => InputService.Scroll(automation, IntVal(rootEl, "x"), IntVal(rootEl, "y"), IntVal(rootEl, "deltaY"), IntVal(rootEl, "deltaX")),
                    "input.text" => InputService.Text(automation, Str(rootEl, "text") ?? "", BoolVal(rootEl, "enter")),
                    "input.key" or "input.chord" => InputService.Chord(automation, Str(rootEl, "keys") ?? ""),
                    "input.copy" => InputService.CopySelection(automation),
                    "theme" => SystemService.HandleTheme(Str(rootEl, "mode") ?? "get"),
                    "audio" => SystemService.HandleAudio(Str(rootEl, "action") ?? "get", NullableInt(rootEl, "volume"), Str(rootEl, "flow") ?? "render"),
                    "audio.appvolume" => SystemService.HandleAppAudio(Str(rootEl, "action") ?? "list", Str(rootEl, "app") ?? Str(rootEl, "target"), NullableInt(rootEl, "volume")),
                    "audio-devices" => SystemService.HandleAudioDevices(Str(rootEl, "action") ?? "list", Str(rootEl, "flow") ?? "render", Str(rootEl, "target")),
                    "schedule" => SystemService.HandleSchedule(Str(rootEl, "action") ?? "list", Str(rootEl, "name"), Str(rootEl, "command"), Str(rootEl, "args"), Str(rootEl, "frequency") ?? "daily", Str(rootEl, "time") ?? "09:00", Str(rootEl, "description"), IntVal(rootEl, "daysOfWeek", 127)),
                    "display.dpi" => SystemService.HandleDisplayDpi(Str(rootEl, "action") ?? "get", NullableInt(rootEl, "percent")),
                    "display.resolution" => SystemService.HandleDisplayResolution(Str(rootEl, "action") ?? "get", NullableInt(rootEl, "width"), NullableInt(rootEl, "height"), NullableInt(rootEl, "refreshHz")),
                    "display.brightness" => SystemService.HandleMonitorBrightness(Str(rootEl, "action") ?? "get", NullableInt(rootEl, "level")),
                    "wallpaper" => SystemService.HandleWallpaper(Str(rootEl, "action") ?? "get", Str(rootEl, "path"), Str(rootEl, "hexColor")),
                    "radio" => SystemService.HandleRadio(Str(rootEl, "kind") ?? "all", Str(rootEl, "action") ?? "status"),
                    "bt.audio" => SystemService.HandleBluetoothAudio(Str(rootEl, "action") ?? "list", Str(rootEl, "target")),
                    "usb.list" => SystemService.HandleUsb("list", null),
                    "usb.eject" => SystemService.HandleUsb("eject", Str(rootEl, "drive")),
                    "notify.state" => SystemService.HandleNotifyState(),
                    "session" => SystemService.HandleSession(Str(rootEl, "action") ?? ""),
                    "" => UiaService.HandleUiaList(automation, LongVal(rootEl, "hwnd")),
                    _ => new { ok = false, error = $"Unknown op '{op}'" }
                };

                WriteJson(res, reqIdNode);
            }
            catch (Exception ex)
            {
                WriteJson(new { ok = false, error = ex.Message, elements = Array.Empty<object>() }, reqIdNode);
            }
        }

        if (args.Length > 0)
        {
            if (args[0] == "gpu") { Console.WriteLine(JsonSerializer.Serialize(SystemService.HandleGpu())); return; }
            if (args[0] == "fg") { Console.WriteLine(JsonSerializer.Serialize(UiaService.HandleFg())); return; }
            if (args[0] == "win.list") { Console.WriteLine(JsonSerializer.Serialize(UiaService.HandleWinList(args.Length > 1 && long.TryParse(args[1], out var ip) ? ip : 0))); return; }
            if (args[0] == "win.snap") { Console.WriteLine(JsonSerializer.Serialize(UiaService.HandleWinSnap(args.Length > 1 ? args[1] : "left"))); return; }
            if (args[0] == "theme") { Console.WriteLine(JsonSerializer.Serialize(SystemService.HandleTheme(args.Length > 1 ? args[1] : "get"))); return; }
            if (args[0] == "audio")
            {
                var act = args.Length > 1 ? args[1] : "get";
                int? vol = args.Length > 2 && int.TryParse(args[2], out var v) ? v : null;
                var flow = args.Length > 3 ? args[3] : "render";
                Console.WriteLine(JsonSerializer.Serialize(SystemService.HandleAudio(act, vol, flow)));
                return;
            }
            if (args[0] == "audio-devices")
            {
                var act = args.Length > 1 ? args[1] : "list";
                var flow = args.Length > 2 ? args[2] : "render";
                var target = args.Length > 3 ? args[3] : null;
                Console.WriteLine(JsonSerializer.Serialize(SystemService.HandleAudioDevices(act, flow, target)));
                return;
            }
            if (args[0] == "schedule")
            {
                var act = args.Length > 1 ? args[1] : "list";
                var sName = args.Length > 2 ? args[2] : null;
                var sCmd = args.Length > 3 ? args[3] : null;
                Console.WriteLine(JsonSerializer.Serialize(SystemService.HandleSchedule(act, sName, sCmd, null, "daily", "09:00", null, 127)));
                return;
            }
            if (long.TryParse(args[0], out var requestedHwnd)) Handle(JsonSerializer.Serialize(new { op = "uia.list", hwnd = requestedHwnd }));
            else Console.WriteLine(JsonSerializer.Serialize(new { ok = false, error = "Invalid window handle", elements = Array.Empty<object>() }));
        }
        else
        {
            string? line;
            while ((line = Console.ReadLine()) != null)
            {
                if (!string.IsNullOrWhiteSpace(line)) Handle(line);
            }
        }
    }
}
