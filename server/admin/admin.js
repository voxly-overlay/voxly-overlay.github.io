'use strict';

/* ===== J.A.R.V.I.S admin client ========================================== */

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'voxly:admin-token';
const POLL_MS = 8000;
const HEATMAP_DAYS = 7;
const HEATMAP_HOURS = 24;

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  keys: [],
  stats: null,
  updates: null,
  referrals: null,
  reports: [],
  vc: { codes: [], users: [], catalog: null, ledger: [], filter: 'all', sort: 'active', total: 0, heatmap: null },
  promoCodes: [],
  generated: [],
  query: '',
  pollTimer: null,
  refreshing: false,
  lastSignature: '',
  desktopToken: '',
  desktopAttempted: false,
  activeTab: 'players',
  audioOn: false,
  audioCtx: null,
  reactorHum: null,
  ws: null,
  wsConnected: false,
  wsRetry: 0,
  wsRetryTimer: null,
  cmdItems: [],
  cmdIndex: 0
};

/* ===== Helpers ============================================================ */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pad2(value) { return String(value).padStart(2, '0'); }

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size <= 0) return '—';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
  return (size / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return pad2(date.getDate()) + '.' + pad2(date.getMonth() + 1) + '.' + String(date.getFullYear()).slice(2);
}

function formatTime(ts) {
  if (!ts) return '—';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return pad2(date.getDate()) + '.' + pad2(date.getMonth() + 1) + '.' + String(date.getFullYear()).slice(2) +
    ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

function statusInfo(record) {
  if (record.status === 'revoked') return { cls: 'revoked', label: 'Отозван' };
  if (record.status === 'new') return { cls: 'new', label: 'Новый' };
  if (record.status === 'expired') return { cls: 'expired', label: 'Истёк' };
  return { cls: 'active', label: 'Активен до ' + formatDate(record.expiresAt) };
}

/* ===== Toast stack ======================================================= */

function showToast(text) {
  const host = $('toast');
  if (!host) return;
  const node = el('div', 'toast');
  node.textContent = text;
  host.hidden = false;
  host.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => { node.remove(); if (!host.children.length) host.hidden = true; }, 280);
  }, 2600);
}

/* ===== Clipboard ========================================================= */

function copyViaTextarea(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.left = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  let copied = false;
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch (err) { console.error('[admin:copy]', err); }
  finally { area.remove(); }
  return copied;
}

async function copyText(text) {
  if (copyViaTextarea(text)) return true;
  try { await navigator.clipboard.writeText(text); return true; }
  catch (err) { console.error('[admin:clipboard]', err); return false; }
}

function flashCopied(button, restoreLabel) {
  if (!button) return;
  const original = restoreLabel || button.textContent;
  button.textContent = 'Copied ✓';
  button.classList.add('copied');
  button.disabled = true;
  setTimeout(() => {
    button.textContent = original;
    button.classList.remove('copied');
    button.disabled = false;
  }, 1500);
}

/* ===== Confetti sparks =================================================== */

function sparksFrom(x, y, count) {
  const total = count || 30;
  for (let i = 0; i < total; i += 1) {
    const spark = document.createElement('div');
    const isGold = i % 2 === 0;
    spark.style.cssText = [
      'position:fixed',
      'left:' + x + 'px',
      'top:' + y + 'px',
      'width:' + (2 + Math.random() * 4) + 'px',
      'height:' + (2 + Math.random() * 4) + 'px',
      'border-radius:50%',
      'background:' + (isGold ? 'var(--gold)' : 'var(--cyan)'),
      'box-shadow:0 0 8px ' + (isGold ? 'var(--gold)' : 'var(--cyan)'),
      'pointer-events:none',
      'z-index:9999'
    ].join(';');
    document.body.appendChild(spark);
    const angle = Math.random() * Math.PI * 2;
    const dist = 40 + Math.random() * 130;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - 30;
    const anim = spark.animate([
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(0)', opacity: 0 }
    ], { duration: 550 + Math.random() * 550, easing: 'cubic-bezier(0.2,0.8,0.3,1)' });
    anim.onfinish = () => spark.remove();
    setTimeout(() => spark.remove(), 1400);
  }
}

function sparksAtElement(target) {
  if (!target || !target.getBoundingClientRect) return;
  const rect = target.getBoundingClientRect();
  sparksFrom(rect.left + rect.width / 2, rect.top + rect.height / 2);
}

/* ===== Audio (WebAudio beeps + reactor hum) ============================== */

function audioCtx() {
  if (state.audioCtx) return state.audioCtx;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  state.audioCtx = new Ctor();
  return state.audioCtx;
}

function beep(freq, durationMs, type) {
  if (!state.audioOn) return;
  const ctx = audioCtx();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type || 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (durationMs || 90) / 1000);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + (durationMs || 90) / 1000 + 0.02);
}

function bindHum() {
  if (!state.audioOn) return;
  const ctx = audioCtx();
  if (!ctx) return;
  if (state.reactorHum) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return;
  }
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  osc.type = 'sawtooth';
  osc.frequency.value = 55;
  filter.type = 'lowpass';
  filter.frequency.value = 180;
  gain.gain.value = 0.012;
  osc.connect(filter).connect(gain).connect(ctx.destination);
  osc.start();
  state.reactorHum = { osc: osc, gain: gain, filter: filter };
}

function unbindHum() {
  if (!state.reactorHum) return;
  try {
    state.reactorHum.osc.stop();
    state.reactorHum.osc.disconnect();
    state.reactorHum.gain.disconnect();
    state.reactorHum.filter.disconnect();
  } catch (err) { console.error('[admin:hum]', err); }
  state.reactorHum = null;
}

function toggleAudio(button, event) {
  state.audioOn = !state.audioOn;
  const label = $('tAudio');
  if (label) label.textContent = state.audioOn ? 'ON' : 'OFF';
  if (button) button.classList.toggle('t-audio-on', state.audioOn);
  if (state.audioOn) { bindHum(); beep(880, 80); }
  else unbindHum();
  if (event && event.clientX) sparksFrom(event.clientX, event.clientY, 14);
  if (navigator.vibrate) navigator.vibrate(10);
}

/* ===== API =============================================================== */

const REQUEST_TIMEOUT_MS = 8000;

async function api(path, options) {
  const opts = options || {};
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  if (state.desktopToken) headers['x-admin-desktop-token'] = state.desktopToken;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      signal: controller.signal,
      cache: 'no-store',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'Server timeout' : 'Server unreachable');
  } finally { clearTimeout(timer); }

  if (response.status === 401 && !opts.allowUnauthorized) {
    setToken('');
    showLogin('Session expired — sign in again.');
    throw new Error('unauthorized');
  }

  let payload = null;
  try { payload = await response.json(); } catch (_) { payload = null; }
  if (!response.ok) {
    const reason = (payload && payload.reason) || ('Request failed (' + response.status + ')');
    throw new Error(reason);
  }
  return payload;
}

/* ===== Auth ============================================================== */

function setToken(token) {
  state.token = token || '';
  if (state.token) sessionStorage.setItem(TOKEN_KEY, state.token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

function showLogin(message) {
  stopPolling();
  closeSocket();
  $('dashboard').hidden = true;
  const error = $('loginError');
  if (error) {
    if (message) { error.textContent = message; error.hidden = false; }
    else error.hidden = true;
  }
  const input = $('passwordInput');
  if (input) input.focus();
}

function showDashboard() {
  const login = $('loginView');
  if (login) login.hidden = true;
  $('dashboard').hidden = false;
  startPolling();
  connectSocket();
}

async function handleLogin(event) {
  event.preventDefault();
  const input = $('passwordInput');
  const password = input ? input.value : '';
  if (!password) return;
  const button = $('btnLogin');
  if (button) button.disabled = true;
  const error = $('loginError');
  if (error) error.hidden = true;
  try {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password })
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error((payload && payload.reason) || 'Wrong password.');
    setToken(payload.token);
    if (input) input.value = '';
    showDashboard();
    await refresh();
    await loadVoxCoin();
    beep(1200, 120);
  } catch (err) {
    if (error) { error.textContent = err.message; error.hidden = false; }
  } finally { if (button) button.disabled = false; }
}

