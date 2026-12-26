'use strict';
const {similarity}=require('../reflex/soundslike');

// Recognition alternatives only. Keep the original query intact, including
// real alphanumeric names and dimensions ("8 by 37").
const digit=new Map(Object.entries({
  a:'8',ate:'8',by:'5',buy:'5',bye:'5',won:'1',to:'2',too:'2',
  for:'4',oh:'0',o:'0',tree:'3'
}));
function identifier(parts) {
  let uncertain=0, result='';
  for (const part of parts) {
    if (/^\d+$/.test(part)) result+=part;
    else {
      const m=part.match(/^(\d*)([a-z]+)(\d*)$/);
      if (!m || !digit.has(m[2]) || ++uncertain>1) return null;
      result+=m[1]+digit.get(m[2])+m[3];
    }
  }
  return /^\d{4,12}$/.test(result)?result:null;
}

// One short, similar-sounding word may differ. Require another full name
// word as an anchor and match distinct words in order, never just a suffix.
function closeWord(a,b) {
  if (Math.min(a.length,b.length)<4 || Math.max(a.length,b.length)>40 ||
      a[0]!==b[0] || Math.abs(a.length-b.length)>3) return false;
  if (similarity(a,b)>=.6) return true;
  const sound=s=>s.replace(/[dt]/g,'t').replace(/[aeiouyw]+/g,'a');
  return a.slice(0,2)===b.slice(0,2) && sound(a)===sound(b);
}

function spokenAlternative(terms) {
  const start=terms.findIndex(t=>/\d/.test(t));
  let end=start<0?terms.length:start;
  let id='';
  if (start>=0) {
    if (start>1 && digit.has(terms[start-1]) && /^\d{3,11}$/.test(terms[start])) end--;
    id=identifier(terms.slice(end));
    if (!id) return null;
  }
  const name=terms.slice(0,end);
  if (!name.length || name.length>10 || (!id && name.length<2) ||
      !name.every(w=>/^\p{L}{1,40}$/u.test(w))) return null;
  const anchors=name.filter(w=>w.length>=3);
  if (!anchors.length) return null;
  return {
    score(lower,dir) {
      if ((id && !lower.includes(id)) || !anchors.some(w=>lower.includes(w))) return 0;
      const stem=dir?lower:lower.replace(/\.[a-z0-9]{1,8}$/,'');
      if (id && !stem.match(/\d+/g)?.includes(id)) return 0;
      const words=stem.split(/[^\p{L}]+/u).filter(Boolean);
      let best=0;
      for (let i=0;i<=words.length-name.length;i++) {
        let anchor=false,changes=0;
        for (let j=0;j<name.length;j++) {
          const a=name[j],b=words[i+j];
          if (a===b) { if (a.length>=3) anchor=true; }
          else if (++changes>1 || !closeWord(a,b)) { changes=2;break; }
        }
        if (anchor && changes<=1) best=Math.max(best,100-30*changes-(words.length===name.length?0:15));
      }
      return best;
    }
  };
}
module.exports={spokenAlternative};
