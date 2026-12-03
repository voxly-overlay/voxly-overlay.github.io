'use strict';

// ============================================================================
// 0.9.20 — Тесты Авто-сканера 2.0 (client/auto-scan-core.js, client/autoScan.js).
// Только чистая логика: хэш кадра, планировщик, гейты, нормализация результата.
// Electron не нужен: автоScan.createMonitor проверяется на фейковых capture/scan.
// ============================================================================

const assert = require('assert');
const core = require('./renderer/auto-scan-core');
const { createMonitor } = require('./autoScan');

// --- helpers ---------------------------------------------------------------

// Битмап RGB: равномерно серый фон + опциональные цветные блоки.
function makeBitmap(width, height, fill, blocks) {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
  }
  for (const b of blocks || []) {
    for (let y = b.y; y < b.y + b.h; y += 1) {
      for (let x = b.x; x < b.x + b.w; x += 1) {
        const p = (y * width + x) * 3;
        data[p] = b.color[0];
        data[p + 1] = b.color[1];
        data[p + 2] = b.color[2];
      }
    }
  }
  return { width, height, data };
}

// --- 1. gridHash / changeRatio / frameChanged -------------------------------

function testGridHash() {
  const flat = core.gridHash(makeBitmap(160, 96, [128, 128, 128]));
  assert.ok(flat, 'hash built');
  assert.strictEqual(flat.cells.length, 256, '16x16 grid');
  assert.ok(flat.dhash.length === 16 * 15, 'dHash 9x8-like row comparisons');
  assert.strictEqual(flat.brightness, 128, 'brightness of a flat frame');

  // Идентичный кадр -> изменений нет.
  const same = core.gridHash(makeBitmap(160, 96, [128, 128, 128]));
  assert.strictEqual(core.frameChanged(flat, same), false, 'identical frame is unchanged');
  assert.strictEqual(core.changeRatio(flat, same), 0, 'change ratio 0');

  // Малый шум (несколько пикселей) -> всё ещё не считаем изменением.
  const noisy = core.gridHash(makeBitmap(160, 96, [128, 128, 128], [
    { x: 0, y: 0, w: 2, h: 2, color: [255, 255, 255] }
  ]));
  assert.strictEqual(core.frameChanged(flat, noisy), false, 'pixel noise is not a change');

  // Треть экрана перекрашена -> изменение.
  const big = core.gridHash(makeBitmap(160, 96, [128, 128, 128], [
    { x: 0, y: 0, w: 160, h: 32, color: [10, 10, 10] }
  ]));
  assert.strictEqual(core.frameChanged(flat, big), true, 'large repaint is a change');
  const ratio = core.changeRatio(flat, big);
  assert.ok(ratio > 0.06 && ratio < 1, `sane change ratio (${ratio.toFixed(2)})`);

  // Нет предыдущего кадра -> «изменилось» (первый кадр обязан пройти), но
  // планировщик всё равно не сканирует, а только запоминает кадр.
  assert.strictEqual(core.frameChanged(null, flat), true, 'no prev -> treated as changed');
  assert.strictEqual(core.changeRatio(null, null), 1, 'no data -> changed');

  console.log('[test-auto-scan] gridHash/dHash/changeRatio OK');
}

// --- 2. createScheduler ------------------------------------------------------

