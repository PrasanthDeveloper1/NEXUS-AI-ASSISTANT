'use strict';
const {parse}=require('../search/query');
const {bareLaunch}=require('../reflex/rules');

// Route the whole transcript. Never infer an action from a word on screen.
function voiceCommand(input, apps=[]) {
  const raw=String(input||'').trim();
  const text=raw.replace(/^(?:(?:hey|okay|ok|please|can you|could you|would you|nexus)[, ]+)+/i,'')
    .replace(/[,;.?!]+$/,'').replace(/^(open|launch|find|locate|search)[,;]\s*/i,'$1 ').trim();
  const review={review:true};
  const search=/^(find|locate|search|reveal)\b/i.test(text);
  const open=/^(open|launch)\b/i.test(text);
  const result=/^(?:open|reveal)\s+(?:the\s+)?result\b/i.test(text);
  if (/^(?:i (?:will|can) \w+ |i['’]m |the |a )?(?:result |recent )?(?:one|two|three|\d+)$/i.test(text) ||
      /^(?:and |then )?(?:go|do|click)[, ]+it$/i.test(text) ||
      /^(?:do not|don't|never)\s+(?:find|open|search|launch|click)\b/i.test(text) ||
      /^(?:\d+|one|two|three)(?:[\s,]+(?:\d+|one|two|three))*$/i.test(text)) return review;
  if (!search && !open) {
    // Missing verb followed by a spoken ID is a fragment, not a desktop task.
    if (/(?:\b\d[, -]*){4,}$|\b\d{4,}$/i.test(text) &&
        !/^(?:type|write|enter|remember|create|show|list|read|what|how|call|send|copy|set|press|correction)\b/i.test(text)) return review;
    return {text:raw};
  }
  if (/\b(?:not|never|don't|don’t|instead|cancel|stop)\b/i.test(text) ||
      /[.?!,;]\s*(?:click|press|open|send|run|delete|move|rename|share|upload)\b/i.test(text)) return review;
  const launch=text.match(/^(?:open|launch) (.+)$/i);
  if (launch) {
    const target=launch[1].replace(/\bnote pad\b/ig,'Notepad');
    const app=['Notepad','Calculator','Paint',...apps].find(name=>{
      const n=name.toLowerCase(), t=target.toLowerCase();
      return /^[a-z][a-z0-9 +'-]{1,48}$/.test(n) && (t===n || t===n+' '+n || t===n+'. '+n);
    });
    if (app && !/^(?:result|file|folder)\b/i.test(app)) return {text:'Open '+app,app};
  }
  if (open && (/\b(?:open|launch)\b.*\b(?:open|launch)\b/i.test(text) && !/\b(?:and|then) (?:open|launch)\b/i.test(text) ||
      /\b([a-z]{3,})[,. ]+\1\b/i.test(text))) return review;
  if (/^search index status$/i.test(text)) return {text};
  const spec=parse(text,new Date(),true);
  if (result && (!spec?.pick || spec.pick>12)) return review;
  if (spec) {
    const understood=spec.pick ? spec.action+' result '+spec.pick :
      [spec.action,spec.kind,spec.query].filter(Boolean).join(' ');
    return {text,local:true,understood:spec.content ? text : understood};
  }
  // Explicit online requests and multi-step instructions retain their own
  // routing. A malformed local search must never turn into a screen click.
  if (search) return /\b(?:online|internet|web|youtube|google|wikipedia|on (?:my )?screen)\b/i.test(text)
    ? {text:raw} : review;
  if (open && !bareLaunch(text,apps) &&
      !/\b(?:and|then)\s+\w+|^open (?:the |my )?(?:dashboard|home window|downloads|documents|pictures|videos|music|desktop|mic|(?:\w+ )?settings)$|^open https?:\/\//i.test(text)) return review;
  return {text};
}
module.exports={voiceCommand};
