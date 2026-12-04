'use strict';

/*
 * 0.9.0 client tests (UI/UX надстройки оверлея):
 *  1. группировка одинаковых предметов в WFL: одна строка ×N, суммарная
 *     стоимость группы, ключ группы = itemId + variant + potion;
 *  2. лимит 18 слотов на сторону сделки (как в окне трейда Adopt Me) —
 *     слоты считаются по единицам, не по группам; +1 не выходит за лимит;
 *  3. кнопки − / + / × в wfl-ui.js (уменьшить на 1, добавить 1, удалить группу);
 *  4. формат строки для трейд-чата с группировкой: «Crystal Egg ×6»;
 *  5. 🔍 Охота за петом распознаёт петы рядом с ×N («Turtle ×2», «NFR Cow ×3»);
 *  6. плейсхолдер строки ввода меняется при переключении вкладок;
 *  7. бейдж TRADER — компактный inline-flex пилл с центровкой по обеим осям.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const WFL = require('./renderer/wfl-core.js');
const PetHunt = require('./renderer/pet-hunt-core.js');
const db = require('../server/data/adoptme-values.json');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

const byName = new Map(db.items.map((item) => [item.name, item]));
const crystalEgg = byName.get('Crystal Egg');
const turtle = byName.get('Turtle');
const cow = byName.get('Cow');
const ridePotion = byName.get('Ride-A-Pet Potion');

const uid = { next: 0 };
const entryOf = (item, variant, potion, count) => Array.from({ length: count }, () => ({
  uid: ++uid.next,
  itemId: item.id,
  variant: variant || 'regular',
  potion: potion || 'noPot'
}));
const index = new Map(db.items.map((item) => [item.id, item]));

/* ===== 1. Группировка ==================================================== */

check('база содержит тестовые предметы', () => {
  assert.ok(crystalEgg && turtle && cow && ridePotion, 'Crystal Egg / Turtle / Cow / Ride-A-Pet Potion');
});

check('6 одинаковых предметов = 1 группа ×6', () => {
  const entries = entryOf(crystalEgg, 'regular', 'noPot', 6);
  const groups = WFL.groupEntries(entries);
  assert.strictEqual(groups.length, 1, 'одна строка вместо шести');
  assert.strictEqual(groups[0].count, 6);
  assert.strictEqual(groups[0].uids.length, 6, 'все 6 uid внутри группы');
});

check('модификаторы разбивают группу: N и M — разные строки', () => {
  const entries = [
    ...entryOf(cow, 'regular', 'noPot', 2),
    ...entryOf(cow, 'neon', 'fr', 3),
    ...entryOf(cow, 'mega', 'noPot', 1)
  ];
  const groups = WFL.groupEntries(entries);
  assert.strictEqual(groups.length, 3, 'три группы по variant/potion');
  assert.deepStrictEqual(groups.map((g) => g.count), [2, 3, 1]);
});

check('порядок групп — по первому вхождению', () => {
  const entries = [
    ...entryOf(turtle, 'regular', 'fr', 1),
    ...entryOf(crystalEgg, 'regular', 'noPot', 2),
    ...entryOf(turtle, 'regular', 'fr', 1)
  ];
  const groups = WFL.groupEntries(entries);
  assert.deepStrictEqual(groups.map((g) => g.itemId), [turtle.id, crystalEgg.id]);
  assert.strictEqual(groups[0].count, 2);
});

check('стоимость группы = цена единицы × count', () => {
  const unit = WFL.itemValue(crystalEgg, 'regular', 'noPot');
  const groups = WFL.groupEntries(entryOf(crystalEgg, 'regular', 'noPot', 6));
  assert.strictEqual(WFL.groupValue(groups[0], index), WFL.round6(unit * 6));
  assert.strictEqual(
    WFL.groupValue(groups[0], index),
    WFL.sumEntries(entryOf(crystalEgg, 'regular', 'noPot', 6), index),
    'сумма группы совпадает с суммой шести отдельных слотов'
  );
});

check('бейдж количества: ×N только при N > 1', () => {
  assert.strictEqual(WFL.quantityLabel(1), '');
  assert.strictEqual(WFL.quantityLabel(0), '');
  assert.strictEqual(WFL.quantityLabel(2), '×2');
  assert.strictEqual(WFL.quantityLabel(6), '×6');
  assert.strictEqual(WFL.groupedName('Crystal Egg', 1), 'Crystal Egg');
  assert.strictEqual(WFL.groupedName('Crystal Egg', 6), 'Crystal Egg ×6');
});

/* ===== 2. Лимит 18 слотов ================================================ */

check('MAX_SLOTS = 9', () => {
  assert.strictEqual(WFL.MAX_SLOTS, 9, 'лимит = сетка 3×3 окна трейда Adopt Me');
});

