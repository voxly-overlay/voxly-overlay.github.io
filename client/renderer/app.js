'use strict';

const $ = (id) => document.getElementById(id);

const FALLBACK_USER = {
  username: 'Guest_RU',
  userId: '0',
  placeId: '920587237',
  jobId: 'local-test-server',
  hwid: ''
};

const ADOPT_ME_PLACE_ID = '920587237';
// 0.9.13: официальные плейсы Adopt Me! (universeId 383310974). Телепорт в
// Trading Hub — это другой placeId, поэтому оверлей и «Текущий сервер» должны
// считать «в игре» весь белый список, а не только основной остров.
// Источник истины — window.VoxlyJoin.ADOPT_ME_PLACE_IDS (join-link.js).
const ADOPT_ME_PLACES = Object.freeze({
  920587237: 'Adopt Me!',
  101395111990323: 'Trading Hub v2',
  132388544979740: 'Trading Hub'
});
const ADOPT_ME_PLACE_IDS = Object.freeze(Object.keys(ADOPT_ME_PLACES));
// 0.9.10: версия контракта item-visuals, которую умеет этот app.js.
// Рендер ленты разрешён только когда window.VoxlyItemVisuals.RENDER_API_VERSION
// совпадает: иначе в собранный asar уехала старая IIFE (0.9.4 — бейджи ДО
// имени, без иконок), и чат должен показать строку как обычный текст.
const ITEM_VISUALS_API_VERSION = '0.9.10';
const IDLE_FADE_MS = 5000;
const LOCAL_RULES_ID = 'local-rules';
const CHAT_RULES_TEXT = '🛡 Правила Voxly: запрещены мат, оскорбления, обман (скам), любая реклама и ссылки на сторонние сайты/соцсети. Нарушители автоматически блокируются.';

const PLACE_NAMES = ADOPT_ME_PLACES;

const state = {
  currentTab: 'server',
  messages: { server: [], trade: [] },
  seen: new Set(),
  hiddenUsers: new Set(),
  user: { ...FALLBACK_USER },
  connected: false,
  connectionDown: false,
  inGame: false,
  gameKey: '',
  collapsed: false,
  online: 1,
  totalOnline: 1,
  version: appVersion(),
  gameOnline: 0,
  reportUser: '',
  reportText: '',
  reportHwid: '',
  // 0.9.18: статус репортов текущего HWID (ложные жалобы, запрет, мут).
  reportStatus: null,
  trader: { isTrader: false, expiresAt: null, daysLeft: 0, key: null },
  frameStyle: 'default',
  referral: null,
  playSecondsSent: 0,
  // 0.9.50: купленные улучшения Магазина (серверный профиль VoxCoin).
  shopUpgrades: {},
  shopBalanceVc: 0
};

// App version for the overlay header. The packaged user agent carries it
// (`roblox-chat-overlay-client/<version>`), so the first paint is already
// correct; init() then refines it from app:get-config.
function appVersion() {
  const match = /roblox-chat-overlay-client\/([\d.]+)/.exec(navigator.userAgent || '');
  return match ? match[1] : '0.0.0';
}

function isAdoptMePlace(placeId) {
  return ADOPT_ME_PLACE_IDS.indexOf(String(placeId == null ? '' : placeId)) !== -1;
}

function placeLabel(placeId) {
  return PLACE_NAMES[String(placeId)] || (placeId ? `Place ${placeId}` : 'Roblox');
}

// 0.9.52: hwid никогда не уходит строкой "undefined"/"null" или пустотой.
// Раньше `state.user.hwid` мог быть undefined на первом join (preload ещё не
// отдал HWID), и сервер видел буквальную строку — ломалось сопоставление
// аккаунта по HWID. Только валидная непустая строка или "".
function normalizeHwid(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return '';
  return trimmed;
}

function buildAuth() {
  return {
    username: state.user.username || 'Guest_RU',
    userId: String(state.user.userId || '0'),
    placeId: String(state.user.placeId || '0'),
    jobId: String(state.user.jobId || 'local-test-server'),
    hwid: normalizeHwid(state.user.hwid),
    frameStyle: state.frameStyle
  };
}

let fadeTimer = null;
let pointerInside = false;

function wakeOverlay() {
  const overlay = $('overlay');
  overlay.classList.add('dense');
  if (fadeTimer) clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => {
    fadeTimer = null;
    if (!pointerInside) $('overlay').classList.remove('dense');
  }, IDLE_FADE_MS);
}

function bindAutoFade() {
  const overlay = $('overlay');
  const input = $('msgInput');

  overlay.addEventListener('mouseenter', () => {
    pointerInside = true;
    wakeOverlay();
  });

  overlay.addEventListener('mouseleave', () => {
    pointerInside = false;
    // Give the user 5 seconds after leaving before fading out.
    wakeOverlay();
  });

  overlay.addEventListener('mousedown', wakeOverlay);
  overlay.addEventListener('keydown', wakeOverlay);
  input.addEventListener('input', wakeOverlay);
}

function updateHeader() {
  const roomCount = Math.max(1, Number(state.online) || 0);
  const totalOnline = Math.max(roomCount, Number(state.totalOnline) || 0);
  // 0.9.32: Holo-шапка — версия и счётчики разнесены по своим элементам.
  const server = $('holoServerCount');
  const online = $('holoOnlineCount');
  const version = $('holoVersion');
  if (server) server.textContent = String(roomCount);
  if (online) online.textContent = String(totalOnline);
  if (version) version.textContent = state.connected ? `v${state.version}` : `v${state.version} • …`;
  const counters = $('holoCounters');
  if (counters) counters.title = state.connected
    ? `Сервер: ${roomCount} | Онлайн: ${totalOnline}`
    : 'Подключение...';
  $('statusDot').classList.toggle('offline', !state.connected);
}

// 0.9.7: иконки предметов должны быть абсолютными URL (страница — file://).
// Держим базовый адрес сервера в VoxlyItemVisuals в актуальном состоянии.
function syncItemVisualsServerBase(explicitUrl) {
  const visuals = window.VoxlyItemVisuals;
  if (!visuals || typeof visuals.setServerBase !== 'function') return null;
  let url = explicitUrl;
  if (!url) {
    try {
      url = window.chatAPI.getServerUrl();
    } catch (err) {
      url = '';
    }
  }
  const applied = visuals.setServerBase(url);
  // Сменился адрес — иконки в чате надо перерисовать с новыми URL.
  if (applied !== syncItemVisualsServerBase.last) {
    syncItemVisualsServerBase.last = applied;
    chatLookupSource = null;
    if (state.messages[state.currentTab]) renderMessages();
  }
  return applied;
}
syncItemVisualsServerBase.last = null;

// 0.9.4: карта предметов для чата (иконки/бейджи). Держим в одном месте,
// чтобы не пересобирать Map на каждое сообщение при каждой перерисовке.
let chatLookupCache = null;
let chatLookupSource = null;
// 0.9.11: база цен живёт в window.WFLUI.items() (wfl-ui.js: «0.9.4: доступ к
// базе цен для рендера чата»). Раньше здесь читался window.VoxlyWFL, которого
// не существует: chatLookup() всегда возвращал ПУСТОЙ Map, поэтому в живом окне
// предметы не распознавались и иконки не рисовались (видны были только бейджи).
function wflItemsSource() {
  if (window.WFLUI && typeof window.WFLUI.items === 'function') {
    const items = window.WFLUI.items();
    if (items && items.length) return items;
  }
  if (window.VoxlyWFL && typeof window.VoxlyWFL.items === 'function') {
    const items = window.VoxlyWFL.items();
    if (items && items.length) return items;
  }
  return null;
}

function chatLookup() {
  try {
    const source = wflItemsSource();
    if (!source) return chatLookupCache || new Map();
    if (chatLookupSource !== source) {
      chatLookupSource = source;
      chatLookupCache = window.VoxlyItemVisuals && window.VoxlyItemVisuals.lookupFrom
        ? window.VoxlyItemVisuals.lookupFrom(source)
        : new Map();
    }
    return chatLookupCache;
  } catch (err) {
    return chatLookupCache || new Map();
  }
}

