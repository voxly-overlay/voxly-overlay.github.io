'use strict';

// ============================================================================
// 0.9.6 — серверная копия иконок предметов с amvgg.com.
//
// Зачем: клиентский оверлей (v0.9.5, живой скрин) не рисовал <img> с прямым
// https://amvgg.com/items/<Name>.webp, хотя CSP это разрешает, а тот же URL
// отдаёт 200 image/webp. Поэтому чат, пикер поиска WFL и строки «Я отдаю» /
// «Мне дают» берут картинку с того же origin, что и страница ('self' в CSP):
//   GET /api/amvgg-icons/<encodeURIComponent(Name)>.webp
//
// Скачанный файл кладётся в server/data/item-icons-cache/ и отдаётся с диска.
// Параллельные запросы одного предмета схлопываются в одно скачивание.
// Сеть/таймаут/битый ответ -> 502 из памяти (без кеширования), клиент по
// onerror откатывается на прямой amvgg-URL.
// ============================================================================

const fs = require('fs');
const path = require('path');
const https = require('https');
const { iconUrlCandidates } = require('./iconIndexService');

const AMVGG_ICON_BASE = 'https://amvgg.com/items/';
const CACHE_DIR = path.join(__dirname, 'data', 'item-icons-cache');
const TIMEOUT_MS = 10000;
const MAX_BYTES = 4 * 1024 * 1024;
// Сколько файлов держим на диске (иконки ~5-6 КБ, 2000 файлов ≈ 12 МБ).
const MAX_CACHED_FILES = 2000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
// Имя предмета: буквы, цифры, пробел, дефис, апостроф, точка, скобки, +, &, /.
// Этого хватает всем предметам Adopt Me и полностью исключает «../» (SSRF).
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 。.'’()\-+&/]*$/;
const MAX_NAME_LENGTH = 80;

/** @type {Map<string, Promise<Buffer>>} «filesystem-safe имя» -> скачивание */
const inFlight = new Map();

function safeFileNameFromRoute(rawParam) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawParam || ''));
  } catch (err) {
    return null;
  }
  const name = decoded.replace(/\.webp$/i, '').trim();
  if (!name || name.length > MAX_NAME_LENGTH) return null;
  if (!SAFE_NAME.test(name)) return null;
  if (name.includes('..') || /[/\\]/.test(name)) return null;
  return name;
}

function cachePathFor(name) {
  // Один файл на предмет; символы Windows-запрещённые заменяем.
  const fileName = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') + '.webp';
  return { fileName, fullPath: path.join(CACHE_DIR, fileName) };
}

/**
 * Отпечаток настоящей картинки: RIFF....WEBP / PNG / GIF / JPEG.
 * HTML-заглушка Tuna (или любой прокси) не должна попасть в кеш и в браузер.
 */
function looksLikeImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const head = buffer.subarray(0, 12).toString('latin1');
  if (head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP') return true;
  if (head.slice(1, 4) === 'PNG') return true;
  if (head.slice(0, 3) === 'GIF') return true;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return true;
  return false;
}

/** 0.9.9: заголовок, которым Tuna.am разрешает не показывать свою HTML-заглушку. */
const TUNA_SKIP_HEADER = 'tuna-skip-browser-warning';

function downloadIcon(name) {
  // 0.9.38: apostrophes (`S'mores Raccoon`) 404 on the raw form — amvgg stores
  // that icon as `Smores Raccoon.webp`. Reuse the indexer's candidate list.
  const candidates = iconUrlCandidates(name);
  const attempt = (idx) => new Promise((resolve, reject) => {
    const url = candidates[idx];
    const request = https.get(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/webp,image/*,*/*',
        // 0.9.9: некоторые CDN-фронты отдают HTML вместо картинки браузерным UA.
        // Заголовок безобиден для amvgg и обязателен, если иконки когда-нибудь
        // будут ходить через туннель.
        [TUNA_SKIP_HEADER]: '1'
      },
      timeout: TIMEOUT_MS
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        reject(new Error(`redirect ${response.statusCode}`));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          request.destroy();
          reject(new Error('icon too large'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        if (!buffer.length) {
          reject(new Error('empty icon'));
          return;
        }
        // 0.9.9: не кешируем и не отдаём HTML-заглушку вместо картинки.
        if (!looksLikeImageBuffer(buffer)) {
          reject(new Error('not an image'));
          return;
        }
        resolve(buffer);
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
  });
  const attemptInOrder = (i) => attempt(i).catch((err) => (
    i < candidates.length ? attemptInOrder(i + 1) : Promise.reject(err)
  ));
  return attemptInOrder(0);
}

function pruneCache() {
  try {
    const entries = fs.readdirSync(CACHE_DIR)
      .filter((file) => file.endsWith('.webp'))
      .map((file) => {
        const full = path.join(CACHE_DIR, file);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch (err) { mtime = 0; }
        return { full, mtime };
      });
    if (entries.length <= MAX_CACHED_FILES) return;
    entries.sort((a, b) => a.mtime - b.mtime);
    for (const entry of entries.slice(0, entries.length - MAX_CACHED_FILES)) {
      try { fs.rmSync(entry.full, { force: true }); } catch (err) { /* ignore */ }
    }
  } catch (err) {
    // Каталога ещё нет — чистить нечего.
  }
}

/**
 * Иконка предмета: сначала диск, затем скачивание + запись на диск.
 * @returns {Promise<Buffer>}
 */
async function getIconBuffer(name) {
  const { fullPath } = cachePathFor(name);
  try {
    const cached = await fs.promises.readFile(fullPath);
    if (cached.length) return cached;
  } catch (err) {
    // Нет в кеше — качаем.
  }

  const key = fullPath;
  if (inFlight.has(key)) return inFlight.get(key);

  const task = (async () => {
    const buffer = await downloadIcon(name);
    try {
      await fs.promises.mkdir(CACHE_DIR, { recursive: true });
      const tmp = `${fullPath}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, buffer);
      await fs.promises.rename(tmp, fullPath);
      pruneCache();
    } catch (err) {
      console.error('[icons] не удалось закешировать иконку:', name, err.message);
    }
    return buffer;
  })();

  inFlight.set(key, task);
  try {
    return await task;
  } finally {
    inFlight.delete(key);
  }
}

/** Express-обработчик GET /api/amvgg-icons/:name */
async function handleIconRequest(req, res) {
  const name = safeFileNameFromRoute((req.params && req.params.name) || '');
  if (!name) {
    res.status(400).json({ error: 'icon_bad_name' });
    return;
  }
  try {
    const buffer = await getIconBuffer(name);
    res.set('Content-Type', 'image/webp');
    res.set('Cache-Control', 'public, max-age=259200');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    res.status(502).json({ error: 'icon_unavailable', reason: err.message });
  }
}

module.exports = {
  AMVGG_ICON_BASE,
  CACHE_DIR,
  TUNA_SKIP_HEADER,
  safeFileNameFromRoute,
  looksLikeImageBuffer,
  getIconBuffer,
  handleIconRequest
};
