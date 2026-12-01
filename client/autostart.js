'use strict';

/**
 * Voxly autostart with Windows (Portable .exe).
 *
 * Portable builds must not use app.setLoginItemSettings(): the launcher
 * wrapper extracts the app into a temp folder, so a Run-key entry would point
 * at a path that disappears when the wrapper exits. Instead a real .lnk is
 * created by PowerShell WScript.Shell inside <startupDir> and a symlink to it
 * is stored in <userData>/autostart, so a Portable exe the user moved is
 * detected: readlink() no longer matches, the tray item unchecks itself and
 * the next "on" click rewrites the shortcut.
 *
 * The module stays Electron-free and receives paths from main.js, so it is
 * unit-testable against a temp directory.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SHORTCUT_NAME = 'Voxly.lnk';
const LINK_NAME = 'startup-link.json';
const FLAG_NAME = 'autostart.json';
const DESC = 'Voxly - Roblox RU Chat Overlay';

/**
 * Path of the executable that should start with Windows.
 * PORTABLE_EXECUTABLE_FILE wins over process.execPath: inside the Portable
 * wrapper process.execPath points into the temp extraction dir.
 */
function resolveTargetExecutable(env, execPath) {
  const envValue = env && typeof env.PORTABLE_EXECUTABLE_FILE === 'string'
    ? env.PORTABLE_EXECUTABLE_FILE.trim()
    : '';
  if (envValue) return envValue;
  return typeof execPath === 'string' && execPath ? execPath : null;
}

function shortcutsDir(userDataDir) {
  return path.join(userDataDir, 'autostart');
}

function shortcutPath(startupDir) {
  return path.join(startupDir, SHORTCUT_NAME);
}

function linkRecordPath(userDataDir) {
  return path.join(shortcutsDir(userDataDir), LINK_NAME);
}

function flagPath(userDataDir) {
  return path.join(userDataDir, FLAG_NAME);
}

function samePath(a, b) {
  try {
    return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
  } catch (_) {
    return String(a).toLowerCase() === String(b).toLowerCase();
  }
}

/**
 * True when the Startup shortcut exists and points at `targetPath`.
 * A stale shortcut (the user moved the Portable folder) reports false, the
 * tray menu item unchecks itself, and the next "on" click rewrites it.
 */
function isEnabled(startupDir, targetPath) {
  if (!targetPath) return false;
  const link = shortcutPath(startupDir);
  if (!fs.existsSync(link)) return false;
  const recorded = readShortcutTarget(link);
  if (!recorded) return false;
  return samePath(recorded, targetPath);
}

/**
 * Reads TargetPath of a .lnk through WScript.Shell.
 * Returns '' when the file is missing or cannot be parsed.
 */
function readShortcutTarget(lnkPath, powershellPath) {
  const escaped = String(lnkPath).replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$shell = New-Object -ComObject WScript.Shell',
    `$link = $shell.CreateShortcut('${escaped}')`,
    '$link.TargetPath'
  ].join('; ');
  const result = runPowerShell(script, powershellPath);
  if (!result.ok) return '';
  return String(result.stdout || '').trim();
}

