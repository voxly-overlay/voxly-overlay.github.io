'use strict';

// ============================================================================
// Adopt Me values service.
// Loads the built-in top-100 database immediately, then refreshes values from
// amvgg.com in the background every 30 minutes. Any network / markup error
// keeps the previous (or built-in) database intact — the server never crashes.
// ============================================================================

const fs = require('fs');
const path = require('path');
const https = require('https');
const { mergeRuNames, applyRuNames } = require('./ruNames');

const VALUES_PATH = path.join(__dirname, 'data', 'adoptme-values.json');
const BUILTIN_PATH = path.join(__dirname, 'data', 'adoptme-values.builtin.json');
const AMVGG_URL = 'https://amvgg.com/values/pets';
// 0.7.3: amvgg also publishes eggs, food/potions and gifts. Their pages use a
// flat `items` array (id, name, value) instead of the pets-specific records.
const AMVGG_EXTRA_PAGES = [
  { key: 'eggs', url: 'https://amvgg.com/values/eggs', category: 'egg' },
  { key: 'food', url: 'https://amvgg.com/values/food', category: 'food' },
  { key: 'gifts', url: 'https://amvgg.com/values/gifts', category: 'gift' },
  // 0.9.44: ещё шесть страниц amvgg. У них та же плоская форма
  // (id, name, value, demand) и тот же масштаб Baseless, поэтому отдельных
  // формул/коэффициентов не нужно — convertListItems работает как есть.
  { key: 'petwear', url: 'https://amvgg.com/values/petwear', category: 'petwear' },
  { key: 'strollers', url: 'https://amvgg.com/values/strollers', category: 'stroller' },
  { key: 'vehicles', url: 'https://amvgg.com/values/vehicles', category: 'vehicle' },
  { key: 'toys', url: 'https://amvgg.com/values/toys', category: 'toy' },
  { key: 'stickers', url: 'https://amvgg.com/values/stickers', category: 'sticker' },
  { key: 'houses', url: 'https://amvgg.com/values/houses', category: 'house' }
];
// 0.9.44: цены amvgg меняются несколько раз в день — обновляем каждые 30 минут.
// RETRY_MS оставлен прежним: при сетевой ошибке не долбим сайт, но и не ждём полчаса.
const REFRESH_MS = 30 * 60 * 1000;
const RETRY_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 25000;
const MAX_HTML_BYTES = 15 * 1024 * 1024;
// AMVGG publishes every page on the **Baseless** scale: Frost Dragon regular is
// 1.775 Baseless, Crystal Egg 0.0004, Ride-A-Pet Potion 0.007. The site's own
// calculator headline shows that 1.775 constant. The other two modes on amvgg
// are derived from Baseless with two fixed divisors:
//   Frost    = baseless / 1.775    (Frost Dragon -> 1.0, Ride Pot -> 0.0039)
//   Ride Pot = baseless / 0.007    (Ride Pot -> 1.0, 18x Crystal Egg -> 1.0286)
// Never rescale to arbitrary points: the client divides by the same constants.
const BASELESS_PER_FROST = 1.8;
const BASELESS_RIDE_POTION = 0.007; // Ride-A-Pet Potion на amvgg (Baseless)
const FROST_ANCHOR = 1;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// TIER_COEFFICIENTS from amvgg.com — convert Frost (fr) → No Pot (noPot) when amvgg lacks npRegularValue.
// Derived from amvgg tier ratios: NoPot = fr * coeff (coeff > 1 for regular pets, =1 for potions/eggs).
const TIER_COEFFICIENTS = {
  // Modifiers (suffixes in canonical name)
  'mega': 6.5,
  'neon': 2.2,
  // Categories / known groups
  'pet': 1.0,          // default: no adjustment
  'egg': 1.0,
  'potion': 1.0,
  'food': 1.0,
  'gift': 1.0,
  'stroller': 1.0,
  'toy': 1.0,
  'vehicle': 1.0,
  'pet wear': 1.0,
  'sticker': 1.0
};


let cache = null;
let refreshTimer = null;
let retryTimer = null;
let refreshInFlight = null;

function round4(value) {
  return Math.round(Number(value || 0) * 10000) / 10000;
}

// 0.9.1: 4 знака мало для мелких предметов — Crystal Egg на шкале amvgg это
// 0.0004 Baseless = 0.00022535 Frost, и округление до 0.0002 ломает разницу
// 18x Egg vs Ride Pot. Цены храним с 6 знаками, показываем красиво отдельно.
function round6(value) {
  return Math.round(Number(value || 0) * 1000000) / 1000000;
}

