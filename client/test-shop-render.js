'use strict';

/**
 * 0.9.47 — реальный прогон shop-catalog.js + shop.js в виртуальном DOM.
 *
 * Причина появления файла: в 0.9.46 shop.js читал window.VoxlyShopCatalog.vipPlans
 * напрямую, а каталог отдаёт { shopCatalog, getCatalog, iconKeys } — данные лежат
 * на уровень глубже. Результат: TypeError на старте init(), пустые секции и
 * ненавешанные обработчики (крестик не закрывал окно).
 *
 * Тест исполняет оба скрипта в vm-контексте (без require в браузерной ветке),
 * с мини-DOM, и проверяет реальное наполнение контейнеров и клики.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const RENDERER = path.join(__dirname, 'renderer');
const catalogSrc = fs.readFileSync(path.join(RENDERER, 'shop-catalog.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(RENDERER, 'shop.js'), 'utf8');
const css = fs.readFileSync(path.join(RENDERER, 'shop.css'), 'utf8');
const shopHtml = fs.readFileSync(path.join(RENDERER, 'shop.html'), 'utf8');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[shop-render] ${name} OK`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[shop-render] ${name} FAIL: ${err.message}`);
  }
}

/* ===== мини-DOM ============================================================ */

function makeElement() {
  const listeners = {};
  return {
    innerHTML: '',
    textContent: '',
    style: {},
    className: '',
    value: '',
    disabled: false,
    listeners,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
        else if (force) { this._set.add(c); }
        else { this._set.delete(c); }
      },
      contains(c) { return this._set.has(c); }
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    appendChild(child) { return child; },
    remove() {},
    select() {},
    click() { for (const fn of listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); }
  };
}

const DOM_IDS = [
  'shopBenefitList', 'shopVipPlans', 'shopAddonsGrid', 'shopStatus', 'shopStatusValue',
  'shopReferralCode', 'shopReferralProgress', 'btnShopClose', 'btnShopApply',
  'btnShopCopyReferral', 'shopActivationInput', 'shopActivationHint'
];

