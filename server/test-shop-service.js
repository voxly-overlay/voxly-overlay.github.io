'use strict';

/**
 * 0.9.50 — тесты серверной экономики VoxCoin (без сети, без Express):
 * clientShopService + frameStyles (эксклюзивные стили) + traderService-совместимость.
 * Хранилище изолируется через SHOP_DATA_FILE/TRADER_KEYS_FILE в scratch-папку.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-shop-test-'));
process.env.SHOP_DATA_FILE = path.join(TMP, 'shop-economy.json');
process.env.TRADER_KEYS_FILE = path.join(TMP, 'trader-keys.json');
process.env.VALUES_DISABLE_REMOTE = '1';

const shop = require('./clientShopService');
const frameStyles = require('./frameStyles');
const traderService = require('./traderService');

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[shop] ${name} OK`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[shop] ${name} FAIL: ${err.message}`);
  }
}

function fresh() {
  shop.resetForTests();
  // traderService держит базу ключей в памяти: без сброса следующий тест
  // видит VIP прошлого (и hwid из удалённого файла).
  if (typeof traderService.reloadForTests === 'function') traderService.reloadForTests();
  try { fs.unlinkSync(process.env.SHOP_DATA_FILE); } catch (_) {}
  try { fs.unlinkSync(process.env.TRADER_KEYS_FILE); } catch (_) {}
}

const HWID = 'test-hwid-0001';
const who = { hwid: HWID, username: 'Tester' };

/* ===== 1. Каталог и стартовый профиль ===================================== */

check('catalog ships 5 items with VC prices 149/349/50/790/990', () => {
  const catalog = shop.getCatalog();
  assert.strictEqual(catalog.ok, true);
  assert.strictEqual(catalog.currency, 'VC');
  assert.strictEqual(catalog.rate, 1);
  const byId = new Map(catalog.items.map((item) => [item.id, item]));
  assert.strictEqual(byId.get('trader_7d').priceVc, 149);
  assert.strictEqual(byId.get('trader_30d').priceVc, 349);
  assert.strictEqual(byId.get('hunt_slots_2').priceVc, 50);
  assert.strictEqual(byId.get('exclusive_nick_styles').priceVc, 790);
  assert.strictEqual(byId.get('trade_highlight').priceVc, 990);
  assert.strictEqual(byId.get('trader_30d').badge, 'Популярный');
  assert.ok(Array.isArray(catalog.nickStyles) && catalog.nickStyles.length === 4, '4 exclusive nick styles');
});

check('new user starts at exactly 0 VC, not TRADER', () => {
  fresh();
  const profile = shop.ensureUser(who);
  assert.strictEqual(profile.ok, true);
  assert.strictEqual(profile.balanceVc, 0, 'start balance must be 0');
  assert.strictEqual(profile.isTrader, false);
  assert.strictEqual(profile.maxHuntSlots, 3);
  assert.deepStrictEqual(profile.exclusiveNickStyles, []);
});

check('guest (no identity) reads as 0 VC and creates nothing', () => {
  fresh();
  const guest = shop.getProfile({});
  assert.strictEqual(guest.balanceVc, 0);
  assert.strictEqual(shop.stats().users, 0, 'GET profile must not create a record');
});

/* ===== 2. Коды VOXLY-XXXX-XXXX =========================================== */

check('generated codes match VOXLY-XXXX-XXXX and carry the amount', () => {
  fresh();
  const result = shop.generateCodes({ amountVc: 349, count: 5, note: 'FunPay' });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.codes.length, 5);
  for (const record of result.codes) {
    assert.ok(shop.CODE_REGEX.test(record.code), `bad code format: ${record.code}`);
    assert.strictEqual(record.amountVc, 349);
    assert.strictEqual(record.note, 'FunPay');
  }
  const unique = new Set(result.codes.map((record) => record.code));
  assert.strictEqual(unique.size, 5, 'codes must be unique');
});

check('code generation rejects bad amount/count', () => {
  fresh();
  assert.strictEqual(shop.generateCodes({ amountVc: 0, count: 1 }).code, 'BAD_AMOUNT');
  assert.strictEqual(shop.generateCodes({ amountVc: 50, count: 0 }).code, 'BAD_COUNT');
  assert.strictEqual(shop.generateCodes({ amountVc: 50, count: 101 }).code, 'BAD_COUNT');
  assert.strictEqual(shop.generateCodes({ amountVc: 1000001, count: 1 }).code, 'BAD_AMOUNT');
});