function parseNumber(value) {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function slugify(name) {
  return String(name).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function loadJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function validatePayload(payload) {
  if (!payload || !Array.isArray(payload.items) || payload.items.length < 10) {
    throw new Error('values payload must contain at least 10 items');
  }
  return payload;
}

function loadBuiltIn() {
  try {
    return validatePayload(loadJsonFile(BUILTIN_PATH));
  } catch (err) {
    // The main file may still be the original built-in database.
    return validatePayload(loadJsonFile(VALUES_PATH));
  }
}

/**
 * Полный русский поиск по базе Adopt Me (946 предметов, версия 0.7.8).
 *
 * 0.7.8: каждый предмет (петы, все яйца, зелья Ride-A-Pet/Fly-A-Pet, подарки,
 * food и новые петы) получает русские теги при загрузке базы, если их ещё нет
 * или они устарели — включая ручные списки, которые не покрывают слово
 * «подарок» у подарочных предметов. Проход applyRuNames() дешёвый и
 * идемпотентный, файл при чтении не перезаписывается (это делает refresh
 * или rebuild-ru-names).
 */
const RU_NAMES_VERSION = '0.7.8';

function withRuNames(payload) {
  if (!payload || !Array.isArray(payload.items)) return payload;
  const needs = payload.ruNamesVersion !== RU_NAMES_VERSION ||
    payload.items.some((item) => item && item.name && (!Array.isArray(item.ruNames) || item.ruNames.length === 0));
  if (!needs) return payload;
  return { ...applyRuNames(payload).payload, ruNamesVersion: RU_NAMES_VERSION };
}

/** 0.9.1: applies the stale-duplicate cleanup to any database (disk or builtin). */
function sanitizePayload(payload) {
  if (!payload || !Array.isArray(payload.items)) return payload;
  const items = normalizePotionDuplicates(payload.items);
  return items.length === payload.items.length ? payload : { ...payload, items };
}

function loadFromDisk() {
  if (cache) return cache;
  try {
    cache = sanitizePayload(withRuNames(validatePayload(loadJsonFile(VALUES_PATH))));
  } catch (err) {
    console.error('[values] main database is unavailable, using built-in fallback:', err.message);
    try {
      cache = sanitizePayload(withRuNames(loadBuiltIn()));
    } catch (fallbackErr) {
      console.error('[values] built-in fallback is unavailable:', fallbackErr.message);
      cache = { version: 1, source: 'empty', updatedAt: new Date().toISOString(), items: [] };
    }
  }
  return cache;
}

// ---------------------------------------------------------------------------
// amvgg.com parser
// The site is a Next.js app; the value list arrives inside `self.__next_f.push`
// flight chunks. The parser extracts the first `"pets":[...]` JSON array.
// ---------------------------------------------------------------------------

function decodeFlightChunks(html) {
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      chunks.push(JSON.parse(match[1]));
    } catch (err) {
      // Ignore a malformed chunk and keep the rest.
    }
  }
  return chunks.join('');
}

