'use strict';

/**
 * 0.9.71 — админ-панель: 3-вкладочный JARVIS HUD.
 * Проверяем статикой (без Electron/CDP): HUD-шапка (reactor, glitch-заголовок,
 * телеметрия), boot-оверлей, 4-слойный фон, 4 KPI в одном ряду, 3 тактических
 * таба со скатами, элементы каждой вкладки, командная палитра и WebSocket-канал.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, 'admin');
const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(ADMIN, 'admin.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`[admin-ui] ${name} OK`); }
  catch (err) { console.error(`[admin-ui] ${name} FAIL: ${err.message}`); process.exitCode = 1; }
}

/* ===== HTML: HUD-header ===== */

check('html: reactor logo with rotating SVG rings', () => {
  assert.ok(html.includes('id="reactorLogo"'), 'no #reactorLogo');
  const circles = (html.match(/<circle /g) || []).length;
  assert.ok(circles >= 4, `too few rings: ${circles}`);
  assert.ok(/<animateTransform/.test(html), 'no rotating animation');
  assert.ok(/<animate attributeName="r"/.test(html), 'no pulsing core');
});

check('html: title VOXLY // ADMIN with glitch class', () => {
  assert.ok(html.includes('id="hudTitle"'), 'no #hudTitle');
  assert.ok(html.includes('glitch'), 'no glitch class');
  assert.ok(html.includes('VOXLY // ADMIN'), 'no VOXLY // ADMIN text');
});

check('html: telemetry - clock, LINK, palette, AUDIO, exit', () => {
  assert.ok(html.includes('id="tClock"'), 'no live clock');
  assert.ok(html.includes('id="tStatus"'), 'no LINK status');
  assert.ok(html.includes('id="btnCmdPalette"'), 'no palette button');
  assert.ok(html.includes('id="btnAudio"'), 'no audio toggle');
  assert.ok(html.includes('id="tAudio"'), 'no AUDIO label');
  // Кнопка ВЫХОД убрана из HUD-шапки: в окне Voxly-Server-Admin.exe уже есть
  // системная кнопка закрытия, дублировать её в телеметрии не нужно.
  assert.ok(!html.includes('id="btnLogout"'), 'duplicate logout button is back in the HUD header');
  assert.ok(js.includes("id: 'logout'"), 'logout action lost from the command palette');
});

check('html: boot overlay with progress', () => {
  assert.ok(html.includes('id="bootOverlay"'), 'no boot overlay');
  assert.ok(html.includes('J.A.R.V.I.S'), 'no J.A.R.V.I.S label');
  assert.ok(html.includes('id="bootProgress"'), 'no progress bar');
});

check('html: 4-layer background', () => {
  for (const layer of ['grid', 'scanlines', 'sweep', 'vignette']) {
    assert.ok(html.includes(`class="bg-layer ${layer}"`), `missing layer ${layer}`);
  }
});

check('html: no duplicate Voxly Admin plate', () => {
  assert.ok(!html.includes('<h1>Voxly Admin</h1>'), 'duplicate Voxly Admin plate still present');
  assert.ok(!html.includes('class="topbar"'), 'old topbar still present');
});

/* ===== HTML: KPI ===== */

check('html: 4 KPI cards', () => {
  assert.ok(html.includes('id="kpiRow"'), 'no #kpiRow');
  assert.ok(html.includes('id="statOnline"'), 'no ONLINE');
  assert.ok(html.includes('id="statTraders"'), 'no TRADERS');
  assert.ok(html.includes('id="statOpenReports"'), 'no OPEN REPORTS');
  assert.ok(html.includes('id="statUsers"'), 'no USERS');
});

check('html: radar scanner on ONLINE card', () => {
  assert.ok(html.includes('id="kpiRadarOnline"'), 'no radar SVG');
  assert.ok(html.includes('id="radarArcOnline"'), 'no progress arc');
});

/* ===== HTML: 3 tabs ===== */

