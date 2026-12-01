'use strict';

// ============================================================================
// WFL tab UI: value loading (server + localStorage cache), trade slots,
// quick search (EN/RU), verdict and "ask in trade chat" action.
// ============================================================================

(function () {
  const CACHE_KEY = 'voxly:wfl-values:v2';
  const FETCH_TIMEOUT_MS = 8000;
  const VALUE_MODE_KEY = 'voxly:value-mode';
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
    notify: null
  };

  const scan = {
    auto: false,
    timer: null,
    busy: false,
    lastSignature: ''
  };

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

  function renderChips(side) {
    const container = side === 'offer' ? els.offerChips : els.wantChips;
    const list = side === 'offer' ? state.offer : state.want;
    container.textContent = '';

    if (!list.length) {
      container.appendChild(make('div', 'wfl-empty', 'Пока пусто'));
    }

    for (const entry of list) {
      const item = state.byId.get(entry.itemId);
      if (!item) continue;
      const chip = make('div', 'wfl-chip');

      if (item.category === 'pet') {
        if (entry.variant === 'mega') chip.appendChild(make('span', 'wfl-tag wfl-tag-m', 'M'));
        else if (entry.variant === 'neon') chip.appendChild(make('span', 'wfl-tag wfl-tag-n', 'N'));
        // F and R are separate mini-badges so they read instantly, not "FR".
        if (entry.potion === 'fr' || entry.potion === 'f') {
          chip.appendChild(make('span', 'wfl-tag wfl-tag-f', 'F'));
        }
        if (entry.potion === 'fr' || entry.potion === 'r') {
          chip.appendChild(make('span', 'wfl-tag wfl-tag-r', 'R'));
        }
      }
      const name = make('span', 'wfl-chip-name', item.name);
      name.title = item.name;
      chip.appendChild(name);
      chip.appendChild(make('span', 'wfl-chip-price', displayValue(valueForEntry(entry))));

      const remove = make('button', 'wfl-chip-del', '×');
      remove.type = 'button';
      remove.title = 'Убрать';
      remove.addEventListener('click', () => {
        if (side === 'offer') state.offer = state.offer.filter((candidate) => candidate.uid !== entry.uid);
        else state.want = state.want.filter((candidate) => candidate.uid !== entry.uid);
        renderAll();
        if (state.search.open) renderSearchResults();
      });
      chip.appendChild(remove);
      container.appendChild(chip);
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
    if (scan.timer) clearInterval(scan.timer);
    scan.timer = null;
    if (els.autoScan) els.autoScan.checked = false;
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

  function applyScanResult(result) {
    const offer = (result.offer || []).map(mapScannedItem).filter(Boolean);
    const want = (result.want || []).map(mapScannedItem).filter(Boolean);
    const missing = (result.offer || []).length + (result.want || []).length - offer.length - want.length;

    state.offer = offer;
    state.want = want;
    renderAll();
    if (state.search.open) renderSearchResults();

    const parts = ['(Beta)'];
    parts.push(`распознано ${offer.length} / ${want.length}`);
    if (missing > 0) parts.push(`нет в базе: ${missing}`);
    if (result.unmatched > 0) parts.push(`не распознано: ${result.unmatched}`);
    setScanStatus(parts.join(' · '), missing > 0 || result.unmatched > 0);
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
      setScanStatus(isAuto ? 'Авто: окно трейда не найдено' : 'Окно трейда не найдено', false);
      return;
    }

    const signature = JSON.stringify({ offer: result.offer || [], want: result.want || [] });
    if (isAuto && signature === scan.lastSignature) {
      setScanStatus(`Авто: ${(result.offer || []).length} / ${(result.want || []).length}`, false);
      return;
    }
    scan.lastSignature = signature;

    const total = (result.offer || []).length + (result.want || []).length;
    if (total === 0 && result.unmatched > 0) {
      setScanStatus(`Предметы не распознаны (${result.unmatched})`, true);
      return;
    }

    applyScanResult(result);
  }

  function startAutoScan() {
    if (!vipActive()) {
      requestVip();
      stopAutoScan();
      setScanStatus('Нужен VIP-статус', true);
      return;
    }
    scan.auto = true;
    if (scan.timer) clearInterval(scan.timer);
    scan.timer = setInterval(() => scanTradeOnce(true), 1500);
    scanTradeOnce(true);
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
      const title = make('span', 'wfl-result-name', item.name);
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
    els.search.classList.remove('open');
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
    const entry = {
      uid: ++state.uid,
      itemId: item.id,
      variant: isPet ? state.search.variant : 'regular',
      potion: isPet ? state.search.potion : 'fr'
    };
    if (state.search.side === 'offer') state.offer.push(entry);
    else state.want.push(entry);
    renderAll();
    renderSearchResults();
  }

  async function askTradeChat() {
    if (!state.offer.length || !state.want.length) {
      if (state.notify) state.notify('warn', 'Добавьте хотя бы один предмет в обе колонки.');
      return;
    }
    if (Date.now() < state.askCooldownUntil) return;

    const ev = totals();
    const offerNames = state.offer.map((entry) => {
      const item = state.byId.get(entry.itemId);
      return item ? window.WFL.displayName(item, entry.variant, entry.potion) : '';
    }).filter(Boolean);
    const wantNames = state.want.map((entry) => {
      const item = state.byId.get(entry.itemId);
      return item ? window.WFL.displayName(item, entry.variant, entry.potion) : '';
    }).filter(Boolean);

    const message = window.WFL.buildTradeMessage(offerNames, wantNames, ev.verdict);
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
      if (els.autoScan.checked) startAutoScan();
      else stopAutoScan();
    });
  }

  function init(options = {}) {
    state.switchTab = options.switchTab || null;
    state.notify = options.notify || null;

    els.panel = $('wflPanel');
    els.verdict = $('wflVerdict');
    els.verdictLabel = $('wflVerdictLabel');
    els.verdictNumbers = $('wflVerdictNumbers');
    els.offerChips = $('wflOfferChips');
    els.wantChips = $('wflWantChips');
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
    els.valueModeSeg = $('wflValueModeSeg');

    loadValueMode();
    bindEvents();
    updateSegments();
    updateValueModeSeg();
    renderAll();
    loadValues();
  }

  window.WFLUI = {
    init,
    activate: () => {},
    deactivate: closeSearch,
    openSearch,
    closeSearch,
    scanNow: () => scanTradeOnce(false),
    isAutoScanRunning: () => scan.auto,
    // 0.8.6: Value Mode — только перерисовка цифр, вердикт считается по процентам.
    setValueMode,
    getValueMode: () => state.valueMode,
    formatValue: (points) => displayValue(points)
  };
})();
