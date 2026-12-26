# NEXUS local file search

Open Quick Ask from the ARC Reactor or use push-to-talk. File search runs on the CPU and can work offline. Hands must be on to open or reveal an item. Open-mic requests are blocked for these commands. Press Escape to stop an active search.

| Example | What to expect |
| --- | --- |
| File search status | Number of indexed entries, roots and any reported coverage limits |
| Find NEXUS-IDX-NEW-01 | Direct local search by name, including numbered filenames |
| Find folder Blue Lantern zero one | With Open mic off, hold Ctrl+Alt while speaking and release. Looks for a folder such as Blue-Lantern-01 |
| Find my resume | Ranked results with full paths. Choose a numbered button or say “Open result 2” within two minutes |
| Open my latest resume PDF | Opens a unique most recently modified match after indexing. Ties need a choice |
| Find all PDFs on D drive | Match count and up to 12 results, three per page |
| Locate final year project | Names containing all the words |
| Find folder final year project | Folders only |
| Show videos larger than 1 GB | Size comparison uses powers of 1024 |
| Find yesterday's screenshots | Image names containing “screenshot” modified yesterday |
| Find the presentation I edited last week | Previous Monday through Sunday by local modification time |
| Open the folder containing my resume | Show the selected result in Explorer |
| Find documents containing artificial intelligence | Search extracted text on demand |
| Find documents about machine learning | Rank opening passages with the bundled CPU language model when available |
| Find duplicate videos | Group files with matching size and SHA-256. Nothing is deleted |

## Scope and privacy

The background process discovers fixed drives and scans the current profile and accessible local folders. It skips other profiles, links and junctions, dot-prefixed names, Windows system and application folders, AppData, node_modules and some temporary names. Removable and network drives are outside automatic discovery. The index is capped at 1.2 million entries. An initial scan takes time. A saved snapshot is refreshed at startup, then filesystem notifications and a periodic scan keep it current. Results can be incomplete during refresh. Queries run against indexed names in memory, without calling Everything or requiring administrator rights.

The per-user snapshot in %APPDATA%\NEXUS\companion\file-search\index.jsonl stores names, paths, file metadata and up to 100 recent search selections. It does not store extracted document text. Clearing task data also clears this snapshot. Searching again rebuilds it.

Content search checks 128 eligible PDF, DOCX, TXT and Markdown files per batch, newest first, up to 8 MiB each. Next displays more results in the current batch. Search older checks the following batch, even when the first batch returned no matches. Narrow the search with a filename or location, for example “Find a document containing cobalt lantern in Downloads”. Text extraction is bounded to the first 750,000 characters and topic matching samples the opening passages. Scans without selectable text need OCR elsewhere. Duplicate searches consider the newest 5,000 matching entries, hashing at most 500 files and 8 GiB per request. Hard links are counted once.

Search results distinguish files and folders. A numbered button refers to the displayed search for up to two minutes. NEXUS rechecks file identity, size, modification and change timestamps before opening a result. If the file changed, run the search again. A fresh search invalidates the previous buttons. Bare “Find” requests default to local search. Specify “online” or a website for web searches.

File search status shows how many folders the current scan has visited, elapsed time and the last completion time when ready. Live updates run independently of the six-hour full scan schedule. Use a disposable folder in Downloads for testing. The Windows temporary directory is normally inside excluded AppData.

Use a full path or a separately focused Explorer window when asking NEXUS to create a folder. These search commands locate existing items and do not change the folder-creation approval rules.

## Verification

Run npm test for parser, selection safety, cache, watcher and workflow checks. From the repository root run node_modules\electron\dist\electron.exe scripts/test-packaged-search.js to exercise the selected portable archive through Electron. The optional --benchmark switch measures read-only fixed-drive searches. The optional --explorer switch opens a new temporary folder and checks its exact path through Windows Explorer.
