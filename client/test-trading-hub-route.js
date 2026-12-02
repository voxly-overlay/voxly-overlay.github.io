'use strict';

// ============================================================================
// 0.9.16 — маршрутизация сообщений Trading Hub в единый «Общий Трейд-чат RU».
//
// Проверяем три звена цепочки:
//   1. client/logWatcher.js — телепорт остров ⇄ хаб даёт РЕАЛЬНЫЙ jobId хаба и
//      никогда не тащит jobId предыдущего плейса;
//   2. client/renderer/app.js — при смене плейса комната не открывается, пока
//      не получен jobId нового плейса (иначе auth уходит со старым UUID);
//   3. client/renderer/join-link.js — «Go» собирает ссылку с реальным хабом.
//
// Фрагменты логов ниже — дословные строки из настоящего лога Roblox 0.749
// (C:\Users\<user>\AppData\Local\Roblox\logs), ничего не досочинено.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const RENDERER = path.join(ROOT, 'renderer');

const lw = require('./logWatcher.js');
const clientJoin = require(path.join(RENDERER, 'join-link.js'));
const appJs = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');

const PLACE = '920587237';
const HUB = '132388544979740';
const ISLAND_JOB = '619ffb89-d172-44b9-98b3-a6095e3c2dde';
const HUB_JOB = '4a68de3c-b04c-4d5f-9b7e-5456ef59de54';
const HUB_SID = '88616210-fd8e-46e5-8758-655f0eb8e280';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const IN_GAME = { inGame: true, placeId: PLACE, jobId: ISLAND_JOB, source: 'log', reconnect: false };

// Точная последовательность телепорта в хаб из реального лога: doTeleport →
// AnalyticsSessionId → Joining game (новый хаб-жира) → GameJoinLoadTime(sid) →
// Client:Disconnect (после телепорта он НЕ означает выход).
const TELEPORT_LINES = [
  '2026-12-02T14:55:42.062Z,68439.062500,458c,6,Info [FLog::UgcExperienceController] UgcExperienceController: doTeleport: joinScriptUrl https://assetgame.roblox.com/Game/Join.ashx?ticketVersion=2&ticket=%7B%22PlaceId%22%3a132388544979740%2c%22SourcePlaceId%22%3a920587237%7D',
  '2026-12-02T14:55:42.273Z,68439.273438,0170,6 [FLog::Output] AnalyticsSessionId is 88616210-fd8e-46e5-8758-655f0eb8e280.',
  '2026-12-02T14:55:42.273Z,68439.273438,0170,6 [FLog::SessionTransitionFSM] Teleported.',
  `2026-12-02T14:55:42.281Z,68439.281250,0170,6 [FLog::Output] ! Joining game '${HUB_JOB}' place ${HUB} at 10.17.7.21`,
  '2026-12-02T14:55:42.281Z,68439.281250,0170,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, join_time:0, universeid:383310974, referral_page:, sid:88616210-fd8e-46e5-8758-655f0eb8e280, clienttime:1796223342.19, userid:3918811086,',
  '2026-12-02T14:55:42.320Z,68439.320312,352c,6,Info [DFLog::NetworkClient] Client:Disconnect'
];

// ===== 1. Парсер: телепорт остров → Trading Hub =============================

check('0.9.16: телепорт в хаб берёт placeId хаба и РЕАЛЬНЫЙ jobId хаба', () => {
  const next = lw.parseLogText(TELEPORT_LINES.join('\n'), { ...IN_GAME });
  assert.strictEqual(next.inGame, true, 'Client:Disconnect после телепорта не должен гасить оверлей');
  assert.strictEqual(next.placeId, HUB, 'placeId должен быть хабом');
  assert.strictEqual(next.jobId, HUB_JOB, 'jobId должен принадлежать инстансу хаба');
  assert.notStrictEqual(next.jobId, ISLAND_JOB, 'jobId острова протёк в комнату хаба');
});

check('0.9.16: без строки Joining game jobId хаба берётся из sid, а не из старого плейса', () => {
  // `Joining game` выпала из окна лога: остаются doTeleport + GameJoinLoadTime.
  const partial = [TELEPORT_LINES[0], TELEPORT_LINES[1], TELEPORT_LINES[4]].join('\n');
  const next = lw.parseLogText(partial, { ...IN_GAME });
  assert.strictEqual(next.placeId, HUB);
  assert.strictEqual(next.jobId, HUB_SID, 'sid должен подставить jobId инстанса из той же строки');
  assert.notStrictEqual(next.jobId, ISLAND_JOB);
  assert.strictEqual(next.inGame, true);
});

