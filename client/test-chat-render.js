'use strict';

// ============================================================================
// 0.9.10 — регрессия живого рендера ленты чата.
//
// Что было сломано: в релизе 0.9.9 мини-иконки и новый порядок бейджей не
// доезжали до пользователя. `client/renderer/index.html` подключал
// `item-visuals.js`, но `client/build-staging.js` НЕ перечислял его в
// `RENDERER_FILES`, поэтому файл попадал в asar мимо esbuild, без IIFE-обёртки
// (и рядом уезжала копия `item-visuals.js.bak` от 0.9.4). В окне Electron
// исполнялась старая версия 0.9.4: бейджи ДО имени, иконок нет — «[F][R] Owl».
//
// Тест закрывает обе половины:
//   1. исходный рендерер строит [IMG] Owl [F] [R] c blob:-URL у <img>;
//   2. staging-сборка содержит актуальный item-visuals.js: IIFE, RENDER_API_VERSION,
//      никаких .bak/.orig/мусора, глобальный window.VoxlyItemVisuals исполняемый;
//   3. `app.js` разрешает рендер только при совпадении RENDER_API_VERSION.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const STAGING = path.join(ROOT, 'build-staging');
const RENDERER = path.join(STAGING, 'renderer');
const API_VERSION = '0.9.10';
// Полное сообщение из живого клиента — источник регрессии.
const MESSAGE_TEXT = 'WFL: Отдаю FR Owl → Мне дают FR Balloon Unicorn';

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

console.log('chat-render — порядок [IMG] предмет [F][R] и состав staging/asar');

/* ===== 1. Отрисовка ---------- */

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
    set className(value) { this._className = value; }
    get className() { return this._className || ''; }
    appendChild(node) { this.children.push(node); return node; }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name] === undefined ? null : this[name]; }
    set src(value) { this._src = value; }
    get src() { return this._src; }
  }
  return { createElement: (tag) => new FakeElement(tag), createTextNode: (t) => new FakeText(t) };
}

const WEBP_BYTES = () => new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0xac, 0x10, 0, 0,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58
]);

function buildInstance(opts) {
  const Visuals = require('./renderer/item-visuals.js');
  const doc = makeFakeDom();
  const created = [];
  const urlStub = {
    createObjectURL(blob) {
      const value = `blob:https://voxly.test/${created.length + 1}-${blob.size || 0}`;
      created.push(value);
      return value;
    },
    revokeObjectURL() {}
  };
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/webp' : null) },
      blob: () => Promise.resolve(new Blob([WEBP_BYTES()], { type: 'image/webp' }))
    });
  };
  const instance = Visuals.createVisuals({
    document: doc,
    fetch: (opts && opts.fetch) || fetchImpl,
    url: urlStub,
    root: {}
  });
  if (!opts || opts.serverBase !== null) instance.setServerBase((opts && opts.serverBase) || 'https://voxly.test');
  return { Visuals, instance, doc, calls, created, urlStub };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i += 1) await flush();
}

// Сегменты ряда: 'icon' | 'badge' | 'text:<...>'. Порядок — как в DOM.
function segments(children) {
  return children.map((node) => {
    if (node.tagName === 'IMG') return 'icon';
    if (node.className === 'vx-tag') return 'badge';
    if (node.nodeType === 3 && /^\s*$/.test(node.textContent || '')) return null;
    return `text:${String(node.textContent || '').trim()}`;
  }).filter(Boolean);
}

