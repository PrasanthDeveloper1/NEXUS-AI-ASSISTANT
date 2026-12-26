# Launches the portable NEXUS build in the current interactive desktop session.
# Refuses to start the user profile inside an isolated/non-Default sandbox
# desktop so background subshells cannot trap NEXUS off-screen and hijack the
# single-instance lock.

param(
    [switch]$AllowIsolatedDesktop,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$PassThruArgs
)

Remove-Item env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

if (-not $AllowIsolatedDesktop) {
    $deskCode = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NusLaunchDesk {
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformationW(IntPtr h, int idx, StringBuilder buf, int bytes, out int need);
    public static string Name() {
        StringBuilder sb = new StringBuilder(256);
        int need = 0;
        if (GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), 2, sb, 512, out need)) return sb.ToString();
        return "";
    }
}
'@
    try {
        Add-Type -TypeDefinition $deskCode -ErrorAction SilentlyContinue
        $deskName = [NusLaunchDesk]::Name()
        if ($deskName -and $deskName -ne 'Default') {
            throw "Refusing to launch NEXUS GUI inside isolated Windows desktop '$deskName' (not 'Default'). Launch D:\NEXUS\dist\nexus\NEXUS.exe directly from Windows Explorer or a normal desktop terminal."
        }
    } catch {
        if ($_.Exception.Message -like '*Refusing to launch NEXUS GUI*') { throw }
    }
}

$appDir = Join-Path $PSScriptRoot '..\dist\nexus'
$marker = Join-Path $PSScriptRoot '..\dist\current.txt'
if (Test-Path -LiteralPath $marker) {
    $folder = (Get-Content -LiteralPath $marker -Raw).Trim()
    if ($folder -notmatch '^nexus(?:-[a-zA-Z0-9.]+)*$') { throw 'Invalid NEXUS build selection.' }
    $appDir = Join-Path (Split-Path -Parent $marker) $folder
    foreach ($required in 'NEXUS.exe','resources\app.asar','resources\asset-manifest.json') {
        if (!(Test-Path -LiteralPath (Join-Path $appDir $required) -PathType Leaf)) { throw "Incomplete NEXUS build. Missing $required." }
    }
}
$exePath = Join-Path $appDir 'NEXUS.exe'
if (-not (Test-Path -LiteralPath $exePath)) {
    $appDir = Join-Path $PSScriptRoot '..\dist\nus-companion'
    $exePath = Join-Path $appDir 'NEXUS.exe'
}
if (-not (Test-Path -LiteralPath $exePath)) {
    $exePath = Join-Path $appDir 'Nus Companion.exe'
}
if (-not (Test-Path -LiteralPath $exePath)) {
    throw 'NEXUS was not built. Run npm run pack first.'
}

$exePath = (Resolve-Path -LiteralPath $exePath).Path
$appDir = Split-Path -Parent $exePath
Write-Host "[launch] Starting $exePath in the current desktop session..."
$startParams = @{ FilePath = $exePath; WorkingDirectory = $appDir; PassThru = $true }
if ($PassThruArgs -and $PassThruArgs.Count -gt 0) { $startParams.ArgumentList = $PassThruArgs }
$started = Start-Process @startParams
Start-Sleep -Seconds 3

$matching = Get-Process -Name 'NEXUS','Nus Companion' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $exePath }
if ($matching) {
    Write-Host "[launch] SUCCESS! NEXUS is running with $($matching.Count) process(es):"
    $matching | Select-Object Id, ProcessName, WS | ForEach-Object {
        Write-Host "   PID: $($_.Id) | Process: $($_.ProcessName) | Memory: $([math]::Round($_.WS / 1MB)) MB"
    }
} elseif (-not $started.HasExited) {
    Write-Host "[launch] NEXUS process $($started.Id) is starting. Check $env:USERPROFILE\nus-boot.log if the window does not appear."
} else {
    throw "NEXUS exited during startup. Check $env:USERPROFILE\nus-boot.log for the reason."
}