function testScheduler() {
  // Первый кадр: primed, без скана.
  const sch = core.createScheduler({ pollMs: 450, debounceMs: 180 });
  const f1 = core.gridHash(makeBitmap(160, 96, [100, 100, 100]));
  let d = sch.decide(1000, f1, true);
  assert.strictEqual(d.scan, false, 'first frame only primes');
  assert.strictEqual(d.reason, 'PRIMED');

  // Тот же кадр: UNCHANGED.
  d = sch.decide(1400, f1, true);
  assert.strictEqual(d.scan, false, 'unchanged frame does not scan');
  assert.strictEqual(d.reason, 'UNCHANGED');

  // Изменился -> скан запускается сразу (debounce только склеивает
  // быстрые промежуточные кадры анимации).
  const f2 = core.gridHash(makeBitmap(160, 96, [100, 100, 100], [
    { x: 0, y: 0, w: 160, h: 48, color: [20, 20, 20] }
  ]));
  d = sch.decide(1450, f2, true);
  assert.strictEqual(d.scan, true, 'frame change triggers a scan');
  assert.strictEqual(d.reason, 'CHANGED');

  // Второе изменение в пределах debounce — склейка, без нового скана.
  const f3 = core.gridHash(makeBitmap(160, 96, [100, 100, 100], [
    { x: 0, y: 0, w: 160, h: 60, color: [20, 20, 20] }
  ]));
  d = sch.decide(1500, f3, true);
  assert.strictEqual(d.scan, false, 'debounce holds the follow-up scan');
  assert.strictEqual(d.reason, 'DEBOUNCE');
  assert.strictEqual(sch.isPending(), true, 'scan is pending');

  // Позже debounce истёк, кадр стабилен: shouldScanPending.
  assert.strictEqual(sch.shouldScanPending(1500 + 180), true, 'pending scan due after debounce');
  assert.strictEqual(sch.isPending(), false, 'pending consumed');

  // Ручной скан игнорирует debounce и «primed».
  const sch2 = core.createScheduler({ pollMs: 450, debounceMs: 180 });
  const g1 = core.gridHash(makeBitmap(160, 96, [90, 90, 90]));
  d = sch2.decide(0, g1, false);
  assert.strictEqual(d.scan, true, 'manual scan always scans');
  assert.strictEqual(d.reason, 'MANUAL');

  // Пустой кадр.
  d = sch2.decide(100, null, true);
  assert.strictEqual(d.scan, false, 'no frame -> no scan');
  assert.strictEqual(d.reason, 'NO_FRAME');

  // Reset возвращает планировщик в исходное состояние.
  sch2.reset();
  const g2 = core.gridHash(makeBitmap(160, 96, [90, 90, 90]));
  d = sch2.decide(500, g2, true);
  assert.strictEqual(d.reason, 'PRIMED', 'reset re-primes the scheduler');

  console.log('[test-auto-scan] createScheduler (debounce/manual/reset) OK');
}

// --- 3. shouldPoll ------------------------------------------------------------

function testShouldPoll() {
  const ok = { tab: 'wfl', vip: true, autoOn: true, roblox: true, scanning: false };
  assert.deepStrictEqual(core.shouldPoll(ok), { ok: true, reason: 'OK' });

  assert.strictEqual(core.shouldPoll({ ...ok, tab: 'trade' }).reason, 'TAB_INACTIVE');
  assert.strictEqual(core.shouldPoll({ ...ok, vip: false }).reason, 'NO_VIP');
  assert.strictEqual(core.shouldPoll({ ...ok, autoOn: false }).reason, 'AUTO_OFF');
  assert.strictEqual(core.shouldPoll({ ...ok, roblox: false }).reason, 'NO_ROBLOX');
  assert.strictEqual(core.shouldPoll({ ...ok, scanning: true }).reason, 'BUSY');
  assert.strictEqual(core.shouldPoll({}).ok, false, 'empty context denies');

  console.log('[test-auto-scan] shouldPoll gates OK');
}

// --- 4. normalizeScanResult / sortBySlot / capSide ----------------------------

