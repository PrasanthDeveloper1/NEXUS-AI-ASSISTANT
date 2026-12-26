# NEXUS Voice and file management

Use Quick Ask on the ARC Reactor or hold Ctrl + Alt with Open mic off. Keep Hands and Safety checks on. File plans show the actual paths. Read the full scrollable preview and press Yes or Not now. Saying yes cannot approve one of these plans. Escape cancels pending approval or stops subsequent steps. A Windows operation already in progress can finish.

## Voice and search

- Find folder Silver Meadow eight five three seven
- Find Day 4 PPT on my computer
- Find files with extension .csv in my Downloads folder over 2 megabytes
- Find Excel files modified yesterday
- Find files modified on 2026-12-23
- Find duplicate files on my D drive
- Search index status

A possible voice match is a suggestion. Check the path, then choose a numbered result or use Edit search. A search miss can also be edited. A new search replaces the previous result set. Numbered choices expire after two minutes. Status shows the last search time, the lookup time, the last push-to-talk transcription time if available, the index JavaScript heap and Electron working sets. Shared pages can be counted more than once. External model processes are separate.

Duplicate search compares same-size files by SHA-256. It reports coverage and skips. Each query considers up to 5,000 candidates, 500 hash attempts and 8 GiB of data. It never deletes duplicates.

## File plans

- Create a folder named Project Alpha on my desktop
- Create a text file named Notes in Documents
- Rename the selected file to Final Report
- Copy folder Project Alpha from Desktop to Documents
- Move all PDF files from Downloads into a new folder named Reports
- Copy the selected items to Documents
- Organize my Downloads folder by file type
- Find Day 4 PPT, copy it into Training Materials and open that folder
- Copy result one to Documents
- Delete the selected file
- Undo the last file operation

A named transfer destination other than a known Windows folder is relative to the source folder. Check the proposed absolute path. For ambiguous results, search first and use a visible result number. Select items in one verified Explorer window. Folder context is captured separately for Quick Ask and push-to-talk. Use full paths if Explorer tabs prevent verification.

The new workflow is limited to ordinary items under the user profile. It rejects linked paths, protected roots, hidden dot folders and AppData. Use an existing parent for explicit paths. Bulk filters and organization operate on top-level files. Each plan accepts up to 250 source items and 20,000 entries per source tree. Copying a folder includes its subfolders. Organization creates extension folders. Name conflicts stop the plan without overwriting. Moves require the same drive.

The current session keeps up to 20 recent operations. Undo reverses verified moves and renames, recycles unchanged copies and created files, and removes only empty folders created by the plan. Restore recycled items in the Windows Recycle Bin. An edited, replaced or moved item can block undo. A failed copy can leave a partial destination for inspection. Review the status before retrying.

## Verification scope

Focused checks use disposable folders. Windows moves use the native workflow. Recycle Bin and application opening are simulated in the file-plan tests. Physical microphone, Explorer interaction, actual recycling, performance benchmarks and comprehensive backtesting require live acceptance.
