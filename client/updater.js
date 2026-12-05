'use strict';

/**
 * Core auto-updater for Roblox RU Chat Overlay.
 *
 * Electron-free on purpose (unit-testable with plain Node):
 *   - strict semver `major.minor.patch` comparison;
 *   - GET /api/version with the Tuna-safe header + JSON content-type check;
 *   - streamed `.exe` download with percent progress, size and PE (`MZ`) checks;
 *   - generation of a temporary `.bat` that waits for the running process,
 *     replaces the Portable `.exe`, starts the new build and removes temp files.
 *
 * main.js keeps the Electron-specific parts (app.isPackaged, shell, IPC).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

const TUNA_SKIP_HEADER = 'tuna-skip-browser-warning';
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_UPDATE_BYTES = 512 * 1024 * 1024; // 512 MiB guard
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const UPDATE_FILE_PATTERN = /\.exe$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Потоковый SHA-256 файла (0.8.7). Хеш считается по 1 МиБ-блокам, поэтому
 * 80-мегабайтный Portable не читается в память целиком. Возвращает
 * `{ ok, sha256, size }` или `{ ok:false, code, reason }` — не бросает.
 */
function computeFileSha256(filePath) {
  return new Promise((resolve) => {
    let hash;
    let size = 0;
    let stream;
    try {
      hash = crypto.createHash('sha256');
      stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    } catch (err) {
      resolve({ ok: false, code: 'HASH_FAILED', reason: `Не удалось прочитать файл для хеша: ${err.message}` });
      return;
    }
    stream.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.on('error', (err) => {
      resolve({ ok: false, code: 'HASH_FAILED', reason: `Ошибка чтения файла при хешировании: ${err.message}` });
    });
    stream.on('end', () => {
      resolve({ ok: true, sha256: hash.digest('hex'), size });
    });
  });
}

function normalizeExpectedSha256(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase().replace(/^sha256:/, '');
  return SHA256_PATTERN.test(clean) ? clean : null;
}

/**
 * Сверка скачанного обновления с ожидаемым SHA-256 из latest.json.
 * `expected` пустой → `{ ok:true, skipped:true }` (старые серверы без поля),
 * но размер и PE-заголовок уже проверены в downloadUpdate. Несовпадение —
 * это всегда стоп: файл удаляется вызывающей стороной.
 */
async function verifyDownloadedFile(filePath, expectedSha256) {
  const expected = normalizeExpectedSha256(expectedSha256);
  if (!expected) return { ok: true, skipped: true, sha256: null };
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, code: 'NO_FILE', reason: 'Скачанный файл обновления не найден.' };
  }
  const result = await computeFileSha256(filePath);
  if (!result.ok) return result;
  if (!result.size) return { ok: false, code: 'EMPTY_FILE', reason: 'Скачанный файл пуст.' };
  if (result.sha256 !== expected) {
    return {
      ok: false,
      code: 'HASH_MISMATCH',
      reason: `SHA-256 не совпал: ожидался ${expected.slice(0, 12)}…, получен ${result.sha256.slice(0, 12)}…`,
      expected,
      actual: result.sha256
    };
  }
  return { ok: true, sha256: result.sha256, size: result.size };
}

/** Удаляет файл и его возможные остатки (`*.part`) — best effort, не бросает. */
function removeFileQuietly(filePath) {
  if (!filePath) return;
  for (const target of [filePath, `${filePath}.part`]) {
    try {
      fs.rmSync(target, { force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Strict semver comparison. Returns 1 when `a` > `b`, -1 when `a` < `b`,
 * 0 when equal, and null when either side is not `major.minor.patch`.
 */
function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

function isNewerVersion(remote, local) {
  return compareSemver(remote, local) === 1;
}

function requestStream(url, options = {}, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (_) {
      reject(new Error(`Некорректный URL: ${url}`));
      return;
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      reject(new Error(`Неподдерживаемый протокол: ${target.protocol}`));
      return;
    }

    const client = target.protocol === 'https:' ? https : http;
    const request = client.get(
      target,
      {
        headers: { [TUNA_SKIP_HEADER]: '1', ...(options.headers || {}) },
        timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
        // Update requests are one-shot; keep-alive sockets would go stale after
        // a server restart and surface as ECONNRESET.
        agent: false
      },
      (response) => {
        const status = response.statusCode || 0;
        const location = response.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
          response.resume();
          let nextUrl;
          try {
            nextUrl = new URL(location, target).toString();
          } catch (_) {
            reject(new Error('Сервер вернул некорректный redirect.'));
            return;
          }
          resolve(requestStream(nextUrl, options, redirectsLeft - 1));
          return;
        }
        resolve({ response, url: target.toString() });
      }
    );

    request.on('timeout', () => request.destroy(new Error('Сервер не ответил вовремя.')));
    request.on('error', (err) => reject(err));
  });
}

function readBody(response, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    response.setEncoding('utf8');
    response.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        response.destroy(new Error('Ответ сервера слишком большой.'));
        return;
      }
      body += chunk;
    });
    response.on('end', () => resolve(body));
    response.on('error', reject);
  });
}

