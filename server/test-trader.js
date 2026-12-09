'use strict';

/*
 * TRADER subscription tests:
 *  - unit: key format, activation, HWID binding, expiry, revocation, persistence;
 *  - integration: Socket.IO activation + isTrader in chat, admin REST API, console commands.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');

const PORT = 3111;
const BASE = `http://127.0.0.1:${PORT}`;
const PLACE = '920587237';
const JOB = 'trader-job-1';
const ADMIN_PASSWORD = 'test-admin-pass-123';
const KEY_PATTERN = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

const TMP_FILES = [];

function tmpFile(label) {
  const file = path.join(os.tmpdir(), `voxly-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  TMP_FILES.push(file);
  return file;
}

const UNIT_FILE = tmpFile('trader-unit');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ===== Unit tests ========================================================= */

function seedUnitFile() {
  const expiredAt = '2026-01-01T00:00:00.000Z';
  fs.writeFileSync(UNIT_FILE, JSON.stringify({
    version: 1,
    keys: [
      {
        key: 'VOXLY-AAAA-BBBB-CCCC',
        days: 30,
        createdAt: expiredAt,
        activatedAt: expiredAt,
        expiresAt: '2026-01-31T00:00:00.000Z',
        boundHwid: 'hw-old-pc',
        boundUsername: 'OldUser',
        revoked: false
      },
      {
        key: 'VOXLY-DDDD-EEEE-FFFF',
        days: 30,
        createdAt: expiredAt,
        activatedAt: expiredAt,
        expiresAt: '2027-01-31T00:00:00.000Z',
        boundHwid: 'hw-banned-pc',
        boundUsername: 'BannedUser',
        revoked: true
      }
    ]
  }, null, 2), 'utf8');
}

