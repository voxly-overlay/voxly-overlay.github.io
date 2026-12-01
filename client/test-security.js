'use strict';

// 0.8.7 — проверки продакшен-защиты. Electron не запускается: main.js
// экспортирует чистые функции, а защита окна проверяется на фейковом
// BrowserWindow с эмуляцией WebContents.
//
//   node test-security.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// main.js требует electron — подменяем его минимальным стабом.
const Module = require('module');
const originalLoad = Module._load;
const fakeElectron = {
  app: {
    isPackaged: false,
    getVersion: () => '0.0.0',
    requestSingleInstanceLock: () => false,
    whenReady: () => Promise.resolve(),
    on: () => {},
    quit: () => {},
    getPath: () => os.tmpdir()
  },
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} },
  Menu: { setApplicationMenu: () => {} },
  Tray: class {},
  nativeImage: { createFromPath: () => null, createFromDataURL: () => null },
  screen: { getDisplayNearestPoint: () => ({ bounds: {}, scaleFactor: 1 }) },
  desktopCapturer: { getSources: async () => [] },
  shell: { openExternal: async () => {} }
};
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};

const main = require('./main');
const updater = require('./updater');

const results = [];
function ok(name, condition, detail) {
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
  results.push(name);
}

function input(overrides) {
  return { key: '', code: '', control: false, meta: false, shift: false, alt: false, ...overrides };
}

/* ===== 1. DevTools lock gate ============================================= */

ok('packaged без флага → DevTools заблокированы', main.isDevToolsLocked(true, false) === true);
ok('packaged с ROBLOX_CHAT_DEVTOOLS=1 → разрешены', main.isDevToolsLocked(true, true) === false);
ok('dev-режим (isPackaged=false) → инструменты доступны', main.isDevToolsLocked(false, false) === false);

/* ===== 2. Горячие клавиши ================================================ */

const blocked = [
  input({ key: 'F12', code: 'F12' }),
  input({ key: 'I', code: 'KeyI', control: true, shift: true }),
  input({ key: 'J', code: 'KeyJ', control: true, shift: true }),
  input({ key: 'C', code: 'KeyC', control: true, shift: true }),
  input({ key: 'U', code: 'KeyU', control: true }),
  // Русская раскладка: физическая клавиша та же, символ другой.
  input({ key: 'ш', code: 'KeyI', control: true, shift: true }),
  input({ key: 'г', code: 'KeyU', control: true }),
  // macOS-стиль (Cmd вместо Ctrl).
  input({ key: 'i', code: 'KeyI', meta: true, shift: true })
];
blocked.forEach((value, index) => {
  ok(`блокируется сочетание #${index + 1} (${value.key || value.code})`, main.isBlockedDevtoolsShortcut(value) === true);
});

const allowed = [
  input({ key: 'u', code: 'KeyU' }),
  input({ key: 'i', code: 'KeyI', control: true }),
  input({ key: 'Tab', code: 'Tab', control: true }),
  input({ key: 'u', code: 'KeyU', control: true, alt: true }),
  input({ key: 'F5', code: 'F5' })
];
allowed.forEach((value, index) => {
  ok(`не блокируется обычное сочетание #${index + 1}`, main.isBlockedDevtoolsShortcut(value) === false);
});

ok('мусорный input не бросает', main.isBlockedDevtoolsShortcut(null) === false);

/* ===== 3. Установка защиты на окно (фейковый WebContents) ================ */

function fakeWindow() {
  const handlers = new Map();
  const calls = { closeDevTools: 0, preventDefault: 0 };
  const contents = {
    getURL: () => 'file:///renderer/index.html',
    on(event, handler) {
      handlers.set(event, handler);
    },
    setWindowOpenHandler(handler) {
      calls.windowOpenHandler = handler;
    },
    closeDevTools() {
      calls.closeDevTools += 1;
    }
  };
  return { win: { webContents: contents, isDestroyed: () => false }, handlers, calls };
}

const testWindow = fakeWindow();
const installed = main.applyBrowserHardening(testWindow.win, { enabled: true });
ok('защита возвращает набор активных блокировок', installed && installed.enabled === true);
ok('набор клавиш не пуст', Array.isArray(installed.blockedKeys) && installed.blockedKeys.length >= 5);
ok('подписка на before-input-event', testWindow.handlers.has('before-input-event'));
ok('подписка на devtools-opened', testWindow.handlers.has('devtools-opened'));
ok('подписка на context-menu', testWindow.handlers.has('context-menu'));
ok('setWindowOpenHandler запрещает окна', testWindow.calls.windowOpenHandler().action === 'deny');

// before-input-event: заблокированная клавиша → preventDefault, обычная → нет.
let preventDefaultCalls = 0;
testWindow.handlers.get('before-input-event')(
  { preventDefault: () => { preventDefaultCalls += 1; } },
  input({ key: 'F12', code: 'F12' })
);
ok('F12 гасится preventDefault', preventDefaultCalls === 1);
testWindow.handlers.get('before-input-event')(
  { preventDefault: () => { preventDefaultCalls += 1; } },
  input({ key: 'a', code: 'KeyA' })
);
ok('обычная клавиша проходит', preventDefaultCalls === 1);

