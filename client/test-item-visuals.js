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
// 0.9.9: проверки могут быть async (иконки приходят из fetch) — учитываем
// упавший промис как FAIL, иначе тест «зелёный» при реальной ошибке.
const pending = [];
// 0.9.9: каждый check начинается с чистого кеша иконок — «догоняющие»
// загрузки предыдущих проверок не должны влиять на счётчики fetch следующей.
function check(name, fn) {
  Visuals.resetIconCache();
  const ok = () => {
    passed += 1;
    console.log(`  ok  ${name}`);
  };
  const fail = (err) => {
    console.error(`  FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      pending.push(result.then(ok, fail));
      return;
    }
    ok();
  } catch (err) {
    fail(err);
  }
}

// 0.9.9: каждый тест-кейс получает СВОЙ инстанс рендерера (createVisuals) со
// своим DOM-стабом, кешем blob:/URL и привязкой к fetch. Глобальное состояние
// (fetch/URL) больше не участвует — фоновые загрузки соседних кейсов не
// перебивают моки.
function makeFakeDom() {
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
    getAttribute(name) { return this[name] === undefined ? null : this[name]; }
    set src(value) { this._src = value; }
    get src() { return this._src; }
  }
  return {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text)
  };
}

const TUNA = 'tuna-skip-browser-warning';

// Байты картинки по-настоящему: signature проверяется в рендерере.
const WEBP_BYTES = () => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0xac, 0x10, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
const PNG_BYTES = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const HTML_BYTES = () => new Uint8Array(Buffer.from('<!DOCTYPE html><html><head><title>Требуется подтверждение</title></head></html>', 'utf8'));

/**
 * newCase({fetch, url, serverBase}) -> { Visuals, doc, calls, blobs, created }
 * Полностью изолированный мир: свой document, свой URL-стаб, свой fetch.
 * serverBase по умолчанию выключен (null) — запросы идут на прямые URL.
 */
function newCase(options) {
  const opts = options || {};
  const doc = makeFakeDom();
  const calls = [];
  const blobs = [];
  const created = [];
  const revoked = [];
  const url = opts.url || {
    createObjectURL(blob) {
      const value = `blob:case/${created.length + 1}`;
      created.push(value);
      blobs.push(blob);
      return value;
    },
    revokeObjectURL(value) { revoked.push(value); }
  };
  const fetchImpl = !('fetch' in opts)
    ? (url_, init) => {
      calls.push({ url: url_, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/webp' : null) },
        blob: () => Promise.resolve(new Blob([WEBP_BYTES()], { type: 'image/webp' }))
      });
    }
    : opts.fetch;  // 'fetch' in opts && undefined -> прямые src без сети
  const instance = Visuals.createVisuals({ document: doc, fetch: fetchImpl, url, root: {} });
  instance.setIndex(null);
  if (opts.serverBase !== null) instance.setServerBase(opts.serverBase || 'https://voxly.test');
  return { Visuals: instance, doc, calls, blobs, created, revoked };
}

// Дожидаемся всех микротасков/промисов кейса перед выходом из него.
const flush = () => new Promise((resolve) => setImmediate(resolve));
async function settle(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) await flush();
}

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
  const target = { children: [], appendChild(node) { this.children.push(node); } };
  const c = newCase({ serverBase: null });
  c.Visuals.appendSegmented(target, 'NFR Cow ×3 и M Giraffe', { badges: true });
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
  const c = newCase({ serverBase: null });
  c.Visuals.appendSegmented(target, 'Crystal Egg ×6');
  const count = target.children.find((node) => node.className === 'vx-count');
  assert.ok(count, 'бейдж количества найден');
  assert.strictEqual(count.textContent, '×6');
});
/* ===== 2. Иконки и lookup ================================================ */

// 0.9.7: рендерер грузится через loadFile() → origin = file://, поэтому
// любой относительный «/api/...» ломается. Все URL иконок — абсолютные.
const SERVER = 'https://voxly.test';

check('0.9.7: iconFor отдаёт абсолютный URL копии на сервере + два фолбэка', () => {
  const c = newCase({ serverBase: null });
  const v = c.Visuals;
  const cow = v.iconFor({ name: 'Cow' }, { serverBase: SERVER });
  assert.strictEqual(cow.url, `${SERVER}/api/amvgg-icons/Cow.webp`, 'основной путь — копия на сервере');
  assert.ok(/^https:\/\//.test(cow.url), 'URL абсолютный, а не относительный');
  assert.strictEqual(cow.fallback, 'https://amvgg.com/items/Cow.webp', 'прямой amvgg — второй шаг');
  assert.strictEqual(cow.fallback2, null, 'заглушка только у зелий');
  const fly = v.iconFor(flyPotion, { serverBase: 'http://localhost:3000' });
  assert.strictEqual(fly.url, 'http://localhost:3000/api/amvgg-icons/Fly-A-Pet%20Potion.webp');
  assert.strictEqual(fly.fallback, 'https://amvgg.com/items/Fly-A-Pet%20Potion.webp');
  assert.strictEqual(fly.fallback2, 'http://localhost:3000/api/item-icons/fly-potion.webp', 'заглушка зелья');
  const ride = v.iconFor(ridePotion, { serverBase: 'http://localhost:3000/' });
  assert.strictEqual(ride.url, 'http://localhost:3000/api/amvgg-icons/Ride-A-Pet%20Potion.webp', 'слэш не задваивается');
  assert.strictEqual(ride.fallback2, 'http://localhost:3000/api/item-icons/ride-potion.webp');
});
check('0.9.7: без сервера URL уходит на прямой amvgg, а не в file:///C:/api', () => {
  const icon = newCase({ serverBase: null }).Visuals.iconFor({ name: 'Cow' }, { serverBase: '' });
  assert.strictEqual(icon.url, 'https://amvgg.com/items/Cow.webp', 'нет базы -> прямой amvgg');
  assert.strictEqual(icon.fallback, null, 'дубль-шаг не нужен');
  assert.ok(!/^\/api\//.test(icon.url), 'относительного пути нет никогда');
  assert.ok(!/^file:/.test(icon.url), 'file:// не появляется');
});
check('0.9.7: setServerBase подхватывает chatAPI.getServerUrl и кэширует', () => {
  // 0.9.9: chatAPI приходит через root фабрики, а не глобальный __setRoot.
  const instance = Visuals.createVisuals({
    document: makeFakeDom(),
    fetch: undefined,
    url: null,
    root: { chatAPI: { getServerUrl: () => 'https://tunnel.example/' } }
  });
  assert.strictEqual(instance.setServerBase(null), null, 'сброс кэша');
  assert.strictEqual(instance.getItemIconUrl({ name: 'Safari Egg' }), 'https://tunnel.example/api/amvgg-icons/Safari%20Egg.webp');
  assert.strictEqual(instance.setServerBase('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.strictEqual(instance.getItemIconUrl({ name: 'Frost Dragon' }), 'http://127.0.0.1:3000/api/amvgg-icons/Frost%20Dragon.webp');
  assert.strictEqual(instance.setServerBase('not-a-url'), null, 'мусор сбрасывает базу');
});

check('0.9.6: applyIconToImg ведёт цепочку копия -> amvgg -> заглушка -> скрыть', () => {
  // fetch недоступен → синхронная цепочка src (старое поведение без сети).
  const c = newCase({ fetch: undefined, serverBase: null });
  const icon = c.Visuals.iconFor(flyPotion, { serverBase: 'http://127.0.0.1:3000' });
  const img = { style: {}, dataset: {} };
  c.Visuals.applyIconToImg(img, icon);
  assert.strictEqual(img.src, 'http://127.0.0.1:3000/api/amvgg-icons/Fly-A-Pet%20Potion.webp', 'старт с копии');
  img.onerror();
  assert.strictEqual(img.src, 'https://amvgg.com/items/Fly-A-Pet%20Potion.webp', 'второй шаг — amvgg');
  img.onerror();
  assert.strictEqual(img.src, 'http://127.0.0.1:3000/api/item-icons/fly-potion.webp', 'третий шаг — заглушка');
  img.onerror();
  assert.strictEqual(img.style.display, 'none', 'после всех шагов скрыта');
});
check('iconImg: onerror пробует фолбэк, затем скрывает картинку', () => {
  const c = newCase({ fetch: undefined, serverBase: null });
  const img = c.Visuals.iconImg(c.Visuals.iconFor(flyPotion, { serverBase: '' }));
  assert.ok(img, 'img создан');
  assert.strictEqual(typeof img.onerror, 'function', 'onerror назначен');
  assert.strictEqual(img.style.display, undefined, 'изначально видима');
  assert.strictEqual(img.src, 'https://amvgg.com/items/Fly-A-Pet%20Potion.webp', 'без сервера сразу amvgg');
  assert.ok(!/^\/api\//.test(img.src), 'относительного /api нет');
  img.onerror();
  assert.strictEqual(img.style.display, 'none', 'без заглушки картинка скрыта');

  const img2 = c.Visuals.iconImg(c.Visuals.iconFor(flyPotion, { serverBase: 'http://127.0.0.1:3000' }));
  img2.onerror();
  img2.onerror();
  assert.strictEqual(img2.src, 'http://127.0.0.1:3000/api/item-icons/fly-potion.webp', 'третий шаг — заглушка зелья');
  img2.onerror();
  assert.strictEqual(img2.style.display, 'none', 'вторая ошибка -> скрыта');
});
check('0.9.8: иконка чата НЕ ленивая (lazy в скрытом окне не грузится)', async () => {
  const c = newCase({ serverBase: SERVER });
  const img = c.Visuals.iconImg(c.Visuals.iconFor({ name: 'Owl', category: 'pet' }));
  await settle();
  assert.ok(img, 'img создан');
  assert.notStrictEqual(img.loading, 'lazy', 'loading="lazy" ломал загрузку в скрытом окне');
  assert.strictEqual(img.loading, 'eager', 'грузим сразу');
  assert.strictEqual(img.decoding, 'async', 'декодирование не блокирует');
  assert.ok(/^blob:/.test(img.src), `Owl -> ${img.src}`);
});
check('appendSegmented ставит иконку перед известным предметом', async () => {
  const c = newCase({ serverBase: SERVER });
  const lookup = c.Visuals.lookupFrom([byName.get('Crystal Egg')]);
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  c.Visuals.appendSegmented(target, 'Продаю Crystal Egg', { lookup });
  await settle();
  const img = target.children.find((node) => node.tagName === 'IMG');
  assert.ok(img, 'иконка появилась перед названием');
  assert.strictEqual(img.className, 'vx-item-icon');
  assert.strictEqual(img.getAttribute('data-icon-url'), `${SERVER}/api/amvgg-icons/Crystal%20Egg.webp`);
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
  const c = newCase({ fetch: undefined, serverBase: null });
  const lookup = c.Visuals.lookupFrom([byName.get('Super Age-Up Potion'), byName.get('Cow')]);
  const target = { children: [], appendChild(n) { this.children.push(n); } };
  c.Visuals.appendSegmented(target, 'Меняю Super Age-Up Potion на Cow', { lookup });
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
  const c = newCase({ fetch: undefined, serverBase: null });
  c.Visuals.appendSegmented(target, evil, { lookup: new Map() });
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

check('WFL-сообщение: без префикса, без скобок, стрелка →, короткие имена', () => {
  const message = WFL.buildTradeMessage(['MFR Giraffe'], ['Fly Potion']);
  assert.strictEqual(message, 'Отдаю MFR Giraffe → Мне дают Fly Potion');
  assert.ok(!/^WFL:/.test(message), '0.9.12: префикс «WFL:» больше не добавляется');
  const withCount = WFL.buildTradeMessage(['Crystal Egg ×6'], ['Ride Potion']);
  assert.strictEqual(withCount, 'Отдаю Crystal Egg ×6 → Мне дают Ride Potion');
});

check('wfl-ui рисует иконку в результатах поиска', () => {
  const wflUiJs = read('renderer/wfl-ui.js');
  assert.ok(/wfl-result-icon/.test(wflUiJs), 'иконка в списке результатов');
  assert.ok(/shortPotionName\(item\.name\)/.test(wflUiJs), 'короткое имя в результатах');
  assert.ok(/chatName\(item, group\.variant, group\.potion\)/.test(wflUiJs), 'короткое имя в сообщении сделки');
});

/* ===== 4. Сервер и ресурсы =============================================== */

check('CSP разрешает картинки с сервера и amvgg (0.9.7)', () => {
  const meta = html.match(/Content-Security-Policy" content="([^"]*)"/);
  assert.ok(meta, 'мета-тег CSP найден');
  const imgSrc = (meta[1].match(/img-src([^;]*)/) || [])[1] || '';
  assert.ok(/\bdata:/.test(imgSrc), 'data: разрешён');
  assert.ok(/\bhttps:/.test(imgSrc), 'https: разрешён (туннель/сервер)');
  assert.ok(/http:\/\/localhost:\*/.test(imgSrc), 'http://localhost:* разрешён');
  assert.ok(/http:\/\/127\.0\.0\.1:\*/.test(imgSrc), 'http://127.0.0.1:* разрешён');
  assert.ok(/'self'/.test(imgSrc), 'self разрешён');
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

/* ===== 5. 0.9.5: гарантированные иконки в чате и в списках сторон ========= */

// 0.9.5: рендер «как в чате» — app.js вызывает renderInto(text, ' '+message.text).
// 0.9.7: рендерер на file:// — база сервера обязана быть задана, иначе URL
// уходит на прямой amvgg. Чат рисуем с настоящей базой.
const chatTarget = (text, lookup, c) => {
  const target = { children: [], appendChild(n) { this.children.push(n); return n; } };
  const inst = (c && c.Visuals) || newCase({ fetch: undefined, serverBase: SERVER }).Visuals;
  inst.renderInto(target, ` ${text}`, { lookup });
  return target;
};

check('0.9.6: getItemIconUrl — единый источник для пикера, чипов и чата', async () => {
  const lookup = Visuals.lookupFrom([byName.get('Crystal Egg'), byName.get('Balloon Unicorn'), flyPotion]);
  const crystal = byName.get('Crystal Egg');
  const balloon = byName.get('Balloon Unicorn');
  const expectedCrystal = `${SERVER}/api/amvgg-icons/Crystal%20Egg.webp`;
  const expectedBalloon = `${SERVER}/api/amvgg-icons/Balloon%20Unicorn.webp`;

  assert.strictEqual(Visuals.getItemIconUrl(crystal, { serverBase: SERVER }), expectedCrystal);
  assert.strictEqual(Visuals.getItemIconUrl(balloon, { serverBase: SERVER }), expectedBalloon);
  assert.strictEqual(Visuals.getItemIconUrl(null, { serverBase: SERVER }), null);
  assert.strictEqual(Visuals.getItemIconUrl({}, { serverBase: SERVER }), null);

  // Чат: renderInto на живом сообщении из скриншота v0.9.5.
  const text = 'WFL: Отдаю Crystal Egg ×2 → Мне дают FR Balloon Unicorn';
  const target = chatTarget(text, lookup);
  await flush();
  const imgs = target.children.filter((node) => node.tagName === 'IMG');
  assert.strictEqual(imgs.length, 2, 'две иконки: Crystal Egg и Balloon Unicorn');
  const srcs = imgs.map((img) => img.src);
  assert.deepStrictEqual(srcs, [expectedCrystal, expectedBalloon], 'src совпадает с getItemIconUrl');

  // Пикер поиска берёт iconFor(item).url — он обязан совпадать с чатом.
  for (const item of [crystal, balloon]) {
    assert.strictEqual(
      Visuals.iconFor(item, { serverBase: SERVER }).url,
      Visuals.getItemIconUrl(item, { serverBase: SERVER }),
      'пикер и чат — один URL'
    );
  }
  for (const src of srcs) {
    assert.ok(src && src !== '' && /\.webp$/.test(src), `${src}: src непустой и валидный`);
  }
  // Бейджи F и R при этом остаются цветными.
  const badges = target.children
    .filter((node) => node.className === 'vx-tag')
    .flatMap((tag) => tag.children.map((badge) => badge.textContent));
  assert.deepStrictEqual(badges, ['F', 'R']);
});

check('0.9.5: чат рисует <img> с валидным src для Pelican/Pink Egg/Crystal Egg ×18/Fly Potion', async () => {
  const lookup = Visuals.lookupFrom(db.items);
  const cases = [
    ['Pelican', `${SERVER}/api/amvgg-icons/Pelican.webp`],
    ['Pink Egg', `${SERVER}/api/amvgg-icons/Pink%20Egg.webp`],
    ['Crystal Egg ×18', `${SERVER}/api/amvgg-icons/Crystal%20Egg.webp`],
    ['Fly Potion', `${SERVER}/api/amvgg-icons/Fly-A-Pet%20Potion.webp`],
    ['Ride Potion', `${SERVER}/api/amvgg-icons/Ride-A-Pet%20Potion.webp`]
  ];
  for (const [text, expected] of cases) {
    const target = chatTarget(text, lookup);
    await settle();
    const img = target.children.find((node) => node.tagName === 'IMG');
    assert.ok(img, `${text}: иконка создана`);
    assert.strictEqual(img.src, expected, `${text}: src верный`);
    assert.ok(/^https?:\/\/\S+\/api\/amvgg-icons\/.+\.webp$/.test(img.src), `${text}: src — абсолютный URL копии`);
  }
});

check('0.9.5: MFR Giraffe -> иконка + три бейджа M, F, R', async () => {
  const target = chatTarget('MFR Giraffe', Visuals.lookupFrom(db.items));
  await flush();
  const img = target.children.find((node) => node.tagName === 'IMG');
  assert.ok(img && img.src === `${SERVER}/api/amvgg-icons/Giraffe.webp`, 'иконка Giraffe');
  const tag = target.children.find((node) => node.className === 'vx-tag');
  assert.ok(tag, 'тег найден');
  assert.deepStrictEqual(tag.children.map((b) => b.textContent), ['M', 'F', 'R'], 'ровно M, F, R');
  assert.deepStrictEqual(
    tag.children.map((b) => b.className),
    ['vx-badge vx-mega', 'vx-badge vx-fly', 'vx-badge vx-ride'],
    'цветные классы бейджей'
  );
});

check('0.9.5: имена ищутся без учёта регистра и без суффикса ×N', () => {
  const lookup = Visuals.lookupFrom(db.items);
  assert.strictEqual(Visuals.normalizeKey('Crystal Egg ×18'), 'crystal egg');
  assert.strictEqual(Visuals.normalizeKey('  CRYSTAL   EGG  '), 'crystal egg');
  for (const name of ['CRYSTAL EGG', 'crystal egg ×18', 'PELICAN', 'fly potion']) {
    const icon = Visuals.iconForName(name, lookup);
    assert.ok(icon && /\.webp$/.test(icon.url), `${name}: иконка найдена`);
  }
  Visuals.setServerBase(SERVER);
  try {
    assert.strictEqual(Visuals.iconForName('Crystal Egg ×18', lookup).url, `${SERVER}/api/amvgg-icons/Crystal%20Egg.webp`);
  } finally {
    Visuals.setServerBase(null);
  }
});

check('0.9.5: текст сообщения не ломается (пробел перед ×N сохранён)', () => {
  const c = newCase({ fetch: undefined, serverBase: null });
  const lookup = c.Visuals.lookupFrom(db.items);
  // 0.9.10: бейджи теперь идут ПОСЛЕ имени предмета, поэтому текстовый слепок
  // сообщения — «MFR Giraffe» -> «GiraffeMFR». Проверяем, что слова и пробелы
  // не разъезжаются, а не старый порядок тегов.
  const plain = (text) => chatTarget(text, lookup, c).children
    .map((node) => node.textContent || '')
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  assert.strictEqual(plain('Crystal Egg ×18'), 'Crystal Egg ×18');
  assert.strictEqual(plain('WFL: Отдаю MFR Giraffe → Мне дают Fly Potion'), 'WFL: Отдаю GiraffeMFR → Мне дают Fly Potion');
  assert.strictEqual(plain('Pelican'), 'Pelican');
});
check('0.9.5: повторный renderInto не теряет иконки (options не сбрасываются)', () => {
  const c = newCase({ serverBase: null });
  const opts = { lookup: c.Visuals.lookupFrom(db.items) };
  const target = { children: [], appendChild(n) { this.children.push(n); return n; } };
  c.Visuals.renderInto(target, ' Fly Potion', opts);
  target.children.length = 0;
  c.Visuals.renderInto(target, ' Fly Potion', opts);
  assert.strictEqual(target.children.filter((n) => n.tagName === 'IMG').length, 1, 'одна иконка');
});
check('0.9.5/0.9.44: каталог грузится при init, а не при открытии вкладки', () => {
  const wflUiJs = read('renderer/wfl-ui.js');
  // init() — единственная точка первой загрузки; activate() базу не грузит.
  // 0.9.44: первый вызов идёт с force (обходит 5-минутный троттлинг), плюс
  // включается 30-минутный фоновый таймер.
  assert.ok(/function init\([\s\S]*?renderAll\(\);\s*\n\s*loadValues\(\{ force: true \}\);\s*\n\s*startValuesRefresh\(\)/.test(wflUiJs),
    'init() грузит базу с force и запускает фоновое обновление');
  assert.ok(!/activate:\s*\(\)\s*=>\s*\{[^}]*loadValues/.test(wflUiJs), "activate() не грузит базу повторно");
  const calls = (wflUiJs.match(/loadValues\(/g) || []).length;
  assert.strictEqual(calls, 3, 'три обращения: объявление, вызов в init и вызов из таймера');
  assert.ok(wflUiJs.includes('const VALUES_REFRESH_MS = 30 * 60 * 1000;'), 'фоновое обновление раз в 30 минут');
  assert.ok(wflUiJs.includes('const MIN_REFETCH_MS = 5 * 60 * 1000;'), 'троттлинг запросов не чаще раза в 5 минут');
});
check('0.9.5: app.js перерисовывает чат, когда база пришла (onReady)', () => {
  assert.ok(/onReady/.test(appJs), 'app.js передаёт onReady в WFLUI.init');
  assert.ok(/chatLookupSource\s*=\s*null/.test(appJs), 'кэш lookup сбрасывается');
  assert.ok(/onReady/.test(read('renderer/wfl-ui.js')), 'wfl-ui вызывает onReady после applyPayload');
  const readyIdx = read('renderer/wfl-ui.js').indexOf('state.onReady(state.items)');
  const renderIdx = read('renderer/wfl-ui.js').indexOf('renderAll();', readyIdx);
  assert.ok(readyIdx !== -1 && renderIdx > readyIdx, 'onReady до renderAll (чат обновляется первым)');
});

check('0.9.5: строка сделки имеет иконку, бейджи и короткое имя', () => {
  const wflUiJs = read('renderer/wfl-ui.js');
  assert.ok(/appendChipIcon\(head, item\)/.test(wflUiJs), 'иконка в строке стороны');
  assert.ok(/wfl-chip-icon/.test(wflUiJs), 'класс .wfl-chip-icon');
  assert.ok(/appendChipIcon\(head, item\)[\s\S]{0,1200}appendTags\(head, item/.test(wflUiJs), 'иконка перед бейджами');
  // 0.9.23: чип стал компактной карточкой — название вынесено в title, в самой
  // карточке идут иконка, счётчик ×N, бейджи M/N/F/R и цена.
  assert.ok(
    /chip\.title = fullName;/.test(wflUiJs),
    'порядок 0.9.24: полное название в title карточки'
  );
  assert.ok(
    /appendChipIcon\(head, item\)[\s\S]{0,1200}appendTags\(head, item/.test(wflUiJs),
    'порядок 0.9.24: иконка перед бейджами'
  );
  assert.ok(
    !/appendChipIcon\(head, item\)\s*\r?\n\s*appendTags\(head, item/.test(wflUiJs),
    'бейджи больше не стоят перед названием'
  );
  const chipIcon = css.match(/(?:^|\n)\.wfl-chip-icon\s*\{([^}]*)\}/);
  assert.ok(chipIcon, '.wfl-chip-icon стилизован');
  assert.ok(/width:\s*18px/.test(chipIcon[1]) && /height:\s*18px/.test(chipIcon[1]), 'иконка 18×18 по умолчанию');
  // 0.9.26: вертикальный список на 26 px строки — иконка 16×16.
  const cardIcon = css.match(/(?:^|\n)\.wfl-chip \.wfl-chip-icon\s*\{([^}]*)\}/);
  assert.ok(cardIcon, '.wfl-chip .wfl-chip-icon стилизован для строки списка');
  assert.ok(/width:\s*16px/.test(cardIcon[1]) && /height:\s*16px/.test(cardIcon[1]), 'иконка строки 16×16');
  assert.ok(/object-fit:\s*contain/.test(chipIcon[1]), 'не искажается');
  assert.ok(/flex-shrink:\s*0/.test(chipIcon[1]), 'не сжимается при длинном имени');
  assert.ok(/text-overflow:\s*ellipsis/.test(css.match(/\.wfl-chip-name\s*\{([^}]*)\}/)[1]), 'имя обрезается ellipsis');
});

check('0.9.5: плейсхолдер общего трейд-чата сокращён', () => {
  assert.ok(/trade:\s*'Кого меняете или ищете\? \(только трейды\)'/.test(appJs), 'новый текст плейсхолдера');
  assert.ok(!/Напишите, кого меняете/.test(appJs), 'старый длинный текст удалён');
});

// 0.9.9: Tuna.am отвечает на браузерный запрос <img> HTML-заглушкой
// «Требуется подтверждение» (Content-Type: text/html). Проверено curl'ом на
// живом туннеле: без заголовка -> 200 text/html 4112 B, с
// tuna-skip-browser-warning -> 200 image/webp 4276 B. Поэтому иконка грузится
// fetch'ем с заголовком, а в <img> попадает blob:-URL.
check('0.9.9: иконка грузится fetch(blob:), а не прямым src <img>', async () => {
  const url = 'https://voxly.test/api/amvgg-icons/Giraffe.webp';
  const c = newCase({ serverBase: 'https://voxly.test' });
  const img = c.Visuals.iconImg(c.Visuals.iconFor({ name: 'Giraffe', category: 'pet' }));
  await settle();

  assert.strictEqual(c.calls.length, 1, 'ровно один fetch на иконку');
  assert.strictEqual(c.calls[0].url, url, 'тот же URL копии');
  assert.strictEqual(c.calls[0].init.headers[TUNA], '1', 'заголовок tuna-skip-browser-warning: 1');
  assert.ok(/^blob:/.test(img.src), `src — blob:-URL, а не сетевой src (${img.src})`);
  assert.strictEqual(img.getAttribute('data-icon-url'), url, 'исходный URL сохранён для отладки');
  assert.strictEqual(c.blobs[0].type, 'image/webp', 'в blob: попали байты картинки');

  // Дедупликация: вторая иконка того же предмета не ходит в сеть.
  const img2 = c.Visuals.iconImg(c.Visuals.iconFor({ name: 'Giraffe', category: 'pet' }));
  await settle();
  assert.strictEqual(c.calls.length, 1, 'повторная иконка берётся из кеша');
  assert.strictEqual(img2.src, img.src, 'кеш отдаёт тот же blob:-URL');
});
check('0.9.9: HTML-заглушка Tuna не попадает в <img> (ни blob:, ни картинка)', async () => {
  const htmlFetch = (u, init) => {
    callsNoop.push(u);
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      blob: () => Promise.resolve(new Blob([HTML_BYTES()], { type: 'text/html' }))
    });
  };
  const callsNoop = [];
  const c = newCase({ serverBase: 'https://voxly.test', fetch: htmlFetch });
  const img = c.Visuals.iconImg(c.Visuals.iconFor({ name: 'Cryptid', category: 'pet' }));
  await settle();

  assert.strictEqual(c.created.length, 0, 'blob:-URL для HTML-заглушки не создаётся');
  assert.strictEqual(img.__iconHidden, true, 'иконка спрятана — заглушка не показана');
  assert.strictEqual(callsNoop.length >= 1, true, 'попытка загрузки была');
});

check('0.9.9: PNG и WebP принимаются, HTML/мусор — нет', () => {
  const c = newCase({ serverBase: null });
  const v = c.Visuals;
  const latin1 = (bytes) => Array.from(bytes).map((b) => String.fromCharCode(b)).join('');
  assert.strictEqual(v.looksLikeImage(latin1(WEBP_BYTES())), true, 'RIFF/WEBP — картинка');
  assert.strictEqual(v.looksLikeImage(latin1(PNG_BYTES())), true, 'PNG — картинка');
  assert.strictEqual(v.looksLikeImage(latin1(HTML_BYTES())), false, 'HTML — не картинка');
  assert.strictEqual(v.looksLikeHtml(latin1(HTML_BYTES().slice(0, 20))), true, 'doctype — заглушка');
  assert.strictEqual(v.looksLikeHtml(latin1(WEBP_BYTES())), false, 'webp — не заглушка');
});
check('0.9.9: looksLikeImage отличает WebP от HTML-заглушки', () => {
  assert.strictEqual(Visuals.looksLikeImage('RIFF\xac\x10\0\0WEBPVP8X'), true, 'RIFF/WEBP — картинка');
  assert.strictEqual(Visuals.looksLikeImage('<html><head><title>x</title>'), false, 'HTML — не картинка');
  assert.strictEqual(Visuals.looksLikeHtml('<!DOCTYPE html><html>'), true, 'doctype — заглушка');
  assert.strictEqual(Visuals.looksLikeHtml('RIFF\xac\x10\0\0WEBPVP8X'), false, 'webp — не заглушка');
});

check('0.9.9: CSP разрешает blob: (иконки приходят из fetch)', () => {
  const meta = html.match(/Content-Security-Policy" content="([^"]*)"/);
  const imgSrc = (meta[1].match(/img-src([^;]*)/) || [])[1] || '';
  assert.ok(/\bblob:/.test(imgSrc), 'img-src содержит blob:');
});

check('0.9.9: чат — иконка, название, затем бейджи M/F/R', async () => {
  const c = newCase({ serverBase: SERVER });
  const lookup = c.Visuals.lookupFrom(db.items);
  c.Visuals.setIndex(lookup);
  const target = chatTarget('WFL: Отдаю FR Giraffe → Мне дают R Cryptid', lookup, c);
  await settle();
  // 0.9.10: бейджи стоят ПОСЛЕ названия («иконка → название → [F][R]»), а не
  // перед ним. Именно прежний порядок («tags» первыми) видел пользователь в
  // релизе 0.9.9: в asar уезжала IIFE от 0.9.4 и перехватывала токены FR/R.
  const order = target.children
    .filter((node) => node.tagName === 'IMG'
      || /\bvx-item\b/.test(String(node.className || ''))
      || node.className === 'vx-tag')
    .map((node) => (node.tagName === 'IMG' ? 'icon' : (node.className === 'vx-tag' ? 'tags' : node.textContent)));
  assert.deepStrictEqual(order, ['icon', 'Giraffe', 'tags', 'icon', 'Cryptid', 'tags'], `порядок: ${order.join(' -> ')}`);
  // Ключевое требование 0.9.10: иконка идёт ПЕРЕД названием, бейджи — сразу ПОСЛЕ.
  for (let k = 0; k < order.length; k += 1) {
    if (order[k] === 'Giraffe' || order[k] === 'Cryptid') {
      assert.strictEqual(order[k - 1], 'icon', `${order[k]}: иконка стоит перед названием`);
      assert.strictEqual(order[k + 1], 'tags', `${order[k]}: бейджи стоят после названия`);
    }
  }
  const tags = target.children.filter((node) => node.className === 'vx-tag');
  assert.deepStrictEqual(tags[0].children.map((b) => b.textContent), ['F', 'R'], 'FR найден');
  assert.deepStrictEqual(tags[1].children.map((b) => b.textContent), ['R'], 'R найден');
});

check('0.9.9: серверный прокси не кеширует HTML вместо картинки', () => {
  const proxy = require('../server/itemIconProxy.js');
  assert.strictEqual(proxy.looksLikeImageBuffer(Buffer.from('RIFF\xac\x10\0\0WEBPVP8X', 'latin1')), true, 'webp');
  assert.strictEqual(proxy.looksLikeImageBuffer(Buffer.from('<html><head><title>Т</title>', 'utf8')), false, 'HTML');
  assert.strictEqual(proxy.looksLikeImageBuffer(Buffer.alloc(0)), false, 'пусто');
  const proxyJs = read('../server/itemIconProxy.js');
  assert.ok(/not an image/.test(proxyJs), 'скачивание отклоняет не-картинки');
});

Promise.all(pending).then(() => {
  console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
});
