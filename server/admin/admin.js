'use strict';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'voxly:admin-token';
const POLL_MS = 8000;

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  keys: [],
  stats: null,
  updates: null,
  referrals: null,
  query: '',
  generated: [],
  reports: [],
  reportsStats: null,
  pollTimer: null,
  refreshing: false,
  lastSignature: '',
  desktopToken: '',
  desktopAttempted: false
};

/* ===== Helpers ============================================================ */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size <= 0) return '—';
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} КБ`;
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)}`;
}

function statusInfo(record) {
  if (record.status === 'revoked') return { cls: 'revoked', label: 'Отозван' };
  if (record.status === 'new') return { cls: 'new', label: 'Новый' };
  if (record.status === 'expired') return { cls: 'expired', label: 'Истёк' };
  return { cls: 'active', label: `Активен до ${formatDate(record.expiresAt)}` };
}

let toastTimer = null;
function showToast(text) {
  const toast = $('toast');
  toast.textContent = text;
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    toastTimer = null;
  }, 2600);
}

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
  } catch (err) {
    console.error('[admin:copy]', err);
  } finally {
    area.remove();
  }
  return copied;
}

async function copyText(text) {
  // execCommand первым: на http://localhost Clipboard API может быть заблокирован браузером.
  if (copyViaTextarea(text)) return true;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.error('[admin:clipboard]', err);
    return false;
  }
}

function flashCopied(button, restoreLabel) {
  if (!button) return;
  const original = restoreLabel || button.textContent;
  button.textContent = 'Скопировано ✓';
  button.classList.add('copied');
  button.disabled = true;
  setTimeout(() => {
    button.textContent = original;
    button.classList.remove('copied');
    button.disabled = false;
  }, 1600);
}

/* ===== API ================================================================ */

// Любой запрос админки ограничен по времени: зависший сокет не должен
// блокировать UI и накапливать параллельные опросы.
const REQUEST_TIMEOUT_MS = 8000;

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (state.desktopToken) headers['x-admin-desktop-token'] = state.desktopToken;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      signal: controller.signal,
      cache: 'no-store',
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'Таймаут запроса к серверу' : 'Сервер недоступен');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 && !options.allowUnauthorized) {
    setToken('');
    showLogin('Сессия истекла — войдите заново.');
    throw new Error('unauthorized');
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch (_) {
    payload = null;
  }

  if (!response.ok) {
    const reason = (payload && payload.reason) || `Ошибка запроса (${response.status})`;
    throw new Error(reason);
  }
  return payload;
}

/* ===== Auth =============================================================== */

