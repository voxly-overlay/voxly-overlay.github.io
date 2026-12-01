'use strict';

/* ============================================================================
 * Voxly — WFL-калькулятор для сайта.
 * Логика расчёта повторяет client/renderer/wfl-core.js один в один:
 *   v[regular|neon|mega][noPot|r|f|fr] -> points (Frost Dragon FR = 1.0);
 *   единицы frost = points / frostPoints, ridepot = points / ridePotPoints,
 *   baseless = points × 100 (целые очки AMVGG).
 * База: window.VOXLY_ITEMS_DB (site/items-data.js) с полем img (URL картинки).
 * ========================================================================== */

(function () {
  var SLOT_LIMIT = 18;
  var VISIBLE_SLOTS = 9;
  var FAIR_THRESHOLD = 2;
  var BIG_THRESHOLD = 15;
  var BASELESS_MULTIPLIER = 100;
  var MAX_MESSAGE_LENGTH = 200;
  var PICKER_PAGE = 60;

  var VARIANTS = ['regular', 'neon', 'mega'];
  var POTIONS = ['noPot', 'r', 'f', 'fr'];

  var DB = window.VOXLY_ITEMS_DB || { items: [], frost: 1, ride: 0.007, fly: 0.0263 };
  var ITEMS = Array.isArray(DB.items) ? DB.items : [];

  var UNIT_FROST = DB.frost > 0 ? DB.frost : 1;
  var UNIT_RIDE = DB.ride > 0 ? DB.ride : 0.007;
  var UNIT_FLY = DB.fly > 0 ? DB.fly : 0.0263;
  var FLY_DELTA = Math.round((UNIT_FLY - UNIT_RIDE) * 1000000) / 1000000;

  var CATEGORY_LABELS = {
    pet: 'Питомцы',
    egg: 'Яйца',
    potion: 'Зелья',
    food: 'Еда',
    gift: 'Подарки',
    item: 'Прочее'
  };

  var DEMAND_LABELS = { High: 'высокий спрос', Medium: 'средний спрос', Low: 'низкий спрос' };

  /* ---------- утилиты ---------------------------------------------------- */

  function round4(n) {
    var value = Number(n);
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 10000) / 10000;
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeText(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function itemValue(item, variant, potion) {
    if (!item || !item.v) return 0;
    var variantKey = VARIANTS.indexOf(variant) >= 0 ? variant : 'regular';
    var bucket = item.v[variantKey] || item.v.regular;
    if (!bucket) return 0;
    var value = bucket[potion];
    if (value == null) value = bucket.fr;
    if (value == null) value = bucket.noPot;
    if (value == null && item.v.regular) value = item.v.regular.fr;
    return Number(value) || 0;
  }

  function tagFor(variant, potion) {
    var v = variant === 'neon' ? 'N' : variant === 'mega' ? 'M' : '';
    var p = potion === 'fr' ? 'FR' : potion === 'f' ? 'F' : potion === 'r' ? 'R' : '';
    return v + p;
  }

  function potionLabel(potion) {
    if (potion === 'fr') return 'Fly Ride';
    if (potion === 'f') return 'Fly';
    if (potion === 'r') return 'Ride';
    return 'без зелий';
  }

  function variantLabel(variant) {
    if (variant === 'neon') return 'Neon';
    if (variant === 'mega') return 'Mega';
    return 'Normal';
  }

  function displayName(item, variant, potion) {
    if (!item) return '';
    if (item.category !== 'pet') return item.name;
    var tag = tagFor(variant, potion);
    return tag ? tag + ' ' + item.name : item.name;
  }

  /* ---------- единицы расчёта -------------------------------------------- */

  function modeFactor(mode) {
    if (mode === 'ridepot') return UNIT_RIDE;
    if (mode === 'baseless') return 1 / BASELESS_MULTIPLIER;
    return UNIT_FROST;
  }

  function modeValue(points, mode) {
    var n = Number(points) || 0;
    if (mode === 'baseless') return Math.round(n * BASELESS_MULTIPLIER);
    return round4(n / modeFactor(mode));
  }

  function formatModeValue(value, mode) {
    var n = Number(value) || 0;
    if (mode === 'baseless') return String(Math.round(n));
    if (mode === 'ridepot') return (Math.round(n * 100) / 100).toFixed(2);
    return String(round4(n));
  }

  function unitLabel(mode) {
    if (mode === 'ridepot') return 'Ride Pot';
    if (mode === 'baseless') return 'Baseless';
    return 'Frost';
  }

  /* ---------- состояние -------------------------------------------------- */

  var state = {
    mode: 'frost',
    target: 'offer',
    sides: { offer: [], receive: [] },
    picker: {
      open: false,
      side: 'offer',
      query: '',
      category: 'all',
      sort: 'value-desc',
      limit: PICKER_PAGE,
      variant: 'regular',
      potion: 'fr'
    }
  };

  var els = {};

  var searchIndex = ITEMS.map(function (item) {
    return {
      item: item,
      name: normalizeText(item.name),
      aliases: (item.ru || []).map(normalizeText)
    };
  });

  /* ---------- поиск ------------------------------------------------------ */

  function searchItems(query, category) {
    var q = normalizeText(query);
    var out = [];

    for (var i = 0; i < searchIndex.length; i += 1) {
      var entry = searchIndex[i];
      var item = entry.item;
      if (category !== 'all' && item.category !== category) continue;

      var score = 0;
      if (q) {
        score = -1;
        if (entry.name === q || entry.aliases.indexOf(q) >= 0) score = 0;
        else if (entry.name.indexOf(q) === 0) score = 1;
        else if (entry.aliases.some(function (a) { return a.indexOf(q) === 0; })) score = 2;
        else if (entry.name.indexOf(q) >= 0) score = 3;
        else if (entry.aliases.some(function (a) { return a.indexOf(q) >= 0; })) score = 4;
        if (score < 0) continue;
      }
      out.push({ item: item, score: score });
    }

    return out;
  }

  /* ---------- расчёт ----------------------------------------------------- */

  function entryPoints(entry) {
    return itemValue(entry.item, entry.variant, entry.potion);
  }

  function sidePoints(side) {
    return round4(state.sides[side].reduce(function (sum, entry) { return sum + entryPoints(entry); }, 0));
  }

  function diffPercentFor(give, receive) {
    var base = Math.max(give, receive);
    if (base <= 0) return 0;
    return ((receive - give) / base) * 100;
  }

  function verdictFor(percent) {
    if (percent > BIG_THRESHOLD) return 'BIG WIN';
    if (percent > FAIR_THRESHOLD) return 'WIN';
    if (percent >= -FAIR_THRESHOLD) return 'FAIR';
    if (percent >= -BIG_THRESHOLD) return 'LOSE';
    return 'BIG LOSE';
  }

  function evaluate() {
    var give = sidePoints('offer');
    var receive = sidePoints('receive');
    var empty = give <= 0 && receive <= 0;
    var single = (give <= 0) !== (receive <= 0);
    var percent = empty || single ? 0 : round4(diffPercentFor(give, receive));
    return {
      give: give,
      receive: receive,
      empty: empty,
      single: single,
      percent: percent,
      verdict: empty || single ? 'FAIR' : verdictFor(percent)
    };
  }

  /* ---------- картинки --------------------------------------------------- */

  function itemImage(item) {
    return (item && item.img) ? String(item.img) : '';
  }

  function imageHtml(item, cls) {
    var url = itemImage(item);
    var name = escapeHtml(item.name);
    if (!url) {
      return '<span class="' + cls + ' ' + cls + '--empty" aria-hidden="true">' + name.slice(0, 2).toUpperCase() + '</span>';
    }
    return '<img class="' + cls + '" src="' + escapeHtml(url) + '" alt="" loading="lazy" ' +
      'onerror="this.style.display=\'none\';this.insertAdjacentHTML(\'afterend\',\'<span class=' + cls + '--fallback>' + name.slice(0, 2).toUpperCase() + '</span>\')">';
  }

  /* ---------- отрисовка пикера -------------------------------------------- */

  function pickerResults() {
    var found = searchItems(state.picker.query, state.picker.category);
    var sort = state.picker.sort;

    found.sort(function (a, b) {
      if (sort === 'value-asc') return itemValue(a.item, 'regular', 'fr') - itemValue(b.item, 'regular', 'fr');
      if (sort === 'name-asc') return a.item.name.localeCompare(b.item.name, 'ru');
      if (a.score !== b.score) return a.score - b.score;
      return itemValue(b.item, 'regular', 'fr') - itemValue(a.item, 'regular', 'fr');
    });

    return found;
  }

  function renderPickerFilters() {
    var counts = {};
    ITEMS.forEach(function (item) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    });
    var order = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    var html = '<button type="button" class="wfl-chip is-active" data-cat="all">Все · ' + ITEMS.length + '</button>';
    order.forEach(function (cat) {
      html += '<button type="button" class="wfl-chip" data-cat="' + escapeHtml(cat) + '">' +
        escapeHtml(CATEGORY_LABELS[cat] || cat) + ' · ' + counts[cat] + '</button>';
    });
    els.pickerFilters.innerHTML = html;
  }

  function renderPicker() {
    var found = pickerResults();
    var shown = found.slice(0, state.picker.limit);

    if (els.pickerCount) {
      els.pickerCount.textContent = state.picker.query || state.picker.category !== 'all'
        ? 'найдено: ' + found.length
        : ITEMS.length + ' предметов';
    }

    els.pickerGrid.innerHTML = shown.map(function (row) {
      var item = row.item;
      var value = formatModeValue(modeValue(itemValue(item, state.picker.variant, state.picker.potion), state.mode), state.mode);
      var demand = DEMAND_LABELS[item.d] ? '<span class="wfl-card__demand wfl-card__demand--' + String(item.d).toLowerCase() + '">' + escapeHtml(DEMAND_LABELS[item.d]) + '</span>' : '';
      return '<button type="button" class="wfl-card" role="option" data-id="' + escapeHtml(item.id) + '">' +
        imageHtml(item, 'wfl-card__img') +
        '<span class="wfl-card__name">' + escapeHtml(item.name) + '</span>' +
        demand +
        '<span class="wfl-card__value">' + escapeHtml(value) + '</span>' +
        '</button>';
    }).join('');

    if (els.pickerMore) {
      var rest = found.length - shown.length;
      els.pickerMore.hidden = rest <= 0;
      if (rest > 0) els.pickerMore.textContent = 'Показать ещё ' + Math.min(rest, 200);
    }

    if (els.pickerEmpty) els.pickerEmpty.hidden = found.length > 0;
  }

  function openPicker(side) {
    state.picker.side = side === 'receive' ? 'receive' : 'offer';
    state.picker.open = true;
    state.picker.query = '';
    state.picker.limit = PICKER_PAGE;

    if (els.pickerSearch) els.pickerSearch.value = '';
    if (els.pickerTitle) {
      els.pickerTitle.textContent = 'Добавить · ' + (state.picker.side === 'offer' ? 'Ты отдаёшь' : 'Ты получаешь');
    }
    els.modal.hidden = false;
    document.body.style.overflow = 'hidden';
    renderPicker();
    if (els.pickerSearch) els.pickerSearch.focus();
  }

  function closePicker() {
    state.picker.open = false;
    if (els.modal) els.modal.hidden = true;
    document.body.style.overflow = '';
  }

  /* ---------- отрисовка слотов ------------------------------------------- */

  function renderSlot(entry, side, index) {
    var item = entry.item;
    var isPet = item.category === 'pet';
    var value = formatModeValue(modeValue(entryPoints(entry), state.mode), state.mode);
    var badges = tagFor(entry.variant, entry.potion);

    var html = '<div class="wfl-slot" data-slotside="' + side + '" data-index="' + index + '">' +
      '<div class="wfl-slot__media">' + imageHtml(item, 'wfl-slot__img') + '</div>' +
      '<div class="wfl-slot__info">' +
        '<span class="wfl-slot__name" title="' + escapeHtml(displayName(item, entry.variant, entry.potion)) + '">' +
          escapeHtml(displayName(item, entry.variant, entry.potion)) +
        '</span>' +
        '<span class="wfl-slot__badges">' +
          (badges ? '<b class="wfl-slot__badge">' + escapeHtml(badges) + '</b>' : '') +
          '<span class="wfl-slot__value">' + escapeHtml(value) + '</span>' +
        '</span>' +
      '</div>' +
      '<button type="button" class="wfl-slot__remove" data-remove="' + index + '" aria-label="Убрать ' + escapeHtml(item.name) + '">×</button>';

    if (isPet) {
      html += '<div class="wfl-slot__mods" role="group" aria-label="Модификаторы">' +
        ['regular', 'neon', 'mega'].map(function (v) {
          var short = v === 'regular' ? 'D' : v === 'neon' ? 'N' : 'M';
          return '<button type="button" class="wfl-mini' + (entry.variant === v ? ' is-active' : '') + '" data-variant="' + v + '">' + short + '</button>';
        }).join('') +
        ['noPot', 'r', 'f', 'fr'].map(function (p) {
          var short = p === 'noPot' ? '—' : p === 'r' ? 'R' : p === 'f' ? 'F' : 'FR';
          var title = p === 'noPot' ? 'Без зелий' : p === 'r' ? 'Ride' : p === 'f' ? 'Fly' : 'Fly + Ride';
          return '<button type="button" class="wfl-mini' + (entry.potion === p ? ' is-active' : '') + '" data-potion="' + p + '" title="' + title + '">' + short + '</button>';
        }).join('') +
      '</div>';
    }

    html += '</div>';
    return html;
  }

  function renderSide(side) {
    var entries = state.sides[side];
    var container = els.slots[side];
    var html = '';

    for (var i = 0; i < Math.max(VISIBLE_SLOTS, entries.length); i += 1) {
      if (i < entries.length) {
        html += renderSlot(entries[i], side, i);
      } else {
        html += '<button type="button" class="wfl-slot wfl-slot--empty" data-add-slot="' + side + '" aria-label="Добавить предмет">' +
          '<span>+</span></button>';
      }
    }
    container.innerHTML = html;

    var counter = document.querySelector('[data-wfl-side="' + side + '"] [data-slots-for]');
    if (counter) counter.textContent = entries.length + ' / ' + Math.max(VISIBLE_SLOTS, entries.length);

    var sum = els.sum[side];
    if (sum) sum.textContent = formatModeValue(modeValue(sidePoints(side), state.mode), state.mode);
    var unit = els.unit[side];
    if (unit) unit.textContent = unitLabel(state.mode);
  }

  function renderVerdict() {
    var result = evaluate();
    var badge = els.verdictLabel;
    var hint = els.verdictHint;

    if (badge) {
      badge.textContent = result.empty ? '—' : result.verdict;
      if (els.verdictBadge) els.verdictBadge.setAttribute('data-verdict', result.empty ? 'NONE' : result.verdict);
    }

    if (hint) {
      if (result.empty) hint.textContent = 'Добавь предметы с обеих сторон.';
      else if (result.single) hint.textContent = 'Одна из сторон пуста — добавь предмет, чтобы сравнить.';
      else {
        var giveV = formatModeValue(modeValue(result.give, state.mode), state.mode);
        var recV = formatModeValue(modeValue(result.receive, state.mode), state.mode);
        var u = unitLabel(state.mode);
        hint.textContent = 'Ты отдаёшь ' + giveV + ' ' + u + ' → получаешь ' + recV + ' ' + u + ' (' +
          (result.percent > 0 ? '+' : result.percent < 0 ? '−' : '') + Math.abs(result.percent).toFixed(1) + '%)';
      }
    }

    var marker = els.scaleMarker;
    if (marker) {
      // Шкала растянута на ±60%: типичная сделка не залипает в краю,
      // а за пределами ±15% и так горит WIN/BIG WIN.
      var pct = result.empty ? 50 : Math.max(2, Math.min(98, (result.percent + 60) / 120 * 100));
      marker.style.left = pct + '%';
      marker.setAttribute('data-sign', result.percent > 0 ? 'plus' : result.percent < 0 ? 'minus' : 'zero');
    }

    if (els.topYou) els.topYou.textContent = formatModeValue(modeValue(result.give, state.mode), state.mode);
    if (els.topThem) els.topThem.textContent = formatModeValue(modeValue(result.receive, state.mode), state.mode);
    if (els.topYouUnit) els.topYouUnit.textContent = unitLabel(state.mode);
    if (els.topThemUnit) els.topThemUnit.textContent = unitLabel(state.mode);

    var diffText = (result.percent > 0 ? '+' : result.percent < 0 ? '−' : '') + formatModeValue(Math.abs(result.give - result.receive), state.mode) + ' ' + unitLabel(state.mode);
    if (els.topDiff) els.topDiff.textContent = diffText;
    if (els.topDiffPct) {
      els.topDiffPct.textContent = (result.percent > 0 ? '+' : result.percent < 0 ? '−' : '') + Math.abs(result.percent).toFixed(1) + '%';
    }
    var diffRow = document.getElementById('diff-row');
    if (diffRow) {
      diffRow.setAttribute('data-sign', result.percent > 0 ? 'plus' : result.percent < 0 ? 'minus' : 'zero');
    }

    renderSide('offer');
    renderSide('receive');
  }

  /* ---------- действия ---------------------------------------------------- */

  function findItem(id) {
    return ITEMS.filter(function (row) { return row.id === id; })[0] || null;
  }

  function addItem(item, side, variant, potion) {
    var entries = state.sides[side];
    if (!entries || entries.length >= SLOT_LIMIT) return false;
    entries.push({
      item: item,
      variant: item.category === 'pet' ? (variant || 'regular') : 'regular',
      potion: item.category === 'pet' ? (potion || 'noPot') : 'fr'
    });
    return true;
  }

  function removeItemAt(side, index) {
    var entries = state.sides[side];
    if (index >= 0 && index < entries.length) entries.splice(index, 1);
    renderVerdict();
  }

  function clearSide(side) {
    state.sides[side] = [];
    renderVerdict();
  }

  function swapSides() {
    var tmp = state.sides.offer;
    state.sides.offer = state.sides.receive;
    state.sides.receive = tmp;
    renderVerdict();
  }

  function resetAll() {
    state.sides = { offer: [], receive: [] };
    state.mode = 'frost';
    state.picker.query = '';
    state.picker.category = 'all';
    state.picker.sort = 'value-desc';
    state.picker.limit = PICKER_PAGE;
    if (els.pickerSearch) els.pickerSearch.value = '';
    if (els.pickerSort) els.pickerSort.value = 'value-desc';
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-chip'), function (chip) {
      chip.classList.toggle('is-active', chip.getAttribute('data-cat') === 'all');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-unit'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-mode') === 'frost');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-mod'), function (btn) {
      if (btn.hasAttribute('data-variant')) {
        btn.classList.toggle('is-active', btn.getAttribute('data-variant') === 'regular');
      } else if (btn.hasAttribute('data-potion')) {
        btn.classList.toggle('is-active', btn.getAttribute('data-potion') === 'fr');
      }
    });
    renderVerdict();
    renderPicker();
    announce('Калькулятор сброшен.');
  }

  function announce(text) {
    if (!els.copyStatus) return;
    els.copyStatus.textContent = text;
    clearTimeout(announce.timer);
    announce.timer = setTimeout(function () { els.copyStatus.textContent = ''; }, 3200);
  }

  /* ---------- строка для чата -------------------------------------------- */

  function trimNames(names, max) {
    if (names.length <= max) return names;
    return names.slice(0, max).concat(['+' + (names.length - max)]);
  }

  function sideNames(side, lang) {
    return state.sides[side].map(function (entry) {
      if (lang === 'ru') return displayName(entry.item, entry.variant, entry.potion);
      var item = entry.item;
      if (item.category !== 'pet') return item.name;
      var tag = tagFor(entry.variant, entry.potion);
      return tag ? tag + ' ' + item.name : item.name;
    });
  }

  function buildMessage(lang) {
    var result = evaluate();
    var offer = sideNames('offer', lang).filter(Boolean);
    var want = sideNames('receive', lang).filter(Boolean);
    var verdict = result.empty || result.single ? 'FAIR' : result.verdict;
    var unit = unitLabel(state.mode);
    var offerSum = formatModeValue(modeValue(result.give, state.mode), state.mode);
    var wantSum = formatModeValue(modeValue(result.receive, state.mode), state.mode);
    var percent = (result.percent > 0 ? '+' : result.percent < 0 ? '−' : '') + Math.abs(result.percent).toFixed(1) + '%';

    function make(o, w) {
      if (lang === 'en') {
        return 'WFL: I give [' + (o.join(' + ') || '—') + '] -> I get [' + (w.join(' + ') || '—') + '] ' +
          '(my verdict: ' + verdict + ', ' + percent + ') — what do you think?';
      }
      return 'WFL: Отдаю [' + (o.join(' + ') || '—') + '] -> Мне дают [' + (w.join(' + ') || '—') + '] ' +
        '(по моей оценке: ' + verdict + ', ' + percent + '; отдаю ' + offerSum + ' / получаю ' + wantSum + ' ' + unit + ') — как вам трейд?';
    }

    var message = make(offer, want);
    if (message.length > MAX_MESSAGE_LENGTH) message = make(trimNames(offer, 3), trimNames(want, 3));
    if (message.length > MAX_MESSAGE_LENGTH) message = make(offer.slice(0, 2), want.slice(0, 2));
    if (message.length > MAX_MESSAGE_LENGTH) message = message.slice(0, MAX_MESSAGE_LENGTH - 1) + '…';
    return message;
  }

  function copyText(text, okMessage) {
    function done() { announce(okMessage); }
    function fallback() { legacyCopy(text, done, function () { announce('Не удалось скопировать — выдели текст вручную: ' + text); }); }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
      return;
    }
    fallback();
  }

  function legacyCopy(text, done, fail) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    document.body.removeChild(area);
    if (ok) done(); else fail();
  }

  /* ---------- события ---------------------------------------------------- */

  function bind() {
    // Пикер: поиск, категории, сортировка, модификаторы.
    els.pickerSearch.addEventListener('input', function () {
      state.picker.query = els.pickerSearch.value;
      state.picker.limit = PICKER_PAGE;
      renderPicker();
    });

    els.pickerFilters.addEventListener('click', function (event) {
      var chip = event.target.closest('.wfl-chip');
      if (!chip) return;
      state.picker.category = chip.getAttribute('data-cat');
      state.picker.limit = PICKER_PAGE;
      Array.prototype.forEach.call(els.pickerFilters.querySelectorAll('.wfl-chip'), function (node) {
        node.classList.toggle('is-active', node === chip);
      });
      renderPicker();
    });

    els.pickerSort.addEventListener('change', function () {
      state.picker.sort = els.pickerSort.value;
      state.picker.limit = PICKER_PAGE;
      renderPicker();
    });

    els.pickerMods.addEventListener('click', function (event) {
      var mod = event.target.closest('.wfl-mod');
      if (!mod) return;
      if (mod.hasAttribute('data-variant')) {
        state.picker.variant = mod.getAttribute('data-variant');
        Array.prototype.forEach.call(els.pickerMods.querySelectorAll('[data-variant]'), function (node) {
          node.classList.toggle('is-active', node === mod);
        });
      } else if (mod.hasAttribute('data-potion')) {
        state.picker.potion = mod.getAttribute('data-potion');
        Array.prototype.forEach.call(els.pickerMods.querySelectorAll('[data-potion]'), function (node) {
          node.classList.toggle('is-active', node === mod);
        });
      }
      renderPicker();
    });

    els.pickerGrid.addEventListener('click', function (event) {
      var card = event.target.closest('.wfl-card');
      if (!card) return;
      var item = findItem(card.getAttribute('data-id'));
      if (!item) return;
      if (addItem(item, state.picker.side, state.picker.variant, state.picker.potion)) {
        renderVerdict();
        card.classList.add('is-added');
        setTimeout(function () { card.classList.remove('is-added'); }, 420);
      }
    });

    els.pickerMore.addEventListener('click', function () {
      state.picker.limit += 120;
      renderPicker();
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-close-picker]'), function (node) {
      node.addEventListener('click', closePicker);
    });

    // Верхняя панель: единицы.
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-unit'), function (btn) {
      btn.addEventListener('click', function () {
        state.mode = btn.getAttribute('data-mode');
        Array.prototype.forEach.call(document.querySelectorAll('.wfl-unit'), function (node) {
          node.classList.toggle('is-active', node === btn);
        });
        renderVerdict();
        renderPicker();
      });
    });

    // Слоты: удаление, модификаторы, клик по пустому слоту.
    ['offer', 'receive'].forEach(function (side) {
      els.slots[side].addEventListener('click', function (event) {
        var slot = event.target.closest('.wfl-slot');
        if (!slot) return;
        var index = Number(slot.getAttribute('data-index'));

        if (event.target.closest('[data-remove]')) {
          removeItemAt(side, index);
          return;
        }
        var variantBtn = event.target.closest('[data-variant]');
        if (variantBtn) {
          state.sides[side][index].variant = variantBtn.getAttribute('data-variant');
          renderVerdict();
          return;
        }
        var potionBtn = event.target.closest('[data-potion]');
        if (potionBtn) {
          state.sides[side][index].potion = potionBtn.getAttribute('data-potion');
          renderVerdict();
          return;
        }
        if (slot.classList.contains('wfl-slot--empty')) {
          openPicker(side);
        }
      });

      document.querySelector('[data-clear="' + side + '"]').addEventListener('click', function () {
        clearSide(side);
      });
      document.querySelector('[data-add="' + side + '"]').addEventListener('click', function () {
        openPicker(side);
      });
    });

    els.swap.addEventListener('click', swapSides);

    document.getElementById('copy-ru').addEventListener('click', function () {
      copyText(buildMessage('ru'), 'Строка сделки скопирована — вставляй в трейд-чат.');
    });
    document.getElementById('copy-en').addEventListener('click', function () {
      copyText(buildMessage('en'), 'English trade line copied.');
    });
    document.getElementById('reset-all').addEventListener('click', resetAll);

    // Esc закрывает пикер, «/» открывает его сразу.
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.picker.open) {
        closePicker();
        return;
      }
      if (event.key === '/' && !state.picker.open) {
        event.preventDefault();
        openPicker(state.target);
      }
    });
  }

  function init() {
    els = {
      modal: document.getElementById('picker'),
      pickerSearch: document.getElementById('picker-search'),
      pickerCount: document.getElementById('picker-count'),
      pickerFilters: document.getElementById('picker-filters'),
      pickerSort: document.getElementById('picker-sort'),
      pickerMods: document.getElementById('picker-mods'),
      pickerGrid: document.getElementById('picker-grid'),
      pickerEmpty: document.getElementById('picker-empty'),
      pickerMore: document.getElementById('picker-more'),
      pickerTitle: document.getElementById('picker-title'),
      verdictBadge: document.getElementById('verdict-badge'),
      verdictLabel: document.getElementById('verdict-label'),
      verdictHint: document.getElementById('verdict-hint'),
      scaleMarker: document.getElementById('scale-marker'),
      topYou: document.getElementById('top-you'),
      topThem: document.getElementById('top-them'),
      topYouUnit: document.getElementById('top-you-unit'),
      topThemUnit: document.getElementById('top-them-unit'),
      topDiff: document.getElementById('top-diff'),
      topDiffPct: document.getElementById('top-diff-pct'),
      swap: document.getElementById('swap-btn'),
      copyStatus: document.getElementById('copy-status'),
      slots: {
        offer: document.querySelector('[data-slots="offer"]'),
        receive: document.querySelector('[data-slots="receive"]')
      },
      sum: {
        offer: document.querySelector('[data-sum="offer"]'),
        receive: document.querySelector('[data-sum="receive"]')
      },
      unit: {
        offer: document.querySelector('[data-unit-sum="offer"]'),
        receive: document.querySelector('[data-unit-sum="receive"]')
      }
    };

    if (!ITEMS.length) {
      els.pickerGrid.innerHTML = '<p class="wfl-picker-empty">База предметов не загрузилась. Обнови страницу (Ctrl+F5).</p>';
      return;
    }

    renderPickerFilters();
    bind();
    renderVerdict();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Небольшой публичный API — удобно для отладки из консоли браузера.
  window.VoxlyWFL = {
    addItem: function (name, side, variant, potion) {
      var wanted = normalizeText(name);
      var item = ITEMS.filter(function (row) {
        return normalizeText(row.name) === wanted || (row.ru || []).some(function (alias) {
          return normalizeText(alias) === wanted;
        });
      })[0];
      if (!item) return false;
      var ok = addItem(item, side || 'offer', variant || 'regular', potion || 'noPot');
      if (ok) renderVerdict();
      return ok;
    },
    setMode: function (mode) {
      if (['frost', 'ridepot', 'baseless'].indexOf(mode) >= 0) {
        state.mode = mode;
        Array.prototype.forEach.call(document.querySelectorAll('.wfl-unit'), function (node) {
          node.classList.toggle('is-active', node.getAttribute('data-mode') === mode);
        });
        renderVerdict();
      }
    },
    getState: function () {
      return { mode: state.mode, sides: state.sides, result: evaluate() };
    },
    buildMessage: buildMessage,
    units: { frost: UNIT_FROST, ride: UNIT_RIDE, fly: UNIT_FLY, flyDelta: FLY_DELTA },
    itemsCount: ITEMS.length
  };
})();
