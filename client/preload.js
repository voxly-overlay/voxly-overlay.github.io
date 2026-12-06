'use strict';

const os = require('os');
const crypto = require('crypto');
const { contextBridge, ipcRenderer } = require('electron');
const { io } = require('socket.io-client');
const { SERVER_URL } = require('./config');

const SOCKET_EVENTS = [
  'connect',
  'disconnect',
  'connect_error',
  // 0.9.52: восстановление связи — status в шапке обязан гаснуть и по
  // reconnect, а не только по connect (socket.io его не эмитит как connect).
  'reconnect',
  'reconnect_attempt',
  'reconnect_failed',
  'chat_message',
  'system_warn',
  'online_count',
  'game_online_count',
  'joined',
  'room_changed',
  'you_muted',
  'you_banned',
  'chat_history',
  'connection_rejected',
  'trader_status',
  'frame_style',
  'referral_progress',
  'enter_announce'
];

const socketListeners = new Map();
for (const event of SOCKET_EVENTS) socketListeners.set(event, new Set());

const logListeners = new Set();
const collapsedListeners = new Set();
// 0.8.8: main.js re-broadcasts `overlay:visible` after it force-restores the
// window following «Reconnect» in Roblox (same PID, Disconnected — Error 278).
const overlayListeners = new Set();
// 0.9.20 — Авто-сканер 2.0: монитор в главном процессе присылает состояние
// цикла и нормализованный результат скана.
const autoScanStateListeners = new Set();
const autoScanResultListeners = new Set();
const updateListeners = {
  available: new Set(),
  progress: new Set(),
  error: new Set()
};

function subscribe(listeners, callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function dispatchAll(listeners, payload) {
  for (const callback of [...listeners]) {
    try {
      callback(payload);
    } catch (err) {
      console.error('[update]', err);
    }
  }
}

let socket = null;

function dispatchSocketEvent(event, payload) {
  const listeners = socketListeners.get(event);
  if (!listeners) return;
  for (const callback of [...listeners]) {
    try {
      callback(payload);
    } catch (err) {
      console.error(`[socket:${event}]`, err);
    }
  }
}

function bindSocket(instance) {
  for (const event of SOCKET_EVENTS) {
    instance.on(event, (payload) => {
      if (event === 'connect_error') {
        dispatchSocketEvent(event, { message: payload && payload.message ? payload.message : String(payload) });
      } else {
        dispatchSocketEvent(event, payload);
      }
    });
  }
}

function ensureSocket(auth) {
  if (socket) return socket;

  socket = io(SERVER_URL, {
    auth,
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 8000
  });

  bindSocket(socket);
  return socket;
}

function getHwid() {
  const raw = `${os.hostname()}|${os.userInfo().username}|roblox-chat-overlay`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

function emitWithAck(event, payload, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!socket || !socket.connected) {
      resolve({ ok: false, code: 'OFFLINE', reason: 'Нет соединения с сервером.' });
      return;
    }
    socket.timeout(timeoutMs).emit(event, payload, (err, response) => {
      if (err) {
        resolve({ ok: false, code: 'TIMEOUT', reason: 'Сервер не ответил вовремя.' });
      } else {
        resolve(response || { ok: false, code: 'NO_ACK', reason: 'Нет ответа сервера.' });
      }
    });
  });
}