function setToken(token) {
  state.token = token || '';
  if (state.token) sessionStorage.setItem(TOKEN_KEY, state.token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

function showLogin(message) {
  stopPolling();
  $('dashboard').hidden = true;
  $('loginView').hidden = false;
  const error = $('loginError');
  if (message) {
    error.textContent = message;
    error.hidden = false;
  } else {
    error.hidden = true;
  }
  $('passwordInput').focus();
}

function showDashboard() {
  $('loginView').hidden = true;
  $('dashboard').hidden = false;
  startPolling();
}

async function handleLogin(event) {
  event.preventDefault();
  const password = $('passwordInput').value;
  if (!password) return;

  const button = $('btnLogin');
  button.disabled = true;
  $('loginError').hidden = true;

  try {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error((payload && payload.reason) || 'Неверный пароль.');
    }
    setToken(payload.token);
    $('passwordInput').value = '';
    showDashboard();
    await refresh();
    loadVoxCoin();
  } catch (err) {
    const error = $('loginError');
    error.textContent = err.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function handleLogout() {
  try {
    await api('/api/admin/logout', { method: 'POST' });
  } catch (_) {
    // Сессия могла уже истечь — выходим локально в любом случае.
  }
  setToken('');
  showLogin('');
}

/* ===== Rendering ========================================================== */

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  $('statOnline').textContent = String(stats.online);
  $('statTraders').textContent = String(stats.activeTraders);
  $('statTradersSub').textContent = `из ${stats.traders.active} активных ключей`;
  $('statTotalKeys').textContent = String(stats.totalKeys);
  $('statKeysSub').textContent =
    `новых ${stats.traders.newKeys}, истёкших ${stats.traders.expired}, отозванных ${stats.traders.revoked}`;
  $('statReports').textContent = String(stats.sessionReports);
  $('statReportsSub').textContent = `за последние 15 мин: ${stats.reportsLast15Min}`;

  const reportAgg = stats.reports || {};
  const openReports = Number(stats.openReports || reportAgg.open || 0);
  if ($('statOpenReports')) $('statOpenReports').textContent = String(openReports);
  if ($('statOpenReportsSub')) {
    $('statOpenReportsSub').textContent =
      `всего ${reportAgg.total || 0} · за 24 ч ${reportAgg.last24h || 0}`;
  }

  const referrals = stats.referrals || {};
  const statReferrals = $('statReferrals');
  if (statReferrals) statReferrals.textContent = String(referrals.invited || 0);
  const statReferralsSub = $('statReferralsSub');
  if (statReferralsSub) {
    statReferralsSub.textContent = `квалифицировано: ${referrals.qualified || 0} из ${referrals.invited || 0}`;
  }
}

function renderReferrals() {
  const body = $('referralsBody');
  if (!body) return;
  const data = state.referrals || { stats: {}, rows: [] };
  const stats = data.stats || {};
  const totals = $('referralTotals');
  if (totals) {
    totals.textContent = `Приглашено: ${stats.invited || 0} · квалифицировано: ${stats.qualified || 0} · наград +24ч: ${stats.rewardBlocks || 0}`;
  }

  body.textContent = '';
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const empty = $('referralsEmpty');
  if (empty) empty.hidden = rows.length > 0;
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.appendChild(el('td', 'mono', row.invitee || '—'));
    tr.appendChild(el('td', 'mono', row.inviter || '—'));
    tr.appendChild(el('td', 'mono', row.inviterCode || '—'));
    const minutes = Math.floor((Number(row.playSeconds) || 0) / 60);
    tr.appendChild(el('td', '', `${minutes} мин`));
    tr.appendChild(el('td', '', row.qualified ? 'Квалифицирован' : 'В игре'));
    body.appendChild(tr);
  }
}

function renderUpdates() {
  const info = state.updates;
  const version = $('updateVersion');
  const file = $('updateFile');
  const source = $('updateSource');
  const dir = $('updatesDir');
  const list = $('updateFiles');

  if (!info) {
    version.textContent = '—';
    file.textContent = 'Данные об обновлениях недоступны.';
    source.textContent = '';
    list.textContent = '';
    return;
  }

  version.textContent = info.version ? `v${info.version}` : '—';
  if (info.fileName) {
    file.textContent = `${info.fileName} · ${formatBytes(info.size)}`;
    file.title = info.updatedAt
      ? `Файл от ${new Date(info.updatedAt).toLocaleString('ru-RU')}`
      : info.fileName;
  } else {
    file.textContent = 'Файла пока нет — положите собранный *.exe в папку обновлений.';
    file.title = '';
  }
  source.textContent = info.source === 'latest.json'
    ? 'метаданные latest.json'
    : info.source === 'scan'
      ? 'авто-скан папки'
      : info.source === 'package.json'
        ? 'версия из client/package.json'
        : '';
  dir.textContent = info.updatesPath || 'server/updates/';

  list.textContent = '';
  const files = Array.isArray(info.files) ? info.files : [];
  if (files.length <= 1) return;
  for (const entry of files) {
    const item = document.createElement('li');
    item.appendChild(el('span', '', `v${entry.version}`));
    item.appendChild(el('span', 'mono', entry.fileName));
    item.appendChild(el('span', 'dim', formatBytes(entry.size)));
    list.appendChild(item);
  }
}

function filteredKeys() {
  const query = state.query.trim().toLowerCase();
  if (!query) return state.keys;
  return state.keys.filter((record) => {
    const key = record.key.toLowerCase();
    const name = (record.boundUsername || '').toLowerCase();
    const hwid = (record.boundHwid || '').toLowerCase();
    return key.includes(query) || name.includes(query) || hwid.includes(query);
  });
}

function renderKeys() {
  const body = $('keysBody');
  const rows = filteredKeys();
  body.textContent = '';

  const empty = $('keysEmpty');
  if (!rows.length) {
    empty.hidden = false;
    empty.textContent = state.keys.length
      ? 'Ничего не найдено по запросу.'
      : 'Ключей пока нет — сгенерируйте первую партию.';
    return;
  }
  empty.hidden = true;

  const fragment = document.createDocumentFragment();

  for (const record of rows) {
    const tr = document.createElement('tr');

    // Ключ + копирование
    const keyTd = document.createElement('td');
    const keyCell = el('div', 'key-cell', record.key);
    const copyBtn = el('button', 'icon-btn', 'Копировать');
    copyBtn.type = 'button';
    copyBtn.dataset.copy = record.key;
    keyCell.appendChild(copyBtn);
    keyTd.appendChild(keyCell);
    tr.appendChild(keyTd);

    // Статус
    const statusTd = document.createElement('td');
    const info = statusInfo(record);
    statusTd.appendChild(el('span', `badge ${info.cls}`, info.label));
    tr.appendChild(statusTd);

    // Ник
    const nameTd = document.createElement('td');
    nameTd.textContent = record.boundUsername || '—';
    if (!record.boundUsername) nameTd.className = 'dim';
    tr.appendChild(nameTd);

    // HWID
    const hwidTd = document.createElement('td');
    const hwid = record.boundHwid || '';
    hwidTd.appendChild(el('span', 'mono', hwid ? `${hwid.slice(0, 12)}…` : '—'));
    if (hwid) hwidTd.title = hwid;
    tr.appendChild(hwidTd);

    // Срок
    const expiryTd = document.createElement('td');
    if (record.status === 'active') {
      expiryTd.textContent = `${record.daysLeft} дн. из ${record.days}`;
    } else {
      expiryTd.textContent = `${record.days} дн.`;
      expiryTd.className = 'dim';
    }
    tr.appendChild(expiryTd);

    // Действие
    const actionTd = document.createElement('td');
    const revokeBtn = el('button', 'revoke-btn', 'Отозвать (Бан ключа)');
    revokeBtn.type = 'button';
    revokeBtn.dataset.revoke = record.key;
    revokeBtn.disabled = record.revoked === true;
    actionTd.appendChild(revokeBtn);
    tr.appendChild(actionTd);

    fragment.appendChild(tr);
  }

  body.appendChild(fragment);
}

function renderGenerated() {
  const panel = $('generatedPanel');
  const list = $('generatedList');
  list.textContent = '';

  if (!state.generated.length) {
    panel.hidden = true;
    return;
  }

  panel.hidden = false;
  $('generatedTitle').textContent = `Новые ключи (${state.generated.length} шт.)`;

  for (const record of state.generated) {
    const item = document.createElement('li');
    item.appendChild(el('span', '', record.key));
    const copyBtn = el('button', 'icon-btn', 'Копировать');
    copyBtn.type = 'button';
    copyBtn.dataset.copy = record.key;
    item.appendChild(copyBtn);
    list.appendChild(item);
  }
}

/* ===== Reports ============================================================ */

const REPORT_STATUS_LABELS = {
  open: 'Открыта',
  warned: 'Предупреждён',
  muted: 'Мут выдан',
  banned: 'Забанен',
  rejected: 'Отклонена (ложная)',
  'rejected-no-penalty': 'Отклонена (без штрафа)'
};

/**
 * Превью меры, которую получит заявитель при текущем счётчике ложных жалоб.
 * Дублирует лестницу reportsService.previewFalsePenalty — админка статична.
 * @param {number} falseCount
 * @returns {string}
 */
function falsePenaltyLabel(falseCount) {
  const count = Math.max(0, Number(falseCount) || 0);
  const index = count + 1;
  if (index <= 1) return 'Предупреждение (1/3)';
  if (index === 2) return 'Мут 1 ч. + запрет репортов 24 ч. (2/3)';
  return `Мут 24 ч. + запрет репортов 7 дн. (${index}/3)`;
}

function formatTime(ts) {
  if (!ts) return '—';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function badge(className, text) {
  return el('span', `badge ${className}`, text);
}

function renderReportCard(report) {
  const card = el('article', `report-card status-${report.status}`);
  const head = el('div', 'report-head');
  head.appendChild(el('span', 'report-time', formatTime(report.at)));
  head.appendChild(badge(report.status === 'open' ? 'new' : 'expired', REPORT_STATUS_LABELS[report.status] || report.status));
  const channelLabel = report.channel === 'trade' ? 'трейд-чат' : 'серверный чат';
  head.appendChild(el('span', 'dim report-channel', channelLabel));
  card.appendChild(head);

  // На кого
  const targetRow = el('div', 'report-row');
  const targetLabel = el('span', 'report-label', 'На кого:');
  targetRow.appendChild(targetLabel);
  const targetName = el('strong', 'report-name', report.target.username || '—');
  targetRow.appendChild(targetName);
  if (report.target.isVip) targetRow.appendChild(badge('active', 'VIP'));
  targetRow.appendChild(badge('new', `уник. жалоб: ${report.target.uniqueReporters24h || 0}`));
  if (report.target.confirmedViolations > 0) {
    targetRow.appendChild(badge('revoked', `нарушений: ${report.target.confirmedViolations}`));
  }
  if (report.target.ladder && report.status === 'open') {
    targetRow.appendChild(el('span', 'dim report-ladder', `лестница → ${report.target.ladder.label}`));
  }
  if (report.target.online) targetRow.appendChild(badge('active', 'онлайн'));
  card.appendChild(targetRow);

  const targetMeta = el('div', 'report-meta');
  targetMeta.appendChild(el('span', 'mono', `HWID: ${report.target.hwidMasked || '—'}`));
  targetMeta.appendChild(el('span', 'mono', `IP: ${report.target.ip || '—'}`));
  card.appendChild(targetMeta);

  // От кого
  const reporterRow = el('div', 'report-row');
  reporterRow.appendChild(el('span', 'report-label', 'От кого:'));
  reporterRow.appendChild(el('strong', 'report-name', report.reporter.username || '—'));
  if (report.reporter.suspiciousReporter) {
    reporterRow.appendChild(badge('revoked', '⚠️ Возможный слив / частый жалобщик'));
  }
  reporterRow.appendChild(el('span', 'dim report-ladder',
    `жалоб всего: ${report.reporter.total || 0} · ложных: ${report.reporter.falseReportsCount || 0}`));
  card.appendChild(reporterRow);

  const reporterMeta = el('div', 'report-meta');
  reporterMeta.appendChild(el('span', 'mono', `HWID: ${report.reporter.hwidMasked || '—'}`));
  reporterMeta.appendChild(el('span', 'mono', `IP: ${report.reporter.ip || '—'}`));
  reporterMeta.appendChild(el('span', 'mono', `за 24 ч: ${report.reporter.sentLast24h || 0}`));
  card.appendChild(reporterMeta);

  // Причина
  const reasonBlock = el('div', 'report-reason');
  reasonBlock.appendChild(el('span', 'report-label', 'Причина:'));
  reasonBlock.appendChild(el('span', '', ` ${report.reason || '—'}`));
  card.appendChild(reasonBlock);

  // Контекст чата
  const details = document.createElement('details');
  details.className = 'report-context';
  if (report.status === 'open') details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = `Контекст чата (${(report.context || []).length} сообщ.)`;
  details.appendChild(summary);
  const list = el('div', 'context-list');
  if (!report.context || !report.context.length) {
    list.appendChild(el('p', 'dim', 'Сообщений в буфере не было.'));
  } else {
    for (const msg of report.context) {
      const line = el('div', msg.isTarget ? 'context-msg context-target' : 'context-msg');
      line.appendChild(el('span', 'context-author', `${msg.author}:`));
      line.appendChild(el('span', '', ` ${msg.text}`));
      list.appendChild(line);
    }
  }
  details.appendChild(list);
  card.appendChild(details);

  if (report.punishment && report.punishment.label) {
    card.appendChild(el('div', 'report-punishment',
      `Решение: ${report.punishment.label}${report.resolvedAt ? ` · ${formatTime(report.resolvedAt)}` : ''}`));
  }

  // Кнопки действий — только для открытых жалоб
  if (report.status === 'open') {
    const actions = el('div', 'report-actions');
    const mk = (label, action, cls, data) => {
      const btn = el('button', `report-btn ${cls}`, label);
      btn.type = 'button';
      btn.dataset.reportId = report.id;
      btn.dataset.action = action;
      if (data) Object.assign(btn.dataset, data);
      return btn;
    };
    // Два разных отклонения (0.9.18): со штрафом заявителю и без него.
    const rejectPenalty = mk('Отклонить (ложная)', 'reject', 'danger');
    rejectPenalty.title = `Заявитель ${report.reporter.username || '—'} получит: ${falsePenaltyLabel(report.reporter.falseReportsCount)}`;
    rejectPenalty.dataset.penalty = falsePenaltyLabel(report.reporter.falseReportsCount);
    rejectPenalty.dataset.reporterName = report.reporter.username || 'заявитель';
    actions.appendChild(rejectPenalty);
    const rejectFree = mk('Отклонить (без штрафа)', 'reject-no-penalty', 'mute');
    rejectFree.title = 'Закрыть жалобу, не наказывая заявителя (спорная ситуация)';
    actions.appendChild(rejectFree);
    actions.appendChild(mk('Предупредить', 'warn', 'warn'));
    actions.appendChild(mk('Мут 1ч', 'mute', 'mute', { muteHours: '1' }));
    actions.appendChild(mk('Мут 24ч', 'mute', 'mute', { muteHours: '24' }));
    actions.appendChild(mk('Бан HWID + IP', 'ban', 'danger strong'));
    card.appendChild(actions);
  }

  return card;
}

function renderReports() {
  const list = $('reportsList');
  if (!list) return;
  list.textContent = '';
  const rows = Array.isArray(state.reports) ? state.reports : [];
  const empty = $('reportsEmpty');
  if (empty) empty.hidden = rows.length > 0;

  const openCount = rows.filter((r) => r.status === 'open').length;
  const pill = $('reportsPill');
  if (pill) pill.textContent = `открытых: ${openCount}`;

  for (const report of rows) list.appendChild(renderReportCard(report));
}

async function handleReportAction(button) {
  const id = button.dataset.reportId;
  const action = button.dataset.action;
  if (!id || !action) return;

  if (action === 'ban') {
    const ok = window.confirm('Забанить игрока навсегда по HWID + IP?');
    if (!ok) return;
  }

  if (action === 'reject') {
    const reporterName = button.dataset.reporterName || 'заявитель';
    const penalty = button.dataset.penalty || falsePenaltyLabel(button.dataset.falseCount);
    const ok = window.confirm(
      `Отклонить жалобу как ложную?\n\nИгрок ${reporterName} получит: ${penalty}`
    );
    if (!ok) return;
  }

  if (action === 'reject-no-penalty') {
    const ok = window.confirm('Отклонить жалобу БЕЗ штрафа для заявителя?\n\nСчётчик ложных жалоб не изменится.');
    if (!ok) return;
  }

  const label = button.textContent;
  button.disabled = true;
  button.textContent = '…';
  try {
    const body = action === 'mute' ? { muteHours: Number(button.dataset.muteHours) === 24 ? 24 : 1 } : {};
    const result = await api(`/api/admin/reports/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      body
    });
    let message = 'Готово';
    if (action === 'reject') {
      const penalty = result.penalty && result.penalty.label ? result.penalty.label : '';
      message = `Жалоба отклонена как ложная. У отправителя ложных: ${result.reporterFalseCount || 0}`
        + (penalty ? ` · ${penalty}` : '')
        + (result.delivered ? ' · уведомление отправлено' : ' · уведомление при следующем входе');
    }
    if (action === 'reject-no-penalty') message = 'Жалоба отклонена без штрафа для заявителя.';
    if (action === 'warn') message = result.delivered ? 'Предупреждение отправлено игроку.' : 'Жалоба закрыта (игрок офлайн).';
    if (action === 'mute') message = `Выдан ${result.punishment && result.punishment.label ? result.punishment.label : 'мут'}.`;
    if (action === 'ban') message = 'Игрок забанен по HWID + IP.';
    showToast(message);
    await refresh();
  } catch (err) {
    showToast(err.message);
    button.disabled = false;
    button.textContent = label;
  }
}

async function handleClearClosed() {
  const ok = window.confirm('Удалить все закрытые жалобы? Открытые останутся.');
  if (!ok) return;
  try {
    const result = await api('/api/admin/reports/clear-closed', { method: 'POST' });
    showToast(`Удалено закрытых: ${result.removed}`);
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
}

/* ===== Actions ============================================================ */

// Подпись состояния: если данные между опросами не изменились, DOM не
// перерисовывается вовсе — это и убирает подвисания на больших списках.
function stateSignature(stats, keys, reports, updates, referrals) {
  return JSON.stringify([
    stats && stats.online,
    stats && stats.activeTraders,
    stats && stats.totalKeys,
    stats && stats.openReports,
    stats && stats.sessionReports,
    keys.length,
    reports.length,
    reports.map((row) => `${row.id}:${row.status}`).join(','),
    updates && updates.version,
    updates && updates.size,
    referrals && referrals.rows ? referrals.rows.length : 0
  ]);
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const [stats, keys, updates, referrals, reports] = await Promise.all([
      api('/api/admin/stats'),
      api('/api/admin/keys'),
      api('/api/admin/updates').catch(() => null),
      api('/api/admin/referrals').catch(() => null),
      api('/api/admin/reports').catch(() => null)
    ]);
    const keyList = keys.keys || [];
    const reportRows = reports && Array.isArray(reports.rows) ? reports.rows : [];
    const signature = stateSignature(stats, keyList, reportRows, updates, referrals);

    state.stats = stats;
    state.keys = keyList;
    state.updates = updates;
    state.referrals = referrals;
    state.reports = reportRows;
    state.reportsStats = reports && reports.stats ? reports.stats : null;
    if (keys.stats) state.stats.traders = keys.stats;

    if (signature !== state.lastSignature) {
      state.lastSignature = signature;
      renderStats();
      renderKeys();
      renderUpdates();
      renderReferrals();
      renderReports();
    }

    $('serverPill').classList.remove('offline');
    $('serverPillText').textContent = 'Сервер онлайн';

    // Если открыта модалка «Кто онлайн» — держим список свежим вместе со статистикой.
    const onlineModal = $('onlineModal');
    if (onlineModal && !onlineModal.hidden) refreshOnline().catch(() => {});
  } catch (err) {
    if (err.message === 'unauthorized') return;
    $('serverPill').classList.add('offline');
    $('serverPillText').textContent = 'Нет связи с сервером';
    console.error('[admin:refresh]', err.message);
  } finally {
    state.refreshing = false;
  }
}

// ===== Авто-вход из десктоп-менеджера (Voxly Server Admin) ==================
// Electron-оболочка внедряет токен в страницу после загрузки (executeJavaScript).
// Сервер принимает его только с loopback и только если сам запущен менеджером.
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
    loadVoxCoin();
  } catch (err) {
    state.desktopAttempted = false;
    console.warn('[admin:desktop-login]', err.message);
    showLogin('');
  }
}

if (window.voxlyDesktopToken) setDesktopToken(window.voxlyDesktopToken);
window.addEventListener('voxly:desktop-token', (event) => {
  setDesktopToken(event && event.detail);
});

async function handleRefreshUpdates() {
  const button = $('btnRefreshUpdates');
  button.disabled = true;
  try {
    const info = await api('/api/admin/updates/refresh', { method: 'POST' });
    state.updates = info;
    renderUpdates();
    showToast(info.version ? `Актуальная версия: v${info.version}` : 'Файлы обновлений не найдены.');
  } catch (err) {
    showToast(err.message);
  } finally {
    button.disabled = false;
  }
}

async function handleGenerate() {
  const days = Number($('daysSelect').value);
  const count = Number($('countSelect').value);
  const button = $('btnGenerate');
  button.disabled = true;

  try {
    const result = await api('/api/admin/keys', { method: 'POST', body: { days, count } });
    state.generated = result.keys || [];
    renderGenerated();
    showToast(`Сгенерировано ${state.generated.length} ключ(ей) на ${days} дн.`);
    await refresh();
  } catch (err) {
    showToast(err.message);
  } finally {
    button.disabled = false;
  }
}

async function handleRevoke(key) {
  const ok = window.confirm(`Отозвать ключ ${key}? Подписка перестанет работать сразу.`);
  if (!ok) return;

  try {
    await api(`/api/admin/keys/${encodeURIComponent(key)}/revoke`, { method: 'POST' });
    showToast(`Ключ ${key} отозван.`);
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleTableClick(event) {
  const copyButton = event.target.closest('[data-copy]');
  if (copyButton) {
    const copied = await copyText(copyButton.dataset.copy);
    if (copied) {
      flashCopied(copyButton, 'Копировать');
      showToast('Ключ скопирован в буфер обмена.');
    } else {
      showToast('Не удалось скопировать ключ.');
    }
    return;
  }

  const revokeButton = event.target.closest('[data-revoke]');
  if (revokeButton && !revokeButton.disabled) {
    await handleRevoke(revokeButton.dataset.revoke);
  }
}

async function handleCopyAll() {
  const text = state.generated.map((record) => record.key).join('\n');
  const copied = await copyText(text);
  if (copied) flashCopied($('btnCopyAll'), 'Копировать все');
  showToast(copied ? 'Все ключи скопированы.' : 'Не удалось скопировать ключи.');
}

/* ===== 0.9.65: «Кто сейчас онлайн» ======================================= */

function formatOnlineFor(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  if (total < 60) return `${total} с`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours} ч ${restMinutes} мин` : `${hours} ч`;
}

function renderOnline(data) {
  const body = $('onlineBody');
  if (!body) return;
  const rows = (data && Array.isArray(data.users)) ? data.users : [];
  body.textContent = '';

  const summary = $('onlineSummary');
  if (summary) {
    const sessions = data && typeof data.sessions === 'number' ? data.sessions : rows.length;
    summary.textContent = `Уникальных игроков: ${rows.length} · сокетов (чат + магазин): ${sessions}`;
  }
  const empty = $('onlineEmpty');
  if (empty) empty.hidden = rows.length > 0;

  for (const row of rows) {
    const tr = el('tr');
    tr.appendChild(el('td', '', row.username || '—'));

    const hwidTd = el('td');
    hwidTd.appendChild(el('span', 'mono', row.hwidMasked || '—'));
    tr.appendChild(hwidTd);

    tr.appendChild(el('td', row.isTrader ? 'vc-trader yes' : 'vc-trader', row.isTrader ? 'VIP' : '—'));
    tr.appendChild(el('td', 'mono', row.frameStyle || 'default'));
    tr.appendChild(el('td', 'mono', `${row.placeId || '—'}/${row.jobId || '—'}`));
    tr.appendChild(el('td', 'online-time', formatOnlineFor(row.onlineForSec)));
    body.appendChild(tr);
  }
}

async function refreshOnline() {
  const data = await api('/api/admin/online').catch(() => null);
  if (data && data.ok) renderOnline(data);
  return data;
}

async function openOnlineModal() {
  const modal = $('onlineModal');
  if (!modal) return;
  modal.hidden = false;
  $('btnOnlineClose').focus();
  try {
    await refreshOnline();
  } catch (err) {
    showToast(err.message);
  }
}

function closeOnlineModal() {
  const modal = $('onlineModal');
  if (modal) modal.hidden = true;
}

function bindOnlineUi() {
  const card = $('statOnlineCard');
  if (card) card.addEventListener('click', () => { openOnlineModal(); });
  const close = $('btnOnlineClose');
  if (close) close.addEventListener('click', closeOnlineModal);
  const modal = $('onlineModal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeOnlineModal();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeOnlineModal();
  });
}

/* ===== Polling ============================================================ */

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.token) refresh();
  }, POLL_MS);
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

