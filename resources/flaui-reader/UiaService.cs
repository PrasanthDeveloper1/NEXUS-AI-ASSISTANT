using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.UIA3;

namespace Nexus.FlaUIReader;

internal static class UiaService
{
    public static object HandleFg()
    {
        var fg = NativeWin32.GetForegroundWindow();
        if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
        NativeWin32.GetWindowThreadProcessId(fg, out uint pid);
        NativeWin32.GetWindowRect(fg, out var r);
        NativeWin32.GetCursorPos(out var cur);
        return new
        {
            ok = true,
            hwnd = fg.ToInt64(),
            pid,
            process = NativeWin32.GetProcessName(pid),
            title = NativeWin32.GetTitle(fg),
            minimized = NativeWin32.IsIconic(fg),
            maximized = NativeWin32.IsZoomed(fg),
            rect = new { l = r.Left, t = r.Top, r = r.Right, b = r.Bottom, w = r.Right - r.Left, h = r.Bottom - r.Top },
            cursor = new[] { cur.X, cur.Y }
        };
    }

    public static object HandleWinList(long ignorePid)
    {
        var list = new List<object>();
        NativeWin32.EnumWindows((hWnd, _) =>
        {
            if (!NativeWin32.IsWindowVisible(hWnd) || NativeWin32.IsCloaked(hWnd)) return true;
            NativeWin32.GetWindowThreadProcessId(hWnd, out uint pid);
            if (ignorePid > 0 && pid == (uint)ignorePid) return true;
            var title = NativeWin32.GetTitle(hWnd);
            if (string.IsNullOrWhiteSpace(title)) return true;
            if (!NativeWin32.GetWindowRect(hWnd, out var r)) return true;
            if (r.Right - r.Left < 40 || r.Bottom - r.Top < 40) return true;
            var proc = NativeWin32.GetProcessName(pid);
            if (string.Equals(proc, "Progman", StringComparison.OrdinalIgnoreCase)) return true;
            list.Add(new
            {
                hwnd = hWnd.ToInt64(),
                pid,
                process = proc,
                title = title.Length > 180 ? title[..180] : title,
                minimized = NativeWin32.IsIconic(hWnd),
                maximized = NativeWin32.IsZoomed(hWnd),
                rect = new { l = r.Left, t = r.Top, r = r.Right, b = r.Bottom, w = r.Right - r.Left, h = r.Bottom - r.Top }
            });
            return true;
        }, IntPtr.Zero);
        return new { ok = true, windows = list };
    }

    public static object HandleWinFind(string? query, string? processName, long ignorePid)
    {
        var q = (query ?? "").Trim();
        var p = (processName ?? "").Trim();
        var matches = new List<object>();
        NativeWin32.EnumWindows((hWnd, _) =>
        {
            if (!NativeWin32.IsWindowVisible(hWnd) || NativeWin32.IsCloaked(hWnd)) return true;
            NativeWin32.GetWindowThreadProcessId(hWnd, out uint pid);
            if (ignorePid > 0 && pid == (uint)ignorePid) return true;
            var title = NativeWin32.GetTitle(hWnd);
            var proc = NativeWin32.GetProcessName(pid);
            if (string.IsNullOrWhiteSpace(title)) return true;
            bool okQ = string.IsNullOrEmpty(q) || title.Contains(q, StringComparison.OrdinalIgnoreCase) || proc.Contains(q, StringComparison.OrdinalIgnoreCase);
            bool okP = string.IsNullOrEmpty(p) || proc.Contains(p, StringComparison.OrdinalIgnoreCase);
            if (!okQ || !okP) return true;
            NativeWin32.GetWindowRect(hWnd, out var r);
            matches.Add(new
            {
                hwnd = hWnd.ToInt64(),
                pid,
                process = proc,
                title,
                minimized = NativeWin32.IsIconic(hWnd),
                rect = new { l = r.Left, t = r.Top, r = r.Right, b = r.Bottom, w = r.Right - r.Left, h = r.Bottom - r.Top }
            });
            return true;
        }, IntPtr.Zero);
        return new { ok = matches.Count > 0, windows = matches };
    }

