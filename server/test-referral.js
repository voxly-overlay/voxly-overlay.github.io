'use strict';

/*
 * 0.8.0 tests: реферальная система, рамки ника.
 *  - unit: коды VOX-XXXXXX, защита от самореферала/повтора/взаимного обмена,
 *          накопление 900 с, награды +12 ч и +24 ч за 3 друзей, ограничение дельты;
 *  - unit: frameStyles — набор стилей, VIP-дампинг без статуса, каталог;
 *  - integration: REST /api/referral/*, /api/frames, socket set_frame_style,
 *          frameStyle в chat_message, /api/admin/referrals.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');

const PORT = 3113;
const BASE = `http://127.0.0.1:${PORT}`;
const PLACE = '920587237';
const JOB = 'referral-job';
const ADMIN_PASSWORD = 'test-referral-pass';

const TMP_FILES = [];
function tmpFile(label) {
  const file = path.join(os.tmpdir(), `voxly-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  TMP_FILES.push(file);
  return file;
}

const REF_FILE = tmpFile('referrals-unit');
const KEYS_FILE = tmpFile('referral-keys');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ===== Unit: referralService ============================================== */

function referralUnitTests() {
  process.env.REFERRALS_FILE = REF_FILE;
  const svc = require('./referralService');

  const a = svc.ensureCode('hw-alpha');
  const b = svc.ensureCode('hw-beta');
  assert.match(a.code, /^VOX-[A-Z0-9]{6}$/, 'код должен быть VOX-XXXXXX');
  assert.strictEqual(svc.ensureCode('hw-alpha').code, a.code, 'код постоянный для HWID');
  assert.notStrictEqual(a.code, b.code, 'коды разных устройств различаются');

  assert.strictEqual(svc.applyCode({ hwid: 'hw-alpha', code: a.code }).code, 'SELF_REFERRAL');
  assert.strictEqual(svc.applyCode({ hwid: 'hw-beta', code: 'VOX-BAD' }).code, 'BAD_CODE');
  assert.strictEqual(svc.applyCode({ hwid: 'hw-beta', code: 'VOX-ZZZZZZ' }).code, 'CODE_NOT_FOUND');

  const applied = svc.applyCode({ hwid: 'hw-beta', code: a.code });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  assert.strictEqual(svc.applyCode({ hwid: 'hw-beta', code: a.code }).code, 'ALREADY_APPLIED');
  assert.strictEqual(svc.applyCode({ hwid: 'hw-beta', code: b.code }).code, 'ALREADY_APPLIED');

  // Взаимный обмен: beta уже привязан к alpha → alpha не может применить код beta.
  assert.strictEqual(svc.applyCode({ hwid: 'hw-alpha', code: b.code }).code, 'MUTUAL_REFERRAL');

  // Дельта больше MAX_PLAUSIBLE_SECONDS режется.
  const huge = svc.addPlayTime({ hwid: 'hw-beta', seconds: 999999 });
  assert.strictEqual(huge.qualified, true, 'после обрезки дельты 6 ч ≥ 15 мин — квалификация');
  const rewards = huge.rewards.map((r) => r.reason).sort();
  assert.deepStrictEqual(rewards, ['friend_bonus'], 'первый друг даёт только +12 ч приглашённому');

  // Квалифицированный больше не копит время.
  const again = svc.addPlayTime({ hwid: 'hw-beta', seconds: 100 });
  assert.strictEqual(again.rewards.length, 0);

  // Ещё два друга → порог 3 → пригласивший получает +24 ч.
  const c = svc.ensureCode('hw-gamma');
  const d = svc.ensureCode('hw-delta');
  svc.applyCode({ hwid: 'hw-gamma', code: a.code });
  svc.applyCode({ hwid: 'hw-delta', code: a.code });
  const g = svc.addPlayTime({ hwid: 'hw-gamma', seconds: 900 });
  assert.deepStrictEqual(g.rewards.map((r) => r.reason), ['friend_bonus']);
  const dd = svc.addPlayTime({ hwid: 'hw-delta', seconds: 900 });
  const reasons = dd.rewards.map((r) => r.reason).sort();
  assert.deepStrictEqual(reasons, ['friend_bonus', 'referrer_reward'], 'третий друг даёт +24 ч пригласившему');

  const statusA = svc.getStatus('hw-alpha');
  assert.strictEqual(statusA.qualifiedCount, 3);
  assert.strictEqual(statusA.invitedCount, 3);
  assert.strictEqual(statusA.progress, 0, '3 % 3 = 0');
  assert.strictEqual(statusA.toNextReward, 3);

  const stats = svc.stats();
  assert.strictEqual(stats.invited, 3);
  assert.strictEqual(stats.qualified, 3);
  assert.strictEqual(stats.rewardBlocks, 1);

  // Персистентность: код не меняется после перезагрузки файла.
  svc._reload();
  process.env.REFERRALS_FILE = REF_FILE;
  const reloaded = require('./referralService');
  reloaded._reload();
  assert.strictEqual(reloaded.ensureCode('hw-alpha').code, a.code, 'код восстанавливается из файла');

  console.log('[test:referral] unit: код, самореферал, повтор, взаимный обмен, награды +12ч/+24ч OK');
}

