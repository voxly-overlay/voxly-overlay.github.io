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
  'referral_progress'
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
    instance.connect();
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
    if (!socketListeners.has(event)) throw new Error(`Unknown socket event: ${event}`);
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