check('html: exactly 3 tactical tabs', () => {
  const links = [...html.matchAll(/class="t-tab[^"]*" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.strictEqual(links.length, 3, `tabs ${links.length}, expected 3`);
  for (const t of ['players', 'keys', 'system']) assert.ok(links.includes(t), `missing tab ${t}`);
});

check('html: each tab has its t-pane', () => {
  const panes = [...html.matchAll(/class="t-pane[^"]*" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.strictEqual(panes.length, 3, `panes ${panes.length}, expected 3`);
  for (const t of ['players', 'keys', 'system']) assert.ok(panes.includes(t), `missing pane ${t}`);
});

check('html: tab labels 01/02/03', () => {
  assert.ok(html.includes('VOXCOIN'), 'no tab 01 label');
  assert.ok(html.includes('>01<'), 'no number 01');
  assert.ok(html.includes('>02<'), 'no number 02');
  assert.ok(html.includes('>03<'), 'no number 03');
});

check('html: tab 1 - heatmap, VC balance, promo, players table', () => {
  const pane = html.slice(html.indexOf('id="panePlayers"'), html.indexOf('id="paneKeys"'));
  assert.ok(pane.includes('id="heatmap"'), 'no heatmap');
  assert.ok(pane.includes('id="vcGrantSelect"'), 'no player select');
  assert.ok(pane.includes('id="vcGrantPlus"'), 'no grant button');
  assert.ok(pane.includes('id="vcGrantMinus"'), 'no drain button');
  assert.ok(pane.includes('id="promoCodesBody"'), 'no promo table');
  assert.ok(pane.includes('id="btnPromoGenerate"'), 'no create code button');
  assert.ok(pane.includes('id="vcPlayersBody"'), 'no players table');
});

check('html: tab 2 - key generator, keys table, reports, referrals', () => {
  const pane = html.slice(html.indexOf('id="paneKeys"'), html.indexOf('id="paneSystem"'));
  assert.ok(pane.includes('id="daysSelect"'), 'no days');
  assert.ok(pane.includes('id="countSelect"'), 'no count');
  assert.ok(pane.includes('id="btnGenerate"'), 'no generate');
  assert.ok(pane.includes('id="keysBody"'), 'no keys table');
  assert.ok(pane.includes('id="reportsBody"'), 'no reports');
  assert.ok(pane.includes('id="referralsBody"'), 'no referrals');
});

check('html: tab 3 - shop, release manifest, operations terminal', () => {
  const pane = html.slice(html.indexOf('id="paneSystem"'));
  assert.ok(pane.includes('id="catalogBody"'), 'no catalog');
  assert.ok(pane.includes('id="btnSaveCatalog"'), 'no save button');
  assert.ok(pane.includes('id="updateVersion"'), 'no release version');
  assert.ok(pane.includes('id="btnRefreshUpdates"'), 'no manifest refresh');
  assert.ok(pane.includes('id="ledgerList"'), 'no operations terminal');
  assert.ok(!pane.includes('0.7.0'), 'old 0.7.x files leftover');
});

/* ===== HTML: command palette ===== */

check('html: command palette with search and list', () => {
  assert.ok(html.includes('id="cmdPalette"'), 'no palette');
  assert.ok(html.includes('id="cmdSearch"'), 'no palette search');
  assert.ok(html.includes('id="cmdList"'), 'no command list');
});

/* ===== CSS ===== */

check('css: HUD brand colours', () => {
  assert.ok(css.includes('#050911'), 'no #050911 background');
  assert.ok(css.includes('#00e5ff'), 'no cyan #00e5ff');
  assert.ok(css.includes('#fbbf24'), 'no gold #fbbf24');
  assert.ok(css.includes('#10b981'), 'no emerald #10b981');
  assert.ok(css.includes('#ff3b5c'), 'no ruby #ff3b5c');
});

check('css: kpi-row strictly 4 columns', () => {
  const block = css.match(/\.kpi-row\s*\{[^}]*\}/);
  assert.ok(block, 'no .kpi-row');
  assert.ok(/grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(block[0]), 'kpi-row is not a 4-column grid');
});

check('css: @keyframes breathe on KPI', () => {
  assert.ok(/@keyframes breathe/.test(css), 'no breathe animation');
  assert.ok(/text-shadow/.test(css), 'no text-shadow');
});

check('css: clip-path on tabs and buttons', () => {
  assert.ok(/clip-path:\s*polygon/.test(css), 'no clip-path polygon');
  assert.ok(/\.t-tab\.active/.test(css), 'no active tab style');
});

check('css: 4 background layers with pointer-events none', () => {
  assert.ok(/\.hud-bg/.test(css), 'no .hud-bg');
  assert.ok(/pointer-events:\s*none/.test(css), 'no pointer-events:none');
  for (const layer of ['.grid', '.scanlines', '.sweep', '.vignette']) {
    assert.ok(css.includes(layer), `no style ${layer}`);
  }
});

check('css: glitch animation on title', () => {
  assert.ok(/@keyframes glitch-1/.test(css), 'no glitch-1');
  assert.ok(/@keyframes glitch-2/.test(css), 'no glitch-2');
});

check('css: corner brackets on panels', () => {
  assert.ok(/\.panel::before/.test(css), 'no corner brackets');
});

check('css: gold left border on scroll lists', () => {
  assert.ok(/--gold/.test(css), 'no gold var');
});

/* ===== JS ===== */

check('js: WebSocket with auto-reconnect', () => {
  assert.ok(js.includes('new WebSocket('), 'no WebSocket open');
  assert.ok(js.includes('/api/admin/stream'), 'no stream path');
  assert.ok(js.includes('scheduleReconnect'), 'no auto-reconnect');
  assert.ok(js.includes('handleStreamEvent'), 'no stream event handler');
});

check('js: polling fallback', () => {
  assert.ok(js.includes('startPolling'), 'no polling');
  assert.ok(js.includes('!state.wsConnected'), 'polling not disabled when WS is alive');
});

check('js: command palette Ctrl+K / Cmd+K', () => {
  assert.ok(js.includes('isCmdK'), 'no Ctrl+K intercept');
  assert.ok(js.includes('event.ctrlKey || event.metaKey'), 'no modifier check');
  assert.ok(js.includes('ArrowDown') && js.includes('ArrowUp'), 'no arrow navigation');
  assert.ok(js.includes('openPalette') && js.includes('closePalette'), 'no palette open/close');
});

check('js: confetti sparks via element.animate', () => {
  assert.ok(js.includes('function sparksFrom'), 'no sparksFrom');
  assert.ok(js.includes('.animate('), 'no element.animate');
  assert.ok(js.includes('const total = count || 30'), 'not 30 particles by default');
});

check('js: WebAudio beeps and reactor hum', () => {
  assert.ok(js.includes('function beep('), 'no beep');
  assert.ok(js.includes('function bindHum('), 'no reactor hum');
  assert.ok(js.includes('lowpass'), 'no lowpass filter');
  assert.ok(js.includes('AudioContext'), 'no WebAudio');
});

check('js: toast stack auto-remove 2.6s', () => {
  assert.ok(js.includes('function showToast('), 'no showToast');
  assert.ok(js.includes('2600'), 'no 2600ms timeout');
});

check('js: vibration on actions', () => {
  assert.ok(js.includes('navigator.vibrate'), 'no vibration');
});

check('js: 3D tilt on KPI', () => {
  assert.ok(js.includes('tiltBind'), 'no tiltBind');
  assert.ok(js.includes('perspective('), 'no perspective');
  assert.ok(js.includes('rotateX(') && js.includes('rotateY('), 'no rotateX/Y');
});

check('js: heatmap 7x24 rendered', () => {
  assert.ok(js.includes('HEATMAP_DAYS = 7'), 'no 7 days');
  assert.ok(js.includes('HEATMAP_HOURS = 24'), 'no 24 hours');
  assert.ok(js.includes('function renderHeatmap('), 'no renderHeatmap');
  assert.ok(js.includes('/api/admin/shop/activity'), 'no heatmap request');
});

check('js: tab switching + spring indicator', () => {
  assert.ok(js.includes('function activateTab('), 'no activateTab');
  assert.ok(js.includes('tTabSpring'), 'no spring indicator');
  assert.ok(js.includes('voxly:admin-tab'), 'no localStorage key');
});

check('js: boot overlay hides after 1.6s and with noboot=1', () => {
  assert.ok(js.includes('function runBoot('), 'no runBoot');
  assert.ok(js.includes("'noboot'"), 'no noboot param');
  assert.ok(js.includes('1600'), 'no 1600ms timeout');
});

check('js: loadVoxCoin loads codes, users, catalog, ledger', () => {
  assert.ok(js.includes('async function loadVoxCoin('), 'no loadVoxCoin');
  assert.ok(js.includes("'/api/admin/shop/codes'"), 'no codes request');
  assert.ok(js.includes("'/api/admin/shop/users'"), 'no users request');
  assert.ok(js.includes("'/api/admin/shop/catalog'"), 'no catalog request');
  assert.ok(js.includes("'/api/admin/shop/ledger"), 'no ledger request');
});

check('js: no legacy sidenav navigation', () => {
  assert.strictEqual((js.match(/bindSidenav/g) || []).length, 0, 'bindSidenav leftover');
  assert.strictEqual((js.match(/sidenav-link/g) || []).length, 0, 'sidenav-link leftover');
});

/* ===== server.js ===== */

check('server: WebSocket /api/admin/stream with token check', () => {
  assert.ok(serverJs.includes("require('ws')"), 'ws not required');
  assert.ok(serverJs.includes("'/api/admin/stream'"), 'no stream path');
  assert.ok(serverJs.includes('adminTokenFromRequest'), 'no token check');
  assert.ok(serverJs.includes('adminAuth.verify'), 'token not verified');
  assert.ok(serverJs.includes('pushAdminEvent'), 'no push function');
});

check('server: /api/admin/shop/activity endpoint for heatmap', () => {
  assert.ok(serverJs.includes("'/api/admin/shop/activity'"), 'no activity endpoint');
  assert.ok(serverJs.includes('buildActivityHeatmap'), 'no heatmap calculation');
});

check('server: stream events on balances/keys/codes/catalog/reports', () => {
  assert.ok(serverJs.includes("pushAdminEvent('balances'"), 'no balance push');
  assert.ok(serverJs.includes("pushAdminEvent('stats'"), 'no keys push');
  assert.ok(serverJs.includes("pushAdminEvent('ledger'"), 'no ledger push');
  assert.ok(serverJs.includes("pushAdminEvent('reports'"), 'no reports push');
});

console.log(`\n[admin-ui] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
