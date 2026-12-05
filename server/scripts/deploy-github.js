'use strict';

/**
 * Публикация релиза Voxly на GitHub одной командой.
 *
 * Что делает:
 *   1. читает токен из server/github.secret.json (файл в .gitignore);
 *   2. загружает сайт (site/index.html) и ассеты в ветку main через Contents API;
 *   3. создаёт (или обновляет) релиз с тегом версии;
 *   4. загружает Portable .exe как asset release (`Voxly-Overlay.exe`);
 *   5. проверяет результат по HTTP: страница GitHub Pages содержит версию,
 *      прямая ссылка на asset отдаёт 200.
 *
 * Использование:
 *   node server/scripts/deploy-github.js                 # версия из client/package.json
 *   node server/scripts/deploy-github.js --version 0.7.8
 *   node server/scripts/deploy-github.js --dry-run       # показать план без записи
 *   node server/scripts/deploy-github.js --skip-site     # только релиз и asset
 *   node server/scripts/deploy-github.js --site-only     # только сайт (без релиза и asset)
 *
 * Токен НИКОГДА не печатается и не логируется: все запросы чистим в error-хендлерах.
 * Зависимостей нет — только встроенные модули Node (https, fs, path).
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { scanVirusTotal } = require('./vt-scan');

const ROOT = path.join(__dirname, '..', '..');
const SECRET_PATH = path.join(ROOT, 'server', 'github.secret.json');
const CLIENT_PACKAGE = path.join(ROOT, 'client', 'package.json');
const SITE_DIR = path.join(ROOT, 'site');
const EXE_NAME = 'Voxly-Overlay.exe';
// 0.9.20: dist/Voxly-Overlay.exe бывает залочен запущенным оверлеем, поэтому
// свежая сборка лежит в собственной папке вывода (--win portable
// -c.directories.output=dist/rel920). Если она есть — публикуем её.
const CLIENT_VERSION = JSON.parse(fs.readFileSync(CLIENT_PACKAGE, 'utf8')).version;
const REL_DIR = 'rel' + String(CLIENT_VERSION).replace(/\./g, '').replace(/^0+(?=\d)/, '');
const EXE_CANDIDATES = [
  path.join(ROOT, 'client', 'dist', REL_DIR, EXE_NAME),
  path.join(ROOT, 'client', 'dist', EXE_NAME)
];
const EXE_PATH = EXE_CANDIDATES.find((p) => fs.existsSync(p)) || EXE_CANDIDATES[1];
const RELEASE_NAME_PREFIX = 'Voxly Overlay';
const PAGES_HOST = 'voxly-overlay.github.io';
const API = 'api.github.com';
const BRANCH = 'main';
// Потолок GitHub Releases на один asset: 2 ГБ, здесь защитный лимит 512 МБ.
const MAX_ASSET_BYTES = 512 * 1024 * 1024;

function parseArgs(argv) {
  const args = { dryRun: false, skipSite: false, skipRelease: false, siteOnly: false, version: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--skip-site') args.skipSite = true;
    else if (arg === '--skip-release') args.skipRelease = true;
    else if (arg === '--site-only') { args.siteOnly = true; args.skipRelease = true; }
    else if (arg === '--version') args.version = argv[index + 1] || null;
    else if (arg.startsWith('--version=')) args.version = arg.slice('--version='.length);
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

function readSecret() {
  let raw;
  try {
    raw = fs.readFileSync(SECRET_PATH, 'utf8');
  } catch (err) {
    throw new Error(
      `Не найден ${path.relative(ROOT, SECRET_PATH)} (${err.code || err.message}). ` +
      'Создай файл {"token": "...", "repo": "owner/repo"} — он уже в .gitignore.'
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Некорректный JSON в ${path.relative(ROOT, SECRET_PATH)}: ${err.message}`);
  }
  const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
  const repo = typeof parsed.repo === 'string' ? parsed.repo.trim() : '';
  if (!token) throw new Error('В github.secret.json пустое поле "token".');
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error('В github.secret.json поле "repo" должно быть в формате owner/repo.');
  }
  return { token, repo };
}

function readClientVersion() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CLIENT_PACKAGE, 'utf8'));
    return pid(parsed && parsed.version) ? String(parsed.version).trim() : null;
  } catch (_) {
    return null;
  }
}

function pid(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value.trim());
}

/** Скрывает токен в текстах ошибок: он может попасть в ответ прокси. */
function redact(text, token) {
  const source = String(text || '');
  if (!token) return source;
  return source.split(token).join('***');
}