function testNormalize() {
  // Не-результат -> ошибка.
  let n = core.normalizeScanResult(null);
  assert.strictEqual(n.ok, false);
  assert.strictEqual(n.state, 'error');
  n = core.normalizeScanResult({ ok: false, code: 'NO_ROBLOX' });
  assert.strictEqual(n.state, 'error');
  assert.strictEqual(n.reason, 'NO_ROBLOX');

  // Закрытый трейд (обычная игра): тишина, не ошибка.
  n = core.normalizeScanResult({ ok: true, open: false, reason: 'FRAME_NOT_FOUND' });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.open, false);
  assert.strictEqual(n.state, 'idle');
  assert.strictEqual(n.reason, 'FRAME_NOT_FOUND');

  // PANEL_NOT_GRAY -> wrong-theme (подсказка про чёрную тему).
  n = core.normalizeScanResult({ ok: true, open: false, reason: 'PANEL_NOT_GRAY' });
  assert.strictEqual(n.state, 'wrong-theme', 'PANEL_NOT_GRAY maps to wrong-theme');

  // NO_ROBLOX -> no-roblox.
  n = core.normalizeScanResult({ ok: true, open: false, reason: 'NO_ROBLOX' });
  assert.strictEqual(n.state, 'no-roblox');

  // Открытый трейд: точность, lowSlots, скролл, signature.
  const result = {
    ok: true,
    open: true,
    offer: [
      { itemId: 'a', name: 'A', confidence: 0.92, slot: { row: 0, col: 1 } },
      { itemId: 'b', name: 'B', confidence: 0.55, slot: { row: 0, col: 0 } }
    ],
    want: [
      { itemId: 'c', name: 'C', confidence: 0.81, slot: { row: 1, col: 2 } }
    ],
    scroll: { left: true, right: false },
    unmatched: 0,
    emptySlots: 15
  };
  n = core.normalizeScanResult(result, { minConfidence: 0.7 });
  assert.strictEqual(n.open, true);
  assert.strictEqual(n.state, 'trade');
  // Средняя точность: (0.92 + 0.55 + 0.81) / 3 = 0.76 -> 76%.
  assert.strictEqual(n.accuracy, 76, `accuracy percent (${n.accuracy})`);
  assert.strictEqual(n.lowSlots.length, 1, 'one low-confidence slot');
  assert.strictEqual(n.lowSlots[0].name, 'B');
  assert.strictEqual(n.lowSlots[0].confidence, 0.55);
  assert.strictEqual(n.scroll.left, true, 'scrollbar on the offer side');
  assert.strictEqual(n.scroll.right, false);
  assert.ok(n.signature.length > 2, 'signature built');

  // Несовместимый формат: scrollLeft/scrollRight сверху.
  n = core.normalizeScanResult({ ok: true, open: true, offer: [], want: [], scrollLeft: true, scrollRight: true });
  assert.strictEqual(n.scroll.left, true);
  assert.strictEqual(n.scroll.right, true);
  assert.strictEqual(n.accuracy, null, 'no confidence -> no accuracy');

  // sortBySlot: строки сверху вниз, слева направо.
  const sorted = core.sortBySlot([
    { slot: { row: 1, col: 0 } },
    { slot: { row: 0, col: 2 } },
    { slot: { row: 0, col: 0 } }
  ]);
  assert.deepStrictEqual(sorted.map((i) => i.slot), [
    { row: 0, col: 0 },
    { row: 0, col: 2 },
    { row: 1, col: 0 }
  ], 'slot order is row-major');

  // capSide: 18 слотов на сторону, остальное — overflow.
  const many = Array.from({ length: 21 }, (_, i) => ({ i }));
  const capped = core.capSide(many, 18);
  assert.strictEqual(capped.items.length, 18);
  assert.strictEqual(capped.overflow, 3);
  assert.strictEqual(capped.total, 21);

  console.log('[test-auto-scan] normalizeScanResult/sortBySlot/capSide OK');
}

// --- 5. createMonitor (фейковые capture/scan) --------------------------------

