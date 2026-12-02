'use strict';

// ============================================================================
// Voxly Server Admin — main process.
// Поднимает server/server.js как дочерний процесс без консольного окна
// (windowsHide: true), держит кольцевой буфер логов, управляет окном и треем.
// ============================================================================

const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');

// single instance: второй запуск показывает окно вместо второго сервера
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const APP_TITLE = 'Voxly Server Admin';
const PORT = Number(process.env.PORT || 3000);
const LOG_LIMIT = 500;
const HEALTH_TIMEOUT_MS = 1500;
const STOP_TIMEOUT_MS = 6000;

// --- Пути -------------------------------------------------------------------
// В portable-сборке resources живут в app.asar; серверная папка проекта лежит
// рядом с exe (Voxly-Server-Admin.exe → <project>/server). В dev — на уровень выше.
function resolveProjectRoot() {
  const candidates = [];
  if (process.env.VOXLY_PROJECT_ROOT) candidates.push(process.env.VOXLY_PROJECT_ROOT);
  // portable exe: .../<project>/Voxly-Server-Admin.exe
  if (process.env.PORTABLE_EXECUTABLE_DIR) candidates.push(process.env.PORTABLE_EXECUTABLE_DIR);
  candidates.push(path.dirname(process.execPath));
  // dev: <project>/server-admin/main.js
  candidates.push(path.resolve(__dirname, '..'));
  candidates.push(path.resolve(__dirname, '..', '..'));
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'server', 'server.js'))) return dir;
  }
  return candidates[candidates.length - 1];
}

const PROJECT_ROOT = resolveProjectRoot();
const SERVER_DIR = path.join(PROJECT_ROOT, 'server');
const SERVER_ENTRY = path.join(SERVER_DIR, 'server.js');
const ICON_ICO = path.join(__dirname, 'assets', 'app.ico');
const TRAY_PNG = path.join(__dirname, 'assets', 'tray.png');

// --- Кольцевой буфер логов --------------------------------------------------
const logBuffer = []; // { t, stream, line }

function pushLog(stream, text) {
  const raw = String(text || '');
  if (!raw) return;
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const entry = { t: Date.now(), stream, line };
    logBuffer.push(entry);
    if (logBuffer.length > LOG_LIMIT) logBuffer.splice(0, logBuffer.length - LOG_LIMIT);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('server:log', entry);
  }
}

// --- Проверка порта и здоровья сервера --------------------------------------
function probeHttp(url, timeoutMs = HEALTH_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), timeoutMs);
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        let body = null;
        try {
          body = await res.json();
        } catch (_) {
          body = null;
        }
        done({ status: res.status, body });
      })
      .catch(() => done(null))
      .finally(() => clearTimeout(abortTimer));
  });
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(700);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}

// --- Состояние --------------------------------------------------------------
const state = {
  mode: 'starting', // 'managed' | 'external' | 'stopped' | 'starting' | 'stopping'
  pid: null,
  startedAt: null,
  adminUrl: `http://localhost:${PORT}/admin`,
  chatUrl: `http://localhost:${PORT}`,
  restarts: 0,
  lastError: '',
  desktopToken: '',
  version: '',
  jobs: null
};
function publicState() {
  return {
    mode: state.mode,
    pid: state.pid,
    startedAt: state.startedAt,
    uptimeSec: state.startedAt ? Math.round((Date.now() - state.startedAt) / 1000) : 0,
    adminUrl: state.adminUrl,
    chatUrl: state.chatUrl,
    restarts: state.restarts,
    lastError: state.lastError,
    desktopToken: state.desktopToken,
    projectRoot: PROJECT_ROOT,
    port: PORT,
    jobs: state.jobs
  };
}

function broadcastStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('server:status', publicState());
  refreshTrayMenu();
}

// --- Управление дочерним сервером -------------------------------------------
let child = null;
let stopping = false;
let restartQueued = false;

