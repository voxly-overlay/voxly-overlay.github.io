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

  /**
   * Разметка пузыря — 1:1 с app.js::decorateNitroBubble():
   * .fx (z1) + .msg-author > .msg-nitro-badge > [.msg-nick-icon] <i>.msg-author-text> + .msg-text (z2).
   * 0.9.54: плашка ника — капсула-бейдж, как в «Настройках профиля».
   */
  function messageHtml(styleId, nick, text, extraClass) {
    const icon = NICK_ICONS[styleId] || '';
    return `
      <div class="pv-msg msg frame-${escapeHtml(styleId)}${extraClass ? ' ' + extraClass : ''}">
        ${fxHtml(styleId)}<span class="pv-author msg-author author-styled"><span class="msg-nitro-badge">${icon ? `<span class="msg-nick-icon" aria-hidden="true">${icon}</span>` : ''}<i class="msg-author-text">${escapeHtml(nick)}</i></span></span>
        <span class="msg-text pv-text">${escapeHtml(text)}</span>
      </div>`;
  }

  /* 0.9.54: выбранный в сетке стиль — примерка разрешена и без покупки. */
  let heroStyle = null;

  function heroStyleId() {
    const active = selectedStyle();
    if (heroStyle && NICK_STYLES.some((st) => st.id === heroStyle)) return heroStyle;
    return active || NICK_STYLES[0].id;
  }

  function renderNickStyles(body, foot) {
    const title = $('shopPreviewTitle');
    if (title) title.textContent = 'Эксклюзивные стили ника';
    const owned = ownsExclusive();
    const active = selectedStyle();
    const nick = (state().profile && state().profile.displayName) || 'METADPS';
    const current = heroStyleId();
    const meta = NICK_STYLES.find((st) => st.id === current) || NICK_STYLES[0];
    const isApplied = active === current;
    body.innerHTML = `
      <div class="pv-hero">
        <div class="pv-hero-caption">Предпросмотр</div>
        <div class="pv-hero-stage" data-hero-stage>
          ${messageHtml(current, nick, 'привет, куплю неона', 'pv-hero-msg')}
          <span class="pv-hero-note">Плашка ника, живой эффект и текст сообщения — так это видно в чате.</span>
        </div>
        <div class="pv-hero-actions">
          <span class="pv-hero-name">${escapeHtml(meta.name)}<small>${escapeHtml(meta.label)}</small></span>
          <button type="button" class="shop-btn shop-btn-primary pv-apply${isApplied ? ' is-active' : ''}"
            data-apply-style="${current}"${owned ? '' : ' disabled'}>
            ${isApplied ? 'Активен' : (owned ? 'Применить стиль' : 'Применить · нужно купить')}
          </button>
        </div>
      </div>
      <div class="pv-grid2">
        ${NICK_STYLES.map((style) => `
          <button type="button" class="pv-tile${style.id === current ? ' is-active' : ''}" data-tile-style="${style.id}">
            <span class="pv-tile-check" aria-hidden="true">✓</span>
            <span class="pv-tile-msg">${messageHtml(style.id, nick, 'куплю неона')}</span>
            <span class="pv-tile-name">${escapeHtml(style.name)}</span>
            <span class="pv-tile-sub">${escapeHtml(style.label)}</span>
            <span class="pv-tile-note">${escapeHtml(style.note)}</span>
          </button>`).join('')}
      </div>`;
    if (foot) {
      foot.hidden = false;
      foot.innerHTML = owned
        ? '<span class="pv-foot-note">Выбери стиль в сетке и нажми «Применить стиль» — он включится в чате.</span>'
        : '<span class="pv-foot-note">Примерь любой из 4 стилей. Купи «Эксклюзивные стили ника» за 790 VC, чтобы применить его в чате.</span>';
    }
  }

  function tradeCardHtml(kind, nick, crown) {
    if (kind === 'hl') {
      return [
        // 0.9.60: ник в превью — коллекционный стиль (Sakura Drift) с радужным
        // мерцанием рамки, как в окне «Эксклюзивные стили ника».
        '<div class="pv-trade pv-msg msg msg-trade-hl frame-x_aurora">',
        '  <span class="msg-trade-hl-crown" aria-hidden="true">' + crown + '</span>',
        '  <span class="pv-author msg-author author-styled"><i class="msg-author-text">' + escapeHtml(nick) + '</i></span>',
        '  <span class="pv-text">Куплю неона за 2 фроста! Пишите в трейд-чат.</span>',
        '</div>'
      ].join('');
    }
    if (kind === 'banner') {
      return [
        '<div class="chat-enter-banner pv-banner is-preview">',
        '  <span class="chat-enter-crown" aria-hidden="true">' + crown + '</span>',
        '  <span class="chat-enter-text"><strong><i class="msg-author-text">' + escapeHtml(nick) + '</i></strong> вошёл в трейд-чат</span>',
        '</div>'
      ].join('');
    }
    return '';
  }

  /**
   * Реальный ник зрителя — тот же источник, что у окна стилей ника.
   * Профиль магазина приходит от сервера и до ответа displayName пуст;
   * в этом случае берём ник сокета из shop:bootstrap, чтобы модалка никогда
   * не показывала «Твой ник» (0.9.58).
   */
  function viewerNick() {
    const profile = state().profile;
    const fromProfile = profile && typeof profile.displayName === 'string' ? profile.displayName.trim() : '';
    if (fromProfile) return fromProfile.slice(0, 24);
    const auth = window.__voxlyShopAuth || {};
    const fromAuth = String(auth.username || auth.displayName || '').trim();
    if (fromAuth) return fromAuth.slice(0, 24);
    return 'Игрок';
  }

  /**
   * 0.9.58: один предпросмотр на эффект. Раньше трейд-карточка рисовалась
   * дважды (в hero и в левой колонке), а плашка входа — без эталона
   * «выключено/включено», из-за чего капсула выглядела пустой. Теперь:
   *  - hero — выделенный трейд ровно один раз;
   *  - ниже две колонки: «обычный трейд» против «твоё выделение»;
   *  - футер с подписью и кнопкой, как в окне «Эксклюзивные стили ника».
   */
  function renderTradeHighlight(body, foot) {
    const title = $('shopPreviewTitle');
    if (title) title.textContent = 'Эксклюзивный стиль ника';
    const nick = viewerNick();
    const crown = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l1.5-9 4.5 3 3-6 3 6 4.5-3L21 17z"/><path d="M3 17h18v3H3z"/></svg>';
    body.innerHTML = [
      '<div class="pv-hero">',
      '  <div class="pv-hero-caption">Твой ник и трейд в чате</div>',
      '  <div class="pv-hero-stage pv-hero-stage--trade" data-hero-stage>' + tradeCardHtml('hl', nick, crown) + '</div>',
      '  <div class="pv-hero-note">Эксклюзивное радужное мерцание рамки твоих сообщений и трейдов — в общем чате и в трейд-чате.</div>',
      '</div>',
      '<div class="pv-caption pv-caption--banner">Анонс входа в шапке</div>',
      '<div class="pv-banner-solo" data-trade-card="banner-on">',
      '  <div class="pv-hero-stage pv-banner-solo-stage">' + tradeCardHtml('banner', nick, crown) + '</div>',
      '  <div class="pv-hero-note">При входе на текущий сервер и в общий трейд-чат в шапке появляется плашка с твоим ником.</div>',
      '</div>'
    ].join('');
    if (foot) foot.hidden = true;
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
    heroStyle = null;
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
    try {
      // 0.9.62: auth ждём через shopAPI.ready() — тот же путь, что у shop.js.
      // Прямое чтение __voxlyShopAuth могло застать пустую идентичность.
      let auth = window.__voxlyShopAuth || {};
      if (window.shopAPI && typeof window.shopAPI.ready === 'function') {
        try {
          const ready = await window.shopAPI.ready();
          if (ready && typeof ready === 'object') auth = ready;
        } catch (err) {
          console.error('[shop:preview:ready]', err);
        }
      }
      // 0.9.67: apiFetch = fetch из окна + повтор через node в main при
      // HTML-заглушке Tuna (та же причина «0 VC», что в shop.js).
      const result = window.shopAPI && typeof window.shopAPI.apiFetch === 'function'
        ? await window.shopAPI.apiFetch(`${serverUrl}/api/shop/nick-style`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' },
          body: JSON.stringify({
            hwid: auth.hwid || '',
            userId: auth.userId || '',
            username: auth.username || '',
            styleId
          })
        })
        : null;
      let data = {};
      if (result) {
        try { data = JSON.parse(result.body || '{}'); } catch (_) { data = {}; }
      } else {
        const response = await fetch(`${serverUrl}/api/shop/nick-style`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' },
          body: JSON.stringify({
            hwid: auth.hwid || '',
            userId: auth.userId || '',
            username: auth.username || '',
            styleId
          })
        });
        data = await response.json().catch(() => ({}));
      }
      if (data && data.ok && typeof window.__voxlyShopApplyProfile === 'function') {
        window.__voxlyShopApplyProfile(data.profile);
      }
      rerenderIfOpen();
    } catch (err) {
      console.error('[shop:preview:select]', err);
    }
  }

  /**
   * 0.9.58: кнопка в футере превью. Покупку исполняет shop.js (единственный
   * владелец профиля и баланса), здесь только закрываем модалку и отдаём
   * клик через мост — превью не должно иметь своей копии логики покупки.
   */
  function buyFromPreview(itemId) {
    closePreview();
    if (typeof window.shopConsumePreviewBuy === 'function') {
      window.shopConsumePreviewBuy(itemId);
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
        const start = event.target && event.target.closest ? event.target : null;
        if (!start) return;
        // 0.9.54: клик по карточке сетки мгновенно переключает крупный предпросмотр.
        const tile = start.closest('[data-tile-style]');
        if (tile) {
          heroStyle = tile.getAttribute('data-tile-style');
          rerenderIfOpen();
          return;
        }
        // «Применить стиль» — серверный выбор (только когда набор куплен).
        const apply = start.closest('[data-apply-style]');
        if (apply && !apply.disabled) {
          heroStyle = apply.getAttribute('data-apply-style');
          selectStyle(heroStyle);
          rerenderIfOpen();
          return;
        }
        // 0.9.58: кнопка действия в футере превью выделения трейда.
        const buy = start.closest('[data-preview-buy]');
        if (buy && !buy.disabled) {
          buyFromPreview(buy.getAttribute('data-preview-buy'));
          return;
        }
        // Совместимость со старой разметкой.
        const legacy = start.closest('[data-select-style]');
        if (legacy && !legacy.disabled) selectStyle(legacy.getAttribute('data-select-style'));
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
