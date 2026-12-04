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
  // 0.9.29: лимит стороны сделки = одна сетка трейда Adopt Me! (3×3 = 9).
  // Было 18: авто-сканер читает ровно 9 слотов сетки, поэтому 10-й предмет
  // можно было добавить только вручную, и калькулятор расходился с окном.
  const MAX_SLOTS = 9;

  // ==========================================================================
  // 0.8.6: единицы ценности (как переключатель Value Mode на AMVGG).
  //   baseless — канонические очки AMVGG: именно их отдаёт парсер (Crystal Egg
  //              0.0004, Ride-A-Pet Potion 0.007, Frost Dragon 1.775);
  //   frost    — baseless / 1.775 (Frost Dragon = 1.0, Ride Pot = 0.0039);
  //   ridepot  — baseless / 0.007 (Ride Pot = 1.00, 18х Crystal Egg = 1.0286).
  // Формулы повторяют amvgg.com: там Frost и Ride Pot — не деление одной шкалы
  // на две константы разных единиц, а два фиксированных делителя от Baseless.
  // Второй аргумент — resolve(items, kinds) -> number; на клиенте это база
  // WFL, в тестах — простой объект-индекс.
  // ==========================================================================
  const VALUE_MODES = ['frost', 'ridepot', 'baseless'];
  // 0.9.41: константы ровно из модуля 5558 бандла amvgg.com.
  //   Frost    = Baseless / 1.8   (Frost Dragon regular 1.8 -> 1.0)
  //   Ride Pot = Baseless * 143   (шаг 0.05 при |t| >= 0.025)
  // База Voxly хранит Baseless — ту же шкалу, что отдаёт amvgg.
  const AMVGG_FROST_DIVISOR = 1.8;
  const AMVGG_RIDE_POT_FACTOR = 143;
  const BASELESS_PER_FROST = AMVGG_FROST_DIVISOR;
  const DEFAULT_FROST_VALUE = BASELESS_PER_FROST;
  const DEFAULT_RIDE_POTION_VALUE = 0.007; // Ride-A-Pet Potion на amvgg (Baseless)
  const FROST_ITEM_KINDS = [['name', 'frost dragon']];
  // 0.9.1: дороже всех прочих кандидатов `Ride-A-Pet Potion` — единственный
  // канонический предмет amvgg; устаревший «Ride Potion» (0.0158) не должен
  // перебивать его по имени.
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
    return 1 / BASELESS_PER_FROST;
  }

  // 0.9.2: Baseless — обратный пересчёт Frost → Baseless (× 1.775), как на amvgg.
  // В 0.9.1 множитель был равен 1, поэтому режим Baseless показывал те же цифры,
  // что и Frost (18 × Crystal Egg давал 0.0041 вместо 0.0072).
  function baselessValue(points) {
    // Точка уже в Baseless: режим Baseless показывает её как есть.
    return round6(Number(points) || 0);
  }

  // modeValue возвращает уже пересчитанное ЧИСЛО в выбранной шкале
  // (Ride Pot: Baseless × 143, Frost: Baseless / 1.8, Baseless: как есть).
  function modeValue(points, mode) {
    const n = Number(points) || 0;
    const key = normalizeMode(mode);
    if (key === 'baseless') return baselessValue(n);
    if (key === 'ridepot') return n * AMVGG_RIDE_POT_FACTOR;
    return n / AMVGG_FROST_DIVISOR;
  }

  // formatBaselessValue — отображение для значения, уже приведённого к шкале.
  function formatScaledValue(scaled, mode) {
    const key = normalizeMode(mode);
    const t = Number(scaled) || 0;
    if (key === 'baseless') return String(round6(t));
    const a = Math.abs(t);
    if (key === 'ridepot') {
      if (a > 0 && a < 0.025) return trimZeros(t.toFixed(sigForTiny(a, 2)));
      return trimZeros((Math.round(20 * t) / 20).toFixed(2));
    }
    const places = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : a >= 0.1 ? 3 : sigForTiny(a, 4);
    return trimZeros(t.toFixed(places));
  }

  // Отображение — побитовый порт помощников d/c/u/N из модуля 5558 amvgg.com.
  function trimZeros(fixed) {
    return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
  }
  function sigForTiny(a, minPlaces) {
    return a === 0 ? minPlaces : Math.min(6, Math.max(minPlaces, Math.ceil(-Math.log10(a)) + 1));
  }
  // formatModeValue принимает BASELESS-значение и сразу отдаёт строку в нужной шкале.
  function formatModeValue(baseless, mode) {
    return formatScaledValue(modeValue(baseless, mode), mode);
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

  // 0.9.1: мелкие предметы на шкале AMVGG (Crystal Egg = 0.000225 Frost)
  // теряли точность при округлении до 4 знаков — разница 18х Egg vs Ride Pot
  // обнулялась. Считаем с 6 знаками, показываем без хвостовых нулей.
  function round6(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 1000000) / 1000000;
  }

  function formatValue(value) {
    // Up to 6 decimals, trailing zeros removed: 0.0901, 1.25, 0.000225, 1.
    return String(round6(value));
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

  // 0.9.1: стоимость строки сделки с учётом количества. Раньше 18х Crystal Egg
  // считалось как одна штука, из-за чего вердикт был «BIG WIN» вместо «LOSE».
  function entryValue(entry, itemIndex) {
    if (!entry) return 0;
    const item = entry.item || (itemIndex && typeof itemIndex.get === 'function'
      ? itemIndex.get(entry.itemId)
      : itemIndex && itemIndex[entry.itemId]);
    const unit = itemValue(item, entry.variant, entry.potion);
    const qty = Number(entry.qty != null ? entry.qty : entry.count);
    const factor = Number.isFinite(qty) && qty > 0 ? qty : 1;
    return round6(unit * factor);
  }

  function sumEntries(entries, itemIndex) {
    return round6((entries || []).reduce((total, entry) => total + entryValue(entry, itemIndex), 0));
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
    const diff = round6(receive - give);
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

  // ==========================================================================
  // 0.9.0: группировка одинаковых предметов (×N).
  //   Ключ группы — itemId + variant + potion: «6 × Crystal Egg FR» — одна
  //   строка с бейджем ×6 и суммарной стоимостью. Слоты считаются по
  //   вхождениям, не по группам: 6 × Crystal Egg = 6 из 18 слотов.
  // entries: [{ uid, itemId, variant, potion }, ...] (порядок добавления)
  // -> [{ key, uid, itemId, variant, potion, count, uids: [] }, ...]
  // ==========================================================================
  function groupKey(entry) {
    return `${entry.itemId}|${entry.variant || 'regular'}|${entry.potion || 'noPot'}`;
  }

  function groupEntries(entries) {
    const groups = [];
    const byKey = new Map();
    for (const entry of entries || []) {
      if (!entry) continue;
      const key = groupKey(entry);
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          uid: entry.uid,
          itemId: entry.itemId,
          variant: entry.variant,
          potion: entry.potion,
          count: 0,
          uids: [],
          entry
        };
        byKey.set(key, group);
        groups.push(group);
      }
      group.count += 1;
      group.uids.push(entry.uid);
    }
    return groups;
  }

  // Сколько слотов занято: каждая единица предмета — отдельный слот.
  function countSlots(entries) {
    return (entries || []).filter(Boolean).length;
  }

  function canAddSlot(entries, maxSlots = MAX_SLOTS) {
    return countSlots(entries) < maxSlots;
  }

  // Стоимость группы: цена единицы × count.
  // 0.9.1: entryValue больше не умножает на qty сам, поэтому здесь считаем от
  // единицы (unitValue), иначе группа ×6 умножалась бы дважды.
  function groupValue(group, itemIndex) {
    const unit = entryValue({ ...group, qty: 1, count: 1 }, itemIndex);
    const n = Number(group && group.count) || 1;
    return round6(unit * (n > 0 ? n : 1));
  }

  // «×6» для количества > 1, иначе ''.
  function quantityLabel(count) {
    const n = Number(count) || 0;
    return n > 1 ? `×${n}` : '';
  }

  // «Crystal Egg ×6»: имя с модификаторами и бейджем количества.
  function groupedName(name, count) {
    const base = String(name || '');
    const label = quantityLabel(count);
    return label ? `${base} ${label}` : base;
  }

  // ==========================================================================
  // 0.9.4: короткие имена зелий для чата/WFL-строки.
  //   Официальные «Fly-A-Pet Potion» / «Ride-A-Pet Potion» (они же канон в базе
  //   и источник иконок) в сообщении заменяются на «Fly Potion» / «Ride Potion».
  //   Поиск и иконки продолжают работать по обоим именам: в ruNames канона уже
  //   лежат алиасы `fly potion` / `ride potion` (server/valuesService.js).
  // ==========================================================================
  const SHORT_POTION_NAMES = new Map([
    ['fly-a-pet potion', 'Fly Potion'],
    ['ride-a-pet potion', 'Ride Potion']
  ]);

  function shortPotionName(name) {
    const raw = String(name || '');
    const hit = SHORT_POTION_NAMES.get(raw.toLowerCase());
    return hit || raw;
  }

  // Короткая форма для предмета: зелья — по короткому имени, петы — с тегом.
  function chatName(item, variant, potion) {
    if (item && item.category !== 'pet') return shortPotionName(item && item.name);
    return shortPotionName(displayName(item, variant, potion));
  }

  function buildTradeMessage(offerNames, wantNames) {
    const offer = (offerNames || []).filter(Boolean);
    const want = (wantNames || []).filter(Boolean);

    // 0.9.12: чистый формат без префикса:
    // «Отдаю MFR Giraffe → Мне дают Fly Potion».
    // Оценку (WIN/LOSE/FAIR) игрок видит в оверлее, в чат она не дублируется.
    // Старые сообщения с «WFL: …» продолжают парситься: префикс — обычный текст.
    const make = (offerList, wantList) => (
      `Отдаю ${offerList.join(' + ') || '—'} → Мне дают ${wantList.join(' + ') || '—'}`
    );

    let message = make(offer, want);
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = make(trimNames(offer, 3), trimNames(want, 3));
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = make(offer.slice(0, 2), want.slice(0, 2));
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
    MAX_SLOTS,
    round4,
    round6,
    formatValue,
    itemValue,
    entryValue,
    sumEntries,
    diffPercentFor,
    verdictFor,
    evaluate,
    tagFor,
    displayName,
    shortPotionName,
    chatName,
    normalizeSearchText,
    searchItems,
    buildTradeMessage,
    groupKey,
    groupEntries,
    countSlots,
    canAddSlot,
    groupValue,
    quantityLabel,
    groupedName,
    VALUE_MODES,
    BASELESS_PER_FROST,
    DEFAULT_FROST_VALUE,
    DEFAULT_RIDE_POTION_VALUE,
    normalizeMode,
    frostValueOf,
    ridePotionValueOf,
    factorFor,
    baselessValue,
    modeValue,
    formatModeValue,
    formatScaledValue,
    modeValue,
    modeUnitLabel
  };
});
