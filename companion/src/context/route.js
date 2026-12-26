'use strict';
const {parse}=require('../search/query');
const {fileRequest}=require('../workflows/file-request');
const {folderRequest}=require('../workflows/folder-flow');
const {desktopRequest}=require('../workflows/desktop-request');
const {readsScreen}=require('../hands/screen-request');

function route(raw,{apps=[],voice=false,now=new Date(),guided=false}={}) {
  const t=String(raw||'').trim().replace(/\s+/g,' ').replace(/^(?:(?:please|can you|could you|would you|hey|nexus)[, ]+)+/i,'')
    .replace(/[.?!]+$/,'').replace(/^(find|locate|search),\s*/i,'$1 ');
  const ask={id:'clarify',text:t};
  if (!t) return null;
  if (/^(?:what can (?:you|nexus) do|(?:list|show)(?: me)? (?:your |nexus )?(?:capabilities|commands)|how can you help(?: me)?)$/i.test(t)) return {id:'help'};
  if (/^(?:do not|don't|never)\s+(?:open|click|press|find|move|delete|launch|run)\b/i.test(t)) return ask;
  if (/^(?:what (?:should|do|can) i do next|what(?:'s| is) next|next step)$/i.test(t) || (guided && /^(?:next|done|continue)$/i.test(t))) return {id:'guide',next:true,text:t};
  const guide=t.match(/^(?:(?:guide|walk) me through|(?:help|guide) me (?:to )?|show me how to|how (?:do|can|should) i)\s*(.+)$/i);
  if (guide && !/\b(?:on the web|online)\b/i.test(t)) return {id:'guide',text:guide[1]};
  const question=/^(?:why|what|which|read|explain|describe|interpret|identify|summari[sz]e|tell me|analy[sz]e|transcribe|diagnose|troubleshoot|check|compare|show me what)\b/i.test(t);
  if (question && /\b(?:error|exception|warning|failed|failure|crash(?:ed)?|went wrong|not working|problem|denied)\b/i.test(t) && !/\b(?:error (?:files?|logs?)|files? named)\b/i.test(t)) return {id:'error',text:t};
  const local=/\b(?:files?|folders?|pdfs?|documents?|[a-z]:? drive|drive [a-z]|on my (?:computer|pc)|downloads|yesterday|last week)\b/i.test(t);
  if (readsScreen(t) || (question && /\b(?:screen|displayed|visible|this (?:page|window|app|dialog|interface|form)|am i (?:doing|working on)|selected|selection|highlighted|changed|these controls)\b/i.test(t) && !/\b(?:selected files? (?:to|into))\b/i.test(t))) {
    return {id:'screen',text:t,selection:/\b(?:selected|selection|highlighted)\b/i.test(t),change:/\bchanged\b/i.test(t)};
  }
  const locate=t.match(/^(?:where(?: is|'s| do i find| can i find)|show me where(?: to click(?: for)?| to find)?|point (?:me )?to|highlight|locate|find|show(?: me)?) (?:the )?(.+?)(?: is)?(?: on (?:my |the |this )?screen)?$/i);
  if (locate && (!local || /^(?:file menu|file tab)$/i.test(locate[1])) &&
    (/\b(?:button|menu|option|tab|field|text ?box|checkbox|link|toggle|dropdown|toolbar|on (?:my |the )?screen)\b/i.test(t) || /^(?:show me where|point|highlight|where (?:is|do i find))\b/i.test(t)))
    return {id:'locate',text:t,label:locate[1]};
  const files=fileRequest(t) || folderRequest(t);
  if (files) return {id:'files',text:t};
  if (/^(?:file search status|search index status)$/i.test(t)) return {id:'search',spec:{status:true}};
  const active=/\b(?:use[d]?|open(?:ed)?|access(?:ed)?|view(?:ed)?|work(?:ed)? (?:on|with))\b/i.test(t) && !/^open (?!.*\b(?:used|worked|accessed|opened|viewed)\b)/i.test(t) &&
    /\b(?:yesterday|today|last week|recently|on \d{4}-\d\d-\d\d)\b/i.test(t);
  if (active && !/\b(?:website|browser|apps?|windows?|emails?)\b/i.test(t)) {
    const date=t.match(/\b(?:yesterday|today|last week|recently|on \d{4}-\d\d-\d\d)\b/i)[0];
    if (/\b(?:delete|send|upload|copy|move|rename)\b/i.test(t)) return ask;
    let kind=t.match(/\b(?:pdfs?|presentations?|ppts?|spreadsheets?|images?|documents?|videos?|folders?)\b/i)?.[0]||'files';
    const drive=t.match(/\b(?:drive [a-z]|[a-z]:? drive)\b/i)?.[0];
    const spec=parse('find '+kind+' '+date.replace(/^recently$/i,'')+(drive?' on '+drive:''),now);
    if (!spec) return ask;
    if(!spec.from){spec.until=+now+1;spec.from=+now-7*86400000;}
    return {id:'recent',spec:{...spec,recent:true},text:t};
  }
  const command=t.replace(/^(click|select|choose|press) (.+?) option$/i,'$1 $2 menu item');
  const desktop=desktopRequest(command,apps);
  if (desktop) return {id:desktop.op==='control'?'control':/^(active|list)$/.test(desktop.op)?'windowInfo':'windows',text:command};
  if (/^(?:click|press|choose|select) (?:the )?(?:.+ )?(?:button|option|menu item|field|link)$/i.test(t)) return ask;
  if (/\b(?:online|web|internet|youtube|google|wikipedia|website|browser|email|in this page)\b/i.test(t)) return null;
  let normalized=t.replace(/^(?:identify|look for|look up|where (?:is|are)|what (?:are|is)|which|analy[sz]e) /i,'find ')
    .replace(/^(?:search|scan|check|look in) (?:my |the )?(drive [a-z]|[a-z]:? drive|[a-z]:) for (.+)$/i,'find $2 on $1')
    .replace(/\b(?:on|in|from|under) (?:my |the )?([a-z]):(?=\s|$)/i,'on $1 drive')
    .replace(/\bfrom (drive [a-z]|[a-z]:? drive)\b/i,'on $1')
    .replace(/^(open|reveal) (?:the )?result (one|two|three)$/i,(_,verb,n)=>verb+' result '+(['one','two','three'].indexOf(n.toLowerCase())+1));
  if (/^search (?:for )?/i.test(normalized) && local) normalized=normalized.replace(/^search (?:for )?/i,'find ');
  const spec=parse(normalized,now,voice);
  if (spec && (spec.pick!==0 || /\bresult\b/i.test(t))) {
    if (spec.pick!=null && (!spec.pick || spec.pick>12)) return ask;
    return {id:spec.action==='find'?'search':'result',spec,text:normalized};
  }
  if (/^(?:find|locate|identify|search|look for|list|show|open)\b/i.test(t) && local && !/^open (?:my |the )?(?:downloads|documents|file explorer|folder options)$/i.test(t)) return ask;
  return null;
}
module.exports={route};
