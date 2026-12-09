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

// 0.9.41: база хранит BASELESS — шкалу amvgg.com. Конвертация в Frost (÷1.8)
// и Ride Pot (×143) — ровно как в модуле 5558 бандла amvgg.
const frost = WFL.frostValueOf(db);
const ride = WFL.ridePotionValueOf(db);

assert.strictEqual(frost, 1.8, 'Frost Dragon regular = 1.8 Baseless (amvgg)');
assert.strictEqual(WFL.round6(ride), 0.007, 'Ride-A-Pet Potion = 0.007 Baseless');
assert.strictEqual(WFL.DEFAULT_RIDE_POTION_VALUE, 0.007, 'каноническая константа Ride Pot = 0.007 Baseless');
assert.strictEqual(WFL.BASELESS_PER_FROST, 1.8, 'FROST_DIVISOR = 1.8 (модуль 5558)');

const turtle = db.items.find((item) => item.name === 'Turtle');
const batDragon = db.items.find((item) => item.name === 'Bat Dragon');
assert.ok(turtle && batDragon, 'база содержит Turtle и Bat Dragon');

const turtlePoints = WFL.itemValue(turtle, 'regular', 'fr');   // Baseless
const batPoints = WFL.itemValue(batDragon, 'regular', 'fr');

// Baseless: значение уже в этой шкале — показываем как есть.
assert.strictEqual(WFL.modeValue(turtlePoints, 'baseless'), turtlePoints, 'Baseless не меняет значение');
assert.strictEqual(WFL.formatModeValue(turtlePoints, 'baseless'), String(turtlePoints));

// Frost: Baseless / 1.8. Frost Dragon 1.8 -> 1.
assert.strictEqual(WFL.formatModeValue(1.8, 'frost'), '1', 'Frost Dragon = 1.0 Frost (1.8 / 1.8)');
assert.strictEqual(WFL.formatModeValue(turtlePoints, 'frost'), '0.0917', 'Turtle 0.165 / 1.8 = 0.0917 Frost');

// Ride Pot: Baseless × 143, шаг 0.05 при |t| >= 0.025.
assert.strictEqual(WFL.formatModeValue(0.007, 'ridepot'), '1', 'сам Ride Pot = ровно 1');
assert.strictEqual(WFL.formatModeValue(1.8, 'ridepot'), '257.4', 'Frost Dragon = 257.4 Ride Pot (1.8 × 143)');
assert.strictEqual(WFL.formatModeValue(0.0004, 'ridepot'), '0.05', 'Crystal Egg = 0.05 Ride Pot (мелкая ветка)');
assert.strictEqual(WFL.formatModeValue(0.0004 * 18, 'ridepot'), '1.05',
  '18× Crystal Egg = 0.0072 Baseless → 1.0296 → шаг 0.05 = 1.05 Ride Pot');

// Эталонные петы с живого amvgg.com (2026-12-04).
const byName = (n) => db.items.find((i) => i.name === n);
// 0.9.65: amvgg уточняет значения (Mini Pig [R] 0.27 → 0.274), поэтому
// живой снимок сверяем с эталоном с допуском, а саму формулу — на
// фиксированных числах (0.27 → 38.6 Ride Pot).
const miniPigR = WFL.itemValue(byName('Mini Pig'), 'regular', 'r');
assert.ok(Math.abs(miniPigR - 0.27) <= Math.max(0.02, 0.27 * 0.08),
  `Mini Pig [R] ≈ 0.27 Baseless (amvgg), получено ${miniPigR}`);
assert.strictEqual(WFL.formatModeValue(0.27, 'ridepot'), '38.6',
  'эталон: 0.27 Baseless × 143 = 38.61 → шаг 0.05 = 38.6 Ride Pot');
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Pelican'), 'regular', 'noPot'), 'ridepot'), '25.05',
  'Pelican [No Pot] = 25.05 Ride Pot');
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Cow'), 'regular', 'noPot'), 'ridepot'), '31.1',
  'Cow [No Pot] = 31.1 Ride Pot');
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Kookaburra'), 'regular', 'noPot'), 'ridepot'), '2',
  'Kookaburra [No Pot] = 2 Ride Pot');
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Sushi Penguin'), 'regular', 'noPot'), 'ridepot'), '0.9',
  'Sushi Penguin [No Pot] = 0.9 Ride Pot');

