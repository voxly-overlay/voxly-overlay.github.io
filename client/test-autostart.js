'use strict';
// Real end-to-end autostart check: PowerShell .lnk + isEnabled + disable,
// against a temp Startup dir. Never touches the live %APPDATA% Startup.
const fs = require('fs');
const os = require('os');
const path = require('path');
const autostart = require(path.join(__dirname, 'autostart'));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-autostart-'));
const userData = path.join(root, 'userData');
const startup = path.join(root, 'Startup');
const target = 'C:\\Users\\Admin\\Desktop\\RobloxChat\\client\\dist\\Voxly-Portable-0.7.6-x64.exe';

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('[autostart]', name, 'OK'); } else { failures++; console.log('[autostart]', name, 'FAIL', extra || ''); }
}

// A real existing .exe keeps WScript.Shell honest about the target path.
const realTarget = process.execPath;
check('resolve: PORTABLE_EXECUTABLE_FILE wins',
  autostart.resolveTargetExecutable({ PORTABLE_EXECUTABLE_FILE: target }, 'C:\\temp\\app.exe') === target);
check('resolve: execPath fallback',
  autostart.resolveTargetExecutable({}, 'C:\\temp\\app.exe') === 'C:\\temp\\app.exe');

check('isEnabled: no shortcut -> false', autostart.isEnabled(startup, realTarget) === false);

const on = autostart.enable(userData, startup, realTarget);
check('enable ok', on.ok === true, on.error);
check('shortcut file exists', fs.existsSync(autostart.shortcutPath(startup)));
check('isEnabled true after enable', autostart.isEnabled(startup, realTarget) === true);
check('flag true after enable', autostart.readFlag(userData) === true);

const recorded = autostart.readShortcutTarget(autostart.shortcutPath(startup));
check('lnk TargetPath = exe', path.resolve(recorded).toLowerCase() === path.resolve(realTarget).toLowerCase(), recorded);

check('isEnabled false for moved exe', autostart.isEnabled(startup, 'C:\\moved\\app.exe') === false);

const off = autostart.disable(userData, startup);
check('disable ok', off.ok === true, off.error);
check('shortcut removed', !fs.existsSync(autostart.shortcutPath(startup)));
check('flag false after disable', autostart.readFlag(userData) === false);

check('applyFirstRunDefault respects explicit off',
  autostart.applyFirstRunDefault(userData, startup, realTarget).enabled === false);

const userData2 = path.join(root, 'userData2');
const startup2 = path.join(root, 'Startup2');
check('applyFirstRunDefault enables on first run',
  autostart.applyFirstRunDefault(userData2, startup2, realTarget).enabled === true);
check('first run shortcut exists', fs.existsSync(autostart.shortcutPath(startup2)));
check('first run does not repeat',
  autostart.applyFirstRunDefault(userData2, startup2, realTarget).changed === false);

// Stale shortcut: autostart on, Voxly.lnk points at a deleted old version.
const staleRoot = path.join(root, 'stale');
const staleUserData = path.join(staleRoot, 'userData');
const staleStartup = path.join(staleRoot, 'Startup');
fs.mkdirSync(staleRoot, { recursive: true });
autostart.enable(staleUserData, staleStartup, realTarget);
const staleLink = autostart.shortcutPath(staleStartup);
fs.unlinkSync(staleLink);
const staleTarget = path.join(staleRoot, 'Voxly-Portable-0.7.4-x64.exe');
fs.copyFileSync(process.execPath, staleTarget);
autostart.enable(staleUserData, staleStartup, staleTarget);
fs.unlinkSync(staleTarget);
check('stale shortcut present', fs.existsSync(staleLink));
check('isEnabled false for deleted target', autostart.isEnabled(staleStartup, realTarget) === false);
const healed = autostart.ensureShortcut(staleUserData, staleStartup, realTarget);
check('ensureShortcut rewrites stale link', healed.ok === true && healed.changed === true, healed.error);
check('healed link isEnabled', autostart.isEnabled(staleStartup, realTarget) === true);
const healedTarget = autostart.readShortcutTarget(staleLink);
check('healed TargetPath = current exe',
  path.resolve(healedTarget).toLowerCase() === path.resolve(realTarget).toLowerCase(), healedTarget);
check('ensureShortcut idempotent',
  autostart.ensureShortcut(staleUserData, staleStartup, realTarget).changed === false);

// Autostart explicitly off: a stale shortcut must not be resurrected.
autostart.writeFlag(staleUserData, false);
fs.unlinkSync(staleLink);
fs.copyFileSync(process.execPath, staleTarget);
autostart.enable(staleUserData, staleStartup, staleTarget);
autostart.writeFlag(staleUserData, false);
fs.unlinkSync(staleTarget);
check('ensureShortcut ignores disabled autostart',
  autostart.ensureShortcut(staleUserData, staleStartup, realTarget).changed === false);

autostart.disable(userData2, startup2);
fs.rmSync(root, { recursive: true, force: true });

if (failures) { console.error('[autostart] FAILURES:', failures); process.exit(1); }
console.log('[autostart] ALL TESTS PASSED');
