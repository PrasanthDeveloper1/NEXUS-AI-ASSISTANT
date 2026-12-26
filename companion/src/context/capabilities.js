'use strict';
// The dispatcher and the user-facing capability list share this catalogue.
const definitions=[
  ['help','Observe','Show available capabilities','none','none','registry','What can you do?'],
  ['search','Observe','Find local files and folders','index','none','existing paths','Find PDFs on D drive'],
  ['recent','Observe','Find evidence of recent file activity','recent','none','recent shortcuts and paths','Find presentations I used yesterday'],
  ['result','Act','Open or reveal a verified file result','index','selection','fresh result identity','Open result one'],
  ['files','Act','Manage files and folders','files','preview','filesystem','Copy the selected file to Documents'],
  ['windows','Act','Control apps, windows, sound and supported displays','windows','per action','Windows readback','Open Notepad'],
  ['windowInfo','Observe','Identify active or open windows','windows','none','window identity','Which app is active?'],
  ['screen','Observe','Explain visible content and selections','screen','none','current evidence','Explain my screen'],
  ['error','Observe','Explain visible errors','screen','none','visible error','What does this error mean?'],
  ['locate','Guide','Point to controls without activating them','screen','none','unique target','Show me where the Export button is'],
  ['guide','Guide','Guide through a task one step at a time','screen','none','fresh step','Guide me through exporting a PDF'],
  ['control','Act','Activate a verified on-screen control','windows','button','control state','Click the Save As option'],
  ['clarify','Observe','Clarify an ambiguous request','none','none','user response','']
];
const catalogue=Object.freeze(Object.fromEntries(definitions.map(([id,mode,label,requires,approval,verification,example])=>
  [id,Object.freeze({id,mode,label,requires,approval,verification,example,screen:['screen','error','guide','locate','control'].includes(id)})])));
function capability(id,state) {
  if (!Object.hasOwn(catalogue,id)) throw Error('Unknown capability');
  const cap=catalogue[id];
  const reason=cap.mode==='Act' && !state.hands?'Hands is off':cap.requires!=='none' && !state[cap.requires]?'Unavailable':'';
  return {...cap,reason,available:!reason};
}
function describe(state) {
  return Object.keys(catalogue).filter(id=>!['help','clarify'].includes(id)).map(id=>{
    const c=capability(id,state);
    return c.mode+' · '+c.label+(c.reason?' ('+c.reason+')':'\n“'+c.example+'”');
  }).join('\n\n');
}
module.exports={catalogue,capability,describe};