/* ===== 1b. Регрессия 0.9.43: шкала применяется РОВНО ОДИН раз ========== */
// До 0.9.43 displayValue() в wfl-ui.js вызывал modeValue() (Baseless -> Ride
// Pot), а потом передавал результат в formatModeValue(), которая по контракту
// пересчитывает САМА. Итог: x143 дважды — R Candicorn 0.11 -> 15.73 -> 2249.4.
// Эталон с https://amvgg.com/values/pets (category 70, regularValue 0.115).
const candicorn = byName('Candicorn');
assert.ok(candicorn, 'база содержит Candicorn');
const candicornR = WFL.itemValue(candicorn, 'regular', 'r');
assert.strictEqual(candicornR, 0.11, 'Candicorn [R] = 0.11 Baseless (amvgg: 0.115 x 0.95)');
assert.strictEqual(WFL.formatModeValue(candicornR, 'baseless'), '0.11', 'R Candicorn Baseless = 0.11');
assert.strictEqual(WFL.formatModeValue(candicornR, 'ridepot'), '15.75', 'R Candicorn Ride Pot = 15.75 (0.11 x 143)');
assert.strictEqual(WFL.formatModeValue(candicornR, 'frost'), '0.0611', 'R Candicorn Frost = 0.0611 (0.11 / 1.8)');
// Двойной пересчёт дал бы 2249.4 — такая санити-проверка ловит регрессию.
assert.notStrictEqual(WFL.formatModeValue(WFL.modeValue(candicornR, 'ridepot', db), 'ridepot'), '15.75',
  'двойная конвертация даёт другое число, отличное от эталона 15.75');