check('redeem adds the nominal to the balance', () => {
  fresh();
  const code = shop.generateCodes({ amountVc: 500, count: 1 }).codes[0].code;
  const result = shop.redeemCode({ code, identity: who });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.amountVc, 500);
  assert.strictEqual(result.balanceVc, 500);
  assert.strictEqual(shop.getProfile(who).balanceVc, 500, 'balance persists');
});

check('the same code cannot be redeemed twice (race-safe)', () => {
  fresh();
  const code = shop.generateCodes({ amountVc: 1000, count: 1 }).codes[0].code;
  assert.strictEqual(shop.redeemCode({ code, identity: who }).ok, true);
  const second = shop.redeemCode({ code, identity: who });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.code, 'CODE_USED');
  assert.strictEqual(shop.getProfile(who).balanceVc, 1000, 'balance must not double');
  // Другой пользователь тем же кодом тоже получает отказ.
  const other = shop.redeemCode({ code, identity: { hwid: 'other-hwid' } });
  assert.strictEqual(other.code, 'CODE_USED');
});

check('revoked code is rejected; delete removes an unused code', () => {
  fresh();
  const a = shop.generateCodes({ amountVc: 50, count: 2 }).codes;
  assert.strictEqual(shop.revokeCode(a[0].code).ok, true);
  assert.strictEqual(shop.redeemCode({ code: a[0].code, identity: who }).code, 'CODE_REVOKED');
  assert.strictEqual(shop.deleteCode(a[1].code).code, 'DELETED');
  assert.strictEqual(shop.redeemCode({ code: a[1].code, identity: who }).code, 'CODE_NOT_FOUND');
});

check('code list filters by status', () => {
  fresh();
  const codes = shop.generateCodes({ amountVc: 149, count: 3 }).codes;
  shop.redeemCode({ code: codes[0].code, identity: who });
  shop.revokeCode(codes[1].code);
  assert.strictEqual(shop.listCodes('active').length, 1);
  assert.strictEqual(shop.listCodes('activated').length, 1);
  assert.strictEqual(shop.listCodes('revoked').length, 1);
  assert.strictEqual(shop.listCodes('all').length, 3);
});

/* ===== 3. Покупки ======================================================== */

check('purchase without funds changes nothing', () => {
  fresh();
  shop.ensureUser(who);
  const result = shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'INSUFFICIENT_FUNDS');
  assert.strictEqual(result.need, 149);
  assert.strictEqual(shop.getProfile(who).balanceVc, 0);
});

check('hunt_slots_2 costs 50 VC once and unlocks 5 slots', () => {
  fresh();
  const code = shop.generateCodes({ amountVc: 100, count: 1 }).codes[0].code;
  shop.redeemCode({ code, identity: who });
  const bought = shop.purchaseItem({ itemId: 'hunt_slots_2', identity: who });
  assert.strictEqual(bought.ok, true);
  assert.strictEqual(bought.profile.balanceVc, 50);
  assert.strictEqual(bought.profile.maxHuntSlots, 5);
  assert.strictEqual(bought.profile.extraHuntSlots, 2);
  // Повторная покупка блокируется и НЕ списывает VC.
  const again = shop.purchaseItem({ itemId: 'hunt_slots_2', identity: who });
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.code, 'ALREADY_OWNED');
  assert.strictEqual(shop.getProfile(who).balanceVc, 50, 'no second charge');
});

check('trader_7d activates VIP for 7 days and deducts 149 VC', () => {
  fresh();
  const code = shop.generateCodes({ amountVc: 500, count: 1 }).codes[0].code;
  shop.redeemCode({ code, identity: who });
  const before = Date.now();
  const result = shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.priceVc, 149);
  assert.strictEqual(result.profile.balanceVc, 351);
  assert.strictEqual(result.profile.isTrader, true);
  const expires = Date.parse(result.profile.vipUntil);
  const days = (expires - before) / (24 * 60 * 60 * 1000);
  assert.ok(days > 6.9 && days < 7.1, `expected ~7 days, got ${days}`);
});

