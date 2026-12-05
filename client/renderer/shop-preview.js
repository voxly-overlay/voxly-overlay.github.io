'use strict';

/**
 * 0.9.50 — живые превью Магазина («без кота в мешке»).
 *
 *  - exclusive nicks: реальные анимированные пузыри всех эксклюзивных стилей.
 *    Если набор куплен — кнопка «Выбрать» меняет активный стиль через сервер
 *    (POST /api/shop/nick-style), «Активен» помечает текущий.
 *  - trade highlight: показывает вживую выделенное объявление в трейд-чате
 *    (и обычное — для сравнения) и анонс входа в шапке чата.
 *
 * 0.9.53: стили переработаны под коллекционные Nitro-эффекты (Sakura Drift,
 * Cyber Glitch, Solar Sovereign, Shadow Vortex). Разметка совпадает с
 * app.js::decorateNitroBubble (иконка + <i>.msg-author-text + слой .fx), поэтому
 * CSS один и тот же: shop.css скоупит его под .pv-msg.
 *
 * Модалка живёт строго внутри окна 760×678 и не меняет его габариты.
 * Превью рисуются теми же классами, что и настоящий чат (frame-x_*, .msg-trade-hl,
 * .chat-enter-banner), поэтому CSS один на два окна: shop.css повторяет токены
 * style.css, а разметка шаблонов совпадает с app.js.
 */

