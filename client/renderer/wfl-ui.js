'use strict';

// ============================================================================
// WFL tab UI: value loading (server + localStorage cache), trade slots,
// quick search (EN/RU), verdict and "ask in trade chat" action.
// ============================================================================

(function () {
  const CACHE_KEY = 'voxly:wfl-values:v2';
  const FETCH_TIMEOUT_MS = 8000;
  const VALUE_MODE_KEY = 'voxly:value-mode';
  // 0.9.21: пользовательский выбор «Авто». По умолчанию для VIP — включено;
  // если игрок сам снял галочку, это запоминается и переживает перезапуск.
  const AUTO_SCAN_KEY = 'voxly:auto-scan';
  const DEFAULT_VALUE_MODE = 'frost';

  const state = {
    items: [],
    byId: new Map(),
    status: 'loading',
    updatedAt: '',
    source: '',
    offer: [],
    want: [],
    uid: 0,
    valueMode: DEFAULT_VALUE_MODE,
    search: {
      open: false,
      side: 'offer',
      query: '',
      variant: 'regular',
      potion: 'fr'
    },
    askCooldownUntil: 0,
    switchTab: null,
    notify: null,
    onReady: null
  };

  const scan = {
    // 0.9.20 — Авто-сканер 2.0: цикл живёт в главном процессе (client/autoScan.js),
    // рендер только рисует события auto-scan:state / auto-scan:result.
    auto: false,
    // 0.9.21: намерение игрока (true = «Авто» включено). Гейт вкладки/VIP
    // считает app.js::syncAutoScan, здесь только пользовательский выбор.
    autoOnPref: true,
    busy: false,
    lastSignature: '',
    lowConfidence: new Set(),
    lastResult: null,
    scroll: { left: false, right: false },
    // 0.9.22: автомат авто-очистки после закрытия окна трейда.
    autoClear: null
  };

  // 0.9.22: слоты заполнил авто-сканер (true) или игрок собрал/поправил вручную
  // (false). Сброс по закрытию окна трейда трогает только авто-слоты, чтобы не
  // уничтожить ручную сборку игрока.
  let scanFilled = false;

  // Авто-очистка: 1.5 с или 3 подряд пустых проверки после закрытия трейда.
  // Логика в VoxlyAutoScanCore.createAutoClear (без DOM и таймеров), здесь —
  // только применение решения к состоянию калькулятора.
  function autoClear() {
    if (!scan.autoClear && window.VoxlyAutoScanCore && typeof window.VoxlyAutoScanCore.createAutoClear === 'function') {
      scan.autoClear = window.VoxlyAutoScanCore.createAutoClear();
    }
    return scan.autoClear;
  }

  // Любое ручное добавление/удаление предмета: сборку при закрытии окна в игре
  // больше не трогаем.
  function markManualEdit() {
    scanFilled = false;
  }

  // Полный сброс калькулятора: обе стороны, плашка WFL, мета-строка сканера.
  function clearCalculator(reason) {
    state.offer = [];
    state.want = [];
    scanFilled = false;
    scan.lastSignature = '';
    scan.lastResult = null;
    scan.scroll = { left: false, right: false };
    scan.lowConfidence.clear();
    if (els.scanMeta) els.scanMeta.hidden = true;
    if (els.toWfl) els.toWfl.hidden = true;
    if (els.scrollNote) els.scrollNote.hidden = true;
    if (els.scanAccuracy) els.scanAccuracy.textContent = '';
    if (state.search.open) renderSearchResults();
    renderAll();
    setScanStatus(reason === 'auto-clear' ? 'Авто: трейд закрыт — калькулятор очищен' : '');
  }

  // Единая точка наблюдения за состоянием трейда (события цикла и результаты
  // скана). Возвращает true, если калькулятор был очищен.
  function observeTradeState(observation) {
    const state2 = autoClear();
    if (!state2) return false;
    const decision = state2.observe(Date.now(), observation);
    if (decision.cancelled) {
      // Confirm/анимация вернули трейд — сброс отменяем, слоты остаются.
      setAutoStatus('Авто: трейд распознан');
      return false;
    }
    if (decision.confirmed && scanFilled) {
      clearCalculator('auto-clear');
      return true;
    }
    return false;
  }

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function cacheRead() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.data || !Array.isArray(parsed.data.items) || !parsed.data.items.length) return null;
      return parsed.data;
    } catch (err) {
      return null;
    }
  }

  function cacheWrite(payload) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data: payload }));
    } catch (err) {
      // Quota errors are not fatal: the in-memory database still works.
    }
  }

  function fetchJson(url, timeoutMs) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      // Tuna tunnels (2na.am) show a browser confirmation page for standard
      // browser User-Agent requests. This header is ignored by normal servers.
      fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'tuna-skip-browser-warning': '1' }
      })
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        })
        .then((data) => {
          clearTimeout(timer);
          resolve(data);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  function applyPayload(payload, origin) {
    if (!payload || !Array.isArray(payload.items) || !payload.items.length) return false;
    state.items = payload.items.filter((item) => item && item.id && item.name && item.values);
    state.byId = new Map(state.items.map((item) => [item.id, item]));
    state.status = 'ready';
    state.updatedAt = payload.updatedAt || '';
    state.source = payload.source || origin;
    // 0.9.5: база готова -> сообщаем подписчикам (чат перерисовывает иконки,
    // которые не смог нарисовать до загрузки каталога).
    if (typeof state.onReady === 'function') {
      try {
        state.onReady(state.items);
      } catch (err) {
        console.error('[wfl:onready]', err);
      }
    }
    renderAll();
    if (state.search.open) renderSearchResults();
    return true;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function loadValues() {
    const cached = cacheRead();
    if (cached) applyPayload(cached, 'cache');

    try {
      const base = typeof window.chatAPI.getServerUrl === 'function'
        ? window.chatAPI.getServerUrl()
        : 'http://localhost:3000';
      const payload = await fetchJson(`${String(base).replace(/\/$/, '')}/api/values`, FETCH_TIMEOUT_MS);
      if (applyPayload(payload, 'network')) cacheWrite(payload);
    } catch (err) {
      if (!cached) {
        state.status = 'offline';
        renderAll();
        if (state.search.open) renderSearchResults();
      }
    }
  }

  function valueForEntry(entry) {
    const item = state.byId.get(entry.itemId);
    return window.WFL.itemValue(item, entry.variant, entry.potion);
  }

  /* ===== 0.8.6: Value Mode (Frost | Ride Pot | Baseless) ================== */

  function modeDb() {
    // Порядок: полный список -> индекс по id. WFL.* ищет имена по обоим.
    return {
      items: state.items,
      values: () => state.byId.values()
    };
  }

  function displayValue(points) {
    const mode = state.valueMode;
    const shown = window.WFL.modeValue(points, mode, modeDb());
    return window.WFL.formatModeValue(shown, mode);
  }

  function displayTotal(points) {
    return displayValue(points);
  }

  function loadValueMode() {
    try {
      const raw = localStorage.getItem(VALUE_MODE_KEY);
      state.valueMode = window.WFL.normalizeMode(raw || DEFAULT_VALUE_MODE);
    } catch (err) {
      state.valueMode = DEFAULT_VALUE_MODE;
    }
  }

  function saveValueMode() {
    try {
      localStorage.setItem(VALUE_MODE_KEY, state.valueMode);
    } catch (err) {
      // Квота/приватный режим — режим просто не запомнится, расчёт не ломается.
    }
  }

  // 0.9.21 — «Авто» по умолчанию включено для VIP. Значение хранится строкой
  // '0'/'1', отсутствие записи = включено (новый пользователь видит галочку).
  function loadAutoScanPref() {
    try {
      const raw = localStorage.getItem(AUTO_SCAN_KEY);
      scan.autoOnPref = raw !== '0';
    } catch (err) {
      scan.autoOnPref = true;
    }
    return scan.autoOnPref;
  }

  function saveAutoScanPref(on) {
    try {
      localStorage.setItem(AUTO_SCAN_KEY, on ? '1' : '0');
    } catch (err) {
      // Квота/приватный режим — выбор не запомнится, тумблер продолжит работать.
    }
  }

  // Галочка показывает намерение игрока; гейты вкладки и VIP остаются в app.js.
  function syncAutoScanCheckbox() {
    if (!els.autoScan) return;
    els.autoScan.checked = vipActive() && scan.autoOnPref === true;
  }


  function updateValueModeSeg() {
    if (!els.valueModeSeg) return;
    for (const button of els.valueModeSeg.querySelectorAll('button')) {
      const active = button.dataset.mode === state.valueMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (els.valueModeSeg.parentElement) {
      els.valueModeSeg.parentElement.dataset.mode = state.valueMode;
    }
  }

  function setValueMode(mode) {
    const next = window.WFL.normalizeMode(mode);
    if (next === state.valueMode) return;
    state.valueMode = next;
    saveValueMode();
    updateValueModeSeg();
    // Соотношение сторон не меняется: вердикт остаётся тем же, пересчёт — мгновенный.
    renderAll();
    if (state.search.open) renderSearchResults();
  }

  function totals() {
    return window.WFL.evaluate(state.offer, state.want, state.byId);
  }

  function renderVerdict() {
    const ev = totals();
    const label = ev.verdict;
    const labelClass = label.toLowerCase().replace(/\s+/g, '-');
    els.verdict.classList.remove('win', 'lose', 'fair', 'big-win', 'big-lose');
    els.verdict.classList.add(labelClass);
    els.verdictLabel.textContent = state.status === 'loading' ? '...' : label;
    const sign = ev.diff > 0 ? '+' : '';
    const unit = window.WFL.modeUnitLabel(state.valueMode);
    els.verdictNumbers.textContent = `${displayTotal(ev.receive)} vs ${displayTotal(ev.give)} (${sign}${displayTotal(ev.diff)}) ${unit}`;
    const percentSign = ev.diffPercent > 0 ? '+' : '';
    els.verdict.title = `Справа: мне дают. Слева: я отдаю. Единицы: ${unit}. Отклонение: ${percentSign}${window.WFL.formatValue(ev.diffPercent)}%`;
  }

  function sideEntries(side) {
    return side === 'offer' ? state.offer : state.want;
  }

  function setSideEntries(side, next) {
    if (side === 'offer') state.offer = next;
    else state.want = next;
  }

  function rerender() {
    renderAll();
    if (state.search.open) renderSearchResults();
  }

  // 0.9.0: удалить ровно одну единицу из группы (последний добавленный uid).
  function removeOneFromGroup(side, group) {
    markManualEdit();
    const uid = group.uids[group.uids.length - 1];
    setSideEntries(side, sideEntries(side).filter((entry) => entry.uid !== uid));
    rerender();
  }

  // 0.9.0: удалить всю группу (все uid сразу).
  function removeGroup(side, group) {
    markManualEdit();
    const dead = new Set(group.uids);
    setSideEntries(side, sideEntries(side).filter((entry) => !dead.has(entry.uid)));
    rerender();
  }

  // 0.9.0: +1 к группе, пока в стороне меньше 18 слотов.
  function addOneToGroup(side, group) {
    markManualEdit();
    const list = sideEntries(side);
    if (!window.WFL.canAddSlot(list, window.WFL.MAX_SLOTS)) {
      if (state.notify) state.notify('warn', `Лимит ${window.WFL.MAX_SLOTS} слотов на сторону сделки.`);
      return;
    }
    const template = list.find((entry) => entry.uid === group.uid) || group;
    list.push({ uid: ++state.uid, itemId: template.itemId, variant: template.variant, potion: template.potion });
    rerender();
  }

  function appendTags(chip, item, variant, potion) {
    if (item.category !== 'pet') return;
    if (variant === 'mega') chip.appendChild(make('span', 'wfl-tag wfl-tag-m', 'M'));
    else if (variant === 'neon') chip.appendChild(make('span', 'wfl-tag wfl-tag-n', 'N'));
    // F and R are separate mini-badges so they read instantly, not "FR".
    if (potion === 'fr' || potion === 'f') {
      chip.appendChild(make('span', 'wfl-tag wfl-tag-f', 'F'));
    }
    if (potion === 'fr' || potion === 'r') {
      chip.appendChild(make('span', 'wfl-tag wfl-tag-r', 'R'));
    }
  }

  // 0.9.6: мини-иконка предмета в строке сделки. Единственный источник URL —
  // VoxlyItemVisuals.getItemIconUrl (тот же, что в пикере и в чате), цепочка
  // фолбэков — VoxlyItemVisuals.applyIconToImg.
  function appendChipIcon(chip, item) {
    const visuals = window.VoxlyItemVisuals;
    if (!visuals || typeof visuals.iconFor !== 'function') return;
    const icon = visuals.iconFor(item);
    const src = typeof visuals.getItemIconUrl === 'function'
      ? visuals.getItemIconUrl(item)
      : (icon && icon.url);
    if (!src) return;
    const img = make('img', 'wfl-chip-icon');
    img.alt = '';
    img.draggable = false;
    img.loading = 'eager'; // 0.9.8: как и в чате — окно может быть скрыто
    img.decoding = 'async';
    if (typeof visuals.applyIconToImg === 'function') visuals.applyIconToImg(img, icon);
    else img.src = src;
    chip.appendChild(img);
  }

  function renderChips(side) {
    const container = side === 'offer' ? els.offerChips : els.wantChips;
    const list = sideEntries(side);
    container.textContent = '';

    if (!list.length) {
      container.appendChild(make('div', 'wfl-empty', 'Пока пусто'));
      return;
    }

    // 0.9.0: одинаковые предметы (id + вариант + поция) — одна строка ×N.
    for (const group of window.WFL.groupEntries(list)) {
      const item = state.byId.get(group.itemId);
      if (!item) continue;
      const grouped = group.count > 1;
      const chip = make('div', grouped ? 'wfl-chip wfl-chip-grouped' : 'wfl-chip');
      if (grouped) chip.dataset.count = String(group.count);
      // 0.9.20: слот распознан неуверенно (< 0.70) — жёлтый пунктир.
      if (group.entry && group.entry.slot && scan.lowConfidence.has(lowKey(side, group.entry.slot))) {
        chip.classList.add('low-confidence');
        chip.title = 'Распознано неуверенно — проверьте предмет';
      }

      appendChipIcon(chip, item);

      // 0.9.5: короткое имя зелий (Fly Potion / Ride Potion) и в списках сторон.
      const shownName = window.WFL.shortPotionName(item.name);
      const name = make('span', 'wfl-chip-name', shownName);
      name.title = grouped ? `${shownName} ×${group.count}` : shownName;
      chip.appendChild(name);

      if (grouped) {
        chip.appendChild(make('span', 'wfl-chip-count', window.WFL.quantityLabel(group.count)));
      }

      // 0.9.9: порядок как в чате — иконка, название, затем бейджи [M][F][R].
      appendTags(chip, item, group.variant, group.potion);

      const price = grouped
        ? window.WFL.groupValue(group, state.byId)
        : valueForEntry(list.find((entry) => entry.uid === group.uid) || group);
      chip.appendChild(make('span', 'wfl-chip-price', displayValue(price)));

      if (grouped) {
        const minus = make('button', 'wfl-chip-dec', '−');
        minus.type = 'button';
        minus.title = 'Уменьшить на 1';
        minus.addEventListener('click', () => removeOneFromGroup(side, group));
        chip.appendChild(minus);

        const plus = make('button', 'wfl-chip-inc', '+');
        plus.type = 'button';
        plus.title = `Добавить ещё 1 (лимит ${window.WFL.MAX_SLOTS} слотов)`;
        plus.disabled = !window.WFL.canAddSlot(list, window.WFL.MAX_SLOTS);
        plus.addEventListener('click', () => addOneToGroup(side, group));
        chip.appendChild(plus);
      }

      const remove = make('button', 'wfl-chip-del', '×');
      remove.type = 'button';
      remove.title = grouped ? `Убрать все (${group.count})` : 'Убрать';
      remove.addEventListener('click', () => {
        if (grouped) removeGroup(side, group);
        else removeOneFromGroup(side, group);
      });
      chip.appendChild(remove);
      container.appendChild(chip);
    }
  }

  function renderSlotCounters() {
    const max = window.WFL.MAX_SLOTS;
    if (els.offerSlots) {
      els.offerSlots.textContent = `${window.WFL.countSlots(state.offer)}/${max}`;
      els.offerSlots.classList.toggle('full', window.WFL.countSlots(state.offer) >= max);
    }
    if (els.wantSlots) {
      els.wantSlots.textContent = `${window.WFL.countSlots(state.want)}/${max}`;
      els.wantSlots.classList.toggle('full', window.WFL.countSlots(state.want) >= max);
    }
  }

  function renderTotals() {
    els.offerTotal.textContent = displayTotal(window.WFL.sumEntries(state.offer, state.byId));
    els.wantTotal.textContent = displayTotal(window.WFL.sumEntries(state.want, state.byId));
  }

  function renderAll() {
    if (!els.panel) return;
    renderVerdict();
    renderChips('offer');
    renderChips('want');
    renderTotals();
    renderSlotCounters();
    updateAskButton();
  }

  function updateAskButton() {
    const cooling = Date.now() < state.askCooldownUntil;
    const seconds = cooling ? Math.ceil((state.askCooldownUntil - Date.now()) / 1000) : 0;
    els.ask.disabled = cooling;
    els.ask.textContent = cooling ? `Спросить в трейд-чате (${seconds})` : 'Спросить в трейд-чате';
  }

  function setScanStatus(text, isWarn) {
    if (!els.scanStatus) return;
    els.scanStatus.textContent = text || '';
    els.scanStatus.classList.toggle('warn', Boolean(isWarn));
  }

  function vipActive() {
    return Boolean(window.VOXLY_TRADER && typeof window.VOXLY_TRADER.isActive === 'function' && window.VOXLY_TRADER.isActive());
  }

  function requestVip() {
    if (window.VOXLY_TRADER && typeof window.VOXLY_TRADER.openModal === 'function') {
      window.VOXLY_TRADER.openModal();
    }
    if (window.VOXLY_TRADER && typeof window.VOXLY_TRADER.setHint === 'function') {
      window.VOXLY_TRADER.setHint('Авто-сканер трейдов доступен только владельцам VIP-статуса', true);
    }
  }

  function stopAutoScan() {
    scan.auto = false;
    // 0.9.21: галочку снимаем визуально (ручной режим), но намерение игрока
    // хранится отдельно в scan.autoOnPref и меняется только по клику.
    if (els.autoScan) els.autoScan.checked = false;
    // 0.9.20: цикл живёт в main — глушим его через IPC (без таймеров тут).
    if (window.chatAPI && typeof window.chatAPI.autoScanStop === 'function') {
      window.chatAPI.autoScanStop().catch(() => {});
    }
    setAutoStatus('Авто: выкл');
  }

  function mapScannedItem(scanned) {
    if (!scanned) return null;
    let item = state.byId.get(scanned.itemId);
    if (!item && scanned.name) {
      const lower = String(scanned.name).toLowerCase();
      item = state.items.find((candidate) => String(candidate.name).toLowerCase() === lower);
    }
    if (!item) return null;
    const isPet = item.category === 'pet';
    return {
      uid: ++state.uid,
      itemId: item.id,
      variant: isPet ? (scanned.variant || 'regular') : 'regular',
      potion: isPet ? (scanned.potion || 'noPot') : 'fr'
    };
  }

  // Ключ строки «сторона + слот» — чтобы подсветить жёлтым пунктиром слоты,
  // распознанные с уверенностью ниже 0.70.
  function lowKey(side, slot) {
    const row = slot && typeof slot.row === 'number' ? slot.row : 0;
    const col = slot && typeof slot.col === 'number' ? slot.col : 0;
    return `${side}:${row}:${col}`;
  }

  function applyScanResult(result) {
    const core = window.VoxlyAutoScanCore;
    const norm = core && typeof core.normalizeScanResult === 'function'
      ? core.normalizeScanResult(result)
      : {
          ok: result && result.ok,
          open: Boolean(result && result.open),
          offer: (result && result.offer) || [],
          want: (result && result.want) || [],
          accuracy: null,
          lowSlots: [],
          scroll: (result && result.scroll) || { left: false, right: false },
          unmatched: (result && result.unmatched) || 0,
          emptySlots: (result && result.emptySlots) || 0,
          signature: JSON.stringify({ o: (result && result.offer) || [], w: (result && result.want) || [] })
        };
    if (!norm.open) {
      scan.lastResult = null;
      scan.lowConfidence.clear();
      if (els.scanMeta) els.scanMeta.hidden = true;
      renderAll();
      return norm;
    }

    scan.lastResult = norm;
    scan.scroll = norm.scroll || { left: false, right: false };
    scan.lowConfidence = new Set((norm.lowSlots || []).map((slot) => lowKey(slot.side, slot.slot)));

    const max = window.WFL.MAX_SLOTS;
    const core2 = window.VoxlyAutoScanCore;
    const offerSort = core2 && core2.sortBySlot ? core2.sortBySlot(norm.offer) : norm.offer;
    const wantSort = core2 && core2.sortBySlot ? core2.sortBySlot(norm.want) : norm.want;
    let offer = offerSort.map(mapScannedItem).filter(Boolean);
    let want = wantSort.map(mapScannedItem).filter(Boolean);
    const overflow = Math.max(0, offer.length - max) + Math.max(0, want.length - max);
    offer = offer.slice(0, max);
    want = want.slice(0, max);
    const missing = offerSort.length + wantSort.length - offer.length - want.length;

    // 0.9.22: результат скана всегда перезаписывает обе стороны начисто и
    // помечает сборку как «заполнено сканером» — её можно авто-очистить.
    state.offer = offer;
    state.want = want;
    scanFilled = true;
    renderAll();
    if (state.search.open) renderSearchResults();

    // Мета-строка: точность, скролл, перенос в калькулятор.
    if (els.scanMeta) {
      els.scanMeta.hidden = false;
      if (els.scanAccuracy) {
        els.scanAccuracy.textContent = norm.accuracy !== null ? `Точность: ${norm.accuracy}%` : 'Точность: —';
        els.scanAccuracy.classList.toggle('low', norm.accuracy !== null && norm.accuracy < 70);
      }
      if (els.scrollNote) els.scrollNote.hidden = !(scan.scroll.left || scan.scroll.right);
      if (els.toWfl) els.toWfl.hidden = false;
    }

    const parts = ['(Beta)'];
    parts.push(`распознано ${offer.length} / ${want.length}`);
    if (missing > 0) parts.push(`нет в базе: ${missing}`);
    if (overflow > 0) parts.push(`сверх ${max} слотов: ${overflow}`);
    if (norm.unmatched > 0) parts.push(`не распознано: ${norm.unmatched}`);
    if (scan.scroll.left || scan.scroll.right) parts.push('скролл: первые 9 слотов стороны');
    setScanStatus(parts.join(' · '), missing > 0 || norm.unmatched > 0 || overflow > 0);
    return norm;
  }

  // 0.9.20: авто-сканер сам обновляет панель — рендер только слушает main.
  function bindAutoScanEvents() {
    if (!window.chatAPI || typeof window.chatAPI.onAutoScanState !== 'function') return;
    window.chatAPI.onAutoScanState((data) => {
      if (!data) return;
      // 0.9.22: цикл сообщает переход open → закрыто/waiting/closed. Если слоты
      // заполнил сканер, после ~1.5 с подтверждения калькулятор очищается.
      if (data.state !== 'scan' && data.state !== 'off') {
        observeTradeState({ open: data.state === 'open' || data.open === true, state: data.state });
      }
      if (data.state === 'open') setAutoStatus('Авто: трейд распознан');
      else if (data.state === 'scan') setAutoStatus('Авто: снимок...');
      else if (data.state === 'waiting') setAutoStatus('Авто: жду окно Roblox');
      else if (data.state === 'closed') setAutoStatus('Авто: жду следующий трейд');
      else if (data.state === 'idle') setAutoStatus('Авто: слежу за кадром');
      else if (data.state === 'off') setAutoStatus('');
    });
    window.chatAPI.onAutoScanResult((normalized) => {
      if (!normalized) return;
      if (!normalized.open) {
        // 0.9.22: подтверждение закрытия (1.5 с / 3 пустых проверки). Если
        // сработало — калькулятор уже очищен, статус перезаписывать не нужно.
        if (observeTradeState({ open: false, state: normalized.state })) return;
        // Тихое ожидание следующего трейда: без ошибок PANEL_NOT_GRAY в ленту.
        if (normalized.state === 'wrong-theme') {
          setAutoStatus('Авто: выберите Favorite Color: Black', true);
          if (els.scanHint) els.scanHint.classList.add('warn');
        } else if (normalized.state === 'no-roblox') {
          setAutoStatus('Авто: окно Roblox не найдено', true);
        } else {
          setAutoStatus('Авто: жду следующий трейд');
        }
        return;
      }
      if (normalized.signature && normalized.signature === scan.lastSignature) return;
      scan.lastSignature = normalized.signature;
      applyScanResult(normalized);
    });
  }

  async function scanTradeOnce(isAuto) {
    if (scan.busy) return;
    if (!vipActive()) {
      if (!isAuto) requestVip();
      stopAutoScan();
      setScanStatus('Нужен VIP-статус', true);
      return;
    }
    if (typeof window.chatAPI.scanTrade !== 'function') {
      setScanStatus('Сканер недоступен в этой сборке', true);
      return;
    }
    if (state.status === 'loading' && !state.items.length) {
      setScanStatus('База цен ещё загружается', true);
      return;
    }

    scan.busy = true;
    setScanStatus(isAuto ? 'Авто: снимок...' : 'Снимок экрана...');
    let result = null;
    try {
      result = await window.chatAPI.scanTrade();
    } catch (err) {
      console.error('[scan:trade]', err);
      result = { ok: false, reason: 'Ошибка захвата экрана.' };
    } finally {
      scan.busy = false;
    }

    if (!result || !result.ok) {
      setScanStatus((result && result.reason) || 'Скан не удался', true);
      return;
    }
    if (!result.open) {
      const wrongTheme = result.reason === 'PANEL_NOT_GRAY';
      setScanStatus(
        wrongTheme
          ? 'Нужен Favorite Color: Black в настройках Adopt Me!'
          : (isAuto ? 'Авто: окно трейда не найдено' : 'Окно трейда не найдено'),
        wrongTheme
      );
      if (els.scanHint) els.scanHint.classList.toggle('warn', wrongTheme);
      return;
    }

    const norm = applyScanResult(result);
    if (norm && norm.signature) scan.lastSignature = norm.signature;
    if (els.scanHint) els.scanHint.classList.remove('warn');
  }

  function startAutoScan() {
    if (!vipActive()) {
      requestVip();
      stopAutoScan();
      setScanStatus('Нужен VIP-статус', true);
      return;
    }
    scan.auto = true;
    if (els.autoScan) els.autoScan.checked = true;
    setAutoStatus('Авто: слежу за кадром');
    // 0.9.20: монитор в main-процессе. Нет моста (старая сборка) — локальный
    // интервал как прежде, раз в 1.5 с.
    if (window.chatAPI && typeof window.chatAPI.autoScanStart === 'function') {
      window.chatAPI.autoScanStart().catch(() => {
        scan.auto = false;
        setAutoStatus('Авто-скан недоступен', true);
      });
      return;
    }
    if (scan.timer) clearInterval(scan.timer);
    scan.timer = setInterval(() => scanTradeOnce(true), 1500);
    scanTradeOnce(true);
  }

  function setAutoStatus(text, isWarn) {
    setScanStatus(text, isWarn);
  }

  function statusText() {
    if (state.status === 'loading') return 'Загрузка базы цен...';
    if (state.status === 'offline') return 'Нет связи с сервером и нет кэша цен';
    const parts = [];
    if (state.updatedAt) parts.push(`обновлено ${formatDate(state.updatedAt)}`);
    parts.push(state.source === 'amvgg.com' ? 'amvgg.com' : 'встроенная база');
    parts.push(`${state.items.length} предметов`);
    return parts.join(' · ');
  }

  function renderSearchResults() {
    const box = els.searchResults;
    box.textContent = '';
    els.searchStatus.textContent = statusText();

    if (state.status === 'loading' && !state.items.length) {
      box.appendChild(make('div', 'wfl-search-empty', 'Загружаем цены...'));
      return;
    }
    if (!state.items.length) {
      box.appendChild(make('div', 'wfl-search-empty', 'База цен недоступна. Проверьте сервер.'));
      return;
    }

    const results = window.WFL.searchItems(state.items, state.search.query, 40);
    if (!results.length) {
      box.appendChild(make('div', 'wfl-search-empty', 'Ничего не найдено'));
      return;
    }

    for (const item of results) {
      const isPet = item.category === 'pet';
      const variant = isPet ? state.search.variant : 'regular';
      const potion = isPet ? state.search.potion : 'fr';
      const price = window.WFL.itemValue(item, variant, potion);

      const row = make('button', 'wfl-result');
      row.type = 'button';
      // 0.9.6: иконка предмета перед названием — тот же getItemIconUrl, что в
      // строках сторон и в чате (серверная копия amvgg + цепочка фолбэков).
      const icon = window.VoxlyItemVisuals
        ? window.VoxlyItemVisuals.iconFor(item)
        : null;
      if (icon) {
        const img = make('img', 'wfl-result-icon');
        img.alt = '';
        img.draggable = false;
        if (window.VoxlyItemVisuals.applyIconToImg) window.VoxlyItemVisuals.applyIconToImg(img, icon);
        else img.src = icon.url;
        row.dataset.iconPrimary = icon.primary;
        if (icon.fallback) row.dataset.iconFallback = icon.fallback;
        row.appendChild(img);
      }
      const title = make('span', 'wfl-result-name', window.WFL.shortPotionName(item.name));
      row.appendChild(title);
      if (item.ruNames && item.ruNames.length) {
        const alias = make('span', 'wfl-result-alias', item.ruNames[0]);
        row.appendChild(alias);
      }
      row.appendChild(make('span', 'wfl-result-price', displayValue(price)));
      row.appendChild(make('span', 'wfl-result-plus', '+'));
      row.addEventListener('click', () => addItem(item));
      box.appendChild(row);
    }
  }

  function openSearch(side) {
    state.search.open = true;
    state.search.side = side;
    state.search.query = '';
    els.searchInput.value = '';
    updateSegments();
    els.search.classList.add('open');
    renderSearchResults();
    setTimeout(() => els.searchInput.focus(), 0);
  }

  function closeSearch() {
    state.search.open = false;
    // 0.9.19: до init() (или если WFL-панели в DOM нет) els.search === undefined.
    // WFLUI.deactivate() вызывается из app.js::switchTab(), и без этой защиты
    // любой переход во вкладку «Общий Трейд-чат» падал с TypeError.
    if (els.search) els.search.classList.remove('open');
  }

  function updateSegments() {
    for (const button of els.variantSeg.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.variant === state.search.variant);
    }
    for (const button of els.potionSeg.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.potion === state.search.potion);
    }
  }

  function addItem(item) {
    const isPet = item.category === 'pet';
    const list = sideEntries(state.search.side);
    if (!window.WFL.canAddSlot(list, window.WFL.MAX_SLOTS)) {
      if (state.notify) state.notify('warn', `Лимит ${window.WFL.MAX_SLOTS} слотов на сторону сделки.`);
      return;
    }
    const entry = {
      uid: ++state.uid,
      itemId: item.id,
      variant: isPet ? state.search.variant : 'regular',
      potion: isPet ? state.search.potion : 'fr'
    };
    markManualEdit();
    list.push(entry);
    renderAll();
    renderSearchResults();
  }

  // 0.9.0: имена предметов с группировкой одинаковых через ×N.
  function groupedNamesFor(side) {
    const out = [];
    for (const group of window.WFL.groupEntries(sideEntries(side))) {
      const item = state.byId.get(group.itemId);
      if (!item) continue;
      const name = window.WFL.chatName(item, group.variant, group.potion);
      out.push(window.WFL.groupedName(name, group.count));
    }
    return out;
  }

  async function askTradeChat() {
    if (!state.offer.length || !state.want.length) {
      if (state.notify) state.notify('warn', 'Добавьте хотя бы один предмет в обе колонки.');
      return;
    }
    if (Date.now() < state.askCooldownUntil) return;

    const ev = totals();
    void ev;
    // 0.9.1: в чат уходит только «Отдаю [...] -> Мне дают [...]», без оценки.
    const message = window.WFL.buildTradeMessage(groupedNamesFor('offer'), groupedNamesFor('want'));
    if (state.switchTab) state.switchTab('trade');

    state.askCooldownUntil = Date.now() + 2500;
    updateAskButton();
    setTimeout(updateAskButton, 2600);

    const result = await window.chatAPI.sendMessage({ text: message, channel: 'trade' });
    if (result && !result.ok && state.notify) {
      state.notify('warn', `⚠ ${result.reason || 'Не удалось отправить сообщение.'}`);
    }
  }

  function bindEvents() {
    document.querySelectorAll('.wfl-add').forEach((button) => {
      button.addEventListener('click', () => openSearch(button.dataset.side));
    });

    els.searchClose.addEventListener('click', closeSearch);
    els.searchInput.addEventListener('input', () => {
      state.search.query = els.searchInput.value;
      renderSearchResults();
    });
    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeSearch();
      if (event.key === 'Enter') {
        const first = els.searchResults.querySelector('.wfl-result');
        if (first) first.click();
      }
    });

    els.variantSeg.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-variant]');
      if (!button) return;
      state.search.variant = button.dataset.variant;
      updateSegments();
      renderSearchResults();
    });

    els.potionSeg.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-potion]');
      if (!button) return;
      state.search.potion = button.dataset.potion;
      updateSegments();
      renderSearchResults();
    });

    if (els.valueModeSeg) {
      els.valueModeSeg.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-mode]');
        if (!button) return;
        setValueMode(button.dataset.mode);
      });
    }

    els.ask.addEventListener('click', askTradeChat);

    els.scanTrade.addEventListener('click', () => scanTradeOnce(false));
    els.autoScan.addEventListener('change', () => {
      // 0.9.21: снятие галочки РЕАЛЬНО останавливает монитор и запоминается —
      // после этого работает только ручной клик «Скан трейда» / F8.
      scan.autoOnPref = els.autoScan.checked === true;
      saveAutoScanPref(scan.autoOnPref);
      if (els.autoScan.checked) startAutoScan();
      else stopAutoScan();
    });
    // 0.9.20: «Перенести в WFL-калькулятор» — кнопка есть в панели всегда,
    // поэтому клик по ней на свежем результате просто оставляет значения и
    // прокручивает к вердикту (ручная правка возможна в чипах выше).
    if (els.toWfl) {
      els.toWfl.addEventListener('click', () => {
        if (!state.offer.length && !state.want.length) {
          if (state.notify) state.notify('warn', 'Сначала распознайте трейд.');
          return;
        }
        if (els.panel) els.panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        if (state.notify) state.notify('info', 'Открыто в WFL-калькуляторе — правьте любой слот.');
      });
    }
    bindAutoScanEvents();
  }

  function init(options = {}) {
    state.switchTab = options.switchTab || null;
    state.notify = options.notify || null;
    state.onReady = typeof options.onReady === 'function' ? options.onReady : null;

    els.panel = $('wflPanel');
    els.verdict = $('wflVerdict');
    els.verdictLabel = $('wflVerdictLabel');
    els.verdictNumbers = $('wflVerdictNumbers');
    els.offerChips = $('wflOfferChips');
    els.wantChips = $('wflWantChips');
    els.offerSlots = $('wflOfferSlots');
    els.wantSlots = $('wflWantSlots');
    els.offerTotal = $('wflOfferTotal');
    els.wantTotal = $('wflWantTotal');
    els.ask = $('btnAskTrade');
    els.search = $('wflSearch');
    els.searchInput = $('wflSearchInput');
    els.searchClose = $('wflSearchClose');
    els.searchResults = $('wflSearchResults');
    els.searchStatus = $('wflSearchStatus');
    els.variantSeg = $('wflVariantSeg');
    els.potionSeg = $('wflPotionSeg');
    els.scanTrade = $('btnScanTrade');
    els.autoScan = $('wflAutoScan');
    els.scanStatus = $('wflScanStatus');
    els.scanHint = $('wflScanHint');
    els.scanMeta = $('wflScanMeta');
    els.scanAccuracy = $('wflScanAccuracy');
    els.scrollNote = $('wflScrollNote');
    els.toWfl = $('btnScanToWfl');
    els.valueModeSeg = $('wflValueModeSeg');

    loadValueMode();
    loadAutoScanPref();
    bindEvents();
    syncAutoScanCheckbox();
    updateSegments();
    updateValueModeSeg();
    renderAll();
    loadValues();
  }

  window.WFLUI = {
    // 0.9.4: доступ к базе цен для рендера чата (иконки/бейджи WFL-сообщений).
    items: () => state.items,
    init,
    activate: () => {},
    deactivate: closeSearch,
    openSearch,
    closeSearch,
    scanNow: () => scanTradeOnce(false),
    isAutoScanRunning: () => scan.auto,
    // 0.9.21: app.js синхронизирует чекбокс «Авто» с гейтом вкладки/VIP.
    isAutoScanPreferred: () => scan.autoOnPref === true,
    syncAutoScanCheckbox,
    // 0.8.6: Value Mode — только перерисовка цифр, вердикт считается по процентам.
    setValueMode,
    getValueMode: () => state.valueMode,
    formatValue: (points) => displayValue(points)
  };
})();