function runPowerShell(script, powershellPath) {
  try {
    const result = spawnSync(
      powershellPath || 'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, encoding: 'utf8', timeout: 20000 }
    );
    if (result.error) return { ok: false, error: result.error.message };
    if (result.status !== 0) {
      const details = (result.stderr || result.stdout || '').trim().slice(0, 300);
      return { ok: false, error: details || 'PowerShell exit code ' + result.status };
    }
    return { ok: true, stdout: result.stdout || '' };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}

function removeFile(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Creates (or rewrites) Voxly.lnk in the Startup folder.
 * @returns {{ ok: boolean, error?: string }}
 */
function enable(userDataDir, startupDir, targetPath, powershellPath) {
  if (!targetPath) return { ok: false, error: 'Не найден путь к Voxly.exe' };

  const link = shortcutPath(startupDir);
  const escapedLink = String(link).replace(/'/g, "''");
  const escapedTarget = String(targetPath).replace(/'/g, "''");

  try {
    fs.mkdirSync(startupDir, { recursive: true });
    fs.mkdirSync(shortcutsDir(userDataDir), { recursive: true });
    removeFile(link);
  } catch (error) {
    return { ok: false, error: error.message };
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$shell = New-Object -ComObject WScript.Shell',
    `$link = $shell.CreateShortcut('${escapedLink}')`,
    `$link.TargetPath = '${escapedTarget}'`,
    `$link.WorkingDirectory = Split-Path -Parent '${escapedTarget}'`,
    '$link.WindowStyle = 7',
    `$link.Description = '${DESC}'`,
    '$link.Save()'
  ].join('; ');

  const result = runPowerShell(script, powershellPath);
  if (!result.ok) return { ok: false, error: result.error };

  if (!fs.existsSync(link)) return { ok: false, error: 'Ярлык не создан' };
  if (!isEnabled(startupDir, targetPath)) {
    return { ok: false, error: 'Проверка ярлыка в автозагрузке не прошла' };
  }

  try {
    fs.writeFileSync(linkRecordPath(userDataDir), JSON.stringify({ link, target: targetPath }, null, 2), 'utf8');
  } catch (_) {
    // The record is diagnostic only; a failure here must not report an error.
  }

  writeFlag(userDataDir, true);
  return { ok: true };
}

function writeFlag(userDataDir, finalValue) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(flagPath(userDataDir), JSON.stringify({ value: Boolean(finalValue) }, null, 2), 'utf8');
  } catch (error) {
    console.error('[autostart] не удалось сохранить флаг:', error.message);
  }
}

/**
 * The flag records what the user last chose. `null` means "never asked".
 */
function readFlag(userDataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(flagPath(userDataDir), 'utf8'));
    if (typeof parsed.value === 'boolean') return parsed.value;
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * @returns {{ ok: boolean, error?: string }}
 */
function disable(userDataDir, startupDir) {
  try {
    removeFile(shortcutPath(startupDir));
    removeFile(linkRecordPath(userDataDir));
  } catch (error) {
    return { ok: false, error: error.message };
  }
  writeFlag(userDataDir, false);
  return { ok: true };
}

function setEnabled(userDataDir, startupDir, value, targetPath, powershellPath) {
  if (value) return enable(userDataDir, startupDir, targetPath, powershellPath);
  return disable(userDataDir, startupDir);
}

/**
 * Rewrites the Startup shortcut when it exists but points at another file.
 * Versioned Portable builds left Voxly.lnk pointing at a deleted
 * `...-0.7.4-x64.exe` after an update, and Windows showed a startup error on
 * every boot. Called on each packaged start, so a stale shortcut heals itself.
 *
 * Only touches the shortcut while autostart is on (flag !== false) and only
 * when the current target actually exists — never points Windows at a ghost.
 *
 * @returns {{ ok: boolean, changed: boolean, error?: string }}
 */
function ensureShortcut(userDataDir, startupDir, targetPath, powershellPath) {
  if (!targetPath) return { ok: false, changed: false, error: 'Не найден путь к Voxly.exe' };
  const flag = readFlag(userDataDir);
  if (flag !== true) return { ok: true, changed: false };
  if (!fs.existsSync(shortcutPath(startupDir))) return { ok: true, changed: false };
  try {
    if (!fs.existsSync(targetPath)) return { ok: true, changed: false };
  } catch (_) {
    return { ok: true, changed: false };
  }

  const current = readShortcutTarget(shortcutPath(startupDir), powershellPath);
  if (current && samePath(current, targetPath) && fs.existsSync(current)) {
    return { ok: true, changed: false };
  }

  const result = enable(userDataDir, startupDir, targetPath, powershellPath);
  if (!result.ok) return { ok: false, changed: false, error: result.error };
  return { ok: true, changed: true };
}

/**
 * First launch of a packaged build: switch autostart on unless the user already
 * chose. Otherwise keep the saved choice and repair a stale shortcut.
 * @returns {{ ok: boolean, enabled: boolean, changed: boolean, error?: string }}
 */
function applyFirstRunDefault(userDataDir, startupDir, targetPath, powershellPath) {
  if (!targetPath) return { ok: false, enabled: false, changed: false };
  if (readFlag(userDataDir) === null) {
    const result = enable(userDataDir, startupDir, targetPath, powershellPath);
    if (!result.ok) {
      console.error('[autostart] автозапуск не включён:', result.error);
      return { ok: false, enabled: false, changed: false, error: result.error };
    }
    return { ok: true, enabled: true, changed: true };
  }
  const sync = ensureShortcut(userDataDir, startupDir, targetPath, powershellPath);
  return { ok: sync.ok, enabled: readFlag(userDataDir) === true, changed: sync.changed, error: sync.error };
}

module.exports = {
  SHORTCUT_NAME,
  resolveTargetExecutable,
  shortcutsDir,
  shortcutPath,
  flagPath,
  isEnabled,
  readShortcutTarget,
  enable,
  disable,
  readFlag,
  writeFlag,
  setEnabled,
  ensureShortcut,
  applyFirstRunDefault
};
