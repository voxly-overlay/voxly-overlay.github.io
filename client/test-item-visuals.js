'use strict';

// 0.9.4: чат-визуалы «как в Adopt Me!».
//  1. item-visuals.js: бейджи M/N/F/R по границам слов, мини-иконки предметов,
//     onerror-fallback зелий, полный запрет innerHTML на пользовательский ввод.
//  2. Чистый формат WFL-сообщения: без [скобок], стрелка «→», короткие имена
//     зелий (Fly Potion / Ride Potion) и в сообщении, и в поиске WFL.
//  3. Сервер отдаёт заглушки иконок зелий (/api/item-icons/:name).

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const WFL = require('./renderer/wfl-core.js');
const Visuals = require('./renderer/item-visuals.js');
const db = require('../server/data/adoptme-values.json');
const serverJs = read('../server/server.js');
const html = read('renderer/index.html');
const appJs = read('renderer/app.js');
const css = read('renderer/style.css');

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

// Минимальный DOM-стаб: модуль работает только через createElement/
// createTextNode/appendChild, innerHTML не используется вовсе.
function installFakeDom() {
  class FakeText {
    constructor(text) { this.nodeType = 3; this.textContent = text; }
  }
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.children = [];
      this.dataset = {};
      this.style = {};
      this._text = '';
      this.onerror = null;
    }
    set className(value) { this._className = value; this.classList = [value]; }
    get className() { return this._className || ''; }
    appendChild(node) { this.children.push(node); return node; }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    setAttribute(name, value) { this[name] = value; }
    set src(value) { this._src = value; }
    get src() { return this._src; }
  }
  const fakeDocument = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text)
  };
  Visuals.__setRoot({ document: fakeDocument });
  return fakeDocument;
}

installFakeDom();

const byName = new Map(db.items.map((item) => [item.name, item]));
const flyPotion = byName.get('Fly-A-Pet Potion');
const ridePotion = byName.get('Ride-A-Pet Potion');

/* ===== 1. Теги модификаторов ============================================= */

check('splitTag распознаёт все варианты модификаторов', () => {
  assert.deepStrictEqual(Visuals.badgeLetters('MFR'), ['M', 'F', 'R']);
  assert.deepStrictEqual(Visuals.badgeLetters('NFR'), ['N', 'F', 'R']);
  assert.deepStrictEqual(Visuals.badgeLetters('MR'), ['M', 'R']);
  assert.deepStrictEqual(Visuals.badgeLetters('NF'), ['N', 'F']);
  assert.deepStrictEqual(Visuals.badgeLetters('M'), ['M']);
  assert.deepStrictEqual(Visuals.badgeLetters('F'), ['F']);
  assert.deepStrictEqual(Visuals.badgeLetters('R'), ['R']);
  assert.deepStrictEqual(Visuals.badgeLetters('N'), ['N']);
  assert.strictEqual(Visuals.splitTag('XYZ'), null, 'неизвестный тег -> null');
  assert.strictEqual(Visuals.splitTag('MFRA'), null, '4 буквы — не тег');
  assert.strictEqual(Visuals.splitTag('Cow'), null, 'обычное слово — не тег');
  assert.strictEqual(Visuals.splitTag('Me'), null, 'двухбуквенник вне списка — не тег');
});

check('бейджи рендерятся DOM-элементами с фирменными классами', () => {
  const target = {
    children: [],
    appendChild(node) { this.children.push(node); }
  };
  Visuals.appendSegmented(target, 'NFR Cow ×3 и M Giraffe', { badges: true });
  const badges = target.children.filter((node) => node.className === 'vx-tag');
  assert.strictEqual(badges.length, 2, 'два тега найдено');
  const letters = badges.flatMap((tag) => tag.children.map((badge) => badge.className));
  assert.ok(letters.includes('vx-badge vx-neon'), 'N = зелёный класс');
  assert.ok(letters.includes('vx-badge vx-fly'), 'F = голубой класс');
  assert.ok(letters.includes('vx-badge vx-ride'), 'R = малиновый класс');
  assert.ok(letters.includes('vx-badge vx-mega'), 'M = фиолетовый класс');
});

check('×N оформляется отдельным элементом .vx-count', () => {
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  Visuals.appendSegmented(target, 'Crystal Egg ×6');
  const count = target.children.find((node) => node.className === 'vx-count');
  assert.ok(count, 'бейдж количества найден');
  assert.strictEqual(count.textContent, '×6');
});

/* ===== 2. Иконки и lookup ================================================ */

check('iconFor строит amvgg-ссылку как в сканере, для зелий — фолбэк', () => {
  const cow = Visuals.iconFor({ name: 'Cow' });
  assert.strictEqual(cow.url, 'https://amvgg.com/items/Cow.webp');
  assert.strictEqual(cow.fallback, null);
  const fly = Visuals.iconFor(flyPotion, { serverBase: 'http://localhost:3000' });
  assert.strictEqual(fly.url, 'https://amvgg.com/items/Fly-A-Pet%20Potion.webp');
  assert.strictEqual(fly.fallback, 'http://localhost:3000/api/item-icons/fly-potion.webp', 'фолбэк зелья');
  const ride = Visuals.iconFor(ridePotion, { serverBase: 'http://localhost:3000/' });
  assert.strictEqual(ride.fallback, 'http://localhost:3000/api/item-icons/ride-potion.webp', 'слэш не задваивается');
});

