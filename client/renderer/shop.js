'use strict';

/**
 * 0.9.46: логика отдельного окна «Магазин Voxly» (shop.html).
 *
 * Данные берёт из shop-catalog.js (window.VoxlyShopCatalog). Статус VIP и
 * реферальный код приходят из главного процесса через window.shopAPI
 * (preload.js exposes `shopAPI` для этого окна).
 */

const $ = (id) => document.getElementById(id);

const ICONS = {
  scan: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 012-2h2"/><path d="M17 3h2a2 2 0 012 2v2"/><path d="M21 17v2a2 2 0 01-2 2h-2"/><path d="M7 21H5a2 2 0 01-2-2v-2"/><path d="M7 12h10"/></svg>',
  paw: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 012-4"/><path d="M4 16c2.5 3 6.5 5 10 5 3 0 5-1.5 5-4 0-3-2.5-6-6-7"/></svg>',
  palette: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 011.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  slots: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 17.5h7M17.5 14v7"/></svg>',
  frame: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01"/></svg>',
  megaphone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 11-5.8-1.6"/></svg>',
  // 0.9.50: контурная иконка «Превью» (без эмодзи)
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>'
};

/* ===== 0.9.50: состояние витрины ========================================== */

// Последний снапшот профиля с сервера (баланс VC, VIP, купленные улучшения).
let shopProfile = null;
// Каталог с сервера (цены меняются в админке без пересборки .exe).
let remoteCatalog = null;

/**
 * Единая точка доступа к каталогу. shop-catalog.js отдаёт
 * window.VoxlyShopCatalog = { shopCatalog, getCatalog, iconKeys }, т.е. данные
 * лежат на уровень глубже (shopCatalog.vipPlans). В 0.9.46 shop.js читал
 * window.VoxlyShopCatalog.vipPlans напрямую => undefined.map => падение init,
 * пустые секции и не навешенные обработчики. Раннером ниже принимаем оба
 * варианта (плоский и вложенный), поэтому loader может меняться.
 */
function getCatalogData() {
  const api = (typeof window !== 'undefined' && window.VoxlyShopCatalog) || null;
  if (!api) {
    console.error('[shop] каталог не загружен: window.VoxlyShopCatalog отсутствует');
    return null;
  }
  if (typeof api.getCatalog === 'function') {
    try {
      const data = api.getCatalog();
      if (data && Array.isArray(data.vipPlans)) return data;
    } catch (err) {
      console.error('[shop] getCatalog() не отработал:', err);
    }
  }
  if (api.shopCatalog && Array.isArray(api.shopCatalog.vipPlans)) return api.shopCatalog;
  if (Array.isArray(api.vipPlans)) return api;
  console.error('[shop] неподдерживаемая форма каталога:', Object.keys(api));
  return null;
}

function formatVc(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return `${n.toLocaleString('ru-RU')} VC`;
}

function normalizeIdentityHwid(value) {
  const hwid = typeof value === 'string' ? value.trim() : '';
  return hwid === 'undefined' || hwid === 'null' ? '' : hwid;
}

/* 0.9.62: единая точка идентичности.
 * `shopFetch` обновляет `__voxlyShopAuth` ПОСЛЕ проверки готовности, а
 * `shopPost` собирает тело через `shopIdentity()` — на первом действии (покупка
 * из превью до первого GET) auth мог быть ещё пуст, тело уходило без hwid,
 * сервер резолвил пустой ключ → NO_IDENTITY / гость. Теперь тело собирает сам
 * shopFetch уже после `ready()`. */
function shopIdentity() {
  const auth = (window.__voxlyShopAuth || null) || {};
  return {
    hwid: normalizeIdentityHwid(auth.hwid),
    userId: auth.userId || '',
    username: auth.username || ''
  };
}

async function shopResolveAuth() {
  // Auth (HWID/ник) готовит главный процесс; ждём его, иначе идентичность пустая.
  if (window.shopAPI && typeof window.shopAPI.ready === 'function') {
    try {
      const auth = await window.shopAPI.ready();
      if (auth && typeof auth === 'object') window.__voxlyShopAuth = auth;
    } catch (err) {
      console.error('[shop:ready]', err);
    }
  }
  return shopIdentity();
}

