'use strict';
const fs = require('node:fs');
const path = require('node:path');
const [profile, operation, encoded] = process.argv.slice(2);
const args = encoded ? JSON.parse(Buffer.from(encoded,'base64').toString('utf8')) : {};
async function main() {
  const [port] = fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
  if (!/^\d+$/.test(port)) throw Error('Invalid local debug port');
  const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const target = targets.find(t => t.type === 'page' && /\/companion\/renderer\/index\.html(?:$|[?#])/.test(t.url));
  if (!target) throw Error('Overlay target unavailable');
  const url = new URL(target.webSocketDebuggerUrl);
  url.hostname = '127.0.0.1'; url.port = port;
  const ws = new WebSocket(url);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})});
  let id=0;
  const send = (method,params={}) => new Promise((resolve,reject)=>{
    const n=++id;
    const timer=setTimeout(()=>{ws.removeEventListener('message',listen);reject(Error(method+' timed out'))},5000);
    function listen(e){const m=JSON.parse(e.data);if(m.id!==n)return;clearTimeout(timer);ws.removeEventListener('message',listen);m.error?reject(Error(m.error.message)):resolve(m.result)}
    ws.addEventListener('message',listen);ws.send(JSON.stringify({id:n,method,params}));
  });
  async function evaluate(expression){const result=await send('Runtime.evaluate',{expression,returnByValue:true});if(result.exceptionDetails)throw Error('Renderer observation failed');return result.result.value}
  const snapshot = () => evaluate(`(()=>{
    const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none'&&!e.closest('.hidden,[hidden]')&&Number(getComputedStyle(e).opacity)>0.05;
    const control=e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height,label:e.textContent.trim(),checked:e.getAttribute('aria-checked'),id:e.id,visible:visible(e)}};
    const controls=[...document.querySelectorAll('#orb,#quick-input,#gb-actions button,#knot-menu button')].filter(visible).map(control);
    const b=document.querySelector('#guide-bubble'),t=document.querySelector('#gb-text'),q=document.querySelector('#quick-input');
    return {controls,quick:visible(q),focused:document.activeElement===q,value:q.value,card:(visible(b)&&visible(t)&&!b.classList.contains('is-leaving'))?{text:t.innerText,buttons:[...b.querySelectorAll('button')].filter(visible).map(e=>e.innerText),layout:{width:t.clientWidth,scrollWidth:t.scrollWidth,height:t.clientHeight,scrollHeight:t.scrollHeight,scrollTop:t.scrollTop,x:t.getBoundingClientRect().x+t.clientWidth/2,y:t.getBoundingClientRect().y+t.clientHeight/2}}:null};
  })()`);
  try {
    if(operation==='state') return await snapshot();
    if(operation==='click'){
      const s=await snapshot();
      const found=s.controls.filter(c=>args.id?c.id===args.id:c.label===args.label);
      if(found.length!==1)throw Error('Expected exactly one visible control '+JSON.stringify(args));
      const {x,y}=found[0],button=args.right?'right':'left';
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button,clickCount:1});
      return true;
    }
    if(operation==='type'){
      const s=await snapshot();if(!s.quick||!s.focused||s.value)throw Error('Quick Ask focus or empty input not established');
      await send('Input.insertText',{text:args.text});
      return await snapshot();
    }
    if(operation==='key'){
      if(!['Enter','Escape'].includes(args.key))throw Error('Unsupported key');
      const code=args.key==='Enter'?13:27;
      if(args.key==='Enter'){const s=await snapshot();if(!s.quick||!s.focused||s.value!==args.expected)throw Error('Input changed before submission')}
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:args.key,code:args.key,windowsVirtualKeyCode:code});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:args.key,code:args.key,windowsVirtualKeyCode:code});return true;
    }
    if(operation==='scroll'){
      const s=await snapshot();if(!s.card)throw Error('Result card unavailable');
      await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:s.card.layout.x,y:s.card.layout.y,deltaY:args.delta,deltaX:0});return true;
    }
    if(operation==='capture'){
      await new Promise(resolve=>setTimeout(resolve,700)); const result=await send('Page.captureScreenshot',{format:'png',fromSurface:true});
      fs.writeFileSync(args.file,Buffer.from(result.data,'base64'));return true;
    }
    throw Error('Unsupported operation');
  } finally { ws.close() }
}
main().then(result=>console.log(JSON.stringify(result))).catch(err=>{console.error(err.message);process.exitCode=1});