check('iconImg: onerror пробует фолбэк, затем скрывает картинку', () => {
  const img = Visuals.iconImg(Visuals.iconFor(flyPotion, { serverBase: '' }));
  assert.ok(img, 'img создан');
  assert.strictEqual(typeof img.onerror, 'function', 'onerror назначен');
  assert.strictEqual(img.style.display, undefined, 'изначально видима');
  img.onerror();
  assert.strictEqual(img.style.display, 'none', 'без фолбэка картинка скрыта');

  const img2 = Visuals.iconImg(Visuals.iconFor(flyPotion, { serverBase: 'http://127.0.0.1:3000' }));
  img2.onerror();
  assert.strictEqual(img2.src, 'http://127.0.0.1:3000/api/item-icons/fly-potion.webp', 'первая ошибка -> фолбэк');
  assert.strictEqual(img2.style.display, undefined, 'фолбэк ещё видим');
  img2.onerror();
  assert.strictEqual(img2.style.display, 'none', 'вторая ошибка -> скрыта');
});

check('appendSegmented ставит иконку перед известным предметом', () => {
  const lookup = Visuals.lookupFrom([byName.get('Crystal Egg')]);
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  Visuals.appendSegmented(target, 'Продаю Crystal Egg', { lookup });
  const img = target.children.find((node) => node.tagName === 'IMG');
  assert.ok(img, 'иконка появилась перед названием');
  assert.strictEqual(img.className, 'vx-item-icon');
  assert.strictEqual(img.src, 'https://amvgg.com/items/Crystal%20Egg.webp');
});

check('lookupFrom содержит канон и короткие алиасы зелий', () => {
  const map = Visuals.lookupFrom([flyPotion, ridePotion, byName.get('Crystal Egg')]);
  assert.ok(map.has('fly-a-pet potion'));
  assert.ok(map.has('fly potion'), 'короткий алиас Fly Potion');
  assert.ok(map.has('ride potion'), 'короткий алиас Ride Potion');
  assert.ok(map.has('crystal egg'));
  assert.strictEqual(map.get('fly potion'), flyPotion, 'алиас ведёт на канон');
});

check('appendSegmented: длинное имя матчится целиком, слова не дублируются', () => {
  const lookup = Visuals.lookupFrom([byName.get('Super Age-Up Potion'), byName.get('Cow')]);
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  Visuals.appendSegmented(target, 'Меняю Super Age-Up Potion на Cow', { lookup });
  const text = target.children.map((n) => n.textContent || '').join('|');
  assert.ok(text.includes('Super Age-Up Potion'), 'имя целиком одним элементом');
  assert.ok(text.includes('Cow'), 'второй предмет найден');
  assert.strictEqual(
    text.replace(/\|/g, '').replace(/\s+/g, ' ').trim(),
    'Меняю Super Age-Up Potion на Cow',
    'ни одно слово не потеряно и не задвоено'
  );
});

check('безопасность: пользовательский текст не становится HTML', () => {
  const evil = '<img src=x onerror=alert(1)> NFR <script>alert(1)</script>';
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  Visuals.appendSegmented(target, evil, { lookup: new Map() });
  for (const node of target.children) {
    assert.ok(node.tagName === undefined || node.tagName === 'SPAN', 'только SPAN-элементы');
  }
  const flat = target.children.map((n) => n.textContent || '').join('');
  assert.ok(flat.includes('<img src=x onerror=alert(1)>'), 'текст сохранён как текст');
  assert.ok(flat.includes('<script>'), 'скрипт остаётся строкой, не тегом');
  const img = target.children.find((node) => node.tagName === 'IMG');
  assert.ok(!img, 'пользовательский <img> не создал элемент');
});

check('app.js не использует innerHTML для текста сообщений', () => {
  assert.ok(!/innerHTML\s*=\s*[^;]*message\.text/.test(appJs), 'innerHTML на message.text запрещён');
  assert.ok(/VoxlyItemVisuals/.test(appJs), 'app.js использует item-visuals');
  assert.ok(/function chatLookup\(\)/.test(appJs), 'чаты берут lookup через chatLookup()');
});

/* ===== 3. Короткие имена и формат WFL-сообщения ========================== */

check('shortPotionName сжимает официальные названия', () => {
  assert.strictEqual(WFL.shortPotionName('Fly-A-Pet Potion'), 'Fly Potion');
  assert.strictEqual(WFL.shortPotionName('Ride-A-Pet Potion'), 'Ride Potion');
  assert.strictEqual(WFL.shortPotionName('Crystal Egg'), 'Crystal Egg');
  assert.strictEqual(WFL.shortPotionName('NFR Cow'), 'NFR Cow');
  assert.strictEqual(WFL.shortPotionName(''), '');
});