async function shopFetch(path, options, postBody, withQuery) {
  const ident = await shopResolveAuth();
  let urlPath = path;
  if (withQuery) {
    const query = new URLSearchParams(Object.entries(ident).filter(([, v]) => v !== '' && v != null));
    urlPath = `${path}?${query.toString()}`;
  }
  const url = String((window.shopAPI && window.shopAPI.getServerUrl && window.shopAPI.getServerUrl()) || '')
    .replace(/\/+$/, '');
  if (!url) throw new Error('server url missing');
  // 0.9.62: тело POST собирается ПОСЛЕ ready(), с уже известным hwid.
  const init = postBody ? { ...options, body: JSON.stringify({ ...ident, ...postBody }) } : options;
  // 0.9.67: app.fetch падает на заглушке Tuna → preload повторяет запрос через
  // node в главном процессе и отдаёт { ok, status, ctype, body } с JSON-строкой.
  const result = window.shopAPI && typeof window.shopAPI.apiFetch === 'function'
    ? await window.shopAPI.apiFetch(`${url}${urlPath}`, init)
    : await (async () => {
      const response = await fetch(`${url}${urlPath}`, init);
      // Response настоящего fetch умеет .text(); тестовые моки отдают .json().
      const text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
      return { ok: response.ok, status: response.status, body: text };
    })();
  if (!result || result.reason) {
    throw new Error(`NETWORK: ${(result && result.reason) || 'fetch failed'}`);
  }
  let data = {};
  try { data = JSON.parse(result.body); } catch (_) { data = {}; }
  return data && typeof data === 'object' ? data : {};
}

async function shopPost(path, body) {
  return shopFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' }
  }, body || {});
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ===== Рендер каталога ===================================================== */

function renderVipBenefits() {
  const host = $('shopBenefitList');
  if (!host) return;
  const catalog = getCatalogData();
  if (!catalog) return;
  host.innerHTML = catalog.vipBenefits.map((benefit) => {
    const icon = ICONS[benefit.icon] || '';
    return `
      <li class="shop-benefit-item">
        <span class="holo-icon-box" aria-hidden="true">${icon}</span>
        <span class="shop-benefit-text">
          <span class="shop-benefit-title">${escapeHtml(benefit.title)}</span>
          <span class="shop-benefit-desc">${escapeHtml(benefit.description)}</span>
        </span>
      </li>`;
  }).join('');
}

/**
 * 0.9.50: id витрины (shop-catalog.js) ≠ id товара на сервере. Клиентские id
 * остались от 0.9.46, серверные — канонические для покупок и профиля.
 * Без этой карты «Купить» уходил бы с несуществующим itemId (ITEM_NOT_FOUND),
 * а «Куплено» никогда не подсвечивалось.
 */
const SERVER_ITEM_IDS = {
  'vip-7': 'trader_7d',
  'vip-30': 'trader_30d',
  'pet-slots': 'hunt_slots_2',
  'bubble-styles': 'exclusive_nick_styles',
  'trade-highlight': 'trade_highlight'
};

// 0.9.63: клиентские id карточек, за которыми стоит серверный товар с другим
// id. Нужны для itemById(): опрос каталога карточки берёт serverId из неё.
const CARD_ITEMS_WITH_SERVER_ID = new Set(Object.keys(SERVER_ITEM_IDS));

function serverItemId(id) {
  // 0.9.63: карточка аддона хранит серверный id в `serverId` (shop-catalog.js),
  // а карта ниже — только фолбэк для старых плоских каталогов. Без этого
  // serverItemId('pet-slots') возвращал 'pet-slots' -> ITEM_NOT_FOUND.
  // Опрашиваем ТОЛЬКО карточки-аддоны: если звать itemById(id) для уже
  // серверного id, тот через serverItemId() уходит в бесконечную рекурсию.
  const card = CARD_ITEMS_WITH_SERVER_ID.has(id) ? itemById(id, true) : null;
  if (card && card.serverId) return String(card.serverId);
  return SERVER_ITEM_IDS[id] || id;
}

