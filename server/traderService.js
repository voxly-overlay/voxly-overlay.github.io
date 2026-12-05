'use strict';

// ============================================================================
// TRADER subscriptions — crypto keys, HWID binding, expiry, revocation.
// Storage: server/data/trader-keys.json (override with TRADER_KEYS_FILE).
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 3650; // «Навсегда» в админке
const MAX_BATCH = 50;
const KEY_PREFIX = 'VOXLY';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const KEY_REGEX = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
// Записи без ключа (реферальные награды) не проходят KEY_REGEX и живут только
// в памяти-файле: их пропускает normalizeRecord по отдельному префиксу.
const BONUS_PREFIX = 'BONUS-';

const DEFAULT_FILE = path.join(__dirname, 'data', 'trader-keys.json');
const KEYS_FILE = process.env.TRADER_KEYS_FILE
  ? path.resolve(process.env.TRADER_KEYS_FILE)
  : DEFAULT_FILE;

/** @type {Map<string, {key:string, days:number, createdAt:string, activatedAt:string|null, expiresAt:string|null, boundHwid:string|null, boundUsername:string|null, revoked:boolean}>} */
const keys = new Map();
let loaded = false;

function iso(ms) {
  return new Date(ms).toISOString();
}

function toMs(value) {
  if (!value) return 0;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const key = String(raw.key || '').trim().toUpperCase();
  // BONUS-<hwid>: запись без пользовательского ключа (бонус по времени).
  if (key.startsWith(BONUS_PREFIX)) {
    const boundHwid = raw.boundHwid ? String(raw.boundHwid).slice(0, 128) : null;
    if (!boundHwid) return null;
    return {
      key,
      days: 0,
      createdAt: raw.createdAt ? iso(toMs(raw.createdAt) || Date.now()) : iso(Date.now()),
      activatedAt: raw.activatedAt ? iso(toMs(raw.activatedAt) || Date.now()) : iso(Date.now()),
      expiresAt: raw.expiresAt ? iso(toMs(raw.expiresAt) || 0) : null,
      boundHwid,
      boundUsername: null,
      revoked: raw.revoked === true
    };
  }
  if (!KEY_REGEX.test(key)) return null;
  const days = Number(raw.days);
  const createdAt = raw.createdAt ? iso(toMs(raw.createdAt) || Date.now()) : iso(Date.now());
  const activatedAt = raw.activatedAt ? iso(toMs(raw.activatedAt) || Date.now()) : null;
  const expiresAt = raw.expiresAt ? iso(toMs(raw.expiresAt) || 0) : null;
  return {
    key,
    days: Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), MAX_DAYS) : 30,
    createdAt,
    activatedAt,
    expiresAt,
    boundHwid: raw.boundHwid ? String(raw.boundHwid).slice(0, 128) : null,
    boundUsername: raw.boundUsername ? String(raw.boundUsername).slice(0, 24) : null,
    revoked: raw.revoked === true
  };
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true });
    const payload = {
      version: 1,
      updatedAt: iso(Date.now()),
      keys: [...keys.values()]
    };
    const tmp = `${KEYS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, KEYS_FILE);
    return true;
  } catch (err) {
    console.error('[trader] не удалось сохранить базу ключей:', err.message);
    return false;
  }
}

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(KEYS_FILE)) return;
    const raw = fs.readFileSync(KEYS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.keys) ? parsed.keys : []);
    for (const item of list) {
      const record = normalizeRecord(item);
      if (record) keys.set(record.key, record);
    }
  } catch (err) {
    console.error('[trader] база ключей повреждена, создаём новую:', err.message);
    try {
      fs.renameSync(KEYS_FILE, `${KEYS_FILE}.corrupt-${Date.now()}`);
    } catch (_) {
      // Файл мог исчезнуть между чтением и переименованием — не критично.
    }
    keys.clear();
  }
}

function normalizeKey(value) {
  return String(value == null ? '' : value).trim().toUpperCase().replace(/\s+/g, '');
}

function isValidKeyFormat(value) {
  return KEY_REGEX.test(normalizeKey(value));
}

function randomBlock() {
  let out = '';
  for (let i = 0; i < 4; i += 1) out += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  return out;
}

function generateKeyValue() {
  ensureLoaded();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `${KEY_PREFIX}-${randomBlock()}-${randomBlock()}-${randomBlock()}`;
    if (!keys.has(candidate)) return candidate;
  }
  // Практически недостижимо: 36^12 вариантов на один префикс.
  return `${KEY_PREFIX}-${randomBlock()}-${randomBlock()}-${randomBlock()}`;
}

function statusOf(record, now = Date.now()) {
  if (record.revoked) return 'revoked';
  if (!record.activatedAt || !record.expiresAt) return 'new';
  if (toMs(record.expiresAt) <= now) return 'expired';
  return 'active';
}

function daysLeftOf(record, now = Date.now()) {
  const exp = toMs(record.expiresAt);
  if (!exp || record.revoked) return 0;
  return Math.max(0, Math.ceil((exp - now) / DAY_MS));
}

function decorate(record, now = Date.now()) {
  return {
    ...record,
    status: statusOf(record, now),
    daysLeft: daysLeftOf(record, now)
  };
}

/** Генерация партии ключей. days: 1..3650, count: 1..50. */
function generateKeys({ days, count } = {}) {
  ensureLoaded();
  const dayCount = Number(days);
  const batch = Number(count);

  if (!Number.isFinite(dayCount) || Math.floor(dayCount) !== dayCount || dayCount < 1 || dayCount > MAX_DAYS) {
    return { ok: false, code: 'BAD_DAYS', reason: `Срок должен быть целым числом от 1 до ${MAX_DAYS} дней.` };
  }
  if (!Number.isFinite(batch) || Math.floor(batch) !== batch || batch < 1 || batch > MAX_BATCH) {
    return { ok: false, code: 'BAD_COUNT', reason: `Количество должно быть целым числом от 1 до ${MAX_BATCH}.` };
  }

  const createdAt = iso(Date.now());
  const created = [];
  for (let i = 0; i < batch; i += 1) {
    const key = generateKeyValue();
    const record = {
      key,
      days: dayCount,
      createdAt,
      activatedAt: null,
      expiresAt: null,
      boundHwid: null,
      boundUsername: null,
      revoked: false
    };
    keys.set(key, record);
    created.push({ ...record });
  }
  persist();
  return { ok: true, keys: created };
}

/**
 * Активация ключа.
 * Возвращает { ok, code?, reason?, record? }.
 * Повторная активация тем же HWID идемпотентна и не продлевает срок.
 */
function activate({ key, hwid, username } = {}) {
  ensureLoaded();
  const normalized = normalizeKey(key);
  const deviceId = String(hwid || '').trim();

  if (!KEY_REGEX.test(normalized)) {
    return { ok: false, code: 'BAD_KEY', reason: 'Неверный формат ключа. Ожидается VOXLY-XXXX-XXXX-XXXX.' };
  }
  if (!deviceId) {
    return { ok: false, code: 'NO_HWID', reason: 'Не удалось определить HWID устройства.' };
  }

  const record = keys.get(normalized);
  if (!record) return { ok: false, code: 'KEY_NOT_FOUND', reason: 'Ключ не найден.' };
  if (record.revoked) return { ok: false, code: 'KEY_REVOKED', reason: 'Ключ отозван.' };
  if (record.boundHwid && record.boundHwid !== deviceId) {
    return { ok: false, code: 'KEY_BOUND', reason: 'Ключ уже привязан к другому ПК.' };
  }

  const now = Date.now();

  if (record.boundHwid === deviceId) {
    if (toMs(record.expiresAt) <= now) {
      return { ok: false, code: 'KEY_EXPIRED', reason: 'Срок действия ключа истёк.' };
    }
    if (username && !record.boundUsername) {
      record.boundUsername = String(username).slice(0, 24);
      persist();
    }
    return { ok: true, code: 'ALREADY_ACTIVE', record: decorate(record, now) };
  }

  record.activatedAt = iso(now);
  record.expiresAt = iso(now + record.days * DAY_MS);
  record.boundHwid = deviceId;
  record.boundUsername = String(username || '').slice(0, 24) || null;
  persist();
  return { ok: true, code: 'ACTIVATED', record: decorate(record, now) };
}

function revoke(key) {
  ensureLoaded();
  const normalized = normalizeKey(key);
  if (!KEY_REGEX.test(normalized)) {
    return { ok: false, code: 'BAD_KEY', reason: 'Неверный формат ключа.' };
  }
  const record = keys.get(normalized);
  if (!record) return { ok: false, code: 'KEY_NOT_FOUND', reason: 'Ключ не найден.' };
  if (record.revoked) return { ok: true, code: 'ALREADY_REVOKED', record: decorate(record) };
  record.revoked = true;
  persist();
  return { ok: true, code: 'REVOKED', record: decorate(record) };
}

/**
 * Продление/выдача статуса без ключа — награды реферальной системы и любые
 * бонусы по времени. Создаёт или продлевает запись BONUS-<hwid>.
 * expiresAt продлевается от текущего срока, если он ещё не истёк, иначе от now.
 */
function extendHwid(hwid, ms, note = 'bonus') {
  ensureLoaded();
  const deviceId = String(hwid || '').trim();
  const duration = Math.floor(Number(ms));
  if (!deviceId) return { ok: false, code: 'NO_HWID', reason: 'Не удалось определить HWID устройства.' };
  if (!Number.isFinite(duration) || duration <= 0) {
    return { ok: false, code: 'BAD_DURATION', reason: 'Некорректная длительность бонуса.' };
  }

  const recordKey = `${BONUS_PREFIX}${deviceId}`;
  const now = Date.now();
  let record = keys.get(recordKey);
  if (!record) {
    record = {
      key: recordKey,
      days: 0,
      createdAt: iso(now),
      activatedAt: iso(now),
      expiresAt: iso(now + duration),
      boundHwid: deviceId,
      boundUsername: null,
      revoked: false
    };
    keys.set(recordKey, record);
  } else {
    const current = toMs(record.expiresAt);
    const base = current > now ? current : now;
    record.expiresAt = iso(base + duration);
    if (!record.activatedAt) record.activatedAt = iso(now);
  }
  persist();
  return { ok: true, expiresAt: record.expiresAt, record: decorate(record, now), note };
}

/**
 * 0.9.50: сокращение срока (админка «снять VIP»). Уменьшает expiresAt всех
 * живых записей устройства на duration; если срок вышел — запись отзывается,
 * чтобы getStatusForHwid не считал её активной. Ключи (не BONUS-) не
 * отзываются: их срок принадлежит покупателю кода, снимается только бонус.
 */
function shrinkHwid(hwid, ms) {
  ensureLoaded();
  const deviceId = String(hwid || '').trim();
  const duration = Math.floor(Number(ms));
  if (!deviceId) return { ok: false, code: 'NO_HWID', reason: 'Не удалось определить HWID устройства.' };
  if (!Number.isFinite(duration) || duration <= 0) {
    return { ok: false, code: 'BAD_DURATION', reason: 'Некорректная длительность сокращения.' };
  }
  const now = Date.now();
  let touched = 0;
  let bestExpires = 0;
  for (const record of keys.values()) {
    if (record.revoked || record.boundHwid !== deviceId) continue;
    const current = toMs(record.expiresAt);
    if (!current || current <= now) continue;
    const next = current - duration;
    touched += 1;
    if (next <= now) {
      record.expiresAt = iso(now);
      if (record.key.startsWith(BONUS_PREFIX)) record.revoked = true;
    } else {
      record.expiresAt = iso(next);
      bestExpires = Math.max(bestExpires, next);
    }
  }
  if (!touched) return { ok: false, code: 'NO_VIP', reason: 'У устройства нет активного статуса.' };
  persist();
  return { ok: true, expiresAt: bestExpires ? iso(bestExpires) : null, expires: bestExpires };
}

/** Статус подписки для устройства. */
function getStatusForHwid(hwid) {
  ensureLoaded();
  const deviceId = String(hwid || '').trim();
  const empty = { isTrader: false, expiresAt: null, daysLeft: 0, key: null, boundUsername: null };
  if (!deviceId) return empty;

  const now = Date.now();
  let best = null;
  let bestExpires = 0;
  for (const record of keys.values()) {
    if (record.revoked) continue;
    if (record.boundHwid !== deviceId) continue;
    const exp = toMs(record.expiresAt);
    if (!exp || exp <= now) continue;
    if (exp > bestExpires) {
      best = record;
      bestExpires = exp;
    }
  }
  if (!best) return empty;

  // Срок — далёкий горизонт для бонусной записи без ключа (аналог «Навсегда»).
  const key = best.key && best.key.startsWith(BONUS_PREFIX) ? null : best.key;
  return {
    isTrader: true,
    expiresAt: best.expiresAt,
    daysLeft: Math.max(0, Math.ceil((bestExpires - now) / DAY_MS)),
    key,
    boundUsername: best.boundUsername
  };
}

function isTraderHwid(hwid) {
  return getStatusForHwid(hwid).isTrader;
}

/** 0.9.50: сброс кэша базы ключей (тесты с разными TRADER_KEYS_FILE). */
function reloadForTests() {
  keys.clear();
  loaded = false;
}

/** Статус по самому ключу (для админки и консоли). */
function getKeyStatus(key) {
  ensureLoaded();
  const normalized = normalizeKey(key);
  if (!KEY_REGEX.test(normalized)) return null;
  const record = keys.get(normalized);
  return record ? decorate(record) : null;
}

function listKeys() {
  ensureLoaded();
  const now = Date.now();
  return [...keys.values()]
    .filter((record) => !record.key.startsWith(BONUS_PREFIX))
    .map((record) => decorate(record, now))
    .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
}

function stats() {
  ensureLoaded();
  const now = Date.now();
  const result = { total: 0, newKeys: 0, active: 0, expired: 0, revoked: 0, activeTraders: 0 };
  const activeHwids = new Set();

  for (const record of keys.values()) {
    if (record.key.startsWith(BONUS_PREFIX)) continue;
    result.total += 1;
    const status = statusOf(record, now);
    if (status === 'new') result.newKeys += 1;
    else if (status === 'active') {
      result.active += 1;
      if (record.boundHwid) activeHwids.add(record.boundHwid);
    } else if (status === 'expired') result.expired += 1;
    else result.revoked += 1;
  }

  result.activeTraders = activeHwids.size;
  return result;
}

module.exports = {
  DAY_MS,
  MAX_DAYS,
  MAX_BATCH,
  KEYS_FILE,
  BONUS_PREFIX,
  isValidKeyFormat,
  normalizeKey,
  generateKeys,
  activate,
  revoke,
  extendHwid,
  shrinkHwid,
  reloadForTests,
  getStatusForHwid,
  getKeyStatus,
  isTraderHwid,
  listKeys,
  stats
};