// Прямая проверка исходника UI: displayValue() не должен вызывать modeValue().
const uiSource = read('renderer/wfl-ui.js');
const uiBody = uiSource.slice(uiSource.indexOf('function displayValue(points)'), uiSource.indexOf('function displayTotal(points)'));
assert.ok(!/WFL\.modeValue\s*\(/.test(uiBody),
  'displayValue() не вызывает WFL.modeValue() — нет двойной конвертации шкалы');
assert.ok(/WFL\.formatModeValue\s*\(\s*points\s*,\s*mode\s*[,)]/.test(uiBody),
  'displayValue() отдаёт исходное Baseless-значение в formatModeValue');

/* ===== 1c. 0.9.44: не-петовые категории amvgg ========================== */
// Сервер с 0.9.44 тянет ещё шесть страниц amvgg: petwear, strollers,
// vehicles, toys, stickers, houses. У них плоская форма {id,name,value} и
// та же шкала Baseless — коэффициентов категорий нет, все варианты равны value.
// 0.9.49: ожидания НЕ привязаны к конкретному срезу amvgg — база обновляется
// каждые 30 минут, и захардкоженные числа (Panda Cap 8.5) ломали релиз.
// База = источник истины; тест проверяет категорию и математику режимов.
const CATEGORY_ITEMS = {
  'Candy Cannon': 'toy',
  'Rainbow Rattle': 'toy',
  'Panda Cap': 'petwear',
  'Neon Black Scooter': 'vehicle'
};
for (const [name, category] of Object.entries(CATEGORY_ITEMS)) {
  const item = byName(name);
  assert.ok(item, `база содержит ${name}`);
  assert.strictEqual(item.category, category, `${name} — категория ${category}`);
  const base = WFL.itemValue(item, 'regular', 'fr');
  assert.ok(Number.isFinite(base) && base > 0, `${name}: Baseless-значение из базы > 0`);
  assert.strictEqual(base, item.values.regular.fr, `${name}: itemValue берёт regular/fr из базы`);
  // Baseless — значение показывается как есть.
  assert.strictEqual(WFL.formatModeValue(base, 'baseless'), String(base), `${name} Baseless = значение из базы`);
  // Frost = Baseless / 1.8 (FROST_DIVISOR), Ride Pot = Baseless x 143.
  // Ожидание строится из модуля (modeValue + formatModeValue), а не из
  // захардкоженных чисел: проверяется согласованность и границы, а точная
  // математика режимов закреплена на моке ниже литералами.
  const frostNum = WFL.modeValue(base, 'frost');
  const rideNum = WFL.modeValue(base, 'ridepot');
  assert.ok(Math.abs(frostNum - base / 1.8) < 1e-9, `${name} Frost = Baseless / 1.8`);
  assert.ok(Math.abs(rideNum - base * 143) < 1e-6, `${name} Ride Pot = Baseless x 143`);
  assert.strictEqual(WFL.formatModeValue(base, 'frost'), WFL.formatScaledValue(frostNum, 'frost'),
    `${name} Frost печатается из пересчитанного значения`);
  assert.strictEqual(WFL.formatModeValue(base, 'ridepot'), WFL.formatScaledValue(rideNum, 'ridepot'),
    `${name} Ride Pot печатается из пересчитанного значения`);
}

// Математика режимов на изолированном моке — без чтения живых курсов.
// Ожидания записаны как литералы: правка коэффициентов ловится независимо от базы.
const MOCK_BASELESS = 8.5;
const mockItem = { name: '__mock__', category: 'petwear', values: { regular: { noPot: MOCK_BASELESS, r: MOCK_BASELESS, f: MOCK_BASELESS, fr: MOCK_BASELESS } } };
assert.strictEqual(WFL.itemValue(mockItem, 'regular', 'fr'), MOCK_BASELESS, 'мок: itemValue отдаёт регулярное значение');
assert.strictEqual(WFL.formatModeValue(MOCK_BASELESS, 'baseless'), '8.5', 'мок Baseless = как есть');
// Ride Pot: |t| >= 0.025 → шаг 0.05 (ROUND_HALF_UP), 8.5 x 143 = 1215.5.
assert.strictEqual(WFL.formatModeValue(MOCK_BASELESS, 'ridepot'), '1215.5', 'мок Ride Pot = 8.5 x 143');
assert.strictEqual(WFL.formatModeValue(0.25, 'ridepot'), '35.75', 'мок ROUND_HALF_UP: 0.25 x 143 = 35.75');
assert.strictEqual(WFL.formatModeValue(0.0004, 'ridepot'), '0.05', 'мок мелкая ветка: 0.0004 x 143 = 0.0572 → 0.05');
// Frost: |t| >= 1 → 2 знака, |t| в [0.1;1) → 3 знака, мелкие → 4 значащих.
assert.strictEqual(WFL.formatModeValue(MOCK_BASELESS, 'frost'), '4.72', 'мок Frost = 8.5 / 1.8 = 4.7222 → 4.72');
assert.strictEqual(WFL.formatModeValue(0.11, 'frost'), '0.0611', 'мок Frost = 0.11 / 1.8 = 0.0611');
assert.strictEqual(WFL.formatModeValue(1.8, 'frost'), '1', 'мок Frost Dragon = 1.8 / 1.8 = 1');

// Все 11 категорий объединённой базы должны быть найдены поиском WFL.
for (const name of ['Candy Cannon', 'Panda Cap', 'Neon Black Scooter', 'Rainbow Rattle']) {
  const hits = WFL.searchItems(db.items, name, 5);
  assert.ok(hits.some((i) => i.name === name), `поиск WFL находит «${name}»`);
}

// Нет дублей id во всей объединённой базе (1767 позиций, 11 категорий).
const seenIds = new Set();
const dupeIds = [];
for (const item of db.items) {
  if (seenIds.has(item.id)) dupeIds.push(item.id);
  seenIds.add(item.id);
}
assert.deepStrictEqual(dupeIds, [], 'в базе нет дублей id: ' + dupeIds.join(', '));
assert.strictEqual(db.items.length, seenIds.size, 'число предметов = число уникальных id');
// 0.9.63: размер базы меняется вместе с живой AMVGG, поэтому проверяем
// состоятельность (есть петы и не-петы, сумма сходится), а не магическое число.
const petsCount = db.items.filter((i) => i.category === 'pet').length;
const nonPetCount = db.items.length - petsCount;
assert.ok(petsCount > 500, 'мало петов в базе: ' + petsCount);
assert.ok(nonPetCount > 300, 'мало не-петов в базе: ' + nonPetCount);
assert.strictEqual(petsCount + nonPetCount, db.items.length, 'категории не сходятся с итогом');

// Эталонные петы с amvgg.com (2026-12-04): no-pot считается коэффициентом
// категории, поэтому берём именно noPot. Candyfloss Chick cat 71 (0.1325 x 0.79)
// и Alpaca: amvgg 2026-12-04 перевёл его из cat 73 в cat 79 (0.215 x 0.97 = 0.209).
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Candyfloss Chick'), 'regular', 'noPot'), 'ridepot'), '17.9',
  'Candyfloss Chick [No Pot] = 17.9 Ride Pot (amvgg 0.125 x 143); 17.45 в старых заметках неверно');
assert.strictEqual(WFL.formatModeValue(WFL.itemValue(byName('Alpaca'), 'regular', 'noPot'), 'ridepot'), '29.9',
  'Alpaca [No Pot] = 29.9 Ride Pot (amvgg cat 79: 0.215 x 0.97 = 0.209, x143); 28.15/28.9 — устаревшие');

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
// 0.9.41: Frost = Baseless / 1.8, Baseless — исходная шкала.
assert.strictEqual(WFL.round6(frostTotals.give), WFL.round6(0.165 / 1.8));
assert.strictEqual(WFL.round6(baselessTotals.give), 0.165, 'Baseless — исходная шкала (Turtle 0.165)');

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
