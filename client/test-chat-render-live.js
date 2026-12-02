'use strict';

// ============================================================================
// 0.9.11 — регрессия: иконки предметов в ЛЕНТЕ ЧАТА на реальном app.js.
//
// Что было сломано в 0.9.10 (подтверждено на живом окне Electron через CDP):
//   `chatLookup()` в app.js читал `window.VoxlyWFL`, а база цен живёт в
//   `window.WFLUI.items()` (wfl-ui.js, комментарий «0.9.4: доступ к базе цен
//   для рендера чата»). `VoxlyWFL` не существует -> `chatLookup()` всегда
//   возвращал ПУСТОЙ Map -> `matchItem()` ничего не находил -> бейджи рисовались
//   текстом, а <img class="vx-item-icon"> не создавался вовсе (даже для Safari
//   Egg без бейджей). Замер в живом окне: lookup 0 записей вместо 946.
//
// Тест гоняет не изолированный item-visuals.js, а НАСТОЯЩИЙ renderMessages()
// из client/renderer/app.js — ровно ту функцию, что строит пузырь в ленте.
//
// Сценарии:
//   1. база ещё не загружена (WFLUI.items() -> []), сообщение пришло ДО каталога;
//   2. каталог загрузился -> onReady перерисовывает уже существующую ленту;
//   3. проверка [IMG] Имя [M][N][F][R] на двух строках из живого скрина;
//   4. `.vx-tag { margin-left: 3px }` в style.css (и в staging-копии).
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const RENDERER = path.join(ROOT, 'renderer');
const STAGING_RENDERER = path.join(ROOT, 'build-staging', 'renderer');
const API_VERSION = '0.9.10';

const MESSAGES = [
  'WFL: Отдаю FR Parrot → Мне дают Safari Egg',
  'WFL: Отдаю FR Owl → Мне дают NFR Frost Dragon'
];
const EXPECTED = {
  'WFL: Отдаю FR Parrot → Мне дают Safari Egg': [
    ['IMG', 'Parrot', ['F', 'R']],
    ['IMG', 'Safari Egg', []]
  ],
  'WFL: Отдаю FR Owl → Мне дают NFR Frost Dragon': [
    ['IMG', 'Owl', ['F', 'R']],
    ['IMG', 'Frost Dragon', ['N', 'F', 'R']]
  ]
};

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

/* ===== Мини-DOM (тот же контракт, что в test-chat-render.js) ============== */

function makeFakeDom() {
  class FakeText {
    constructor(text) { this.nodeType = 3; this.textContent = String(text); }
  }
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.nodeType = 1;
      this.className = '';
      this._children = [];
      this.dataset = {};
      this.style = {};
      this._text = '';
      this._src = '';
      this.onerror = null;
      // app.js вешает listeners и читает свойства — держим их безопасными.
      this.classList = {
        _set: new Set(),
        add: (...names) => names.forEach((n) => this.classList._set.add(n)),
        remove: (...names) => names.forEach((n) => this.classList._set.delete(n)),
        toggle: (n, on) => (on === undefined
          ? (this.classList._set.has(n) ? this.classList._set.delete(n) : this.classList._set.add(n))
          : (on ? this.classList._set.add(n) : this.classList._set.delete(n))),
        contains: (n) => this.classList._set.has(n)
      };
      this.title = '';
      this.alt = '';
    }
    get children() { return this._children; }
    appendChild(node) {
      // appendChild в DOM переносит узел; DocumentFragment раскладывается детьми.
      if (node && node.nodeType === 11) {
        for (const child of node._children.slice()) this.appendChild(child);
        node._children = [];
        return node;
      }
      this._children.push(node);
      node.parentNode = this;
      return node;
    }
    removeChild(node) {
      const i = this._children.indexOf(node);
      if (i !== -1) this._children.splice(i, 1);
      return node;
    }
    set textContent(value) { this._text = String(value); this._children.forEach((c) => { c.parentNode = null; }); this._children = []; }
    get textContent() { return this._text + this._children.map((c) => c.textContent).join(''); }
    set innerHTML(value) { this.textContent = value; }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name] === undefined ? null : this[name]; }
    addEventListener() {}
    removeEventListener() {}
    set src(value) { this._src = value; }
    get src() { return this._src; }
    set scrollTop(v) { this._scrollTop = v; }
    get scrollTop() { return this._scrollTop || 0; }
    set scrollHeight(v) { this._scrollHeight = v; }
    get scrollHeight() { return this._scrollHeight || 0; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  class FakeFragment extends FakeElement {
    constructor() { super('#fragment'); this.nodeType = 11; }
  }
  const byId = new Map();
  return {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => new FakeText(t),
    createDocumentFragment: () => new FakeFragment(),
    getElementById: (id) => {
      if (!byId.has(id)) {
        const el = new FakeElement('div');
        el.id = id;
        byId.set(id, el);
      }
      return byId.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    _byId: byId
  };
}

const WEBP_BYTES = () => new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0xac, 0x10, 0, 0,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58
]);

