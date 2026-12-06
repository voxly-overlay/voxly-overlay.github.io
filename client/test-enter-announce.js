'use strict';
// 0.9.63 — анонс входа владельца «Выделения трейда» (990 VC).
// Утверждённое поведение:
//   * плашка у зрителей ровно 5 с (app.js);
//   * при каждом новом join (вход в игру / смена сервера / Go) — новый анонс;
//   * персональный анти-спам 30 с на пару «комната + hwid», релог не флудит;
//   * другой владелец стиля в ТОЙ ЖЕ комнате не остаётся без анонса
//     (был глобальный 10-минутный кулдаун на комнату — убран);
//   * комната/сервер другого игрока не влияет на мою.
const assert = require('assert');

let pass = 0, fail = 0;
const check = (n, fn) => { try { fn(); pass++; console.log('  ok   ' + n); } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message); } };

/* ---------- точная копия логики гейта из server.js ------------------------ */
const ENTER_ANNOUNCE_ANTISPAM_MS = 30 * 1000;
const enterAnnouncedAt = new Map();

function shouldAnnounce(roomKey, hwid, now) {
  const key = `${roomKey}#${hwid}`;
  const last = enterAnnouncedAt.get(key);
  // как в server.js: нет записи => анонс; запись есть => сравниваем время
  if (last !== undefined && now - last <= ENTER_ANNOUNCE_ANTISPAM_MS) return false;
  enterAnnouncedAt.set(key, now);
  for (const [k, at] of enterAnnouncedAt) {
    if (now - at > 10 * 60 * 1000) enterAnnouncedAt.delete(k);
  }
  return true;
}
const reset = () => enterAnnouncedAt.clear();

const HWID_A = '1375617f12d9e5c98c5049b9d58d9874';
const HWID_B = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ROOM_1 = 'place:920587237#job:server-a';
const ROOM_2 = 'place:920587237#job:server-b';
const HUB = 'place:8025386199#job:hub-1';

console.log('enter-announce — «1 раз на вход, 5 с, анти-спам 30 с»');

check('первый join -> анонс', () => { reset(); assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000)); });
check('мгновенный релог в ту же комнату (<30 с) -> тишина', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(!shouldAnnounce(ROOM_1, HWID_A, 1000 + 29 * 1000), 'релог 29 с флудит');
});
check('релог после 30 с в ту же комнату -> снова анонс', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000 + 31 * 1000));
});
check('смена сервера сразу после входа -> анонс (не глушится комнатой)', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(shouldAnnounce(ROOM_2, HWID_A, 2000), 'переход на другой jobId проглочен');
});
check('прыжок в Hub через Go -> анонс', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(shouldAnnounce(HUB, HWID_A, 3000), 'Hub проглочен');
});
check('другой владелец стиля в ТОЙ ЖЕ комнате -> анонс (глобальный кулдаун убран)', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(shouldAnnounce(ROOM_1, HWID_B, 1500), 'чужой анонс украден глобальным кулдауном');
});
check('мой релог не мешает другому игроку в другой комнате', () => {
  reset();
  assert.ok(shouldAnnounce(ROOM_1, HWID_A, 1000));
  assert.ok(shouldAnnounce(HUB, HWID_B, 1000), 'глобальное состояние протекло между игроками');
});
check('записи старше 10 минут чистятся, Map не растёт', () => {
  reset();
  for (let i = 0; i < 50; i++) shouldAnnounce(`room-${i}`, HWID_A, 1000 + i);
  assert.ok(enterAnnouncedAt.size >= 50);
  shouldAnnounce('room-fresh', HWID_A, 1000 + 11 * 60 * 1000);
  assert.ok(enterAnnouncedAt.size <= 2, 'не почистилось: ' + enterAnnouncedAt.size);
});

/* ---------- статические проверки исходников ------------------------------ */
const fs = require('fs');
const ROOT = 'C:/Users/Admin/Desktop/RobloxChat';
const serverSrc = fs.readFileSync(ROOT + '/server/server.js', 'utf8');
const appSrc = fs.readFileSync(ROOT + '/client/renderer/app.js', 'utf8');

check('server.js: глобального кулдауна на комнату больше нет', () => {
  assert.ok(!/ENTER_ANNOUNCE_COOLDOWN_MS/.test(serverSrc), 'остался ENTER_ANNOUNCE_COOLDOWN_MS');
  assert.ok(/ENTER_ANNOUNCE_ANTISPAM_MS\s*=\s*30 \* 1000/.test(serverSrc), 'нет анти-спама 30 с');
});
check('server.js: ключ анти-спама — «комната + hwid»', () => {
  assert.ok(/const antispamKey = `\$\{roomKey\}#\$\{user\.hwid\}`;/.test(serverSrc), 'ключ не включает hwid');
});
check('server.js: анонс летит в обе комнаты (server + trade)', () => {
  assert.ok(/new Set\(\[roomKey, gameRoom\(user\.placeId\)\]\)/.test(serverSrc), 'нет эмита в gameRoom');
});
check('app.js: плашка держится 5 секунд', () => {
  // Захватываем ИМЕННО таймер скрытия (внутри него hidden = true), а не
  // вложенный 260-мс шаг снятия класса.
  const start = appSrc.indexOf('enterBannerTimer = setTimeout');
  assert.ok(start > 0, 'таймер плашки не найден');
  // Отрезаем ровно до «}, 5000);» включая знак — так вложенный 260-мс шаг
  // не перехватывает совпадение.
  const tail = appSrc.slice(start);
  const m = /\}, (\d+)\);\s*\n\}/.exec(tail);
  assert.ok(m, 'хвост таймера плашки не найден');
  assert.strictEqual(m[1], '5000', 'таймер ' + m[1] + ' вместо 5000');
});

check('app.js: переоткрытие оверлея не показывает плашку заново (только по событию)', () => {
  const calls = appSrc.match(/showEnterBanner\(/g) || [];
  assert.strictEqual(calls.length, 2, 'showEnterBanner вызывается из неожиданных мест: ' + calls.length);
  assert.ok(/on\('enter_announce', \(payload\) => showEnterBanner\(payload\)\)/.test(appSrc));
});

console.log('\n' + (fail ? 'ПРОВАЛ: ' : 'ИТОГО: ') + pass + ' ok / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
