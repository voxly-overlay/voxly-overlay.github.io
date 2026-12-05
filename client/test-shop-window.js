'use strict';

/**
 * 0.9.46 — тесты окна «Магазин Voxly».
 *
 * Проверяет:
 *  1. shop-catalog.js: 2 VIP-тарифа (7/30 дней, бейдж «Популярный» на 30),
 *     3 аддона, статус «FunPay · Скоро», отсутствие эмодзи.
 *  2. shop.html / shop.js / shop-catalog.js — нет системных эмодзи; иконки
 *     только inline-SVG; все иконки каталога описаны в ICONS.
 *  3. main.js: singleton shopWindow 760×678, центрирование, закрытие вместе
 *     с оверлеем, IPC shop:toggle/shop:close/shop:sync/shop:bootstrap.
 *  4. preload.js: мост shopAPI + chatAPI.toggleShop/syncShop/onShopState.
 *  5. app.js: #btnShop → openShopWindow, подсветка .is-open через
 *     shop:window-state, синхронизация статуса (syncShopWindow).
 *  6. Геометрия оверлея не тронута: OVERLAY_WIDTH 384 / COLLAPSED_HEIGHT 46.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const RENDERER = path.join(__dirname, 'renderer');
const read = (file) => fs.readFileSync(file, 'utf8');

const catalog = read(path.join(RENDERER, 'shop-catalog.js'));
const shopHtml = read(path.join(RENDERER, 'shop.html'));
const shopCss = read(path.join(RENDERER, 'shop.css'));
const shopJs = read(path.join(RENDERER, 'shop.js'));
const mainJs = read(path.join(__dirname, 'main.js'));
const preloadJs = read(path.join(__dirname, 'preload.js'));
const appJs = read(path.join(RENDERER, 'app.js'));
const indexHtml = read(path.join(RENDERER, 'index.html'));

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[shop-window] ${name} OK`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[shop-window] ${name} FAIL: ${err.message}`);
  }
}

/* ===== 1. Каталог ========================================================== */

check('catalog: two VIP plans 7/30', () => {
  assert.ok(/id:\s*'vip-7'/.test(catalog), 'vip-7 plan missing');
  assert.ok(/id:\s*'vip-30'/.test(catalog), 'vip-30 plan missing');
  assert.ok(/periodDays:\s*7/.test(catalog) && /periodDays:\s*30/.test(catalog), 'periodDays missing');
});

check('catalog: popular badge on 30 days only', () => {
  const plansBlock = catalog.slice(catalog.indexOf('VIP_PLANS'), catalog.indexOf('VIP_BENEFITS'));
  assert.ok(plansBlock.indexOf("badge: 'Популярный'") > plansBlock.indexOf('vip-30'), 'badge must sit on the 30-day plan');
  assert.ok(!plansBlock.slice(0, plansBlock.indexOf('vip-30')).includes("badge: 'Популярный'"), '7-day plan must not carry the badge');
  assert.ok(/featured:\s*true/.test(catalog), 'featured flag missing');
});

check('catalog: funpay-soon statuses everywhere', () => {
  const statuses = catalog.match(/status:\s*'funpay-soon'/g) || [];
  assert.ok(statuses.length >= 5, `expected >=5 funpay-soon statuses (2 plans + 3 addons), got ${statuses.length}`);
});

check('catalog: three addons with exact titles', () => {
  assert.ok(catalog.includes('+2 слота Охоты за петом'), 'addon 1 missing');
  assert.ok(catalog.includes('Отслеживай до 5 петов одновременно'), 'addon 1 description missing');
  assert.ok(catalog.includes('Эксклюзивные стили ника'), 'addon 2 missing');
  // 0.9.53: описание набора переписано под коллекционные Nitro-эффекты.
  assert.ok(catalog.includes('4 коллекционных живых эффекта ника'), 'addon 2 description missing');
  assert.ok(catalog.includes('Эксклюзивный стиль ника'), 'addon 3 missing');
  // 0.9.61: точный текст карточки «Эксклюзивный стиль ника» — радужное мерцание рамки.
  assert.ok(catalog.includes('Эксклюзивное радужное мерцание'), 'addon 3 description missing');
  assert.ok(!catalog.includes('Sakura Drift'), 'addon 3 must not list the 4 collectible styles');
  assert.ok(catalog.includes('золотой анонс входа на текущем сервере и в общем трейд-чате навсегда'), 'addon 3 banner text missing');
});

