'use strict';

/*
 * 0.8.6 client tests:
 *  1. Value Mode (Frost | Ride Pot | Baseless) — пересчёт цифр по базе
 *     adoptme-values.json, формат вывода, вердикт не зависит от единиц;
 *  2. компактная панель «Охота за петом VIP» — одна строка заголовка,
 *     нет дублирующихся строк «🔒 Доступно со статусом TRADER (VIP)»,
 *     клик «+»/🔔 у не-VIP показывает тост вместо формы добавления.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const WFL = require('./renderer/wfl-core.js');
const db = require('../server/data/adoptme-values.json');

/* ===== 1. Value Mode: база и коэффициенты ================================ */

const frost = WFL.frostValueOf(db);
const ride = WFL.ridePotionValueOf(db);

assert.strictEqual(frost, 1, 'Frost Dragon regular FR = 1.0 на шкале AMVGG');
// 0.9.1: db хранит Frost-шкалу; канонический Ride Pot = 0.007 Baseless = 0.003944 Frost.
assert.strictEqual(WFL.round6(ride), 0.003944, 'Ride-A-Pet Potion = 0.003944 Frost (0.007 Baseless)');
assert.strictEqual(WFL.DEFAULT_RIDE_POTION_VALUE, 0.007, 'каноническая константа Ride Pot = 0.007 Baseless');
assert.strictEqual(WFL.BASELESS_PER_FROST, 1.775, 'Frost Dragon = 1.775 Baseless');

// Ride Pot мельче Frost: 1 Frost = ~253 райд-пота.
assert.ok(ride > 0 && ride < frost, 'Ride Pot должен быть мелкой единицей');

const turtle = db.items.find((item) => item.name === 'Turtle');
const batDragon = db.items.find((item) => item.name === 'Bat Dragon');
assert.ok(turtle && batDragon, 'база содержит Turtle и Bat Dragon');

const turtlePoints = WFL.itemValue(turtle, 'regular', 'fr');
const batPoints = WFL.itemValue(batDragon, 'regular', 'fr');

// Frost: value / frostValue, до 4 знаков.
assert.strictEqual(WFL.modeValue(turtlePoints, 'frost', db), WFL.round4(turtlePoints), 'Frost не меняет шкалу Frost Dragon');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(turtlePoints, 'frost', db), 'frost'), '0.0901');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(1, 'frost', db), 'frost'), '1', 'сам Frost Dragon = 1');

// Ride Pot: value / ridePotionValue, 2 знака.
const turtleRidePots = turtlePoints / ride;
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(turtlePoints, 'ridepot', db), 'ridepot'), '22.86',
  'Turtle = 22.86 райд-потов (0.0901 / 0.003944)');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(1, 'ridepot', db), 'ridepot'), '253.55',
  'Frost Dragon = 253.55 райд-пота (1 / 0.003944)');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(ride, 'ridepot', db), 'ridepot'), '1.00',
  'сам Ride Pot = ровно 1.00');

// Baseless (0.9.2): обратный пересчёт Frost → Baseless, × 1.775 как на amvgg.
// Раньше множитель был 1, и режим Baseless показывал те же цифры, что Frost.
assert.strictEqual(WFL.BASELESS_PER_FROST, 1.775, 'Baseless = Frost × 1.775');
assert.strictEqual(
  WFL.round6(WFL.modeValue(1, 'baseless', db)),
  1.775,
  'Frost Dragon 1.0 Frost → 1.775 Baseless (как на amvgg)'
);
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(turtlePoints, 'baseless', db), 'baseless'), '0.16',
  'Turtle 0.0901 Frost → 0.16 Baseless');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(0.000225, 'baseless', db), 'baseless'), '0.0004',
  'Crystal Egg 0.000225 Frost → 0.0004 Baseless');
assert.strictEqual(WFL.formatModeValue(WFL.modeValue(0.000225 * 18, 'baseless', db), 'baseless'), '0.0072',
  '18× Crystal Egg → 0.0072 Baseless (как на amvgg)');
// Baseless не должен совпадать с Frost для предмета, отличного от Frost Dragon.
assert.notStrictEqual(
  WFL.formatModeValue(WFL.modeValue(turtlePoints, 'baseless', db), 'baseless'),
  WFL.formatModeValue(WFL.modeValue(turtlePoints, 'frost', db), 'frost'),
  'Baseless и Frost дают разные цифры'
);

