'use strict';

const types = {
  pdf: 'pdf', document: 'pdf doc docx odt rtf txt md', image: 'png jpg jpeg gif bmp webp heic tif tiff svg',
  video: 'mp4 mkv avi mov webm wmv m4v mpg mpeg', audio: 'mp3 wav m4a aac flac ogg opus',
  archive: 'zip 7z rar tar gz', spreadsheet: 'xlsx xls csv ods', slides: 'ppt pptx odp'
};
const extensions = Object.fromEntries(Object.entries(types).map(([k,v])=>[k,new Set(v.split(' '))]));
const categories = {
  folder:'folder', directory:'folder', directories:'folder', file:'file', pdf:'pdf', document:'document',
  photo:'image', picture:'image', image:'image', screenshot:'image', video:'video', movie:'video',
  song:'audio', music:'audio', audio:'audio', archive:'archive', spreadsheet:'spreadsheet',
  excel:'spreadsheet', presentation:'slides', powerpoint:'slides', slide:'slides', ppt:'slides'
};
const fold = str => str.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const local = /\b(?:on (?:my |this )?(?:pc|computer|laptop)|locally|on disk|in (?:my )?(?:downloads|documents|desktop|pictures|videos|music)|(?:on|in) (?:drive [a-z]|[a-z]:? drive))\b/i;
const category = new RegExp('(?<![.\\w-])(' + Object.keys(categories).join('|') + ')s?\\b(?![-.])','ig');
const digits=['zero','one','two','three','four','five','six','seven','eight','nine'];
function spokenName(text) {
  return text.replace(/[,;]\s*|\.(?=\s)/g,' ').replace(/\s+/g,' ').trim()
    .replace(/^((?:find|locate|search)\b.*?)(?:\b([a-z]{3,})\s+\2\b)/i,(original,prefix,word)=>
      digits.includes(word.toLowerCase())?original:prefix+word)
    .replace(/^(open (?:the )?result) won$/i,'$1 one')
    .replace(/^(open (?:the )?(?:first|second|third)) one$/i,'$1')
    .replace(/\s+(?:dash|hyphen|underscore)\s+/gi,' ')
    .replace(/\b(?:p[. ]+d[. ]+f)\b/gi,'pdf')
    .replace(/\s+dot\s+(pdf|docx?|txt|mp4|png|jpg|xlsx)\b/gi,'.$1')
    .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine)(?:[\s,-]+(?:zero|one|two|three|four|five|six|seven|eight|nine))*\b/gi,
      phrase=>phrase.toLowerCase().split(/[\s,-]+/).map(w=>digits.indexOf(w)).join(''))
    .replace(/\b\d+(?:[,\s-]+\d+)+\b/g, group=> group.split(/[,\s-]+/).some(part=>part.length===1)
      ? group.replace(/\D/g,'') : group);
}
function parse(text, now = new Date(), voice=false) {
  let raw = String(text || '').trim().replace(/[.?!]+$/, '').replace(/^(?:(?:please|can you|could you|nexus)[, ]+)+/i,'');
  if (voice && !/\b(?:about|containing|with text)\b/i.test(raw)) raw=spokenName(raw);
  const follow = raw.match(/^(open|reveal|show in explorer) (?:the )?(?:result |file |folder |number )?#?(\d{1,2}|first|second|third|that file|that folder|it)(?: one| result)?$/i);
  if (follow) return { action: /^open$/i.test(follow[1])?'open':'reveal',
    pick: ({first:1,second:2,third:3})[follow[2].toLowerCase()] ?? (Number(follow[2]) || 0) };
  const m = raw.match(/^(find|locate|search(?: for)?|show(?: me)?|open|reveal|list)\s+(.{1,320})$/i);
  if (!m || /[\\/:]\S|https?:|(?:^|\s)(?:web|internet|online|google|youtube|whatsapp|browser|website|email|wikipedia|on screen|on my screen)\b|\b(?:and|then)\s+(?:delete|send|open|move|rename|copy|run|share|upload|print|create)\b/i.test(m[2])) return null;
  let q = fold(m[2]).replace(/^\*\.(\w+)$/,'.$1');
  if (/^(?:file explorer|files app|folder options|folder settings|music player|video player|photos app|project settings)\b/.test(q)) return null;
  const reveal = /^(?:the )?folder (?:containing|with) /.test(q) || /^reveal$/i.test(m[1]);
  const action = reveal ? 'reveal' : /^open$/i.test(m[1]) ? 'open' : 'find';
  q = q.replace(/^(?:the )?folder (?:containing|with) /,'');
  const spec = { action };
  if (voice) spec.spoken=true;
  const drive = q.match(/\b(?:on|in) (?:(?:my|the) )?(?:drive ([a-z])|([a-z]):? drive)\b/);
  if (drive) { spec.drive = (drive[1]||drive[2]).toUpperCase(); q=q.replace(drive[0],''); }
  const where = q.match(/\b(?:in|under|from) (?:(?:my|the) )?(downloads|documents|desktop|pictures|videos|music)(?: folder)?\b/);
  if (where) { spec.location=where[1]; q=q.replace(where[0],''); }
  const localOnly = local.test(q);
  q=q.replace(local,'');
  const content=q.match(/\b(containing|with text|about)\s+(.+)$/);
  if (content) {
    spec.content=content[2].replace(/^["“]|["”]$/g,'').trim();
    spec.semantic=content[1]==='about';
    q=q.slice(0,content.index);
  }
  const size=q.match(/\b(?:by size )?(larger than|bigger than|over|smaller than|under)\s+(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb|kilobytes?|megabytes?|gigabytes?|terabytes?)\b/);
  if (size) {
    spec[/^(smaller|under)/.test(size[1])?'below':'above'] = +size[2]*1024**('kmgt'.indexOf(size[3][0])+1);
    q=q.replace(size[0],'');
  }
  const calendar=q.match(/\b(?:modified |edited |changed )?(on|before|after|since) (\d{4}-\d{2}-\d{2})\b/);
  if (calendar) {
    const [y,m,d]=calendar[2].split('-').map(Number);
    const day=new Date(y,m-1,d);
    if (day.getFullYear()!==y || day.getMonth()!==m-1 || day.getDate()!==d) return null;
    if (calendar[1]==='before') spec.until=+day;
    else {
      spec.from=+day;day.setDate(d+1);
      if (calendar[1]==='after') spec.from=+day;
      if (calendar[1]==='on') spec.until=+day;
    }
    q=q.replace(calendar[0],'');
  }
  const date=q.match(/\b(?:(?:i )?(?:edited|changed|modified|from) )?(today|yesterday|last week)(?:'s|’s)?\b/);
  if (date) {
    const start=new Date(now); start.setHours(0,0,0,0);
    if (date[1]==='yesterday') start.setDate(start.getDate()-1);
    if (date[1]==='last week') start.setDate(start.getDate()-7-(start.getDay()+6)%7);
    spec.from=+start;
    start.setDate(start.getDate()+(date[1]==='last week'?7:1)); spec.until=+start;
    q=q.replace(date[0],'');
  }
  spec.latest=/\b(?:latest|newest|most recent)\b/.test(q);
  spec.duplicates=/\bduplicates?\b/.test(q);
  const suffix=q.match(/(?:^|\s)(?:(?:with (?:the )?)?extension \.?|\*?\.)([a-z0-9]{1,12})(?=\s|$)/i);
  if (suffix) {
    spec.extension=suffix[1]; spec.kind='file'; q=q.replace(suffix[0],' ');
  }
  const explicit = /\b(?:resume|cv|project)\b|\.[a-z0-9]{2,5}$/i.test(q);
  if (/\.[a-z0-9]{2,5}$/i.test(q.trim())) {
    if (/\.(?:com|org|net|in|io|co|gov|edu|dev|ai)$/i.test(q.trim()) && !localOnly) return null;
    spec.query=q.replace(/^(?:the |my |file |named |called )+/,'').trim();
    return spec;
  }
  q=q.replace(category,(word,type)=>{
    if (type==='screenshot') { spec.kind='image'; return 'screenshot'; }
    if (!spec.kind || ['file','document'].includes(spec.kind)) spec.kind=categories[type];
    return ' ';
  });
  if (!(spec.kind || spec.location || spec.drive || localOnly || explicit || reveal || spec.duplicates || /^(find|locate)$/i.test(m[1]))) return null;
  if (/^(?:open|show)$/i.test(m[1]) && /^(?:my )?(?:documents|downloads|photos|videos|music|pictures|files|folder|file explorer|project|project folder|folder options|folder settings)$/i.test(m[2])) return null;
  if (spec.content && !['document','pdf','file'].includes(spec.kind)) return null;
  spec.query=q.replace(/(?<!\S)(?:latest|newest|most recent|duplicates?|a|an|the|my|all|named|called|matching|for|please)(?=\s|$)/g,' ')
    .replace(/["“”]/g,'').replace(/\s+/g,' ').trim();
  if (!spec.query && !spec.kind && !spec.duplicates && !spec.content) return null;
  if (action==='open' && !spec.query && !spec.latest) spec.action='find';
  return spec;
}

function near(a,b) {
  if (Math.abs(a.length-b.length)>1) return false;
  if (b.length>a.length) return near(b,a);
  let i=0;
  while (i<b.length && a[i]===b[i]) i++;
  if (a.length===b.length && a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2)) return true;
  return a.slice(i+1)===b.slice(i+(a.length===b.length?1:0));
}

module.exports = { parse, extensions, fold, near };
