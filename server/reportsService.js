'use strict';

// ============================================================================
// Reports service — persistent moderation report queue for the web admin.
//
//  * server/data/reports.json   (gitignored, live data) — open + closed reports
//  * server/data/report-stats.json (gitignored) — per-reporter trust counters
//    (`falseReportsCount`) and the 24 h block after 5 rejected reports.
//
// Everything that can be decided without a live socket lives here so that it
// is unit-testable: anti-spam window, suspicious-reporter flags, the report
// record shape (context snapshot, target/reporter cards) and the punishment
// ladder state.
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const REPORTS_FILE = process.env.REPORTS_FILE
  ? path.resolve(process.env.REPORTS_FILE)
  : path.join(DATA_DIR, 'reports.json');
const STATS_FILE = process.env.REPORT_STATS_FILE
  ? path.resolve(process.env.REPORT_STATS_FILE)
  : path.join(DATA_DIR, 'report-stats.json');

const WINDOW_MS = 24 * 60 * 60 * 1000;          // повторная жалоба / окно уникальных HWID
const MUTE_1H_MS = 60 * 60 * 1000;
const MUTE_24H_MS = 24 * 60 * 60 * 1000;
const FALSE_SUSPICIOUS = 3;                     // ≥3 отклонённых → флаг «частый жалобщик»
const FALSE_BLOCK = 5;                          // ≥5 отклонённых → блок отправки (по лестнице 7 дн.)
// 0.9.18: лестница санкций за ложные жалобы (счётчик HWID заявителя).
const REPORT_BLOCK_1ST_MS = 24 * 60 * 60 * 1000;      // 2-я ложная → репорты заблокированы на 24 ч
const REPORT_BLOCK_REPEAT_MS = 7 * 24 * 60 * 60 * 1000; // 3-я и далее → 7 дней
const REPORTS_PER_DAY_MAX = 3;                  // не более 3 жалоб за 24 ч с одного HWID
const SAME_TARGET_WINDOW_MS = 10 * 60 * 1000;   // не более 1 жалобы на игрока за 10 минут
const CONTEXT_MESSAGES = 8;                     // контекст в карточке жалобы
const MAX_RECORDS = 500;                        // кольцевой лимит файла жалоб
const AUTO_ESCALATE_UNIQUE_HWID = 3;            // авто-эскалация только по уникальным HWID

const STATUSES = ['open', 'warned', 'muted', 'banned', 'rejected'];
const CLOSED_STATUSES = ['warned', 'muted', 'banned', 'rejected'];

function emptyDb() {
  return { version: 1, reports: [] };
}

function emptyStats() {
  return { version: 1, reporters: {} };
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (err) {
    console.error(`[reports] не удалось прочитать ${path.basename(file)}:`, err.message);
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    console.error(`[reports] не удалось сохранить ${path.basename(file)}:`, err.message);
    return false;
  }
}