// Неизвестный режим откатывается на Frost, по умолчанию — Frost.
assert.strictEqual(WFL.normalizeMode('xxx'), 'frost');
assert.strictEqual(WFL.normalizeMode(''), 'frost');
assert.strictEqual(WFL.normalizeMode(null), 'frost');
assert.strictEqual(WFL.normalizeMode('RIDEPOT'), 'ridepot', 'режим регистронезависим');
assert.deepStrictEqual(WFL.VALUE_MODES, ['frost', 'ridepot', 'baseless']);
assert.strictEqual(WFL.modeUnitLabel('frost'), 'Frost');
assert.strictEqual(WFL.modeUnitLabel('ridepot'), 'Ride Pot');
assert.strictEqual(WFL.modeUnitLabel('baseless'), 'Baseless');

// Фолбэки: пустая база не должна давать деление на ноль / Infinity / NaN.
assert.strictEqual(WFL.frostValueOf([]), WFL.DEFAULT_FROST_VALUE);
assert.strictEqual(WFL.ridePotionValueOf([]), WFL.DEFAULT_RIDE_POTION_VALUE);
for (const mode of WFL.VALUE_MODES) {
  const shown = WFL.modeValue(1, mode, []);
  assert.ok(Number.isFinite(shown), `режим ${mode} должен возвращать конечное число без базы`);
  const formatted = WFL.formatModeValue(shown, mode);
  assert.ok(formatted && formatted !== 'NaN' && !/Infinity/.test(formatted),
    `режим ${mode} без базы форматируется корректно`);
}

// База может прийти как Map (index) — modeDb() в wfl-ui отдаёт values().
const asMap = { values: () => new Map(db.items.map((item) => [item.id, item])).values() };
assert.strictEqual(WFL.ridePotionValueOf(asMap), ride, 'поиск Ride Pot работает и по Map-индексу');

/* ===== 2. Вердикт не зависит от выбранных единиц ========================= */

const tea = db.items.find((item) => item.name === 'Turtle');
const offerEntries = [{ itemId: turtle.id, variant: 'regular', potion: 'fr' }];
const wantEntries = [
  { itemId: tea.id, variant: 'regular', potion: 'fr' },
  { itemId: tea.id, variant: 'regular', potion: 'fr' }
];

const index = new Map(db.items.map((item) => [item.id, item]));

function evaluateInMode(mode) {
  const give = WFL.modeValue(WFL.sumEntries(offerEntries, index), mode, db);
  const receive = WFL.modeValue(WFL.sumEntries(wantEntries, index), mode, db);
  const diff = WFL.modeValue(WFL.sumEntries(wantEntries, index) - WFL.sumEntries(offerEntries, index), mode, db);
  return { give, receive, diff, percent: WFL.diffPercentFor(give, receive) };
}

const verdicts = WFL.VALUE_MODES.map((mode) => WFL.verdictFor(evaluateInMode(mode).percent));
assert.strictEqual(new Set(verdicts).size, 1, 'вердикт одинаков во всех режимах (делим на один коэффициент)');
assert.strictEqual(verdicts[0], WFL.verdictFor(WFL.diffPercentFor(1, 2)), 'рост сторон 1:2 остаётся WIN 50%');

// 0.9.1: Baseless — исходная шкала, а не «Frost × 100», поэтому сумма сторон
// совпадает во всех трёх режимах (Frost и Baseless одинаковый номинал).
const frostTotals = evaluateInMode('frost');
const baselessTotals = evaluateInMode('baseless');
assert.strictEqual(frostTotals.give, 0.0901);
assert.strictEqual(baselessTotals.give, 0.16, 'Baseless = Frost × 1.775 (0.0901 → 0.16)');

/* ===== 3. UI: переключатель во вкладке WFL ============================== */

const html = read('renderer/index.html');
const wflUi = read('renderer/wfl-ui.js');
const css = read('renderer/style.css');

assert.ok(/id="wflValueModeSeg"/.test(html), 'в WFL есть контейнер переключателя Value Mode');
assert.ok(/data-mode="frost"/.test(html) && /data-mode="ridepot"/.test(html) && /data-mode="baseless"/.test(html),
  'переключатель содержит все три режима');
