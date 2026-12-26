using System;
using System.Collections.Generic;
using Microsoft.Win32;
using FlaUI.UIA3;

namespace Nexus.FlaUIReader;

internal static class VirtualDesktopService
{
    public static object Execute(UIA3Automation automation, string action, string? name = null)
    {
        var act = (action ?? "list").Trim().ToLowerInvariant();
        if (act == "list")
        {
            var desktops = ReadDesktopNamesFromRegistry();
            return new { ok = true, count = desktops.Count, desktops };
        }
        if (act == "create")
        {
            var r = InputService.Chord(automation, "win+ctrl+d", allowOnPassword: true);
            Thread.Sleep(250);
            if (!string.IsNullOrWhiteSpace(name)) RenameCurrentDesktop(name.Trim());
            return new { ok = true, action = "create", name = name ?? "", chord = r };
        }
        if (act == "next")
        {
            var r = InputService.Chord(automation, "win+ctrl+right", allowOnPassword: true);
            return new { ok = true, action = "next", chord = r };
        }
        if (act == "prev" || act == "previous")
        {
            var r = InputService.Chord(automation, "win+ctrl+left", allowOnPassword: true);
            return new { ok = true, action = "prev", chord = r };
        }
        if (act == "close")
        {
            var r = InputService.Chord(automation, "win+ctrl+f4", allowOnPassword: true);
            return new { ok = true, action = "close", chord = r };
        }
        if (act == "rename")
        {
            if (string.IsNullOrWhiteSpace(name)) return new { ok = false, error = "Desktop name required" };
            var okRename = RenameCurrentDesktop(name.Trim());
            return new { ok = okRename, action = "rename", name = name.Trim() };
        }
        return new { ok = false, error = $"Unknown virtual desktop action: {action}" };
    }

    private static List<object> ReadDesktopNamesFromRegistry()
    {
        var list = new List<object>();
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops");
            var currentBytes = root?.GetValue("CurrentVirtualDesktop") as byte[];
            var curGuid = currentBytes is { Length: 16 } ? new Guid(currentBytes) : Guid.Empty;
            var allIds = root?.GetValue("VirtualDesktopIDs") as byte[];
            int count = allIds != null ? allIds.Length / 16 : 0;
            using var desksKey = root?.OpenSubKey("Desktops");
            for (int i = 0; i < count; i++)
            {
                var slice = new byte[16];
                Array.Copy(allIds!, i * 16, slice, 0, 16);
                var g = new Guid(slice);
                string keyName = "{" + g.ToString().ToUpperInvariant() + "}";
                string? label = desksKey?.OpenSubKey(keyName)?.GetValue("Name")?.ToString();
                list.Add(new
                {
                    index = i + 1,
                    id = keyName,
                    name = string.IsNullOrWhiteSpace(label) ? $"Desktop {i + 1}" : label,
                    isCurrent = g == curGuid
                });
            }
            if (list.Count == 0) list.Add(new { index = 1, id = "", name = "Desktop 1", isCurrent = true });
        }
        catch { }
        return list;
    }

    private static bool RenameCurrentDesktop(string newName)
    {
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops", writable: false);
            var currentBytes = root?.GetValue("CurrentVirtualDesktop") as byte[];
            if (currentBytes is not { Length: 16 }) return false;
            var g = new Guid(currentBytes);
            string keyPath = $@"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops\Desktops\{{{g.ToString().ToUpperInvariant()}}}";
            using var deskKey = Registry.CurrentUser.CreateSubKey(keyPath);
            deskKey.SetValue("Name", newName, RegistryValueKind.String);
            return true;
        }
        catch { return false; }
    }
}
