'use strict';
const {sensitiveTarget,looksSecret}=require('../guide/sensitive');
const {selection,describeWindow}=require('./window');
const privateName=/\b(?:pass(?:word|code)|secret|one[- ]time code|cvv|verification code|otp|credit card|auth(?:orization)? token|api[-_ ]?key|private key|bearer|recovery phrase)\b/i;
const hidden=e=>sensitiveTarget(e)||privateName.test([e?.name,e?.automationId].join(' '))||looksSecret(e?.name);
function clean(value,max=3500) {
  return String(value||'').slice(0,max*2).split(/\r?\n/).map(s=>privateName.test(s)||looksSecret(s.replace(/\b0x[8c][a-f0-9]{7}\b/ig,'')) ||
    /\b(?:sk-|ghp_|eyJ)[\w.-]{10,}/.test(s)?'[private]':s.replace(/[\u0000-\u0008\u202a-\u202e\u2066-\u2069]/g,'').trim()).filter(Boolean).join('\n').slice(0,max);
}
async function read(d,fg,req,signal) {
  signal.throwIfAborted();
  const args={hwnd:fg.hwnd};
  const attempt=async work=>{try{return await work();}catch{signal.throwIfAborted();return null;}};
  const focus=(await attempt(()=>d.probe('uia.focused',{},1000)))?.element;
  if(hidden(focus)||privateName.test(fg.title)) throw Error('Private window or field. Switch away before asking.');
  signal.throwIfAborted();
  const list=await attempt(()=>d.probe('uia.list',{...args,max:150,budgetMs:1200},3000));
  if(list?.hwnd && Number(list.hwnd)!==Number(fg.hwnd)) throw Error('The window changed. Ask again.');
  let elements=(list?.elements||[]).slice(0,150);
  if(elements.length<5 && d.fallback && !signal.aborted) {
    const more=await attempt(()=>d.fallback(fg.hwnd));
    if(Array.isArray(more)) elements.push(...more.slice(0,150));
  }
  signal.throwIfAborted();
  const restricted=elements.some(hidden);
  const data={app:clean(describeWindow(fg),280),elements:elements.filter(e=>!hidden(e)),focus:clean(focus?.name,100),
    text:'',source:'Controls',limited:!!list?.truncated,restricted};
  if(req.id==='locate' || restricted) return data;
  if(req.selection) {
    data.text=clean(await attempt(()=>selection(d,fg)),2000);
    data.source='Selection';
    return data;
  }
  const native=await attempt(()=>d.probe('uia.text',{...args,max:4000,budgetMs:900},2300));
  if(native?.hwnd && Number(native.hwnd)!==Number(fg.hwnd)) throw Error('The window changed. Ask again.');
  data.limited||=!!native?.truncated;
  if(native?.passwordsSkipped){data.restricted=true;return data;}
  signal.throwIfAborted();
  // UIA document ranges can extend below the viewport. Prefer the window
  // image for literal visible-text and error requests in that case.
  const visual=!native?.text?.trim() || (native.from==='document' && req.id!=='guide') ||
    (req.id==='error' && !/error|failed|denied|exception|unable|warning/i.test(native.text));
  if (visual && list && d.ocr) {
    const result=await attempt(()=>d.ocr(fg,signal));
    if(result?.trim()){data.text=clean(result);data.source='Window OCR';return data;}
  }
  data.text=clean(native?.text);
  if(data.text) data.source=native.from==='document'?'Accessible document excerpt':'Window labels';
  return data;
}
module.exports={read,clean,hidden};
