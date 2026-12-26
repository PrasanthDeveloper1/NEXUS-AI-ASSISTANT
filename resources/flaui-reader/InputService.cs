using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using FlaUI.UIA3;

namespace Nexus.FlaUIReader;

internal static class InputService
{
    private static readonly Dictionary<string, ushort> VkMap = new(StringComparer.OrdinalIgnoreCase)
    {
        ["win"] = 0x5B, ["lwin"] = 0x5B, ["rwin"] = 0x5C, ["windows"] = 0x5B, ["super"] = 0x5B, ["meta"] = 0x5B,
        ["ctrl"] = 0x11, ["control"] = 0x11, ["lctrl"] = 0xA2, ["rctrl"] = 0xA3,
        ["alt"] = 0x12, ["menu"] = 0x12, ["lalt"] = 0xA4, ["ralt"] = 0xA5,
        ["shift"] = 0x10, ["lshift"] = 0xA0, ["rshift"] = 0xA1,
        ["enter"] = 0x0D, ["return"] = 0x0D, ["tab"] = 0x09, ["escape"] = 0x1B, ["esc"] = 0x1B,
        ["space"] = 0x20, ["backspace"] = 0x08, ["back"] = 0x08, ["delete"] = 0x2E, ["del"] = 0x2E,
        ["insert"] = 0x2D, ["ins"] = 0x2D, ["home"] = 0x24, ["end"] = 0x23,
        ["pageup"] = 0x21, ["pgup"] = 0x21, ["pagedown"] = 0x22, ["pgdn"] = 0x22,
        ["left"] = 0x25, ["up"] = 0x26, ["right"] = 0x27, ["down"] = 0x28,
        ["printscreen"] = 0x2C, ["prtsc"] = 0x2C, ["snapshot"] = 0x2C, ["apps"] = 0x5D,
        ["f1"] = 0x70, ["f2"] = 0x71, ["f3"] = 0x72, ["f4"] = 0x73, ["f5"] = 0x74, ["f6"] = 0x75,
        ["f7"] = 0x76, ["f8"] = 0x77, ["f9"] = 0x78, ["f10"] = 0x79, ["f11"] = 0x7A, ["f12"] = 0x7B,
        ["plus"] = 0xBB, ["oem_plus"] = 0xBB, ["equal"] = 0xBB, ["minus"] = 0xBD, ["oem_minus"] = 0xBD,
        ["comma"] = 0xBC, ["oem_comma"] = 0xBC, ["period"] = 0xBE, ["oem_period"] = 0xBE, ["dot"] = 0xBE,
        ["slash"] = 0xBF, ["oem_3"] = 0xC0, ["oem_4"] = 0xDB, ["oem_5"] = 0xDC, ["oem_6"] = 0xDD
    };

    private static bool IsExtendedVk(ushort vk) =>
        vk is 0x5B or 0x5C or 0x25 or 0x26 or 0x27 or 0x28 or 0x21 or 0x22 or 0x23 or 0x24 or 0x2D or 0x2E or 0x2C;

    private static bool IsPasswordAtPoint(UIA3Automation automation, int x, int y)
    {
        try
        {
            var ptEl = automation.FromPoint(new System.Drawing.Point(x, y));
            return ptEl != null && ptEl.Properties.IsPassword.ValueOrDefault;
        }
        catch { return false; }
    }

    private static bool IsFocusedPassword(UIA3Automation automation)
    {
        try
        {
            var foc = automation.FocusedElement();
            return foc != null && foc.Properties.IsPassword.ValueOrDefault;
        }
        catch { return false; }
    }

    public static ushort ParseVk(string token)
    {
        var t = (token ?? "").Trim();
        if (VkMap.TryGetValue(t, out ushort vk)) return vk;
        if (t.Length == 1)
        {
            char u = char.ToUpperInvariant(t[0]);
            if ((u >= 'A' && u <= 'Z') || (u >= '0' && u <= '9')) return u;
            if (u == '+') return 0xBB;
            if (u == '-') return 0xBD;
            if (u == '.') return 0xBE;
            if (u == ',') return 0xBC;
            if (u == '/') return 0xBF;
        }
        return 0;
    }