function itemById(id, resolved) {
  // 0.9.63: `resolved === true` значит «id уже серверный» — повторно через
  // serverItemId() его не пропускаем (иначе itemById <-> serverItemId
  // зацикливались на аддонах pet-slots / bubble-styles / trade-highlight).
  const serverId = resolved === true ? String(id) : serverItemId(id);
  if (remoteCatalog && Array.isArray(remoteCatalog.items)) {
    const found = remoteCatalog.items.find((item) => item.id === serverId);
    if (found) return found;
  }
  // 0.9.53: локальный дефолтный каталог — источник `preview`/`priceVc`, когда
  // ответа сервера ещё нет. Без него previewKindFor() оставался без поля
  // `preview` в первые секунды после запуска и уходил в фолбэк по id.
  const local = typeof window !== 'undefined' && window.VoxlyShopCatalog
    && typeof window.VoxlyShopCatalog.getDefaultCatalog === 'function'
    ? window.VoxlyShopCatalog.getDefaultCatalog()
    : null;
  if (local && Array.isArray(local.items)) {
    const found = local.items.find((item) => item.id === serverId);
    if (found) return found;
  }
  return null;
}

/**
 * Кнопка покупки: «Купить за X VC» / «Куплено» / «Недостаточно VC».
 * Разовые улучшения при повторной покупке получают «Куплено» навсегда.
 */
function planButton(plan) {
  const item = itemById(plan.id);
  const price = item ? Number(item.priceVc) || 0 : 0;
  const owned = Boolean(shopProfile && shopProfile.upgrades && shopProfile.upgrades[serverItemId(plan.id)]);
  if (item && item.permanent && owned) {
    return { label: 'Куплено', cls: 'shop-plan-btn owned', disabled: true };
  }
  const balance = shopProfile ? Number(shopProfile.balanceVc) || 0 : 0;
  if (!item || item.enabled === false) {
    return { label: 'Скоро', cls: 'shop-plan-btn', disabled: true };
  }
  if (shopProfile && balance < price) {
    return { label: `Купить за ${formatVc(price)}`, cls: 'shop-plan-btn short', disabled: false, note: 'Недостаточно VC' };
  }
  return { label: `Купить за ${formatVc(price)}`, cls: 'shop-plan-btn', disabled: false, price };
}

function planHtml(plan) {
  const button = planButton(plan);
  const badge = plan.badge ? `<span class="shop-plan-badge">${escapeHtml(plan.badge)}</span>` : '';
  const title = escapeHtml(plan.title).replace('TRADER', '<span class="trader-mini">TRADER</span>');
  return `
      <div class="shop-plan-card${plan.featured ? ' featured' : ''}${button.disabled && button.label === 'Куплено' ? ' owned' : ''}" data-plan-id="${escapeHtml(plan.id)}">
        ${badge}
        <span class="shop-plan-title">${title}</span>
        <span class="shop-plan-sub">${escapeHtml(plan.subtitle)}</span>
        ${button.note ? `<span class="shop-plan-note">${escapeHtml(button.note)}</span>` : ''}
        <button type="button" class="${button.cls}" data-buy="${escapeHtml(plan.id)}"${button.disabled ? ' disabled' : ''}>${escapeHtml(button.label)}</button>
      </div>`;
}

function renderVipPlans() {
  const host = $('shopVipPlans');
  if (!host) return;
  const catalog = getCatalogData();
  if (!catalog) return;
  host.innerHTML = catalog.vipPlans.map(planHtml).join('');
}

function addonHtml(addon) {
  const icon = ICONS[addon.icon] || '';
  const item = itemById(addon.id);
  const button = planButton({ id: addon.id, permanent: true });
  const price = item ? formatVc(item.priceVc) : '';
  const canPreview = item && item.preview;
  return `
      <div class="shop-addon-card${button.disabled && button.label === 'Куплено' ? ' owned' : ''}" data-addon-id="${escapeHtml(addon.id)}">
        <span class="holo-icon-box" aria-hidden="true">${icon}</span>
        <span class="shop-addon-title">${escapeHtml(addon.title)}</span>
        <span class="shop-addon-desc">${escapeHtml(addon.description)}</span>
        <span class="shop-addon-price">${escapeHtml(price)}</span>
        ${button.note ? `<span class="shop-plan-note">${escapeHtml(button.note)}</span>` : ''}
        <div class="shop-addon-actions">
          ${canPreview ? `<button type="button" class="shop-btn shop-btn-ghost shop-preview-btn" data-preview="${escapeHtml(addon.id)}">${ICONS.eye}<span>Превью</span></button>` : ''}
          <button type="button" class="${button.cls} shop-addon-buy" data-buy="${escapeHtml(addon.id)}"${button.disabled ? ' disabled' : ''}>${escapeHtml(button.label)}</button>
        </div>
      </div>`;
}

