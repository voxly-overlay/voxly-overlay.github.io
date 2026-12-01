'use strict';

/*
 * 0.8.0 client tests:
 *  - «Охота за петом»: матчинг EN/RU со словоформами, границы слов, лимит 3,
 *    sanitize-фильтр localStorage-списка;
 *  - регрессии UI: панель, бейдж 🎯 ОХОТА, Web Audio без mp3, пикер рамок,
 *    реферальный блок, фоновая проверка обновлений каждые 30 минут.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const Hunt = require('./renderer/pet-hunt-core.js');

const cow = { id: 'cow', name: 'Cow', ruNames: ['корова', 'ков'] };
const egg = { id: 'egg', name: 'Egg', ruNames: ['яйцо'] };
const shadow = { id: 'shadow', name: 'Shadow Dragon', ruNames: ['шэдоу', 'теневой дракон'] };

function hits(text, watches) {
  return Hunt.matchMessage(text, watches).names;
}

/* ===== Матчинг ============================================================ */

assert.deepStrictEqual(hits('trade cow for bat', [cow]), ['Cow'], 'английское название');
assert.deepStrictEqual(hits('cows pls', [cow]), ['Cow'], 'множественное число');
assert.deepStrictEqual(hits('КОРОВА!!!', [cow]), ['Cow'], 'регистр и кириллица');
assert.deepStrictEqual(hits('даю корову', [cow]), ['Cow'], 'падеж по основе');
assert.deepStrictEqual(hits('коровы в продаже', [cow]), ['Cow']);
assert.deepStrictEqual(hits('коровами торгую', [cow]), ['Cow']);
assert.deepStrictEqual(hits('ков продаю', [cow]), ['Cow'], 'короткий русский тег');

assert.deepStrictEqual(hits('cowboy hat', [cow]), [], 'граница слова: cowboy ≠ cow');
assert.deepStrictEqual(hits('megacow', [cow]), [], 'подстрока в середине не матчится');
assert.deepStrictEqual(hits('ковер продаю', [cow]), [], 'ковер ≠ ков');
assert.deepStrictEqual(hits('коровий корм', [cow]), [], 'коровий ≠ корова');

assert.deepStrictEqual(hits('покупаю яйцо', [egg]), ['Egg']);
assert.deepStrictEqual(hits('где купить яйца', [egg]), ['Egg'], 'яйцо → яйца по основе');
assert.deepStrictEqual(hits('яйцами торгую', [egg]), ['Egg']);
assert.deepStrictEqual(hits('яйцевидный', [egg]), [], 'яйцевидный не матчится');

assert.deepStrictEqual(hits('ищу шэдоу дракона', [shadow]), ['Shadow Dragon']);
assert.deepStrictEqual(hits('shadow dragon wfl', [shadow]), ['Shadow Dragon']);

assert.deepStrictEqual(hits('cow and egg', [cow, egg]).sort(), ['Cow', 'Egg'], 'два наблюдения сразу');
assert.deepStrictEqual(hits('', [cow]), []);
assert.deepStrictEqual(hits('cow', []), []);

// Лимит 3 наблюдения учитывается в matchMessage и sanitizeWatches.
assert.strictEqual(Hunt.MAX_WATCHES, 3);
const many = Hunt.sanitizeWatches([
  { name: 'Cow' }, { name: 'Egg' }, { name: 'Bat' }, { name: 'Dog' }
]);
assert.strictEqual(many.length, 3, 'больше трёх наблюдений не хранится');
assert.strictEqual(Hunt.sanitizeWatches([{ name: 'Cow' }, { name: 'cow' }]).length, 1, 'дубли схлопываются');
assert.deepStrictEqual(Hunt.sanitizeWatches([null, 42, { name: '' }]), []);
assert.strictEqual(Hunt.sanitizeWatches([{ name: 'X'.repeat(80) }])[0].name.length, 40, 'имя обрезается');

console.log('[test:pet-hunt] матчинг EN/RU, словоформы, границы, лимит 3 OK');

/* ===== UI-регрессии ====================================================== */

