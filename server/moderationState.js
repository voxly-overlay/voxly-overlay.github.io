'use strict';

// ============================================================================
// 0.9.65: персист мутов и банов.
//
// Раньше mutedHwids / mutedUsernames / bannedByHwid / bannedIps жили только
// в памяти процесса: рестарт сервера снимал любой бан и мут, а «авто-BAN» из
// жалоб вообще был 10-летним мьютом без записи в bannedByHwid.
//
// Формат файла (server/data/moderation.json, override MODERATION_FILE):
//   {
//     version: 1,
//     mutedHwids:    { "<hwid>": <until-ms | null> },  // null = навсегда
//     mutedUsernames:{ "<nick>" : <until-ms | null> },
//     bannedHwids:   { "<hwid>": ["<ip>", ...] },
//     bannedIps:     { "<ip>"  : <until-ms | null> }
//   }
// ============================================================================

const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, 'data', 'moderation.json');
const FILE = process.env.MODERATION_FILE
  ? path.resolve(process.env.MODERATION_FILE)
  : DEFAULT_FILE;

function emptyState() {
  return {
    mutedHwids: new Map(),
    mutedUsernames: new Map(),
    bannedHwids: new Map(),
    bannedIps: new Map()
  };
}

/** null в JSON = «навсегда» (Infinity). Остальное — timestamp. */
function decodeUntil(value) {
  if (value === null) return Infinity;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function encodeUntil(value) {
  return value === Infinity ? null : Number(value) || 0;
}

/**
 * Читает состояние с диска и выбрасывает протухшие временные записи.
 * Ошибка чтения не валит сервер: начинаем с пустого состояния.
 */
function load(now = Date.now()) {
  const state = emptyState();
  let raw;
  try {
    raw = fs.readFileSync(FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[moderation] чтение не удалось:', err.message);
    return state;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error('[moderation] файл повреждён, начинаем с пустого:', err.message);
    return state;
  }
  if (!parsed || typeof parsed !== 'object') return state;

  const readMap = (src, onEntry) => {
    if (!src || typeof src !== 'object') return;
    for (const [key, value] of Object.entries(src)) {
      if (!key) continue;
      onEntry(key, decodeUntil(value));
    }
  };

  readMap(parsed.mutedHwids, (hwid, until) => {
    if (until > now) state.mutedHwids.set(hwid, until);
  });
  readMap(parsed.mutedUsernames, (name, until) => {
    if (until > now) state.mutedUsernames.set(name.toLowerCase(), until);
  });
  readMap(parsed.bannedIps, (ip, until) => {
    if (until > now) state.bannedIps.set(ip, until);
  });
  if (parsed.bannedHwids && typeof parsed.bannedHwids === 'object') {
    for (const [hwid, ips] of Object.entries(parsed.bannedHwids)) {
      if (!hwid) continue;
      const set = new Set(Array.isArray(ips) ? ips.filter(Boolean) : []);
      state.bannedHwids.set(hwid, set);
    }
  }
  return state;
}

/**
 * Атомарно сохраняет состояние. Возвращает true/false, никогда не бросает:
 * сбой записи не должен ломать модерацию в памяти.
 */
function save({ mutedHwids, mutedUsernames, bannedByHwid, bannedIps } = {}) {
  const now = Date.now();
  const timed = (map) => {
    const out = {};
    if (!map) return out;
    for (const [key, until] of map) {
      if (until === Infinity) out[key] = null;
      else if (Number(until) > now) out[key] = Number(until);
    }
    return out;
  };
  const banned = {};
  if (bannedByHwid) {
    for (const [hwid, ips] of bannedByHwid) {
      banned[hwid] = ips instanceof Set ? [...ips] : (Array.isArray(ips) ? ips : []);
    }
  }
  const payload = {
    version: 1,
    mutedHwids: timed(mutedHwids),
    mutedUsernames: timed(mutedUsernames),
    bannedHwids: banned,
    bannedIps: timed(bannedIps)
  };
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return true;
  } catch (err) {
    console.error('[moderation] запись не удалась:', err.message);
    return false;
  }
}

module.exports = { load, save, FILE, DEFAULT_FILE };
