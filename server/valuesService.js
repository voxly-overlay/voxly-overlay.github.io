'use strict';

// ============================================================================
// Adopt Me values service.
// Loads the built-in top-100 database immediately, then refreshes values from
// amvgg.com in the background once per 24 hours. Any network / markup error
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
  { key: 'gifts', url: 'https://amvgg.com/values/gifts', category: 'gift' }
];
const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 25000;
const MAX_HTML_BYTES = 15 * 1024 * 1024;
// AMVGG "Frost" scale: Frost Dragon regular FR = 1.0, every pet is a fraction
// of Frost Dragon (Turtle regular FR = 0.0901). Never rescale to arbitrary points.
const FROST_ANCHOR = 1;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

let cache = null;
let refreshTimer = null;
let retryTimer = null;
let refreshInFlight = null;

function round4(value) {
  return Math.round(Number(value || 0) * 10000) / 10000;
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

function loadFromDisk() {
  if (cache) return cache;
  try {
    cache = withRuNames(validatePayload(loadJsonFile(VALUES_PATH)));
  } catch (err) {
    console.error('[values] main database is unavailable, using built-in fallback:', err.message);
    try {
      cache = withRuNames(loadBuiltIn());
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
  const flat = round4(parseNumber(value) || 0);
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
    const flat = round4(parseNumber(record.value) || 0);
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

function scaleSourceValue(record) {
  const frostValue = parseNumber(record && record.regularValue);
  return frostValue ? FROST_ANCHOR / frostValue : 1;
}

function buildValuesFromRecord(record, scale) {
  const scaled = (value, fallback) => {
    const n = parseNumber(value);
    if (n === null) return fallback;
    return round4(n * scale);
  };

  const regularFr = scaled(record.regularValue, 0);
  const regular = {
    noPot: scaled(record.npRegularValue, regularFr),
    r: scaled(record.rValue, regularFr),
    f: scaled(record.fValue, regularFr),
    fr: regularFr
  };

  const neonFr = scaled(record.neonValue, round4(regularFr * 2.2));
  const neon = {
    noPot: scaled(record.npNeonValue, neonFr),
    r: scaled(record.nrValue, neonFr),
    f: scaled(record.nfValue, neonFr),
    fr: neonFr
  };

  const megaFr = scaled(record.megaValue, round4(regularFr * 6.5));
  const mega = {
    noPot: scaled(record.npMegaValue, megaFr),
    r: scaled(record.mrValue, megaFr),
    f: scaled(record.mfValue, megaFr),
    fr: megaFr
  };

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
    const values = buildValuesFromRecord(record, scale);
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
        scale: 'fraction; Frost Dragon regular FR = 1.0',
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
  // First refresh shortly after startup, then every 24 hours.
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

module.exports = {
  VALUES_PATH,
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
