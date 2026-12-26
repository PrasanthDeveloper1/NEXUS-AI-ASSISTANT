'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const KNOWN_FOLDERS = {
  downloads: 'Downloads',
  download: 'Downloads',
  documents: 'Documents',
  document: 'Documents',
  docs: 'Documents',
  desktop: 'Desktop',
  pictures: 'Pictures',
  picture: 'Pictures',
  photos: 'Pictures',
  screenshots: path.join('Pictures', 'Screenshots'),
  videos: 'Videos',
  video: 'Videos',
  music: 'Music',
  home: ''
};

const EXT_ALIASES = {
  pdf: ['.pdf'],
  word: ['.docx', '.doc'],
  doc: ['.docx', '.doc'],
  docx: ['.docx', '.doc'],
  excel: ['.xlsx', '.xls', '.csv'],
  spreadsheet: ['.xlsx', '.xls', '.csv'],
  xlsx: ['.xlsx', '.xls'],
  csv: ['.csv'],
  ppt: ['.pptx', '.ppt'],
  pptx: ['.pptx', '.ppt'],
  powerpoint: ['.pptx', '.ppt'],
  presentation: ['.pptx', '.ppt'],
  text: ['.txt', '.md'],
  txt: ['.txt'],
  markdown: ['.md'],
  md: ['.md'],
  image: ['.png', '.jpg', '.jpeg', '.webp'],
  photo: ['.png', '.jpg', '.jpeg', '.webp'],
  png: ['.png'],
  jpg: ['.jpg', '.jpeg'],
  jpeg: ['.jpeg', '.jpg'],
  zip: ['.zip'],
  archive: ['.zip', '.rar', '.7z'],
  mp3: ['.mp3'],
  audio: ['.mp3', '.wav', '.m4a'],
  video: ['.mp4', '.mkv', '.mov'],
  mp4: ['.mp4']
};

const DANGEROUS_EXTS = new Set(['.exe', '.msi', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.scr', '.com']);

function resolveKnownFolder(name, homedir = os.homedir()) {
  const key = String(name || '').trim().toLowerCase().replace(/\s+folder$/i, '').trim();
  const rel = KNOWN_FOLDERS[key];
  if (rel === undefined) return null;
  return rel ? path.resolve(homedir, rel) : path.resolve(homedir);
}

function normTokens(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreFilenameMatch(fileName, queryTokens) {
  if (!queryTokens.length) return 0;
  const stem = path.basename(fileName, path.extname(fileName));
  const fTokens = normTokens(stem);
  const joinedFile = fTokens.join(' ');
  const joinedQuery = queryTokens.join(' ');
  let matched = 0;
  for (const qt of queryTokens) {
    if (fTokens.some((ft) => ft === qt || ft.startsWith(qt) || ft.includes(qt))) matched++;
  }
  if (!matched) return 0;
  let score = matched / queryTokens.length;
  if (joinedFile === joinedQuery) score += 1.0;
  else if (joinedFile.includes(joinedQuery)) score += 0.5;
  return score;
}

function findMatchingLocalFiles({ query, extList = null, folder = null, homedir = os.homedir(), limit = 8 }) {
  const dirs = folder
    ? [folder]
    : ['Downloads', 'Documents', 'Desktop', 'Pictures', 'Videos'].map((f) => path.join(homedir, f));
  const queryTokens = normTokens(query);
  const hits = [];

  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      if (!ent.isFile() || ent.name.startsWith('.')) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (extList && extList.length && !extList.includes(ext)) continue;
      const fullPath = path.join(dir, ent.name);
      const score = queryTokens.length ? scoreFilenameMatch(ent.name, queryTokens) : 0.6;
      if (score <= 0) continue;
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(fullPath).mtimeMs; } catch (_) {}
      hits.push({ name: ent.name, path: fullPath, ext, folder: path.basename(dir), score, mtimeMs });
    }
  }

  hits.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs || a.name.length - b.name.length);
  return hits.slice(0, limit);
}