check('catalog: vip benefits are current (no Beta wording)', () => {
  for (const title of ['Автоскан трейдов', 'Охота за петом + кнопка Go', '4 премиум-стиля ника', 'Ускоренные кулдауны']) {
    assert.ok(catalog.includes(title), `benefit missing: ${title}`);
  }
  assert.ok(!/Beta|бета/i.test(catalog), 'catalog must not mention Beta');
});

check('catalog: meta carries funpay note and referral defaults', () => {
  assert.ok(catalog.includes('Оплата через FunPay — в разработке'), 'payment note missing');
  assert.ok(/friendsPerReward:\s*3/.test(catalog), 'friendsPerReward missing');
  assert.ok(/rewardHours:\s*24/.test(catalog), 'rewardHours missing');
  assert.ok(catalog.includes('Введи ключ с FunPay или код друга (VOX-...)'), 'activation placeholder missing');
});

check('catalog: exports for node and window', () => {
  assert.ok(/module\.exports\s*=/.test(catalog), 'module.exports missing');
  assert.ok(/window\.VoxlyShopCatalog\s*=/.test(catalog), 'window export missing');
});

/* ===== 2. Эмодзи-гигиена =================================================== */

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

check('emoji: none in shop files', () => {
  for (const [name, text] of [['shop.html', shopHtml], ['shop.js', shopJs], ['shop-catalog.js', catalog], ['shop.css', shopCss]]) {
    const found = text.match(new RegExp(EMOJI_RE.source, 'gu')) || [];
    assert.strictEqual(found.length, 0, `${name} contains emoji: ${found.join(' ')}`);
  }
});

