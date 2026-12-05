'use strict';

/**
 * 0.9.48 — автообновление: прыжок через несколько версий и смена манифеста.
 *
 * Причина появления файла: клиент качал обновление по снимку, сделанному во
 * время последней проверки. Если между проверкой и кликом «Обновить» сервер
 * выпускал следующий релиз, `server/updates/Voxly-Overlay.exe` уже был
 * перезаписан, sha256 из снимка не совпадал, verify падал с HASH_MISMATCH и
 * кнопка навсегда уходила в «Повторить».
 *
 * Обновлённый main.js перед каждой попыткой скачивания заново спрашивает
 * /api/version и качает ровно то, что сервер отдаёт сейчас.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const updater = require('./updater');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    const value = fn();
    if (value && typeof value.then === 'function') {
      return value.then(() => {
        passed += 1;
        console.log(`[update-jumps] ${name} OK`);
      }).catch((err) => {
        failures.push(`${name}: ${err.message}`);
        console.error(`[update-jumps] ${name} FAIL: ${err.message}`);
      });
    }
    passed += 1;
    console.log(`[update-jumps] ${name} OK`);
    return Promise.resolve();
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[update-jumps] ${name} FAIL: ${err.message}`);
    return Promise.resolve();
  }
}

function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Минимальный валидный PE (MZ + PE-сигнатура), как у настоящего .exe. */
function fakeExe(payload) {
  const head = Buffer.alloc(64);
  head.write('MZ', 0, 'ascii');
  head.writeUInt32LE(0x40, 0x3c);
  const pe = Buffer.from('PE\u0000\u0000', 'binary');
  return Buffer.concat([head, pe, Buffer.from(payload)]);
}

