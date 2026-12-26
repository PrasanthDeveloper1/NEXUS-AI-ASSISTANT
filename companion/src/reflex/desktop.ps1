# Loaded by hands.ps1. Never use a title or the current foreground alone as an action target.
function Assert-DesktopTime($req) {
  if ([long]$req.deadline -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'Desktop request expired.' }
}
function Get-DesktopWindows($req) {
  $rows = New-Object System.Collections.ArrayList
  $h = [NusHands]::GetTopWindow([IntPtr]::Zero)
  $seen = @{}
  while ($h -ne [IntPtr]::Zero) {
    if ($seen.ContainsKey($h.ToInt64()) -or $seen.Count -ge 2048) { throw 'Window order changed. Try again.' }
    $seen[$h.ToInt64()]=$true
    $next=[NusHands]::GetWindow($h,2)
    if ([NusHands]::DesktopWindow($h)) {
      $ownerId=[NusHands]::Owner($h)
      $title=[NusHands]::Title($h)
      if ($ownerId -and $ownerId -ne $req.selfPid -and $title.Trim()) {
        $proc=Get-Process -Id $ownerId -ErrorAction SilentlyContinue
        if ($proc -and $proc.ProcessName -notmatch '^(NEXUS|ShellExperienceHost|StartMenuExperienceHost|SearchHost|TextInputHost|LockApp|SystemSettingsBroker|dwm|msedgewebview2)$') {
          [void]$rows.Add(@{hwnd=$h.ToInt64();pid=$ownerId;process=$proc.ProcessName;title=$title;
            minimized=[NusHands]::IsIconic($h);maximized=[NusHands]::IsZoomed($h);
            topmost=[bool]([NusHands]::GetWindowLong($h,-20) -band 8)})
        }
      }
    }
    $h=$next
  }
  return @{ok=$true;windows=$rows.ToArray();foreground=[NusHands]::GetForegroundWindow().ToInt64()}
}
function Resolve-DesktopTarget($w,$self,[switch]$ReadOnly) {
  $h=[IntPtr][long]$w.hwnd
  if (!$w.pid -or $w.pid -eq $self -or [NusHands]::Owner($h) -ne $w.pid -or
      ![NusHands]::DesktopWindow($h) -or [NusHands]::Title($h) -cne $w.title -or
      (Get-Process -Id $w.pid).ProcessName -ne $w.process) { throw 'Window changed. Please repeat the request.' }
  if (!$ReadOnly -and (![NusHands]::IsWindowEnabled($h) -or (Test-ProcessElevated $w.pid))) { throw 'This window is blocked or elevated.' }
  return $h
}
function Get-DesktopBox($h,$side) {
  $area=[System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
  $half=[int][math]::Floor($area.Width/2)
  if ($side -eq 'right') {return @(($area.X+$half),$area.Y,($area.Width-$half),$area.Height)}
  return @($area.X,$area.Y,$half,$area.Height)
}
function Test-DesktopStep($step) {
  $h=[IntPtr][long]$step.target.hwnd
  if ($step.action -eq 'close') {return (![NusHands]::IsWindow($h) -or [NusHands]::Owner($h) -ne $step.target.pid)}
  if ([NusHands]::Owner($h) -ne $step.target.pid -or ![NusHands]::DesktopWindow($h)) {return $false}
  $mini=[NusHands]::IsIconic($h)
  if ($step.action -eq 'minimize') {return $mini}
  if ($mini) {return $false}
  switch ($step.action) {
    'focus' {return ([NusHands]::GetForegroundWindow() -eq $h)}
    'maximize' {return [NusHands]::IsZoomed($h)}
    'restore' {return (![NusHands]::IsZoomed($h))}
  }
  if ($step.action -notin @('left','right')) {return $false}
  $anchor=if ($step.anchor) {[IntPtr][long]$step.anchor.hwnd} else {$h}
  $b=Get-DesktopBox $anchor $step.action
  $rect=New-Object int[] 4
  if (![NusHands]::GetWindowRect($h,$rect)) {return $false}
  return ([math]::Abs($rect[0]-$b[0]) -le 12 -and [math]::Abs($rect[1]-$b[1]) -le 12 -and
    [math]::Abs($rect[2]-$b[0]-$b[2]) -le 12 -and [math]::Abs($rect[3]-$b[1]-$b[3]) -le 12)
}
function Assert-KeptWindows($req) {
  foreach ($w in $req.keep) {
    $keep=Resolve-DesktopTarget $w $req.selfPid -ReadOnly
    if (!$w.minimized -and [NusHands]::IsIconic($keep)) {throw 'The window to keep was minimized. Stopped.'}
  }
}
function Confirm-DesktopLayout($req) {
  Assert-KeptWindows $req
  foreach ($step in $req.steps) {
    if (!(Test-DesktopStep $step)) {return @{verified=$false}}
  }
  return @{verified=($req.steps.Count -gt 0)}
}
function Invoke-DesktopStep($req) {
  Assert-DesktopTime $req
  Assert-KeptWindows $req
  $h=Resolve-DesktopTarget $req.target $req.selfPid
  $action=$req.action
  if ($action -eq 'control') {return Invoke-DesktopControl $req $false}
  if ($action -eq 'shortcut') {return Invoke-DesktopShortcut $req $h}
  switch ($action) {
    'focus' { [void][NusHands]::Activate($h) }
    'minimize' { [void][NusHands]::ShowWindowAsync($h,6) }
    'maximize' { [void][NusHands]::ShowWindowAsync($h,3) }
    'restore' { [void][NusHands]::ShowWindowAsync($h,9) }
    'close' {
      if (![NusHands]::PostMessage($h,16,[IntPtr]::Zero,[IntPtr]::Zero)) {throw 'Windows refused the close request.'}
    }
    {$_ -in @('left','right')} {
      $anchor=if ($req.anchor) {Resolve-DesktopTarget $req.anchor $req.selfPid -ReadOnly} else {$h}
      if ([NusHands]::IsIconic($h) -or [NusHands]::IsZoomed($h)) {
        [void][NusHands]::ShowWindowAsync($h,9)
        for ($i=0;$i -lt 15 -and ([NusHands]::IsIconic($h) -or [NusHands]::IsZoomed($h));$i++) {Start-Sleep -Milliseconds 40}
      }
      $b=Get-DesktopBox $anchor $action
      $h=Resolve-DesktopTarget $req.target $req.selfPid
      Assert-DesktopTime $req
      if (![NusHands]::SetWindowPos($h,[IntPtr]::Zero,$b[0],$b[1],$b[2],$b[3],0x4010)) {throw 'Windows refused the new layout.'}
    }
    default { throw 'Unsupported window action.' }
  }
  for ($i=0;$i -lt 24;$i++) {
    Start-Sleep -Milliseconds 60
    if (Test-DesktopStep $req) {
      $verb=@{focus='In front';close='Closed window';minimize='Minimized';maximize='Maximized';restore='Restored';left='Placed on left';right='Placed on right'}[$action]
      return @{verified=$true;message=($verb+': '+$req.target.process+'.')}
    }
  }
  if ($action -eq 'close') {return @{verified=$false;message='Window still open. Check for an unsaved-work prompt.'}}
  return @{verified=$false;message=('Windows could not confirm '+$action+' for '+$req.target.process+'.')}
}

function Find-DesktopControl($h,$req) {
  $root=$AE::FromHandle($h)
  $label=[string]$req.label
  if (!$label.Trim()) {throw 'Specify the exact control label.'}
  $cond=[System.Windows.Automation.PropertyCondition]::new($AE::NameProperty,$label,[System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $type=if ($req.type -eq 'button') {'ControlType.Button'} else {'ControlType.MenuItem'}
  $hits=@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond) | Where-Object {
    $_.Current.ControlType.ProgrammaticName -eq $type -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen
  })
  if ($hits.Count -ne 1) {throw 'No unique visible, enabled control has that label.'}
  $el=$hits[0]
  $identity=($el.GetRuntimeId() -join '.')+'|'+$el.Current.AutomationId+'|'+$el.Current.ProcessId
  return @{element=$el;identity=$identity}
}
function Invoke-DesktopControl($req,$inspect) {
  $h=Resolve-DesktopTarget $req.target $req.selfPid
  $hit=Find-DesktopControl $h $req
  if ($inspect) {return @{ok=$true;identity=$hit.identity}}
  if (!$req.identity -or $hit.identity -cne $req.identity) {throw 'The control changed after approval.'}
  $el=$hit.element
  $expand=$null; $toggle=$null; $invoke=$null
  $hasExpand=$el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$expand)
  $hasToggle=$el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$toggle)
  $hasInvoke=$el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)
  [void](Resolve-DesktopTarget $req.target $req.selfPid)
  Assert-DesktopTime $req
  if ($hasExpand -and $expand.Current.ExpandCollapseState -ne 'LeafNode') {
    if ($expand.Current.ExpandCollapseState -ne 'Expanded') {$expand.Expand()}
    $mode='expanded'
  } elseif ($hasToggle) {
    $before=$toggle.Current.ToggleState
    $toggle.Toggle()
    $mode='toggled'
  } elseif ($hasInvoke) {
    $invoke.Invoke()
    $mode='invoked'
  } else { throw 'The app does not expose a supported control action.' }
  for ($i=0;$i -lt 10;$i++) {
    Start-Sleep -Milliseconds 75
    try {
      if (($mode -eq 'expanded' -and $expand.Current.ExpandCollapseState -eq 'Expanded') -or
          ($mode -eq 'toggled' -and $toggle.Current.ToggleState -ne $before)) {
        return @{verified=$true;message=($req.label+' '+$mode+'.')}
      }
      if ($mode -eq 'invoked' -and (![NusHands]::IsWindow($h) -or ![NusHands]::IsWindowEnabled($h))) {
        return @{verified=$true;message=('Used '+$req.label+'. The original window closed or became inactive.')}
      }
    } catch {break}
  }
  return @{verified=$false;message=('Requested '+$req.label+'. The app did not expose a verifiable outcome. Check before retrying.')}
}

