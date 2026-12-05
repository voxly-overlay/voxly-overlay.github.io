'use strict';

/**
 * Проверка сборки на VirusTotal через публичный VT v3 API.
 *
 * Что делает:
 *   1. читает ключ из process.env.VT_API_KEY или из server/.env (ключ в .gitignore);
 *   2. GET /api/v3/files/{sha256} — если отчёт есть, возвращает его;
 *   3. при 404 — запрашивает reserved upload URL (GET /api/v3/files/upload_url)
 *      и заливает файл, затем ждёт завершения анализа (GET /analyses/{id});
 *   4. на любой ошибке (нет ключа, сеть, лимиты) возвращает null — релиз не прерывается.
 *
 * Использование (programmatically, из deploy-github.js):
 *   const { scanVirusTotal } = require('./vt-scan');
 *   const result = await scanVirusTotal({ exePath, sha256 });
 *
 * CLI (для ручной проверки):
 *   node server/scripts/vt-scan.js client/dist/rel945/Voxly-Overlay.exe
 *
 * Ключ НИКОГДА не печатается и не логируется.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const ENV_PATH = path.join(ROOT, 'server', '.env');
const API_HOST = 'www.virustotal.com';
const API_PREFIX = '/api/v3';
const POLL_INTERVAL_MS = 20000;
const POLL_MAX_ATTEMPTS = 30; // до 10 минут ожидания анализа
// /files/{id} принимает до 32 МБ напрямую; для больших файлов VT даёт upload_url.
const DIRECT_UPLOAD_LIMIT = 32 * 1024 * 1024;

/** Читает VT_API_KEY из окружения или из server/.env. Возвращает строку или null. */
function readApiKey(env = process.env) {
  if (env.VT_API_KEY && String(env.VT_API_KEY).trim()) return String(env.VT_API_KEY).trim();
  try {
    const raw = fs.readFileSync(ENV_PATH, 'utf8');
    const line = raw.split(/\r?\n/).find((l) => /^\s*VT_API_KEY\s*=/.test(l));
    if (!line) return null;
    const value = line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '');
    return value || null;
  } catch (_) {
    return null;
  }
}

/**
 * 0.9.48: VT отдаёт абсолютные URL — upload_url для файлов >32 МБ живёт на
 * bigfiles.virustotal.com. Раньше такой адрес клался в `path` при жёстком
 * `host: API_HOST`, и загрузка уходила на www.virustotal.com/api/v3/files/2026/…
 * => 404 (именно так падали релизы 0.9.46/0.9.47).
 * Абсолютный адрес разбираем целиком, относительный — с префиксом /api/v3.
 */
function buildTarget(pathname) {
  const raw = String(pathname || '');
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    const fullPath = `${url.pathname}${url.search || ''}`;
    return { protocol: url.protocol, hostname: url.hostname, path: fullPath, hostHeader: url.host };
  }
  const normalized = raw.startsWith('/api/') ? raw : `${API_PREFIX}${raw.startsWith('/') ? '' : '/'}${raw}`;
  return { protocol: 'https:', hostname: API_HOST, path: normalized, hostHeader: API_HOST };
}