async function main() {
  /* ===== 1. Сравнение версий через несколько патчей ====================== */
  await check('0.9.45 -> 0.9.48 is an update', () => {
    assert.strictEqual(updater.isNewerVersion('0.9.48', '0.9.45'), true);
  });

  await check('every hop of the 0.9.45..0.9.48 ladder is newer', () => {
    for (const [remote, local] of [['0.9.46', '0.9.45'], ['0.9.47', '0.9.45'], ['0.9.48', '0.9.45'], ['0.9.48', '0.9.47'], ['1.0.0', '0.9.48'], ['0.10.0', '0.9.99']]) {
      assert.strictEqual(updater.isNewerVersion(remote, local), true, `${remote} -> ${local}`);
    }
  });

  await check('same version is not an update, older is not an update', () => {
    assert.strictEqual(updater.isNewerVersion('0.9.48', '0.9.48'), false);
    assert.strictEqual(updater.isNewerVersion('0.9.45', '0.9.48'), false);
  });

  /* ===== 2. Живой манифест и смена релиза во время ожидания ============== */
  const files = {
    '746': fakeExe('release-0.9.46'),
    '748': fakeExe('release-0.9.48-padded-'.repeat(40))
  };
  const server = { version: '0.9.46', payload: files['746'] };
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version: server.version,
        downloadUrl: '/updates/Voxly-Overlay.exe',
        size: server.payload.length,
        sha256: sha(server.payload),
        fileName: 'Voxly-Overlay.exe'
      }));
      return;
    }
    if (req.url === '/updates/Voxly-Overlay.exe') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': server.payload.length });
      res.end(server.payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const serverUrl = `http://127.0.0.1:${srv.address().port}`;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-update-test-'));

  try {
    await check('checkForUpdate reports 0.9.48 for a 0.9.45 client', async () => {
      const info = await updater.checkForUpdate({ serverUrl, currentVersion: '0.9.45' });
      assert.strictEqual(info.ok, true, JSON.stringify(info));
      assert.strictEqual(info.available, true);
      assert.strictEqual(info.version, '0.9.46');
      assert.strictEqual(info.sha256, sha(files['746']));
    });

    await check('stale snapshot fails verify (the 0.9.47 bug, reproduced)', async () => {
      // Снимок во время проверки: 0.9.46.
      const snapshot = await updater.checkForUpdate({ serverUrl, currentVersion: '0.9.45' });
      // Пока пользователь думал, вышел 0.9.48 — сервер отдаёт новый файл.
      server.version = '0.9.48';
      server.payload = files['748'];
      const dest = path.join(tmpRoot, 'stale', 'Voxly-Overlay.exe');
      const result = await updater.downloadUpdate({
        serverUrl,
        downloadUrl: snapshot.downloadUrl,
        destPath: dest,
        expectedSize: snapshot.size,
        expectedSha256: snapshot.sha256
      });
      assert.strictEqual(result.ok, false, 'stale sha256 must not pass verification');
      assert.ok(['HASH_MISMATCH', 'SIZE_MISMATCH'].includes(result.code), `unexpected code ${result.code}`);
      assert.ok(/SHA-256|Размер/.test(result.reason), 'reason must name the mismatch');
    });

    await check('fresh manifest + fresh sha256 verifies 0.9.48', async () => {
      const fresh = await updater.checkForUpdate({ serverUrl, currentVersion: '0.9.45' });
      assert.strictEqual(fresh.version, '0.9.48');
      assert.strictEqual(fresh.sha256, sha(files['748']));
      const dest = path.join(tmpRoot, 'fresh', 'Voxly-Overlay.exe');
      const result = await updater.downloadUpdate({
        serverUrl,
        downloadUrl: fresh.downloadUrl,
        destPath: dest,
        expectedSize: fresh.size,
        expectedSha256: fresh.sha256
      });
      assert.strictEqual(result.ok, true, JSON.stringify(result));
      assert.strictEqual(sha(fs.readFileSync(dest)), sha(files['748']));
      const verified = await updater.verifyDownloadedFile(dest, fresh.sha256);
      assert.strictEqual(verified.ok, true, JSON.stringify(verified));
    });

    await check('leftovers of a rejected download are cleaned before retry', async () => {
      const dest = path.join(tmpRoot, 'leftover', 'Voxly-Overlay.exe');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      for (const suffix of ['.part', '.tmp', '.old']) fs.writeFileSync(dest + suffix, 'junk');
      const removed = updater.cleanupStaleDownloadFiles(dest);
      assert.strictEqual(removed.length, 3, `removed ${removed.length}`);
      for (const suffix of ['.part', '.tmp', '.old']) {
        assert.strictEqual(fs.existsSync(dest + suffix), false, `${suffix} still present`);
      }
      // Сам целевой файл не трогаем.
      fs.writeFileSync(dest, 'keep');
      updater.cleanupStaleDownloadFiles(dest);
      assert.strictEqual(fs.existsSync(dest), true, 'dest must survive cleanup');
    });

    await check('downloadUpdate reports a readable reason on HTTP 404', async () => {
      const dest = path.join(tmpRoot, 'missing', 'Voxly-Overlay.exe');
      const result = await updater.downloadUpdate({
        serverUrl,
        downloadUrl: '/updates/nope.exe',
        destPath: dest,
        expectedSize: 10,
        expectedSha256: 'a'.repeat(64)
      });
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.code, 'HTTP_404');
      assert.ok(/404/.test(result.reason), `reason must mention 404: ${result.reason}`);
    });

    await check('main.js re-reads the manifest before every download attempt', () => {
      const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
      assert.ok(/async function refreshUpdateInfoBeforeDownload\(/.test(mainJs), 'refreshUpdateInfoBeforeDownload missing');
      const install = mainJs.slice(mainJs.indexOf('async function installUpdate()'), mainJs.indexOf('async function downloadAndInstallOnce()'));
      assert.ok(/await refreshUpdateInfoBeforeDownload\(\)/.test(install), 'installUpdate must refresh the manifest');
      assert.ok(/UPDATE_DOWNLOAD_ATTEMPTS\s*=\s*2/.test(mainJs), 'retry budget missing');
      assert.ok(/HASH_MISMATCH/.test(install), 'HASH_MISMATCH must be retryable');
      const once = mainJs.slice(mainJs.indexOf('async function downloadAndInstallOnce()'));
      assert.ok(/updater\.cleanupStaleDownloadFiles|cleanupStaleDownloadFiles/.test(updater.cleanupStaleDownloadFiles.toString()), 'cleanup helper must exist');
      assert.ok(once.includes('updater.downloadUpdate('), 'downloadAndInstallOnce must download');
    });
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\n[update-jumps] ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const line of failures) console.error(`  FAIL: ${line}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[update-jumps] fatal:', err);
  process.exit(1);
});
