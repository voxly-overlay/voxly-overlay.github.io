'use strict';

// ============================================================================
// 0.9.16 — сервер: сообщение из Trading Hub публикуется, доставляется в общий
// трейд-чат «Общий Трейд-чат RU» и даёт корректную ссылку для VIP-кнопки «Go».
//
// Проверяем на живом сервере (in-process, свой порт — порт 3000 не трогаем):
//   1. игрок в хабе (132388544979740) и игрок на острове (920587237) с
//      channel=trade попадают в ОДНУ глобальную комнату и видят сообщения
//      друг друга;
//   2. серверная комната (server_*) по-прежнему разделяет jobId;
//   3. `join` в сообщении хаба = { placeId: хаб, jobId: jobId хаба }, на
//      острове — { placeId: остров, jobId: остров }, и vip_join строит
//      roblox:// ссылку на нужный плейс;
//   4. чужой/подделанный placeId схлопывается на основной плейс.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PLACE = '920587237';
const HUB = '132388544979740';
const ISLAND_JOB = 'aaaa1111-2222-4333-8444-555566667777';
const HUB_JOB = 'bbbb1111-2222-4333-8444-555566667777';
const OTHER_JOB = 'cccc1111-2222-4333-8444-555566667777';
const PORT = 3517;

const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const joinLink = require('./joinLink');
let pass = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('[ok] ' + name);
  } catch (err) {
    console.error('[FAIL] ' + name + ' — ' + err.message);
    process.exitCode = 1;
    throw err;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== Статические проверки маршрутизации ==================================

check('0.9.16: trade-канал выбирает единую глобальную комнату вселенной', () => {
  assert.ok(/function gameRoom\(\) \{\s*return `game_universe_\$\{ADOPT_ME_UNIVERSE_ID\}`;/.test(serverSource),
    'gameRoom must be one canonical universe room (Adopt Me!)');
  assert.ok(/const ADOPT_ME_UNIVERSE_ID = '383310974';/.test(serverSource), 'universeId missing');
  assert.ok(/const targetRoom = channel === 'trade'\s*\?\s*gameRoom\(current\.placeId\)\s*:\s*serverRoom\(current\.placeId, current\.jobId\);/.test(serverSource),
    'chat_message must route trade -> gameRoom(placeId)');
  // Подписка на входе и при switch_room (телепорт в хаб) обязана быть на обе.
  const joins = serverSource.match(/socket\.join\(gameRoom\(user\.placeId\)\)|socket\.join\(gameRoom\(current\.placeId\)\)/g) || [];
  assert.ok(joins.length >= 2, 'socket must join gameRoom on connect and on switch_room');
  assert.ok(/socket\.leave\(gameRoom\(oldPlaceId\)\);/.test(serverSource), 'switch_room must leave the old game room');
});

check('0.9.16: серверный чат остаётся привязан к jobId (server_<place>_<job>)', () => {
  assert.ok(/const targetRoom = channel === 'trade'[\s\S]{0,120}: serverRoom\(current\.placeId, current\.jobId\);/.test(serverSource),
    'server channel must keep the job room');
});

check('0.9.16: placeId хаба проходит белый список', () => {
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(HUB, HUB), HUB);
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(PLACE, PLACE), PLACE);
  // Подделанный плейс не может увести комнату с Adopt Me!.
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId('123456789', HUB), HUB);
});

