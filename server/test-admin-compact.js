'use strict';

/**
 * 0.9.65 — компактность админки.
 *
 * Панели длинной SPA сворачиваются (состояние в localStorage), убираются
 * лишние отступы, шрифты и плотный layout на широких экранах. Проверяем:
 * у каждой panel-секции есть toggle на уровне секции, состояние хранится,
 * knoпки «свернуть/развернуть всё» на месте, вёрстка ужата.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, '..', 'server', 'admin');
const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(ADMIN, 'admin.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[admin-compact] ${name} OK`);
  } catch (err) {
    console.error(`[admin-compact] ${name} FAIL: ${err.message}`);
    process.exitCode = 1;
  }
}

const panels = [];

check('каждая panel-секция имеет data-collapse-id', () => {
  const sections = [...html.matchAll(/<section [^>]*class="[^"]*\bpanel\b[^"]*"[^>]*>/g)].length;
  const withId = [...html.matchAll(/<section [^>]*data-collapse-id=[^>]*>/g)].length;
  assert.ok(sections >= 9, `panel-секций ${sections}`);
  assert.strictEqual(withId, sections, `data-collapse-id ${withId}, секций ${sections}`);
});

check('заголовок-кнопка — прямой потомок секции (не внутри .keys-head)', () => {
  const direct = [...html.matchAll(/<\/section>\s*/g)];
  // Проверяем: нет «<div class="keys-head">\s*<button ...panel-toggle» — уже не должно быть.
  assert.ok(!/<div class="keys-head">\s*<button[^>]*class="panel-toggle"/.test(html),
    'panel-toggle всё ещё внутри .keys-head');
  const toggles = (html.match(/class="panel-toggle"/g) || []).length;
  assert.ok(toggles >= 9, `panel-toggle найдено ${toggles}`);
});

check('panel-toggle предшествует .keys-head внутри секции', () => {
  const ok = /(<section[^>]*data-collapse-id[^>]*>)\s*<button[^>]*class="panel-toggle"/.test(html);
  assert.ok(ok, 'toggle не идёт первым в секции');
});

check('в шапке есть «свернуть/развернуть всё»', () => {
  assert.ok(html.includes('id="btnCollapseAll"'), 'нет btnCollapseAll');
  assert.ok(html.includes('id="btnExpandAll"'), 'нет btnExpandAll');
});

check('js: состояние в localStorage + bindCollapsible в init', () => {
  assert.ok(js.includes("voxly:admin-collapsed"), 'нет ключа localStorage');
  assert.ok(js.includes('function bindCollapsible('), 'нет bindCollapsible');
  assert.ok(js.includes('bindCollapsible();'), 'bindCollapsible не вызывается');
  assert.ok(js.includes('setPanelCollapsed'), 'нет setPanelCollapsed');
});

check('css: свернутая панель скрывает всё, кроме переключателя', () => {
  assert.ok(/\.panel\.collapsed\s*>\s*:not\(\.panel-toggle\)\s*\{[^}]*display:\s*none/.test(css),
    'нет правила скрытия тела панели');
});

check('css: компактные отступы панели (padding <= 16px)', () => {
  const block = css.match(/\n\.panel\s*\{[^}]*\}/);
  assert.ok(block, 'нет .panel');
  const pad = block[0].match(/padding:\s*(\d+)px/);
  assert.ok(pad && Number(pad[1]) <= 16, `padding панели ${pad && pad[1]}px`);
});

check('css: плотный layout на широких экранах', () => {
  assert.ok(/@media \(min-width:\s*1280px\)/.test(css), 'нет media для широких экранов');
  assert.ok(/\.stats\s*\{[^}]*repeat\(6/.test(css), 'статистика не в один ряд на широком экране');
});

console.log(`\n[admin-compact] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
