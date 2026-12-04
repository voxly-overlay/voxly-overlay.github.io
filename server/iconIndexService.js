'use strict';

// ============================================================================
// Icon fingerprint index for the VIP trade scanner.
//
// amvgg.com publishes one icon per item at /items/<Name>.webp. We download
// each icon once (5 in parallel, 15 s timeout), flatten the transparency over
// pure white (the in-game trade tile is a light 230-255 background and a raw
// RGBA->RGB conversion would otherwise turn transparent pixels black and
// distort aHash/dHash and the RGB histogram), then compute a compact
// perceptual fingerprint: average hash, difference hash, subject silhouette
// and a normalised RGB histogram of the icon's subject.
//
// The index is cached in server/data/icon-hashes.json and served to clients
// through GET /api/icon-hashes. The client computes the same fingerprint for
// captured trade slots, so the algorithm must stay byte-for-byte identical
// with client/tradeScanner.js — test-icon-index.js enforces the parity.
// ============================================================================

const fs = require('fs');
const path = require('path');
const https = require('https');

const ICONS_PATH = path.join(__dirname, 'data', 'icon-hashes.json');
const FALLBACK_ICON_DIR = path.join(__dirname, 'data', 'fallback-icons');
const AMVGG_ICON_BASE = 'https://amvgg.com/items/';
// Items that amvgg does not publish a /items/<Name>.webp icon for. The files
// are real Adopt Me! potion icons shipped with the server (0.7.3).
const FALLBACK_ICON_FILES = new Map([
  ['ride potion', 'ride-potion.webp'],
  ['fly potion', 'fly-potion.webp']
]);
const ICON_TIMEOUT_MS = 15000;
const ICON_MAX_BYTES = 4 * 1024 * 1024;
const ICON_CONCURRENCY = 5;
const INDEX_REFRESH_MS = 6 * 60 * 60 * 1000;
const ICON_BACKGROUND = { r: 255, g: 255, b: 255 }; // pure white: matches the light trade tile
const SUBJECT_THRESHOLD = 30;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

let index = null;
let loadPromise = null;
let refreshTimer = null;
let refreshInFlight = null;
let sharpModule = null;
let sharpUnavailable = false;

function getSharp() {
  if (sharpUnavailable) return null;
  if (!sharpModule) {
    try {
      sharpModule = require('sharp');
    } catch (err) {
      sharpUnavailable = true;
      console.error('[icons] sharp is unavailable, fingerprint indexing disabled:', err.message);
      return null;
    }
  }
  return sharpModule;
}

function iconUrlForName(name) {
  return `${AMVGG_ICON_BASE}${encodeURIComponent(String(name || '').trim())}.webp`;
}

