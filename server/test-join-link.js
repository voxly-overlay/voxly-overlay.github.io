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
  assert.ok(/const joinPlaceId = joinLink\.normalizePlaceId\(/.test(serverSource), 'joinPlaceId not normalised');
  assert.ok(/const joinJobId = isVip \? joinLink\.normalizeJobId\(current\.jobId\) : '';/.test(serverSource), 'joinJobId must come from the socket jobId and be gated by HWID VIP');
  assert.ok(/join: \{ placeId: joinPlaceId, jobId: joinJobId \}/.test(serverSource), 'join block missing from the message');
  const messageBlock = serverSource.slice(serverSource.indexOf('const message = {'), serverSource.indexOf("io.to(targetRoom).emit('chat_message'"));
  assert.ok(!/payload && payload\.join/.test(messageBlock), 'client payload must never supply placeId/jobId');
});

console.log('[test] 0.8.5 server join link: ' + pass + ' checks OK');