function extractArrayText(text, key) {
  const keyIndex = text.indexOf(`"${key}":[`);
  if (keyIndex === -1) return null;
  const start = text.indexOf('[', keyIndex);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function parseAmvggHtml(html) {
  const flight = decodeFlightChunks(String(html || ''));
  const arrayText = extractArrayText(flight, 'pets');
  if (!arrayText) throw new Error('pets array not found in amvgg HTML');
  const records = JSON.parse(arrayText.replace(/"\$D/g, '"'));
  if (!Array.isArray(records) || records.length < 100) {
    throw new Error(`unexpected amvgg pets array (${Array.isArray(records) ? records.length : 'n/a'} items)`);
  }
  return records;
}

/**
 * Eggs / food / gifts pages embed a flat `"items":[{id,name,value,demand}]`
 * array in the same Next.js flight chunks. `value` is already on the Frost
 * scale, so no rescaling is applied.
 */
function parseAmvggItemsHtml(html) {
  const flight = decodeFlightChunks(String(html || ''));
  const arrayText = extractArrayText(flight, 'items');
  if (!arrayText) throw new Error('items array not found in amvgg HTML');
  const records = JSON.parse(arrayText.replace(/"\$D/g, '"'));
  if (!Array.isArray(records) || !records.length) {
    throw new Error('unexpected amvgg items array (empty)');
  }
  return records;
}

function flatValues(value) {
  // 0.9.41: значение уже в Baseless (шкала amvgg), 6 знаков для мелочи.
  const flat = round6(parseNumber(value) || 0);
  const bucket = { noPot: flat, r: flat, f: flat, fr: flat };
  return { regular: { ...bucket }, neon: { ...bucket }, mega: { ...bucket } };
}

function resolveFoodCategory(name) {
  return /potion/i.test(String(name || '')) ? 'potion' : 'food';
}

/**
 * 0.7.7: ручные ruNames были только у топ-100, поэтому яйца/зелья/подарки и новые
 * петы не находились по-русски. Каждый предмет проходит через mergeRuNames():
 * ручные теги сохраняются первыми, автогенерация (словарь + транслитерация)
 * добавляется следом.
 */
function ruNamesFor(name, ruMap) {
  const manual = (ruMap && ruMap.get(String(name).toLowerCase())) || [];
  return mergeRuNames(manual, name);
}

function convertListItems(records, category, ruMap, resolveCategory) {
  const items = [];
  const seen = new Set();
  for (const record of records || []) {
    const name = String((record && record.name) || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    // 0.9.41: страницы amvgg (яйца/еда/подарки) уже публикуют Baseless —
    // повторный baselessToFrost занижал Ride-A-Pet Potion 0.007 -> 0.0039.
    const flat = round6(parseNumber(record.value) || 0);
    if (!flat) continue;
    const resolvedCategory = typeof resolveCategory === 'function'
      ? resolveCategory(name, category)
      : category;
    items.push({
      id: record.id || `${resolvedCategory}-${slugify(name)}`,
      name,
      category: resolvedCategory,
      ruNames: ruNamesFor(name, ruMap),
      demand: record.demand || 'Unknown',
      values: flatValues(flat)
    });
  }
  return items;
}

function mergeCategoryItems(target, extra) {
  if (!Array.isArray(extra)) return target;
  const names = new Set(target.map((item) => item.name.toLowerCase()));
  for (const item of extra) {
    if (!item || !item.name || !item.values) continue;
    const key = item.name.toLowerCase();
    if (names.has(key)) continue;
    names.add(key);
    target.push(item);
  }
  return target;
}

function previousCategoryItems(items, page) {
  const wanted = page.category === 'food'
    ? new Set(['food', 'potion'])
    : new Set([page.category]);
  return (items || []).filter((item) => item && wanted.has(item.category));
}

/**
 * 0.9.1: amvgg HTML carries raw **Baseless** numbers. Convert every record with
 * one shared, explicit model so all categories (pets, eggs, food, gifts) land on
 * the same scale and 18x Crystal Egg (0.0072) can never masquerade as 0.0072
 * Frost — it becomes 0.00406 Frost / 1.0286 Ride Pot.
 */
function baselessToFrost(baseless) {
  // 0.9.41: историческое имя. База хранит Baseless, поэтому конверсии нет.
  return round6(Number(baseless) || 0);
}

function scaleSourceValue(record) {
  // Kept for compatibility: a record on the Frost scale needs no rescaling.
  const frostValue = parseNumber(record && record.regularValue);
  return frostValue ? FROST_ANCHOR / frostValue : 1;
}

/**
 * 0.9.41: точный порт калькулятора amvgg.com.
 *
 * Источник — бандл `_next/static/chunks/app/values/pets/page-*.js`:
 *   - модуль 134: таблица CATEGORY_COEFFICIENTS (49 категорий × 9 ключей);
 *   - модуль 5558: FROST_DIVISOR = 1/1.8, RIDE_POT_FACTOR = 143,
 *     frostDragon(x) = x/1.8, ridePotion(x) = round20(143*x);
 *   - модуль 36: A.F(value, sig) — банковское округление до sig знаков
 *     (5 знаков только когда |value| < 0.001, иначе 4);
 *   - карточка (модуль 155): для категории 13 значения берутся напрямую из
 *     полей record (rValue/fValue/npRegularValue/...), для остальных
 *     категорий — regularValue × коэффициент категории.
 *
 * Категория 13 — «прямые» петы (Frost/Bat/Shadow Dragon, Turtle, Cow...):
 * amvgg хранит для них готовые rValue/fValue/npRegularValue, поэтому
 * коэффициент не применяется вообще.
 */
const CATEGORY_COEFFICIENTS = {"1":{"NP":0.08,"R":0.5,"F":0.575,"NNP":0.21,"NR":0.575,"NF":0.625,"MNP":0.425,"MR":0.6,"MF":0.7},"2":{"NP":0.1,"R":0.525,"F":0.6,"NNP":0.3,"NR":0.6,"NF":0.675,"MNP":0.48,"MR":0.625,"MF":0.775},"3":{"NP":0.125,"R":0.575,"F":0.625,"NNP":0.375,"NR":0.65,"NF":0.725,"MNP":0.575,"MR":0.675,"MF":0.81},"4":{"NP":0.166,"R":0.625,"F":0.675,"NNP":0.475,"NR":0.725,"NF":0.8,"MNP":0.65,"MR":0.75,"MF":0.825},"5":{"NP":0.2,"R":0.675,"F":0.725,"NNP":0.6,"NR":0.8,"NF":0.825,"MNP":0.725,"MR":0.8,"MF":0.875},"6":{"NP":0.3,"R":0.7,"F":0.75,"NNP":0.7,"NR":0.825,"NF":0.85,"MNP":0.79,"MR":0.85,"MF":0.9},"7":{"NP":0.45,"R":0.725,"F":0.75,"NNP":0.75,"NR":0.875,"NF":0.9,"MNP":0.825,"MR":0.875,"MF":0.925},"8":{"NP":0.55,"R":0.75,"F":0.8,"NNP":0.775,"NR":0.9,"NF":0.92,"MNP":0.86,"MR":0.91,"MF":0.95},"9":{"NP":0.67,"R":0.81,"F":0.85,"NNP":0.825,"NR":0.92,"NF":0.94,"MNP":0.925,"MR":0.95,"MF":0.975},"10":{"NP":0.8,"R":0.9,"F":0.92,"NNP":0.925,"NR":0.96,"NF":0.97,"MNP":1.05,"MR":0.98,"MF":0.99},"11":{"NP":0.9,"R":0.95,"F":0.975,"NNP":1,"NR":0.98,"NF":0.985,"MNP":1.05,"MR":1,"MF":1},"12":{"NP":0.9,"R":0.95,"F":0.975,"NNP":1.03,"NR":0.98,"NF":0.985,"MNP":1.1,"MR":1,"MF":1},"19":{"NP":0.79,"R":0.875,"F":0.9,"NNP":0.9,"NR":0.95,"NF":0.975,"MNP":0.975,"MR":0.985,"MF":0.992},"20":{"NP":0.79,"R":0.875,"F":0.9,"NNP":0.9,"NR":0.95,"NF":0.975,"MNP":1,"MR":0.985,"MF":0.992},"21":{"NP":0.76,"R":0.86,"F":0.875,"NNP":0.88,"NR":0.93,"NF":0.95,"MNP":1,"MR":0.98,"MF":0.99},"22":{"NP":0.76,"R":0.86,"F":0.875,"NNP":0.88,"NR":0.93,"NF":0.95,"MNP":0.97,"MR":0.98,"MF":0.99},"23":{"NP":0.71,"R":0.8,"F":0.85,"NNP":0.85,"NR":0.9,"NF":0.93,"MNP":0.95,"MR":0.965,"MF":0.985},"33":{"NP":0.15,"R":0.6,"F":0.65,"NNP":0.35,"NR":0.75,"NF":0.8,"MNP":0.5,"MR":0.7,"MF":0.8},"44":{"NP":0.97,"R":0.98,"F":0.985,"NNP":1,"NR":1,"NF":1,"MNP":1.025,"MR":1,"MF":1},"45":{"NP":0.97,"R":0.98,"F":0.985,"NNP":1,"NR":1,"NF":1,"MNP":1,"MR":1,"MF":1},"46":{"NP":0.98,"R":0.985,"F":0.99,"NNP":1,"NR":1,"NF":1,"MNP":1,"MR":1,"MF":1},"47":{"NP":0.98,"R":0.985,"F":0.99,"NNP":1,"NR":1,"NF":1,"MNP":1.05,"MR":1,"MF":1},"48":{"NP":0.985,"R":0.99,"F":0.995,"NNP":1,"NR":1,"NF":1,"MNP":1,"MR":1,"MF":1},"49":{"NP":0.985,"R":0.99,"F":0.995,"NNP":1,"NR":1,"NF":1,"MNP":1.05,"MR":1,"MF":1},"50":{"NP":0.985,"R":0.99,"F":0.995,"NNP":1,"NR":1,"NF":1,"MNP":1.025,"MR":1,"MF":1},"55":{"NP":0.9,"R":0.95,"F":0.975,"NNP":1,"NR":0.98,"NF":0.985,"MNP":1.075,"MR":1,"MF":1},"66":{"NP":0.9,"R":0.95,"F":0.975,"NNP":1,"NR":0.98,"NF":0.985,"MNP":1.125,"MR":1,"MF":1},"67":{"NP":0.9,"R":0.95,"F":0.975,"NNP":0.96,"NR":0.98,"NF":0.985,"MNP":1.05,"MR":1,"MF":1},"68":{"NP":0.9,"R":0.95,"F":0.975,"NNP":0.96,"NR":0.98,"NF":0.985,"MNP":1.025,"MR":1,"MF":1},"69":{"NP":0.9,"R":0.95,"F":0.975,"NNP":0.96,"NR":0.98,"NF":0.985,"MNP":1,"MR":1,"MF":1},"70":{"NP":0.94,"R":0.96,"F":0.98,"NNP":0.97,"NR":0.98,"NF":0.99,"MNP":1,"MR":1,"MF":1},"71":{"NP":0.94,"R":0.96,"F":0.98,"NNP":0.97,"NR":0.98,"NF":0.99,"MNP":1.025,"MR":1,"MF":1},"72":{"NP":0.94,"R":0.96,"F":0.98,"NNP":0.97,"NR":0.98,"NF":0.99,"MNP":1.05,"MR":1,"MF":1},"73":{"NP":0.94,"R":0.96,"F":0.98,"NNP":1,"NR":1,"NF":1,"MNP":1.05,"MR":1,"MF":1},"74":{"NP":0.94,"R":0.96,"F":0.98,"NNP":1,"NR":1,"NF":1,"MNP":1.025,"MR":1,"MF":1},"75":{"NP":0.94,"R":0.96,"F":0.98,"NNP":1,"NR":1,"NF":1,"MNP":1,"MR":1,"MF":1},"79":{"NP":0.97,"R":0.98,"F":0.985,"NNP":1,"NR":1,"NF":1,"MNP":1.05,"MR":1,"MF":1},"81":{"NP":0.98,"R":0.985,"F":0.99,"NNP":1,"NR":1,"NF":1,"MNP":1.025,"MR":1,"MF":1},"92":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.94,"NR":0.96,"NF":0.975,"MNP":0.9825,"MR":0.9875,"MF":0.9925},"93":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.94,"NR":0.96,"NF":0.975,"MNP":1,"MR":0.9875,"MF":0.9925},"94":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.94,"NR":0.96,"NF":0.975,"MNP":1.025,"MR":0.9875,"MF":0.9925},"95":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.94,"NR":0.96,"NF":0.975,"MNP":1.05,"MR":0.9875,"MF":0.9925},"96":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.95,"NR":0.965,"NF":0.98,"MNP":0.987,"MR":0.99,"MF":0.994},"97":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.95,"NR":0.965,"NF":0.98,"MNP":1,"MR":0.99,"MF":0.994},"98":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.95,"NR":0.965,"NF":0.98,"MNP":1.025,"MR":0.99,"MF":0.994},"99":{"NP":0.84,"R":0.9,"F":0.92,"NNP":0.95,"NR":0.965,"NF":0.98,"MNP":1.05,"MR":0.99,"MF":0.994},"111":{"NP":0.04,"R":0.5,"F":0.6,"NNP":0.125,"NR":0.6,"NF":0.75,"MNP":0.33,"MR":0.65,"MF":0.75},"222":{"NP":0.02,"R":0.45,"F":0.55,"NNP":0.07,"NR":0.5,"NF":0.65,"MNP":0.275,"MR":0.55,"MF":0.65},"333":{"NP":0.03,"R":0.5,"F":0.6,"NNP":0.1,"NR":0.55,"NF":0.7,"MNP":0.3,"MR":0.6,"MF":0.7}};