function matchExplorerIntent(clean) {
  // These are whole navigation requests. Never send the name of a drive to
  // the app launcher or grant file-write access outside the home directory.
  if (/^(?:open|show|go to) (?:this pc|my computer)$/i.test(clean)) {
    return {id:'open_this_pc',category:'files',title:'Open This PC',modify:false,confirm:false,params:{}};
  }
  const nav = clean.match(/^(?:open (?:this pc|my computer|file explorer) (?:and |then )+)?(?:open|show|go to|navigate to) (?:the )?(?:([^\\/:*?"<>|\x00-\x1f]{1,128}?) (?:folder|directory) (?:on|in|from) (?:the )?)?(?:drive ([a-z])|([a-z]):? drive|([a-z]):\\?)$/i);
  if (nav && (!nav[1] || (!/[. ]$/.test(nav[1]) && !/\b(?:then|and open)\b/i.test(nav[1])))) {
    const drive = (nav[2] || nav[3] || nav[4]).toUpperCase();
    return {id:'open_drive_folder',category:'files',title:'Open ' + (nav[1] || drive + ' drive'),modify:false,confirm:false,params:{drive,leaf:nav[1] || ''}};
  }
  // 0. Open File Explorer or resolved path folder ("open folder \"...\"" from workingMemory)
  if (/^(?:open|launch|start)\s+(?:windows\s+)?file\s+explorer$/i.test(clean)) {
    return { id: 'open_folder', category: 'files', title: 'Open File Explorer', modify: false, confirm: false, firm: false, params: { folder: 'home' } };
  }
  const openExpAndNav = clean.match(/^open\s+file\s+explorer\s+and\s+(?:navigate|go)\s+to\s+(?:my\s+|the\s+)?(downloads?|documents?|desktop|pictures?|photos?|videos?|music|screenshots?)(?:\s+folder|\s+directory)?$/i);
  if (openExpAndNav) {
    const fKey = openExpAndNav[1].toLowerCase();
    return { id: 'open_folder', category: 'files', title: `Open ${fKey} folder`, modify: false, confirm: false, firm: false, params: { folder: fKey } };
  }
  const openExactFolder = clean.match(/^open\s+folder\s+["']?(.{2,220}?)["']?$/i);
  if (openExactFolder) {
    return { id: 'open_folder', category: 'files', title: `Open folder "${path.basename(openExactFolder[1].trim())}"`, modify: false, confirm: false, firm: false, params: { rawFolder: openExactFolder[1].trim() } };
  }

  // 1. Open well-known folders directly (A#41-45)
  const folderOpen = clean.match(/^(?:open|show|go\s+to)\s+(?:my\s+|the\s+)?(downloads?|documents?|desktop|pictures?|photos?|videos?|music|screenshots?)(?:\s+folder|\s+directory)?$/i);
  if (folderOpen) {
    const fKey = folderOpen[1].toLowerCase();
    return {
      id: 'open_folder',
      category: 'files',
      title: `Open ${fKey} folder`,
      modify: false,
      confirm: false,
      firm: false,
      params: { folder: fKey }
    };
  }

  // 1b. Available disk space across drives (A#192, B#103)
  if (/^(?:show|check|list|get)\s+(?:my\s+)?available\s+(?:disk|storage)\s+space(?:\s+on\s+all\s+drives)?$/i.test(clean)
    || /^(?:check\s+my\s+c\s+drive\s+storage(?:\s*,\s*identify\s+.*)?)$/i.test(clean)) {
    return { id: 'disk_space', category: 'diagnostics', title: 'Check available disk space', modify: false, confirm: false, firm: false, params: {} };
  }

  // 1c. Batch extract all ZIPs in a known folder (B#52, B#185)
  const batchUnzip = clean.match(/^(?:find\s+all\s+zip\s+files\s+in\s+(downloads?|documents?|desktop)\s+and\s+extract\s+them(?:\s+into\s+separate\s+folders)?|search\s+(?:my\s+)?(downloads?|documents?|desktop)(?:\s+folder)?\s+for\s+(?:the\s+)?latest\s+zip\s+file,\s*extract\s+it(?:,\s*and\s+open\s+the\s+extracted\s+folder)?|extract\s+all\s+zip\s+files\s+in\s+(downloads?|documents?|desktop))$/i);
  if (batchUnzip) {
    const f = (batchUnzip[1] || batchUnzip[2] || batchUnzip[3] || 'downloads').toLowerCase();
    const latestOnly = /latest\s+zip/i.test(clean);
    return { id: 'batch_unzip', category: 'files', title: `${latestOnly ? 'Extract latest ZIP' : 'Extract all ZIPs'} in ${f}`, modify: true, confirm: false, firm: false, params: { folder: f, latestOnly, openExtracted: /open\s+the\s+extracted/i.test(clean) } };
  }

  // 1d. Latest file / batch image find + rename/move/copy inside homedir (A#196, B#42, B#49, B#50, B#173, B#177)
  const imgOrganize = clean.match(/^find\s+all\s+(?:jpg\s+|png\s+)?images?\s+in\s+(downloads?|documents?|desktop|pictures?),?\s+(?:create\s+a\s+folder\s+named\s+["']?([^"']+?)["']?,?\s+and\s+)?(copy|move)\s+them\s+(?:into|to)\s+(?:a\s+new\s+folder\s+named\s+["']?([^"']+?)["']?|it)$/i);
  if (imgOrganize) {
    const srcFolder = imgOrganize[1].toLowerCase();
    const dstFolderName = (imgOrganize[2] || imgOrganize[4] || 'Collected Images').trim();
    const op = imgOrganize[3].toLowerCase();
    return { id: 'organize_images', category: 'files', title: `${op === 'copy' ? 'Copy' : 'Move'} images from ${srcFolder} to ${dstFolderName}`, modify: true, confirm: false, firm: false, params: { srcFolder, dstFolderName, op } };
  }
  const latestTransfer = clean.match(/^find\s+(?:the\s+)?latest\s+(pdf|docx?|word|excel|xlsx?|zip)\s+(?:file\s+)?(?:in\s+(?:my\s+)?(downloads?|documents?|desktop)\s*(?:folder)?(?:,\s*|\s+and\s+))?(?:rename\s+it\s+to\s+["']?([^"',]+?)["']?(?:,?\s+and\s+)?)?(?:move\s+it\s+to\s+(?:my\s+)?([a-z0-9 ._-]{2,40}?)(?:\s+folder)?)?$/i)
    || clean.match(/^rename\s+(?:the\s+)?latest\s+downloaded\s+(pdf|docx?|xlsx?|zip)\s+to\s+["']?([^"']+?)["']?$/i);
  if (latestTransfer) {
    const isRenameOnly = /^rename\b/i.test(clean);
    const extKey = latestTransfer[1].toLowerCase();
    const srcFolder = isRenameOnly ? 'downloads' : (latestTransfer[2] || 'downloads').toLowerCase();
    const newName = isRenameOnly ? latestTransfer[2].trim() : (latestTransfer[3] || '').trim();
    const dstFolder = isRenameOnly ? null : (latestTransfer[4] ? latestTransfer[4].trim() : null);
    if (newName || dstFolder) {
      return { id: 'latest_transfer', category: 'files', title: `Update latest ${extKey} from ${srcFolder}`, modify: true, confirm: false, firm: false, params: { extKey, srcFolder, newName, dstFolder } };
    }
  }

  // 1e. Find / open latest by extension OR find all by extension (B#44, B#55, B#59, B#130)
  const findExt = clean.match(/^(?:find\s+all\s+(?:the\s+)?(pdf|docx?|excel|xlsx?|zip|image|photo)s?(?:\s+files?)?(?:\s+in\s+(downloads?|documents?|desktop|pictures?))?(?:\s+and\s+open\s+(?:the\s+)?most\s+recently\s+modified\s+one)?|(?:open|find)\s+(?:the\s+)?(?:latest|most\s+recently\s+modified)\s+(pdf|docx?|excel|xlsx?|word|image|photo)(?:\s+(?:file|document))?(?:\s+(?:from|in)\s+(downloads?|documents?|desktop|pictures?))?(?:\s+and\s+open\s+it)?)$/i);
  if (findExt) {
    const extRaw = (findExt[1] || findExt[3] || 'pdf').toLowerCase();
    const fRaw = (findExt[2] || findExt[4] || '').toLowerCase() || null;
    const openTop = /\bopen\b/i.test(clean);
    return { id: 'find_ext_files', category: 'files', title: `${openTop ? 'Open latest' : 'Find all'} ${extRaw} files`, modify: false, confirm: false, firm: false, params: { extList: EXT_ALIASES[extRaw] || ['.' + extRaw], folder: fRaw, openTop } };
  }

  // 1f. Explicit safe move command resolved by WorkingMemory ("move \"C:\\...\" to documents")
  const explicitMove = clean.match(/^move\s+["']?(.+?)["']?\s+to\s+(downloads?|documents?|desktop|pictures?|videos?)$/i);
  if (explicitMove && !/\bselected\b/i.test(explicitMove[1])) {
    return { id: 'move_home_file', category: 'files', title: `Move "${path.basename(explicitMove[1])}" to ${explicitMove[2]}`, modify: true, confirm: false, firm: false, params: { rawPath: explicitMove[1].trim(), destinationFolder: explicitMove[2].toLowerCase() } };
  }

  // 2. Smart home-folder file finder & opener (fixes "open prasanth resume pdf from downloads folder")
  const openFileFrom = clean.match(/^(?:open|launch|show)\s+(?:the\s+|my\s+)?(.+?)\s+(?:in|from|inside)\s+(?:the\s+|my\s+)?(downloads?|documents?|desktop|pictures?|photos?|videos?|music|screenshots?)(?:\s+folder|\s+directory)?$/i);
  if (openFileFrom) {
    let rawQuery = openFileFrom[1].trim().replace(/\s+file$/i, '').trim();
    const folder = openFileFrom[2].toLowerCase();
    let extList = null;
    const tailExt = rawQuery.match(/\b(pdf|docx?|xlsx?|pptx?|csv|txt|md|png|jpe?g|zip|mp3|mp4|word(?:\s+doc(?:ument)?)?|excel|spreadsheet|powerpoint|presentation|image|photo)\b$/i);
    if (tailExt) {
      const eKey = tailExt[1].toLowerCase().split(/\s+/)[0];
      extList = EXT_ALIASES[eKey] || null;
      rawQuery = rawQuery.slice(0, tailExt.index).trim() || rawQuery;
    }
    if (rawQuery) {
      return {
        id: 'open_local_file',
        category: 'files',
        title: `Open "${rawQuery}" from ${folder}`,
        modify: false,
        confirm: false,
        firm: false,
        params: { query: rawQuery, extList, folder }
      };
    }
  }

  const openExtFile = clean.match(/^(?:open|launch|show)\s+(?:the\s+|my\s+)?(.+?\.(pdf|docx?|xlsx?|pptx?|txt|csv|md|png|jpe?g|zip|mp3|mp4))$/i)
    || clean.match(/^search\s+(?:this\s+folder|downloads?|documents?|desktop)\s+for\s+(?:a\s+file\s+(?:named|called)\s+)?(.+)$/i);
  if (openExtFile) {
    const isSearch = /^search\b/i.test(clean);
    const targetName = openExtFile[1].trim().replace(/^["']|["']$/g, '');
    const ext = path.extname(targetName).toLowerCase();
    return {
      id: isSearch ? 'search_local_files' : 'open_local_file',
      category: 'files',
      title: `${isSearch ? 'Search' : 'Open'} "${targetName}"`,
      modify: false,
      confirm: false,
      firm: false,
      params: { query: targetName, extList: ext ? [ext] : null, folder: /downloads/i.test(clean) ? 'downloads' : /documents/i.test(clean) ? 'documents' : /desktop/i.test(clean) ? 'desktop' : null }
    };
  }

  // 3. Explorer View Toggles: Hidden files & File extensions (A#49-50)
  if (/^(show|hide|enable|disable|toggle)\s+(?:the\s+)?hidden\s+files(?:\s+and\s+folders)?$/i.test(clean)) {
    const show = !/^(?:hide|disable)/i.test(clean);
    return { id: 'explorer_toggle', category: 'files', title: `${show ? 'Show' : 'Hide'} hidden files`, modify: true, confirm: false, firm: false, params: { setting: 'hidden', enable: show } };
  }
  if (/^(show|hide|enable|disable|toggle)\s+(?:the\s+)?(?:known\s+)?file(?:\s+name)?\s+extensions$/i.test(clean)) {
    const show = !/^(?:hide|disable)/i.test(clean);
    return { id: 'explorer_toggle', category: 'files', title: `${show ? 'Show' : 'Hide'} file name extensions`, modify: true, confirm: false, firm: false, params: { setting: 'extensions', enable: show } };
  }

  // 4. Create Folder / New Text File (A#51-52, B#43, B#48, B#54, B#179, B#192)
  const datedNote = clean.match(/^create\s+(?:a\s+)?(?:text\s+file|note)\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{1,80})["']?\s+and\s+write\s+today'?s?\s+date\s+(?:inside\s+it|in\s+it)$/i);
  if (datedNote) {
    const rawName = datedNote[1].trim();
    const fileName = path.extname(rawName) ? rawName : `${rawName}.txt`;
    return {
      id: 'explorer_create_item',
      category: 'files',
      title: `Create dated note "${fileName}"`,
      modify: true,
      confirm: false,
      firm: false,
      params: { kind: 'file', name: fileName, folder: 'documents', initialContent: `Date: ${new Date().toISOString().slice(0, 10)}\n` }
    };
  }
  const mkFolder = clean.match(/^(?:create|make|new)\s+(?:a\s+)?(?:new\s+)?folder\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{1,80}?)["']?(?:\s+(?:in|inside|on)\s+(?:my\s+|the\s+)?(downloads?|documents?|desktop|pictures?|videos?))?$/i);
  if (mkFolder) {
    return {
      id: 'explorer_create_item',
      category: 'files',
      title: `Create folder "${mkFolder[1].trim()}"`,
      modify: true,
      confirm: false,
      firm: false,
      params: { kind: 'folder', name: mkFolder[1].trim(), folder: mkFolder[2] || null }
    };
  }
  const mkFile = clean.match(/^(?:create|make|new)\s+(?:a\s+)?(?:new\s+)?(?:text\s+)?file\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{1,80}?)["']?(?:\s+(?:in|inside|on)\s+["']?([^"']+?)["']?)?$/i);
  if (mkFile) {
    return {
      id: 'explorer_create_item',
      category: 'files',
      title: `Create file "${mkFile[1].trim()}"`,
      modify: true,
      confirm: false,
      firm: false,
      params: { kind: 'file', name: mkFile[1].trim(), folder: mkFile[2] || null }
    };
  }

  // 5. Explorer Selected Item Actions via Shell.Application COM (A#53-65)
  if (/^(?:copy|duplicate|cut|copy\s+(?:the\s+)?(?:full\s+)?path\s+of|show\s+(?:the\s+)?properties\s+of)\s+(?:the\s+)?selected\s+(?:file|folder|item)s?$/i.test(clean)
    || /^(?:create\s+a\s+duplicate\s+of|move)\s+(?:the\s+)?selected\s+(?:file|folder|item)\s*(?:to\s+(downloads?|documents?|desktop|pictures?|videos?))?$/i.test(clean)
    || /^(?:paste\s+(?:the\s+)?copied\s+file(?:\s+into\s+this\s+folder)?|rename\s+(?:the\s+)?selected\s+file|permanently\s+delete\s+(?:the\s+)?selected\s+file|delete\s+(?:the\s+)?selected\s+file|compress\s+(?:the\s+)?selected\s+(?:file|folder|item)s?\s+into\s+a\s+zip(?:\s+archive)?|extract\s+(?:the\s+contents\s+of\s+)?(?:this|the\s+selected)\s+zip(?:\s+file)?)$/i.test(clean)) {
    const mv = clean.match(/\bto\s+(downloads?|documents?|desktop|pictures?|videos?)\b/i);
    let action = 'copy';
    let confirm = false;
    let firm = false;
    if (/copy.*full\s+path/i.test(clean)) action = 'copy_path';
    else if (/properties/i.test(clean)) action = 'properties';
    else if (/duplicate/i.test(clean)) { action = 'duplicate'; }
    else if (/^cut\b/i.test(clean)) action = 'cut';
    else if (/^paste\b/i.test(clean)) { action = 'paste'; }
    else if (/rename/i.test(clean)) action = 'rename_prompt';
    else if (/move/i.test(clean)) { action = 'move'; confirm = false; }
    else if (/compress/i.test(clean)) { action = 'zip'; }
    else if (/extract/i.test(clean)) { action = 'unzip'; }
    else if (/permanently\s+delete/i.test(clean)) { action = 'permanent_delete'; confirm = true; firm = true; }
    else if (/delete/i.test(clean)) { action = 'recycle_delete'; confirm = true; firm = false; }

    return {
      id: 'explorer_selection_op',
      category: 'files',
      title: `Explorer selected item: ${action}`,
      modify: !['copy', 'copy_path', 'properties'].includes(action),
      confirm,
      firm,
      detail: action === 'permanent_delete' ? 'Permanently deletes selected item(s) bypassing Recycle Bin.' : undefined,
      params: { action, destinationFolder: mv ? mv[1].toLowerCase() : null }
    };
  }

  // 6. Recycle Bin restore (A#64)
  if (/^(?:restore|recover|undelete)\s+(?:the\s+)?(?:most\s+recently\s+deleted|last\s+deleted|latest\s+deleted)\s+(?:file|item)$/i.test(clean)) {
    return {
      id: 'recycle_restore',
      category: 'files',
      title: 'Restore most recently deleted item from Recycle Bin',
      modify: true,
      confirm: false,
      firm: false,
      params: {}
    };
  }

  return null;
}

async function queryExplorerSelection(defaultPsFn, execFn) {
  const res = await defaultPsFn(
    "$shell = New-Object -ComObject Shell.Application; " +
    "$wins = @($shell.Windows() | Where-Object { $_.FullName -like '*explorer.exe' }); " +
    "if ($wins.Count -ne 1) { @{ ok=$false; error='Use one Explorer window and tab' } | ConvertTo-Json -Compress; exit 0 } " +
    "$w = $wins[0]; $folder = $w.Document.Folder.Self.Path; " +
    "$items = @($w.Document.SelectedItems() | ForEach-Object { $_.Path }); " +
    "@{ ok=$true; folder=$folder; selected=$items } | ConvertTo-Json -Compress -Depth 3",
    {}, 5000, execFn
  );
  try { return JSON.parse(res.stdout || '{}'); } catch (_) { return { ok: false, error: 'Could not query Explorer selection' }; }
}

function resolveSafeUnzipDir(zipPath) {
  let outDir = path.join(path.dirname(zipPath), path.basename(zipPath, path.extname(zipPath)));
  if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) {
    outDir = `${outDir}_extracted`;
  }
  return outDir;
}

async function runExplorerWorkflow(match, { homedir, shell, safeHomePath, defaultPs, execFn, flaui, workingMemory }) {
  const p = match.params || {};

  if (match.id === 'open_this_pc') {
    const result = await execFn('explorer.exe', ['shell:MyComputerFolder']);
    return result?.ok ? {ok:true,message:'Requested This PC in Explorer.'} : {ok:false,message:'Explorer did not confirm opening This PC.'};
  }
  if (match.id === 'open_folder' || match.id === 'open_drive_folder') {
    let dir;
    if (match.id === 'open_drive_folder') {
      if (process.platform !== 'win32' || !/^[A-Z]$/.test(p.drive) || typeof p.leaf !== 'string' ||
          /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(p.leaf)) return {ok:false,message:'Invalid drive or folder name.'};
      dir = path.win32.join(p.drive + ':\\', p.leaf);
    } else {
      dir = p.rawFolder ? safeHomePath(p.rawFolder, homedir) : resolveKnownFolder(p.folder, homedir);
    }
    try {
      if (!dir || !fs.statSync(dir, {throwIfNoEntry:false})?.isDirectory()) return {ok:false,message:'Folder not found or not a directory.'};
      if (typeof shell?.openPath === 'function') {
        const error = await shell.openPath(dir);
        if (error) return {ok:false,message:'Could not open folder. ' + error};
      } else if (!(await execFn('explorer.exe', [dir]))?.ok) return {ok:false,message:'Explorer did not confirm opening the folder.'};
    } catch { return {ok:false,message:'Windows could not access this folder.'}; }
    if (workingMemory) workingMemory.record({ lastFolder: dir, lastApp: 'explorer.exe' });
    return { ok: true, message: `Opened ${path.basename(dir)} (${dir}).`, entity: { folder: dir } };
  }

  if (match.id === 'disk_space') {
    const r = await defaultPs("Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Free -ne $null } | Select-Object Name,@{N='FreeGB';E={[math]::Round($_.Free/1GB,1)}},@{N='UsedGB';E={[math]::Round($_.Used/1GB,1)}} | ConvertTo-Json -Compress", {}, 6000, execFn);
    try {
      const drives = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: drives.length > 0, message: drives.map((d) => `${d.Name}: ${d.FreeGB} GB free (${d.UsedGB} GB used)`).join(' · ') || 'No filesystem drives found.' };
    } catch (_) {}
    return { ok: false, message: 'Could not read drive storage space.' };
  }

  if (match.id === 'batch_unzip') {
    const dir = resolveKnownFolder(p.folder || 'downloads', homedir);
    if (!dir || !fs.existsSync(dir)) return { ok: false, message: `Folder "${p.folder}" not found.` };
    const zips = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && path.extname(d.name).toLowerCase() === '.zip')
      .map((d) => {
        const full = path.join(dir, d.name);
        return { name: d.name, path: full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (!zips.length) return { ok: false, message: `No ZIP archives found in ${path.basename(dir)}.` };
    const list = p.latestOnly ? [zips[0]] : zips;
    let lastOut = null;
    for (const z of list) {
      const outDir = resolveSafeUnzipDir(z.path);
      const r = await defaultPs("Expand-Archive -LiteralPath $env:NUS_ZSRC -DestinationPath $env:NUS_ZDST -Force", { NUS_ZSRC: z.path, NUS_ZDST: outDir }, 15000, execFn);
      if (!r.ok) return { ok: false, message: `Failed extracting ${z.name}.` };
      lastOut = outDir;
    }
    if (lastOut && workingMemory) workingMemory.record({ lastFolder: lastOut, lastFile: list[0].path });
    if (p.openExtracted && lastOut && shell && typeof shell.openPath === 'function') await shell.openPath(lastOut);
    return { ok: true, message: `Extracted ${list.length} ZIP archive${list.length === 1 ? '' : 's'} into ${list.map((z) => path.basename(z.name, '.zip')).join(', ')}.`, entity: { folder: lastOut } };
  }

  if (match.id === 'organize_images' || match.id === 'latest_transfer') {
    for (const part of [p.dstFolderName, p.newName, p.dstFolder].filter(Boolean)) {
      if (/[\\/:*?"<>|]|[. ]$/.test(part) || /\b(?:and|then)\s+(?:delete|run|open|move|copy|rename)\b/i.test(part))
        return { ok: false, message: 'Please specify a single file or folder name.' };
    }
  }
  if (match.id === 'organize_images') {
    const srcDir = resolveKnownFolder(p.srcFolder, homedir);
    if (!srcDir || !fs.existsSync(srcDir)) return { ok: false, message: `Source folder "${p.srcFolder}" not found.` };
    const baseDstParent = p.srcFolder === 'pictures' ? resolveKnownFolder('pictures', homedir) : homedir;
    const dstDir = safeHomePath(path.join(baseDstParent, p.dstFolderName), homedir) || safeHomePath(path.join(homedir, p.dstFolderName), homedir);
    if (!dstDir) return { ok: false, message: 'Destination folder outside home directory.' };
    fs.mkdirSync(dstDir, { recursive: true });
    const imgExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
    const files = fs.readdirSync(srcDir, { withFileTypes: true }).filter((d) => d.isFile() && imgExts.has(path.extname(d.name).toLowerCase()));
    if (!files.length) return { ok: true, message: `No images found in ${path.basename(srcDir)}.`, entity: { folder: dstDir } };
    if (files.some(f => fs.existsSync(path.join(dstDir, f.name)))) {
      return { ok: false, message: 'An image already exists at the destination. No files changed.' };
    }
    for (const f of files) {
      const s = path.join(srcDir, f.name);
      const d = path.join(dstDir, f.name);
      moveOrCopyExclusive(s, d, p.op === 'copy');
    }
    if (workingMemory) workingMemory.record({ lastFolder: dstDir });
    return { ok: true, message: `${p.op === 'copy' ? 'Copied' : 'Moved'} ${files.length} image${files.length === 1 ? '' : 's'} to "${path.basename(dstDir)}".`, entity: { folder: dstDir } };
  }

  if (match.id === 'latest_transfer') {
    const srcDir = resolveKnownFolder(p.srcFolder || 'downloads', homedir);
    if (!srcDir || !fs.existsSync(srcDir)) return { ok: false, message: `Folder "${p.srcFolder}" not found.` };
    const exts = EXT_ALIASES[p.extKey] || ['.' + p.extKey];
    const hits = findMatchingLocalFiles({ query: '', extList: exts, folder: srcDir, homedir, limit: 3 });
    if (!hits.length) return { ok: false, message: `No ${p.extKey} files found in ${path.basename(srcDir)}.` };
    const srcFile = hits[0].path;
    const origExt = path.extname(srcFile);
    const dstDir = p.dstFolder
      ? (resolveKnownFolder(p.dstFolder, homedir) || safeHomePath(path.join(homedir, 'Desktop', p.dstFolder), homedir) || safeHomePath(path.join(homedir, p.dstFolder), homedir))
      : srcDir;
    if (!dstDir) return { ok: false, message: 'Invalid destination folder.' };
    fs.mkdirSync(dstDir, { recursive: true });
    const baseName = p.newName ? (path.extname(p.newName) ? p.newName : `${p.newName}${origExt}`) : path.basename(srcFile);
    const dstPath = path.join(dstDir, baseName);
    if (path.resolve(srcFile) !== path.resolve(dstPath)) {
      if (fs.existsSync(dstPath)) return { ok: false, message: 'Destination already exists. Choose another name.' };
      moveOrCopyExclusive(srcFile, dstPath);
    }
    if (workingMemory) workingMemory.record({ lastFile: dstPath, lastFolder: dstDir });
    return { ok: true, message: `Updated "${path.basename(srcFile)}" -> "${dstPath}".`, entity: { file: dstPath, folder: dstDir } };
  }

  if (match.id === 'find_ext_files') {
    const folder = p.folder ? resolveKnownFolder(p.folder, homedir) : null;
    const hits = findMatchingLocalFiles({ query: '', extList: p.extList, folder, homedir, limit: 12 });
    if (!hits.length) return { ok: false, message: 'No matching files found.' };
    if (workingMemory) workingMemory.record({ lastFiles: hits.map((h) => h.path), lastFile: hits[0].path, lastFolder: path.dirname(hits[0].path) });
    if (p.openTop) {
      if (typeof shell?.openPath !== 'function') return {ok:false,message:'File opener unavailable.'};
      const error = await shell.openPath(hits[0].path);
      if (error) return {ok:false,message:'Could not open file. ' + error};
      return { ok: true, message: `Opened latest file "${hits[0].name}" from ${hits[0].folder}.`, entity: { file: hits[0].path, files: hits } };
    }
    return { ok: true, message: `Found ${hits.length} matching file${hits.length === 1 ? '' : 's'}: ` + hits.slice(0, 5).map((h) => h.name).join(', '), entity: { files: hits, file: hits[0].path } };
  }

  if (match.id === 'move_home_file') {
    const src = safeHomePath(p.rawPath, homedir);
    const dstDir = resolveKnownFolder(p.destinationFolder, homedir);
    if (!src || !fs.existsSync(src) || !dstDir) return { ok: false, message: 'Source file or destination folder not found inside home directory.' };
    const dst = path.join(dstDir, path.basename(src));
    if (path.resolve(src) !== path.resolve(dst)) {
      if (fs.existsSync(dst)) return { ok: false, message: 'Destination already exists. Choose another name.' };
      moveOrCopyExclusive(src, dst);
    }
    if (workingMemory) workingMemory.record({ lastFile: dst, lastFolder: dstDir });
    return { ok: true, message: `Moved "${path.basename(src)}" to ${path.basename(dstDir)}.`, entity: { file: dst, folder: dstDir } };
  }

  if (match.id === 'open_local_file' || match.id === 'search_local_files') {
    const folder = p.folder ? resolveKnownFolder(p.folder, homedir) : null;
    if (p.folder && (!folder || !fs.existsSync(folder))) {
      return { ok: false, message: `Folder "${p.folder}" was not found.` };
    }
    const hits = findMatchingLocalFiles({ query: p.query, extList: p.extList, folder, homedir, limit: 8 });
    if (!hits.length) {
      const extLabel = p.extList ? ` (${p.extList.join('/')})` : '';
      return { ok: false, message: `No matching file${extLabel} found for "${p.query}"${folder ? ` in ${path.basename(folder)}` : ''}.` };
    }
    if (workingMemory) {
      workingMemory.record({ lastFiles: hits.map((h) => h.path), lastFile: hits[0].path, lastFolder: path.dirname(hits[0].path) });
    }
    if (match.id === 'search_local_files') {
      const list = hits.slice(0, 5).map((h, i) => `${i + 1}. ${h.name} (${h.folder})`).join('\n');
      return { ok: true, message: `Found ${hits.length} match${hits.length === 1 ? '' : 'es'}:\n${list}`, entity: { files: hits } };
    }
    const top = hits[0];
    if (DANGEROUS_EXTS.has(top.ext)) {
      return { ok: false, message: `Refused direct auto-launch of executable "${top.name}".` };
    }
    if (shell && typeof shell.openPath === 'function') {
      const err = await shell.openPath(top.path);
      if (err) return { ok: false, message: `Could not open ${top.name}: ${err}` };
    } else {
      await execFn('explorer.exe', [top.path]);
    }
    const note = hits.length > 1 ? ` (${hits.length} matches found; opened top match)` : '';
    return { ok: true, message: `Opened ${top.name} from ${top.folder}.${note}`, entity: { file: top.path, folder: path.dirname(top.path), files: hits } };
  }

  if (match.id === 'explorer_toggle') {
    const isExt = p.setting === 'extensions';
    const prop = isExt ? 'HideFileExt' : 'Hidden';
    const val = isExt ? (p.enable ? 0 : 1) : (p.enable ? 1 : 2);
    const res = await defaultPs(
      `Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced' -Name '${prop}' -Value ${val} -Type DWord; 'OK'`,
      {}, 5000, execFn
    );
    if (flaui && flaui.available()) {
      await flaui.request({ op: 'input.chord', keys: 'f5' }).catch(() => {});
    }
    return res.ok
      ? { ok: true, message: `${isExt ? 'File name extensions' : 'Hidden files'} ${p.enable ? 'shown' : 'hidden'}.` }
      : { ok: false, message: 'Could not update Explorer view preference.' };
  }

  if (match.id === 'explorer_create_item') {
    let baseDir = p.folder ? (resolveKnownFolder(p.folder, homedir) || safeHomePath(p.folder, homedir)) : null;
    if (!baseDir) {
      const ex = await queryExplorerSelection(defaultPs, execFn);
      if (ex && ex.ok && ex.folder && safeHomePath(ex.folder, homedir)) baseDir = ex.folder;
    }
    if (!baseDir) baseDir = path.join(homedir, 'Desktop');
    const safeName = String(p.name || '').replace(/[\\/:*?"<>|]/g, '').trim();
    if (!safeName) return { ok: false, message: 'Invalid item name.' };
    const target = path.join(baseDir, safeName);
    if (fs.existsSync(target)) {
      if (p.kind === 'folder') {
        if (workingMemory) workingMemory.record({ lastFolder: target });
        return { ok: true, message: `Folder "${safeName}" already ready in ${path.basename(baseDir)}.`, entity: { folder: target } };
      }
      return {ok:false,message:'That file already exists. Choose another name.'};
    }
    if (p.kind === 'folder') fs.mkdirSync(target, { recursive: true });
    else fs.writeFileSync(target, p.initialContent != null ? String(p.initialContent) : '', {flag:'wx'});
    if (workingMemory) workingMemory.record({ ...(p.kind === 'folder' ? { lastFolder: target } : { lastFile: target, lastFolder: baseDir }) });
    return { ok: true, message: `Created ${p.kind} "${safeName}" in ${path.basename(baseDir)}.`, entity: p.kind === 'folder' ? { folder: target } : { file: target, folder: baseDir } };
  }

  if (match.id === 'explorer_selection_op') {
    const ex = await queryExplorerSelection(defaultPs, execFn);
    if (!ex.ok) return { ok: false, message: ex.error || 'No File Explorer window open.' };
    const selected = Array.isArray(ex.selected) ? ex.selected.filter(Boolean) : [];
    const folder = ex.folder || '';
    if (workingMemory) workingMemory.record({ lastFolder: folder, ...(selected[0] ? { lastFile: selected[0], lastFiles: selected } : {}) });

    if (p.action === 'paste') {
      if (flaui && flaui.available()) await flaui.request({ op: 'input.chord', keys: 'ctrl+v' });
      return { ok: true, message: `Pasted clipboard item into ${path.basename(folder)}.` };
    }
    if (!selected.length) return { ok: false, message: `No file is currently selected in ${path.basename(folder) || 'File Explorer'}.` };
    const first = selected[0];

    if (p.action === 'copy') {
      await defaultPs("Set-Clipboard -Path @($env:NUS_SEL -split '\\|')", { NUS_SEL: selected.join('|') }, 4000, execFn);
      return { ok: true, message: `Copied ${selected.length} item${selected.length === 1 ? '' : 's'} to clipboard.` };
    }
    if (p.action === 'cut') {
      if (flaui && flaui.available()) await flaui.request({ op: 'input.chord', keys: 'ctrl+x' });
      return { ok: true, message: `Cut "${path.basename(first)}" to clipboard.` };
    }
    if (p.action === 'copy_path') {
      await defaultPs("Set-Clipboard -Value $env:NUS_SEL_PATH", { NUS_SEL_PATH: first }, 4000, execFn);
      return { ok: true, message: `Copied path: ${first}` };
    }
    if (p.action === 'properties') {
      if (flaui && flaui.available()) await flaui.request({ op: 'input.chord', keys: 'alt+enter' });
      return { ok: true, message: `Opened properties for "${path.basename(first)}".` };
    }
    if (p.action === 'rename_prompt') {
      if (flaui && flaui.available()) await flaui.request({ op: 'input.chord', keys: 'f2' });
      return { ok: true, message: `Ready to rename "${path.basename(first)}".` };
    }
    if (p.action === 'duplicate') {
      const ext = path.extname(first);
      const stem = path.basename(first, ext);
      let idx = 1;
      let dst = path.join(path.dirname(first), `${stem} - Copy${ext}`);
      while (fs.existsSync(dst) && idx < 50) dst = path.join(path.dirname(first), `${stem} - Copy (${++idx})${ext}`);
      fs.copyFileSync(first, dst, fs.constants.COPYFILE_EXCL);
      return { ok: true, message: `Created duplicate "${path.basename(dst)}".`, entity: { file: dst } };
    }
    if (p.action === 'move') {
      const dstDir = resolveKnownFolder(p.destinationFolder || 'documents', homedir);
      if (!dstDir || !fs.existsSync(dstDir)) return { ok: false, message: 'Destination folder not found.' };
      const dst = path.join(dstDir, path.basename(first));
      if (fs.existsSync(dst)) return { ok: false, message: `"${path.basename(first)}" already exists in ${path.basename(dstDir)}.` };
      fs.renameSync(first, dst);
      if (workingMemory) workingMemory.record({ lastFile: dst, lastFolder: dstDir });
      return { ok: true, message: `Moved "${path.basename(first)}" to ${path.basename(dstDir)}.`, entity: { file: dst, folder: dstDir } };
    }
    if (p.action === 'zip') {
      const outZip = `${first}.zip`;
      const r = await defaultPs("Compress-Archive -LiteralPath $env:NUS_ZSRC -DestinationPath $env:NUS_ZDST -Force", { NUS_ZSRC: first, NUS_ZDST: outZip }, 12000, execFn);
      return r.ok ? { ok: true, message: `Compressed into "${path.basename(outZip)}".`, entity: { file: outZip } } : { ok: false, message: 'Failed to create ZIP archive.' };
    }
    if (p.action === 'unzip') {
      const outDir = resolveSafeUnzipDir(first);
      const r = await defaultPs("Expand-Archive -LiteralPath $env:NUS_ZSRC -DestinationPath $env:NUS_ZDST -Force", { NUS_ZSRC: first, NUS_ZDST: outDir }, 12000, execFn);
      return r.ok ? { ok: true, message: `Extracted into "${path.basename(outDir)}".`, entity: { folder: outDir } } : { ok: false, message: 'Failed to extract archive.' };
    }
    if (p.action === 'recycle_delete' || p.action === 'permanent_delete')
      return {ok:false,message:'Use “Delete the selected file” in Quick Ask to review the exact Recycle Bin destination.'};
  }

  if (match.id === 'recycle_restore') {
    const r = await defaultPs(
      "$shell = New-Object -ComObject Shell.Application; $rb = $shell.Namespace(10); " +
      "$items = @($rb.Items()); if (-not $items.Count) { 'EMPTY'; exit 0 } " +
      "$latest = $items[-1]; $verb = $latest.Verbs() | Where-Object { $_.Name -replace '&','' -match 'restore' } | Select-Object -First 1; " +
      "if ($verb) { $verb.DoIt(); $latest.Name } else { 'NO_VERB' }",
      {}, 8000, execFn
    );
    if (r.stdout === 'EMPTY') return { ok: true, message: 'Recycle Bin is empty.' };
    return (r.ok && r.stdout && r.stdout !== 'NO_VERB')
      ? { ok: true, message: `Restored "${r.stdout}" from Recycle Bin.` }
      : { ok: false, message: 'Could not restore item from Recycle Bin.' };
  }

  return null;
}

function moveOrCopyExclusive(source, target, copy = false) {
  if (!fs.lstatSync(source).isFile()) throw new Error('Expected a regular file.');
  if (copy) return fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  // Same-volume moves only. Linking fails atomically if another file arrives.
  fs.linkSync(source, target);
  fs.unlinkSync(source);
}

module.exports = {
  KNOWN_FOLDERS,
  EXT_ALIASES,
  resolveKnownFolder,
  findMatchingLocalFiles,
  matchExplorerIntent,
  runExplorerWorkflow
};
