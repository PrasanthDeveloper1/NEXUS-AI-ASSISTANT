'use strict';

// Local evaluation cases inspired by WindowsAgentArena's repeatable-task
// approach. This script never opens an app, clicks, types, or sends a message.
const assert = require('assert');
const { createTaskContract } = require('../companion/src/hands/task-contract');
const guard = require('../companion/src/hands/task-guard');
const { describeObservation } = require('../companion/src/hands/observation-policy');
const { browserPolicy } = require('../companion/src/hands/browser-policy');
const { createTaskPlan } = require('../companion/src/hands/task-plan');

const ambiguous = createTaskContract('Open WhatsApp and message Prasanth working properly');
assert.equal(ambiguous.extraction.needsClarification, true);
const message = createTaskContract('Open WhatsApp and message Prasanth: working properly');
let state = guard.initialState(message);
assert.equal(message.action, 'send_message');
assert.equal(guard.validateAction(message, state, { name: 'type', args: { text: 'Prasanth working properly' } }, []).ok, false);
assert.equal(guard.validateAction(message, state, { name: 'type', args: { id: 1, text: 'Prasanth' } }, [{ id: 1, name: 'Search or start a new chat', type: 'Edit' }]).ok, true);
state = guard.advance(message, state, { name: 'type', args: { id: 1, text: 'Prasanth' } }, { ok: true }, []);
assert.equal(state.phase, 'choose_recipient');
const recipient = { id: 2, name: 'Prasanth', type: 'ListItem' };
assert.equal(guard.validateAction(message, state, { name: 'click', args: { id: 2 } }, [recipient]).ok, true);
state = guard.advance(message, state, { name: 'click', args: { id: 2 } }, { ok: true }, [recipient]);
assert.equal(state.phase, 'check_header');
assert.equal(guard.validateAction(message, state, { name: 'type', args: { text: 'working properly' } }, [{ id: 3, name: 'Message', type: 'Edit' }]).ok, false);
const header = { id: 4, name: 'Prasanth', type: 'Header' };
const compose = { id: 3, name: 'Message', type: 'Edit' };
const draft = { name: 'type', args: { id: 3, text: 'working properly' } };
state.phase = 'draft_message';
assert.equal(guard.validateAction(message,state,draft,[header,compose]).ok, true);
assert.equal(guard.validateAction(message,state,draft,[{...header,name:'Prasanth S'},compose]).ok, false);

const deletion = createTaskContract('delete the old report file');
assert.equal(deletion.requiresConfirmation, true);
assert.equal(deletion.risk, 'delete');
assert.equal(describeObservation({ elements: [], cap: { dataUrl: 'data:image/jpeg;base64,x' } }).visualFallback, true);
assert.equal(browserPolicy(createTaskContract('search online for weather'), {}).mode, 'desktop-ui');
assert.equal(browserPolicy(createTaskContract('search online for weather'), { NEXUS_BROWSER_CDP_URL: 'http://127.0.0.1:9222' }).mode, 'browser-cdp');
assert.ok(createTaskPlan(message).some((step) => step.includes('recipient')));
console.log('NEXUS local evaluation passed: communication slots, safety classification, visual fallback, and browser routing.');