/* ===== Init =============================================================== */

/* ===== 0.9.65: навигация по разделам (якоря + подсветка активного) ======= */

function navLinks() {
  return Array.from(document.querySelectorAll('.sidenav-link'));
}

function highlightNav(id) {
  const target = id ? `#${id}` : '';
  for (const link of navLinks()) {
    const active = target && link.getAttribute('href') === target;
    link.classList.toggle('active', Boolean(active));
  }
}

/** Раздел, заголовок которого ближе всего к sticky-панели навигации. */
function currentSectionId() {
  const sections = ['section-reports', 'section-keys', 'section-vc', 'section-updates']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!sections.length) return '';
  const probe = 150; // примерно высота topbar + sidenav
  let best = sections[0].id;
  for (const section of sections) {
    const top = section.getBoundingClientRect().top;
    if (top - probe <= 0) best = section.id;
    else break;
  }
  return best;
}

function bindSidenav() {
  const nav = $('sidenav');
  if (!nav) return;
  let framePending = false;
  const onScroll = () => {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      highlightNav(currentSectionId());
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  nav.addEventListener('click', (event) => {
    const link = event.target.closest('.sidenav-link');
    if (link) highlightNav(link.getAttribute('href'));
  });
  highlightNav(currentSectionId());
}

/* ===== 0.9.65: сворачиваемые панели (компактность) ======================== */

const COLLAPSE_KEY = 'voxly:admin-collapsed';

function readCollapsed() {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY);
    return raw ? new Set(JSON.parse(raw).filter((v) => typeof v === 'string')) : new Set();
  } catch (_) {
    return new Set();
  }
}

