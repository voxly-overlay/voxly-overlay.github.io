'use strict';

const { startWindowTracker } = require('./windowTracker');

const tracker = startWindowTracker({
  onUpdate: (state) => {
    console.log(JSON.stringify({
      focused: state.focused,
      foregroundPid: state.foregroundPid,
      title: state.title
    }));
  }
});

setTimeout(() => {
  console.log('FOCUSING ROBLOX...');
  tracker.focusRoblox();
}, 800);

setTimeout(() => {
  tracker.stop();
  process.exit(0);
}, 4500);