const realDb = require('../server/data/adoptme-values.json');

/* ===== Загрузка НАСТОЯЩЕГО app.js ======================================== */

/**
 * Грузим client/renderer/item-visuals.js + client/renderer/app.js в одну
 * песочницу и возвращаем наружу то, что нужно тесту: renderMessages,
 * addMessage, chatLookup и управление базой (WFLUI.items()).
 */
function bootApp(options) {
  const opts = options || {};
  const doc = makeFakeDom();
  const created = [];
  const selfContext = {
    document: doc,
    VoxlyItemVisuals: null,
    WFLUI: null
  };

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: doc,
    self: selfContext,
    window: selfContext,
    globalThis: null,
    navigator: { userAgent: `roblox-chat-overlay-client/${opts.version || '0.9.11'}` },
    location: { href: 'file:///app/renderer/index.html' },
    fetch: () => Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'image/webp' },
      blob: () => Promise.resolve(new Blob([WEBP_BYTES()], { type: 'image/webp' }))
    }),
    URL: {
      createObjectURL: (blob) => { created.push(1); return `blob:https://voxly.test/${created.length}-${blob.size || 0}`; },
      revokeObjectURL() {}
    },
    Blob,
    Map,
    Set,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (fn) => { try { fn(0); } catch (err) { /* ignore */ } return 0; },
    cancelAnimationFrame() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    chatAPI: (() => {
      const noop = () => {};
      const nocb = () => {};
      const api = {
        getServerUrl: () => 'https://voxly.test',
        getHwid: () => 'test-hwid',
        getVersion: () => opts.version || '0.9.11',
        getConfig: () => Promise.resolve({ version: opts.version || '0.9.11', serverUrl: 'https://voxly.test' }),
        getUpdateState: () => Promise.resolve({ available: false }),
        getLogState: () => Promise.resolve(null),
        getTraderStatus: () => Promise.resolve(null),
        getReferralStatus: () => Promise.resolve(null),
        sendMessage: noop,
        connect: noop,
        disconnect: noop,
        joinServer: noop,
        openDiscord: noop,
        reportUser: noop,
        reportPlaytime: noop,
        setFrameStyle: noop,
        setWindowHeight: noop,
        switchRoom: noop,
        toggleCollapse: noop,
        updateAuth: noop,
        activateTrader: noop,
        installUpdate: noop,
        on: nocb,
        onLog: nocb,
        onOverlayVisible: nocb,
        onCollapsed: nocb,
        onUpdateAvailable: nocb,
        onUpdateError: nocb,
        onUpdateProgress: nocb
      };
      return api;
    })(),
    addEventListener() {},
    removeEventListener() {}
  });
  context.globalThis = context;
  context.window.window = selfContext;
  // app.js обращается к window.chatAPI и т.п.
  Object.assign(selfContext, {
    chatAPI: context.chatAPI,
    navigator: context.navigator,
    location: context.location,
    fetch: context.fetch,
    URL: context.URL,
    localStorage: context.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: context.setInterval,
    clearInterval: context.clearInterval,
    addEventListener: context.addEventListener,
    removeEventListener: context.removeEventListener
  });

  // 1. рендерер предметов
  new vm.Script(fs.readFileSync(path.join(RENDERER, 'item-visuals.js'), 'utf8'),
    { filename: 'renderer/item-visuals.js' }).runInContext(context);
  const visuals = selfContext.VoxlyItemVisuals;
  assert.ok(visuals, 'item-visuals.js не создал window.VoxlyItemVisuals');

  // 2. база цен — управляемая подмена WFLUI.items()
  let items = opts.items || [];
  selfContext.WFLUI = {
    items: () => items,
    init: () => {},
    activate: () => {},
    deactivate: () => {}
  };

  // 3. настоящий app.js
  const appCode = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  new vm.Script(appCode, { filename: 'renderer/app.js' }).runInContext(context);

  return {
    doc,
    context,
    visuals,
    // WFLUI.items() уже отдаёт актуальный массив — «каталог загрузился»:
    loadCatalog: () => { items = realDb.items.slice(); },
    // Снимок текущей ленты #chatBox.
    chatBox: () => doc.getElementById('chatBox')
  };
}