function writeCollapsed(set) {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set]));
  } catch (_) {
    /* localStorage может быть недоступен — просто не запоминаем */
  }
}

function panelSections() {
  const all = new Set();
  for (const node of document.querySelectorAll('.sidenav-link')) {
    const href = node.getAttribute('href') || '';
    if (href.startsWith('#')) all.add(href.slice(1));
  }
  return [...document.querySelectorAll('section[data-collapse-id]')];
}

function setPanelCollapsed(section, collapsed, persist = true) {
  if (!section) return;
  section.classList.toggle('collapsed', collapsed);
  const toggle = section.querySelector('.panel-toggle');
  if (toggle) toggle.setAttribute('aria-expanded', String(!collapsed));
  if (persist) {
    const id = section.getAttribute('data-collapse-id');
    const set = readCollapsed();
    if (collapsed) set.add(id); else set.delete(id);
    writeCollapsed(set);
  }
}

function bindCollapsible() {
  const stored = readCollapsed();
  for (const section of panelSections()) {
    const id = section.getAttribute('data-collapse-id');
    if (stored.has(id)) setPanelCollapsed(section, true, false);
    const toggle = section.querySelector('.panel-toggle');
    if (!toggle) continue;
    toggle.addEventListener('click', () => {
      setPanelCollapsed(section, !section.classList.contains('collapsed'));
    });
  }

  const collapseAll = (collapsed) => {
    for (const section of panelSections()) setPanelCollapsed(section, collapsed, false);
    const set = readCollapsed();
    if (collapsed) {
      for (const section of panelSections()) set.add(section.getAttribute('data-collapse-id'));
      writeCollapsed(set);
    } else {
      writeCollapsed(new Set());
    }
  };

  const collapseBtn = $('btnCollapseAll');
  const expandBtn = $('btnExpandAll');
  if (collapseBtn) collapseBtn.addEventListener('click', () => collapseAll(true));
  if (expandBtn) expandBtn.addEventListener('click', () => collapseAll(false));
}

