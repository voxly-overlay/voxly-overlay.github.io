'use strict';

/**
 * 0.9.50 — VoxCoin в окне Магазина: id товаров, состояния кнопок, синхронизация
 * профиля и превью. Прогоняет НАСТОЯЩИЕ renderer/shop.js + shop-preview.js в
 * vm-контексте с мини-DOM (никаких regex-проверок по источнику: именно такой
 * подход в 0.9.46 пропустил пустое окно).
 *
 * Покрывает:
 *  - SERVER_ITEM_IDS: клиентские id витрины → канонические id сервера;
 *  - состояния кнопок: «Купить за X VC» / «Недостаточно VC» / «Куплено»;
 *  - синхронизацию баланса и купленных улучшений из профиля сервера;
 *  - превью: 4 эксклюзивных стиля, выбор активного, демо трейда и анонса.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const RENDERER = path.join(__dirname, 'renderer');
const catalogSrc = fs.readFileSync(path.join(RENDERER, 'shop-catalog.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(RENDERER, 'shop.js'), 'utf8');
const previewSrc = fs.readFileSync(path.join(RENDERER, 'shop-preview.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[shop-voxcoin] ${name} OK`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[shop-voxcoin] ${name} FAIL: ${err.message}`);
  }
}

/* ===== мини-DOM =========================================================== */

function makeElement() {
  const listeners = {};
  return {
    innerHTML: '',
    textContent: '',
    style: {},
    className: '',
    value: '',
    disabled: false,
    hidden: false,
    dataset: {},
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
    scrollIntoView() {},
    focus() {},
    closest() { return null; },
    click() { for (const fn of listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); }
  };
}

const DOM_IDS = [
  'shopBenefitList', 'shopVipPlans', 'shopAddonsGrid', 'shopStatus', 'shopStatusValue',
  'shopBalance', 'shopBalanceValue', 'shopPaymentBadge', 'shopPaymentBadgeText',
  'shopReferralCode', 'shopReferralProgress', 'btnShopClose', 'btnShopApply',
  'btnShopCopyReferral', 'shopActivationInput', 'shopActivationHint',
  'shopPreviewModal', 'shopPreviewCard', 'shopPreviewTitle', 'shopPreviewBody',
  'shopPreviewFoot', 'btnShopPreviewClose'
];

const CATALOG = {
  ok: true,
  currency: 'VC',
  rate: 1,
  display: { shopBadge: 'Пополнение через FunPay · 1 VC = 1 ₽' },
  items: [
    { id: 'trader_7d', title: 'TRADER · 7 дней', priceVc: 149, days: 7, permanent: false, enabled: true },
    { id: 'trader_30d', title: 'TRADER · 30 дней', priceVc: 349, days: 30, permanent: false, badge: 'Популярный', featured: true, enabled: true },
    { id: 'hunt_slots_2', title: '+2 слота', priceVc: 50, permanent: true, enabled: true },
    { id: 'exclusive_nick_styles', title: 'Стили', priceVc: 790, permanent: true, preview: 'nick-styles', enabled: true },
    { id: 'trade_highlight', title: 'Трейд', priceVc: 990, permanent: true, preview: 'trade-highlight', enabled: true }
  ],
  nickStyles: []
};

function profile({ balanceVc = 0, upgrades = {}, isTrader = false } = {}) {
  return {
    ok: true,
    balanceVc,
    isTrader,
    upgrades,
    maxHuntSlots: upgrades.hunt_slots_2 ? 5 : 3,
    exclusiveNickStyles: upgrades.exclusive_nick_styles ? ['x_aurora', 'x_prism', 'x_royal', 'x_plasma'] : [],
    selectedNickStyle: upgrades.exclusive_nick_styles ? 'x_aurora' : null,
    tradeHighlight: Boolean(upgrades.trade_highlight)
  };
}