check('VIP renewal extends the same expiry instead of resetting it', () => {
  fresh();
  shop.redeemCode({ code: shop.generateCodes({ amountVc: 1500, count: 1 }).codes[0].code, identity: who });
  const first = shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  const second = shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  assert.strictEqual(second.ok, true);
  const gap = (Date.parse(second.profile.vipUntil) - Date.parse(first.profile.vipUntil)) / (24 * 60 * 60 * 1000);
  assert.ok(gap > 6.9 && gap < 7.1, `renewal should add 7 more days, got ${gap}`);
});

check('exclusive_nick_styles opens 4 styles and allows selecting one', () => {
  fresh();
  shop.redeemCode({ code: shop.generateCodes({ amountVc: 800, count: 1 }).codes[0].code, identity: who });
  const bought = shop.purchaseItem({ itemId: 'exclusive_nick_styles', identity: who });
  assert.strictEqual(bought.ok, true);
  assert.strictEqual(bought.profile.balanceVc, 10);
  assert.strictEqual(bought.profile.exclusiveNickStyles.length, 4);
  assert.ok(bought.profile.exclusiveNickStyles.includes('x_aurora'));
  assert.strictEqual(bought.profile.selectedNickStyle, 'x_aurora', 'default selection after purchase');

  const picked = shop.selectNickStyle({ styleId: 'x_prism', identity: who });
  assert.strictEqual(picked.ok, true);
  assert.strictEqual(picked.selectedNickStyle, 'x_prism');
  assert.strictEqual(shop.getProfile(who).selectedNickStyle, 'x_prism', 'selection persists');

  assert.strictEqual(shop.selectNickStyle({ styleId: 'nope', identity: who }).code, 'BAD_STYLE');
  assert.strictEqual(shop.purchaseItem({ itemId: 'exclusive_nick_styles', identity: who }).code, 'ALREADY_OWNED');
});

check('selecting a nick style without the purchase is refused', () => {
  fresh();
  shop.ensureUser(who);
  const result = shop.selectNickStyle({ styleId: 'x_royal', identity: who });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'NOT_OWNED');
});

check('trade_highlight is permanent and exposes the enter-announce flag', () => {
  fresh();
  shop.redeemCode({ code: shop.generateCodes({ amountVc: 1000, count: 1 }).codes[0].code, identity: who });
  assert.strictEqual(shop.hasTradeHighlight(who), false);
  const bought = shop.purchaseItem({ itemId: 'trade_highlight', identity: who });
  assert.strictEqual(bought.ok, true);
  assert.strictEqual(bought.profile.balanceVc, 10);
  assert.strictEqual(bought.profile.tradeHighlight, true);
  assert.strictEqual(shop.hasTradeHighlight(who), true, 'server must announce the join');
  assert.strictEqual(shop.purchaseItem({ itemId: 'trade_highlight', identity: who }).code, 'ALREADY_OWNED');
});

check('purchase of an unknown or disabled item is refused', () => {
  fresh();
  assert.strictEqual(shop.purchaseItem({ itemId: 'nope', identity: who }).code, 'ITEM_NOT_FOUND');
  shop.saveCatalog({ items: [{ id: 'hunt_slots_2', priceVc: 50, enabled: false }] });
  assert.strictEqual(shop.purchaseItem({ itemId: 'hunt_slots_2', identity: who }).code, 'ITEM_DISABLED');
});

/* ===== 4. Админка ======================================================== */

check('catalog prices are editable without touching the code', () => {
  fresh();
  shop.saveCatalog({ items: [{ id: 'trader_7d', priceVc: 99 }], display: { shopBadge: 'Тест · 1 VC = 1 ₽' } });
  const catalog = shop.getCatalog();
  assert.strictEqual(catalog.items.find((item) => item.id === 'trader_7d').priceVc, 99);
  assert.strictEqual(catalog.items.find((item) => item.id === 'trader_30d').priceVc, 349, 'untouched price stays');
  assert.strictEqual(catalog.display.shopBadge, 'Тест · 1 VC = 1 ₽');
  // Новая цена действует при покупке.
  shop.redeemCode({ code: shop.generateCodes({ amountVc: 100, count: 1 }).codes[0].code, identity: who });
  const bought = shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  assert.strictEqual(bought.priceVc, 99);
});