function renderAddons() {
  const host = $('shopAddonsGrid');
  if (!host) return;
  const catalog = getCatalogData();
  if (!catalog) return;
  host.innerHTML = catalog.addons.map(addonHtml).join('');
}

/* ===== 0.9.50: баланс VC и каталог с сервера ============================== */

function renderBalance() {
  const host = $('shopBalance');
  const value = $('shopBalanceValue');
  if (!host || !value) return;
  const balance = shopProfile ? Math.max(0, Math.round(Number(shopProfile.balanceVc) || 0)) : 0;
  value.textContent = formatVc(balance);
  host.classList.toggle('is-zero', balance === 0);
}

function renderShopBadge() {
  const host = $('shopPaymentBadgeText');
  if (!host) return;
  const display = remoteCatalog && remoteCatalog.display ? remoteCatalog.display : null;
  if (display && display.shopBadge) host.textContent = display.shopBadge;
}

async function refreshCatalog() {
  try {
    const data = await shopFetch('/api/shop/catalog');
    if (data && data.ok && Array.isArray(data.items)) {
      remoteCatalog = data;
      renderShopBadge();
      return { ok: true };
    }
    console.warn('[shop:catalog] сервер вернул пустой каталог, витрина на локальных ценах');
    return { ok: false };
  } catch (err) {
    console.error('[shop:catalog]', err && err.message ? err.message : err);
    return { ok: false };
  }
}

/** Полный перерендер витрины по актуальному профилю. */
function renderAll() {
  guard('renderVipBenefits', renderVipBenefits);
  guard('renderVipPlans', renderVipPlans);
  guard('renderAddons', renderAddons);
  guard('renderBalance', renderBalance);
  // Открытое превью перерисовывается тем же профилем («Активен»/«Выбрать»).
  if (window.VoxlyShopPreview && window.VoxlyShopPreview.isOpen()) {
    guard('previewRerender', () => window.VoxlyShopPreview.rerender());
  }
}

/**
 * 0.9.53: какой экран превью открывать.
 *
 * Раньше в модалку уходил id карточки витрины (`bubble-styles` /
 * `trade-highlight`), а shop-preview.js знал только серверные id
 * (`exclusive_nick_styles` / `trade_highlight`). Любой неизвестный id
 * схлопывался в `exclusive_nick_styles`, поэтому «Превью» на карточке
 * «Выделение трейда в чате» открывало стили ника.
 *
 * Источник истины — поле `preview` каталога (`nick-styles` /
 * `trade-highlight`, п.12.5 `server/clientShopService.js`), фолбэк —
 * карта клиентских id. Возвращает `null`, если у товара превью нет.
 */
const PREVIEW_KINDS = {
  'nick-styles': 'exclusive_nick_styles',
  'trade-highlight': 'trade_highlight'
};
const PREVIEW_BY_CLIENT_ID = {
  'bubble-styles': 'exclusive_nick_styles',
  'trade-highlight': 'trade_highlight'
};

function previewKindFor(itemId) {
  if (!itemId) return null;
  const item = itemById(itemId);
  if (item && item.preview && PREVIEW_KINDS[item.preview]) return PREVIEW_KINDS[item.preview];
  if (PREVIEW_KINDS[itemId]) return PREVIEW_KINDS[itemId];
  return PREVIEW_BY_CLIENT_ID[itemId] || null;
}

