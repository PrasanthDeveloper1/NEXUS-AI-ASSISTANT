# Phase 3 — Windows and application control

Use Quick Ask on the ARC Reactor or hold Ctrl + Alt with Open mic off. Enable Hands. Leave Safety checks enabled. Desktop commands use the Windows controls directly. A supported command that fails returns a reason instead of retrying through screen clicks.

| Goal | Example | What NEXUS checks |
| --- | --- | --- |
| Find the active application | Which app is active? | The window captured when input opened still exists with the same process and title. |
| See other windows | List open windows | Windows returns visible and minimized application windows. |
| Open an app | Open Notepad | An existing matching window is focused or the Start menu launch is verified. |
| Change application | Switch to Chrome | Windows reports the chosen window in front. |
| Go back | Switch back to my previous application | Recent foreground handles are matched to current windows. If history is unavailable, NEXUS uses the next eligible visible window in the stacking order. |
| Arrange windows | Open Chrome and Notepad side by side | Review left and right targets. Both rectangles must match the first window's monitor work area. |
| Keep one application | Minimize everything except PowerPoint | Review all affected windows. Matching PowerPoint windows are excluded and rechecked. |
| Change size | Maximize this window / Restore Notepad / Snap Chrome left | The window state or position is read back. |
| Close | Close this window | Review the window title. A save prompt stays with you. NEXUS checks whether the window actually closed. |
| Menus and buttons | Open the File menu in Notepad / Click the OK button in Calculator | The exact visible control must be accessible, enabled and unique. NEXUS rechecks its identity after approval. |
| Shortcuts | Press Ctrl+T in Chrome / Open command palette in VS Code / Start slide show in PowerPoint | Review the shortcut and target. NEXUS only sends supported combinations to the verified foreground application. |
| Playback | Pause the video / Resume music / Next track / Previous track / Stop playback | The active Windows media session must support the action. NEXUS checks the playback state or track information. |
| Sound | Set volume to 35 percent / Mute speakers / Lower volume by 10% | The default device is read back. A positive level can also unmute that device. |
| Display | Set brightness to 60% / Lower brightness by 10% | Checks the internal panel or a single supported DDC/CI display. The lower limit is 5%. |

## Approvals and limits

Close, side-by-side layouts, group minimization, buttons, menus and shortcuts require the on-screen Yes button. Not now declines. Escape stops further steps. A Windows action already sent can finish. Completed changes may remain after a partial failure. Check the result before retrying.

If several windows match, focus the desired one and use “this window.” Some applications expose custom controls with no usable automation identity or no observable outcome. NEXUS reports an unverified action in that case. It never assumes an invoked button saved, submitted or sent something. A browser must publish a Windows media session for playback control.

## Validation

The Phase 3 checks in scripts/test-phase3.js use simulated applications and hardware for safety and error cases. scripts/test-phase3-windows.js creates two temporary Windows forms and only targets those forms. A separate live pass should cover the four original roadmap commands through both input methods, real shortcut effects, media sessions, audio and brightness hardware. Record first responses and confirm both successes and refusals.
