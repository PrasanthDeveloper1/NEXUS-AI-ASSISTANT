# NEXUS research integrations

NEXUS keeps a single task supervisor, action engine, consent system, and
screen-verification loop. The downloaded repositories inform narrow adapters
and evaluation work; they do not run as competing desktop agents.

| Repository | License | NEXUS use |
| --- | --- | --- |
| Microsoft UFO | MIT | Planner boundaries and task decomposition pattern |
| Agent-S | Apache-2.0 | Compact trajectory reflection and recovery pattern |
| FlaUI | MIT | Self-contained Windows UIA helper; used only when NEXUS's native probe finds no controls |
| OmniParser | MIT repository; selected detector weight follows the repository's documented v3 source | Optional visual-box fallback after both Windows UIA readers return no controls |
| browser-use | MIT | Installed in an isolated Python environment for reference; its separate agent loop is not launched |
| WindowsAgentArena | MIT | Repeatable task-evaluation approach, not a NEXUS runtime dependency |

FlaUI is built as a self-contained helper and remains a fallback to NEXUS's
native Windows UIA probe. OmniParser's documented v3 YOLOv9-E detector is
installed with its model weights in an isolated CPU PyTorch environment. It
runs only when both accessibility readers find no controls and returns
unlabeled candidate boxes; NEXUS still uses the screenshot and OCR to decide
what a box represents. The separate Florence caption model is omitted to keep
storage and memory use down.

The browser-use package is installed but does not run a second planner or
action loop. When NEXUS opens a Chromium browser for a web task, it uses a
separate persistent browser profile and enables a localhost CDP endpoint.
NEXUS reads only the page matching the foreground window title; all browser
input stays in its guarded Hands action engine. Firefox stays on the visible
desktop route. UFO, Agent-S and WindowsAgentArena contribute adapted
planning, recovery and evaluation patterns, not separate runtime agents.