assert.ok(/Value Mode/.test(html), 'рядом с пилюлей есть подпись Value Mode');
assert.ok(/localStorage\.setItem\(VALUE_MODE_KEY/.test(wflUi), 'режим сохраняется в localStorage');
assert.ok(/const VALUE_MODE_KEY = 'voxly:value-mode'/.test(wflUi), 'ключ localStorage — voxly:value-mode');
assert.ok(/localStorage\.getItem\(VALUE_MODE_KEY/.test(wflUi), 'режим читается при старте');

// Каждое место, где раньше печатались голые очки, теперь идёт через displayValue().
assert.ok(!/window\.WFL\.formatValue\(valueForEntry/.test(wflUi), 'цена в чипе пересчитывается в текущих единицах');
assert.ok(!/window\.WFL\.formatValue\(price\)/.test(wflUi), 'цена в поиске пересчитывается в текущих единицах');
assert.ok(/displayTotal\(window\.WFL\.sumEntries\(state\.offer/.test(wflUi), 'итог «Отдаю» в текущих единицах');
assert.ok(/displayTotal\(window\.WFL\.sumEntries\(state\.want/.test(wflUi), 'итог «Мне дают» в текущих единицах');
assert.ok(/displayTotal\(ev\.receive\)/.test(wflUi) && /displayTotal\(ev\.give\)/.test(wflUi),
  'строка вердикта пересчитывается в текущих единицах');
assert.ok(/renderAll\(\);\s*\n\s*if \(state\.search\.open\) renderSearchResults\(\);/m.test(wflUi),
  'переключение режима перерисовывает слоты, поиск и итоги');
assert.ok(WFL.verdictFor(50) === 'BIG WIN', 'порог вердикта не тронут');

// Стили пилюли: активный режим визуально отличается.
assert.ok(/\.wfl-mode-seg button\.active\[data-mode="frost"\]/.test(css));
assert.ok(/\.wfl-mode-seg button\.active\[data-mode="ridepot"\]/.test(css));
assert.ok(/\.wfl-mode-seg button\.active\[data-mode="baseless"\]/.test(css));

/* ===== 4. UI: компактная панель «Охота за петом» ======================== */

const petUi = read('renderer/pet-hunt-ui.js');

assert.ok(/🔍 Охота за петом<\/span>/.test(html), '0.9.32: заголовок панели — «🔍 Охота за петом» без текстового VIP');
assert.ok(!/Охота за петом VIP/.test(html), '0.9.32: текстового «VIP» в заголовке нет — только оранжевый бейдж');
assert.ok(!/petHuntLock/.test(html), 'строка-замок удалена из разметки');
assert.ok(!/petHuntLock/.test(petUi), 'обработчик строки-замка удалён');
assert.ok(!/class="pet-hunt-lock"/.test(html) && !/\.pet-hunt-lock/.test(css),
  'панель компактная — блока .pet-hunt-lock больше нет');

// Заголовок панели — ровно одна строка: title + VIP + 🔔 + «+».
const headBlock = html.slice(html.indexOf('<div class="pet-hunt-head">'));
const headHtml = headBlock.slice(0, headBlock.indexOf('</div>', headBlock.indexOf('btnPetHuntAdd')));
assert.ok(/pet-hunt-title/.test(headHtml) && /btnPetHuntAdd/.test(headHtml) && /petHuntSound/.test(headHtml),
  'строка заголовка содержит название, колокольчик и «+»');
assert.ok(!/pet-hunt-chips|pet-hunt-lock/.test(headHtml), 'в строке заголовка нет лишних блоков');
assert.strictEqual((html.match(/🔒 Доступно со статусом TRADER \(VIP\)/g) || []).length, 0,
  'в разметке нет дублирующихся строк «🔒 Доступно со статусом TRADER (VIP)»');

// Текст-замок остаётся единственным источником — константа VIP_LOCK_TEXT.
assert.strictEqual((petUi.match(/VIP_LOCK_TEXT = '🔒 Доступно со статусом TRADER \(VIP\)'/g) || []).length, 1,
  'текст уведомления хранится в одной константе');
assert.ok(/function notifyLocked/.test(petUi), 'уведомление вынесено в notifyLocked()');
assert.ok(/window\.__voxlyToast/.test(petUi), 'не-VIP получает тост, а не форму');
assert.ok(!/addButton\.disabled = !state\.isVip/.test(petUi), 'кнопка «+» не блокируется (нужна для тоста)');
assert.ok(/function requireVip/.test(petUi), 'общий гейт VIP для «+», колокольчика и добавления');
assert.ok(!/if \(!state\.isVip\) return false;\s*\n\s*if \(window\.VOXLY_TRADER/.test(petUi),
  'клик по «+» больше не открывает VIP-модалку');
assert.ok(/requestAdd: openSearch/.test(petUi), 'тесты вызывают requestAdd() для не-VIP');
assert.ok(/window\.__voxlyToast = showToast/.test(read('renderer/app.js')), 'app.js публикует тост для панелей');

/* ===== Итог ============================================================= */

console.log('test-value-mode: ok (Value Mode Frost/Ride Pot/Baseless + компактная панель «Охота за петом»)');