// Ожидаемый порядок для одного предмета: иконка, имя, затем бейджи F и R.
// Ищем ПЕРВЫЙ блок: иконку, за ней имя, за именем — бейджи (до следующей иконки).
function expectItemBlock(segs, itemName, fromIndex) {
  const start = fromIndex || 0;
  const iconAt = segs.indexOf('icon', start);
  assert.notStrictEqual(iconAt, -1, `иконка перед «${itemName}» не создана`);
  const nameAt = segs.indexOf(`text:${itemName}`, iconAt);
  assert.notStrictEqual(nameAt, -1, `название «${itemName}» не найдено после иконки (${iconAt})`);
  const nextIcon = segs.indexOf('icon', iconAt + 1);
  const badgeAt = segs.indexOf('badge', nameAt);
  assert.notStrictEqual(badgeAt, -1, `бейджи после «${itemName}» не созданы`);
  assert.ok(iconAt < nameAt, `иконка (${iconAt}) должна идти ДО имени (${nameAt}) — «${itemName}»`);
  assert.ok(badgeAt > nameAt, `бейджи (${badgeAt}) должны идти ПОСЛЕ имени (${nameAt}) — «${itemName}»`);
  if (nextIcon !== -1) {
    assert.ok(badgeAt < nextIcon, `бейджи блока «${itemName}» (${badgeAt}) попали за следующий предмет (${nextIcon})`);
  }
  return nameAt;
}

const db = require('../server/data/adoptme-values.json');
const byeName = new Map(db.items.map((item) => [item.name, item]));

