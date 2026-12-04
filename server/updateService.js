'use strict';

/**
 * Update metadata for the Portable client.
 *
 * Resolution order for `GET /api/version`:
 *   1. `server/updates/latest.json` (manual metadata: version + fileName + notes),
 *      but only if its file exists; a newer `*.exe` found on disk wins;
 *   2. the newest `server/updates/*.exe` whose name contains a `major.minor.patch`
 *      version (e.g. `Roblox-RU-Chat-Overlay-Portable-0.7.0-x64.exe`);
 *   3. `client/package.json` version (metadata only, downloadUrl = null).
 *
 * The module is filesystem-only and never throws: a missing folder means
 * "no update published yet".
 */

const fs = require('fs');
const path = require('path');

const UPDATES_DIR_NAME = 'updates';
const LATEST_FILE_NAME = 'latest.json';
const VERSION_IN_NAME = /(\d+)\.(\d+)\.(\d+)/;
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
// Portable-сборка с 0.7.8 называется Voxly-Overlay.exe, без номера версии.
const STABLE_EXE_NAME = 'Voxly-Overlay.exe';

/** VirusTotal: публичная ссылка на отчёт (только https + 64 hex) и статистика движков. */
function normalizeVtUrl(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  const match = /^https:\/\/www\.virustotal\.com\/gui\/file\/([0-9a-f]{64})$/i.exec(clean);
  return match ? `https://www.virustotal.com/gui/file/${match[1].toLowerCase()}` : null;
}

function normalizeVtStats(value) {
  if (!value || typeof value !== 'object') return null;
  const out = {};
  let seen = false;
  for (const field of ['malicious', 'suspicious', 'undetected', 'harmless', 'timeout', 'confirmed-timeout', 'failure', 'type-unsupported']) {
    const n = Number(value[field]);
    if (!Number.isFinite(n) || n < 0) continue;
    out[field] = Math.round(n);
    seen = true;
  }
  return seen ? out : null;
}

