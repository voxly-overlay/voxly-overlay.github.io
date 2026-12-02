'use strict';

// 0.8.5: серверная часть перехода «Go» — joinLink.js и прикрепление
// placeId/jobId к сообщениям общего трейд-чата.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const joinLink = require('./joinLink');
const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');

const PLACE = '920587237';
const JOB = '4a7f7bd2-1d5e-4f7b-9f6c-2c1cf1a4b9d0';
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

check('server: default placeId is Adopt Me!', () => {
  assert.strictEqual(joinLink.DEFAULT_PLACE_ID, '920587237');
});

check('server: placeId validation is digits-only', () => {
  assert.strictEqual(joinLink.isValidPlaceId(PLACE), true);
  for (const bad of ['', 'abc', '920-587', '920587237 ', '<img>', '1'.repeat(21)]) {
    assert.strictEqual(joinLink.isValidPlaceId(bad), false, 'accepted ' + JSON.stringify(bad));
  }
});

check('server: jobId validation is Roblox UUID', () => {
  assert.strictEqual(joinLink.isValidJobId(JOB), true);
  assert.strictEqual(joinLink.isValidJobId(JOB.toUpperCase()), true);
  for (const bad of ['', 'job', JOB.slice(0, 20), JOB + 'x', '4a7f7bd2_1d5e_4f7b_9f6c_2c1cf1a4b9d0']) {
    assert.strictEqual(joinLink.isValidJobId(bad), false, 'accepted ' + JSON.stringify(bad));
  }
});

check('server: normalize protects the payload', () => {
  assert.strictEqual(joinLink.normalizePlaceId(undefined), PLACE);
  assert.strictEqual(joinLink.normalizePlaceId('123456789'), '123456789');
  assert.strictEqual(joinLink.normalizeJobId('  ' + JOB + '  '), JOB);
  assert.strictEqual(joinLink.normalizeJobId('bad job'), '');
});

check('server: roblox:// url', () => {
  assert.strictEqual(joinLink.buildJoinUrl(PLACE, JOB), `roblox://placeId=${PLACE}&gameInstanceId=${JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl(PLACE, ''), null);
});

check('server.js attaches the validated join block to chat_message', () => {
  assert.ok(/const joinLink = require\('\.\/joinLink'\);/.test(serverSource), 'joinLink module not imported');
  assert.ok(/const joinPlaceId = joinLink\.normalizeAdoptMePlaceId\(/.test(serverSource), 'joinPlaceId not normalised against ADOPT_ME_PLACE_IDS');
  assert.ok(/const joinJobId = isVip \? joinLink\.normalizeJobId\(current\.jobId\) : '';/.test(serverSource), 'joinJobId must come from the socket jobId and be gated by HWID VIP');
  assert.ok(/join: \{ placeId: joinPlaceId, jobId: joinJobId \}/.test(serverSource), 'join block missing from the message');
  const messageBlock = serverSource.slice(serverSource.indexOf('const message = {'), serverSource.indexOf("io.to(targetRoom).emit('chat_message'"));
  assert.ok(!/payload && payload\.join/.test(messageBlock), 'client payload must never supply placeId/jobId');
});

// ---------------------------------------------------------------------------
// 0.9.13: Trading Hub — белый список плейсов Adopt Me!
// ---------------------------------------------------------------------------
const HUB = '132388544979740';
const HUB_V2 = '101395111990323';

check('0.9.13: ADOPT_ME_PLACE_IDS ships all official Adopt Me! places', () => {
  assert.deepStrictEqual(joinLink.ADOPT_ME_PLACE_IDS.slice().sort(), [PLACE, HUB_V2, HUB].sort());
  assert.strictEqual(joinLink.isAdoptMePlaceId(PLACE), true);
  assert.strictEqual(joinLink.isAdoptMePlaceId(HUB), true);
  assert.strictEqual(joinLink.isAdoptMePlaceId(HUB_V2), true);
  // Чужой плейс валиден как число, но не является плейсом Adopt Me!.
  for (const foreign of ['123456789', '1818', '0']) {
    assert.strictEqual(joinLink.isValidPlaceId(foreign), true);
    assert.strictEqual(joinLink.isAdoptMePlaceId(foreign), false, 'whitelisted ' + foreign);
  }
  for (const bad of ['', '920-587', ' 920587237', '920587237 ', null, undefined, 920587237]) {
    assert.strictEqual(joinLink.isAdoptMePlaceId(bad), false, 'accepted ' + JSON.stringify(bad));
  }
});

check('0.9.13: labels name the hub', () => {
  assert.strictEqual(joinLink.adoptMePlaceLabel(HUB), 'Trading Hub');
  assert.strictEqual(joinLink.adoptMePlaceLabel(HUB_V2), 'Trading Hub v2');
  assert.strictEqual(joinLink.adoptMePlaceLabel(PLACE), 'Adopt Me!');
  assert.strictEqual(joinLink.adoptMePlaceLabel('123456789'), null);
});

check('0.9.13: normalizeAdoptMePlaceId keeps the hub, drops foreign places', () => {
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(HUB), HUB);
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(' ' + HUB + ' '), HUB);
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(HUB_V2), HUB_V2);
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId('123456789'), PLACE);
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId(undefined), PLACE);
  // fallback тоже обязан быть из белого списка
  assert.strictEqual(joinLink.normalizeAdoptMePlaceId('123456789', 42), PLACE);
});

check('0.9.13: buildJoinUrl builds a hub deep link and never a foreign one', () => {
  assert.strictEqual(joinLink.buildJoinUrl(HUB, JOB), `roblox://placeId=${HUB}&gameInstanceId=${JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl(HUB_V2, JOB), `roblox://placeId=${HUB_V2}&gameInstanceId=${JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl('', JOB), `roblox://placeId=${PLACE}&gameInstanceId=${JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl('123456789', JOB), `roblox://placeId=${PLACE}&gameInstanceId=${JOB}`);
  assert.strictEqual(joinLink.buildJoinUrl(HUB, ''), null);
});

check('0.9.13: server.js validates placeId against the whitelist everywhere', () => {
  // join
  assert.ok(/placeId: joinLink\.normalizeAdoptMePlaceId\(auth\.placeId\)/.test(serverSource), 'join must whitelist auth.placeId');
  // switch_room (телепорт в хаб / обратно)
  assert.ok(/const nextPlaceId = joinLink\.normalizeAdoptMePlaceId\(payload\.placeId, current\.placeId\);/.test(serverSource), 'switch_room must whitelist the next place');
  // Go-эндпоинт
  const goBlock = serverSource.slice(serverSource.indexOf("socket.on('vip_join'"), serverSource.indexOf("socket.on('activate_trader'"));
  assert.ok(/joinLink\.normalizeAdoptMePlaceId\(/.test(goBlock), 'Go endpoint must normalise placeId against the whitelist');
  // Ни один сырой placeId из auth/payload не должен попадать в комнату.
  assert.ok(!/String\(auth\.placeId \|\| '0'\)/.test(serverSource), 'raw auth.placeId must not reach the room name');
});

console.log('[test] 0.8.5/0.9.13 server join link: ' + pass + ' checks OK');