check('слоты считаются по единицам, а не по группам', () => {
  const entries = entryOf(crystalEgg, 'regular', 'noPot', 6);
  assert.strictEqual(WFL.countSlots(entries), 6, '6 × Crystal Egg = 6 из 9 слотов');
  assert.strictEqual(WFL.groupEntries(entries).length, 1, 'но визуально это одна строка');
});

check('9 слотов — потолок (сетка 3×3), 10-й не добавляется', () => {
  const full = entryOf(turtle, 'regular', 'fr', 9);
  assert.strictEqual(WFL.countSlots(full), 9);
  assert.strictEqual(WFL.canAddSlot(full), false);
  assert.strictEqual(WFL.canAddSlot(entryOf(turtle, 'regular', 'fr', 8)), true);
});

/* ===== 3. Строка для трейд-чата ========================================== */

check('WFL-сообщение группирует одинаковые предметы через ×N', () => {
  const offer = WFL.groupEntries(entryOf(crystalEgg, 'regular', 'noPot', 6))
    .map((g) => WFL.groupedName(WFL.chatName(index.get(g.itemId), g.variant, g.potion), g.count));
  const want = WFL.groupEntries(entryOf(ridePotion, 'regular', 'fr', 1))
    .map((g) => WFL.groupedName(WFL.chatName(index.get(g.itemId), g.variant, g.potion), g.count));
  const message = WFL.buildTradeMessage(offer, want);
  // 0.9.12: без префикса «WFL:», без скобок, стрелка «→», короткое имя зелья.
  assert.strictEqual(
    message,
    'Отдаю Crystal Egg ×6 → Мне дают Ride Potion'
  );
  assert.ok(!/^WFL:/.test(message), '0.9.12: префикс «WFL:» больше не добавляется');
  assert.ok(!/[\[\]]/.test(message), 'в сообщении нет квадратных скобок');
  assert.ok(!/->/.test(message), 'нет ASCII-стрелки ->');
  assert.ok(message.includes('→'), 'стрелка «→» на месте');
  assert.ok(message.length <= WFL.MAX_MESSAGE_LENGTH, 'сообщение укладывается в лимит 200');
  assert.ok(!/Crystal Egg \+ Crystal Egg/.test(message), 'нет дублирования строк');
  // 0.9.1: хвост с оценкой убран из сообщения трейд-чата.
  assert.ok(!/Оценка/.test(message), 'в сообщении нет «(Оценка: ...)»');
  assert.ok(!/как вам трейд/.test(message), 'нет хвоста «— как вам трейд?»');
});

check('модификаторы попадают в текст перед именем', () => {
  const neon = entryOf(cow, 'neon', 'fr', 3);
  const names = WFL.groupEntries(neon)
    .map((g) => WFL.groupedName(WFL.chatName(index.get(g.itemId), g.variant, g.potion), g.count));
  assert.deepStrictEqual(names, ['NFR Cow ×3']);
});

check('пустая сторона отображается прочерком', () => {
  const message = WFL.buildTradeMessage(['Turtle'], []);
  assert.ok(message.includes('Мне дают —'), 'пустая сторона = «—»');
  assert.ok(!message.includes('['), 'без скобок и на пустой стороне');
});

/* ===== 4. Охота за петом распознаёт ×N ==================================== */

check('🔍 Охота за петом: «Turtle ×2» и «NFR Cow ×3»', () => {
  const watches = [
    { id: turtle.id, name: turtle.name, ruNames: turtle.ruNames },
    { id: cow.id, name: cow.name, ruNames: cow.ruNames }
  ];
  const result = PetHunt.matchMessage('Отдаю Turtle ×2, ищу NFR Cow ×3', watches);
  assert.deepStrictEqual(result.names, ['Turtle', 'Cow']);
  const lower = PetHunt.matchMessage('cow x3', watches);
  assert.deepStrictEqual(lower.names, ['Cow'], 'латинская x тоже распознаётся');
});

check('🔍 Охота за петом: парсер видит пета внутри WFL-сообщения', () => {
  const watches = [{ id: crystalEgg.id, name: crystalEgg.name, ruNames: crystalEgg.ruNames }];
  const message = 'WFL: Отдаю Crystal Egg ×6 → Мне дают Ride Potion (Оценка: BIG WIN) — как вам трейд?';
  assert.deepStrictEqual(PetHunt.matchMessage(message, watches).names, ['Crystal Egg']);
});

/* ===== 5. Плейсхолдер вкладок ============================================ */