function renderMessages() {
  if (state.currentTab === 'wfl') return;
  const box = $('chatBox');
  const list = state.messages[state.currentTab] || [];
  const fragment = document.createDocumentFragment();
  // 0.9.5: один lookup на всю отрисовку. Раньше chatLookup() вызывался внутри
  // forEach и Map пересобиралась на каждое сообщение.
  const lookup = chatLookup();

  if (!list.length && !state.connectionDown) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Сообщений пока нет';
    fragment.appendChild(empty);
  }

  // 0.9.19: фильтр ленты «Общего Трейд-чата» (поиск по пету/нику, сторона
  // сделки, чип «🎯 Охота»). Действует только во вкладке trade — в «Текущем
  // сервере» и WFL фильтра нет, там feedFilter() отдаёт пропускающий предикат.
  const filterFn = feedFilter();
  let shown = 0;

  list.forEach((message) => {
    if (message.type === 'user' && state.hiddenUsers.has(String(message.author).toLowerCase())) {
      return;
    }
    if (filterFn && !filterFn(message)) return;
    shown += 1;

    const row = document.createElement('div');

    if (message.type === 'system') {
      row.className = 'system-msg';
      row.textContent = message.text;
    } else if (message.type === 'warn') {
      row.className = 'warn-msg';
      row.textContent = message.text;
    } else {
      row.className = 'msg';

      // Стиль сообщения: сервер уже проверил права, клиент только рисует класс.
      // Бесплатные стили меняют ТОЛЬКО цвет ника; фон/полоску пузыря рисует
      // style.css и лишь для VIP-стилей (frameBubble === true от сервера).
      const frame = normalizeFrameId(message.frameStyle);
      if (frame !== 'default') row.classList.add(`frame-${frame}`);
      const frameStyle = FRAME_STYLES.find((style) => style.id === frame);
      const bubble = Boolean(frameStyle && frameStyle.bubble && message.frameBubble !== false && frame !== 'default');
      if (bubble) row.classList.add('frame-bubble');
      // 0.9.53: коллекционный стиль заодно получает контурную иконку; текст
      // ника ниже заворачивается в <i>.msg-author-text> (градиент letters-режимом
      // применим только к тексту, а не к маркеру «:» и не к иконке).
      const nitro = isNitroStyle(frame);

      // 0.9.50: «Выделение трейда» — яркий золотисто-голографический фон +
      // радужное мерцание рамки (990 VC, фон + рамка).
      // 0.9.63: флаг больше не привязан к каналу — владелец улучшения выделяется
      // и в «Текущем сервере», и в «Общем Трейд-чате» (раньше `trade_highlight`
      // => рамка только в trade, в server-ленте пузырь был обычным).
      if (message.tradeHighlight === true) {
        // 0.9.59: чип «Трейд» убран — он повторял слово «трейд» в каждом
        // сообщении и спорил с золотой волной пузыря. Выделение видно по фону.
        row.classList.add('msg-trade-hl');
      }

      // «Охота за петом»: подсветка сообщений с отслеживаемым предметом.
      // 0.9.19: результат «Охоты» посчитан в addMessage (petHuntHit).
      if (message.petHuntHit === true) {
        row.classList.add('pet-hunt-hit');
        const badge = document.createElement('span');
        badge.className = 'pet-hunt-badge';
        badge.textContent = '🎯 ОХОТА';
        row.appendChild(badge);
      }

      if (message.isTrader) {
        const traderTag = document.createElement('span');
        traderTag.className = 'trader-tag';
        traderTag.textContent = 'TRADER';
        row.appendChild(traderTag);
      }

      const author = document.createElement('span');
      author.className = 'msg-author';
      if (frame !== 'default') {
        // Цвет ника задаёт выбранный стиль (для VIP — золотой/лаймовый/... ).
        // Инлайн-цвет здесь не ставим: он перебивал бы CSS стиля и был
        // причиной «слетевшего» оформления во втором сообщении 0.8.1.
        author.classList.add('author-styled', 'msg-author-styled');
      } else if (message.isTrader) {
        author.classList.add('trader-author');
        author.style.color = '#fbbf24';
      } else {
        // 0.8.4: «Стандарт» = нейтральный цвет ника. Раньше здесь брался
        // `message.color` — случайный цвет из серверной палитры COLORS, из-за
        // чего у новых пользователей ник выглядел розовым. Розовый теперь
        // только у явно выбранного стиля rose, поэтому палитру не используем.
        author.style.color = DEFAULT_AUTHOR_COLOR;
      }
      if (nitro) {
        const authorText = document.createElement('i');
        authorText.className = 'msg-author-text';
        authorText.textContent = message.author;
        author.appendChild(authorText);
        author.appendChild(document.createTextNode(':'));
        decorateNitroBubble(row, author, frame);
      } else {
        author.textContent = `${message.author}:`;
      }
      // 0.8.5: ник кликабельный — один клик копирует точный ник Roblox.
      author.classList.add('author-copyable');
      author.title = 'Нажми, чтобы скопировать ник Roblox';
      author.addEventListener('click', (event) => {
        event.stopPropagation();
        copyAuthorNick(message.author);
      });
      row.appendChild(author);

      const text = document.createElement('span');
      // 0.9.4: безопасная сегментация — бейджи M/N/F/R, иконки предметов.
      // Только DOM-элементы (textContent), никакого innerHTML на message.text.
      // 0.9.10: рендер разрешён только актуальной IIFE. Если в asar уехала
      // старая item-visuals.js (0.9.4 — бейджи ДО имени, без иконок), чат
      // рисует строку как обычный текст, а не «[F][R] Owl».
      const visuals = window.VoxlyItemVisuals;
      if (visuals && visuals.renderInto && visuals.RENDER_API_VERSION === ITEM_VISUALS_API_VERSION) {
        text.className = 'msg-text';
        visuals.renderInto(text, ` ${message.text}`, { lookup });
      } else {
        text.textContent = ` ${message.text}`;
      }
      row.appendChild(text);

      // 0.8.5: «Go» на сервер отправителя — только VIP и только в общем
      // трейд-чате, и только если сервер прислал валидный jobId.
      if (state.currentTab === 'trade') {
        const join = (message.join && typeof message.join === 'object') ? message.join : {};
        // 0.9.13: фолбэк только когда сервер вообще не прислал placeId —
        // иначе «Go» уводил бы из Trading Hub на основной остров.
        const joinPlace = join.placeId || message.placeId || ADOPT_ME_PLACE_ID;
        const joinJob = join.jobId || message.jobId || '';
        const isOwn = String(message.author).toLowerCase() === String(state.user.username).toLowerCase();
        const helper = window.VoxlyJoin;
        const allowed = helper
          ? helper.canRenderGo({ jobId: joinJob, isVip: state.trader.isTrader, isOwn })
          : (Boolean(joinJob) && state.trader.isTrader && !isOwn);
        if (allowed) {
          const goButton = document.createElement('button');
          goButton.type = 'button';
          goButton.className = 'go-btn';
          goButton.title = 'Телепортироваться на сервер этого игрока';
          goButton.textContent = 'Go';
          goButton.addEventListener('click', (event) => {
            event.stopPropagation();
            joinServerOf(joinPlace, joinJob);
          });
          row.appendChild(goButton);
        }
      }

      if (String(message.author).toLowerCase() !== String(state.user.username).toLowerCase()) {
        const reportButton = document.createElement('button');
        reportButton.type = 'button';
        reportButton.className = 'report-btn';
        reportButton.title = 'Пожаловаться';
        reportButton.textContent = '🚩';
        reportButton.addEventListener('click', (event) => {
          event.stopPropagation();
          openReport(message);
        });
        row.appendChild(reportButton);
      }
    }

    fragment.appendChild(row);
  });

  if (state.connectionDown) {
    const status = document.createElement('div');
    status.id = 'connection-status-msg';
    status.className = 'system-msg connection-status';
    status.setAttribute('role', 'status');
    status.textContent = '🔄 Восстанавливаем связь с сервером чата...';
    fragment.appendChild(status);
  }

  if (!shown && state.currentTab === 'trade' && !state.connectionDown && list.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.id = 'tradeFilterEmpty';
    empty.textContent = 'Нет сообщений под фильтр. Сбросите поиск или выберите «Все».';
    fragment.appendChild(empty);
  }

  // 0.9.19: перерисовка больше не «дёргает» ленту в самый низ. Если лента была
  // внизу — остаёмся внизу; если пользователь читал историю или навёл курсор
  // на сообщение — сохраняем позицию и копим счётчик «↓ Новых: N».
  const prevScroll = Number(box.scrollTop) || 0;
  const wasPinned = autoScrollPinned !== false;
  box.textContent = '';
  box.appendChild(fragment);
  if (wasPinned) {
    box.scrollTop = box.scrollHeight;
    pendingNew = 0;
  } else {
    box.scrollTop = prevScroll;
  }
  updateNewPill();
}

// ============================================================================
// 0.8.5: копирование ника одним кликом + тост.
// navigator.clipboard работает в Electron и без user-gesture fallback'а,
// но при ошибке (нет разрешения) откатываемся на скрытую textarea.
// ============================================================================

let toastTimer = null;

function showToast(text) {
  let toast = $('overlayToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'overlayToast';
    toast.className = 'overlay-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    const host = document.body;
    host.appendChild(toast);
  }
  toast.textContent = text;
  toast.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    toastTimer = null;
  }, 1800);
}

// 0.8.6: панели (например, «Охота за петом») показывают подсказки тем же тостом.
window.__voxlyToast = showToast;

function legacyCopy(text) {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch (err) {
    console.error('[copy]', err);
    return false;
  }
}

function copyAuthorNick(username) {
  const nick = String(username == null ? '' : username).trim();
  if (!nick) return;
  const notify = () => showToast(`Ник ${nick} скопирован!`);
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(nick).then(notify, () => {
        if (legacyCopy(nick)) notify();
        else showToast('Не удалось скопировать ник');
      });
      return;
    }
  } catch (err) {
    console.error('[copy]', err);
  }
  if (legacyCopy(nick)) notify();
  else showToast('Не удалось скопировать ник');
}

// ============================================================================
// 0.8.5: «Go» — переход на сервер Roblox через официальный протокол.
// ============================================================================

function joinServerOf(placeId, jobId) {
  const helper = window.VoxlyJoin;
  const cleanJob = helper ? helper.normalizeJobId(jobId) : String(jobId || '').trim();
  if (!cleanJob) {
    showToast('Сервер этого игрока неизвестен');
    return Promise.resolve({ ok: false, code: 'BAD_JOB_ID' });
  }
  const cleanPlace = helper ? helper.normalizePlaceId(placeId) : String(placeId || '').trim();
  if (helper && !helper.isValidPlaceId(cleanPlace)) {
    showToast('Некорректный placeId');
    return Promise.resolve({ ok: false, code: 'BAD_PLACE_ID' });
  }
  if (!window.chatAPI || typeof window.chatAPI.joinServer !== 'function') {
    showToast('Переход на сервер недоступен');
    return Promise.resolve({ ok: false, code: 'NO_API' });
  }
  return Promise.resolve(window.chatAPI.joinServer(cleanPlace, cleanJob))
    .then((result) => {
      if (result && result.ok) showToast('Открываем Roblox...');
      else showToast('Не удалось открыть Roblox');
      return result || { ok: false };
    })
    .catch((err) => {
      console.error('[join-server]', err);
      showToast('Не удалось открыть Roblox');
      return { ok: false, error: err && err.message };
    });
}

function showConnectionStatus() {
  if (state.connectionDown) return;
  state.connectionDown = true;
  renderMessages();
}

function hideConnectionStatus() {
  if (!state.connectionDown && !document.getElementById('connection-status-msg')) return;
  state.connectionDown = false;
  const status = document.getElementById('connection-status-msg');
  if (status) status.remove();
  renderMessages();
}

function addMessage(message) {
  if (!message || !message.id || state.seen.has(message.id)) return;
  state.seen.add(message.id);
  const channel = message.channel === 'trade' ? 'trade' : 'server';
  // 0.9.19: пометка «Охота за петом» считается ОДИН раз при получении, а не
  // при каждой перерисовке — иначе перерисовка из-за фильтра заново играла бы
  // звук на старых сообщениях. Пометка нужна чипу «🎯 Охота» и бейджу.
  if (channel === 'trade' && window.VoxlyPetHuntUI) {
    try {
      message.petHuntHit = window.VoxlyPetHuntUI.inspect(message) === true;
    } catch (err) {
      console.error('[pet-hunt]', err);
    }
  }
  state.messages[channel].push(message);
  if (state.messages[channel].length > 200) {
    state.messages[channel].splice(0, state.messages[channel].length - 200);
  }
  // 0.9.19: пока автопрокрутка на паузе (чтение истории / курсор на ленте),
  // каждое новое сообщение текущей вкладки копит счётчик плашки.
  if (channel === state.currentTab && autoScrollPinned === false) {
    pendingNew += 1;
  }
  wakeOverlay();
  if (channel === state.currentTab) renderMessages();
}

function pushNotice(type, text, channel = null) {
  const target = channel || (state.messages[state.currentTab] ? state.currentTab : 'server');
  if (!state.messages[target]) return;
  state.messages[target].push({
    id: `notice-${Date.now()}-${Math.random()}`,
    type,
    text
  });
  wakeOverlay();
  if (target === state.currentTab) renderMessages();
}

function ensureRulesNotice(channel = state.currentTab) {
  const list = state.messages[channel];
  if (!list || list.some((message) => message.id === LOCAL_RULES_ID)) return;
  // Local-only: never sent to the server and never broadcast to other users.
  list.push({ id: LOCAL_RULES_ID, type: 'system', text: CHAT_RULES_TEXT });
  wakeOverlay();
  if (channel === state.currentTab) renderMessages();
}

// 0.9.0: плейсхолдер строки ввода зависит от активной вкладки.
const INPUT_PLACEHOLDERS = {
  server: 'Написать в чат (ссылки и мат запрещены).',
  trade: 'Кого меняете или ищете? (только трейды)',
  wfl: 'Написать в чат (ссылки и мат запрещены).'
};

function inputPlaceholderFor(tab) {
  return INPUT_PLACEHOLDERS[tab] || INPUT_PLACEHOLDERS.server;
}

function updateInputPlaceholder() {
  const input = $('msgInput');
  if (!input) return;
  input.placeholder = inputPlaceholderFor(state.currentTab);
}

// ============================================================================
// 0.9.19: «Общий Трейд-чат» (вкладка trade) для высокого онлайна.
//   • панель фильтра: поиск по пету/нику с русскими тегами ruNames, сторона
//     сделки (Все | Ищут | Предлагают), чип «🎯 Охота» для VIP;
//   • чипы AMVGG (+ Add / + Small Add / Upgrade / Downgrade) над полем ввода;
//   • умная пауза автопрокрутки и плашка «↓ Новых: N».
// Вкладки server и wfl ничего из этого не показывают (класс .trade-mode).
// ============================================================================

const TRADE_SIDE_TEXT = 'Общий Трейд-чат: не чаще 15 сек. (VIP TRADER — 8 сек.), одинаковые объявления — раз в 60 сек. (VIP — 30 сек.).';
const AMVGG_TAGS = ['+ Add', '+ Small Add', 'Upgrade', 'Downgrade'];
const OPTIONAL_FIELD = { timeoutMs: 0 };

const tradeFilterState = {
  query: '',
  side: 'all',
  hunt: false
};

