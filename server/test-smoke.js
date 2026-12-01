'use strict';

/* Smoke test: moderation unit checks + full Socket.IO scenario against a live server. */

const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const { checkMessage } = require('./moderation');

const PORT = 3107;
const URL = `http://localhost:${PORT}`;
const PLACE = '920587237';
const JOB = 'test-job-1';

function checkModerationCases() {
  const cases = [
    ['привет всем', true],
    ['Ищу питомцев, пишите', true],
    ['зайди http://evil.ru', false],
    ['t . m e / abc', false],
    ['vk.com/abc', false],
    ['мой вк', false],
    ['пиши @user', false],
    ['это скам', false],
    ['продам за реал', false],
    ['скину 100 рублей', false],
    ['бля', false],
    ['ты лох', false],
    ['обмен питомцами', true],
    ['zaeb', false],
    ['zaebal', false],
    ['ebal', false],
    ['ebat', false],
    ['blya', false],
    ['bliat', false],
    ['suka', false],
    ['cyka', false],
    ['nahui', false],
    ['nahuy', false],
    ['pizd', false],
    ['pidor', false],
    ['xui', false],
    ['huy', false],
    ['тг кристина', false],
    ['tg cristina', false],
    ['дс кристина', false],
    ['ds cristina', false],
    ['телеграм', false],
    ['telegram', false],
    ['ватсап', false],
    ['whatsapp', false],
    ['инста', false],
    ['инстаграм', false],
    ['инсталляция', true],
    ['вклад', true],
    ['debate', true],
    ['x'.repeat(200), true],
    ['x'.repeat(201), false]
  ];

  for (const [text, expected] of cases) {
    const result = checkMessage(text);
    assert.strictEqual(result.ok, expected, `moderation mismatch for "${text}": ${JSON.stringify(result)}`);
  }
  console.log(`[test] moderation: ${cases.length} cases OK`);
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

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      auth,
      transports: ['websocket'],
      reconnection: false,
      timeout: 4000
    });
    const timer = setTimeout(() => reject(new Error('connect timeout')), 5000);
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

function emitAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err, response) => {
      if (err) return reject(new Error(`${event} ack timeout`));
      resolve(response);
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  checkModerationCases();

  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD: 'test-smoke-admin' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverOutput = '';
  child.stdout.on('data', (d) => { serverOutput += d.toString(); });
  child.stderr.on('data', (d) => { serverOutput += d.toString(); });

  const sockets = [];
  try {
    await waitForServer();

    // Reject connection without username/jobId
    const bad = io(URL, { auth: { username: '', jobId: '' }, transports: ['websocket'], reconnection: false });
    const rejection = await waitEvent(bad, 'connection_rejected');
    assert.match(rejection.reason, /username|jobId/i);
    bad.close();
    console.log('[test] connection validation OK');

    const alice = await connect({ username: 'Alice', userId: '1', placeId: PLACE, jobId: JOB, hwid: 'hw-alice' });
    const bob = await connect({ username: 'Bob', userId: '2', placeId: PLACE, jobId: JOB, hwid: 'hw-bob' });
    const carol = await connect({ username: 'Carol', userId: '3', placeId: PLACE, jobId: JOB, hwid: 'hw-carol' });
    const dave = await connect({ username: 'Dave', userId: '4', placeId: PLACE, jobId: JOB, hwid: 'hw-dave' });
    sockets.push(alice, bob, carol, dave);

    const firstOnline = await waitEvent(alice, 'online_count', (d) => d.count === 4);
    assert.strictEqual(firstOnline.totalOnline, 4, 'joined/online_count must carry the app-wide online count');
    console.log('[test] rooms + online_count (totalOnline) OK');

    const bobReceives = waitEvent(bob, 'chat_message', (m) => m.author === 'Alice' && m.text === 'Привет всем!');
    const ack1 = await emitAck(alice, 'chat_message', { text: 'Привет всем!', channel: 'server' });
    assert.strictEqual(ack1.ok, true);
    await bobReceives;
    console.log('[test] chat broadcast OK');

    const rateAck = await emitAck(alice, 'chat_message', { text: 'второе сообщение', channel: 'server' });
    assert.strictEqual(rateAck.code, 'RATE_LIMIT');
    await sleep(2600);

    const dupAck = await emitAck(alice, 'chat_message', { text: 'Привет всем!', channel: 'server' });
    assert.strictEqual(dupAck.code, 'DUPLICATE');
    console.log('[test] rate limit + duplicate OK');

    const warnPromise = waitEvent(bob, 'system_warn', (w) => w.code === 'CONTACT');
    const linkAck = await emitAck(bob, 'chat_message', { text: 't . m e / abc', channel: 'server' });
    assert.strictEqual(linkAck.code, 'CONTACT');
    await warnPromise;
    console.log('[test] contact moderation OK');

    const longAck = await emitAck(carol, 'chat_message', { text: 'x'.repeat(201), channel: 'server' });
    assert.strictEqual(longAck.code, 'TOO_LONG');
    console.log('[test] max message length OK');

    const messengerAck = await emitAck(dave, 'chat_message', { text: 'тг кристина', channel: 'server' });
    assert.strictEqual(messengerAck.code, 'CONTACT');
    console.log('[test] messenger markers OK');

    // Three distinct reporters -> auto mute Dave for 60 minutes
    const mutedPromise = waitEvent(dave, 'you_muted', null, 5000);
    for (const reporter of [alice, bob, carol]) {
      const ack = await emitAck(reporter, 'report_user', {
        targetUsername: 'Dave',
        targetHwid: 'hw-dave',
        reason: 'Скам / попытка обмана',
        lastMessage: 'Продам аккаунт за рубли'
      });
      assert.strictEqual(ack.ok, true);
    }

    const mutedEvent = await mutedPromise;
    assert.ok(mutedEvent.until > Date.now());
    const mutedAck = await emitAck(dave, 'chat_message', { text: 'я всё ещё тут', channel: 'server' });
    assert.strictEqual(mutedAck.code, 'MUTED');
    console.log('[test] reports + 3-report autoban OK');

    // Room switch
    dave.emit('switch_room', { placeId: PLACE, jobId: 'test-job-2' });
    const roomChanged = await waitEvent(dave, 'room_changed');
    assert.strictEqual(roomChanged.jobId, 'test-job-2');
    await waitEvent(alice, 'online_count', (d) => d.count === 3);
    console.log('[test] room switch OK');

    // A leave decrements the app-wide counter. Dave is in test-job-2 now, so the
    // room broadcast for test-job-1 is unchanged and only `totalOnline` proves the
    // leave was counted. Probe it from Dave's own room instead: Carol joins him
    // and the leave of that second socket must drop `totalOnline` to 4 (4 live
    // sockets minus the one that left) while the room count returns to 1.
    const eve = await connect({ username: 'Eve', userId: '5', placeId: PLACE, jobId: 'test-job-2', hwid: 'hw-eve' });
    sockets.push(eve);
    await waitEvent(dave, 'online_count', (d) => d.count === 2 && d.totalOnline === 5);
    const afterLeave = waitEvent(dave, 'online_count', (d) => d.count === 1 && d.totalOnline === 4);
    eve.close();
    const leaveSnapshot = await afterLeave;
    assert.strictEqual(leaveSnapshot.count, 1, 'room count drops back to 1 after Eve leaves');
    console.log('[test] leave updates totalOnline OK');

    console.log('[test] ALL SERVER TESTS PASSED');
  } catch (err) {
    console.error('[test] FAILED:', err.message);
    console.error('[test] server output:\n' + serverOutput);
    process.exitCode = 1;
  } finally {
    for (const socket of sockets) socket.close();
    child.kill('SIGTERM');
  }
}

main();
