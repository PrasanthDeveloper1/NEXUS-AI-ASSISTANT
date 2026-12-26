param(
    [string]$Build = 'D:\NEXUS\dist\nexus-search-3\NEXUS.exe',
    [string]$OutputRoot = "$env:USERPROFILE\Downloads\NEXUS-Phase-1-4-QA",
    [int]$IndexWaitSeconds = 900,
    [switch]$Voice,
    [switch]$ProbeOnly, [switch]$Isolated,
    [string]$Only = "1,2,3,4,5,6,7,8,9,10,11,12,13,14"
)
$ErrorActionPreference = 'Stop'
$selectedCases=@($Only.Split(",") | ForEach-Object {[int]$_})
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms,System.Drawing,Microsoft.VisualBasic
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class QaDesktop {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long point);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint id);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr handle,int index,System.Text.StringBuilder name,int size,out int needed);
 public static string Desktop() { var s=new System.Text.StringBuilder(256); int n; return GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,s,512,out n)?s.ToString():""; }
 public static uint Owner(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
 public static uint At(int x,int y) { return Owner(GetAncestor(WindowFromPoint(((long)y<<32)|(uint)x),2)); }
}
"@
[QaDesktop]::SetProcessDPIAware() | Out-Null
$Build = (Resolve-Path -LiteralPath $Build).Path
$run = Join-Path $OutputRoot ('Search-v3-Auto-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
$ev = Join-Path $run 'Evidence'
$fixtures = Join-Path $run 'Fixtures'
New-Item -ItemType Directory -Path $ev,$fixtures | Out-Null
$rows = [Collections.Generic.List[object]]::new()
$events = [Collections.Generic.List[object]]::new()
$settings = [ordered]@{}
$script:caseId = 'setup'
$script:shotNo = 0
$script:profile=Join-Path $run "QA-profile"; $script:ownedPid=$null
$script:original = @{}
$script:runTag = [Guid]::NewGuid().ToString('N').Substring(0,8)
$caseNames = @('Index status','Create during refresh','Rename during refresh','Move during refresh','Delete during refresh','Repeat after indexing','Multiple matches','Folder search','Content search','Stale result protection','Replacement protection','Long filename and scrolling','Hands OFF protection','Physical push-to-talk')
function Save-Shot([string]$label) {
    $script:shotNo++
    $name = '{0}-{1:D3}-{2}.png' -f $script:caseId,$script:shotNo,$label
    $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
        if($script:ownedPid -and $label -notin @("explorer","notepad")){
        try { Adapter 'capture' @{file=(Join-Path $ev $name)} | Out-Null; return $name } catch {}
    }
    $bitmap = [Drawing.Bitmap]::new($bounds.Width,$bounds.Height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($bounds.Location,[Drawing.Point]::Empty,$bounds.Size)
        $bitmap.Save((Join-Path $ev $name),[Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
    $name
}
function Record-Event([string]$kind,[string]$value,[double]$ms=0,[string]$image='') {
    $events.Add([pscustomobject]@{case=$script:caseId;time=(Get-Date).ToString('o');kind=$kind;text=$value;ms=[math]::Round($ms);screenshot=$image})
}
function Wait-Value([scriptblock]$read,[int]$seconds=15) {
    $watch=[Diagnostics.Stopwatch]::StartNew()
    do {
        $value = & $read
        if ($value) { return $value }
        Start-Sleep -Milliseconds 150
    } while ($watch.Elapsed.TotalSeconds -lt $seconds)
    return $null
}
function Get-NexusProcesses {
    @(Get-Process NEXUS -ErrorAction SilentlyContinue)
}
function Adapter([string]$operation,$arguments=@{}) {
    $payload=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($arguments | ConvertTo-Json -Compress)))
    $output=& node (Join-Path $PSScriptRoot 'desktop-adapter.js') $script:profile $operation $payload
    if($LASTEXITCODE -ne 0){throw "INCONCLUSIVE: Desktop adapter $operation failed."}
    $output | ConvertFrom-Json
}
function Get-Card { (Adapter 'state').card }
function Get-Response([string]$kind,[Diagnostics.Stopwatch]$timer) {
    $card=Wait-Value { $c=Get-Card; if($c -and $c.text -match '^(?i)(?:\d+ found|Top \d+ of \d+ matches|No verified matches|No matches in this batch|Similar names|Indexed|Refreshing saved index|Indexing|Opened |That result moved or changed|Turn Hands on|Local search unavailable|Search again|Another task is active|Requested in Explorer)'){ $c } } 30
    if(!$card){Record-Event $kind 'No readable search response within 30 seconds' $timer.ElapsedMilliseconds (Save-Shot 'timeout');throw 'INCONCLUSIVE: No readable search response.'}
    Record-Event $kind $card.text $timer.ElapsedMilliseconds (Save-Shot 'response')
    $card
}
function Ask([string]$prompt) {
    $state=Adapter 'state'
    for($i=0;!$state.quick -and $i -lt 3;$i++){
        Adapter 'click' @{id='orb'} | Out-Null
        Start-Sleep -Milliseconds 500
        $state=Adapter 'state'
    }
    if(!$state.quick){throw 'INCONCLUSIVE: Quick Ask unavailable.'}
    if(!$state.focused){Adapter 'click' @{id='quick-input'} | Out-Null}
    $state=Adapter 'type' @{text=$prompt}
    if(!$state.focused -or $state.value -ne $prompt){throw 'INCONCLUSIVE: Quick Ask input could not be verified.'}
    Record-Event 'prompt' $prompt 0 (Save-Shot 'prompt')
    $timer=[Diagnostics.Stopwatch]::StartNew()
    Adapter 'key' @{key='Enter';expected=$prompt} | Out-Null
    Get-Response 'first-response' $timer
}
function Click-Result([string]$label) {
    $timer=[Diagnostics.Stopwatch]::StartNew()
    Adapter 'click' @{label=$label} | Out-Null
    Get-Response $label $timer
}
function Require-True($condition,[string]$message) { if (!$condition) { throw "FAIL: $message" } }
function Has-Path($card,[string]$file) { $card.text.IndexOf($file,[StringComparison]::OrdinalIgnoreCase) -ge 0 }
function Verify-Paths($card,[string[]]$expected) {
    $matches=[regex]::Matches($card.text,'(?i)[A-Z]:\\[^\r\n]+')
    foreach($p in $expected) { Require-True (Has-Path $card $p) "Expected path missing: $p" }
    $visible=@($matches | ForEach-Object {$_.Value.Trim()} | Select-Object -Unique)
    foreach($p in $visible) {
        Require-True ($expected -contains $p) "Unexpected fixture path: $p"
    }
    Require-True ($card.text -match "(?m)^$($expected.Count) found") 'Unexpected result count.'
}
function Verify-Absent($card) {
    Require-True ($card.text -match 'No verified matches') 'Expected no verified matches.'
    Require-True (!(@($card.buttons | Where-Object {$_ -match '^Open \d+$'}).Count)) 'Stale Open button remains.'
}
function Open-Menu {
    $state=Adapter 'state'
    if(!($state.controls | Where-Object label -eq 'Hands')){Adapter 'click' @{id='orb';right=$true}|Out-Null;Start-Sleep -Milliseconds 400}
}
function Read-Switch([string]$name) {
    Open-Menu
    $value=(Adapter 'state').controls | Where-Object label -eq $name
    if(!$value -or $value.checked -notin @('true','false')){throw "INCONCLUSIVE: Cannot read switch $name."}
    $value.checked -eq 'true'
}
function Set-Switch([string]$name,[bool]$wanted) {
    if((Read-Switch $name) -ne $wanted){Adapter 'click' @{label=$name}|Out-Null;Start-Sleep -Milliseconds 500}
    if((Read-Switch $name) -ne $wanted){throw "INCONCLUSIVE: Cannot verify $name."}
}
function Close-Menu {
    if((Adapter 'state').controls | Where-Object label -eq 'Hands'){Adapter 'click' @{id='orb';right=$true}|Out-Null;Start-Sleep -Milliseconds 250}
}
function Run-Case([int]$id,[scriptblock]$body) {
    if($id -notin $selectedCases){return}
    $script:caseId='T{0:D2}' -f $id
    $begin=Get-Date
    $verdict='PASS';$reason='Expected behaviour verified.'
    try { & $body | Out-Null }
    catch {
        $reason=$_.Exception.Message
        if ($reason -match '^(FAIL|INCONCLUSIVE|NOT TESTED):') { $verdict=$Matches[1] } else { $verdict='INCONCLUSIVE' }
        Record-Event 'exception' $reason 0 (Save-Shot 'exception')
    }
    $rows.Add([pscustomobject]@{id=$id;name=$caseNames[$id-1];verdict=$verdict;reason=$reason;seconds=[math]::Round(((Get-Date)-$begin).TotalSeconds,2)})
    Write-Host "$script:caseId $verdict $reason"
}
function New-Fixture([string]$relative,[string]$content) {
    $p=Join-Path $fixtures $relative
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null
    if (Test-Path -LiteralPath $p) { throw "Fixture already exists: $p" }
    [IO.File]::WriteAllText($p,$content)
    $p
}
function Change-Search([string]$prompt,[scriptblock]$verify) {
    $start=[Diagnostics.Stopwatch]::StartNew()
    $first=$null
    foreach($offset in @(0,5,15,30)) {
        $wait=$offset-$start.Elapsed.TotalSeconds
        if ($wait -gt 0) { Start-Sleep -Milliseconds ([int]($wait*1000)) }
        $card=Ask $prompt
        try { & $verify $card; Record-Event 'verified-change' $prompt $start.ElapsedMilliseconds; if($first){throw "FAIL: First response failed; retry succeeded: $first"}; return }
        catch { if ($_.Exception.Message -like 'FAIL: First response failed*') { throw }; if (!$first) {$first=$_.Exception.Message} }
    }
    throw "FAIL: No correct result within retry schedule. $first"
}
function Verify-Explorer([string]$p) {
    $shell=New-Object -ComObject Shell.Application
    $found=Wait-Value { @($shell.Windows() | Where-Object { try { $_.Document.Folder.Self.Path -eq $p } catch {$false} }).Count -gt 0 } 15
    Require-True $found "Explorer did not open $p"
    Record-Event 'Explorer verified' $p 0 (Save-Shot 'explorer')
}
function Verify-Notepad([string]$p,[string]$marker) {
    $found=Wait-Value {
        foreach($proc in @(Get-Process Notepad -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)) {
            $root=[Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
            if ($root.Current.Name -notlike "*$([IO.Path]::GetFileNameWithoutExtension($p))*") {continue}
            foreach($node in $root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)) {
                try { $v=$node.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(10000); if($v.Contains($marker)){return $true} } catch {}
            }
        }
    } 12
    if (!$found) { throw 'INCONCLUSIVE: Could not independently verify Notepad marker.' }
    Record-Event 'Notepad verified' "$p / $marker" 0 (Save-Shot 'notepad')
}
function Open-Known($card,[string]$path,[string]$label='Open 1') {
    Require-True (Has-Path $card $path) "Refusing to select unverified path $path"
    Require-True ($path.StartsWith($fixtures+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) 'Refusing to open outside fixtures.'
    $opened=Click-Result $label
    Require-True (($opened.text -match 'Opened ') -and (Has-Path $opened $path)) 'Open response did not verify expected path.'
}
$refreshReady=$false
$setupError=$null
try {
    if ([QaDesktop]::Desktop() -ne 'Default') { throw "Desktop unavailable: $([QaDesktop]::Desktop())" }
    $processes=Get-NexusProcesses
    if($processes.Count -and !$Isolated){throw 'Close the existing NEXUS session normally or use -Isolated for a separate QA profile.'}
    New-Item -ItemType Directory -Path $script:profile | Out-Null
    $cacheDir=Join-Path $script:profile 'companion\file-search'
    New-Item -ItemType Directory -Path $cacheDir | Out-Null
    $saved=Join-Path $env:APPDATA 'NEXUS\companion\file-search\index.jsonl'
    if(Test-Path -LiteralPath $saved){Copy-Item -LiteralPath $saved -Destination (Join-Path $cacheDir 'index.jsonl')}
    # Dedicated test settings, using no credentials and no external providers.
    @{provider='local';hands=$true;safetyChecks=$true;openMic=$false;knotIsland=$false;watchImports=$false;proactive=$false;hideFromCapture=$false;enabledProviders=@{local=$false;openai=$false;anthropic=$false;gemini=$false;groq=$false;nvidia=$false;typesafe=$false;cli=$false}} | ConvertTo-Json -Depth 4 | Set-Content -Encoding ASCII (Join-Path $script:profile 'companion-settings.json')
    $env:NEXUS_SKIP_FIRST_CALIBRATION='1'
    $env:NEXUS_PRIVATE_DEBUG='1'
    $launch=Start-Process -FilePath $Build -ArgumentList @('--silent','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',('--data-dir="'+$script:profile+'"')) -WorkingDirectory (Split-Path $Build) -PassThru
    $script:ownedPid=$launch.Id
    $ready=Wait-Value {
        if(Test-Path (Join-Path $script:profile 'DevToolsActivePort')) {
            try { $state=Adapter 'state'; if($state.controls | Where-Object id -eq 'orb'){return $true} } catch {}
        }
    } 45
    if(!$ready){throw 'Dedicated NEXUS overlay did not expose a visible ARC Reactor.'}
    Record-Event 'adapter' 'Dedicated QA profile; copied index; local renderer events; external AI disabled.'
    foreach($name in @('Hands','Safety checks','Open mic')) { $script:original[$name]=Read-Switch $name; $settings[$name]=$script:original[$name] }
    Record-Event 'switches' ($settings | ConvertTo-Json -Compress) 0 (Save-Shot 'switches')
    if ($ProbeOnly) { Write-Host 'Desktop control probe passed.' }
    else {
        Set-Switch 'Hands' $true
        Set-Switch 'Safety checks' $true
        Close-Menu
        Run-Case 1 { 
            $status=Ask 'File search status'
            $script:refreshReady=$status.text -match 'Refreshing saved index|Indexing'
            Require-True ($status.text -match 'Indexed|Refreshing saved index|Indexing') 'Index state not shown.'
        }
        $a=Join-Path $fixtures 'A';$b=Join-Path $fixtures 'B'
        New-Item -ItemType Directory -Path $a,$b | Out-Null
        function Update-Sequence([string]$suffix,[int]$firstId,[bool]$during) {
            $prefix="NX-$script:runTag-$suffix"
            $src=Join-Path $a "$prefix-NEW.txt"
            $ren=Join-Path $a "$prefix-RENAMED.txt"
            $dest=Join-Path $b "$prefix-RENAMED.txt"
            $operations=@(
                { [IO.File]::WriteAllText($src,'fixture'); Change-Search "Find $prefix-NEW" {param($c) Verify-Paths $c @($src)} },
                { [IO.File]::Move($src,$ren); Change-Search "Find $prefix-RENAMED" {param($c) Verify-Paths $c @($ren)}; Verify-Absent (Ask "Find $prefix-NEW") },
                { [IO.File]::Move($ren,$dest); Change-Search "Find $prefix-RENAMED" {param($c) Verify-Paths $c @($dest)} },
                { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($dest,'OnlyErrorDialogs','SendToRecycleBin'); Change-Search "Find $prefix-RENAMED" {param($c) Verify-Absent $c} }
            )
            if($during) {
                for($i=0;$i -lt 4;$i++){
                    $op=$operations[$i]
                    Run-Case ($firstId+$i) {
                        $state=Ask 'File search status'
                        if ($state.text -notmatch 'Refreshing saved index|Indexing') {throw 'NOT TESTED: Refresh no longer active.'}
                        & $op
                    }
                }
            } else { foreach($op in $operations){ & $op } }
        }
        if(@($selectedCases | Where-Object {$_ -in 2..5}).Count){Update-Sequence 'refresh' 2 $true}
        Run-Case 6 {
            $deadline=(Get-Date).AddSeconds($IndexWaitSeconds)
            do {
                $status=Ask 'File search status'
                if($status.text -match '(?m)^Indexed') {break}
                Start-Sleep -Seconds 5
            } while((Get-Date) -lt $deadline)
            if($status.text -notmatch '(?m)^Indexed'){throw 'NOT TESTED: Index completion not observed.'}
            Update-Sequence 'ready' 6 $false
            Start-Sleep -Seconds 60
            Require-True ((Ask 'File search status').text -match '(?m)^Indexed') 'Index did not remain ready.'
        }
        $prefix="NX-$script:runTag"
        $one=New-Fixture "A\$prefix-RESUME-01.txt" "FIRST $prefix"
        $two=New-Fixture "B\$prefix-RESUME-02.txt" "SECOND $prefix"
        Run-Case 7 {
            $c=Ask "Find $prefix-RESUME"; Verify-Paths $c @($one,$two)
            $path2=if($c.text.IndexOf($one) -gt $c.text.IndexOf($two)){$one}else{$two}
            Open-Known $c $path2 'Open 2'
            Verify-Notepad $path2 $(if($path2 -eq $one){"FIRST $prefix"}else{"SECOND $prefix"})
        }
        Run-Case 8 {
            $folder=Join-Path $fixtures "$prefix-FOLDER"; New-Item -ItemType Directory $folder | Out-Null
            $c=Ask "Find folder $prefix-FOLDER"; Verify-Paths $c @($folder)
            Open-Known $c $folder; Verify-Explorer $folder
        }
        Run-Case 9 {
            $p=New-Fixture "A\$prefix-DOC.txt" "cobalt lantern $script:runTag"
            $c=Ask "Find a document containing cobalt lantern $script:runTag in Downloads"
            Require-True (Has-Path $c $p) 'Expected content match missing.'
            if($c.buttons -contains 'Search older'){Click-Result 'Search older' | Out-Null}
        }
        Run-Case 10 {
            $p=New-Fixture "A\$prefix-STALE.txt" '12345'
            foreach($edit in @('longer version','other version!')){
                $c=Ask "Find $prefix-STALE"; Verify-Paths $c @($p)
                [IO.File]::WriteAllText($p,$edit)
                Require-True ((Click-Result 'Open 1').text -match 'That result moved or changed') 'Stale selection was not refused.'
            }
        }
        Run-Case 11 {
            $p=New-Fixture "A\$prefix-REPLACE.txt" 'original'
            $c=Ask "Find $prefix-REPLACE"; Verify-Paths $c @($p)
            [IO.File]::Move($p,(Join-Path $a "$prefix-ORIGINAL.txt"))
            [IO.File]::WriteAllText($p,"replacement $prefix")
            Require-True ((Click-Result 'Open 1').text -match 'That result moved or changed') 'Replacement was not refused.'
            $c=Ask "Find $prefix-REPLACE"; Verify-Paths $c @($p)
            Open-Known $c $p; Verify-Notepad $p "replacement $prefix"
        }
        Run-Case 12 {
            $longFiles=@(1..3 | ForEach-Object { New-Fixture "A\$prefix-LONG-$_-$('x'*120).txt" "LONG $prefix" })
            $deadline=(Get-Date).AddSeconds(30)
            do {
                $status=Ask 'File search status'
                if($status.text -notmatch '^Indexing · .*folders scanned in 0s'){break}
                Start-Sleep -Seconds 2
            } while((Get-Date) -lt $deadline)
            $c=Ask "Find $prefix-LONG"; Verify-Paths $c $longFiles
            $p=$longFiles | Sort-Object { $c.text.IndexOf($_) } | Select-Object -First 1
            $layout=$c.layout
            Record-Event "layout" ($layout|ConvertTo-Json -Compress) 0 (Save-Shot "layout")
            if($layout.scrollHeight -gt $layout.height){
                Adapter "scroll" @{delta=350}|Out-Null; Start-Sleep -Milliseconds 300
                $scrolled=Get-Card; Require-True ($scrolled.layout.scrollTop -gt $layout.scrollTop) "Vertical scroll failed."
                Record-Event "scroll" ($scrolled.layout|ConvertTo-Json -Compress) 0 (Save-Shot "scrolled")
            } else {throw 'INCONCLUSIVE: Three long paths did not overflow the visible card.'}
            Open-Known $c $p; Verify-Notepad $p "LONG $prefix"
            Require-True ($layout.scrollWidth -le $layout.width) 'Horizontal clipping detected.'
        }
        Run-Case 13 {
            try {
                Set-Switch 'Hands' $false; Close-Menu
                $c=Ask "Find $prefix-RESUME"; Verify-Paths $c @($one,$two)
                Require-True ((Click-Result 'Open 1').text -match 'Turn Hands on') 'Hands-off guard did not refuse.'
            } finally {Set-Switch 'Hands' $true; Close-Menu}
        }
        Run-Case 14 {
            if(!$Voice){throw 'NOT TESTED: Physical speech requires -Voice and a person.'}
            if($processes.Count){throw 'NOT TESTED: Another NEXUS session was active at startup. Global hotkey ownership is uncertain.'}
            try {
                Set-Switch 'Open mic' $false; Close-Menu
                $digits=Get-Random -Minimum 1000 -Maximum 9999
                $p=New-Fixture "A\Blue-Lantern-$digits.txt" "VOICE $digits"
                $folder=Join-Path $fixtures "Silver-Meadow-$digits"; New-Item -ItemType Directory $folder | Out-Null
                Verify-Paths (Ask "Find Blue-Lantern-$digits") @($p)
                Verify-Paths (Ask "Find folder Silver-Meadow-$digits") @($folder)
                foreach($trial in @(@("Find Blue Lantern $digits",$p),@("Find folder Silver Meadow $digits",$folder))){
                    if((Get-Card).buttons -contains 'OK'){Adapter 'click' @{label='OK'}|Out-Null;Start-Sleep -Milliseconds 500}
                    Write-Host "Hold Ctrl+Alt, say '$($trial[0])' with individual digits, release. Speak within 60 seconds."
                    $c=Wait-Value {Get-Card} 60
                    if(!$c){throw 'NOT TESTED: No physical voice response observed.'}
                    Record-Event 'voice observed' $c.text 0 (Save-Shot 'voice')
                    $log=Join-Path $script:profile 'companion\route.log'
                    if(Test-Path $log){$heard=Get-Content $log | Where-Object {$_ -match ' voice: "'} | Select-Object -Last 1; if($heard){Record-Event 'transcription' $heard}}
                    Require-True (Has-Path $c $trial[1]) 'Voice target missing.'
                }
                Write-Host 'Say Open result one using Ctrl+Alt within 60 seconds.'
                $opened=Wait-Value {$c=Get-Card;if($c -and $c.text -match '^Opened '){$c}} 60
                Require-True ($opened -and (Has-Path $opened $folder)) 'Voice open did not verify the expected path.'
                Verify-Explorer $folder
                $heard=Get-Content (Join-Path $script:profile 'companion\route.log') | Where-Object {$_ -match ' voice: "'} | Select-Object -Last 1
                if($heard){Record-Event 'transcription' $heard}
                if(@($events | Where-Object kind -eq 'transcription').Count -ne 3){throw 'INCONCLUSIVE: Destinations verified; complete transcription evidence unavailable.'}
            } finally {Set-Switch 'Open mic' $script:original['Open mic']; Close-Menu}
        }
    }
} catch { $setupError=$_.Exception.Message; Write-Host $setupError; try { Record-Event 'setup error' $setupError 0 (Save-Shot 'blocked') } catch { Record-Event 'setup error' $setupError } }
finally {
    if($script:original.Count) { foreach($name in $script:original.Keys) {try {Set-Switch $name $script:original[$name]; Record-Event 'restored' $name} catch {Record-Event 'restore failure' $_.Exception.Message}}; try {Close-Menu} catch {} }
    if($script:ownedPid) {
        try { Open-Menu; Adapter 'click' @{label='Quit NEXUS'}|Out-Null; Record-Event 'QA shutdown' 'Requested normal quit.' } catch { Record-Event 'QA shutdown' $_.Exception.Message }
    }
    for($id=1;$id -le 14;$id++){if($id -notin @($rows | ForEach-Object id)){$rows.Add([pscustomobject]@{id=$id;name=$caseNames[$id-1];verdict='NOT TESTED';reason=$(if($setupError){$setupError}else{'Outside selected test cases'});seconds=0})}}
    $report=[ordered]@{build=$Build;date=(Get-Date).ToString('o');directory=$run;settings=$settings;setupError=$setupError;cases=@($rows.ToArray() | Sort-Object id);events=$events.ToArray()}
    $report | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 (Join-Path $run 'report.json')
    $lines=@('NEXUS Search v3 live QA', $Build, $run, "Setup: $setupError", ($settings | ConvertTo-Json -Compress))
    $lines+=@($report.cases | ForEach-Object {"T$($_.id) $($_.verdict) $($_.name) - $($_.reason)"})
    $lines+=@($events | ForEach-Object {"$($_.case) $($_.time) $($_.kind) $($_.ms) ms $($_.screenshot)`n$($_.text)"})
    $lines | Set-Content -Encoding UTF8 (Join-Path $run 'report.txt')
    $electron=Join-Path $PSScriptRoot '..\node_modules\electron\dist\electron.exe'
    & $electron (Join-Path $PSScriptRoot 'report.js') $run | Out-Host
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $run 'report.pdf'))) { throw 'PDF generation failed. JSON and text reports were saved.' }
    Write-Host "Report directory: $run"
}