/** SHA-256 из latest.json: только 64 hex, иначе поле считается отсутствующим. */
function normalizeSha256(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(clean) ? clean : null;
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

function compareVersionsDesc(a, b) {
  return -(compareVersions(a.version, b.version) || 0);
}

function createUpdateService(options = {}) {
  const updatesDir = path.resolve(
    options.updatesDir || process.env.UPDATES_DIR || path.join(__dirname, UPDATES_DIR_NAME)
  );
  const latestFile = options.latestFile || path.join(updatesDir, LATEST_FILE_NAME);
  const clientPackageFile =
    options.clientPackageFile || path.join(__dirname, '..', 'client', 'package.json');
  const logger = options.logger || console;

  function readClientVersion() {
    try {
      const parsed = JSON.parse(fs.readFileSync(clientPackageFile, 'utf8'));
      return parseVersion(parsed && parsed.version) ? parsed.version.trim() : null;
    } catch (_) {
      return null;
    }
  }

  function scanExeFiles() {
    let names = [];
    try {
      names = fs.readdirSync(updatesDir);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.error(`[updates] не удалось прочитать ${updatesDir}: ${err.message}`);
      }
      return [];
    }

    const files = [];
    for (const name of names) {
      if (path.extname(name).toLowerCase() !== '.exe') continue;
      const fullPath = path.join(updatesDir, name);
      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch (_) {
        continue;
      }
      if (!stat.isFile() || stat.size === 0) continue;
      if (name === STABLE_EXE_NAME) {
        // Версия в имени отсутствует — её подставит getLatest() из latest.json.
        files.push({ fileName: name, version: null, size: stat.size, updatedAt: stat.mtime.toISOString() });
        continue;
      }
      const match = VERSION_IN_NAME.exec(name);
      if (!match) continue;
      files.push({
        fileName: name,
        version: `${match[1]}.${match[2]}.${match[3]}`,
        size: stat.size,
        updatedAt: stat.mtime.toISOString()
      });
    }
    return files.sort(compareVersionsDesc);
  }

  function readLatestJson() {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
    } catch (_) {
      return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;

    const version = parseVersion(parsed.version) ? parsed.version.trim() : null;
    if (!version) {
      logger.error(`[updates] ${latestFile}: поле "version" должно быть major.minor.patch`);
      return null;
    }

    let fileName = null;
    if (typeof parsed.fileName === 'string') fileName = path.basename(parsed.fileName);
    else if (typeof parsed.file === 'string') fileName = path.basename(parsed.file);
    else if (typeof parsed.downloadUrl === 'string') {
      try {
        fileName = decodeURIComponent(new URL(parsed.downloadUrl, 'http://localhost').pathname.split('/').pop() || '');
      } catch (_) {
        fileName = null;
      }
    }
    if (!fileName || path.extname(fileName).toLowerCase() !== '.exe') {
      logger.error(`[updates] ${latestFile}: не указан файл *.exe`);
      return null;
    }
    if (!fs.existsSync(path.join(updatesDir, fileName))) {
      logger.error(`[updates] ${latestFile}: файл ${fileName} ещё не положен в ${updatesDir}`);
      return null;
    }

    return {
      version,
      fileName,
      // 0.8.7: SHA-256 из latest.json уходит в /api/version, чтобы клиент
      // сверил скачанный бинарник до запуска .bat-подмены.
      sha256: normalizeSha256(parsed.sha256),
      notes: typeof parsed.notes === 'string' ? parsed.notes.slice(0, 500) : '',
      // VirusTotal-отчёт для свёрнутого оверлея и сайта: публичная ссылка + счётчики.
      vtUrl: normalizeVtUrl(parsed.vtUrl),
      vtStats: normalizeVtStats(parsed.vtStats)
    };
  }

  function chooseNewest(meta, files) {
    // `latest.json` указывает на Voxly-Overlay.exe без версии в имени:
    // приоритет у метаданных, а не у старого версионированного `.exe`.
    if (meta && meta.fileName === STABLE_EXE_NAME) return { meta };
    const newest = files[0] || null;
    if (meta && (!newest || compareVersions(meta.version, newest.version) >= 0)) return { meta };
    if (newest) return { newest };
    return null;
  }

  function getLatest() {
    const files = scanExeFiles();
    const meta = readLatestJson();

    let chosen = null;
    let source = 'none';

    const pick = chooseNewest(meta, files);
    if (pick && pick.meta) {
      const file = files.find((entry) => entry.fileName === pick.meta.fileName) || null;
      chosen = {
        version: pick.meta.version,
        fileName: pick.meta.fileName,
        notes: pick.meta.notes,
        sha256: pick.meta.sha256 || null,
        vtUrl: pick.meta.vtUrl || null,
        vtStats: pick.meta.vtStats || null,
        size: file ? file.size : 0,
        updatedAt: file ? file.updatedAt : null
      };
      source = 'latest.json';
    } else if (pick && pick.newest) {
      chosen = { ...pick.newest, notes: '' };
      source = 'scan';
    } else {
      const current = readClientVersion();
      if (current) {
        chosen = { version: current, fileName: null, notes: '', size: 0, updatedAt: null };
        source = 'package.json';
      }
    }

    if (!chosen) {
      return { version: null, downloadUrl: null, size: 0, notes: '', sha256: null, fileName: null, updatedAt: null, source: 'none' };
    }

    // Имя без номера версии (Voxly-Overlay.exe) версию из файла не даёт:
    // она берётся из latest.json, а запасной вариант — версия клиента.
    if (!chosen.version) {
      const metaVersion = meta && meta.version ? meta.version : readClientVersion();
      if (!metaVersion) {
        logger.error('[updates] не удалось определить версию обновления');
        return { version: null, downloadUrl: null, size: 0, notes: '', sha256: null, fileName: null, updatedAt: null, source: 'none' };
      }
      chosen.version = metaVersion;
    }

    return {
      version: chosen.version,
      downloadUrl: chosen.fileName ? `/updates/${encodeURIComponent(chosen.fileName)}` : null,
      size: chosen.size || 0,
      notes: chosen.notes || '',
      sha256: chosen.sha256 || null,
      ...(chosen.vtUrl ? { vtUrl: chosen.vtUrl } : {}),
      ...(chosen.vtStats ? { vtStats: chosen.vtStats } : {}),
      fileName: chosen.fileName,
      updatedAt: chosen.updatedAt || null,
      source
    };
  }

  function listFiles() {
    return scanExeFiles()
      // Voxly-Overlay.exe без версии в имени — текущий артефакт, а не архив.
      .filter((entry) => entry.version)
      .map((entry) => ({
        ...entry,
        downloadUrl: `/updates/${encodeURIComponent(entry.fileName)}`
      }));
  }

  /** Extended payload for the web admin panel. */
  function getInfo() {
    const latest = getLatest();
    const files = listFiles();
    return {
      ...latest,
      files,
      updatesDir,
      updatesPath: path.relative(path.join(__dirname, '..'), updatesDir).replace(/\\/g, '/'),
      latestFileExists: fs.existsSync(latestFile),
      clientVersion: readClientVersion()
    };
  }

  return { updatesDir, latestFile, getLatest, listFiles, getInfo, refresh: getInfo };
}

module.exports = {
  createUpdateService,
  parseVersion,
  compareVersions,
  ...createUpdateService()
};