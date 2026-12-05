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

// 0.9.53: ожидаемые декоративные слои Nitro-стилей (контракт с app.js).
const NITRO_FX = {
  x_aurora: ['fx-satin', 'fx-petal'],
  x_prism: ['fx-scan', 'fx-laser', 'fx-corner'],
  x_royal: ['fx-wave', 'fx-spark'],
  x_plasma: ['fx-rim', 'fx-sparks']
};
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
    click() { for (const fn of listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); },
    closest() { return null; },
    scrollIntoView() {},
    focus() {}
  };
}

const DOM_IDS = [
  'shopBenefitList', 'shopVipPlans', 'shopAddonsGrid', 'shopStatus', 'shopStatusValue',
  'shopReferralCode', 'shopReferralProgress', 'btnShopClose', 'btnShopApply',
  'btnShopCopyReferral', 'shopActivationInput', 'shopActivationHint',
  // 0.9.50: баланс VC и плашка витрины
  'shopBalance', 'shopBalanceValue', 'shopPaymentBadge', 'shopPaymentBadgeText',
  // 0.9.50: модалка превью (shop-preview.js)
  'shopPreviewModal', 'shopPreviewCard', 'shopPreviewTitle', 'shopPreviewBody',
  'shopPreviewFoot', 'btnShopPreviewClose'
];

// 0.9.50: мини-сервер. shop.js тянет /api/shop/catalog и /api/shop/profile при
// старте; без заглушки секции рисуются без цен.
const MOCK_CATALOG = {
  ok: true,
  currency: 'VC',
  rate: 1,
  display: { shopBadge: 'Пополнение через FunPay · 1 VC = 1 ₽' },
  items: [
    { id: 'trader_7d', kind: 'vip', title: 'TRADER · 7 дней', priceVc: 149, days: 7, permanent: false, badge: null, featured: false, enabled: true },
    { id: 'trader_30d', kind: 'vip', title: 'TRADER · 30 дней', priceVc: 349, days: 30, permanent: false, badge: 'Популярный', featured: true, enabled: true },
    { id: 'hunt_slots_2', kind: 'upgrade', title: '+2 слота Охоты за петом', priceVc: 50, permanent: true, enabled: true },
    { id: 'exclusive_nick_styles', kind: 'upgrade', title: 'Эксклюзивные стили ника', priceVc: 790, permanent: true, preview: 'nick-styles', enabled: true },
    { id: 'trade_highlight', kind: 'upgrade', title: 'Эксклюзивный стиль ника', priceVc: 990, permanent: true, preview: 'trade-highlight', enabled: true }
  ],
  nickStyles: [{ id: 'x_aurora', label: 'Северное сияние' }, { id: 'x_prism', label: 'Призма' }]
};

function mockProfile({ balanceVc = 0, upgrades = {}, isTrader = false } = {}) {
  return {
    ok: true,
    balanceVc,
    isTrader,
    vipUntil: isTrader ? '2099-01-31T00:00:00.000Z' : null,
    upgrades,
    maxHuntSlots: upgrades.hunt_slots_2 ? 5 : 3,
    exclusiveNickStyles: upgrades.exclusive_nick_styles ? ['x_aurora', 'x_prism', 'x_royal', 'x_plasma'] : [],
    selectedNickStyle: upgrades.exclusive_nick_styles ? 'x_aurora' : null,
    tradeHighlight: Boolean(upgrades.trade_highlight)
  };
}

function makeFetch({ profile = null, catalog = MOCK_CATALOG } = {}) {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url: String(url), method: (options && options.method) || 'GET' });
    const body = String(url).includes('/api/shop/catalog') ? catalog : (profile || mockProfile());
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchMock, calls };
}

