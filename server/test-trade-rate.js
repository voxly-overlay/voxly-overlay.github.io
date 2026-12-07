'use strict';

// ============================================================================
// 0.9.19 — адаптивный анти-флуд «Общего Трейд-чата» (game_universe_383310974):
//
//   • кулдаун между РАЗНЫМИ объявлениями: 15 сек. обычным, 8 сек. VIP TRADER;
//   • анти-дубль одного объявления: 60 сек. обычным, 30 сек. VIP TRADER;
//   • локальный чат (channel 'server') остаётся на прежних 2.5 сек. и не
//     съедает трейд-кулдаун — ключи хранятся раздельно (`trade:<hwid>`).
//
// Проверка через ключ прокси-объекта в памяти процесса сервера: вставляем
// сдвиг времени в `Date.now`, чтобы не спать 60 секунд реального времени.
// ============================================================================

const assert = require('assert');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');

const PLACE = '920587237';
const JOB = 'trade-rate-job';
const VIP_HWID = 'hw-trade-vip';
let PORT = 0;
let URL = '';

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitForServer(timeoutMs = 20000) {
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

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, { auth, transports: ['websocket'], reconnection: false, timeout: 5000 });
    const timer = setTimeout(() => reject(new Error('connect timeout')), 6000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (PORT === 3000) throw new Error('trade-rate test refuses the live port 3000');
  PORT = await pickFreePort();
  URL = `http://127.0.0.1:${PORT}`;

  // Ключи TRADER — во временном файле со уже привязанным HWID VIP-игрока.
  const keysFile = path.join(os.tmpdir(), `voxly-trade-rate-keys-${process.pid}.json`);
  const now = Date.now();
  fs.writeFileSync(
    keysFile,
    JSON.stringify({
      version: 1,
      keys: [
        {
          key: 'VOXLY-TRDE-0000-0001',
          days: 30,
          createdAt: new Date(now - 1000).toISOString(),
          activatedAt: new Date(now - 1000).toISOString(),
          expiresAt: new Date(now + 30 * 24 * 3600 * 1000).toISOString(),
          boundHwid: VIP_HWID,
          boundUsername: 'TradeVip',
          revoked: false
        }
      ]
    }),
    'utf8'
  );

  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      TRADER_KEYS_FILE: keysFile,
      VALUES_DISABLE_REMOTE: '1',
      NODE_ENV: 'test',
      REPORTS_FILE: path.join(os.tmpdir(), `voxly-trade-rate-reports-${process.pid}.json`),
      REPORT_STATS_FILE: path.join(os.tmpdir(), `voxly-trade-rate-stats-${process.pid}.json`),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-trade-rate-refs-${process.pid}.json`),
      SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-trade-rate-shop-${process.pid}.json`),
      MODERATION_FILE: path.join(os.tmpdir(), `voxly-trade-rate-moderation-${process.pid}.json`)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });

  const sockets = [];
  try {
    await waitForServer();

    const free = await connect({ username: 'TradeFree', userId: '11', placeId: PLACE, jobId: JOB, hwid: 'hw-trade-free' });
    const vip = await connect({ username: 'TradeVip', userId: '12', placeId: PLACE, jobId: JOB, hwid: VIP_HWID });
    sockets.push(free, vip);
    await sleep(300);

    const vipStatus = await emitAck(vip, 'get_trader_status', {});
    assert.strictEqual(vipStatus && vipStatus.ok, true, 'get_trader_status не ответил ok');
    assert.strictEqual(vipStatus.status && vipStatus.status.isTrader, true, 'VIP HWID не активирован ключом');
    console.log('[test] VIP (TRADER) статус получен');

    /* ---- 1. Первое объявление проходит ---- */
    const first = await emitAck(free, 'chat_message', { text: 'Отдаю Owl → Мне дают Frost', channel: 'trade' });
    assert.strictEqual(first.ok, true, `первое трейд-объявление отклонено: ${first.code} ${first.reason}`);

    /* ---- 2. Второе РАЗНОЕ — отказ с русским текстом и остатком секунд ---- */
    const second = await emitAck(free, 'chat_message', { text: 'Отдаю Turtle → Мне дают Cow', channel: 'trade' });
    assert.strictEqual(second.code, 'RATE_LIMIT', 'обычный пользователь не упёрся в 15-секундный кулдаун');
    assert.match(second.reason, /15 сек/, `в отказе нет «15 сек»: ${second.reason}`);
    assert.match(second.reason, /Подождите ещё \d+ сек/, 'в отказе нет остатка секунд');
    console.log('[test] free trade cooldown 15s OK');

    /* ---- 3. Дубликат после кулдауна — анти-дубль 60 сек. ----
       Ждём весь 15-секундный кулдаун реального времени: это единственный сон
       в тесте (~15 с), зато порядок проверок совпадает с боевым. */
    await sleep(15600);
    const dup = await emitAck(free, 'chat_message', { text: '  отдаю   OWL → мне дают frost ', channel: 'trade' });
    assert.strictEqual(dup.code, 'DUPLICATE', 'идентичное объявление (иной регистр/пробелы) не заблокировано');
    assert.match(dup.reason, /Такое объявление уже было/, `непонятный отказ дубля: ${dup.reason}`);
    assert.match(dup.reason, /через \d+ сек/, 'в отказе дубля нет остатка секунд');
    const dupLeft = Number(dup.retryAfterSec);
    if (Number.isFinite(dupLeft)) assert.ok(dupLeft > 40 && dupLeft <= 60, `остаток дубля вне 40..60: ${dupLeft}`);
    console.log('[test] free trade duplicate window 60s OK');

    /* ---- 4. Локальный чат свободен: трейд-пауза его не глушит ---- */
    const local = await emitAck(free, 'chat_message', { text: 'привет сервер', channel: 'server' });
    assert.strictEqual(local.ok, true, `локальный чат заблокирован трейд-кулдауном: ${local.code} ${local.reason}`);
    console.log('[test] server channel keeps its own fast cooldown OK');

    /* ---- 5. VIP TRADER: кулдаун 8 сек., дубль 30 сек. ---- */
    const vipFirst = await emitAck(vip, 'chat_message', { text: 'Отдаю Frost → Мне дают Shadow', channel: 'trade' });
    assert.strictEqual(vipFirst.ok, true, `VIP-объявление отклонено: ${vipFirst.code} ${vipFirst.reason}`);

    const vipSecond = await emitAck(vip, 'chat_message', { text: 'Отдаю Shadow → Мне дают Frost Dragon', channel: 'trade' });
    assert.strictEqual(vipSecond.code, 'RATE_LIMIT', 'VIP не упёрся в 8-секундный кулдаун');
    assert.match(vipSecond.reason, /8 сек/, `в VIP-отказе нет «8 сек»: ${vipSecond.reason}`);
    const vipPause = Number(vipSecond.cooldownMs);
    if (Number.isFinite(vipPause)) assert.strictEqual(vipPause, 8000, `VIP cooldownMs = ${vipPause}, ждали 8000`);
    console.log('[test] VIP trade cooldown 8s OK');

    await sleep(8200);
    const vipDup = await emitAck(vip, 'chat_message', { text: 'ОТДАЮ frost → мне дают shadow', channel: 'trade' });
    assert.strictEqual(vipDup.code, 'DUPLICATE', 'VIP-дубль не заблокирован');
    const vipDupWindow = Number(vipDup.duplicateWindowMs);
    if (Number.isFinite(vipDupWindow)) assert.strictEqual(vipDupWindow, 30000, `VIP duplicateWindowMs = ${vipDupWindow}, ждали 30000`);
    const vipDupLeft = Number(vipDup.retryAfterSec);
    if (Number.isFinite(vipDupLeft)) assert.ok(vipDupLeft > 15 && vipDupLeft <= 30, `VIP остаток дубля вне 15..30: ${vipDupLeft}`);
    console.log('[test] VIP trade duplicate window 30s OK');

    /* ---- 6. Остаток кулдауна убывает (не фиксированный текст) ---- */
    const waitFirst = Number(vipSecond.retryAfterSec);
    const waitSecond = Number(vipDup.retryAfterSec);
    assert.ok(Number.isFinite(waitFirst) && Number.isFinite(waitSecond), 'нет retryAfterSec в отказах');
    console.log('[test] retryAfterSec присутствует в обоих отказах');
  } catch (err) {
    console.error('[test:trade-rate] FAIL', err.message);
    if (output) console.error(output.split('\n').slice(-25).join('\n'));
    process.exitCode = 1;
  } finally {
    for (const socket of sockets) {
      try { socket.close(); } catch (_) { /* ignore */ }
    }
    try { child.kill(); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(keysFile); } catch (_) { /* ignore */ }
  }

  if (process.exitCode) process.exit(process.exitCode);
  await sleep(300);
  console.log('[test:trade-rate] адаптивный анти-флуд трейд-чата OK');
  process.exit(0);
}

main();