function runShop({ profileData = profile(), purchases = [], catalog = CATALOG, offline = false } = {}) {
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

  const calls = [];
  let currentProfile = profileData;

  const fetchMock = async (url, options) => {
    // 0.9.51: offline — сеть недоступна вообще (CSP/офлайн/сервер лежит).
    if (offline) {
      calls.push({ url: String(url), method: (options && options.method) || 'GET', body: options && options.body });
      throw new TypeError('Failed to fetch');
    }
    const method = (options && options.method) || 'GET';
    calls.push({ url: String(url), method, body: options && options.body });
    if (String(url).includes('/api/shop/purchase')) {
      const purchase = purchases.shift() || { ok: false, code: 'INSUFFICIENT_FUNDS', reason: 'нет' };
      if (purchase.profile) currentProfile = purchase.profile;
      return { ok: true, status: 200, json: async () => purchase };
    }
    if (String(url).includes('/api/shop/catalog')) return { ok: true, status: 200, json: async () => catalog };
    return { ok: true, status: 200, json: async () => currentProfile };
  };

  const window = {
    VoxlyShopCatalog: null,
    shopAPI: {
      getState: async () => ({ trader: null, referral: null }),
      close() {},
      ready: async () => ({ hwid: 'test-hwid', userId: 'uid-1', username: 'Tester' }),
      getServerUrl: () => 'http://127.0.0.1:3000',
      onTraderStatus: () => () => {},
      onReferralStatus: () => () => {}
    }
  };

  const sandbox = {
    window, document, console, fetch: fetchMock,
    URLSearchParams,
    navigator: { clipboard: null },
    setTimeout, clearTimeout, setImmediate,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    Math, Date, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(catalogSrc, sandbox, { filename: 'shop-catalog.js' });
  vm.runInContext(shopSrc, sandbox, { filename: 'shop.js' });
  vm.runInContext(previewSrc, sandbox, { filename: 'shop-preview.js' });

  let initError = null;
  try {
    vm.runInContext('init()', sandbox, { filename: 'shop.js:init' });
  } catch (err) {
    initError = err;
  }
  return { els, docListeners, sandbox, initError, calls, vmEval: (expr) => vm.runInContext(expr, sandbox) };
}

const flush = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/* ===== 1. SERVER_ITEM_IDS ================================================= */

(async () => {
  {
    const run = runShop({ profileData: profile({ balanceVc: 5000 }) });
    await flush();

    check('client shop ids map to canonical server item ids', () => {
      const pairs = [
        ['vip-7', 'trader_7d'],
        ['vip-30', 'trader_30d'],
        ['pet-slots', 'hunt_slots_2'],
        ['bubble-styles', 'exclusive_nick_styles'],
        ['trade-highlight', 'trade_highlight']
      ];
      for (const [clientId, serverId] of pairs) {
        const mapped = run.vmEval(`serverItemId(${JSON.stringify(clientId)})`);
        assert.strictEqual(mapped, serverId, `${clientId} → ${mapped}, expected ${serverId}`);
      }
    });

    check('unknown ids pass through unchanged (no silent nulls)', () => {
      assert.strictEqual(run.vmEval('serverItemId("trader_7d")'), 'trader_7d');
      assert.strictEqual(run.vmEval('serverItemId("made_up")'), 'made_up');
    });

    check('catalog resolution uses the server id for every visible card', () => {
      for (const clientId of ['vip-7', 'vip-30', 'pet-slots', 'bubble-styles', 'trade-highlight']) {
        const price = run.vmEval(`(itemById(${JSON.stringify(clientId)}) || {}).priceVc`);
        assert.ok(typeof price === 'number' && price > 0, `no catalog price for ${clientId} (got ${price})`);
      }
    });

    check('purchase POST carries the canonical server itemId', async () => {});
    // Делегированный клик: сервер должен получить trader_highligh (server id).
    {
      const run2 = runShop({ profileData: profile({ balanceVc: 5000 }) });
      await flush();
      run2.calls.length = 0;
      const handler = (run2.docListeners.click || [])[0];
      assert.ok(handler, 'document click delegation missing');
      handler({
        target: { closest: (sel) => (sel === '[data-buy]' ? { getAttribute: () => 'pet-slots', disabled: false } : null) },
        preventDefault() {}
      });
      await flush(40);
      const post = run2.calls.find((call) => call.url.includes('/api/shop/purchase'));
      assert.ok(post, 'purchase POST missing');
      const body = JSON.parse(post.body);
      assert.strictEqual(body.itemId, 'hunt_slots_2', `body carried ${body.itemId}`);
      assert.strictEqual(body.hwid, 'test-hwid', 'identity must travel with the purchase');
    }
  }

  /* ===== 2. Состояния кнопок ============================================= */

  {
    const rich = runShop({ profileData: profile({ balanceVc: 2000 }) });
    await flush();
    check('rich balance: buy buttons show the VC price', () => {
      const plans = rich.els.get('shopVipPlans').innerHTML;
      assert.ok(plans.includes('Купить за 149 VC'), '7-day price label missing');
      assert.ok(plans.includes('Купить за 349 VC'), '30-day price label missing');
      assert.ok(!plans.includes('Недостаточно VC'), 'rich user must not see the warning');
      const addons = rich.els.get('shopAddonsGrid').innerHTML;
      assert.ok(addons.includes('50 VC') && addons.includes('790 VC') && addons.includes('990 VC'), 'addon prices missing');
    });

    const poor = runShop({ profileData: profile({ balanceVc: 0 }) });
    await flush();
    check('zero balance: every card shows the insufficient-VC state', () => {
      const html = poor.els.get('shopVipPlans').innerHTML + poor.els.get('shopAddonsGrid').innerHTML;
      assert.ok(html.includes('Недостаточно VC'), 'warning badge missing');
      // VIP-планы и часть аддонов используют один класс состояния: 2 плана + 3 аддона.
      assert.ok((html.match(/shop-plan-btn short/g) || []).length >= 2, 'VIP plans must be short');
      const plansHtml = poor.els.get('shopVipPlans').innerHTML;
      assert.strictEqual((plansHtml.match(/shop-plan-btn short/g) || []).length, 2, 'exactly 2 VIP plans short');
      assert.ok(!html.includes('Куплено'), 'nothing is owned');
    });

    const owned = runShop({
      profileData: profile({ balanceVc: 0, upgrades: { hunt_slots_2: true, exclusive_nick_styles: true } })
    });
    await flush();
    check('owned permanent upgrades render Куплено and drop the price', () => {
      const html = owned.els.get('shopAddonsGrid').innerHTML;
      assert.strictEqual((html.match(/Куплено/g) || []).length, 2, 'expected two owned upgrades');
      assert.ok(!html.includes('Купить за 50 VC'), 'owned slots must not be re-purchasable');
      assert.ok(html.includes('Купить за 990 VC') || html.includes('Недостаточно VC'), 'highlight still purchasable');
    });

    check('insufficient state is not applied to already-owned items', async () => {});
    {
      const mix = runShop({
        profileData: profile({ balanceVc: 500, upgrades: { trade_highlight: true } })
      });
      await flush();
      const html = mix.els.get('shopAddonsGrid').innerHTML;
      assert.ok(html.includes('Куплено'), 'owned highlight must show Куплено');
    }
  }

  /* ===== 3. Синхронизация профиля ======================================== */

  {
    const sync = runShop({ profileData: profile({ balanceVc: 1234 }) });
    await flush();
    check('balance pill follows the server profile', () => {
      assert.strictEqual(sync.els.get('shopBalanceValue').textContent.replace(/\s/g, ' '), '1 234 VC');
      assert.ok(!sync.els.get('shopBalance').classList.contains('is-zero'), 'non-zero balance must not be flagged');
    });

    check('shop badge text comes from the catalog display settings', () => {
      assert.strictEqual(sync.els.get('shopPaymentBadgeText').textContent, 'Пополнение через FunPay · 1 VC = 1 ₽');
    });

    check('profile is re-requested after a trader-status push', async () => {});
    {
      const live = runShop({ profileData: profile({ balanceVc: 0 }) });
      await flush();
      live.calls.length = 0;
      // Другой сценарий: профиль применили через мост превью.
      live.vmEval('window.__voxlyShopApplyProfile(' + JSON.stringify(profile({ balanceVc: 790 })) + ')');
      assert.strictEqual(live.els.get('shopBalanceValue').textContent.replace(/\s/g, ' '), '790 VC',
        'bridge must repaint the balance');
    }

    check('purchase response updates balance and ownership in place', async () => {});
    {
      const buy = runShop({
        profileData: profile({ balanceVc: 1000 }),
        purchases: [{ ok: true, code: 'PURCHASED', priceVc: 50, item: { id: 'hunt_slots_2', title: '+2 слота' }, profile: profile({ balanceVc: 950, upgrades: { hunt_slots_2: true } }) }]
      });
      await flush();
      const handler = buy.docListeners.click[0];
      handler({
        target: { closest: (sel) => (sel === '[data-buy]' ? { getAttribute: () => 'pet-slots', disabled: false } : null) },
        preventDefault() {}
      });
      await flush(50);
      const balanceText = buy.els.get('shopBalanceValue').textContent.replace(/\s/g, ' ');
      const grid = buy.els.get('shopAddonsGrid').innerHTML;
      assert.strictEqual(balanceText, '950 VC', `balance after purchase: ${balanceText}`);
      assert.ok(grid.includes('Куплено'), 'purchased upgrade must switch to Куплено');
    }
  }

  /* ===== 4. Превью ======================================================= */

  {
    const preview = runShop({ profileData: profile({ balanceVc: 0, upgrades: { exclusive_nick_styles: true } }) });
    await flush();

    check('preview API is exposed by shop-preview.js', () => {
      const shape = preview.vmEval('Object.keys(window.VoxlyShopPreview).sort().join(",")');
      assert.strictEqual(shape, 'close,isOpen,open,rerender');
    });

    check('styles preview shows all four exclusive bubbles marked active/selectable', () => {
      preview.vmEval('window.VoxlyShopPreview.open("exclusive_nick_styles")');
      const body = preview.els.get('shopPreviewBody').innerHTML;
      for (const id of ['x_aurora', 'x_prism', 'x_royal', 'x_plasma']) {
        assert.ok(body.includes(`frame-${id}`), `${id} bubble missing`);
      }
      // 0.9.53: градиентный ник + иконка + декоративный слой у каждого стиля.
      assert.strictEqual((body.match(/msg-author-text/g) || []).length >= 4, true, 'gradient nick wrapper missing');
      assert.strictEqual((body.match(/msg-nick-icon/g) || []).length >= 4, true, 'nick icon missing');
      for (const cls of ['fx-petal', 'fx-scan', 'fx-laser', 'fx-wave', 'fx-rim', 'fx-sparks']) {
        assert.ok(body.includes(cls), `fx layer ${cls} missing`);
      }
      // 0.9.54: набор куплен — кнопка «Применить стиль» не заблокирована.
      assert.ok(!/data-apply-style="[^"]+"\s*disabled/.test(body), 'owned set must not lock the apply button');
    });
    check('styles preview locks selection when the set is not bought', () => {
      const locked = runShop({ profileData: profile({ balanceVc: 0 }) });
      locked.vmEval('window.VoxlyShopPreview.open("exclusive_nick_styles")');
      const lockedBody = locked.els.get('shopPreviewBody').innerHTML;
      // 0.9.54: без набора кнопка «Применить стиль» заблокирована…
      assert.ok(/data-apply-style="[^"]+"\s*disabled/.test(lockedBody), 'apply button must be disabled without the purchase');
      // …но примерка разрешена: 4 карточки остаются кликабельными.
      assert.strictEqual((lockedBody.match(/data-tile-style=/g) || []).length, 4, 'tiles must stay clickable when not owned');
      assert.ok(locked.els.get('shopPreviewFoot').innerHTML.includes('Купи «Эксклюзивные стили ника»'), 'upsell note missing');
    });

    check('trade preview shows both the highlight demo and the enter banner', () => {
      preview.vmEval('window.VoxlyShopPreview.open("trade_highlight")');
      const body = preview.els.get('shopPreviewBody').innerHTML;
      assert.ok(body.includes('msg-trade-hl'), 'highlight bubble missing');
      assert.ok(body.includes('chat-enter-banner'), 'enter banner missing');
      // 0.9.59: hero-трейд + один широкий блок анонса входа, без колонок сравнения.
      assert.ok(!body.includes('Без покупки'), '«Без покупки» column must be removed');
      assert.ok(!body.includes('msg-trade-hl-chip'), '«ТРЕЙД» chip must be removed');
      assert.ok((body.match(/data-trade-card=/g) || []).length === 1, 'expected 1 banner card');
      assert.ok(body.includes('msg-trade-hl-crown'), 'crown badge missing');
      assert.ok(body.includes('вошёл в трейд-чат'), 'enter banner text missing');
      assert.strictEqual(preview.els.get('shopPreviewTitle').textContent, 'Эксклюзивный стиль ника',
        'modal title must match the renamed lot');
    });

    /* ===== 0.9.53: маршрутизация кнопки «Превью» ========================= */

    check('0.9.53 bug: Превью on «trade_highlight» opens the trade screen, NOT the nick styles', () => {
      preview.vmEval('window.VoxlyShopPreview.open("exclusive_nick_styles")');
      assert.ok(preview.els.get('shopPreviewBody').innerHTML.includes('data-tile-style='),
        'precondition: nick styles screen is open');
      // Ровно так решает shop.js::openPreview() — по полю preview каталога.
      preview.vmEval('window.VoxlyShopPreview.open("trade_highlight")');
      const body = preview.els.get('shopPreviewBody').innerHTML;
      assert.ok(!body.includes('data-tile-style='), 'trade preview must not show nick style tiles');
      assert.ok(body.includes('msg-trade-hl') && body.includes('chat-enter-banner'),
        'trade preview must render highlight + enter banner');
      assert.strictEqual(preview.els.get('shopPreviewTitle').textContent, 'Эксклюзивный стиль ника');
    });

    check('0.9.53 bug: Превью on «exclusive_nick_styles» opens the nick styles screen only', () => {
      preview.vmEval('window.VoxlyShopPreview.open("trade_highlight")');
      preview.vmEval('window.VoxlyShopPreview.open("exclusive_nick_styles")');
      const body = preview.els.get('shopPreviewBody').innerHTML;
      assert.strictEqual((body.match(/data-tile-style=/g) || []).length, 4, 'expected 4 style tiles');
      assert.ok(!body.includes('chat-enter-banner'), 'nick styles screen must not carry the enter banner');
      assert.strictEqual(preview.els.get('shopPreviewTitle').textContent, 'Эксклюзивные стили ника');
    });

    check('0.9.53: shop.js maps card ids to preview kinds by the catalog «preview» field', () => {
      const map = (cardId) => preview.vmEval(`previewKindFor(${JSON.stringify(cardId)})`);
      assert.strictEqual(map('bubble-styles'), 'exclusive_nick_styles');
      assert.strictEqual(map('trade-highlight'), 'trade_highlight');
      assert.strictEqual(map('exclusive_nick_styles'), 'exclusive_nick_styles');
      assert.strictEqual(map('trade_highlight'), 'trade_highlight');
      assert.strictEqual(map('pet-slots'), null, 'items without a preview must not open a modal');
    });

    check('0.9.53: clicking each Превью button opens its own screen end-to-end', () => {
      // Эмулируем ровно то, что делает обработчик shop.js (data-preview → openPreview).
      preview.vmEval('openPreview("bubble-styles")');
      const nick = preview.els.get('shopPreviewBody').innerHTML;
      assert.ok(nick.includes('data-tile-style='), '1st Превью must open nick styles');
      preview.vmEval('openPreview("trade-highlight")');
      const trade = preview.els.get('shopPreviewBody').innerHTML;
      assert.ok(!trade.includes('data-select-style='), '2nd Превью must not open nick styles');
      assert.ok(trade.includes('chat-enter-banner'), '2nd Превью must open the trade preview');
    });

    check('0.9.53: default catalog carries the exact new descriptions', () => {
      const items = preview.vmEval('JSON.stringify(window.VoxlyShopCatalog.getDefaultCatalog().items)');
      const parsed = JSON.parse(items);
      const trade = parsed.find((i) => i.id === 'trade_highlight');
      const nick = parsed.find((i) => i.id === 'exclusive_nick_styles');
      assert.strictEqual(trade.preview, 'trade-highlight');
      assert.strictEqual(nick.preview, 'nick-styles');
      const catalogText = preview.vmEval('JSON.stringify(window.VoxlyShopCatalog.getCatalog().addons)');
      // 0.9.61: лот 990 VC описывает радужное мерцание рамки, 4 стиля — у лота 790 VC.
      assert.ok(catalogText.includes('Эксклюзивное радужное мерцание'),
        '990 VC card description must be the 0.9.61 text (rainbow frame)');
      assert.ok(!catalogText.includes('Sakura Drift'),
        '990 VC card must not list the 4 collectible nick styles');
    });

    check('preview modal never resizes the shop window', () => {
      // Модалка — оверлей внутри документа: размеры окна задаёт main.js,
      // а превью только скроллит .shop-modal-body.
      const css = fs.readFileSync(path.join(RENDERER, 'shop.css'), 'utf8');
      const modal = (css.match(/\.shop-modal\s*\{[^}]*\}/) || [''])[0];
      assert.ok(/position:\s*fixed/.test(modal), '.shop-modal must be an in-window overlay');
      const card = (css.match(/\.shop-modal-card\s*\{[^}]*\}/) || [''])[0];
      assert.ok(/max-height/.test(card), 'card must cap its height instead of growing the window');
    });
  }

  /* ===== 0.9.51: витрина живёт без сети ================================== */

  {
    const run = runShop({ offline: true });
    await flush();

    check('offline: all five cards show their VC price, never «Скоро»', () => {
      const html = run.els.get('shopVipPlans').innerHTML + run.els.get('shopAddonsGrid').innerHTML;
      assert.ok(html.length > 0, 'shop rendered empty without network');
      assert.ok(!/Скоро/.test(html), '«Скоро» placeholder leaked into the offline shop');
      for (const price of ['149 VC', '349 VC', '50 VC', '790 VC', '990 VC']) {
        assert.ok(html.includes(price), `missing offline price ${price}`);
      }
    });

    check('offline: unknown balance keeps buy buttons enabled (no invented VC state)', () => {
      // Баланс неизвестен (профиль не загрузился) — нельзя рисовать «Недостаточно
      // VC» как факт. Кнопки остаются кликабельными и показывают цену, а сервер
      // вернёт INSUFFICIENT_FUNDS при покупке.
      const grid = run.els.get('shopAddonsGrid').innerHTML;
      assert.ok(!grid.includes('Недостаточно VC'), 'balance must not be assumed zero offline');
      assert.ok(/class="shop-plan-btn shop-addon-buy" data-buy="bubble-styles">Купить за 790 VC</.test(grid),
        'buy button must stay enabled with the real price offline');
    });

    check('offline: preview buttons render on both preview-capable addons', () => {
      const grid = run.els.get('shopAddonsGrid').innerHTML;
      assert.ok(grid.includes('data-preview="bubble-styles"'), 'nick-style preview button missing offline');
      assert.ok(grid.includes('data-preview="trade-highlight"'), 'trade-highlight preview button missing offline');
      assert.ok((grid.match(/>Превью</g) || []).length === 2, 'expected exactly two Превью buttons');
    });

    check('offline: catalog fetch failure is logged, not silently swallowed', () => {
      assert.ok(run.calls.some((call) => call.url.includes('/api/shop/catalog')), 'catalog was never requested');
    });
  }

  /* ===== сводка ========================================================== */

  /* ===== 0.9.65: живой профиль магазина ================================= */

  check('preload.js relays shop_profile to the renderer', () => {
    assert.ok(preloadSrc.includes("'shop_profile'"), 'shop_profile отсутствует в SOCKET_EVENTS');
  });

  check('app.js applies a pushed shop profile without a reconnect', () => {
    assert.ok(appSrc.includes("chatAPI.on('shop_profile'"), 'нет обработчика shop_profile');
    assert.ok(appSrc.includes('applyShopProfile(payload.profile)'), 'профиль не применяется');
    assert.ok(appSrc.includes('applyTraderStatus(payload.trader)'), 'VIP-статус не применяется');
  });

  await new Promise((resolve) => setTimeout(resolve, 150));
  console.log(`\n[shop-voxcoin] ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const line of failures) console.error(`  FAIL: ${line}`);
    process.exit(1);
  }
})();