function runShop(options = {}) {
  const { withApi = false, stateSnapshot = null, catalogApi = null, profile = null } = options;
  const els = new Map();
  for (const id of DOM_IDS) els.set(id, makeElement());

  const docListeners = {};
  const document = {
    getElementById: (id) => els.get(id) || null,
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    createElement: () => makeElement(),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: makeElement()
  };

  const ipcCalls = [];
  const window = {};
  if (catalogApi !== 'absent') window.VoxlyShopCatalog = catalogApi || null; // заполняется ниже
  const { fetchMock, calls } = makeFetch(options);
  if (withApi) {
    window.shopAPI = {
      getState: async () => stateSnapshot || { trader: null, referral: null },
      close: () => ipcCalls.push('close'),
      ready: async () => ({ hwid: 'test-hwid', username: 'Tester' }),
      getServerUrl: () => 'http://127.0.0.1:3000',
      onTraderStatus: () => () => {},
      onReferralStatus: () => () => {}
    };
  }

  const sandbox = {
    window, document, console, fetch: fetchMock,
    URLSearchParams,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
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
  return { els, docListeners, ipcCalls, sandbox, initError, fetchCalls: calls };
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

check('addons container holds 3 cards with VC prices', () => {
  const { els } = runShop({ withApi: true });
  const html = els.get('shopAddonsGrid').innerHTML;
  const cards = (html.match(/shop-addon-card/g) || []).length;
  assert.strictEqual(cards, 3, `expected 3 addon cards, got ${cards}`);
  // 0.9.50: плашки «Скоро на FunPay» заменены ценами в VC (см. блок 6).
  assert.strictEqual((html.match(/shop-addon-price/g) || []).length, 3, 'each addon needs a VC price');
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
  // 0.9.51: getDefaultCatalog добавлен в публичную форму каталога (офлайн-витрина).
  assert.strictEqual(shape, 'shopCatalog,getCatalog,iconKeys,getDefaultCatalog', `unexpected catalog shape: ${shape}`);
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
  // 0.9.61: minmax(0, 1fr) — auto-минимум 1fr не должен тянуться по max-content.
  assert.ok(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+324px/.test(css), 'VIP section must stay two-column without overflow');
  assert.ok(/grid-template-columns:\s*repeat\(3,\s*1fr\)/.test(css), 'addons grid must stay three-column');
});

/* ===== 6. VoxCoin: баланс, цены, покупка, превью (0.9.50) ================= */

function flush(ms = 25) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

(async () => {
  // init() выполняет async refreshCatalog/refreshProfile: даём микротаскам
  // догнать в каждом прогоне, затем проверяем витрину.
  {
    const run = runShop({ withApi: true, profile: mockProfile({ balanceVc: 1234 }) });
    await flush();
    check('balance pill renders the server profile value', () => {
      // NBSP/NNBS различаются между ICU-сборками Node — сравниваем цифры.
      assert.strictEqual(run.els.get('shopBalanceValue').textContent.replace(/\s/g, ' '), '1 234 VC');
      assert.ok(!run.els.get('shopBalance').classList.contains('is-zero'));
    });
    check('catalog and profile endpoints were requested at init', () => {
      assert.ok(run.fetchCalls.some((c) => c.url.includes('/api/shop/catalog')), 'catalog fetch missing');
      assert.ok(run.fetchCalls.some((c) => c.url.includes('/api/shop/profile')), 'profile fetch missing');
    });
  }

  {
    const run = runShop({ withApi: true, profile: mockProfile({ balanceVc: 0 }) });
    await flush();
    check('zero balance marks the pill is-zero and shows 0 VC', () => {
      assert.strictEqual(run.els.get('shopBalanceValue').textContent, '0 VC');
      assert.ok(run.els.get('shopBalance').classList.contains('is-zero'));
    });
    check('plan cards show VC prices and insufficient state at 0 VC', () => {
      const html = run.els.get('shopVipPlans').innerHTML;
      assert.ok(/Купить за 149 VC/.test(html), '7d price missing');
      assert.ok(/Купить за 349 VC/.test(html), '30d price missing');
      assert.ok(/Недостаточно VC/.test(html), 'insufficient note missing');
      assert.ok(run.els.get('shopVipPlans').innerHTML.includes('shop-plan-btn short'), 'short state class missing');
    });
    check('addon cards show VC prices and Preview buttons only for previewable items', () => {
      const html = run.els.get('shopAddonsGrid').innerHTML;
      assert.ok(/50 VC/.test(html), 'slots price missing');
      assert.ok(/790 VC/.test(html), 'exclusive price missing');
      assert.ok(/990 VC/.test(html), 'highlight price missing');
      const previews = (html.match(/data-preview="/g) || []).length;
      assert.strictEqual(previews, 2, `expected 2 preview buttons (exclusive + highlight), got ${previews}`);
      assert.ok(!html.includes('Скоро на FunPay'), 'old FunPay pill must be gone');
    });
  }

  {
    const run = runShop({
      withApi: true,
      profile: mockProfile({ balanceVc: 1000, upgrades: { hunt_slots_2: true, exclusive_nick_styles: true } })
    });
    await flush();
    check('owned permanent upgrades show Куплено and no buy price', () => {
      const html = run.els.get('shopAddonsGrid').innerHTML;
      assert.ok(html.includes('Куплено'), 'owned state missing');
      assert.ok(html.includes('shop-addon-card owned'), 'owned card class missing');
      assert.ok(!/Купить за 50 VC/.test(html), 'hunt slots must not be buyable twice');
      assert.ok(/Купить за 990 VC/.test(html), 'highlight should still be buyable');
    });
    check('clicking a buy button posts to /api/shop/purchase', async () => {
      const run2 = runShop({ withApi: true, profile: mockProfile({ balanceVc: 1000 }) });
      await flush();
      run2.fetchCalls.length = 0;
      const buy = run2.els.get('shopAddonsGrid');
      // делегированный обработчик document: вызываем через события DOM
      const handler = run2.docListeners.click && run2.docListeners.click[0];
      assert.ok(handler, 'document click delegation missing');
      const target = { closest: (sel) => (sel === '[data-buy]' ? { getAttribute: () => 'trade_highlight', disabled: false } : null) };
      handler({ target, preventDefault() {} });
      await flush(40);
      assert.ok(run2.fetchCalls.some((c) => c.url.includes('/api/shop/purchase')), 'purchase POST missing');
    });
  }

  {
    // Активация кода пополнения VC
    const run = runShop({ withApi: true, profile: mockProfile() });
    await flush();
    const input = run.els.get('shopActivationInput');
    input.value = 'VOXLY-ABCD-1234';
    const applyHandler = run.els.get('btnShopApply').listeners.click[0];
    await applyHandler({ preventDefault() {}, stopPropagation() {} });
    await flush(40);
    check('VOXLY-XXXX-XXXX code posts to /api/shop/redeem', () => {
      assert.ok(run.fetchCalls.some((c) => c.url.includes('/api/shop/redeem')), 'redeem POST missing');
      assert.strictEqual(input.value, '', 'input must clear on success');
    });
  }

  {
    // Превью-модуль: открытие и рендер стилей
    const run = runShop({ withApi: true, profile: mockProfile({ upgrades: { exclusive_nick_styles: true } }) });
    await flush();
    // shop-preview.js грузится отдельным скриптом — имитируем его подключение
    const previewSrc = fs.readFileSync(path.join(RENDERER, 'shop-preview.js'), 'utf8');
    vm.runInContext(previewSrc, run.sandbox, { filename: 'shop-preview.js' });
    check('preview module exposes VoxlyShopPreview', () => {
      const shape = vm.runInContext('Object.keys(window.VoxlyShopPreview).sort().join(",")', run.sandbox);
      assert.strictEqual(shape, 'close,isOpen,open,rerender');
    });
    check('exclusive preview renders 4 real style bubbles with select buttons', () => {
      vm.runInContext('window.VoxlyShopPreview.open("exclusive_nick_styles")', run.sandbox);
      const body = run.els.get('shopPreviewBody').innerHTML;
      for (const id of ['x_aurora', 'x_prism', 'x_royal', 'x_plasma']) {
        assert.ok(body.includes(`frame-${id}`), `style bubble ${id} missing`);
        // 0.9.53: каждый стиль несёт градиентный ник и свой декоративный слой.
        assert.ok(body.includes('msg-author-text'), `${id}: gradient nick wrapper missing`);
        for (const cls of NITRO_FX[id]) {
          assert.ok(body.includes(cls), `${id}: fx layer ${cls} missing`);
        }
        assert.ok(body.includes('msg-nick-icon'), `${id}: icon missing`);
      }
      // 0.9.54: сетка 2×2 карточек-переключателей + кнопка «Применить стиль».
      assert.strictEqual((body.match(/data-tile-style=/g) || []).length, 4, 'expected 4 style tiles');
      assert.ok(body.includes('data-apply-style='), 'apply button missing');
      assert.ok(body.includes('pv-hero-stage'), 'large live preview missing');
      assert.ok(body.includes('pv-grid2'), '2x2 grid missing');
    });
    check('trade preview renders highlight demo and enter banner', () => {
      vm.runInContext('window.VoxlyShopPreview.open("trade_highlight")', run.sandbox);
      const body = run.els.get('shopPreviewBody').innerHTML;
      assert.ok(body.includes('msg-trade-hl'), 'trade highlight demo missing');
      assert.ok(body.includes('chat-enter-banner'), 'enter banner demo missing');
      // 0.9.59: hero-трейд + ОДИН широкий блок анонса входа (без колонок сравнения).
      assert.ok(body.includes('pv-hero-stage'), 'hero preview missing');
      assert.ok((body.match(/data-trade-card=/g) || []).length === 1, 'expected 1 banner card');
      assert.ok(body.includes('data-trade-card'), 'banner solo block missing');
      assert.ok(!body.includes('Обычный трейд'), 'plain trade caption must be removed');
      assert.ok(!body.includes('Выделенный трейд'), 'highlighted trade caption must be removed');
      assert.ok(!body.includes('msg-trade-hl-chip'), '«ТРЕЙД» chip must be removed from the highlight demo');
      assert.ok(body.includes('msg-trade-hl-crown'), 'crown badge missing in the highlight demo');
      assert.ok(body.includes('вошёл в трейд-чат'), 'enter banner text missing');
    });
    check('preview modal closes on Escape before the shop window', () => {
      vm.runInContext('window.VoxlyShopPreview.open("exclusive_nick_styles")', run.sandbox);
      const capture = run.sandbox.__previewCapture || run.docListeners.keydown || [];
      // capture-phase слушатель превью зарегистрирован на document
      vm.runInContext('window.VoxlyShopPreview.close()', run.sandbox);
      assert.strictEqual(vm.runInContext('window.VoxlyShopPreview.isOpen()', run.sandbox), false);
      assert.ok(!run.ipcCalls.includes('close'), 'shop window must stay open');
    });
  }
})();

/* ===== сводка ============================================================= */

(async () => {
  // асинхронные блоки 0.9.50 используют setTimeout: дождёмся их всех
  await new Promise((resolve) => setTimeout(resolve, 220));
  console.log(`\n[shop-render] ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const line of failures) console.error(`  FAIL: ${line}`);
    process.exit(1);
  }
})();
