'use strict';
// 0.9.42: canSelfInstall() regression. Обновление до 0.9.41 не применялось:
// процесс жил из распакованного `Temp\<rand>\...`, `PORTABLE_EXECUTABLE_FILE`
// не был задан, `canSelfInstall()` возвращал false, а installUpdate() уходил
// в тихий `fallback` — файл скачивался, папка открывалась, версия оставалась
// старой. Эти проверки фиксируют три исхода resolveInstallTarget().
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const updater = require(path.join(__dirname, 'updater'));

// Тестовые пути держим вне настоящего Temp: resolveInstallTarget()/isTransientInstallDir()
// всегда добавляют os.tmpdir() в список «временных» каталогов, и папка внутри
// Temp сделала бы ветки неразличимыми. root имитирует профиль пользователя.
const root = fs.mkdtempSync(path.join(os.homedir(), 'voxly-install-target-'));
const portableDir = path.join(root, 'Desktop', 'Voxly');
const tempDir = path.join(root, 'AppData', 'Local', 'Temp', '3N1DjoPrBTMS8');
fs.mkdirSync(portableDir, { recursive: true });
fs.mkdirSync(tempDir, { recursive: true });
const portableExe = path.join(portableDir, 'Voxly-Overlay.exe');
const tempExe = path.join(tempDir, 'Roblox RU Chat Overlay.exe');
fs.writeFileSync(portableExe, 'MZ-portable');
fs.writeFileSync(tempExe, 'MZ-temp');
// Обычный путь запуска: .exe, который надо подменить копией из релиза.
const execExe = path.join(portableDir, 'Voxly-Overlay.exe');

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('[install-target]', name, 'OK');
  else { failures++; console.log('[install-target]', name, 'FAIL', extra || ''); }
}

// --- 1. PORTABLE_EXECUTABLE_FILE задан -> путь лаунчера, режим portable ---
const portable = updater.resolveInstallTarget({
  env: { PORTABLE_EXECUTABLE_FILE: portableExe, TEMP: path.join(root, 'AppData', 'Local', 'Temp') },
  execPath: tempExe
});
check('portable: ok', portable.ok === true, JSON.stringify(portable));
check('portable: mode', portable.mode === 'portable', portable.mode);
check('portable: target is launcher path', portable.targetPath === portableExe, portable.targetPath);

// --- 1b. PORTABLE_EXECUTABLE_FILE задан, но файла нет -> явная ошибка ---
const missing = updater.resolveInstallTarget({
  env: { PORTABLE_EXECUTABLE_FILE: path.join(portableDir, 'gone.exe'), TEMP: path.join(root, 'AppData', 'Local', 'Temp') },
  execPath: tempExe
});
check('portable missing: not ok', missing.ok === false, JSON.stringify(missing));
check('portable missing: code', missing.code === 'PORTABLE_FILE_MISSING', missing.code);
check('portable missing: has reason', typeof missing.reason === 'string' && missing.reason.length > 10);

// --- 2. Нет portable-переменной, execPath вне Temp -> сам .exe ---
const ordinary = updater.resolveInstallTarget({
  env: { TEMP: path.join(root, 'AppData', 'Local', 'Temp'), TMP: path.join(root, 'AppData', 'Local', 'Temp'), LOCALAPPDATA: path.join(root, 'AppData', 'Local') },
  execPath: execExe
});
check('exec: ok', ordinary.ok === true, JSON.stringify(ordinary));
check('exec: mode', ordinary.mode === 'exec', ordinary.mode);
check('exec: target is execPath', ordinary.targetPath === execExe, ordinary.targetPath);

// --- 3. Нет portable-переменной, execPath внутри Temp -> явная ошибка ---
const transient = updater.resolveInstallTarget({
  env: { TEMP: path.join(root, 'AppData', 'Local', 'Temp'), TMP: path.join(root, 'AppData', 'Local', 'Temp'), LOCALAPPDATA: path.join(root, 'AppData', 'Local') },
  execPath: tempExe
});
check('temp: not ok (no silent fallback)', transient.ok === false, JSON.stringify(transient));
check('temp: code', transient.code === 'TRANSIENT_INSTALL_DIR', transient.code);
check('temp: target null', transient.targetPath === null);
check('temp: reason mentions Temp/portable', /врем|portable|распак/i.test(transient.reason), transient.reason);

// --- 4. isTransientInstallDir: границы каталогов не должны «съедать» чужой путь ---
const tTemp = path.join(root, 'AppData', 'Local', 'Temp');
check('isTransient: Temp root', updater.isTransientInstallDir(tTemp, { TEMP: tTemp }) === true);
check('isTransient: nested', updater.isTransientInstallDir(path.join(tTemp, 'a', 'b'), { TEMP: tTemp }) === true);
check('isTransient: sibling prefix is not Temp',
  updater.isTransientInstallDir(tTemp + 'Extra', { TEMP: tTemp }) === false);
check('isTransient: desktop is not Temp', updater.isTransientInstallDir(portableDir, { TEMP: tTemp }) === false);
check('isTransient: update workdir', updater.isTransientInstallDir(path.join(root, 'voxly-update-AbC123'), {}) === true);

// --- 5. .bat: /T в force_kill и защищённый добивающий kill по имени ---
const bat = updater.buildUpdateScript({
  downloadedPath: 'C:\\Temp\\new\\Voxly-Overlay.exe',
  targetPath: portableExe,
  pid: 4242,
  imageKill: true
});
check('bat: force_kill kills the tree', /taskkill\.exe" \/T \/F \/PID %PID%/.test(bat), 'no /T');
check('bat: KILL_IMAGE=1 when imageKill', /set "KILL_IMAGE=1"/.test(bat));
check('bat: image kill guarded by KILL_IMAGE', /if "%KILL_IMAGE%"=="1"[^\r\n]*\/IM "%TARGET_EXE%"/.test(bat));
const batPortable = updater.buildUpdateScript({
  downloadedPath: 'C:\\Temp\\new\\Voxly-Overlay.exe',
  targetPath: portableExe,
  pid: 4242
});
check('bat: KILL_IMAGE=0 by default (no image kill)', /set "KILL_IMAGE=0"/.test(batPortable));
check('bat: CRLF line endings', batPortable.includes('\r\n'));

for (const f of [portableExe, tempExe]) fs.rmSync(f, { force: true });
fs.rmSync(root, { recursive: true, force: true });

if (failures > 0) {
  console.error(`[install-target] ${failures} проверок провалено`);
  process.exit(1);
}
console.log('[install-target] все проверки пройдены');
