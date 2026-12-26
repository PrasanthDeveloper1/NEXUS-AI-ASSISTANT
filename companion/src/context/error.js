'use strict';
const {detectNegativeSignals}=require('../guide/verify');
const {clean}=require('./read');
const hints=[
  [/access (?:is )?denied|permission denied|0x80070005|forbidden|\b403\b/i,'The app may lack permission. Check the account and location before retrying.'],
  [/not found|no such file|0x80070002|\b404\b/i,'The requested location may be missing. Check the path or address.'],
  [/timed? out|connection|offline|network|0x80072ee7/i,'The connection may be unavailable. Check connectivity and service status.'],
  [/disk full|no space|0x80070070|not enough space/i,'There may be insufficient storage. Check free space on the destination drive.'],
  [/in use|sharing violation|0x80070020/i,'Another app may have the item open. Save your work and check for a lock.'],
  [/\b(?:500|502|503|504)\b/i,'The service may be unavailable. Check its status before retrying.']
];
function diagnostic(data) {
  const lines=[...data.text.split('\n'),...data.elements.filter(e=>/^(Text|Pane|Window)$/i.test(e.type)).map(e=>e.name),data.app].map(s=>clean(s,260))
    .filter(s=>s && !/\b(?:no|zero|0|without) (?:errors?|failures?|warnings?)\b/i.test(s))
    .filter(s=>detectNegativeSignals({fg:{title:s}}) || /\b(?:0x[8c][0-9a-f]{7}|exception|warning|disk full|permission denied|not found|access is denied|no space|sharing violation|timed out)\b/i.test(s));
  if(!lines.length) return null;
  const line=lines.find(s=>hints.some(([re])=>re.test(s)))||lines[0];
  return {line,hint:hints.find(([re])=>re.test(line))?.[1]||'The cause is unclear. Check the app’s error details and the last operation before retrying.'};
}
module.exports={diagnostic};
