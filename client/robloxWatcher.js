'use strict';

/**
 * Roblox session watcher helpers.
 *
 * Doc-name rebase: the release notes and `client/package.json` refer to this
 * module as `client/robloxWatcher.js`. It is the log/identity layer that
 * `logWatcher.js` re-exports, so both import paths resolve to the same code and
 * the reconnect rules can be unit-tested without a Roblox install.
 *
 * Reconnect case (0.7.9): after the 20-minute AFK kick the player presses the
 * in-game «Перезайти» (Reconnect) button. RobloxPlayerBeta.exe keeps running —
 * no new process, often the same log file — and the client silently joins a
 * fresh jobId. The watcher therefore:
 *   1. treats the new join line as a room change (renderer re-joins the room);
 *   2. exposes `reconnect: true` for the poll in which the reconnect marker is
 *      the newest event, so the overlay comes straight back instead of waiting
 *      for the process restart that will never happen;
 *   3. never lets the reconnect marker itself count as a leave.
 */

const { parseLogText, startLogWatcher, shouldRestoreOverlay } = require('./logWatcher');

// 0.8.8: `rbxlx_signal_reconnect` is what the in-game «Reconnect» button writes
// after `Disconnected — Error Code: 278`; it outranks the older LostConnection
// wording because it is an explicit player action, not a network hint.
const RECONNECT_RE = /(?:rbxlx_signal_reconnect|reconnect|rejoin|Reconnected to|connection to the game server was lost|LostConnection)/i;

/**
 * True when the reconnect marker is the newest join/leave-class event in the
 * log text. A later leave (back to the Roblox menu) wins over the reconnect.
 */
function isReconnectEvent(text) {
  if (!text) return false;
  const source = String(text);
  const reconnect = lastIndex(source, new RegExp(RECONNECT_RE.source, 'gi'));
  if (reconnect < 0) return false;

  const leaveRe = /(?:leaveUGCGameInternal|leaveUGCGame:|navigation\/home|Client:Disconnect)/gi;
  const joinRe = /Joining game ['"]([^'"]+)['"]\s+place\s+(\d+)/gi;
  const leave = lastIndex(source, leaveRe);
  const join = lastIndex(source, joinRe);
  return reconnect > leave && reconnect > join;
}

function lastIndex(text, regex) {
  const re = new RegExp(regex.source, 'gi');
  let index = -1;
  let match;
  while ((match = re.exec(text)) !== null) {
    index = match.index;
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  return index;
}

/**
 * A reconnect means the same player, same place, new/refreshed server. The
 * renderer uses this to reconnect the socket and switch room instead of
 * waiting for a process restart.
 */
function applyReconnect(state, text) {
  if (!isReconnectEvent(text)) return state;
  return { ...state, reconnect: true };
}

module.exports = {
  RECONNECT_RE,
  isReconnectEvent,
  applyReconnect,
  parseLogText,
  shouldRestoreOverlay,
  startLogWatcher
};
