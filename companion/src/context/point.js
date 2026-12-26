'use strict';
const {controls,norm,valid}=require('./controls');
function center(r){
  return {x:Math.floor(r.x+r.w/2),y:Math.floor(r.y+r.h/2)};
}
function inside(r,p) {
  return valid(r) && r.x<=p.x && p.x<r.x+r.w && r.y<=p.y && p.y<r.y+r.h;
}
async function verifyPoint(d,fg,target,signal) {
  signal.throwIfAborted();
  if(!valid(target?.rect) || target.disabled) return null;
  const point=center(target.rect);
  if(!inside(fg.rect,point)) return null;
  const r=await d.probe('uia.frompoint',{...point,requireWindow:true,budgetMs:850},2200);
  signal.throwIfAborted();
  if(!r || Number(r.hwnd)!==Number(fg.hwnd) || r.element?.fallback || (r.window?.pid && r.window.pid!==fg.pid)) return null;
  const [live]=controls([r.element].filter(Boolean));
  if(!live || live.disabled || norm(live.name)!==norm(target.name) || live.type!==target.type ||
    (target.automationId && live.automationId && target.automationId!==live.automationId) ||
    !inside(live.rect,point) || ['x','y','w','h'].some(k=>Math.abs(target.rect[k]-live.rect[k])>2)) return null;
  const box=d.toOverlay(live.rect);
  return valid(box)?box:null;
}
module.exports={verifyPoint};
