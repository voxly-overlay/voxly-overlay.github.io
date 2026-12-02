'use strict';

// ============================================================================
// Быстрый переход «Go» (0.8.5): ссылка roblox:// и валидация placeId/jobId.
// UMD: в Electron-рендере это window.VoxlyJoin, в тестах — module.exports.
// ============================================================================

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VoxlyJoin = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_PLACE_ID = '920587237'; // Adopt Me!
  // placeId — только цифры; jobId — UUID 8-4-4-4-12 из hex.
  const PLACE_ID_RE = /^\d{1,20}$/;
  const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Официальные плейсы вселенной Adopt Me! (universeId 383310974).
  // 0.9.13: телепорт внутри игры меняет placeId — без белого списка «Go» и
  // оверлей не работают в Trading Hub.
  const ADOPT_ME_PLACES = [
    { placeId: '920587237', label: 'Adopt Me!', kind: 'main' },
    { placeId: '101395111990323', label: 'Trading Hub v2', kind: 'trading' },
    { placeId: '132388544979740', label: 'Trading Hub', kind: 'trading' }
  ];
  const ADOPT_ME_PLACE_IDS = ADOPT_ME_PLACES.map(function (entry) { return entry.placeId; });

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function isValidPlaceId(value) {
    return typeof value === 'string' && PLACE_ID_RE.test(value);
  }

  // Строго по белому списку: сторонний плейс не должен попасть в ссылку.
  function isAdoptMePlaceId(value) {
    return typeof value === 'string' && ADOPT_ME_PLACE_IDS.indexOf(value) !== -1;
  }

  function adoptMePlaceLabel(value) {
    const id = clean(value);
    for (let i = 0; i < ADOPT_ME_PLACES.length; i += 1) {
      if (ADOPT_ME_PLACES[i].placeId === id) return ADOPT_ME_PLACES[i].label;
    }
    return null;
  }

  // Белый список + дефолт: неизвестный плейс схлопывается на основной Adopt Me!.
  function normalizeAdoptMePlaceId(value, defaultValue) {
    const raw = clean(value);
    if (isAdoptMePlaceId(raw)) return raw;
    const fallback = clean(defaultValue == null ? '' : defaultValue);
    if (isAdoptMePlaceId(fallback)) return fallback;
    return DEFAULT_PLACE_ID;
  }

  function isValidJobId(value) {
    return typeof value === 'string' && JOB_ID_RE.test(value);
  }

  function normalizePlaceId(value, defaultValue) {
    const raw = clean(value);
    if (isValidPlaceId(raw)) return raw;
    const fallback = clean(defaultValue || DEFAULT_PLACE_ID);
    return isValidPlaceId(fallback) ? fallback : DEFAULT_PLACE_ID;
  }

  function normalizeJobId(value) {
    const raw = clean(value);
    return isValidJobId(raw) ? raw : '';
  }

  function buildJoinUrl(placeId, jobId) {
    const job = normalizeJobId(jobId);
    if (!job) return null;
    const place = normalizeAdoptMePlaceId(placeId);
    return 'roblox://placeId=' + encodeURIComponent(place) + '&gameInstanceId=' + encodeURIComponent(job);
  }

  // Кнопку «Go» рисуем только VIP и только для чужого сообщения с валидным jobId.
  function canRenderGo(options) {
    const opts = options || {};
    const job = normalizeJobId(opts.jobId);
    if (!job) return false;
    if (opts.isVip !== true) return false;
    if (opts.isOwn === true) return false;
    return true;
  }

  return {
    DEFAULT_PLACE_ID: DEFAULT_PLACE_ID,
    ADOPT_ME_PLACES: ADOPT_ME_PLACES,
    ADOPT_ME_PLACE_IDS: ADOPT_ME_PLACE_IDS,
    PLACE_ID_RE: PLACE_ID_RE,
    JOB_ID_RE: JOB_ID_RE,
    isValidPlaceId: isValidPlaceId,
    isAdoptMePlaceId: isAdoptMePlaceId,
    adoptMePlaceLabel: adoptMePlaceLabel,
    normalizeAdoptMePlaceId: normalizeAdoptMePlaceId,
    isValidJobId: isValidJobId,
    normalizePlaceId: normalizePlaceId,
    normalizeJobId: normalizeJobId,
    buildJoinUrl: buildJoinUrl,
    canRenderGo: canRenderGo
  };
}));