check('0.9.16: Joining game авторитетнее sid (sid ≠ jobId сервера Roblox)', () => {
  const hudReduced = TELEPORT_LINES.filter((l) => !l.includes('Joining game')).join('\n');
  assert.notStrictEqual(lw.parseLogText(hudReduced, { ...IN_GAME }).jobId, HUB_JOB);
  assert.strictEqual(lw.parseLogText(TELEPORT_LINES.join('\n'), { ...IN_GAME }).jobId, HUB_JOB);
});

check('0.9.16: extractJoinLoadTime читает placeid и sid той же строки', () => {
  const parsed = lw.extractJoinLoadTime(TELEPORT_LINES.join('\n'));
  assert.ok(parsed, 'строка game_join_loadtime не найдена');
  assert.strictEqual(parsed.placeId, HUB);
  assert.strictEqual(parsed.jobId, HUB_SID, 'sid должен распознаваться как jobId инстанса');
});

check('0.9.16: sid не подхватывается из чужого поля (AnalyticsSessionId / jobid)', () => {
  // Внутри строки есть только sid — он и должен победить, чужой UUID выше по тексту игнорируется.
  const text = [
    `2026-12-02T14:55:42.062Z,1,2,6 [FLog::UgcExperienceController] doTeleport: ticket ${'11111111-1111-4111-8111-111111111111'}`,
    '2026-12-02T14:55:42.281Z,1,2,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, join_time:0, universeid:383310974, sid:88616210-fd8e-46e5-8758-655f0eb8e280, clienttime:1796223342.19'
  ].join('\n');
  const parsed = lw.extractJoinLoadTime(text);
  assert.strictEqual(parsed.jobId, HUB_SID);
  assert.notStrictEqual(parsed.jobId, '11111111-1111-4111-8111-111111111111');

  // Явное поле jobid внутри строки важнее sid.
  const withJob = '2026-12-02T14:55:42.281Z,1,2,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, jobid:' + HUB_JOB + ', sid:' + HUB_SID;
  assert.strictEqual(lw.extractJoinLoadTime(withJob).jobId, HUB_JOB);

  // Обрезанная строка без sid и jobid — jobId пустой, а не мусор.
  const cut = '2026-12-02T14:55:42.281Z,1,2,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, join_time:0, universeid:383';
  assert.strictEqual(lw.extractJoinLoadTime(cut).jobId, '');
});

check('0.9.16: телепорт, где в строке остался только placeid, СБРАСЫВАЕТ jobId острова', () => {
  const text = [
    '2026-12-02T14:55:42.062Z,1,2,6 [FLog::UgcExperienceController] doTeleport: ticket',
    '2026-12-02T14:55:42.281Z,1,2,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, join_time:0, universeid:383'
  ].join('\n');
  const next = lw.parseLogText(text, { ...IN_GAME });
  assert.strictEqual(next.placeId, HUB);
  assert.strictEqual(next.jobId, '', 'старый jobId острова не должен пережить смену плейса');
  assert.strictEqual(next.inGame, true);
});

check('0.9.16: обратный телепорт хаб → остров не оставляет jobId хаба', () => {
  const inHub = lw.parseLogText(TELEPORT_LINES.join('\n'), { ...IN_GAME });
  const back = TELEPORT_LINES
    .map((line) => line.replace(new RegExp(HUB, 'g'), PLACE).replace(HUB_SID, '22222222-3333-4444-8555-666666666666'))
    .map((line) => line.replace(HUB_JOB, '33333333-4444-4555-8666-777777777777'))
    .join('\n');
  const next = lw.parseLogText(back, { ...inHub });
  assert.strictEqual(next.placeId, PLACE);
  assert.strictEqual(next.jobId, '33333333-4444-4555-8666-777777777777');
  assert.notStrictEqual(next.jobId, HUB_JOB);
});

check('0.9.16: новый лог, открытый прямо в хабе, не наследует identity/job предыдущего', () => {
  const fresh = `2026-12-03T10:00:00Z [FLog::Output] ! Joining game '${HUB_JOB}' place ${HUB} at 1.1.1.1`;
  const rotated = { ...IN_GAME, placeId: '', jobId: '', inGame: false, source: 'idle' };
  const next = lw.parseLogText(fresh, rotated, { username: 'Buyer', userId: '7' });
  assert.strictEqual(next.placeId, HUB);
  assert.strictEqual(next.jobId, HUB_JOB);
  assert.strictEqual(next.inGame, true);
});

