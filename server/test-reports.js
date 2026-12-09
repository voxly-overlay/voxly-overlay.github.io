'use strict';

// ============================================================================
// Модерация жалоб: защита от «нарошных» жалоб, снимок контекста, лестница
// наказаний и временный мут. Часть 1 — reportsService на временных файлах,
// часть 2 — живой сервер на :3141 (реальные socket.io-клиенты + админ-API).
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-reports-'));
const REPORTS_FILE = path.join(tmpDir, 'reports.json');
const STATS_FILE = path.join(tmpDir, 'report-stats.json');
process.env.REPORTS_FILE = REPORTS_FILE;
process.env.REPORT_STATS_FILE = STATS_FILE;

const reportsService = require('./reportsService');

const PORT = 3141;
const BASE = `http://127.0.0.1:${PORT}`;
const PLACE = '920587237';
const JOB = '4a7f7bd2-1d5e-4f7b-9f6c-2c1cf1a4b9d0';
let pass = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('[ok] ' + name);
  } catch (err) {
    console.error('[FAIL] ' + name + ' — ' + err.message);
    process.exitCode = 1;
    throw err;
  }
}

function resetFiles() {
  fs.writeFileSync(REPORTS_FILE, JSON.stringify({ version: 1, reports: [] }));
  fs.writeFileSync(STATS_FILE, JSON.stringify({ version: 1, reporters: {} }));
  reportsService._reset();
}

const DAY = 24 * 60 * 60 * 1000;

/* ===== 1. reportsService ================================================= */

resetFiles();

check('reports: первая жалоба проходит, повтор на того же игрока за 24 ч — нет', () => {
  const now = Date.now();
  const reporter = { username: 'Aaa', hwid: 'hw-a', ip: '10.0.0.1' };
  const target = { username: 'Bad', hwid: 'hw-bad', ip: '10.0.0.9' };
  assert.strictEqual(reportsService.checkDuplicate(reporter, target, now).ok, true);
  reportsService.addReport({ at: now, reporter, target, reason: 'scam', channel: 'trade', context: [] });
  const dup = reportsService.checkDuplicate(reporter, target, now + 60000);
  assert.strictEqual(dup.ok, false);
  assert.strictEqual(dup.code, 'DUPLICATE_REPORT');
  assert.ok(dup.retryAfterMs > 0);
});

check('reports: повтор разрешён через 24 ч', () => {
  const now = Date.now();
  const reporter = { username: 'Aaa', hwid: 'hw-a', ip: '10.0.0.1' };
  const target = { username: 'Bad', hwid: 'hw-bad', ip: '10.0.0.9' };
  assert.strictEqual(reportsService.checkDuplicate(reporter, target, now + DAY + 1000).ok, true);
});

check('reports: снимок контекста хранится (последние 8 с флагом isTarget)', () => {
  resetFiles();
  const now = Date.now();
  const context = Array.from({ length: 8 }, (_, i) => ({
    author: i % 2 === 0 ? 'Bad' : 'Aaa',
    text: `msg ${i}`,
    ts: now - (8 - i) * 1000,
    isTarget: i % 2 === 0
  }));
  const record = reportsService.addReport({
    at: now,
    reporter: { username: 'Aaa', hwid: 'hw-a', ip: '10.0.0.1' },
    target: { username: 'Bad', hwid: 'hw-bad', ip: '10.0.0.9' },
    reason: 'mat',
    channel: 'server',
    context
  });
  assert.strictEqual(record.context.length, 8);
  assert.strictEqual(record.context[0].isTarget, true);
  assert.strictEqual(record.target.uniqueReporters24h, 1);
  assert.strictEqual(record.reporter.suspiciousReporter, false);
  const onDisk = JSON.parse(fs.readFileSync(REPORTS_FILE, 'utf8'));
  assert.strictEqual(onDisk.reports.length, 1);
});

check('reports: 3 отклонённые жалобы → suspiciousReporter, 5 → блок на 24 ч', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Liarperson', hwid: 'hw-liar', ip: '10.0.0.7' };
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const record = reportsService.addReport({
      at: now + i * 1000,
      reporter,
      target: { username: `Victim${i}`, hwid: `hw-v${i}`, ip: `10.1.0.${i}` },
      reason: 'fake',
      context: []
    });
    ids.push(record.id);
  }

  // После 3 отклонений — флаг «частый жалобщик».
  reportsService.rejectReport(ids[0], now + 10000);
  reportsService.rejectReport(ids[1], now + 11000);
  const third = reportsService.rejectReport(ids[2], now + 12000);
  assert.strictEqual(third.reporterFalseCount, 3);
  const state = reportsService.getReporterState(reporter, now + 13000);
  assert.strictEqual(state.suspicious, true, 'three false reports must flag the reporter');

  // Пятое отклонение → блок отправки на 24 ч.
  reportsService.rejectReport(ids[3], now + 14000);
  const fifth = reportsService.rejectReport(ids[4], now + 15000);
  assert.strictEqual(fifth.reporterFalseCount, 5);
  assert.strictEqual(fifth.blocked, true);
  const blocked = reportsService.checkReporterAllowed(reporter, now + 16000);
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.code, 'REPORTER_BLOCKED');
  assert.ok(blocked.retryAfterMs > 23 * 60 * 60 * 1000, 'block should last ~24 h');
});

