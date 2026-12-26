'use strict';
const {hidden,clean}=require('./read');
const kinds={button:'button',splitbutton:'button',menuitem:'menu item',menu:'menu',edit:'field',textbox:'field',textfield:'field',field:'field',searchbox:'field',
  combobox:'dropdown',dropdown:'dropdown',checkbox:'checkbox',radiobutton:'radio button',hyperlink:'link',link:'link',tabitem:'tab',tab:'tab',togglebutton:'toggle',toggle:'toggle',listitem:'list item',treeitem:'tree item',toolbar:'toolbar',option:'menu item'};
function norm(name) {
  return String(name||'').normalize('NFKC').trim().split('\t')[0].toLowerCase().replace(/&(?=\w)/g,'').replace(/(?:\.{3}|…|:)$/,'').replace(/\s+/g,' ');
}
function valid(r){return !!r && [r.x,r.y,r.w,r.h].every(Number.isFinite) && r.w>1 && r.h>1;}
function controls(elements) {
  const seen=new Map();
  for(const e of elements) {
    const type=kinds[norm(e?.type).replace(/^controltype\./,'').replace(/ /g,'')];
    if(!type || !valid(e.rect) || e.offscreen || e.isOffscreen || hidden(e) || !norm(e.name) || clean(e.name)==='[private]') continue;
    const {x,y,w,h}=e.rect;
    const key=[type,norm(e.name),x,y,w,h].join('|');
    const disabled=e.enabled===false || e.isEnabled===false;
    if(!seen.has(key) || disabled) seen.set(key,{type,name:clean(e.name,150),rect:{x,y,w,h},disabled,automationId:e.automationId||''});
  }
  return [...seen.values()];
}
function locate(label,items) {
  const q=norm(label).replace(/^["']|["']$/g,'');
  const m=q.match(/^(.+?) (radio button|menu item|text ?box|text field|button|menu|option|field|checkbox|link|tab|dropdown|toggle|toolbar)$/);
  const kind=m?kinds[m[2].replace(/ /g,'')]:'';
  const matches=items.filter(i=>(!kind || i.type===kind || (kind==='menu' && i.type==='menu item')) &&
    (norm(i.name)===(m?m[1]:q) || norm(i.name)===q));
  if(matches.length>1) return {message:'Several controls match. Specify a unique label or narrow the view.'};
  if(!matches.length) return {message:'I could not verify that control in the current window.'};
  if(matches[0].disabled) return {message:'That control is disabled.'};
  return {target:matches[0]};
}
module.exports={norm,valid,controls,locate};
