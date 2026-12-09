'use strict';

// Tests for /api/values and the WFL trade calculator.

const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const valuesService = require('./valuesService');
const WFL = require('../client/renderer/wfl-core');

const PORT = 3108;
const URL = `http://localhost:${PORT}`;

function waitForServer(timeoutMs = 10000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(`${URL}/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return reject(new Error('server did not start'));
      setTimeout(tick, 250);
    };
    tick();
  });
}

function getJson(pathname) {
  return new Promise((resolve, reject) => {
    http.get(`${URL}${pathname}`, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

function testParser() {
  const records = [];
  for (let i = 0; i < 120; i += 1) {
    records.push({
      id: `id-${i}`,
      name: i === 0 ? 'Frost Dragon' : `Test Pet ${i}`,
      regularValue: '1.9',
      npRegularValue: '2.0',
      neonValue: '4.0',
      npNeonValue: '4.2',
      megaValue: '10.0',
      npMegaValue: '11.0',
      rValue: '1.9',
      fValue: '1.9',
      nrValue: '4.1',
      nfValue: '3.9',
      mrValue: '10.2',
      mfValue: '9.8',
      regularDemand: 'High'
    });
  }
  const flight = `18:["$","main",null,{"pets":${JSON.stringify(records)}}]`;
  const html = `<script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>`;
  const parsed = valuesService.parseAmvggHtml(html);
  assert.strictEqual(parsed.length, 120);
  assert.strictEqual(parsed[0].name, 'Frost Dragon');

  // 0.9.41: база хранит Baseless как есть (шкала amvgg.com). Пересчёт в
  // Ride Pot / Frost делает клиент (×143 и ÷1.8 — модуль 5558 бандла amvgg).
  const scaled = valuesService.buildValuesFromRecord(parsed[0], 1);
  assert.ok(scaled, 'buildValuesFromRecord must return buckets');
  assert.strictEqual(
    valuesService.buildValuesFromRecord({ name: 'Frost Dragon', category: 13, regularValue: '1.8' }, 1).regular.fr,
    1.8,
    'Frost Dragon = 1.8 Baseless (как на amvgg.com), без деления'
  );
  console.log('[test] amvgg parser + Baseless scale OK');
}

function testCategoryParsing() {
  const records = [
    { id: 'egg-1', name: 'Safari Egg', value: '1.55', demand: 'Medium' },
    { id: 'pot-1', name: 'Ride-A-Pet Potion', value: '0.007', demand: 'Medium' },
    { id: 'food-1', name: 'Chocolate', value: '0.02', demand: 'Low' },
    { id: 'gift-1', name: 'Golden Gift', value: '0.15', demand: 'Medium' }
  ];
  const flight = `1:["$","main",null,{"items":${JSON.stringify(records)}}]`;
  const html = `<script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>`;
  const parsed = valuesService.parseAmvggItemsHtml(html);
  assert.strictEqual(parsed.length, 4);
  assert.strictEqual(parsed[0].name, 'Safari Egg');

  const resolveFood = (name) => (/potion/i.test(name) ? 'potion' : 'food');
  const eggs = valuesService.convertListItems([records[0]], 'egg', new Map());
  assert.strictEqual(eggs[0].category, 'egg');
  assert.strictEqual(eggs[0].values.regular.fr, 1.55, 'яйца уже Baseless — без деления');
  assert.strictEqual(eggs[0].values.mega.noPot, 1.55);

  const food = valuesService.convertListItems(records.slice(1, 3), 'food', new Map(), resolveFood);
  assert.deepStrictEqual(food.map((item) => item.category), ['potion', 'food']);
  assert.strictEqual(food[0].values.regular.fr, 0.007, 'Ride-A-Pet Potion = 0.007 Baseless');

  const gifts = valuesService.convertListItems([records[3]], 'gift', new Map());
  assert.strictEqual(gifts[0].category, 'gift');

  const merged = valuesService.mergeCategoryItems([{ name: 'Golden Gift', values: {} }], gifts);
  assert.strictEqual(merged.length, 1, 'duplicate names must not be merged twice');
  const previous = valuesService.previousCategoryItems(
    [{ name: 'Chocolate', category: 'food' }, { name: 'Heart Potion', category: 'potion' }, { name: 'Cow', category: 'pet' }],
    { category: 'food' }
  );
  assert.strictEqual(previous.length, 2, 'food fallback must keep food and potion items only');
  console.log('[test] amvgg eggs/food/gifts parser + categories OK');
}

function testCoreMath() {
  const items = [
    { id: 'turtle', name: 'Turtle', category: 'pet', values: { regular: { noPot: 8, r: 8.5, f: 8.8, fr: 9 }, neon: { noPot: 18, r: 19, f: 20, fr: 21 }, mega: { noPot: 50, r: 52, f: 54, fr: 56 } } },
    { id: 'unicorn', name: 'Unicorn', category: 'pet', values: { regular: { noPot: 6, r: 6.5, f: 7, fr: 7.5 }, neon: { noPot: 15, r: 16, f: 17, fr: 18 }, mega: { noPot: 40, r: 42, f: 44, fr: 46 } } },
    { id: 'ride-potion', name: 'Ride Potion', category: 'item', values: { regular: { noPot: 1.5, r: 1.5, f: 1.5, fr: 1.5 } } }
  ];
  const index = new Map(items.map((item) => [item.id, item]));

  assert.strictEqual(WFL.itemValue(items[0], 'neon', 'fr'), 21);
  assert.strictEqual(WFL.itemValue(items[0], 'unknown', 'unknown'), 9);
  assert.strictEqual(WFL.itemValue(items[2], 'mega', 'noPot'), 1.5);

  const fair = WFL.evaluate([
    { itemId: 'turtle', variant: 'regular', potion: 'fr' },
    { itemId: 'ride-potion', variant: 'regular', potion: 'fr' }
  ], [
    { itemId: 'unicorn', variant: 'neon', potion: 'fr' }
  ], index);
  assert.strictEqual(fair.give, 10.5);
  assert.strictEqual(fair.receive, 18);
  assert.strictEqual(fair.diff, 7.5);
  assert.ok(Math.abs(fair.diffPercent - 41.6667) < 0.0001);
  assert.strictEqual(fair.verdict, 'BIG WIN');

  assert.strictEqual(WFL.formatValue(0.0901), '0.0901');
  assert.strictEqual(WFL.formatValue(1.25), '1.25');
  assert.strictEqual(WFL.formatValue(0.005), '0.005');
  assert.strictEqual(WFL.formatValue(1), '1');
  assert.strictEqual(WFL.formatValue(0), '0');

  // Five-step AMVGG verdict: FAIR ±2%, WIN/LOSE up to ±15%, BIG beyond.
  assert.strictEqual(WFL.verdictFor(0), 'FAIR');
  assert.strictEqual(WFL.verdictFor(1.99), 'FAIR');
  assert.strictEqual(WFL.verdictFor(2), 'FAIR');
  assert.strictEqual(WFL.verdictFor(2.01), 'WIN');
  assert.strictEqual(WFL.verdictFor(15), 'WIN');
  assert.strictEqual(WFL.verdictFor(15.01), 'BIG WIN');
  assert.strictEqual(WFL.verdictFor(-1.99), 'FAIR');
  assert.strictEqual(WFL.verdictFor(-2), 'FAIR');
  assert.strictEqual(WFL.verdictFor(-2.01), 'LOSE');
  assert.strictEqual(WFL.verdictFor(-15), 'LOSE');
  assert.strictEqual(WFL.verdictFor(-15.01), 'BIG LOSE');
  assert.strictEqual(WFL.diffPercentFor(0, 0), 0);

  // 0.9.12: без служебного префикса «WFL:», без скобок, стрелка «→».
  const message = WFL.buildTradeMessage(
    ['FR Turtle'],
    ['NFR Unicorn', 'R Potion']
  );
  assert.strictEqual(
    message,
    'Отдаю FR Turtle → Мне дают NFR Unicorn + R Potion'
  );
  assert.ok(!/^WFL:/.test(message), '0.9.12: префикс «WFL:» больше не добавляется');
  assert.ok(!/Оценка|как вам трейд/.test(message), 'в сообщении нет оценочного хвоста');
  assert.ok(!/[\[\]]/.test(message), 'в сообщении нет квадратных скобок');
  assert.ok(!/->/.test(message), 'нет ASCII-стрелки');

  const long = WFL.buildTradeMessage(
    Array.from({ length: 8 }, (_, i) => `FR Very Long Pet Name ${i}`),
    Array.from({ length: 8 }, (_, i) => `MFR Another Long Pet ${i}`),
    'WIN'
  );
  assert.ok(long.length <= WFL.MAX_MESSAGE_LENGTH, `message too long: ${long.length}`);

  console.log('[test] WFL math + thresholds + message OK');
}

function testBuiltInSearch() {
  const payload = valuesService.getBuiltInValues();
  assert.strictEqual(payload.items.length, 100, 'built-in fallback must contain exactly 100 items');

  const required = ['Shadow Dragon', 'Bat Dragon', 'Giraffe', 'Frost Dragon', 'Owl', 'Parrot', 'Evil Unicorn', 'Crow', 'Turtle', 'Kangaroo', 'Cow', 'Arctic Reindeer', 'Strawberry Shortcake Bat Dragon', 'Chocolate Chip Bat Dragon', 'Unicorn'];
  const names = new Set(payload.items.map((item) => item.name));
  for (const name of required) assert.ok(names.has(name), `missing built-in item: ${name}`);

  const byName = new Map(payload.items.map((item) => [item.name, item]));
  for (const name of required) {
    const item = byName.get(name);
    assert.ok(item.ruNames.length > 0, `${name} must have Russian synonyms`);
    for (const variant of WFL.VARIANTS) {
      assert.ok(item.values[variant], `${name} is missing ${variant} values`);
      for (const potion of WFL.POTIONS) {
        assert.ok(Number.isFinite(item.values[variant][potion]), `${name} ${variant}/${potion} is invalid`);
      }
    }
  }

  // Built-in fallback — старая Frost-шкала (Frost Dragon = 1.0); живая база
  // amvgg.com хранит Baseless и проверяется в testAmvggReference().
  assert.strictEqual(byName.get('Frost Dragon').values.regular.fr, 1);
  assert.ok(Math.abs(byName.get('Turtle').values.regular.fr - 0.0901) < 0.0001,
    'built-in Turtle must match AMVGG Frost scale (0.0901)');

  const cow = WFL.searchItems(payload.items, 'ков');
  assert.ok(cow.some((item) => item.name === 'Cow'), 'RU search "ков" must find Cow');
  const turtleRu = WFL.searchItems(payload.items, 'череп');
  assert.ok(turtleRu.some((item) => item.name === 'Turtle'), 'RU search "череп" must find Turtle');
  const turtleEn = WFL.searchItems(payload.items, 'turt');
  assert.ok(turtleEn.some((item) => item.name === 'Turtle'), 'EN search "turt" must find Turtle');
  const frostRu = WFL.searchItems(payload.items, 'ледяной дракон');
  assert.ok(frostRu.some((item) => item.name === 'Frost Dragon'), 'RU search must find Frost Dragon');
  const potionRu = WFL.searchItems(payload.items, 'райд зелье');
  assert.ok(potionRu.some((item) => item.name === 'Ride Potion'), 'RU search must find Ride Potion');

  console.log(`[test] built-in DB: ${payload.items.length} items, RU/EN search OK`);
}

/**
 * 0.7.7: автогенерация ruNames для ВСЕЙ базы (не только топ-100).
 * Проверяем реальный файл adoptme-values.json и поведение поиска WFL.
 */
function testGeneratedRuNames() {
  const ru = require('./ruNames');
  const payload = valuesService.getValues();
  assert.ok(Array.isArray(payload.items) && payload.items.length >= 900, 'live DB must hold 900+ items');

  const missing = payload.items.filter((item) => !Array.isArray(item.ruNames) || item.ruNames.length === 0);
  assert.strictEqual(missing.length, 0, `every item needs ruNames, missing: ${missing.slice(0, 5).map((i) => i.name).join(', ')}`);

  // Словарь действительно большой и содержит требуемые слова.
  const dictSize = Object.keys(ru.GAME_WORDS).length;
  assert.ok(dictSize >= 80, `dictionary must have 80+ entries, got ${dictSize}`);
  for (const token of ['egg', 'crystal', 'potion', 'ride', 'fly', 'dragon', 'bat', 'shadow', 'frost', 'box', 'gift', 'diamond', 'golden', 'royal', 'retired', 'pet', 'unicorn', 'griffin', 'panda', 'cow', 'turtle']) {
    assert.ok(ru.GAME_WORDS[token], `dictionary is missing "${token}"`);
  }

  // Транслитерация: смысл и звучание.
  const crystal = ru.generateRuNames('Crystal Egg');
  assert.ok(crystal.includes('кристальное яйцо'), 'meaning tag missing');
  assert.ok(crystal.includes('кристал эгг') || crystal.includes('кристал егг'), 'transliteration tag missing');

  const crystalItem = payload.items.find((item) => item.name === 'Crystal Egg');
  assert.ok(crystalItem, 'Crystal Egg must exist in the live DB');
  assert.strictEqual(crystalItem.category, 'egg');

  for (const query of ['кристал', 'яйцо', 'кристальное', 'кристал эгг', 'эгг']) {
    const hits = WFL.searchItems(payload.items, query, 400).map((item) => item.name);
    assert.ok(hits.includes('Crystal Egg'), `query "${query}" must find Crystal Egg, got: ${hits.slice(0, 6).join(', ')}`);
  }

  const ridePotion = payload.items.find((item) => item.name === 'Ride-A-Pet Potion');
  assert.ok(ridePotion, 'Ride-A-Pet Potion must exist in the live DB');
  for (const query of ['райд', 'зелье', 'райд зелье', 'поушен']) {
    const hits = WFL.searchItems(payload.items, query, 400).map((item) => item.name);
    assert.ok(hits.includes('Ride-A-Pet Potion'), `query "${query}" must find Ride-A-Pet Potion, got: ${hits.slice(0, 6).join(', ')}`);
  }

  // Подарки и зелья тоже ищутся по-русски (это были «невидимые» категории).
  const giftHits = WFL.searchItems(payload.items, 'подарок', 400).map((item) => item.category);
  assert.ok(giftHits.includes('gift'), 'RU "подарок" must return gift items');

  // Ручные теги топ-100 не потеряны.
  const cow = payload.items.find((item) => item.name === 'Cow');
  assert.ok(cow.ruNames.includes('корова'), 'manual Cow tag must survive');
  assert.ok(WFL.searchItems(payload.items, 'ков', 10).some((item) => item.name === 'Cow'));

  // applyRuNames идемпотентен — повторный прогон ничего не меняет.
  const once = ru.applyRuNames(payload);
  const twice = ru.applyRuNames(once.payload);
  assert.strictEqual(twice.changed, 0, 'applyRuNames must be idempotent');

  // Каждый ruName — нормализован (нижний регистр, без «ё»), без дублей.
  for (const item of payload.items) {
    const set = new Set(item.ruNames);
    assert.strictEqual(set.size, item.ruNames.length, `duplicate ruNames on ${item.name}`);
    for (const tag of item.ruNames) {
      assert.strictEqual(tag, tag.toLowerCase(), `tag not lowercase on ${item.name}: ${tag}`);
      assert.ok(!tag.includes('ё'), `tag must use "е" not "ё" on ${item.name}: ${tag}`);
    }
  }

  console.log(`[test] generated RU names: ${payload.items.length} items, dictionary ${dictSize} words, RU/EN search OK`);
}

async function testApi() {
  const payload = await getJson('/api/values');
  assert.ok(Array.isArray(payload.items) && payload.items.length >= 100);
  assert.ok(payload.updatedAt);
  assert.ok(payload.source);

  const cow = payload.items.find((item) => item.name === 'Cow');
  assert.ok(cow);
  assert.ok(cow.ruNames.includes('корова'));
  assert.ok(cow.values.regular.fr > 0);
  const turtle = payload.items.find((item) => item.name === 'Turtle');
  assert.ok(turtle, 'API must expose Turtle');
  // amvgg: Turtle regularValue 0.165 (FR), npRegularValue 0.1525 (No Pot).
  assert.ok(Math.abs(turtle.values.regular.fr - 0.165) < 0.0001,
    `Turtle regular FR (Baseless) must be 0.165, got ${turtle.values.regular.fr}`);
  assert.strictEqual(turtle.values.regular.noPot, 0.1525);
  assert.ok(String(payload.scale).includes('Baseless'), `unexpected scale: ${payload.scale}`);
  // 0.9.2: устаревшие «Ride Potion»/«Fly Potion» удалены — их место заняли канонические карточки.
  assert.ok(!payload.items.some((item) => item.name === 'Ride Potion'), 'API must not expose stale Ride Potion');
  assert.ok(!payload.items.some((item) => item.name === 'Fly Potion'), 'API must not expose stale Fly Potion');
  assert.ok(payload.items.some((item) => item.name === 'Ride-A-Pet Potion'), 'API must expose Ride-A-Pet Potion');
  assert.ok(payload.items.some((item) => item.name === 'Fly-A-Pet Potion'), 'API must expose Fly-A-Pet Potion');
  const flyPotion = payload.items.find((item) => item.name === 'Fly-A-Pet Potion');
  assert.ok(flyPotion.values.regular.fr < 0.015,
    `Fly-A-Pet Potion must be < 0.015 Frost, got ${flyPotion.values.regular.fr}`);

  for (const name of ['Ride-A-Pet Potion', 'Fly-A-Pet Potion', 'Safari Egg', 'Golden Gift', 'Water Walking Potion']) {
    const item = payload.items.find((candidate) => candidate.name === name);
    assert.ok(item, `API must expose ${name}`);
    assert.ok(item.values.regular.fr > 0, `${name} must have a positive Frost-scale value`);
  }

  const categories = payload.categories || {};
  assert.ok(categories.pet >= 100, `pet category missing: ${JSON.stringify(categories)}`);
  assert.ok(categories.egg >= 20, `egg category missing: ${JSON.stringify(categories)}`);
  assert.ok(categories.food >= 10, `food category missing: ${JSON.stringify(categories)}`);
  assert.ok(categories.potion >= 5, `potion category missing: ${JSON.stringify(categories)}`);
  assert.ok(categories.gift >= 10, `gift category missing: ${JSON.stringify(categories)}`);
  const safari = payload.items.find((item) => item.name === 'Safari Egg');
  assert.strictEqual(safari.category, 'egg');
  const ridePow = payload.items.find((item) => item.name === 'Ride-A-Pet Potion');
  assert.strictEqual(ridePow.category, 'potion');

  const response = await getJson('/health');
  assert.strictEqual(response.ok, true);
  console.log(`[test] GET /api/values: ${payload.items.length} items OK`);
}

async function main() {
  testParser();
  testCategoryParsing();
  testCoreMath();
  testBuiltInSearch();

  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: require('os').tmpdir() + `\\voxly-values-referrals-${process.pid}.json`,
      VALUES_DISABLE_REMOTE: '1',
      MODERATION_FILE: require('os').tmpdir() + `\\voxly-values-moderation-${process.pid}.json`
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });

  try {
    testGeneratedRuNames();
    testAmvggReference();
    testExtraCategories();
    await waitForServer();
    await testApi();
    console.log('[test] ALL VALUES TESTS PASSED');
  } catch (err) {
    console.error('[test] FAILED:', err.message);
    console.error('[test] server output:\n' + output);
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
  }
}

// 0.9.41: контрольный эталон — константы и формулы из бандла amvgg.com
// (модули 5558 и 134), сверенные с живыми значениями сайта 2026-12-04.
function testAmvggReference() {
  assert.strictEqual(valuesService.BASELESS_PER_FROST, 1.8, 'Frost Dragon = 1.8 Baseless (amvgg)');
  assert.strictEqual(valuesService.BASELESS_RIDE_POTION, 0.007, 'Ride-A-Pet Potion = 0.007 Baseless');

  const payload = valuesService.getValues();
  const items = payload.items;
  assert.ok(!items.some((item) => item && item.name === 'Ride Potion'),
    'в базе нет дубликата Ride Potion (0.0158)');
  const ride = items.find((item) => item && item.name === 'Ride-A-Pet Potion');
  const egg = items.find((item) => item && item.name === 'Crystal Egg');
  assert.ok(ride && egg, 'Ride-A-Pet Potion и Crystal Egg присутствуют');
  assert.strictEqual(ride.values.regular.fr, 0.007, 'Ride-A-Pet Potion хранится как 0.007 Baseless');

  const expect = [
    ['Mini Pig', 'r', 0.27],
    ['Pelican', 'noPot', 0.175],
    ['Cow', 'noPot', 0.2175],
    ['Kookaburra', 'noPot', 0.014],
    ['Sushi Penguin', 'noPot', 0.0064]
  ];
  // 0.9.65: amvgg периодически уточняет значения (Mini Pig [R] 0.27 → 0.274).
  // Сверяем с эталоном с допуском: парсер/масштаб ломаются на порядки, а не
  // на 1–2 %, поэтому регрессию это по-прежнему ловит, но тест не краснеет
  // из-за очередного апдейта чужого сайта.
  const closeEnough = (actual, expected) => {
    const tolerance = Math.max(0.002, Math.abs(expected) * 0.08);
    return Math.abs(actual - expected) <= tolerance;
  };
  for (const [name, key, value] of expect) {
    const item = items.find((entry) => entry && entry.name === name);
    assert.ok(item, `${name} есть в базе`);
    const actual = item.values.regular[key];
    assert.ok(closeEnough(actual, value),
      `${name}.${key} ≈ ${value} Baseless (amvgg), получено ${actual}`);
  }

  const miniPig = items.find((entry) => entry && entry.name === 'Mini Pig');
  assert.ok(closeEnough(miniPig.values.regular.r, 0.27),
    `Mini Pig [R] ≈ 0.27 Baseless (amvgg), получено ${miniPig.values.regular.r}`);
  assert.ok(closeEnough(miniPig.values.regular.fr, 0.275),
    `Mini Pig [FR] ≈ 0.275 Baseless (amvgg), получено ${miniPig.values.regular.fr}`);
  // Формула проверяется на эталонных числах, а не на живом кэше amvgg.
  assert.strictEqual(WFL.formatModeValue(0.27, 'ridepot'), '38.6',
    'Mini Pig [R] в Ride Pot = 38.6 (как на amvgg.com)');
  assert.strictEqual(WFL.formatModeValue(0.275, 'ridepot'), '39.35',
    'Mini Pig [FR] в Ride Pot = 39.35 (0.275 × 143 = 39.325, шаг 0.05)');
  assert.strictEqual(WFL.formatModeValue(0.007, 'ridepot'), '1', 'Ride-A-Pet Potion в Ride Pot = 1');
  assert.strictEqual(WFL.formatModeValue(1.8, 'frost'), '1', 'Frost Dragon = 1.0 Frost');
  assert.strictEqual(WFL.formatModeValue(1.8, 'ridepot'), '257.4', 'Frost Dragon = 257.4 Ride Pot');

  const index = new Map(items.map((item) => [item.id, item]));
  const ev = WFL.evaluate(
    [{ itemId: egg.id, variant: 'regular', potion: 'fr', qty: 18 }],
    [{ itemId: ride.id, variant: 'regular', potion: 'fr', qty: 1 }],
    index
  );
  assert.ok(ev.give > ev.receive, `18× Egg (${ev.give}) должен быть дороже Ride Pot (${ev.receive})`);
  assert.strictEqual(ev.verdict, 'LOSE', 'вердикт LOSE');
  assert.strictEqual(WFL.round6(ev.give), 0.0072, '18 × 0.0004 = 0.0072 Baseless');
  console.log('[test] amvgg reference OK (Baseless x143 / 1.8, Mini Pig [R] ≈ 38.6 Ride Pot)');
}


/**
 * 0.9.44: amvgg публикует ещё шесть страниц (petwear, strollers, vehicles,
 * toys, stickers, houses) с плоской формой {id,name,value}. Они идут в базу
 * без коэффициентов категорий, поэтому проверяем и значения, и отсутствие
 * дублей id во всём объединённом наборе.
 */
function testExtraCategories() {
  const values = require('./valuesService').getValues();
  const items = values.items || [];
  const byName = (n) => items.find((i) => i.name === n);

  const expectedCats = ['egg', 'petwear', 'stroller', 'vehicle', 'toy', 'sticker', 'house', 'food', 'potion', 'gift', 'pet'];
  const present = new Set(items.map((i) => i.category));
  for (const c of expectedCats) assert.ok(present.has(c), `категория ${c} есть в базе`);

  const candyCannon = byName('Candy Cannon');
  assert.ok(candyCannon, 'Candy Cannon есть в базе (страница toys)');
  assert.strictEqual(candyCannon.category, 'toy', 'Candy Cannon — категория toy');
  assert.strictEqual(WFL.formatModeValue(candyCannon.values.regular.fr, 'baseless'), '1.3', 'Candy Cannon = 1.3 Baseless');
  assert.strictEqual(WFL.formatModeValue(candyCannon.values.regular.fr, 'ridepot'), '185.9', 'Candy Cannon = 185.9 Ride Pot');

  const rattle = byName('Rainbow Rattle');
  assert.ok(rattle, 'Rainbow Rattle есть в базе');
  assert.strictEqual(WFL.formatModeValue(rattle.values.regular.fr, 'baseless'), '11.75', 'Rainbow Rattle = 11.75 Baseless');

  const panda = byName('Panda Cap');
  assert.ok(panda, 'Panda Cap есть в базе (страница petwear)');
  assert.strictEqual(WFL.formatModeValue(panda.values.regular.fr, 'ridepot'), '1215.5', 'Panda Cap = 1215.5 Ride Pot');

  // Нет дублей id во всей объединённой базе.
  const ids = new Set();
  const dupes = [];
  for (const item of items) {
    if (ids.has(item.id)) dupes.push(item.id);
    ids.add(item.id);
  }
  assert.deepStrictEqual(dupes, [], 'дублей id нет');
  assert.strictEqual(items.length, ids.size, 'число предметов = число уникальных id');

  const svc = require('./valuesService');
  assert.strictEqual(svc.AMVGG_EXTRA_PAGES.length, 9, '9 доп. страниц amvgg (было 3)');
  console.log(`[test] extra categories OK (${items.length} items, ${present.size} categories, Candy Cannon = 185.9 RP)`);
}

main();