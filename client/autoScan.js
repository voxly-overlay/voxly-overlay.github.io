'use strict';

// ============================================================================
// 0.9.20 — Авто-сканер 2.0: фоновый монитор в главном процессе.
//
// Идея: раз в ~450 мс снять центральный регион окна Roblox (сжатая миниатюра),
// посчитать блочный хэш (auto-scan-core) и запускать ТЯЖЁЛОЕ распознавание
// слотов только когда кадр реально изменился. В покое (обычная игра, окно
// Roblox не активно, трейд закрыт) CPU почти не тратится: 256 сравнений на
// кадр вместо 18 матчей по 1024-битным отпечаткам.
//
// Модуль не знает про IPC/окна: внешний код даёт capture() и onResult(),
// поэтому логика проверяется юнит-тестами с фейковым захватом.
// ============================================================================

const core = require('./renderer/auto-scan-core');

const DEFAULTS = {
  // 0.9.27: 450/180 -> 200/70 мс. Снимок-миниатюра и 8x8-хэш ячейки дешёвые,
  // а тяжёлый матчинг теперь кэшируется по слотам, поэтому отклик сканера
  // упал до ~0.3 с без роста CPU в покое.
  pollMs: 200,
  debounceMs: 70,
  // Длительность жизни снимка миниатюры: чтобы не декодировать PNG в покое,
  // хэш считается из тех же пикселей, что отдаёт trunc-миниатюра.
  thumbWidth: 160,
  thumbHeight: 96,
  // Окно держит статус «вне трейда» после закрытия, чтобы UI успел моргнуть.
  idleAfterCloseMs: 1200
};

// «Лёгкий» захват: миниатюра центрального региона, а не полный кадр.
// Возвращает { ok, bitmap } или { ok:false, code, reason }.
async function captureThumb(captureFn, width, height) {
  try {
    const res = await captureFn({ maxWidth: width, maxHeight: height, thumb: true });
    if (!res || res.ok !== true || !res.bitmap) {
      return { ok: false, code: (res && res.code) || 'CAPTURE_FAILED', reason: (res && res.reason) || 'Нет захвата' };
    }
    return { ok: true, bitmap: res.bitmap };
  } catch (err) {
    return { ok: false, code: 'CAPTURE_FAILED', reason: err && err.message ? err.message : String(err) };
  }
}