function normalizeVersionPayload(payload, serverUrl) {
  if (!payload || typeof payload !== 'object') return null;
  const version = parseSemver(payload.version) ? payload.version.trim() : null;
  if (!version) return null;

  const rawUrl = typeof payload.downloadUrl === 'string' ? payload.downloadUrl.trim() : '';
  let downloadUrl = null;
  if (rawUrl) {
    try {
      downloadUrl = new URL(rawUrl, serverUrl).toString();
    } catch (_) {
      downloadUrl = null;
    }
  }

  return {
    version,
    downloadUrl,
    size: Number(payload.size) > 0 ? Number(payload.size) : 0,
    sha256: normalizeExpectedSha256(payload.sha256),
    notes: typeof payload.notes === 'string' ? payload.notes.slice(0, 500) : '',
    fileName: fileNameFromUrl(downloadUrl) || (typeof payload.fileName === 'string' ? path.basename(payload.fileName) : null)
  };
}

async function fetchVersionInfo(serverUrl, options = {}) {
  const base = String(serverUrl || '').replace(/\/+$/, '');
  if (!base) {
    return { ok: false, code: 'NO_SERVER', reason: 'URL сервера не задан.' };
  }

  let response;
  try {
    ({ response } = await requestStream(`${base}/api/version`, { timeoutMs: options.timeoutMs }));
  } catch (err) {
    return { ok: false, code: 'NETWORK', reason: `Сервер недоступен: ${err.message}` };
  }

  if ((response.statusCode || 0) !== 200) {
    response.resume();
    return { ok: false, code: `HTTP_${response.statusCode}`, reason: `Сервер вернул ${response.statusCode}.` };
  }

  const contentType = String(response.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    response.resume();
    return {
      ok: false,
      code: 'BAD_CONTENT_TYPE',
      reason: 'Сервер вернул не JSON (возможно, заглушка Tuna).'
    };
  }

  let payload;
  try {
    payload = JSON.parse(await readBody(response));
  } catch (err) {
    return { ok: false, code: 'BAD_JSON', reason: `Некорректный ответ /api/version: ${err.message}` };
  }

  const info = normalizeVersionPayload(payload, base);
  if (!info) {
    return { ok: false, code: 'BAD_VERSION', reason: 'Сервер вернул некорректную версию.' };
  }
  return { ok: true, ...info };
}

/**
 * Compare the server version with the running client version.
 * `available` is true only when the remote version is strictly newer.
 */