function request({ method = 'GET', host = API, pathname, token, body, headers = {}, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    const req = https.request(
      {
        host,
        method,
        path: pathname,
        headers: {
          'User-Agent': 'voxly-deploy-script',
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Length': payload.length } : {}),
          ...headers
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, text, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('GitHub не ответил вовремя')));
    req.on('error', (err) => reject(err));
    if (payload) req.write(payload);
    req.end();
  });
}

function describe(res, token) {
  if (res.json && res.json.message) return `${res.status} ${res.json.message}`;
  return `${res.status} ${redact(res.text, token).slice(0, 200)}`;
}

/* ===== 1. Сайт через Contents API ======================================== */

function collectSiteFiles(dir, base = dir) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSiteFiles(full, base));
    } else if (entry.isFile()) {
      out.push({ absolute: full, repositoryPath: path.relative(base, full).replace(/\\/g, '/') });
    }
  }
  return out;
}

async function getRemoteFile({ repo, token, filePath, ref }) {
  const res = await request({
    pathname: `/repos/${repo}/contents/${encodeURIComponent(filePath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(ref)}`,
    token
  });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`Не удалось прочитать ${filePath}: ${describe(res, token)}`);
  return res.json;
}

/**
 * Загружает один файл в репозиторий. `site/` в репозитории — корень сайта,
 * поэтому `site/index.html` кладётся как `index.html`.
 */
async function putFile({ repo, token, filePath, localPath, message, commit, dryRun, content: override }) {
  const content = override !== undefined ? Buffer.from(String(override), 'utf8') : fs.readFileSync(localPath);
  const existing = await getRemoteFile({ repo, token, filePath, ref: BRANCH });
  const sha = existing && existing.sha ? existing.sha : null;

  if (existing && typeof existing.content === 'string') {
    const remote = Buffer.from(existing.content.replace(/\n/g, ''), 'base64');
    // GitHub перекодирует CRLF: сравниваем без \r, иначе вечный «изменено».
    if (remote.toString('utf8').replace(/\r\n/g, '\n') === content.toString('utf8').replace(/\r\n/g, '\n')) {
      return { filePath, status: 'unchanged' };
    }
  }

  if (dryRun) return { filePath, status: sha ? 'would-update' : 'would-create' };

  const res = await request({
    method: 'PUT',
    pathname: `/repos/${repo}/contents/${encodeURIComponent(filePath).replace(/%2F/g, '/')}`,
    token,
    body: {
      message,
      content: content.toString('base64'),
      branch: BRANCH,
      ...(sha ? { sha } : {})
    }
  });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`Не удалось загрузить ${filePath}: ${describe(res, token)}`);
  }
  return { filePath, status: sha ? 'updated' : 'created', commit, sha: res.json && res.json.commit ? res.json.commit.sha : null };
}

async function publishSite({ repo, token, version, dryRun, vt = null }) {
  if (!fs.existsSync(SITE_DIR)) throw new Error(`Папка сайта не найдена: ${SITE_DIR}`);
  // VT-ссылки обновляем до сбора файлов: GitHub Pages получает уже актуальный href.
  const indexPath = path.join(SITE_DIR, 'index.html');
  const localIndexHtml = fs.readFileSync(indexPath, 'utf8');
  let vtHtml = localIndexHtml;
  if (vt && vt.vtUrl) {
    const rewritten = rewriteVtLinks(localIndexHtml, vt);
    if (rewritten.changed) {
      vtHtml = rewritten.html;
      if (!dryRun) fs.writeFileSync(indexPath, vtHtml, 'utf8');
      console.log(`  VT-ссылки обновлены в index.html: ${vt.vtUrl}`);
    }
  }
  const files = collectSiteFiles(SITE_DIR);
  const results = [];
  // index.html первым: именно его проверяет верификация.
  files.sort((a, b) => (a.repositoryPath === 'index.html' ? -1 : b.repositoryPath === 'index.html' ? 1 : a.repositoryPath.localeCompare(b.repositoryPath)));

  for (const file of files) {
    const result = await putFile({
      repo,
      token,
      filePath: file.repositoryPath,
      localPath: file.absolute,
      message: `v${version}: обновление сайта`,
      commit: `v${version} site`,
      dryRun,
      ...(file.repositoryPath === 'index.html' && vtHtml !== localIndexHtml ? { content: vtHtml } : {})
    });
    results.push(result);
  }
  return results;
}

