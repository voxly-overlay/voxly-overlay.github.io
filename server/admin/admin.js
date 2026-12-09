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
  reports: [],
  vc: { codes: [], users: [], catalog: null, ledger: [], filter: 'all', sort: 'active', total: 0 },
  promoCodes: [],
  generated: [],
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
  try { payload = await response.json(); } catch (_) { payload = null; }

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
  if (message) { error.textContent = message; error.hidden = false; } else { error.hidden = true; }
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
    if (!response.ok || !payload.ok) throw new Error((payload && payload.reason) || 'Неверный пароль.');
    setToken(payload.token);
    $('passwordInput').value = '';
    showDashboard();
    await refresh();
    loadVoxCoin();
  } catch (err) {
    const error = $('loginError');
    error.textContent = err.message;
    error.hidden = false;
  } finally { button.disabled = false; }
}

async function handleLogout() {
  try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {}
  setToken('');
  showLogin('');
}

/* ===== Rendering ========================================================== */

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  const online = $('statOnline'); if (online) online.textContent = String(stats.online || 0);
  const traders = $('statTraders'); if (traders) traders.textContent = String(stats.activeTraders || 0);
  const openReports = $('statOpenReports'); if (openReports) openReports.textContent = String(stats.openReports || 0);
  const users = $('statUsers'); if (users) users.textContent = String(state.vc.users.length || 0);
}

function formatTime(ts) {
  if (!ts) return '—';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function badge(className, text) { return el('span', `badge ${className}`, text); }

/* ===== Tab 2: TRADER ключи ================================================ */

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
  const body = $('keysBody'); if (!body) return;
  const rows = filteredKeys();
  body.textContent = '';
  const empty = $('keysEmpty');
  if (!rows.length) {
    if (empty) empty.hidden = false;
    empty.textContent = state.keys.length ? 'Ничего не найдено по запросу.' : 'Ключей пока нет — сгенерируйте первую партию.';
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
    statusTd.appendChild(el('span', `badge ${info.cls}`, info.label)); tr.appendChild(statusTd);
    const nameTd = document.createElement('td');
    nameTd.textContent = record.boundUsername || '—';
    if (!record.boundUsername) nameTd.className = 'dim';
    tr.appendChild(nameTd);
    const hwidTd = document.createElement('td');
    const hwid = record.boundHwid || '';
    hwidTd.appendChild(el('span', 'mono', hwid ? `${hwid.slice(0, 12)}…` : '—'));
    if (hwid) hwidTd.title = hwid;
    tr.appendChild(hwidTd);
    const expiryTd = document.createElement('td');
    if (record.status === 'active') expiryTd.textContent = `${record.daysLeft} дн. из ${record.days}`;
    else { expiryTd.textContent = `${record.days} дн.`; expiryTd.className = 'dim'; }
    tr.appendChild(expiryTd);
    const actionTd = document.createElement('td');
    const revokeBtn = el('button', 'revoke-btn', 'Отозвать');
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
  $('generatedTitle').textContent = `Новые ключи (${state.generated.length} шт.)`;
  for (const record of state.generated) {
    const item = document.createElement('li');
    item.appendChild(el('span', '', record.key));
    const copyBtn = el('button', 'icon-btn', 'Копировать');
    copyBtn.type = 'button'; copyBtn.dataset.copy = record.key;
    item.appendChild(copyBtn); list.appendChild(item);
  }
}

/* ===== Tab 3: Жалобы ====================================================== */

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
  statusTd.appendChild(el('span', `badge ${infoCls}`, REPORT_STATUS_LABELS[report.status] || report.status)); tr.appendChild(statusTd);
  const reasonTd = document.createElement('td'); reasonTd.textContent = report.reason || '—'; tr.appendChild(reasonTd);
  const actionsTd = document.createElement('td');
  if (report.status === 'open') {
    const actions = el('div', 'row-actions');
    const mk = (label, action, cls) => {
      const btn = el('button', `ghost small ${cls}`, label);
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
  const pill = $('reportsPill'); if (pill) { const openCount = rows.filter((r) => r.status === 'open').length; pill.textContent = `открытых: ${openCount}`; }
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
    const result = await api(`/api/admin/reports/${encodeURIComponent(id)}/${action}`, { method: 'POST', body });
    let message = 'Готово';
    if (action === 'reject') message = `Жалоба отклонена как ложная. Ложных у отправителя: ${result.reporterFalseCount || 0}`;
    if (action === 'warn') message = result.delivered ? 'Предупреждение отправлено.' : 'Жалоба закрыта (игрок офлайн).';
    if (action === 'mute') message = 'Выдан мут 1 ч.';
    if (action === 'ban') message = 'Игрок забанен по HWID + IP.';
    showToast(message); await refresh();
  } catch (err) { showToast(err.message); button.disabled = false; button.textContent = label; }
}

async function handleClearClosed() {
  if (!window.confirm('Удалить все закрытые жалобы? Открытые останутся.')) return;
  try {
    const result = await api('/api/admin/reports/clear-closed', { method: 'POST' });
    showToast(`Удалено закрытых: ${result.removed}`); await refresh();
  } catch (err) { showToast(err.message); }
}

/* ===== Tab 3: Рефералы ==================================================== */

function renderReferrals() {
  const body = $('referralsBody'); if (!body) return;
  const data = state.referrals || { stats: {}, rows: [] };
  const stats = data.stats || {};
  const totals = $('referralPill'); if (totals) totals.textContent = `приглашено: ${stats.invited || 0} · квалифицировано: ${stats.qualified || 0}`;
  body.textContent = '';
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const empty = $('referralsEmpty'); if (empty) empty.hidden = rows.length > 0;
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

/* ===== Tab 4: Обновления ================================================== */

function renderUpdates() {
  const info = state.updates;
  const version = $('updateVersion'); const file = $('updateFile'); const source = $('updateSource');
  if (!info) { if (version) version.textContent = '—'; if (file) file.textContent = 'Данные об обновлениях недоступны.'; if (source) source.textContent = ''; return; }
  if (version) version.textContent = info.version ? `v${info.version}` : '—';
  if (file) { if (info.fileName) { file.textContent = `${info.fileName} · ${formatBytes(info.size)}`; file.title = info.updatedAt ? `Файл от ${new Date(info.updatedAt).toLocaleString('ru-RU')}` : info.fileName; } else { file.textContent = 'Файла пока нет.'; file.title = ''; } }
  if (source) source.textContent = info.source === 'latest.json' ? 'метаданные latest.json' : '';
}

/* ===== Tab 4: Витрина магазина ============================================ */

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
    const enabled = document.createElement('input'); enabled.type = 'checkbox'; enabled.checked = item.enabled !== false; enabled.dataset.itemId = item.id;
    enabledCell.appendChild(enabled); tr.appendChild(enabledCell);
    body.appendChild(tr);
  }
}