async function checkForUpdate({ serverUrl, currentVersion, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const local = parseSemver(currentVersion);
  if (!local) {
    return { ok: false, code: 'BAD_LOCAL_VERSION', reason: `Версия клиента некорректна: ${currentVersion}` };
  }

  const info = await fetchVersionInfo(serverUrl, { timeoutMs });
  if (!info.ok) return info;

  const available = compareSemver(info.version, currentVersion) === 1;
  if (available && !info.downloadUrl) {
    return { ok: false, code: 'NO_DOWNLOAD', reason: `Версия ${info.version} на сервере без файла обновления.` };
  }
  return { ok: true, available, currentVersion, ...info };
}

/**
 * Постоянное имя Portable-сборки: без номера версии, чтобы авто-обновление
 * подменяло файл на месте, а ярлыки пользователя (рабочий стол, Startup)
 * никогда не ссылались на удалённый `...-0.7.4-x64.exe`.
 */
const STABLE_EXE_NAME = 'Voxly-Overlay.exe';

function fileNameFromUrl(downloadUrl) {
  if (!downloadUrl) return null;
  try {
    const pathname = new URL(downloadUrl, 'http://localhost').pathname;
    const base = decodeURIComponent(pathname.split('/').pop() || '');
    if (!base || !UPDATE_FILE_PATTERN.test(base)) return null;
    return path.basename(base);
  } catch (_) {
    return null;
  }
}

function defaultFileName() {
  return STABLE_EXE_NAME;
}

/**
 * Имя файла, под которым обновление сохраняется во временную папку.
 * Всегда `Voxly-Overlay.exe`: даже если сервер отдаёт версионированное имя,
 * временная копия называется так же, как подменяемый файл.
 */
function normalizeUpdateFileName(fileName) {
  const base = typeof fileName === 'string' ? path.basename(fileName.trim()) : '';
  if (!base || !UPDATE_FILE_PATTERN.test(base)) return STABLE_EXE_NAME;
  return base;
}

/**
 * Каталоги, из которых авто-обновление НЕ может подменить бинарник:
 *  - `%TEMP%` / `%TMP%` / `%LOCALAPPDATA%\Temp` и любые их подкаталоги
 *    (Portable-лаунчер распаковывает сборку в `Temp\<random>\`);
 *  - сама папка `voxly-update-*` (туда скачивается новая версия).
 * Такой процесс живёт одноразово: `copy /Y` вернёт `Access is denied`
 * и следующая замена уйдёт в `:run_from_temp`, то есть в никуда.
 */
function isTransientInstallDir(dir, env = process.env) {
  if (typeof dir !== 'string' || !dir.trim()) return false;
  let resolved;
  try {
    resolved = path.resolve(dir);
  } catch (_) {
    return false;
  }
  const lower = resolved.toLowerCase();
  const candidates = [env.TEMP, env.TMP, os.tmpdir()].filter((v) => typeof v === 'string' && v.trim());
  if (os.platform() === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    if (typeof localAppData === 'string' && localAppData.trim()) {
      candidates.push(path.join(localAppData, 'Temp'));
    }
  }
  for (const candidate of candidates) {
    let base;
    try {
      base = path.resolve(candidate).toLowerCase();
    } catch (_) {
      continue;
    }
    if (lower === base || lower.startsWith(`${base}${path.sep}`)) return true;
  }
  return /voxly-update-[^\/]+$/i.test(lower);
}

/**
 * Решает, КУДА и КАК ставить обновление. Вынесено из main.js, чтобы все три
 * ветки (portable-лаунчер, обычный каталог, транзиентный Temp) проверялись
 * unit-тестом без Electron.
 *
 *  1. `PORTABLE_EXECUTABLE_FILE` задан и существует → путь лаунчера, `portable`.
 *  2. Он задан, но файла нет → явная ошибка `PORTABLE_FILE_MISSING`.
 *  3. Не задан, `execPath` вне Temp → сам `execPath`, `exec`.
 *  4. Не задан, `execPath` в Temp → ошибка `TRANSIENT_INSTALL_DIR` (не тихий
 *     `fallback`: пользователь должен узнать, что сборка не обновляема).
 */
function resolveInstallTarget(options = {}) {
  const env = options.env || process.env;
  const execPath = typeof options.execPath === 'string' ? options.execPath : process.execPath;
  const fsImpl = options.fs || fs;
  const portable = typeof env.PORTABLE_EXECUTABLE_FILE === 'string' ? env.PORTABLE_EXECUTABLE_FILE.trim() : '';

  if (portable) {
    let exists = false;
    try {
      exists = !!fsImpl.existsSync(portable) && fsImpl.statSync(portable).isFile();
    } catch (_) {
      exists = false;
    }
    if (!exists) {
      return {
        ok: false,
        code: 'PORTABLE_FILE_MISSING',
        mode: 'portable',
        targetPath: null,
        reason: `Portable-лаунчер не найден: ${portable}. Перезапустите Voxly-Overlay.exe вручную.`
      };
    }
    return { ok: true, mode: 'portable', targetPath: portable };
  }

  if (typeof execPath !== 'string' || !execPath.trim()) {
    return {
      ok: false,
      code: 'NO_EXEC_PATH',
      mode: null,
      targetPath: null,
      reason: 'Не удалось определить путь запущенного .exe.'
    };
  }

  const execDir = path.dirname(execPath);
  if (isTransientInstallDir(execDir, env)) {
    return {
      ok: false,
      code: 'TRANSIENT_INSTALL_DIR',
      mode: 'transient',
      targetPath: null,
      reason:
        'Voxly запущен из временной папки (распакованная сборка), такую копию нельзя обновить на месте. ' +
        'Скачайте Voxly-Overlay.exe по ссылке из релиза и запускайте его с рабочего стола.'
    };
  }

  return { ok: true, mode: 'exec', targetPath: execPath };
}

function prepareDownloadDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-update-'));
}