const AMVGG_FROST_DIVISOR = 1.8;      // frostDragon = baseless / 1.8
const AMVGG_RIDE_POT_FACTOR = 143;    // ridePotion  = baseless * 143
const DIRECT_CATEGORY = 13;           // значения читаются прямо из record

// A.F из бандла amvgg: bignumber.js round(min(sig, |v| < 0.001 ? 5 : 4))
// с режимом ROUND_HALF_UP. bignumber.js работает на десятичных строках, а не
// на двоичных double, поэтому 0.245 * 0.95 даёт ровно 0.23275 -> 0.2328.
// Здесь то же самое: переводим произведение в десятичный вид через toFixed(20)
// и округляем строкой, чтобы не ловить 0.23274999999999998.
function amvggRound(value, sig) {
  const n = Number(value) || 0;
  if (!Number.isFinite(n)) return 0;
  const places = Math.min(sig === undefined ? 5 : sig, (n !== 0 && Math.abs(n) < 0.001) ? 5 : 4);
  // bignumber.js (на нём построен amvgg) инициализируется из JS-number и берёт
  // КРАТЧАЙШЕЕ десятичное представление double — ровно то, что даёт String(n)
  // (0.15*0.95 -> '0.1425', а не '0.14249999999999998'). Затем .round(dp) с
  // режимом ROUND_HALF_UP по десятичной дроби. Воспроизводим побайтово.
  const text = String(Math.abs(n));
  const expPart = text.split('e');
  let intPart;
  let fracPart;
  if (expPart.length === 2) {
    // экспоненциальная запись — разворачиваем в фиксированную
    const fixed = Math.abs(n).toFixed(20);
    intPart = fixed.slice(0, fixed.indexOf('.'));
    fracPart = fixed.slice(fixed.indexOf('.') + 1);
  } else {
    const dot = text.indexOf('.');
    if (dot === -1) { intPart = text; fracPart = ''; }
    else { intPart = text.slice(0, dot); fracPart = text.slice(dot + 1); }
  }
  const keep = fracPart.slice(0, places).padEnd(places, '0');
  const nextDigit = Number(fracPart[places] || '0');
  let digits = intPart + keep;
  if (nextDigit >= 5) {
    const chars = digits.split('');
    let i = chars.length - 1;
    while (i >= 0) {
      if (chars[i] === '9') { chars[i] = '0'; i -= 1; }
      else { chars[i] = String(Number(chars[i]) + 1); break; }
    }
    digits = i < 0 ? '1' + chars.join('') : chars.join('');
  }
  const cut = digits.length - places;
  const result = Number(digits.slice(0, cut) + '.' + digits.slice(cut));
  return n < 0 ? -result : result;
}

