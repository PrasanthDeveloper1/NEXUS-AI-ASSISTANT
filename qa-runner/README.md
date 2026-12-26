# NEXUS Search v3 QA runner

Run Start-QA.cmd from Explorer. Close the normal NEXUS session first, or pass -Isolated to run a separate QA profile alongside it. The QA profile contains a copy of the saved file index and dedicated local test settings. It uses no API credentials. AI providers are disabled for search QA, which exercises deterministic file-search routing.

The adapter opens a temporary loopback Chromium debugging endpoint in the dedicated NEXUS session. It observes rendered control bounds and text, sends mouse and keyboard events through Chromium, and captures screenshots of the overlay. It uses Windows UI Automation for Notepad verification and Explorer COM for folder verification. No production source or packaged files are changed. The temporary session is closed via its Quit NEXUS menu when testing finishes.

Start-QA.cmd runs all 14 cases, with physical speech marked NOT TESTED unless -Voice is supplied. To test physical voice, close the normal NEXUS session, run Start-QA.cmd -Voice and speak the prompted commands with Ctrl+Alt. Two simultaneous NEXUS instances can compete for the global voice shortcut. Exact transcription requires human review.

Start-QA.cmd -ProbeOnly verifies desktop adapter access and writes a report. -IndexWaitSeconds 900 sets the index completion deadline. -Build accepts another packaged executable.

Reports are saved under Downloads\NEXUS-Phase-1-4-QA\Search-v3-Auto-<timestamp>. JSON, TXT, HTML, PDF and PNG evidence are generated automatically. Timing samples include adapter transport and observation. The PDF uses the installed Electron runtime. No additional packages or AI model calls are required for typed search testing.

The report records first responses, retries, blocked operations and untested cases. Inspect actual evidence before treating a scenario as verified. Keep private windows closed if running tests that capture the entire desktop for independent Notepad or Explorer verification.