function testMonitor() {
  const frames = {
    a: () => makeBitmap(160, 96, [120, 120, 120]),
    b: () => makeBitmap(160, 96, [120, 120, 120], [{ x: 0, y: 0, w: 160, h: 48, color: [15, 15, 15] }])
  };
  let current = 'a';
  let scanCalls = 0;
  const states = [];
  const results = [];
  let clock = 1000;
  const realNow = Date.now;
  Date.now = () => clock;

  const monitor = createMonitor({
    captureThumb: async () => ({ ok: true, bitmap: frames[current]() }),
    scanFull: async () => {
      scanCalls += 1;
      return {
        ok: true,
        open: true,
        offer: [{ itemId: 'p1', name: 'Pet', confidence: 0.9, slot: { row: 0, col: 0 } }],
        want: [],
        scroll: { left: false, right: false },
        unmatched: 0,
        emptySlots: 17
      };
    },
    config: { pollMs: 450, debounceMs: 180 },
    onState: (state) => states.push(state),
    onResult: (norm) => results.push(norm)
  });

  return (async () => {
    try {
      monitor.start();
      // Тик 1: primed, без скана.
      let r = await monitor.tick();
      assert.strictEqual(r.scanned, false, 'tick 1 primes only');
      assert.strictEqual(scanCalls, 0);

      // Тик 2: кадр не менялся.
      r = await monitor.tick();
      assert.strictEqual(r.scanned, false, 'tick 2 unchanged');
      assert.strictEqual(scanCalls, 0);

      // Тик 3: кадр изменился -> скан запускается сразу.
      clock += 500;
      current = 'b';
      r = await monitor.tick();
      assert.strictEqual(r.scanned && r.scanned.open, true, 'tick 3 scans the changed frame');
      assert.strictEqual(scanCalls, 1);
      assert.strictEqual(monitor.state(), 'open');

      // Тик 4: кадр сменился на предыдущий (игрок ушёл из трейда) — это новое
      // изменение, полный скан обязан пройти и вернуть актуальное состояние.
      clock += 500;
      current = 'a';
      r = await monitor.tick();
      assert.strictEqual(r.scanned && r.scanned.open, true, 'tick 4 rescans a real frame change');
      assert.strictEqual(scanCalls, 2);

      // Тик 5: повторный тик на том же кадре — нагрузки нет, скана нет.
      clock += 450;
      r = await monitor.tick();
      assert.strictEqual(r.scanned, false, 'tick 5 no rescan while unchanged');
      assert.strictEqual(scanCalls, 2);

      // Принудительный ручной скан — всегда проходит.
      clock += 500;
      r = await monitor.scanNow();
      assert.ok(r.scanned || r.scanned === false, 'manual tick resolves');
      assert.strictEqual(scanCalls, 3, 'manual scan runs the full scan');

      // Старт/стоп цикла.
      assert.strictEqual(monitor.isActive(), true, 'monitor started');
      monitor.stop();
      assert.strictEqual(monitor.isActive(), false, 'monitor stopped');

      // Захват не удался -> состояние waiting, без исключений.
      const failing = createMonitor({
        captureThumb: async () => ({ ok: false, code: 'NO_ROBLOX', reason: 'no window' }),
        scanFull: async () => { throw new Error('must not be called'); },
        config: { pollMs: 450, debounceMs: 180 },
        onState: (state) => states.push(state)
      });
      failing.start();
      const wait = await failing.tick();
      assert.strictEqual(wait.ok, false, 'failed capture reports');
      assert.strictEqual(failing.state(), 'waiting', 'failed capture -> waiting, no exceptions');
      failing.stop();
      monitor.stop();

      console.log('[test-auto-scan] createMonitor (idle cycle, debounce, manual, states) OK');
    } finally {
      Date.now = realNow;
    }
  })();
}

// --- 6. createAutoClear: авто-очистка после закрытия трейда (0.9.22) --------