/* ===== 2. Релиз и asset ================================================== */

/**
 * SHA-256 файла сборки: считается потоком, поэтому не держит 80 МБ в памяти.
 * Пользователи сверяют хеш с отчётом Kaspersky OpenTIP и с latest.json.
 */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Дописывает/заменяет строку SHA-256 в тексте релиза.
 * Идемпотентно: повторная публикация не плодит дубликаты.
 */
function withHashNote(body, sha256) {
  const cleaned = String(body || '')
    .split('\n')
    .filter((line) => !/^\s*SHA-256:/i.test(line))
    .join('\n')
    .replace(/\s+$/, '');
  return `${cleaned}\n\nSHA-256: ${sha256}`;
}

/**
 * Число движков, реально проверивших файл: `undetected + harmless`. Именно эта
 * цифра идёт в текст бейджа — «Проверено <N> антивирусами». `null`, если
 * статистики нет или поле `undetected` отсутствует.
 */
function vtEngineCount(vt) {
  if (!vt || !vt.vtStats) return null;
  const stats = vt.vtStats;
  if (typeof stats.undetected !== 'number') return null;
  const harmless = typeof stats.harmless === 'number' ? stats.harmless : 0;
  return stats.undetected + harmless;
}

/** Чистый отчёт: ни детектов, ни подозрений. */
function vtIsClean(vt) {
  if (!vt || !vt.vtStats) return false;
  const { malicious, suspicious } = vt.vtStats;
  return malicious === 0 && (typeof suspicious !== 'number' || suspicious === 0);
}

/** Число детектов в отчёте VT (malicious) или null, если статистики нет. */
function vtDetections(vt) {
  if (!vt || !vt.vtStats) return null;
  const value = vt.vtStats.malicious;
  return typeof value === 'number' ? value : null;
}

/** Идемпотентно ставит/обновляет строку `VirusTotal: <url> (<N> детектов)` в теле релиза.
 * Повторный деплой не плодит дубликаты и обновляет устаревшую ссылку.
 */
function withVtNote(body, vt) {
  if (!vt || !vt.vtUrl) return String(body || '');
  const detections = vtDetections(vt);
  const line = `VirusTotal: ${vt.vtUrl} (${detections === null ? 'без статистики' : `${detections} детектов`})`;
  const cleaned = String(body || '')
    .split('\n')
    .filter((row) => !/^\s*VirusTotal:/i.test(row))
    .join('\n')
    .replace(/\s+$/, '');
  return `${cleaned}\n${line}`;
}

/**
 * Синхронизирует server/updates/latest.json с опубликованным релизом:
 * version, fileName, size, notes и sha256. Файл лежит вне /site и служит
 * манифестом для авто-обновлений клиента.
 */
function syncLatestJson({ version, sha256, size, vt = null }) {
  const latestPath = path.join(ROOT, 'server', 'updates', 'latest.json');
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
  } catch (_) {
    current = {};
  }
  const next = {
    version,
    fileName: EXE_NAME,
    size,
    sha256
  };
  // VT-данные перезаписываем только при успешном скане; иначе оставляем прежние.
  if (vt && vt.vtUrl) {
    next.vtUrl = vt.vtUrl;
    next.vtStats = vt.vtStats || null;
    next.vtScannedAt = vt.vtScannedAt || new Date().toISOString();
  } else if (current.vtUrl) {
    next.vtUrl = current.vtUrl;
    next.vtStats = current.vtStats || null;
    next.vtScannedAt = current.vtScannedAt || null;
  }
  next.notes = current.notes || `Voxly Overlay v${version}`;
  fs.mkdirSync(path.dirname(latestPath), { recursive: true });
  fs.writeFileSync(latestPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log(`  latest.json обновлён (version=${version}, sha256=${sha256.slice(0, 12)}…)`);
}