// Коэффициенты и группировка ключей ровно как в switch карточки amvgg.
const MODIFIER_KEYS = {
  FR: 'regularValue', R: 'rValue', F: 'fValue', NP: 'npRegularValue',
  NFR: 'neonValue', NR: 'nrValue', NF: 'nfValue', N: 'npNeonValue',
  MFR: 'megaValue', MR: 'mrValue', MF: 'mfValue', M: 'npMegaValue'
};
const MODIFIER_COEFF = {
  NP: 'NP', R: 'R', F: 'F', N: 'NNP', NR: 'NR', NF: 'NF', M: 'MNP', MR: 'MR', MF: 'MF'
};

/**
 * Возвращает Baseless-значение конкретной комбинации модификаторов так, как
 * это делает карточка amvgg. `modifier` — одна из 12 строк:
 * NP, R, F, FR, N, NF, NR, NFR, M, MF, MR, MFR.
 */
function amvggValueFor(record, modifier) {
  const key = MODIFIER_KEYS[modifier];
  if (!key) return null;
  const category = Number(record.category);
  const direct = parseNumber(record[key]);

  // Категория отсутствует или «прямая» — значение берётся из поля как есть.
  if (!Number.isFinite(category) || category === DIRECT_CATEGORY) return direct;

  const coeff = CATEGORY_COEFFICIENTS[String(category)];
  if (!coeff) return parseNumber(record.regularValue);

  const regular = parseNumber(record.regularValue) || 0;
  const neon = parseNumber(record.neonValue) || 0;
  const mega = parseNumber(record.megaValue) || 0;
  const sig = [5, 5];

  // Базовые значения модификаторов «с полным набором» (fr / nfr / mfr) amvgg
  // отдаёт без коэффициента — карточка берёт их напрямую из record.
  if (modifier === 'FR') return parseNumber(record.regularValue);
  if (modifier === 'NFR') return parseNumber(record.neonValue);
  if (modifier === 'MFR') return parseNumber(record.megaValue);
  if (regular >= 0.0175) sig[0] = 3;

  // Категория 11 (некоторые хаты/питомцы) при regularValue > 0.08 имеет
  // собственные «ручные» доли: NP 95%, R/F 97.5%; неон/мега — с порогами.
  if (category === 11 && regular > 0.08) {
    if (modifier === 'NP') return amvggRound(0.95 * regular, sig[0]);
    if (modifier === 'R') return amvggRound(0.975 * regular, sig[0]);
    if (modifier === 'F') return amvggRound(0.975 * regular, sig[0]);
    if (modifier === 'NFR') return neon;
    if (modifier === 'NR') return neon > 0.2 ? neon : amvggRound(neon * coeff.NR, sig[1]);
    if (modifier === 'NF') return neon > 0.2 ? neon : amvggRound(neon * coeff.NF, sig[1]);
    if (modifier === 'N') return amvggRound(neon * coeff.NNP, sig[1]);
    if (modifier === 'MFR') return mega;
    if (modifier === 'MR') return mega > 0.9 ? mega : amvggRound(mega * coeff.MR, sig[1]);
    if (modifier === 'MF') return mega > 0.9 ? mega : amvggRound(mega * coeff.MF, sig[1]);
    return amvggRound(mega * coeff.MNP, sig[1]);
  }

  if (modifier === 'NFR') return neon;
  if (modifier === 'MFR') return mega;
  if (modifier === 'NP' || modifier === 'R' || modifier === 'F') {
    return amvggRound(regular * coeff[MODIFIER_COEFF[modifier]], sig[0]);
  }
  const base = (modifier === 'N' || modifier === 'NR' || modifier === 'NF') ? neon : mega;
  return amvggRound(base * coeff[MODIFIER_COEFF[modifier]], sig[1]);
}

