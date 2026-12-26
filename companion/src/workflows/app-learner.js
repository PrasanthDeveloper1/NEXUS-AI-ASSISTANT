'use strict';

// Verified, parameter-free control patterns. No executable replay or saved user text.

const fs = require('fs');
const path = require('path');

function defaultSkillsDir(userDataDir) {
  const base = userDataDir || (process.env.APPDATA ? path.join(process.env.APPDATA, 'NEXUS') : path.join(require('os').homedir(), '.nexus'));
  return path.join(base, 'app-skills');
}

function createAppLearner({ userDataDir = null, nativeBridge = null, log = () => {} } = {}) {
  const dir = defaultSkillsDir(userDataDir);

  const file = path.join(dir, 'nexus-learning.db');
  const { createTaskContract } = require('../hands/task-contract');
  const init = require('sql.js');
  const id = value => String(value || '').toLowerCase().replace(/\.exe$/, '').replace(/[^a-z0-9._-]/g, '').slice(0, 80);
  const role = (field, type) => {
    if (!/^(edit|combobox|textbox|searchbox|document|button|menuitem|tabitem)$/i.test(type)) return '';
    const m = /^(search|find|filter|sort|file|new|view|home|insert|format|next|back|edit|help|tools|settings|options|documents|downloads|pictures|videos|music)(?:\s.*)?$/i.exec(String(field || '').trim());
    return m ? m[1].toLowerCase() : '';
  };
  let db, canWrite = true;
  const ready = init({ wasmBinary: fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm')) }).then(SQL => {
    db = fs.existsSync(file) ? new SQL.Database(fs.readFileSync(file)) : new SQL.Database();
    db.run('CREATE TABLE IF NOT EXISTS hints (app TEXT, kind TEXT, task TEXT, op TEXT, role TEXT, score INTEGER, seen INTEGER, PRIMARY KEY(app,kind,task,op,role))');
    return true;
  }).catch(() => { canWrite = false; log('Skill memory unavailable. No stored data changed.'); return false; });

  function persist() {
    const temp = file + '.' + process.pid + '.tmp';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(temp, db.export());
    fs.renameSync(temp, file);
  }

  async function update({ processName, contract, steps = [] }, delta) {
    const app = id(processName);
    if (!app || !contract || !steps.length || !canWrite || !await ready) return false;
    if (!/^[a-z_]+$/.test(contract.type) || !/^[a-z_]+$/.test(contract.action)) return false;
    const seen = new Set();
    for (const step of steps.slice(-16)) {
      if (id(step.processName) !== app || !['type','click'].includes(step.name)) continue;
      if (delta > 0 && (!step.verified || step.blocked || step.unverified || step.ok === false)) continue;
      const r = role(step.field, step.controlType);
      if (!r || seen.has(r + step.name)) continue;
      seen.add(r + step.name);
      db.run('INSERT INTO hints VALUES(?,?,?,?,?,?,?) ON CONFLICT(app,kind,task,op,role) DO UPDATE SET score=max(-3,min(5,score+excluded.score)),seen=excluded.seen',
        [app, contract.type, contract.action, step.name, r, delta, Date.now()]);
    }
    if (!seen.size) return false;
    db.run('DELETE FROM hints WHERE rowid IN (SELECT rowid FROM hints ORDER BY seen DESC LIMIT -1 OFFSET 500)');
    persist();
    return true;
  }
  function findLearnedTrajectory(processName, goal, screen) {
    if (!db || !canWrite || !screen?.elements) return null;
    const c = createTaskContract(goal);
    const result = db.exec('SELECT op,role FROM hints WHERE app=? AND kind=? AND task=? AND score>0 AND seen>? ORDER BY score DESC, seen DESC LIMIT 6',
      [id(processName), c.type, c.action, Date.now() - 90*86400000]);
    const steps = [];
    for (const [op, r] of result[0]?.values || []) {
      const controls = screen.elements.filter(e => !e.isPassword && role(e.name,e.type) === r);
      if (controls.length === 1 && ['click','type'].includes(op) && Number.isInteger(controls[0].id)) steps.push({ name: op, role: r, id: controls[0].id });
    }
    return steps.length ? { steps } : null;
  }
  function formatLearnedHint(proc, goal, screen) {
    const hit = findLearnedTrajectory(proc, goal, screen);
    return hit ? 'Previously useful controls. Recheck before use. ' + hit.steps.map(s => s.name + ' ' + s.role + ' #' + s.id).join(', ') : '';
  }
  const safeUpdate = (entry, delta) => update(entry, delta).catch(() => { log('Skill memory write failed.'); return false; });
  return { ready, ensureInspected: () => ready, recordSuccess: entry => safeUpdate(entry, 1),
    recordFailure: entry => safeUpdate(entry, -3), findLearnedTrajectory, formatLearnedHint, profilePath: () => file };
}

module.exports = { createAppLearner, defaultSkillsDir };