check('chatName применяет короткое имя и к петам с тегом', () => {
  assert.strictEqual(WFL.chatName(flyPotion, 'regular', 'noPot'), 'Fly Potion');
  assert.strictEqual(WFL.chatName(ridePotion, 'regular', 'noPot'), 'Ride Potion');
  const cow = byName.get('Cow');
  assert.strictEqual(WFL.chatName(cow, 'neon', 'fr'), 'NFR Cow');
});

check('поиск WFL находит и по официальному, и по короткому имени', () => {
  const flyHits = WFL.searchItems(db.items, 'Fly Potion').map((item) => item.name);
  const officialHits = WFL.searchItems(db.items, 'Fly-A-Pet Potion').map((item) => item.name);
  assert.strictEqual(flyHits[0], 'Fly-A-Pet Potion', 'короткий запрос ведёт на канон');
  assert.strictEqual(officialHits[0], 'Fly-A-Pet Potion', 'официальный запрос тоже работает');
  const rideHits = WFL.searchItems(db.items, 'Ride Potion').map((item) => item.name);
  assert.strictEqual(rideHits[0], 'Ride-A-Pet Potion', 'Ride Potion -> канон');
});

check('WFL-сообщение: без скобок, стрелка →, короткие имена', () => {
  const message = WFL.buildTradeMessage(['MFR Giraffe'], ['Fly Potion']);
  assert.strictEqual(message, 'WFL: Отдаю MFR Giraffe → Мне дают Fly Potion');
  const withCount = WFL.buildTradeMessage(['Crystal Egg ×6'], ['Ride Potion']);
  assert.strictEqual(withCount, 'WFL: Отдаю Crystal Egg ×6 → Мне дают Ride Potion');
});

check('wfl-ui рисует иконку в результатах поиска', () => {
  const wflUiJs = read('renderer/wfl-ui.js');
  assert.ok(/wfl-result-icon/.test(wflUiJs), 'иконка в списке результатов');
  assert.ok(/shortPotionName\(item\.name\)/.test(wflUiJs), 'короткое имя в результатах');
  assert.ok(/chatName\(item, group\.variant, group\.potion\)/.test(wflUiJs), 'короткое имя в сообщении сделки');
});

/* ===== 4. Сервер и ресурсы =============================================== */

check('CSP разрешает img-src amvgg.com', () => {
  assert.ok(/img-src[^"]*https:\/\/amvgg\.com/.test(html), 'CSP: https://amvgg.com в img-src');
});

check('index.html подключает item-visuals.js до wfl-ui.js', () => {
  const idxItem = html.indexOf('item-visuals.js');
  const idxUi = html.indexOf('wfl-ui.js');
  const idxCore = html.indexOf('wfl-core.js');
  assert.ok(idxCore !== -1 && idxItem !== -1 && idxUi !== -1, 'все скрипты на месте');
  assert.ok(idxCore < idxItem && idxItem < idxUi, 'порядок: wfl-core -> item-visuals -> wfl-ui');
});

check('сервер отдаёт заглушки иконок зелий', () => {
  assert.ok(/api\/item-icons\/:name/.test(serverJs), 'маршрут /api/item-icons/:name');
  assert.ok(/fly-potion\.webp/.test(serverJs), 'файл fly-potion.webp на месте');
  assert.ok(/ride-potion\.webp/.test(serverJs), 'файл ride-potion.webp на месте');
  assert.ok(fs.existsSync(path.join(ROOT, '..', 'server', 'data', 'fallback-icons', 'fly-potion.webp')), 'fly-potion.webp существует');
  assert.ok(fs.existsSync(path.join(ROOT, '..', 'server', 'data', 'fallback-icons', 'ride-potion.webp')), 'ride-potion.webp существует');
});

check('стили: бейджи 13px, иконки 18px, фирменные цвета', () => {
  const badgeRule = css.match(/\.vx-badge\s*\{([^}]*)\}/);
  assert.ok(badgeRule, '.vx-badge стилизован');
  assert.ok(/13px/.test(badgeRule[1]), 'размер 13×13');
  assert.ok(/font-size:\s*8px/.test(badgeRule[1]), 'шрифт 8px');
  assert.ok(/\.vx-badge\.vx-mega\s*\{[^}]*#9333ea/.test(css), 'M фиолетовый');
  assert.ok(/\.vx-badge\.vx-neon\s*\{[^}]*#16a34a/.test(css), 'N зелёный');
  assert.ok(/\.vx-badge\.vx-fly\s*\{[^}]*#0284c7/.test(css), 'F голубой');
  assert.ok(/\.vx-badge\.vx-ride\s*\{[^}]*#e11d48/.test(css), 'R малиновый');
  const iconRule = css.match(/\.vx-item-icon\s*\{([^}]*)\}/);
  assert.ok(iconRule, '.vx-item-icon стилизован');
  assert.ok(/18px/.test(iconRule[1]), 'иконка 18×18');
  assert.ok(/border-radius:\s*4px/.test(iconRule[1]), 'радиус 4px');
  assert.ok(/vertical-align:\s*middle/.test(iconRule[1]), 'vertical-align: middle');
  assert.ok(/margin-right:\s*3px/.test(iconRule[1]), 'отступ 3px');
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
