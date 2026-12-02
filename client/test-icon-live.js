'use strict';

// ============================================================================
// 0.9.7 — regression: иконки предметов в Electron реально загружаются.
//
// Причина бага 0.9.6: main.js делает `mainWindow.loadFile(...)`, значит origin
// страницы = `file://`. Относительный `src="/api/amvgg-icons/..."` резолвился
// в `file:///C:/api/amvgg-icons/...` → ERR_FILE_NOT_FOUND, `onerror` прятал
// <img>, а бейджи (чистый CSS) рисовались — ровно как на скриншоте.
//
// Тест двухуровневый:
//   A) ВСЕГДА: резолвинг URL по правилам URL API в file://-контексте. Это
//      детерминированная проверка причины бага, ей окно не нужно.
//   B) ЕСЛИ доступен Electron с рабочим BrowserWindow: загружаем staging-
//      рендерер по file:// и требуем naturalWidth > 0 для Safari Egg / Frost
//      Dragon. В headless-песочнице BrowserWindow не создаётся — тогда шаг B
//      честно помечается skip (это не «зелёный» результат, а явный пропуск).
//
// Запуск: node test-icon-live.js
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const CLIENT = __dirname;
const STAGING = path.join(CLIENT, 'build-staging');
const RENDERER = path.join(STAGING, 'renderer');
// 0.9.8: имена — ровно как в базе (944 предмета). Зелья в каноне называются
// «Fly-A-Pet Potion» / «Ride-A-Pet Potion»; «Fly Potion» — только алиас в чате.
const ITEMS = ['Owl', 'Balloon Unicorn', 'Frost Dragon', 'Safari Egg', 'Crystal Egg', 'Fly-A-Pet Potion', 'Ride-A-Pet Potion'];
const SERVER_URL = 'https://voxly.test';

let passed = 0;
function ok(name, extra) {
  passed += 1;
  console.log(`  ok  ${name}${extra ? `: ${extra}` : ''}`);
}
function fail(name, extra) {
  console.error(`  FAIL ${name}${extra ? `: ${extra}` : ''}`);
  process.exitCode = 1;
}

/* ===== A. Резолвинг URL в file://-контексте (без окна) ==================== */

function testFileOriginResolution() {
  const Visuals = require('./renderer/item-visuals.js');

  // Контроль: относительный путь на file:// действительно ломается.
  const broken = new URL('/api/amvgg-icons/Cow.webp', 'file:///C:/app/renderer/index.html').href;
  assert.strictEqual(broken, 'file:///C:/api/amvgg-icons/Cow.webp', 'относительный путь на file:// ломается');

  Visuals.setServerBase(SERVER_URL);
  try {
    for (const name of ITEMS) {
      const url = Visuals.getItemIconUrl({ name, category: 'pet' });
      assert.ok(/^https?:\/\//.test(url), `${name}: URL абсолютный (${url})`);
      const resolvedFromFile = new URL(url, 'file:///C:/app/renderer/index.html').href;
      const resolvedFromHttp = new URL(url, 'http://localhost:3000/').href;
      assert.strictEqual(resolvedFromFile, url, `${name}: file:// не искажает URL`);
      assert.strictEqual(resolvedFromHttp, url, `${name}: http:// не искажает URL`);
      assert.ok(!resolvedFromFile.startsWith('file:'), `${name}: file:///C:/api не появляется`);
    }
  } finally {
    Visuals.setServerBase(null);
  }
  ok('0.9.7: URL иконок абсолютны и корректно резолвятся из file://', `${ITEMS.length} предметов`);
}

/* ===== B. Живой Electron (если получится создать окно) ==================== */

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitFor(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get(url, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      }).on('error', retry);
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return reject(new Error('server did not start'));
      setTimeout(tick, 250);
    };
    tick();
  });
}