contextBridge.exposeInMainWorld('chatAPI', {
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  openDiscord: () => ipcRenderer.invoke('app:open-discord'),
  // 0.8.5: «Go» → roblox://placeId=…&gameInstanceId=… (валидация в main).
  joinServer: (placeId, jobId) => ipcRenderer.invoke('app:join-server', { placeId, jobId }),
  getServerUrl: () => SERVER_URL,
  getLogState: () => ipcRenderer.invoke('log:get-state'),
  getHwid,
  connect: (auth) => {
    const instance = ensureSocket(auth);
    instance.auth = auth;
    // 0.9.52: если клиент стартовал РАНЬШЕ сервера, socket.io уходит в
    // бэкофф-ретрай с reconnection:true. connect() нужен только когда сокет
    // отсоединён и не пытается подключиться; на активном сокете — no-op.
    if (instance.disconnected && !instance.active) instance.connect();
  },
  updateAuth: (auth) => {
    if (socket) socket.auth = auth;
  },
  switchRoom: (payload) => {
    if (socket && socket.connected) socket.emit('switch_room', payload);
  },
  sendMessage: (payload) => emitWithAck('chat_message', payload),
  reportUser: (payload) => emitWithAck('report_user', payload),
  getReportStatus: () => emitWithAck('report_status', {}),
  activateTrader: (payload) => emitWithAck('activate_trader', payload),
  getTraderStatus: () => emitWithAck('get_trader_status', {}),
  setFrameStyle: (frameStyle) => emitWithAck('set_frame_style', { frameStyle }),
  getReferralStatus: () => emitWithAck('referral_status', {}),
  reportPlaytime: (seconds) => emitWithAck('referral_playtime', { seconds }),
  // 0.9.46: окно «Магазин Voxly» — отдельный BrowserWindow.
  toggleShop: () => ipcRenderer.send('shop:toggle'),
  syncShop: (payload) => ipcRenderer.send('shop:sync', payload),
  onShopState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('shop:window-state', handler);
    return () => ipcRenderer.removeListener('shop:window-state', handler);
  },
  disconnect: () => {
    if (socket) socket.disconnect();
  },
  toggleCollapse: () => ipcRenderer.send('overlay:toggle-collapse'),
  // 0.9.45: click-through свёрнутой капсулы. ignore=true + forward=true —
  // прозрачные пиксели окна пропускают мышь в Roblox, но mousemove всё ещё
  // доходит до рендера, чтобы он включил интерактивность над шапкой.
  setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send(
    'overlay:set-ignore-mouse',
    {
      ignore: Boolean(ignore),
      forward: Boolean(options && options.forward),
      dragging: Boolean(options && options.dragging)
    }
  ),
    setWindowHeight: (wfl, banner, trade, hint) => ipcRenderer.send('set-window-height', { wfl: Boolean(wfl), banner: Boolean(banner), trade: Boolean(trade), hint: Boolean(hint) }),
    scanTrade: () => ipcRenderer.invoke('scan:trade'),
    // 0.9.30 — Автоскан: разовый снимок по кнопке, фонового цикла больше нет.
    // Стабы autoScanStop/autoScanState оставлены для совместимости рендера.
    autoScanStop: () => Promise.resolve({ ok: true, running: false }),
    onAutoScanState: (callback) => subscribe(autoScanStateListeners, callback),
    onAutoScanResult: (callback) => subscribe(autoScanResultListeners, callback),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (callback) => subscribe(updateListeners.available, callback),
  onUpdateProgress: (callback) => subscribe(updateListeners.progress, callback),
  onUpdateError: (callback) => subscribe(updateListeners.error, callback),
  on: (event, callback) => {
    // 0.9.52: renderer подписывается на события, которых может не быть в
    // SOCKET_EVENTS (enter_announce). Раньше здесь бросалось исключение —
    // оно вылетало из bindSocketEvents() и убивало init() ПОСЛЕ bindUi(),
    // из-за чего шапка/статус/остальная инициализация молча не доезжали.
    // Неизвестное событие (если сервер его эмитит) всё равно нужно
    // обрабатывать: регистрируем набор на месте.
    if (!socketListeners.has(event)) {
      socketListeners.set(event, new Set());
      if (socket) {
        socket.on(event, (payload) => dispatchSocketEvent(event, payload));
      }
    }
    socketListeners.get(event).add(callback);
    return () => socketListeners.get(event).delete(callback);
  },
  onLog: (callback) => {
    logListeners.add(callback);
    return () => logListeners.delete(callback);
  },
  onCollapsed: (callback) => {
    collapsedListeners.add(callback);
    return () => collapsedListeners.delete(callback);
  },
  onOverlayVisible: (callback) => {
    overlayListeners.add(callback);
    return () => overlayListeners.delete(callback);
  }
});

ipcRenderer.on('log:update', (_event, data) => {
  for (const callback of [...logListeners]) {
    try {
      callback(data);
    } catch (err) {
      console.error('[log]', err);
    }
  }
});

ipcRenderer.on('overlay:collapsed', (_event, data) => {
  for (const callback of [...collapsedListeners]) {
    try {
      callback(data);
    } catch (err) {
      console.error('[collapsed]', err);
    }
  }
});

ipcRenderer.on('overlay:visible', (_event, data) => {
  for (const callback of [...overlayListeners]) {
    try {
      callback(data);
    } catch (err) {
      console.error('[overlay]', err);
    }
  }
});

ipcRenderer.on('auto-scan:state', (_event, data) => dispatchAll(autoScanStateListeners, data));
ipcRenderer.on('auto-scan:result', (_event, data) => dispatchAll(autoScanResultListeners, data));
ipcRenderer.on('update_available', (_event, data) => dispatchAll(updateListeners.available, data));
ipcRenderer.on('update_progress', (_event, data) => dispatchAll(updateListeners.progress, data));
ipcRenderer.on('update_error', (_event, data) => dispatchAll(updateListeners.error, data));
/* ===== 0.9.46: отдельное окно «Магазин Voxly» =============================
   Отдельный мост shopAPI — оверлейный chatAPI не меняется. Сокет здесь
   ПОДКЛЮЧАЕТСЯ (без него activate_trader / referral_status недоступны), но
   auth собирает главный процесс и отдаёт его через shop:bootstrap, чтобы
   HWID/ник совпадали с основным окном. */
const shopTraderListeners = new Set();
const shopReferralListeners = new Set();