/**
 * Хранилище Voxly держит **Baseless**-значения (шкала amvgg.com). Клиент и
 * сервер делят их на 1.8 (Frost) и умножают на 143 (Ride Pot) — те же
 * константы, что в бандле amvgg, поэтому округление на экране совпадает.
 */
function buildValuesFromRecord(record, scale, itemCategory) {
  void scale;
  void itemCategory;
  const pick = (modifier) => {
    const value = amvggValueFor(record, modifier);
    if (value === null || !Number.isFinite(value)) return null;
    return round6(value);
  };
  const fallback = (value, other) => (value === null ? other : value);

  const regular = {
    noPot: fallback(pick('NP'), pick('FR')),
    r: fallback(pick('R'), pick('FR')),
    f: fallback(pick('F'), pick('FR')),
    fr: pick('FR')
  };
  const neon = {
    noPot: fallback(pick('N'), pick('NFR')),
    r: fallback(pick('NR'), pick('NFR')),
    f: fallback(pick('NF'), pick('NFR')),
    fr: pick('NFR')
  };
  const mega = {
    noPot: fallback(pick('M'), pick('MFR')),
    r: fallback(pick('MR'), pick('MFR')),
    f: fallback(pick('MF'), pick('MFR')),
    fr: pick('MFR')
  };

  // Пустые null'ы заменяем нулём, чтобы нижележащие потребители не падали.
  for (const bucket of [regular, neon, mega]) {
    for (const k of Object.keys(bucket)) if (bucket[k] === null) bucket[k] = 0;
  }
  return { regular, neon, mega };
}