function spawnServer() {
  if (!fs.existsSync(SERVER_ENTRY)) {
    state.mode = 'stopped';
    state.lastError = `Не найден ${SERVER_ENTRY}`;
    pushLog('stderr', `[admin] ${state.lastError}`);
    broadcastStatus();
    return;
  }

  state.desktopToken = crypto.randomBytes(24).toString('hex');
  state.mode = 'starting';
  state.lastError = '';
  broadcastStatus();
  pushLog('stdout', `[admin] запуск ${SERVER_ENTRY} (port ${PORT})`);

  child = spawn(process.env.VOXLY_NODE || 'node', ['server.js'], {
    cwd: SERVER_DIR,
    windowsHide: true,
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(PORT),
      ADMIN_DESKTOP_TOKEN: state.desktopToken,
      VOXLY_MANAGED: '1'
    }
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => pushLog('stdout', chunk));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => pushLog('stderr', chunk));

  child.on('error', (err) => {
    state.lastError = `Не удалось запустить node: ${err.message}`;
    pushLog('stderr', `[admin] ${state.lastError}`);
    state.mode = 'stopped';
    broadcastStatus();
  });

  child.on('exit', async (code, signal) => {
    const wasManaged = child;
    child = null;
    pushLog('stdout', `[admin] сервер завершён (code ${code}, signal ${signal || '—'})`);
    state.pid = null;

    // Перезапуск: сначала проверяем очередь — иначе SIGTERM от stopServer()
    // съедает рестарт и сервер остаётся остановленным.
    if (restartQueued) {
      restartQueued = false;
      stopping = false;
      state.restarts += 1;
      spawnServer();
      return;
    }

    if (stopping) {
      state.mode = 'stopped';
      state.startedAt = null;
      broadcastStatus();
      return;
    }

    // Если порт снова занят — вероятно, сервер подхватил другой процесс.
    if (await isPortOpen(PORT)) {
      state.mode = 'external';
      state.startedAt = null;
      broadcastStatus();
      return;
    }

    // Внезапное падение — мягкий автоперезапуск с задержкой.
    if (wasManaged && code !== 0) {
      state.lastError = `Сервер упал (code ${code}). Перезапуск через 3 с…`;
      state.mode = 'starting';
      broadcastStatus();
      setTimeout(() => {
        if (!stopping && !child) {
          state.restarts += 1;
          spawnServer();
        }
      }, 3000);
      return;
    }

    state.mode = 'stopped';
    state.startedAt = null;
    broadcastStatus();
  });

  state.pid = child.pid || null;
  state.mode = 'managed';
  state.startedAt = Date.now();
  broadcastStatus();
}

async function stopServer() {
  if (!child) {
    if (await isPortOpen(PORT)) {
      state.mode = 'external';
      state.lastError = 'Сервер запущен вне приложения — остановите его вручную.';
      broadcastStatus();
    }
    return { ok: false, reason: 'not_managed' };
  }
  stopping = true;
  state.mode = 'stopping';
  broadcastStatus();

  const current = child;
  return new Promise((resolve) => {
    let finished = false;
    let hardKill = null;
    const finish = (ok) => {
      if (finished) return;
      finished = true;
      if (hardKill) clearTimeout(hardKill);
      stopping = false;
      resolve({ ok });
    };
    hardKill = setTimeout(() => {
      try {
        if (current && current.pid) {
          spawn('taskkill', ['/PID', String(current.pid), '/T', '/F'], { windowsHide: true });
        }
      } catch (err) {
        pushLog('stderr', `[admin] taskkill: ${err.message}`);
      }
      finish(true);
    }, STOP_TIMEOUT_MS);
    try {
      current.kill();
    } catch (err) {
      pushLog('stderr', `[admin] kill: ${err.message}`);
      finish(false);
    }
  });
}

