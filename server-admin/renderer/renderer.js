'use strict';

// ============================================================================
// Voxly Server Admin — renderer (окно приложения).
// Управляет webview с /admin, статусом сервера, логами и действиями.
// ============================================================================

const api = window.voxlyAdmin;
const ipc = {
  invoke: (channel, payload) => api[mapChannel(channel)](payload)
};

function mapChannel(channel) {
  return {
    'server:action': 'serverAction',
    'server:state': 'getState',
    'server:logs': 'getLogs',
    'server:clear-logs': 'clearLogs',
    'app:open-admin': 'openAdminInBrowser',
    'app:quit': 'quit'
  }[channel];
}

// --- DOM --------------------------------------------------------------------
const els = {
  statusDot: document.getElementById('statusDot'),
  statusLabel: document.getElementById('statusLabel'),
  statusMeta: document.getElementById('statusMeta'),
  metricOnline: document.getElementById('metricOnline'),
  metricReports: document.getElementById('metricReports'),
  metricUptime: document.getElementById('metricUptime'),
  btnToggle: document.getElementById('btnToggle'),
  btnRestart: document.getElementById('btnRestart'),
  btnLogs: document.getElementById('btnLogs'),
  btnBrowser: document.getElementById('btnBrowser'),
  btnQuit: document.getElementById('btnQuit'),
  webview: document.getElementById('adminView'),
  frameLoading: document.getElementById('frameLoading'),
  frameError: document.getElementById('frameError'),
  frameErrorText: document.getElementById('frameErrorText'),
  btnRetryFrame: document.getElementById('btnRetryFrame'),
  logPanel: document.getElementById('logPanel'),
  logBody: document.getElementById('logBody'),
  logCount: document.getElementById('logCount'),
  btnClearLogs: document.getElementById('btnClearLogs'),
  btnHideLogs: document.getElementById('btnHideLogs')
};

let adminUrl = 'http://localhost:3000/admin';
let stateTimer = null;
let logsCollapsed = false;
let active = true;

// --- status -----------------------------------------------------------------
function setStatus({ mode, pid, uptimeSec, lastError, desktopToken, port, jobs }) {
  const dot = els.statusDot;
  const label = els.statusLabel;
  const meta = els.statusMeta;
  const btn = els.btnToggle;
  const metrics = [els.metricOnline, els.metricReports, els.metricUptime];

  switch (mode) {
    case 'managed':
      dot.className = 'dot ok';
      label.textContent = `Сервер работает :${port}`;
      meta.textContent = `PID ${pid} · аптайм ${formatUptime(uptimeSec)}`;
      btn.textContent = 'Остановить';
      btn.className = 'btn';
      break;
    case 'external':
      dot.className = 'dot warn';
      label.textContent = `Сервер :${port} (внешний)`;
      meta.textContent = 'Запущен вне приложения';
      btn.textContent = 'Отключиться';
      btn.className = 'btn';
      break;
    case 'starting':
      dot.className = 'dot warn';
      label.textContent = 'Запуск сервера…';
      meta.textContent = lastError || '';
      btn.textContent = 'Остановить';
      btn.disabled = true;
      break;
    case 'stopping':
      dot.className = 'dot warn';
      label.textContent = 'Остановка…';
      meta.textContent = '';
      btn.disabled = true;
      break;
    default:
      dot.className = 'dot bad';
      label.textContent = 'Сервер остановлен';
      meta.textContent = lastError || '';
      btn.textContent = 'Запустить';
      btn.disabled = false;
  }
  metrics[0].textContent = String(jobs && jobs.online != null ? jobs.online : 0);
  metrics[1].textContent = String(jobs && jobs.openReports != null ? jobs.openReports : 0);
  metrics[2].textContent = mode === 'managed' || mode === 'external' ? formatUptime(uptimeSec) : '—';
}