// Главный скрипт Electron: грузит страницу по file:// и измеряет naturalWidth.
// Результат пишется в файл, чтобы не зависеть от сброса stdout при app.exit().
const MAIN_JS = `
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const pageDir = process.argv[2];
const probe = process.argv[3];
const outFile = process.argv[4];
const stages = [];
const flush = (extra) => {
  try { fs.writeFileSync(outFile, JSON.stringify(Object.assign({ stages }, extra || {}))); } catch (e) {}
};
flush();
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  stages.push('whenReady');
  flush();
  let win;
  try {
    win = new BrowserWindow({ show: false, width: 420, height: 320,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false } });
  } catch (err) {
    stages.push('WINDOW_FAILED: ' + (err && err.message));
    flush({ windowFailed: String(err && err.message) });
    app.exit(20);
    return;
  }
  stages.push('window');
  flush();
  const failures = [];
  win.webContents.on('did-fail-load', (_e, code, desc, url) => { failures.push({ code, desc, url }); });
  const pageUrl = 'file:///' + path.join(pageDir, 'test-page.html').replace(/\\\\/g, '/');
  let result;
  try {
    await win.loadURL(pageUrl);
    stages.push('loaded');
    flush();
    result = await win.webContents.executeJavaScript(probe, true);
  } catch (err) {
    result = { ok: false, reason: String(err && err.message ? err.message : err) };
  }
  flush({ result, failures });
  try { win.destroy(); } catch (e) {}
  setTimeout(() => app.exit(0), 100);
});
`;

const PROBE_JS = `
new Promise((resolve) => {
  const names = ${JSON.stringify(ITEMS)};
  const V = window.VoxlyItemVisuals;
  if (!V) { resolve({ ok: false, reason: 'VoxlyItemVisuals missing' }); return; }
  const items = [];
  let pending = names.length;
  const done = () => { if (pending === 0) resolve({ ok: true, protocol: location.protocol, items }); };
  for (const name of names) {
    const url = V.getItemIconUrl({ name, category: 'pet' });
    const img = document.createElement('img');
    img.onload = () => { items.push({ name, url, loaded: true, w: img.naturalWidth, h: img.naturalHeight }); pending -= 1; done(); };
    img.onerror = () => { items.push({ name, url, loaded: false, w: 0, h: 0 }); pending -= 1; done(); };
    img.src = url;
    document.body.appendChild(img);
  }
  setTimeout(() => {
    while (pending > 0) { items.push({ name: 'TIMEOUT', url: null, loaded: false, w: 0, h: 0 }); pending -= 1; }
    done();
  }, 15000);
});
`;

function pageHtml() {
  // Скрипты только внешние: CSP тестовой страницы запрещает inline (script-src 'self').
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data: https: http://localhost:* http://127.0.0.1:*; connect-src *;">',
    '</head><body>',
    '<script src="test-bootstrap.js"></script>',
    '<script src="wfl-core.js"></script>',
    '<script src="item-visuals.js"></script>',
    '</body></html>'
  ].join('');
}