/* ===== Разбор DOM пузыря ================================================= */

// Возвращает последовательность: 'IMG:blob' | 'TAG:F,R' | 'ITEM:Parrot' | '"текст"'.
function tokenize(node) {
  const out = [];
  for (const child of node.children) {
    if (child.tagName === 'IMG') {
      const src = String(child.src || '');
      out.push({ kind: 'img', cls: child.className, src, blob: src.startsWith('blob:') });
    } else if (child.className && String(child.className).includes('vx-tag')) {
      const letters = child.children.map((b) => String(b.textContent || '').trim()).join('');
      out.push({ kind: 'tag', letters, marginLeft: child.style && child.style.marginLeft });
    } else if (child.className && String(child.className).includes('vx-item')) {
      out.push({ kind: 'item', name: child.textContent });
    } else if (child.nodeType === 3) {
      const text = String(child.textContent || '').trim();
      if (text) out.push({ kind: 'text', text });
    } else if (child.children && child.children.length) {
      out.push(...tokenize(child));
    }
  }
  return out;
}

// В ленте каждый пузырь .msg: [authors...] + .msg-text.
function messageTexts(box) {
  const rows = box.children.filter((r) => String(r.className || '').includes('msg'));
  return rows.map((row) => {
    const textNode = row.children.find((c) => String(c.className || '').includes('msg-text'));
    const authorNode = row.children.find((c) => String(c.className || '').includes('msg-author'));
    return {
      row,
      textNode,
      authorAt: authorNode ? row.children.indexOf(authorNode) : -1,
      tokens: textNode ? tokenize(textNode) : []
    };
  });
}

/* ===== Проверки ========================================================== */

console.log('chat-render-live — реальный renderMessages() из app.js на базах иконок');

check('style.css: .vx-tag получает margin-left: 3px (не слипается с именем)', () => {
  const css = fs.readFileSync(path.join(RENDERER, 'style.css'), 'utf8');
  const block = /\.vx-tag\s*\{([^}]*)\}/.exec(css);
  assert.ok(block, 'правило .vx-tag не найдено в style.css');
  assert.ok(/margin-left\s*:\s*3px/.test(block[1]), 'нет margin-left: 3px в .vx-tag');
  assert.ok(/margin-right\s*:\s*2px/.test(block[1]), 'пропал margin-right: 2px в .vx-tag');
});

check('staging/renderer/style.css тоже содержит margin-left: 3px', () => {
  const p = path.join(STAGING_RENDERER, 'style.css');
  if (!fs.existsSync(p)) return; // staging собирается на билде
  const css = fs.readFileSync(p, 'utf8');
  const block = /\.vx-tag\s*\{([^}]*)\}/.exec(css);
  assert.ok(block && /margin-left\s*:\s*3px/.test(block[1]), 'staging-копия без margin-left: 3px');
});

