'use strict';

// ============================================================================
// Реферальная система «Пригласи друга» (0.8.0).
//
// Модель:
//   - у каждого HWID постоянный код VOX-XXXXXX (детерминированно от hwid);
//   - HWID может активировать ровно один чужой код и только один раз, свой
//     код активировать нельзя (защита от накрутки);
//   - от приглашённого накапливается «игровое время» (900 с в активной
//     сессии Roblox) → двоечник получает +12 ч VIP;
//   - за каждых 3 квалифицированных друзей пригласивший получает +24 ч VIP.
//
// Хранилище: server/data/referrals.json (override: REFERRALS_FILE).
// Награды выдаются БЕЗ прямого трейдера: модуль возвращает описания наград,
// а сетевой слой (server.js) применяет их через traderService.extendHwid().
// Это держит модуль чистым и тестируемым без побочных эффектов.
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CODE_PREFIX = 'VOX';
const CODE_LENGTH = 6;
const CODE_REGEX = /^VOX-[A-Z0-9]{6}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // без 0/O и 1/I

// 0.9.65: порог можно понизить для интеграционных тестов (REFERRAL_QUALIFY_SECONDS).
// В проде переменная не задана → 15 минут.
const QUALIFY_SECONDS = Math.max(1, Math.round(Number(process.env.REFERRAL_QUALIFY_SECONDS) || 900));
const FRIEND_BONUS_MS = 12 * 60 * 60 * 1000;   // +12 ч приглашённому
const REFERRER_REWARD_MS = 24 * 60 * 60 * 1000; // +24 ч пригласившему
const FRIENDS_PER_REWARD = 3;
const MAX_PLAUSIBLE_SECONDS = 6 * 60 * 60; // защита от подделанного отчёта

const DEFAULT_FILE = path.join(__dirname, 'data', 'referrals.json');
const REFERRALS_FILE = process.env.REFERRALS_FILE
  ? path.resolve(process.env.REFERRALS_FILE)
  : DEFAULT_FILE;

/**
 * @typedef {{ code:string, ownerHwid:string, createdAt:string }} Link
 * @type {{ version:number, updatedAt:string, codes:Object<string,string>, hwids:Object<string,Object> }}
 */
let store = emptyStore();
let loaded = false;

function emptyStore() {
  return { version: 1, updatedAt: null, codes: {}, hwids: {} };
}

function iso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function deviceIdOf(hwid) {
  return String(hwid || '').trim().slice(0, 128);
}

/** Детерминированный код устройства: одинаков при перезапусках и переустановке. */
function generateCode(hwid) {
  const digest = crypto.createHash('sha256').update(`voxly-referral|${deviceIdOf(hwid)}`).digest();
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) out += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length];
  return `${CODE_PREFIX}-${out}`;
}

function normalizeCode(value) {
  return String(value == null ? '' : value).trim().toUpperCase().replace(/\s+/g, '');
}

function isValidCode(value) {
  return CODE_REGEX.test(normalizeCode(value));
}