// Мост для shop-preview.js: профиль-читалка и применение выбранного стиля.
function openPreview(itemId) {
  if (!window.VoxlyShopPreview) {
    console.error('[shop] shop-preview.js не загружен');
    return;
  }
  const kind = previewKindFor(itemId);
  if (!kind) {
    console.warn('[shop] у товара нет превью:', itemId);
    return;
  }
  window.VoxlyShopPreview.open(kind);
}

async function refreshProfile() {
  try {
    // 0.9.62: query-строку собираем внутри shopFetch — там уже известен auth
    // после ready(). Раньше identity подставлялась ДО ожидания и уходила пустой.
    const data = await shopFetch('/api/shop/profile', undefined, null, true);
    if (data && data.ok) {
      shopProfile = data;
      renderAll();
    }
  } catch (err) {
    console.error('[shop:profile]', err);
  }
}

/**
 * 0.9.66: окно открыли раньше первого join. preload тогда отдал пустой auth,
 * профиль получился гостевым (0 VC), а следующий shop:sync уже никто не
 * слушал — баланс оставался нулевым до закрытия окна. Теперь главный процесс
 * присылает поздний hwid/ник, а здесь мы сразу перечитываем профиль.
 */
function watchShopAuth() {
  if (!window.shopAPI || typeof window.shopAPI.onShopAuth !== 'function') return;
  window.shopAPI.onShopAuth((auth) => {
    if (!auth || typeof auth !== 'object') return;
    window.__voxlyShopAuth = auth;
    refreshProfile();
  });
}

async function buyItem(itemId) {
  const button = document.querySelector(`[data-buy="${itemId}"]`);
  if (button) button.disabled = true;
  try {
    // На сервер уходит канонический id товара (см. SERVER_ITEM_IDS).
    const result = await shopPost('/api/shop/purchase', { itemId: serverItemId(itemId) });
    if (result && result.ok && result.profile) {
      shopProfile = result.profile;
      renderAll();
      // 0.9.63: покупка TRADER меняет статус в шапке сразу. Ответ
      // /api/shop/purchase отдаёт isTrader/vipUntil, а не trader-объект —
      // раньше шапка оставалась «Базовый» до переоткрытия окна.
      if (result.profile.isTrader) {
        renderTraderStatus({
          isTrader: true,
          expiresAt: result.profile.vipUntil || null,
          daysLeft: result.profile.vipUntil
            ? Math.max(0, Math.ceil((new Date(result.profile.vipUntil).getTime() - Date.now()) / 86400000))
            : 0
        });
      }
      setHint(`Покупка завершена: ${result.item && result.item.title ? result.item.title : itemId}.`, false);
    } else if (result) {
      if (result.profile) shopProfile = result.profile;
      renderAll();
      setHint(result.reason || 'Покупка не прошла.', true);
    }
  } catch (err) {
    console.error('[shop:buy]', err);
    if (button) button.disabled = false;
    setHint('Ошибка связи с сервером.', true);
  }
}

/* ===== Статус VIP ========================================================= */

function renderTraderStatus(status) {
  const host = $('shopStatus');
  const value = $('shopStatusValue');
  if (!host || !value) return;
  const active = status && status.isTrader === true;
  host.classList.toggle('has-trader', active);
  if (!active) {
    value.textContent = 'Базовый';
    return;
  }
  const expires = status.expiresAt ? formatTraderDate(status.expiresAt) : null;
  const days = Number(status.daysLeft) || 0;
  value.innerHTML = `<span class="trader-badge">TRADER</span>` +
    (expires ? `<span class="trader-expires">до ${escapeHtml(expires)} (${days > 0 ? `${days} дн.` : 'истекает'})</span>` : '');
}

function formatTraderDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

/* ===== Реферальная программа ============================================== */

function renderReferralStatus(status) {
  if (!status || status.ok === false) return;
  const code = $('shopReferralCode');
  if (code && status.referralCode) code.textContent = status.referralCode;
  const progress = $('shopReferralProgress');
  if (progress) {
    const inBlock = Number(status.progress) || 0;
    const perReward = Number(status.friendsPerReward) || 3;
    const hours = Number(status.rewardHours) || 24;
    progress.textContent = `Приглашено: ${inBlock} / ${perReward} друзей → +${hours} ч. VIP`;
  }
}