function testAutoClear() {
  // Конфиг по умолчанию: 1.5 с / 3 пустых проверки.
  assert.strictEqual(core.CLEAR_CONFIRM.confirmMs, 1500, 'confirm window is 1.5 s');
  assert.strictEqual(core.CLEAR_CONFIRM.confirmEmptyChecks, 3, 'three empty checks confirm');

  // 1. Срабатывание после задержки ~1.5 с.
  let ac = core.createAutoClear();
  let d = ac.observe(0, { open: true, state: 'open' });
  assert.strictEqual(d.open, true);
  assert.strictEqual(d.confirmed, false, 'open trade does not clear');

  d = ac.observe(5000, { open: true, state: 'open' });
  assert.strictEqual(d.confirmed, false);

  // Закрылось: окно подтверждения стартует, но не срабатывает сразу.
  d = ac.observe(5500, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, false, 'close is not confirmed instantly');
  assert.strictEqual(ac.isPending(), true, 'close confirmation pending');
  assert.strictEqual(d.wasOpen, true, 'transition from an active trade');

  d = ac.observe(6300, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, false, '0.8 s later — still pending');

  // Через 1.5 с окно подтверждения истекло.
  d = ac.observe(7000, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, true, 'confirmed after ~1.5 s of a closed trade');
  assert.strictEqual(ac.clears(), 1);
  assert.strictEqual(ac.isPending(), false, 'pending consumed');

  // 2. Отмена сброса, если трейд снова open (Confirm/анимация).
  ac = core.createAutoClear();
  ac.observe(0, { open: true, state: 'open' });
  ac.observe(1000, { open: false, state: 'closed' });
  assert.strictEqual(ac.isPending(), true);
  d = ac.observe(1600, { open: true, state: 'open' });
  assert.strictEqual(d.cancelled, true, 'returning to open cancels the clear');
  assert.strictEqual(d.confirmed, false);
  assert.strictEqual(ac.isPending(), false, 'cancel drops the pending window');
  // И после отмены ни один поздний тик не срабатывает.
  d = ac.observe(9000, { open: true, state: 'open' });
  assert.strictEqual(d.confirmed, false, 'no clear after cancel while open');
  assert.strictEqual(ac.clears(), 0, 'nothing was cleared');

  // 3. waiting / idle тоже считаются закрытым состоянием.
  ac = core.createAutoClear();
  ac.observe(0, { open: true, state: 'open' });
  d = ac.observe(100, { open: false, state: 'waiting' });
  assert.strictEqual(d.confirmed, false);
  d = ac.observe(1700, { open: false, state: 'waiting' });
  assert.strictEqual(d.confirmed, true, 'waiting (no roblox window) also confirms');

  // 4. Быстрое подтверждение по 3 подряд пустым проверкам (длинный опрос).
  ac = core.createAutoClear({ confirmMs: 10000, confirmEmptyChecks: 3 });
  ac.observe(0, { open: true, state: 'open' });
  assert.strictEqual(ac.observe(100, { open: false, state: 'closed' }).confirmed, false);
  assert.strictEqual(ac.observe(200, { open: false, state: 'closed' }).confirmed, false);
  d = ac.observe(300, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, true, 'three empty checks are enough');
  assert.strictEqual(ac.clears(), 1);

  // 5. Закрытое состояние без активного трейда (просто игра) — не срабатывает.
  ac = core.createAutoClear();
  d = ac.observe(0, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, false, 'idle game never triggers a clear');
  d = ac.observe(60000, { open: false, state: 'closed' });
  assert.strictEqual(d.confirmed, false, 'no pending window outside a trade');
  assert.strictEqual(ac.isPending(), false);

  // 6. Ошибка скана (state: error) не считается закрытием трейда.
  ac = core.createAutoClear();
  ac.observe(0, { open: true, state: 'open' });
  d = ac.observe(500, { open: false, state: 'error' });
  assert.strictEqual(d.confirmed, false, 'scan error does not start the window');
  assert.strictEqual(ac.isPending(), false, 'scan error does not arm the clear');

  // 7. Ручная сборка (scanFilled=false) не трогается: автомат сообщает
  //    confirmed, но сброс применяет только wfl-ui при scanFilled=true.
  ac = core.createAutoClear();
  ac.observe(0, { open: true, state: 'open' });
  ac.observe(100, { open: false, state: 'closed' });
  const decision = ac.observe(2000, { open: false, state: 'closed' });
  assert.strictEqual(decision.confirmed, true, 'decision is reported to the UI');
  const calc = { offer: ['manual'], want: ['manual'], scanFilled: false };
  if (decision.confirmed && calc.scanFilled) {
    calc.offer = [];
    calc.want = [];
  }
  assert.deepStrictEqual(calc.offer, ['manual'], 'manual offer slots survive the close');
  assert.deepStrictEqual(calc.want, ['manual'], 'manual want slots survive the close');

  // 8. reset() снимает незавершённое окно подтверждения.
  ac = core.createAutoClear();
  ac.observe(0, { open: true, state: 'open' });
  ac.observe(100, { open: false, state: 'closed' });
  assert.strictEqual(ac.isPending(), true);
  ac.reset();
  assert.strictEqual(ac.isPending(), false, 'reset drops the pending window');
  assert.strictEqual(ac.observe(5000, { open: false, state: 'closed' }).confirmed, false);

  console.log('[test-auto-scan] createAutoClear (auto-clear on trade close) OK');
}

(async () => {
  try {
    testGridHash();
    testScheduler();
    testShouldPoll();
    testNormalize();
    testAutoClear();
    await testMonitor();
    console.log('[test-auto-scan] ALL TESTS PASSED');
  } catch (err) {
    console.error('[test-auto-scan] FAILED:', err);
    process.exitCode = 1;
  }
})();