check('emoji: shop.js uses inline SVG icons only', () => {
  assert.ok(/const ICONS\s*=\s*\{/.test(shopJs), 'ICONS map missing');
  assert.ok(/host\.innerHTML\s*=/.test(shopJs), 'renderers must build markup via innerHTML');
  const iconCount = (shopJs.match(/<svg viewBox="0 0 24 24"/g) || []).length;
  assert.ok(iconCount >= 7, `expected >=7 SVG icons in ICONS, got ${iconCount}`);
});

check('icons: every catalog icon key has a drawing', () => {
  const keys = [...catalog.matchAll(/icon:\s*'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 7, `catalog icons: ${keys.length}`);
  for (const key of keys) {
    assert.ok(new RegExp('\\n\\s*' + key + ":\\s*'<svg").test(shopJs), `ICONS missing key: ${key}`);
  }
});

/* ===== 3. HTML/CSS структура магазина ====================================== */

check('shop.html: header layout', () => {
  assert.ok(shopHtml.includes('Магазин Voxly'), 'title missing');
  // 0.9.50: текст плашки приходит с сервера (/api/shop/catalog → display.shopBadge).
  assert.ok(/id="shopPaymentBadgeText"/.test(shopHtml), 'payment badge slot missing');
  assert.ok(shopHtml.includes('1 VC = 1 ₽'), 'fallback payment text missing');
  assert.ok(/id="shopBalanceValue"/.test(shopHtml), 'VC balance pill missing');
  assert.ok(shopHtml.includes('M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z'), 'bag icon missing');
  assert.ok(/id="btnShopClose"/.test(shopHtml), 'close button missing');
  assert.ok(/id="shopStatus"/.test(shopHtml) && shopHtml.includes('Статус:'), 'status plate missing');
});

check('shop.html: sections and footer present', () => {
  assert.ok(shopHtml.includes('TRADER'), 'TRADER tag missing');
  assert.ok(/id="shopBenefitList"/.test(shopHtml), 'benefits host missing');
  assert.ok(/id="shopVipPlans"/.test(shopHtml), 'plans host missing');
  assert.ok(/id="shopAddonsGrid"/.test(shopHtml), 'addons host missing');
  assert.ok(shopHtml.includes('Пригласи друзей — получи VIP бесплатно'), 'referral title missing');
  assert.ok(/id="shopReferralCode"/.test(shopHtml), 'referral code missing');
  assert.ok(/id="btnShopCopyReferral"/.test(shopHtml), 'copy button missing');
  assert.ok(shopHtml.includes('Активировать ключ или код друга'), 'activation title missing');
  assert.ok(/id="shopActivationInput"/.test(shopHtml), 'activation input missing');
  assert.ok(/id="btnShopApply"/.test(shopHtml), 'apply button missing');
});

check('shop.css: holo design system 1:1', () => {
  assert.ok(/\.shop-holo-wrap\s*\{[^}]*padding:\s*1px;/.test(shopCss), '1px gradient wrap missing');
  assert.ok(/\.shop-holo-wrap\s*\{[^}]*border-radius:\s*14px;/.test(shopCss), '14px radius missing');
  assert.ok(/linear-gradient\(135deg,\s*#a3e635,\s*#22d3ee,\s*#a855f7,\s*#a3e635\)/.test(shopCss), 'gradient colors missing');
  assert.ok(/background-size:\s*300% 300%/.test(shopCss), '300% gradient size missing');
  assert.ok(/animation:\s*holo-border 6s linear infinite/.test(shopCss), 'holo-border animation missing');
  assert.ok(/\.shop-shell\s*\{[^}]*background:\s*#12121a;/.test(shopCss), 'shell background missing');
  assert.ok(/\.shop-shell\s*\{[^}]*border-radius:\s*13px;/.test(shopCss), 'shell radius missing');
  assert.ok(/\.holo-icon-box\s*\{[^}]*width:\s*27px;/.test(shopCss), 'icon box size missing');
  assert.ok(/\.holo-icon-box\s*\{[^}]*border-radius:\s*9px;/.test(shopCss), 'icon box radius missing');
  assert.ok(/border:\s*1px solid #27272a/.test(shopCss), 'icon box border missing');
  assert.ok(/background:\s*#18181f/.test(shopCss), 'icon box background missing');
  assert.ok(/-webkit-app-region:\s*drag/.test(shopCss), 'drag region missing on header');
  assert.ok(/-webkit-app-region:\s*no-drag/.test(shopCss), 'no-drag missing');
  assert.ok(/font-family:\s*'Segoe UI',\s*Roboto,\s*Helvetica,\s*Arial,\s*sans-serif/.test(shopCss), 'font stack missing');
  assert.ok(/'Cascadia Code',\s*Consolas,\s*monospace/.test(shopCss), 'mono stack missing');
  assert.ok(/linear-gradient\(90deg,\s*#f59e0b,\s*#ef4444\)/.test(shopCss), 'TRADER amber gradient missing');
  assert.ok(/linear-gradient\(90deg,\s*#a3e635,\s*#22d3ee\)/.test(shopCss), 'title gradient missing');
  assert.ok(/color:\s*#34d399/.test(shopCss), 'success color missing');
  assert.ok(/color:\s*#fca5a5/.test(shopCss), 'error color missing');
});

check('shop.css: svg stroke spec', () => {
  const svgRules = shopCss.match(/svg\s*\{[^}]*\}/g) || [];
  const withStroke = svgRules.filter((rule) => /stroke:\s*currentColor/.test(rule) && /stroke-width:\s*2/.test(rule));
  assert.ok(withStroke.length >= 3, 'svg stroke-width: 2 + currentColor rules missing');
});

/* ===== 4. shop.js логика =================================================== */

check('shop.js: renders from catalog, not hardcoded', () => {
  assert.ok(/VoxlyShopCatalog/.test(shopJs), 'catalog import missing');
  assert.ok(/renderVipBenefits/.test(shopJs) && /renderVipPlans/.test(shopJs) && /renderAddons/.test(shopJs), 'render fns missing');
});

check('shop.js: trader status renders TRADER badge + expiry', () => {
  assert.ok(/trader-badge/.test(shopJs), 'TRADER badge missing');
  assert.ok(/до \$\{escapeHtml\(expires\)\}/.test(shopJs), 'expiry date missing');
  assert.ok(/Базовый/.test(shopJs), 'base status missing');
});

check('shop.js: activation routes key vs friend code', () => {
  assert.ok(/VOXLY-\[A-Z0-9\]\{4\}-\[A-Z0-9\]\{4\}-\[A-Z0-9\]\{4\}/.test(shopJs), 'trader key pattern missing');
  assert.ok(/VOX-\[A-Z0-9\]\{6\}/.test(shopJs), 'referral pattern missing');
  assert.ok(/activateTrader/.test(shopJs), 'activateTrader call missing');
  assert.ok(/applyReferral/.test(shopJs), 'applyReferral call missing');
});

check('shop.js: closes via Esc and button', () => {
  assert.ok(/event\.key !== 'Escape'/.test(shopJs), 'Escape handler missing');
  assert.ok(/shopAPI\.close\(\)/.test(shopJs), 'shopAPI.close call missing');
});

/* ===== 5. main.js: окно-синглтон ========================================== */

check('main: shop window singleton + size', () => {
  assert.ok(/let shopWindow = null;/.test(mainJs), 'shopWindow variable missing');
  assert.ok(/const SHOP_WIDTH = 760;/.test(mainJs), 'SHOP_WIDTH missing');
  assert.ok(/const SHOP_HEIGHT = 678;/.test(mainJs), 'SHOP_HEIGHT missing');
  assert.ok(/function createShopWindow\(\)/.test(mainJs), 'createShopWindow missing');
  assert.ok(/function toggleShopWindow\(\)/.test(mainJs), 'toggleShopWindow missing');
  assert.ok(/function closeShopWindow\(\)/.test(mainJs), 'closeShopWindow missing');
});

check('main: window options', () => {
  const block = mainJs.slice(mainJs.indexOf('function createShopWindow'), mainJs.indexOf('function closeShopWindow'));
  assert.ok(/frame:\s*false/.test(block), 'frame:false missing');
  assert.ok(/transparent:\s*true/.test(block), 'transparent missing');
  assert.ok(/resizable:\s*false/.test(block), 'resizable:false missing');
  assert.ok(/alwaysOnTop:\s*true/.test(block), 'alwaysOnTop missing');
  assert.ok(/skipTaskbar:\s*true/.test(block), 'skipTaskbar missing');
  assert.ok(/preload:\s*path\.join\(__dirname,\s*'preload\.js'\)/.test(block), 'preload missing');
});

check('main: centered on active display via workArea', () => {
  const block = mainJs.slice(mainJs.indexOf('function resolveShopBounds'), mainJs.indexOf('function notifyShopState'));
  assert.ok(/getDisplayNearestPoint|getCursorScreenPoint/.test(mainJs), 'active display resolution missing');
  assert.ok(/workAreaSize/.test(block), 'workAreaSize missing');
  assert.ok(/origin\.x \+ \(origin\.width - width\) \/ 2/.test(block), 'x centering missing');
  assert.ok(/origin\.y \+ \(origin\.height - height\) \/ 2/.test(block), 'y centering missing');
});

check('main: shop closes with overlay + on quit', () => {
  assert.ok(/closeShopWindow\(\);\s*\n\s*mainWindow = null;/.test(mainJs), 'closed handler must close shop first');
  assert.ok(/will-quit[\s\S]{0,200}shopWindow\.destroy\(\)/.test(mainJs), 'will-quit destroy missing');
});

check('main: IPC surface', () => {
  assert.ok(/ipcMain\.on\('shop:toggle'/.test(mainJs), 'shop:toggle missing');
  assert.ok(/ipcMain\.on\('shop:close'/.test(mainJs), 'shop:close missing');
  assert.ok(/ipcMain\.on\('shop:sync'/.test(mainJs), 'shop:sync missing');
  assert.ok(/ipcMain\.handle\('shop:bootstrap'/.test(mainJs), 'shop:bootstrap missing');
  assert.ok(/ipcMain\.handle\('shop:get-state'/.test(mainJs), 'shop:get-state missing');
  assert.ok(/sendToShop\('shop:trader-status'/.test(mainJs), 'trader-status forwarding missing');
  assert.ok(/sendToShop\('shop:referral-status'/.test(mainJs), 'referral-status forwarding missing');
});


/* ===== 10. 0.9.49: вёрстка магазина не может снова «наехать» ============== */

check('shop.css: shell is the single scroll container', () => {
  const shell = (shopCss.match(/\.shop-shell\s*\{[^}]*\}/) || [''])[0];
  assert.ok(shell, '.shop-shell rule missing');
  assert.ok(/overflow-y:\s*auto/.test(shell), '.shop-shell must scroll vertically (overflow-y: auto)');
  assert.ok(!/overflow:\s*hidden/.test(shell), '.shop-shell must not hide overflow — rows get clipped');
  assert.ok(!/height:\s*\d+px/.test(shell), '.shop-shell must follow the window size, not a fixed height');
});

check('shop.css: shop-body never swallows the sections', () => {
  const body = (shopCss.match(/\.shop-body\s*\{[^}]*\}/) || [''])[0];
  assert.ok(body, '.shop-body rule missing');
  assert.ok(/flex:\s*0 0 auto/.test(body), '.shop-body must not be flex-shrinkable (that caused the overlap)');
  assert.ok(!/overflow:\s*hidden/.test(body), '.shop-body must not clip children');
});

check('shop.css: vip section does not shrink below its cards', () => {
  const vip = (shopCss.match(/\.shop-section-vip\s*\{[^}]*\}/) || [''])[0];
  assert.ok(vip, '.shop-section-vip rule missing');
  assert.ok(/flex:\s*0 0 auto/.test(vip), '.shop-section-vip must not shrink (flex: 0 0 auto)');
});

check('shop.css: addon/footer sections stay in normal flow', () => {
  const addons = (shopCss.match(/\.shop-section-addons\s*\{[^}]*\}/) || [''])[0];
  const footer = (shopCss.match(/\.shop-footer\s*\{[^}]*\}/) || [''])[0];
  for (const [name, rule] of [['.shop-section-addons', addons], ['.shop-footer', footer]]) {
    assert.ok(rule, name + ' rule missing');
    assert.ok(!/position:\s*(absolute|fixed)/.test(rule), name + ' must stay in normal flow');
  }
});

check('shop.css: no fixed shell geometry (window size drives the layout)', () => {
  const shell = (shopCss.match(/\.shop-shell\s*\{[^}]*\}/) || [''])[0];
  assert.ok(/width:\s*100%/.test(shell) && /height:\s*100%/.test(shell), '.shop-shell must be 100%/100%');
  const wrap = (shopCss.match(/\.shop-holo-wrap\s*\{[^}]*\}/) || [''])[0];
  assert.ok(/position:\s*fixed/.test(wrap) && /inset:\s*0/.test(wrap), '.shop-holo-wrap must fill the window');
});

check('shop-element order in shop.html keeps sections sequential', () => {
  const order = ['shop-header', 'shop-section-vip', 'shop-section-addons', 'shop-footer'];
  let cursor = -1;
  for (const cls of order) {
    const at = shopHtml.indexOf(cls);
    assert.ok(at > cursor, cls + ' is out of document order');
    cursor = at;
  }
});

/* ===== 6. preload bridges ================================================== */

check('preload: chatAPI gains shop methods', () => {
  assert.ok(/toggleShop:\s*\(\) => ipcRenderer\.send\('shop:toggle'\)/.test(preloadJs), 'toggleShop missing');
  assert.ok(/syncShop:\s*\(payload\) => ipcRenderer\.send\('shop:sync', payload\)/.test(preloadJs), 'syncShop missing');
  assert.ok(/onShopState:/.test(preloadJs), 'onShopState missing');
});

check('preload: shopAPI bridge exists', () => {
  assert.ok(/exposeInMainWorld\('shopAPI'/.test(preloadJs), 'shopAPI missing');
  assert.ok(/getState:\s*\(\) => ipcRenderer\.invoke\('shop:get-state'\)/.test(preloadJs), 'getState missing');
  assert.ok(/activateTrader/.test(preloadJs), 'activateTrader missing');
  assert.ok(/applyReferral/.test(preloadJs), 'applyReferral missing');
  assert.ok(/shop:trader-status/.test(preloadJs), 'trader-status listener missing');
  assert.ok(/shop:referral-status/.test(preloadJs), 'referral-status listener missing');
});

/* ===== 7. app.js wiring ==================================================== */

check('app: btnShop opens shop window', () => {
  assert.ok(/\$\('btnShop'\)\.addEventListener\('click', openShopWindow\)/.test(appJs), 'click handler missing');
  assert.ok(/function openShopWindow\(\)/.test(appJs), 'openShopWindow missing');
  assert.ok(/chatAPI\.toggleShop\(\)/.test(appJs), 'toggleShop call missing');
});

check('app: is-open follows shop:window-state', () => {
  assert.ok(/onShopState\(/.test(appJs), 'onShopState subscription missing');
  assert.ok(/function setShopButtonOpen\(/.test(appJs), 'setShopButtonOpen missing');
  assert.ok(/classList\.toggle\('is-open', open === true\)/.test(appJs), 'is-open toggle missing');
  assert.ok(/setAttribute\('aria-expanded'/.test(appJs), 'aria-expanded missing');
});

check('app: syncs trader + referral + auth to shop', () => {
  assert.ok(/function syncShopWindow\(\)/.test(appJs), 'syncShopWindow missing');
  assert.ok(/auth:\s*buildAuth\(\)/.test(appJs), 'auth sync missing');
  assert.ok(/trader:\s*\{\s*\.\.\.state\.trader\s*\}/.test(appJs), 'trader sync missing');
  assert.ok(/referralCode:/.test(appJs), 'referral sync missing');
  assert.ok(/syncShopWindow\(\);/.test(appJs.split('function syncShopWindow')[0]), 'applyTraderStatus must call syncShopWindow');
});

/* ===== 8. Геометрия оверлея не тронута ==================================== */

check('overlay geometry untouched', () => {
  assert.ok(/const OVERLAY_WIDTH = 404;/.test(mainJs), 'OVERLAY_WIDTH must stay 404');
  assert.ok(/const COLLAPSED_HEIGHT = 46;/.test(mainJs), 'COLLAPSED_HEIGHT must stay 46');
  assert.ok(/id="btnShop" class="holo-btn holo-shop shop"/.test(indexHtml), 'btnShop markup must stay');
});

/* ===== 9. 0.9.47: регресс на инициализацию shop.js ======================== */

check('shop.js reads the catalog through one normaliser', () => {
  assert.ok(/function getCatalogData\(\)/.test(shopJs), 'getCatalogData helper missing');
  assert.ok(!/const catalog = window\.VoxlyShopCatalog\b/.test(shopJs), 'shop.js must not read window.VoxlyShopCatalog.vipPlans directly');
  assert.ok(/if \(!catalog\) return;/.test(shopJs), 'renderers must bail out when the catalog is missing');
});

check('shop.js binds close before any IPC work', () => {
  const initBody = shopJs.slice(shopJs.indexOf('function init()'));
  const closeAt = initBody.indexOf('bindClose()');
  const stateAt = initBody.indexOf('loadState');
  assert.ok(closeAt > 0, 'bindClose() call missing in init');
  assert.ok(stateAt > closeAt, 'close must be bound before state loading');
  assert.ok(/event\.key !== 'Escape'/.test(shopJs), 'Escape guard missing');
  assert.ok(/function closeShop\(\)/.test(shopJs), 'closeShop helper missing');
});

check('shop.js guards every render section', () => {
  assert.ok(/function guard\(/.test(shopJs), 'guard() missing');
  for (const label of ['renderVipBenefits', 'renderVipPlans', 'renderAddons', 'loadState']) {
    assert.ok(shopJs.includes("guard('" + label + "'"), label + ' is not guarded');
  }
});

check('shop.css: close button explicitly no-drag', () => {
  assert.ok(/\.shop-close\s*\{[^}]*-webkit-app-region:\s*no-drag/.test(shopCss), '.shop-close missing no-drag');
  assert.ok(/pointer-events:\s*auto/.test(shopCss), 'pointer-events: auto missing');
});

console.log(`\n[shop-window] ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const line of failures) console.error(`  FAIL: ${line}`);
  process.exit(1);
}