check('плейсхолдер меняется по вкладке', () => {
  const appJs = read('renderer/app.js');
  assert.ok(/server:\s*'Написать в чат \(ссылки и мат запрещены\)\.'/.test(appJs),
    '«Текущий сервер» → обычный плейсхолдер');
  // 0.9.5: длинный текст обрезался в поле ввода — плейсхолдер сокращён.
  assert.ok(/trade:\s*'Кого меняете или ищете\? \(только трейды\)'/.test(appJs),
    '«Общий Трейд-чат» → трейдовый плейсхолдер');
  assert.ok(/function updateInputPlaceholder\(\)/.test(appJs), 'есть updateInputPlaceholder');
  // 0.9.19: трейд-фильтр добавил в switchTab ~700 символов до updateInputPlaceholder.
  assert.ok(/switchTab\([^)]*\)\s*\{[\s\S]{0,2400}?updateInputPlaceholder\(\);/.test(appJs),
    'плейсхолдер обновляется внутри switchTab');
});

check('WFL-плейсхолдер совпадает с вкладкой сервера', () => {
  const appJs = read('renderer/app.js');
  const wflLine = appJs.match(/wfl:\s*'([^']+)'/);
  const serverLine = appJs.match(/server:\s*'([^']+)'/);
  assert.ok(wflLine && serverLine, 'обе строки найдены');
  assert.strictEqual(wflLine[1], serverLine[1]);
});

/* ===== 6. Кнопки − + × и стили =========================================== */

check('wfl-ui.js: кнопки − / + / × и лимит слотов', () => {
  const ui = read('renderer/wfl-ui.js');
  assert.ok(/function removeOneFromGroup/.test(ui), 'уменьшить на 1');
  assert.ok(/function removeGroup/.test(ui), 'удалить всю группу');
  assert.ok(/function addOneToGroup/.test(ui), 'добавить 1');
  assert.ok(/function canAddSlot/.test(read('renderer/wfl-core.js')), 'лимит слотов в ядре');
  // 0.9.25: the 22 px row keeps a single × that removes the row (group or single),
  // so there is no room for the −/+ pair; the count badge ×N carries the number.
  assert.ok(/grouped \? `Убрать все \(\$\{group\.count\}\)`/.test(ui), '× удаляет всю группу');
  assert.ok(/'wfl-chip-del', '×'/.test(ui), 'кнопка × удаляет строку');
  assert.ok(/window\.WFL\.quantityLabel\(group\.count\)/.test(ui), '×N бейдж показывает количество');
});