function bindUi() {
  $('loginForm').addEventListener('submit', handleLogin);
  $('btnLogout').addEventListener('click', handleLogout);
  $('btnGenerate').addEventListener('click', handleGenerate);
  $('btnCopyAll').addEventListener('click', handleCopyAll);
  $('keysBody').addEventListener('click', handleTableClick);
  $('btnRefreshUpdates').addEventListener('click', handleRefreshUpdates);
  $('btnClearClosed').addEventListener('click', handleClearClosed);
  $('reportsList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-report-id][data-action]');
    if (button && !button.disabled) handleReportAction(button);
  });

  $('searchInput').addEventListener('input', (event) => {
    state.query = event.target.value;
    renderKeys();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.token) refresh();
  });
}

// Десктоп-оболочка может вписать токен на такт позже; короткое ожидание,
// чтобы не мигать формой пароля при автовходе.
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
  bindUi();
  bindSidenav();
  bindOnlineUi();
  bindCollapsible();

  if (!state.token) {
    if (window.voxlyDesktopToken) {
      setDesktopToken(window.voxlyDesktopToken);
    } else if (await waitForDesktopToken(1200)) {
      await tryDesktopLogin();
      if (window.VoxlyAdminShop && !$('dashboard').hidden) window.VoxlyAdminShop.boot();
      return;
    }
    if (state.token) return;
    showLogin('');
    return;
  }

  showDashboard();
  loadVoxCoin();
}

/* 0.9.65: init() вызывается в конце файла — после объявления vcState (TDZ:
   loadVoxCoin() читает vcState.bound, а const инициализируется позже). */
/* ===== 0.9.50: VoxCoin (VC) — коды, пользователи, витрина, журнал =========== */

const vcState = {
  codes: [],
  users: [],
  catalog: null,
  ledger: [],
  filter: 'all',
  sort: 'active',
  total: 0,
  loadedOnce: false,
  bound: false
};

function vcEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function vcFormatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)} `
    + `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function vcStatusLabel(status) {
  if (status === 'active') return '<span class="vc-status active">Активный</span>';
  if (status === 'activated') return '<span class="vc-status used">Активирован</span>';
  if (status === 'revoked') return '<span class="vc-status revoked">Отозван</span>';
  return `<span class="vc-status">${vcEscape(status)}</span>`;
}

async function vcLoadCodes() {
  const filter = vcState.filter === 'all' ? '' : `?status=${encodeURIComponent(vcState.filter)}`;
  const data = await api(`/api/admin/shop/codes${filter}`);
  if (!data || !data.ok) return;
  vcState.codes = Array.isArray(data.codes) ? data.codes : [];
  const s = data.stats && data.stats.codes ? data.stats.codes : {};
  const pill = $('codesPill');
  if (pill) pill.textContent = `активных: ${s.active || 0} · активировано: ${s.activated || 0}`;
  vcRenderCodes();
}