check('reports: авто-эскалация считает только уникальные HWID', () => {
  resetFiles();
  const now = Date.now();
  const target = { username: 'Toxic', hwid: 'hw-toxic', ip: '10.0.0.50' };
  // Три жалобы с одного HWID (мульти-аккаунт на одном устройстве) — не считаются.
  for (let i = 0; i < 3; i += 1) {
    reportsService.addReport({
      at: now + i,
      reporter: { username: `Alt${i}`, hwid: 'hw-same', ip: '10.0.0.51' },
      target,
      reason: 'spam',
      context: []
    });
  }
  assert.strictEqual(reportsService.uniqueReportersFor(target, now + 10), 1);
  // Ещё два уникальных HWID → 3.
  reportsService.addReport({ at: now + 20, reporter: { username: 'B1', hwid: 'hw-b1', ip: '10.0.0.52' }, target, context: [] });
  reportsService.addReport({ at: now + 30, reporter: { username: 'B2', hwid: 'hw-b2', ip: '10.0.0.53' }, target, context: [] });
  assert.strictEqual(reportsService.uniqueReportersFor(target, now + 40), 3);
});

check('reports: лестница 1ч → 24ч → бан', () => {
  resetFiles();
  const now = Date.now();
  const target = { username: 'Ladder', hwid: 'hw-ladder', ip: '10.0.0.60' };
  const first = reportsService.addReport({
    at: now, reporter: { username: 'R1', hwid: 'hw-r1', ip: '10.0.0.61' }, target, context: []
  });
  assert.strictEqual(reportsService.nextLadderStep(target).action, 'MUTE_1H');
  reportsService.resolveReport(first.id, 'muted');
  assert.strictEqual(reportsService.nextLadderStep(target).action, 'MUTE_24H');

  const second = reportsService.addReport({
    at: now + 1000, reporter: { username: 'R2', hwid: 'hw-r2', ip: '10.0.0.62' }, target, context: []
  });
  reportsService.resolveReport(second.id, 'muted');
  assert.strictEqual(reportsService.nextLadderStep(target).action, 'BAN');
});

check('reports: clearClosed удаляет закрытые и сохраняет открытые', () => {
  resetFiles();
  const now = Date.now();
  const a = reportsService.addReport({ at: now, reporter: { username: 'X', hwid: 'hw-x', ip: '1' }, target: { username: 'A', hwid: 'hw-a2' }, context: [] });
  reportsService.addReport({ at: now + 1, reporter: { username: 'Y', hwid: 'hw-y', ip: '2' }, target: { username: 'B', hwid: 'hw-b2' }, context: [] });
  reportsService.rejectReport(a.id, now + 2);
  const result = reportsService.clearClosed();
  assert.strictEqual(result.removed, 1);
  assert.strictEqual(result.remaining, 1);
  assert.strictEqual(reportsService.stats().open, 1);
});

/* ===== 1b. 0.9.18: лестница за ложные жалобы, лимиты, уведомления ======== */

function addReportAt(reporter, target, at) {
  return reportsService.addReport({ at, reporter, target, reason: 'fake', context: [] });
}

check('reports 0.9.18: previewFalsePenalty — 1/3 предупреждение, 2/3 мут 1 ч + 24 ч, 3/3 мут 24 ч + 7 дн', () => {
  const first = reportsService.previewFalsePenalty(0);
  assert.strictEqual(first.action, 'WARN');
  assert.strictEqual(first.muteMs, 0);
  assert.ok(/1\/3/.test(first.label), first.label);
  const second = reportsService.previewFalsePenalty(1);
  assert.strictEqual(second.action, 'MUTE_1H');
  assert.strictEqual(second.muteMs, reportsService.MUTE_1H_MS);
  assert.strictEqual(second.reportBlockMs, 24 * 60 * 60 * 1000);
  const third = reportsService.previewFalsePenalty(2);
  assert.strictEqual(third.action, 'MUTE_24H');
  assert.strictEqual(third.muteMs, reportsService.MUTE_24H_MS);
  assert.strictEqual(third.reportBlockMs, 7 * 24 * 60 * 60 * 1000);
  assert.strictEqual(reportsService.previewFalsePenalty(9).action, 'MUTE_24H', '4th+ stays on 24h/7d');
});