    public static object Click(UIA3Automation automation, int x, int y, string button, bool dbl)
    {
        if (IsPasswordAtPoint(automation, x, y))
            return new { ok = false, refused = "password", error = "Refused password field" };
        bool right = string.Equals(button, "right", StringComparison.OrdinalIgnoreCase);
        uint dn = right ? NativeWin32.MOUSEEVENTF_RIGHTDOWN : NativeWin32.MOUSEEVENTF_LEFTDOWN;
        uint up = right ? NativeWin32.MOUSEEVENTF_RIGHTUP : NativeWin32.MOUSEEVENTF_LEFTUP;
        NativeWin32.SendMouseAbs(x, y, 0);
        Thread.Sleep(12);
        int clicks = (!right && dbl) ? 2 : 1;
        for (int i = 0; i < clicks; i++)
        {
            NativeWin32.SendMouseAbs(x, y, dn);
            Thread.Sleep(15);
            NativeWin32.SendMouseAbs(x, y, up);
            if (i + 1 < clicks) Thread.Sleep(45);
        }
        return new { ok = true, x, y, button = right ? "right" : (dbl ? "double" : "left") };
    }

    public static object Move(UIA3Automation automation, int x, int y)
    {
        NativeWin32.SendMouseAbs(x, y, 0);
        return new { ok = true, x, y };
    }

    public static object Drag(UIA3Automation automation, int x1, int y1, int x2, int y2, int steps = 10)
    {
        if (IsPasswordAtPoint(automation, x1, y1) || IsPasswordAtPoint(automation, x2, y2))
            return new { ok = false, refused = "password", error = "Refused password field" };
        NativeWin32.SendMouseAbs(x1, y1, 0);
        Thread.Sleep(15);
        NativeWin32.SendMouseAbs(x1, y1, NativeWin32.MOUSEEVENTF_LEFTDOWN);
        int n = Math.Clamp(steps, 4, 24);
        for (int i = 1; i <= n; i++)
        {
            int ix = x1 + (int)Math.Round(((x2 - x1) * i) / (double)n);
            int iy = y1 + (int)Math.Round(((y2 - y1) * i) / (double)n);
            NativeWin32.SendMouseAbs(ix, iy, 0);
            Thread.Sleep(10);
        }
        NativeWin32.SendMouseAbs(x2, y2, NativeWin32.MOUSEEVENTF_LEFTUP);
        return new { ok = true, from = new[] { x1, y1 }, to = new[] { x2, y2 } };
    }

    public static object Scroll(UIA3Automation automation, int x, int y, int deltaY, int deltaX = 0)
    {
        if (x > 0 || y > 0) NativeWin32.SendMouseAbs(x, y, 0);
        if (deltaY != 0)
        {
            NativeWin32.SendMouseAbs(x, y, NativeWin32.MOUSEEVENTF_WHEEL, unchecked((uint)deltaY));
        }
        if (deltaX != 0)
        {
            NativeWin32.SendMouseAbs(x, y, NativeWin32.MOUSEEVENTF_HWHEEL, unchecked((uint)deltaX));
        }
        return new { ok = true, x, y, deltaY, deltaX };
    }

    public static object Text(UIA3Automation automation, string text, bool enter)
    {
        if (IsFocusedPassword(automation))
            return new { ok = false, refused = "password", error = "Refused password field" };
        var src = text ?? "";
        if (src.Length == 0 && !enter)
            return new { ok = true, sent = 0 };

        int sz = Marshal.SizeOf<NativeWin32.INPUT>();
        int totalSent = 0;
        const int maxBatchEvents = 64;
        var batch = new List<NativeWin32.INPUT>(maxBatchEvents);
        string? blockError = null;

        bool FlushBatch()
        {
            if (batch.Count == 0) return true;
            uint sent = NativeWin32.SendInput((uint)batch.Count, batch.ToArray(), sz);
            batch.Clear();
            totalSent += (int)sent;
            if (sent == 0) blockError = "SendInput blocked (UIPI or no active interactive desktop session)";
            return sent > 0;
        }