const shopReady = (async () => {
  const bootstrap = await ipcRenderer.invoke('shop:bootstrap');
  const auth = (bootstrap && bootstrap.auth) || {};
  ensureSocket(auth).connect();
  return auth;
})();

/* 0.9.63: гибридный путь получения auth для витрины.
   1) shop:bootstrap уже вернул непустой hwid → отдаём сразу, 0 мс.
   2) auth пуст → ждём shop:sync от главного окна, резолвимся мгновенно на
      первом непустом hwid, максимум SHOP_AUTH_WAIT_MS.
   3) истёк таймаут → фолбэк localHwid() с ГРОМКИМ предупреждением: молчаливый
      фолбэк опасен, при чужом HWID пользователь снова увидит «Баланс: 0 VC»
      и не поймёт почему.
   Раньше (0.9.62) при пустом auth был только повторный bootstrap — если main
   ещё не получил sync, оба вызова возвращали {} и профиль читался как гость. */
const SHOP_AUTH_WAIT_MS = 1800;

function waitForShopSync(timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (auth) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ipcRenderer.removeListener('shop:sync-auth', onSync);
      resolve(auth || null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    if (timer.unref) timer.unref();
    const onSync = (_event, auth) => {
      if (shopAuthUsable(auth)) finish(auth);
    };
    ipcRenderer.on('shop:sync-auth', onSync);
  });
}

// 0.9.62: HWID устройства главного процесса. Тот же алгоритм, что в app.js
// (`getHwid`) и в main.js — им подписан auth сокета. Нужен как фолбэк, когда
// main ещё не получил shop:sync (окно магазина открыли раньше первого join).
function localHwid() {
  const raw = `${os.hostname()}|${os.userInfo().username}|roblox-chat-overlay`;
  return require('crypto').createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

// 0.9.62: bootstrap повторяется, если main на момент открытия окна ещё не знал
// auth (activeAuth пуст). Раньше ready() навсегда возвращал {} и клиент читал
// профиль как гость: баланс 0 VC, все лоты «Купить», купленные эффекты молчат.
function shopAuthUsable(auth) {
  return Boolean(auth && (auth.hwid || auth.username));
}

contextBridge.exposeInMainWorld('shopAPI', {
  getState: () => ipcRenderer.invoke('shop:get-state'),
  // 0.9.50: auth (HWID/ник) для серверной идентичности VoxCoin.
  ready: async () => {
    // 1) 0.9.63: bootstrap уже знает hwid → отдаём без задержки.
    let auth = await shopReady;
    if (shopAuthUsable(auth)) return auth;
    try {
      const again = await ipcRenderer.invoke('shop:bootstrap');
      const next = (again && again.auth) || {};
      if (shopAuthUsable(next)) return next;
    } catch (err) {
      console.error('[shop:bootstrap:retry]', err);
    }
    // 2) 0.9.63: ждём shop:sync от главного окна — резолв на первом непустом
    //    hwid, но не дольше SHOP_AUTH_WAIT_MS.
    const synced = await waitForShopSync(SHOP_AUTH_WAIT_MS);
    if (shopAuthUsable(synced)) {
      auth = { ...(auth || {}), ...synced };
      return auth;
    }
    // 3) 0.9.63: таймаут — только теперь фолбэк, и обязательно громко.
    console.warn('[shop:auth] sync timeout, fallback to localHwid');
    const fallback = { hwid: localHwid(), userId: '', username: '' };
    auth = { ...(auth || {}), ...fallback };
    return auth;
  },
  close: () => ipcRenderer.send('shop:close'),
  getServerUrl: () => SERVER_URL,
  activateTrader: async (payload) => {
    await shopReady;
    return emitWithAck('activate_trader', payload);
  },
  applyReferral: async (payload) => {
    await shopReady;
    const hwid = (socket && socket.auth && socket.auth.hwid) || '';
    try {
      const response = await fetch(`${SERVER_URL}/api/referral/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'tuna-skip-browser-warning': '1' },
        body: JSON.stringify({ hwid, code: payload && payload.code })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) {
        return { ok: false, code: body.code || 'REJECTED', reason: body.reason || 'Код не принят.' };
      }
      return { ok: true, status: body.status || null };
    } catch (err) {
      return { ok: false, code: 'NETWORK', reason: 'Ошибка связи с сервером.' };
    }
  },
  onTraderStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    shopTraderListeners.add(callback);
    return () => shopTraderListeners.delete(callback);
  },
  onReferralStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    shopReferralListeners.add(callback);
    return () => shopReferralListeners.delete(callback);
  }
});

ipcRenderer.on('shop:trader-status', (_event, status) => {
  for (const callback of [...shopTraderListeners]) {
    try { callback(status); } catch (err) { console.error('[shop:trader]', err); }
  }
});

ipcRenderer.on('shop:referral-status', (_event, status) => {
  for (const callback of [...shopReferralListeners]) {
    try { callback(status); } catch (err) { console.error('[shop:referral]', err); }
  }
});