async function handleLogout() {
  try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
  setToken('');
  showLogin('');
}
/* ===== KPI =============================================================== */

function tiltBind(card) {
  if (!card) return;
  card.addEventListener('mousemove', (event) => {
    const rect = card.getBoundingClientRect();
    const px = (event.clientX - rect.left) / rect.width - 0.5;
    const py = (event.clientY - rect.top) / rect.height - 0.5;
    card.style.transform = 'perspective(700px) rotateX(' + (-py * 7).toFixed(2) + 'deg) rotateY(' + (px * 7).toFixed(2) + 'deg) translateY(-2px)';
  });
  card.addEventListener('mouseleave', () => { card.style.transform = ''; });
}

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  const online = $('statOnline'); if (online) online.textContent = String(stats.online || 0);
  const traders = $('statTraders'); if (traders) traders.textContent = String(stats.activeTraders || 0);
  const openReports = $('statOpenReports'); if (openReports) openReports.textContent = String(stats.openReports || 0);
  const users = $('statUsers'); if (users) users.textContent = String(state.vc.users.length || 0);
  const arc = $('radarArcOnline');
  if (arc) {
    const pct = Math.max(0, Math.min(100, Number(stats.online) || 0));
    const dash = (pct / 100) * 100;
    arc.setAttribute('stroke-dasharray', dash.toFixed(1) + ' 100');
  }
}

/* ===== Heatmap 7x24 ====================================================== */

const HEAT_LABEL = 'Пн, Вт, Ср, Чт, Пт, Сб, Вс';

function emptyHeatmap() {
  const grid = [];
  for (let d = 0; d < HEATMAP_DAYS; d += 1) {
    const row = [];
    for (let h = 0; h < HEATMAP_HOURS; h += 1) row.push(0);
    grid.push(row);
  }
  return grid;
}

function normalizeHeatmap(source) {
  const grid = emptyHeatmap();
  if (!Array.isArray(source)) return grid;
  for (let d = 0; d < Math.min(HEATMAP_DAYS, source.length); d += 1) {
    const row = source[d];
    if (!Array.isArray(row)) continue;
    for (let h = 0; h < Math.min(HEATMAP_HOURS, row.length); h += 1) {
      grid[d][h] = Math.max(0, Number(row[h]) || 0);
    }
  }
  return grid;
}

function heatLevel(value, max) {
  if (!value) return '';
  if (max <= 0) return '';
  const ratio = value / max;
  if (ratio < 0.2) return 'l1';
  if (ratio < 0.45) return 'l2';
  if (ratio < 0.75) return 'l3';
  return 'l4';
}

function renderHeatmap() {
  const host = $('heatmap');
  if (!host) return;
  const grid = normalizeHeatmap(state.vc.heatmap);
  host.textContent = '';
  let max = 0;
  for (const row of grid) for (const value of row) if (value > max) max = value;

  const fragment = document.createDocumentFragment();
  const dayNames = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  for (let d = 0; d < HEATMAP_DAYS; d += 1) {
    for (let h = 0; h < HEATMAP_HOURS; h += 1) {
      const cell = el('div', 'heatmap-cell ' + heatLevel(grid[d][h], max));
      cell.title = dayNames[d] + ' ' + pad2(h) + ':00 — ' + grid[d][h] + ' соб.';
      fragment.appendChild(cell);
    }
  }
  host.appendChild(fragment);

  const legend = $('heatmapLegend');
  if (legend) {
    legend.textContent = '';
    legend.appendChild(el('span', '', 'меньше'));
    for (const cls of ['', 'l1', 'l2', 'l3', 'l4']) {
      const sw = el('span', 'swatch ' + cls);
      legend.appendChild(sw);
    }
    legend.appendChild(el('span', '', 'больше · пик ' + max));
  }

  const pill = $('heatmapPill');
  if (pill) pill.textContent = 'пик ' + max + ' / ' + HEATMAP_DAYS + 'д';
}

/* ===== Tab 2: keys ======================================================= */

function filteredKeys() {
  const query = String(state.query || '').trim().toLowerCase();
  if (!query) return state.keys;
  return state.keys.filter((record) => {
    const key = String(record.key || '').toLowerCase();
    const name = String(record.boundUsername || '').toLowerCase();
    const hwid = String(record.boundHwid || '').toLowerCase();
    return key.includes(query) || name.includes(query) || hwid.includes(query);
  });
}

function renderKeys() {
  const body = $('keysBody'); if (!body) return;
  const rows = filteredKeys();
  body.textContent = '';
  const empty = $('keysEmpty');
  if (!rows.length) {
    if (empty) {
      empty.hidden = false;
      empty.textContent = state.keys.length ? 'Ничего не найдено по запросу.' : 'Ключей пока нет — сгенерируйте первую партию.';
    }
    return;
  }
  if (empty) empty.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const record of rows) {
    const tr = document.createElement('tr');
    const keyTd = document.createElement('td');
    const keyCell = el('div', 'key-cell', record.key);
    const copyBtn = el('button', 'icon-btn', 'Копировать');
    copyBtn.type = 'button'; copyBtn.dataset.copy = record.key;
    keyCell.appendChild(copyBtn); keyTd.appendChild(keyCell); tr.appendChild(keyTd);
    const statusTd = document.createElement('td');
    const info = statusInfo(record);
    statusTd.appendChild(el('span', 'badge ' + info.cls, info.label)); tr.appendChild(statusTd);
    const nameTd = document.createElement('td');
    nameTd.textContent = record.boundUsername || '—';
    if (!record.boundUsername) nameTd.className = 'dim';
    tr.appendChild(nameTd);
    const hwidTd = document.createElement('td');
    const hwid = record.boundHwid || '';
    hwidTd.appendChild(el('span', 'mono', hwid ? hwid.slice(0, 12) + '…' : '—'));
    if (hwid) hwidTd.title = hwid;
    tr.appendChild(hwidTd);
    const expiryTd = document.createElement('td');
    if (record.status === 'active') expiryTd.textContent = record.daysLeft + ' дн. из ' + record.days;
    else { expiryTd.textContent = record.days + ' дн.'; expiryTd.className = 'dim'; }
    tr.appendChild(expiryTd);
    const actionTd = document.createElement('td');
    const revokeBtn = el('button', 't-btn t-btn-ghost-small', 'Отозвать');
    revokeBtn.type = 'button'; revokeBtn.dataset.revoke = record.key; revokeBtn.disabled = record.revoked === true;
    actionTd.appendChild(revokeBtn); tr.appendChild(actionTd);
    fragment.appendChild(tr);
  }
  body.appendChild(fragment);
}

function renderGenerated() {
  const panel = $('generatedPanel'); const list = $('generatedList');
  if (!panel || !list) return;
  list.textContent = '';
  if (!state.generated.length) { panel.hidden = true; return; }
  panel.hidden = false;
  const title = $('generatedTitle');
  if (title) title.textContent = 'Новые ключи (' + state.generated.length + ' шт.)';
  for (const record of state.generated) {
    const item = document.createElement('li');
    item.appendChild(el('span', '', record.key));
    const copyBtn = el('button', 'icon-btn', 'Копировать');
    copyBtn.type = 'button'; copyBtn.dataset.copy = record.key;
    item.appendChild(copyBtn); list.appendChild(item);
  }
}

/* ===== Reports =========================================================== */

const REPORT_STATUS_LABELS = {
  open: 'Открыта', warned: 'Предупреждён', muted: 'Мут выдан',
  banned: 'Забанен', rejected: 'Отклонена (ложная)', 'rejected-no-penalty': 'Отклонена (без штрафа)'
};