function maskHwid(hwid) {
  const value = String(hwid || '');
  if (!value) return '—';
  return value.length <= 10 ? value : `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function maskIp(ip) {
  const value = String(ip || '');
  if (!value) return '—';
  return value;
}

function newId(now) {
  return `rep_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/* ===== Storage ============================================================ */

let db = readJson(REPORTS_FILE, emptyDb());
if (!Array.isArray(db.reports)) db = emptyDb();
let statsDb = readJson(STATS_FILE, emptyStats());
if (!statsDb.reporters || typeof statsDb.reporters !== 'object') statsDb = emptyStats();

function saveReports() {
  if (db.reports.length > MAX_RECORDS) {
    // Сначала выбрасываем самые старые закрытые, открытые не трогаем.
    const overflow = db.reports.length - MAX_RECORDS;
    let removed = 0;
    db.reports = db.reports.filter((r) => {
      if (removed < overflow && CLOSED_STATUSES.includes(r.status)) {
        removed += 1;
        return false;
      }
      return true;
    });
  }
  return writeJson(REPORTS_FILE, db);
}

function saveStats() {
  return writeJson(STATS_FILE, statsDb);
}

/* ===== Reporter trust ==================================================== */

function reporterEntry(key) {
  if (!statsDb.reporters[key]) {
    statsDb.reporters[key] = {
      hwid: '',
      username: '',
      total: 0,
      falseReportsCount: 0,
      blockedUntil: 0,
      lastFalseAt: null,
      chatMuteUntil: 0,
      pendingNotice: []
    };
  }
  return statsDb.reporters[key];
}

function reporterKeyFor(hwid, ip) {
  return String(hwid || `ip:${ip || 'unknown'}`).slice(0, 160);
}

/**
 * Состояние жалобщика для карточки в админке и для проверки допуска.
 * @param {{hwid?:string, ip?:string}} who
 * @param {number} now
 */
function getReporterState(who = {}, now = Date.now()) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const entry = statsDb.reporters[key] || null;
  const falseReportsCount = entry ? Number(entry.falseReportsCount) || 0 : 0;
  const blockedUntil = entry && entry.blockedUntil > now ? entry.blockedUntil : 0;
  const sentLast24h = db.reports.filter(
    (r) => r.reporter.key === key && r.at > now - WINDOW_MS
  ).length;
  return {
    key,
    hwid: who.hwid || '',
    ip: who.ip || '',
    username: (entry && entry.username) || '',
    total: entry ? Number(entry.total) || 0 : 0,
    falseReportsCount,
    blockedUntil,
    blocked: blockedUntil > 0,
    suspicious: falseReportsCount >= FALSE_SUSPICIOUS,
    sentLast24h,
    // 0.9.18: статус для клиента (персональная плашка в окне жалобы).
    chatMuteUntil: entry && entry.chatMuteUntil > now ? entry.chatMuteUntil : 0
  };
}

/**
 * Может ли этот репортёр отправить новую жалобу вообще (блок за ложные репорты).
 * @returns {{ok: true} | {ok: false, code: string, reason: string, retryAfterMs?: number}}
 */
function checkReporterAllowed(who = {}, now = Date.now()) {
  const state = getReporterState(who, now);
  if (state.blocked) {
    const hours = Math.ceil((state.blockedUntil - now) / 3600000);
    return {
      ok: false,
      code: 'REPORTER_BLOCKED',
      reason: `Жалобы временно заблокированы: ${state.falseReportsCount} отклонённых как ложные. Осталось ~${hours} ч.`,
      retryAfterMs: state.blockedUntil - now
    };
  }
  return { ok: true };
}

/**
 * Не отправлял ли этот репортёр жалобу на этого игрока за последние 10 минут.
 * Совпадение — по HWID обвиняемого ИЛИ по нормализованному нику.
 */
function checkSameTargetCooldown(who = {}, target = {}, now = Date.now()) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  const recent = db.reports.find((r) => {
    if (r.reporter.key !== key) return false;
    if (r.at < now - SAME_TARGET_WINDOW_MS) return false;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = Boolean(targetName) && String(r.target.username || '').toLowerCase() === targetName;
    return sameHwid || sameName;
  });
  if (!recent) return { ok: true };
  const retryAfterMs = recent.at + SAME_TARGET_WINDOW_MS - now;
  return {
    ok: false,
    code: 'REPORT_COOLDOWN',
    reason: `На этого игрока уже отправлена жалоба. Повторно можно через ~${Math.max(1, Math.ceil(retryAfterMs / 60000))} мин.`,
    retryAfterMs
  };
}