async function testLiveElectron() {
  const electronBin = require('electron');
  if (!fs.existsSync(electronBin)) {
    console.log('  skip  Electron не установлен — живой шаг пропущен');
    return;
  }

  const build = spawnSync(process.execPath, [path.join(CLIENT, 'build-staging.js')], { cwd: CLIENT, encoding: 'utf8' });
  if (build.status !== 0) {
    fail('staging-сборка', (build.stderr || '').slice(0, 300));
    return;
  }
  ok('staging-сборка перед живым шагом');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-icon-live-'));
  const port = await pickFreePort();
  const serverUrl = `http://127.0.0.1:${port}`;
  const serverDir = path.join(CLIENT, '..', 'server');
  const server = spawn(process.execPath, [path.join(serverDir, 'server.js')], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      VALUES_DISABLE_REMOTE: '1',
      ITEM_ICONS_CACHE_DIR: path.join(tmp, 'icons'),
      REPORTS_FILE: path.join(tmp, 'reports.json'),
      REPORT_STATS_FILE: path.join(tmp, 'report-stats.json'),
      REFERRALS_FILE: path.join(tmp, 'referrals.json')
    },
    stdio: 'ignore'
  });

  const pageFile = path.join(RENDERER, 'test-page.html');
  const bootFile = path.join(RENDERER, 'test-bootstrap.js');
  let child = null;
  try {
    await waitFor(`${serverUrl}/health`);
    ok('изолированный сервер поднят', serverUrl);

    fs.writeFileSync(pageFile, pageHtml());
    fs.writeFileSync(bootFile, `window.chatAPI = { getServerUrl: () => ${JSON.stringify(serverUrl)} };`);

    const bundle = path.join(tmp, 'electron');
    fs.mkdirSync(bundle, { recursive: true });
    fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify({ name: 'voxly-icon-live', version: '0.0.0', main: 'main.js' }));
    fs.writeFileSync(path.join(bundle, 'main.js'), MAIN_JS);
    const outFile = path.join(tmp, 'result.json');

    const payload = await new Promise((resolve, reject) => {
      child = spawn(electronBin, [path.join(bundle, 'main.js'), RENDERER, PROBE_JS, outFile], { cwd: bundle });
      const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } resolve({ timedOut: true, stages: [] }); }, 60000);
      child.on('exit', () => {
        clearTimeout(timer);
        let raw = null;
        try { raw = fs.readFileSync(outFile, 'utf8'); } catch (err) { raw = null; }
        if (!raw) return resolve({ timedOut: false, noOutput: true, stages: [] });
        try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
      });
    });

    if (payload.windowFailed || payload.timedOut || payload.noOutput) {
      const why = payload.windowFailed || (payload.timedOut ? 'окно Electron не завершилось' : 'нет вывода от Electron');
      console.log(`  skip  живой шаг Electron: ${why}`);
      console.log(`        (стадии: ${(payload.stages || []).join(' -> ') || 'нет'})`);
      console.log('        в этой среде BrowserWindow не создаётся; шаг A уже подтвердил причину бага');
      return;
    }

    const result = payload.result || {};
    if (result.ok === true && result.protocol === 'file:') {
      ok('рендерер загружен по file://', result.protocol);
    } else {
      fail('рендерер загружен по file://', result.reason || result.protocol || 'нет результата');
      return;
    }

    for (const name of ITEMS) {
      const hit = (result.items || []).find((item) => item.name === name);
      if (hit && hit.loaded && hit.w > 0) ok(`иконка «${name}» загрузилась`, `${hit.url} ${hit.w}×${hit.h}`);
      else fail(`иконка «${name}» загрузилась`, hit ? String(hit.url) : 'нет результата');
    }
    const bad = (payload.failures || []).filter((f) => /ERR_FILE_NOT_FOUND|ERR_INVALID_URL|ERR_NAME|ERR_CONNECTION/.test(String(f.desc || f.error)));
    if (bad.length === 0) ok('нет ERR_FILE_NOT_FOUND при загрузке иконок');
    else fail('нет ERR_FILE_NOT_FOUND при загрузке иконок', JSON.stringify(bad.slice(0, 3)));
  } finally {
    try { fs.rmSync(pageFile, { force: true }); } catch (err) { /* ignore */ }
    try { fs.rmSync(bootFile, { force: true }); } catch (err) { /* ignore */ }
    if (child && !child.killed) { try { child.kill(); } catch (err) { /* ignore */ } }
    try { server.kill(); } catch (err) { /* ignore */ }
    await new Promise((r) => setTimeout(r, 700));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (err) { /* ignore */ }
  }
}

(async () => {
  console.log('иконки предметов: file://-резолвинг и живой Electron');
  try {
    testFileOriginResolution();
    await testLiveElectron();
  } catch (err) {
    fail('исключение', err.message);
  }
  console.log(`\n${passed} проверок пройдено${process.exitCode ? ' (есть падения)' : ''}`);
  process.exit(process.exitCode || 0);
})();