async function saveCatalog() {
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
  const result = await api('/api/admin/shop/catalog', { method: 'PUT', body: { items, display: { shopBadge: badgeInput ? badgeInput.value : '' } } });
  if (result && result.ok) { showToast('Витрина сохранена'); await loadVoxCoin(); }
  else showToast((result && result.reason) || 'Не удалось сохранить витрину');
}

/* ===== Tab 4: Журнал операций ============================================= */

function renderLedger() {
  const list = $('ledgerList'); if (!list) return;
  list.textContent = '';
  const entries = state.vc.ledger || [];
  const empty = $('ledgerEmpty'); if (empty) empty.hidden = entries.length > 0;
  const LABELS = { code_redeemed: 'активация кода', purchase: 'покупка', codes_generated: 'генерация кодов', code_revoked: 'отзыв кода', code_deleted: 'удаление кода', admin_adjust: 'правка баланса', admin_vip: 'правка VIP', admin_upgrade: 'правка улучшения', nick_style: 'выбор стиля', catalog_update: 'правка витрины', user_created: 'новый профиль' };
  for (const entry of entries) {
    const li = el('li', 'vc-ledger-item');
    const label = LABELS[entry.type] || entry.type;
    const parts = [vcFormatDate(entry.at), label];
    if (entry.code) parts.push(entry.code);
    if (entry.itemId) parts.push(entry.itemId);
    if (entry.amountVc) parts.push(`+${entry.amountVc} VC`);
    if (entry.priceVc) parts.push(`−${entry.priceVc} VC`);
    if (entry.deltaVc) parts.push(`${entry.deltaVc > 0 ? '+' : ''}${entry.deltaVc} VC`);
    if (entry.name) parts.push(entry.name);
    li.textContent = parts.join(' · '); list.appendChild(li);
  }
}