function renderReportRow(report) {
  const tr = document.createElement('tr');
  const timeTd = document.createElement('td'); timeTd.textContent = formatTime(report.at); timeTd.className = 'mono'; tr.appendChild(timeTd);
  const targetTd = document.createElement('td'); targetTd.textContent = report.target && report.target.username ? report.target.username : '—'; tr.appendChild(targetTd);
  const reporterTd = document.createElement('td'); reporterTd.textContent = report.reporter && report.reporter.username ? report.reporter.username : '—'; tr.appendChild(reporterTd);
  const statusTd = document.createElement('td');
  const infoCls = report.status === 'open' ? 'new' : 'expired';
  statusTd.appendChild(el('span', 'badge ' + infoCls, REPORT_STATUS_LABELS[report.status] || report.status)); tr.appendChild(statusTd);
  const reasonTd = document.createElement('td'); reasonTd.textContent = report.reason || '—'; tr.appendChild(reasonTd);
  const actionsTd = document.createElement('td');
  if (report.status === 'open') {
    const actions = el('div', 'row-actions');
    const mk = (label, action, cls) => {
      const btn = el('button', 't-btn t-btn-ghost-small ' + (cls || ''), label);
      btn.type = 'button'; btn.dataset.reportId = report.id; btn.dataset.action = action;
      return btn;
    };
    actions.appendChild(mk('Отклонить', 'reject', 'danger'));
    actions.appendChild(mk('Предупредить', 'warn', ''));
    actions.appendChild(mk('Мут 1ч', 'mute', ''));
    actions.appendChild(mk('Бан HWID + IP', 'ban', 'danger'));
    actionsTd.appendChild(actions);
  }
  tr.appendChild(actionsTd);
  return tr;
}

function renderReports() {
  const body = $('reportsBody'); if (!body) return;
  body.textContent = '';
  const rows = Array.isArray(state.reports) ? state.reports : [];
  const empty = $('reportsEmpty'); if (empty) empty.hidden = rows.length > 0;
  const pill = $('reportsPill');
  if (pill) {
    const openCount = rows.filter((r) => r.status === 'open').length;
    pill.textContent = 'открытых: ' + openCount;
  }
  for (const report of rows) body.appendChild(renderReportRow(report));
}

async function handleReportAction(button) {
  const id = button.dataset.reportId; const action = button.dataset.action;
  if (!id || !action) return;
  if (action === 'ban') { if (!window.confirm('Забанить игрока навсегда по HWID + IP?')) return; }
  if (action === 'reject') { if (!window.confirm('Отклонить жалобу как ложную?')) return; }
  const label = button.textContent; button.disabled = true; button.textContent = '…';
  try {
    const body = action === 'mute' ? { muteHours: 1 } : {};
    const result = await api('/api/admin/reports/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: body });
    let message = 'Готово';
    if (action === 'reject') message = 'Жалоба отклонена как ложная. Ложных у отправителя: ' + (result.reporterFalseCount || 0);
    if (action === 'warn') message = result.delivered ? 'Предупреждение отправлено.' : 'Жалоба закрыта (игрок офлайн).';
    if (action === 'mute') message = 'Выдан мут 1 ч.';
    if (action === 'ban') message = 'Игрок забанен по HWID + IP.';
    showToast(message); beep(720, 90); await refresh();
  } catch (err) { showToast(err.message); button.disabled = false; button.textContent = label; }
}

async function handleClearClosed() {
  if (!window.confirm('Удалить все закрытые жалобы? Открытые останутся.')) return;
  try {
    const result = await api('/api/admin/reports/clear-closed', { method: 'POST' });
    showToast('Удалено закрытых: ' + result.removed);
    sparksAtElement($('btnClearClosed'));
    await refresh();
  } catch (err) { showToast(err.message); }
}

/* ===== Referrals ========================================================= */

function renderReferrals() {
  const body = $('referralsBody'); if (!body) return;
  const data = state.referrals || { stats: {}, rows: [] };
  const stats = data.stats || {};
  const totals = $('referralPill');
  if (totals) totals.textContent = 'приглашено: ' + (stats.invited || 0) + ' · квалифицировано: ' + (stats.qualified || 0);
  body.textContent = '';
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const empty = $('referralsEmpty'); if (empty) empty.hidden = rows.length > 0;
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(el('td', 'mono', row.invitee || '—'));
    tr.appendChild(el('td', 'mono', row.inviter || '—'));
    tr.appendChild(el('td', 'mono', row.inviterCode || '—'));
    const minutes = Math.floor((Number(row.playSeconds) || 0) / 60);
    tr.appendChild(el('td', '', minutes + ' мин'));
    tr.appendChild(el('td', '', row.qualified ? 'Квалифицирован' : 'В игре'));
    body.appendChild(tr);
  }
}

/* ===== Updates =========================================================== */

function renderUpdates() {
  const info = state.updates;
  const version = $('updateVersion'); const file = $('updateFile'); const source = $('updateSource');
  if (!info) {
    if (version) version.textContent = '—';
    if (file) file.textContent = 'Данные об обновлениях недоступны.';
    if (source) source.textContent = '';
    return;
  }
  if (version) version.textContent = info.version ? 'v' + info.version : '—';
  if (file) {
    if (info.fileName) {
      file.textContent = info.fileName + ' · ' + formatBytes(info.size);
      file.title = info.updatedAt ? 'Файл от ' + new Date(info.updatedAt).toLocaleString('ru-RU') : info.fileName;
    } else { file.textContent = 'Файла пока нет.'; file.title = ''; }
  }
  if (source) source.textContent = info.source === 'latest.json' ? 'метаданные latest.json' : '';
}

/* ===== Catalog =========================================================== */

function renderCatalog() {
  const body = $('catalogBody'); if (!body || !state.vc.catalog) return;
  body.textContent = '';
  for (const item of state.vc.catalog.items || []) {
    const tr = document.createElement('tr');
    const nameTd = document.createElement('td'); nameTd.textContent = item.title; nameTd.title = item.id; tr.appendChild(nameTd);
    const priceCell = document.createElement('td');
    const price = document.createElement('input'); price.type = 'number'; price.min = '0'; price.step = '1';
    price.className = 'vc-inline-input vc-price'; price.value = String(item.priceVc); price.dataset.itemId = item.id;
    priceCell.appendChild(price); tr.appendChild(priceCell);
    const enabledCell = document.createElement('td');
    const enabled = document.createElement('input'); enabled.type = 'checkbox';
    enabled.checked = item.enabled !== false; enabled.dataset.itemId = item.id;
    enabledCell.appendChild(enabled); tr.appendChild(enabledCell);
    body.appendChild(tr);
  }
}

async function saveCatalog(event) {
  const badgeInput = $('shopBadge');
  const inputs = document.querySelectorAll('#catalogBody input[data-item-id]');
  const items = [];
  for (const input of inputs) {
    if (input.type === 'checkbox') continue;
    items.push({ id: input.dataset.itemId, priceVc: Number(input.value), enabled: true });
  }
  document.querySelectorAll('#catalogBody input[data-item-id][type="checkbox"]').forEach((checkbox) => {
    const item = items.find((candidate) => candidate.id === checkbox.dataset.itemId);
    if (item) item.enabled = checkbox.checked;
  });
  const result = await api('/api/admin/shop/catalog', {
    method: 'PUT',
    body: { items: items, display: { shopBadge: badgeInput ? badgeInput.value : '' } }
  });
  if (result && result.ok) {
    showToast('Витрина сохранена');
    sparksAtElement(event && event.target ? event.target : $('btnSaveCatalog'));
    beep(980, 110);
    await loadVoxCoin();
  } else showToast((result && result.reason) || 'Не удалось сохранить витрину');
}

/* ===== Ledger ============================================================ */

const LEDGER_LABELS = {
  code_redeemed: 'активация кода', purchase: 'покупка', codes_generated: 'генерация кодов',
  code_revoked: 'отзыв кода', code_deleted: 'удаление кода', admin_adjust: 'правка баланса',
  admin_vip: 'правка VIP', admin_upgrade: 'правка улучшения', nick_style: 'выбор стиля',
  catalog_update: 'правка витрины', user_created: 'новый профиль', user_restored: 'восстановлен'
};