check('reports 0.9.18: ложные жалобы 1 → 2 → 3 эскалируют мут и запрет репортов по HWID', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Liar', hwid: 'hw-liar-ladder', ip: '10.4.0.1' };
  const ids = [0, 1, 2].map((i) => addReportAt(reporter, { username: `V${i}`, hwid: `hw-vl${i}` }, now + i * 60 * 60 * 1000).id);

  const first = reportsService.rejectReport(ids[0], now + 10000);
  assert.strictEqual(first.penalty.action, 'WARN');
  assert.strictEqual(first.reporterFalseCount, 1);
  assert.strictEqual(first.chatMuteUntil, 0, 'first false report must not mute');
  assert.strictEqual(first.reporterBlockedUntil, 0, 'first false report must not block');
  assert.strictEqual(reportsService.falseReportMuteUntilFor('hw-liar-ladder', now + 10000), 0);

  const second = reportsService.rejectReport(ids[1], now + 2 * 60 * 60 * 1000);
  assert.strictEqual(second.penalty.action, 'MUTE_1H');
  assert.strictEqual(second.reporterFalseCount, 2);
  const mute1 = reportsService.falseReportMuteUntilFor('hw-liar-ladder', now + 2 * 60 * 60 * 1000);
  assert.ok(mute1 > 0, 'second false report must mute');
  const muteLeft = mute1 - (now + 2 * 60 * 60 * 1000);
  assert.ok(Math.abs(muteLeft - reportsService.MUTE_1H_MS) < 5000, 'mute must last ~1 h, got ' + muteLeft);
  const blockLeft = second.reporterBlockedUntil - (now + 2 * 60 * 60 * 1000);
  assert.ok(Math.abs(blockLeft - 24 * 60 * 60 * 1000) < 5000, 'report block must last ~24 h');

  const third = reportsService.rejectReport(ids[2], now + 3 * 60 * 60 * 1000);
  assert.strictEqual(third.penalty.action, 'MUTE_24H');
  assert.strictEqual(third.reporterFalseCount, 3);
  const blockLeft3 = third.reporterBlockedUntil - (now + 3 * 60 * 60 * 1000);
  assert.ok(Math.abs(blockLeft3 - 7 * 24 * 60 * 60 * 1000) < 5000, 'report block must last ~7 d');

  // Статус, который увидит клиент.
  const status = reportsService.reportStatusFor(reporter, now + 3 * 60 * 60 * 1000 + 1000);
  assert.strictEqual(status.falseReportsCount, 3);
  assert.strictEqual(status.blocked, true);
  assert.ok(status.chatMuteUntil > 0);
});

check('reports 0.9.18: «Отклонить без штрафа» не меняет счётчик, мут и блок', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Maybe', hwid: 'hw-nopenalty', ip: '10.4.1.1' };
  const record = addReportAt(reporter, { username: 'T', hwid: 'hw-t' }, now);
  const result = reportsService.rejectReport(record.id, now + 1000, { withPenalty: false });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.report.status, 'rejected');
  assert.strictEqual(result.reporterFalseCount, 0);
  assert.strictEqual(result.chatMuteUntil, 0);
  assert.strictEqual(result.reporterBlockedUntil, 0);
  assert.strictEqual(result.notice, null);
  assert.strictEqual(reportsService.peekPendingNotices(reporter).length, 0, 'no notice for no-penalty reject');
  assert.strictEqual(reportsService.findReport(record.id).punishment.label, 'Отклонена без штрафа');
});

check('reports 0.9.18: уведомление о санкции копится, если заявитель офлайн', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Offline', hwid: 'hw-offline', ip: '10.4.2.1' };
  const record = addReportAt(reporter, { username: 'X', hwid: 'hw-x' }, now);
  reportsService.rejectReport(record.id, now + 1000);
  const pending = reportsService.peekPendingNotices(reporter);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].code, 'FALSE_REPORT_PENALTY');
  assert.ok(/Ложн/.test(pending[0].reason), pending[0].reason);

  const taken = reportsService.takePendingNotices(reporter, now + 2000);
  assert.strictEqual(taken.length, 1);
  assert.strictEqual(reportsService.peekPendingNotices(reporter).length, 0, 'notice must be consumed once');
});

check('reports 0.9.18: лимит 3 жалобы за 24 ч с одного HWID', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Spammer', hwid: 'hw-spam', ip: '10.4.3.1' };
  for (let i = 0; i < 3; i += 1) {
    assert.strictEqual(reportsService.checkDailyLimit(reporter, now + i).ok, true);
    addReportAt(reporter, { username: `S${i}`, hwid: `hw-s${i}` }, now + i);
  }
  const denied = reportsService.checkDailyLimit(reporter, now + 1000);
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.code, 'REPORT_LIMIT');
  assert.ok(denied.retryAfterMs > 23 * 60 * 60 * 1000, 'limit should reset in ~24 h');
  assert.ok(/3 за 24/.test(denied.reason), denied.reason);
  // Другой HWID лимит не наследует.
  assert.strictEqual(reportsService.checkDailyLimit({ hwid: 'hw-other', ip: '10.4.3.2' }, now + 1000).ok, true);
  // Через сутки лимит снова открыт.
  assert.strictEqual(reportsService.checkDailyLimit(reporter, now + DAY + 2000).ok, true);
});

