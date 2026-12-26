'use strict';

const {APP_PROCESS_ALIASES,appOf}=require('../hands/app-identity');
const {matchWorkflow}=require('./windows-templates');
const {getPlaybookForProcess}=require('./app-playbooks');

const shortcuts=[
  ['ctrl+t','new tab','chrome msedge firefox brave opera explorer notepad'],
  ['ctrl+l','address bar','chrome msedge firefox brave opera explorer'],
  ['ctrl+f','find','chrome msedge firefox brave opera notepad winword excel powerpnt code'],
  ['ctrl+s','save','notepad winword excel powerpnt code mspaint'],
  ['ctrl+shift+p','command palette','code'],
  ['ctrl+h','history','chrome msedge firefox brave opera'],
  ['ctrl+j','downloads','chrome msedge brave opera'],
  ['f5','slide show','powerpnt'],
  ['ctrl+b','bold','winword excel powerpnt'],
  ['ctrl+i','italic','winword excel powerpnt']
];
function shortcutFor(w,key) {
  const direct=shortcuts.find(([chord,name,apps])=>(chord===key || name===key) && apps.split(' ').includes(appOf(w)));
  if (direct) return direct;
  // Only a reviewed subset of the playbook can become a keyboard action.
  const actions=getPlaybookForProcess(appOf(w))?.actions||{};
  for (const [id,spec] of Object.entries(actions)) {
    if (!/^(new_tab|reopen_tab|next_tab|prev_tab|history|downloads|address_bar|quick_open|search_files|search_box|search_mail|search_settings|search_chats|search_in_chat|find|find_in_page|search|quick_switcher|new_doc|new_workbook|new_slide|mail_view|calendar_view|contacts_view|toggle_sidebar|underline|current_slide|save_as|toggle_filter)$/.test(id)) continue;
    if (key===spec.keys || key===id.replace(/_/g,' ')) return [spec.keys,spec.desc];
  }
}
function cleanName(s) {
  return String(s||'').trim().toLowerCase().replace(/^(?:my|the) /,'')
    .replace(/^note pad$/,'notepad').replace(/^power point$/,'powerpoint')
    .replace(/^microsoft (word|excel|powerpoint|outlook|notepad)$/,'$1');
}
function knownApp(s,apps) {
  return !/^(?:nexus|file|folder|result)(?: |$)/.test(s) &&
    (Object.hasOwn(APP_PROCESS_ALIASES,s) || apps.some(a=>cleanName(a)===s));
}
function desktopRequest(raw,apps=[]) {
  const t=String(raw||'').trim().replace(/\s+/g,' ').replace(/^(?:(?:please|can you|could you|would you|hey|ok|okay|nexus)[ ,]+)+/i,'')
    .replace(/[.?!]+$/,'').replace(/^(open|launch|switch|minimize|maximize|close), /i,'$1 ');
  if (!t || t.length>240) return null;
  const lower=t.toLowerCase();
  if (/^(?:(?:which|what) (?:app|application|window) (?:am i (?:using|in)|is (?:currently )?(?:active|in front|focused|open))|(?:what(?:'s| is)|identify|show|tell me) (?:the |my )?(?:(?:current|currently|active|focused) ){1,2}(?:app|application|window))(?: right now)?$/.test(lower)) return {op:'active'};
  if (/^(?:list|show)(?: me)? (?:all )?(?:my |the )?(?:open|running) (?:apps|applications|windows)$/.test(lower)) return {op:'list'};
  if (/^(?:(?:switch|go)(?: back)? to (?:my |the )?(?:last|previous) (?:app|application|window)|switch back|previous window|alt[ +]tab)$/.test(lower)) return {op:'previous',window:lower.includes('window')};
  let m=lower.match(/^(pause|resume|play|stop)(?: (?:the |my |current )?(?:video|music|song|track|media|playback|audio|podcast))?$/);
  if (m && lower!=='stop') return {op:'media',action:m[1]==='resume'?'play':m[1]};
  m=lower.match(/^(?:(?:play|skip to|go to) (?:the )?)?(next|previous) (?:song|track|video)$/);
  if (m || /^(?:skip|skip (?:this |the )?(?:song|track))$/.test(lower)) return {op:'media',action:m?.[1]||'next'};
  if (/\b(?:brightness|volume|sound|audio|mute|unmute|mic|microphone)\b/.test(lower)) {
    const s=lower.replace(/(\d) (?:per cent|percent)$/,'$1%').replace(/^(mute|unmute)$/,'$1 speakers')
      .replace(/^volume (up|down)(.*)$/,'turn $1 volume$2').replace(/^turn (?:the )?volume (up|down)(.*)$/,'turn $1 volume$2');
    const wf=matchWorkflow(s);
    if (['audio_control','brightness_control'].includes(wf?.id)) return {op:'setting',wf};
  }
  m=lower.match(/^(open|launch|start|put|place|arrange|show|snap|tile) (.+?) (?:and|with|&) (.+?) (?:side[ -]by[ -]side|next to each other)$/);
  if (m) return {op:'pair',names:[cleanName(m[2]),cleanName(m[3])],launch:/^(open|launch|start)$/.test(m[1])};
  m=lower.match(/^minimi[sz]e (?:everything|all(?: open)? (?:windows|apps|applications))(?: (?:except|but) (.+))?$/);
  if (m) return {op:'minimizeAll',except:cleanName(m[1])};
  m=lower.match(/^(?:snap|move|put|dock|arrange) (?:(.+?) )?(?:to (?:the )?|on (?:the )?)?(left|right)(?: half| side)?$/);
  if (m && !/^(?:move|put) (?:.*\b(?:files?|folders?|results?|selected|all)\b|[a-z]:)/.test(lower)) return {op:m[2],name:cleanName(m[1])};
  m=t.match(/^(?:click|press|select|open|expand|choose|invoke) (?:the )?(?:(button|menu item|menu) (?:named |called )?(.+?)|(.+?) (button|menu item|menu))(?: (?:in|on) (.+))?$/i);
  if (m && !/^open (?:the )?start menu$/i.test(t)) {
    return {op:'control',type:(m[1]||m[4]).toLowerCase(),label:(m[2]||m[3]).replace(/^"(.+)"$/,'$1'),name:cleanName(m[5])};
  }
  m=lower.match(/^(?:press|use|send|hit) ((?:ctrl|control|alt|shift)\b.+?|f\d+)(?: (?:in|on|to|for) (.+))?$/);
  if (m) return {op:'shortcut',key:m[1].replace(/^control/,'ctrl').replace(/\s*(?:\+| plus )\s*| +/g,'+'),name:cleanName(m[2])};
  m=lower.match(/^(?:open|show|focus|start|run|use|switch to) (?:a |the )?(new tab|address bar|command palette|slide show|history|downloads|find|quick open|search files|search box|search mail|new slide|new workbook|mail view|calendar view|next tab|previous tab|find in page) (?:in|on) (.+)$/);
  if (m) return {op:'shortcut',key:m[1].replace('previous tab','prev tab'),name:cleanName(m[2])};
  m=lower.match(/^(?:switch (?:over )?to|focus|activate|bring up|bring) (.+?)(?: to (?:the )?(?:front|foreground))?$/);
  if (m && !/^(?:dark|light) (?:mode|theme)$|^(?:desktop|tab|profile|workspace|virtual desktop) \d+|^the next tab$/.test(m[1])) return {op:'focus',name:cleanName(m[1])};
  m=lower.match(/^(minimi[sz]e|maximi[sz]e|restore|close|quit|exit)(?: (.+))?$/);
  if (m && !/^(?:the )?(?:tab|current tab|previous tab|last tab|active tab|nexus|dashboard|this tab|all tabs|recycle bin)$/.test(m[2]||'') &&
      !/\b(?:deleted|backup|file|folder|recycle bin)\b/.test(m[2]?.replace('file explorer','')||'') &&
      (m[2] || !/^(close|exit|quit)$/.test(m[1]))) {
    return {op:/^(close|quit|exit)$/.test(m[1])?'close':m[1].replace('ise','ize'),name:cleanName(m[2])};
  }
  m=lower.match(/^(?:open|launch|start) (.+)$/);
  if (m && knownApp(cleanName(m[1]),apps)) return {op:'open',name:cleanName(m[1])};
  return null;
}
module.exports={desktopRequest,knownApp,shortcutFor};