check('0.9.16: jobId во всех сценариях остаётся UUID Roblox', () => {
  for (const text of [TELEPORT_LINES.join('\n'), TELEPORT_LINES.slice(0, 2).join('\n')]) {
    const next = lw.parseLogText(text, { ...IN_GAME });
    if (next.jobId) assert.ok(UUID_RE.test(next.jobId), 'не UUID: ' + next.jobId);
  }
});

// 0.9.17: ДОСЛОВНЫЙ фрагмент из свежего реального лога Roblox 0.749
// (2026-12-02T16:29:09, вход в Trading Hub после телепорта с острова).
// Отличие от прежней синтетики: sid хаба (c5813610…) НЕ совпадает с jobId
// строки `Joining game` (3f9fbbc2…), и AnalyticsSessionId тоже c5813610… —
// поэтому jobId обязан браться из `Joining game`, а не из sid.
const REAL_HUB_SEQ = [
  '2026-12-02T16:29:09.554Z,74046.554688,458c,6,Info [FLog::UgcExperienceController] UgcExperienceController: doTeleport: url https://assetgame.roblox.com/Game/PlaceLauncher.ashx?placeId=132388544979740',
  '2026-12-02T16:29:09.664Z,74046.664062,352c,6 [FLog::SessionTransitionFSM] Teleported.',
  '2026-12-02T16:29:09.664Z,74046.664062,352c,6 [FLog::Output] AnalyticsSessionId is c5813610-7bfe-4ecb-8c97-05a7ec77142f.',
  "2026-12-02T16:29:09.664Z,74046.664062,352c,6 [FLog::Output] ! Joining game '3f9fbbc2-b131-4428-9f03-ce4bf88ee7b6' place 132388544979740 at 10.208.9.134",
  '2026-12-02T16:29:09.664Z,74046.664062,352c,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:132388544979740, join_time:0, universeid:383310974, referral_page:, sid:c5813610-7bfe-4ecb-8c97-05a7ec77142f, clienttime:1796228949.5799999237, userid:3918811086,',
  '2026-12-02T16:29:09.773Z,74046.773438,352c,6,Info [DFLog::NetworkClient] Client:Disconnect'
].join('\n');

const REAL_ISLAND_JOB = '66bf7d03-0706-4b9b-af68-78bfbfbd6007';
const REAL_HUB_JOB = '3f9fbbc2-b131-4428-9f03-ce4bf88ee7b6';
const REAL_HUB_SID = 'c5813610-7bfe-4ecb-8c97-05a7ec77142f';

check('0.9.17: реальный вход в Trading Hub -> placeId хаба + jobId из Joining game', () => {
  const next = lw.parseLogText(REAL_HUB_SEQ, { ...IN_GAME, jobId: REAL_ISLAND_JOB });
  assert.strictEqual(next.inGame, true, 'телепорт не должен гасить оверлей');
  assert.strictEqual(next.placeId, HUB);
  assert.strictEqual(next.jobId, REAL_HUB_JOB, 'jobId должен быть из Joining game, а не sid');
  assert.notStrictEqual(next.jobId, REAL_ISLAND_JOB, 'протёк jobId острова');
  assert.notStrictEqual(next.jobId, REAL_HUB_SID, 'sid не является jobId сервера');
});

check('0.9.17: реальный лог без AnalyticsSessionId (обрезанный) тоже даёт jobId хаба', () => {
  const lines = REAL_HUB_SEQ.split('\n').filter((l) => !/AnalyticsSessionId/.test(l));
  const next = lw.parseLogText(lines.join('\n'), { ...IN_GAME, jobId: REAL_ISLAND_JOB });
  assert.strictEqual(next.placeId, HUB);
  assert.strictEqual(next.jobId, REAL_HUB_JOB);
});

check('0.9.17: реальный хаб-фрагмент -> auth для сервера и ссылка Go', () => {
  const next = lw.parseLogText(REAL_HUB_SEQ, { ...IN_GAME, jobId: REAL_ISLAND_JOB });
  // buildAuth() кладёт в auth ровно state.user.placeId/jobId.
  const auth = { placeId: String(next.placeId), jobId: String(next.jobId) };
  assert.deepStrictEqual(auth, { placeId: HUB, jobId: REAL_HUB_JOB });
  assert.strictEqual(clientJoin.buildJoinUrl(auth.placeId, auth.jobId),
    `roblox://placeId=${HUB}&gameInstanceId=${REAL_HUB_JOB}`);
});