function renderLedger() {
  const list = $('ledgerList'); if (!list) return;
  list.textContent = '';
  const entries = state.vc.ledger || [];
  const empty = $('ledgerEmpty'); if (empty) empty.hidden = entries.length > 0;
  for (const entry of entries) {
    const li = el('li', 'vc-ledger-item');
    const label = LEDGER_LABELS[entry.type] || entry.type;
    const parts = ['> ' + formatTime(entry.at), label];
    if (entry.code) parts.push(entry.code);
    if (entry.itemId) parts.push(entry.itemId);
    if (entry.amountVc) parts.push('+' + entry.amountVc + ' VC');
    if (entry.priceVc) parts.push('−' + entry.priceVc + ' VC');
    if (entry.deltaVc) parts.push((entry.deltaVc > 0 ? '+' : '') + entry.deltaVc + ' VC');
    if (entry.name) parts.push(entry.name);
    li.textContent = parts.join(' · ');
    list.appendChild(li);
  }
}
/* ===== Tab 1: players ==================================================== */

function vcUserWeight(user) {
  let w = 0;
  if ((user.balanceVc || 0) > 0) w += 1000 + Math.min(user.balanceVc, 500);
  if (user.trader && user.trader.isTrader) w += 500;
  const ups = Object.keys(user.upgrades || {}).filter((id) => user.upgrades[id]);
  w += ups.length * 50;
  if (user.selectedNickStyle) w += 20;
  if (user.online) w += 200;
  return w;
}

function vcSortUsers(users) {
  const list = users.slice();
  const sort = state.vc.sort || 'active';
  if (sort === 'name') {
    return list.sort((a, b) => String(a.displayName || a.username || '')
      .localeCompare(String(b.displayName || b.username || ''), 'ru'));
  }
  if (sort === 'recent') return list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  return list.sort((a, b) => (vcUserWeight(b) - vcUserWeight(a)) || (new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0)));
}

function renderPlayers() {
  const body = $('vcPlayersBody'); if (!body) return;
  body.textContent = '';
  const users = state.vc.users || [];
  const pill = $('vcPlayersCount');
  if (!users.length) {
    const empty = $('vcPlayersEmpty'); if (empty) empty.hidden = false;
    if (pill) pill.textContent = '0 / ' + (state.vc.total || 0);
    return;
  }
  const empty = $('vcPlayersEmpty'); if (empty) empty.hidden = true;
  if (pill) pill.textContent = users.length + ' / ' + (state.vc.total || users.length);

  const sorted = vcSortUsers(users);
  const fragment = document.createDocumentFragment();
  for (const user of sorted) {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    const name = el('span', 'vc-user-name', user.displayName || user.username || user.id);
    nameCell.appendChild(name);
    if (user.hwid) {
      const hwid = el('span', 'vc-user-hwid', user.hwid.slice(0, 12) + '…');
      hwid.title = user.hwid;
      nameCell.appendChild(hwid);
    }
    tr.appendChild(nameCell);
    tr.appendChild(el('td', 'vc-amount', String(user.balanceVc || 0)));

    const trader = user.trader && user.trader.isTrader;
    const traderCell = el('td');
    if (trader) {
      const badgeNode = el('span', 'vc-trader yes', 'TRADER');
      traderCell.appendChild(badgeNode);
      const exp = el('div', 'dim', 'до ' + formatDate(user.trader.expiresAt));
      exp.style.fontSize = '9px';
      traderCell.appendChild(exp);
    } else {
      traderCell.appendChild(el('span', 'vc-trader dim', '—'));
    }
    tr.appendChild(traderCell);

    const flags = el('td', 'vc-user-flags');
    const FLAGS = [
      ['hunt_slots_2', '+2 слота'],
      ['exclusive_nick_styles', '4 стиля'],
      ['trade_highlight', 'Радуга + анонс']
    ];
    for (const [id, label] of FLAGS) {
      const on = Boolean(user.upgrades && user.upgrades[id] === true);
      if (!on) continue;
      flags.appendChild(el('span', 'vc-flag on', label));
    }
    if (!flags.children.length) flags.appendChild(el('span', 'vc-flag', '—'));
    tr.appendChild(flags);

    const weight = vcUserWeight(user);
    if (weight === 0) tr.classList.add('is-idle');

    const actions = el('td', 'row-actions');
    const delta = document.createElement('input');
    delta.type = 'number'; delta.className = 'vc-inline-input'; delta.placeholder = '±VC';
    actions.appendChild(delta);
    const applyDelta = el('button', 't-btn t-btn-ghost-small', '+VC');
    applyDelta.type = 'button';
    applyDelta.title = 'Начислить (+) или списать (−) VC';
    applyDelta.addEventListener('click', async () => {
      const value = Number(delta.value);
      if (!Number.isFinite(value) || value === 0) { showToast('Введите сумму (±VC)'); return; }
      applyDelta.disabled = true;
      try {
        const result = await api('/api/admin/shop/users/' + encodeURIComponent(user.key) + '/balance', {
          method: 'POST', body: { deltaVc: value, note: 'admin panel' }
        });
        if (result && result.ok) {
          showToast('Баланс: ' + result.balanceVc + ' VC');
          sparksAtElement(applyDelta);
          beep(1180, 100);
          delta.value = '';
          await loadVoxCoin();
        } else showToast((result && result.reason) || 'Не удалось изменить баланс');
      } finally { applyDelta.disabled = false; }
    });
    actions.appendChild(applyDelta);

    const days = document.createElement('input');
    days.type = 'number'; days.className = 'vc-inline-input vc-inline-days'; days.placeholder = '±дн';
    actions.appendChild(days);
    const applyVip = el('button', 't-btn t-btn-ghost-small', '+VIP');
    applyVip.type = 'button';
    applyVip.title = 'Выдать (+дн) или снять (−дн) TRADER';
    applyVip.addEventListener('click', async () => {
      const value = Number(days.value);
      if (!Number.isFinite(value) || value === 0) { showToast('Введите дни (±)'); return; }
      applyVip.disabled = true;
      try {
        const result = await api('/api/admin/shop/users/' + encodeURIComponent(user.key) + '/vip', {
          method: 'POST', body: { days: value }
        });
        if (result && result.ok) {
          showToast('VIP обновлён');
          sparksAtElement(applyVip);
          beep(1320, 100);
          await loadVoxCoin();
        } else showToast((result && result.reason) || 'Не удалось изменить VIP');
      } finally { applyVip.disabled = false; }
    });
    actions.appendChild(applyVip);

    const ups = el('button', 't-btn t-btn-ghost-small', 'Улучшения');
    ups.type = 'button';
    ups.title = 'Выдать / снять пакет улучшений';
    ups.addEventListener('click', async () => {
      const wanted = window.prompt(
        'Улучшения для ' + (user.displayName || user.username) + '\n' +
        '1 — выдать все, 2 — снять все', '1'
      );
      if (wanted !== '1' && wanted !== '2') return;
      const grant = wanted === '1';
      ups.disabled = true;
      try {
        for (const [upgradeId] of FLAGS) {
          const result = await api('/api/admin/shop/users/' + encodeURIComponent(user.key) + '/upgrade', {
            method: 'POST', body: { upgradeId: upgradeId, grant: grant }
          });
          if (!result || !result.ok) { showToast((result && result.reason) || 'Не удалось'); break; }
        }
        showToast(grant ? 'Улучшения выданы' : 'Улучшения сняты');
        sparksAtElement(ups);
        await loadVoxCoin();
      } finally { ups.disabled = false; }
    });
    actions.appendChild(ups);

    const delBtn = el('button', 't-btn t-btn-ghost-small btn-delete', 'Удалить');
    delBtn.type = 'button';
    delBtn.title = 'Удалить пользователя из экономики';
    delBtn.addEventListener('click', async () => {
      const nick = user.displayName || user.username || user.id;
      const hwidHint = user.hwid || 'без HWID';
      const ok = window.confirm('Удалить пользователя «' + nick + '»?\nHWID: ' + hwidHint +
        '\n\nБаланс ' + (user.balanceVc || 0) + ' VC будет потерян безвозвратно.');
      if (!ok) return;
      delBtn.disabled = true;
      try {
        const result = await api('/api/admin/shop/users/' + encodeURIComponent(user.key) + '/delete', {
          method: 'POST', body: { hwid: user.hwid }
        });
        if (result && result.ok) { showToast('Удалён: ' + nick); beep(420, 130); await loadVoxCoin(); }
        else showToast((result && result.reason) || 'Не удалось удалить пользователя');
      } finally { delBtn.disabled = false; }
    });
    actions.appendChild(delBtn);

    tr.appendChild(actions);
    fragment.appendChild(tr);
  }
  body.appendChild(fragment);
}