function runUnitTests() {
  seedUnitFile();
  process.env.TRADER_KEYS_FILE = UNIT_FILE;
  const trader = require('./traderService');

  // Seeded records: expired and revoked are not active.
  const seeded = trader.listKeys();
  assert.strictEqual(seeded.length, 2);
  assert.strictEqual(trader.getStatusForHwid('hw-old-pc').isTrader, false, 'expired key must not be active');
  assert.strictEqual(trader.getStatusForHwid('hw-banned-pc').isTrader, false, 'revoked key must not be active');
  const byKey = trader.listKeys().reduce((acc, record) => { acc[record.key] = record; return acc; }, {});
  assert.strictEqual(byKey['VOXLY-AAAA-BBBB-CCCC'].status, 'expired');
  assert.strictEqual(byKey['VOXLY-DDDD-EEEE-FFFF'].status, 'revoked');
  console.log('[test:trader] seeded expired/revoked states OK');

  // Generation.
  const generated = trader.generateKeys({ days: 30, count: 3 });
  assert.strictEqual(generated.ok, true);
  assert.strictEqual(generated.keys.length, 3);
  const unique = new Set(generated.keys.map((record) => record.key));
  assert.strictEqual(unique.size, 3, 'keys must be unique');
  for (const record of generated.keys) {
    assert.match(record.key, KEY_PATTERN);
    assert.strictEqual(record.days, 30);
    assert.strictEqual(record.activatedAt, null);
    assert.strictEqual(record.expiresAt, null);
    assert.strictEqual(record.boundHwid, null);
    assert.strictEqual(record.boundUsername, null);
    assert.strictEqual(record.revoked, false);
  }
  assert.strictEqual(trader.generateKeys({ days: 0, count: 1 }).code, 'BAD_DAYS');
  assert.strictEqual(trader.generateKeys({ days: 4000, count: 1 }).code, 'BAD_DAYS');
  assert.strictEqual(trader.generateKeys({ days: 30, count: 51 }).code, 'BAD_COUNT');
  assert.strictEqual(trader.generateKeys({ days: 30, count: 0 }).code, 'BAD_COUNT');
  console.log('[test:trader] generation + validation OK');

  // Format validation.
  assert.strictEqual(trader.activate({ key: 'VOXLY-123', hwid: 'hw-a', username: 'A' }).code, 'BAD_KEY');
  assert.strictEqual(trader.activate({ key: 'nope', hwid: 'hw-a', username: 'A' }).code, 'BAD_KEY');
  assert.strictEqual(trader.activate({ key: generated.keys[0].key, hwid: '', username: 'A' }).code, 'NO_HWID');
  assert.strictEqual(trader.activate({ key: 'VOXLY-ZZZZ-ZZZZ-ZZZZ', hwid: 'hw-a', username: 'A' }).code, 'KEY_NOT_FOUND');
  console.log('[test:trader] activation validation OK');

  // Activation and HWID binding.
  const key = generated.keys[0].key;
  const before = Date.now();
  const activated = trader.activate({ key, hwid: 'hw-device-a', username: 'Alice' });
  assert.strictEqual(activated.ok, true);
  assert.strictEqual(activated.code, 'ACTIVATED');
  assert.strictEqual(activated.record.boundHwid, 'hw-device-a');
  assert.strictEqual(activated.record.boundUsername, 'Alice');
  const expiresMs = Date.parse(activated.record.expiresAt);
  const expected = before + 30 * 86400000;
  assert.ok(Math.abs(expiresMs - expected) < 10000, `expiresAt should be ~30 days ahead, got ${activated.record.expiresAt}`);

  const statusA = trader.getStatusForHwid('hw-device-a');
  assert.strictEqual(statusA.isTrader, true);
  assert.strictEqual(statusA.daysLeft, 30);
  assert.strictEqual(statusA.key, key);
  assert.strictEqual(trader.getStatusForHwid('hw-device-b').isTrader, false);
  console.log('[test:trader] activation + HWID binding OK');

  // Idempotent reactivation keeps the original expiry.
  const again = trader.activate({ key, hwid: 'hw-device-a', username: 'Alice' });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.code, 'ALREADY_ACTIVE');
  assert.strictEqual(again.record.expiresAt, activated.record.expiresAt, 'reactivation must not extend the term');

  // Foreign device is rejected.
  const foreign = trader.activate({ key, hwid: 'hw-device-b', username: 'Bob' });
  assert.strictEqual(foreign.ok, false);
  assert.strictEqual(foreign.code, 'KEY_BOUND');
  assert.match(foreign.reason, /другому ПК/i);
  console.log('[test:trader] reactivation + foreign HWID rejection OK');

  // Persistence: the JSON store keeps the binding.
  const stored = JSON.parse(fs.readFileSync(UNIT_FILE, 'utf8'));
  const storedRecord = stored.keys.find((record) => record.key === key);
  assert.ok(storedRecord, 'activated key must be persisted');
  assert.strictEqual(storedRecord.boundHwid, 'hw-device-a');
  assert.strictEqual(storedRecord.boundUsername, 'Alice');
  assert.ok(storedRecord.activatedAt && storedRecord.expiresAt);
  console.log('[test:trader] persistence OK');

  // Revocation.
  const revoked = trader.revoke(key);
  assert.strictEqual(revoked.ok, true);
  assert.strictEqual(revoked.record.status, 'revoked');
  assert.strictEqual(trader.isTraderHwid('hw-device-a'), false);
  const afterRevoke = trader.activate({ key, hwid: 'hw-device-a', username: 'Alice' });
  assert.strictEqual(afterRevoke.ok, false);
  assert.strictEqual(afterRevoke.code, 'KEY_REVOKED');
  console.log('[test:trader] revocation OK');

  const stats = trader.stats();
  assert.strictEqual(stats.total, 5); // 2 seeded + 3 generated
  assert.strictEqual(stats.active, 0);
  assert.strictEqual(stats.activeTraders, 0);
  assert.strictEqual(stats.newKeys, 2);
  assert.strictEqual(stats.revoked, 2);
  assert.strictEqual(stats.expired, 1);
  console.log('[test:trader] stats OK');
}

/* ===== Integration helpers =============================================== */