async function startOrAttach() {
  if (child) return { ok: true, mode: 'managed' };
  if (await isPortOpen(PORT)) {
    const health = await probeHttp(`${state.chatUrl}/api/version`);
    state.mode = 'external';
    state.startedAt = null;
    state.version = health && health.body && health.body.version ? health.body.version : '';
    state.desktopToken = '';
    pushLog('stdout', `[admin] порт ${PORT} уже занят — подключаюсь к работающему серверу`);
    broadcastStatus();
    return { ok: true, mode: 'external' };
  }
  spawnServer();
  return { ok: true, mode: 'managed' };
}

async function restartServer() {
  pushLog('stdout', '[admin] мягкий перезапуск сервера');
  if (child) {
    restartQueued = true;
    await stopServer();
    return { ok: true };
  }
  return startOrAttach();
}

// --- Иконки -----------------------------------------------------------------
function loadIcon() {
  if (fs.existsSync(ICON_ICO)) {
    const img = nativeImage.createFromPath(ICON_ICO);
    if (!img.isEmpty()) return img;
  }
  const fallback = nativeImage.createFromPath(path.join(__dirname, '..', 'client', 'assets', 'icon.png'));
  return fallback.isEmpty() ? undefined : fallback;
}

// --- Окно и трей ------------------------------------------------------------
let mainWindow = null;
let tray = null;
let quitting = false;

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: APP_TITLE,
    icon: loadIcon(),
    backgroundColor: '#0f1117',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true,
      webviewTag: true
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Крестик = свернуть в трей, сервер продолжает работать.
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow.hide();
    notifyTrayMinimized();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Диагностика гостевого webview: ошибки загрузки и консоль попадают в лог.
  mainWindow.webContents.on('did-attach-webview', (_e, guest) => {
    guest.on('did-fail-load', (_ev, code, desc, url) => {
      pushLog('stderr', `[webview] fail ${code} ${desc} ${url}`);
    });
    guest.on('console-message', (_ev, level, message, line, sourceId) => {
      if (level >= 2) pushLog('stderr', `[webview] ${message} (${sourceId}:${line})`);
    });
    guest.on('preload-error', (_ev, preloadPath, error) => {
      pushLog('stderr', `[webview] preload ${preloadPath}: ${error && error.message}`);
    });
  });

  // Внешние ссылки — только в системный браузер.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return mainWindow;
}

function notifyTrayMinimized() {
  if (tray && process.platform === 'win32') {
    try {
      tray.displayBalloon({
        title: APP_TITLE,
        content: 'Окно свёрнуто в трей. Сервер продолжает работать.',
        iconType: 'info'
      });
    } catch (_) {
      // displayBalloon поддержан не на всех сборках Windows — молча пропускаем.
    }
  }
}

function refreshTrayMenu() {
  if (!tray) return;
  const statusLabel = {
    managed: `Сервер работает :${PORT}`,
    external: `Сервер :${PORT} (внешний)`,
    starting: 'Сервер запускается…',
    stopping: 'Сервер останавливается…',
    stopped: 'Сервер остановлен'
  }[state.mode] || state.mode;

  tray.setToolTip(`${APP_TITLE} — ${statusLabel}`);
  const menu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    { label: 'Открыть окно', click: () => { createWindow(); mainWindow.show(); } },
    { label: 'Открыть админку в браузере', click: () => shell.openExternal(state.adminUrl) },
    { label: 'Перезапустить сервер', click: () => restartServer().catch(() => {}) },
    {
      label: state.mode === 'managed' || state.mode === 'starting' ? 'Остановить сервер' : 'Запустить сервер',
      click: async () => {
        if (state.mode === 'managed' || state.mode === 'starting') await stopServer();
        else await startOrAttach();
      }
    },
    { type: 'separator' },
    {
      label: 'Выход (остановить сервер)',
      click: async () => {
        quitting = true;
        await stopServer().catch(() => {});
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const iconPath = fs.existsSync(TRAY_PNG) ? TRAY_PNG : (fs.existsSync(ICON_ICO) ? ICON_ICO : null);
  const image = iconPath ? nativeImage.createFromPath(iconPath) : loadIcon();
  tray = new Tray(image && !image.isEmpty() ? image : nativeImage.createEmpty());
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else if (mainWindow.isVisible()) mainWindow.hide();
    else { mainWindow.show(); mainWindow.focus(); }
  });
  tray.on('double-click', () => { createWindow(); mainWindow.show(); mainWindow.focus(); });
  refreshTrayMenu();
}