/* ===== Promo codes ======================================================= */

function renderPromoCodes() {
  const body = $('promoCodesBody'); if (!body) return;
  body.textContent = '';
  const codes = state.promoCodes || [];
  const empty = $('promoCodesEmpty'); if (empty) empty.hidden = codes.length > 0;
  for (const record of codes) {
    const tr = document.createElement('tr');
    const codeTd = document.createElement('td');
    const codeVal = record.code || record.codeVc || '—';
    const codeBtn = el('button', 'vc-code', codeVal);
    codeBtn.type = 'button'; codeBtn.title = 'Скопировать код';
    codeBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (await copyText(record.code || record.codeVc || '')) flashCopied(codeBtn, codeVal);
    });
    codeTd.appendChild(codeBtn); tr.appendChild(codeTd);
    tr.appendChild(el('td', 'vc-amount', String(record.amountVc || record.value || '—')));
    const statusCls = record.status === 'active' ? 'active' : record.status === 'activated' ? 'used' : 'revoked';
    const statusLabel = record.status === 'active' ? 'Активный' : record.status === 'activated' ? 'Активирован' : 'Отозван';
    const statusCell = document.createElement('td');
    statusCell.appendChild(el('span', 'vc-status ' + statusCls, statusLabel)); tr.appendChild(statusCell);
    tr.appendChild(el('td', 'dim', record.note || '—'));
    const actions = el('td', 'row-actions');
    if (record.status !== 'revoked') {
      const revokeBtn = el('button', 't-btn t-btn-ghost-small', 'Отозвать');
      revokeBtn.type = 'button';
      revokeBtn.addEventListener('click', async () => {
        revokeBtn.disabled = true;
        try {
          const codeValue = record.code || record.codeVc;
          const result = await api('/api/admin/shop/codes/' + encodeURIComponent(codeValue) + '/revoke', { method: 'POST' });
          if (result && result.ok) { showToast('Код отозван'); await loadVoxCoin(); }
          else showToast((result && result.reason) || 'Не удалось отозвать');
        } finally { revokeBtn.disabled = false; }
      });
      actions.appendChild(revokeBtn);
    }
    tr.appendChild(actions);
    body.appendChild(tr);
  }
}

/* ===== VC grant ========================================================== */

let vcGrantSelectedKey = null;

async function vcLoadGrantUsers() {
  const select = $('vcGrantSelect'); if (!select) return;
  const data = await api('/api/admin/shop/users');
  if (!data || !data.ok) return;
  const users = Array.isArray(data.users) ? data.users : [];
  select.textContent = '';
  const placeholder = document.createElement('option');
  placeholder.value = ''; placeholder.disabled = true; placeholder.selected = true;
  placeholder.textContent = '— выбери игрока —';
  select.appendChild(placeholder);
  for (const u of users) {
    const opt = document.createElement('option');
    opt.value = u.key;
    const online = u.online ? '●' : '○';
    const name = u.displayName || u.username || u.id || u.key;
    opt.textContent = online + ' ' + name + ' — ' + (u.balanceVc || 0) + ' VC';
    opt.dataset.balance = u.balanceVc || 0;
    opt.dataset.online = u.online ? '1' : '0';
    opt.dataset.hwid = u.hwid || '';
    select.appendChild(opt);
  }
}

function vcGrantShowSelected() {
  const select = $('vcGrantSelect'); const info = $('vcGrantInfo');
  if (!select || !info) return;
  const key = select.value;
  if (!key) { info.hidden = true; vcGrantSelectedKey = null; return; }
  const opt = select.options[select.selectedIndex];
  vcGrantSelectedKey = key;
  info.hidden = false;
  const online = opt.dataset.online === '1' ? 'онлайн' : 'офлайн';
  const balance = parseInt(opt.dataset.balance, 10) || 0;
  const hwid = opt.dataset.hwid || '—';
  info.textContent = 'Баланс: ' + balance + ' VC · ' + online + ' · HWID: ' + hwid;
}

async function vcGrantDelta(isPlus, event) {
  const manualEl = $('vcGrantManual');
  const manual = manualEl ? manualEl.value.trim() : '';
  const amountInput = $('vcGrantAmount');
  const amount = Number(amountInput ? amountInput.value : 0);
  const targetValue = manual || vcGrantSelectedKey;
  if (!targetValue) { showToast('Выбери игрока или введи ник/HWID'); return; }
  if (!Number.isFinite(amount) || amount <= 0) { showToast('Введите сумму VC'); return; }

  const button = isPlus ? $('vcGrantPlus') : $('vcGrantMinus');
  if (button) button.disabled = true;
  try {
    const delta = isPlus ? amount : -amount;
    const result = await api('/api/admin/shop/users/' + encodeURIComponent(targetValue) + '/balance', {
      method: 'POST', body: { deltaVc: delta, note: 'admin panel' }
    });
    if (result && result.ok) {
      showToast((delta > 0 ? '+' : '') + amount + ' VC → баланс ' + result.balanceVc + ' VC');
      sparksAtElement(button || event && event.target);
      beep(isPlus ? 1240 : 520, 110);
      if (navigator.vibrate) navigator.vibrate(10);
      if (manual) { if (amountInput) amountInput.value = ''; if (manualEl) manualEl.value = ''; }
      else {
        await vcLoadGrantUsers();
        const select = $('vcGrantSelect');
        if (select) { select.value = vcGrantSelectedKey; vcGrantShowSelected(); }
      }
      await loadVoxCoin();
    } else showToast((result && result.reason) || 'Не удалось изменить баланс');
  } catch (err) { showToast('Ошибка связи с сервером'); }
  finally { if (button) button.disabled = false; }
}

async function vcGeneratePromo(event) {
  const amountSelect = $('promoAmount'); const noteInput = $('promoNote');
  const amount = Number(amountSelect ? amountSelect.value : 149);
  const note = String(noteInput ? noteInput.value : '').trim();
  const button = $('btnPromoGenerate');
  if (button) button.disabled = true;
  try {
    const result = await api('/api/admin/shop/codes', { method: 'POST', body: { amountVc: amount, count: 1, note: note } });
    if (!result || !result.ok) { showToast((result && result.reason) || 'Не удалось сгенерировать код'); return; }
    showToast('Создан код · ' + (result.amountVc || amount) + ' VC');
    sparksAtElement(button || event && event.target);
    beep(1400, 120);
    if (noteInput) noteInput.value = '';
    await loadVoxCoin();
  } finally { if (button) button.disabled = false; }
}

/* ===== Refresh =========================================================== */

