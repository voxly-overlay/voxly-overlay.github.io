'use strict';

/**
 * Regression tests for the two 0.7.9 live-test bugs:
 *   1. overlay jumped when a tooltip (tooltips_class32, "Свернуть в окно")
 *      belonging to RobloxPlayerBeta.exe hovered over the — □ × buttons;
 *   2. overlay disappeared after the 20-minute AFK kick + in-game «Перезайти»,
 *      because the same process re-joined a server without a restart.
 */

const assert = require('assert');
const winRules = require('./winRules');
const watcher = require('./robloxWatcher');
const { isTooltipState, isTooltipForeground, TRACKER_SCRIPT, FOCUS_SCRIPT } = require('./windowTracker');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('winRules — game window filter');

check('tooltip window of the same process is rejected', () => {
  assert.strictEqual(winRules.isGameWindow({ width: 212, height: 28, className: 'tooltips_class32' }), false);
});

check('small window without a known class is rejected by size', () => {
  assert.strictEqual(winRules.isGameWindow({ width: 300, height: 600, className: 'Intermediate D3D Window' }), false);
  assert.strictEqual(winRules.isGameWindow({ width: 1200, height: 200, className: 'Intermediate D3D Window' }), false);
});

check('real 400x300+ game window is accepted', () => {
  assert.strictEqual(winRules.isGameWindow({ width: 400, height: 300, className: 'RobloxPlayerBeta' }), true);
  assert.strictEqual(winRules.isGameWindow({ width: 1280, height: 720, className: 'Intermediate D3D Window' }), true);
});

check('unknown dimensions (not readable yet) are not dropped', () => {
  assert.strictEqual(winRules.isGameWindow({}), true);
});

check('tooltip class is case-insensitive', () => {
  assert.strictEqual(winRules.isTooltipClass('Tooltips_Class32'), true);
  assert.strictEqual(winRules.isTooltipClass('tooltips_class32 '), true);
});

check('Electron tooltip class is recognised, real Roblox class is not', () => {
  assert.strictEqual(winRules.isElectronTooltip('tooltips_class32'), true);
  // Electron reports BrowserWindow classes, not registered Win32 names.
  assert.strictEqual(winRules.isElectronTooltip('Chrome_WidgetWin_1'), false);
  assert.strictEqual(winRules.isElectronTooltip('Intermediate D3D Window'), false);
  assert.strictEqual(winRules.isElectronTooltip(''), false);
});

console.log('windowTracker — tracker contract');

check('state carrying a tooltip class is flagged as a helper window', () => {
  assert.strictEqual(isTooltipState({ className: 'tooltips_class32' }), true);
  assert.strictEqual(isTooltipState({ className: 'RobloxPlayerBeta' }), false);
});

check('foreground tooltip keeps overlay alive; game foreground does not', () => {
  assert.strictEqual(isTooltipForeground({ foregroundClass: 'tooltips_class32' }), true);
  assert.strictEqual(isTooltipForeground({ foregroundClass: 'RobloxPlayerBeta' }), false);
});

check('tracker script filters by size, class and WS_EX_TOOLWINDOW', () => {
  assert.ok(TRACKER_SCRIPT.includes('tooltips_class32'), 'tooltip class filter missing');
  assert.ok(TRACKER_SCRIPT.includes('$minW = 400'), 'width floor missing');
  assert.ok(TRACKER_SCRIPT.includes('$minH = 300'), 'height floor missing');
  assert.ok(TRACKER_SCRIPT.includes('EnumWindows'), 'window enumeration missing');
  assert.ok(TRACKER_SCRIPT.includes('0x80'), 'WS_EX_TOOLWINDOW filter missing');
  assert.ok(!TRACKER_SCRIPT.includes('MainWindowHandle'), 'MainWindowHandle still used — tooltips can win');
});