// devtools-opened → мгновенное закрытие.
testWindow.handlers.get('devtools-opened')();
ok('devtools-opened закрывает инспектор', testWindow.calls.closeDevTools === 1);

// context-menu → preventDefault.
let menuPrevented = 0;
testWindow.handlers.get('context-menu')({ preventDefault: () => { menuPrevented += 1; } });
ok('контекстное меню браузера отключено', menuPrevented === 1);

// will-navigate → внешние адреса блокируются.
let navPrevented = 0;
testWindow.handlers.get('will-navigate')(
  { preventDefault: () => { navPrevented += 1; } },
  'https://example.com'
);
ok('переход на внешний сайт заблокирован', navPrevented === 1);

// В dev-режиме защита не ставится.
const devWindow = fakeWindow();
ok('dev-режим: защита не ставится', main.applyBrowserHardening(devWindow.win, { enabled: false }) === null);
ok('dev-режим: подписок нет', devWindow.handlers.size === 0);

/* ===== 4. webPreferences ================================================ */

const prefs = { nodeIntegration: false, contextIsolation: true };
ok('packaged: devTools=false в webPreferences', main.hardenWebPreferences(prefs, true).devTools === false);
ok('dev: devTools не трогаем', main.hardenWebPreferences(prefs, false).devTools === undefined);
ok('исходный объект preferences не мутируется', prefs.devTools === undefined);

/* ===== 5. SHA-256 автообновления ========================================= */

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-security-'));

function fakeExe(label) {
  const buffer = Buffer.alloc(4096, 7);
  buffer.write('MZ', 0, 'ascii');
  buffer.write(label, 2, 'ascii');
  return buffer;
}