// --- IPC --------------------------------------------------------------------
ipcMain.handle('server:action', async (_event, action) => {
  try {
    switch (action) {
      case 'start':
        return await startOrAttach();
      case 'stop':
        return await stopServer();
      case 'restart':
        return await restartServer();
      default:
        return { ok: false, reason: 'unknown_action' };
    }
  } catch (err) {
    pushLog('stderr', `[admin] action ${action}: ${err.message}`);
    return { ok: false, reason: err.message };
  }
});

// Метрики для шапки (онлайн игроков, открытые жалобы). Нужна админ-сессия,
// поэтому токен обменивается на серверную сессию один раз и кэшируется.
let sessionCache = { token: '', expiresAt: 0 };

async function adminSession() {
  if (!state.desktopToken) return '';
  if (sessionCache.token && sessionCache.expiresAt > Date.now() + 60000) return sessionCache.token;
  const res = await probeHttp(`${state.chatUrl}/api/admin/desktop`, 1200);
  if (!res || !res.body || !res.body.desktopTokenEnabled) return '';
  try {
    const login = await fetch(`${state.chatUrl}/api/admin/desktop-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desktopToken: state.desktopToken }),
      signal: AbortSignal.timeout(2000)
    });
    const payload = await login.json();
    if (!login.ok || !payload.ok) return '';
    sessionCache = { token: payload.token, expiresAt: Date.now() + 11 * 60 * 60 * 1000 };
    return payload.token;
  } catch (_) {
    return '';
  }
}

async function fetchMetrics() {
  const token = await adminSession();
  if (!token) return null;
  try {
    const res = await fetch(`${state.chatUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000)
    });
    if (!res.ok) return null;
    const body = await res.json();
    return { online: Number(body.online) || 0, openReports: Number(body.openReports) || 0 };
  } catch (_) {
    return null;
  }
}

ipcMain.handle('server:state', async () => {
  const [health, metrics] = await Promise.all([
    probeHttp(`${state.chatUrl}/api/version`, 1200),
    fetchMetrics().catch(() => null)
  ]);
  const online = Boolean(health);
  const version = health && health.body && health.body.version ? health.body.version : state.version;
  state.jobs = metrics;
  return { ...publicState(), online, version, jobs: metrics };
});

ipcMain.handle('server:logs', async () => logBuffer.slice());
ipcMain.handle('server:clear-logs', async () => {
  logBuffer.length = 0;
  return { ok: true };
});

ipcMain.handle('app:open-admin', async () => {
  await shell.openExternal(state.adminUrl);
  return { ok: true };
});

ipcMain.handle('app:open-admin-window', async () => {
  createWindow();
  return { ok: true };
});

ipcMain.handle('app:minimize-to-tray', async () => {
  if (mainWindow) mainWindow.close(); // close → перехват → hide
  return { ok: true };
});

ipcMain.handle('app:quit', async () => {
  quitting = true;
  await stopServer().catch(() => {});
  app.quit();
  return { ok: true };
});

// --- Жизненный цикл приложения ----------------------------------------------
app.on('second-instance', () => {
  createWindow();
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  app.setAppUserModelId('ru.voxly.serveradmin');
  createTray();
  createWindow();
  await startOrAttach();
});

app.on('window-all-closed', () => {
  // Приложение живёт в трее — не выходим.
});

app.on('before-quit', async (event) => {
  if (quitting) return;
  quitting = true;
  if (child) {
    event.preventDefault();
    await stopServer().catch(() => {});
    app.quit();
  }
});

process.on('uncaughtException', (err) => {
  pushLog('stderr', `[admin] uncaught: ${err && err.stack ? err.stack : err}`);
});