// Пауза автопрокрутки: пользователь ушёл вверх по ленте или навёл курсор на
// сообщение (чтобы нажать Go / скопировать ник / пожаловаться).
let autoScrollPinned = true;
let pendingNew = 0;
let tradeIndex = null;
let tradeIndexReady = false;
let tradeIndexRetried = false;

function setOptionalField(el, visible) {
  if (!el) return;
  if (visible) {
    el.removeAttribute('hidden');
    el.classList.remove('optional-hidden');
  } else {
    el.setAttribute('hidden', '');
    el.classList.add('optional-hidden');
  }
}

function tradeFilterActive() {
  return state.currentTab === 'trade';
}

/** Индекс петов (ruNames) для поиска — грузится один раз из /api/values. */
async function ensureTradeIndex() {
  if (tradeIndexReady) return tradeIndex;
  tradeIndexReady = true;
  const core = window.VoxlyTradeFilter;
  if (!core || typeof core.buildIndex !== 'function') return null;
  try {
    const base = String(window.chatAPI.getServerUrl() || '').replace(/\/$/, '');
    if (!base) return null;
    const response = await fetch(`${base}/api/values`, {
      headers: { 'tuna-skip-browser-warning': '1' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    tradeIndex = core.buildIndex(Array.isArray(payload.items) ? payload.items : []);
    if (tradeFilterState.query) renderMessages();
  } catch (err) {
    console.error('[trade-filter:values]', err);
    // 0.9.19: единственная попытка на старте оставляла поиск по пету без
    // индекса ruNames до перезапуска клиента. Даём одну повторную попытку
    // через 3 с (сервер мог ещё подниматься) и всё равно не зацикливаемся.
    if (!tradeIndex && !tradeIndexRetried) {
      tradeIndexRetried = true;
      tradeIndexReady = false;
      setTimeout(() => { ensureTradeIndex(); }, 3000);
    }
  }
  return tradeIndex;
}

/**
 * Предикат ленты. null — фильтра нет (вкладки server/wfl или пустой фильтр).
 * Чистая логика матчинга живёт в trade-filter-core.js (jsdom-тесты).
 */
function feedFilter() {
  if (!tradeFilterActive()) return null;
  const core = window.VoxlyTradeFilter;
  if (!core) return null;
  const f = {
    query: tradeFilterState.query,
    side: tradeFilterState.side,
    hunt: tradeFilterState.hunt === true && state.trader.isTrader === true
  };
  if (!f.query && !f.hunt) return null;
  // Свой ник исключаем из поиска «по нику»: иначе фильтр оставлял бы все
  // собственные сообщения подряд. Поиск по нику — только чужие авторы.
  const me = String(state.user.username || '').toLowerCase();
  return (message) => core.matches(message, f, {
    index: tradeIndex,
    huntHit: Boolean(message && message.petHuntHit === true),
    author: String(message && message.author || '').toLowerCase() === me ? '' : (message && message.author)
  });
}

function updateTradeFilterUi() {
  const reset = $('tfReset');
  if (reset) setOptionalField(reset, Boolean(tradeFilterState.query));
  document.querySelectorAll('#tfSide .tf-side-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.side === tradeFilterState.side);
  });
  const hunt = $('tfHunt');
  if (hunt) {
    hunt.classList.toggle('active', tradeFilterState.hunt === true);
    hunt.classList.toggle('locked', state.trader.isTrader !== true);
    hunt.title = state.trader.isTrader === true
      ? 'Оставить только сообщения из «Охоты за петом»'
      : '🎯 Охота доступна со статусом TRADER (VIP)';
  }
}

function applyTradeFilter() {
  updateTradeFilterUi();
  // Фильтр меняет состав ленты — показываем её с самого начала, а не в пустоте.
  autoScrollPinned = true;
  pendingNew = 0;
  const box = $('chatBox');
  if (box) box.scrollTop = 0;
  renderMessages();
}

function resetTradeFilter() {
  tradeFilterState.query = '';
  tradeFilterState.side = 'all';
  tradeFilterState.hunt = false;
  const input = $('tfQuery');
  if (input) input.value = '';
  applyTradeFilter();
}

function updateNewPill() {
  const pill = $('chatNewPill');
  if (!pill) return;
  const paused = autoScrollPinned === false && state.currentTab !== 'wfl';
  if (!paused || !pendingNew) {
    pill.hidden = true;
    pill.classList.remove('paused');
    return;
  }
  pill.hidden = false;
  pill.classList.add('paused');
  pill.textContent = `⏸ Пауза · ↓ ${pendingNew}`;
}

function scrollFeedToBottom() {
  const box = $('chatBox');
  autoScrollPinned = true;
  pendingNew = 0;
  if (box) box.scrollTop = box.scrollHeight;
  updateNewPill();
}

/** Лента прижата к низу? Порог 24 px — тень/округление не считаются уходом. */
function isFeedAtBottom(box) {
  if (!box) return true;
  const height = Number(box.clientHeight) || 0;
  const scrollHeight = Number(box.scrollHeight) || 0;
  if (!height || scrollHeight <= height) return true;
  return scrollHeight - (Number(box.scrollTop) || 0) - height <= 24;
}

function onFeedScroll() {
  const box = $('chatBox');
  if (!box) return;
  const atBottom = isFeedAtBottom(box);
  if (atBottom) {
    autoScrollPinned = true;
    pendingNew = 0;
  } else if (autoScrollPinned) {
    autoScrollPinned = false;
  }
  updateNewPill();
}

/**
 * Чипы AMVGG вставляют тег в поле ввода: с пробелом, без дублирования.
 * Возвращает получившееся значение поля (для теста).
 */
function insertTradeTag(tag) {
  const input = $('msgInput');
  if (!input) return '';
  const clean = String(tag || '').trim();
  if (AMVGG_TAGS.indexOf(clean) === -1) return input.value;
  const current = String(input.value || '');
  const words = current.trim();
  // Уже есть этот тег отдельным словом — второй раз не вставляем.
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'i').test(` ${words} `)) return current;
  let next;
  if (!current.length) next = clean;
  else if (/\s$/.test(current)) next = `${current}${clean}`;
  else next = `${current} ${clean}`;
  if (next.length > 200) next = next.slice(0, 200);
  input.value = next;
  try { input.focus(); } catch (_) { /* ignore */ }
  return next;
}

function bindTradeChatUi() {
  const input = $('tfQuery');
  if (input) {
    input.addEventListener('input', () => {
      if (!input.value) {
        resetTradeFilter();
        return;
      }
      tradeFilterState.query = input.value;
      applyTradeFilter();
      // База догружается и перерисовывает ленту, когда придёт: до этого поиск
      // по пету не может ничего найти (индекса ещё нет).
      ensureTradeIndex().then((index) => {
        if (index && tradeFilterState.query) renderMessages();
      });
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        resetTradeFilter();
        input.blur();
      }
    });
  }
  const reset = $('tfReset');
  if (reset) reset.addEventListener('click', () => resetTradeFilter());

  const side = $('tfSide');
  if (side) {
    side.addEventListener('click', (event) => {
      const btn = event.target.closest('.tf-side-btn');
      if (!btn) return;
      tradeFilterState.side = btn.dataset.side || 'all';
      applyTradeFilter();
    });
  }

  const hunt = $('tfHunt');
  if (hunt) {
    hunt.addEventListener('click', () => {
      if (state.trader.isTrader !== true) {
        if (window.VoxlyPetHuntUI && typeof window.VoxlyPetHuntUI.notifyLocked === 'function') {
          window.VoxlyPetHuntUI.notifyLocked();
        }
        return;
      }
      tradeFilterState.hunt = tradeFilterState.hunt !== true;
      applyTradeFilter();
    });
  }

  const tags = $('tradeTags');
  if (tags) {
    tags.addEventListener('click', (event) => {
      const chip = event.target.closest('.trade-tag');
      if (!chip) return;
      insertTradeTag(chip.dataset.tag);
    });
  }

  const pill = $('chatNewPill');
  if (pill) pill.addEventListener('click', () => scrollFeedToBottom());

  const box = $('chatBox');
  if (box) {
    // capture: пассивно и всегда после собственного позиционирования render.
    box.addEventListener('scroll', onFeedScroll, OPTIONAL_FIELD);
    // Курсор на сообщении — повод остановить прокрутку: читаем и жмём Go.
    box.addEventListener('mouseenter', () => {
      if (autoScrollPinned) {
        autoScrollPinned = false;
        updateNewPill();
      }
    });
    box.addEventListener('mouseleave', () => {
      if (isFeedAtBottom(box)) {
        autoScrollPinned = true;
        pendingNew = 0;
      }
      updateNewPill();
    });
  }
}

// 0.9.30 — Автоскан: фонового цикла больше нет. Сканирование запускается
// только кнопкой «⚡ Автоскан» и гейтится VIP-статусом. Заглушка
// оставлена, чтобы точки вызова при смене вкладки/статуса ничего не меняли.
function syncAutoScan() {}

// 0.9.31: сканер запускается только кнопкой «⚡ Автоскан» во вкладке WFL.
// Принудительный перескан текущего трейда. Из другой вкладки сначала
// переключаемся в WFL (там живёт панель сканера), затем тот же разовый снимок,
// что и по кнопке «Автоскан»: со сбросом кэша и подписи прошлого результата.
async function forceAutoScan() {
  if (state.currentTab !== 'wfl') switchTab('wfl');
  if (state.trader.isTrader !== true) {
    pushNotice('warn', 'Автоскан трейдов доступен владельцам VIP-статуса.');
    return;
  }
  try {
    if (window.WFLUI && typeof window.WFLUI.scanNow === 'function') {
      await window.WFLUI.scanNow();
      return;
    }
    if (window.chatAPI && typeof window.chatAPI.scanTrade === 'function') {
      await window.chatAPI.scanTrade();
    }
  } catch (err) {
    console.error('[auto-scan]', err);
    pushNotice('warn', 'Не удалось сделать снимок трейда.');
  }
}


function switchTab(tab, element) {
  const isWfl = tab === 'wfl';
  if (!isWfl && !state.messages[tab]) return;
  // A local-only rules notice is shown when an empty chat tab is opened.
  if (!isWfl && !state.messages[tab].length) ensureRulesNotice(tab);
  state.currentTab = tab;
  document.querySelectorAll('.tab').forEach((node) => node.classList.remove('active'));
  const target = element || document.querySelector(`.tab[data-tab="${tab}"]`);
  if (target) target.classList.add('active');
  $('overlay').classList.toggle('wfl-mode', isWfl);
  // 0.9.19: фильтр ленты и чипы AMVGG живут только в «Общем Трейд-чате».
  // Класс trade-mode рулит их CSS, [hidden] — тем же элементам для тестов и
  // для сред без style.css.
  $('overlay').classList.toggle('trade-mode', tab === 'trade');
  setOptionalField($('tradeFilter'), tab === 'trade');
  setOptionalField($('tradeTags'), tab === 'trade');
  if (tab === 'trade') {
    ensureTradeIndex();
    updateTradeFilterUi();
  }
  const newPill = $('chatNewPill');
  if (newPill && tab !== 'trade') newPill.hidden = true;
  updateInputPlaceholder();

  // 0.9.26: WFL просит 512 px — обе колонки по 9 строк влезают целиком
  // вместе с «+ Добавить» и нижней панелью; чат-вкладки по-прежнему отдают
  // компактные 350 px. Баннер — часть payload: main добавляет его высоту.
  syncWindowHeight();

  if (isWfl) {
    if (window.WFLUI) window.WFLUI.activate();
  } else {
    if (window.WFLUI) window.WFLUI.deactivate();
    renderMessages();
  }
  // 0.9.20: цикл авто-сканера следует за вкладкой (WFL + VIP).
  syncAutoScan();
  if (window.VoxlyPetHuntUI) window.VoxlyPetHuntUI.refresh();
  updateHeader();
}