function ensureRecord(hwid) {
  const deviceId = deviceIdOf(hwid);
  if (!store.hwids[deviceId]) {
    store.hwids[deviceId] = {
      hwid: deviceId,
      code: generateCode(deviceId),
      invitedBy: null,        // HWID пригласившего (после успешной активации кода)
      invitedAt: null,
      qualified: false,       // 15 минут накоплено → награды выданы
      qualifiedAt: null,
      playSeconds: 0,
      friendBonusGranted: false,
      lastRewardAt: null,
      rewardMilestone: 0      // сколько раз выдано +24 ч
    };
  }
  if (!store.hwids[deviceId].code) store.hwids[deviceId].code = generateCode(deviceId);
  store.codes[store.hwids[deviceId].code] = deviceId;
  return store.hwids[deviceId];
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(REFERRALS_FILE), { recursive: true });
    store.updatedAt = iso();
    const tmp = `${REFERRALS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, REFERRALS_FILE);
    return true;
  } catch (err) {
    console.error('[referral] не удалось сохранить базу рефералов:', err.message);
    return false;
  }
}

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(REFERRALS_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(REFERRALS_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return;
    store = {
      version: 1,
      updatedAt: parsed.updatedAt || null,
      codes: parsed.codes && typeof parsed.codes === 'object' ? parsed.codes : {},
      hwids: parsed.hwids && typeof parsed.hwids === 'object' ? parsed.hwids : {}
    };
    // Индексы кодов восстанавливаются из записей: файл без codes не теряет ссылки.
    for (const [hwid, record] of Object.entries(store.hwids)) {
      if (!record || typeof record !== 'object') {
        delete store.hwids[hwid];
        continue;
      }
      record.hwid = hwid;
      if (!record.code) record.code = generateCode(hwid);
      store.codes[record.code] = hwid;
      record.playSeconds = Math.max(0, Number(record.playSeconds) || 0);
      record.qualified = record.qualified === true;
      record.friendBonusGranted = record.friendBonusGranted === true;
      record.rewardMilestone = Math.max(0, Number(record.rewardMilestone) || 0);
    }
  } catch (err) {
    console.error('[referral] база рефералов повреждена, создаём новую:', err.message);
    try {
      fs.renameSync(REFERRALS_FILE, `${REFERRALS_FILE}.corrupt-${Date.now()}`);
    } catch (_) {
      // Файл мог исчезнуть — не критично.
    }
    store = emptyStore();
  }
}

/** Количество HWID, привязавших код этого устройства. */
function invitedCountOf(ownerHwid) {
  let invited = 0;
  let qualified = 0;
  for (const record of Object.values(store.hwids)) {
    if (record.invitedBy !== ownerHwid) continue;
    invited += 1;
    if (record.qualified) qualified += 1;
  }
  return { invited, qualified };
}

function ensureCode(hwid) {
  const deviceId = deviceIdOf(hwid);
  if (!deviceId) return { ok: false, code: 'NO_HWID', reason: 'Не удалось определить HWID устройства.' };
  ensureLoaded();
  const record = ensureRecord(deviceId);
  persist();
  return { ok: true, code: record.code };
}

/** Полный статус реферала для устройства. */
function getStatus(hwid) {
  ensureLoaded();
  const deviceId = deviceIdOf(hwid);
  if (!deviceId) {
    return {
      ok: false,
      code: 'NO_HWID',
      reason: 'Не удалось определить HWID устройства.',
      referralCode: null,
      invitedCount: 0,
      qualifiedCount: 0,
      progress: 0,
      toNextReward: FRIENDS_PER_REWARD,
      friendsPerReward: FRIENDS_PER_REWARD,
      applyAllowed: false,
      appliedCode: null,
      friend: null
    };
  }

  const record = ensureRecord(deviceId);
  persist();
  const { invited, qualified } = invitedCountOf(deviceId);

  return {
    ok: true,
    referralCode: record.code,
    invitedCount: invited,
    qualifiedCount: qualified,
    progress: qualified % FRIENDS_PER_REWARD,
    toNextReward: FRIENDS_PER_REWARD - (qualified % FRIENDS_PER_REWARD),
    friendsPerReward: FRIENDS_PER_REWARD,
    rewardHours: REFERRER_REWARD_MS / 3600000,
    friendBonusHours: FRIEND_BONUS_MS / 3600000,
    qualifyMinutes: Math.round(QUALIFY_SECONDS / 60),
    applyAllowed: !record.invitedBy,
    appliedCode: record.invitedBy ? (store.hwids[record.invitedBy] || {}).code || null : null,
    // Своя сторона «приглашённого»: сколько секунд игры уже накоплено.
    friend: {
      playSeconds: record.playSeconds,
      requiredSeconds: QUALIFY_SECONDS,
      qualified: record.qualified
    },
    playSeconds: record.playSeconds,
    requiredSeconds: QUALIFY_SECONDS,
    qualified: record.qualified
  };
}

/**
 * Активация чужого кода.
 * @returns {{ok:boolean, code?:string, reason?:string, referralCode?:string}}
 */
function applyCode({ hwid, code } = {}) {
  ensureLoaded();
  const deviceId = deviceIdOf(hwid);
  if (!deviceId) return { ok: false, code: 'NO_HWID', reason: 'Не удалось определить HWID устройства.' };

  const normalized = normalizeCode(code);
  if (!isValidCode(normalized)) {
    return { ok: false, code: 'BAD_CODE', reason: 'Неверный формат кода. Ожидается VOX-XXXXXX.' };
  }

  const record = ensureRecord(deviceId);
  if (record.invitedBy) {
    return { ok: false, code: 'ALREADY_APPLIED', reason: 'Вы уже вводили код друга — повторно нельзя.' };
  }

  const ownerHwid = store.codes[normalized];
  if (!ownerHwid) {
    return { ok: false, code: 'CODE_NOT_FOUND', reason: 'Код не найден. Проверьте написание.' };
  }
  if (ownerHwid === deviceId) {
    return { ok: false, code: 'SELF_REFERRAL', reason: 'Нельзя ввести собственный код.' };
  }
  // Защита от петель A→B→A: у пригласившего уже стоит этот HWID приглашённым.
  const ownerRecord = store.hwids[ownerHwid];
  if (ownerRecord && ownerRecord.invitedBy === deviceId) {
    return { ok: false, code: 'MUTUAL_REFERRAL', reason: 'Этот друг уже указывал вас — обмен невозможен.' };
  }

  record.invitedBy = ownerHwid;
  record.invitedAt = iso();
  persist();
  return { ok: true, code: 'APPLIED', referralCode: record.code, inviterHwid: ownerHwid };
}

/**
 * Накопление игрового времени приглашённого.
 * seconds — приращение с прошлого отчёта (клиент шлёт дельту!).
 * Возвращает { ok, qualified, rewards: [{ hwid, ms, reason }] }.
 */
function addPlayTime({ hwid, seconds } = {}) {
  ensureLoaded();
  const deviceId = deviceIdOf(hwid);
  if (!deviceId) return { ok: false, code: 'NO_HWID', rewards: [] };

  const delta = Math.floor(Number(seconds));
  if (!Number.isFinite(delta) || delta <= 0) {
    // 0.9.65: отчёт без дельты (например, сервер зачёл 0 из-за клампа) всё
    // равно возвращает текущий прогресс, чтобы клиент не терял поля.
    const record = ensureRecord(deviceId);
    persist();
    return {
      ok: true,
      rewards: [],
      added: 0,
      playSeconds: record.playSeconds || 0,
      requiredSeconds: QUALIFY_SECONDS,
      qualified: record.qualified === true
    };
  }

  const record = ensureRecord(deviceId);
  if (!record.invitedBy || record.qualified) {
    return { ok: true, rewards: [], added: 0, qualified: record.qualified };
  }

  const capped = Math.min(delta, MAX_PLAUSIBLE_SECONDS);
  record.playSeconds += capped;
  const rewards = [];

  if (record.playSeconds >= QUALIFY_SECONDS) {
    record.qualified = true;
    record.qualifiedAt = iso();
    // Приглашённый: +12 ч VIP.
    if (!record.friendBonusGranted) {
      record.friendBonusGranted = true;
      rewards.push({ hwid: deviceId, ms: FRIEND_BONUS_MS, reason: 'friend_bonus' });
    }
    // Пригласивший: каждые 3 квалифицированных → +24 ч.
    const ownerHwid = record.invitedBy;
    const { qualified } = invitedCountOf(ownerHwid);
    const owner = ensureRecord(ownerHwid);
    const milestones = Math.floor(qualified / FRIENDS_PER_REWARD);
    if (milestones > owner.rewardMilestone) {
      const newRewards = milestones - owner.rewardMilestone;
      owner.rewardMilestone = milestones;
      owner.lastRewardAt = iso();
      for (let i = 0; i < newRewards; i += 1) {
        rewards.push({ hwid: ownerHwid, ms: REFERRER_REWARD_MS, reason: 'referrer_reward' });
      }
    }
  }

  persist();
  return {
    ok: true,
    added: capped,
    playSeconds: record.playSeconds,
    requiredSeconds: QUALIFY_SECONDS,
    qualified: record.qualified,
    rewards
  };
}

/** Сводка для админки. */
function stats() {
  ensureLoaded();
  let invited = 0;
  let qualified = 0;
  for (const record of Object.values(store.hwids)) {
    if (!record.invitedBy) continue;
    invited += 1;
    if (record.qualified) qualified += 1;
  }
  let rewards = 0;
  for (const record of Object.values(store.hwids)) rewards += record.rewardMilestone || 0;
  return {
    devices: Object.keys(store.hwids).length,
    invited,
    qualified,
    pending: invited - qualified,
    rewardBlocks: rewards,
    vipHoursGranted: Math.round((qualified * (FRIEND_BONUS_MS / 3600000)) + (rewards * (REFERRER_REWARD_MS / 3600000)))
  };
}

/** Список приглашений для админки (без полных HWID — только первые 8 знаков). */
function listReferrals(limit = 200) {
  ensureLoaded();
  const rows = [];
  for (const record of Object.values(store.hwids)) {
    if (!record.invitedBy) continue;
    const owner = store.hwids[record.invitedBy];
    rows.push({
      invitee: String(record.hwid).slice(0, 8),
      inviter: String(record.invitedBy).slice(0, 8),
      inviterCode: owner ? owner.code : null,
      playSeconds: record.playSeconds,
      qualified: record.qualified === true,
      invitedAt: record.invitedAt,
      qualifiedAt: record.qualifiedAt
    });
  }
  rows.sort((a, b) => String(b.invitedAt).localeCompare(String(a.invitedAt)));
  return rows.slice(0, Math.max(0, Math.min(1000, Number(limit) || 200)));
}

/** Только для тестов: сброс из файла. */
function _reload() {
  loaded = false;
  store = emptyStore();
}

module.exports = {
  CODE_PREFIX,
  CODE_REGEX,
  QUALIFY_SECONDS,
  FRIEND_BONUS_MS,
  REFERRER_REWARD_MS,
  FRIENDS_PER_REWARD,
  MAX_PLAUSIBLE_SECONDS,
  REFERRALS_FILE,
  generateCode,
  normalizeCode,
  isValidCode,
  ensureCode,
  getStatus,
  applyCode,
  addPlayTime,
  stats,
  listReferrals,
  _reload
};