/* ===== Tab 1: VoxCoin и игроки ============================================ */

function vcFormatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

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
  if (sort === 'name') return list.sort((a, b) => String(a.displayName || a.username || '').localeCompare(String(b.displayName || b.username || ''), 'ru'));
  if (sort === 'recent') return list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  return list.sort((a, b) => (vcUserWeight(b) - vcUserWeight(a)) || (new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0)));
}

function renderPlayers() {
  const body = $('vcPlayersBody'); if (!body) return;
  body.textContent = '';
  const users = state.vc.users || [];
  if (!users.length) { const empty = $('vcPlayersEmpty'); if (empty) empty.hidden = false; const pill = $('vcPlayersCount'); if (pill) pill.textContent = `0 / ${state.vc.total || 0}`; return; }
  const empty = $('vcPlayersEmpty'); if (empty) empty.hidden = true;
  const pill = $('vcPlayersCount'); if (pill) pill.textContent = `${users.length} / ${state.vc.total || users.length}`;
  const sorted = vcSortUsers(users);
  const fragment = document.createDocumentFragment();
  for (const user of sorted) {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    const name = el('span', 'vc-user-name', user.displayName || user.username || user.id); nameCell.appendChild(name);
    if (user.hwid) { const hwid = el('span', 'vc-user-hwid', user.hwid.slice(0, 12) + '…'); hwid.title = user.hwid; nameCell.appendChild(hwid); }
    tr.appendChild(nameCell);
    tr.appendChild(el('td', 'vc-amount', `${user.balanceVc || 0}`));
    const trader = user.trader && user.trader.isTrader;
    tr.appendChild(el('td', trader ? 'vc-trader yes' : 'vc-trader', trader ? `до ${formatDate(user.trader.expiresAt)}` : '—'));
    const upgrades = Object.keys(user.upgrades || {}).filter((id) => user.upgrades[id]);
    const flags = el('td', 'vc-user-flags');
    for (const [id, label] of [['hunt_slots_2', 'Слоты'], ['exclusive_nick_styles', 'Стили'], ['trade_highlight', 'Анонс']]) {
      const on = user.upgrades && user.upgrades[id] === true;
      flags.appendChild(el('span', on ? 'vc-flag on' : 'vc-flag', label));
    }
    tr.appendChild(flags);
    const activity = el('td', 'vc-user-activity', `${user.online ? '🟢 онлайн · ' : ''}${formatDate(user.updatedAt)}`);
    tr.appendChild(activity);
    const weight = vcUserWeight(user); if (weight === 0) tr.classList.add('is-idle');
    const actions = el('td', 'row-actions');
    const delta = document.createElement('input'); delta.type = 'number'; delta.className = 'vc-inline-input'; delta.placeholder = '±VC';
    actions.appendChild(delta);
    const applyDelta = el('button', 'ghost small', '±'); applyDelta.type = 'button'; applyDelta.title = 'Начислить (+) или списать (−) VC';
    applyDelta.addEventListener('click', async () => {
      const value = Number(delta.value); if (!Number.isFinite(value) || value === 0) { showToast('Введите сумму (±VC)'); return; }
      applyDelta.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/balance`, { method: 'POST', body: { deltaVc: value, note: 'admin panel' } });
        if (result && result.ok) { showToast(`Баланс: ${result.balanceVc} VC`); await loadVoxCoin(); }
        else showToast((result && result.reason) || 'Не удалось изменить баланс');
      } finally { applyDelta.disabled = false; }
    });
    actions.appendChild(applyDelta);
    const days = document.createElement('input'); days.type = 'number'; days.className = 'vc-inline-input vc-inline-days'; days.placeholder = '±дн';
    actions.appendChild(days);
    const applyVip = el('button', 'ghost small', 'VIP'); applyVip.type = 'button'; applyVip.title = 'Выдать (+дн) или снять (−дн) TRADER';
    applyVip.addEventListener('click', async () => {
      const value = Number(days.value); if (!Number.isFinite(value) || value === 0) { showToast('Введите дни (±)'); return; }
      applyVip.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/vip`, { method: 'POST', body: { days: value } });
        if (result && result.ok) { showToast('VIP обновлён'); await loadVoxCoin(); }
        else showToast((result && result.reason) || 'Не удалось изменить VIP');
      } finally { applyVip.disabled = false; }
    });
    actions.appendChild(applyVip);
    for (const [upgradeId, label] of [['hunt_slots_2', 'Слоты'], ['exclusive_nick_styles', 'Стили'], ['trade_highlight', 'Анонс']]) {
      const owned = user.upgrades && user.upgrades[upgradeId] === true;
      const btn = el('button', owned ? 'ghost small danger' : 'ghost small', owned ? `− ${label}` : `+ ${label}`);
      btn.type = 'button'; btn.title = owned ? 'Снять улучшение' : 'Выдать улучшение';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/upgrade`, { method: 'POST', body: { upgradeId, grant: !owned } });
          if (result && result.ok) { await loadVoxCoin(); }
          else showToast((result && result.reason) || 'Не удалось');
        } finally { btn.disabled = false; }
      });
      actions.appendChild(btn);
    }
    const delBtn = el('button', 'ghost small btn-delete', 'Удалить'); delBtn.type = 'button'; delBtn.title = 'Удалить пользователя из экономики';
    delBtn.addEventListener('click', async () => {
      const nick = user.displayName || user.username || user.id; const hwidHint = user.hwid || 'без HWID';
      const ok = window.confirm(`Удалить пользователя «${nick}»?\nHWID: ${hwidHint}\n\nБаланс ${user.balanceVc || 0} VC будет потерян безвозвратно.`);
      if (!ok) return; delBtn.disabled = true;
      try {
        const result = await api(`/api/admin/shop/users/${encodeURIComponent(user.key)}/delete`, { method: 'POST', body: { hwid: user.hwid } });
        if (result && result.ok) { showToast(`Удалён: ${nick}`); await loadVoxCoin(); }
        else showToast((result && result.reason) || 'Не удалось удалить пользователя');
      } finally { delBtn.disabled = false; }
    });
    actions.appendChild(delBtn);
    tr.appendChild(actions); fragment.appendChild(tr);
  }
  body.appendChild(fragment);
}

/* ===== Tab 1: Промокоды VoxCoin =========================================== */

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
    codeBtn.addEventListener('click', async (event) => { event.stopPropagation(); if (await copyText(record.code || record.codeVc || '')) flashCopied(codeBtn, codeVal); });
    codeTd.appendChild(codeBtn); tr.appendChild(codeTd);
    tr.appendChild(el('td', 'vc-amount', `${record.amountVc || record.value || '—'}`));
    const statusCls = record.status === 'active' ? 'active' : record.status === 'activated' ? 'used' : 'revoked';
    const statusLabel = record.status === 'active' ? 'Активный' : record.status === 'activated' ? 'Активирован' : 'Отозван';
    const statusCell = document.createElement('td');
    statusCell.appendChild(el('span', `vc-status ${statusCls}`, statusLabel)); tr.appendChild(statusCell);
    tr.appendChild(el('td', 'dim', record.note || '—'));
    const actions = el('td', 'row-actions');
    if (record.status !== 'revoked') {
      const revokeBtn = el('button', 'ghost small danger', 'Отозвать');
      revokeBtn.type = 'button';
      revokeBtn.addEventListener('click', async () => {
        revokeBtn.disabled = true;
        try {
          const codeValue = record.code || record.codeVc;
          const result = await api(`/api/admin/shop/codes/${encodeURIComponent(codeValue)}/revoke`, { method: 'POST' });
          if (result && result.ok) { showToast('Код отозван'); await loadVoxCoin(); }
          else showToast((result && result.reason) || 'Не удалось отозвать');
        } finally { revokeBtn.disabled = false; }
      });
      actions.appendChild(revokeBtn);
    }
    tr.appendChild(actions); body.appendChild(tr);
  }
}

/* ===== Tab 1: Начисление / списание VC ==================================== */

let vcGrantSelectedKey = null;

async function vcLoadGrantUsers() {
  const select = $('vcGrantSelect'); if (!select) return;
  const data = await api('/api/admin/shop/users');
  if (!data || !data.ok) return;
  const users = Array.isArray(data.users) ? data.users : [];
  select.textContent = '';
  const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.disabled = true; placeholder.selected = true; placeholder.textContent = '— выбери игрока —';
  select.appendChild(placeholder);
  for (const u of users) {
    const opt = document.createElement('option'); opt.value = u.key;
    const online = u.online ? '🟢' : '⚪';
    const name = u.displayName || u.username || u.id || u.key;
    opt.textContent = `${online} ${name} — ${u.balanceVc || 0} VC`;
    opt.dataset.balance = u.balanceVc || 0; opt.dataset.online = u.online ? '1' : '0'; opt.dataset.hwid = u.hwid || '';
    select.appendChild(opt);
  }
}

function vcGrantShowSelected() {
  const select = $('vcGrantSelect'); const info = $('vcGrantInfo');
  if (!select || !info) return;
  const key = select.value;
  if (!key) { info.hidden = true; vcGrantSelectedKey = null; return; }
  const opt = select.options[select.selectedIndex];
  vcGrantSelectedKey = key; info.hidden = false;
  const online = opt.dataset.online === '1' ? '<span style="color:#34d399">онлайн</span>' : 'офлайн';
  const balance = parseInt(opt.dataset.balance, 10) || 0;
  const hwid = opt.dataset.hwid || '—';
  info.innerHTML = `Баланс: <span style="color:#fbbf24">${balance} VC</span> · ${online} · HWID: ${hwid}`;
}

async function vcGrantDelta(isPlus) {
  const manual = $('vcGrantManual').value.trim();
  const amountInput = $('vcGrantAmount');
  const amount = Number(amountInput ? amountInput.value : 0);
  const targetValue = manual || vcGrantSelectedKey;
  if (!targetValue) { showToast('Выбери игрока или введи ник/HWID'); return; }

  const button = isPlus ? $('vcGrantPlus') : $('vcGrantMinus');
  if (button) button.disabled = true;
  try {
    const delta = isPlus ? amount : -amount;
    const result = await api(`/api/admin/shop/users/${encodeURIComponent(targetValue)}/balance`, { method: 'POST', body: { deltaVc: delta, note: 'admin panel' } });
    if (result && result.ok) {
      showToast(`${delta > 0 ? '+' : ''}${amount} VC → баланс ${result.balanceVc} VC`);
      if (manual) { amountInput.value = ''; $('vcGrantManual').value = ''; }
      else { await vcLoadGrantUsers(); const select = $('vcGrantSelect'); if (select) { select.value = vcGrantSelectedKey; vcGrantShowSelected(); } }
      await loadVoxCoin();
    } else showToast((result && result.reason) || 'Не удалось изменить баланс');
  } catch (err) { showToast('Ошибка связи с сервером'); } finally { if (button) button.disabled = false; }
}

/* ===== Tab 1: Генерация промокодов ======================================== */

async function vcGeneratePromo() {
  const amountSelect = $('promoAmount'); const noteInput = $('promoNote');
  const amount = Number(amountSelect ? amountSelect.value : 149);
  const note = String(noteInput ? noteInput.value : '').trim();
  const button = $('btnPromoGenerate'); button.disabled = true;
  try {
    const result = await api('/api/admin/shop/codes', { method: 'POST', body: { amountVc: amount, count: 1, note } });
    if (!result || !result.ok) { showToast((result && result.reason) || 'Не удалось сгенерировать код'); return; }
    showToast(`Создан код · ${result.amountVc || amount} VC`);
    noteInput.value = ''; await loadVoxCoin();
  } finally { button.disabled = false; }
}

/* ===== Actions ============================================================ */

function stateSignature(stats, keys, reports, updates, referrals) {
  return JSON.stringify([ stats && stats.online, stats && stats.activeTraders, stats && stats.totalKeys, stats && stats.openReports, stats && stats.sessionReports, keys.length, reports.length, reports.map((row) => `${row.id}:${row.status}`).join(','), updates && updates.version, updates && updates.size, referrals && referrals.rows ? referrals.rows.length : 0 ]);
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const [stats, keys, updates, referrals, reports] = await Promise.all([
      api('/api/admin/stats'), api('/api/admin/keys'), api('/api/admin/updates').catch(() => null),
      api('/api/admin/referrals').catch(() => null), api('/api/admin/reports').catch(() => null)
    ]);
    const keyList = keys.keys || [];
    const reportRows = reports && Array.isArray(reports.rows) ? reports.rows : [];
    const signature = stateSignature(stats, keyList, reportRows, updates, referrals);
    state.stats = stats; state.keys = keyList; state.updates = updates; state.referrals = referrals; state.reports = reportRows;
    if (keys.stats) state.stats.traders = keys.stats;
    if (signature !== state.lastSignature) {
      state.lastSignature = signature;
      renderStats(); renderKeys(); renderGenerated(); renderUpdates(); renderReferrals(); renderReports();
    }
    $('serverPill').classList.remove('offline'); $('serverPillText').textContent = 'Сервер онлайн';
    const onlineModal = $('onlineModal'); if (onlineModal && !onlineModal.hidden) refreshOnline().catch(() => {});
  } catch (err) { if (err.message === 'unauthorized') return; $('serverPill').classList.add('offline'); $('serverPillText').textContent = 'Нет связи с сервером'; console.error('[admin:refresh]', err.message); } finally { state.refreshing = false; }
}

/* ===== Десктоп-авто-вход ================================================== */

function setDesktopToken(token) { state.desktopToken = String(token || ''); if (!state.token) tryDesktopLogin(); }

async function tryDesktopLogin() {
  if (state.token || state.desktopAttempted || !state.desktopToken) return;
  state.desktopAttempted = true;
  try {
    const response = await fetch('/api/admin/desktop-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ desktopToken: state.desktopToken }) });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error('desktop-login rejected');
    setToken(payload.token); showDashboard(); await refresh(); loadVoxCoin();
  } catch (err) { state.desktopAttempted = false; console.warn('[admin:desktop-login]', err.message); showLogin(''); }
}

if (window.voxlyDesktopToken) setDesktopToken(window.voxlyDesktopToken);
window.addEventListener('voxly:desktop-token', (event) => { setDesktopToken(event && event.detail); });

async function handleRefreshUpdates() {
  const button = $('btnRefreshUpdates'); button.disabled = true;
  try {
    const info = await api('/api/admin/updates/refresh', { method: 'POST' });
    state.updates = info; renderUpdates();
    showToast(info.version ? `Актуальная версия: v${info.version}` : 'Файлы обновлений не найдены.');
  } catch (err) { showToast(err.message); } finally { button.disabled = false; }
}

async function handleGenerate() {
  const days = Number($('daysSelect').value); const count = Number($('countSelect').value);
  const button = $('btnGenerate'); button.disabled = true;
  try {
    const result = await api('/api/admin/keys', { method: 'POST', body: { days, count } });
    state.generated = result.keys || []; renderGenerated();
    showToast(`Сгенерировано ${state.generated.length} ключ(ей) на ${days} дн.`); await refresh();
  } catch (err) { showToast(err.message); } finally { button.disabled = false; }
}

async function handleRevoke(key) {
  if (!window.confirm(`Отозвать ключ ${key}? Подписка перестанет работать сразу.`)) return;
  try { await api(`/api/admin/keys/${encodeURIComponent(key)}/revoke`, { method: 'POST' }); showToast(`Ключ ${key} отозван.`); await refresh(); } catch (err) { showToast(err.message); }
}

async function handleTableClick(event) {
  const copyButton = event.target.closest('[data-copy]');
  if (copyButton) { const copied = await copyText(copyButton.dataset.copy); if (copied) { flashCopied(copyButton, 'Копировать'); showToast('Ключ скопирован в буфер обмена.'); } else showToast('Не удалось скопировать ключ.'); return; }
  const revokeButton = event.target.closest('[data-revoke]'); if (revokeButton && !revokeButton.disabled) await handleRevoke(revokeButton.dataset.revoke);
}

async function handleCopyAll() {
  const text = state.generated.map((record) => record.key).join('\n'); const copied = await copyText(text);
  if (copied) flashCopied($('btnCopyAll'), 'Копировать все');
  showToast(copied ? 'Все ключи скопированы.' : 'Не удалось скопировать ключи.');
}

/* ===== Онлайн ============================================================= */

function formatOnlineFor(seconds) {
  const total = Math.max(0, Number(seconds) || 0); if (total < 60) return `${total} с`;
  const minutes = Math.floor(total / 60); if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60); const restMinutes = minutes % 60;
  return restMinutes ? `${hours} ч ${restMinutes} мин` : `${hours} ч`;
}

function renderOnline(data) {
  const body = $('onlineBody'); if (!body) return;
  const rows = (data && Array.isArray(data.users)) ? data.users : []; body.textContent = '';
  const summary = $('onlineSummary'); if (summary) { const sessions = data && typeof data.sessions === 'number' ? data.sessions : rows.length; summary.textContent = `Уникальных игроков: ${rows.length} · сокетов: ${sessions}`; }
  const empty = $('onlineEmpty'); if (empty) empty.hidden = rows.length > 0;
  for (const row of rows) {
    const tr = el('tr'); tr.appendChild(el('td', '', row.username || '—'));
    const hwidTd = el('td'); hwidTd.appendChild(el('span', 'mono', row.hwidMasked || '—')); tr.appendChild(hwidTd);
    tr.appendChild(el('td', row.isTrader ? 'vc-trader yes' : 'vc-trader', row.isTrader ? 'VIP' : '—'));
    tr.appendChild(el('td', 'mono', row.frameStyle || 'default'));
    tr.appendChild(el('td', 'mono', `${row.placeId || '—'}/${row.jobId || '—'}`));
    tr.appendChild(el('td', 'online-time', formatOnlineFor(row.onlineForSec)));
    body.appendChild(tr);
  }
}

async function refreshOnline() { const data = await api('/api/admin/online').catch(() => null); if (data && data.ok) renderOnline(data); return data; }

async function openOnlineModal() { const modal = $('onlineModal'); if (!modal) return; modal.hidden = false; $('btnOnlineClose').focus(); try { await refreshOnline(); } catch (err) { showToast(err.message); } }

function closeOnlineModal() { const modal = $('onlineModal'); if (modal) modal.hidden = true; }

function bindOnlineUi() {
  const card = $('statOnlineCard'); if (card) card.addEventListener('click', () => { openOnlineModal(); });
  const close = $('btnOnlineClose'); if (close) close.addEventListener('click', closeOnlineModal);
  const modal = $('onlineModal'); if (modal) { modal.addEventListener('click', (event) => { if (event.target === modal) closeOnlineModal(); }); }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeOnlineModal(); });
}

/* ===== Polling ============================================================ */

function startPolling() { stopPolling(); state.pollTimer = setInterval(() => { if (document.visibilityState === 'visible' && state.token) refresh(); }, POLL_MS); }
function stopPolling() { if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; } }

/* ===== 4-вкладочный интерфейс ============================================= */

(function initTabs() {
  const tabs = document.querySelectorAll('.tab-link'); const panes = document.querySelectorAll('.tab-pane');
  function activate(tabName) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === tabName));
    panes.forEach((p) => { const isActive = p.dataset.tab === tabName; p.hidden = !isActive; p.classList.toggle('active', isActive); });
    try { localStorage.setItem('voxly:admin-tab', tabName); } catch (_) {}
  }
  tabs.forEach((t) => t.addEventListener('click', () => activate(t.dataset.tab)));
  let saved = 'vc'; try { saved = localStorage.getItem('voxly:admin-tab') || 'vc'; } catch (_) {}
  activate(saved);
})();

/* ===== VC загрузка всего ================================================== */

async function loadVoxCoin() {
  await Promise.all([ vcLoadCodes().catch(() => {}), vcLoadUsers().catch(() => {}), vcLoadCatalog().catch(() => {}), vcLoadLedger().catch(() => {}) ]);
}

async function vcLoadCodes() {
  const filter = state.vc.filter === 'all' ? '' : `?status=${encodeURIComponent(state.vc.filter)}`;
  const data = await api(`/api/admin/shop/codes${filter}`);
  if (!data || !data.ok) return;
  state.vc.codes = Array.isArray(data.codes) ? data.codes : [];
  state.promoCodes = state.vc.codes;
  renderPromoCodes();
}

async function vcLoadUsers() {
  const q = String(($('vcPlayerSearch') && $('vcPlayerSearch').value) || '').trim();
  const data = await api(`/api/admin/shop/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  if (!data || !data.ok) return;
  state.vc.users = Array.isArray(data.users) ? data.users : [];
  state.vc.total = typeof data.total === 'number' ? data.total : state.vc.users.length;
  renderPlayers();
}