/**
 * Убирает остатки прошлых запусков (0.8.7): временные папки `voxly-update-*`
 * с `*.tmp` / `*.old` внутри и брошенные `voxly-update-*.{bat,vbs,log}`.
 * Папки новее `keepMs` не трогаем — рядом может идти живое обновление.
 * Возвращает счётчик удалённых записей; никогда не бросает.
 */
function cleanupStaleUpdates(dir = os.tmpdir(), keepMs = 10 * 60 * 1000) {
  let removed = 0;
  const now = Date.now();
  const isStale = (name, stats) => {
    if (!stats.isDirectory() && !stats.isFile()) return false;
    const started = Math.min(stats.mtimeMs || 0, stats.ctimeMs || 0) || 0;
    return now - started > keepMs;
  };

  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return 0;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry);
    // Файлы обновления: `<база>.tmp`, `<база>.old`, `<база>.part` из скрипта.
    const isLooseTemp = /\.(tmp|old|part)$/i.test(entry) && /voxly/i.test(entry);
    const isUpdateDir = entry.startsWith('voxly-update-');
    const isScript = /^voxly-update-[\w.-]+\.(bat|vbs|log)$/i.test(entry);
    if (!isLooseTemp && !isUpdateDir && !isScript) continue;
    try {
      const stats = fs.statSync(full);
      if (!isStale(entry, stats)) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed += 1;
    } catch (_) {
      /* файл занят другим процессом — пропускаем */
    }
  }
  return removed;
}

function isValidPeFile(filePath) {
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 2) return false;
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(2);
    const read = fs.readSync(fd, header, 0, 2, 0);
    return read === 2 && header[0] === 0x4d && header[1] === 0x5a; // "MZ"
  } catch (_) {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
  }
}

/**
 * Stream an update `.exe` to disk. Resolves with `{ ok, path, size }` or
 * `{ ok:false, code, reason }` — never throws.
 */
/**
 * Хвосты прошлых попыток скачивания: `.part` (текущая/оборванная загрузка),
 * `.tmp` и `.old` от .bat-скрипта. Набор совпадает с тем, что создаём мы и
 * скрипт подмены, поэтому перед новым скачиванием папку обновления чистим.
 */
const STALE_UPDATE_SUFFIXES = ['.part', '.tmp', '.old'];

function staleUpdatePaths(destPath) {
  if (!destPath) return [];
  return STALE_UPDATE_SUFFIXES.map((suffix) => `${destPath}${suffix}`);
}

/**
 * Удаляет остатки неудачных обновлений рядом с `destPath`.
 * Никогда не бросает: занятый файл (другой процесс держит `.old`) —
 * не повод валить всё обновление.
 * Возвращает массив удалённых путей (для лога/теста).
 */
function cleanupStaleDownloadFiles(destPath) {
  const removed = [];
  for (const candidate of staleUpdatePaths(destPath)) {
    try {
      if (!fs.existsSync(candidate)) continue;
      fs.rmSync(candidate, { force: true });
      removed.push(candidate);
    } catch (err) {
      console.warn(`[updater] не удалось удалить остаток ${path.basename(candidate)}: ${err.message}`);
    }
  }
  return removed;
}

