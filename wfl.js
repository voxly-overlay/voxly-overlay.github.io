'use strict';

/* ============================================================================
 * Voxly — WFL-калькулятор для сайта.
 * Логика расчёта повторяет client/renderer/wfl-core.js один в один:
 *   v[regular|neon|mega][noPot|r|f|fr] -> points (Frost Dragon FR = 1.0);
 *   единицы frost = points / frostPoints, ridepot = points / ridePotPoints,
 *   baseless = points × 100 (целые очки AMVGG).
 * База: window.VOXLY_ITEMS_DB (site/items-data.js).
 * ========================================================================== */

(function () {
  var SLOT_LIMIT = 18;
  var FAIR_THRESHOLD = 2;
  var BIG_THRESHOLD = 15;
  var BASELESS_MULTIPLIER = 100;
  var MAX_MESSAGE_LENGTH = 200;

  var VARIANTS = ['regular', 'neon', 'mega'];
  var POTIONS = ['noPot', 'r', 'f', 'fr'];

  var DB = window.VOXLY_ITEMS_DB || { items: [], frost: 1, ride: 0.007, fly: 0.0263 };
  var ITEMS = Array.isArray(DB.items) ? DB.items : [];

  var UNIT_FROST = DB.frost > 0 ? DB.frost : 1;
  var UNIT_RIDE = DB.ride > 0 ? DB.ride : 0.007;
  var UNIT_FLY = DB.fly > 0 ? DB.fly : 0.0263;
  // Fly добавляет к цене зелья разницу Fly Potion − Ride Potion (данные базы).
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
    query: '',
    category: 'all',
    target: 'offer',
    resultLimit: 48,
    sides: { offer: [], receive: [] }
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

    out.sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      return itemValue(b.item, 'regular', 'fr') - itemValue(a.item, 'regular', 'fr');
    });

    return out.map(function (row) { return row.item; });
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

  /* ---------- отрисовка -------------------------------------------------- */

  function hasPotionData(item) {
    return item && item.v && item.v.regular;
  }

  function renderFilters() {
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
    els.filters.innerHTML = html;
  }

  function renderResults() {
    var found = searchItems(state.query, state.category);
    var shown = found.slice(0, state.resultLimit);

    if (els.count) {
      els.count.textContent = state.query || state.category !== 'all'
        ? 'найдено: ' + found.length
        : ITEMS.length + ' предметов';
    }

    els.results.innerHTML = shown.map(function (item) {
      var value = formatModeValue(modeValue(itemValue(item, 'regular', 'fr'), state.mode), state.mode);
      var demand = DEMAND_LABELS[item.d] ? '<span class="wfl-row__demand wfl-row__demand--' + String(item.d).toLowerCase() + '">' + escapeHtml(DEMAND_LABELS[item.d]) + '</span>' : '';
      return '<button type="button" class="wfl-row" role="option" data-id="' + escapeHtml(item.id) + '" title="' + escapeHtml(item.name) + '">' +
        '<span class="wfl-row__name">' + escapeHtml(item.name) + '</span>' +
        '<span class="wfl-row__alias">' + escapeHtml((item.ru && item.ru[0]) || '') + '</span>' +
        demand +
        '<span class="wfl-row__value">' + escapeHtml(value) + '</span>' +
        '</button>';
    }).join('');

    if (els.more) {
      var rest = found.length - shown.length;
      els.more.hidden = rest <= 0;
      if (rest > 0) els.more.textContent = 'Показать ещё ' + Math.min(rest, 200) + ' из ' + rest;
    }

    els.empty.hidden = found.length > 0;
  }

  function renderSlot(entry, side, index) {
    var item = entry.item;
    var isPet = item.category === 'pet';
    var value = formatModeValue(modeValue(entryPoints(entry), state.mode), state.mode);
    var html = '<div class="wfl-slot" data-slotside="' + side + '" data-index="' + index + '">' +
      '<div class="wfl-slot__top">' +
        '<span class="wfl-slot__name" title="' + escapeHtml(item.name) + '">' + escapeHtml(displayName(item, entry.variant, entry.potion)) + '</span>' +
        '<button type="button" class="wfl-slot__remove" data-remove="' + index + '" aria-label="Убрать ' + escapeHtml(item.name) + '">×</button>' +
      '</div>';

    if (isPet) {
      html += '<div class="wfl-slot__row" role="group" aria-label="Тип пета">' +
        ['regular', 'neon', 'mega'].map(function (v) {
          var short = v === 'regular' ? 'Normal' : v === 'neon' ? 'N' : 'M';
          return '<button type="button" class="wfl-mini' + (entry.variant === v ? ' is-active' : '') + '" data-variant="' + v + '">' + short + '</button>';
        }).join('') +
      '</div>' +
      '<div class="wfl-slot__row" role="group" aria-label="Зелья">' +
        ['noPot', 'r', 'f', 'fr'].map(function (p) {
          var short = p === 'noPot' ? '—' : p === 'r' ? 'R' : p === 'f' ? 'F' : 'FR';
          var title = p === 'noPot' ? 'Без зелий' : p === 'r' ? 'Ride' : p === 'f' ? 'Fly' : 'Fly + Ride';
          return '<button type="button" class="wfl-mini' + (entry.potion === p ? ' is-active' : '') + '" data-potion="' + p + '" title="' + title + '">' + short + '</button>';
        }).join('') +
      '</div>';
    }

    html += '<span class="wfl-slot__value">' + escapeHtml(value) + '</span></div>';
    return html;
  }

  function renderSide(side) {
    var entries = state.sides[side];
    var container = els.slots[side];
    var html = '';

    for (var i = 0; i < SLOT_LIMIT; i += 1) {
      if (i < entries.length) {
        html += renderSlot(entries[i], side, i);
      } else {
        html += '<div class="wfl-slot wfl-slot--empty"><span>+</span></div>';
      }
    }
    container.innerHTML = html;

    var counter = document.querySelector('[data-side="' + side + '"] [data-slots]');
    if (counter) counter.textContent = entries.length + '/' + SLOT_LIMIT;

    var sum = els.sum[side];
    if (sum) sum.textContent = formatModeValue(modeValue(sidePoints(side), state.mode), state.mode);
    var unit = els.unit[side];
    if (unit) unit.textContent = unitLabel(state.mode);
  }

  function renderVerdict() {
    var result = evaluate();
    var badge = els.verdictLabel;
    var hint = els.verdictHint;

    var texts = {
      'BIG WIN': 'Ты получаешь заметно больше — отличная сделка.',
      WIN: 'Ты в плюсе, но не космически: сделка выгодная.',
      FAIR: 'Стороны почти равны — классический fair trade.',
      LOSE: 'Ты немного отдаёшь больше. Можно торговаться.',
      'BIG LOSE': 'Сильный перевес в минус — так лучше не менять.'
    };

    if (result.empty) {
      badge.textContent = 'FAIR';
      hint.textContent = 'Добавь предметы с обеих сторон, чтобы увидеть оценку.';
    } else if (result.single) {
      badge.textContent = 'FAIR';
      hint.textContent = 'Предметы есть только на одной стороне — добавь вторую сторону.';
    } else {
      badge.textContent = result.verdict;
      hint.textContent = texts[result.verdict];
    }

    els.verdict.setAttribute('data-verdict', badge.textContent);

    var unit = unitLabel(state.mode);
    els.sumOffer.textContent = formatModeValue(modeValue(result.give, state.mode), state.mode) + ' ' + unit;
    els.sumReceive.textContent = formatModeValue(modeValue(result.receive, state.mode), state.mode) + ' ' + unit;

    var diff = modeValue(result.receive, state.mode) - modeValue(result.give, state.mode);
    var diffText = formatModeValue(Math.abs(diff), state.mode);
    els.diff.textContent = (diff > 0 ? '+' : diff < 0 ? '−' : '') + diffText + ' ' + unit;
    els.diffPercent.textContent = (result.percent > 0 ? '+' : result.percent < 0 ? '−' : '') +
      Math.abs(result.percent).toFixed(1) + '%';

    var clamped = Math.max(-100, Math.min(100, result.empty || result.single ? 0 : result.percent));
    els.scaleMarker.style.left = (50 + clamped / 2) + '%';

    renderSide('offer');
    renderSide('receive');
    renderResults();
  }

  /* ---------- действия --------------------------------------------------- */

  function findItem(id) {
    for (var i = 0; i < ITEMS.length; i += 1) {
      if (String(ITEMS[i].id) === String(id)) return ITEMS[i];
    }
    return null;
  }

  function addItem(item, side, variant, potion) {
    var list = state.sides[side];
    if (list.length >= SLOT_LIMIT) {
      announce(side === 'offer' ? 'В «Ты отдаёшь» уже 18 слотов — как в трейд-окне.' : 'В «Ты получаешь» уже 18 слотов — как в трейд-окне.');
      return false;
    }
    var isPet = item.category === 'pet';
    list.push({
      item: item,
      variant: isPet && VARIANTS.indexOf(variant) >= 0 ? variant : 'regular',
      potion: isPet && POTIONS.indexOf(potion) >= 0 ? potion : (isPet ? 'noPot' : 'fr')
    });
    return true;
  }

  function removeItemAt(side, index) {
    if (!state.sides[side][index]) return;
    state.sides[side].splice(index, 1);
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
    announce('Стороны поменяны местами.');
  }

  function resetAll() {
    state.sides.offer = [];
    state.sides.receive = [];
    state.query = '';
    state.category = 'all';
    state.target = 'offer';
    state.mode = 'frost';
    els.search.value = '';
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-chip'), function (chip) {
      chip.classList.toggle('is-active', chip.getAttribute('data-cat') === 'all');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-side-pick__btn'), function (node) {
      node.classList.toggle('is-active', node.getAttribute('data-target') === 'offer');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.wfl-modes__btn'), function (node) {
      node.classList.toggle('is-active', node.getAttribute('data-mode') === 'frost');
    });
    document.querySelectorAll('.wfl-side').forEach(function (side) {
      side.classList.toggle('is-target', side.getAttribute('data-side') === 'offer');
    });
    renderVerdict();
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
    els.search.addEventListener('input', function () {
      state.query = els.search.value;
      state.resultLimit = 48;
      renderResults();
    });

    els.filters.addEventListener('click', function (event) {
      var chip = event.target.closest('.wfl-chip');
      if (!chip) return;
      state.category = chip.getAttribute('data-cat');
      state.resultLimit = 48;
      Array.prototype.forEach.call(els.filters.querySelectorAll('.wfl-chip'), function (node) {
        node.classList.toggle('is-active', node === chip);
      });
      renderResults();
    });

    els.results.addEventListener('click', function (event) {
      var row = event.target.closest('.wfl-row');
      if (!row) return;
      var item = findItem(row.getAttribute('data-id'));
      if (!item) return;
      if (addItem(item, state.target, 'regular', item.category === 'pet' ? 'noPot' : 'fr')) {
        renderVerdict();
        announce(item.name + ' → ' + (state.target === 'offer' ? 'Ты отдаёшь' : 'Ты получаешь'));
        row.classList.add('is-added');
        setTimeout(function () { row.classList.remove('is-added'); }, 420);
      }
    });

    els.more.addEventListener('click', function () {
      state.resultLimit += 200;
      renderResults();
    });

    Array.prototype.forEach.call(document.querySelectorAll('.wfl-side-pick__btn'), function (btn) {
      btn.addEventListener('click', function () {
        state.target = btn.getAttribute('data-target');
        Array.prototype.forEach.call(document.querySelectorAll('.wfl-side-pick__btn'), function (node) {
          node.classList.toggle('is-active', node === btn);
        });
        document.querySelectorAll('.wfl-side').forEach(function (side) {
          side.classList.toggle('is-target', side.getAttribute('data-side') === state.target);
        });
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.wfl-modes__btn'), function (btn) {
      btn.addEventListener('click', function () {
        state.mode = btn.getAttribute('data-mode');
        Array.prototype.forEach.call(document.querySelectorAll('.wfl-modes__btn'), function (node) {
          node.classList.toggle('is-active', node === btn);
        });
        renderVerdict();
      });
    });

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
          state.target = side;
          Array.prototype.forEach.call(document.querySelectorAll('.wfl-side-pick__btn'), function (node) {
            node.classList.toggle('is-active', node.getAttribute('data-target') === side);
          });
          els.search.focus();
          els.search.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });

      document.querySelector('[data-clear="' + side + '"]').addEventListener('click', function () {
        clearSide(side);
      });
    });

    els.swap.addEventListener('click', swapSides);
    document.getElementById('wfl-copy').addEventListener('click', function () {
      copyText(buildMessage('ru'), 'Строка сделки скопирована — вставляй в трейд-чат.');
    });
    document.getElementById('wfl-copy-en').addEventListener('click', function () {
      copyText(buildMessage('en'), 'English trade line copied.');
    });
    document.getElementById('wfl-reset').addEventListener('click', resetAll);

    // Закрытие поиска по Esc и быстрый фокус по «/».
    document.addEventListener('keydown', function (event) {
      if (event.key === '/' && document.activeElement !== els.search) {
        event.preventDefault();
        els.search.focus();
      }
    });
  }

  function init() {
    els = {
      search: document.getElementById('wfl-search'),
      count: document.getElementById('wfl-search-count'),
      filters: document.getElementById('wfl-filters'),
      results: document.getElementById('wfl-results'),
      more: document.getElementById('wfl-more'),
      empty: document.getElementById('wfl-empty'),
      verdict: document.getElementById('wfl-verdict'),
      verdictLabel: document.getElementById('wfl-verdict-label'),
      verdictHint: document.getElementById('wfl-verdict-hint'),
      scaleMarker: document.getElementById('wfl-scale-marker'),
      diff: document.getElementById('wfl-diff'),
      diffPercent: document.getElementById('wfl-diff-percent'),
      sumOffer: document.getElementById('wfl-sum-offer'),
      sumReceive: document.getElementById('wfl-sum-receive'),
      swap: document.getElementById('wfl-swap'),
      copyStatus: document.getElementById('wfl-copy-status'),
      slots: {
        offer: document.querySelector('[data-slots-for="offer"]'),
        receive: document.querySelector('[data-slots-for="receive"]')
      },
      sum: {
        offer: document.querySelector('[data-sum-for="offer"]'),
        receive: document.querySelector('[data-sum-for="receive"]')
      },
      unit: {
        offer: document.querySelector('[data-unit-for="offer"]'),
        receive: document.querySelector('[data-unit-for="receive"]')
      }
    };

    if (!ITEMS.length) {
      els.results.innerHTML = '<p class="wfl-empty">База предметов не загрузилась. Обнови страницу (Ctrl+F5).</p>';
      return;
    }

    renderFilters();
    bind();
    renderVerdict();
    document.querySelectorAll('.wfl-side').forEach(function (side) {
      side.classList.toggle('is-target', side.getAttribute('data-side') === state.target);
    });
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
        Array.prototype.forEach.call(document.querySelectorAll('.wfl-modes__btn'), function (node) {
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