function waitForServer(timeoutMs = 10000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(`${BASE}/health`, (res) => {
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

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, {
      auth,
      transports: ['websocket'],
      reconnection: false,
      timeout: 4000
    });
    // Attach before the server can emit: `joined` arrives right after connect.
    const joined = waitEvent(socket, 'joined');
    const timer = setTimeout(() => reject(new Error('connect timeout')), 5000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve({ socket, joined });
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitEvent(socket, event, predicate = null, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    const handler = (data) => {
      if (predicate && !predicate(data)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(data);
    };
    socket.on(event, handler);
  });
}

function emitAck(socket, event, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err, response) => {
      if (err) return reject(new Error(`${event} ack timeout`));
      resolve(response);
    });
  });
}

async function adminLogin() {
  const response = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD })
  });
  const payload = await response.json();
  assert.strictEqual(response.status, 200, `login failed: ${JSON.stringify(payload)}`);
  assert.strictEqual(payload.ok, true);
  assert.ok(payload.token && payload.token.length >= 32);
  return payload.token;
}

function authHeaders(token) {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
}

/* ===== Integration tests ================================================= */

async function runIntegrationTests() {
  const liveFile = tmpFile('trader-live');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-trader-referrals-${process.pid}.json`),
      ADMIN_PASSWORD,
      TRADER_KEYS_FILE: liveFile,
      SHOP_DATA_FILE: tmpFile('trader-shop'),
      VALUES_DISABLE_REMOTE: '1',
      MODERATION_FILE: tmpFile('trader-moderation')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverOutput = '';
  child.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });

  const sockets = [];
  try {
    await waitForServer();

    // --- admin page + auth ------------------------------------------------
    const page = await fetch(`${BASE}/admin`);
    assert.strictEqual(page.status, 200);
    const html = await page.text();
    assert.match(html, /VOXLY \/\/ ADMIN/);
    assert.match(html, /Генерация TRADER-ключей/);
    // Абсолютные пути: страница отдаётся по /admin без слэша, относительные URL сломались бы.
    assert.match(html, /\/admin\/admin\.css/);
    assert.match(html, /\/admin\/admin\.js/);
    for (const asset of ['/admin/admin.css', '/admin/admin.js']) {
      const response = await fetch(`${BASE}${asset}`);
      assert.strictEqual(response.status, 200, `${asset} must be served`);
      assert.match(response.headers.get('content-type') || '', /css|javascript/);
    }
    console.log('[test:trader] GET /admin serves the panel OK');

    const anonymous = await fetch(`${BASE}/api/admin/stats`);
    assert.strictEqual(anonymous.status, 401);

    const wrongPassword = await fetch(`${BASE}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' })
    });
    assert.strictEqual(wrongPassword.status, 401);
    console.log('[test:trader] admin auth rejects anonymous + wrong password OK');

    const token = await adminLogin();
    const headers = authHeaders(token);

    const statsResponse = await fetch(`${BASE}/api/admin/stats`, { headers });
    assert.strictEqual(statsResponse.status, 200);
    const statsPayload = await statsResponse.json();
    for (const field of ['online', 'activeTraders', 'totalKeys', 'sessionReports']) {
      assert.strictEqual(typeof statsPayload[field], 'number', `stats.${field} must be a number`);
    }
    console.log('[test:trader] admin stats OK');

    // --- generate keys through the admin API ------------------------------
    const generateResponse = await fetch(`${BASE}/api/admin/keys`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ days: 30, count: 1 })
    });
    assert.strictEqual(generateResponse.status, 200);
    const generatePayload = await generateResponse.json();
    assert.strictEqual(generatePayload.ok, true);
    assert.strictEqual(generatePayload.keys.length, 1);
    const keyRecord = generatePayload.keys[0];
    assert.match(keyRecord.key, KEY_PATTERN);
    assert.strictEqual(generatePayload.stats.newKeys, 1);

    const listResponse = await fetch(`${BASE}/api/admin/keys`, { headers });
    const listPayload = await listResponse.json();
    const listed = listPayload.keys.find((record) => record.key === keyRecord.key);
    assert.ok(listed, 'generated key must appear in the admin list');
    assert.strictEqual(listed.status, 'new');
    console.log('[test:trader] admin key generation + list OK');

    // --- socket: activation and chat branding ------------------------------
    const aliceConn = await connect({ username: 'AliceTrader', userId: '11', placeId: PLACE, jobId: JOB, hwid: 'hw-sock-a' });
    const bobConn = await connect({ username: 'BobPlain', userId: '12', placeId: PLACE, jobId: JOB, hwid: 'hw-sock-b' });
    const alice = aliceConn.socket;
    const bob = bobConn.socket;
    sockets.push(alice, bob);

    const aliceJoined = await aliceConn.joined;
    assert.strictEqual(aliceJoined.trader.isTrader, false);
    const bobJoined = await bobConn.joined;
    assert.strictEqual(bobJoined.trader.isTrader, false);
    console.log('[test:trader] joined without subscription reports isTrader=false OK');

    const statusPromise = waitEvent(alice, 'trader_status', (status) => status.isTrader === true);
    const activation = await emitAck(alice, 'activate_trader', { key: keyRecord.key });
    assert.strictEqual(activation.ok, true, JSON.stringify(activation));
    assert.strictEqual(activation.code, 'ACTIVATED');
    assert.strictEqual(activation.status.isTrader, true);
    assert.ok(activation.status.daysLeft >= 29 && activation.status.daysLeft <= 30);
    await statusPromise;
    console.log('[test:trader] socket activation + trader_status OK');

    // Foreign device cannot activate the same key.
    const stolen = await emitAck(bob, 'activate_trader', { key: keyRecord.key });
    assert.strictEqual(stolen.ok, false);
    assert.strictEqual(stolen.code, 'KEY_BOUND');
    assert.match(stolen.reason, /другому ПК/i);
    console.log('[test:trader] second device blocked by HWID binding OK');

    // Admin sees the active subscription.
    const statsAfter = await (await fetch(`${BASE}/api/admin/stats`, { headers })).json();
    assert.strictEqual(statsAfter.activeTraders, 1);

    // Trader message carries isTrader=true for other clients.
    const bobSeesTrader = waitEvent(bob, 'chat_message', (m) => m.author === 'AliceTrader');
    const aliceAck = await emitAck(alice, 'chat_message', { text: 'TRADER тут, покупаю питомцев', channel: 'server' });
    assert.strictEqual(aliceAck.ok, true);
    const traderMessage = await bobSeesTrader;
    assert.strictEqual(traderMessage.isTrader, true);
    assert.strictEqual(traderMessage.text, 'TRADER тут, покупаю питомцев');
    console.log('[test:trader] isTrader=true in chat_message OK');

    await sleep(2600); // rate limit window

    // Regular message from a non-trader carries isTrader=false.
    const aliceSeesPlain = waitEvent(alice, 'chat_message', (m) => m.author === 'BobPlain');
    const bobAck = await emitAck(bob, 'chat_message', { text: 'обычный игрок, ищу трейд', channel: 'server' });
    assert.strictEqual(bobAck.ok, true);
    const plainMessage = await aliceSeesPlain;
    assert.strictEqual(plainMessage.isTrader, false);
    console.log('[test:trader] isTrader=false for regular users OK');

    // Reconnect with the same HWID restores the status automatically.
    alice.close();
    await sleep(300);
    const aliceAgainConn = await connect({ username: 'AliceTrader', userId: '11', placeId: PLACE, jobId: JOB, hwid: 'hw-sock-a' });
    const aliceAgain = aliceAgainConn.socket;
    sockets.push(aliceAgain);
    const joinedAgain = await aliceAgainConn.joined;
    assert.strictEqual(joinedAgain.trader.isTrader, true, 'HWID-bound status must survive reconnect');
    assert.strictEqual(joinedAgain.trader.expiresAt, activation.status.expiresAt);
    console.log('[test:trader] status restored on reconnect (same HWID) OK');

    // --- revocation through the admin API ---------------------------------
    const revokeResponse = await fetch(`${BASE}/api/admin/keys/${encodeURIComponent(keyRecord.key)}/revoke`, {
      method: 'POST',
      headers
    });
    assert.strictEqual(revokeResponse.status, 200);
    const revokePayload = await revokeResponse.json();
    assert.strictEqual(revokePayload.ok, true);
    assert.strictEqual(revokePayload.record.revoked, true);

    const listAfterRevoke = await (await fetch(`${BASE}/api/admin/keys`, { headers })).json();
    const revokedRecord = listAfterRevoke.keys.find((record) => record.key === keyRecord.key);
    assert.strictEqual(revokedRecord.status, 'revoked');

    const statsRevoked = await (await fetch(`${BASE}/api/admin/stats`, { headers })).json();
    assert.strictEqual(statsRevoked.activeTraders, 0);
    console.log('[test:trader] admin revoke OK');

    await sleep(2600); // rate limit after reconnect message window

    const bobSeesBanned = waitEvent(bob, 'chat_message', (m) => m.text === 'ключ отозван, статус снят');
    bobSeesBanned.catch(() => {}); // избегаем unhandled rejection при падении другой проверки
    aliceAgain.on('system_warn', (warning) => console.log('[test:trader][warn]', JSON.stringify(warning)));
    const bannedAck = await emitAck(aliceAgain, 'chat_message', { text: 'ключ отозван, статус снят', channel: 'server' });
    assert.strictEqual(bannedAck.ok, true, `message rejected: ${JSON.stringify(bannedAck)}`);
    const bannedMessage = await bobSeesBanned;
    assert.strictEqual(bannedMessage.isTrader, false, 'revoked subscription must drop the badge');
    console.log('[test:trader] revoked key immediately drops isTrader OK');

    // --- server console banner --------------------------------------------
    assert.match(serverOutput, /Веб-админка/);
    assert.match(serverOutput, /gen 30 5/);
    assert.match(serverOutput, /revoke <KEY>/);
    console.log('[test:trader] console banner OK');

    console.log('[test:trader] ALL TRADER TESTS PASSED');
  } catch (err) {
    console.error('[test:trader] FAILED:', err.message);
    console.error('[test:trader] server output:\n' + serverOutput);
    process.exitCode = 1;
  } finally {
    for (const socket of sockets) socket.close();
    child.kill('SIGTERM');
  }
}