function createMonitor(options) {
  const opts = options || {};
  if (typeof opts.captureThumb !== 'function') throw new Error('captureThumb() is required');
  if (typeof opts.scanFull !== 'function') throw new Error('scanFull() is required');
  const cfg = Object.assign({}, DEFAULTS, opts.config || {});

  const scheduler = core.createScheduler({ pollMs: cfg.pollMs, debounceMs: cfg.debounceMs });
  let timer = null;
  let active = false;
  let busy = false;
  let lastPreferred = null;
  let lastState = 'off';
  let closedAt = 0;

  function setTimerOff() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  // Ключ последнего успешно обработанного кадра: пока кадр не менялся после
  // сработавшего debounce — второй полный скан не нужен.
  let lastScannedHashKey = '';

  function hashKeyOf(hash) {
    if (!hash || !hash.cells) return '';
    return hash.cells.map((v) => (v % 256).toString(16).padStart(2, '0')).join('');
  }

  function pendingDue() {
    if (!scheduler.isPending()) return false;
    const hash = scheduler.lastHash();
    if (!hash) return false;
    if (hashKeyOf(hash) === lastScannedHashKey) {
      // Кадр уже обработан — снимаем «висящий» debounce, чтобы не сканировать
      // повторно при возврате к ранее увиденному кадру.
      scheduler.shouldScanPending(Number.MAX_SAFE_INTEGER);
      return false;
    }
    return true;
  }

  function notify(state, payload) {
    if (state === lastState && state !== 'scan') return;
    lastState = state;
    if (typeof opts.onState === 'function') {
      try {
        opts.onState(state, payload || {});
      } catch (err) {
        console.error('[auto-scan:onState]', err && err.message ? err.message : err);
      }
    }
  }

  // Один тик: лёгкий снимок → хэш → решение → (по необходимости) полный скан.
  async function tick(force) {
    if (!active || busy) return { skipped: true };
    busy = true;
    try {
      const thumb = await captureThumb(opts.captureThumb, cfg.thumbWidth, cfg.thumbHeight);
      if (!thumb.ok) {
        // Окно Roblox закрыто/свёрнуто — цикл просто ждёт следующего тика.
        lastPreferred = null;
        scheduler.reset();
        notify('waiting', { reason: thumb.code });
        return { ok: false, code: thumb.code };
      }
      const hash = core.gridHash(thumb.bitmap);
      const now = Date.now();
      const manual = force === true;
      // Первый кадр после старта только запоминается: иначе цикл сканировал бы
      // на каждом включении, даже когда трейда нет.
      if (!manual && scheduler.lastHash() && pendingDue()) {
        // Debounce истёк, кадр стабилен — можно распознавать.
        lastScannedHashKey = hashKeyOf(scheduler.lastHash());
        scheduler.markScanned(now, scheduler.lastHash());
        const full = await runFull();
        return { ok: true, scanned: full };
      }
      const decision = scheduler.decide(now, hash, !manual);
      if (decision.scan) lastScannedHashKey = hashKeyOf(hash);
      if (!decision.scan) {
        if (lastState !== 'open') notify('idle', { reason: decision.reason });
        // Обычная игра/закрытый трейд: спокойное ожидание, без ошибок.
        if (lastState === 'open' && Date.now() - closedAt > cfg.idleAfterCloseMs) {
          notify('closed', { open: false, reason: 'TRADE_CLOSED' });
        }
        return { ok: true, scanned: false, reason: decision.reason };
      }
      const full = await runFull();
      return { ok: true, scanned: full };
    } catch (err) {
      console.error('[auto-scan:tick]', err && err.message ? err.message : err);
      return { ok: false, code: 'TICK_FAILED' };
    } finally {
      busy = false;
      if (typeof opts.onTick === 'function') {
        try {
          opts.onTick();
        } catch (e) {
          /* подписчик не должен ломать цикл */
        }
      }
    }
  }

  async function runFull() {
    notify('scan', { reason: 'CHANGED' });
    let result = null;
    try {
      result = await opts.scanFull();
    } catch (err) {
      result = { ok: false, code: 'SCAN_FAILED', reason: err && err.message ? err.message : String(err) };
    }
    const normalized = core.normalizeScanResult(result, { maxSlots: opts.maxSlots });
    if (normalized.open) {
      lastPreferred = normalized.signature;
      closedAt = 0;
      notify('open', normalized);
      if (typeof opts.onResult === 'function') opts.onResult(normalized);
      return normalized;
    }
    // Тред закрыт. Не спамим ошибками: только смена состояния.
    const wasOpen = lastPreferred !== null;
    lastPreferred = null;
    if (wasOpen) closedAt = Date.now();
    notify('closed', { open: false, reason: normalized.reason, state: normalized.state });
    if (typeof opts.onResult === 'function') opts.onResult(normalized);
    return normalized;
  }

  function start() {
    if (active) return;
    active = true;
    scheduler.reset();
    setTimerOff();
    timer = setInterval(() => {
      tick(false).catch((err) => console.error('[auto-scan:interval]', err && err.message ? err.message : err));
    }, cfg.pollMs);
    if (typeof timer.unref === 'function') timer.unref();
    notify('idle', { reason: 'STARTED' });
  }

  function stop() {
    active = false;
    setTimerOff();
    scheduler.reset();
    lastScannedHashKey = '';
    notify('off', {});
  }

  return {
    start,
    stop,
    tick: () => tick(false),
    scanNow: () => tick(true),
    isActive: () => active,
    config: cfg,
    state: () => lastState
  };
}

module.exports = { createMonitor, captureThumb, DEFAULTS };
