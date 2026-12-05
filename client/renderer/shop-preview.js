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
 * Модалка живёт строго внутри окна 760×678 и не меняет его габариты.
 * Превью рисуются теми же классами, что и настоящий чат (frame-x_*, .msg-trade-hl,
 * .chat-enter-banner), поэтому CSS один на два окна: shop.css повторяет токены
 * style.css, а разметка шаблонов совпадает с app.js.
 */

(function () {
  const NICK_STYLES = [
    { id: 'x_aurora', label: 'Северное сияние', note: 'перелив + свечение' },
    { id: 'x_prism', label: 'Призма', note: 'радужная рамка' },
    { id: 'x_royal', label: 'Королевский', note: 'золото + корона' },
    { id: 'x_plasma', label: 'Плазма', note: 'пульсация' }
  ];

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
    return `
      <div class="pv-msg msg frame-${escapeHtml(styleId)}">
        <span class="pv-author author-styled">${escapeHtml(nick)}</span>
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
      <p class="pv-lead">Так выглядит каждый стиль в настоящем чате. ${owned ? 'Набор куплен — выбери активный.' : 'Доступно после покупки набора.'}</p>
      <div class="pv-nick-list">
        ${NICK_STYLES.map((style) => `
          <div class="pv-nick-row" data-style="${style.id}">
            ${messageHtml(style.id, nick, 'куплю неона, пишите')}
            <div class="pv-nick-meta">
              <span class="pv-nick-name">${escapeHtml(style.label)}</span>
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
    if (title) title.textContent = 'Выделение трейда и анонс входа';
    const nick = (state().profile && state().profile.displayName) || 'Твой ник';
    body.innerHTML = `
      <p class="pv-lead">Сверху — как объявление выглядит у всех участников, ниже — обычное сообщение для сравнения.</p>
      <div class="pv-trade-demo">
        <div class="pv-caption">С «Выделением трейда»</div>
        <div class="pv-trade pv-msg msg msg-trade-hl">
          <span class="msg-trade-hl-chip">Трейд</span>
          <span class="pv-author author-styled">${escapeHtml(nick)}</span>
          <span class="pv-text">Куплю неона за 2 фроста! Пишите в трейд-чат.</span>
        </div>
        <div class="pv-caption">Обычное сообщение</div>
        <div class="pv-trade pv-msg msg">
          <span class="pv-author author-styled">${escapeHtml(nick)}</span>
          <span class="pv-text">Куплю неона за 2 фроста! Пишите в трейд-чат.</span>
        </div>
      </div>
      <div class="pv-caption pv-caption--banner">Анонс входа в шапке чата</div>
      <div class="pv-banner-stage">
        <div class="chat-enter-banner pv-banner">
          <span class="chat-enter-crown" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 17l1.5-9 4.5 3 3-6 3 6 4.5-3L21 17z"/><path d="M3 17h18v3H3z"/></svg>
          </span>
          <span class="chat-enter-text"><strong>${escapeHtml(nick)}</strong> зашёл в чат</span>
        </div>
      </div>
      <p class="pv-hint">Плашка появляется у всех в шапке на несколько секунд и не меняет высоту свёрнутого оверлея (46 px).</p>`;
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
    openKind = kind === 'trade_highlight' ? 'trade_highlight' : 'exclusive_nick_styles';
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