function buildRuNameMap(items) {
  const map = new Map();
  for (const item of items || []) {
    if (item && item.name) map.set(item.name.toLowerCase(), Array.isArray(item.ruNames) ? item.ruNames : []);
  }
  return map;
}

function convertPets(records, scale, ruMap) {
  const items = [];
  const seen = new Set();
  for (const record of records) {
    const name = String(record.name || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const values = buildValuesFromRecord(record, scale, 'pet');
    if (!values.regular.fr && !values.neon.fr && !values.mega.fr) continue;
    items.push({
      id: record.id || slugify(name),
      name,
      category: 'pet',
      ruNames: ruNamesFor(name, ruMap),
      demand: record.regularDemand || 'Unknown',
      values
    });
  }
  return items;
}

function mergeBuiltInExtras(items, builtIn) {
  if (!builtIn || !Array.isArray(builtIn.items)) return items;
  const names = new Set(items.map((item) => item.name.toLowerCase()));
  for (const extra of builtIn.items) {
    if (!extra || !extra.name) continue;
    if (names.has(extra.name.toLowerCase())) continue;
    // Non-pet items (Ride Potion, Fly Potion, ...) are not listed on amvgg.
    // 0.9.1: the built-in "Ride Potion" carried a stale 0.0158 and shadowed the
    // live Ride-A-Pet Potion (0.007) in every lookup. Never reintroduce it —
    // `normalizePotionDuplicates` maps that alias onto the live potion instead.
    if (extra.category !== 'pet') {
      items.push(extra);
      names.add(extra.name.toLowerCase());
    }
  }
  return items;
}

function requestHtml(url, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      timeout: REQUEST_TIMEOUT_MS
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && redirectsLeft > 0) {
        response.resume();
        const nextUrl = new URL(response.headers.location, url).toString();
        resolve(requestHtml(nextUrl, redirectsLeft - 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`amvgg responded with HTTP ${response.statusCode}`));
        return;
      }

      let size = 0;
      const chunks = [];
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_HTML_BYTES) {
          request.destroy(new Error('amvgg response is too large'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error', reject);
    });

    request.on('timeout', () => request.destroy(new Error('amvgg request timed out')));
    request.on('error', reject);
  });
}