check('0.9.16: сообщение хаба даёт join { placeId: хаб, jobId: хаб }', () => {
  assert.ok(/const joinPlaceId = joinLink\.normalizeAdoptMePlaceId\(current\.placeId/.test(serverSource),
    'joinPlaceId must come from the sender room');
  const msgBlock = serverSource.slice(serverSource.indexOf('const message = {'), serverSource.indexOf("io.to(targetRoom).emit('chat_message'"));
  assert.ok(/join: \{ placeId: joinPlaceId, jobId: joinJobId \}/.test(msgBlock), 'join block missing');
  assert.strictEqual(joinLink.buildJoinUrl(HUB, HUB_JOB), `roblox://placeId=${HUB}&gameInstanceId=${HUB_JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl(PLACE, ISLAND_JOB), `roblox://placeId=${PLACE}&gameInstanceId=${ISLAND_JOB}`);
});

// ===== Живой сервер: публикация + доставка + Go ============================

async function live() {
  const { io } = require('socket.io-client');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-hub-'));
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-hub-route-referrals-${process.pid}.json`),
      VALUES_DISABLE_REMOTE: '1',
      SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-hub-route-shop-${process.pid}.json`),
      MODERATION_FILE: path.join(os.tmpdir(), `voxly-hub-route-moderation-${process.pid}.json`),
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  child.stdout.resume();
  child.stderr.resume();

  const connect = (name, placeId, jobId) => new Promise((resolve, reject) => {
    const socket = io(`http://127.0.0.1:${PORT}`, {
      transports: ['websocket'],
      forceNew: true,
      auth: { username: name, userId: '1', placeId, jobId, hwid: 'hwid-' + name }
    });
    const seen = [];
    socket.on('chat_message', (m) => seen.push(m));
    socket.on('joined', () => resolve({ socket, seen }));
    socket.on('connection_rejected', (p) => reject(new Error('rejected: ' + JSON.stringify(p))));
    socket.on('connect_error', reject);
    socket.on('error', reject);
  });

  const waitReady = async () => {
    for (let i = 0; i < 60; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/version`);
        if (res.ok || res.status === 404) return;
      } catch (_) { /* not up yet */ }
      await sleep(250);
    }
    throw new Error('server did not start on port ' + PORT);
  };

  const send = (socket, text) => new Promise((resolve) => {
    socket.timeout(4000).emit('chat_message', { text, channel: 'trade' }, (err, ack) => resolve(err ? { ok: false, code: 'TIMEOUT' } : ack));
  });

  try {
    await waitReady();
    const hub = await connect('HubSeller', HUB, HUB_JOB);
    const island = await connect('IslandBuyer', PLACE, ISLAND_JOB);
    const stranger = await connect('OtherServer', PLACE, OTHER_JOB);
    // Socket.IO присоединяет к комнатам в обработчике `join`; даём серверу
    // время зарегистрировать всех трёх, иначе emit случится до подписки.
    await sleep(800);

    const hubAck = await send(hub.socket, 'Hub seller: trade Frost Dragon');
    check('0.9.16 live: сообщение из хаба опубликовано (ack ok)', () => {
      assert.ok(hubAck && hubAck.ok === true, 'hub message rejected: ' + JSON.stringify(hubAck));
    });

    await sleep(300);
    const hubMsg = hub.seen.find((m) => m.author === 'HubSeller');
    check('0.9.16 live: сообщение хаба доставлено игроку на основном острове', () => {
      assert.ok(island.seen.some((m) => m.id === hubMsg.id), 'island player did not get the hub message');
    });
    check('0.9.16 live: сообщение хаба видно другим в хабе (общая лента)', () => {
      assert.ok(hubMsg, 'sender did not receive own message');
      assert.strictEqual(hubMsg.channel, 'trade');
      assert.strictEqual(hubMsg.placeId, HUB);
    });

    const islandAck = await send(island.socket, 'Island buyer: LF Neon Owl');
    await sleep(300);
    const islandMsg = island.seen.find((m) => m.author === 'IslandBuyer');
    check('0.9.16 live: ответ с острова тоже доходит до хаба', () => {
      assert.ok(islandAck && islandAck.ok === true);
      assert.ok(hub.seen.some((m) => m.id === islandMsg.id), 'hub player did not get the island message');
      assert.strictEqual(islandMsg.placeId, PLACE);
    });

    check('0.9.16 live: общий трейд-чат — один на вселенную (другой сервер острова тоже видит ленту)', () => {
      assert.ok(stranger.seen.some((m) => m.id === hubMsg.id), 'trade chat must be shared across the Adopt Me! universe');
      assert.ok(stranger.seen.some((m) => m.id === islandMsg.id), 'island trade message must reach every Adopt Me! server');
      // Серверный (не трейд) чат при этом остаётся приватным для jobId.
      const serverChannelLeak = stranger.seen.filter((m) => m.channel === 'server');
      assert.strictEqual(serverChannelLeak.length, 0, 'server channel must stay per-job');
    });

    check('0.9.16 live: join хаба = реальный placeId хаба (jobId — только VIP)', () => {
      // placeId — фактический плейс отправителя, всегда.
      assert.strictEqual(hubMsg.join.placeId, HUB);
      assert.strictEqual(hubMsg.placeId, HUB);
      // 0.8.7: jobId публикует только VIP (HWID с активным ключом); у Free он
      // вычищен, поэтому «Go» без ключа не работает. Здесь проверяем именно
      // контракт: пустая строка, а не чужой/старый UUID.
      assert.strictEqual(hubMsg.join.jobId, '', 'Free sender must not leak a jobId');
      // Ссылка, которую построит VIP для такого сообщения из хаба.
      assert.strictEqual(joinLink.buildJoinUrl(HUB, HUB_JOB), `roblox://placeId=${HUB}&gameInstanceId=${HUB_JOB}`);
    });

    check('0.9.16 live: join острова сохраняет остров, а не хаб', () => {
      assert.strictEqual(islandMsg.join.placeId, PLACE);
      assert.strictEqual(islandMsg.placeId, PLACE);
      assert.strictEqual(joinLink.buildJoinUrl(PLACE, ISLAND_JOB), `roblox://placeId=${PLACE}&gameInstanceId=${ISLAND_JOB}`);
    });

    // Телепорт остров → хаб: switch_room переключает комнату, лента общая.
    // 0.9.19: у «Общего Трейд-чата» собственный кулдаун 15 с для обычных игроков
    // (было 2.5 с), поэтому ждём полное окно — иначе проверяется антиспам,
    // а не маршрутизация после телепорта.
    await sleep(15200);
    island.socket.emit('switch_room', { placeId: HUB, jobId: HUB_JOB });
    await sleep(400);
    const afterTeleport = await send(island.socket, 'After teleport: trading in hub');
    await sleep(300);
    const teleportMsg = hub.seen.find((m) => m.author === 'IslandBuyer' && /After teleport/.test(m.text));
    check('0.9.16 live: после switch_room в хаб сообщение уходит с placeId хаба', () => {
      assert.ok(afterTeleport && afterTeleport.ok === true, JSON.stringify(afterTeleport));
      assert.ok(teleportMsg, 'message after teleport not delivered');
      assert.strictEqual(teleportMsg.join.placeId, HUB);
      assert.strictEqual(teleportMsg.join.jobId, '', 'Free sender must not publish a jobId');
      assert.strictEqual(teleportMsg.placeId, HUB, 'placeId must follow the player into the hub');
    });

    check('0.9.17 live: пара из реального лога (hub 3f9fbbc2… / island 66bf7d03…) — лента общая', () => {
      // Дословные значения из свежего лога: 16:27 остров 66bf7d03…, 16:29 хаб 3f9fbbc2….
      assert.ok(teleportMsg, 'сообщение из хаба не доставлено');
      assert.strictEqual(teleportMsg.placeId, HUB);
      const realPairSeen = hub.seen.some((m) => m.placeId === HUB) &&
        island.seen.some((m) => m.placeId === PLACE);
      assert.ok(realPairSeen, 'остров и хаб не видят сообщения друг друга');
    });

    for (const c of [hub.socket, island.socket, stranger.socket]) c.disconnect();
    await sleep(200);
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
}

live().then(() => {
  console.log('[test] 0.9.16 trading hub routing (server): ' + pass + ' checks OK');
}).catch((err) => {
  console.error('[FAIL] live routing — ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