function formatReportUntil(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function reportStatusText(status) {
  if (!status || typeof status !== 'object') return '';
  const falseCount = Number(status.falseReportsCount) || 0;
  const blockedUntil = Number(status.blockedUntil) || 0;
  const mutedUntil = Number(status.chatMuteUntil) || 0;
  const now = Date.now();
  if (blockedUntil > now) {
    return `🚫 Отправка жалоб заблокирована до ${formatReportUntil(blockedUntil)}.`
      + (falseCount ? ` Ложных жалоб: ${falseCount}.` : '');
  }
  if (falseCount === 1) {
    const left = Number(status.limit) || 3;
    return `У вас уже есть 1 ложная жалоба. Повторная приведёт к муту 1 ч. и блокировке репортов на 24 ч.${left ? ` (ложных ${falseCount}/${left})` : ''}`;
  }
  if (falseCount >= 2) {
    return `У вас ${falseCount} ложных жалоб. Следующая приведёт к муту 24 ч. и блокировке репортов на 7 дн.`;
  }
  if (mutedUntil > now) {
    return `Вы в муте до ${formatReportUntil(mutedUntil)} — отправка сообщений ограничена.`;
  }
  return '';
}

function renderReportStatus(status) {
  const box = $('reportUserStatus');
  if (!box) return;
  const text = reportStatusText(status);
  if (!text) {
    box.textContent = '';
    box.hidden = true;
    return;
  }
  const falseCount = Number(status && status.falseReportsCount) || 0;
  const blockedUntil = Number(status && status.blockedUntil) || 0;
  box.textContent = text;
  box.hidden = false;
  box.classList.toggle('is-warn', falseCount === 1 && blockedUntil <= Date.now());
}

function applyReportStatus(status) {
  if (!status || typeof status !== 'object') return;
  state.reportStatus = status;
  renderReportStatus(status);
}

async function refreshReportStatus() {
  if (!window.chatAPI.getReportStatus) return;
  try {
    const status = await window.chatAPI.getReportStatus();
    if (status && status.ok) applyReportStatus(status);
  } catch (err) {
    console.warn('[report] не удалось получить статус репортов:', err && err.message);
  }
}

function openReport(message) {
  state.reportUser = message.author;
  state.reportText = message.text;
  state.reportHwid = message.hwid || '';
  $('reportTargetUser').textContent = message.author;
  $('reportTargetText').textContent = message.text;
  renderReportStatus(state.reportStatus);
  $('reportModal').classList.add('open');
  // Свежий статус с сервера: локальная копия могла устареть (решение модератора).
  refreshReportStatus();
}

function closeReport() {
  $('reportModal').classList.remove('open');
}

async function submitReport(reason) {
  const target = state.reportUser;
  const lastMessage = state.reportText;
  const targetHwid = state.reportHwid;
  closeReport();
  if (!target) return;

  const result = await window.chatAPI.reportUser({
    targetUsername: target,
    targetHwid,
    reason,
    lastMessage,
    channel: state.currentTab === 'trade' ? 'trade' : 'server'
  });

  if (result && result.ok) {
    state.hiddenUsers.add(target.toLowerCase());
    const suffix = result.autoBan ? ' Пользователь получил автобан.' : '';
    pushNotice('system', `✅ Жалоба на ${target} отправлена (${result.count || 1}/3).${suffix}`);
    if (result.reportStatus) applyReportStatus(result.reportStatus);
  } else if (result && result.code === 'OFFLINE') {
    pushNotice('warn', '⚠ Нет соединения с сервером — жалоба не отправлена.');
  } else if (result && !['SELF_REPORT', 'BAD_REPORT'].includes(result.code)) {
    pushNotice('warn', `⚠ Не удалось отправить жалобу: ${result.reason || 'ошибка'}`);
    if (result.reportStatus) applyReportStatus(result.reportStatus);
  }
  renderMessages();
}

function formatTraderDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function setTraderHint(text, isError) {
  if (!text) {
    $('traderHint').textContent = '';
    $('traderHint').className = 'trader-hint';
    return;
  }
  $('traderHint').textContent = text;
  $('traderHint').className = `trader-hint ${isError ? 'error' : 'ok'}`;
}

function updateTraderButton() {
  // 0.9.32: кнопка «Магазин» живёт в Holo-шапке; статус VIP показывается
  // только подсветкой иконки и подсказкой, текста «VIP ✓» в шапке нет.
  const button = $('btnShop');
  if (!button) return;
  const active = state.trader.isTrader;
  // 0.9.34: статус TRADER больше НЕ красит кнопку в покое — только подсказка.
  // Рамка/фон у всех трёх кнопок одинаковые; подсветка — только :hover или .is-open.
  button.classList.remove('active');
  button.classList.toggle('has-trader', active);
  button.title = active
    ? `Магазин • TRADER активен до ${formatTraderDate(state.trader.expiresAt)}`
    : 'Магазин / Активировать статус TRADER';
}

function renderTraderModal() {
  const active = state.trader.isTrader;
  $('traderBenefits').hidden = active;
  $('traderActivateBlock').hidden = active;
  $('traderActiveBlock').hidden = !active;

  if (!active) return;
  $('traderExpires').textContent = formatTraderDate(state.trader.expiresAt);
  const days = Number(state.trader.daysLeft) || 0;
  $('traderDaysLeft').textContent = days > 0 ? `${days} дн.` : 'истекает сегодня';
}

const FRAME_STYLES = [
  { id: 'default', label: 'Стандарт', vip: false, bubble: false },
  { id: 'sky', label: 'Небесный', vip: false, bubble: false },
  { id: 'emerald', label: 'Изумрудный', vip: false, bubble: false },
  { id: 'rose', label: 'Розовый', vip: false, bubble: false },
  { id: 'vip_gold', label: 'Королевское золото', vip: true, bubble: true },
  { id: 'vip_neon', label: 'Неоновый лайм', vip: true, bubble: true },
  { id: 'vip_mega', label: 'Мега-перелив', vip: true, bubble: true },
  { id: 'vip_diamond', label: 'Алмазное сияние', vip: true, bubble: true },
  // 0.9.50: эксклюзивный набор (покупка в Магазине за VC, не VIP).
  { id: 'x_aurora', label: 'Sakura Drift', vip: false, exclusive: true, bubble: true },
  { id: 'x_prism', label: 'Cyber Glitch', vip: false, exclusive: true, bubble: true },
  // 0.9.53: метки переработаны вместе с рендером (Nitro-эффекты), id — нет.
  { id: 'x_royal', label: 'Solar Sovereign', vip: false, exclusive: true, bubble: true },
  { id: 'x_plasma', label: 'Shadow Vortex', vip: false, exclusive: true, bubble: true }
];

/**
 * 0.9.53: коллекционные Nitro-стили ника.
 * Разметка пузыря: иконка (.msg-nick-icon) + <i>.msg-author-text (градиент
 * letters-режимом) внутри .msg-author, плюс слой .fx с частицами. Слой и
 * иконки рендерит decorateNitroBubble(); CSS — style.css (тот же блок
 * скоупится под .pv-msg в shop.css для превью Магазина).
 */
const NITRO_ICONS = {
  x_aurora: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2c4.4 4.1 6.6 7.4 6.6 10.4a6.6 6.6 0 11-13.2 0c0-3 2.2-6.3 6.6-10.4z"/><path d="M12 8.6v8.2"/></svg>',
  x_prism: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l8.4 4.4v10L12 21.4 3.6 17V7z"/><path d="M3.6 7L12 11.4 20.4 7M12 11.4v10"/></svg>',
  x_royal: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.2l1.5-9.2 4.7 3.2L12 5l2.8 6.2 4.7-3.2L21 17.2z"/><path d="M3 19.8h18"/></svg>',
  x_plasma: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4L20.2 7v10L12 21.6 3.8 17V7z"/><path d="M12 6.6l4.4 2.5v5.6L12 17.2l-4.4-2.5V9.1z"/></svg>'
};

// Счётчики частиц обязаны совпадать с shop-preview.js (см. NITRO_FX).
const NITRO_FX_LAYERS = {
  x_aurora: ['fx-satin', { cls: 'fx-petal', count: 7 }],
  x_prism: ['fx-scan', 'fx-laser', { cls: 'fx-corner', count: 4 }],
  x_royal: ['fx-wave', { cls: 'fx-spark', count: 7 }],
  x_plasma: ['fx-rim', { cls: 'fx-sparks', count: 6 }]
};

const NITRO_STYLE_IDS = Object.freeze(Object.keys(NITRO_ICONS));

/** true для x_aurora / x_prism / x_royal / x_plasma. */
function isNitroStyle(frameId) {
  return NITRO_STYLE_IDS.indexOf(frameId) !== -1;
}

/**
 * Декоративный слой и иконка стиля. Ровно один слой .fx на пузырь,
 * pointer-events: none, всё внутри габаритов .msg (overflow: hidden в CSS).
 */
function decorateNitroBubble(row, author, frameId) {
  if (!isNitroStyle(frameId) || !row || !author) return;
  if (row.querySelector && row.querySelector('.fx')) return;
  const doc = row.ownerDocument || document;

  const fx = doc.createElement('span');
  fx.className = 'fx';
  fx.setAttribute('aria-hidden', 'true');
  for (const spec of NITRO_FX_LAYERS[frameId] || []) {
    if (typeof spec === 'string') {
      const layer = doc.createElement('span');
      layer.className = spec;
      fx.appendChild(layer);
      continue;
    }
    const layer = doc.createElement('span');
    layer.className = spec.cls;
    for (let i = 0; i < spec.count; i += 1) layer.appendChild(doc.createElement('i'));
    fx.appendChild(layer);
  }
  row.appendChild(fx);

  // 0.9.54: ник оборачивается в капсулу-бейдж (как в «Настройках профиля»):
  // [иконка] <i>.msg-author-text внутри .msg-nitro-badge.
  const text = author.querySelector ? author.querySelector('.msg-author-text') : null;
  if (text) {
    const badge = doc.createElement('span');
    badge.className = 'msg-nitro-badge';
    const icon = doc.createElement('span');
    icon.className = 'msg-nick-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = NITRO_ICONS[frameId];
    badge.appendChild(icon);
    author.replaceChild(badge, text);
    badge.appendChild(text);
  }
}

// 0.9.50: купленные улучшения из профиля Магазина (upgrades с сервера).
state.shopUpgrades = {};

// Стиль хранится локально: он должен переживать перезапуск клиента, переключение
// вкладок и потерю соединения с сервером.
const FRAME_STORAGE_KEY = 'voxly:frame-style';
// 0.8.4: цвет ника для стиля «Стандарт» (default) — нейтральный светло-серый.
// Должен совпадать с `.msg.frame-default .author-styled` в style.css.
const DEFAULT_AUTHOR_COLOR = '#f1f5f9';

function loadFrameStyle() {
  try {
    return normalizeFrameId(localStorage.getItem(FRAME_STORAGE_KEY));
  } catch (_) {
    return 'default';
  }
}

function saveFrameStyle(id) {
  try {
    localStorage.setItem(FRAME_STORAGE_KEY, id);
  } catch (err) {
    console.error('[frame:save]', err);
  }
}

function normalizeFrameId(value) {
  const id = String(value == null ? '' : value).trim().toLowerCase();
  return FRAME_STYLES.some((style) => style.id === id) ? id : 'default';
}

function frameLabel(id) {
  const found = FRAME_STYLES.find((style) => style.id === id);
  return found ? found.label : 'Стандарт';
}

function applyFrameStyle(id, quiet) {
  const next = normalizeFrameId(id);
  const found = FRAME_STYLES.find((style) => style.id === next);
  if (found && found.vip && !state.trader.isTrader) {
    if (!quiet) setFrameHint('VIP-стиль доступен только со статусом TRADER.', true);
    return false;
  }
  if (found && found.exclusive && state.shopUpgrades.exclusive_nick_styles !== true) {
    if (!quiet) setFrameHint('Стиль доступен после покупки «Эксклюзивные стили ника» (790 VC).', true);
    return false;
  }
  state.frameStyle = next;
  saveFrameStyle(next);
  window.chatAPI.updateAuth(buildAuth());
  renderFramePicker();
  if (!quiet) setFrameHint(`Стиль: ${frameLabel(next)}`, false);
  if (state.connected) {
    window.chatAPI.setFrameStyle(next).then((result) => {
      if (result && result.ok && result.frameStyle) {
        state.frameStyle = normalizeFrameId(result.frameStyle);
        saveFrameStyle(state.frameStyle);
        window.chatAPI.updateAuth(buildAuth());
        renderFramePicker();
        if (result.downgraded) setFrameHint('VIP-стиль недоступен — включён «Стандарт».', true);
      }
    }).catch((err) => console.error('[frame:set]', err));
  }
  return true;
}

function setFrameHint(text, isError) {
  const node = $('frameHint');
  if (!node) return;
  node.textContent = text || '';
  node.className = `frame-hint${isError ? ' error' : ''}`;
}

function renderFramePicker() {
  const grid = $('frameGrid');
  const preview = $('framePreview');
  if (!grid) return;
  const previewStyle = FRAME_STYLES.find((style) => style.id === state.frameStyle) || FRAME_STYLES[0];

  if (preview) {
    // Превью повторяет реальный рендер: ник + (для VIP) фон пузыря сообщения.
    preview.className = 'frame-preview';
    preview.classList.toggle('has-bubble', Boolean(previewStyle.bubble && previewStyle.id !== 'default' && state.trader.isTrader));
  }
  const badge = $('framePreviewBadge');
  if (badge) {
    // 0.9.54: в «Настройках профиля» эксклюзивный стиль рисуется тем же
    // бейджем-капсулой с иконкой и градиентным ником, что и в чате.
    const nickName = state.user.username || 'Мой ник';
    badge.className = 'frame-badge';
    if (state.frameStyle !== 'default') badge.classList.add(`frame-${state.frameStyle}`);
    if (state.frameStyle !== 'default') badge.classList.add('author-styled');
    if (isNitroStyle(state.frameStyle)) {
      badge.classList.add('msg-nitro-badge');
      const icon = document.createElement('span');
      icon.className = 'msg-nick-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = NITRO_ICONS[state.frameStyle];
      const textNode = document.createElement('i');
      textNode.className = 'msg-author-text';
      textNode.textContent = nickName;
      badge.textContent = '';
      badge.appendChild(icon);
      badge.appendChild(textNode);
    } else {
      badge.textContent = nickName;
    }
  }
  const previewText = $('framePreviewText');
  if (previewText) previewText.textContent = 'привет, куплю неона';
  const previewNote = $('framePreviewNote');
  if (previewNote) {
    previewNote.textContent = previewStyle.bubble
      ? (state.trader.isTrader ? 'ник + фон пузыря сообщения' : 'VIP — ник + фон пузыря (нужен TRADER)')
      : 'только цвет ника';
  }

  grid.textContent = '';
  for (const style of FRAME_STYLES) {
    // 0.9.50: VIP-стили требуют TRADER, эксклюзивные — купленный набор.
    const locked = style.exclusive
      ? state.shopUpgrades.exclusive_nick_styles !== true
      : (style.vip && !state.trader.isTrader);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'frame-option';
    if (style.id === state.frameStyle) button.classList.add('active');
    if (locked) button.classList.add('locked');
    if (style.vip) button.classList.add('frame-option--vip');
    if (style.exclusive) button.classList.add('frame-option--vip');
    if (style.id !== 'default') button.classList.add(`frame-${style.id}`);
    button.title = locked
      ? (style.exclusive ? `${style.label} — купите «Эксклюзивные стили ника» (790 VC)` : `${style.label} — только TRADER (VIP)`)
      : style.label;
    const name = document.createElement('span');
    name.className = 'frame-option__name';
    if (style.id !== 'default') name.classList.add('author-styled');
    name.textContent = locked ? `🔒 ${style.label}` : style.label;
    button.appendChild(name);
    if (style.vip || style.exclusive) {
      const tag = document.createElement('span');
      tag.className = 'frame-option__tag';
      tag.textContent = style.exclusive ? 'EX' : 'VIP';
      button.appendChild(tag);
    }
    button.addEventListener('click', () => {
      if (locked) {
        setFrameHint(style.exclusive
          ? `${style.label}: купите «Эксклюзивные стили ника» в Магазине (790 VC).`
          : `${style.label}: доступно со статусом TRADER (VIP).`, true);
        return;
      }
      applyFrameStyle(style.id);
    });
    grid.appendChild(button);
  }
}

/* ===== Реферальная система «Пригласи друга» =============================== */

function setReferralHint(text, isError) {
  const node = $('referralHint');
  if (!node) return;
  node.textContent = text || '';
  node.className = `referral-hint${isError ? ' error' : ''}`;
}

function applyReferralStatus(status) {
  if (!status || status.ok === false) return;
  state.referral = status;

  const code = $('referralCode');
  if (code) code.textContent = status.referralCode || 'VOX-······';

  const qualified = Number(status.qualifiedCount) || 0;
  const inBlock = Number(status.progress) || 0;
  const perReward = Number(status.friendsPerReward) || 3;
  const bar = $('referralBarFill');
  if (bar) {
    const percent = Math.round((inBlock / perReward) * 100);
    bar.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }
  const text = $('referralProgressText');
  if (text) {
    text.textContent = `Приглашено: ${inBlock} / ${perReward} друзей → Награда: +${Number(status.rewardHours) || 24} ч. VIP`;
  }
  const sub = $('referralSub');
  if (sub) {
    const total = Number(status.invitedCount) || 0;
    sub.textContent = `Всего приглашено: ${total} · квалифицировано: ${qualified}`;
  }

  const input = $('referralInput');
  const button = $('btnApplyReferral');
  const canApply = status.applyAllowed !== false;
  if (input) {
    input.disabled = !canApply;
    if (!canApply) input.placeholder = `Код друга уже применён (${status.appliedCode || '—'})`;
  }
  if (button) button.disabled = !canApply;
}

async function copyReferralCode() {
  const code = state.referral && state.referral.referralCode;
  if (!code) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(code);
      setReferralHint('Код скопирован!', false);
    } else {
      const area = document.createElement('textarea');
      area.value = code;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      setReferralHint('Код скопирован!', false);
    }
  } catch (err) {
    console.error('[referral:copy]', err);
    setReferralHint(`Скопируйте вручную: ${code}`, true);
  }
}

