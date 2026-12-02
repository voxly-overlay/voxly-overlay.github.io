'use strict';

// ============================================================================
// 0.9.14 — регрессии UI чата:
//
//  1. Системная строка «🔄 Roblox: новый сервер XXXX» больше НЕ попадает в
//     ленту. Раньше `applyLogState()` писала её в `pushNotice('system', ...)`
//     при каждой смене jobId — при переходе на другой сервер и при телепорте
//     в Trading Hub, засоряя переписку. Логика переключения комнаты при этом
//     обязана остаться (её проверяют test-join-link / test-window-reconnect).
//
//  2. Бейдж TRADER (`.trader-tag` в оверлее, `.vxl__badge-vip` в демо сайта)
//     выравнивается по оптической середине строки: `vertical-align: -2px`
//     вместо `middle`. С `middle` midline inline-flex бокса садится на
//     baseline + половину x-height, и бейдж уезжает вниз относительно ника.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const RENDERER = path.join(ROOT, 'renderer');
const STAGING = path.join(ROOT, 'build-staging', 'renderer');
const SITE = path.join(ROOT, '..', 'site');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

/** Вырезает тело правила CSS по селектору (первое вхождение). */
function cssRule(css, selector) {
  // Комментарии вырезаем: иначе `{` из комментария обрезает "правило".
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const start = clean.indexOf(`${selector} {`);
  if (start === -1) return '';
  const end = clean.indexOf('}', start);
  return clean.slice(start, end);
}

console.log('chat-ui — без спам-уведомления о смене сервера, бейдж TRADER по центру');

/* ===== 1. Строка «новый сервер» убрана ==================================== */

check('app.js: в ленту не пишется «Roblox: новый сервер»', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/Roblox: новый сервер/.test(src), 'строка о новом сервере всё ещё в app.js (в коде, не в комментарии)');
  assert.ok(!/pushNotice\(\s*'system',\s*`[^`]*новый сервер/.test(src), 'pushNotice с новым сервером остался');
});

check('app.js: уведомление о переподключении сохранено', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  assert.ok(/Roblox: переподключение к серверу/.test(src), 'потерялось уведомление о reconnect');
});

check('app.js: логика переключения комнаты не тронута', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  assert.ok(/window\.chatAPI\.switchRoom\(buildAuth\(\)\)/.test(src), 'switchRoom пропал');
  assert.ok(/const reconnected = data\.reconnect === true;/.test(src), 'флаг reconnect пропал');
  assert.ok(/nextKey !== previousKey \|\| previous\.username !== state\.user\.username/.test(src),
    'условие переключения комнаты изменилось');
  assert.ok(/state\.gameKey = nextKey;/.test(src), 'обновление ключа комнаты (шапка) пропало');
});

check('app.js: неиспользуемый shortJob удалён', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  assert.ok(!/function shortJob\(/.test(src), 'shortJob остался мёртвым кодом');
});

check('staging/app.js: собранная копия тоже без строки', () => {
  const src = fs.readFileSync(path.join(STAGING, 'app.js'), 'utf8');
  assert.ok(!/новый сервер/.test(src), 'staging-сборка устарела — прогони npm run build:staging');
});

/* ===== 2. Бейдж TRADER по вертикальному центру =========================== */

// `vertical-align: <len>` по CSS2 ставит baseline бейджа на baseline строки +
// len. Положительный px ПОДНИМАЕТ бокс, `middle` и `-Npx` опускают его ниже
// ника. Центр бейджа 12px совпадает с центром cap-height заглавных (13px ник,
// line-height 1.25) при 2.5px — замерено в Electron при ширине 380px.
const BADGE_SHIFT_PX = 2.5;

function badgeAlignOk(file, selector, label) {
  const css = fs.readFileSync(file, 'utf8');
  const rule = cssRule(css, selector);
  assert.ok(rule, `${label}: правило ${selector} не найдено`);
  assert.ok(/display:\s*inline-flex/.test(rule), `${label}: бейдж не inline-flex`);
  assert.ok(/align-items:\s*center/.test(rule), `${label}: нет align-items: center`);
  assert.ok(/line-height:\s*1\b/.test(rule), `${label}: нет line-height: 1`);
  assert.ok(!/vertical-align:\s*middle/.test(rule), `${label}: остался vertical-align: middle`);
  assert.ok(/height:\s*12px/.test(rule), `${label}: высота бейджа изменилась (сдвинет строку)`);
  const m = /vertical-align:\s*(-?[\d.]+)px/.exec(rule);
  assert.ok(m, `${label}: нет vertical-align в px — бейдж не поднимется на центр cap-height`);
  const shift = Number(m[1]);
  assert.ok(shift > 0, `${label}: vertical-align ${shift}px опускает бейдж ниже базовой линии — нужен положительный сдвиг`);
  assert.strictEqual(shift, BADGE_SHIFT_PX, `${label}: vertical-align ${shift}px вместо ${BADGE_SHIFT_PX}px`);
}

check('overlay style.css: .trader-tag центрирован по строке', () => {
  badgeAlignOk(path.join(RENDERER, 'style.css'), '.trader-tag', 'overlay');
});

check('staging style.css: копия бейджа совпадает', () => {
  badgeAlignOk(path.join(STAGING, 'style.css'), '.trader-tag', 'staging');
});

check('site style.css: .vxl__badge-vip выровнен так же, как в оверлее', () => {
  badgeAlignOk(path.join(SITE, 'style.css'), '.vxl__badge-vip', 'site');
});

check('overlay и site: одинаковый vertical-align бейджа', () => {
  const a = cssRule(fs.readFileSync(path.join(RENDERER, 'style.css'), 'utf8'), '.trader-tag');
  const b = cssRule(fs.readFileSync(path.join(SITE, 'style.css'), 'utf8'), '.vxl__badge-vip');
  const va = (rule) => (/vertical-align:\s*(-?[\d.]+)px/.exec(rule) || [])[1];
  assert.strictEqual(va(a), va(b), 'оверлей и демо разошлись по выравниванию бейджа');
});

console.log(`\nchat-ui: ${passed} проверок пройдено`);