function formatUptime(s) {
  s = Number(s) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}ч ${m}м ${sec}с`;
  if (m) return `${m}м ${sec}с`;
  return `${sec}с`;
}

// --- webview + desktop-токен -----------------------------------------------
let desktopToken = '';

// Токен должны успеть вписать ДО того, как admin.js выполнит свой init(),
// поэтому подмена идёт по 'dom-ready' через preload-скрипт webview, а не
// через executeJavaScript после загрузки.
function injectToken() {
  if (!desktopToken || !els.webview || els.webview.getWebContentsId === undefined) return;
  els.webview.executeJavaScript(
    `window.voxlyDesktopToken = ${JSON.stringify(desktopToken)};` +
    'window.dispatchEvent(new CustomEvent("voxly:desktop-token", { detail: window.voxlyDesktopToken }));',
    true
  ).catch(() => {});
}

function loadAdmin() {
els.frameLoading.hidden = false;
els.frameError.hidden = true;
try {
els.webview.setAttribute('src', adminUrl);
  } catch (err) {
    showFrameError(`Не удалось открыть ${adminUrl}: ${err.message}`);
  }
}

els.webview.addEventListener('did-finish-load', () => {
  els.frameLoading.hidden = true;
  els.frameError.hidden = true;
  injectToken();
});

els.webview.addEventListener('did-fail-load', (event) => {
  // -3 = ERR_ABORTED (нормальный прерываемый переход), его игнорируем.
  if (event.errorCode === -3) return;
  showFrameError(`Сервер не отвечает по адресу ${adminUrl}. Запустите сервер и нажмите «Повторить».`);
});

els.webview.addEventListener('dom-ready', () => {
  els.frameLoading.hidden = true;
  injectToken();
});

function showFrameError(text) {
  els.frameErrorText.textContent = text;
  els.frameError.hidden = false;
  els.frameLoading.hidden = true;
}

els.btnRetryFrame.addEventListener('click', () => {
  const current = els.webview.getAttribute('src');
  els.webview.setAttribute('src', 'about:blank');
  setTimeout(() => {
    els.webview.setAttribute('src', current || adminUrl);
    loadAdmin();
  }, 150);
});

// --- логи ------------------------------------------------------------------
let pendingLogs = [];

function appendLogs(entries) {
  pendingLogs.push(...entries);
  if (pendingLogs.length > 200) pendingLogs.splice(0, pendingLogs.length - 200);
  renderLogs();
}

function renderLogs() {
  const html = pendingLogs.map((e) => {
    const time = new Date(e.t).toLocaleTimeString('ru-RU', { hour12: false });
    const cls = e.stream === 'stderr' ? 'err' : '';
    return `<div class="log-line ${cls}"><span class="log-time">[${time}]</span> ${escapeHtml(e.line)}</div>`;
  }).join('');
  els.logBody.innerHTML = html;
  els.logBody.scrollTop = els.logBody.scrollHeight;
  els.logCount.textContent = pendingLogs.length + ' строк';
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

els.btnClearLogs.addEventListener('click', () => {
  pendingLogs = [];
  renderLogs();
  ipc.invoke('server:clear-logs').catch(() => {});
});

els.btnHideLogs.addEventListener('click', () => {
  logsCollapsed = true;
  els.logPanel.hidden = true;
});

// --- действия ---------------------------------------------------------------
els.btnToggle.addEventListener('click', async () => {
  els.btnToggle.disabled = true;
  try {
    const res = await ipc.invoke('server:action',
      els.btnToggle.textContent.startsWith('Останови') || els.btnToggle.textContent === 'Отключиться' ? 'stop' : 'start');
    setStatus(res);
  } catch (err) {
    console.error(err);
  } finally {
    els.btnToggle.disabled = false;
  }
});

els.btnRestart.addEventListener('click', async () => {
  els.btnRestart.disabled = true;
  try {
    await ipc.invoke('server:action', 'restart');
  } catch (err) {
    console.error(err);
  } finally {
    els.btnRestart.disabled = false;
  }
});

els.btnLogs.addEventListener('click', () => {
  els.logPanel.hidden = !els.logPanel.hidden;
  if (!els.logPanel.hidden) {
    ipc.invoke('server:logs').then((entries) => {
      pendingLogs = entries || [];
      renderLogs();
    }).catch(() => {});
  }
});

els.btnBrowser.addEventListener('click', async () => {
  await ipc.invoke('app:open-admin').catch(() => {});
});

els.btnQuit.addEventListener('click', async () => {
  active = false;
  clearInterval(stateTimer);
  await ipc.invoke('app:quit').catch(() => {});
});

// --- статус ----------------------------------------------------------------
async function pollStatus() {
  try {
    const res = await ipc.invoke('server:state');
    desktopToken = res.desktopToken || '';
    setStatus(res);
  } catch (err) {
    console.error('[admin] pollStatus:', err.message);
  }
}

function startPoll() {
  pollStatus();
  stateTimer = setInterval(pollStatus, 3000);
}

// IPC события от main
api.onLog((entry) => {
  appendLogs([entry]);
});

api.onStatus((st) => {
  setStatus(st);
});

// --- старт ----------------------------------------------------------------
// Скрипт подключён в конце <body>, поэтому DOMContentLoaded к этому моменту
// может быть уже отработан — проверяем readyState, иначе webview остаётся
// на about:blank (белая пустота вместо админки).
async function boot() {
  // Токен нужен ДО первой навигации: admin.js читает его в init().
  try {
    await pollStatus();
  } catch (_) {
    // сервер может быть ещё недоступен — грузим страницу как есть
  }
  loadAdmin();
  startPoll();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pollStatus();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
