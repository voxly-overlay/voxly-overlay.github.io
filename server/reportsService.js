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
const FALSE_BLOCK = 5;                          // ≥5 отклонённых → блок отправки на 24 ч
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
      lastFalseAt: null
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
    sentLast24h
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
 * Не отправлял ли этот репортёр жалобу на этого игрока за последние 24 ч.
 * Совпадение — по HWID обвиняемого ИЛИ по нормализованному нику (обвиняемый мог
 * переподключиться без HWID).
 */
function checkDuplicate(who = {}, target = {}, now = Date.now()) {
  const key = reporterKeyFor(who.hwid, who.ip);
  const targetHwid = String(target.hwid || '');
  const targetName = String(target.username || '').toLowerCase();
  const duplicate = db.reports.find((r) => {
    if (r.reporter.key !== key) return false;
    if (r.at < now - WINDOW_MS) return false;
    const sameHwid = Boolean(targetHwid) && r.target.hwid === targetHwid;
    const sameName = Boolean(targetName) && String(r.target.username || '').toLowerCase() === targetName;
    return sameHwid || sameName;
  });
  if (!duplicate) return { ok: true };
  const retryAfterMs = duplicate.at + WINDOW_MS - now;
  return {
    ok: false,
    code: 'DUPLICATE_REPORT',
    reason: `Вы уже жаловались на этого игрока меньше 24 ч назад. Повторно можно через ~${Math.ceil(retryAfterMs / 3600000)} ч.`,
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
 * Отклонить как ложную: жалоба закрыта, обвиняемый без санкций,
 * у отправителя falseReportsCount + 1, при ≥5 — блок отправки на 24 ч.
 */
function rejectReport(id, now = Date.now()) {
  const record = findReport(id);
  if (!record) return { ok: false, code: 'NOT_FOUND', reason: 'Жалоба не найдена.' };
  if (record.status !== 'open') return { ok: false, code: 'ALREADY_CLOSED', reason: 'Жалоба уже закрыта.' };

  record.status = 'rejected';
  record.resolvedAt = now;
  record.resolvedBy = 'admin';

  const entry = reporterEntry(record.reporter.key);
  entry.falseReportsCount = Number(entry.falseReportsCount || 0) + 1;
  entry.lastFalseAt = new Date(now).toISOString();
  let blocked = false;
  if (entry.falseReportsCount >= FALSE_BLOCK && !(entry.blockedUntil > now)) {
    entry.blockedUntil = now + WINDOW_MS;
    blocked = true;
  }
  saveStats();
  saveReports();

  return {
    ok: true,
    report: record,
    reporterFalseCount: entry.falseReportsCount,
    reporterBlockedUntil: entry.blockedUntil > now ? entry.blockedUntil : 0,
    blocked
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
  CONTEXT_MESSAGES,
  AUTO_ESCALATE_UNIQUE_HWID,
  CLOSED_STATUSES,
  reporterKeyFor,
  getReporterState,
  checkReporterAllowed,
  checkDuplicate,
  uniqueReportersFor,
  confirmedViolationsFor,
  shouldFlagSuspicious,
  nextLadderStep,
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