/* ===== Unit: frameStyles ================================================== */

function frameUnitTests() {
  const frames = require('./frameStyles');
  assert.deepStrictEqual(frames.FREE_FRAME_STYLES, ['default', 'sky', 'emerald', 'rose']);
  assert.deepStrictEqual(frames.VIP_FRAME_STYLES, ['vip_gold', 'vip_neon', 'vip_mega', 'vip_diamond']);

  assert.strictEqual(frames.resolveFrameStyle('sky', false).style, 'sky');
  assert.strictEqual(frames.resolveFrameStyle('vip_gold', true).style, 'vip_gold');
  const down = frames.resolveFrameStyle('vip_gold', false);
  assert.strictEqual(down.style, 'default', 'VIP-рамка без статуса сбрасывается');
  assert.strictEqual(down.downgraded, true);
  assert.strictEqual(frames.resolveFrameStyle('hacked', true).style, 'default', 'неизвестный id → default');
  assert.strictEqual(frames.resolveFrameStyle(null, true).style, 'default');
  assert.strictEqual(frames.resolveFrameStyle('VIP_NEON', true).style, 'vip_neon', 'регистр не важен');

  const catalog = frames.catalog();
  assert.strictEqual(catalog.free.length, 4);
  assert.strictEqual(catalog.vip.length, 4);
  assert.ok(catalog.vip.every((style) => style.vip === true));

  // 0.8.2: бесплатные стили — ТОЛЬКО цвет ника, фон пузыря есть лишь у VIP.
  assert.ok(catalog.free.every((style) => style.bubble === false), 'бесплатные стили без фона пузыря');
  assert.ok(catalog.vip.every((style) => style.bubble === true), 'VIP-стили всегда с фоном пузыря');
  assert.ok(catalog.free.every((style) => typeof style.description === 'string' && style.description), 'у стиля есть описание');
  for (const style of [...catalog.free, ...catalog.vip]) {
    assert.strictEqual(frames.hasBubbleBackground(style.id), style.bubble === true, `hasBubbleBackground(${style.id})`);
  }
  assert.strictEqual(frames.hasBubbleBackground('default'), false);
  assert.strictEqual(frames.hasBubbleBackground('sky'), false);
  assert.strictEqual(frames.hasBubbleBackground('vip_gold'), true);

  const vipResolved = frames.resolveFrameStyle('vip_gold', true);
  assert.strictEqual(vipResolved.vip, true);
  assert.strictEqual(vipResolved.bubble, true);
  const freeResolved = frames.resolveFrameStyle('emerald', true);
  assert.strictEqual(freeResolved.vip, false);
  assert.strictEqual(freeResolved.bubble, false);
  // Даже VIP-пользователь не получает пузырь вместе с бесплатным цветом.
  const plainResolved = frames.resolveFrameStyle('rose', false);
  assert.strictEqual(plainResolved.style, 'rose');
  assert.strictEqual(plainResolved.bubble, false);
  // Сброс VIP-стиля всегда даёт default без фона.
  assert.strictEqual(down.bubble, false);

  console.log('[test:referral] unit: валидация рамок и каталог OK');
}

/* ===== Integration ======================================================= */

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch (_) {
      /* сервер ещё стартует */
    }
    await sleep(150);
  }
  throw new Error('server did not start');
}

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth, transports: ['websocket'] });
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 6000);
    socket.on('connect', () => {
      clearTimeout(timer);
      const joined = new Promise((res) => socket.once('joined', res));
      resolve({ socket, joined });
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(6000).emit(event, payload, (err, response) => {
      if (err) return reject(new Error(`${event} ack timeout`));
      resolve(response);
    });
  });
}

function waitEvent(socket, event, predicate) {
  return new Promise((resolve) => {
    const handler = (payload) => {
      if (!predicate || predicate(payload)) {
        socket.off(event, handler);
        resolve(payload);
      }
    };
    socket.on(event, handler);
  });
}

async function adminLogin() {
  const response = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD })
  });
  const payload = await response.json();
  assert.strictEqual(response.status, 200, JSON.stringify(payload));
  return payload.token;
}