async function copyReferralCode() {
  const codeEl = $('shopReferralCode');
  const hint = $('shopActivationHint');
  const code = (codeEl && codeEl.textContent) || '';
  if (!code || code.includes('······')) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(code);
    } else {
      const area = document.createElement('textarea');
      area.value = code;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    if (hint) setHint('Код скопирован!', false);
  } catch (err) {
    console.error('[shop:copy]', err);
    if (hint) setHint(`Скопируйте вручную: ${code}`, true);
  }
}

/* ===== Активация ключа / кода друга ======================================= */

function setHint(text, isError) {
  const hint = $('shopActivationHint');
  if (!hint) return;
  hint.textContent = text || '';
  hint.className = `shop-hint${isError ? ' error' : (text ? ' ok' : '')}`;
}

const TRADER_KEY_PATTERN = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
// 0.9.50: коды пополнения VoxCoin — VOXLY-XXXX-XXXX (номинал VC).
const VC_CODE_PATTERN = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const REFERRAL_CODE_PATTERN = /^VOX-[A-Z0-9]{6}$/;

async function applyActivation() {
  const input = $('shopActivationInput');
  if (!input) return;
  const value = input.value.trim().toUpperCase();
  if (!value) {
    setHint('Введите ключ или код друга.', true);
    return;
  }

  const button = $('btnShopApply');
  if (button) button.disabled = true;

  try {
    if (VC_CODE_PATTERN.test(value)) {
      setHint('Активируем код пополнения...', false);
      const result = await shopPost('/api/shop/redeem', { code: value });
      if (result && result.ok) {
        input.value = '';
        if (result.profile) shopProfile = result.profile;
        renderAll();
        setHint(`Код активирован: +${formatVc(result.amountVc)} на баланс.`, false);
      } else {
        setHint((result && result.reason) || 'Код не принят.', true);
      }
      return;
    }

    if (TRADER_KEY_PATTERN.test(value)) {
      setHint('Проверяем ключ...', false);
      const result = await window.shopAPI.activateTrader({ key: value });
      if (result && result.ok) {
        input.value = '';
        setHint('Ключ активирован — статус TRADER включён.', false);
        if (result.status) renderTraderStatus(result.status);
      } else {
        setHint((result && (result.reason || result.code)) || 'Ключ не принят.', true);
      }
      return;
    }

    if (REFERRAL_CODE_PATTERN.test(value)) {
      setHint('Проверяем код друга...', false);
      const result = await window.shopAPI.applyReferral({ code: value });
      if (result && result.ok) {
        input.value = '';
        setHint('Код применён! +12 ч. VIP после 15 минут игры.', false);
        if (result.status) renderReferralStatus(result.status);
      } else {
        setHint((result && (result.reason || result.code)) || 'Код не принят.', true);
      }
      return;
    }

    setHint('Формат: ключ VOXLY-XXXX-XXXX-XXXX, код пополнения VOXLY-XXXX-XXXX или код друга VOX-XXXXXX.', true);
  } catch (err) {
    console.error('[shop:activate]', err);
    setHint('Ошибка связи с сервером.', true);
  } finally {
    if (button) button.disabled = false;
  }
}

/* ===== Инициализация ====================================================== */

/** Безопасный вызов: падение одной секции не должно ломать остальные. */
function guard(label, fn) {
  try {
    fn();
  } catch (err) {
    console.error('[shop] ' + label + ' упал:', err);
  }
}

function closeShop() {
  if (window.shopAPI) window.shopAPI.close();
  else window.close();
}

function bindClose() {
  const close = $('btnShopClose');
  if (close) {
    close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeShop();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeShop();
  });
}

/**
 * Статус VIP и рефералка. Основной путь — снимок из main (shop:get-state),
 * который оверлей прислал через shop:sync ещё до открытия окна; дальше —
 * живые обновления событиями shop:trader-status / shop:referral-status.
 */