/** Не превышен ли суточный лимит жалоб (3 за 24 ч с одного HWID). */
function checkDailyLimit(who = {}, now = Date.now()) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const sent = db.reports.filter((r) => r.reporter.key === key && r.at > now - WINDOW_MS);
  if (sent.length < REPORTS_PER_DAY_MAX) return { ok: true, sent: sent.length, limit: REPORTS_PER_DAY_MAX };
  const oldest = sent.reduce((min, r) => Math.min(min, r.at), now);
  const retryAfterMs = Math.max(60000, oldest + WINDOW_MS - now);
  return {
    ok: false,
    code: 'REPORT_LIMIT',
    reason: `Лимит жалоб: не более ${REPORTS_PER_DAY_MAX} за 24 ч. Следующая будет доступна через ~${Math.ceil(retryAfterMs / 3600000)} ч.`,
    retryAfterMs,
    sent: sent.length,
    limit: REPORTS_PER_DAY_MAX
  };
}

/**
 * Не отправлял ли этот репортёр жалобу на этого игрока за последние 10 минут.
 * Совпадение — по HWID обвиняемого ИЛИ по нормализованному нику.
 */
function checkDuplicate(who = {}, target = {}, now = Date.now()) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  const duplicate = db.reports.find((r) => {
    if (r.reporter.key !== key) return false;
    if (r.at < now - SAME_TARGET_WINDOW_MS) return false;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = Boolean(targetName) && String(r.target.username || '').toLowerCase() === targetName;
    return sameHwid || sameName;
  });
  if (!duplicate) return { ok: true };
  const retryAfterMs = duplicate.at + SAME_TARGET_WINDOW_MS - now;
  return {
    ok: false,
    code: 'DUPLICATE_REPORT',
    reason: `Вы уже жаловались на этого игрока меньше 10 мин назад. Повторно можно через ~${Math.max(1, Math.ceil(retryAfterMs / 60000))} мин.`,
    retryAfterMs
  };
}

/** Сколько уникальных HWID жаловались на цель за 24 ч. */
function uniqueReportersFor(target = {}, now = Date.now()) {
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  const set = new Set();
  for (const r of db.reports) {
    if (r.at < now - WINDOW_MS) continue;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = Boolean(targetName) && String(r.target.username || '').toLowerCase() === targetName;
    if (!sameHwid && !sameName) continue;
    if (r.status === 'rejected') continue; // ложные жалобы не считаются
    set.add(r.reporter.hwid || `ip:${r.reporter.ip || 'unknown'}`);
  }
  return set.size;
}

/** Сколько подтверждённых нарушений (мут/бан) у цели за всё время. */
function confirmedViolationsFor(target = {}) {
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  return db.reports.filter((r) => {
    if (r.status !== 'muted' && r.status !== 'banned') return false;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = String(r.target.username || '').toLowerCase() === targetName;
    return sameHwid || sameName;
  }).length;
}

/** Должен ли репорт считаться "нарошным"/подозрительным. */
function shouldFlagSuspicious(who = {}, now = Date.now()) {
  const state = getReporterState(who, now);
  const recent = db.reports.filter(
    (r) => r.reporter.key === state.key && r.at > now - WINDOW_MS
  ).length;
  return state.suspicious || recent >= 5;
}

/* ===== False-report penalty ladder (0.9.18) ============================== */

const FALSE_LADDER_STEPS = [
  // falseIndex — счётчик ложных жалоб ПОСЛЕ текущего отклонения.
  { falseIndex: 1, action: 'WARN', muteMs: 0, reportBlockMs: 0, label: 'Предупреждение (1/3)' },
  { falseIndex: 2, action: 'MUTE_1H', muteMs: MUTE_1H_MS, reportBlockMs: REPORT_BLOCK_1ST_MS, label: 'Мут 1 ч. + запрет репортов 24 ч.' },
  { falseIndex: 3, action: 'MUTE_24H', muteMs: MUTE_24H_MS, reportBlockMs: REPORT_BLOCK_REPEAT_MS, label: 'Мут 24 ч. + запрет репортов 7 дн.' }
];

/**
 * Какая мера будет применена к заявителю, если жалоба по его счётчику
 * ложных окажется ложной. Используется и для превью в админке.
 * @param {number} falseCount текущее число отклонённых как ложные
 * @returns {{falseIndex:number, action:string, muteMs:number, reportBlockMs:number, label:string, next:boolean}}
 */