check('style.css: сгруппированная строка и счётчик слотов', () => {
  const css = read('renderer/style.css');
  assert.ok(/\.wfl-chip-count\s*\{/.test(css), 'бейдж ×N стилизован');
  assert.ok(/\.wfl-chip-dec,|\.wfl-chip-inc\s*\{/.test(css), 'кнопки − / + стилизованы');
  assert.ok(/\.wfl-col-slots\s*\{/.test(css), 'счётчик слотов стилизован');
});

check('style.css: TRADER — центрированный компактный пилл', () => {
  const css = read('renderer/style.css');
  const rule = css.match(/\.trader-tag\s*\{([^}]*)\}/);
  assert.ok(rule, '.trader-tag найден');
  const body = rule[1];
  assert.ok(/display:\s*inline-flex/.test(body), 'inline-flex');
  assert.ok(/align-items:\s*center/.test(body), 'центр по вертикали');
  assert.ok(/justify-content:\s*center/.test(body), 'центр по горизонтали');
  assert.ok(/line-height:\s*1;/.test(body), 'line-height: 1 — без сдвига текста вниз');
  assert.ok(/font-size:\s*8px/.test(body), 'компактный шрифт 8px');
  assert.ok(/height:\s*12px/.test(body), 'высота 12px');
  // 0.9.15: `middle` (и `-Npx`) опускал бейдж ниже ника. `vertical-align: <len>`
  // ставит baseline бокса на baseline строки + len, значит нужен положительный сдвиг.
  assert.ok(/vertical-align:\s*2\.5px/.test(body), 'vertical-align: 2.5px — центр бейджа на центре cap-height ника');
  assert.ok(/padding:\s*0 4px/.test(body), 'компактные отступы');
});

check('index.html: счётчики слотов в шапках колонок', () => {
  const html = read('renderer/index.html');
  assert.ok(/id="wflOfferSlots"/.test(html), 'счётчик «Я отдаю»');
  assert.ok(/id="wflWantSlots"/.test(html), 'счётчик «Мне дают»');
});

/* ===== 7. Контроль цен по эталону AMVGG (0.9.1) ========================== */

check('цены соответствуют эталону amvgg (Frost/Baseless)', () => {
  // amvgg: Frost Dragon 1.775 Baseless -> 1.0 Frost; Crystal Egg 0.0004 Baseless.
  assert.strictEqual(WFL.round6(crystalEgg.values.regular.fr), 0.0004, 'Crystal Egg = 0.0004 Baseless (amvgg) 0.9.41');
  assert.ok(Math.abs(crystalEgg.values.regular.fr * WFL.BASELESS_PER_FROST - 0.0004) < 1e-2,
    'Crystal Egg × 1.775 ≈ 0.0004 Baseless');
  assert.strictEqual(WFL.round6(ridePotion.values.regular.fr), 0.007, 'Ride-A-Pet Potion = 0.007 Baseless (0.9.41)');
});

check('в базе нет устаревшего дубликата «Ride Potion» (0.0158)', () => {
  assert.ok(!byName.has('Ride Potion'), 'дубликат удалён — канон это Ride-A-Pet Potion');
  assert.ok(ridePotion.values.regular.fr < 0.01, 'стоимость Ride Pot не раздута до 0.0158');
});

check('в режиме Ride Pot стоимость Ride Potion ровно 1', () => {
  // 0.9.41: formatModeValue принимает BASELESS и сам делает x143.
  assert.strictEqual(WFL.formatModeValue(ridePotion.values.regular.fr, 'ridepot'), '1');
});

check('18 × Crystal Egg за 1 × Ride Potion = LOSE (как на amvgg)', () => {
  const offer = [{ itemId: crystalEgg.id, variant: 'regular', potion: 'fr', qty: 18 }];
  const want = [{ itemId: ridePotion.id, variant: 'regular', potion: 'fr', qty: 1 }];
  const ev = WFL.evaluate(offer, want, index);
  // Отдаваемая сторона чуть дороже Ride Potion -> отдавать невыгодно.
  assert.ok(ev.give > ev.receive, `give ${ev.give} должен быть > receive ${ev.receive}`);
  assert.strictEqual(ev.verdict, 'LOSE', 'вердикт LOSE, а не BIG WIN');
  // Группа из 18 штук считается как 18 единиц, а не одна.
  assert.strictEqual(WFL.round6(ev.give), 0.0072, '18 x 0.0004 = 0.0072 Baseless');
  // На шкале Ride Pot: 1.03 против 1.00.
  const giveRide = WFL.formatModeValue(ev.give, 'ridepot');
  const wantRide = WFL.formatModeValue(ev.receive, 'ridepot');
  assert.strictEqual(wantRide, '1');
  assert.ok(parseFloat(giveRide) > 1, `отдаю ${giveRide} Ride Pot > 1.00`);
});

check('Fly-A-Pet Potion не завышен и не дублируется (0.9.2)', () => {
  const fly = byName.get('Fly-A-Pet Potion');
  assert.ok(fly, 'каноническая Fly-A-Pet Potion есть в базе');
  assert.ok(fly.values.regular.fr < 0.015,
    `Fly-A-Pet Potion = ${fly.values.regular.fr} Frost, ожидалось < 0.015`);
  assert.ok(Math.abs(fly.values.regular.fr - 0.013) < 0.001,
    `Fly-A-Pet Potion ≈ 0.013 Baseless (amvgg), получено ${fly.values.regular.fr}`);
  assert.ok(!byName.has('Fly Potion'), 'устаревший Fly Potion (0.0263) удалён');
  assert.ok(!byName.has('Ride Potion'), 'устаревший Ride Potion удалён');
});

check('короткие алиасы «Fly Potion» / «Ride Potion» ведут на канон', () => {
  const flyHits = WFL.searchItems(db.items, 'Fly Potion').map((item) => item.name);
  const rideHits = WFL.searchItems(db.items, 'Ride Potion').map((item) => item.name);
  assert.deepStrictEqual(flyHits.slice(0, 1), ['Fly-A-Pet Potion']);
  assert.deepStrictEqual(rideHits.slice(0, 1), ['Ride-A-Pet Potion']);
  const fly = byName.get('Fly-A-Pet Potion');
  assert.ok(fly.ruNames.some((tag) => tag.toLowerCase() === 'fly potion'), 'алиас записан в ruNames');
});

check('Baseless x1: Frost = Baseless / 1.8, Ride Pot = Baseless x143 (0.9.41)', () => {
  const egg = byName.get('Crystal Egg');
  const frost18 = WFL.formatModeValue(egg.values.regular.fr * 18, 'frost');
  const baseless18 = WFL.formatModeValue(egg.values.regular.fr * 18, 'baseless');
  assert.strictEqual(frost18, '0.004');
  assert.strictEqual(baseless18, '0.0072', '18 × Crystal Egg в Baseless = 0.0072');
  assert.notStrictEqual(frost18, baseless18, 'Baseless не совпадает с Frost');
  assert.strictEqual(WFL.modeValue(1.8, 'baseless', db), 1.8, 'Baseless не меняет значение');
  assert.strictEqual(WFL.formatModeValue(1.8, 'frost'), '1', 'Frost Dragon = 1.0 Frost');
  assert.strictEqual(WFL.formatModeValue(1.8, 'ridepot'), '257.4', 'Frost Dragon = 257.4 Ride Pot');
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