/** HTTP(S)-запрос. Тело ответа всегда строкой; ключ в ошибках не упоминаем. */
function httpRequest({ method = 'GET', pathname, body = null, headers = {}, timeoutMs = 60000 }) {
  const target = buildTarget(pathname);
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: target.hostname,
      method,
      path: target.path,
      headers: {
        'User-Agent': 'Voxly-Deploy/1.0',
        ...(body && Buffer.isBuffer(body)
          ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length }
          : {}),
        ...headers
      },
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => {
      req.destroy(new Error(`VirusTotal: таймаут ${method} ${pathname}`));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** Урезаем тело ошибки до 200 символов — без ключей и лишнего шума. */
function shortError(text) {
  return String(text || '').slice(0, 200).replace(/\s+/g, ' ');
}

/** Статистика скана в нормализованном виде (все поля — числа). */
function normalizeStats(data) {
  const a = (data && data.attributes) || {};
  const stats = a.last_analysis_stats || {};
  const out = {};
  for (const key of ['malicious', 'suspicious', 'undetected', 'harmless', 'timeout', 'confirmed-timeout', 'failure', 'type-unsupported']) {
    if (typeof stats[key] === 'number') out[key] = stats[key];
  }
  return out;
}

function vtFileUrl(sha256) {
  return `https://www.virustotal.com/gui/file/${sha256}`;
}

/** Стабильный ISO-момент: из отчёта (UTC) или текущая дата. */
function scannedAtIso(data, fallbackDate = new Date()) {
  const ts = data && data.attributes && data.attributes.last_analysis_date;
  if (typeof ts === 'number' && ts > 0) {
    return new Date(ts * 1000).toISOString();
  }
  return fallbackDate.toISOString();
}

/**
 * Главная точка входа. Возвращает:
 *   { vtUrl, vtStats, vtScannedAt, sha256 } — при успехе;
 *   null — если ключа нет или произошла ошибка (релиз не прерываем).
 */
async function scanVirusTotal({ exePath, sha256 = null, log = console }) {
  try {
    const apiKey = readApiKey();
    if (!apiKey) {
      log.log && log.log('[vt-scan] VT_API_KEY не найден (process.env или server/.env) — скан пропущен');
      return null;
    }
    if (!exePath || !fs.existsSync(exePath)) {
      log.log && log.log(`[vt-scan] Файл не найден: ${exePath} — скан пропущен`);
      return null;
    }
    const stat = fs.statSync(exePath);
    if (!stat.isFile() || stat.size === 0) {
      log.log && log.log(`[vt-scan] Пустой файл: ${exePath} — скан пропущен`);
      return null;
    }

    const digest = sha256 || crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
    const known = await httpRequest({
      pathname: `/api/v3/files/${digest}`,
      headers: { Accept: 'application/json', 'x-apikey': apiKey }
    });

    if (known.status === 200) {
      const data = parseJson(known.text) && parseJson(known.text).data;
      if (data) {
        log.log && log.log(`[vt-scan] отчёт уже есть в VT (sha256=${digest.slice(0, 12)}…): ${normalizeStats(data).malicious}/${Object.values(normalizeStats(data)).reduce((s, n) => s + n, 0)} движков`);
        return { vtUrl: vtFileUrl(digest), vtStats: normalizeStats(data), vtScannedAt: scannedAtIso(data), sha256: digest };
      }
    }

    if (known.status === 404) {
      log.log && log.log(`[vt-scan] отчёта нет (404) — загружаю файл (${stat.size} байт)…`);
      let uploadPath;
      if (stat.size <= DIRECT_UPLOAD_LIMIT) {
        uploadPath = '/api/v3/files';
      } else {
        const urlRes = await httpRequest({
          pathname: '/api/v3/files/upload_url',
          headers: { Accept: 'application/json', 'x-apikey': apiKey }
        });
        if (urlRes.status !== 200) {
          log.log && log.log(`[vt-scan] upload_url недоступен: HTTP ${urlRes.status} ${shortError(urlRes.text)} — скан пропущен`);
          return null;
        }
        const parsed = parseJson(urlRes.text);
        const bigUrl = parsed && (typeof parsed.data === 'string' ? parsed.data : parsed.data && parsed.data.url);
        if (!bigUrl) {
          log.log && log.log('[vt-scan] upload_url пуст в ответе — скан пропущен');
          return null;
        }
        uploadPath = bigUrl;
        log.log && log.log(`[vt-scan] файл > 32 МБ — особый upload_url (${new URL(bigUrl).hostname})`);
      }

      const fileBuf = fs.readFileSync(exePath);
      const boundary = '----VoxlyVT' + crypto.randomBytes(12).toString('hex');
      const fileName = path.basename(exePath);
      const head = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
      const body = Buffer.concat([head, fileBuf, tail]);

      const uploadRes = await httpRequest({
        method: 'POST',
        pathname: uploadPath,
        body,
        headers: {
          Accept: 'application/json',
          'x-apikey': apiKey,
          'Content-Type': `multipart/form-data; boundary=${boundary}`
        },
        timeoutMs: 15 * 60 * 1000
      });
      if (uploadRes.status !== 200 && uploadRes.status !== 201) {
        const hint = uploadRes.status === 404
          ? ' (upload_url одноразовый, ~10 минут жизни: истёк или запрос ушёл не на тот хост)'
          : '';
        log.log && log.log(`[vt-scan] загрузка не удалась: HTTP ${uploadRes.status} ${shortError(uploadRes.text)}${hint} — скан пропущен`);
        return null;
      }

      const uploadParsed = parseJson(uploadRes.text);
      const analysisId = uploadParsed && uploadParsed.data && uploadParsed.data.id;
      if (!analysisId) {
        log.log && log.log('[vt-scan] в ответе загрузки нет id анализа — скан пропущен');
        return null;
      }
      log.log && log.log(`[vt-scan] файл загружен, жду анализ (id=${String(analysisId).slice(0, 18)}…)…`);

      for (let attempt = 1; attempt <= POLL_MAX_ATTEMPTS; attempt += 1) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        const poll = await httpRequest({
          pathname: `/api/v3/analyses/${encodeURIComponent(String(analysisId))}`,
          headers: { Accept: 'application/json', 'x-apikey': apiKey }
        });
        const pollParsed = parseJson(poll.text);
        const attrs = pollParsed && pollParsed.data && pollParsed.data.attributes;
        const st = attrs && attrs.status;
        if (st === 'completed') {
          const finalRes = await httpRequest({
            pathname: `/api/v3/files/${digest}`,
            headers: { Accept: 'application/json', 'x-apikey': apiKey }
          });
          const finalData = parseJson(finalRes.text) && parseJson(finalRes.text).data;
          if (finalData) {
            const stats = normalizeStats(finalData);
            log.log && log.log(`[vt-scan] анализ завершён: ${stats.malicious}/${Object.values(stats).reduce((s, n) => s + n, 0)} движков нашли угрозы`);
            return { vtUrl: vtFileUrl(digest), vtStats: stats, vtScannedAt: scannedAtIso(finalData), sha256: digest };
          }
          log.log && log.log(`[vt-scan] анализ завершён, но отчёт ${finalRes.status === 404 ? 'ещё не появился (404)' : `не прочитан (HTTP ${finalRes.status})`} — возвращаю url без статистики`);
          return { vtUrl: vtFileUrl(digest), vtStats: null, vtScannedAt: new Date().toISOString(), sha256: digest };
        }
        if (poll.status === 404 || st === 'queued' || st === 'waiting' || poll.status === 200) {
          log.log && log.log(`[vt-scan] попытка ${attempt}/${POLL_MAX_ATTEMPTS}: статус=${st || 'unknown'}`);
          continue;
        }
        log.log && log.log(`[vt-scan] статус анализа неизвестен (HTTP ${poll.status}) — продолжаю ждать`);
      }
      log.log && log.log('[vt-scan] анализ не завершился за отведённое время — возвращаю url без статистики');
      return { vtUrl: vtFileUrl(digest), vtStats: null, vtScannedAt: new Date().toISOString(), sha256: digest };
    }

    // 401/403/429 и прочее — не блокируем релиз.
    log.log && log.log(`[vt-scan] VT ответил ${known.status}: ${shortError(known.text)} — скан пропущен`);
    return null;
  } catch (err) {
    log.log && log.log(`[vt-scan] ошибка сети/чтения: ${err && err.message ? err.message : err} — скан пропущен`);
    return null;
  }
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('node server/scripts/vt-scan.js <путь к .exe> [sha256]');
    process.exitCode = 1;
  } else {
    scanVirusTotal({ exePath: target, sha256: process.argv[3] || null })
      .then((res) => {
        if (!res) {
          console.log('[vt-scan] результат: null (скан не выполнен)');
          process.exitCode = 2;
          return;
        }
        console.log(JSON.stringify(res, null, 2));
      })
      .catch((err) => {
        console.error('[vt-scan] необработанная ошибка:', err && err.message ? err.message : err);
        process.exitCode = 1;
      });
  }
}

module.exports = { scanVirusTotal, readApiKey, vtFileUrl, normalizeStats, buildTarget, API_HOST };