function previewFalsePenalty(falseCount = 0) {
  const index = Math.max(1, Math.floor(Number(falseCount) || 0) + 1);
  const step = index >= 3 ? FALSE_LADDER_STEPS[2] : FALSE_LADDER_STEPS[index - 1];
  return { ...step, falseIndex: index };
}

/** Человекочитаемый срок из миллисекунд («24 ч.», «7 дн.»). */
function formatDuration(ms) {
  const value = Number(ms) || 0;
  if (value >= 24 * 60 * 60 * 1000) return `${Math.round(value / (24 * 60 * 60 * 1000))} дн.`;
  return `${Math.max(1, Math.round(value / (60 * 60 * 1000)))} ч.`;
}

/* ===== Ladder ============================================================= */

/**
 * Лестница наказаний: 1-й инцидент → 1 ч мута, 2-й → 24 ч, 3-й и далее → бан.
 * Считаем подтверждённые (мут/бан) записи по цели.
 * @returns {{step:number, action:'MUTE_1H'|'MUTE_24H'|'BAN', label:string}}
 */
function nextLadderStep(target = {}) {
  const confirmed = confirmedViolationsFor(target);
  if (confirmed === 0) return { step: 1, action: 'MUTE_1H', label: 'Мут 1 ч' };
  if (confirmed === 1) return { step: 2, action: 'MUTE_24H', label: 'Мут 24 ч' };
  return { step: Math.min(confirmed + 1, 5), action: 'BAN', label: 'Бан HWID + IP' };
}

/* ===== Mutations ========================================================== */

/**
 * Создаёт запись жалобы (после всех проверок вызывающей стороны).
 * @param {object} input
 * @returns {object} сохранённая запись
 */
function addReport(input = {}) {
  const now = Number(input.at) || Date.now();
  const reporter = input.reporter || {};
  const target = input.target || {};
  const reporterKey = reporterKeyFor(reporter.hwid, reporter.ip);
  const state = getReporterState(reporter, now);

  const entry = reporterEntry(reporterKey);
  entry.hwid = reporter.hwid || entry.hwid || '';
  entry.username = reporter.username || entry.username || '';
  entry.total = Number(entry.total || 0) + 1;
  saveStats();

  const record = {
    id: newId(now),
    at: now,
    status: 'open',
    reason: String(input.reason || 'Не указана').slice(0, 200),
    lastMessage: String(input.lastMessage || '').slice(0, 200),
    channel: input.channel === 'trade' ? 'trade' : 'server',
    room: String(input.room || '').slice(0, 160),
    context: Array.isArray(input.context) ? input.context.slice(-CONTEXT_MESSAGES) : [],
    target: {
      username: String(target.username || '').slice(0, 24),
      hwid: String(target.hwid || '').slice(0, 128),
      hwidMasked: maskHwid(target.hwid),
      ip: maskIp(target.ip),
      online: target.online === true,
      isVip: target.isVip === true,
      uniqueReporters24h: uniqueReportersFor(target, now) + 1,
      confirmedViolations: confirmedViolationsFor(target),
      ladder: nextLadderStep(target)
    },
    reporter: {
      username: String(reporter.username || '').slice(0, 24),
      key: reporterKey,
      hwid: String(reporter.hwid || '').slice(0, 128),
      hwidMasked: maskHwid(reporter.hwid),
      ip: maskIp(reporter.ip),
      total: entry.total,
      falseReportsCount: state.falseReportsCount,
      sentLast24h: state.sentLast24h + 1,
      suspiciousReporter: shouldFlagSuspicious(reporter, now)
    },
    resolvedAt: null,
    resolvedBy: null
  };

  db.reports.push(record);
  saveReports();
  return record;
}

function findReport(id) {
  return db.reports.find((r) => r.id === id) || null;
}