function vcRenderCodes() {
  const body = $('vcCodesBody');
  const empty = $('vcCodesEmpty');
  if (!body) return;
  body.textContent = '';
  if (!vcState.codes.length) {
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  for (const record of vcState.codes) {
    const tr = el('tr');
    const codeCell = el('td');
    const codeBtn = el('button', 'vc-code', record.code);
    codeBtn.type = 'button';
    codeBtn.title = 'Скопировать код';
    codeBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (await copyText(record.code)) flashCopied(codeBtn, record.code);
    });
    codeCell.appendChild(codeBtn);
    tr.appendChild(codeCell);
    tr.appendChild(el('td', 'vc-amount', `${record.amountVc}`));
    const statusCell = el('td');
    statusCell.innerHTML = vcStatusLabel(record.status);
    tr.appendChild(statusCell);
    tr.appendChild(el('td', 'dim', record.note || '—'));
    const who = record.activatedByName
      ? `${record.activatedByName}, ${vcFormatDate(record.activatedAt)}`
      : '—';
    tr.appendChild(el('td', 'dim', who));
    const actions = el('td', 'row-actions');
    if (record.status !== 'revoked') {
      const revokeBtn = el('button', 'ghost small danger', 'Отозвать');
      revokeBtn.type = 'button';
      revokeBtn.addEventListener('click', async () => {
        revokeBtn.disabled = true;
        try {
          const result = await api(`/api/admin/shop/codes/${encodeURIComponent(record.code)}/revoke`, { method: 'POST' });
          if (result && result.ok) { showToast('Код отозван'); await vcLoadCodes(); }
          else showToast((result && result.reason) || 'Не удалось отозвать');
        } finally { revokeBtn.disabled = false; }
      });
      actions.appendChild(revokeBtn);
      const deleteBtn = el('button', 'ghost small', 'Удалить');
      deleteBtn.type = 'button';
      deleteBtn.addEventListener('click', async () => {
        deleteBtn.disabled = true;
        try {
          const result = await api(`/api/admin/shop/codes/${encodeURIComponent(record.code)}`, { method: 'DELETE' });
          if (result && result.ok) { showToast('Код удалён'); await vcLoadCodes(); }
          else showToast((result && result.reason) || 'Не удалось удалить');
        } finally { deleteBtn.disabled = false; }
      });
      actions.appendChild(deleteBtn);
    }
    tr.appendChild(actions);
    body.appendChild(tr);
  }
}

async function vcGenerate(event) {
  event.preventDefault();
  const amount = Number($('vcCodeAmount').value);
  const count = Number($('vcCodeCount').value);
  const note = String($('vcCodeNote').value || '').trim();
  const button = $('btnVcGenerate');
  button.disabled = true;
  try {
    const result = await api('/api/admin/shop/codes', {
      method: 'POST',
      body: { amountVc: amount, count, note }
    });
    if (!result || !result.ok) {
      showToast((result && result.reason) || 'Не удалось сгенерировать коды');
      return;
    }
    vcState.codes = [...(result.codes || []), ...vcState.codes];
    const panel = $('vcGeneratedPanel');
    const list = $('vcGeneratedList');
    if (panel && list) {
      panel.hidden = false;
      $('vcGeneratedTitle').textContent = `Новые коды · ${result.amountVc} VC`;
      list.textContent = '';
      for (const record of result.codes) {
        const li = el('li', 'vc-generated-item');
        const code = el('code', '', record.code);
        const btn = el('button', 'ghost small', 'Копировать');
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          if (await copyText(record.code)) flashCopied(btn, 'Копировать');
        });
        li.appendChild(code);
        li.appendChild(btn);
        list.appendChild(li);
      }
    }
    showToast(`Создано кодов: ${(result.codes || []).length} × ${result.amountVc} VC`);
    vcRenderCodes();
  } finally {
    button.disabled = false;
  }
}