/* ===== Console command test ============================================== */

function runConsoleTests() {
  const consoleFile = tmpFile('trader-console');
  const serverPath = path.join(__dirname, 'server.js');
  const script = `
    const trader = require(${JSON.stringify(path.join(__dirname, 'traderService'))});
    const { runConsoleCommand } = require(${JSON.stringify(serverPath)});
    runConsoleCommand('gen 7 2');
    const created = trader.generateKeys({ days: 7, count: 1 });
    runConsoleCommand('list');
    runConsoleCommand('stats');
    runConsoleCommand('revoke ' + created.keys[0].key);
    runConsoleCommand('help');
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      cwd: __dirname,
      env: {
        ...process.env,
        ADMIN_PASSWORD: 'console-test-pass',
        TRADER_KEYS_FILE: consoleFile,
        VALUES_DISABLE_REMOTE: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { errors += chunk.toString(); });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('console test timed out'));
    }, 15000);

    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        assert.strictEqual(code, 0, `console child exited with ${code}: ${errors}`);
        assert.match(output, /Сгенерировано 2 ключ/);
        const keys = output.match(/VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/g) || [];
        assert.ok(keys.length >= 2, 'console must print generated keys');
        assert.match(output, /Всего ключей: 3/);
        assert.match(output, /TRADER активных: 0/);
        assert.match(output, /отозван\./);
        assert.match(output, /Веб-админка/);
        console.log('[test:trader] console commands (gen/list/stats/revoke/help) OK');
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });
}

/* ===== Main ============================================================== */

async function main() {
  try {
    runUnitTests();
    await runConsoleTests();
    await runIntegrationTests();
  } finally {
    for (const file of TMP_FILES) {
      try {
        fs.rmSync(file, { force: true });
      } catch (_) {
        // Временный файл мог быть уже удалён.
      }
    }
  }
}

main();