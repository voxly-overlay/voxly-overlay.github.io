'use strict';

/**
 * 0.9.65 — персист банов и мутов.
 *
 * Раньше `mutedHwids` / `mutedUsernames` / `bannedByHwid` / `bannedIps` жили
 * только в памяти: рестарт сервера снимал любую санкцию, а «авто-BAN» из
 * жалоб вообще был 10-летним мут ом без записи в `bannedByHwid`.
 * Теперь состояние лежит в server/data/moderation.json (override
 * MODERATION_FILE), а `Infinity` кодируется как `null`.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-moderation-'));
process.env.MODERATION_FILE = path.join(TMP, 'moderation.json');

const moderationState = require('./moderationState');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[moderation-state] ${name} OK`);
  } catch (err) {
    console.error(`[moderation-state] ${name} FAIL: ${err.message}`);
    process.exitCode = 1;
  }
}

const now = Date.now();
const hour = 60 * 60 * 1000;

check('FILE honours MODERATION_FILE', () => {
  assert.strictEqual(moderationState.FILE, path.resolve(process.env.MODERATION_FILE));
});

check('пустой файл → пустое состояние', () => {
  const state = moderationState.load();
  assert.strictEqual(state.mutedHwids.size, 0);
  assert.strictEqual(state.mutedUsernames.size, 0);
  assert.strictEqual(state.bannedHwids.size, 0);
  assert.strictEqual(state.bannedIps.size, 0);
});

check('save → load: вечный мут как Infinity', () => {
  moderationState.save({
    mutedHwids: new Map([['hwid-perm', Infinity]]),
    mutedUsernames: new Map(),
    bannedByHwid: new Map(),
    bannedIps: new Map()
  });
  const raw = JSON.parse(fs.readFileSync(moderationState.FILE, 'utf8'));
  assert.strictEqual(raw.mutedHwids['hwid-perm'], null, 'Infinity должен кодироваться как null');
  const state = moderationState.load();
  assert.strictEqual(state.mutedHwids.get('hwid-perm'), Infinity);
});

check('save → load: временный мут сохраняет срок', () => {
  const until = now + hour;
  moderationState.save({
    mutedHwids: new Map([['hwid-temp', until]]),
    mutedUsernames: new Map(),
    bannedByHwid: new Map(),
    bannedIps: new Map()
  });
  const state = moderationState.load();
  assert.strictEqual(state.mutedHwids.get('hwid-temp'), until);
});

check('протухший мут не загружается', () => {
  moderationState.save({
    mutedHwids: new Map(),
    mutedUsernames: new Map([['oldnick', now - hour]]),
    bannedByHwid: new Map(),
    bannedIps: new Map()
  });
  const state = moderationState.load();
  assert.strictEqual(state.mutedUsernames.has('oldnick'), false);
});

check('бан HWID хранит связанные IP', () => {
  moderationState.save({
    mutedHwids: new Map(),
    mutedUsernames: new Map(),
    bannedByHwid: new Map([['hwid-banned', new Set(['10.0.0.7', '10.0.0.8'])]]),
    bannedIps: new Map([['10.0.0.7', Infinity]])
  });
  const state = moderationState.load();
  assert.deepStrictEqual([...state.bannedHwids.get('hwid-banned')].sort(), ['10.0.0.7', '10.0.0.8']);
  assert.strictEqual(state.bannedIps.get('10.0.0.7'), Infinity);
});

check('повреждённый файл → пустое состояние, без исключения', () => {
  fs.writeFileSync(moderationState.FILE, '{ not json', 'utf8');
  const state = moderationState.load();
  assert.strictEqual(state.mutedHwids.size, 0);
  assert.strictEqual(state.bannedHwids.size, 0);
});

console.log(`\n[moderation-state] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