const appJs = read('renderer/app.js');
const huntUi = read('renderer/pet-hunt-ui.js');
const html = read('renderer/index.html');
const css = read('renderer/style.css');
const mainJs = read('main.js');
const preloadJs = read('preload.js');

// Панель охоты и её элементы.
assert.match(html, /id="petHunt"/, 'панель «Охота за петом» в разметке');
assert.match(html, /🔍 Охота за петом/, 'заголовок панели');
assert.match(html, /id="petHuntSound"/, 'переключатель звука');
assert.match(html, /Доступно со статусом TRADER \(VIP\)/, 'подсказка для бесплатных');
assert.match(html, /pet-hunt-core\.js/, 'ядро матчинга подключено');
assert.match(html, /pet-hunt-ui\.js/, 'UI охоты подключён');

// Бейдж и подсветка в чате.
assert.match(appJs, /'pet-hunt-hit'/, 'сообщение получает класс подсветки');
assert.match(appJs, /'🎯 ОХОТА'/, 'бейдж 🎯 ОХОТА');
assert.match(css, /\.msg\.pet-hunt-hit/, 'стиль подсветки');
assert.match(css, /\.pet-hunt-badge/, 'стиль бейджа');

// Web Audio без mp3.
assert.match(huntUi, /AudioContext/, 'звук через Web Audio');
assert.match(huntUi, /createOscillator/, 'синтез без внешних файлов');
assert.doesNotMatch(huntUi, /\.mp3/, 'никаких mp3');
assert.match(huntUi, /state\.soundEnabled/, 'звук можно выключить');

// Пикер рамок и превью.
assert.match(html, /id="frameGrid"/, 'сетка рамок');
assert.match(html, /id="framePreviewBadge"/, 'живое превью ника');
assert.match(appJs, /vip_mega/, 'VIP-рамки в клиенте');
assert.match(appJs, /\$\('btnApplyReferral'\)/, 'кнопка применения кода');
assert.match(css, /\.frame-vip_diamond/, 'стиль алмазной рамки');

// Реферальный блок.
assert.match(html, /🎁 Пригласи друзей/, 'заголовок реферального блока');
assert.match(html, /id="referralCode"/, 'код приглашения');
assert.match(html, /Приглашено: 0 \/ 3 друзей/, 'прогресс-бар');
assert.match(appJs, /function submitReferralCode/, 'применение кода друга');
assert.match(appJs, /VOX-\[A-Z0-9\]\{6\}/, 'валидация формата VOX-XXXXXX');

// Отправка рамки и учёт времени.
assert.match(appJs, /frameStyle: state\.frameStyle/, 'frameStyle уходит с сообщением');
assert.match(appJs, /reportPlaytime\(delta\)/, 'клиент отчитывается о времени игры');
assert.match(appJs, /if \(!state\.inGame \|\| !state\.connected\)/, 'время считается только в игре');
assert.match(preloadJs, /setFrameStyle: \(frameStyle\)/, 'preload: setFrameStyle');
assert.match(preloadJs, /reportPlaytime: \(seconds\)/, 'preload: reportPlaytime');
assert.match(preloadJs, /'frame_style'/, 'preload: событие frame_style');
assert.match(preloadJs, /'referral_progress'/, 'preload: событие referral_progress');

// Фоновая проверка обновлений.
assert.match(mainJs, /UPDATE_POLL_INTERVAL_MS = 30 \* 60 \* 1000/, 'интервал 30 минут');
assert.match(mainJs, /updatePollTimer = setInterval/, 'фоновый setInterval');
assert.match(mainJs, /clearInterval\(updatePollTimer\)/, 'таймер очищается в will-quit');
assert.match(mainJs, /updatePollTimer = null;\s*\n\s*}\s*\n\s*if \(logWatcher\)/, 'очистка стоит в will-quit перед остановкой вотчеров');

console.log('[test:pet-hunt] UI-регрессии 0.8.0 (панель, звук, рамки, рефералы, поллинг) OK');
console.log('[test:pet-hunt] ALL PET-HUNT TESTS PASSED');
