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
  megaphone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 11-5.8-1.6"/></svg>'
};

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

function renderVipPlans() {
  const host = $('shopVipPlans');
  if (!host) return;
  const catalog = getCatalogData();
  if (!catalog) return;
  host.innerHTML = catalog.vipPlans.map((plan) => {
    const badge = plan.badge ? `<span class="shop-plan-badge">${escapeHtml(plan.badge)}</span>` : '';
    const title = escapeHtml(plan.title).replace('TRADER', '<span class="trader-mini">TRADER</span>');
    return `
      <div class="shop-plan-card${plan.featured ? ' featured' : ''}" data-plan-id="${escapeHtml(plan.id)}">
        ${badge}
        <span class="shop-plan-title">${title}</span>
        <span class="shop-plan-sub">${escapeHtml(plan.subtitle)}</span>
        <button type="button" class="shop-plan-btn" disabled>${escapeHtml(plan.statusLabel)}</button>
      </div>`;
  }).join('');
}

function renderAddons() {
  const host = $('shopAddonsGrid');
  if (!host) return;
  const catalog = getCatalogData();
  if (!catalog) return;
  host.innerHTML = catalog.addons.map((addon) => {
    const icon = ICONS[addon.icon] || '';
    return `
      <div class="shop-addon-card" data-addon-id="${escapeHtml(addon.id)}">
        <span class="holo-icon-box" aria-hidden="true">${icon}</span>
        <span class="shop-addon-title">${escapeHtml(addon.title)}</span>
        <span class="shop-addon-desc">${escapeHtml(addon.description)}</span>
        <span class="shop-soon-pill">${escapeHtml(addon.statusLabel)}</span>
      </div>`;
  }).join('');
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

    setHint('Формат ключа: VOXLY-XXXX-XXXX-XXXX или код друга: VOX-XXXXXX.', true);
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
  window.shopAPI.getState().then((snapshot) => {
    if (!snapshot) return;
    if (snapshot.trader) guard('renderTraderStatus', () => renderTraderStatus(snapshot.trader));
    if (snapshot.referral) guard('renderReferralStatus', () => renderReferralStatus(snapshot.referral));
  }).catch((err) => console.error('[shop:state]', err));
  window.shopAPI.onTraderStatus((status) => guard('renderTraderStatus', () => renderTraderStatus(status)));
  window.shopAPI.onReferralStatus((status) => guard('renderReferralStatus', () => renderReferralStatus(status)));
}

function init() {
  // 1) Закрытие — первым делом, до любых сетевых/IPC вызовов.
  bindClose();

  // 2) Витрина из каталога.
  guard('renderVipBenefits', renderVipBenefits);
  guard('renderVipPlans', renderVipPlans);
  guard('renderAddons', renderAddons);

  // 3) Данные профиля (статус VIP, реферальный код, счётчик).
  guard('loadState', loadState);

  // 4) Формы активации и копирования.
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