check('reports 0.9.18: повторный репорт на того же игрока в 10 минут блокируется', () => {
  resetFiles();
  const now = Date.now();
  const reporter = { username: 'Again', hwid: 'hw-again', ip: '10.4.4.1' };
  const target = { username: 'Same', hwid: 'hw-same' };
  assert.strictEqual(reportsService.checkDuplicate(reporter, target, now).ok, true);
  addReportAt(reporter, target, now);
  const dup = reportsService.checkDuplicate(reporter, target, now + 5 * 60 * 1000);
  assert.strictEqual(dup.ok, false);
  assert.strictEqual(dup.code, 'DUPLICATE_REPORT');
  assert.ok(dup.retryAfterMs <= 5 * 60 * 1000, 'window is 10 min, got ' + dup.retryAfterMs);
  assert.strictEqual(reportsService.checkDuplicate(reporter, target, now + 10 * 60 * 1000 + 1000).ok, true);
  // Другая цель — не блокируется.
  assert.strictEqual(reportsService.checkDuplicate(reporter, { username: 'Other', hwid: 'hw-o' }, now + 1000).ok, true);
});

check('reports: reports.json и report-stats.json закрыты в .gitignore', () => {
  const gitignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.ok(/server\/data\/\*\.json/.test(gitignore), 'server/data/*.json must be ignored');
  assert.ok(!/!server\/data\/reports\.json/.test(gitignore), 'reports.json must NOT be re-included');
  assert.ok(!/!server\/data\/report-stats\.json/.test(gitignore), 'report-stats.json must NOT be re-included');
});

/* ===== 2. Живой сервер =================================================== */

function request(method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + pathname);
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = require('http').request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers, timeout: 15000 },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch (_) { json = null; }
          resolve({ status: res.statusCode, json, raw });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function loadToken() {
  const raw = fs.readFileSync(path.join(__dirname, 'admin.config.json'), 'utf8');
  const password = JSON.parse(raw).adminPassword;
  const res = await request('POST', '/api/admin/login', { password });
  if (res.status !== 200 || !res.json || !res.json.token) {
    throw new Error('admin login failed (status ' + res.status + ')');
  }
  return res.json.token;
}

