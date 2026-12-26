# NEXUS 400-Prompt Automated Backtest Report

- **Run ID:** `20261222-141910`
- **Timestamp:** 2026-12-22T08:49:10.092Z -> 2026-12-22T08:49:51.041Z
- **Mode:** `l2` | **Live L3:** `false` | **Semantic Router:** `all-MiniLM-L6-v2 ONNX`
- **Windows Rollback Status:** Not required (L1/L2 read-only & sandbox only)

## Overall Results (400 Prompts)

| Metric | All (400) | Set A (200) | Set B (200) |
| :--- | :---: | :---: | :---: |
| **Complete (100% Real Verified)** | **51 (12.8%)** | 29 (14.5%) | 22 (11.0%) |
| **Incomplete (Classified Gaps/Guards/VLM)** | **349 (87.3%)** | 171 (85.5%) | 178 (89.0%) |
| **Errors (Crashes / Bugs / False Routes)** | **0 (0.0%)** | 0 (0.0%) | 0 (0.0%) |

## Incomplete Breakdown by Root Cause

| Reason Code | Count | Meaning |
| :--- | :---: | :--- |
| `needs_interactive_gui_vlm` | 174 | Requires live visual screen observation / desktop click loop (HandsAgent) |
| `approval_declined` | 70 | approval_declined |
| `unmatched_guarded_intent` | 43 | Safety-critical prompt not yet mapped to an explicit confirm:true guard |
| `guarded_safety_dry_run` | 21 | Destructive / session-exit / external-send verified safely at confirmation guard |
| `requires_live_app_or_browser` | 15 | Verified against Chrome Ext/COM spy; live attached app session needed |
| `partial_compound` | 14 | Multi-step command completed partial clauses before an unmatched clause |
| `live_l3_not_run` | 9 | Reversible OS workflow verified in L2 spy; pass --live for real OS check |
| `missing_local_app_or_com` | 3 | Target app, COM object, or hardware feature (e.g. DDC brightness) unavailable |

## Category Scoreboard (Set A 1–12 & Set B 1–11)

| Set & Category | Total | Complete | Incomplete | Errors | Complete % |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Set A — 1. Desktop and basic Windows controls (1–20) | 20 | 1 | 19 | 0 | 5.0% |
| Set A — 2. Window management and multitasking (21–40) | 20 | 2 | 18 | 0 | 10.0% |
| Set A — 3. File Explorer and file management (41–65) | 25 | 7 | 18 | 0 | 28.0% |
| Set A — 4. Application management and Windows Search (66–80) | 15 | 1 | 14 | 0 | 6.7% |
| Set A — 5. Windows settings and personalization (81–100) | 20 | 5 | 15 | 0 | 25.0% |
| Set A — 6. Wi-Fi, Bluetooth and external devices (101–120) | 20 | 3 | 17 | 0 | 15.0% |
| Set A — 7. Audio, display and accessibility controls (121–140) | 20 | 1 | 19 | 0 | 5.0% |
| Set A — 8. Web browser automation (141–155) | 15 | 1 | 14 | 0 | 6.7% |
| Set A — 9. Office and productivity applications (156–170) | 15 | 0 | 15 | 0 | 0.0% |
| Set A — 10. Email, communication and meetings (171–180) | 10 | 0 | 10 | 0 | 0.0% |
| Set A — 11. System monitoring, maintenance and security (181–195) | 15 | 7 | 8 | 0 | 46.7% |
| Set A — 12. Multi-step and intelligent automation (196–200) | 5 | 1 | 4 | 0 | 20.0% |
| Set B — 1. Browser and internet automation (1–25) | 25 | 0 | 25 | 0 | 0.0% |
| Set B — 2. Desktop and window management (26–40) | 15 | 0 | 15 | 0 | 0.0% |
| Set B — 3. File and folder automation (41–60) | 20 | 5 | 15 | 0 | 25.0% |
| Set B — 4. Application automation (61–80) | 20 | 1 | 19 | 0 | 5.0% |
| Set B — 5. Voice, audio and media control (81–95) | 15 | 0 | 15 | 0 | 0.0% |
| Set B — 6. Windows settings and system control (96–115) | 20 | 7 | 13 | 0 | 35.0% |
| Set B — 7. Productivity and office automation (116–135) | 20 | 1 | 19 | 0 | 5.0% |
| Set B — 8. Email, messaging and communication (136–150) | 15 | 1 | 14 | 0 | 6.7% |
| Set B — 9. Development and AI project automation (151–170) | 20 | 3 | 17 | 0 | 15.0% |
| Set B — 10. Intelligent multi-step commands (171–190) | 20 | 3 | 17 | 0 | 15.0% |
| Set B — 11. Advanced conversational and context-aware commands (191–200) | 10 | 1 | 9 | 0 | 10.0% |

---
Files written: `complete.json`, `incomplete.json`, `errors.json`, `all-400.json`, `snapshot-diff.json`, `summary.md`