/**
 * Отклонить жалобу.
 *  * withPenalty = true  (по умолчанию) — ложная: счётчик заявителя +1 и
 *    автоматическая мера по лестнице (предупреждение → мут 1 ч + блок
 *    репортов 24 ч → мут 24 ч + блок репортов 7 дн.).
 *  * withPenalty = false — «Отклонить (без штрафа)»: жалоба закрыта как
 *    отклонённая, счётчик и мут не меняются (спорные ситуации).
 * Уведомление заявителю складывается в очередь и доставляется сервером
 * (сразу, если он онлайн, иначе при следующем подключении).
 */
function rejectReport(id, now = Date.now(), options = {}) {
  const withPenalty = options.withPenalty !== false;
  const record = findReport(id);
  if (!record) return { ok: false, code: 'NOT_FOUND', reason: 'Жалоба не найдена.' };
  if (record.status !== 'open') return { ok: false, code: 'ALREADY_CLOSED', reason: 'Жалоба уже закрыта.' };

  record.status = 'rejected';
  record.resolvedAt = now;
  record.resolvedBy = 'admin';

  const entry = reporterEntry(record.reporter.key);

  if (!withPenalty) {
    record.punishment = { action: 'NONE', label: 'Отклонена без штрафа' };
    saveReports();
    return {
      ok: true,
      report: record,
      penalty: null,
      reporterFalseCount: Number(entry.falseReportsCount) || 0,
      chatMuteUntil: entry.chatMuteUntil > now ? entry.chatMuteUntil : 0,
      reporterBlockedUntil: entry.blockedUntil > now ? entry.blockedUntil : 0,
      blocked: false,
      notice: null
    };
  }

  entry.falseReportsCount = Number(entry.falseReportsCount || 0) + 1;
  entry.lastFalseAt = new Date(now).toISOString();

  const penalty = previewFalsePenalty(entry.falseReportsCount - 1);
  if (penalty.muteMs > 0) {
    entry.chatMuteUntil = Math.max(Number(entry.chatMuteUntil) || 0, now + penalty.muteMs);
  }
  if (penalty.reportBlockMs > 0) {
    entry.blockedUntil = Math.max(Number(entry.blockedUntil) || 0, now + penalty.reportBlockMs);
  }

  const notice = {
    code: 'FALSE_REPORT_PENALTY',
    falseCount: entry.falseReportsCount,
    level: penalty.action,
    reportId: record.id,
    at: new Date(now).toISOString(),
    reason: buildFalsePenaltyNotice(penalty, entry.falseReportsCount)
  };
  if (!Array.isArray(entry.pendingNotice)) entry.pendingNotice = [];
  entry.pendingNotice.push(notice);
  if (entry.pendingNotice.length > 5) entry.pendingNotice.splice(0, entry.pendingNotice.length - 5);

  record.punishment = {
    action: penalty.action,
    label: penalty.label,
    falseIndex: penalty.falseIndex,
    muteUntil: entry.chatMuteUntil > now ? entry.chatMuteUntil : 0,
    reportBlockUntil: entry.blockedUntil > now ? entry.blockedUntil : 0
  };

  saveStats();
  saveReports();

  return {
    ok: true,
    report: record,
    penalty,
    reporterFalseCount: entry.falseReportsCount,
    reporterBlockedUntil: entry.blockedUntil > now ? entry.blockedUntil : 0,
    chatMuteUntil: entry.chatMuteUntil > now ? entry.chatMuteUntil : 0,
    blocked: entry.blockedUntil > now,
    notice
  };
}

/** Текст уведомления заявителю о мере за ложную жалобу. */
function buildFalsePenaltyNotice(penalty, falseCount) {
  if (penalty.action === 'WARN') {
    return `⚠️ Ложная жалоба отклонена модератором. Ложных жалоб: ${falseCount}/3. `
      + 'Повторная приведёт к муту на 1 ч. и блокировке репортов на 24 ч.';
  }
  if (penalty.action === 'MUTE_1H') {
    return `⛔ Ложные жалобы: ${falseCount}/3. Модератор отклонил вашу жалобу как ложную. `
      + `Вы в муте на 1 ч., отправка жалоб запрещена на ${formatDuration(penalty.reportBlockMs)}.`;
  }
  return `⛔ Ложные жалобы: ${falseCount}. Модератор отклонил вашу жалобу как ложную. `
    + `Вы в муте на 24 ч., отправка жалоб запрещена на ${formatDuration(penalty.reportBlockMs)}.`;
}

