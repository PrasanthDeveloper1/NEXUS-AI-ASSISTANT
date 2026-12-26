'use strict';
const PAGE_SUMMARY = `(() => {
  const vw = window.innerWidth || 1, vh = window.innerHeight || 1;
  const visible = e => { const r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>2 && r.height>2 && r.bottom>0 && r.right>0 && r.top<vh && r.left<vw && s.visibility!=='hidden' && s.display!=='none'; };
  const q = 'button,[role=button],a[href],input:not([type=password]),textarea,select,[role=textbox],[role=searchbox],[contenteditable="true"]';
  const controls = Array.from(document.querySelectorAll(q))
    .filter(visible).slice(0,80).map((e,i) => {
      const r = e.getBoundingClientRect();
      return {
        id:i+1,
        role:e.getAttribute('role')||e.tagName.toLowerCase(),
        name:String(e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||e.getAttribute('title')||'').trim().slice(0,100),
        type:String(e.getAttribute('type')||''),
        value:e.tagName==='SELECT'?(e.options&&e.selectedIndex>=0?e.options[e.selectedIndex].text:''):'',
        checked:Boolean(e.checked),
        disabled:!!e.disabled,
        box:[+(r.left/vw).toFixed(3), +(r.top/vh).toFixed(3), +(r.width/vw).toFixed(3), +(r.height/vh).toFixed(3)]
      };
    });
  return {title:document.title, text:(document.body?.innerText||'').slice(0,3500), controls};
})()`;
function pageAction({action, controlId, text, clear, submit, expectedName, expectedUrl}) {
  const payload = JSON.stringify({action,controlId,text,clear,submit,expectedName,expectedUrl});
  return `(() => {
    const p = ${payload};
    const vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    const visible = e => { const r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>2 && r.height>2 && r.bottom>0 && r.right>0 && r.top<vh && r.left<vw && s.visibility!=='hidden' && s.display!=='none'; };
    const q = 'button,[role=button],a[href],input:not([type=password]),textarea,select,[role=textbox],[role=searchbox],[contenteditable="true"]';
    const els = Array.from(document.querySelectorAll(q)).filter(visible).slice(0,80);
    let el = null;
    if (p.controlId != null && Number(p.controlId) >= 1 && Number(p.controlId) <= els.length) el = els[Number(p.controlId) - 1];
    if (!el && p.text && p.action === 'click') {
      const want = String(p.text).toLowerCase().trim();
      el = els.find(e => String(e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||'').toLowerCase().includes(want)) || null;
    }
    if (p.action === 'scroll') {
      const amt = Math.round((window.innerHeight || 720) * 0.75) * (/up/i.test(String(p.text || '')) ? -1 : 1);
      window.scrollBy({ top: amt, behavior: 'instant' });
      return { ok: true, label: 'scrolled ' + (amt < 0 ? 'up' : 'down') };
    }
    if (!el) return { ok: false, error: 'DOM control not found on current viewport' };
    const t = String(el.getAttribute('type') || '').toLowerCase();
    const nm = String(el.getAttribute('name') || el.getAttribute('aria-label') || el.getAttribute('autocomplete') || '').toLowerCase();
    if (t === 'password' || /password|passcode|cvv|cvc|ssn|card.?number/.test(nm)) return { ok: false, refused: 'password', error: 'Refused private credential field' };
    if (p.action === 'click' && (!p.expectedName || String(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.title || '').trim() !== p.expectedName ||
        !p.expectedUrl || location.href.split(/[?#]/)[0] !== p.expectedUrl.split(/[?#]/)[0])) return {ok:false,error:'Browser target changed'};
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const label = String(el.getAttribute('aria-label')||el.innerText||el.getAttribute('placeholder')||'').trim().slice(0,60);
    if (p.action === 'click') { el.focus(); el.click(); return { ok: true, label }; }
    if (p.action === 'select' && el.tagName === 'SELECT') {
      const want = String(p.text || '').toLowerCase().trim();
      const opt = Array.from(el.options || []).find(o => String(o.text || o.value || '').toLowerCase().includes(want));
      if (!opt) return { ok: false, error: 'Option not found in dropdown' };
      el.value = opt.value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, label: opt.text || opt.value };
    }
    if (p.action === 'type') {
      el.focus();
      const val = String(p.text || '');
      if (el.isContentEditable) {
        if (p.clear) el.textContent = '';
        el.textContent = (p.clear ? '' : (el.textContent || '')) + val;
      } else {
        const nextVal = p.clear ? val : ((el.value || '') + val);
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, nextVal); else el.value = nextVal;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (p.submit) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        if (el.form && typeof el.form.requestSubmit === 'function') { try { el.form.requestSubmit(); } catch(_) {} }
      }
      return { ok: true, label, submitted: !!p.submit };
    }
    return { ok: false, error: 'Unsupported DOM action' };
  })()`;
}
