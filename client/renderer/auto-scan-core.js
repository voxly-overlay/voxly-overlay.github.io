'use strict';

// ============================================================================
// 0.9.20 — Авто-сканер 2.0: чистый (без DOM/Electron) движок фонового цикла.
//
// Модуль отвечает за три вещи, которые можно проверить юнит-тестами:
//   1. лёгкий перцептивный хэш кадра (dHash 9×8 + средняя яркость), чтобы
//      понять «кадр изменился» без тяжёлого matchFingerprint по 18 слотам;
//   2. решение «когда запускать полный скан» (debounce после изменения кадра,
//      принудительный перескан, отсутствие ложных срабатываний на закрытом окне);
//   3. обработку результата скана: нормализация (open true/false, скроллбар,
//      точность слотов, prepend-порядок WFL) — всё, что рисует оверлей.
//
// Браузерная сборка: window.VoxlyAutoScanCore. Node/тесты: module.exports.
// ============================================================================

(function (root) {
  // Квадратная сетка 16×16 по средней яркости блока — совместима с обоими
  // видами хэша (dHash по строке и блочная сетка). Размер намеренно мал:
  // 256 сравнений на кадр, ноль аллокаций, ноль тяжёлых пиксельных проходов.
  const CELLS = 16;

  // Порог «кадр изменился»: доля ячеек, у которых средняя яркость сдвинулась
  // больше чем на DELTA_LEVEL. Ниже 2% — это шум сжатия/анимации курсора,
  // выше 10% — уже реальное действие игрока (скролл, добавление пета).
  const CHANGE_RATIO = 0.06;
  const DELTA_LEVEL = 6;

  const DEFAULTS = {
    pollMs: 450,
    debounceMs: 180,
    minConfidence: 0.7,
    maxSlots: 18
  };

  // -------------------------------------------------------------------------
  // Хэш кадра
  // -------------------------------------------------------------------------

  // Сегменты 16×16: для каждой ячейки — сумма яркости и число пикселей.
  // Выборка идёт с шагом = размер ячейки (не пиксель в пиксель), поэтому
  // даже 640×480 кадр даёт ≈4096 чтений, а не 900k.
  function gridHash(bitmap) {
    if (!bitmap || !bitmap.data || !bitmap.width || !bitmap.height) return null;
    const { data, width, height } = bitmap;
    const cells = new Array(CELLS * CELLS).fill(0);
    const counts = new Array(CELLS * CELLS).fill(0);
    const stepX = Math.max(1, Math.floor(width / CELLS));
    const stepY = Math.max(1, Math.floor(height / CELLS));

    for (let gy = 0; gy < CELLS; gy += 1) {
      for (let gx = 0; gx < CELLS; gx += 1) {
        const cell = gy * CELLS + gx;
        const x0 = gx * stepX;
        const y0 = gy * stepY;
        let sum = 0;
        let n = 0;
        for (let y = y0; y < y0 + stepY && y < height; y += 2) {
          const row = y * width;
          for (let x = x0; x < x0 + stepX && x < width; x += 2) {
            const p = (row + x) * 3;
            // Яркость по BT.601 без плавающей точки: (299R + 587G + 114B) / 1000.
            sum += (299 * data[p] + 587 * data[p + 1] + 114 * data[p + 2]);
            n += 1;
          }
        }
        cells[cell] = n ? Math.round(sum / n / 1000) : 0;
        counts[cell] = n;
      }
    }

    // dHash по строкам: каждая ячейка сравнивается с соседом справа.
    const dhash = new Array(CELLS * (CELLS - 1));
    let idx = 0;
    for (let gy = 0; gy < CELLS; gy += 1) {
      for (let gx = 0; gx < CELLS - 1; gx += 1) {
        dhash[idx] = cells[gy * CELLS + gx] > cells[gy * CELLS + gx + 1] ? 1 : 0;
        idx += 1;
      }
    }

    let total = 0;
    for (let i = 0; i < cells.length; i += 1) total += cells[i];

    return {
      cells,
      dhash,
      brightness: Math.round(total / cells.length),
      width,
      height
    };
  }

  // Доля ячеек, изменившихся сильнее DELTA_LEVEL. null → 1 (нет данных =
  // считаем, что изменилось, чтобы не пропустить первый кадр).
  function changeRatio(prev, next) {
    if (!prev || !next || !prev.cells || !next.cells) return 1;
    if (prev.width !== next.width || prev.height !== next.height) return 1;
    let changed = 0;
    const total = Math.min(prev.cells.length, next.cells.length);
    for (let i = 0; i < total; i += 1) {
      if (Math.abs(prev.cells[i] - next.cells[i]) > DELTA_LEVEL) changed += 1;
    }
    return total ? changed / total : 1;
  }

  function frameChanged(prev, next, ratio) {
    const threshold = typeof ratio === 'number' ? ratio : CHANGE_RATIO;
    return changeRatio(prev, next) >= threshold;
  }

  // Расстояние Хэмминга по dHash — для тестов и диагностики «насколько сильно
  // изменился кадр». 0 = идентичные, > 20% бит = другое содержимое.
  function hamming(prev, next) {
    if (!prev || !next || !prev.dhash || !next.dhash) return null;
    const len = Math.min(prev.dhash.length, next.dhash.length);
    let diff = 0;
    for (let i = 0; i < len; i += 1) if (prev.dhash[i] !== next.dhash[i]) diff += 1;
    return diff;
  }

  // -------------------------------------------------------------------------
  // Планировщик: когда запускать полный скан
  // -------------------------------------------------------------------------

  function createScheduler(options) {
    const cfg = Object.assign({}, DEFAULTS, options || {});
    let lastHash = null;
    let lastCaptureAt = 0;
    let pending = null;
    let lastScanAt = 0;
    let lastScanHashKey = '';

    // Решение по текущему кадру (без таймеров — снаружи только чистая логика,
    // так тесты не зависят от setTimeout).
    //   allowAuto=false → принудительный ручной скан (F8/кнопка): полный проход
    //   по текущему кадру, debounce не нужен;
    //   allowAuto=true  → скан только если кадр реально изменился.
    function decide(now, hash, allowAuto) {
      if (!hash) {
        return { capture: false, scan: false, changed: false, reason: 'NO_FRAME' };
      }
      if (allowAuto === false) {
        lastHash = hash;
        lastScanAt = now;
        lastScanHashKey = hashKey(hash);
        return { capture: true, scan: true, changed: true, reason: 'MANUAL' };
      }
      const changed = lastHash ? frameChanged(lastHash, hash) : true;
      if (!lastHash) {
        // Первый кадр после старта/активации: запоминаем, но не сканируем —
        // иначе цикл «просыпается» на каждом переключении вкладки.
        lastHash = hash;
        return { capture: true, scan: false, changed: false, reason: 'PRIMED' };
      }
      if (!changed) return { capture: true, scan: false, changed: false, reason: 'UNCHANGED' };

      lastHash = hash;
      const key = hashKey(hash);
      if (key !== lastScanHashKey && now - lastScanAt >= cfg.debounceMs) {
        lastScanAt = now;
        lastScanHashKey = key;
        return { capture: true, scan: true, changed: true, reason: 'CHANGED' };
      }
      if (pending === null) pending = now + cfg.debounceMs;
      return { capture: true, scan: false, changed: true, reason: 'DEBOUNCE' };
    }

    // Таймер debounce держим здесь, чтобы вызывающему коду не дублировать
    // setInterval: планировщик сам решает «уже пора» по now.
    function shouldScanPending(now) {
      if (pending === null) return false;
      if (now < pending) return false;
      pending = null;
      lastScanAt = now;
      return true;
    }

    function hashKey(hash) {
      if (!hash || !hash.cells) return '';
      // Компактный ключ: 16×16 средних яркостей, по 1 байту.
      return hash.cells.map((v) => (v % 256).toString(16).padStart(2, '0')).join('');
    }

    return {
      config: cfg,
      decide,
      shouldScanPending,
      markScanned: (now, hash) => {
        lastScanAt = now;
        if (hash && hash.cells) lastScanHashKey = hashKey(hash);
      },
      reset: () => {
        lastHash = null;
        pending = null;
        lastScanAt = 0;
        lastScanHashKey = '';
      },
      lastCapture: () => lastCaptureAt,
      lastHash: () => lastHash,
      isPending: () => pending !== null
    };
  }

  // -------------------------------------------------------------------------
  // Условия работы фонового цикла
  // -------------------------------------------------------------------------

  // Авто-мониторинг работает только на этой вкладке, у VIP-пользователя,
  // с включённым тумблером и живым окном Roblox. Все гейты — в одном месте,
  // чтобы UI и цикл принимали одинаковое решение.
  function shouldPoll(ctx) {
    const c = ctx || {};
    if (c.tab !== 'wfl') return { ok: false, reason: 'TAB_INACTIVE' };
    if (c.vip !== true) return { ok: false, reason: 'NO_VIP' };
    if (c.autoOn !== true) return { ok: false, reason: 'AUTO_OFF' };
    if (c.scanning === true) return { ok: false, reason: 'BUSY' };
    if (c.roblox !== true) return { ok: false, reason: 'NO_ROBLOX' };
    return { ok: true, reason: 'OK' };
  }

  // -------------------------------------------------------------------------
  // Обработка результата скана
  // -------------------------------------------------------------------------

  // Нормализуем ответ main.js/scan:trade в форму, удобную оверлею.
  //  - open:false на обычной игре → NOT_IN_TRADE (тихое ожидание, без ошибок);
  //  - open:false при PANEL_NOT_GRAY → чёрная тема не выбрана (реальная
  //    подсказка игроку, цвет панели не тот);
  //  - scrollLeft/scrollRight: скроллбар на стороне (>9 предметов) — первые
  //    9 слотов учтены, остальные за кадром сетки 3×3;
  //  - accuracy: средняя confidence по распознанным слотам, 0..100;
  //  - lowSlots: слоты с confidence ниже minConfidence для жёлтой подсветки.
  function normalizeScanResult(result, options) {
    const cfg = Object.assign({}, DEFAULTS, options || {});
    if (!result || result.ok !== true) {
      return {
        ok: false,
        open: false,
        state: 'error',
        reason: (result && (result.reason || result.code)) || 'SCAN_FAILED',
        offer: [],
        want: [],
        accuracy: null,
        lowSlots: [],
        scroll: { left: false, right: false },
        unmatched: 0,
        emptySlots: 0,
        signature: ''
      };
    }

    const offer = Array.isArray(result.offer) ? result.offer : [];
    const want = Array.isArray(result.want) ? result.want : [];

    if (result.open !== true) {
      const reason = result.reason || 'NOT_IN_TRADE';
      let state = 'idle';
      if (reason === 'PANEL_NOT_GRAY') state = 'wrong-theme';
      else if (reason === 'NO_ROBLOX' || reason === 'NO_SCREEN_SOURCE') state = 'no-roblox';
      return {
        ok: true,
        open: false,
        state,
        reason,
        offer: [],
        want: [],
        accuracy: null,
        lowSlots: [],
        scroll: { left: false, right: false },
        unmatched: 0,
        emptySlots: 0,
        signature: ''
      };
    }

    const slots = offer.concat(want);
    const confidences = slots
      .map((item) => (typeof item.confidence === 'number' ? item.confidence : null))
      .filter((v) => v !== null && Number.isFinite(v));
    const accuracy = confidences.length
      ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 100)
      : null;
    const lowSlots = offer
      .map((item, i) => ({ item, i, side: 'offer' }))
      .concat(want.map((item, i) => ({ item, i, side: 'want' })))
      .filter(({ item }) => typeof item.confidence === 'number' && item.confidence < cfg.minConfidence)
      .map(({ item, i, side }) => ({
        side,
        index: i,
        name: item.name,
        confidence: item.confidence,
        slot: item.slot || null
      }));

    const scrollLeft = Boolean(result.scroll && (result.scroll.left || result.scroll.offer));
    const scrollRight = Boolean(result.scroll && (result.scroll.right || result.scroll.want));
    // Совместимость: main.js 0.9.20 возвращает scroll.{left,right}.
    const left = Boolean(result.scrollLeft || scrollLeft);
    const right = Boolean(result.scrollRight || scrollRight);

    const signature = JSON.stringify({
      offer: offer.map(sigOf),
      want: want.map(sigOf)
    });

    return {
      ok: true,
      open: true,
      state: 'trade',
      reason: 'OK',
      offer,
      want,
      accuracy,
      lowSlots,
      scroll: { left, right },
      unmatched: Number(result.unmatched) || 0,
      emptySlots: Number(result.emptySlots) || 0,
      signature
    };
  }

  function sigOf(item) {
    if (!item) return null;
    return [item.itemId || item.name, item.variant || '', item.potion || '', item.slot ? `${item.slot.row}:${item.slot.col}` : ''].join('|');
  }

  // Порядок вставки в WFL: сканер отдаёт слоты слева-направо, сверху-вниз, а
  // WFL добавляет новые элементы в конец. Поэтому без sortBySlot колонки
  // «Ты отдаёшь / Ты получаешь» перемешивались бы по строкам.
  function sortBySlot(items) {
    return (Array.isArray(items) ? items.slice() : []).sort((a, b) => {
      const sa = a && a.slot ? a.slot : { row: 0, col: 0 };
      const sb = b && b.slot ? b.slot : { row: 0, col: 0 };
      if (sa.row !== sb.row) return sa.row - sb.row;
      return sa.col - sb.col;
    });
  }

  // Лимит WFL-кадра: 18 слотов на сторону, скроллбар сообщает, что реально
  // их больше — оверлей оставляет первые maxSlots и показывает плашку.
  function capSide(items, maxSlots) {
    const max = typeof maxSlots === 'number' && maxSlots > 0 ? maxSlots : DEFAULTS.maxSlots;
    const list = Array.isArray(items) ? items : [];
    return {
      items: list.slice(0, max),
      overflow: Math.max(0, list.length - max),
      total: list.length
    };
  }

  // -------------------------------------------------------------------------
  // Авто-очистка калькулятора после закрытия трейда (0.9.22)
  // -------------------------------------------------------------------------
  //
  // Проблема 0.9.21: после закрытия окна трейда распознанные предметы остаются
  // в оверлее и путают следующую сделку. Но резкий сброс по одному кадру тоже
  // вреден: окно мигает на экран подтверждения (Confirm) и во время анимаций.
  //
  // Решение: отдельный чистый автомат (без DOM и таймеров). Он получает время
  // и состояние трейда, а решение «сбросить» возвращает флагом confirmed.
  //   - переход open:true → закрыто (open:false / waiting / closed) запускает
  //     окно подтверждения: 1.5 с ИЛИ 3 подряд пустых проверки;
  //   - любой open:true отменяет окно (Confirm/анимация вернули трейд);
  //   - сработает только если слоты заполнил авто-сканер (scanFilled=true) —
  //     ручную сборку игрока закрытие окна в игре не трогает.
  const CLEAR_CONFIRM = {
    confirmMs: 1500,
    confirmEmptyChecks: 3
  };

  const CLOSED_STATES = { closed: true, waiting: true, idle: true };

  function createAutoClear(options) {
    const cfg = Object.assign({}, CLEAR_CONFIRM, options || {});
    let pending = null; // { since, emptyChecks }
    let clears = 0;
    let lastState = '';

    function reset() {
      pending = null;
      lastState = '';
    }

    // observation: { open: boolean, state?: string } — результат нормализации
    // скана или состояние цикла ('open' | 'closed' | 'waiting' | 'idle').
    function observe(now, observation) {
      const o = observation || {};
      const t = typeof now === 'number' ? now : 0;
      const open = o.open === true;
      const rawState = String(o.state || (open ? 'open' : 'closed'));
      const state = open ? 'open' : rawState;
      const was = lastState;
      lastState = state;

      if (open) {
        const wasPending = pending !== null;
        pending = null;
        return { open: true, wasOpen: was === 'open', cancelled: wasPending, confirmed: false, state };
      }

      if (!CLOSED_STATES[state]) {
        // Ошибка скана/нет данных — это не «тред закрыт», окно не запускаем.
        return { open: false, wasOpen: was === 'open', cancelled: false, confirmed: false, state };
      }

      if (was !== 'open' && pending === null) {
        // Мы вошли в закрытое состояние не из трейда — держать нечего.
        return { open: false, wasOpen: false, cancelled: false, confirmed: false, state };
      }

      if (pending === null) pending = { since: t, emptyChecks: 0 };
      pending.emptyChecks += 1;
      const byTime = t - pending.since >= cfg.confirmMs;
      const byChecks = pending.emptyChecks >= cfg.confirmEmptyChecks;
      if (!byTime && !byChecks) {
        return { open: false, wasOpen: was === 'open', cancelled: false, confirmed: false, state };
      }
      pending = null;
      clears += 1;
      return { open: false, wasOpen: true, cancelled: false, confirmed: true, state };
    }

    return {
      config: cfg,
      observe,
      reset,
      isPending: () => pending !== null,
      pendingSince: () => (pending ? pending.since : null),
      emptyChecks: () => (pending ? pending.emptyChecks : 0),
      clears: () => clears
    };
  }

  const api = {
    CELLS,
    CHANGE_RATIO,
    DELTA_LEVEL,
    DEFAULTS,
    CLEAR_CONFIRM,
    gridHash,
    changeRatio,
    frameChanged,
    hamming,
    createScheduler,
    createAutoClear,
    shouldPoll,
    normalizeScanResult,
    sortBySlot,
    capSide
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.VoxlyAutoScanCore = api;
})(typeof window !== 'undefined' ? window : null);