function loadState() {
  if (!window.shopAPI) return;
  // 0.9.51: подписки — ДО любых await. Раньше onTraderStatus/onReferralStatus
  // навешивались после интерактивного shop:get-state, и статус, пришедший
  // между bootstrap и подпиской, терялся (рефералка оставалась VOX-......).
  window.shopAPI.onTraderStatus((status) => {
    guard('renderTraderStatus', () => renderTraderStatus(status));
    // VIP продлён из другого окна → обновляем кнопки.
    refreshProfile();
  });
  window.shopAPI.onReferralStatus((status) => guard('renderReferralStatus', () => renderReferralStatus(status)));
  window.shopAPI.getState().then((snapshot) => {
    if (!snapshot) return;
    if (snapshot.trader) guard('renderTraderStatus', () => renderTraderStatus(snapshot.trader));
    if (snapshot.referral) guard('renderReferralStatus', () => renderReferralStatus(snapshot.referral));
  }).catch((err) => console.error('[shop:state]', err));
}

function init() {
  // 0) 0.9.50: мост состояния для shop-preview.js (до первого рендера).
  // 0.9.58: покупка из футера модалки превью. Модалка живёт в том же окне и
// не знает ни баланса, ни очереди покупок — исполняет shop.js.
window.shopConsumePreviewBuy = (itemId) => {
  if (!itemId) return;
  buyItem(itemId);
};
window.__voxlyShopState = () => ({ profile: shopProfile });
  window.__voxlyShopApplyProfile = (profile) => {
    if (profile && profile.ok) {
      shopProfile = profile;
      renderAll();
    }
  };

  // 1) Закрытие — первым делом, до любых сетевых/IPC вызовов.
  bindClose();

  // 2) Витрина из каталога.
  // 0.9.51: цены, кнопки покупки и «Превью» берём из локального дефолтного
  // каталога СРАЗУ — до сети и IPC. Раньше без ответа /api/shop/catalog
  // в itemById() возвращал null и все 5 карточек висели на «Скоро» без превью.
  if (!remoteCatalog) {
    try {
      const api = window.VoxlyShopCatalog;
      const fallback = api && typeof api.getDefaultCatalog === 'function' ? api.getDefaultCatalog() : null;
      if (fallback && Array.isArray(fallback.items)) remoteCatalog = fallback;
    } catch (err) {
      console.error('[shop] локальный каталог не собран:', err);
    }
  }
  guard('renderVipBenefits', renderVipBenefits);
  guard('renderVipPlans', renderVipPlans);
  guard('renderAddons', renderAddons);

  // 3) Данные профиля (статус VIP, реферальный код, счётчик).
  guard('loadState', loadState);

  // 3a) 0.9.50: серверные каталог/профиль (цены, баланс VC, купленное).
  // 0.9.66: подписка на поздний auth — ДО первого refreshProfile, иначе
  // окно, открытое до join, остаётся гостем с «Баланс: 0 VC».
  guard('watchShopAuth', watchShopAuth);
  guard('refreshCatalog', () => { refreshCatalog(); });
  guard('refreshProfile', () => { refreshProfile(); });

  // 4) Баланс: клик фокусирует поле ввода кода.
  const balanceBtn = $('shopBalance');
  if (balanceBtn) {
    balanceBtn.addEventListener('click', () => {
      const input = $('shopActivationInput');
      if (!input) return;
      input.scrollIntoView({ block: 'nearest' });
      input.focus();
    });
  }

  // 5) Покупки и превью (делегирование, витрина перерисовывается).
  document.addEventListener('click', (event) => {
    const buy = event.target && event.target.closest && event.target.closest('[data-buy]');
    if (buy && !buy.disabled) {
      event.preventDefault();
      buyItem(buy.getAttribute('data-buy'));
      return;
    }
    const preview = event.target && event.target.closest && event.target.closest('[data-preview]');
    if (preview) {
      event.preventDefault();
      openPreview(preview.getAttribute('data-preview'));
    }
  });

  // 6) Формы активации и копирования.
  const apply = $('btnShopApply');
  if (apply) apply.addEventListener('click', applyActivation);
  const copy = $('btnShopCopyReferral');
  if (copy) copy.addEventListener('click', copyReferralCode);
  const input = $('shopActivationInput');
  if (input) {
    input.addEventListener('input', (event) => {
      event.target.value = event.target.value.toUpperCase();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        applyActivation();
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', init);
