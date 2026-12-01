'use strict';

// 0.8.5 «Go» + копирование ника:
//  1. валидация placeId (только цифры) и jobId (UUID Roblox);
//  2. формирование ссылки roblox://placeId=…&gameInstanceId=…;
//  3. кнопка «Go» не рендерится бесплатным пользователям (и не для себя);
//  4. серверный joinLink.js ведёт себя так же, как клиентский join-link.js;
//  5. IPC app:join-server валидирует оба поля до shell.openExternal;
//  6. ник кликабельный, копирование и тост есть в app.js/style.css.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const clientJoin = require(path.join(__dirname, 'renderer', 'join-link.js'));
const serverJoin = require(path.join(__dirname, '..', 'server', 'joinLink.js'));

const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'renderer', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'renderer', 'index.html'), 'utf8');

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

/* ===== 1. placeId ======================================================== */

check('placeId: digits accepted', () => {
  assert.strictEqual(clientJoin.isValidPlaceId(PLACE), true);
  assert.strictEqual(serverJoin.isValidPlaceId(PLACE), true);
});

check('placeId: injection / letters / empty rejected', () => {
  const bad = ['', '  ', '92058723a', 'roblox://x', '-920587237', '920 587', '920587237&gameInstanceId=x', '1e9', '٠١٢'];
  for (const value of bad) {
    assert.strictEqual(clientJoin.isValidPlaceId(value), false, 'client accepted ' + JSON.stringify(value));
    assert.strictEqual(serverJoin.isValidPlaceId(value), false, 'server accepted ' + JSON.stringify(value));
  }
  assert.strictEqual(clientJoin.isValidPlaceId(String(1e25)), false, 'too long placeId must fail');
});

check('placeId: normalize falls back to Adopt Me!', () => {
  assert.strictEqual(clientJoin.normalizePlaceId(''), '920587237');
  assert.strictEqual(clientJoin.normalizePlaceId('bad;rm -rf'), '920587237');
  assert.strictEqual(clientJoin.normalizePlaceId('123456', ''), '123456');
  assert.strictEqual(serverJoin.normalizePlaceId(null), '920587237');
  assert.strictEqual(serverJoin.DEFAULT_PLACE_ID, '920587237');
});

/* ===== 2. jobId ========================================================== */

check('jobId: real UUID accepted (any case)', () => {
  assert.strictEqual(clientJoin.isValidJobId(JOB), true);
  assert.strictEqual(clientJoin.isValidJobId(JOB.toUpperCase()), true);
  assert.strictEqual(serverJoin.isValidJobId(JOB), true);
});

check('jobId: random v4 uuids accepted', () => {
  for (let i = 0; i < 25; i += 1) {
    const uuid = crypto.randomUUID();
    assert.strictEqual(clientJoin.isValidJobId(uuid), true, 'client rejected ' + uuid);
    assert.strictEqual(serverJoin.isValidJobId(uuid), true, 'server rejected ' + uuid);
  }
});

check('jobId: garbage rejected', () => {
  const bad = [
    '',
    'local-test-server',
    JOB.slice(0, -1),
    JOB + '0',
    JOB.replace('-', '_'),
    ' ' + JOB,
    JOB + ' ',
    '<script>alert(1)</script>',
    '4a7f7bd21d5e4f7b9f6c2c1cf1a4b9d0',
    'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz',
    null,
    undefined,
    42
  ];
  for (const value of bad) {
    assert.strictEqual(clientJoin.isValidJobId(value), false, 'client accepted ' + JSON.stringify(value));
    assert.strictEqual(serverJoin.isValidJobId(value), false, 'server accepted ' + JSON.stringify(value));
  }
});

check('jobId: normalize returns empty string for invalid input', () => {
  assert.strictEqual(clientJoin.normalizeJobId('not-a-job'), '');
  assert.strictEqual(serverJoin.normalizeJobId('not-a-job'), '');
  assert.strictEqual(clientJoin.normalizeJobId('  ' + JOB + '  '), JOB);
});

/* ===== 3. roblox:// link ================================================ */

check('buildJoinUrl: exact protocol shape', () => {
  const expected = 'roblox://placeId=920587237&gameInstanceId=' + JOB;
  assert.strictEqual(clientJoin.buildJoinUrl(PLACE, JOB), expected);
  assert.strictEqual(serverJoin.buildJoinUrl(PLACE, JOB), expected);
});

check('buildJoinUrl: null without a valid jobId', () => {
  assert.strictEqual(clientJoin.buildJoinUrl(PLACE, ''), null);
  assert.strictEqual(clientJoin.buildJoinUrl(PLACE, 'bad job'), null);
  assert.strictEqual(serverJoin.buildJoinUrl(PLACE, 'x'), null);
  assert.strictEqual(clientJoin.buildJoinUrl(PLACE, undefined), null);
});

check('buildJoinUrl: invalid placeId falls back to Adopt Me!', () => {
  assert.strictEqual(
    clientJoin.buildJoinUrl('evil://x', JOB),
    'roblox://placeId=920587237&gameInstanceId=' + JOB
  );
  assert.strictEqual(
    serverJoin.buildJoinUrl('', JOB),
    'roblox://placeId=920587237&gameInstanceId=' + JOB
  );
});

