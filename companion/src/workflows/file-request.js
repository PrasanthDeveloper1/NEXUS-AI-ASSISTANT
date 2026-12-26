'use strict';
const {matchExplorerIntent}=require('./explorer-workflows');

// Match complete clauses before the general search/desktop routers. Quoted
// absolute paths are resolved as data only, never interpolated into scripts.
function fileRequest(raw) {
  const text=String(raw||'').trim().replace(/^(?:(?:please|can you|could you|nexus)[ ,]+)+/i,'')
    .replace(/[.!?]$/,'');
  if (!text || text.length>1200) return null;
  if (/^(?:copy|move|rename|delete|recycle|create|organize|find)\b/i.test(text) &&
      /\b(?:instead|cancel|do not|don't|don’t|never mind)\b/i.test(text) && !/^find (?!.*\b(?:copy|move)\b)/i.test(text))
    return {error:'Please repeat one complete file operation.'};
  if (/^(?:undo|revert) (?:the |my )?last (?:file|folder|file and folder) (?:operation|action|change|task)$/i.test(text)) return {op:'undo'};
  if (/^(?:permanently delete|delete permanently) (?:the )?(?:selected|file|folder|[a-z]:\\)/i.test(text))
    return {error:'Permanent deletion is disabled here. Use Move to Recycle Bin.'};
  let m=text.match(/^(?:organize|organise|sort) (?:my |the )?(?:files in (?:my |the )?)?(.+?)(?: folder)? by (?:file )?(?:type|extension)s?$/i);
  if (m) return {op:'organize',from:m[1]};
  m=text.match(/^(copy|move|delete|recycle) all (?:the )?(?:([a-z0-9.]+) )?files (?:from|in) (.+?)(?: (?:into|to) (.+))?$/i);
  if (m) return {op:/delete|recycle/i.test(m[1])?'recycle':m[1].toLowerCase(),filter:m[2]||'*',from:m[3],dest:m[4]};
  m=text.match(/^find (.+?)[, ]+(?:and |then )?(?:create (?:a )?folder (?:called|named) (.+?)[, ]+(?:and |then )?)?(copy|move) it (?:into|to) (.+?)(?:,? (?:and |then |and then )open (?:it|that folder|the folder))?$/i);
  if (m && !/\brename it\b/i.test(m[1])) {
    if (m[2] && !/^it$/i.test(m[4])) return {error:'Give one destination for the transfer.'};
    return {op:m[3].toLowerCase(),search:m[1],dest:m[2]?'a new folder named '+m[2]:m[4],
      open:/\bopen (?:it|that folder|the folder)$/i.test(text)};
  }
  if (/^(find|rename the latest)\b/i.test(text)) {
    const old=matchExplorerIntent(text);
    if (old?.id==='latest_transfer') {
      const p=old.params;
      return {op:'move',from:p.srcFolder,filter:p.extKey,latest:true,rename:p.newName,dest:p.dstFolder||p.srcFolder};
    }
    if (old?.id==='organize_images') {
      const p=old.params;
      return {op:p.op,from:p.srcFolder,filter:text.match(/\b(jpg|png) images/i)?.[1]||'image',dest:'a new folder named '+p.dstFolderName};
    }
  }
  m=text.match(/^(?:create|make|new) (?:a |an )?(?:new |empty )?(folder|text file|file) (?:named |called )?(.+?)(?: (?:in|inside|on) (.+))?$/i);
  if (m && !/\b(?:and|then) (?:open|pause|write)\b/i.test(text)) {
    return {op:'create',kind:m[1].toLowerCase(),name:m[2],dest:m[3]};
  }
  m=text.match(/^move (.+?) to (?:the )?recycle bin$/i);
  if (m) return {op:'recycle',source:m[1]};
  m=text.match(/^(rename|move|copy) (.+?) (?:to|into|as) (.+?)(?:,? (?:and |then |and then )open (?:it|that folder|the folder))?$/i);
  if (m && !/^(?:the )?(?:window|mouse|cursor|tab|pointer|volume|text|message|slide|cell|sheet|contact|email)\b/i.test(m[2]) &&
      /^(?:(?:the |my )?(?:selected|file|folder|result|item)\b|"?[a-z]:[\\/]|.+\.[a-z0-9]{1,10}"?$|.+ (?:in|from) .+)/i.test(m[2])) {
    return {op:m[1].toLowerCase(),source:m[2],dest:m[3],open:/\bopen (?:it|that folder|the folder)$/i.test(text)};
  }
  m=text.match(/^(?:delete|recycle) ((?:the |my )?(?:selected|file |folder |result |item |"?[a-z]:[\\/]).*?)(?: to (?:the )?recycle bin)?$/i);
  if (m) return {op:'recycle',source:m[1]};
  return null;
}
module.exports={fileRequest};