check('focus script also skips tooltips', () => {
  assert.ok(!FOCUS_SCRIPT.includes('MainWindowHandle'), 'MainWindowHandle still used in focus script');
  assert.ok(FOCUS_SCRIPT.includes('GetClientRect'), 'focus script does not measure candidates');
  assert.ok(FOCUS_SCRIPT.includes('$w -lt 400'), 'focus script lacks the width floor');
});

console.log('robloxWatcher — reconnect (AFK kick → «Перезайти»)');

const JOIN = 'Joining game \'a8f3c1d2-1111-4222-8333-944455556666\' place 920587237';

check('identical room + reconnect line keeps inGame and sets reconnect', () => {
  const previous = {
    inGame: true,
    placeId: '920587237',
    jobId: 'aaaaaaaa-1111-4222-8333-000000000001',
    username: 'Tester',
    userId: '1234',
    source: 'log',
    reconnect: false
  };
  const text = `${JOIN}\nClient: Reconnecting to game server...`;
  const next = watcher.parseLogText(text, previous);
  assert.strictEqual(next.inGame, true);
  assert.strictEqual(next.reconnect, true);
  assert.strictEqual(next.placeId, '920587237');
});

check('new jobId after reconnect replaces the room', () => {
  const previous = { inGame: true, placeId: '920587237', jobId: 'old-job', source: 'log', reconnect: false };
  const text = 'Lost connection to the game server\nReconnecting to game server';
  const next = watcher.parseLogText(`${text}\n${JOIN}`, previous);
  assert.strictEqual(next.jobId, 'a8f3c1d2-1111-4222-8333-944455556666');
  assert.strictEqual(next.inGame, true);
  // The join is the newest event, so the room switch is the signal.
  assert.strictEqual(next.reconnect, false);
});

check('reconnect marker after the last join keeps inGame on', () => {
  const previous = { inGame: true, placeId: '920587237', jobId: 'job-1', source: 'log', reconnect: false };
  const next = watcher.parseLogText(`${JOIN}\nLostConnection: reconnect scheduled`, previous);
  assert.strictEqual(next.inGame, true);
  assert.strictEqual(next.reconnect, true);
});

check('reconnect marker alone never turns the game off', () => {
  const next = watcher.parseLogText('LostConnection: reconnect scheduled', { inGame: false, reconnect: false });
  // No join/leave event in the text: inGame must stay exactly as it was.
  assert.strictEqual(next.inGame, false);
  assert.strictEqual(next.reconnect, true);
});

check('real leave after the reconnect still hides the overlay', () => {
  const text = 'Reconnecting to game server\nClient:Disconnect';
  // The leave is newer than the reconnect marker.
  assert.strictEqual(watcher.isReconnectEvent(text), false);
  const next = watcher.parseLogText(text, { inGame: true, reconnect: false });
  assert.strictEqual(next.inGame, false);
  assert.strictEqual(next.reconnect, false);
});

check('plain menu navigation is not a reconnect', () => {
  assert.strictEqual(watcher.isReconnectEvent('navigation/home'), false);
  assert.strictEqual(watcher.isReconnectEvent(''), false);
});

check('isReconnectEvent tolerates stray whitespace and case', () => {
  assert.strictEqual(watcher.isReconnectEvent('  RECONNECTING TO GAME SERVER  '), true);
});

check('applyReconnect only marks reconnect states', () => {
  const state = { inGame: true, reconnect: false };
  assert.strictEqual(watcher.applyReconnect(state, 'nothing here').reconnect, false);
  assert.strictEqual(watcher.applyReconnect(state, 'Rejoined game').reconnect, true);
});

console.log('robloxWatcher — «Reconnect» after Disconnected — Error Code: 278 (0.8.8)');

const ERR278 = 'Disconnected from the game server: Error Code: 278';

check('rejoin mark after a leave puts the player back in game', () => {
  const previous = { inGame: true, placeId: '920587237', jobId: 'job-aaa', source: 'log', reconnect: false };
  const text = `${JOIN}\n${ERR278}\nClient:Disconnect\nLOG: rbxlx_signal_reconnect`;
  const next = watcher.parseLogText(text, previous);
  // The leave used to win over everything -> inGame=false -> overlay stayed hidden.
  assert.strictEqual(next.inGame, true);
  assert.strictEqual(next.reconnect, true);
  assert.strictEqual(next.jobId, 'a8f3c1d2-1111-4222-8333-944455556666');
});