(function () {
  // 0.9.53: коллекционные Nitro-эффекты. Внутренние id не меняются — их
  // хранит сервер (NICK_STYLE_IDS) и БД, поэтому переработка только визуальная.
  const NICK_STYLES = [
    { id: 'x_aurora', name: 'Sakura Drift', label: 'Сакура · Лепестки', note: 'перламутровый градиент + живые лепестки' },
    { id: 'x_prism', name: 'Cyber Glitch', label: 'Киберпанк · Голограмма', note: 'RGB-глитч, сканлайн и лазер по контуру' },
    { id: 'x_royal', name: 'Solar Sovereign', label: 'Император · Жидкое золото', note: 'бегущее золото, корона и искры' },
    { id: 'x_plasma', name: 'Shadow Vortex', label: 'Бездна · Тёмная материя', note: 'вращающаяся аура и восходящие искры' }
  ];

  // Контурные SVG-иконки перед ником (без эмодзи). Разметка та же, что в
  // app.js::NITRO_ICONS — один CSS на два окна.
  const NICK_ICONS = {
    x_aurora: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2c4.4 4.1 6.6 7.4 6.6 10.4a6.6 6.6 0 11-13.2 0c0-3 2.2-6.3 6.6-10.4z"/><path d="M12 8.6v8.2"/></svg>',
    x_prism: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l8.4 4.4v10L12 21.4 3.6 17V7z"/><path d="M3.6 7L12 11.4 20.4 7M12 11.4v10"/></svg>',
    x_royal: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.2l1.5-9.2 4.7 3.2L12 5l2.8 6.2 4.7-3.2L21 17.2z"/><path d="M3 19.8h18"/></svg>',
    x_plasma: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4L20.2 7v10L12 21.6 3.8 17V7z"/><path d="M12 6.6l4.4 2.5v5.6L12 17.2l-4.4-2.5V9.1z"/></svg>'
  };

  // Декоративные слои пузыря. Ровно та же карта лежит в
  // app.js::NITRO_FX_LAYERS — контракт держит client/test-shop-render.js.
  const NITRO_FX = {
    x_aurora: ['fx-satin', { cls: 'fx-petal', count: 7 }],
    x_prism: ['fx-scan', 'fx-laser', { cls: 'fx-corner', count: 4 }],
    x_royal: ['fx-wave', { cls: 'fx-spark', count: 7 }],
    x_plasma: ['fx-rim', { cls: 'fx-sparks', count: 6 }]
  };

  // Слои завернуты в .fx — без обёртки они позиционировались бы относительно
  // .pv-nick-row и вылезали бы за пузырь (найдено рендер-проверкой 0.9.53).
  function fxHtml(styleId) {
    const spec = NITRO_FX[styleId] || [];
    const inner = spec.map((entry) => {
      if (typeof entry === 'string') return `<span class="${entry}" aria-hidden="true"></span>`;
      const parts = [];
      for (let i = 0; i < entry.count; i += 1) parts.push('<i></i>');
      return `<span class="${entry.cls}" aria-hidden="true">${parts.join('')}</span>`;
    }).join('');
    return `<span class="fx" aria-hidden="true">${inner}</span>`;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function state() {
    return (window.__voxlyShopState && window.__voxlyShopState()) || { profile: null };
  }

  function ownsExclusive() {
    const profile = state().profile;
    return Boolean(profile && profile.upgrades && profile.upgrades.exclusive_nick_styles);
  }

  function selectedStyle() {
    const profile = state().profile;
    return (profile && profile.selectedNickStyle) || null;
  }

  function messageHtml(styleId, nick, text) {
    const icon = NICK_ICONS[styleId] || '';
    return `
      <div class="pv-msg msg frame-${escapeHtml(styleId)}">
        ${fxHtml(styleId)}<span class="pv-author msg-author author-styled">${icon ? `<span class="msg-nick-icon" aria-hidden="true">${icon}</span>` : ''}<i class="msg-author-text">${escapeHtml(nick)}</i></span>
        <span class="pv-text">${escapeHtml(text)}</span>
      </div>`;
  }

  function renderNickStyles(body, foot) {
    const title = $('shopPreviewTitle');
    if (title) title.textContent = 'Эксклюзивные стили ника';
    const owned = ownsExclusive();
    const active = selectedStyle();
    const nick = (state().profile && state().profile.displayName) || 'Твой ник';
    body.innerHTML = `
      <p class="pv-lead">4 коллекционных эффекта, как в Discord Nitro. Так сообщение выглядит в настоящем чате. ${owned ? 'Набор куплен — выбери активный.' : 'Доступно после покупки набора.'}</p>
      <div class="pv-nick-list">
        ${NICK_STYLES.map((style) => `
          <div class="pv-nick-row" data-style="${style.id}">
            ${messageHtml(style.id, nick, 'куплю неона, пишите')}
            <div class="pv-nick-meta">
              <span class="pv-nick-name">${escapeHtml(style.name)}</span>
              <span class="pv-nick-sub">${escapeHtml(style.label)}</span>
              <span class="pv-nick-note">${escapeHtml(style.note)}</span>
            </div>
            <button type="button" class="shop-btn shop-btn-ghost pv-select${active === style.id ? ' is-active' : ''}"
              data-select-style="${style.id}"${owned ? '' : ' disabled'}>
              ${active === style.id ? 'Активен' : 'Выбрать'}
            </button>
          </div>`).join('')}
      </div>`;
    if (foot) {
      foot.hidden = false;
      foot.innerHTML = owned
        ? '<span class="pv-foot-note">Стиль применяется сразу и сохраняется на сервере.</span>'
        : '<span class="pv-foot-note">Купи «Эксклюзивные стили ника» за 790 VC, чтобы примерить и выбрать.</span>';
    }
  }

  function renderTradeHighlight(body, foot) {
    const title = $('shopPreviewTitle');
    if (title) title.textContent = 'Выделение трейда + анонс входа';
    const nick = (state().profile && state().profile.displayName) || 'Твой ник';
    const crown = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l1.5-9 4.5 3 3-6 3 6 4.5-3L21 17z"/><path d="M3 17h18v3H3z"/></svg>';
    body.innerHTML = `
      <p class="pv-lead">Слева обычный трейд, справа — твой с «Выделением»: его видят все участники чата.</p>
      <div class="pv-compare">
        <div class="pv-compare-col">
          <div class="pv-caption">Обычный трейд</div>
          <div class="pv-trade pv-msg msg">
            <span class="pv-author msg-author author-styled">${escapeHtml(nick)}</span>
            <span class="pv-text">Куплю неона за 2 фроста! Пишите в трейд-чат.</span>
          </div>
        </div>
        <div class="pv-compare-col">
          <div class="pv-caption">Выделенный трейд</div>
          <div class="pv-trade pv-msg msg msg-trade-hl">
            <span class="msg-trade-hl-chip">Трейд</span>
            <span class="msg-trade-hl-crown" aria-hidden="true">${crown}</span>
            <span class="pv-author msg-author author-styled">${escapeHtml(nick)}</span>
            <span class="pv-text">Куплю неона за 2 фроста! Пишите в трейд-чат.</span>
          </div>
        </div>
      </div>
      <div class="pv-caption pv-caption--banner">Анонс входа в шапке чата</div>
      <div class="pv-banner-stage">
        <div class="chat-enter-banner pv-banner visible">
          <span class="chat-enter-crown" aria-hidden="true">${crown}</span>
          <span class="chat-enter-text"><strong>${escapeHtml(nick)}</strong> вошёл в трейд-чат</span>
        </div>
      </div>
      <p class="pv-hint">Плашка появляется у всех в шапке на несколько секунд (не чаще 1 раза в 10 минут) и не меняет высоту свёрнутого оверлея (46 px).</p>`;
    if (foot) {
      foot.hidden = true;
      foot.innerHTML = '';
    }
  }

  let openKind = null;

  function openPreview(kind) {
    const modal = $('shopPreviewModal');
    const body = $('shopPreviewBody');
    const foot = $('shopPreviewFoot');
    if (!modal || !body) return;
    // 0.9.53: типы не смешиваются. Неизвестный kind — это ошибка вызова
    // (раньше он молча открывал стили ника и маскировал баг второй кнопки).
    if (kind !== 'trade_highlight' && kind !== 'exclusive_nick_styles') {
      console.warn('[shop:preview] неизвестный вид превью:', kind);
      return;
    }
    openKind = kind;
    if (openKind === 'trade_highlight') renderTradeHighlight(body, foot);
    else renderNickStyles(body, foot);
    modal.hidden = false;
    modal.classList.add('open');
    requestAnimationFrame(() => modal.classList.add('visible'));
  }

  function closePreview() {
    const modal = $('shopPreviewModal');
    if (!modal) return;
    modal.hidden = true;
    modal.classList.remove('open', 'visible');
    openKind = null;
  }

  function rerenderIfOpen() {
    if (!openKind) return;
    const body = $('shopPreviewBody');
    const foot = $('shopPreviewFoot');
    if (!body) return;
    if (openKind === 'trade_highlight') renderTradeHighlight(body, foot);
    else renderNickStyles(body, foot);
  }

  async function selectStyle(styleId) {
    const serverUrl = String((window.shopAPI && window.shopAPI.getServerUrl && window.shopAPI.getServerUrl()) || '')
      .replace(/\/+$/, '');
    if (!serverUrl) return;
    const profile = state().profile || {};
    try {
      const response = await fetch(`${serverUrl}/api/shop/nick-style`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' },
        body: JSON.stringify({
          hwid: window.__voxlyShopAuth ? window.__voxlyShopAuth.hwid || '' : '',
          userId: window.__voxlyShopAuth ? window.__voxlyShopAuth.userId || '' : '',
          username: window.__voxlyShopAuth ? window.__voxlyShopAuth.username || '' : '',
          styleId
        })
      });
      const data = await response.json().catch(() => ({}));
      if (data && data.ok && typeof window.__voxlyShopApplyProfile === 'function') {
        window.__voxlyShopApplyProfile(data.profile);
      }
      rerenderIfOpen();
    } catch (err) {
      console.error('[shop:preview:select]', err);
    }
  }

  function init() {
    const close = $('btnShopPreviewClose');
    if (close) close.addEventListener('click', closePreview);
    const modal = $('shopPreviewModal');
    if (modal) {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) closePreview();
      });
      modal.addEventListener('click', (event) => {
        const target = event.target && event.target.closest ? event.target.closest('[data-select-style]') : null;
        if (target && !target.disabled) selectStyle(target.getAttribute('data-select-style'));
      });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && openKind) {
        // Превью закрывается первым — окно Магазина остаётся открытым.
        event.stopPropagation();
        closePreview();
      }
    }, true);
  }

  window.VoxlyShopPreview = {
    open: openPreview,
    close: closePreview,
    rerender: rerenderIfOpen,
    isOpen: () => Boolean(openKind)
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