function downloadUpdate({
  serverUrl,
  downloadUrl,
  destPath,
  expectedSize = 0,
  expectedSha256 = null,
  onProgress = null,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  return (async () => {
    if (!downloadUrl) {
      return { ok: false, code: 'NO_URL', reason: 'Не передан URL файла обновления.' };
    }
    if (!destPath) {
      return { ok: false, code: 'NO_DEST', reason: 'Не передан путь сохранения обновления.' };
    }

    let target;
    try {
      target = new URL(downloadUrl, serverUrl || undefined).toString();
    } catch (_) {
      return { ok: false, code: 'BAD_URL', reason: `Некорректный URL обновления: ${downloadUrl}` };
    }

    try {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
    } catch (err) {
      return { ok: false, code: 'FS_ERROR', reason: `Не удалось создать папку: ${err.message}` };
    }

    // 0.9.48: остатки прошлой (неудачной) попытки не должны лежать рядом с
    // новым файлом — иначе .bat подмены видит старый `.old`/`.tmp`.
    const removedStale = cleanupStaleDownloadFiles(destPath);
    if (removedStale.length) {
      console.log(`[updater] очищены остатки прошлого обновления: ${removedStale.map((p) => path.basename(p)).join(', ')}`);
    }

    let response;
    try {
      ({ response } = await requestStream(target, { timeoutMs }));
    } catch (err) {
      const reason = `Не удалось скачать обновление с ${target}: ${err.message}`;
      console.error(`[updater:download] ${reason}`);
      return { ok: false, code: 'NETWORK', reason };
    }

    if ((response.statusCode || 0) !== 200) {
      response.resume();
      const reason = `Сервер вернул ${response.statusCode} при скачивании ${target}.`;
      console.error(`[updater:download] ${reason}`);
      return { ok: false, code: `HTTP_${response.statusCode}`, reason };
    }

    const total = Number(response.headers['content-length']) || Number(expectedSize) || 0;
    if (total > MAX_UPDATE_BYTES) {
      response.resume();
      return { ok: false, code: 'TOO_LARGE', reason: 'Файл обновления превышает допустимый размер.' };
    }

    const partPath = `${destPath}.part`;
    const stream = fs.createWriteStream(partPath);
    let received = 0;
    let lastPercent = -1;
    let failure = null;

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const settle = (fn, value) => {
          if (settled) return;
          settled = true;
          fn(value);
        };

        response.on('data', (chunk) => {
          received += chunk.length;
          if (received > MAX_UPDATE_BYTES) {
            failure = { code: 'TOO_LARGE', reason: 'Файл обновления превышает допустимый размер.' };
            response.destroy(new Error('too large'));
            return;
          }
          if (!stream.write(chunk)) response.pause();
          if (total > 0 && typeof onProgress === 'function') {
            const percent = Math.min(100, Math.floor((received / total) * 100));
            if (percent !== lastPercent) {
              lastPercent = percent;
              try {
                onProgress(percent);
              } catch (err) {
                console.error('[updater:progress]', err);
              }
            }
          }
        });
        stream.on('drain', () => response.resume());
        response.on('end', () => settle(resolve));
        response.on('error', (err) => settle(reject, err));
        stream.on('error', (err) => settle(reject, err));
      });

      if (failure) throw Object.assign(new Error(failure.reason), failure);

      const finished = new Promise((resolve, reject) => {
        stream.on('finish', resolve);
        stream.on('error', reject);
      });
      stream.end();
      await finished;

      const stat = fs.statSync(partPath);
      if (!stat.size) {
        throw Object.assign(new Error('Скачанный файл пуст.'), { code: 'EMPTY_FILE' });
      }
      if (total > 0 && stat.size !== total) {
        throw Object.assign(new Error(`Размер файла ${stat.size} не совпал с ожидаемым ${total}.`), {
          code: 'SIZE_MISMATCH'
        });
      }
      if (!isValidPeFile(partPath)) {
        throw Object.assign(new Error('Скачанный файл не является валидным PE-файлом (нет заголовка MZ).'), {
          code: 'BAD_EXE'
        });
      }

      // 0.8.7: целостность. Хеш считается по уже закрытому .part-файлу до
      // подмены имени, поэтому повреждённый/подменённый бинарник не станет
      // `Voxly-Overlay.exe` и не уйдёт в .bat-скрипт обновления.
      const hashExpected = normalizeExpectedSha256(expectedSha256);
      if (hashExpected) {
        const actual = await computeFileSha256(partPath);
        if (!actual.ok) {
          throw Object.assign(new Error(actual.reason || 'Не удалось посчитать SHA-256.'), { code: actual.code });
        }
        if (actual.sha256 !== hashExpected) {
          const reason =
            `SHA-256 не совпал: ожидался ${hashExpected.slice(0, 12)}…, получен ${actual.sha256.slice(0, 12)}… ` +
            'Скорее всего на сервере уже вышел новый релиз — обновление будет перезапрошено.';
          console.error(`[updater:download] ${reason}`);
          throw Object.assign(new Error(reason), { code: 'HASH_MISMATCH' });
        }
      }

      try {
        fs.rmSync(destPath, { force: true });
      } catch (_) {
        /* ignore */
      }
      fs.renameSync(partPath, destPath);
      return { ok: true, path: destPath, size: stat.size, total, sha256: hashExpected || null };
    } catch (err) {
      try {
        stream.destroy();
      } catch (_) {
        /* ignore */
      }
      try {
        fs.rmSync(partPath, { force: true });
      } catch (_) {
        /* ignore */
      }
      console.error('[updater:download]', err.message);
      return {
        ok: false,
        code: err.code || 'DOWNLOAD_FAILED',
        reason: err.message || 'Не удалось скачать обновление.'
      };
    }
  })();
}

