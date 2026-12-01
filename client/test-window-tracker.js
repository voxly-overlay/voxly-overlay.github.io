'use strict';

/* Manual harness: run while Roblox is open to verify WinAPI window tracking. */

const { startWindowTracker } = require('./windowTracker');

let updates = 0;
const tracker = startWindowTracker({
  onUpdate: (state) => {
    updates += 1;
    console.log(JSON.stringify({
      found: state.found,
      pid: state.pid,
      focused: state.focused,
      foregroundPid: state.foregroundPid,
      left: state.left,
      top: state.top,
      width: state.width,
      height: state.height,
      minimized: state.minimized,
      visible: state.visible,
      title: state.title
    }));
  },
  onLog: (text) => console.error('[tracker]', text)
});

setTimeout(() => {
  const state = tracker.getState();
  console.log('STATE', JSON.stringify(state));
  console.log('UPDATES', updates);
  tracker.stop();
  setTimeout(() => process.exit(0), 200);
}, 2500);