async function ensureRelease({ repo, token, version, dryRun, sha256, vt = null }) {
  const tag = `v${version}`;
  const name = `${RELEASE_NAME_PREFIX} v${version}`;
  const baseBody = sha256 ? withHashNote(releaseNotes(version), sha256) : releaseNotes(version);
  const desiredBody = vt && vt.vtUrl ? withVtNote(baseBody, vt) : baseBody;
  const found = await request({ pathname: `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, token });

  if (found.status === 200 && found.json) {
    const patch = {};
    if (found.json.name !== name) patch.name = name;
    // Тело релиза обновляем, если хеш отсутствует/устарел или VT-ссылка другая.
    const bodyText = found.json.body || '';
    const hashStale = Boolean(sha256) && !new RegExp(`SHA-256:\\s*${sha256}`, 'i').test(bodyText);
    const vtStale = Boolean(vt && vt.vtUrl) && !bodyText.includes(vt.vtUrl);
    if (hashStale || vtStale) {
      patch.body = desiredBody;
    }
    if (Object.keys(patch).length && !dryRun) {
      const patched = await request({
        method: 'PATCH',
        pathname: `/repos/${repo}/releases/${found.json.id}`,
        token,
        body: patch
      });
      if (patched.status !== 200) throw new Error(`Не удалось обновить релиз ${tag}: ${describe(patched, token)}`);
    }
    return { tag, name, id: found.json.id, created: false, htmlUrl: found.json.html_url, bodyPatched: Boolean(patch.body) };
  }
  if (found.status !== 404) throw new Error(`Не удалось проверить релиз ${tag}: ${describe(found, token)}`);
  if (dryRun) return { tag, name, id: null, created: true, dryRun: true };

  const created = await request({
    method: 'POST',
    pathname: `/repos/${repo}/releases`,
    token,
    body: {
      tag_name: tag,
      target_commitish: BRANCH,
      name,
      body: desiredBody,
      draft: false,
      prerelease: false
    }
  });
  if (created.status !== 201) throw new Error(`Не удалось создать релиз ${tag}: ${describe(created, token)}`);
  return { tag, name, id: created.json.id, created: true, htmlUrl: created.json.html_url };
}

/**
 * Подставляет актуальный VT-отчёт в `site/index.html`: `#vt-trust-badge` и все
 * ссылки `a.vt-report-link`. Возвращает { html, changed }.
 * Если VT-отчёта нет — файл не меняется (старые ссылки остаются валидными).
 */
function rewriteVtLinks(html, vt) {
  if (!vt || !vt.vtUrl) return { html, changed: false };
  const url = String(vt.vtUrl);
  let next = String(html);

  // 1. href у бейджа в hero.
  next = next.replace(
    /(<a\b[^>]*\bid="vt-trust-badge"[\s\S]*?\bhref=")([^"]*)(")/,
    `$1${url}$3`
  );

  // 2. href у всех инлайн-ссылок на отчёт VT.
  next = next.replace(/<a\b[^>]*\bclass="[^"]*\bvt-report-link\b[^"]*"[^>]*>/g, (tag) =>
    tag.replace(/\bhref="[^"]*"/, `href="${url}"`)
  );

  // 3. Текст бейджа/ссылки и title — по фактическому отчёту VT.
  // Для чистого отчёта (0 детектов и 0 подозрений) пишем человеческим языком
  // реальное число проверивших движков: «Проверено <N> антивирусами…».
  const detections = vtDetections(vt);
  if (detections !== null) {
    const engines = vtEngineCount(vt);
    const badgeText = vtIsClean(vt) && engines
      ? `Проверено ${engines} антивирусами на VirusTotal — угроз не найдено ↗`
      : `VirusTotal: ${detections} детектов ↗`;
    next = next.replace(
      /(id="vt-trust-badge"[\s\S]*?<span class="trust-badge__text">)([^<]*)(<\/span>)/,
      `$1${badgeText}$3`
    );
    const clean = vtIsClean(vt);
    next = next.replace(/<a\b[^>]*\bclass="[^"]*\bvt-report-link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/g,
      (tag) => {
        const open = tag.slice(0, tag.indexOf('>') + 1);
        return `${open}${clean ? 'VirusTotal — угроз не найдено' : `VirusTotal (${detections} детектов)`}</a>`;
      }
    );
  }

  return { html: next, changed: next !== html };
}

/**
 * Тело релиза строится из `server/updates/latest.json` (`notes`), чтобы описание
 * на GitHub всегда совпадало с тем, что получают авто-обновлением. Хардкод
 * списка изменений раньше отставал от сборки на несколько версий (0.8.0 → 0.8.8).
 */
function releaseNotes(version) {
  let notes = '';
  try {
    const latestPath = path.join(__dirname, '..', 'updates', 'latest.json');
    notes = String((JSON.parse(fs.readFileSync(latestPath, 'utf8')) || {}).notes || '').trim();
  } catch (err) {
    console.warn(`[deploy] latest.json не прочитан (${err.message}) — описание без списка изменений`);
  }

  const lines = [`Voxly Overlay v${version}`, ''];
  if (notes) lines.push(notes, '');
  lines.push(
    'Скачать: `Voxly-Overlay.exe` — портативная сборка без установки.',
    'Целостность файла проверяется по SHA-256 ниже: он же отдаётся в `/api/version`.'
  );
  return lines.join('\n');
}

/** Загружает asset: байты идут потоком в два запроса (POST + redirect на uploads). */
async function uploadAsset({ repo, token, releaseId, assetPath, assetName, dryRun }) {
  const stat = fs.statSync(assetPath);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Файл для релиза пуст: ${assetPath}`);
  if (stat.size > MAX_ASSET_BYTES) throw new Error('Asset превышает 512 МБ.');

  // В dry-run релиза ещё нет в GitHub — список assets не запрашиваем.
  let same = null;
  if (releaseId) {
    const existingList = await request({ pathname: `/repos/${repo}/releases/${releaseId}/assets?per_page=100`, token });
    if (existingList.status !== 200) throw new Error(`Не удалось прочитать assets: ${describe(existingList, token)}`);
    same = (existingList.json || []).find((asset) => asset.name === assetName) || null;
  }

  if (same && same.size === stat.size) {
    return { assetName, status: 'unchanged', size: stat.size, browserUrl: same.browser_download_url };
  }
  if (dryRun) return { assetName, status: same ? 'would-replace' : 'would-upload', size: stat.size };

  if (same) {
    const removed = await request({
      method: 'DELETE',
      pathname: `/repos/${repo}/releases/assets/${same.id}`,
      token
    });
    if (removed.status !== 204) throw new Error(`Не удалось удалить старый asset: ${describe(removed, token)}`);
  }

  const uploaded = await uploadBytes({ repo, token, releaseId, assetPath, assetName, size: stat.size });
  return { assetName, status: same ? 'replaced' : 'uploaded', size: uploaded.size, browserUrl: uploaded.browserUrl };
}

function uploadBytes({ repo, token, releaseId, assetPath, assetName, size }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: 'uploads.github.com',
        method: 'POST',
        path: `/repos/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`,
        headers: {
          'User-Agent': 'voxly-deploy-script',
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': size
        },
        timeout: 10 * 60 * 1000
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (_) {
            json = null;
          }
          if (res.statusCode === 201 && json) {
            resolve({ size: json.size, browserUrl: json.browser_download_url });
          } else {
            reject(new Error(`Загрузка asset не удалась: ${res.statusCode} ${redact((json && json.message) || text, token).slice(0, 300)}`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('GitHub upload не ответил вовремя')));
    req.on('error', (err) => reject(err));

    const stream = fs.createReadStream(assetPath);
    stream.on('error', (err) => req.destroy(err));
    stream.pipe(req);
  });
}

/* ===== 3. Проверка ====================================================== */

const PAGES_RETRIES = 6;
const PAGES_RETRY_DELAY_MS = 15000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Собирает «отпечаток» ожидаемого index.html: ссылки и заголовок бейджа. */
function expectedMarkers(localHtml) {
  const markers = [];
  for (const match of localHtml.matchAll(/href="([^"]*releases\/latest\/download\/[^"]+)"/g)) {
    markers.push({ type: 'href', value: match[1] });
  }
  const badge = localHtml.match(/<div class="hero__badge">([\s\S]*?)<\/div>/);
  if (badge) {
    // GitHub Pages отдаёт HTML как есть, поэтому `&nbsp;` остаётся сущностью:
    // в маркере держим исходный текст без тегов, но без декодирования сущностей.
    const text = badge[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (text) markers.push({ type: 'text', value: text });
  }
  return markers;
}

/**
 * Ждёт пересборку GitHub Pages: до PAGES_RETRIES попыток по PAGES_RETRY_DELAY_MS.
 * Сравнение идёт по «вечным» маркерам (ссылки last/download и слоган), а не по
 * номеру версии — сайт больше не содержит версий, поэтому проверка стабильна
 * и после будущих релизов.
 */
async function waitForPages({ localHtml, retries = PAGES_RETRIES, delayMs = PAGES_RETRY_DELAY_MS, onAttempt = null }) {
  const markers = expectedMarkers(localHtml || '');
  let last = { status: 0, missing: [], text: '' };

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const res = await request({
      host: PAGES_HOST,
      pathname: '/index.html?cachebust=' + Date.now(),
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      timeoutMs: 30000
    }).catch((err) => ({ status: 0, text: '', error: err.message }));

    const body = res.text || '';
    const missing = markers.filter((m) => !body.includes(m.value));
    last = { status: res.status || 0, missing, text: body };
    if (typeof onAttempt === 'function') onAttempt(attempt, last);

    if (last.status === 200 && missing.length === 0 && markers.length > 0) {
      return { ok: true, attempts: attempt, ...last };
    }
    if (attempt < retries) await sleep(delayMs);
  }
  return { ok: false, attempts: retries, ...last };
}

async function verify({ version, token, repo, assetUrl }) {
  const checks = [];
  const localHtml = (() => {
    try {
      return fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8');
    } catch (_) {
      return '';
    }
  })();

  const pages = await waitForPages({
    localHtml,
    onAttempt: (attempt, state) => {
      const miss = state.status === 200 ? `${state.missing.length} маркер(ов) не найдено` : `HTTP ${state.status}`;
      console.log(`  попытка ${attempt}/${PAGES_RETRIES} GitHub Pages: ${miss}`);
    }
  });
  checks.push({
    name: `https://${PAGES_HOST}/ обновлён (ссылки last/download + слоган)`,
    ok: pages.ok,
    detail: pages.ok ? `HTTP 200, с ${pages.attempts}-й попытки` : `HTTP ${pages.status}, не найдено: ${pages.missing.map((m) => m.value).slice(0, 2).join('; ')}`
  });

  // VT-бейдж: живая страница должна ссылаться на тот же отчёт, что локальный index.html.
  // Pages отдаёт из CDN с задержкой, поэтому ждём появления ссылки, а не проверяем один раз.
  const localVtHref = (localHtml.match(/id="vt-trust-badge"[\s\S]*?href="([^"]+)"/) || [])[1] || null;

  if (localVtHref) {
    let liveHasVt = false;
    let lastStatus = pages.status;
    for (let attempt = 1; attempt <= 10 && !liveHasVt; attempt += 1) {
      const probe = await request({
        host: PAGES_HOST,
        pathname: '/index.html?vt=' + Date.now(),
        headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
        timeoutMs: 30000
      }).catch((err) => ({ status: 0, text: '', error: err.message }));
      lastStatus = probe.status || 0;
      liveHasVt = (probe.text || '').includes(localVtHref);
      if (!liveHasVt && attempt < 10) await sleep(15000);
    }
    checks.push({
      name: 'живая страница содержит VT-бейдж с актуальным отчётом',
      ok: liveHasVt,
      detail: liveHasVt ? localVtHref : `HTTP ${lastStatus}, ссылка VT так и не появилась на GitHub Pages`
    });
  }

  if (assetUrl) {
    const asset = await request({
      method: 'HEAD',
      pathname: new URL(assetUrl).pathname,
      host: new URL(assetUrl).host,
      timeoutMs: 60000
    });
    checks.push({
      name: `asset ${assetUrl.split('/').slice(-3).join('/')} отдаёт файл`,
      ok: asset.status === 200 || asset.status === 302,
      detail: `HTTP ${asset.status}, ${asset.headers['content-length'] || '?'} байт`
    });
  }

  return checks;
}