function escapeBatchValue(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Пустое значение пути для .bat.');
  }
  if (/["\r\n]/.test(value)) {
    throw new Error('Путь для .bat содержит недопустимые символы.');
  }
  // В .bat символ % запускает подстановку переменной — экранируем удвоением.
  return value.replace(/%/g, '%%');
}

/**
 * Единственная строка VBS-обёртки: запускает .bat через WScript.Shell.Run
 * с window style 0 (vbHide) и не ждёт его завершения.
 *
 * `wscript.exe` — GUI-приложение (подсистема WINDOWS), поэтому при старте
 * не создаёт console/conhost вообще. `cmd.exe /c` на Windows 11 открывает
 * окно Windows Terminal даже с CREATE_NO_WINDOW-флагами у родителя, из-за
 * чего на весь экран появлялось чёрное окно с `find /I` и `ping`.
 * Аргумент-скрипт приходит как WScript.Arguments(0) и оборачивается в кавычки.
 */
const HIDE_WRAPPER_LINE = 'CreateObject("WScript.Shell").Run """" & WScript.Arguments(0) & """", 0, False';

function buildVbsScript() {
  return [
    "' Voxly: запуск скрипта обновления полностью без окна консоли.",
    "' Использование: wscript.exe voxly-update.vbs <путь-к-временному-.bat>",
    HIDE_WRAPPER_LINE,
    ''
  ].join('\r\n');
}

/**
 * Build the swap script. Kept ASCII-only: cmd.exe misparses UTF-8 text.
 *
 * Почему 0.8.3: на живом ПК Windows выдавала системное окно
 * `Не удаётся найти "Voxly-Overlay.exe"`. Причины две — старое имя файла без
 * папки в `start` (рабочая папка не передавалась, и оболочка искала exe по
 * своей cwd) и слишком короткое ожидание родительского лаунчера Portable.
 *
 * Порядок работы (безопасный, никогда не оставляет пользователя без .exe):
 *   1. ждёт завершения `pid` до `waitSeconds` (по умолчанию 10 c) по CSV-выводу
 *      tasklist; на `killAfterSeconds` (по умолчанию 5 c) добивает лаунчер
 *      `taskkill /F /PID`;
 *   2. `copy /Y` нового файла поверх старого — до 5 попыток с паузой 1 c,
 *      после каждой попытки проверяет `if exist "%TARGET_EXE%"`;
 *   3. если антивирус/блокировка не дают перезаписать — `move /Y` старого в
 *      `.old` (Windows разрешает это даже для запущенного файла, потому что
 *      меняется только имя записи), затем ещё одна попытка `copy /Y`;
 *   4. если и это не вышло — запускает новый `.exe` напрямую из временной
 *      папки, чтобы у пользователя всегда была работающая программа;
 *   5. запускает обновлённый `.exe` строго по абсолютному пути и с рабочей
 *      папкой: `start "" /D "%TARGET_DIR%" "%TARGET_EXE%"`.
 * Старый `.exe` до успешного копирования не удаляется никогда.
 */
