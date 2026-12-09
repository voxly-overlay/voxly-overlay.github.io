'use strict';

// Tests for the icon fingerprint index (/server/iconIndexService.js):
// fingerprint parity with the client scanner, icon URL encoding, background
// indexing with a fake downloader, disk cache and GET /api/icon-hashes.

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-icons-'));
const INDEX_FILE = path.join(TMP_DIR, 'icon-hashes.json');
process.env.ICON_HASHES_FILE = INDEX_FILE;

const iconIndexService = require('./iconIndexService');
const tradeScanner = require('../client/tradeScanner');

const PORT = 3112;
const URL = `http://localhost:${PORT}`;

function makeRgb(width, height, painter) {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = painter(x, y);
      const p = (y * width + x) * 3;
      data[p] = color.r;
      data[p + 1] = color.g;
      data[p + 2] = color.b;
    }
  }
  return data;
}

async function pngFor(color) {
  return sharp({
    create: {
      width: 48,
      height: 48,
      channels: 3,
      background: color
    }
  }).png().toBuffer();
}

function waitForServer(timeoutMs = 10000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(`${URL}/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return reject(new Error('server did not start'));
      setTimeout(tick, 250);
    };
    tick();
  });
}

function getJson(pathname) {
  return new Promise((resolve, reject) => {
    http.get(`${URL}${pathname}`, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        resolve({ body: JSON.parse(body), headers: res.headers });
      });
    }).on('error', reject);
  });
}

async function testFingerprintParity() {
  const rgb = makeRgb(40, 40, (x, y) => (
    Math.hypot(x - 20, y - 20) < 12 ? { r: 240, g: 90, b: 60 } : { r: 255, g: 253, b: 244 }
  ));

  const server = iconIndexService.computeFingerprintFromRgb(rgb, 40, 40);
  const client = tradeScanner.computeFingerprintFromRgb(rgb, 40, 40);

  assert.deepStrictEqual(server, client, 'server and client fingerprints must be identical');
  assert.strictEqual(Buffer.from(server.aHash, 'base64').length, 32);
  assert.strictEqual(Buffer.from(server.dHash, 'base64').length, 30);
  assert.strictEqual(Buffer.from(server.grid, 'base64').length, 96);
  assert.strictEqual(Buffer.from(server.hist, 'base64').length, 64);
  assert.ok(server.subjectRatio > 0.1, 'subject ratio must detect the painted circle');

  const same = iconIndexService.computeFingerprintFromRgb(rgb, 40, 40);
  const scoreSame = tradeScanner.scoreFingerprints(server, same);
  assert.strictEqual(scoreSame, 1, 'identical fingerprints must score 1');

  const other = makeRgb(40, 40, (x, y) => (
    Math.hypot(x - 20, y - 20) < 12 ? { r: 40, g: 80, b: 220 } : { r: 255, g: 253, b: 244 }
  ));
  const otherFp = iconIndexService.computeFingerprintFromRgb(other, 40, 40);
  const scoreOther = tradeScanner.scoreFingerprints(server, otherFp);
  assert.ok(scoreOther < 0.9, `different colours must score below 0.9, got ${scoreOther}`);
  console.log('[test-icon-index] fingerprint parity + discrimination OK');
}

function testIconUrl() {
  assert.strictEqual(
    iconIndexService.iconUrlForName('Bat Dragon'),
    'https://amvgg.com/items/Bat%20Dragon.webp'
  );
  assert.strictEqual(
    iconIndexService.iconUrlForName('Frost Fury (?)'),
    'https://amvgg.com/items/Frost%20Fury%20(%3F).webp'
  );
  console.log('[test-icon-index] icon URL encoding OK');
}

async function testFallbackIcon() {
  const ridePath = iconIndexService.fallbackIconPath({ name: 'Ride Potion' });
  const flyPath = iconIndexService.fallbackIconPath({ name: 'Fly Potion' });
  assert.ok(ridePath && fs.existsSync(ridePath), 'Ride Potion fallback icon must ship with the server');
  assert.ok(flyPath && fs.existsSync(flyPath), 'Fly Potion fallback icon must ship with the server');
  assert.strictEqual(iconIndexService.fallbackIconPath({ name: 'Turtle' }), null);

  const entry = await iconIndexService.computeIconEntry(
    { id: 'ride-potion', name: 'Ride Potion', category: 'potion' },
    async () => { throw new Error('HTTP 404'); }
  );
  assert.strictEqual(entry.url, 'fallback:ride-potion.webp');
  assert.strictEqual(entry.category, 'potion');
  assert.ok(entry.aHash && entry.grid, 'fallback icon must produce a full fingerprint');
  console.log('[test-icon-index] bundled Ride/Fly potion fallback icons OK');
}

function testFingerprintAliases() {
  const canonical = { name: 'Ride-A-Pet Potion', aHash: 'x', dHash: 'y', grid: 'z', hist: 'w' };
  const legacy = { name: 'Ride Potion', aHash: 'x', dHash: 'y', grid: 'z', hist: 'w' };
  assert.strictEqual(iconIndexService.fingerprintKey(canonical), iconIndexService.fingerprintKey(legacy));
  iconIndexService.addAlias(canonical, legacy.name);
  iconIndexService.addAlias(canonical, legacy.name);
  assert.deepStrictEqual(canonical.aliases, ['Ride Potion'], 'alias must be stored once');
  iconIndexService.addAlias(canonical, canonical.name);
  assert.deepStrictEqual(canonical.aliases, ['Ride Potion'], 'self-alias must be ignored');
  console.log('[test-icon-index] identical fingerprints become aliases OK');
}

async function testEnsureIndexed() {
  const items = [
    { id: 'pet-red', name: 'Red Test Pet', category: 'pet' },
    { id: 'pet-blue', name: 'Blue Test Pet', category: 'pet' },
    { id: 'pet-broken', name: 'Broken Test Pet', category: 'pet' }
  ];
  const fetchIcon = async (url) => {
    if (url.includes('Broken')) throw new Error('HTTP 404');
    if (url.includes('Red')) return pngFor({ r: 220, g: 60, b: 50 });
    return pngFor({ r: 50, g: 100, b: 230 });
  };

  const result = await iconIndexService.ensureIndexed({ items, fetchIcon });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2, 'two icons must be indexed');
  assert.strictEqual(result.failures, 1, 'one broken icon must be recorded as a failure');
  assert.ok(fs.existsSync(INDEX_FILE), 'index file must be written');

  const payload = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
  assert.deepStrictEqual(payload.background, { r: 255, g: 255, b: 255 }, '0.7.4 index must flatten icons over pure white');
  assert.strictEqual(payload.entries.length, 2);
  assert.strictEqual(payload.failures.length, 1);
  for (const entry of payload.entries) {
    assert.ok(entry.aHash && entry.dHash && entry.grid && entry.hist, 'entry must contain all hashes');
  }

  // Re-run must not re-download cached entries; only the failed icon keeps
  // retrying its URL candidates.
  let cachedDownloads = 0;
  const second = await iconIndexService.ensureIndexed({
    items,
    fetchIcon: async (url) => {
      if (!url.includes('Broken')) cachedDownloads += 1;
      return fetchIcon(url);
    }
  });
  assert.strictEqual(cachedDownloads, 0, 'already cached icons must not be downloaded again');
  assert.strictEqual(second.count, 2);
  console.log('[test-icon-index] background indexing + disk cache OK');
}

async function testRoute() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-icon-referrals-${process.pid}.json`),
      VALUES_DISABLE_REMOTE: '1',
      ICONS_DISABLE_REMOTE: '1',
      ICON_HASHES_FILE: INDEX_FILE,
      ADMIN_PASSWORD: 'test-admin-password',
      MODERATION_FILE: require('os').tmpdir() + `\\voxly-icon-moderation-${process.pid}.json`
    },
    stdio: 'ignore'
  });

  try {
    await waitForServer();
    const { body, headers } = await getJson('/api/icon-hashes');
    assert.strictEqual(body.count, 2);
    assert.strictEqual(body.entries.length, 2);
    assert.ok(headers['cache-control'].includes('max-age=21600'), 'cache header must be set');
    const ids = body.entries.map((entry) => entry.id).sort();
    assert.deepStrictEqual(ids, ['pet-blue', 'pet-red']);
    console.log('[test-icon-index] GET /api/icon-hashes OK');
  } finally {
    server.kill();
  }
}

(async () => {
  try {
    await testFingerprintParity();
        testIconUrl();
        await testFallbackIcon();
        testFingerprintAliases();
        await testEnsureIndexed();
    await testRoute();
    console.log('[test-icon-index] ALL TESTS PASSED');
  } catch (err) {
    console.error('[test-icon-index] FAILED:', err);
    process.exitCode = 1;
  } finally {
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
})();