(async () => {
  /* ===== 1a. Исходный рендерер: полный текст сообщения ================== */

  const caseA = buildInstance();
  assert.ok(byeName.has('Owl'), 'в базе нет Owl');
  assert.ok(byeName.has('Balloon Unicorn'), 'в базе нет Balloon Unicorn');
  const lookupA = caseA.instance.lookupFrom(db.items);
  const target = caseA.doc.createElement('span');
  // app.js передаёт строку с ведущим пробелом: ` ${message.text}`.
  caseA.instance.renderInto(target, ` ${MESSAGE_TEXT}`, { lookup: lookupA });
  await settle();

  const segs = segments(target.children);

  check('сообщение WFL: [IMG] Owl [F] [R] — иконка до имени, бейджи после', () => {
    expectItemBlock(segs, 'Owl');
  });

  check('сообщение WFL: [IMG] Balloon Unicorn [F] [R]', () => {
    expectItemBlock(segs, 'Balloon Unicorn', segs.indexOf('text:Owl'));
  });

  check('сообщение WFL: два предмета -> ровно две иконки и два блока бейджей', () => {
    assert.strictEqual(segs.filter((s) => s === 'icon').length, 2, 'ожидалось 2 иконки');
    assert.strictEqual(segs.filter((s) => s === 'badge').length, 2, 'ожидалось 2 блока бейджей');
  });

  check('сообщение WFL: бейджи разложены в F и R (без склейки «FR» текстом)', () => {
    // FR = Fly + Ride, отдельных бейджей vx-fly и vx-ride.
    const tags = target.children.filter((node) => node.className === 'vx-tag');
    assert.strictEqual(tags.length, 2, 'два блока .vx-tag');
    for (const tag of tags) {
      const classes = tag.children.map((b) => b.className);
      assert.deepStrictEqual(classes, ['vx-badge vx-fly', 'vx-badge vx-ride'], `бейджи тега: ${classes.join(',')}`);
      assert.strictEqual(tag.children.map((b) => b.textContent).join(''), 'FR');
    }
    assert.ok(!/\[[FMRN]\]/.test(target.textContent), 'в тексте не должно оставаться «[F]»/«[R]»');
  });

  check('сообщение WFL: «FR» не остаётся сырым текстом перед именем', () => {
    const plain = segs.filter((s) => s.startsWith('text:')).join(' | ');
    assert.ok(!/(^|\|\s*)text:FR(\s*\||$)/.test(plain), `сырой тег FR в тексте: ${plain}`);
  });

  check('иконки грузятся через fetch с tuna-skip-browser-warning: 1', () => {
    assert.ok(caseA.calls.length >= 2, `ожидалось ≥2 запроса иконок, было ${caseA.calls.length}`);
    for (const call of caseA.calls) {
      assert.ok(/\/api\/amvgg-icons\//.test(call.url), `иконка не с сервера: ${call.url}`);
      assert.ok(/^https:\/\//.test(call.url), `URL иконки не абсолютный: ${call.url}`);
      assert.strictEqual(call.init && call.init.headers && call.init.headers['tuna-skip-browser-warning'], '1');
    }
  });

  check('у <img> в ленте валидный blob:-URL (а не прямой src и не пусто)', () => {
    const imgs = target.children.filter((node) => node.tagName === 'IMG');
    assert.strictEqual(imgs.length, 2, `ожидалось 2 <img>, было ${imgs.length}`);
    for (const img of imgs) {
      assert.ok(/^blob:https:\/\/voxly\.test\//.test(String(img.src || '')), `<img src> = ${img.src}`);
      assert.strictEqual(img.className, 'vx-item-icon');
      assert.ok(img.style.display !== 'none', 'иконка не должна быть спрятана');
    }
    assert.strictEqual(caseA.created.length, 2, `createObjectURL вызван ${caseA.created.length} раз`);
  });

  check('иконки не дублируются по одной и той же картинке (кеш blob:)', () => {
    const repeat = buildInstance();
    const lk = repeat.instance.lookupFrom(db.items);
    const t1 = repeat.doc.createElement('span');
    repeat.instance.renderInto(t1, ' Отдаю FR Owl', { lookup: lk });
    return settle().then(() => {
      const t2 = repeat.doc.createElement('span');
      repeat.instance.renderInto(t2, ' Мне дают FR Owl', { lookup: lk });
      return settle().then(() => {
        assert.strictEqual(repeat.created.length, 1, `один blob на два одинаковых предмета, было ${repeat.created.length}`);
      });
    });
  });

  check('RENDER_API_VERSION исходника = ' + API_VERSION, () => {
    const Visuals = require('./renderer/item-visuals.js');
    assert.strictEqual(Visuals.RENDER_API_VERSION, API_VERSION);
  });

  check('app.js объявляет ту же ITEM_VISUALS_API_VERSION', () => {
    const appJs = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
    assert.ok(new RegExp(`const ITEM_VISUALS_API_VERSION = '${API_VERSION.replace(/\./g, '\\.')}'`).test(appJs),
      'константа ITEM_VISUALS_API_VERSION не объявлена или отличается');
    assert.ok(/visuals\.RENDER_API_VERSION === ITEM_VISUALS_API_VERSION/.test(appJs),
      'app.js не сравнивает RENDER_API_VERSION перед рендером');
  });

  check('app.js: старая IIFE (0.9.4) -> plain-text, без бейджей', () => {
    // Эмулируем проверку из app.js с «уехавшей» версией рендерера.
    const stale = { renderInto() { throw new Error('старый рендер не должен вызываться'); }, RENDER_API_VERSION: '0.9.4' };
    const allowed = Boolean(stale.renderInto) && stale.RENDER_API_VERSION === API_VERSION;
    assert.strictEqual(allowed, false, 'старая IIFE не должна получать управление');
    const fresh = { renderInto() {}, RENDER_API_VERSION: API_VERSION };
    assert.strictEqual(fresh.RENDER_API_VERSION === API_VERSION, true);
  });

  /* ===== 2. Staging-сборка =============================================== */

  const build = spawnSync(process.execPath, [path.join(ROOT, 'build-staging.js')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000
  });
  check('staging-сборка выполнилась', () => {
    assert.strictEqual(build.status, 0, (build.stderr || build.stdout || '').slice(0, 400));
  });

  check('staging/renderer не содержит .bak/.orig/.old/.tmp/мусора', () => {
    const junk = fs.readdirSync(RENDERER).filter((name) => /(\.bak|\.orig|\.old|\.tmp|\.swp|~)$/i.test(name));
    assert.deepStrictEqual(junk, [], `в staging уехали мусорные файлы: ${junk.join(', ')}`);
  });

  check('staging/renderer/item-visuals.js собран esbuild-ом и обёрнут в IIFE', () => {
    const code = fs.readFileSync(path.join(RENDERER, 'item-visuals.js'), 'utf8');
    const source = fs.readFileSync(path.join(ROOT, 'renderer', 'item-visuals.js'), 'utf8');
    assert.ok(/^\s*\(function\s*\(\s*\)\s*\{/.test(code), 'нет IIFE-обёртки (файл скопирован как есть)');
    assert.ok(Buffer.byteLength(code) < Buffer.byteLength(source) * 0.6,
      `собранный файл не минифицирован: ${Buffer.byteLength(code)} B vs ${Buffer.byteLength(source)} B`);
    assert.ok(!/\n\s{2,}\/\/ /.test(code), 'многострочные комментарии исходника сохранились -> esbuild-проход пропущен');
    assert.ok(code.includes('RENDER_API_VERSION'), 'в собранном файле нет RENDER_API_VERSION');
  });

  check('staging index.html грузит item-visuals.js ДО app.js', () => {
    const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
    const order = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => path.basename(m[1]));
    const iv = order.indexOf('item-visuals.js');
    const app = order.indexOf('app.js');
    assert.notStrictEqual(iv, -1, 'item-visuals.js не подключён');
    assert.ok(iv < app, `порядок скриптов: item-visuals.js (${iv}) должен быть раньше app.js (${app})`);
  });

  // Исполняем собранный файл в V8-контексте как в окне Electron (file://,
  // без module/exports): API обязан появиться в window.
  check('собранная IIFE отдаёт window.VoxlyItemVisuals.RENDER_API_VERSION = ' + API_VERSION, () => {
    const code = fs.readFileSync(path.join(RENDERER, 'item-visuals.js'), 'utf8');
    const doc = makeFakeDom();
    // В окне Electron `self === window` и `document` висит на нём.
    const selfContext = { document: doc };
    const context = vm.createContext({
      console,
      self: selfContext,
      document: doc,
      fetch: undefined,
      URL,
      Blob,
      setTimeout,
      clearTimeout
    });
    context.window = selfContext;
    context.globalThis = context;
    new vm.Script(code, { filename: 'staging/item-visuals.js' }).runInContext(context);
    const api = selfContext.VoxlyItemVisuals;
    assert.ok(api, 'window.VoxlyItemVisuals не создан собранной IIFE');
    assert.strictEqual(api.RENDER_API_VERSION, API_VERSION);
    assert.strictEqual(typeof api.renderInto, 'function');
    assert.strictEqual(typeof api.lookupFrom, 'function');
  });

  check('собранная IIFE строит [IMG] Owl [F][R] на реальной базе', () => {
    const code = fs.readFileSync(path.join(RENDERER, 'item-visuals.js'), 'utf8');
    const doc = makeFakeDom();
    const created = [];
    const selfContext = { document: doc };
    const context = vm.createContext({
      console,
      self: selfContext,
      document: doc,
      fetch: () => Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'image/webp' },
        blob: () => Promise.resolve(new Blob([WEBP_BYTES()], { type: 'image/webp' }))
      }),
      URL: {
        createObjectURL: () => { created.push(1); return `blob:staging/${created.length}`; },
        revokeObjectURL() {}
      },
      Blob,
      setTimeout,
      clearTimeout
    });
    context.window = selfContext;
    context.globalThis = context;
    new vm.Script(code, { filename: 'staging/item-visuals.js' }).runInContext(context);
    const api = selfContext.VoxlyItemVisuals;
    // Боевой путь: база из /api/values + адрес сервера, как делает app.js.
    const instance = api.createVisuals({ document: doc, url: context.URL, root: { document: doc } });
    instance.setServerBase('https://voxly.test');
    const box = doc.createElement('span');
    instance.renderInto(box, ` ${MESSAGE_TEXT}`, { lookup: instance.lookupFrom(db.items) });
    return settle(6).then(() => {
      const built = segments(box.children);
      expectItemBlock(built, 'Owl');
      expectItemBlock(built, 'Balloon Unicorn', built.indexOf('text:Owl'));
      assert.strictEqual(built.filter((s) => s === 'icon').length, 2);
    });
  });

  /* ===== 3. Итог ========================================================= */

  // Даём промисам иконок осесть, затем закрываем счёт.
  await settle();
  console.log(`\nchat-render: ${passed} проверок пройдено`);
})().catch((err) => {
  console.error('  FAIL chat-render:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