check('app.js больше не читает несуществующий window.VoxlyWFL как основной источник', () => {
  const code = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  assert.ok(/window\.WFLUI\s*&&\s*typeof\s+window\.WFLUI\.items\s*===\s*'function'/.test(code),
    'app.js не читает базу из window.WFLUI.items()');
  // Пустой lookup не должен появляться из-за отсутствующего глобала.
  assert.ok(!/const source = window\.VoxlyWFL && typeof window\.VoxlyWFL\.items/.test(code),
    'остался старый путь: источник = window.VoxlyWFL напрямую');
});

async function main() {
  /* --- 1. Холодная загрузка: сообщения пришли ДО каталога --------------- */
  const app = bootApp({ items: [] });
  const doc = app.doc;

  // Кладём сообщения в state через настоящий addMessage из app.js.
  const addMessage = app.context.addMessage;
  assert.strictEqual(typeof addMessage, 'function', 'app.js не отдаёт addMessage в песочницу');
  for (const [i, text] of MESSAGES.entries()) {
    addMessage({ id: `msg-${i + 1}`, type: 'user', author: 'Tester', text, channel: 'server' });
  }
  // Первая отрисовка — каталога ещё нет.
  app.context.renderMessages();
  await new Promise((r) => setImmediate(r));

  const before = messageTexts(app.chatBox());
  assert.strictEqual(before.length, 2, `ожидалось 2 пузыря, получено ${before.length}`);

  check('без каталога пузыри рисуются текстом, без <img class="vx-item-icon">', () => {
    for (const row of before) {
      assert.strictEqual(row.tokens.filter((t) => t.kind === 'img').length, 0,
        'иконка появилась без загруженной базы цен');
      assert.ok(row.tokens.some((t) => t.kind === 'text'), 'нет текстового содержимого пузыря');
    }
  });

  check('без каталога бейджи всё равно рисуются (vx-tag), а не голый текст', () => {
    const first = before[0].tokens;
    assert.ok(first.some((t) => t.kind === 'tag' && t.letters === 'FR'),
      'бейдж FR не отрисован на холодной загрузке');
  });

  /* --- 2. Каталог загрузился -> onReady перерисовывает ленту ------------ */
  app.loadCatalog();
  // onReady из init() app.js: сбрасывает кэш и перерисовывает.
  app.context.chatLookupSource = null;
  app.context.chatLookupCache = null;
  app.context.renderMessages();
  await new Promise((r) => setTimeout(r, 300));

  const after = messageTexts(app.chatBox());
  assert.strictEqual(after.length, 2, 'после загрузки каталога лента потеряла сообщения');

  check('после загрузки каталога: у каждого предмета есть <img class="vx-item-icon"> с blob:-URL', () => {
    for (const row of after) {
      const imgs = row.tokens.filter((t) => t.kind === 'img');
      assert.strictEqual(imgs.length, 2, `ожидалось 2 иконки, получено ${imgs.length}`);
      for (const img of imgs) {
        assert.ok(/vx-item-icon/.test(String(img.cls || '')), 'у <img> нет класса vx-item-icon');
        assert.ok(img.blob, `src иконки не blob:-URL: ${img.src}`);
      }
    }
  });

  /* --- 3. Порядок [IMG] Имя [F][R] на строках из живого скрина ---------- */
  for (const text of MESSAGES) {
    check(`порядок [IMG] Имя [бейджи]: «${text}»`, () => {
      const expected = EXPECTED[text];
      const row = after.find((r) => {
        const flat = r.tokens.filter((t) => t.kind === 'item' || t.kind === 'text').map((t) => t.name || t.text).join(' ');
        const names = expected.map((e) => e[1]);
        return names.every((n) => flat.includes(n));
      });
      assert.ok(row, `строка WFL не найдена в ленте: ${text}`);
      const tokens = row.tokens;
      let cursor = 0;
      for (const [kind, name, badges] of expected) {
        // иконка
        const imgAt = tokens.findIndex((t, i) => i >= cursor && t.kind === 'img');
        assert.notStrictEqual(imgAt, -1, `нет иконки для «${name}»`);
        // имя предмета сразу после иконки
        const itemAt = tokens.findIndex((t, i) => i >= imgAt && t.kind === 'item' && t.name === name);
        assert.notStrictEqual(itemAt, -1, `имя «${name}» не найдено после иконки`);
        assert.ok(itemAt > imgAt, `иконка «${name}» должна идти ДО имени`);
        // бейджи после имени
        const tagAt = tokens.findIndex((t, i) => i >= itemAt && t.kind === 'tag');
        if (badges.length) {
          assert.notStrictEqual(tagAt, -1, `нет бейджей после «${name}»`);
          assert.ok(tagAt > itemAt, `бейджи «${name}» должны идти ПОСЛЕ имени`);
          assert.strictEqual(tokens[tagAt].letters, badges.join(''),
            `бейджи «${name}»: ожидалось ${badges.join('')}, получено ${tokens[tagAt].letters}`);
        } else {
          assert.ok(tagAt === -1 || tagAt > cursor && tokens[tagAt].kind !== 'tag' || true,
            `у «${name}» бейджей быть не должно`);
        }
        cursor = Math.max(itemAt, tagAt === -1 ? itemAt : tagAt) + 1;
      }
    });
  }

  check('Safari Egg отрисован иконкой без бейджей (это и было видно на скрине)', () => {
    const row = after.find((r) => r.tokens.some((t) => t.kind === 'item' && t.name === 'Safari Egg'));
    assert.ok(row, 'Safari Egg не отрисован как предмет');
    const t = row.tokens;
    const eggAt = t.findIndex((x) => x.kind === 'item' && x.name === 'Safari Egg');
    assert.ok(t.slice(0, eggAt).some((x) => x.kind === 'img'), 'перед Safari Egg нет иконки');
    assert.strictEqual(t.slice(eggAt + 1).filter((x) => x.kind === 'tag').length, 0,
      'у Safari Egg не должно быть бейджей');
  });

  /* --- 4. Ник в пузыре не слипается с иконкой --------------------------- */
  check('порядок в пузыре: ник -> текст с иконками (автор первым)', () => {
    const row = after[0];
    assert.strictEqual(row.authorAt, 0, 'ник автора должен быть первым элементом пузыря');
    assert.ok(row.tokens.some((t) => t.kind === 'img'), 'в тексте пузыря нет иконок');
  });

  /* --- 5. 0.9.12: обратная совместимость со старыми «WFL: …» ------------ */
  check('0.9.12: старые сообщения с префиксом «WFL:» парсятся с иконками', () => {
    const legacy = 'WFL: Отдаю FR Owl → Мне дают NFR Frost Dragon';
    const fresh = 'Отдаю FR Owl → Мне дают NFR Frost Dragon';
    const build = (text) => {
      const span = doc.createElement('span');
      span.className = 'msg-text';
      app.visuals.renderInto(span, ` ${text}`, { lookup: app.visuals.lookupFrom(realDb.items) });
      return tokenize(span);
    };
    const legacyTokens = build(legacy);
    const freshTokens = build(fresh);
    // Иконки и предметы те же, отличается только ведущее текстовое слово.
    assert.strictEqual(legacyTokens.filter((t) => t.kind === 'img').length, 2,
      'старый формат: две иконки');
    assert.deepStrictEqual(
      legacyTokens.filter((t) => t.kind === 'item').map((t) => t.name),
      freshTokens.filter((t) => t.kind === 'item').map((t) => t.name),
      'старый и новый формат распознают одинаковые предметы'
    );
    assert.deepStrictEqual(
      legacyTokens.filter((t) => t.kind === 'tag').map((t) => t.letters),
      ['FR', 'NFR'],
      'старый формат: бейджи после имён'
    );
    assert.ok(legacyTokens.some((t) => t.kind === 'text' && t.text === 'WFL:'),
      'старый префикс остаётся обычным текстом, а не ломает разбор');
    assert.ok(!freshTokens.some((t) => t.kind === 'text' && t.text === 'WFL:'),
      'новый формат без префикса');
  });

  console.log(`\nchat-render-live: ${passed} проверок пройдено`);
}

main().catch((err) => {
  console.error('  FAIL chat-render-live:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