check('the rejoin mark is recognised as a reconnect event', () => {
  assert.strictEqual(watcher.isReconnectEvent(`${ERR278}\nClient:Disconnect\nrbxlx_signal_reconnect`), true);
  assert.strictEqual(watcher.isReconnectEvent('Client:Disconnect'), false);
});

check('a leave AFTER the rejoin mark still hides the overlay', () => {
  const text = `rbxlx_signal_reconnect\n${ERR278}\nClient:Disconnect`;
  const next = watcher.parseLogText(text, { inGame: true, reconnect: false });
  assert.strictEqual(next.inGame, false);
  assert.strictEqual(next.reconnect, false);
});

check('shouldRestoreOverlay fires on a new session, not on idle polls', () => {
  const first = { inGame: true, jobId: 'job-1', logFile: 'a.log', sessionMark: 'a.log|100|1' };
  const idle = { inGame: true, jobId: 'job-1', logFile: 'a.log', sessionMark: 'a.log|100|1' };
  const rejoined = { inGame: true, jobId: 'job-1', logFile: 'a.log', sessionMark: 'a.log|900|1|1' };
  const newRoom = { inGame: true, jobId: 'job-2', logFile: 'a.log', sessionMark: 'a.log|900|2|0' };
  assert.strictEqual(watcher.shouldRestoreOverlay(first, idle), false);
  assert.strictEqual(watcher.shouldRestoreOverlay(first, rejoined), true);
  assert.strictEqual(watcher.shouldRestoreOverlay(first, newRoom), true);
  assert.strictEqual(watcher.shouldRestoreOverlay({ inGame: false }, first), true);
  assert.strictEqual(watcher.shouldRestoreOverlay(first, { inGame: false }), false);
});

// End-to-end: same PID, the session log is REWRITTEN in place (same path,
// smaller size) — the exact shape of a reconnect — and the watcher must expose
// the new jobId and a changed sessionMark so main.js force-shows the overlay.
check('log rewritten in place (same path) is treated as a fresh session', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-reconnect-'));
  const logPath = path.join(dir, '0.606.0_20261201T120000Z_Player_aaa_last.log');
  const oldText = `${JOIN}\n${ERR278}\nClient:Disconnect\n`.padEnd(4096, '.');
  const newText = `LOG: rbxlx_signal_reconnect\nJoining game 'a8f3c1d2-1111-4222-8333-944455556666' place 920587237\n`;

  const prevDir = process.env.ROBLOX_CHAT_LOG_DIR;
  process.env.ROBLOX_CHAT_LOG_DIR = dir;
  try {
    fs.writeFileSync(logPath, oldText);
    const lw = require('./logWatcher');
    const watcherHandle = lw.startLogWatcher({ intervalMs: 60000, onUpdate: () => {} });
    const before = watcherHandle.getState();
    assert.strictEqual(before.inGame, false, 'old log must start disconnected');

    // Roblox truncates and rewrites the same _last.log on reconnect.
    fs.writeFileSync(logPath, newText);
    const after = watcherHandle.pollNow();
    watcherHandle.stop();

    assert.strictEqual(after.inGame, true, 'overlay must be allowed back in game');
    assert.strictEqual(after.jobId, 'a8f3c1d2-1111-4222-8333-944455556666');
    assert.notStrictEqual(after.sessionMark, before.sessionMark);
    assert.strictEqual(lw.shouldRestoreOverlay(before, after), true);
  } finally {
    if (prevDir === undefined) delete process.env.ROBLOX_CHAT_LOG_DIR;
    else process.env.ROBLOX_CHAT_LOG_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} checks passed`);
if (process.exitCode) {
  console.error('FAILED');
  process.exit(1);
}
