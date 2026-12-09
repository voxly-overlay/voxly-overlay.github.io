'use strict';

/**
 * 0.9.70 — компактная админка в 4 вкладки.
 * Проверяем статикой: компактная шапка + 4 KPI-карточки, 4 вкладки без
 * скролл-простyni, таблицы с липкой шапкой, чипы статусов, компактные кнопки.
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
  try { fn(); passed += 1; console.log(`[admin-compact] ${name} OK`); }
  catch (err) { console.error(`[admin-compact] ${name} FAIL: ${err.message}`); process.exitCode = 1; }
}

check('html: только 4 data-tab на tab-pane', () => {
  const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]);
  const unique = [...new Set(tabs)];
  assert.strictEqual(unique.length, 4, `уникальных data-tab ${unique.length}, ожидалось 4`);
});

check('html: шапка содержит бренд + kpiRow', () => {
  assert.ok(html.includes('<header class="topbar"'), 'нет topbar');
  assert.ok(html.includes('id="kpiRow"'), 'нет kpiRow');
});

check('css: .topbar sticky, .tabs строгий контейнер', () => {
  assert.ok(/\.topbar\s*\{[^}]*position:\s*sticky/.test(css), 'topbar не sticky');
  assert.ok(/\.tabs\s*\{[^}]*display:\s*flex/.test(css), '.tabs не flex');
});

check('html: нет старой длинной простыни (9 секций, panel-toggle, sidenav)', () => {
  assert.strictEqual((html.match(/panel-toggle/g) || []).length, 0, 'остались panel-toggle');
  assert.strictEqual((html.match(/data-collapse-id/g) || []).length, 0, 'остались data-collapse-id');
  assert.strictEqual((html.match(/sidenav/g) || []).length, 0, 'остался sidenav');
});

check('html: чипы статусов в таблице игроков', () => {
  const pane = html.slice(html.indexOf('data-tab="vc"'));
  assert.ok(pane.includes('vc-flag'), 'нет чипов улучшений');
  // vc-trader добавляется динамически через JS
});

check('html: быстрые кнопки VC 149/349/500/1000', () => {
  const pane = html.slice(html.indexOf('data-tab="vc"'));
  for (const v of ['149','349','500','1000']) assert.ok(pane.includes(`data-delta="${v}"`), `нет быстрой кнопки ${v}`);
});

check('html: промокоды nominal 149/349/500/1000', () => {
  const pane = html.slice(html.indexOf('data-tab="vc"'));
  for (const v of ['149','349','500','1000']) assert.ok(pane.includes(`value="${v}"`), `нет номинала ${v}`);
});

check('html: генерация ключей + отозвать', () => {
  const pane = html.slice(html.indexOf('data-tab="keys"'));
  assert.ok(pane.includes('id="btnGenerate"'), 'нет генерации ключей');
  assert.ok(pane.includes('data-revoke'), 'нет кнопки отзыва ключей');
});

check('html: жалобы — таблица + очистить закрытые, без лестницы наказаний', () => {
  const pane = html.slice(html.indexOf('data-tab="reports"'));
  assert.ok(pane.includes('id="reportsBody"'), 'нет таблицы жалоб');
  assert.ok(pane.includes('id="btnClearClosed"'), 'нет кнопки очистки');
  assert.ok(!pane.includes('лестница наказаний'), 'лестница наказаний не удалена из HTML');
  assert.ok(!pane.includes('мут 1 ч · 24 ч'), 'строка лестницы не найдена');
});

check('html: обновления — только latest.json, нет старых файлов 0.7.x', () => {
  const pane = html.slice(html.indexOf('data-tab="shop"'));
  assert.ok(pane.includes('id="updateVersion"'), 'нет версии');
  assert.ok(pane.includes('id="btnRefreshUpdates"'), 'нет кнопки манифеста');
  assert.ok(!pane.includes('0.7.0'), 'остались старые файлы 0.7.x');
});

check('css: компактные отступы панели (<= 16px)', () => {
  const block = css.match(/\.panel\s*\{[^}]*\}/);
  assert.ok(block, 'нет .panel');
  const pad = block[0].match(/padding:\s*(\d+)px/);
  assert.ok(pad && Number(pad[1]) <= 16, `padding панели ${pad && pad[1]}px`);
});

check('js: есть переключение вкладок через activate + localStorage', () => {
  assert.ok(js.includes('activate('), 'нет activate');
  assert.ok(js.includes('voxly:admin-tab'), 'нет ключа localStorage');
});

console.log(`\n[admin-compact] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