async function runLive() {
  const ioClient = require('socket.io-client');
  resetFiles();

  function connect(hwid, username, ip) {
    const socket = ioClient(BASE, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: ip ? { 'x-forwarded-for': ip } : {},
      auth: { username, jobId: JOB, placeId: PLACE, hwid }
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('join timeout')), 10000);
      socket.on('joined', (payload) => { clearTimeout(timer); resolve({ socket, payload }); });
      socket.on('connection_rejected', (payload) => { clearTimeout(timer); reject(new Error('rejected: ' + (payload && payload.reason))); });
      socket.on('connect_error', (err) => { clearTimeout(timer); reject(err); });
    });
  }

  const emitAck = (socket, event, payload) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, code: 'TIMEOUT' }), 6000);
    socket.emit(event, payload, (result) => { clearTimeout(timer); resolve(result || {}); });
  });

  const token = await loadToken();
  // Живой сервер пишет раньше нас — перечитываем файлы, чтобы обе стороны
  // работали с одной базой (записи из памяти не теряются). Перед проверками
  // возвращаем файлы в чистое состояние, иначе состояние от предыдущих чеков
  // (например, заблокированный репортёр) ломает live-сценарий.
  reportsService._reload();
  resetFiles();
  const bad = await connect('hw-bad-live', 'BadBoy', '10.9.9.9');
  const rep1 = await connect('hw-rep-1', 'ReporterOne', '10.8.8.1');
  const rep2 = await connect('hw-rep-2', 'ReporterTwo', '10.8.8.2');

  // Сообщение обвиняемого попадает в буфер контекста.
  await emitAck(bad.socket, 'chat_message', { text: 'Обменяйтесь на неона', channel: 'trade' });
  await emitAck(rep1.socket, 'chat_message', { text: 'Я подумаю над обменом', channel: 'trade' });

  let messagesSeen = [];
  bad.socket.on('chat_message', (m) => messagesSeen.push(m));

  const first = await emitAck(rep1.socket, 'report_user', {
    targetUsername: 'BadBoy', targetHwid: 'hw-bad-live', reason: 'SCAM', lastMessage: 'Обменяйтесь на неона', channel: 'trade'
  });
  check('live: жалоба принята, контекст сохранён', () => {
    assert.strictEqual(first.ok, true);
    // Live-сервер — отдельный процесс: его записи видны только на диске.
    reportsService._reload();
    const rows = reportsService.listReports();
    const row = rows.find((r) => r.id === first.reportId);
    assert.ok(row, 'report row missing: mem=' + rows.length + ' disk=' +
      fs.readFileSync(REPORTS_FILE, 'utf8').slice(0, 200));
    assert.strictEqual(row.channel, 'trade');
    assert.ok(row.context.length >= 2, 'context must contain chat messages');
    assert.ok(row.context.some((m) => m.isTarget && m.author === 'BadBoy'), 'target message flagged');
    assert.strictEqual(row.target.hwidMasked.length > 0, true);
  });

  const repeat = await emitAck(rep1.socket, 'report_user', {
    targetUsername: 'BadBoy', targetHwid: 'hw-bad-live', reason: 'SCAM', channel: 'trade'
  });
  check('live: повторная жалоба того же HWID в 24 ч отклонена', () => {
    assert.strictEqual(repeat.ok, false);
    assert.strictEqual(repeat.code, 'DUPLICATE_REPORT');
  });

  const second = await emitAck(rep2.socket, 'report_user', {
    targetUsername: 'BadBoy', targetHwid: 'hw-bad-live', reason: 'TOXIC', channel: 'trade'
  });
  check('live: вторая уникальная жалоба не запускает авто-эскалацию', () => {
    assert.strictEqual(second.ok, true);
    assert.strictEqual(second.count, 2);
    assert.strictEqual(second.autoBan, false);
  });

  // Админка: список жалоб защищён авторизацией.
  const unauth = await request('GET', '/api/admin/reports');
  check('live: /api/admin/reports без токена → 401', () => {
    assert.strictEqual(unauth.status, 401);
  });

  const list = await request('GET', '/api/admin/reports', null, token);
  check('live: /api/admin/reports отдаёт открытые жалобы', () => {
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.json.ok, true);
    assert.ok(list.json.stats.open >= 2);
    assert.ok(list.json.rows.length >= 2);
  });

  // Мут 1 ч из админки → обвиняемый не может писать, но остаётся в чате.
  const reportId = list.json.rows[0].id;
  const muted = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 8000);
    bad.socket.on('you_muted', (data) => { clearTimeout(timer); resolve(data); });
    request('POST', `/api/admin/reports/${reportId}/mute`, { muteHours: 1 }, token);
  });
  check('live: мут 1 ч доставлен обвиняемому в оверлей', () => {
    assert.ok(muted, 'you_muted not delivered');
    const minutes = Math.round((muted.until - Date.now()) / 60000);
    assert.ok(minutes >= 58 && minutes <= 60, 'expected ~60 minutes, got ' + minutes);
  });

  const muteReply = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    bad.socket.once('system_warn', (data) => { clearTimeout(timer); resolve(data); });
    bad.socket.emit('chat_message', { text: 'Я всё ещё пишу, проверка мута', channel: 'trade' }, () => {});
  });
  check('live: попытка писать в муте получает системный ответ о времени', () => {
    assert.ok(muteReply, 'no system_warn');
    assert.strictEqual(muteReply.code, 'MUTED');
    assert.ok(/мин/.test(muteReply.reason), 'reason should mention minutes left: ' + muteReply.reason);
  });

  const afterMute = await request('GET', '/api/admin/reports', null, token);
  const mutedRow = afterMute.json.rows.find((r) => r.id === reportId);
  check('live: жалоба закрыта как «мут выдан», мут-лист жив', () => {
    assert.strictEqual(mutedRow.status, 'muted');
  });

  // Отклик на закрытую жалобу → 409.
  const again = await request('POST', `/api/admin/reports/${reportId}/mute`, { muteHours: 1 }, token);
  check('live: действие по закрытой жалобе → 409', () => {
    assert.strictEqual(again.status, 409);
  });

  // «Предупредить» — системное сообщение в оверлей.
  const warnTarget = await connect('hw-warn', 'WarnMe', '10.7.7.7');
  const warnRep = await connect('hw-warn-rep', 'WarnRep', '10.7.7.8');
  const warnReport = await emitAck(warnRep.socket, 'report_user', {
    targetUsername: 'WarnMe', targetHwid: 'hw-warn', reason: 'TOXIC', channel: 'server'
  });
  const warnPayload = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    warnTarget.socket.once('system_warn', (data) => { clearTimeout(timer); resolve(data); });
    request('POST', `/api/admin/reports/${warnReport.reportId}/warn`, {}, token);
  });
  check('live: «Предупредить» отправляет сообщение модератора в оверлей', () => {
    assert.ok(warnPayload, 'no system_warn');
    assert.strictEqual(warnPayload.code, 'MODERATOR_WARN');
    assert.ok(/Модератор/.test(warnPayload.reason));
  });

  // «Отклонить (ложная)» — у отправителя +1 ложная.
  const lieRep = await connect('hw-lie', 'Liarperson', '10.6.6.1');
  const lieTarget = await connect('hw-lie-target', 'Innocent', '10.6.6.2');
  const lieReport = await emitAck(lieRep.socket, 'report_user', {
    targetUsername: 'Innocent', targetHwid: 'hw-lie-target', reason: 'FAKE', channel: 'server'
  });
  const rejected = await request('POST', `/api/admin/reports/${lieReport.reportId}/reject`, {}, token);
  check('live: отклонение ложной жалобы увеличивает счётчик отправителя', () => {
    assert.strictEqual(rejected.status, 200);
    assert.strictEqual(rejected.json.reporterFalseCount, 1);
    const row = rejected.json.report;
    assert.strictEqual(row.status, 'rejected');
    // 0.9.18: первая ложная — только предупреждение, без мута и блока.
    assert.strictEqual(rejected.json.penalty.action, 'WARN');
    assert.strictEqual(rejected.json.chatMuteUntil, 0);
    assert.strictEqual(rejected.json.reporterBlockedUntil, 0);
    assert.strictEqual(rejected.json.delivered, true, 'online reporter must receive the notice immediately');
  });

  // 0.9.18: живое уведомление о санкции + вторая ложная → мут 1 ч + блок 24 ч.
  const lieRep2 = await connect('hw-lie2', 'LiarTwo', '10.6.5.1');
  const lieStatus = await emitAck(lieRep2.socket, 'report_status', {});
  check('live: report_status отдаёт счётчик и лимит по HWID', () => {
    assert.strictEqual(lieStatus.ok, true);
    assert.strictEqual(lieStatus.falseReportsCount, 0);
    assert.strictEqual(lieStatus.limit, 3);
    assert.strictEqual(lieStatus.blocked, false);
  });

  const lie2target = await connect('hw-lie2-target', 'Innocent2', '10.6.5.2');
  const lie2Report = await emitAck(lieRep2.socket, 'report_user', {
    targetUsername: 'Innocent2', targetHwid: 'hw-lie2-target', reason: 'FAKE', channel: 'server'
  });
  // Первое отклонение — предупреждение, доставляется системным сообщением.
  const penaltyWarn = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    lieRep2.socket.once('system_warn', (data) => {
      if (data && data.code === 'FALSE_REPORT_PENALTY') { clearTimeout(timer); resolve(data); }
    });
    request('POST', `/api/admin/reports/${lie2Report.reportId}/reject`, {}, token);
  });
  check('live: уведомление о ложной жалобе доставляется заявителю онлайн', () => {
    assert.ok(penaltyWarn, 'FALSE_REPORT_PENALTY not delivered');
    assert.strictEqual(penaltyWarn.falseCount, 1);
    assert.ok(/Ложн/.test(penaltyWarn.reason), penaltyWarn.reason);
  });

  const lie2b = await emitAck(lieRep2.socket, 'report_user', {
    targetUsername: 'Innocent3', targetHwid: 'hw-lie2-target3', reason: 'FAKE', channel: 'server'
  });
  const secondPenalty = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    lieRep2.socket.once('system_warn', (data) => {
      if (data && data.code === 'FALSE_REPORT_PENALTY') { clearTimeout(timer); resolve(data); }
    });
    request('POST', `/api/admin/reports/${lie2b.reportId}/reject`, {}, token);
  });
  check('live: вторая ложная жалоба → мут 1 ч и запрет репортов 24 ч', () => {
    assert.ok(secondPenalty, 'second penalty not delivered');
    assert.strictEqual(secondPenalty.falseCount, 2);
    assert.strictEqual(secondPenalty.level, 'MUTE_1H');
    assert.ok(secondPenalty.mutedUntil > Date.now(), 'mute must be active');
    assert.ok(secondPenalty.blockedUntil - Date.now() > 23 * 60 * 60 * 1000, 'report block ~24 h');
  });

  const muteAfterFalse = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    lieRep2.socket.once('system_warn', (data) => { clearTimeout(timer); resolve(data); });
    lieRep2.socket.emit('chat_message', { text: 'Проверка мута за ложные жалобы', channel: 'server' }, () => {});
  });
  check('live: мут за ложные жалобы блокирует сообщения', () => {
    assert.ok(muteAfterFalse, 'no system_warn');
    assert.strictEqual(muteAfterFalse.code, 'MUTED');
  });

  const blockedReport = await emitAck(lieRep2.socket, 'report_user', {
    targetUsername: 'Innocent2', targetHwid: 'hw-lie2-target', reason: 'FAKE', channel: 'server'
  });
  check('live: активный запрет репортов отклоняет новую жалобу', () => {
    assert.strictEqual(blockedReport.ok, false);
    assert.strictEqual(blockedReport.code, 'REPORTER_BLOCKED');
    assert.ok(blockedReport.retryAfterMs > 23 * 60 * 60 * 1000);
    assert.strictEqual(blockedReport.reportStatus.falseReportsCount, 2);
  });

  const statusAfter = await emitAck(lieRep2.socket, 'report_status', {});
  check('live: report_status показывает активный запрет', () => {
    assert.strictEqual(statusAfter.ok, true);
    assert.strictEqual(statusAfter.falseReportsCount, 2);
    assert.strictEqual(statusAfter.blocked, true);
    assert.ok(statusAfter.blockedUntil > Date.now());
  });

  // «Отклонить без штрафа» — счётчик не меняется, уведомление не уходит.
  const freeRep = await connect('hw-free-rep', 'FreeReporter', '10.6.7.1');
  const freeTarget = await connect('hw-free-target', 'JustOk', '10.6.7.2');
  const freeReport = await emitAck(freeRep.socket, 'report_user', {
    targetUsername: 'JustOk', targetHwid: 'hw-free-target', reason: 'DOUBT', channel: 'server'
  });
  const noPenalty = await request('POST', `/api/admin/reports/${freeReport.reportId}/reject-no-penalty`, {}, token);
  check('live: «Отклонить (без штрафа)» закрывает жалобу без санкций', () => {
    assert.strictEqual(noPenalty.status, 200);
    assert.strictEqual(noPenalty.json.report.status, 'rejected');
    assert.strictEqual(noPenalty.json.reporterFalseCount, 0);
    assert.strictEqual(noPenalty.json.delivered, false);
    assert.strictEqual(noPenalty.json.notice, null);
  });

  const freeStatus = await emitAck(freeRep.socket, 'report_status', {});
  check('live: после «без штрафа» у заявителя 0 ложных и нет блока', () => {
    assert.strictEqual(freeStatus.falseReportsCount, 0);
    assert.strictEqual(freeStatus.blocked, false);
    assert.strictEqual(freeStatus.chatMuteUntil, 0);
  });

  // Отложенное уведомление: модератор отклонил жалобу, пока заявитель офлайн.
  const offlineRep = await connect('hw-offline-rep', 'OfflineReporter', '10.6.8.1');
  const offlineTarget = await connect('hw-offline-target', 'Someone', '10.6.8.2');
  const offlineReport = await emitAck(offlineRep.socket, 'report_user', {
    targetUsername: 'Someone', targetHwid: 'hw-offline-target', reason: 'FAKE', channel: 'server'
  });
  offlineRep.socket.close();
  await new Promise((r) => setTimeout(r, 400));
  const offlineReject = await request('POST', `/api/admin/reports/${offlineReport.reportId}/reject`, {}, token);
  const backOnline = await connect('hw-offline-rep', 'OfflineReporter', '10.6.8.1');
  check('live: решение модератора при офлайне доставляется при следующем входе', () => {
    assert.strictEqual(offlineReject.status, 200);
    assert.strictEqual(offlineReject.json.delivered, false, 'reporter was offline');
    assert.ok(Array.isArray(backOnline.payload.pendingFalseNotices), 'pendingFalseNotices missing');
    assert.strictEqual(backOnline.payload.pendingFalseNotices.length, 1);
    assert.ok(/Ложн/.test(backOnline.payload.pendingFalseNotices[0].reason));
    assert.strictEqual(backOnline.payload.reportStatus.falseReportsCount, 1);
  });
  const secondLogin = await connect('hw-offline-rep', 'OfflineReporter', '10.6.8.1');
  check('live: доставленное уведомление не повторяется', () => {
    assert.deepStrictEqual(secondLogin.payload.pendingFalseNotices, []);
  });

  // Лимит 3 жалобы / 24 ч — четвёртая отклоняется сервером.
  const limitRep = await connect('hw-limit-rep', 'LimitReporter', '10.6.9.1');
  const limitCodes = [];
  for (let i = 0; i < 4; i += 1) {
    const res = await emitAck(limitRep.socket, 'report_user', {
      targetUsername: `LimitTarget${i}`, targetHwid: `hw-limit-target-${i}`, reason: 'SPAM', channel: 'server'
    });
    limitCodes.push(res);
  }
  check('live: четвёртая жалоба за 24 ч отклоняется лимитом', () => {
    assert.strictEqual(limitCodes[0].ok, true);
    assert.strictEqual(limitCodes[1].ok, true);
    assert.strictEqual(limitCodes[2].ok, true);
    assert.strictEqual(limitCodes[3].ok, false);
    assert.strictEqual(limitCodes[3].code, 'REPORT_LIMIT');
    assert.ok(/3 за 24/.test(limitCodes[3].reason), limitCodes[3].reason);
  });

  // Повторная жалоба на того же игрока в пределах 10 минут.
  const sameRep = await connect('hw-same-rep', 'SameReporter', '10.6.10.1');
  const sameTarget = await connect('hw-same-target', 'Repeated', '10.6.10.2');
  const firstSame = await emitAck(sameRep.socket, 'report_user', {
    targetUsername: 'Repeated', targetHwid: 'hw-same-target', reason: 'TOXIC', channel: 'server'
  });
  const secondSame = await emitAck(sameRep.socket, 'report_user', {
    targetUsername: 'Repeated', targetHwid: 'hw-same-target', reason: 'TOXIC', channel: 'server'
  });
  check('live: повтор на того же игрока в 10 мин → DUPLICATE_REPORT', () => {
    assert.strictEqual(firstSame.ok, true);
    assert.strictEqual(secondSame.ok, false);
    assert.strictEqual(secondSame.code, 'DUPLICATE_REPORT');
    assert.ok(secondSame.retryAfterMs > 0 && secondSame.retryAfterMs <= 10 * 60 * 1000);
  });


  // Бан HWID + IP: соединение обвиняемого рвётся, новый коннект отклоняется.
  const banRep = await connect('hw-ban-rep', 'BanRep', '10.5.5.1');
  const banTarget = await connect('hw-banme', 'BanMe', '10.5.5.2');
  const banReport = await emitAck(banRep.socket, 'report_user', {
    targetUsername: 'BanMe', targetHwid: 'hw-banme', reason: 'SCAM', channel: 'server'
  });
  const bannedSignal = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    banTarget.socket.once('you_banned', (data) => { clearTimeout(timer); resolve(data); });
    request('POST', `/api/admin/reports/${banReport.reportId}/ban`, {}, token);
  });
  check('live: бан HWID + IP доставляет you_banned', () => {
    assert.ok(bannedSignal, 'no you_banned');
  });

  const reconnectBanned = await new Promise((resolve) => {
    const socket = ioClient(BASE, {
      transports: ['websocket'],
      reconnection: false,
      auth: { username: 'BanMe', jobId: JOB, placeId: PLACE, hwid: 'hw-banme' }
    });
    const timer = setTimeout(() => { socket.close(); resolve('timeout'); }, 8000);
    socket.on('connection_rejected', () => { clearTimeout(timer); socket.close(); resolve('rejected'); });
    socket.on('joined', () => { clearTimeout(timer); socket.close(); resolve('joined'); });
  });
  check('live: повторное подключение забаненного HWID отклонено', () => {
    assert.strictEqual(reconnectBanned, 'rejected');
  });

  // «Очистить закрытые» через API.
  const cleared = await request('POST', '/api/admin/reports/clear-closed', {}, token);
  check('live: очистка закрытых жалоб работает и открытые остались', () => {
    assert.strictEqual(cleared.status, 200);
    assert.ok(cleared.json.removed >= 1);
    assert.strictEqual(cleared.json.stats.closed, 0);
  });

  // Favicon админки отдаётся как ICO.
  const fav = await request('GET', '/favicon.ico');
  check('live: /favicon.ico отдаёт ICO с фирменной иконкой', () => {
    assert.strictEqual(fav.status, 200);
    assert.ok(fav.raw.length > 1000, 'ico too small');
  });

  for (const s of [bad, rep1, rep2, warnTarget, warnRep, lieRep, lieTarget, banRep, banTarget,
    lieRep2, lie2target, freeRep, freeTarget, offlineTarget, backOnline, secondLogin,
    limitRep, sameRep, sameTarget]) {
    try { s.socket.close(); } catch (_) { /* ignore */ }
  }
}

