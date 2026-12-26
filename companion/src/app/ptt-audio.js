'use strict';
const {rms16} = require('../wav');

// A held key defines one explicit utterance. Estimate levels over 20 ms,
// not individual worklet packets (~2.7 ms) or a whole hold full of pauses.
function preparePress(pcm, gate = 100) {
  const frame = 640;
  if (!pcm.length) return {error:'No microphone audio arrived. Check your Windows input device and permissions.'};
  if (pcm.length < 12800) return {error:'Too little audio. Wait for Listening, then speak while holding the keys.'};
  const levels = [];
  let peak = 0;
  for (let i=0; i<pcm.length; i+=frame) {
    levels.push(rms16(pcm.subarray(i,i+frame)));
  }
  const sorted = [...levels].sort((a,b)=>a-b);
  const floor = sorted[Math.floor(sorted.length * .1)];
  const threshold = Math.max(32, Math.min(gate, floor*2.5));
  const active = levels.filter(x=>x>=threshold).length;
  if (active<10 || sorted.at(-1)<Math.max(56,floor*1.6)) {
    return {error:sorted.at(-1)<10 ? 'Mic is silent. Check mute and the Windows input device.' :
      'No clear speech. Move closer to the mic or reduce background noise.'};
  }
  const start = Math.max(0, Math.min(Math.floor((pcm.length-12800)/frame), levels.findIndex(x=>x>=threshold)-12));
  const end = levels.findLastIndex(x=>x>=threshold)+16;
  const clip = pcm.subarray(start*frame,Math.max(12800+start*frame,end*frame));
  for (let i=0;i<clip.length;i+=2) peak=Math.max(peak,Math.abs(clip.readInt16LE(i)));
  const gain=Math.min(12, 20000/peak, 1800/rms16(clip));
  if (gain<=1) return {pcm:clip};
  const out=Buffer.alloc(clip.length);
  for (let i=0;i<clip.length;i+=2) out.writeInt16LE(Math.round(clip.readInt16LE(i)*gain),i);
  return {pcm:out};
}
module.exports = {preparePress};