function buildUpdateScript({
  downloadedPath,
  targetPath,
  pid,
  logPath,
  vbsPath = null,
  waitSeconds = 10,
  killAfterSeconds = 5,
  copyAttempts = 5,
  imageKill = false
}) {
  const src = escapeBatchValue(downloadedPath);
  const dst = escapeBatchValue(targetPath);
  const log = escapeBatchValue(logPath || path.join(os.tmpdir(), 'voxly-update.log'));
  const vbs = escapeBatchValue(vbsPath || path.join(os.tmpdir(), 'voxly-update.vbs'));
  const processId = Number.isInteger(Number(pid)) && Number(pid) > 0 ? String(pid) : '';
  const ticks = Math.max(1, Math.min(600, Math.ceil(Number(waitSeconds) || 10)));
  // Каждая итерация ожидания — `ping -n 2` ≈ 1 c, поэтому тики = секунды.
  const killTicks = Math.max(1, Math.min(ticks, Math.ceil(Number(killAfterSeconds) || 5)));
  const tries = Math.max(1, Math.min(20, Math.ceil(Number(copyAttempts) || 5)));

  return [
    '@echo off',
    'setlocal EnableExtensions',
    `set "SRC=${src}"`,
    `set "DST=${dst}"`,
    `set "VBS=${vbs}"`,
    `set "PID=${processId}"`,
    `set "LOG=${log}"`,
    // Абсолютные пути к системным утилитам: у процесса, запущенного из среды
    // с git-bash/MSYS в PATH, `find` резолвится в GNU find и падает на `/I`,
    // из-за чего ожидание PID молча пропускалось.
    'set "SYS=%SystemRoot%\\System32"',
    // findstr ищем точное поле PID в CSV-выводе tasklist ("1234" в кавычках).
    'set NEEDLE="%PID%"',
    'for %%I in ("%DST%") do (',
    '  set "TARGET_DIR=%%~dpI"',
    '  set "TARGET_EXE=%%~nxI"',
    '  set "TARGET_EXE_FULL=%%~fI"',
    ')',
    'if "%TARGET_DIR:~-1%"=="\\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"',
    // 0.9.42: флаг приходит из launchUpdateScript() — он знает путь живого
    // процесса, поэтому добивание по имени безопасно только для СВОЕГО .exe.
    // Иначе ручной запуск второй копии с тем же именем был бы убит зря.
    `set "KILL_IMAGE=${imageKill ? '1' : '0'}"`,
    // Старая копия: рядом с целевым файлом, имя + .old (не трогаем до копии).
    'set "OLD=%TARGET_EXE_FULL%.old"',
    'set /a WAITED=0',
    '',
    ':wait_loop',
    'if "%PID%"=="" goto install',
    '"%SYS%\\tasklist.exe" /FI "PID eq %PID%" /NH /FO CSV 2>nul | "%SYS%\\findstr.exe" /C:%NEEDLE% >nul',
    'if errorlevel 1 goto install',
    'set /a WAITED+=1',
    `if %WAITED% GEQ ${ticks} goto install`,
    `if %WAITED% GEQ ${killTicks} goto force_kill`,
    '>nul "%SYS%\\ping.exe" -n 2 127.0.0.1',
    'goto wait_loop',
    '',
    ':force_kill',
    // 0.9.42: `/T` добивает дерево. Portable-лаунчер и распакованная копия
    // держат GPU/utility/renderer-дети того же .exe: без `/T` они переживают
    // родителя, держат файл открытым, и `copy /Y` возвращает Access denied.
    '"%SYS%\\taskkill.exe" /T /F /PID %PID% >nul 2>&1',
    // Страховка по образу процесса — только когда меняем собственный .exe.
    'if "%KILL_IMAGE%"=="1" "%SYS%\\taskkill.exe" /F /T /IM "%TARGET_EXE%" >nul 2>&1',
    '>nul "%SYS%\\ping.exe" -n 2 127.0.0.1',
    '',
    ':settle_loop',
    '"%SYS%\\tasklist.exe" /FI "PID eq %PID%" /NH /FO CSV 2>nul | "%SYS%\\findstr.exe" /C:%NEEDLE% >nul',
    'if errorlevel 1 goto install',
    'set /a WAITED+=1',
    `if %WAITED% GEQ ${ticks} goto install`,
    '>nul "%SYS%\\ping.exe" -n 2 127.0.0.1',
    'goto settle_loop',
    '',
    ':install',
    'set /a COPY_TRIES=0',
    '',
    ':copy_loop',
    'copy /Y "%SRC%" "%DST%" >nul 2>&1',
    'if errorlevel 1 goto copy_retry',
    // Копия успешна только если на месте ФАЙЛ: `if exist` истинно и для каталога,
    // а copy /Y молча кладёт содержимое внутрь него.
    'if exist "%DST%\\*" goto copy_retry',
    'if exist "%DST%" goto copied',
    '',
    ':copy_retry',
    'set /a COPY_TRIES+=1',
    `if %COPY_TRIES% GEQ ${tries} goto try_move`,
    '>nul "%SYS%\\ping.exe" -n 2 127.0.0.1',
    'goto copy_loop',
    '',
    // Блокировка антивирусом: переименовываем старый файл и пробуем ещё раз.
    ':try_move',
    'if not exist "%DST%" goto move_loop',
    'if exist "%DST%\\*" goto run_from_temp',
    'move /Y "%DST%" "%OLD%" >nul 2>&1',
    'set /a COPY_TRIES=0',
    '',
    ':move_loop',
    'set /a COPY_TRIES+=1',
    'copy /Y "%SRC%" "%DST%" >nul 2>&1',
    'if errorlevel 1 goto move_next',
    'if exist "%DST%\\*" goto move_next',
    'if exist "%DST%" goto copied',
    '',
    ':move_next',
    `if %COPY_TRIES% GEQ ${tries} goto run_from_temp`,
    '>nul "%SYS%\\ping.exe" -n 2 127.0.0.1',
    'goto move_loop',
    '',
    ':copied',
    'del /F /Q "%OLD%" >nul 2>&1',
    'del /F /Q "%VBS%" >nul 2>&1',
    'start "" /D "%TARGET_DIR%" "%TARGET_EXE%"',
    '(goto) 2>nul & del /F /Q "%~f0" >nul 2>&1',
    'exit /b 0',
    '',
    // Последний рубеж: запускаем скачанный файл прямо из временной папки.
    ':run_from_temp',
    '> "%LOG%" echo [%DATE% %TIME%] Update: cannot replace "%DST%", running "%SRC%" instead',
    'del /F /Q "%VBS%" >nul 2>&1',
    'start "" /D "%~dp0" "%SRC%"',
    '(goto) 2>nul & del /F /Q "%~f0" >nul 2>&1',
    'exit /b 2',
    ''
  ].join('\r\n');
}