function iconUrlCandidates(name) {
  const raw = String(name || '').trim();
  const variants = [raw, raw.replace(/['’]/g, ''), raw.replace(/\s+/g, '')];
  const urls = [];
  for (const variant of variants) {
    if (!variant) continue;
    const url = `${AMVGG_ICON_BASE}${encodeURIComponent(variant)}.webp`;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

function fallbackIconPath(item) {
  const name = String((item && item.name) || '').trim().toLowerCase();
  const fileName = FALLBACK_ICON_FILES.get(name);
  if (!fileName) return null;
  const filePath = path.join(FALLBACK_ICON_DIR, fileName);
  try {
    return fs.existsSync(filePath) ? filePath : null;
  } catch (err) {
    return null;
  }
}

function emptyIndex() {
  return {
    version: 1,
    source: 'amvgg.com/items',
    updatedAt: null,
    background: ICON_BACKGROUND,
    entries: [],
    failures: []
  };
}

function readCacheFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.entries)) return null;
  return parsed;
}

function getPath() {
  return process.env.ICON_HASHES_FILE || ICONS_PATH;
}

function loadIndex() {
  if (index) return index;
  try {
    index = readCacheFile(getPath()) || emptyIndex();
  } catch (err) {
    index = emptyIndex();
  }
  return index;
}

function writeIndex(payload) {
  const target = getPath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    console.error('[icons] failed to persist icon index:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Fingerprint (identical implementation in client/tradeScanner.js)
// ---------------------------------------------------------------------------

function encodeBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function packBits(bits) {
  const out = Buffer.alloc(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i += 1) {
    if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

function estimateBackground(rgb, width, height) {
  const patch = Math.max(2, Math.round(Math.min(width, height) * 0.16));
  const counts = new Map();
  let bestKey = null;
  let bestCount = 0;
  const corners = [
    [0, 0], [width - patch, 0], [0, height - patch], [width - patch, height - patch]
  ];
  for (const [ox, oy] of corners) {
    for (let y = 0; y < patch; y += 1) {
      for (let x = 0; x < patch; x += 1) {
        const px = Math.min(width - 1, Math.max(0, ox + x));
        const py = Math.min(height - 1, Math.max(0, oy + y));
        const p = (py * width + px) * 3;
        const key = ((rgb[p] >> 4) << 8) | ((rgb[p + 1] >> 4) << 4) | (rgb[p + 2] >> 4);
        const count = (counts.get(key) || 0) + 1;
        counts.set(key, count);
        if (count > bestCount) {
          bestCount = count;
          bestKey = key;
        }
      }
    }
  }
  if (bestKey === null) return { r: 255, g: 253, b: 244 };

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let n = 0;
  for (const [ox, oy] of corners) {
    for (let y = 0; y < patch; y += 1) {
      for (let x = 0; x < patch; x += 1) {
        const px = Math.min(width - 1, Math.max(0, ox + x));
        const py = Math.min(height - 1, Math.max(0, oy + y));
        const p = (py * width + px) * 3;
        const key = ((rgb[p] >> 4) << 8) | ((rgb[p + 1] >> 4) << 4) | (rgb[p + 2] >> 4);
        if (key !== bestKey) continue;
        sumR += rgb[p];
        sumG += rgb[p + 1];
        sumB += rgb[p + 2];
        n += 1;
      }
    }
  }
  if (!n) return { r: 255, g: 253, b: 244 };
  return { r: Math.round(sumR / n), g: Math.round(sumG / n), b: Math.round(sumB / n) };
}

function computeFingerprintFromRgb(rgb, width, height, background) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const bg = background || estimateBackground(rgb, w, h);

  // Subject bounding box: normalising by the icon silhouette makes the
  // fingerprint tolerant to the different icon scale of the values DB and
  // the in-game trade tile.
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let subjectPixels = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = (y * w + x) * 3;
      const diff = Math.max(Math.abs(rgb[p] - bg.r), Math.abs(rgb[p + 1] - bg.g), Math.abs(rgb[p + 2] - bg.b));
      if (diff <= SUBJECT_THRESHOLD) continue;
      subjectPixels += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  let boxX = 0;
  let boxY = 0;
  let boxW = w;
  let boxH = h;
  if (subjectPixels >= w * h * 0.015 && maxX > minX && maxY > minY) {
    const padX = Math.max(1, Math.round((maxX - minX + 1) * 0.06));
    const padY = Math.max(1, Math.round((maxY - minY + 1) * 0.06));
    boxX = Math.max(0, minX - padX);
    boxY = Math.max(0, minY - padY);
    boxW = Math.min(w, maxX + 1 + padX) - boxX;
    boxH = Math.min(h, maxY + 1 + padY) - boxY;
  }

  const cellR = new Float64Array(256);
  const cellG = new Float64Array(256);
  const cellB = new Float64Array(256);
  const cellPixels = new Float64Array(256);
  const hist = new Float64Array(64);
  let histPixels = 0;

  for (let y = boxY; y < boxY + boxH; y += 1) {
    const cellY = Math.min(15, Math.floor(((y - boxY) * 16) / boxH));
    for (let x = boxX; x < boxX + boxW; x += 1) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      const cell = cellY * 16 + Math.min(15, Math.floor(((x - boxX) * 16) / boxW));
      cellR[cell] += r;
      cellG[cell] += g;
      cellB[cell] += b;
      cellPixels[cell] += 1;

      const diff = Math.max(Math.abs(r - bg.r), Math.abs(g - bg.g), Math.abs(b - bg.b));
      if (diff > SUBJECT_THRESHOLD) {
        hist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)] += 1;
        histPixels += 1;
      }
    }
  }

  const lum = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    const n = cellPixels[i] || 1;
    lum[i] = Math.max(0, Math.min(255, Math.round(0.299 * (cellR[i] / n) + 0.587 * (cellG[i] / n) + 0.114 * (cellB[i] / n))));
  }

  let mean = 0;
  for (let i = 0; i < 256; i += 1) mean += lum[i];
  mean /= 256;

  const aBits = [];
  for (let i = 0; i < 256; i += 1) aBits.push(lum[i] > mean ? 1 : 0);

  const dBits = [];
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 15; x += 1) {
      dBits.push(lum[y * 16 + x] > lum[y * 16 + x + 1] ? 1 : 0);
    }
  }

  // 8x8 HSV grid (12 bits per cell: hue/sat/value, 4 bits each) is the main
  // colour-layout signal used for matching.
  const nibbles = [];
  for (let gy = 0; gy < 8; gy += 1) {
    for (let gx = 0; gx < 8; gx += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const i = (gy * 2 + dy) * 16 + gx * 2 + dx;
          r += cellR[i];
          g += cellG[i];
          b += cellB[i];
          n += cellPixels[i];
        }
      }
      n = n || 1;
      r /= n;
      g /= n;
      b /= n;
      // 0.9.39: та же нормализация белого фона, что в client/tradeScanner.js —
      // иначе сетка клиента и базы разойдётся на одну серую ячейку (parity
      // ломается, test-icon-index.js падает). Оба файла обязаны совпадать
      // байт-в-байт: клиент строит опечаток живого слота с выровненным белым
      // фоном, сервер — эталонные записи с .flatten(white).
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (maxC > 236 && maxC - minC < 14) {
        r = 255; g = 255; b = 255;
      }
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const delta = max - min;
      let hue = 0;
      if (delta > 0) {
        if (max === r) hue = 60 * (((g - b) / delta) % 6);
        else if (max === g) hue = 60 * (((b - r) / delta) + 2);
        else hue = 60 * (((r - g) / delta) + 4);
      }
      if (hue < 0) hue += 360;
      nibbles.push(
        Math.min(15, Math.floor(hue / 22.5)),
        Math.round((max > 0 ? delta / max : 0) * 15),
        Math.round((max / 255) * 15)
      );
    }
  }
  const gridBytes = Buffer.alloc(96);
  for (let cell = 0; cell < 32; cell += 1) {
    const o = cell * 6;
    gridBytes[cell * 3] = (nibbles[o] << 4) | nibbles[o + 1];
    gridBytes[cell * 3 + 1] = (nibbles[o + 2] << 4) | nibbles[o + 3];
    gridBytes[cell * 3 + 2] = (nibbles[o + 4] << 4) | nibbles[o + 5];
  }

  if (!histPixels) {
    for (let i = 0; i < 64; i += 1) hist[i] = 0;
    for (let i = 0; i < boxW * boxH; i += 1) hist[i % 64] += 1;
  }
  let total = 0;
  for (let i = 0; i < 64; i += 1) total += hist[i];
  const histBytes = Buffer.alloc(64);
  for (let i = 0; i < 64; i += 1) {
    histBytes[i] = total ? Math.round((hist[i] / total) * 255) : 0;
  }

  return {
    aHash: encodeBase64(packBits(aBits)),
    dHash: encodeBase64(packBits(dBits)),
    grid: encodeBase64(gridBytes),
    hist: encodeBase64(histBytes),
    bg: [bg.r, bg.g, bg.b],
    subjectRatio: subjectPixels / (w * h)
  };
}

