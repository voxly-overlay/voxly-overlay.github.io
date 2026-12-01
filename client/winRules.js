'use strict';

/**
 * Window classification helpers shared by the PowerShell tracker script and the
 * Node-side safety net in windowTracker.js.
 *
 * Why this exists: RobloxPlayerBeta.exe owns not only the game window but also
 * helper windows — Win32 tooltips (`tooltips_class32`, e.g. "Свернуть в окно"
 * when the cursor hovers the — □ × buttons) and short-lived splash/loading
 * windows. The tracker used to trust `Get-Process.MainWindowHandle` plus any
 * window of the same PID, so a 200×30 tooltip became "the Roblox window" and
 * dragged the overlay with it. Only windows of at least MIN_WIDTH×MIN_HEIGHT
 * that are not tooltips are treated as the game client.
 */

const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;
const TOOLTIP_CLASS = 'tooltips_class32';
const ROBLOX_PROCESS = 'RobloxPlayerBeta';
const EMPTY_CLASS_NAMES = Object.freeze(new Set(['', '#32769', '#32770']));

function isTooltipClass(className) {
  return String(className || '').trim().toLowerCase() === TOOLTIP_CLASS;
}

/**
 * True when a candidate window is big enough to be the Roblox game client.
 * Dimensions are optional: an `unknown` window (dimensions not readable yet)
 * is accepted so the tracker keeps reporting the window it is bound to — the
 * size filter is applied again as soon as real dimensions arrive.
 */
function isGameWindow({ width, height, className } = {}) {
  if (isTooltipClass(className)) return false;
  const hasWidth = Number.isFinite(Number(width)) && Number(width) > 0;
  const hasHeight = Number.isFinite(Number(height)) && Number(height) > 0;
  if (!hasWidth && !hasHeight) return true;
  if (hasWidth && Number(width) < MIN_WIDTH) return false;
  if (hasHeight && Number(height) < MIN_HEIGHT) return false;
  return true;
}

/**
 * Electron reports a window class for every window it can see
 * (`BrowserWindow` → "Chrome_WidgetWin_1"), not the registered Win32 class name
 * used by PowerShell (`tooltips_class32`, `Intermediate D3D Window`).
 * Only trust Electron's class when it explicitly says "tooltip".
 */
function isElectronTooltip(name) {
  return /tooltips?_class/i.test(String(name || ''));
}

module.exports = {
  MIN_WIDTH,
  MIN_HEIGHT,
  TOOLTIP_CLASS,
  ROBLOX_PROCESS,
  EMPTY_CLASS_NAMES,
  isTooltipClass,
  isGameWindow,
  isElectronTooltip
};
