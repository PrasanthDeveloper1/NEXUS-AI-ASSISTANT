using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using LibreHardwareMonitor.Hardware;
using Microsoft.Win32;
using Windows.Devices.Enumeration;
using Windows.Devices.Radios;
using Windows.Media.Audio;

namespace Nexus.FlaUIReader;

#region Core Audio COM Interop
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
internal class MMDeviceEnumeratorCom { }

internal enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
internal enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(EDataFlow dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
    [PreserveSig] int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppEndpoint);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out uint pcDevices);
    [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    [PreserveSig] int OpenPropertyStore(uint stgmAccess, out IntPtr ppProperties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    [PreserveSig] int GetState(out uint pdwState);
}

[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
internal class CPolicyConfigClient { }

[ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IPolicyConfig
{
    [PreserveSig] int GetMixFormat(string pszDeviceName, IntPtr ppFormat);
    [PreserveSig] int GetDeviceFormat(string pszDeviceName, bool bDefault, IntPtr ppFormat);
    [PreserveSig] int ResetDeviceFormat(string pszDeviceName);
    [PreserveSig] int SetDeviceFormat(string pszDeviceName, IntPtr pEndpointFormat, IntPtr mixFormat);
    [PreserveSig] int GetProcessingPeriod(string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
    [PreserveSig] int SetProcessingPeriod(string pszDeviceName, IntPtr pmftPeriod);
    [PreserveSig] int GetShareMode(string pszDeviceName, IntPtr pMode);
    [PreserveSig] int SetShareMode(string pszDeviceName, IntPtr mode);
    [PreserveSig] int GetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
    [PreserveSig] int SetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string wszDeviceId, ERole eRole);
    [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string wszDeviceId, bool bVisible);
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioEndpointVolume
{
    [PreserveSig] int RegisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int GetChannelCount(out uint pnChannelCount);
    [PreserveSig] int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
    [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
    [PreserveSig] int GetMasterVolumeLevel(out float pfLevelDB);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
    [PreserveSig] int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
    [PreserveSig] int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionManager2
{
    [PreserveSig] int GetAudioSessionControl(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr SessionControl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr AudioVolume);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionEnumerator
{
    [PreserveSig] int GetCount(out int SessionCount);
    [PreserveSig] int GetSession(int SessionIndex, out IAudioSessionControl SessionControl);
}

[ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionControl
{
    [PreserveSig] int GetState(out int pRetVal);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    [PreserveSig] int GetGroupingParam(out Guid pRetVal);
    [PreserveSig] int SetGroupingParam(ref Guid Override, ref Guid EventContext);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr NewNotification);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr NewNotification);
}

[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionControl2 : IAudioSessionControl
{
    new int GetState(out int pRetVal);
    new int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    new int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    new int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    new int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    new int GetGroupingParam(out Guid pRetVal);
    new int SetGroupingParam(ref Guid Override, ref Guid EventContext);
    new int RegisterAudioSessionNotification(IntPtr NewNotification);
    new int UnregisterAudioSessionNotification(IntPtr NewNotification);
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int GetProcessId(out uint pRetVal);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
}

[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISimpleAudioVolume
{
    [PreserveSig] int SetMasterVolume(float fLevel, ref Guid EventContext);
    [PreserveSig] int GetMasterVolume(out float pfLevel);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid EventContext);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}
#endregion

internal static class SystemService
{
    private static readonly int[] DpiScaleTable = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };

    public static object HandleGpu()
    {
        var gpus = new List<object>();
        try
        {
            using var classKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}");
            if (classKey != null)
            {
                foreach (var subName in classKey.GetSubKeyNames())
                {
                    if (!int.TryParse(subName, out _)) continue;
                    try
                    {
                        using var sub = classKey.OpenSubKey(subName);
                        if (sub == null) continue;
                        var name = (sub.GetValue("DriverDesc") ?? sub.GetValue("HardwareInformation.AdapterString"))?.ToString()?.Trim() ?? "";
                        if (string.IsNullOrEmpty(name)) continue;
                        long vramBytes = 0;
                        var qw = sub.GetValue("HardwareInformation.qwMemorySize");
                        if (qw is long l) vramBytes = l;
                        else if (qw is int i) vramBytes = i;
                        else if (qw is byte[] b && b.Length >= 8) vramBytes = BitConverter.ToInt64(b, 0);
                        else
                        {
                            var dw = sub.GetValue("HardwareInformation.MemorySize");
                            if (dw is int di && di > 0) vramBytes = di;
                            else if (dw is byte[] db && db.Length >= 4) vramBytes = BitConverter.ToUInt32(db, 0);
                        }
                        var vramMB = vramBytes > 0 ? (int)Math.Round(vramBytes / (1024.0 * 1024.0)) : 0;
                        gpus.Add(new { name, dedicatedVramMB = vramMB });
                    }
                    catch { }
                }
            }
        }
        catch { }

        var liveNvidia = new List<object>();
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "nvidia-smi",
                Arguments = "--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits",
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using var p = Process.Start(psi);
            if (p != null)
            {
                string stdout = p.StandardOutput.ReadToEnd();
                p.WaitForExit(2000);
                foreach (var rawLine in stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                {
                    var parts = rawLine.Split(',').Select(s => s.Trim()).ToArray();
                    if (parts.Length >= 5)
                    {
                        int.TryParse(parts[1], out int tempC);
                        int.TryParse(parts[2], out int utilPct);
                        int.TryParse(parts[3], out int memUsedMB);
                        int.TryParse(parts[4], out int memTotalMB);
                        liveNvidia.Add(new { name = parts[0], tempC, utilizationPct = utilPct, memUsedMB, memTotalMB });
                    }
                }
            }
        }
        catch { }

        return new { ok = true, gpus, liveNvidia };
    }

    public static object HandleCpuTemp()
    {
        try
        {
            var comp = new Computer { IsCpuEnabled = true };
            comp.Open();
            try
            {
                var readings = new List<object>();
                foreach (var hw in comp.Hardware)
                {
                    hw.Update();
                    if (hw.HardwareType != HardwareType.Cpu) continue;
                    foreach (var s in hw.Sensors)
                    {
                        if (s.SensorType == SensorType.Temperature && s.Value.HasValue)
                        {
                            readings.Add(new { cpu = hw.Name, sensor = s.Name, tempC = Math.Round(s.Value.Value, 1) });
                        }
                    }
                }
                if (readings.Count > 0) return new { ok = true, temps = readings };
                return new { ok = false, adminRequired = true, error = "No CPU temperature sensors exposed without Administrator hardware driver access" };
            }
            finally { comp.Close(); }
        }
        catch (Exception ex)
        {
            return new { ok = false, adminRequired = true, error = ex.Message };
        }
    }

    public static object HandleTheme(string mode)
    {
        const string keyPath = @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
        using var key = Registry.CurrentUser.CreateSubKey(keyPath);
        int curApps = Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1));
        int curSys = Convert.ToInt32(key.GetValue("SystemUsesLightTheme", curApps));
        var previous = curApps == 1 ? "light" : "dark";
        if (string.Equals(mode, "get", StringComparison.OrdinalIgnoreCase))
            return new { ok = true, mode = previous, appsLight = curApps == 1, systemLight = curSys == 1 };
        int nextVal = string.Equals(mode, "light", StringComparison.OrdinalIgnoreCase) ? 1 : 0;
        key.SetValue("AppsUseLightTheme", nextVal, RegistryValueKind.DWord);
        key.SetValue("SystemUsesLightTheme", nextVal, RegistryValueKind.DWord);
        try { NativeWin32.SendMessageTimeoutW(new IntPtr(0xFFFF), NativeWin32.WM_SETTINGCHANGE, UIntPtr.Zero, "ImmersiveColorSet", NativeWin32.SMTO_ABORTIFHUNG, 1500, out _); } catch { }
        return new { ok = true, previous, previousSystemLight = curSys == 1, mode = nextVal == 1 ? "light" : "dark" };
    }

    public static object HandleAudio(string action, int? volume, string flowName)
    {
        IMMDeviceEnumerator? enumerator = null;
        IMMDevice? device = null;
        IAudioEndpointVolume? epVol = null;
        try
        {
            var flow = string.Equals(flowName, "capture", StringComparison.OrdinalIgnoreCase) ? EDataFlow.eCapture : EDataFlow.eRender;
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            int hr = enumerator.GetDefaultAudioEndpoint(flow, ERole.eMultimedia, out device);
            if (hr != 0 || device == null) return new { ok = false, error = "No default audio endpoint found (hr=" + hr + ")" };
            var iid = typeof(IAudioEndpointVolume).GUID;
            hr = device.Activate(ref iid, 23, IntPtr.Zero, out var obj);
            epVol = obj as IAudioEndpointVolume;
            if (hr != 0 || epVol == null) return new { ok = false, error = "Could not activate audio endpoint (hr=" + hr + ")" };

            epVol.GetMasterVolumeLevelScalar(out float prevScalar);
            epVol.GetMute(out bool prevMuted);
            int prevPct = (int)Math.Round(prevScalar * 100f);

            var guid = Guid.Empty;
            if (string.Equals(action, "set", StringComparison.OrdinalIgnoreCase) && volume.HasValue)
            {
                float target = Math.Clamp(volume.Value, 0, 100) / 100f;
                epVol.SetMasterVolumeLevelScalar(target, ref guid);
                if (target > 0f && prevMuted) epVol.SetMute(false, ref guid);
            }
            else if (string.Equals(action, "mute", StringComparison.OrdinalIgnoreCase)) epVol.SetMute(true, ref guid);
            else if (string.Equals(action, "unmute", StringComparison.OrdinalIgnoreCase)) epVol.SetMute(false, ref guid);

            epVol.GetMasterVolumeLevelScalar(out float nowScalar);
            epVol.GetMute(out bool nowMuted);
            return new { ok = true, previousVolume = prevPct, previousMuted = prevMuted, volume = (int)Math.Round(nowScalar * 100f), muted = nowMuted, flow = flowName };
        }
        finally
        {
            if (epVol != null) Marshal.ReleaseComObject(epVol);
            if (device != null) Marshal.ReleaseComObject(device);
            if (enumerator != null) Marshal.ReleaseComObject(enumerator);
        }
    }

    public static object HandleAppAudio(string action, string? targetApp, int? volume)
    {
        IMMDeviceEnumerator? enumerator = null;
        IMMDevice? device = null;
        IAudioSessionManager2? mgr = null;
        IAudioSessionEnumerator? sessionEnum = null;
        try
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            if (enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out device) != 0 || device == null)
                return new { ok = false, error = "No default playback endpoint" };
            var iid = typeof(IAudioSessionManager2).GUID;
            if (device.Activate(ref iid, 23, IntPtr.Zero, out var obj) != 0 || obj is not IAudioSessionManager2 sessionMgr)
                return new { ok = false, error = "IAudioSessionManager2 unavailable" };
            mgr = sessionMgr;
            mgr.GetSessionEnumerator(out sessionEnum);
            sessionEnum.GetCount(out int count);

            var sessions = new List<object>();
            var touched = new List<object>();
            var needle = (targetApp ?? "").Trim();
            var act = (action ?? "list").Trim().ToLowerInvariant();
            var g = Guid.Empty;

            for (int i = 0; i < count; i++)
            {
                if (sessionEnum.GetSession(i, out var ctrl) != 0 || ctrl == null) continue;
                try
                {
                    if (ctrl is not IAudioSessionControl2 ctrl2) continue;
                    if (ctrl2.IsSystemSoundsSession() == 0) continue;
                    ctrl2.GetProcessId(out uint pid);
                    if (pid == 0) continue;
                    string proc = NativeWin32.GetProcessName(pid);
                    if (string.IsNullOrWhiteSpace(proc)) continue;
                    if (ctrl2 is not ISimpleAudioVolume sav) continue;
                    sav.GetMasterVolume(out float curVol);
                    sav.GetMute(out bool curMute);
                    int curPct = (int)Math.Round(curVol * 100f);

                    sessions.Add(new { pid, process = proc, volume = curPct, muted = curMute });

                    if (act != "list" && !string.IsNullOrEmpty(needle) && proc.Contains(needle, StringComparison.OrdinalIgnoreCase))
                    {
                        if (act == "set" && volume.HasValue)
                        {
                            float lvl = Math.Clamp(volume.Value, 0, 100) / 100f;
                            sav.SetMasterVolume(lvl, ref g);
                            if (lvl > 0f && curMute) sav.SetMute(false, ref g);
                        }
                        else if (act == "mute") sav.SetMute(true, ref g);
                        else if (act == "unmute") sav.SetMute(false, ref g);
                        sav.GetMasterVolume(out float nv);
                        sav.GetMute(out bool nm);
                        touched.Add(new { pid, process = proc, previousVolume = curPct, previousMuted = curMute, volume = (int)Math.Round(nv * 100f), muted = nm });
                    }
                }
                finally { try { Marshal.ReleaseComObject(ctrl); } catch { } }
            }

            if (act == "list") return new { ok = true, sessions };
            if (touched.Count == 0) return new { ok = false, error = $"No active audio session matching '{needle}'", sessions };
            return new { ok = true, action = act, updated = touched };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        finally
        {
            if (sessionEnum != null) Marshal.ReleaseComObject(sessionEnum);
            if (mgr != null) Marshal.ReleaseComObject(mgr);
            if (device != null) Marshal.ReleaseComObject(device);
            if (enumerator != null) Marshal.ReleaseComObject(enumerator);
        }
    }

    private static string ResolveAudioDeviceName(string deviceId, EDataFlow flow)
    {
        try
        {
            var idx = deviceId.LastIndexOf("}.", StringComparison.Ordinal);
            if (idx >= 0)
            {
                var guidPart = deviceId[(idx + 2)..];
                var branch = flow == EDataFlow.eCapture ? "Capture" : "Render";
                var regPath = $@"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\{branch}\{guidPart}\Properties";
                using var key = Registry.LocalMachine.OpenSubKey(regPath);
                if (key != null)
                {
                    var desc = key.GetValue("{a45c254e-df1c-4efd-8020-67d146a850e0},2")?.ToString()?.Trim() ?? "";
                    var adapter = key.GetValue("{b3f8fa53-0004-438e-9003-51a46e139b25},6")?.ToString()?.Trim() ?? "";
                    if (!string.IsNullOrEmpty(desc) && !string.IsNullOrEmpty(adapter)) return $"{desc} ({adapter})";
                    if (!string.IsNullOrEmpty(desc)) return desc;
                    if (!string.IsNullOrEmpty(adapter)) return adapter;
                }
            }
        }
        catch { }
        return deviceId;
    }

    public static object HandleAudioDevices(string action, string flowName, string? target)
    {
        IMMDeviceEnumerator? enumerator = null;
        IMMDeviceCollection? collection = null;
        IMMDevice? defDevice = null;
        IPolicyConfig? policyConfig = null;
        try
        {
            var flow = string.Equals(flowName, "capture", StringComparison.OrdinalIgnoreCase) ? EDataFlow.eCapture : EDataFlow.eRender;
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            string defaultId = "";
            if (enumerator.GetDefaultAudioEndpoint(flow, ERole.eMultimedia, out defDevice) == 0 && defDevice != null)
            {
                defDevice.GetId(out defaultId);
                defaultId ??= "";
            }
            int hr = enumerator.EnumAudioEndpoints(flow, 1u, out collection);
            if (hr != 0 || collection == null) return new { ok = false, error = "Could not enumerate audio endpoints (hr=" + hr + ")" };
            collection.GetCount(out uint count);

            var list = new List<(string Id, string Name, bool IsDefault)>();
            for (uint i = 0; i < count; i++)
            {
                IMMDevice? dev = null;
                try
                {
                    if (collection.Item(i, out dev) != 0 || dev == null) continue;
                    if (dev.GetId(out string devId) != 0 || string.IsNullOrEmpty(devId)) continue;
                    list.Add((devId, ResolveAudioDeviceName(devId, flow), string.Equals(devId, defaultId, StringComparison.OrdinalIgnoreCase)));
                }
                finally { if (dev != null) Marshal.ReleaseComObject(dev); }
            }

            if (string.Equals(action, "switch", StringComparison.OrdinalIgnoreCase))
            {
                if (string.IsNullOrWhiteSpace(target)) return new { ok = false, error = "Missing target audio device id or name" };
                var t = target.Trim();
                var match = list.FirstOrDefault(d => string.Equals(d.Id, t, StringComparison.OrdinalIgnoreCase));
                if (string.IsNullOrEmpty(match.Id)) match = list.FirstOrDefault(d => d.Name.Contains(t, StringComparison.OrdinalIgnoreCase));
                if (string.IsNullOrEmpty(match.Id))
                    return new { ok = false, error = $"No active {flowName} device matching '{t}'", devices = list.Select(d => new { id = d.Id, name = d.Name, isDefault = d.IsDefault }) };
                var prev = list.FirstOrDefault(d => d.IsDefault);
                policyConfig = (IPolicyConfig)new CPolicyConfigClient();
                int hr1 = policyConfig.SetDefaultEndpoint(match.Id, ERole.eConsole);
                int hr2 = policyConfig.SetDefaultEndpoint(match.Id, ERole.eMultimedia);
                int hr3 = policyConfig.SetDefaultEndpoint(match.Id, ERole.eCommunications);
                if (hr2 != 0 && hr1 != 0) return new { ok = false, error = $"SetDefaultEndpoint failed (hr={hr2}, com={hr3})" };
                return new { ok = true, flow = flow == EDataFlow.eCapture ? "capture" : "render", previousId = prev.Id ?? defaultId, previousName = prev.Name ?? "", currentId = match.Id, currentName = match.Name };
            }
            return new { ok = true, flow = flow == EDataFlow.eCapture ? "capture" : "render", defaultId, devices = list.Select(d => new { id = d.Id, name = d.Name, isDefault = d.IsDefault }) };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        finally
        {
            if (policyConfig != null) Marshal.ReleaseComObject(policyConfig);
            if (defDevice != null) Marshal.ReleaseComObject(defDevice);
            if (collection != null) Marshal.ReleaseComObject(collection);
            if (enumerator != null) Marshal.ReleaseComObject(enumerator);
        }
    }

    public static object HandleSchedule(string action, string? name, string? command, string? taskArgs, string? frequency, string? time, string? description, int daysOfWeek)
    {
        dynamic? service = null;
        dynamic? rootFolder = null;
        dynamic? folder = null;
        try
        {
            var t = Type.GetTypeFromProgID("Schedule.Service");
            if (t == null) return new { ok = false, error = "Windows Task Scheduler COM service unavailable" };
            service = Activator.CreateInstance(t);
            if (service == null) return new { ok = false, error = "Could not instantiate Schedule.Service" };
            service.Connect();
            rootFolder = service.GetFolder("\\");
            try { folder = service.GetFolder("\\NEXUS"); } catch { folder = rootFolder.CreateFolder("NEXUS"); }

            if (string.Equals(action, "list", StringComparison.OrdinalIgnoreCase))
            {
                var tasks = new List<object>();
                dynamic col = folder.GetTasks(0);
                foreach (dynamic item in col)
                {
                    tasks.Add(new { name = (string)(item.Name ?? ""), enabled = (bool)item.Enabled, state = (int)item.State, nextRun = item.NextRunTime.ToString(), lastRun = item.LastRunTime.ToString() });
                }
                return new { ok = true, folder = "\\NEXUS", tasks };
            }

            var cleanName = string.IsNullOrWhiteSpace(name) ? "" : name.Trim();
            if (string.IsNullOrEmpty(cleanName)) return new { ok = false, error = "Task name is required" };
            if (cleanName.IndexOfAny(new[] { '\\', '/', ':', '*', '?', '"', '<', '>', '|' }) >= 0) return new { ok = false, error = "Invalid characters in task name" };
            if (string.Equals(action, "delete", StringComparison.OrdinalIgnoreCase)) { folder.DeleteTask(cleanName, 0); return new { ok = true, deleted = cleanName }; }
            if (string.Equals(action, "create", StringComparison.OrdinalIgnoreCase))
            {
                if (string.IsNullOrWhiteSpace(command)) return new { ok = false, error = "Command path is required" };
                var startDt = DateTime.Today.AddHours(9);
                if (!string.IsNullOrWhiteSpace(time) && TimeSpan.TryParse(time.Trim(), out var parsedTs)) startDt = DateTime.Today.Add(parsedTs);
                if (startDt < DateTime.Now && string.Equals(frequency, "once", StringComparison.OrdinalIgnoreCase)) startDt = startDt.AddDays(1);
                dynamic td = service.NewTask(0);
                td.RegistrationInfo.Description = description ?? "Created by NEXUS assistant";
                td.RegistrationInfo.Author = Environment.UserName;
                td.Settings.Enabled = true;
                td.Settings.StartWhenAvailable = true;
                td.Settings.DisallowStartIfOnBatteries = false;
                td.Settings.StopIfGoingOnBatteries = false;
                var freq = (frequency ?? "daily").Trim().ToLowerInvariant();
                dynamic trigger;
                if (freq == "once") trigger = td.Triggers.Create(1);
                else if (freq == "weekly") { trigger = td.Triggers.Create(3); trigger.WeeksInterval = 1; trigger.DaysOfWeek = daysOfWeek > 0 ? daysOfWeek : 2; }
                else { freq = "daily"; trigger = td.Triggers.Create(2); trigger.DaysInterval = 1; }
                trigger.StartBoundary = startDt.ToString("yyyy-MM-dd'T'HH:mm:ss");
                trigger.Enabled = true;
                dynamic exec = td.Actions.Create(0);
                exec.Path = command.Trim();
                if (!string.IsNullOrWhiteSpace(taskArgs)) exec.Arguments = taskArgs.Trim();
                folder.RegisterTaskDefinition(cleanName, td, 6, null, null, 3);
                return new { ok = true, created = cleanName, folder = "\\NEXUS", frequency = freq, startBoundary = trigger.StartBoundary.ToString(), command = command.Trim() };
            }
            return new { ok = false, error = $"Unknown schedule action: {action}" };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        finally
        {
            if (folder != null) try { Marshal.ReleaseComObject(folder); } catch { }
            if (rootFolder != null) try { Marshal.ReleaseComObject(rootFolder); } catch { }
            if (service != null) try { Marshal.FinalReleaseComObject(service); } catch { }
        }
    }

    public static object HandleDisplayDpi(string action, int? percent)
    {
        try
        {
            if (NativeWin32.GetDisplayConfigBufferSizes(NativeWin32.QDC_ONLY_ACTIVE_PATHS, out uint pathCount, out uint modeCount) != 0)
                return new { ok = false, error = "GetDisplayConfigBufferSizes failed" };
            var paths = new NativeWin32.DISPLAYCONFIG_PATH_INFO[pathCount];
            var modes = new NativeWin32.DISPLAYCONFIG_MODE_INFO[modeCount];
            if (NativeWin32.QueryDisplayConfig(NativeWin32.QDC_ONLY_ACTIVE_PATHS, ref pathCount, paths, ref modeCount, modes, IntPtr.Zero) != 0 || pathCount == 0)
                return new { ok = false, error = "QueryDisplayConfig failed" };

            var src = paths[0].sourceInfo;
            var getPkt = new NativeWin32.DISPLAYCONFIG_SOURCE_DPI_SCALE_GET
            {
                header = new NativeWin32.DISPLAYCONFIG_DEVICE_INFO_HEADER
                {
                    type = -3, // DISPLAYCONFIG_DEVICE_INFO_GET_DPI_SCALE
                    size = (uint)Marshal.SizeOf<NativeWin32.DISPLAYCONFIG_SOURCE_DPI_SCALE_GET>(),
                    adapterId = src.adapterId,
                    id = src.id
                }
            };
            int status = NativeWin32.DisplayConfigGetDeviceInfo(ref getPkt);
            if (status != 0) return new { ok = false, error = $"DisplayConfigGetDeviceInfo failed ({status})" };

            int recIdx = Math.Clamp(-getPkt.minScaleRel, 0, DpiScaleTable.Length - 1);
            int curIdx = Math.Clamp(recIdx + getPkt.curScaleRel, 0, DpiScaleTable.Length - 1);
            int currentPercent = DpiScaleTable[curIdx];
            int recommendedPercent = DpiScaleTable[recIdx];

            if (string.Equals(action, "set", StringComparison.OrdinalIgnoreCase) && percent.HasValue)
            {
                int targetIdx = Array.IndexOf(DpiScaleTable, percent.Value);
                if (targetIdx < 0) return new { ok = false, error = $"Unsupported scaling percentage {percent.Value}%", supported = DpiScaleTable.Take(7) };
                int rel = targetIdx - recIdx;
                rel = Math.Clamp(rel, getPkt.minScaleRel, getPkt.maxScaleRel);
                var setPkt = new NativeWin32.DISPLAYCONFIG_SOURCE_DPI_SCALE_SET
                {
                    header = new NativeWin32.DISPLAYCONFIG_DEVICE_INFO_HEADER
                    {
                        type = -4, // DISPLAYCONFIG_DEVICE_INFO_SET_DPI_SCALE
                        size = (uint)Marshal.SizeOf<NativeWin32.DISPLAYCONFIG_SOURCE_DPI_SCALE_SET>(),
                        adapterId = src.adapterId,
                        id = src.id
                    },
                    scaleRel = rel
                };
                int setStatus = NativeWin32.DisplayConfigSetDeviceInfo(ref setPkt);
                return new { ok = setStatus == 0, previousPercent = currentPercent, percent = DpiScaleTable[Math.Clamp(recIdx + rel, 0, DpiScaleTable.Length - 1)], recommendedPercent, status = setStatus };
            }

            return new { ok = true, percent = currentPercent, recommendedPercent, minPercent = DpiScaleTable[0], maxPercent = DpiScaleTable[Math.Clamp(recIdx + getPkt.maxScaleRel, 0, DpiScaleTable.Length - 1)] };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
    }

    public static object HandleDisplayResolution(string action, int? width, int? height, int? refreshHz)
    {
        try
        {
            var dm = new NativeWin32.DEVMODEW { dmSize = (ushort)Marshal.SizeOf<NativeWin32.DEVMODEW>() };
            if (!NativeWin32.EnumDisplaySettingsW(null, NativeWin32.ENUM_CURRENT_SETTINGS, ref dm))
                return new { ok = false, error = "EnumDisplaySettings failed" };
            int curW = (int)dm.dmPelsWidth, curH = (int)dm.dmPelsHeight, curHz = (int)dm.dmDisplayFrequency;
            if (string.Equals(action, "get", StringComparison.OrdinalIgnoreCase))
                return new { ok = true, width = curW, height = curH, refreshHz = curHz };

            if (string.Equals(action, "set", StringComparison.OrdinalIgnoreCase) && ((width > 0 && height > 0) || refreshHz > 0))
            {
                if (width > 0 && height > 0)
                {
                    dm.dmPelsWidth = (uint)width.Value;
                    dm.dmPelsHeight = (uint)height.Value;
                    dm.dmFields |= NativeWin32.DM_PELSWIDTH | NativeWin32.DM_PELSHEIGHT;
                }
                if (refreshHz > 0)
                {
                    dm.dmDisplayFrequency = (uint)refreshHz.Value;
                    dm.dmFields |= NativeWin32.DM_DISPLAYFREQUENCY;
                }
                int res = NativeWin32.ChangeDisplaySettingsExW(null, ref dm, IntPtr.Zero, NativeWin32.CDS_UPDATEREGISTRY, IntPtr.Zero);
                return new { ok = res == 0, code = res, previous = new { width = curW, height = curH, refreshHz = curHz }, width = (int)dm.dmPelsWidth, height = (int)dm.dmPelsHeight, refreshHz = (int)dm.dmDisplayFrequency };
            }
            return new { ok = true, width = curW, height = curH, refreshHz = curHz };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
    }

    public static object HandleMonitorBrightness(string action, int? level)
    {
        var results = new List<object>();
        try
        {
            NativeWin32.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref NativeWin32.RECT r, IntPtr d) =>
            {
                if (NativeWin32.GetNumberOfPhysicalMonitorsFromHMONITOR(hMon, out uint count) && count > 0)
                {
                    var arr = new NativeWin32.PHYSICAL_MONITOR[count];
                    if (NativeWin32.GetPhysicalMonitorsFromHMONITOR(hMon, count, arr))
                    {
                        try
                        {
                            foreach (var pm in arr)
                            {
                                if (NativeWin32.GetMonitorBrightness(pm.hPhysicalMonitor, out uint min, out uint cur, out uint max))
                                {
                                    if (string.Equals(action, "set", StringComparison.OrdinalIgnoreCase) && level.HasValue)
                                    {
                                        uint target = min + (uint)Math.Round(((max - min) * Math.Clamp(level.Value, 0, 100)) / 100.0);
                                        NativeWin32.SetMonitorBrightness(pm.hPhysicalMonitor, target);
                                        cur = target;
                                    }
                                    int pct = max > min ? (int)Math.Round(((cur - min) * 100.0) / (max - min)) : (int)cur;
                                    results.Add(new { method = "ddcci", monitor = pm.szPhysicalMonitorDescription, percent = pct });
                                }
                            }
                        }
                        finally { NativeWin32.DestroyPhysicalMonitors(count, arr); }
                    }
                }
                return true;
            }, IntPtr.Zero);
        }
        catch { }
        return new { ok = results.Count > 0, monitors = results };
    }

    public static object HandleWallpaper(string action, string? path, string? hexColor)
    {
        try
        {
            var wallType = Type.GetTypeFromCLSID(new Guid("C2CF3110-460E-4fc1-B9D0-8A1C0C9CC4BD"));
            if (wallType != null && Activator.CreateInstance(wallType) is IDesktopWallpaper dw)
            {
                try
                {
                    dw.GetWallpaper(null, out string prevPath);
                    dw.GetBackgroundColor(out uint prevCol);
                    var act = (action ?? "get").Trim().ToLowerInvariant();
                    if (act == "get") return new { ok = true, path = prevPath ?? "", bgColorBgr = $"0x{prevCol:X6}" };
                    if (act == "solid" && !string.IsNullOrWhiteSpace(hexColor))
                    {
                        var hex = hexColor.Trim().TrimStart('#');
                        if (hex.Length == 6 && int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int rgb))
                        {
                            uint r = (uint)((rgb >> 16) & 0xFF), g = (uint)((rgb >> 8) & 0xFF), b = (uint)(rgb & 0xFF);
                            uint bgr = (b << 16) | (g << 8) | r;
                            dw.SetWallpaper(null, "");
                            dw.SetBackgroundColor(bgr);
                            return new { ok = true, mode = "solid", hexColor = "#" + hex.ToUpperInvariant(), previousPath = prevPath ?? "" };
                        }
                        return new { ok = false, error = "Invalid hex color (expected #RRGGBB)" };
                    }
                    if (act == "set" && !string.IsNullOrWhiteSpace(path))
                    {
                        if (!File.Exists(path.Trim())) return new { ok = false, error = $"Wallpaper image not found: {path}" };
                        dw.SetWallpaper(null, path.Trim());
                        return new { ok = true, mode = "image", path = path.Trim(), previousPath = prevPath ?? "" };
                    }
                }
                finally { try { Marshal.ReleaseComObject(dw); } catch { } }
            }
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        return new { ok = false, error = "Unsupported wallpaper action" };
    }

    public static object HandleRadio(string kind, string action)
    {
        return Task.Run(async () =>
        {
            try
            {
                var access = await Radio.RequestAccessAsync();
                if (access != RadioAccessStatus.Allowed)
                    return (object)new { ok = false, error = $"Radio access status: {access}" };
                var radios = await Radio.GetRadiosAsync();
                var k = (kind ?? "all").Trim().ToLowerInvariant();
                var act = (action ?? "status").Trim().ToLowerInvariant();
                var items = new List<object>();

                foreach (var r in radios)
                {
                    var rk = r.Kind.ToString().ToLowerInvariant();
                    if (k != "all" && !rk.Contains(k)) { items.Add(new { name = r.Name, kind = r.Kind.ToString(), state = r.State.ToString() }); continue; }
                    var prev = r.State.ToString();
                    if (act is "on" or "enable") await r.SetStateAsync(RadioState.On);
                    else if (act is "off" or "disable") await r.SetStateAsync(RadioState.Off);
                    items.Add(new { name = r.Name, kind = r.Kind.ToString(), previous = prev, state = r.State.ToString() });
                }
                return new { ok = true, kind = k, action = act, radios = items };
            }
            catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        }).GetAwaiter().GetResult();
    }

    public static object HandleBluetoothAudio(string action, string? target)
    {
        return Task.Run(async () =>
        {
            try
            {
                string selector = AudioPlaybackConnection.GetDeviceSelector();
                var devs = await DeviceInformation.FindAllAsync(selector);
                var list = devs.Select(d => new { id = d.Id, name = d.Name }).ToList();
                var act = (action ?? "list").Trim().ToLowerInvariant();
                if (act == "list") return (object)new { ok = true, devices = list };

                var needle = (target ?? "").Trim();
                var match = string.IsNullOrEmpty(needle)
                    ? devs.FirstOrDefault()
                    : devs.FirstOrDefault(d => d.Name.Contains(needle, StringComparison.OrdinalIgnoreCase) || string.Equals(d.Id, needle, StringComparison.OrdinalIgnoreCase));
                if (match == null) return new { ok = false, error = $"No paired Bluetooth audio device matching '{needle}'", devices = list };

                if (act is "connect" or "open")
                {
                    using var conn = AudioPlaybackConnection.TryCreateFromId(match.Id);
                    if (conn == null) return new { ok = false, error = $"Device '{match.Name}' does not support AudioPlaybackConnection" };
                    await conn.StartAsync();
                    var res = await conn.OpenAsync();
                    return new { ok = res.Status == AudioPlaybackConnectionOpenResultStatus.Success, device = match.Name, status = res.Status.ToString() };
                }
                return new { ok = false, error = $"Unknown bt.audio action: {action}" };
            }
            catch (Exception ex) { return new { ok = false, error = ex.Message }; }
        }).GetAwaiter().GetResult();
    }

    public static object HandleUsb(string action, string? driveLetter)
    {
        try
        {
            var drives = DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Removable).Select(d => new
            {
                name = d.Name.TrimEnd('\\'),
                label = d.IsReady ? d.VolumeLabel : "",
                totalGB = d.IsReady ? Math.Round(d.TotalSize / (1024.0 * 1024.0 * 1024.0), 1) : 0,
                ready = d.IsReady
            }).ToList();

            var act = (action ?? "list").Trim().ToLowerInvariant();
            if (act == "list") return new { ok = true, drives };

            string letter = string.IsNullOrWhiteSpace(driveLetter)
                ? (drives.FirstOrDefault()?.name ?? "")
                : (driveLetter.Trim().TrimEnd('\\', ':') + ":");
            if (string.IsNullOrEmpty(letter)) return new { ok = false, error = "No removable USB drive found" };

            // Try Shell.Application Eject verb first (respects Windows Explorer locks cleanly)
            try
            {
                var shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType != null)
                {
                    dynamic? shell = Activator.CreateInstance(shellType);
                    dynamic? myComputer = shell?.NameSpace(17); // ssfDRIVES
                    dynamic? item = myComputer?.ParseName(letter + "\\");
                    if (item != null)
                    {
                        item.InvokeVerb("Eject");
                        return new { ok = true, method = "shell.eject", drive = letter };
                    }
                }
            }
            catch { }

            return new { ok = false, error = $"Could not locate removable drive '{letter}'" };
        }
        catch (Exception ex) { return new { ok = false, error = ex.Message }; }
    }

    public static object HandleNotifyState()
    {
        NativeWin32.SHQueryUserNotificationState(out int state);
        string name = state switch
        {
            1 => "QUNS_BUSY",
            2 => "QUNS_RUNNING_D3D_FULL_SCREEN",
            3 => "QUNS_PRESENTATION_MODE",
            4 => "QUNS_ACCEPTS_NOTIFICATIONS",
            5 => "QUNS_QUIET_TIME",
            6 => "QUNS_APP",
            _ => "UNKNOWN"
        };
        return new { ok = true, state, stateName = name, dndLikely = state == 5 };
    }

    public static object HandleSession(string action)
    {
        var act = (action ?? "").Trim().ToLowerInvariant();
        if (act == "lock") return new { ok = NativeWin32.LockWorkStation(), action = "lock" };
        if (act == "signout" || act == "logoff") return new { ok = NativeWin32.ExitWindowsEx(0, 0), action = "signout" };
        if (act == "sleep") return new { ok = NativeWin32.SetSuspendState(false, false, false), action = "sleep" };
        if (act == "hibernate") return new { ok = NativeWin32.SetSuspendState(true, false, false), action = "hibernate" };
        return new { ok = false, error = $"Unknown session action: {action}" };
    }
}