function stateSignature(stats, keys, reports, updates, referrals) {
  return JSON.stringify([
    stats && stats.online, stats && stats.activeTraders, stats && stats.totalKeys,
    stats && stats.openReports, stats && stats.sessionReports,
    keys.length, reports.length,
    reports.map((row) => row.id + ':' + row.status).join(','),
    updates && updates.version, updates && updates.size,
    referrals && referrals.rows ? referrals.rows.length : 0
  ]);
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const results = await Promise.all([
      api('/api/admin/stats'),
      api('/api/admin/keys'),
      api('/api/admin/updates').catch(() => null),
      api('/api/admin/referrals').catch(() => null),
      api('/api/admin/reports').catch(() => null)
    ]);
    const stats = results[0]; const keys = results[1];
    const updates = results[2]; const referrals = results[3]; const reports = results[4];
    const keyList = keys.keys || [];
    const reportRows = reports && Array.isArray(reports.rows) ? reports.rows : [];
    const signature = stateSignature(stats, keyList, reportRows, updates, referrals);
    state.stats = stats; state.keys = keyList; state.updates = updates;
    state.referrals = referrals; state.reports = reportRows;
    if (keys.stats) state.stats.traders = keys.stats;
    if (signature !== state.lastSignature) {
      state.lastSignature = signature;
      renderStats(); renderKeys(); renderGenerated();
      renderUpdates(); renderReferrals(); renderReports();
    }
    setLinkStatus(true);
    const onlineModal = $('onlineModal');
    if (onlineModal && !onlineModal.hidden) refreshOnline().catch(() => {});
  } catch (err) {
    if (err.message === 'unauthorized') return;
    setLinkStatus(false);
    console.error('[admin:refresh]', err.message);
  } finally { state.refreshing = false; }
}

/* ===== Desktop auto-login ================================================ */

function setDesktopToken(token) {
  state.desktopToken = String(token || '');
  if (!state.token) tryDesktopLogin();
}

async function tryDesktopLogin() {
  if (state.token || state.desktopAttempted || !state.desktopToken) return;
  state.desktopAttempted = true;
  try {
    const response = await fetch('/api/admin/desktop-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desktopToken: state.desktopToken })
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error('desktop-login rejected');
    setToken(payload.token);
    showDashboard();
    await refresh();
    await loadVoxCoin();
  } catch (err) {
    state.desktopAttempted = false;
    console.warn('[admin:desktop-login]', err.message);
    showLogin('');
  }
}

if (window.voxlyDesktopToken) setDesktopToken(window.voxlyDesktopToken);
window.addEventListener('voxly:desktop-token', (event) => { setDesktopToken(event && event.detail); });

/* ===== Actions =========================================================== */

async function handleRefreshUpdates(event) {
  const button = $('btnRefreshUpdates');
  if (button) button.disabled = true;
  try {
    const info = await api('/api/admin/updates/refresh', { method: 'POST' });
    state.updates = info;
    renderUpdates();
    showToast(info.version ? 'Актуальная версия: v' + info.version : 'Файлы обновлений не найдены.');
    sparksAtElement(button || event && event.target);
    beep(900, 100);
  } catch (err) { showToast(err.message); }
  finally { if (button) button.disabled = false; }
}

async function handleGenerate(event) {
  const daysEl = $('daysSelect'); const countEl = $('countSelect');
  const days = Number(daysEl ? daysEl.value : 30);
  const count = Number(countEl ? countEl.value : 1);
  const button = $('btnGenerate');
  if (button) button.disabled = true;
  try {
    const result = await api('/api/admin/keys', { method: 'POST', body: { days: days, count: count } });
    state.generated = result.keys || [];
    renderGenerated();
    showToast('Сгенерировано ' + state.generated.length + ' ключ(ей) на ' + days + ' дн.');
    sparksAtElement(button || event && event.target);
    beep(1500, 130);
    await refresh();
  } catch (err) { showToast(err.message); }
  finally { if (button) button.disabled = false; }
}

async function handleRevoke(key) {
  if (!window.confirm('Отозвать ключ ' + key + '? Подписка перестанет работать сразу.')) return;
  try {
    await api('/api/admin/keys/' + encodeURIComponent(key) + '/revoke', { method: 'POST' });
    showToast('Ключ ' + key + ' отозван.');
    beep(460, 120);
    await refresh();
  } catch (err) { showToast(err.message); }
}

async function handleTableClick(event) {
  const copyButton = event.target.closest('[data-copy]');
  if (copyButton) {
    const copied = await copyText(copyButton.dataset.copy);
    if (copied) { flashCopied(copyButton, 'Копировать'); showToast('Ключ скопирован в буфер обмена.'); }
    else showToast('Не удалось скопировать ключ.');
    return;
  }
  const revokeButton = event.target.closest('[data-revoke]');
  if (revokeButton && !revokeButton.disabled) await handleRevoke(revokeButton.dataset.revoke);
}

async function handleCopyAll() {
  const text = state.generated.map((record) => record.key).join('\n');
  const copied = await copyText(text);
  if (copied) flashCopied($('btnCopyAll'), 'Копировать все');
  showToast(copied ? 'Все ключи скопированы.' : 'Не удалось скопировать ключи.');
}

/* ===== Online modal ====================================================== */

function formatOnlineFor(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  if (total < 60) return total + ' с';
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return minutes + ' мин';
  const hours = Math.floor(minutes / 60); const restMinutes = minutes % 60;
  return restMinutes ? hours + ' ч ' + restMinutes + ' мин' : hours + ' ч';
}

function renderOnline(data) {
  const body = $('onlineBody'); if (!body) return;
  const rows = (data && Array.isArray(data.users)) ? data.users : [];
  body.textContent = '';
  const summary = $('onlineSummary');
  if (summary) {
    const sessions = data && typeof data.sessions === 'number' ? data.sessions : rows.length;
    summary.textContent = 'Уникальных игроков: ' + rows.length + ' · сокетов: ' + sessions;
  }
  const empty = $('onlineEmpty'); if (empty) empty.hidden = rows.length > 0;
  for (const row of rows) {
    const tr = el('tr');
    tr.appendChild(el('td', '', row.username || '—'));
    const hwidTd = el('td'); hwidTd.appendChild(el('span', 'mono', row.hwidMasked || '—')); tr.appendChild(hwidTd);
    tr.appendChild(el('td', row.isTrader ? 'vc-trader yes' : 'vc-trader', row.isTrader ? 'VIP' : '—'));
    tr.appendChild(el('td', 'mono', row.frameStyle || 'default'));
    tr.appendChild(el('td', 'mono', (row.placeId || '—') + '/' + (row.jobId || '—')));
    tr.appendChild(el('td', '', formatOnlineFor(row.onlineForSec)));
    body.appendChild(tr);
  }
}

async function refreshOnline() {
  const data = await api('/api/admin/online').catch(() => null);
  if (data && data.ok) renderOnline(data);
  return data;
}

async function openOnlineModal() {
  const modal = $('onlineModal'); if (!modal) return;
  modal.hidden = false;
  const close = $('btnOnlineClose'); if (close) close.focus();
  try { await refreshOnline(); } catch (err) { showToast(err.message); }
}

function closeOnlineModal() { const modal = $('onlineModal'); if (modal) modal.hidden = true; }

/* ===== Polling + WebSocket =============================================== */

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.token && !state.wsConnected) refresh();
  }, POLL_MS);
}

function stopPolling() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
}

function setLinkStatus(online) {
  const status = $('tStatus');
  if (status) {
    status.textContent = online ? 'ONLINE' : 'OFFLINE';
    status.classList.toggle('online', online);
  }
}

function closeSocket() {
  if (state.wsRetryTimer) { clearTimeout(state.wsRetryTimer); state.wsRetryTimer = null; }
  if (state.ws) {
    try { state.ws.onclose = null; state.ws.close(); } catch (_) { /* ignore */ }
    state.ws = null;
  }
  state.wsConnected = false;
  setLinkStatus(false);
}

function connectSocket() {
  closeSocket();
  if (!state.token) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = scheme + '//' + location.host + '/api/admin/stream?token=' + encodeURIComponent(state.token);
  let socket;
  try { socket = new WebSocket(url); }
  catch (err) { scheduleReconnect(); return; }
  state.ws = socket;

  socket.onopen = () => {
    state.wsConnected = true;
    state.wsRetry = 0;
    setLinkStatus(true);
  };

  socket.onmessage = (event) => {
    let payload = null;
    try { payload = JSON.parse(event.data); } catch (_) { return; }
    handleStreamEvent(payload);
  };

  socket.onclose = () => {
    state.wsConnected = false;
    setLinkStatus(false);
    scheduleReconnect();
  };

  socket.onerror = () => { try { socket.close(); } catch (_) { /* ignore */ } };
}