check('buildJoinUrl: client and server agree on a matrix of inputs', () => {
  const places = [PLACE, '', 'abc', '123456789', null];
  const jobs = [JOB, '', 'nope', JOB.toUpperCase(), undefined];
  for (const place of places) {
    for (const job of jobs) {
      assert.strictEqual(
        clientJoin.buildJoinUrl(place, job),
        serverJoin.buildJoinUrl(place, job),
        'mismatch for ' + JSON.stringify([place, job])
      );
    }
  }
});

/* ===== 4. «Go» visibility ================================================ */

check('Go hidden for free users (isVip false)', () => {
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB, isVip: false, isOwn: false }), false);
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB, isVip: undefined, isOwn: false }), false);
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB }), false);
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB, isVip: 'true', isOwn: false }), false, 'only a real boolean counts');
});

check('Go shown for VIP on someone else\'s server message', () => {
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB, isVip: true, isOwn: false }), true);
});

check('Go hidden for own messages and for missing/invalid jobId', () => {
  assert.strictEqual(clientJoin.canRenderGo({ jobId: JOB, isVip: true, isOwn: true }), false);
  assert.strictEqual(clientJoin.canRenderGo({ jobId: '', isVip: true, isOwn: false }), false);
  assert.strictEqual(clientJoin.canRenderGo({ jobId: 'job-1', isVip: true, isOwn: false }), false);
  assert.strictEqual(clientJoin.canRenderGo(), false);
});

/* ===== 5. renderer / preload / main wiring =============================== */

check('renderer renders Go only on the trade tab behind the VIP gate', () => {
  assert.ok(/state\.currentTab === 'trade'/.test(appJs), 'Go block must be scoped to the trade tab');
  assert.ok(/helper\.canRenderGo\(\{ jobId: joinJob, isVip: state\.trader\.isTrader, isOwn \}\)/.test(appJs), 'Go gate must use canRenderGo with the live VIP flag');
  assert.ok(/className = 'go-btn'/.test(appJs), 'Go button class missing');
  assert.ok(/title = 'Телепортироваться на сервер этого игрока'/.test(appJs), 'Go title missing');
  assert.ok(/joinServerOf\(joinPlace, joinJob\)/.test(appJs), 'Go click must call joinServerOf');
});

check('copy nick: clickable author + exact toast text', () => {
  assert.ok(/author\.title = 'Нажми, чтобы скопировать ник Roblox'/.test(appJs), 'author title missing');
  assert.ok(/author\.classList\.add\('author-copyable'\)/.test(appJs), 'author must be marked copyable');
  assert.ok(/copyAuthorNick\(message\.author\)/.test(appJs), 'author click must copy the nick');
  assert.ok(/navigator\.clipboard\.writeText\(nick\)/.test(appJs), 'clipboard API must be used');
  assert.ok(/`Ник \$\{nick\} скопирован!`/.test(appJs), 'toast text must be `Ник <ник> скопирован!`');
});

check('preload exposes joinServer; main validates before openExternal', () => {
  assert.ok(/joinServer: \(placeId, jobId\) => ipcRenderer\.invoke\('app:join-server'/.test(preloadJs), 'preload joinServer missing');
  assert.ok(/ipcMain\.handle\('app:join-server'/.test(mainJs), 'main handler missing');
  assert.ok(/shell\.openExternal\(url\)/.test(mainJs), 'main must open the protocol through shell.openExternal');
  assert.ok(/'roblox:\/\/placeId=' \+ encodeURIComponent\(placeId\) \+ '&gameInstanceId=' \+ encodeURIComponent\(jobId\)/.test(mainJs), 'main must build the roblox:// url');
});

check('copyable/Go CSS rules exist', () => {
  assert.ok(/\.msg-author\.author-copyable \{[^}]*cursor: pointer;/.test(css), 'author pointer cursor missing');
  assert.ok(/\.msg-author\.author-copyable:hover \{[^}]*text-decoration-color: currentColor;/.test(css), 'hover underline missing');
  assert.ok(/\.go-btn \{[^}]*background: #16a34a;/.test(css), 'Go must be green (#16a34a)');
  assert.ok(/\.go-btn \{[^}]*border: 1px solid #22c55e;/.test(css), 'Go must keep the #22c55e edge');
  assert.ok(/\.overlay-toast \{[^}]*pointer-events: none;/.test(css), 'toast must not intercept clicks');
  assert.ok(/<script src="join-link\.js"><\/script>/.test(html), 'join-link.js script tag missing');
  assert.ok(html.indexOf('join-link.js') < html.indexOf('app.js'), 'join-link.js must load before app.js');
});

check('nick colour rules were not touched by 0.8.5', () => {
  assert.ok(/const DEFAULT_AUTHOR_COLOR = '#f1f5f9';/.test(appJs), 'default nick colour must stay #f1f5f9');
  assert.ok(!/author\.style\.color = message\.color/.test(appJs), 'server palette must still be unused');
});

console.log('[test] 0.8.5 go-to-server link + nick copy: ' + pass + ' checks OK');
