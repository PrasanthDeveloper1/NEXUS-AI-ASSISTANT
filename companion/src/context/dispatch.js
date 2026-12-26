'use strict';
const {capability}=require('./capabilities');
const {route}=require('./route');
function dispatch(raw,ctx,handlers) {
  const request=route(raw,ctx);
  if(!request) return false;
  const cap=capability(request.id,ctx.state);
  const deny=msg=>{handlers.refuse(msg);return true;};
  if(ctx.voice && ctx.room) return deny('Use push-to-talk or type this request.');
  if(ctx.busy) return deny('Another task is active.');
  if(!cap.available) return deny(cap.reason+' · '+cap.label);
  if(request.id==='clarify') return deny('Please specify one task and its target. Nothing changed.');
  if(ctx.voice && ['result','search','recent','control','windows'].includes(request.id) &&
      /\b(?:never|do not|don.t|instead|cancel|not|stop)\b/i.test(raw) && !/^stop (?:the )?(?:music|video|playback)$/i.test(raw)) return deny('Please repeat one clear command.');
  if(request.id==='control' && /\b(?:and|then|or|instead|not|cancel that)\b/i.test(raw)) return deny('Name one visible control.');
  if(cap.mode!=='Act' && request.spec && !request.spec.status && request.spec.action!=='find') return deny('Please confirm the action separately.');
  // Only an explicit Act route receives the desktop/file execution handler.
  const handler=cap.mode==='Act'?handlers.act:cap.mode==='Guide'?handlers.guide:handlers.observe;
  if(!handler || handler(request,cap)===false) return deny('I cannot verify this request. Nothing changed.');
  return true;
}
module.exports={dispatch};
