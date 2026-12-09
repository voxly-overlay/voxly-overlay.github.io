'use strict';

/**
 * 0.9.70 — админ-панель: 4-вкладочный интерфейс.
 * Проверяем статикой (без Electron/CDP): в админке 4 вкладки,
 * 4 KPI-карточки в шапке, нет старой длинной простыни из 9 секций,
 * элементы каждой вкладки на месте, инициализация вкладок в JS.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, 'admin');
const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(ADMIN, 'admin.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`[admin-ui] ${name} OK`); }
  catch (err) { console.error(`[admin-ui] ${name} FAIL: ${err.message}`); process.exitCode = 1; }
}

/* ===== HTML: шапка + KPI ===== */

check('html: нет старой вертикальной простыню из 9 секций', () => {
  const sidenavCount = (html.match(/id="sidenav"/g) || []).length;
  const collapseCount = (html.match(/class="panel-toggle"/g) || []).length;
  const sections9 = ['section-reports','section-keys','section-vc','section-updates','vc-users','vc-catalog','vc-ledger','referrals','keys-list'];
  let foundOld = 0;
  for (const s of sections9) if (html.includes(`id="${s}"`)) foundOld++;
  assert.strictEqual(sidenavCount, 0, 'старый sidenav всё ещё в HTML');
  assert.strictEqual(collapseCount, 0, 'старые panel-toggle всё ещё в HTML');
  assert.strictEqual(foundOld, 0, `старые секции простyni всё ещё в HTML: ${foundOld}`);
});

check('html: 4 KPI-карточки в одной строке (к피-ряд)', () => {
  assert.ok(html.includes('id="kpiRow"'), 'нет #kpiRow');
  assert.ok(html.includes('id="statOnline"'), 'нет карточки Онлайн');
  assert.ok(html.includes('id="statTraders"'), 'нет карточки TRADER');
  assert.ok(html.includes('id="statOpenReports"'), 'нет карточки жалоб');
  assert.ok(html.includes('id="statUsers"'), 'нет карточки игроков в базе');
});

/* ===== HTML: 4 вкладки ===== */

check('html: 4 переключателя вкладок', () => {
  const links = [...html.matchAll(/class="tab-link[^"]*" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.strictEqual(links.length, 4, `вкладок ${links.length}, ожидалось 4`);
  const expected = ['vc','keys','reports','shop'];
  for (const t of expected) assert.ok(links.includes(t), `нет вкладки ${t}`);
});

check('html: каждая вкладка имеет свою панель-tab-pane', () => {
  const panes = [...html.matchAll(/class="tab-pane"[^>]*data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.strictEqual(panes.length, 4, `панелей ${panes.length}, ожидалось 4`);
  for (const t of ['vc','keys','reports','shop']) assert.ok(panes.includes(t), `нет panela ${t}`);
});

check('html: вкладка vc содержит начисление/списание VC + промокоды + игроков', () => {
  const pane = html.slice(html.indexOf('data-tab="vc"'));
  assert.ok(pane.includes('id="vcGrantSelect"'), 'нет селекта игрока VC');
  assert.ok(pane.includes('id="vcGrantPlus"'), 'нет кнопки + Начислить');
  assert.ok(pane.includes('id="vcGrantMinus"'), 'нет кнопки - Списать');
  assert.ok(pane.includes('id="promoCodesBody"'), 'нет таблицы промокодов');
  assert.ok(pane.includes('id="vcPlayersBody"'), 'нет таблицы игроков');
});

check('html: вкладка keys содержит генерацию и список ключей', () => {
  const pane = html.slice(html.indexOf('data-tab="keys"'));
  assert.ok(pane.includes('id="daysSelect"'), 'нет селекта срока');
  assert.ok(pane.includes('id="countSelect"'), 'нет селекта количества');
  assert.ok(pane.includes('id="btnGenerate"'), 'нет кнопки сгенерировать');
  assert.ok(pane.includes('id="keysBody"'), 'нет таблицы ключей');
});

check('html: вкладка reports содержит жалобы и рефералы', () => {
  const pane = html.slice(html.indexOf('data-tab="reports"'));
  assert.ok(pane.includes('id="reportsBody"'), 'нет таблицы жалоб');
  assert.ok(pane.includes('id="btnClearClosed"'), 'нет кнопки очистки');
  assert.ok(pane.includes('id="referralsBody"'), 'нет таблицы рефералов');
});

check('html: вкладка shop содержит витрину, обновления, журнал', () => {
  const pane = html.slice(html.indexOf('data-tab="shop"'));
  assert.ok(pane.includes('id="catalogBody"'), 'нет таблицы витрины');
  assert.ok(pane.includes('id="btnSaveCatalog"'), 'нет кнопки сохранить');
  assert.ok(pane.includes('id="updateVersion"'), 'нет версии обновления');
  assert.ok(pane.includes('id="btnRefreshUpdates"'), 'нет кнопки перезагрузки манифеста');
  assert.ok(pane.includes('id="ledgerList"'), 'нет списка журнала');
  assert.ok(!html.includes('0.7.0'), 'мусорный список старых файлов 0.7.x удалён');
});

/* ===== CSS: стили вкладок ===== */

check('css: стили .tabs и .tab-link', () => {
  assert.ok(/\.tabs\s*\{/.test(css), 'нет .tabs');
  assert.ok(/\.tab-link\s*\{/.test(css), 'нет .tab-link');
  assert.ok(/\.tab-link\.active\s*\{/.test(css), 'нет .tab-link.active');
});

check('css: .tab-pane скрыт через [hidden]', () => {
  assert.ok(/\.tab-pane\[hidden\]/.test(css), 'нет правила скрытия неактивных панелей');
});

check('css: .kpi-row в одну строку', () => {
  assert.ok(/\.kpi-row\s*\{/.test(css), 'нет .kpi-row');
  assert.ok(/display:\s*flex/.test(css.match(/\.kpi-row\s*\{[^}]*\}/)[0]), 'kpi-row не flex');
});

/* ===== JS: инициализация 4 вкладок ===== */

check('js: initTabs активирует вкладки и переключает panes', () => {
  assert.ok(js.includes('function activate('), 'нет функции activate');
  assert.ok(js.includes('dataset.tab'), 'нет выборки по dataset.tab');
  assert.ok(js.includes('localStorage.setItem'), 'нет сохранения активной вкладки');
  assert.ok(js.includes('voxly:admin-tab'), 'нет ключа localStorage');
});

check('js: нет старой навигации sidenav/bindSidenav/bindCollapsible', () => {
  assert.strictEqual((js.match(/bindSidenav/g) || []).length, 0, 'старый bindSidenav остался');
  assert.strictEqual((js.match(/bindCollapsible/g) || []).length, 0, 'старый bindCollapsible остался');
  assert.strictEqual((js.match(/sidenav-link/g) || []).length, 0, 'старый sidenav-link остался');
});

check('js: loadVoxCoin загружает коды, пользователей, каталог, журнал', () => {
  assert.ok(js.includes('async function loadVoxCoin('), 'нет loadVoxCoin');
  assert.ok(js.includes("'/api/admin/shop/codes'"), 'нет запроса кодов');
  assert.ok(js.includes("'/api/admin/shop/users'"), 'нет запроса пользователей');
  assert.ok(js.includes("'/api/admin/shop/catalog'"), 'нет запроса каталога');
  assert.ok(js.includes("'/api/admin/shop/ledger"), 'нет запроса журнала');
});

console.log(`\n[admin-ui] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