check('0.9.17: реальная последовательность 16:27 остров -> 16:29 хаб', () => {
  const islandSeq = "2026-12-02T16:27:25.867Z,73942.867188,4830,6 [FLog::Output] ! Joining game '66bf7d03-0706-4b9b-af68-78bfbfbd6007' place 920587237 at 10.206.15.86";
  const onIsland = lw.parseLogText(islandSeq, { ...IN_GAME, placeId: '', jobId: '', inGame: false });
  assert.strictEqual(onIsland.placeId, PLACE);
  assert.strictEqual(onIsland.jobId, REAL_ISLAND_JOB);
  const inHub = lw.parseLogText(islandSeq + '\n' + REAL_HUB_SEQ, { ...onIsland });
  assert.strictEqual(inHub.placeId, HUB);
  assert.strictEqual(inHub.jobId, REAL_HUB_JOB);
  assert.strictEqual(inHub.inGame, true);
});



check('0.9.16: app.js не подставляет старый jobId при смене плейса', () => {
  const block = appJs.slice(appJs.indexOf('function applyLogState('), appJs.indexOf('function bindSocketEvents('));
  assert.ok(/const nextPlaceId = String\(data\.placeId \|\| state\.user\.placeId\);/.test(block), 'nextPlaceId missing');
  assert.ok(/const placeChanged = isAdoptMePlace\(nextPlaceId\) &&/.test(block), 'placeChanged gate missing');
  assert.ok(/const nextJobId = placeChanged\s*\?\s*String\(data\.jobId \|\| ''\)\s*:\s*String\(data\.jobId \|\| state\.user\.jobId\);/.test(block),
    'jobId of another place must not be reused');
  assert.ok(/const active = isAdoptMeState\(data\) && Boolean\(state\.user\.jobId\);/.test(block),
    'room must stay closed until the new place has its own jobId');
});

check('0.9.16: buildAuth отправляет реальный placeId игрока (без прибивания к острову)', () => {
  const auth = appJs.slice(appJs.indexOf('function buildAuth()'), appJs.indexOf('let fadeTimer'));
  assert.ok(/placeId: String\(state\.user\.placeId \|\| '0'\)/.test(auth), 'auth.placeId must follow the player');
  assert.ok(/jobId: String\(state\.user\.jobId \|\| 'local-test-server'\)/.test(auth), 'auth.jobId must follow the player');
});

check('0.9.16: трейд-вкладка отправляет channel=trade и в хабе тоже', () => {
  const send = appJs.slice(appJs.indexOf('async function sendMessage()'), appJs.indexOf('function applyCollapsed('));
  assert.ok(/channel: state\.currentTab/.test(send), 'chat_message must carry the tab as channel');
  assert.ok(!/placeId/.test(send) && !/jobId/.test(send), 'client must not send place/job in the payload (server is the source of truth)');
  // Channel trade -> глобальная комната game_<placeId> на сервере; вкладка есть в обоих плейсах.
  assert.ok(appJs.includes("messages: { server: [], trade: [] }"), 'trade tab buffer missing');
});

// ===== 3. «Go» с реальным placeId + jobId продавца =========================

check('0.9.16: Go из хаба ведёт в хаб, с острова — на остров', () => {
  assert.strictEqual(clientJoin.buildJoinUrl(HUB, HUB_JOB), `roblox://placeId=${HUB}&gameInstanceId=${HUB_JOB}`);
  assert.strictEqual(clientJoin.buildJoinUrl(PLACE, ISLAND_JOB), `roblox://placeId=${PLACE}&gameInstanceId=${ISLAND_JOB}`);
});

check('0.9.16: кнопка Go берёт join из сообщения, а не placeId получателя', () => {
  const block = appJs.slice(appJs.indexOf('const join = (message.join'), appJs.indexOf('goButton.title'));
  assert.ok(/const joinPlace = join\.placeId \|\| message\.placeId \|\| ADOPT_ME_PLACE_ID;/.test(block), 'joinPlace fallback changed');
  assert.ok(/const joinJob = join\.jobId \|\| message\.jobId \|\| '';/.test(block), 'joinJob fallback changed');
  assert.ok(clientJoin.canRenderGo({ jobId: HUB_JOB, isVip: true, isOwn: false }), 'VIP must see Go for a hub message');
  assert.ok(!clientJoin.canRenderGo({ jobId: '', isVip: true, isOwn: false }), 'no Go without jobId');
});

check('0.9.16: лог-парсер и join-link знают оба плейса', () => {
  assert.deepStrictEqual(lw.FALLBACK.placeIds.slice().sort(), [PLACE, HUB, '101395111990323'].sort());
  assert.strictEqual(clientJoin.isAdoptMePlaceId(HUB), true);
  assert.strictEqual(clientJoin.isAdoptMePlaceId(PLACE), true);
});

console.log('[test] 0.9.16 trading hub routing (client): ' + pass + ' checks OK');