async function submitReferralCode() {
  const input = $('referralInput');
  if (!input) return;
  const code = input.value.trim().toUpperCase();
  const pattern = /^VOX-[A-Z0-9]{6}$/;
  if (!pattern.test(code)) {
    setReferralHint('Формат кода: VOX-XXXXXX.', true);
    return;
  }
  if (!state.connected) {
    setReferralHint('Нет соединения с сервером.', true);
    return;
  }

  const button = $('btnApplyReferral');
  if (button) button.disabled = true;
  setReferralHint('Проверяем...', false);

  try {
    const response = await fetch(`${window.chatAPI.getServerUrl()}/api/referral/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' },
      body: JSON.stringify({ hwid: state.user.hwid, code })
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      setReferralHint((payload && (payload.reason || payload.code)) || 'Код не принят.', true);
      return;
    }
    input.value = '';
    setReferralHint('Код применён! +12 ч. VIP после 15 минут игры.', false);
    if (payload.status) applyReferralStatus(payload.status);
  } catch (err) {
    console.error('[referral:apply]', err);
    setReferralHint('Ошибка связи с сервером.', true);
  } finally {
    if (button) button.disabled = false;
  }
}

/* ===== Учёт игрового времени для квалификации реферала =================== */

const PLAY_REPORT_MS = 30 * 1000;

function startPlaytimeTracker() {
  let last = 0;
  return setInterval(() => {
    const now = Date.now();
    if (!state.inGame || !state.connected) {
      last = now;
      return;
    }
    const delta = last ? Math.round((now - last) / 1000) : 0;
    last = now;
    if (delta <= 0 || delta > 120) return;
    window.chatAPI.reportPlaytime(delta).then((result) => {
      if (result && result.ok && (result.playSeconds || 0) > state.playSecondsSent) {
        state.playSecondsSent = Number(result.playSeconds) || state.playSecondsSent;
      }
      if (result && result.rewards && result.rewards.length) {
        const friendBonus = result.rewards.some((reward) => reward.reason === 'friend_bonus');
        if (friendBonus) {
          pushNotice('system', '🎁 Друг квалифицирован — вам начислено +12 ч. TRADER (VIP).');
        }
      }
    }).catch((err) => console.error('[playtime]', err));
  }, PLAY_REPORT_MS);
}

function applyFrameStatus(payload) {
  const next = normalizeFrameId(payload && payload.frameStyle);
  state.frameStyle = next;
  // Локальная копия — источник правды для следующих join/сообщений.
  saveFrameStyle(next);
  window.chatAPI.updateAuth(buildAuth());
  renderFramePicker();
  if (payload && payload.downgraded) setFrameHint('VIP-стиль недоступен — включён «Стандарт».', true);
}

function applyTraderStatus(status) {
  const next = status && typeof status === 'object' ? status : {};
  state.trader = {
    isTrader: next.isTrader === true,
    expiresAt: next.expiresAt || null,
    daysLeft: Number(next.daysLeft) || 0,
    key: next.key || null
  };
  updateTraderButton();
  // VIP включает/выключает «Охоту за петом» и VIP-рамки в панели и пикере.
  if (window.VoxlyPetHuntUI) window.VoxlyPetHuntUI.setVip(state.trader.isTrader);
  // 0.9.20: авто-сканер живёт только у VIP на вкладке WFL. Смена статуса —
  // единственная причина, по которой цикл в main гасится снаружи рендера.
  syncAutoScan();
  const traderModal = $('traderModal');
  if (traderModal && traderModal.classList.contains('open')) renderTraderModal();
  renderFramePicker();
  syncSettingsModal();
  // 0.9.46: окно магазина подписано на изменения статуса отдельно.
  syncShopWindow();
}

/* ===== 0.9.50: VoxCoin — профиль, стили, анонс входа ===================== */

let enterBannerTimer = null;

/**
 * Профиль Магазина с сервера: баланс и купленные улучшения.
 * Набор эксклюзивных стилей разблокирует их в настройках; выбранный стиль
 * приходит отдельным frame_style от сервера.
 */
function applyShopProfile(profile) {
  if (!profile || typeof profile !== 'object') return;
  state.shopBalanceVc = Math.max(0, Math.round(Number(profile.balanceVc) || 0));
  const upgrades = profile.upgrades && typeof profile.upgrades === 'object' ? profile.upgrades : {};
  const before = state.shopUpgrades.exclusive_nick_styles === true;
  state.shopUpgrades = { ...upgrades };
  if (profile.maxHuntSlots && window.VoxlyPetHuntUI
      && typeof window.VoxlyPetHuntUI.setMaxSlots === 'function') {
    window.VoxlyPetHuntUI.setMaxSlots(profile.maxHuntSlots);
  }
  // Набор только что куплен → сразу показать новые стили в пикере.
  if (!before && state.shopUpgrades.exclusive_nick_styles === true) {
    renderFramePicker();
    setFrameHint('Набор эксклюзивных стилей открыт в настройках.', false);
  } else {
    renderFramePicker();
  }
  syncShopWindow();
}

/**
 * Плашка «★ Ник вошёл в трейд-чат» под шапкой. Абсолютно позиционирована
 * поверх контента, поэтому высота свёрнутого оверлея (46 px) не меняется.
 */
function showEnterBanner(payload) {
  const banner = $('chatEnterBanner');
  if (!banner || !payload) return;
  const nick = String(payload.username || payload.author || '').trim().slice(0, 24);
  if (!nick) return;
  banner.textContent = '';
  const crown = document.createElement('span');
  crown.className = 'chat-enter-crown';
  crown.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l1.5-9 4.5 3 3-6 3 6 4.5-3L21 17z"/><path d="M3 17h18v3H3z"/></svg>';
  const text = document.createElement('span');
  text.className = 'chat-enter-text';
  const strong = document.createElement('strong');
  strong.textContent = nick;
  text.appendChild(strong);
  text.appendChild(document.createTextNode(payload.text ? ` ${payload.text}` : ' вошёл в трейд-чат'));
  banner.appendChild(crown);
  banner.appendChild(text);
  banner.hidden = false;
  // Перезапуск анимации появления на каждом новом анонсе.
  banner.classList.remove('visible');
  void banner.offsetWidth;
  banner.classList.add('visible');
  if (enterBannerTimer) clearTimeout(enterBannerTimer);
  // 0.9.63: плашка держится ровно 5 с (утверждено — было 5.6 с).
  enterBannerTimer = setTimeout(() => {
    banner.classList.remove('visible');
    setTimeout(() => { banner.hidden = true; }, 260);
    enterBannerTimer = null;
  }, 5000);
}

/* ===== 0.9.46: отдельное окно «Магазин Voxly» =============================
   #btnShop больше не открывает модалку внутри 384-px оверлея: главный процесс
   создаёт центрированное окно 760×540. Здесь — только синхронизация состояния
   (статус VIP, реферальный код, auth сокета) и подсветка кнопки. */

function syncShopWindow() {
  if (!window.chatAPI || typeof window.chatAPI.syncShop !== 'function') return;
  const referral = state.referral && typeof state.referral === 'object'
    ? {
      referralCode: state.referral.referralCode || null,
      progress: Number(state.referral.progress) || 0,
      invitedCount: Number(state.referral.invitedCount) || 0,
      qualifiedCount: Number(state.referral.qualifiedCount) || 0,
      friendsPerReward: Number(state.referral.friendsPerReward) || 3,
      rewardHours: Number(state.referral.rewardHours) || 24
    }
    : null;
  window.chatAPI.syncShop({
    auth: buildAuth(),
    trader: { ...state.trader },
    referral
  });
}

function openShopWindow() {
  // Свёрнутый оверлей не мешает магазину, но подсветка кнопки должна быть
  // видна: разворачиваем капсулу так же, как делали модалки.
  if (state.collapsed) window.chatAPI.toggleCollapse();
  syncShopWindow();
  window.chatAPI.toggleShop();
  if (state.connected) {
    window.chatAPI.getTraderStatus()
      .then((result) => {
        if (result && result.ok && result.status) applyTraderStatus(result.status);
      })
      .catch((err) => console.error('[shop:trader-status]', err));
    window.chatAPI.getReferralStatus()
      .then((result) => {
        if (result && result.ok !== false) applyReferralStatus(result);
      })
      .catch((err) => console.error('[shop:referral-status]', err));
  }
}

function setShopButtonOpen(open) {
  const button = $('btnShop');
  if (!button) return;
  button.classList.toggle('is-open', open === true);
  button.setAttribute('aria-expanded', open === true ? 'true' : 'false');
}

function openDiscordInvite() {
  if (!window.chatAPI || typeof window.chatAPI.openDiscord !== 'function') return;
  window.chatAPI.openDiscord().then((result) => {
    if (!result || result.ok !== true) {
      console.warn('[discord] не удалось открыть ссылку:', result && result.error);
    }
  });
}

function closeTraderModal() {
  $('traderModal').classList.remove('open');
  $('btnShop').classList.remove('is-open');
}

/* ===== Настройки профиля (⚙️) =========================================== */

function syncSettingsSound(value) {
  const toggle = $('settingsSoundToggle');
  if (!toggle) return;
  toggle.checked = value === true;
}

function openSettingsModal() {
  if (state.collapsed) {
    // Развёрнутый оверлей нужен, чтобы модальное окно поместилось в окно.
    window.chatAPI.toggleCollapse();
    setTimeout(openSettingsModal, 160);
    return;
  }
  renderFramePicker();
  setFrameHint('', false);
  syncSettingsModal();
  $('settingsModal').classList.add('open');
  // 0.9.33: фиолетовая подсветка шестерёнки, пока окно настроек открыто.
  $('btnSettings').classList.add('is-open');
}

function closeSettingsModal() {
  $('settingsModal').classList.remove('open');
  $('btnSettings').classList.remove('is-open');
}

// Синхронизирует переключатели и пикер с текущим состоянием (VIP, звук).
function syncSettingsModal() {
  syncSettingsSound(
    window.VoxlyPetHuntUI && typeof window.VoxlyPetHuntUI.getSoundEnabled === 'function'
      ? window.VoxlyPetHuntUI.getSoundEnabled()
      : true
  );
}

window.__voxlySyncSettingsSound = syncSettingsSound;

async function submitTraderKey() {
  const input = $('traderKeyInput');
  const key = input.value.trim().toUpperCase();
  const pattern = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

  if (!key) {
    setTraderHint('Введите ключ активации.', true);
    return;
  }
  if (!pattern.test(key)) {
    setTraderHint('Формат ключа: VOXLY-XXXX-XXXX-XXXX.', true);
    return;
  }
  if (!state.connected) {
    setTraderHint('Нет соединения с сервером чата — активация недоступна.', true);
    return;
  }

  const button = $('btnActivateTrader');
  button.disabled = true;
  setTraderHint('Проверяем ключ...', false);

  let result = null;
  try {
    result = await window.chatAPI.activateTrader({ key });
  } catch (err) {
    console.error('[trader:activate]', err);
    result = { ok: false, reason: 'Ошибка связи с сервером.' };
  } finally {
    button.disabled = false;
  }

  if (result && result.ok) {
    const status = result.status && result.status.isTrader
      ? result.status
      : {
        isTrader: true,
        expiresAt: result.expiresAt || null,
        daysLeft: result.expiresAt
          ? Math.max(0, Math.ceil((Date.parse(result.expiresAt) - Date.now()) / 86400000))
          : 0
      };
    applyTraderStatus(status);
    input.value = '';
    setTraderHint('Ключ активирован — статус TRADER включён.', false);
    return;
  }

  setTraderHint((result && (result.reason || result.code)) || 'Не удалось активировать ключ.', true);
}

async function sendMessage() {
  const input = $('msgInput');
  const text = input.value.trim();
  if (!text) return;

  input.value = '';
  // Keep the caret in the input: the player can type the next message
  // immediately without clicking the overlay again.
  input.focus();
  const result = await window.chatAPI.sendMessage({
    text,
    channel: state.currentTab,
    frameStyle: state.frameStyle
  });

  if (result && !result.ok && ['OFFLINE', 'TIMEOUT', 'NO_ACK'].includes(result.code)) {
    pushNotice('warn', `⚠ ${result.reason || 'Не удалось отправить сообщение.'}`);
  }

}

/* ===== 0.9.45: click-through свёрнутой капсулы ========================
   Пока оверлей свёрнут (46 px полоска на всю ширину окна), всё, что вне
   видимой шапки .overlay-header, должно пропускать мышь в Roblox. Главный
   процесс получает только «над шапкой / вне шапки»: setIgnoreMouseEvents
   (true, {forward:true}) держит прозрачные пиксели click-through, а
   mousemove при forward:true продолжает доходить до рендера — по нему мы
   определяем вход курсора в капсулу и снимаем ignore для кликов/drag. */
const ignoreMouse = {
  // last state we asked main for, mirrors main.js ignoreMouseState
  applied: null,
  // true while the user holds the mouse button on the header (window drag)
  dragging: false,
  bound: false
};

function chatApiIgnore(ignore, options) {
  if (!window.chatAPI || typeof window.chatAPI.setIgnoreMouseEvents !== "function") return;
  const next = Boolean(ignore);
  const forward = next && !(options && options.forward === false);
  const dragging = Boolean(options && options.dragging);
  const key = next ? (forward ? "ignore" : "ignore-no-forward") : (dragging ? "drag" : "interactive");
  if (ignoreMouse.applied === key) return;
  ignoreMouse.applied = key;
  window.chatAPI.setIgnoreMouseEvents(next, { forward, dragging });
}

function headerContainsPoint(clientX, clientY) {
  const header = document.querySelector(".overlay-header");
  if (!header) return false;
  const r = header.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return false;
  return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
}

function syncCollapsedHitTest(clientX, clientY) {
  if (!state.collapsed) {
    ignoreMouse.dragging = false;
    chatApiIgnore(false);
    return;
  }
  if (ignoreMouse.dragging) {
    chatApiIgnore(false, { dragging: true });
    return;
  }
  if (headerContainsPoint(clientX, clientY)) chatApiIgnore(false);
  else chatApiIgnore(true, { forward: true });
}

function bindCollapsedClickThrough() {
  if (ignoreMouse.bound) return;
  ignoreMouse.bound = true;
  const header = document.querySelector(".overlay-header");

  document.addEventListener("mousemove", (event) => {
    if (!state.collapsed) return;
    syncCollapsedHitTest(event.clientX, event.clientY);
  }, { passive: true });

  // Курсор ушёл за пределы окна: возвращаем click-through мгновенно.
  document.addEventListener("mouseleave", () => {
    if (!state.collapsed) return;
    if (ignoreMouse.dragging) return;
    chatApiIgnore(true, { forward: true });
  }, { passive: true });

  if (header) {
    header.addEventListener("mouseenter", (event) => {
      if (!state.collapsed) return;
      syncCollapsedHitTest(event.clientX, event.clientY);
    });
    header.addEventListener("mouseleave", () => {
      if (!state.collapsed) return;
      if (ignoreMouse.dragging) return;
      chatApiIgnore(true, { forward: true });
    });
    // Перетаскивание за шапку: пока кнопка зажата, ignore не включаем.
    header.addEventListener("mousedown", () => {
      if (!state.collapsed) return;
      ignoreMouse.dragging = true;
      chatApiIgnore(false, { dragging: true });
    });
  }

  const endDrag = () => {
    if (!ignoreMouse.dragging) return;
    ignoreMouse.dragging = false;
    if (state.collapsed) chatApiIgnore(true, { forward: true });
    else chatApiIgnore(false);
  };
  document.addEventListener("mouseup", endDrag, { passive: true });
  window.addEventListener("blur", endDrag);
}

function applyCollapsed(data) {
  const isCollapsed = Boolean(data && data.collapsed);
  state.collapsed = isCollapsed;

  $('overlay').classList.toggle('collapsed', isCollapsed);
  if (isCollapsed) closeTraderModal();
  // 0.9.32: стрелочка в SVG — направление меняется плавно (transform).
  const button = $('btnCollapse');
  const icon = $('btnCollapseIcon');
  if (icon) icon.setAttribute('d', isCollapsed ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6');
  button.title = isCollapsed ? 'Развернуть' : 'Свернуть';
  button.setAttribute('aria-label', button.title);

  // 0.9.45: свёрнуто -> click-through вне шапки; развёрнуто -> отпускаем мышь.
  if (!isCollapsed) {
    ignoreMouse.dragging = false;
    chatApiIgnore(false);
  } else {
    chatApiIgnore(true, { forward: true });
  }
}

/* ===== Авто-обновление клиента ============================================ */

// 0.9.36: плашки #updateBanner больше нет — обновление показывается кнопкой
// в футере (.update-btn), поэтому окно не растёт на UPDATE_BANNER_HEIGHT.
function updateBannerShown() {
  return false;
}

// Main adds UPDATE_BANNER_HEIGHT to the WFL window when the banner is in
// flow, so nine chips plus the add button keep fitting without a scrollbar.
// 0.9.19: «Общий Трейд-чат» просит 510 px — там сверху панель фильтра, панель
// «Охота за петом» и строка чипов AMVGG. «Текущий сервер»/«WFL» остаются на
// компактной высоте (350/447 + баннер).
function syncWindowHeight() {
  if (!window.chatAPI || typeof window.chatAPI.setWindowHeight !== 'function') return;
  window.chatAPI.setWindowHeight(
    state.currentTab === 'wfl',
    updateBannerShown(),
    state.currentTab === 'trade',
    // 0.9.29: пока плашка о цвете темы видна, окно WFL-вкладки выше на её
    // высоту — иначе нижние кнопки «+ Добавить» уходили под обрезку.
    state.currentTab === 'wfl' && Boolean(window.WFLUI && window.WFLUI.themeHintVisible())
  );
}

const updateBannerState = {
  status: 'idle', // idle | available | downloading | installing | error | done
  version: '',
  percent: 0,
  reason: ''
};

/* 0.9.36: обновление живёт в футере — компактная кнопка справа от Discord.
   idle скрывает кнопку, остальные состояния меняют подпись, цвет и disabled. */
function renderUpdateButton() {
  const button = $('btnUpdate');
  const text = $('updateText');
  if (!button || !text) return;

  const status = updateBannerState.status;
  button.classList.toggle('error', status === 'error');
  button.classList.toggle('done', status === 'done');

  if (status === 'idle') {
    button.hidden = true;
    button.disabled = false;
    button.removeAttribute('title');
    return;
  }

  button.hidden = false;

  if (status === 'available') {
    text.textContent = 'Обновить';
    button.disabled = false;
    button.title = `Доступна версия v${updateBannerState.version} — нажмите, чтобы обновить`;
  } else if (status === 'downloading') {
    text.textContent = `${updateBannerState.percent}%`;
    button.disabled = true;
    button.title = `Загрузка обновления v${updateBannerState.version}... ${updateBannerState.percent}%`;
  } else if (status === 'installing') {
    text.textContent = 'Перезапуск';
    button.disabled = true;
    button.title = updateBannerState.reason || 'Установка обновления и перезапуск...';
  } else if (status === 'done') {
    text.textContent = 'Готово';
    button.disabled = false;
    button.title = 'Обновление скачано — нажмите, чтобы скрыть';
  } else {
    text.textContent = 'Повторить';
    button.disabled = false;
    button.title = updateBannerState.reason || 'Не удалось скачать обновление';
  }
}

function applyUpdateAvailable(data) {
  const version = data && data.version ? String(data.version) : '';
  if (!version) return;
  if (updateBannerState.status === 'downloading' || updateBannerState.status === 'installing') return;
  updateBannerState.status = 'available';
  updateBannerState.version = version;
  updateBannerState.percent = 0;
  updateBannerState.reason = '';
  renderUpdateButton();
  wakeOverlay();
}

async function startUpdateDownload() {
  if (updateBannerState.status === 'downloading' || updateBannerState.status === 'installing') return;
  updateBannerState.status = 'downloading';
  updateBannerState.percent = 0;
  updateBannerState.reason = '';
  renderUpdateButton();
  wakeOverlay();

  try {
    const result = await window.chatAPI.installUpdate();
    if (!result || !result.ok) {
      updateBannerState.status = 'error';
      updateBannerState.reason = (result && result.reason) || 'Не удалось установить обновление.';
    } else if (result.restarting) {
      updateBannerState.status = 'installing';
      updateBannerState.reason = 'Установка обновления и перезапуск...';
      updateBannerState.percent = 100;
    } else {
      updateBannerState.status = 'done';
      updateBannerState.percent = 100;
    }
  } catch (err) {
    console.error('[update]', err);
    updateBannerState.status = 'error';
    updateBannerState.reason = `Ошибка обновления: ${err.message}`;
  }
  renderUpdateButton();
}

function bindUpdateBanner() {
  window.chatAPI.onUpdateAvailable(applyUpdateAvailable);

  window.chatAPI.onUpdateProgress((data) => {
    if (!data) return;
    if (data.message) {
      // Финальный статус перед app.quit(): .bat уже запущен, окна консоли нет.
      updateBannerState.status = 'installing';
      updateBannerState.reason = String(data.message);
      updateBannerState.percent = 100;
      renderUpdateButton();
      wakeOverlay();
      return;
    }
    updateBannerState.status = 'downloading';
    updateBannerState.version = String(data.version || updateBannerState.version || '');
    const percent = Number(data.percent);
    updateBannerState.percent = Number.isFinite(percent)
      ? Math.max(0, Math.min(100, Math.round(percent)))
      : 0;
    renderUpdateButton();
    wakeOverlay();
  });

  window.chatAPI.onUpdateError((data) => {
    updateBannerState.status = 'error';
    updateBannerState.reason = (data && data.reason) || 'Не удалось скачать обновление.';
    renderUpdateButton();
    wakeOverlay();
  });

  const button = $('btnUpdate');
  if (!button) return;
  button.addEventListener('click', () => {
    if (updateBannerState.status === 'done') {
      updateBannerState.status = 'idle';
      renderUpdateButton();
      return;
    }
    startUpdateDownload();
  });
}

function isAdoptMeState(data) {
  return Boolean(
    data &&
    data.inGame === true &&
    isAdoptMePlace(data.placeId) &&
    data.jobId
  );
}

function applyLogState(data, notify) {
  if (!data) return;

  const previous = { ...state.user };
  state.inGame = data.inGame === true;
  const nextPlaceId = String(data.placeId || state.user.placeId);
  // 0.9.16: телепорт в Trading Hub меняет placeId раньше, чем в логе
  // появляется новый jobId. Прежний UUID принадлежит серверу основного
  // острова, поэтому он не должен попасть ни в auth (комната), ни в `Go`
  // для хаба: до строки `Joining game '<hubJob>'` держим комнату закрытой.
  const placeChanged = isAdoptMePlace(nextPlaceId) &&
    nextPlaceId !== String(state.user.placeId) &&
    String(state.user.placeId) !== '';
  const nextJobId = placeChanged
    ? String(data.jobId || '')
    : String(data.jobId || state.user.jobId);
  state.user = {
    ...state.user,
    username: data.username || state.user.username,
    userId: String(data.userId || state.user.userId),
    placeId: nextPlaceId,
    jobId: nextJobId
  };

  updateHeader();

  const active = isAdoptMeState(data) && Boolean(state.user.jobId);
  const nextKey = active ? `${state.user.placeId}|${state.user.jobId}` : '';
  const previousKey = state.gameKey;
  state.gameKey = nextKey;

  if (active) {
    const reconnected = data.reconnect === true;
    if (!state.connected) {
      window.chatAPI.connect(buildAuth());
    } else if (reconnected || nextKey !== previousKey || previous.username !== state.user.username) {
      // A reconnect (AFK kick → «Перезайти») keeps the same process and often
      // the same jobId, so the key check alone would miss it: always re-join
      // the room so the socket is attached to the server the player is on now.
      window.chatAPI.switchRoom(buildAuth());
    }

    if (notify && reconnected) {
      pushNotice('system', '🔄 Roblox: переподключение к серверу');
    }
    // 0.9.14: строка «🔄 Roblox: новый сервер XXXX» в ленту больше не
    // пишется. Смена jobId/Hub по-прежнему переключает комнату и обновляет
    // шапку — пользователю это видно по счётчикам, а системная строка только
    // засоряла переписку.
  } else if (state.connected) {
    window.chatAPI.disconnect();
    state.connected = false;
    state.online = 1;
    state.totalOnline = 1;
    state.gameOnline = 0;
    updateHeader();
  }

  // The overlay shows itself whenever the main window reports in-game again
  // (main.js::updateOverlayVisibility runs on every log update), so a fresh
  // Roblox window handle after the disconnect screen is enough to bring the
  // overlay back — no process restart required.
}

function bindSocketEvents() {
  window.chatAPI.on('connect', () => {
    state.connected = true;
    // 0.9.7: адрес сервера мог измениться — обновляем базу иконок.
    syncItemVisualsServerBase();
    updateHeader();
    hideConnectionStatus();
  });

  window.chatAPI.on('disconnect', () => {
    state.connected = false;
    updateHeader();
    showConnectionStatus();
  });

  window.chatAPI.on('connect_error', () => {
    state.connected = false;
    updateHeader();
    showConnectionStatus();
  });

  // 0.9.52: реконнект socket.io. `connect` тоже приходит после успешного
  // reconnect в socket.io v4, но полагаться на это нельзя — состояние в шапке
  // (зелёная точка + скрытие плашки) обязано обновляться по ЛЮБОМУ событию
  // восстановления, включая reconnect после потери связи.
  const onRestored = () => {
    state.connected = true;
    syncItemVisualsServerBase();
    updateHeader();
    hideConnectionStatus();
  };
  window.chatAPI.on('reconnect', onRestored);
  window.chatAPI.on('reconnect_attempt', () => {
    state.connected = false;
    updateHeader();
    showConnectionStatus();
  });

  window.chatAPI.on('joined', (data) => {
    if (data && Number(data.totalOnline) > 0) state.totalOnline = Number(data.totalOnline);
    if (data && data.user) {
      state.user = { ...state.user, ...data.user };
      updateHeader();
      ensureRulesNotice();
    }
    if (data && data.trader) applyTraderStatus(data.trader);
    if (data && data.frameStyle) applyFrameStatus({ frameStyle: data.frameStyle });
    if (data && data.referral) applyReferralStatus(data.referral);
    // 0.9.50: серверный профиль VoxCoin — баланс и купленные улучшения.
    if (data && data.shop && typeof data.shop === 'object') applyShopProfile(data.shop);
    // 0.9.18: статус репортов + отложенные уведомления о санкциях за ложные жалобы
    // (решение модератора пришло, пока игрок был офлайн).
    if (data && data.reportStatus) applyReportStatus(data.reportStatus);
    if (data && Array.isArray(data.pendingFalseNotices)) {
      for (const notice of data.pendingFalseNotices) {
        if (notice && notice.reason) pushNotice('warn', notice.reason);
      }
    }
  });

  window.chatAPI.on('trader_status', (status) => applyTraderStatus(status));
  window.chatAPI.on('frame_style', (payload) => applyFrameStatus(payload));
  // 0.9.65: покупка/активация в окне магазина применяется к живому оверлею.
  // Раньше профиль приходил только в `joined`, то есть после перезахода.
  window.chatAPI.on('shop_profile', (payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.profile) applyShopProfile(payload.profile);
    if (payload.trader) applyTraderStatus(payload.trader);
  });
  window.chatAPI.on('referral_progress', (payload) => {
    if (!payload) return;
    const friendBonus = (payload.rewards || []).some((reward) => reward.reason === 'friend_bonus');
    if (friendBonus) pushNotice('system', '🎁 Вы квалифицированы как друг — начислено +12 ч. VIP.');
  });

  window.chatAPI.on('chat_history', (data) => {
    (data && data.messages ? data.messages : []).forEach(addMessage);
    renderMessages();
  });

  window.chatAPI.on('chat_message', (message) => addMessage(message));

  // 0.9.50: анонс входа владельца «Выделения трейда» — плашка под шапкой.
  window.chatAPI.on('enter_announce', (payload) => showEnterBanner(payload));

  window.chatAPI.on('online_count', (data) => {
    state.online = Number(data && data.count) || 0;
    if (data && Number(data.totalOnline) > 0) state.totalOnline = Number(data.totalOnline);
    updateHeader();
  });

  window.chatAPI.on('game_online_count', (data) => {
    state.gameOnline = Number(data && data.count) || 0;
    updateHeader();
  });

  window.chatAPI.on('system_warn', (warning) => {
    if (warning && warning.code === 'FALSE_REPORT_PENALTY') {
      // Санкция за ложную жалобу: сообщение + обновлённый статус в окне жалобы.
      pushNotice('warn', `🛡 ${warning.reason || 'Ложная жалоба отклонена модератором.'}`);
      applyReportStatus({
        ...(state.reportStatus || {}),
        falseReportsCount: Number(warning.falseCount) || 0,
        blockedUntil: Number(warning.blockedUntil) || 0,
        chatMuteUntil: Number(warning.mutedUntil) || 0
      });
      return;
    }
    pushNotice('warn', `🛡 ${(warning && warning.reason) || 'Сообщение отклонено.'}`);
  });

  window.chatAPI.on('you_muted', (data) => {
    pushNotice('warn', `⛔ ${(data && data.reason) || 'Вам выдан мут.'}`);
  });

  window.chatAPI.on('you_banned', (data) => {
    pushNotice('warn', `⛔ ${(data && data.reason) || 'Ваш HWID/IP заблокирован модерацией.'}`);
  });

  window.chatAPI.on('room_changed', (data) => {
    state.user = {
      ...state.user,
      placeId: String(data.placeId || state.user.placeId),
      jobId: String(data.jobId || state.user.jobId),
      username: data.username || state.user.username
    };
    updateHeader();
  });

  window.chatAPI.on('connection_rejected', (data) => {
    state.connected = false;
    updateHeader();
    pushNotice('warn', `⛔ ${(data && data.reason) || 'Подключение отклонено.'}`);
  });
}

/* ===== Палитра безопасных эмодзи ========================================= */

// Только дружелюбные символы для игроков Adopt Me! Пошлые/двусмысленные
// (🍆 🍑 💦 👅 👉👌 🍌 🍒 🌭) намеренно отсутствуют и блокируются на сервере.
const SAFE_EMOJIS = [
  '😀', '😂', '😅', '😊', '😍', '🥺', '😎', '😭',
  '😱', '🤔', '🙏', '🔥', '❤️', '✨', '⭐', '💎',
  '👑', '🎉', '✅', '❌', '⚡', '🔄', '💰', '🎁',
  '🐶', '🐱', '🦊', '🐻', '🐼', '🦁', '🐮', '🐷',
  '🐸', '🐵', '🦄', '🐉', '🐢', '🦉', '🐧'
];

function isEmojiPanelOpen() {
  const panel = $('emojiPanel');
  return Boolean(panel) && !panel.hidden;
}

function closeEmojiPanel() {
  const panel = $('emojiPanel');
  const button = $('btnEmoji');
  if (!panel) return;
  panel.hidden = true;
  if (button) button.setAttribute('aria-expanded', 'false');
}

function toggleEmojiPanel() {
  const panel = $('emojiPanel');
  const button = $('btnEmoji');
  if (!panel) return;
  if (!panel.hidden) {
    closeEmojiPanel();
    return;
  }
  if (!panel.childElementCount) {
    const fragment = document.createDocumentFragment();
    for (const emoji of SAFE_EMOJIS) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'emoji-item';
      item.textContent = emoji;
      item.title = emoji;
      item.dataset.emoji = emoji;
      fragment.appendChild(item);
    }
    panel.appendChild(fragment);
  }
  panel.hidden = false;
  if (button) button.setAttribute('aria-expanded', 'true');
}

function insertEmoji(emoji) {
  const input = $('msgInput');
  if (!input || typeof emoji !== 'string' || !emoji) return;
  const start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
  const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length;
  const next = input.value.slice(0, start) + emoji + input.value.slice(end);
  // maxlength="200" режет значение сам, но курсор всё равно ставим в конец вставки.
  input.value = next.slice(0, Number(input.maxLength) > 0 ? Number(input.maxLength) : 200);
  const caret = Math.min(start + emoji.length, input.value.length);
  input.focus();
  try {
    input.setSelectionRange(caret, caret);
  } catch (_) {
    /* поле не текстовое — игнорируем */
  }
}

function bindEmojiPicker() {
  const button = $('btnEmoji');
  const panel = $('emojiPanel');
  if (!button || !panel) return;

  button.addEventListener('click', (event) => {
    event.preventDefault();
    toggleEmojiPanel();
  });

  panel.addEventListener('click', (event) => {
    const item = event.target.closest('.emoji-item');
    if (!item) return;
    event.preventDefault();
    insertEmoji(item.dataset.emoji);
  });

  document.addEventListener('click', (event) => {
    if (panel.hidden) return;
    if (panel.contains(event.target) || button.contains(event.target)) return;
    closeEmojiPanel();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isEmojiPanelOpen()) {
      closeEmojiPanel();
      button.focus();
    }
  });
}

function bindUi() {
  bindCollapsedClickThrough();
  bindEmojiPicker();
  bindTradeChatUi();
  $('btnSend').addEventListener('click', () => sendMessage());
  $('btnCollapse').addEventListener('click', () => window.chatAPI.toggleCollapse());
  $('btnCancelReport').addEventListener('click', closeReport);

  // 0.9.31: хоткей снят — скан запускается только кнопкой «⚡ Автоскан».

  $('btnDiscord').addEventListener('click', openDiscordInvite);
  $('btnShop').addEventListener('click', openShopWindow);
  if (typeof window.chatAPI.onShopState === 'function') {
    window.chatAPI.onShopState((stateMsg) => setShopButtonOpen(stateMsg && stateMsg.open === true));
  }
  $('btnCloseTrader').addEventListener('click', closeTraderModal);
  $('btnSettings').addEventListener('click', openSettingsModal);
  $('btnCloseSettings').addEventListener('click', closeSettingsModal);
  $('settingsSoundToggle').addEventListener('change', (event) => {
    const enabled = event.target.checked === true;
    if (window.VoxlyPetHuntUI && typeof window.VoxlyPetHuntUI.setSoundEnabled === 'function') {
      window.VoxlyPetHuntUI.setSoundEnabled(enabled);
    } else {
      syncSettingsSound(enabled);
    }
  });
  $('btnActivateTrader').addEventListener('click', submitTraderKey);
  $('btnCopyReferral').addEventListener('click', copyReferralCode);
  $('btnApplyReferral').addEventListener('click', submitReferralCode);
  $('referralInput').addEventListener('input', (event) => {
    event.target.value = event.target.value.toUpperCase();
  });
  $('referralInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitReferralCode();
    }
  });
  $('traderKeyInput').addEventListener('input', (event) => {
    event.target.value = event.target.value.toUpperCase();
  });
  $('traderKeyInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitTraderKey();
    }
  });

  $('msgInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      sendMessage();
    }
  });

  $('tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (!tab) return;
    switchTab(tab.dataset.tab, tab);
  });

  $('reportModal').addEventListener('click', (event) => {
    const option = event.target.closest('.report-option');
    if (option) submitReport(option.dataset.reason);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if ($('settingsModal').classList.contains('open')) {
      closeSettingsModal();
    } else if ($('traderModal').classList.contains('open')) {
      closeTraderModal();
    } else if ($('reportModal').classList.contains('open')) {
      closeReport();
    } else {
      $('msgInput').blur();
    }
  });
}

async function init() {
  // 0.9.52: bindUi() — САМЫМ ПЕРВЫМ, до любых await/IPC. Раньше он стоял ниже
  // после `await getConfig()` и chain-инициализации: любой сбой на этой цепочке
  // оставлял кнопки `^`, настроек, магазина и закрытия без обработчиков —
  // элемент виден и не перекрыт, но клик ничего не делает.
  bindUi();
  if (window.__VOXLY_TEST_ENV) window.__voxlyBound = true;
  window.__voxlyBoundMark = 1;

  state.user.hwid = window.chatAPI.getHwid();
  // 0.9.7: страница живёт на file://, поэтому иконки предметов обязаны быть
  // абсолютными URL. Сначала узнаём адрес сервера и отдаём его рендереру
  // визуалов — иначе относительный /api/amvgg-icons резолвился в file:///C:/…
  syncItemVisualsServerBase();
  // Восстанавливаем сохранённый стиль ника ДО первого join, чтобы он ушёл
  // в auth и не «слетал» после перезапуска клиента.
  state.frameStyle = loadFrameStyle();

  try {
    const config = await window.chatAPI.getConfig();
    if (config && config.version) {
      state.version = String(config.version);
      updateHeader();
    }
    if (config && config.serverUrl) syncItemVisualsServerBase(config.serverUrl);
  } catch (err) {
    console.error('[init:config]', err);
  }

  // VIP-gated WFL trade scanner bridge.
  window.VOXLY_TRADER = {
    isActive: () => state.trader.isTrader === true,
    openModal: () => openTraderModal(),
    setHint: (text, isError) => setTraderHint(text, isError)
  };
  // pet-hunt-ui читает текущую вкладку, чтобы показывать панель только в трейд-чате.
  window.VOXLY_APP_STATE = () => state;

  if (window.VoxlyPetHuntUI) {
    window.VoxlyPetHuntUI.init();
    window.VoxlyPetHuntUI.setVip(state.trader.isTrader);
  }
  renderFramePicker();
  startPlaytimeTracker();

  bindAutoFade();
  bindSocketEvents();
  bindUpdateBanner();
  if (window.WFLUI) {
    window.WFLUI.init({
      switchTab: (tab) => switchTab(tab),
      notify: (type, text) => pushNotice(type, text),
      // 0.9.5: каталог цен грузится сразу при старте (не при открытии вкладки).
      // Когда он готов — перерисовываем чат, чтобы иконки появились у сообщений,
      // пришедших раньше базы.
      onReady: () => {
        chatLookupSource = null;
        chatLookupCache = null;
        if (state.currentTab !== 'wfl') renderMessages();
      }
    });
  }
  updateHeader();
  updateInputPlaceholder();
  renderMessages();

  window.chatAPI.onLog((data) => applyLogState(data, true));
  // 0.8.8: main.js force-shows the window after «Reconnect» in Roblox; the
  // renderer re-joins the room and drops a stale "disconnected" plaque so the
  // restored overlay is not showing an out-of-date state.
  if (typeof window.chatAPI.onOverlayVisible === 'function') {
    window.chatAPI.onOverlayVisible((data) => {
      if (!data || data.visible !== true) return;
      if (data.restored && state.inGame && !state.connected) {
        window.chatAPI.connect(buildAuth());
      }
      const banner = document.getElementById('connection-status-msg');
      if (banner) banner.classList.add('hidden');
    });
  }
  window.chatAPI.onCollapsed(applyCollapsed);
  applyCollapsed({ collapsed: false });

  try {
    const updateState = await window.chatAPI.getUpdateState();
    if (updateState && updateState.available) applyUpdateAvailable(updateState);
  } catch (err) {
    console.error('[init:update]', err);
  }

  try {
    const logState = await window.chatAPI.getLogState();
    if (logState) applyLogState(logState, false);
  } catch (err) {
    console.error('[init:log]', err);
  }
}

// 0.9.19: app.js — классический скрипт под 'use strict', и его top-level
// функции НЕ попадают в window. Для Electron-тестов (test-trade-chat.js)
// выкладываем минимальный набор в window.__voxlyTest — сам рендерер его не
// читает и от этого ничего не меняется.
window.__voxlyTest = {
  addMessage,
  switchTab,
  renderMessages,
  insertTradeTag,
  feedFilter,
  tradeFilterState,
  setTradeIndex: (index) => { tradeIndex = index; },
  // 0.9.63: визуальные прогоны Electron применяют серверный профиль магазина и
  // выбор стиля ровно теми функциями, что вызывает «joined»/пикер, — без
  // дублирования логики в тесте.
  applyShopProfile,
  applyFrameStyle,
  applyTraderStatus,
  state: () => state
};

init();