function runShop({ withApi = false, stateSnapshot = null, catalogApi = null } = {}) {
  const els = new Map();
  for (const id of DOM_IDS) els.set(id, makeElement());

  const docListeners = {};
  const document = {
    getElementById: (id) => els.get(id) || null,
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    createElement: () => makeElement(),
    body: makeElement()
  };

  const ipcCalls = [];
  const window = {};
  if (catalogApi !== 'absent') window.VoxlyShopCatalog = catalogApi || null; // заполняется ниже
  if (withApi) {
    window.shopAPI = {
      getState: async () => stateSnapshot || { trader: null, referral: null },
      close: () => ipcCalls.push('close'),
      onTraderStatus: () => () => {},
      onReferralStatus: () => () => {}
    };
  }

  const sandbox = {
    window, document, console,
    navigator: { clipboard: null },
    setTimeout, clearTimeout,
    Math, Date, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  // Оба файла грузятся как <script> (без require) — как в браузерной ветке.
  vm.runInContext(catalogSrc, sandbox, { filename: 'shop-catalog.js' });
  if (catalogApi === 'absent') {
    vm.runInContext('window.VoxlyShopCatalog = undefined;', sandbox);
  }
  vm.runInContext(shopSrc, sandbox, { filename: 'shop.js' });

  // DOMContentLoaded в песочнице не наступает — вызываем init() как он есть.
  let initError = null;
  try {
    vm.runInContext('init()', sandbox, { filename: 'shop.js:init' });
  } catch (err) {
    initError = err;
  }
  return { els, docListeners, ipcCalls, sandbox, initError };
}

/* ===== 1. Каталог реально наполняет контейнеры ============================ */

check('init() does not throw with the real catalog', () => {
  const run = runShop({ withApi: true });
  assert.strictEqual(run.initError, null, `init() threw: ${run.initError && run.initError.message}`);
});

check('VIP plans container holds 2 cards (7 and 30 days)', () => {
  const { els } = runShop({ withApi: true });
  const html = els.get('shopVipPlans').innerHTML;
  const cards = (html.match(/shop-plan-card/g) || []).length;
  assert.strictEqual(cards, 2, `expected 2 plan cards, got ${cards}`);
  assert.ok(/data-plan-id="vip-7"/.test(html), 'vip-7 card missing');
  assert.ok(/data-plan-id="vip-30"/.test(html), 'vip-30 card missing');
  assert.ok(/7 дней/.test(html), '7-day label missing');
  assert.ok(/30 дней/.test(html), '30-day label missing');
  assert.ok(/Популярный/.test(html), 'popular badge missing');
});

check('addons container holds 3 cards with FunPay pills', () => {
  const { els } = runShop({ withApi: true });
  const html = els.get('shopAddonsGrid').innerHTML;
  const cards = (html.match(/shop-addon-card/g) || []).length;
  assert.strictEqual(cards, 3, `expected 3 addon cards, got ${cards}`);
  const pills = (html.match(/Скоро на FunPay/g) || []).length;
  assert.strictEqual(pills, 3, `expected 3 FunPay pills, got ${pills}`);
  assert.ok(/\+2 слота Охоты за петом/.test(html), 'addon 1 missing');
});

check('benefits container holds 4 rows with SVG boxes', () => {
  const { els } = runShop({ withApi: true });
  const html = els.get('shopBenefitList').innerHTML;
  assert.strictEqual((html.match(/shop-benefit-item/g) || []).length, 4, 'expected 4 benefits');
  assert.strictEqual((html.match(/holo-icon-box/g) || []).length, 4, 'expected 4 icon boxes');
  assert.strictEqual((html.match(/<svg viewBox="0 0 24 24"/g) || []).length, 4, 'expected 4 inline svg icons');
});

check('catalog works when handed as nested API (regression 0.9.46)', () => {
  // Явная регрессия: ровно та форма, в которой каталог отдаётся в браузере.
  const { sandbox } = (() => {
    const run = runShop({ withApi: false });
    return run;
  })();
  const shape = vm.runInContext('Object.keys(window.VoxlyShopCatalog).join(",")', sandbox);
  assert.strictEqual(shape, 'shopCatalog,getCatalog,iconKeys', `unexpected catalog shape: ${shape}`);
});

/* ===== 2. Клик по ✕ и Escape вызывают закрытие ============================ */

check('click on close button calls shopAPI.close()', () => {
  const run = runShop({ withApi: true });
  assert.strictEqual(run.ipcCalls.length, 0, 'close must not fire on init');
  run.els.get('btnShopClose').click();
  assert.deepStrictEqual(run.ipcCalls, ['close'], `expected one close call, got ${JSON.stringify(run.ipcCalls)}`);
});

check('Escape closes the window', () => {
  const run = runShop({ withApi: true });
  const handlers = run.docListeners.keydown || [];
  assert.ok(handlers.length > 0, 'no document keydown listener registered');
  for (const fn of handlers) fn({ key: 'Escape', preventDefault() {} });
  assert.ok(run.ipcCalls.includes('close'), 'Escape did not call close');
});

check('close handlers are bound even if the catalog is missing', () => {
  const run = runShop({ withApi: true, catalogApi: 'absent' });
  run.els.get('btnShopClose').click();
  assert.ok(run.ipcCalls.includes('close'), 'close must work when catalog failed to load');
});

/* ===== 3. Статус VIP и рефералка подтягиваются ============================ */

check('trader status and referral code come from shop:get-state', () => {
  const run = runShop({
    withApi: true,
    stateSnapshot: {
      trader: { isTrader: true, expiresAt: '2099-01-31T00:00:00.000Z', daysLeft: 27 },
      referral: { referralCode: 'VOX-Z9Y8X7', progress: 2, friendsPerReward: 3, rewardHours: 24 }
    }
  });
  // getState() — промис: докручиваем микротаски.
  return new Promise((resolve, reject) => {
    setImmediate(() => {
      try {
        const value = run.els.get('shopStatusValue');
        assert.ok(/TRADER/.test(value.innerHTML), `TRADER badge missing: ${value.innerHTML}`);
        assert.ok(/31\.01\.2099/.test(value.innerHTML), `expiry missing: ${value.innerHTML}`);
        assert.ok(/27 дн\./.test(value.innerHTML), `days left missing: ${value.innerHTML}`);
        assert.ok(run.els.get('shopStatus').classList.contains('has-trader'), 'has-trader class missing');
        assert.strictEqual(run.els.get('shopReferralCode').textContent, 'VOX-Z9Y8X7', 'referral code not applied');
        assert.ok(/2 \/ 3/.test(run.els.get('shopReferralProgress').textContent), 'referral progress not applied');
        resolve();
      } catch (err) { reject(err); }
    });
  });
});

/* ===== 4. CSS: крестик вне drag-зоны ====================================== */

check('shop.css: close button is no-drag with pointer events', () => {
  assert.ok(/\.shop-close\s*\{[^}]*-webkit-app-region:\s*no-drag/.test(css), '.shop-close missing no-drag');
  assert.ok(/\.shop-close\s*\{[^}]*(pointer-events:\s*auto|cursor:\s*pointer)/.test(css), '.shop-close missing pointer/cursor');
  const flat = css.replace(/\n/g, ' ');
  assert.ok(/\.shop-header (button|\.holo-btn)[^{]*\{[^}]*-webkit-app-region: no-drag/.test(flat), 'header controls missing no-drag rule');
  assert.ok(/pointer-events: auto/.test(css), 'pointer-events: auto missing');
});


/* ===== 5. CSS: секции магазина не должны наезжать друг на друга =========== */

check('shop.css: shell scrolls instead of squeezing sections', () => {
  const shell = (css.match(/\.shop-shell\s*\{[^}]*\}/) || [''])[0];
  assert.ok(shell, '.shop-shell rule missing');
  assert.ok(/overflow-y:\s*auto/.test(shell), 'shell must be the scroll container (overflow-y: auto)');
  assert.ok(!/overflow:\s*hidden/.test(shell), 'shell must not hide overflow');
  assert.ok(/height:\s*100%/.test(shell), 'shell height must follow the window');
});

check('shop.css: no flex-shrinkable body (cause of the 0.9.48 overlap)', () => {
  const body = (css.match(/\.shop-body\s*\{[^}]*\}/) || [''])[0];
  const vip = (css.match(/\.shop-section-vip\s*\{[^}]*\}/) || [''])[0];
  const addons = (css.match(/\.shop-section-addons\s*\{[^}]*\}/) || [''])[0];
  const footer = (css.match(/\.shop-footer\s*\{[^}]*\}/) || [''])[0];
  assert.ok(/flex:\s*0 0 auto/.test(body), '.shop-body must not shrink');
  assert.ok(/flex:\s*0 0 auto/.test(vip), '.shop-section-vip must not shrink');
  assert.ok(addons && !/position:\s*(absolute|fixed)/.test(addons), '.shop-section-addons must stay in flow');
  assert.ok(footer && !/position:\s*(absolute|fixed)/.test(footer), '.shop-footer must stay in flow');
});

check('shop geometry: sections pair up without overlap (layout model)', () => {
  // shop.html: секции идут строго последовательно; каждая колонка VIP-секции
  // (преимущества / тарифы) самостоятельная — их прямоугольники не пересекаются
  // по построению, пока секции не сжимаются и не абсолютизируются.
  const sections = ['shop-header', 'shopVipSection', 'shopAddonsGrid', 'shop-footer'];
  let cursor = -1;
  for (const id of sections) {
    const at = shopHtml.indexOf(id);
    assert.ok(at > cursor, id + ' out of order in shop.html');
    cursor = at;
  }
  assert.ok(/grid-template-columns:\s*1fr\s+324px/.test(css), 'VIP section must stay two-column');
  assert.ok(/grid-template-columns:\s*repeat\(3,\s*1fr\)/.test(css), 'addons grid must stay three-column');
});

/* ===== сводка ============================================================= */

(async () => {
  // асинхронный тест состояния уже запущен через check(); дождёмся его промиса
  await new Promise((resolve) => setTimeout(resolve, 60));
  console.log(`\n[shop-render] ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const line of failures) console.error(`  FAIL: ${line}`);
    process.exit(1);
  }
})();
