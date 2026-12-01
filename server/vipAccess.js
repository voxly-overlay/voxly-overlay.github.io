'use strict';

// ============================================================================
// VIP-права (0.8.7). Единственный источник истины — активный ключ в базе
// traderService, привязанный к HWID. Клиентский флаг `isVip` не принимается
// ни в одном месте: сервер сам спрашивает базу по HWID сокета.
//
//   isVip    — TRAADER-статус активен (для рамок, бейджа TRADER, пузыря);
//   canGo    — плюс прямая ссылка roblox:// на чужой сервер (кнопка «Go»).
//
// Модуль без зависимостей от Express: тестируется на чистом Node.
// ============================================================================

const VIP_REQUIRED = Object.freeze({
  ok: false,
  code: 'VIP_REQUIRED',
  reason: 'Функция доступна только со статусом TRADER (VIP).'
});

const NO_HWID = Object.freeze({
  ok: false,
  code: 'NO_HWID',
  reason: 'HWID не передан — VIP-проверка невозможна.'
});

function normalizeHwid(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Резолвит VIP-статус по HWID.
 * `isTrader` можно передать заранее (уже проверенный по ключу) — иначе
 * статус запрашивается у базы. Возвращает `{ ok, isVip, hwid, source }`
 * и НИКОГДА не доверяет переданному клиентом флагу (поле игнорируется).
 */
function resolveVip({ hwid, isTrader, traderService } = {}) {
  const cleanHwid = normalizeHwid(hwid);
  if (!cleanHwid) return { ok: false, code: 'NO_HWID', isVip: false, hwid: '' };

  let active = isTrader === true;
  if (!active && traderService && typeof traderService.isTraderHwid === 'function') {
    try {
      active = traderService.isTraderHwid(cleanHwid) === true;
    } catch (_) {
      active = false;
    }
  }
  return { ok: true, isVip: active, hwid: cleanHwid, source: 'hwid' };
}

/** Проверка доступа к кнопке «Go»: Free → VIP_REQUIRED. */
function checkJoinAccess({ hwid, isTrader, traderService } = {}) {
  const verdict = resolveVip({ hwid, isTrader, traderService });
  if (!verdict.ok) return { ...NO_HWID };
  if (!verdict.isVip) return { ...VIP_REQUIRED };
  return { ok: true, isVip: true, hwid: verdict.hwid };
}

/**
 * Серверная санитайзация VIP-полей входящего payload: клиент может прислать
 * `isVip: true`, но сервер всегда возвращает значения, вычисленные по HWID.
 */
function sanitizeVipFlags(payload, { isVip } = {}) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return {
    // Флаги из payload выбрасываются: остаются только проверенные значения.
    isVip: isVip === true,
    clientClaimedVip: source.isVip === true || source.vip === true || source.frameVip === true
  };
}

module.exports = {
  VIP_REQUIRED,
  NO_HWID,
  resolveVip,
  checkJoinAccess,
  sanitizeVipFlags
};