/** Забрать (и очистить) отложенные уведомления о санкциях за ложные жалобы. */
function takePendingNotices(who = {}, now = Date.now(), persist = true) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const entry = statsDb.reporters[key];
  if (!entry || !Array.isArray(entry.pendingNotice) || !entry.pendingNotice.length) return [];
  const notices = entry.pendingNotice.slice();
  entry.pendingNotice = [];
  if (persist) saveStats();
  return notices.map((n) => ({ ...n, tookAt: now }));
}

/** Есть ли у репортёра отложенные уведомления (без очистки). */
function peekPendingNotices(who = {}) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const entry = statsDb.reporters[key];
  return entry && Array.isArray(entry.pendingNotice) ? entry.pendingNotice.slice() : [];
}

/**
 * Убирает из очереди уведомления по указанным id жалоб (их уже доставили
 * живому заявителю). Новые уведомления не затрагивает — гонка «отклонили,
 * пока заявитель переподключался» не теряет предупреждение.
 */
function clearPendingNoticesFor(who = {}, reportIds = []) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const entry = statsDb.reporters[key];
  if (!entry || !Array.isArray(entry.pendingNotice)) return 0;
  const ids = new Set(reportIds.filter(Boolean));
  if (!ids.size) return 0;
  const before = entry.pendingNotice.length;
  entry.pendingNotice = entry.pendingNotice.filter((n) => !ids.has(n.reportId));
  const removed = before - entry.pendingNotice.length;
  if (removed > 0) saveStats();
  return removed;
}

/** Блокирующий мут в чате, наложенный лестницей ложных жалоб. */
function falseReportMuteUntilFor(hwid, now = Date.now()) {
  if (!hwid) return 0;
  const entry = statsDb.reporters[String(hwid).slice(0, 160)];
  return entry && entry.chatMuteUntil > now ? entry.chatMuteUntil : 0;
}

/**
 * Статус репортов для клиента (auth/report_status):
 * сколько ложных, сколько отправлено за 24 ч, активные запреты и мут.
 */
function reportStatusFor(who = {}, now = Date.now()) {
  const state = getReporterState(who, now);
  return {
    falseReportsCount: state.falseReportsCount,
    limit: REPORTS_PER_DAY_MAX,
    sentLast24h: state.sentLast24h,
    blocked: state.blocked,
    blockedUntil: state.blockedUntil,
    chatMuteUntil: state.chatMuteUntil,
    suspicious: state.suspicious
  };
}

/**
 * Отметить жалобу как рассмотренную (предупреждение выдано вручную).
 * Опциональный status: 'warned' (по умолчанию) | 'muted' | 'banned'.
 */
function resolveReport(id, nextStatus = 'warned', extra = {}) {
  const record = findReport(id);
  if (!record) return { ok: false, code: 'NOT_FOUND', reason: 'Жалоба не найдена.' };
  if (record.status !== 'open') return { ok: false, code: 'ALREADY_CLOSED', reason: 'Жалоба уже закрыта.' };
  const status = STATUSES.includes(nextStatus) ? nextStatus : 'warned';
  record.status = status;
  record.resolvedAt = Date.now();
  record.resolvedBy = 'admin';
  if (extra.punishment) record.punishment = extra.punishment;
  saveReports();
  return { ok: true, report: record };
}

/** Удалить все закрытые жалобы, оставить открытые. */
function clearClosed() {
  const before = db.reports.length;
  db.reports = db.reports.filter((r) => !CLOSED_STATUSES.includes(r.status));
  const removed = before - db.reports.length;
  if (removed > 0) saveReports();
  return { ok: true, removed, remaining: db.reports.length };
}