// ---------------------------------------------------------------------------
// Icon download + sharp decode
// ---------------------------------------------------------------------------

function downloadBuffer(url, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/webp,image/*,*/*' },
      timeout: ICON_TIMEOUT_MS
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && redirectsLeft > 0) {
        response.resume();
        resolve(downloadBuffer(new URL(response.headers.location, url).toString(), redirectsLeft - 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      let size = 0;
      const chunks = [];
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > ICON_MAX_BYTES) {
          request.destroy(new Error('icon is too large'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('icon request timed out')));
    request.on('error', reject);
  });
}

async function computeIconEntry(item, fetchIcon) {
  const candidates = iconUrlCandidates(item.name);
  const load = typeof fetchIcon === 'function' ? fetchIcon : downloadBuffer;
  let buffer = null;
  let usedUrl = candidates[0];
  let lastError = null;
  for (const url of candidates) {
    try {
      buffer = await load(url);
      usedUrl = url;
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!buffer) {
    const fallbackPath = fallbackIconPath(item);
    if (fallbackPath) {
      try {
        buffer = fs.readFileSync(fallbackPath);
        usedUrl = `fallback:${path.basename(fallbackPath)}`;
        console.log(`[icons] using bundled fallback icon for ${item.name}`);
      } catch (err) {
        lastError = err;
      }
    }
  }
  if (!buffer) throw lastError || new Error('icon not found');
  const sharp = getSharp();
  if (!sharp) throw new Error('sharp is unavailable');

  const raw = await sharp(buffer)
    .flatten({ background: ICON_BACKGROUND })
    .resize(64, 64, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const fingerprint = computeFingerprintFromRgb(raw.data, raw.info.width, raw.info.height, ICON_BACKGROUND);
  return {
    id: item.id,
    name: item.name,
    category: item.category || 'pet',
    url: usedUrl,
    aHash: fingerprint.aHash,
    dHash: fingerprint.dHash,
    grid: fingerprint.grid,
    hist: fingerprint.hist
  };
}

function fingerprintKey(entry) {
  return `${entry.aHash}|${entry.dHash}|${entry.grid}|${entry.hist}`;
}

function addAlias(entry, aliasName) {
  if (!entry || !aliasName || entry.name === aliasName) return;
  if (!Array.isArray(entry.aliases)) entry.aliases = [];
  if (!entry.aliases.includes(aliasName)) entry.aliases.push(aliasName);
}

async function runPool(tasks, concurrency, worker) {
  const results = [];
  let cursor = 0;
  const runners = [];
  const run = async () => {
    while (cursor < tasks.length) {
      const current = cursor;
      cursor += 1;
      results[current] = await worker(tasks[current]);
    }
  };
  for (let i = 0; i < Math.min(concurrency, tasks.length); i += 1) runners.push(run());
  await Promise.all(runners);
  return results;
}

async function ensureIndexed(options = {}) {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    if (!getSharp()) return { ok: false, reason: 'SHARP_UNAVAILABLE', count: 0 };
    const values = options.items ? { items: options.items } : require('./valuesService').getValues();
    const items = Array.isArray(values.items) ? values.items : [];
    const fetchIcon = options.fetchIcon || null;

    const current = loadIndex();
    const byId = new Map((current.entries || []).map((entry) => [entry.id, entry]));
    const failures = [];
    const pending = [];

    for (const item of items) {
      if (!item || !item.name || !item.id) continue;
      const existing = byId.get(item.id);
      const category = item.category || 'pet';
      if (existing && existing.name === item.name && (existing.category || 'pet') === category) continue;
      pending.push(item);
    }
    if (pending.length) {
      console.log(`[icons] indexing ${pending.length} icon(s), concurrency ${ICON_CONCURRENCY}`);
      const started = Date.now();
      const results = await runPool(pending, ICON_CONCURRENCY, async (item) => {
        try {
          return await computeIconEntry(item, fetchIcon);
        } catch (err) {
          failures.push({ id: item.id, name: item.name, error: err.message });
          return null;
        }
      });
      for (const entry of results) if (entry) byId.set(entry.id, entry);
      console.log(`[icons] indexed ${results.filter(Boolean).length}/${pending.length} in ${Date.now() - started} ms`);
    }

    const kept = [];
        const validIds = new Set(items.map((item) => item.id));
        const byFingerprint = new Map();
        for (const item of items) {
          const entry = byId.get(item.id);
          if (!entry || !validIds.has(entry.id)) continue;
          // Identical fingerprints (legacy Ride Potion vs Ride-A-Pet Potion, which
          // share one in-game icon) would make every match ambiguous, so the first
          // item keeps the fingerprint and later names become aliases.
          const key = fingerprintKey(entry);
          const owner = byFingerprint.get(key);
          if (owner) {
            addAlias(owner, entry.name);
            continue;
          }
          byFingerprint.set(key, entry);
          kept.push(entry);
        }

    const payload = {
      version: 1,
      source: 'amvgg.com/items',
      updatedAt: new Date().toISOString(),
      background: ICON_BACKGROUND,
      entries: kept,
      failures
    };

    // Keep the previous index when every download failed and nothing is cached:
    // a temporary network error must not wipe a good fingerprint database.
    if (kept.length || !(current.entries || []).length) {
      writeIndex(payload);
      index = payload;
    } else if (failures.length) {
      console.error(`[icons] all icon downloads failed (${failures.length}), keeping previous index`);
    }

    return { ok: true, count: kept.length, failures: failures.length };
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

function getIndex() {
  const payload = loadIndex();
  const categories = (payload.entries || []).reduce((acc, entry) => {
    const key = entry.category || 'pet';
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  return {
    version: payload.version,
    source: payload.source,
    updatedAt: payload.updatedAt,
    background: payload.background || ICON_BACKGROUND,
    count: payload.entries.length,
    categories,
    entries: payload.entries
  };
}

function start(options = {}) {
  loadIndex();
  if (process.env.VALUES_DISABLE_REMOTE === '1' || process.env.ICONS_DISABLE_REMOTE === '1') {
    console.log('[icons] remote indexing disabled, serving cached icon index');
    return { stop, refresh: ensureIndexed, getIndex };
  }

  if (refreshTimer) clearTimeout(refreshTimer);
  const firstDelay = Number(options.firstDelayMs) || 5000;
  refreshTimer = setTimeout(async () => {
    const result = await ensureIndexed();
    if (!result || !result.ok) console.error('[icons] indexing cycle failed:', result && result.reason);
    refreshTimer = setTimeout(function tick() {
      ensureIndexed()
        .then(() => { refreshTimer = setTimeout(tick, INDEX_REFRESH_MS); })
        .catch(() => { refreshTimer = setTimeout(tick, INDEX_REFRESH_MS); });
    }, INDEX_REFRESH_MS);
    if (refreshTimer && typeof refreshTimer.unref === 'function') refreshTimer.unref();
  }, firstDelay);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();

  return { stop, refresh: ensureIndexed, getIndex };
}

function stop() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

module.exports = {
  ICONS_PATH,
  AMVGG_ICON_BASE,
  ICON_BACKGROUND,
  FALLBACK_ICON_DIR,
  iconUrlForName,
  iconUrlCandidates,
  fallbackIconPath,
    fingerprintKey,
    addAlias,
    computeFingerprintFromRgb,
  computeIconEntry,
  ensureIndexed,
  getIndex,
  start,
  stop,
  loadIndex
};