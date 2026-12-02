'use strict';

// ============================================================================
// Ссылки быстрого перехода на сервер Roblox (`roblox://placeId=…&gameInstanceId=…`).
// Модуль без зависимостей: используется сервером (валидация jobId/placeId из
// клиентского payload, чтобы в трейд-чат не улетел мусор) и клиентом (тот же
// алгоритм проверки перед открытием протокола).
// ============================================================================

const DEFAULT_PLACE_ID = '920587237'; // Adopt Me!
// minecraft-подобные протоколы принимают placeId только цифрами, а jobId —
// UUID вида 8-4-4-4-12. Ничего другого в ссылку попасть не должно.
const PLACE_ID_RE = /^\d{1,20}$/;
const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 0.9.13: официальные плейсы вселенной Adopt Me! (universeId 383310974,
// проверено через develop.roblox.com/v1/universes/383310974/places).
// Телепорт внутри игры (основной остров ⇄ Trading Hub) меняет placeId, а не
// jobId-схему, поэтому белый список должен включать дочерние плейсы: иначе
// оверлей гаснет в хабе, а «Go» отвергает легитимный сервер.
const ADOPT_ME_PLACES = Object.freeze([
  { placeId: '920587237', label: 'Adopt Me!', kind: 'main' },
  { placeId: '101395111990323', label: 'Trading Hub v2', kind: 'trading' },
  { placeId: '132388544979740', label: 'Trading Hub', kind: 'trading' }
]);
const ADOPT_ME_PLACE_IDS = Object.freeze(ADOPT_ME_PLACES.map((entry) => entry.placeId));
// Повторы одного плейса в ходе сессии схлопываются, но list остаётся
// массивом — клиент и сервер должны принимать ровно этот же набор.
const ADOPT_ME_PLACE_ID_SET = new Set(ADOPT_ME_PLACE_IDS);

function isValidPlaceId(value) {
  return typeof value === 'string' && PLACE_ID_RE.test(value);
}

/** true, только если плейс — официальный плейс Adopt Me! из белого списка. */
function isAdoptMePlaceId(value) {
  return typeof value === 'string' && ADOPT_ME_PLACE_ID_SET.has(value);
}

/** Человекочитаемое имя плейса (для заголовка оверлея) или null. */
function adoptMePlaceLabel(value) {
  const id = String(value == null ? '' : value).trim();
  const entry = ADOPT_ME_PLACES.find((item) => item.placeId === id);
  return entry ? entry.label : null;
}

/**
 * 0.9.13: нормализует placeId с учётом белого списка. Всё, чего нет в
 * ADOPT_ME_PLACE_IDS, схлопывается в defaultValue (по умолчанию — основной
 * плейс), чтобы сторонний плейс не попал в roblox:// ссылку или в комнату.
 */
function normalizeAdoptMePlaceId(value, defaultValue = DEFAULT_PLACE_ID) {
  const raw = String(value == null ? '' : value).trim();
  if (isAdoptMePlaceId(raw)) return raw;
  const fallback = String(defaultValue == null ? '' : defaultValue).trim();
  if (isAdoptMePlaceId(fallback)) return fallback;
  return DEFAULT_PLACE_ID;
}

function isValidJobId(value) {
  return typeof value === 'string' && JOB_ID_RE.test(value);
}

/** Нормализует placeId: цифры, иначе defaultValue (нормализованный тоже). */
function normalizePlaceId(value, defaultValue = DEFAULT_PLACE_ID) {
  const raw = String(value == null ? '' : value).trim();
  if (isValidPlaceId(raw)) return raw;
  return isValidPlaceId(defaultValue) ? defaultValue : DEFAULT_PLACE_ID;
}

/** Нормализует jobId: валидный UUID или пустая строка. */
function normalizeJobId(value) {
  const raw = String(value == null ? '' : value).trim();
  return isValidJobId(raw) ? raw : '';
}

/**
 * Собирает официальную ссылку Roblox. Возвращает null, если jobId невалиден:
 * кнопка «Go» без сервера бессмысленна, а битая ссылка — это открытый абзац.
 * 0.9.13: placeId обязан быть из белого списка Adopt Me!, иначе — основной плейс.
 */
function buildJoinUrl(placeId, jobId) {
  const place = normalizeAdoptMePlaceId(placeId);
  const job = normalizeJobId(jobId);
  if (!job) return null;
  return `roblox://placeId=${encodeURIComponent(place)}&gameInstanceId=${encodeURIComponent(job)}`;
}

module.exports = {
  DEFAULT_PLACE_ID,
  ADOPT_ME_PLACES,
  ADOPT_ME_PLACE_IDS,
  PLACE_ID_RE,
  JOB_ID_RE,
  isValidPlaceId,
  isAdoptMePlaceId,
  adoptMePlaceLabel,
  normalizeAdoptMePlaceId,
  isValidJobId,
  normalizePlaceId,
  normalizeJobId,
  buildJoinUrl
};