async function vcLoadCatalog() {
  const data = await api('/api/admin/shop/catalog');
  if (!data || !data.ok) return;
  state.vc.catalog = data; const badge = $('shopBadge'); if (badge && data.display) badge.value = data.display.shopBadge || '';
  renderCatalog();
}

async function vcLoadLedger() {
  const data = await api('/api/admin/shop/ledger?limit=120');
  if (!data || !data.ok) return;
  state.vc.ledger = Array.isArray(data.entries) ? data.entries : [];
  renderLedger();
}

/* ===== UI binding ========================================================= */

function bindUi() {
  $('loginForm').addEventListener('submit', handleLogin);
  $('btnLogout').addEventListener('click', handleLogout);
  $('btnGenerate').addEventListener('click', handleGenerate);
  $('btnCopyAll').addEventListener('click', handleCopyAll);
  $('keysBody').addEventListener('click', handleTableClick);
  $('btnRefreshUpdates').addEventListener('click', handleRefreshUpdates);
  $('btnClearClosed').addEventListener('click', handleClearClosed);
  $('reportsBody').addEventListener('click', (event) => { const button = event.target.closest('[data-report-id][data-action]'); if (button && !button.disabled) handleReportAction(button); });
  $('searchInput').addEventListener('input', (event) => { state.query = event.target.value; renderKeys(); });

  // VC Grant
  const grantSelect = $('vcGrantSelect'); if (grantSelect) grantSelect.addEventListener('change', vcGrantShowSelected);
  const manualInput = $('vcGrantManual'); if (manualInput) manualInput.addEventListener('input', () => { if (manualInput.value.trim()) { grantSelect.value = ''; vcGrantShowSelected(); } });
  document.querySelectorAll('.preset-btn').forEach((btn) => { btn.addEventListener('click', () => { const amountInput = $('vcGrantAmount'); if (amountInput) amountInput.value = btn.dataset.delta; }); });
  const grantPlus = $('vcGrantPlus'); if (grantPlus) grantPlus.addEventListener('click', () => vcGrantDelta(true));
  const grantMinus = $('vcGrantMinus'); if (grantMinus) grantMinus.addEventListener('click', () => vcGrantDelta(false));

  // Промокоды
  const promoGen = $('btnPromoGenerate'); if (promoGen) promoGen.addEventListener('click', vcGeneratePromo);

  // Игроки и балансы
  const playerSearch = $('vcPlayerSearch'); if (playerSearch) { playerSearch.addEventListener('input', () => { if (window._vcSearchTimer) clearTimeout(window._vcSearchTimer); window._vcSearchTimer = setTimeout(() => vcLoadUsers().catch(() => {}), 350); }); }
  document.querySelectorAll('#vcPlayerFilters .vc-filter').forEach((button) => { button.addEventListener('click', () => { document.querySelectorAll('#vcPlayerFilters .vc-filter').forEach((other) => other.classList.remove('active')); button.classList.add('active'); state.vc.sort = button.dataset.sort || 'active'; renderPlayers(); }); });

  // Каталог
  const saveCatalogBtn = $('btnSaveCatalog'); if (saveCatalogBtn) saveCatalogBtn.addEventListener('click', () => { saveCatalog().catch(() => {}); });

  // Журнал
  const ledgerBtn = $('btnLedgerRefresh'); if (ledgerBtn) ledgerBtn.addEventListener('click', () => { vcLoadLedger().catch(() => {}); });

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.token) refresh(); });
}

/* ===== Init =============================================================== */

function waitForDesktopToken(maxMs) {
  return new Promise((resolve) => { const deadline = Date.now() + maxMs; const tick = () => { if (state.desktopToken || Date.now() >= deadline) return resolve(Boolean(state.desktopToken)); setTimeout(tick, 50); }; tick(); });
}

async function init() {
  bindUi();
  if (!state.token) { if (window.voxlyDesktopToken) { setDesktopToken(window.voxlyDesktopToken); } else if (await waitForDesktopToken(1200)) { await tryDesktopLogin(); if (window.VoxlyAdminShop && !$('dashboard').hidden) window.VoxlyAdminShop.boot(); return; } if (state.token) return; showLogin(''); return; }
  showDashboard(); loadVoxCoin();
}

init();
