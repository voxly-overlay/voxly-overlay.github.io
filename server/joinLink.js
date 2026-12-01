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

function isValidPlaceId(value) {
  return typeof value === 'string' && PLACE_ID_RE.test(value);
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
 */
function buildJoinUrl(placeId, jobId) {
  const place = normalizePlaceId(placeId);
  const job = normalizeJobId(jobId);
  if (!job) return null;
  return `roblox://placeId=${encodeURIComponent(place)}&gameInstanceId=${encodeURIComponent(job)}`;
}

module.exports = {
  DEFAULT_PLACE_ID,
  PLACE_ID_RE,
  JOB_ID_RE,
  isValidPlaceId,
  isValidJobId,
  normalizePlaceId,
  normalizeJobId,
  buildJoinUrl
};