function scheduleReconnect() {
  if (state.wsRetryTimer) return;
  state.wsRetry = Math.min(state.wsRetry + 1, 6);
  const delay = Math.min(30000, 1000 * Math.pow(1.7, state.wsRetry));
  state.wsRetryTimer = setTimeout(() => {
    state.wsRetryTimer = null;
    if (state.token && !$('dashboard').hidden) connectSocket();
  }, delay);
}

function handleStreamEvent(payload) {
  const type = payload && payload.type;
  if (!type) return;
  if (type === 'stats' || type === 'online' || type === 'balances' || type === 'reports' || type === 'purchases' || type === 'ledger') {
    refresh().catch(() => {});
    loadVoxCoin().catch(() => {});
    if (type === 'purchases' || type === 'reports') beep(760, 80);
    return;
  }
  if (type === 'hello' || type === 'ping') return;
  if (type === 'log' && payload.entry) {
    state.vc.ledger = [payload.entry].concat(state.vc.ledger || []).slice(0, 120);
    renderLedger();
    return;
  }
  refresh().catch(() => {});
}

/* ===== Command palette =================================================== */

function paletteCommands() {
  const commands = [
    { id: 'tab-players', label: 'Перейти: 01 // Игроки & VoxCoin', kind: 'tab', run: () => activateTab('players') },
    { id: 'tab-keys', label: 'Перейти: 02 // Ключи & Модерация', kind: 'tab', run: () => activateTab('keys') },
    { id: 'tab-system', label: 'Перейти: 03 // Магазин & Система', kind: 'tab', run: () => activateTab('system') },
    { id: 'gen-key', label: 'Сгенерировать TRADER-ключ', kind: 'action', run: () => handleGenerate() },
    { id: 'refresh-manifest', label: 'Обновить манифест релиза', kind: 'action', run: () => handleRefreshUpdates() },
    { id: 'toggle-audio', label: 'Переключить звук AUDIO', kind: 'action', run: () => toggleAudio($('btnAudio')) },
    { id: 'refresh-all', label: 'Перезагрузить данные HUD', kind: 'action', run: () => { refresh(); loadVoxCoin(); } },
    { id: 'online', label: 'Кто сейчас онлайн', kind: 'action', run: () => openOnlineModal() },
    { id: 'logout', label: 'Выйти из админ-панели', kind: 'action', run: () => handleLogout() }
  ];
  const users = state.vc.users || [];
  for (const user of users.slice(0, 60)) {
    const name = user.displayName || user.username || user.id;
    commands.push({
      id: 'vc:' + user.key,
      label: 'Начислить 149 VC → ' + name,
      kind: 'player',
      run: async () => {
        const result = await api('/api/admin/shop/users/' + encodeURIComponent(user.key) + '/balance', {
          method: 'POST', body: { deltaVc: 149, note: 'command palette' }
        });
        if (result && result.ok) {
          showToast('+149 VC → ' + name + ' (баланс ' + result.balanceVc + ')');
          beep(1240, 110);
          await loadVoxCoin();
        } else showToast((result && result.reason) || 'Не удалось начислить');
      }
    });
  }
  return commands;
}

function renderPalette(query) {
  const list = $('cmdList'); if (!list) return;
  const q = String(query || '').trim().toLowerCase();
  const all = paletteCommands();
  state.cmdItems = q ? all.filter((cmd) => cmd.label.toLowerCase().includes(q)) : all;
  state.cmdIndex = 0;
  list.textContent = '';
  if (!state.cmdItems.length) {
    list.appendChild(el('div', 'cmd-item dim', 'Ничего не найдено'));
    return;
  }
  state.cmdItems.forEach((cmd, index) => {
    const item = el('div', 'cmd-item' + (index === 0 ? ' selected' : ''));
    item.appendChild(el('span', '', cmd.label));
    item.appendChild(el('span', 'cmd-kbd', cmd.kind === 'player' ? 'VC' : cmd.kind === 'tab' ? 'TAB' : 'RUN'));
    item.addEventListener('mouseenter', () => { selectPaletteIndex(index); });
    item.addEventListener('click', () => runPaletteIndex(index));
    list.appendChild(item);
  });
}

