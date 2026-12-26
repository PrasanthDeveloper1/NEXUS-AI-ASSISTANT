const fs = require('fs');
const path = require('path');

function walk(dir) {
  let res = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (!['node_modules', '.git', 'dist', 'dev-profile'].includes(item.name)) {
        res = res.concat(walk(full));
      }
    } else if (item.name.endsWith('.js')) {
      res.push(full);
    }
  }
  return res;
}

const files = walk('.');
const channels = new Map();

for (const f of files) {
  const content = fs.readFileSync(f, 'utf8');
  const lines = content.split('\n');
  const rel = f.replace(/\\/g, '/').replace(/^\.\//, '');
  
  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const patterns = [
      { regex: /(?:ipcMain|companionIpc|ipc)\s*\.\s*handle\s*\(\s*['"]([^'"]+)['"]/g, type: 'handle' },
      { regex: /(?:ipcMain|companionIpc|ipc)\s*\.\s*on\s*\(\s*['"]([^'"]+)['"]/g, type: 'on' },
      { regex: /ipcRenderer\s*\.\s*invoke\s*\(\s*['"]([^'"]+)['"]/g, type: 'invoke' },
      { regex: /ipcRenderer\s*\.\s*send\s*\(\s*['"]([^'"]+)['"]/g, type: 'send' },
      { regex: /ipcRenderer\s*\.\s*on\s*\(\s*['"]([^'"]+)['"]/g, type: 'renderer-on' },
      { regex: /(?:win|window|webContents|sender|overlayWindow)\s*\.\s*(?:webContents\s*\.\s*)?send\s*\(\s*['"]([^'"]+)['"]/g, type: 'emitter' },
      { regex: /\bsend\s*\(\s*['"]([a-zA-Z0-9_\-:]+)['"]/g, type: 'helper-send' }
    ];
    
    for (const p of patterns) {
      let m;
      while ((m = p.regex.exec(line)) !== null) {
        const ch = m[1];
        if (ch.length < 2 || ch.includes(' ') || ch.startsWith('.')) continue;
        if (!channels.has(ch)) {
          channels.set(ch, { handles: [], ons: [], invokes: [], sends: [], rendererOns: [], emitters: [] });
        }
        const record = channels.get(ch);
        const loc = rel + ':' + lineNum;
        if (p.type === 'handle') record.handles.push(loc);
        else if (p.type === 'on') record.ons.push(loc);
        else if (p.type === 'invoke') record.invokes.push(loc);
        else if (p.type === 'send') record.sends.push(loc);
        else if (p.type === 'renderer-on') record.rendererOns.push(loc);
        else if (p.type === 'emitter' || p.type === 'helper-send') record.emitters.push(loc);
      }
    }
  });
}

// Also incorporate channels from rea-extracted-channels.json
const reaData = JSON.parse(fs.readFileSync('rea-extracted-channels.json', 'utf8'));
for (const entry of reaData.channels) {
  const ch = entry.channel;
  if (!ch || ch.startsWith("'") || ch.includes('+') || ch === 'channel') continue;
  if (!channels.has(ch)) {
    channels.set(ch, { handles: [], ons: [], invokes: [], sends: [], rendererOns: [], emitters: [] });
  }
  const record = channels.get(ch);
  if (entry.handlers) {
    entry.handlers.forEach(h => record.handles.push(h.source + ':' + h.startLine));
  }
  if (entry.invocations) {
    entry.invocations.forEach(i => record.invokes.push(i.source + ':' + i.startLine));
  }
  if (entry.listeners) {
    entry.listeners.forEach(l => record.rendererOns.push(l.source + ':' + l.startLine));
  }
  if (entry.transmissions) {
    entry.transmissions.forEach(t => {
      if (t.mode === 'send') record.sends.push(t.source + ':' + t.startLine);
      else if (t.mode === 'listen') record.rendererOns.push(t.source + ':' + t.startLine);
    });
  }
}

// Deduplicate locations
const clean = {};
for (const [ch, data] of channels.entries()) {
  clean[ch] = {
    handles: [...new Set(data.handles)],
    ons: [...new Set(data.ons)],
    invokes: [...new Set(data.invokes)],
    sends: [...new Set(data.sends)],
    rendererOns: [...new Set(data.rendererOns)],
    emitters: [...new Set(data.emitters)]
  };
}

fs.writeFileSync('all-ipc-channels.json', JSON.stringify(clean, null, 2));
console.log('Total verified channels:', Object.keys(clean).length);