/* ===== Read API =========================================================== */

function serialize(r) {
  return {
    ...r,
    target: { ...r.target },
    reporter: { ...r.reporter },
    context: Array.isArray(r.context) ? r.context : [],
    atIso: new Date(r.at).toISOString()
  };
}

/** Список жалоб: открытые сверху (свежие первыми), затем закрытые. */
function listReports(options = {}) {
  const status = options.status || 'all';
  const rows = db.reports
    .filter((r) => status === 'all' || r.status === status)
    .sort((a, b) => {
      const aOpen = a.status === 'open' ? 1 : 0;
      const bOpen = b.status === 'open' ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.at - a.at;
    });
  return rows.map(serialize);
}

function stats(now = Date.now()) {
  const open = db.reports.filter((r) => r.status === 'open').length;
  const closed = db.reports.filter((r) => CLOSED_STATUSES.includes(r.status)).length;
  const last24h = db.reports.filter((r) => r.at > now - WINDOW_MS).length;
  const suspended = Object.values(statsDb.reporters || {}).filter((e) => (e.blockedUntil || 0) > now).length;
  return { total: db.reports.length, open, closed, last24h, suspendedReporters: suspended };
}

/** Открытые жалобы на конкретную цель (для авто-эскалации). */
function openReportsFor(target = {}) {
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  return db.reports.filter((r) => {
    if (r.status !== 'open') return false;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = Boolean(targetName) && String(r.target.username || '').toLowerCase() === targetName;
    return sameHwid || sameName;
  });
}

module.exports = {
  REPORTS_FILE,
  STATS_FILE,
  WINDOW_MS,
  MUTE_1H_MS,
  MUTE_24H_MS,
  FALSE_SUSPICIOUS,
  FALSE_BLOCK,
  REPORT_BLOCK_1ST_MS,
  REPORT_BLOCK_REPEAT_MS,
  REPORTS_PER_DAY_MAX,
  SAME_TARGET_WINDOW_MS,
  CONTEXT_MESSAGES,
  AUTO_ESCALATE_UNIQUE_HWID,
  CLOSED_STATUSES,
  reporterKeyFor,
  getReporterState,
  checkReporterAllowed,
  checkDuplicate,
  checkSameTargetCooldown,
  checkDailyLimit,
  uniqueReportersFor,
  confirmedViolationsFor,
  shouldFlagSuspicious,
  nextLadderStep,
  previewFalsePenalty,
  buildFalsePenaltyNotice,
  formatDuration,
  takePendingNotices,
  peekPendingNotices,
  clearPendingNoticesFor,
  falseReportMuteUntilFor,
  reportStatusFor,
  addReport,
  findReport,
  rejectReport,
  resolveReport,
  clearClosed,
  listReports,
  stats,
  openReportsFor,
  maskHwid,
  // для тестов
  _files: { REPORTS_FILE, STATS_FILE },
  _reset() {
    db = emptyDb();
    statsDb = emptyStats();
  },
  _reload() {
    // Восстанавливает состояние из файлов на диске БЕЗ потери записей, которые
    // уже есть в памяти (live-сервер может писать в те же файлы параллельно).
    const disk = readJson(REPORTS_FILE, emptyDb());
    const memoryIds = new Set(db.reports.map((r) => r.id));
    for (const record of Array.isArray(disk.reports) ? disk.reports : []) {
      if (!memoryIds.has(record.id)) db.reports.push(record);
    }
    const diskStats = readJson(STATS_FILE, emptyStats());
    const diskReporters = diskStats.reporters && typeof diskStats.reporters === 'object' ? diskStats.reporters : {};
    for (const [key, entry] of Object.entries(diskReporters)) {
      const local = statsDb.reporters[key];
      if (!local || (Number(entry.falseReportsCount) || 0) > (Number(local.falseReportsCount) || 0)) {
        statsDb.reporters[key] = entry;
      }
    }
  }
};