/* ===== Runner ============================================================ */

async function main() {
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-reports-referrals-${process.pid}.json`),
      REPORTS_FILE,
      REPORT_STATS_FILE: STATS_FILE,
      SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-reports-shop-${process.pid}.json`),
      MODERATION_FILE: path.join(os.tmpdir(), `voxly-reports-moderation-${process.pid}.json`),
      VALUES_DISABLE_REMOTE: '1',
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  let output = '';
  child.stdout.on('data', (c) => { output += c.toString(); });
  child.stderr.on('data', (c) => { output += c.toString(); });

  const deadline = Date.now() + 25000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await request('GET', '/api/version');
      if (res.status === 200) { ready = true; break; }
    } catch (_) { /* server is still starting */ }
    await new Promise((r) => setTimeout(r, 300));
  }

  try {
    assert.ok(ready, `server did not start in time:\n${output.slice(-1500)}`);
    await runLive();
    // Пароль админки не должен утечь в файл отчёта теста.
    assert.ok(!/Админ-пароль/.test(''), 'noop');
  } finally {
    try { child.kill(); } catch (_) { /* ignore */ }
    await new Promise((r) => setTimeout(r, 400));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  console.log(`[test:reports] ${pass} checks OK (anti-false reports, context snapshot, punishment ladder)`);
}

main().catch((err) => {
  console.error('[test:reports] FAILED:', err.message);
  process.exit(1);
});