async function runIntegration() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      ADMIN_PASSWORD,
      TRADER_KEYS_FILE: KEYS_FILE,
      REFERRALS_FILE: REF_FILE,
      SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-referral-shop-${process.pid}.json`),
      MODERATION_FILE: path.join(os.tmpdir(), `voxly-referral-moderation-${process.pid}.json`),
      // 0.9.65: порог квалификации понижен, чтобы интеграционный тест не ждал
      // 15 реальных минут; серверный кламп по прошедшему времени остаётся.
      REFERRAL_QUALIFY_SECONDS: '3',
      VALUES_DISABLE_REMOTE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  const sockets = [];
  try {
    await waitForServer();

    // --- /api/frames -----------------------------------------------------
    const framesResponse = await fetch(`${BASE}/api/frames`);
    assert.strictEqual(framesResponse.status, 200);
    const framesPayload = await framesResponse.json();
    assert.strictEqual(framesPayload.free.length, 4);
    assert.strictEqual(framesPayload.vip.length, 4);
    console.log('[test:referral] GET /api/frames OK');

    // --- REST referral status/apply --------------------------------------
    const statusRes = await fetch(`${BASE}/api/referral/status?hwid=hw-rest-a`);
    assert.strictEqual(statusRes.status, 200);
    const statusPayload = await statusRes.json();
    assert.match(statusPayload.referralCode, /^VOX-[A-Z0-9]{6}$/);
    assert.strictEqual(statusPayload.applyAllowed, true);

    const noHwid = await fetch(`${BASE}/api/referral/status`);
    assert.strictEqual(noHwid.status, 400);

    const applyRes = await fetch(`${BASE}/api/referral/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwid: 'hw-rest-b', code: statusPayload.referralCode })
    });
    assert.strictEqual(applyRes.status, 200);
    const applyPayload = await applyRes.json();
    assert.strictEqual(applyPayload.ok, true);
    assert.strictEqual(applyPayload.status.applyAllowed, false);

    const selfRes = await fetch(`${BASE}/api/referral/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwid: 'hw-rest-a', code: statusPayload.referralCode })
    });
    assert.strictEqual(selfRes.status, 400);
    assert.strictEqual((await selfRes.json()).code, 'SELF_REFERRAL');
    console.log('[test:referral] REST status/apply + самореферал 400 OK');

    // --- socket: рамки ---------------------------------------------------
    const trader = await connect({ username: 'FrameTrader', userId: '21', placeId: PLACE, jobId: JOB, hwid: 'hw-frame-trader', frameStyle: 'vip_gold' });
    const plain = await connect({ username: 'FramePlain', userId: '22', placeId: PLACE, jobId: JOB, hwid: 'hw-frame-plain', frameStyle: 'vip_mega' });
    sockets.push(trader.socket, plain.socket);

    const traderJoined = await trader.joined;
    assert.strictEqual(traderJoined.frameStyle, 'default', 'VIP-рамка без статуса сбрасывается на join');
    const plainJoined = await plain.joined;
    assert.strictEqual(plainJoined.frameStyle, 'default');
    assert.ok(plainJoined.referral, 'joined несёт referral-статус');

    // Выдаём VIP аккаунту FrameTrader напрямую через сервис? Нет: даём ключ из админки.
    const token = await adminLogin();
    const options = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
    const keyRes = await fetch(`${BASE}/api/admin/keys`, {
      method: 'POST',
      headers: options.headers,
      body: JSON.stringify({ days: 1, count: 1 })
    });
    const keyPayload = await keyRes.json();
    const activation = await emitAck(trader.socket, 'activate_trader', { key: keyPayload.keys[0].key });
    assert.strictEqual(activation.ok, true, JSON.stringify(activation));

    const setVip = await emitAck(trader.socket, 'set_frame_style', { frameStyle: 'vip_neon' });
    assert.strictEqual(setVip.ok, true);
    assert.strictEqual(setVip.frameStyle, 'vip_neon');
    assert.strictEqual(setVip.downgraded, false);

    const setDowngraded = await emitAck(plain.socket, 'set_frame_style', { frameStyle: 'vip_gold' });
    assert.strictEqual(setDowngraded.frameStyle, 'default', 'бесплатный не получает VIP-рамку');
    assert.strictEqual(setDowngraded.downgraded, true);

    const setFree = await emitAck(plain.socket, 'set_frame_style', { frameStyle: 'sky' });
    assert.strictEqual(setFree.frameStyle, 'sky');

    // --- frameStyle в сообщении ------------------------------------------
    const seen = waitEvent(plain.socket, 'chat_message', (m) => m.author === 'FrameTrader');
    await emitAck(trader.socket, 'chat_message', { text: 'vip neon рамка', channel: 'server' });
    const traderMessage = await seen;
    assert.strictEqual(traderMessage.frameStyle, 'vip_neon');
    assert.strictEqual(traderMessage.isTrader, true);

    await sleep(2600);
    const seenPlain = waitEvent(trader.socket, 'chat_message', (m) => m.author === 'FramePlain');
    await emitAck(plain.socket, 'chat_message', { text: 'sky рамка у меня', channel: 'server', frameStyle: 'sky' });
    const plainMessage = await seenPlain;
    assert.strictEqual(plainMessage.frameStyle, 'sky');
    assert.strictEqual(plainMessage.frameBubble, false, 'бесплатный цвет не рисует пузырь');
    assert.strictEqual(plainMessage.frameVip, false);

    // 0.8.2: подделка VIP-стиля в самом сообщении не проходит.
    await sleep(2600);
    const seenForged = waitEvent(trader.socket, 'chat_message', (m) => m.author === 'FramePlain');
    await emitAck(plain.socket, 'chat_message', { text: 'хочу золотой пузырь', channel: 'server', frameStyle: 'vip_gold' });
    const forgedMessage = await seenForged;
    assert.strictEqual(forgedMessage.frameStyle, 'default', 'VIP-стиль в chat_message сбрасывается на default');
    assert.strictEqual(forgedMessage.frameBubble, false, 'подделанный фон не применяется');
    assert.strictEqual(forgedMessage.frameVip, false);
    console.log('[test:referral] socket: рамки VIP/free, сброс и frameStyle в чате OK');

    // --- playtime: приглашённый получает +12 ч ---------------------------
    const inviterKey = await fetch(`${BASE}/api/referral/status?hwid=hw-frame-trader`);
    const inviterStatus = await inviterKey.json();
    await fetch(`${BASE}/api/referral/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwid: 'hw-frame-plain', code: inviterStatus.referralCode })
    });

    // --- 0.9.65: один запрос «900 секунд» сразу после коннекта не катит -----
    const fresh = await connect({ username: 'FrameFresh', userId: '23', placeId: PLACE, jobId: JOB, hwid: 'hw-frame-fresh' });
    sockets.push(fresh.socket);
    await fresh.joined;
    await fetch(`${BASE}/api/referral/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwid: 'hw-frame-fresh', code: inviterStatus.referralCode })
    });
    const cheat = await emitAck(fresh.socket, 'referral_playtime', { seconds: 900 });
    assert.strictEqual(cheat.qualified, false, `фарм рефералки: ${JSON.stringify(cheat)}`);
    assert.ok(Number(cheat.added) <= 3, `зачтено больше реального времени: ${cheat.added}`);
    console.log('[test:referral] быстрый 900-секундный отчёт не квалифицирует OK');

    const progress = await emitAck(plain.socket, 'referral_playtime', { seconds: 900 });
    assert.strictEqual(progress.ok, true);
    assert.strictEqual(progress.qualified, true, JSON.stringify(progress));
    assert.ok(progress.rewards.some((r) => r.reason === 'friend_bonus'), 'друг получает +12 ч');

    // Приглашённый стал VIP по бонусу.
    const plainStatus = await emitAck(plain.socket, 'get_trader_status', {});
    assert.strictEqual(plainStatus.status.isTrader, true, 'бонус +12 ч включает VIP');

    // Теперь VIP-рамка разрешена.
    const afterBonus = await emitAck(plain.socket, 'set_frame_style', { frameStyle: 'vip_mega' });
    assert.strictEqual(afterBonus.frameStyle, 'vip_mega');
    console.log('[test:referral] playtime 900 c → +12 ч VIP и доступ к VIP-рамкам OK');

    // --- админка ----------------------------------------------------------
    const adminReferrals = await (await fetch(`${BASE}/api/admin/referrals`, { headers: options.headers })).json();
    assert.strictEqual(adminReferrals.ok, true);
    assert.ok(adminReferrals.stats.invited >= 1);
    assert.ok(Array.isArray(adminReferrals.rows));
    const adminStats = await (await fetch(`${BASE}/api/admin/stats`, { headers: options.headers })).json();
    assert.ok(adminStats.referrals && typeof adminStats.referrals.invited === 'number');
    const adminHtml = await (await fetch(`${BASE}/admin`)).text();
    assert.match(adminHtml, /Реферальная сеть/, 'админка показывает блок рефералов');
    console.log('[test:referral] админка: /api/admin/referrals + карточка OK');

    console.log('[test:referral] ALL REFERRAL/FRAME TESTS PASSED');
  } catch (err) {
    console.error('[test:referral] FAILED:', err.message);
    console.error('[test:referral] server output:\n' + output);
    process.exitCode = 1;
  } finally {
    for (const socket of sockets) socket.close();
    child.kill('SIGTERM');
    for (const file of TMP_FILES) {
      try { fs.unlinkSync(file); } catch (_) { /* уже удалён */ }
    }
  }
}

try {
  referralUnitTests();
  frameUnitTests();
} catch (err) {
  console.error('[test:referral] UNIT FAILED:', err.message);
  process.exitCode = 1;
}

runIntegration();