/* ===== main ============================================================= */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node server/scripts/deploy-github.js [--version X.Y.Z] [--dry-run] [--skip-site] [--site-only] [--skip-release]');
    return;
  }

  const { token, repo } = readSecret();
  const version = args.version || readClientVersion();
  if (!pid(version)) throw new Error(`Некорректная версия: ${version}. Укажи --version X.Y.Z`);

  console.log(`[deploy] repo=${repo} version=${version}${args.dryRun ? ' (dry-run)' : ''}`);

  // VirusTotal считаем ДО публикации: ссылка нужна и на сайте, и в теле релиза.
  // Отсутствие ключа/сеть → null, публикация продолжается на прежних данных.
  let vt = null;
  let sha256 = null;
  if (fs.existsSync(EXE_PATH)) {
    sha256 = await sha256File(EXE_PATH);
    console.log(`[deploy] sha256 ${sha256}`);
  }
  if (!args.skipRelease || !args.skipSite) {
    console.log('[deploy] VirusTotal');
    vt = await scanVirusTotal({ exePath: EXE_PATH, sha256 });
    console.log(vt ? `  отчёт: ${vt.vtUrl}` : '  скан недоступен — VT-ссылки не обновляются');
  }

  let siteResults = [];
  if (!args.skipSite) {
    console.log('[deploy] 1/3 сайт → Contents API');
    siteResults = await publishSite({ repo, token, version, dryRun: args.dryRun, vt });
    for (const r of siteResults) console.log(`  ${r.status.padEnd(12)} ${r.filePath}`);
  }

  let release = null;
  let asset = null;
  if (!args.skipRelease) {
    console.log('[deploy] 2/3 релиз');
    if (!fs.existsSync(EXE_PATH)) throw new Error(`Нет файла для релиза: ${EXE_PATH} (собери: cd client && npm run build)`);
    release = await ensureRelease({ repo, token, version, dryRun: args.dryRun, sha256, vt });
    console.log(`  ${release.created ? 'создан' : 'существует'} ${release.tag} — ${release.name}${release.bodyPatched ? ' (описание релиза обновлено)' : ''}`);

    console.log('[deploy] 3/3 asset');
    asset = await uploadAsset({
      repo,
      token,
      releaseId: release.id,
      assetPath: EXE_PATH,
      assetName: EXE_NAME,
      dryRun: args.dryRun || !release.id
    });
    console.log(`  ${asset.status.padEnd(12)} ${asset.assetName} (${asset.size} байт)`);

    if (!args.dryRun) syncLatestJson({ version, sha256, size: fs.statSync(EXE_PATH).size, vt });
  }

  if (args.dryRun) {
    console.log('[deploy] dry-run: ничего не записано');
    return;
  }

  const assetUrl = args.skipRelease
    ? null
    : (asset && asset.browserUrl) || `https://github.com/${repo}/releases/download/v${version}/${EXE_NAME}`;
  console.log('[deploy] проверка');
  const checks = await verify({ version, token, repo, assetUrl });
  let failed = 0;
  for (const check of checks) {
    console.log(`  ${check.ok ? 'OK  ' : 'FAIL'} ${check.name} — ${check.detail}`);
    if (!check.ok) failed += 1;
  }

  if (failed) {
    console.error(`[deploy] ${failed} проверка(и) не прошла. GitHub Pages может публиковаться до пары минут — перепроверь: node server/scripts/deploy-github.js --skip-site --skip-release --version ${version}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[deploy] готово: https://github.com/${repo}/releases/tag/v${version}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[deploy] ошибка:', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, readSecret, collectSiteFiles, ensureRelease, uploadAsset, verify, releaseNotes, expectedMarkers, waitForPages, sha256File, withHashNote, withVtNote, vtDetections, vtEngineCount, vtIsClean, rewriteVtLinks, syncLatestJson, PAGES_RETRIES, PAGES_RETRY_DELAY_MS };