async function vcLoadUsers() {
  const q = String(($('vcUserSearch') && $('vcUserSearch').value) || '').trim();
  const data = await api(`/api/admin/shop/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  if (!data || !data.ok) return;
  vcState.users = Array.isArray(data.users) ? data.users : [];
  vcState.total = typeof data.total === 'number' ? data.total : vcState.users.length;
  vcRenderUsers();
}

// «Активность» пользователя: баланс, привилегии,и улучшения. Активные — сверху.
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
  const sort = vcState.sort || 'active';
  if (sort === 'name') {
    return list.sort((a, b) => String(a.displayName || a.username || '').localeCompare(String(b.displayName || b.username || ''), 'ru'));
  }
  if (sort === 'recent') {
    return list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  }
  // active: сначала «живые» профили, затем по свежести
  return list.sort((a, b) => (vcUserWeight(b) - vcUserWeight(a)) || (new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0)));
}

function vcUpdateUsersCount(shown) {
  const pill = $('vcUsersCount');
  if (pill) pill.textContent = `${shown} / ${vcState.total || shown}`;
}

function vcRenderUsers() {
  const body = $('vcUsersBody');
  const empty = $('vcUsersEmpty');
  if (!body) return;
  body.textContent = '';
  if (!vcState.users.length) {
    if (empty) empty.hidden = false;
    vcUpdateUsersCount(0);
    return;
  }
  if (empty) empty.hidden = true;
  const sorted = vcSortUsers(vcState.users);
  vcUpdateUsersCount(sorted.length);
  for (const user of sorted) {
    const tr = el('tr');
    const nameCell = el('td');
    const name = el('span', 'vc-user-name', user.displayName || user.username || user.id);
    nameCell.appendChild(name);
    if (user.hwid) {
      const hwid = el('span', 'vc-user-hwid', user.hwid.slice(0, 12) + '…');
      hwid.title = user.hwid;
      nameCell.appendChild(hwid);
    }
    tr.appendChild(nameCell);
    tr.appendChild(el('td', 'vc-amount', `${user.balanceVc}`));
    const trader = user.trader && user.trader.isTrader;
    tr.appendChild(el('td', trader ? 'vc-trader yes' : 'vc-trader',
      trader ? `до ${formatDate(user.trader.expiresAt)} (${user.trader.daysLeft} дн.)` : '—'));
    const upgrades = Object.keys(user.upgrades || {}).filter((id) => user.upgrades[id]);
    const flags = el('td', 'vc-user-flags');
    for (const [id, label] of [['hunt_slots_2', 'Слоты'], ['exclusive_nick_styles', 'Стили'], ['trade_highlight', 'Анонс']]) {
      const on = user.upgrades && user.upgrades[id] === true;
      flags.appendChild(el('span', on ? 'vc-flag on' : 'vc-flag', label));
    }
    tr.appendChild(flags);

    const activity = el('td', 'vc-user-activity',
      `${user.online ? '🟢 онлайн · ' : ''}${formatDate(user.updatedAt)}`);
    tr.appendChild(activity);
    const weight = vcUserWeight(user);
    if (weight === 0) tr.classList.add('is-idle');

    const actions = el('td', 'row-actions');
    const mkInput = (placeholder, cls) => {
      const input = document.createElement('input');
      input.type = 'number';
      input.className = cls || 'vc-inline-input';
      input.placeholder = placeholder;
      return input;
    };

    const delta = mkInput('±VC', 'vc-inline-input');
    const applyDelta = el('button', 'ghost small', '±');
    applyDelta.type = 'button';
    applyDelta.title = 'Начислить (+) или списать (−) VC';
    applyDelta.addEventListener('click', async () => {
      const value = Number(delta.value);
      if (!Number.isFinite(value) || value === 0) { showToast('Введите сумму (±VC)'); return; }
      applyDelta.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/balance`, {
          method: 'POST', body: { deltaVc: value, note: 'admin panel' }
        });
        if (result && result.ok) { showToast(`Баланс: ${result.balanceVc} VC`); await vcLoadUsers(); }
        else showToast((result && result.reason) || 'Не удалось изменить баланс');
      } finally { applyDelta.disabled = false; }
    });
    actions.appendChild(delta);
    actions.appendChild(applyDelta);

    const days = mkInput('±дн', 'vc-inline-input vc-inline-days');
    const applyVip = el('button', 'ghost small', 'VIP');
    applyVip.type = 'button';
    applyVip.title = 'Выдать (+дн) или снять (−дн) TRADER';
    applyVip.addEventListener('click', async () => {
      const value = Number(days.value);
      if (!Number.isFinite(value) || value === 0) { showToast('Введите дни (±)'); return; }
      applyVip.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/vip`, {
          method: 'POST', body: { days: value }
        });
        if (result && result.ok) { showToast('VIP обновлён'); await vcLoadUsers(); }
        else showToast((result && result.reason) || 'Не удалось изменить VIP');
      } finally { applyVip.disabled = false; }
    });
    actions.appendChild(days);
    actions.appendChild(applyVip);

    for (const [upgradeId, label] of [['hunt_slots_2', 'Слоты'], ['exclusive_nick_styles', 'Стили'], ['trade_highlight', 'Анонс']]) {
      const owned = user.upgrades && user.upgrades[upgradeId] === true;
      const btn = el('button', owned ? 'ghost small danger' : 'ghost small', owned ? `− ${label}` : `+ ${label}`);
      btn.type = 'button';
      btn.title = owned ? 'Снять улучшение' : 'Выдать улучшение';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/upgrade`, {
            method: 'POST', body: { upgradeId, grant: !owned }
          });
          if (result && result.ok) { await vcLoadUsers(); }
          else showToast((result && result.reason) || 'Не удалось');
        } finally { btn.disabled = false; }
      });
      actions.appendChild(btn);
    }

    const delBtn = el('button', 'ghost small btn-delete', 'Удалить');
    delBtn.type = 'button';
    delBtn.title = 'Удалить пользователя из экономики';
    delBtn.addEventListener('click', async () => {
      const nick = user.displayName || user.username || user.id;
      const hwidHint = user.hwid || 'без HWID';
      const ok = window.confirm(`Удалить пользователя «${nick}»?
HWID: ${hwidHint}

Баланс ${user.balanceVc} VC будет потерян безвозвратно.`);
      if (!ok) return;
      delBtn.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/delete`, {
          method: 'POST', body: { hwid: user.hwid }
        });
        if (result && result.ok) {
          showToast(`Удалён: ${nick}`);
          await vcLoadUsers();
          if (typeof vcQuickLoadUsers === 'function') vcQuickLoadUsers().catch(() => {});
        } else {
          showToast((result && result.reason) || 'Не удалось удалить пользователя');
        }
      } finally {
        delBtn.disabled = false;
      }
    });
    actions.appendChild(delBtn);

    tr.appendChild(actions);
    body.appendChild(tr);
  }
}

async function vcLoadCatalog() {
  const data = await api('/api/admin/shop/catalog');
  if (!data || !data.ok) return;
  vcState.catalog = data;
  const badge = $('vcShopBadge');
  if (badge && data.display) badge.value = data.display.shopBadge || '';
  vcRenderCatalog();
}

function vcRenderCatalog() {
  const body = $('vcCatalogBody');
  if (!body || !vcState.catalog) return;
  body.textContent = '';
  for (const item of vcState.catalog.items || []) {
    const tr = el('tr');
    const name = el('td', '', item.title);
    name.title = item.id;
    tr.appendChild(name);
    const priceCell = el('td');
    const price = document.createElement('input');
    price.type = 'number';
    price.min = '0';
    price.step = '1';
    price.className = 'vc-inline-input vc-price';
    price.value = String(item.priceVc);
    price.dataset.itemId = item.id;
    priceCell.appendChild(price);
    tr.appendChild(priceCell);
    const enabledCell = el('td');
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = item.enabled !== false;
    enabled.dataset.itemEnabled = item.id;
    enabledCell.appendChild(enabled);
    tr.appendChild(enabledCell);
    body.appendChild(tr);
  }
}

async function vcSaveCatalog() {
  const inputs = document.querySelectorAll('#vcCatalogBody input[data-item-id]');
  const items = [];
  for (const input of inputs) {
    items.push({ id: input.dataset.itemId, priceVc: Number(input.value), enabled: true });
  }
  document.querySelectorAll('#vcCatalogBody input[data-item-enabled]').forEach((checkbox) => {
    const item = items.find((candidate) => candidate.id === checkbox.dataset.itemEnabled);
    if (item) item.enabled = checkbox.checked;
  });
  const badge = $('vcShopBadge');
  const result = await api('/api/admin/shop/catalog', {
    method: 'PUT',
    body: { items, display: { shopBadge: badge ? badge.value : '' } }
  });
  if (result && result.ok) { showToast('Витрина сохранена'); await vcLoadCatalog(); }
  else showToast((result && result.reason) || 'Не удалось сохранить витрину');
}

const VC_LEDGER_LABELS = {
  code_redeemed: 'активация кода',
  purchase: 'покупка',
  codes_generated: 'генерация кодов',
  code_revoked: 'отзыв кода',
  code_deleted: 'удаление кода',
  admin_adjust: 'правка баланса',
  admin_vip: 'правка VIP',
  admin_upgrade: 'правка улучшения',
  nick_style: 'выбор стиля',
  catalog_update: 'правка витрины',
  user_created: 'новый профиль'
};

function vcRenderLedger() {
  const list = $('vcLedgerList');
  const empty = $('vcLedgerEmpty');
  if (!list) return;
  list.textContent = '';
  if (!vcState.ledger.length) {
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  for (const entry of vcState.ledger) {
    const li = el('li', 'vc-ledger-item');
    const label = VC_LEDGER_LABELS[entry.type] || entry.type;
    const parts = [vcFormatDate(entry.at), label];
    if (entry.code) parts.push(entry.code);
    if (entry.itemId) parts.push(entry.itemId);
    if (entry.amountVc) parts.push(`+${entry.amountVc} VC`);
    if (entry.priceVc) parts.push(`−${entry.priceVc} VC`);
    if (entry.deltaVc) parts.push(`${entry.deltaVc > 0 ? '+' : ''}${entry.deltaVc} VC`);
    if (entry.name) parts.push(entry.name);
    li.textContent = parts.join(' · ');
    list.appendChild(li);
  }
}

async function vcLoadLedger() {
  const data = await api('/api/admin/shop/ledger?limit=120');
  if (!data || !data.ok) return;
  vcState.ledger = Array.isArray(data.entries) ? data.entries : [];
  vcRenderLedger();
}

let vcUsersTimer = null;

function bindVcUi() {
  const form = $('vcCodeForm');
  if (form) form.addEventListener('submit', vcGenerate);
  document.querySelectorAll('#vcCodePresets [data-amount]').forEach((button) => {
    button.addEventListener('click', () => {
      $('vcCodeAmount').value = button.dataset.amount;
    });
  });
  const copyAll = $('btnVcCopyAll');
  if (copyAll) {
    copyAll.addEventListener('click', async () => {
      const codes = vcState.codes.map((record) => record.code).join('\n');
      if (codes && await copyText(codes)) flashCopied(copyAll, 'Копировать все');
    });
  }
  document.querySelectorAll('#vcCodeFilters .vc-filter').forEach((button) => {
    button.addEventListener('click', async () => {
      document.querySelectorAll('#vcCodeFilters .vc-filter').forEach((other) => other.classList.remove('active'));
      button.classList.add('active');
      vcState.filter = button.dataset.status;
      await vcLoadCodes().catch(() => {});
    });
  });
  const search = $('vcUserSearch');
  if (search) {
    search.addEventListener('input', () => {
      if (vcUsersTimer) clearTimeout(vcUsersTimer);
      vcUsersTimer = setTimeout(() => { vcLoadUsers().catch(() => {}); }, 350);
    });
  }
  document.querySelectorAll('#vcUserFilters .vc-filter').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('#vcUserFilters .vc-filter').forEach((other) => other.classList.remove('active'));
      button.classList.add('active');
      vcState.sort = button.dataset.sort || 'active';
      vcRenderUsers();
    });
  });
  const save = $('btnVcSaveCatalog');
  if (save) save.addEventListener('click', () => { vcSaveCatalog().catch(() => {}); });
  const ledger = $('btnVcLedgerRefresh');
  if (ledger) ledger.addEventListener('click', () => { vcLoadLedger().catch(() => {}); });
}

async function vcLoadAll() {
  await Promise.all([
    vcLoadCodes().catch(() => {}),
    vcLoadUsers().catch(() => {}),
    vcLoadCatalog().catch(() => {}),
    vcLoadLedger().catch(() => {})
  ]);
  vcState.loadedOnce = true;
}

// ===== 0.9.56: Быстрое начисление VoxCoin по нику ========================
let vcQuickSelectedKey = null;

async function vcQuickLoadUsers() {
  const select = $('vcQuickUserSelect');
  if (!select) return;
  const data = await api('/api/admin/shop/users');
  if (!data || !data.ok) return;
  const users = Array.isArray(data.users) ? data.users : [];
  select.textContent = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.disabled = true;
  placeholder.selected = true;
  placeholder.textContent = '— выбери игрока —';
  select.appendChild(placeholder);
  for (const u of users) {
    const opt = document.createElement('option');
    opt.value = u.key;
    const online = u.online ? '🟢' : '⚪';
    const name = u.displayName || u.username || u.id || u.key;
    opt.textContent = `${online} ${name} — ${u.balanceVc} VC`;
    opt.dataset.balance = u.balanceVc;
    opt.dataset.online = u.online ? '1' : '0';
    opt.dataset.hwid = u.hwid || '';
    opt.dataset.upgrades = Object.keys(u.upgrades || {}).filter((k) => u.upgrades[k]).join(', ');
    select.appendChild(opt);
  }
}

function vcQuickShowSelected() {
  const select = $('vcQuickUserSelect');
  const amounts = $('vcQuickAmounts');
  const info = $('vcQuickInfo');
  if (!select || !amounts || !info) return;
  const key = select.value;
  if (!key) {
    amounts.hidden = true;
    info.hidden = true;
    vcQuickSelectedKey = null;
    return;
  }
  const opt = select.options[select.selectedIndex];
  vcQuickSelectedKey = key;
  amounts.hidden = false;
  info.hidden = false;
  const online = opt.dataset.online === '1' ? '<span class="online">онлайн</span>' : 'офлайн';
  const balance = parseInt(opt.dataset.balance, 10) || 0;
  const upgrades = opt.dataset.upgrades || '—';
  info.innerHTML = `Баланс: <span class="balance">${balance} VC</span> · ${online} · HWID: ${opt.dataset.hwid || '—'} · Апгрейды: <span class="upgrades">${upgrades || '—'}</span>`;
}

async function vcQuickGrant(delta) {
  if (!vcQuickSelectedKey) { showToast('Сначала выбери игрока'); return; }
  try {
    const result = await api(`/api/admin/shop/users/${encodeURIComponent(vcQuickSelectedKey)}/balance`, {
      method: 'POST',
      body: { deltaVc: delta, note: 'quick grant' }
    });
    if (result && result.ok) {
      showToast(`+${delta} VC → баланс ${result.balanceVc} VC`);
      await vcQuickLoadUsers();
      const select = $('vcQuickUserSelect');
      if (select) {
        select.value = vcQuickSelectedKey;
        vcQuickShowSelected();
      }
    } else {
      showToast((result && result.reason) || 'Не удалось начислить');
    }
  } catch (err) {
    console.error('[vc-quick:grant]', err);
    showToast('Ошибка связи с сервером');
  }
}

async function vcQuickResetUpgrades() {
  if (!vcQuickSelectedKey) { showToast('Сначала выбери игрока'); return; }
  const btn = $('vcQuickResetUpgrades');
  if (btn) btn.disabled = true;
  try {
    for (const upgradeId of ['hunt_slots_2', 'exclusive_nick_styles', 'trade_highlight']) {
      await api(`/api/admin/shop/users/${encodeURIComponent(vcQuickSelectedKey)}/upgrade`, {
        method: 'POST',
        body: { upgradeId, grant: false }
      });
    }
    showToast('Апгрейды сброшены (для теста)');
    await vcQuickLoadUsers();
    const select = $('vcQuickUserSelect');
    if (select) {
      select.value = vcQuickSelectedKey;
      vcQuickShowSelected();
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindVcQuickUi() {
  const select = $('vcQuickUserSelect');
  if (select) select.addEventListener('change', vcQuickShowSelected);

  document.querySelectorAll('#vcQuickAmounts [data-delta]').forEach((btn) => {
    btn.addEventListener('click', () => vcQuickGrant(Number(btn.dataset.delta)));
  });

  const apply = $('vcQuickApply');
  if (apply) {
    apply.addEventListener('click', () => {
      const input = $('vcQuickCustom');
      const value = Number(input && input.value);
      if (!Number.isFinite(value) || value === 0) { showToast('Введи сумму'); return; }
      vcQuickGrant(value);
    });
  }

  const reset = $('vcQuickResetUpgrades');
  if (reset) reset.addEventListener('click', vcQuickResetUpgrades);
}

// Wrap bindVcUi to also bind quick UI
const originalBindVcUi = bindVcUi;
bindVcUi = function() {
  if (typeof originalBindVcUi === 'function') originalBindVcUi();
  bindVcQuickUi();
};

// Wrap vcLoadAll to also load quick users
const originalVcLoadAll = vcLoadAll;
vcLoadAll = async function() {
  if (typeof originalVcLoadAll === 'function') await originalVcLoadAll();
  await vcQuickLoadUsers().catch(() => {});
};

// 0.9.52: секция VoxCoin грузится ЯВНО при успешном логине и восстановлении
// сессии (см. loadVoxCoin() ниже), а не через перехват showDashboard.
function loadVoxCoin() {
  if (!state.token) return Promise.resolve();
  if (!vcState.bound) {
    bindVcUi();
    vcState.bound = true;
  }
  return vcLoadAll().catch(() => {});
}

window.VoxlyAdminShop = {
  boot: loadVoxCoin,
  refresh: vcLoadAll
};

// 0.9.65: запуск в конце файла — vcState и все объявленные ниже функции уже
// инициализированы (раньше init() падал в TDZ: vcState объявлялся после).
init();