function Get-TabCount($h) {
  $cond=[System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty,[System.Windows.Automation.ControlType]::TabItem)
  return $AE::FromHandle($h).FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond).Count
}
function Invoke-DesktopShortcut($req,$h) {
  $key=[string]$req.key
  $keys=@{'ctrl+t'=@(17,84);'ctrl+l'=@(17,76);'ctrl+f'=@(17,70);'ctrl+s'=@(17,83);
    'ctrl+shift+p'=@(17,16,80);'ctrl+h'=@(17,72);'ctrl+j'=@(17,74);'f5'=@(116);
    'ctrl+b'=@(17,66);'ctrl+i'=@(17,73);'ctrl+u'=@(17,85);'ctrl+shift+t'=@(17,16,84);
    'ctrl+tab'=@(17,9);'ctrl+shift+tab'=@(17,16,9);'ctrl+shift+y'=@(17,16,89);
    'ctrl+p'=@(17,80);'ctrl+shift+f'=@(17,16,70);'ctrl+n'=@(17,78);'ctrl+m'=@(17,77);
    'ctrl+shift+l'=@(17,16,76);'shift+f5'=@(16,116);'ctrl+1'=@(17,49);'ctrl+2'=@(17,50);
    'ctrl+3'=@(17,51);'ctrl+e'=@(17,69);'ctrl+shift+s'=@(17,16,83);
    'ctrl+k'=@(17,75);'ctrl+g'=@(17,71)}[$key]
  if (!$keys) {throw 'Unsupported shortcut.'}
  if (![NusHands]::Activate($h)) {throw 'Could not focus the approved window.'}
  $focus=$AE::FocusedElement
  if (!$focus -or $focus.Current.IsPassword) {throw 'Cannot verify a safe keyboard target.'}
  $before=$focus.GetRuntimeId() -join '.'
  $tabKey=$key -in @('ctrl+t','ctrl+shift+t')
  if ($tabKey) {$count=Get-TabCount $h}
  Assert-DesktopTime $req
  if (![NusHands]::SafeChord($h,$req.target.pid,$req.target.title,[int[]]$keys)) {throw 'Focus changed or modifier keys are down. Check the window.'}
  for ($i=0;$i -lt 8;$i++) {
    Start-Sleep -Milliseconds 100
    if ([NusHands]::GetForegroundWindow() -ne $h) {break}
    if ($tabKey -and (Get-TabCount $h) -gt $count) {return @{verified=$true;message='A new tab opened.'}}
    $focus=$AE::FocusedElement
    if (!$focus) {continue}
    $pattern=@{'ctrl+f'='find|search';'ctrl+l'='address|location|url';'ctrl+shift+p'='command palette|command input';'ctrl+shift+f'='find|search';'ctrl+e'='search';'ctrl+k'='search|switch';'ctrl+g'='search'}[$key]
    if ($pattern -and ($focus.GetRuntimeId() -join '.') -ne $before -and $focus.Current.Name -match $pattern) {
      return @{verified=$true;message=('Focused '+$focus.Current.Name+'.')}
    }
    $title=[NusHands]::Title($h)
    if ($title -cne $req.target.title -and (($key -eq 'ctrl+s' -and $req.target.title -match '^\*' -and $title -ceq $req.target.title.Substring(1)) -or
        ($key -eq 'ctrl+h' -and $title -match 'History') -or ($key -eq 'ctrl+j' -and $title -match 'Downloads'))) {
      return @{verified=$true;message=('Verified '+$key+' in '+$req.target.process+'.')}
    }
  }
  return @{verified=$false;message=('Sent '+$key+' to '+$req.target.process+'. The result could not be verified. Check before retrying.')}
}