function writeValues(payload) {
  const tmpPath = `${VALUES_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, VALUES_PATH);
}

async function refreshFromAmvgg() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const builtIn = (() => {
        try { return loadBuiltIn(); } catch (err) { return null; }
      })();
      const ruMap = buildRuNameMap(builtIn ? builtIn.items : (cache ? cache.items : []));

      const html = await requestHtml(AMVGG_URL);
      const records = parseAmvggHtml(html);
      const frost = records.find((record) => record.name === 'Frost Dragon');
      if (!frost) throw new Error('Frost Dragon anchor not found in amvgg data');
      const scale = scaleSourceValue(frost);
      let items = convertPets(records, scale, ruMap);

      // Eggs / food / gifts: each page is fetched independently. A broken page
      // keeps the previous category items instead of dropping them.
      const previous = cache && Array.isArray(cache.items) ? cache.items : loadFromDisk().items;
      for (const page of AMVGG_EXTRA_PAGES) {
        try {
          const pageHtml = await requestHtml(page.url);
          const pageRecords = parseAmvggItemsHtml(pageHtml);
          const converted = convertListItems(
            pageRecords,
            page.category,
            ruMap,
            page.key === 'food' ? resolveFoodCategory : null
          );
          if (!converted.length) throw new Error('no valid items on the page');
          mergeCategoryItems(items, converted);
          console.log(`[values] ${page.key}: ${converted.length} items`);
        } catch (err) {
          const fallback = previousCategoryItems(previous, page);
          mergeCategoryItems(items, fallback);
          console.error(`[values] ${page.key} refresh failed, kept ${fallback.length} cached items: ${err.message}`);
        }
      }

      mergeBuiltInExtras(items, builtIn);
      items = normalizePotionDuplicates(items);
      if (items.length < 100) throw new Error(`amvgg produced only ${items.length} valid items`);

      // 0.7.7: финальный проход — у каждого предмета (включая пришедшие из
      // кеша fallback-страниц и builtin-extras) есть русские теги.
      const enriched = applyRuNames({ version: 1, items });
      items = enriched.payload.items;

      const categories = items.reduce((acc, item) => {
        const key = item.category || 'pet';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});

      const payload = {
        version: 1,
        source: 'amvgg.com',
        updatedAt: new Date().toISOString(),
        scale: 'baseless; Frost Dragon regular = 1.8 Baseless (Frost = /1.8, Ride Pot = x143)',
        categories,
        items
      };

      writeValues(payload);
      cache = payload;
      console.log(`[values] refreshed ${items.length} items from amvgg.com`);
      return true;
    } catch (err) {
      console.error('[values] refresh failed, keeping previous database:', err.message);
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

function scheduleNext(delayMs) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const ok = await refreshFromAmvgg();
    scheduleNext(ok ? REFRESH_MS : RETRY_MS);
  }, delayMs);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
}

function start(options = {}) {
  const intervalMs = Number(options.intervalMs) || REFRESH_MS;
  loadFromDisk();
  if (process.env.VALUES_DISABLE_REMOTE === '1') {
    console.log('[values] remote refresh disabled (VALUES_DISABLE_REMOTE=1)');
    return { stop, refresh: refreshFromAmvgg, getValues };
  }
  // First refresh shortly after startup, then every 30 minutes.
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    refreshFromAmvgg().then((ok) => scheduleNext(ok ? intervalMs : RETRY_MS));
  }, 800);
  if (typeof retryTimer.unref === 'function') retryTimer.unref();
  return { stop, refresh: refreshFromAmvgg, getValues };
}

function stop() {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (retryTimer) clearTimeout(retryTimer);
  refreshTimer = null;
  retryTimer = null;
}

function getValues() {
  return loadFromDisk();
}

function getBuiltInValues() {
  return loadBuiltIn();
}

function getStatus() {
  const payload = loadFromDisk();
  const items = Array.isArray(payload.items) ? payload.items : [];
  const categories = items.reduce((acc, item) => {
    const key = item.category || 'pet';
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  return {
    source: payload.source,
    updatedAt: payload.updatedAt,
    count: items.length,
    categories
  };
}

/**
 * 0.9.1/0.9.2: зелья в двух источниках называются по-разному. Живой amvgg знает
 * `Ride-A-Pet Potion` (0.007 Baseless) и `Fly-A-Pet Potion` (0.013 Baseless), а
 * встроенный fallback держит старые `Ride Potion` (0.0158) и `Fly Potion`
 * (0.0463) — с завышенными ценами. Если оставить дубликаты, поиск по имени
 * находит именно их и завышает стоимость в 2–6 раз.
 *
 * Проход оставляет канонические карточки, переназначает id дубликата на неё
 * (старые сохранённые сделки продолжают резолвиться) и добавляет короткие
 * поисковые алиасы `Ride Potion` / `Fly Potion` в `ruNames` канона.
 */
const POTION_ALIASES = [
  { stale: 'ride potion', canonical: 'ride-a-pet potion' },
  { stale: 'fly potion', canonical: 'fly-a-pet potion' }
];

function normalizePotionDuplicates(items) {
  if (!Array.isArray(items)) return items;

  // Канонический id по каждому алиасу + куда ушли устаревшие записи.
  const byAlias = new Map();
  for (const alias of POTION_ALIASES) {
    const canonical = items.find((item) => item && String(item.name).toLowerCase() === alias.canonical);
    if (canonical) byAlias.set(alias.stale, canonical);
  }
  if (!byAlias.size) return items;

  const filtered = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || !item.name) continue;
    const name = String(item.name).toLowerCase();
    const canonical = byAlias.get(name);
    if (canonical) {
      // Устаревшая карточка: id переназначаем на канон, саму запись выбрасываем.
      item.id = canonical.id;
      continue;
    }
    if (seen.has(name)) continue; // прочие точные дубли имён
    seen.add(name);
    filtered.push(item);
  }

  // Короткие алиасы — чтобы «Fly Potion» / «Ride Potion» находили канон.
  for (const [stale, canonical] of byAlias) {
    if (!Array.isArray(canonical.ruNames)) canonical.ruNames = [];
    const shortLabel = stale.replace(/\b\w/g, (c) => c.toUpperCase()); // 'fly potion' -> 'Fly Potion'
    const tags = new Set(canonical.ruNames.map((tag) => String(tag).toLowerCase()));
    if (!tags.has(stale)) canonical.ruNames.push(stale);
    if (!tags.has(shortLabel.toLowerCase())) canonical.ruNames.push(shortLabel);
  }
  return filtered;
}

module.exports = {
  VALUES_PATH,
  round6,
  BASELESS_PER_FROST,
  BASELESS_RIDE_POTION,
  baselessToFrost,
  normalizePotionDuplicates,
  withRuNames,
  ruNamesFor,
  AMVGG_URL,
  AMVGG_EXTRA_PAGES,
  parseAmvggHtml,
  parseAmvggItemsHtml,
  decodeFlightChunks,
  extractArrayText,
  buildValuesFromRecord,
  flatValues,
  convertPets,
  convertListItems,
  mergeBuiltInExtras,
  mergeCategoryItems,
  previousCategoryItems,
  refreshFromAmvgg,
  start,
  stop,
  getValues,
  getBuiltInValues,
  getStatus
};
