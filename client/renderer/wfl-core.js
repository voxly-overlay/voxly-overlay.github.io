'use strict';

// ============================================================================
// WFL trade calculator — pure logic shared by the Electron renderer and tests.
// Value database format:
//   item.values[variant][potion] -> number (points)
//   variant: regular | neon | mega
//   potion:  noPot | r | f | fr
// ============================================================================

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WFL = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const VARIANTS = ['regular', 'neon', 'mega'];
  const POTIONS = ['noPot', 'r', 'f', 'fr'];
  const FAIR_THRESHOLD = 2; // percent
  const BIG_THRESHOLD = 15; // percent
  const MAX_MESSAGE_LENGTH = 200;

  // ==========================================================================
  // 0.8.6: единицы ценности (как переключатель Value Mode на AMVGG).
  //   frost    — валюта Frost Dragon: points / frostValue (1.0 = FR Frost);
  //   ridepot  — валюта Ride-A-Pet Potion: points / ridePotionValue;
  //   baseless — исходные очки AMVGG (× 100), без деления на Frost/Ride Pot.
  // Второй аргумент — resolve(items, kinds) -> number; на клиенте это база
  // WFL, в тестах — простой объект-индекс.
  // ==========================================================================
  const VALUE_MODES = ['frost', 'ridepot', 'baseless'];
  const BASELESS_MULTIPLIER = 100;
  const DEFAULT_FROST_VALUE = 1; // Frost Dragon regular FR = 1.0 на шкале AMVGG
  const DEFAULT_RIDE_POTION_VALUE = 0.007; // Ride-A-Pet Potion из adoptme-values.json
  const FROST_ITEM_KINDS = [['name', 'frost dragon']];
  const RIDE_POTION_ITEM_KINDS = [['name', 'ride-a-pet potion'], ['name', 'ride potion']];

  function normalizeMode(mode) {
    const key = String(mode || '').toLowerCase();
    return VALUE_MODES.includes(key) ? key : 'frost';
  }

  function namesOf(item) {
    const names = [];
    if (item && item.name) names.push(String(item.name).toLowerCase());
    if (item && Array.isArray(item.ruNames)) {
      for (const alias of item.ruNames) names.push(String(alias || '').toLowerCase());
    }
    return names;
  }

  function listOf(items) {
    if (Array.isArray(items)) return items;
    if (items && Array.isArray(items.items)) return items.items;
    if (items && typeof items.values === 'function') return Array.from(items.values());
    return [];
  }

  // Ищет предмет по точным именам (EN) / ID; сравнение без регистра.
  function findByKinds(items, kinds, getter) {
    const list = listOf(items);
    for (const [kind, expected] of kinds) {
      if (kind === 'id') {
        const hit = list.find((item) => item && String(item.id) === expected);
        if (hit) return getter(hit);
        continue;
      }
      const target = String(expected).toLowerCase();
      const hit = list.find((item) => namesOf(item).includes(target));
      if (hit) return getter(hit);
    }
    return 0;
  }

  function frostValueOf(items) {
    const value = findByKinds(items, FROST_ITEM_KINDS, (item) => itemValue(item, 'regular', 'fr'));
    return value > 0 ? value : DEFAULT_FROST_VALUE;
  }

  function ridePotionValueOf(items) {
    const value = findByKinds(items, RIDE_POTION_ITEM_KINDS, (item) => itemValue(item, 'regular', 'fr'));
    return value > 0 ? value : DEFAULT_RIDE_POTION_VALUE;
  }

  function factorFor(mode, items) {
    const key = normalizeMode(mode);
    if (key === 'frost') return frostValueOf(items);
    if (key === 'ridepot') return ridePotionValueOf(items);
    return 1 / BASELESS_MULTIPLIER;
  }

  // AMVGG Baseless показывает целые очки: 0.0901 -> 9, 1.25 -> 125.
  function baselessValue(points) {
    return Math.round((Number(points) || 0) * BASELESS_MULTIPLIER);
  }

  function modeValue(points, mode, items) {
    const n = Number(points) || 0;
    if (normalizeMode(mode) === 'baseless') return baselessValue(n);
    return round4(n / factorFor(mode, items));
  }

  // Отображение: Frost до 4 знаков (без хвостовых нулей), Ride Pot 2 знака,
  // Baseless — целые очки.
  function formatModeValue(value, mode) {
    const key = normalizeMode(mode);
    const n = Number(value) || 0;
    if (key === 'baseless') return String(Math.round(n));
    if (key === 'ridepot') return (Math.round(n * 100) / 100).toFixed(2);
    return String(round4(n));
  }

  function modeUnitLabel(mode) {
    const key = normalizeMode(mode);
    if (key === 'ridepot') return 'Ride Pot';
    if (key === 'baseless') return 'Baseless';
    return 'Frost';
  }

  function round4(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 10000) / 10000;
  }

  function formatValue(value) {
    // Up to 4 decimal places, trailing zeros removed: 0.0901, 1.25, 0.005, 1.
    return String(round4(value));
  }

  function itemValue(item, variant, potion) {
    if (!item || !item.values) return 0;
    const variantKey = VARIANTS.includes(variant) ? variant : 'regular';
    let bucket = item.values[variantKey];
    if (!bucket) bucket = item.values.regular;
    if (!bucket) return 0;

    let value = bucket[potion];
    if (value == null) value = bucket.fr;
    if (value == null) value = bucket.noPot;
    if (value == null && item.values.regular) value = item.values.regular.fr;
    return Number(value) || 0;
  }

  function entryValue(entry, itemIndex) {
    if (!entry) return 0;
    const item = entry.item || (itemIndex && typeof itemIndex.get === 'function'
      ? itemIndex.get(entry.itemId)
      : itemIndex && itemIndex[entry.itemId]);
    return itemValue(item, entry.variant, entry.potion);
  }

  function sumEntries(entries, itemIndex) {
    return round4((entries || []).reduce((total, entry) => total + entryValue(entry, itemIndex), 0));
  }

  // Percent deviation relative to the larger side of the trade. Range: -100..+100.
  function diffPercentFor(give, receive) {
    const left = Number(give) || 0;
    const right = Number(receive) || 0;
    const base = Math.max(left, right);
    if (base <= 0) return 0;
    return ((right - left) / base) * 100;
  }

  function verdictFor(diffPercent) {
    const p = Number(diffPercent) || 0;
    if (p > BIG_THRESHOLD) return 'BIG WIN';
    if (p > FAIR_THRESHOLD) return 'WIN';
    if (p >= -FAIR_THRESHOLD) return 'FAIR';
    if (p >= -BIG_THRESHOLD) return 'LOSE';
    return 'BIG LOSE';
  }

  function evaluate(offerEntries, wantEntries, itemIndex) {
    const give = sumEntries(offerEntries, itemIndex);
    const receive = sumEntries(wantEntries, itemIndex);
    const diff = round4(receive - give);
    const diffPercent = round4(diffPercentFor(give, receive));
    return { give, receive, diff, diffPercent, verdict: verdictFor(diffPercent) };
  }

  function tagFor(variant, potion) {
    const variantTag = variant === 'neon' ? 'N' : variant === 'mega' ? 'M' : '';
    const potionTag = potion === 'fr' ? 'FR' : potion === 'f' ? 'F' : potion === 'r' ? 'R' : '';
    return `${variantTag}${potionTag}`;
  }

  function displayName(item, variant, potion) {
    if (!item) return '';
    if (item.category !== 'pet') return item.name;
    const tag = tagFor(variant, potion);
    return tag ? `${tag} ${item.name}` : item.name;
  }

  function normalizeSearchText(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function searchItems(items, query, limit = 30) {
    const q = normalizeSearchText(query);
    const list = Array.isArray(items) ? items : [];
    const scored = [];

    for (const item of list) {
      if (!item || !item.name) continue;
      const name = normalizeSearchText(item.name);
      const aliases = (item.ruNames || []).map(normalizeSearchText);

      if (!q) {
        scored.push({ item, score: 0 });
        continue;
      }

      let score = -1;
      if (name === q || aliases.includes(q)) score = 0;
      else if (name.startsWith(q)) score = 1;
      else if (aliases.some((alias) => alias.startsWith(q))) score = 2;
      else if (name.includes(q)) score = 3;
      else if (aliases.some((alias) => alias.includes(q))) score = 4;
      if (score >= 0) scored.push({ item, score });
    }

    scored.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return itemValue(b.item, 'regular', 'fr') - itemValue(a.item, 'regular', 'fr');
    });

    return scored.slice(0, limit).map((entry) => entry.item);
  }

  function trimNames(names, max) {
    if (names.length <= max) return names;
    const rest = names.length - max;
    return [...names.slice(0, max), `+${rest}`];
  }

  function buildTradeMessage(offerNames, wantNames, verdictLabel) {
    const offer = (offerNames || []).filter(Boolean);
    const want = (wantNames || []).filter(Boolean);
    const verdict = verdictLabel || 'FAIR';

    const make = (offerList, wantList) => (
      `WFL: Отдаю [${offerList.join(' + ')}] -> Мне дают [${wantList.join(' + ')}] ` +
      `(Оценка: ${verdict}) — как вам трейд?`
    );

    let message = make(offer, want);
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = make(trimNames(offer, 3), trimNames(want, 3));
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = `WFL: Отдаю [${offer.slice(0, 2).join(' + ') || '—'}] -> Мне дают [${want.slice(0, 2).join(' + ') || '—'}] (Оценка: ${verdict}) — как вам трейд?`;
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = message.slice(0, MAX_MESSAGE_LENGTH - 1) + '…';
    }
    return message;
  }

  return {
    VARIANTS,
    POTIONS,
    FAIR_THRESHOLD,
    BIG_THRESHOLD,
    MAX_MESSAGE_LENGTH,
    round4,
    formatValue,
    itemValue,
    entryValue,
    sumEntries,
    diffPercentFor,
    verdictFor,
    evaluate,
    tagFor,
    displayName,
    normalizeSearchText,
    searchItems,
    buildTradeMessage,
    VALUE_MODES,
    BASELESS_MULTIPLIER,
    DEFAULT_FROST_VALUE,
    DEFAULT_RIDE_POTION_VALUE,
    normalizeMode,
    frostValueOf,
    ridePotionValueOf,
    factorFor,
    baselessValue,
    modeValue,
    formatModeValue,
    modeUnitLabel
  };
});