/**
 * Пишет пару временных файлов в `dir` (по умолчанию os.tmpdir()):
 * `voxly-update-<pid>-<ts>.bat` и рядом `.vbs` с VB-обёрткой.
 * Возвращает `{ scriptPath, vbsPath }`.
 */
function writeUpdateScript({
  downloadedPath,
  targetPath,
  pid = process.pid,
  logPath,
  waitSeconds = 10,
  imageKill = false,
  dir = os.tmpdir()
}) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `voxly-update-${pid}-${Date.now()}`);
  const scriptPath = `${base}.bat`;
  const vbsPath = `${base}.vbs`;
  const script = buildUpdateScript({
    downloadedPath,
    targetPath,
    pid,
    logPath,
    waitSeconds,
    vbsPath,
    imageKill
  });
  // CRLF обязателен: с LF-переводами cmd.exe путает метки `:label` и `goto`
  // (скрипт перескакивал ветки и запускал целевой файл из чужой папки).
  fs.writeFileSync(scriptPath, script.replace(/\r?\n/g, '\r\n'), { encoding: 'utf8' });
  fs.writeFileSync(vbsPath, buildVbsScript().replace(/\r?\n/g, '\r\n'), { encoding: 'utf8' });
  return { scriptPath, vbsPath };
}

/**
 * Запускает .bat через скрытую VBS-обёртку: `wscript.exe <vbs> <bat>`.
 * Отсоединённый GUI-процесс переживает `app.quit()` и не показывает окно.
 * Resolves with `{ ok, scriptPath, vbsPath, logPath }` or `{ ok:false, ... }`.
 */
function launchUpdateScript({
  downloadedPath,
  targetPath,
  pid = process.pid,
  logPath = null,
  waitSeconds = 10,
  imageKill = false,
  dir = os.tmpdir(),
  spawnFn = spawn
}) {
  try {
    if (!downloadedPath || !fs.existsSync(downloadedPath)) {
      return { ok: false, code: 'NO_FILE', reason: 'Скачанный файл обновления не найден.' };
    }
    if (!targetPath) {
      return { ok: false, code: 'NO_TARGET', reason: 'Не найден путь текущего Portable .exe.' };
    }
    const log = logPath || path.join(dir, `voxly-update-${pid}.log`);
    const { scriptPath, vbsPath } = writeUpdateScript({
      downloadedPath,
      targetPath,
      pid,
      logPath: log,
      waitSeconds,
      imageKill,
      dir
    });
    const child = spawnFn('wscript.exe', [vbsPath, scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: dir
    });
    // Без слушателя асинхронный ENOENT уронил бы главный процесс.
    if (child && typeof child.on === 'function') {
      child.on('error', (err) => console.error('[updater:vbs]', err.message));
    }
    if (child && typeof child.unref === 'function') child.unref();
    return { ok: true, scriptPath, vbsPath, logPath: log };
  } catch (err) {
    return { ok: false, code: 'SCRIPT_FAILED', reason: `Не удалось создать скрипт обновления: ${err.message}` };
  }
}

module.exports = {
  STABLE_EXE_NAME,
  parseSemver,
  compareSemver,
  isNewerVersion,
  fetchVersionInfo,
  checkForUpdate,
  downloadUpdate,
  cleanupStaleDownloadFiles,
  staleUpdatePaths,
  fileNameFromUrl,
  defaultFileName,
  normalizeUpdateFileName,
  prepareDownloadDir,
  isTransientInstallDir,
  resolveInstallTarget,
  cleanupStaleUpdates,
  computeFileSha256,
  verifyDownloadedFile,
  removeFileQuietly,
  isValidPeFile,
  buildVbsScript,
  buildUpdateScript,
  writeUpdateScript,
  launchUpdateScript
};