        bool EnsureRoom(int needed)
        {
            if (batch.Count + needed <= maxBatchEvents) return true;
            if (!FlushBatch()) return false;
            Thread.Sleep(4);
            return true;
        }

        void AddKeyPair(ushort vk, ushort scan, uint baseFlags)
        {
            batch.Add(new NativeWin32.INPUT { type = 1, u = new NativeWin32.INPUTUNION { ki = new NativeWin32.KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = baseFlags } } });
            batch.Add(new NativeWin32.INPUT { type = 1, u = new NativeWin32.INPUTUNION { ki = new NativeWin32.KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = baseFlags | NativeWin32.KEYEVENTF_KEYUP } } });
        }

        for (int i = 0; i < src.Length; i++)
        {
            char c = src[i];
            if (c == '\r') continue;
            if (c == '\n')
            {
                if (!EnsureRoom(2)) return new { ok = false, sent = totalSent, error = blockError };
                AddKeyPair(0x0D, 0, 0);
            }
            else if (char.IsHighSurrogate(c) && i + 1 < src.Length && char.IsLowSurrogate(src[i + 1]))
            {
                if (!EnsureRoom(4)) return new { ok = false, sent = totalSent, error = blockError };
                AddKeyPair(0, c, NativeWin32.KEYEVENTF_UNICODE);
                AddKeyPair(0, src[++i], NativeWin32.KEYEVENTF_UNICODE);
            }
            else
            {
                if (!EnsureRoom(2)) return new { ok = false, sent = totalSent, error = blockError };
                AddKeyPair(0, c, NativeWin32.KEYEVENTF_UNICODE);
            }
        }
        if (enter)
        {
            if (!EnsureRoom(2)) return new { ok = false, sent = totalSent, error = blockError };
            AddKeyPair(0x0D, 0, 0);
        }
        if (!FlushBatch())
            return new { ok = false, sent = totalSent, error = blockError };
        return new { ok = true, sent = totalSent };
    }

    public static object Chord(UIA3Automation automation, string keys, bool allowOnPassword = false)
    {
        if (!allowOnPassword && IsFocusedPassword(automation))
            return new { ok = false, refused = "password", error = "Refused chord on password field" };
        var parts = (keys ?? "").Split(new[] { '+', ' ' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var vks = new List<ushort>();
        foreach (var p in parts)
        {
            var vk = ParseVk(p);
            if (vk == 0) return new { ok = false, error = $"Unknown key token '{p}'" };
            vks.Add(vk);
        }
        if (vks.Count == 0) return new { ok = false, error = "Empty key chord" };

        var seq = new List<NativeWin32.INPUT>();
        foreach (var vk in vks)
        {
            seq.Add(new NativeWin32.INPUT
            {
                type = 1,
                u = new NativeWin32.INPUTUNION { ki = new NativeWin32.KEYBDINPUT { wVk = vk, dwFlags = IsExtendedVk(vk) ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0 } }
            });
        }
        for (int i = vks.Count - 1; i >= 0; i--)
        {
            var vk = vks[i];
            seq.Add(new NativeWin32.INPUT
            {
                type = 1,
                u = new NativeWin32.INPUTUNION { ki = new NativeWin32.KEYBDINPUT { wVk = vk, dwFlags = NativeWin32.KEYEVENTF_KEYUP | (IsExtendedVk(vk) ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0) } }
            });
        }
        int sz = Marshal.SizeOf<NativeWin32.INPUT>();
        uint sent = NativeWin32.SendInput((uint)seq.Count, seq.ToArray(), sz);
        if (sent == 0)
            return new { ok = false, keys, sent, error = "SendInput blocked (no active interactive desktop session)" };
        return new { ok = true, keys, sent };
    }

    public static object CopySelection(UIA3Automation automation)
    {
        if (IsFocusedPassword(automation))
            return new { ok = false, refused = "password", error = "Refused copy on password field" };
        Chord(automation, "ctrl+c");
        Thread.Sleep(70);
        string copied = "";
        var t = new Thread(() =>
        {
            try { if (System.Windows.Forms.Clipboard.ContainsText()) copied = System.Windows.Forms.Clipboard.GetText(); } catch { }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        t.Join(1200);
        return new { ok = true, text = copied };
    }
}