check('admin balance adjust clamps at zero and rejects 0', () => {
  fresh();
  shop.ensureUser(who);
  const key = shop.userKeyOf(who).key;
  assert.strictEqual(shop.adjustBalance({ key, deltaVc: 0 }).code, 'BAD_DELTA');
  assert.strictEqual(shop.adjustBalance({ key, deltaVc: 250 }).balanceVc, 250);
  assert.strictEqual(shop.adjustBalance({ key, deltaVc: -1000 }).balanceVc, 0, 'never negative');
  assert.strictEqual(shop.adjustBalance({ key: 'hwid:missing', deltaVc: 10 }).code, 'USER_NOT_FOUND');
});

check('admin VIP grant/revoke and upgrade toggles work', () => {
  fresh();
  shop.ensureUser(who);
  const key = shop.userKeyOf(who).key;
  const granted = shop.adminVip({ key, days: 3 });
  assert.strictEqual(granted.ok, true);
  assert.strictEqual(shop.getProfile(who).isTrader, true);
  const revoked = shop.adminVip({ key, days: -3 });
  assert.strictEqual(revoked.ok, true);
  assert.strictEqual(shop.getProfile(who).isTrader, false, 'revoke removes VIP');

  assert.strictEqual(shop.adminUpgrade({ key, upgradeId: 'hunt_slots_2', grant: true }).ok, true);
  assert.strictEqual(shop.getProfile(who).maxHuntSlots, 5);
  assert.strictEqual(shop.adminUpgrade({ key, upgradeId: 'hunt_slots_2', grant: false }).ok, true);
  assert.strictEqual(shop.getProfile(who).maxHuntSlots, 3);
  assert.strictEqual(shop.adminUpgrade({ key, upgradeId: 'bogus', grant: true }).code, 'BAD_UPGRADE');
});

check('user search matches nick and id, ledger records operations', () => {
  fresh();
  shop.ensureUser({ hwid: 'hwid-a', username: 'Alpha' });
  shop.ensureUser({ hwid: 'hwid-b', username: 'Beta' });
  assert.strictEqual(shop.listUsers('alpha').users.length, 1);
  assert.strictEqual(shop.listUsers('hwid-b').users.length, 1);
  assert.strictEqual(shop.listUsers('').users.length, 2);

  shop.redeemCode({ code: shop.generateCodes({ amountVc: 50, count: 1 }).codes[0].code, identity: { hwid: 'hwid-a', username: 'Alpha' } });
  const ledger = shop.listLedger(50);
  assert.ok(ledger.entries.some((entry) => entry.type === 'code_redeemed'), 'redemption logged');
  assert.ok(ledger.entries.some((entry) => entry.type === 'codes_generated'), 'generation logged');
});

check('state survives a reload from disk', () => {
  fresh();
  const code = shop.generateCodes({ amountVc: 349, count: 1, note: 'persist' }).codes[0].code;
  shop.redeemCode({ code, identity: who });
  shop.purchaseItem({ itemId: 'hunt_slots_2', identity: who });
  shop.resetForTests();
  const profile = shop.getProfile(who);
  assert.strictEqual(profile.balanceVc, 299, 'balance persisted (349 - 50)');
  assert.strictEqual(profile.maxHuntSlots, 5, 'upgrade persisted');
  assert.strictEqual(shop.listCodes('activated').length, 1, 'code state persisted');
});

/* 0.9.64: окно магазина без hwid (auth ещё не дошёл) не должно показывать
   0 VC, если профиль того же игрока существует под hwid-ключом. */
check('getProfile falls back to the same profile by nick/userId (no 0 VC)', () => {
  fresh();
  shop.ensureUser({ hwid: 'hwid-fallback', userId: '777001', username: 'FallGuy', displayName: 'FallGuy' });
  const code = shop.generateCodes({ amountVc: 1000, count: 1 }).codes[0].code;
  shop.redeemCode({ code, identity: { hwid: 'hwid-fallback', username: 'FallGuy' } });
  const usersBefore = shop.listUsers('').length;

  assert.strictEqual(shop.getProfile({ username: 'FallGuy' }).balanceVc, 1000, 'nick-only read finds the profile');
  assert.strictEqual(shop.getProfile({ userId: '777001' }).balanceVc, 1000, 'userId-only read finds the profile');
  assert.strictEqual(shop.getProfile({ hwid: 'other-hwid', username: 'FallGuy' }).balanceVc, 1000, 'wrong hwid + right nick still finds it');
  assert.strictEqual(shop.getProfile({}).balanceVc, 0, 'anonymous stays a guest');
  assert.strictEqual(shop.getProfile({ username: 'nobody-xyz' }).balanceVc, 0, 'unknown nick stays a guest');
  assert.strictEqual(shop.listUsers('').length, usersBefore, 'fallback must not create a duplicate profile');
});