function Wait-DesktopMedia($operation,$resultType) {
  $method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
  } | Select-Object -First 1
  $task=$method.MakeGenericMethod($resultType).Invoke($null,@($operation))
  if (!$task.Wait(1800)) {throw 'Media session timed out. Check the player.'}
  return $task.Result
}
function Get-MediaIdentity($session) {
  $props=Wait-DesktopMedia $session.TryGetMediaPropertiesAsync() ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime])
  return ($props.Title+'|'+$props.Artist+'|'+$props.TrackNumber)
}
function Invoke-DesktopMedia($req) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $managerType=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
  $manager=Wait-DesktopMedia $managerType::RequestAsync() $managerType
  $session=$manager.GetCurrentSession()
  if (!$session) {return @{verified=$false;message='No active Windows media session.'}}
  $action=[string]$req.action
  $info=$session.GetPlaybackInfo()
  $expected=@{play='Playing';pause='Paused';stop='Stopped'}[$action]
  if ($expected -and $info.PlaybackStatus.ToString() -eq $expected) {
    return @{verified=$true;message=('Playback is already '+$expected.ToLower()+'.')}
  }
  $feature=@{play='IsPlayEnabled';pause='IsPauseEnabled';stop='IsStopEnabled';next='IsNextEnabled';previous='IsPreviousEnabled'}[$action]
  if (!$feature -or !$info.Controls.$feature) {return @{verified=$false;message='The current player does not support this request.'}}
  if (!$expected) {$before=Get-MediaIdentity $session}
  Assert-DesktopTime $req
  $operation=switch ($action) {
    'pause' {$session.TryPauseAsync()}
    'play' {$session.TryPlayAsync()}
    'stop' {$session.TryStopAsync()}
    'next' {$session.TrySkipNextAsync()}
    'previous' {$session.TrySkipPreviousAsync()}
  }
  if (!(Wait-DesktopMedia $operation ([bool]))) {return @{verified=$false;message='The media player declined the request.'}}
  for ($i=0;$i -lt 4;$i++) {
    Start-Sleep -Milliseconds 230
    if ($expected -and $session.GetPlaybackInfo().PlaybackStatus.ToString() -eq $expected) {
      return @{verified=$true;message=('Playback '+$expected.ToLower()+'.')}
    }
    if (!$expected) {
      $after=Get-MediaIdentity $session
      if ($before -ne '||0' -and $after -ne '||0' -and $before -ne $after) {return @{verified=$true;message='The current track changed.'}}
    }
  }
  return @{verified=$false;message='The player accepted the request but the change could not be verified.'}
}
