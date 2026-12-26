'use strict';
const APP_PROCESS_ALIASES = {
  word: ['winword'],
  excel: ['excel'],
  powerpoint: ['powerpnt'],
  outlook: ['outlook', 'olk'],
  onenote: ['onenote'],
  chrome: ['chrome'],
  'google chrome': ['chrome'],
  edge: ['msedge'],
  'microsoft edge': ['msedge'],
  msedge: ['msedge'],
  firefox: ['firefox'],
  'mozilla firefox': ['firefox'],
  'command prompt': ['cmd'],
  'task manager': ['taskmgr'],
  'snipping tool': ['snippingtool'],
  paint: ['mspaint'],
  brave: ['brave'],
  opera: ['opera'],
  'file explorer': ['explorer'],
  explorer: ['explorer'],
  terminal: ['windowsterminal', 'wt'],
  'windows terminal': ['windowsterminal', 'wt'],
  powershell: ['powershell', 'pwsh'],
  'windows powershell': ['powershell', 'pwsh'],
  cmd: ['cmd'],
  'visual studio code': ['code'],
  'vs code': ['code'],
  vscode: ['code'],
  settings: ['systemsettings', 'applicationframehost'],
  systemsettings: ['systemsettings', 'applicationframehost'],
  whatsapp: ['whatsapp', 'whatsapp.root'],
  'whatsapp beta': ['whatsapp', 'whatsapp.root'],
  calculator: ['calculatorapp'],
  calc: ['calculatorapp'],
  notepad: ['notepad'],
  wordpad: ['wordpad'],
  spotify: ['spotify'],
  discord: ['discord'],
  slack: ['slack'],
  telegram: ['telegram'],
  teams: ['ms-teams', 'teams'],
  'microsoft teams': ['ms-teams', 'teams']
};


function appOf(fg) {
  return String(fg?.process || '').trim().toLowerCase().replace(/\.exe$/, '');
}
function appMatchesName(fg, name) {
  const key = String(name || '').trim().toLowerCase().replace(/\.exe$/, '');
  const app = appOf(fg);
  if (!app || !key || app === 'msedgewebview2') return false;
  if (app === 'applicationframehost') {
    return ['settings','systemsettings'].includes(key) && /^settings$/i.test(String(fg.title || '').trim());
  }
  return app === key || (Object.hasOwn(APP_PROCESS_ALIASES, key) && APP_PROCESS_ALIASES[key].includes(app));
}
module.exports = { APP_PROCESS_ALIASES, appOf, appMatchesName };
