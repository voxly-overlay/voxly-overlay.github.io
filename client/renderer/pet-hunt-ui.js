'use strict';

// ============================================================================
// «Охота за петом» (VIP) — панель отслеживания до 3 предметов и подсветка
// сообщений трейд-чата. Матчинг — в pet-hunt-core.js (VoxlyPetHunt), здесь
// только DOM, localStorage и Web Audio (без внешних mp3).
// ============================================================================

(function () {
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'voxly:pet-hunt:v1';
  const SOUND_KEY = 'voxly:pet-hunt:sound';
  // 0.9.50: 3 слота по умолчанию, 5 с купленным «+2 слота Охоты за петом».
  let maxWatches = 3;
  const VIP_LOCK_TEXT = '🔒 Доступно со статусом TRADER (VIP)';

  const state = {
    watches: [],
    soundEnabled: true,
    items: [],
    itemsLoaded: false,
    isVip: false,
    query: ''
  };

  let audioCtx = null;

  /* ===== Storage ========================================================== */

  function loadWatches() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      state.watches = window.VoxlyPetHunt.sanitizeWatches(list);
    } catch (_) {
      state.watches = [];
    }
    try {
      const sound = localStorage.getItem(SOUND_KEY);
      state.soundEnabled = sound === null ? true : sound === '1';
    } catch (_) {
      state.soundEnabled = true;
    }
  }

  function saveWatches() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.watches));
    } catch (err) {
      console.error('[pet-hunt:save]', err);
    }
  }

  function saveSound() {
    try {
      localStorage.setItem(SOUND_KEY, state.soundEnabled ? '1' : '0');
    } catch (err) {
      console.error('[pet-hunt:sound]', err);
    }
  }

  /* ===== Звук (Web Audio, без файлов) ====================================== */

  // Мягкий двухнотный сигнал: синус с плавным затуханием, без резких атак.
  function playChime() {
    if (!state.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') audioCtx.resume();
      const now = audioCtx.currentTime;
      const notes = [
        { freq: 880, at: 0 },
        { freq: 1320, at: 0.11 }
      ];
      for (const note of notes) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = note.freq;
        gain.gain.setValueAtTime(0.0001, now + note.at);
        gain.gain.exponentialRampToValueAtTime(0.12, now + note.at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + 0.32);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + note.at);
        osc.stop(now + note.at + 0.36);
      }
    } catch (err) {
      console.error('[pet-hunt:audio]', err);
    }
  }

  /* ===== База предметов (для автодополнения) ============================== */

  function normalize(text) {
    return window.VoxlyPetHunt.normalize(text);
  }

  async function loadItems() {
    if (state.itemsLoaded) return state.items;
    try {
      const response = await fetch(`${window.chatAPI.getServerUrl()}/api/values`, {
        headers: { 'tuna-skip-browser-warning': '1' }
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      state.items = Array.isArray(payload.items) ? payload.items : [];
      state.itemsLoaded = state.items.length > 0;
      setStatus(state.itemsLoaded ? `База: ${state.items.length} предметов` : 'База пуста');
    } catch (err) {
      console.error('[pet-hunt:values]', err);
      setStatus('База недоступна — введите название вручную');
    }
    return state.items;
  }

  function searchItems(query, limit = 12) {
    const q = normalize(query);
    if (!q) return [];
    const exact = [];
    const starts = [];
    const contains = [];
    for (const item of state.items) {
      const name = normalize(item.name);
      const ru = Array.isArray(item.ruNames) ? item.ruNames.map(normalize) : [];
      const hitRu = ru.find((tag) => tag.indexOf(q) === 0 || q.indexOf(tag) === 0);
      if (name === q || ru.indexOf(q) !== -1) exact.push(item);
      else if (name.indexOf(q) === 0 || hitRu) starts.push(item);
      else if (name.indexOf(q) !== -1 || ru.some((tag) => tag.indexOf(q) !== -1)) contains.push(item);
      if (exact.length + starts.length >= limit) break;
    }
    return exact.concat(starts, contains).slice(0, limit);
  }

  /* ===== Панель ============================================================ */

  function setStatus(text) {
    const node = $('petHuntStatus');
    if (node) node.textContent = text || '';
  }

  /** 0.9.50: лимит слотов приходит из профиля сервера (3 или 5). */
  function setMaxSlots(value) {
    const n = Number(value);
    maxWatches = Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), 5) : 3;
    renderChips();
  }

  function setVip(isVip) {
    state.isVip = isVip === true;
    const vipTag = $('petHuntVip');
    if (vipTag) vipTag.classList.toggle('active', state.isVip);
    // 0.8.6: панель компактная — ни статусной строки-замка, ни disabled-кнопки.
    // Кнопки +/🔔 остаются кликабельными, чтобы показать тост с подсказкой.
    const addButton = $('btnPetHuntAdd');
    if (addButton) {
      addButton.disabled = false;
      addButton.classList.toggle('locked', !state.isVip);
      addButton.title = state.isVip
        ? 'Добавить предмет слежения'
        : VIP_LOCK_TEXT;
    }
    const soundWrap = $('petHuntSoundWrap');
    if (soundWrap) {
      soundWrap.classList.toggle('locked', !state.isVip);
      soundWrap.title = state.isVip ? 'Звуковой сигнал при совпадении' : VIP_LOCK_TEXT;
    }
    renderChips();
  }

  /* 0.8.6: вместо открытия формы — аккуратный тост. */
  function notifyLocked() {
    const message = VIP_LOCK_TEXT;
    if (typeof window.__voxlyToast === 'function') {
      window.__voxlyToast(message);
      return true;
    }
    if (window.chatAPI && typeof window.chatAPI.notify === 'function') {
      window.chatAPI.notify(message);
      return true;
    }
    setStatus(message);
    return true;
  }

  function requireVip() {
    if (state.isVip) return true;
    notifyLocked();
    return false;
  }

  function isVisible() {
    const panel = $('petHunt');
    return Boolean(panel) && !panel.hidden;
  }

  function renderChips() {
    const box = $('petHuntChips');
    const panel = $('petHunt');
    if (!box || !panel) return;

    // Панель видна только во вкладке трейд-чата — там её и наполняем.
    panel.hidden = (window.VOXLY_APP_STATE ? window.VOXLY_APP_STATE().currentTab : 'server') !== 'trade';

    box.textContent = '';
    for (const watch of state.watches) {
      const chip = document.createElement('span');
      chip.className = 'pet-hunt-chip';
      if (!state.isVip) chip.classList.add('locked');
      const label = document.createElement('span');
      label.className = 'pet-hunt-chip-name';
      label.textContent = state.isVip ? watch.name : `🔒 ${watch.name}`;
      chip.appendChild(label);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'pet-hunt-chip-remove';
      remove.title = 'Убрать из слежения';
      remove.textContent = '×';
      remove.addEventListener('click', () => removeWatch(watch.name));
      chip.appendChild(remove);
      box.appendChild(chip);
    }
    if (!state.watches.length) {
      const empty = document.createElement('span');
      empty.className = 'pet-hunt-empty';
      empty.textContent = state.isVip
        ? `Добавьте до ${maxWatches} петов — сообщения с ними подсветятся`
        : VIP_LOCK_TEXT;
      box.appendChild(empty);
    }
  }

  function addWatch(item) {
    if (!requireVip()) return false;
    const name = String(item && (item.name || item)).trim();
    if (!name) return false;
    if (state.watches.some((w) => normalize(w.name) === normalize(name))) return false;
    if (state.watches.length >= maxWatches) {
      setStatus(`Максимум ${maxWatches} предметов слежения`);
      return false;
    }
    state.watches.push({
      id: item && item.id ? String(item.id) : name,
      name,
      ruNames: item && Array.isArray(item.ruNames) ? item.ruNames.slice(0, 20) : []
    });
    saveWatches();
    renderChips();
    setStatus(`Следим за: ${state.watches.map((w) => w.name).join(', ')}`);
    return true;
  }

  function removeWatch(name) {
    state.watches = state.watches.filter((w) => normalize(w.name) !== normalize(name));
    saveWatches();
    renderChips();
  }

  /* ===== Поиск для автодополнения ========================================= */

  function openSearch() {
    if (!requireVip()) return;
    const box = $('petHuntSearch');
    if (!box) return;
    box.hidden = false;
    const input = $('petHuntSearchInput');
    if (input) {
      input.value = '';
      input.focus();
    }
    loadItems().then(() => renderResults(''));
  }

  function closeSearch() {
    const box = $('petHuntSearch');
    if (box) box.hidden = true;
  }

  function renderResults(query) {
    const box = $('petHuntResults');
    if (!box) return;
    box.textContent = '';

    const results = query ? searchItems(query) : [];
    if (!results.length) {
      if (query) {
        // Ручное добавление: база может не знать предмета.
        const manual = document.createElement('button');
        manual.type = 'button';
        manual.className = 'pet-hunt-result manual';
        manual.textContent = `+ Следить за «${query.trim()}»`;
        manual.addEventListener('click', () => {
          if (addWatch(query.trim())) closeSearch();
        });
        box.appendChild(manual);
      }
      return;
    }

    for (const item of results) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'pet-hunt-result';
      // 0.9.32: мини-иконка пета слева от названия — тот же источник URL, что в
      // пикере WFL и в чате (VoxlyItemVisuals), с fallback-цепочкой и скрытием
      // картинки, если у редкого предмета нет ни одного ассета.
      const main = document.createElement('span');
      main.className = 'pet-hunt-result-main';
      appendResultIcon(main, item);
      const name = document.createElement('span');
      name.className = 'pet-hunt-result-name';
      name.textContent = item.name;
      main.appendChild(name);
      row.appendChild(main);
      const ru = Array.isArray(item.ruNames) ? item.ruNames.find((t) => /[а-я]/i.test(t)) : '';
      if (ru) {
        const tag = document.createElement('span');
        tag.className = 'pet-hunt-result-ru';
        tag.textContent = ru;
        row.appendChild(tag);
      }
      row.addEventListener('click', () => {
        if (addWatch(item)) closeSearch();
      });
      box.appendChild(row);
    }
  }

  /** Мини-иконка предмета перед названием (0.9.32). */
  function appendResultIcon(parent, item) {
    const visuals = window.VoxlyItemVisuals;
    if (!visuals || typeof visuals.iconFor !== 'function') return;
    let icon = null;
    try {
      icon = visuals.iconFor(item);
    } catch (err) {
      icon = null;
    }
    const src = icon && icon.url
      ? icon.url
      : (typeof visuals.getItemIconUrl === 'function' ? visuals.getItemIconUrl(item) : null);
    if (!src) return;
    const img = document.createElement('img');
    img.className = 'pet-hunt-result-icon';
    img.alt = '';
    img.draggable = false;
    img.loading = 'eager';
    img.decoding = 'async';
    if (typeof visuals.applyIconToImg === 'function') {
      visuals.applyIconToImg(img, icon);
    } else {
      img.addEventListener('error', () => { img.hidden = true; });
      img.src = src;
    }
    parent.appendChild(img);
  }

  /* ===== Матчинг входящих сообщений ======================================= */

  /**
   * Вызывается из app.js для каждого сообщения трейд-чата.
   * Возвращает true, если сообщение совпало с отслеживаемым предметом.
   */
  function inspect(message) {
    if (!state.isVip || !state.watches.length) return false;
    if (!message || message.channel !== 'trade') return false;
    if (message.type && message.type !== 'user') return false;
    const result = window.VoxlyPetHunt.matchMessage(message.text, state.watches);
    if (!result.found.length) return false;
    playChime();
    return true;
  }

  /* ===== Инициализация ==================================================== */

  /** Компактная панель: звук и «+» гейтятся VIP без открытия формы. */
  function bind() {
    const addButton = $('btnPetHuntAdd');
    if (addButton) {
      addButton.addEventListener('click', (event) => {
        event.preventDefault();
        openSearch();
      });
    }

    const soundWrap = $('petHuntSoundWrap');
    if (soundWrap) {
      // Клик по <label> доходит и до вложенного checkbox, поэтому токен
      // гасит повторный вызов — тост показывается один раз на клик.
      let lockNoticeAt = 0;
      const onSoundClick = (event) => {
        if (state.isVip) return;
        event.preventDefault();
        event.stopPropagation();
        const now = Date.now();
        if (now - lockNoticeAt < 250) return;
        lockNoticeAt = now;
        notifyLocked();
      };
      soundWrap.addEventListener('click', onSoundClick, true);
    }

    const closeButton = $('petHuntSearchClose');
    if (closeButton) closeButton.addEventListener('click', closeSearch);

    const input = $('petHuntSearchInput');
    if (input) {
      input.addEventListener('input', (event) => renderResults(event.target.value));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const value = input.value.trim();
          const first = searchItems(value, 1)[0];
          if (addWatch(first || value)) closeSearch();
        } else if (event.key === 'Escape') {
          closeSearch();
        }
      });
    }

    const sound = $('petHuntSound');
    if (sound) {
      sound.checked = state.soundEnabled;
      sound.addEventListener('change', () => {
        state.soundEnabled = sound.checked;
        saveSound();
        if (typeof window.__voxlySyncSettingsSound === 'function') window.__voxlySyncSettingsSound(state.soundEnabled);
      });
    }
  }

  function init() {
    loadWatches();
    bind();
    renderChips();
  }

  window.VoxlyPetHuntUI = {
    init,
    setVip,
    inspect,
    refresh: renderChips,
    // 0.8.6: компактная панель — клик «+»/🔔 у не-VIP показывает тост.
    requestAdd: openSearch,
    notifyLocked,
    isVip: () => state.isVip === true,
    setMaxSlots: setMaxSlots,
    maxSlots: () => maxWatches,
    VIP_LOCK_TEXT,
    // Общий переключатель звука: панель «Охота» и окно настроек ⚙️ работают синхронно.
    getSoundEnabled: () => state.soundEnabled === true,
    setSoundEnabled: (value) => {
      state.soundEnabled = value === true;
      saveSound();
      const sound = $('petHuntSound');
      if (sound) sound.checked = state.soundEnabled;
      if (typeof window.__voxlySyncSettingsSound === 'function') window.__voxlySyncSettingsSound(state.soundEnabled);
      return state.soundEnabled;
    },
    state
  };
})();
