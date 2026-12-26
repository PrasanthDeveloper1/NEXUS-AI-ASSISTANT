'use strict';

// Hold the slot until the running operation settles, even after a stop request.
function createForegroundOwner() {
  let current = null;
  let sequence = 0;
  return {
    acquire(kind, goal) {
      if (current) return null;
      const task = { id: ++sequence, kind, goal, controller: new AbortController() };
      current = task;
      return {
        signal: task.controller.signal,
        release() { if (current === task) current = null; }
      };
    },
    cancel() { current?.controller.abort(); },
    active() { return Boolean(current); }
  };
}
module.exports = { createForegroundOwner };