async function runHashTests() {
  const good = path.join(tmpRoot, 'Voxly-Overlay.exe');
  const payload = fakeExe('good');
  fs.writeFileSync(good, payload);
  const expected = crypto.createHash('sha256').update(payload).digest('hex');

  const streamed = await updater.computeFileSha256(good);
  ok('потоковый SHA-256 совпадает с crypto на буфере', streamed.ok && streamed.sha256 === expected);
  ok('размер посчитан', streamed.size === payload.length);

  const pass = await updater.verifyDownloadedFile(good, expected);
  ok('верный хеш принимается', pass.ok === true && pass.sha256 === expected);

  const upper = await updater.verifyDownloadedFile(good, expected.toUpperCase());
  ok('регистр хеша не важен', upper.ok === true);

  const prefixed = await updater.verifyDownloadedFile(good, `sha256:${expected}`);
  ok('префикс sha256: принимается', prefixed.ok === true);

  const mismatch = await updater.verifyDownloadedFile(good, 'f'.repeat(64));
  ok('неверный хеш отклоняется', mismatch.ok === false && mismatch.code === 'HASH_MISMATCH');

  const skipped = await updater.verifyDownloadedFile(good, null);
  ok('пустой хеш → проверка пропускается (старые серверы)', skipped.ok === true && skipped.skipped === true);

  const badFormat = await updater.verifyDownloadedFile(good, 'not-a-hash');
  ok('мусор вместо хеша не считается проверкой', badFormat.ok === true && badFormat.skipped === true);

  const empty = path.join(tmpRoot, 'empty.exe');
  fs.writeFileSync(empty, '');
  const emptyResult = await updater.verifyDownloadedFile(empty, 'a'.repeat(64));
  ok('пустой файл отклоняется', emptyResult.ok === false && emptyResult.code === 'EMPTY_FILE');

  const missing = await updater.verifyDownloadedFile(path.join(tmpRoot, 'nope.exe'), 'a'.repeat(64));
  ok('отсутствующий файл отклоняется', missing.ok === false && missing.code === 'NO_FILE');

  // removeFileQuietly убирает и файл, и .part-остаток.
  const junk = path.join(tmpRoot, 'junk.exe');
  fs.writeFileSync(junk, 'x');
  fs.writeFileSync(`${junk}.part`, 'y');
  updater.removeFileQuietly(junk);
  ok('битый файл и .part удалены', !fs.existsSync(junk) && !fs.existsSync(`${junk}.part`));

  /* ===== 6. Очистка старых временных файлов обновления ================== */

  const tmpDir = path.join(tmpRoot, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const oldDir = path.join(tmpDir, 'voxly-update-123');
  fs.mkdirSync(oldDir, { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'Voxly-Overlay.exe.tmp'), 'tmp');
  fs.writeFileSync(path.join(oldDir, 'Voxly-Overlay.exe.old'), 'old');
  fs.writeFileSync(path.join(tmpDir, 'voxly-update-1-1.bat'), 'bat');
  fs.writeFileSync(path.join(tmpDir, 'voxly-update-1-1.vbs'), 'vbs');
  fs.writeFileSync(path.join(tmpDir, 'unrelated.txt'), 'keep');

  // Сдвигаем mtime в прошлое: «свежие» файлы очистка не трогает.
  const old = new Date(Date.now() - 60 * 60 * 1000);
  for (const target of [oldDir, path.join(tmpDir, 'voxly-update-1-1.bat'), path.join(tmpDir, 'voxly-update-1-1.vbs')]) {
    fs.utimesSync(target, old, old);
  }
  // Файл без voxly в имени и без старой метки — не трогаем.
  fs.writeFileSync(path.join(tmpDir, 'app.tmp'), 'keep-me');

  const removed = updater.cleanupStaleUpdates(tmpDir, 10 * 60 * 1000);
  ok('очистка удалила старые артефакты (>=3)', removed >= 3, `removed=${removed}`);
  ok('папка прошлого обновления удалена', !fs.existsSync(oldDir));
  ok('старый .bat удалён', !fs.existsSync(path.join(tmpDir, 'voxly-update-1-1.bat')));
  ok('чужой файл не тронут', fs.existsSync(path.join(tmpDir, 'unrelated.txt')));
  ok('свежий .tmp без voxly не тронут', fs.existsSync(path.join(tmpDir, 'app.tmp')));

  // Свежая папка обновления (идёт параллельно) остаётся.
  const freshDir = path.join(tmpDir, 'voxly-update-999');
  fs.mkdirSync(freshDir, { recursive: true });
  updater.cleanupStaleUpdates(tmpDir, 10 * 60 * 1000);
  ok('свежая папка живого обновления не удалена', fs.existsSync(freshDir));

  /* ===== 7. Источник защиты в продакшен-коде =========================== */

  const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  ok('main.js: requestSingleInstanceLock вызывается', /app\.requestSingleInstanceLock\(\)/.test(mainSource));
  ok('main.js: cleanupStaleUpdates вызывается при старте', /cleanupStaleUpdates\(\)/.test(mainSource));
  ok('main.js: expectedSha256 передаётся в downloadUpdate', /expectedSha256:\s*updateInfo\.sha256/.test(mainSource));
  ok('main.js: devTools:false для packaged', /devTools:\s*(false|!1)/.test(mainSource));

  /* ===== 8. asar + минификация (0.8.7) ================================= */

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  ok('package.json: asar включён', pkg.build && pkg.build.asar === true);
  const buildFiles = JSON.stringify(pkg.build.files || []);
  ok('package.json: сборка идёт из build-staging', buildFiles.includes('build-staging'));
  ok('package.json: asarUnpack только для нативных бинарников', Array.isArray(pkg.build.asarUnpack) && pkg.build.asarUnpack.every((g) => /\*\.node|node_modules/.test(g)));
  ok('package.json: build вызывает staging-минификацию', /build-staging\.js &&\s*electron-builder/.test(pkg.scripts.build));
  ok('package.json: esbuild в devDependencies', Boolean(pkg.devDependencies && pkg.devDependencies.esbuild));

  const stagingScript = fs.readFileSync(path.join(__dirname, 'build-staging.js'), 'utf8');
  ok('staging: не трогает node_modules', !/copyDir\([^)]*node_modules/.test(stagingScript));
  ok('staging: пишет только в build-staging', /path\.join\(ROOT, 'build-staging'\)/.test(stagingScript));

  // Реальный прогон staging-шага: минифицированные файлы валидны и меньше исходных.
  const stagingOut = path.join(__dirname, 'build-staging');
  fs.rmSync(stagingOut, { recursive: true, force: true });
  const staged = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'build-staging.js')], {
    cwd: __dirname,
    encoding: 'utf8'
  });
  ok('staging: скрипт выполнился', staged.status === 0, (staged.stderr || '').slice(0, 300));
  for (const file of ['main.js', 'preload.js', 'updater.js', 'renderer/app.js']) {
    const outPath = path.join(stagingOut, file);
    const srcPath = path.join(__dirname, file);
    ok(`staging: ${file} собран`, fs.existsSync(outPath));
    const srcSize = fs.statSync(srcPath).size;
    const outSize = fs.statSync(outPath).size;
    ok(`staging: ${file} минифицирован (${srcSize} → ${outSize} Б)`, outSize < srcSize);
    const check = require('child_process').spawnSync(process.execPath, ['--check', outPath], { encoding: 'utf8' });
    ok(`staging: ${file} синтаксически валиден`, check.status === 0, (check.stderr || '').slice(0, 300));
  }
  const stagedPkg = JSON.parse(fs.readFileSync(path.join(stagingOut, 'package.json'), 'utf8'));
  ok('staging: package.json с main=main.js и версией', stagedPkg.main === 'main.js' && stagedPkg.version === pkg.version);
  // Читаемых исходников внутри staging быть не должно: только минифицированные.
  const stagedMain = fs.readFileSync(path.join(stagingOut, 'main.js'), 'utf8');
  ok('staging: комментарии/форматирование вырезаны', stagedMain.split('\n').length <= 3, `lines=${stagedMain.split('\n').length}`);
}

runHashTests()
  .then(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log(`[test:security] ${results.length} checks OK (SHA-256, DevTools lockdown, temp cleanup)`);
  })
  .catch((err) => {
    console.error('[test:security] FAILED:', err.message);
    process.exit(1);
  });