function selectPaletteIndex(index) {
  const list = $('cmdList'); if (!list) return;
  const items = list.querySelectorAll('.cmd-item');
  if (!items.length) return;
  const safe = Math.max(0, Math.min(items.length - 1, index));
  state.cmdIndex = safe;
  items.forEach((node, i) => node.classList.toggle('selected', i === safe));
  const active = items[safe];
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

function runPaletteIndex(index) {
  const cmd = state.cmdItems[index];
  if (!cmd) return;
  closePalette();
  try { cmd.run(); } catch (err) { showToast(err.message); }
  beep(1050, 80);
}

function openPalette() {
  const palette = $('cmdPalette'); if (!palette) return;
  palette.hidden = false;
  const search = $('cmdSearch');
  if (search) { search.value = ''; search.focus(); }
  renderPalette('');
}

function closePalette() {
  const palette = $('cmdPalette'); if (palette) palette.hidden = true;
}

function isPaletteOpen() {
  const palette = $('cmdPalette');
  return Boolean(palette && !palette.hidden);
}
/* ===== Tabs ============================================================== */

function activateTab(tabName) {
  const name = tabName || 'players';
  state.activeTab = name;
  const tabs = document.querySelectorAll('.t-tab');
  const panes = document.querySelectorAll('.t-pane');
  tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  panes.forEach((pane) => {
    const isActive = pane.dataset.tab === name;
    pane.hidden = !isActive;
    pane.classList.toggle('active', isActive);
  });
  try { localStorage.setItem('voxly:admin-tab', name); } catch (_) { /* ignore */ }
  moveSpring();
  beep(760, 60);
}

function moveSpring() {
  const spring = $('tTabSpring');
  const active = document.querySelector('.t-tab.active');
  if (!spring || !active) return;
  const host = active.parentElement;
  if (!host) return;
  const hostRect = host.getBoundingClientRect();
  const rect = active.getBoundingClientRect();
  spring.style.width = rect.width + 'px';
  spring.style.transform = 'translateX(' + (rect.left - hostRect.left) + 'px)';
  spring.style.position = 'absolute';
  spring.style.left = '0';
  spring.style.top = '2px';
  spring.style.bottom = '2px';
}

function initTabs() {
  const tabs = document.querySelectorAll('.t-tab');
  tabs.forEach((tab) => tab.addEventListener('click', () => activateTab(tab.dataset.tab)));
  let saved = 'players';
  try { saved = localStorage.getItem('voxly:admin-tab') || 'players'; } catch (_) { /* ignore */ }
  if (!['players', 'keys', 'system'].includes(saved)) saved = 'players';
  activateTab(saved);
  setTimeout(moveSpring, 60);
  window.addEventListener('resize', moveSpring);
}

/* ===== VoxCoin loaders =================================================== */

async function loadVoxCoin() {
  await Promise.all([
    vcLoadCodes().catch(() => {}),
    vcLoadUsers().catch(() => {}),
    vcLoadCatalog().catch(() => {}),
    vcLoadLedger().catch(() => {}),
    vcLoadHeatmap().catch(() => {})
  ]);
}

async function vcLoadCodes() {
  const filter = state.vc.filter === 'all' ? '' : '?status=' + encodeURIComponent(state.vc.filter);
  const data = await api('/api/admin/shop/codes' + filter);
  if (!data || !data.ok) return;
  state.vc.codes = Array.isArray(data.codes) ? data.codes : [];
  state.promoCodes = state.vc.codes;
  renderPromoCodes();
}

async function vcLoadUsers() {
  const searchEl = $('vcPlayerSearch');
  const q = String((searchEl && searchEl.value) || '').trim();
  const data = await api('/api/admin/shop/users' + (q ? '?q=' + encodeURIComponent(q) : ''));
  if (!data || !data.ok) return;
  state.vc.users = Array.isArray(data.users) ? data.users : [];
  state.vc.total = typeof data.total === 'number' ? data.total : state.vc.users.length;
  renderPlayers();
  renderStats();
  if (data.heatmap !== undefined) {
    state.vc.heatmap = data.heatmap;
    renderHeatmap();
  }
}

async function vcLoadCatalog() {
  const data = await api('/api/admin/shop/catalog');
  if (!data || !data.ok) return;
  state.vc.catalog = data;
  const badge = $('shopBadge');
  if (badge && data.display) badge.value = data.display.shopBadge || '';
  renderCatalog();
}

async function vcLoadLedger() {
  const data = await api('/api/admin/shop/ledger?limit=120');
  if (!data || !data.ok) return;
  state.vc.ledger = Array.isArray(data.entries) ? data.entries : [];
  renderLedger();
}

async function vcLoadHeatmap() {
  const data = await api('/api/admin/shop/activity');
  if (!data || !data.ok) return;
  state.vc.heatmap = data.heatmap;
  renderHeatmap();
}

/* ===== Boot overlay ====================================================== */

function runBoot() {
  const overlay = $('bootOverlay');
  if (!overlay) return;
  const params = new URLSearchParams(location.search);
  if (params.get('noboot') === '1') { overlay.remove(); return; }
  const bar = $('bootProgress');
  let progress = 0;
  const timer = setInterval(() => {
    progress = Math.min(100, progress + 12 + Math.random() * 16);
    if (bar) bar.style.width = progress + '%';
    if (progress >= 100) { clearInterval(timer); finishBoot(); }
  }, 120);
  const finishBoot = () => { overlay.remove(); };
  overlay.addEventListener('click', () => { clearInterval(timer); overlay.remove(); });
  setTimeout(() => { if (document.body.contains(overlay)) overlay.remove(); }, 1600);
}

/* ===== UI binding ======================================================== */

function bindUi() {
  const loginForm = $('loginForm');
  if (loginForm) loginForm.addEventListener('submit', handleLogin);

  const logout = $('btnLogout');
  if (logout) logout.addEventListener('click', handleLogout);

  const audioBtn = $('btnAudio');
  if (audioBtn) audioBtn.addEventListener('click', (event) => toggleAudio(audioBtn, event));

  const cmdBtn = $('btnCmdPalette');
  if (cmdBtn) cmdBtn.addEventListener('click', openPalette);
  const cmdClose = $('btnCmdClose');
  if (cmdClose) cmdClose.addEventListener('click', closePalette);
  const cmdSearch = $('cmdSearch');
  if (cmdSearch) cmdSearch.addEventListener('input', (event) => renderPalette(event.target.value));

  const gen = $('btnGenerate');
  if (gen) gen.addEventListener('click', (event) => handleGenerate(event));
  const copyAll = $('btnCopyAll');
  if (copyAll) copyAll.addEventListener('click', handleCopyAll);
  const keysBody = $('keysBody');
  if (keysBody) keysBody.addEventListener('click', handleTableClick);
  const refreshUpdates = $('btnRefreshUpdates');
  if (refreshUpdates) refreshUpdates.addEventListener('click', (event) => handleRefreshUpdates(event));
  const clearClosed = $('btnClearClosed');
  if (clearClosed) clearClosed.addEventListener('click', handleClearClosed);
  const reportsBody = $('reportsBody');
  if (reportsBody) {
    reportsBody.addEventListener('click', (event) => {
      const button = event.target.closest('[data-report-id][data-action]');
      if (button && !button.disabled) handleReportAction(button);
    });
  }
  const searchInput = $('searchInput');
  if (searchInput) searchInput.addEventListener('input', (event) => { state.query = event.target.value; renderKeys(); });

  const grantSelect = $('vcGrantSelect');
  if (grantSelect) grantSelect.addEventListener('change', vcGrantShowSelected);
  const manualInput = $('vcGrantManual');
  if (manualInput) {
    manualInput.addEventListener('input', () => {
      if (manualInput.value.trim() && grantSelect) { grantSelect.value = ''; vcGrantShowSelected(); }
    });
  }
  document.querySelectorAll('.grant-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const raw = chip.dataset.delta || '';
      const amountInput = $('vcGrantAmount');
      if (amountInput) amountInput.value = raw.replace('+', '');
      beep(1000, 50);
    });
  });
  const grantPlus = $('vcGrantPlus');
  if (grantPlus) grantPlus.addEventListener('click', (event) => vcGrantDelta(true, event));
  const grantMinus = $('vcGrantMinus');
  if (grantMinus) grantMinus.addEventListener('click', (event) => vcGrantDelta(false, event));

  const promoGen = $('btnPromoGenerate');
  if (promoGen) promoGen.addEventListener('click', (event) => vcGeneratePromo(event));

  const playerSearch = $('vcPlayerSearch');
  if (playerSearch) {
    playerSearch.addEventListener('input', () => {
      if (window._vcSearchTimer) clearTimeout(window._vcSearchTimer);
      window._vcSearchTimer = setTimeout(() => vcLoadUsers().catch(() => {}), 350);
    });
  }
  document.querySelectorAll('#vcPlayerFilters .vc-filter').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('#vcPlayerFilters .vc-filter').forEach((other) => other.classList.remove('active'));
      button.classList.add('active');
      state.vc.sort = button.dataset.sort || 'active';
      renderPlayers();
    });
  });

  const saveCatalogBtn = $('btnSaveCatalog');
  if (saveCatalogBtn) saveCatalogBtn.addEventListener('click', (event) => { saveCatalog(event).catch((err) => showToast(err.message)); });

  const ledgerBtn = $('btnLedgerRefresh');
  if (ledgerBtn) ledgerBtn.addEventListener('click', () => { vcLoadLedger().catch(() => {}); });

  const onlineCard = $('statOnlineCard');
  if (onlineCard) {
    onlineCard.addEventListener('click', openOnlineModal);
    onlineCard.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') openOnlineModal(); });
    onlineCard.style.cursor = 'pointer';
  }
  const onlineClose = $('btnOnlineClose');
  if (onlineClose) onlineClose.addEventListener('click', closeOnlineModal);
  const onlineModal = $('onlineModal');
  if (onlineModal) {
    onlineModal.addEventListener('click', (event) => { if (event.target === onlineModal) closeOnlineModal(); });
  }

  document.querySelectorAll('.kpi').forEach(tiltBind);

  document.addEventListener('keydown', (event) => {
    const isCmdK = (event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K');
    if (isCmdK) { event.preventDefault(); if (isPaletteOpen()) closePalette(); else openPalette(); return; }

    if (isPaletteOpen()) {
      if (event.key === 'Escape') { event.preventDefault(); closePalette(); return; }
      if (event.key === 'ArrowDown') { event.preventDefault(); selectPaletteIndex(state.cmdIndex + 1); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); selectPaletteIndex(state.cmdIndex - 1); return; }
      if (event.key === 'Enter') { event.preventDefault(); runPaletteIndex(state.cmdIndex); return; }
      return;
    }
    if (event.key === 'Escape') closeOnlineModal();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.token) refresh();
  });

  const clock = $('tClock');
  const tick = () => {
    if (!clock) return;
    const now = new Date();
    clock.textContent = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
  };
  tick();
  setInterval(tick, 1000);
}

/* ===== Init =============================================================== */

function waitForDesktopToken(maxMs) {
  return new Promise((resolve) => {
    const deadline = Date.now() + maxMs;
    const tick = () => {
      if (state.desktopToken || Date.now() >= deadline) return resolve(Boolean(state.desktopToken));
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function init() {
  runBoot();
  bindUi();
  initTabs();
  renderHeatmap();

  if (!state.token) {
    if (window.voxlyDesktopToken) {
      setDesktopToken(window.voxlyDesktopToken);
    } else if (await waitForDesktopToken(1200)) {
      await tryDesktopLogin();
      return;
    }
    if (state.token) return;
    showLogin('');
    return;
  }
  showDashboard();
  await loadVoxCoin();
  refresh();
}

init();