/* ===== 5. Стыковка со стилями и VIP ====================================== */

check('frameStyles: exclusive styles resolve only with the purchase', () => {
  const catalog = frameStyles.catalog();
  assert.strictEqual(catalog.exclusive.length, 4);
  assert.deepStrictEqual(catalog.exclusive.map((style) => style.id), ['x_aurora', 'x_prism', 'x_royal', 'x_plasma']);
  assert.strictEqual(frameStyles.resolveFrameStyle('x_aurora', false, false).style, 'default', 'locked → default');
  assert.strictEqual(frameStyles.resolveFrameStyle('x_aurora', false, true).style, 'x_aurora', 'owned → allowed');
  assert.strictEqual(frameStyles.resolveFrameStyle('vip_gold', false, true).style, 'default', 'VIP still needs TRADER');
  assert.strictEqual(frameStyles.resolveFrameStyle('vip_gold', true, false).style, 'vip_gold');
  assert.strictEqual(frameStyles.resolveFrameStyle('x_royal', true, false).style, 'default', 'VIP does not unlock EX');
  assert.strictEqual(frameStyles.canUseFrameStyle('x_plasma', { isTrader: false, exclusive: true }), true);
});

check('purchased VIP is visible to traderService by the same HWID', () => {
  fresh();
  shop.redeemCode({ code: shop.generateCodes({ amountVc: 200, count: 1 }).codes[0].code, identity: who });
  assert.strictEqual(traderService.isTraderHwid(HWID), false);
  shop.purchaseItem({ itemId: 'trader_7d', identity: who });
  assert.strictEqual(traderService.isTraderHwid(HWID), true, 'shop VIP shares the trader key store');
});

/* ===== deleteUser (0.9.58) ================================================ */

check('deleteUser: удаляет по hwid, профиль исчезает, база на диске обновлена', () => {
  fresh();
  shop.ensureUser({ hwid: 'del-hw-1', username: 'DelMe' });
  assert.strictEqual(shop.listUsers('DelMe').users.length, 1);
  const res = shop.deleteUser({ hwid: 'del-hw-1' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.deleted.hwid, 'del-hw-1');
  assert.strictEqual(shop.listUsers('DelMe').users.length, 0);
  const onDisk = JSON.parse(fs.readFileSync(process.env.SHOP_DATA_FILE, 'utf8'));
  assert.strictEqual(onDisk.users.filter((u) => u.hwid === 'del-hw-1').length, 0, 'запись удалена с диска');
});

check('deleteUser: неизвестный hwid → USER_NOT_FOUND, без падения', () => {
  fresh();
  const res = shop.deleteUser({ hwid: 'no-such-hwid' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'USER_NOT_FOUND');
});

check('deleteUser: без hwid и key → NO_USER', () => {
  fresh();
  const res = shop.deleteUser({});
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'NO_USER');
});

check('deleteUser: удаление по key работает и пишет в журнал', () => {
  fresh();
  const profile = shop.ensureUser({ hwid: 'del-hw-2', username: 'ByKey' });
  const key = 'hwid:del-hw-2'; // userKeyOf → hwid:<hwid>
  const res = shop.deleteUser({ key });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.deleted.key, key);
  const ledger = shop.listLedger(10);
  assert.ok(ledger.entries.some((e) => e.type === 'admin_delete_user' && e.key === key), 'журнал содержит admin_delete_user');
  assert.strictEqual(shop.findUserByKey(key), null);
});

/* ===== сводка ============================================================ */

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}

console.log(`\n[shop] ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const line of failures) console.error(`  FAIL: ${line}`);
  process.exit(1);
}