    public static object HandleWinActivate(long hwnd, string? query)
    {
        IntPtr target = hwnd > 0 ? new IntPtr(hwnd) : IntPtr.Zero;
        if (target == IntPtr.Zero && !string.IsNullOrWhiteSpace(query))
        {
            NativeWin32.EnumWindows((hWnd, _) =>
            {
                if (!NativeWin32.IsWindowVisible(hWnd) || NativeWin32.IsCloaked(hWnd)) return true;
                var title = NativeWin32.GetTitle(hWnd);
                NativeWin32.GetWindowThreadProcessId(hWnd, out uint pid);
                var proc = NativeWin32.GetProcessName(pid);
                if (title.Contains(query, StringComparison.OrdinalIgnoreCase) || proc.Contains(query, StringComparison.OrdinalIgnoreCase))
                {
                    target = hWnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }
        if (target == IntPtr.Zero) return new { ok = false, error = "Target window not found" };
        bool ok = NativeWin32.ActivateWindow(target);
        return new { ok, hwnd = target.ToInt64(), title = NativeWin32.GetTitle(target) };
    }

    public static object HandleWinClose(long hwnd)
    {
        var target = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        if (target == IntPtr.Zero) return new { ok = false, error = "No target window" };
        NativeWin32.GetWindowThreadProcessId(target, out uint pid);
        var proc = NativeWin32.GetProcessName(pid);
        if (string.Equals(proc, "explorer", StringComparison.OrdinalIgnoreCase) && string.IsNullOrWhiteSpace(NativeWin32.GetTitle(target)))
            return new { ok = false, error = "Refused closing empty desktop shell window" };
        bool posted = NativeWin32.PostMessageW(target, NativeWin32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        return new { ok = posted, hwnd = target.ToInt64(), process = proc, title = NativeWin32.GetTitle(target) };
    }

    public static object HandleWinSnap(string layout, long hwnd = 0)
    {
        var fg = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        var mon = fg != IntPtr.Zero ? NativeWin32.GetWorkAreaForWindow(fg) : new NativeWin32.MONITORINFOEXW();
        if (fg == IntPtr.Zero)
        {
            NativeWin32.SystemParametersInfoW(NativeWin32.SPI_GETWORKAREA, 0, out mon.rcWork, 0);
        }
        var wa = mon.rcWork;
        int ww = Math.Max(400, wa.Right - wa.Left);
        int wh = Math.Max(300, wa.Bottom - wa.Top);
        var mode = (layout ?? "left").Trim().ToLowerInvariant();

        if (mode == "maximize")
        {
            if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
            NativeWin32.ShowWindow(fg, NativeWin32.SW_MAXIMIZE);
            return new { ok = true, layout = mode, count = 1 };
        }
        if (mode == "minimize")
        {
            if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
            NativeWin32.ShowWindow(fg, NativeWin32.SW_MINIMIZE);
            return new { ok = true, layout = mode, count = 1 };
        }
        if (mode == "restore")
        {
            if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
            NativeWin32.ShowWindow(fg, NativeWin32.SW_RESTORE);
            return new { ok = true, layout = mode, count = 1 };
        }

        if (mode is "move-monitor-left" or "move-monitor-right" or "monitor-left" or "monitor-right")
        {
            if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
            var monitors = NativeWin32.GetMonitors();
            if (monitors.Count < 2) return new { ok = false, error = "Only one monitor detected" };
            int curIdx = monitors.FindIndex(m => string.Equals(m.szDevice, mon.szDevice, StringComparison.OrdinalIgnoreCase));
            if (curIdx < 0) curIdx = 0;
            bool goLeft = mode.Contains("left");
            int nextIdx = Math.Clamp(curIdx + (goLeft ? -1 : 1), 0, monitors.Count - 1);
            if (nextIdx == curIdx) return new { ok = true, layout = mode, note = "Window is already on edge monitor" };
            var dst = monitors[nextIdx].rcWork;
            bool wasMax = NativeWin32.IsZoomed(fg);
            NativeWin32.ShowWindow(fg, NativeWin32.SW_RESTORE);
            NativeWin32.GetWindowRect(fg, out var curRect);
            int curW = Math.Clamp(curRect.Right - curRect.Left, 400, dst.Right - dst.Left);
            int curH = Math.Clamp(curRect.Bottom - curRect.Top, 300, dst.Bottom - dst.Top);
            NativeWin32.SetWindowPos(fg, IntPtr.Zero, dst.Left + 40, dst.Top + 40, curW, curH, NativeWin32.SWP_NOZORDER | NativeWin32.SWP_NOACTIVATE);
            if (wasMax) NativeWin32.ShowWindow(fg, NativeWin32.SW_MAXIMIZE);
            return new { ok = true, layout = mode, monitorIndex = nextIdx, device = monitors[nextIdx].szDevice };
        }

        if (mode is "left" or "right" or "top-left" or "top-right" or "bottom-left" or "bottom-right")
        {
            if (fg == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
            NativeWin32.ShowWindow(fg, NativeWin32.SW_RESTORE);
            int halfW = ww / 2;
            int halfH = wh / 2;
            int x = mode.Contains("right") ? wa.Left + halfW : wa.Left;
            int y = mode.Contains("bottom") ? wa.Top + halfH : wa.Top;
            int w = mode.Contains("right") ? ww - halfW : halfW;
            int h = (mode is "left" or "right") ? wh : (mode.Contains("bottom") ? wh - halfH : halfH);
            NativeWin32.SetWindowPos(fg, IntPtr.Zero, x, y, w, h, NativeWin32.SWP_NOZORDER | NativeWin32.SWP_NOACTIVATE);
            return new { ok = true, layout = mode, count = 1, rect = new { x, y, w, h } };
        }

        // Workspace layouts (coding / study / research)
        var wins = new List<IntPtr>();
        var ownPid = (uint)Environment.ProcessId;
        NativeWin32.EnumWindows((hWnd, _) =>
        {
            if (!NativeWin32.IsWindowVisible(hWnd) || NativeWin32.IsIconic(hWnd) || NativeWin32.IsCloaked(hWnd)) return true;
            NativeWin32.GetWindowThreadProcessId(hWnd, out uint pid);
            if (pid == ownPid) return true;
            if (string.IsNullOrWhiteSpace(NativeWin32.GetTitle(hWnd))) return true;
            NativeWin32.GetWindowRect(hWnd, out var r);
            if (r.Right - r.Left < 180 || r.Bottom - r.Top < 120) return true;
            var proc = NativeWin32.GetProcessName(pid);
            if (string.Equals(proc, "NEXUS", StringComparison.OrdinalIgnoreCase)) return true;
            wins.Add(hWnd);
            return wins.Count < 2;
        }, IntPtr.Zero);
        if (wins.Count == 0) return new { ok = false, error = "No user windows to arrange" };
        int splitX = mode == "coding" ? (int)Math.Round(ww * 0.62) : ww / 2;
        NativeWin32.ShowWindow(wins[0], NativeWin32.SW_RESTORE);
        NativeWin32.SetWindowPos(wins[0], IntPtr.Zero, wa.Left, wa.Top, wins.Count == 1 ? ww : splitX, wh, NativeWin32.SWP_NOZORDER | NativeWin32.SWP_NOACTIVATE);
        if (wins.Count > 1)
        {
            NativeWin32.ShowWindow(wins[1], NativeWin32.SW_RESTORE);
            NativeWin32.SetWindowPos(wins[1], IntPtr.Zero, wa.Left + splitX, wa.Top, ww - splitX, wh, NativeWin32.SWP_NOZORDER | NativeWin32.SWP_NOACTIVATE);
        }
        return new { ok = true, layout = mode, count = wins.Count };
    }

    public static object HandleUiaList(UIA3Automation automation, long hwnd)
    {
        var targetHwnd = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        if (targetHwnd == IntPtr.Zero) return new { ok = false, error = "No foreground window", elements = Array.Empty<object>() };
        var root = automation.FromHandle(targetHwnd);
        var winRect = root.BoundingRectangle;
        var output = new List<object>();
        foreach (var element in root.FindAllDescendants())
        {
            if (output.Count >= 160) break;
            try
            {
                var rect = element.BoundingRectangle;
                if (rect.IsEmpty || rect.Width <= 4 || rect.Height <= 4) continue;
                if (!winRect.IsEmpty)
                {
                    var cx = rect.Left + rect.Width / 2.0;
                    var cy = rect.Top + rect.Height / 2.0;
                    if (cx < winRect.Left - 8 || cx > winRect.Right + 8 || cy < winRect.Top - 8 || cy > winRect.Bottom + 8) continue;
                }
                bool offscreen = false;
                try { offscreen = element.Properties.IsOffscreen.ValueOrDefault; } catch { }
                if (offscreen) continue;
                var type = element.ControlType.ToString();
                var name = element.Name ?? "";
                if (string.IsNullOrWhiteSpace(name) && type is not ("Edit" or "Button" or "ComboBox" or "CheckBox" or "RadioButton" or "ListItem" or "TabItem" or "MenuItem" or "Document" or "Hyperlink" or "TreeItem")) continue;
                output.Add(new
                {
                    id = output.Count + 1,
                    name = name.Length > 180 ? name[..180] : name,
                    type,
                    automationId = element.AutomationId ?? "",
                    isPassword = element.Properties.IsPassword.ValueOrDefault,
                    rect = new { x = (int)Math.Round((double)rect.Left), y = (int)Math.Round((double)rect.Top), w = (int)Math.Round((double)rect.Width), h = (int)Math.Round((double)rect.Height), width = (int)Math.Round((double)rect.Width), height = (int)Math.Round((double)rect.Height) }
                });
            }
            catch { }
        }
        return new { ok = true, hwnd = targetHwnd.ToInt64(), elements = output };
    }

    public static object HandleUiaFromPoint(UIA3Automation automation, int x, int y)
    {
        var el = automation.FromPoint(new System.Drawing.Point(x, y));
        if (el == null) return new { ok = false, error = "No UIA element at point" };
        var r = el.BoundingRectangle;
        return new
        {
            ok = true,
            name = el.Name ?? "",
            type = el.ControlType.ToString(),
            automationId = el.AutomationId ?? "",
            isPassword = el.Properties.IsPassword.ValueOrDefault,
            rect = new { x = (int)Math.Round((double)r.Left), y = (int)Math.Round((double)r.Top), w = (int)Math.Round((double)r.Width), h = (int)Math.Round((double)r.Height) }
        };
    }

    public static object HandleUiaFind(UIA3Automation automation, long hwnd, string? name, string? automationId, string? controlType)
    {
        var targetHwnd = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        if (targetHwnd == IntPtr.Zero) return new { ok = false, error = "No window handle" };
        var root = automation.FromHandle(targetHwnd);
        var hits = new List<object>();
        foreach (var el in root.FindAllDescendants())
        {
            if (hits.Count >= 25) break;
            try
            {
                var n = el.Name ?? "";
                var aid = el.AutomationId ?? "";
                var ct = el.ControlType.ToString();
                if (!string.IsNullOrWhiteSpace(name) && !n.Contains(name, StringComparison.OrdinalIgnoreCase)) continue;
                if (!string.IsNullOrWhiteSpace(automationId) && !string.Equals(aid, automationId, StringComparison.OrdinalIgnoreCase)) continue;
                if (!string.IsNullOrWhiteSpace(controlType) && !string.Equals(ct, controlType, StringComparison.OrdinalIgnoreCase)) continue;
                var r = el.BoundingRectangle;
                hits.Add(new { name = n, type = ct, automationId = aid, isPassword = el.Properties.IsPassword.ValueOrDefault, rect = new { x = (int)Math.Round((double)r.Left), y = (int)Math.Round((double)r.Top), w = (int)Math.Round((double)r.Width), h = (int)Math.Round((double)r.Height) } });
            }
            catch { }
        }
        return new { ok = hits.Count > 0, elements = hits };
    }

    public static object HandleUiaText(UIA3Automation automation, long hwnd, bool selectionOnly = false)
    {
        var targetHwnd = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        AutomationElement? el = null;
        try { el = automation.FocusedElement(); } catch { }
        if (el == null && targetHwnd != IntPtr.Zero) el = automation.FromHandle(targetHwnd);
        if (el == null) return new { ok = false, error = "No focused/target element" };
        if (el.Properties.IsPassword.ValueOrDefault) return new { ok = false, refused = "password", error = "Refused password field" };
        if (el.Patterns.Text.IsSupported)
        {
            var tp = el.Patterns.Text.Pattern;
            if (selectionOnly)
            {
                var sel = tp.GetSelection();
                var joined = string.Join("\n", sel.Select(s => s.GetText(-1)));
                return new { ok = true, text = joined };
            }
            return new { ok = true, text = tp.DocumentRange.GetText(16000) };
        }
        if (!selectionOnly && el.Patterns.Value.IsSupported)
        {
            return new { ok = true, text = el.Patterns.Value.Pattern.Value.ValueOrDefault ?? "" };
        }
        return new { ok = true, text = el.Name ?? "" };
    }

    public static object HandleUiaAct(UIA3Automation automation, long hwnd, string action, string? automationId, string? name, string? value)
    {
        var targetHwnd = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        if (targetHwnd == IntPtr.Zero) return new { ok = false, error = "No window handle" };
        var root = automation.FromHandle(targetHwnd);
        AutomationElement? target = null;
        if (!string.IsNullOrWhiteSpace(automationId))
        {
            target = root.FindFirstDescendant(cf => cf.ByAutomationId(automationId));
        }
        if (target == null && !string.IsNullOrWhiteSpace(name))
        {
            target = root.FindFirstDescendant(cf => cf.ByName(name));
            if (target == null)
            {
                foreach (var el in root.FindAllDescendants())
                {
                    try
                    {
                        if ((el.Name ?? "").Contains(name, StringComparison.OrdinalIgnoreCase)) { target = el; break; }
                    }
                    catch { }
                }
            }
        }
        if (target == null) return new { ok = false, error = "Target UIA control not found" };
        if (target.Properties.IsPassword.ValueOrDefault) return new { ok = false, error = "Refused password field" };

        if (string.Equals(action, "toggle", StringComparison.OrdinalIgnoreCase) && target.Patterns.Toggle.IsSupported)
        {
            target.Patterns.Toggle.Pattern.Toggle();
            return new { ok = true, acted = "toggle", name = target.Name ?? "", state = target.Patterns.Toggle.Pattern.ToggleState.ValueOrDefault.ToString() };
        }
        if (string.Equals(action, "select", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(value))
        {
            if (target.Patterns.ExpandCollapse.IsSupported) target.Patterns.ExpandCollapse.Pattern.Expand();
            var item = target.FindFirstDescendant(cf => cf.ByName(value)) ?? root.FindFirstDescendant(cf => cf.ByName(value));
            if (item != null && item.Patterns.SelectionItem.IsSupported)
            {
                item.Patterns.SelectionItem.Pattern.Select();
                return new { ok = true, acted = "select", name = item.Name ?? value };
            }
        }
        if (target.Patterns.Invoke.IsSupported)
        {
            target.Patterns.Invoke.Pattern.Invoke();
            return new { ok = true, acted = "invoke", name = target.Name ?? "" };
        }
        if (target.Patterns.Toggle.IsSupported)
        {
            target.Patterns.Toggle.Pattern.Toggle();
            return new { ok = true, acted = "toggle", name = target.Name ?? "" };
        }
        if (target.Patterns.SelectionItem.IsSupported)
        {
            target.Patterns.SelectionItem.Pattern.Select();
            return new { ok = true, acted = "select", name = target.Name ?? "" };
        }
        return new { ok = false, error = "No supported UIA invoke/toggle/select pattern on control" };
    }

    public static object HandleAppInspect(UIA3Automation automation, long hwnd)
    {
        var targetHwnd = hwnd > 0 ? new IntPtr(hwnd) : NativeWin32.GetForegroundWindow();
        if (targetHwnd == IntPtr.Zero) return new { ok = false, error = "No foreground window" };
        NativeWin32.GetWindowThreadProcessId(targetHwnd, out uint pid);
        var proc = NativeWin32.GetProcessName(pid);
        var root = automation.FromHandle(targetHwnd);
        var controls = new List<object>();
        foreach (var el in root.FindAllDescendants())
        {
            if (controls.Count >= 80) break;
            try
            {
                var ct = el.ControlType;
                if (ct is not (ControlType.MenuItem or ControlType.Button or ControlType.TabItem or ControlType.SplitButton or ControlType.MenuBar)) continue;
                var name = (el.Name ?? "").Trim();
                if (string.IsNullOrEmpty(name)) continue;
                var accKey = el.Properties.AcceleratorKey.ValueOrDefault ?? "";
                var accessKey = el.Properties.AccessKey.ValueOrDefault ?? "";
                controls.Add(new
                {
                    name = name.Length > 80 ? name[..80] : name,
                    type = ct.ToString(),
                    automationId = el.AutomationId ?? "",
                    acceleratorKey = accKey,
                    accessKey
                });
            }
            catch { }
        }
        return new { ok = true, hwnd = targetHwnd.ToInt64(), process = proc, title = NativeWin32.GetTitle(targetHwnd), controls };
    }

    public static object HandleScreenCapture(string? destPath = null)
    {
        try
        {
            var bounds = System.Windows.Forms.SystemInformation.VirtualScreen;
            string outPath = string.IsNullOrWhiteSpace(destPath)
                ? Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.MyPictures),
                    "Screenshots",
                    $"NEXUS_{DateTime.Now:yyyyMMdd_HHmmss}.png")
                : destPath.Trim();
            Directory.CreateDirectory(Path.GetDirectoryName(outPath)!);
            using var bmp = new System.Drawing.Bitmap(bounds.Width, bounds.Height);
            using var g = System.Drawing.Graphics.FromImage(bmp);
            g.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size);
            bmp.Save(outPath, System.Drawing.Imaging.ImageFormat.Png);
            return new { ok = true, path = outPath, width = bounds.Width, height = bounds.Height };
        }
        catch (Exception ex)
        {
            return new { ok = false, error = ex.Message };
        }
    }
}
