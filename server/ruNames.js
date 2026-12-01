'use strict';

/**
 * Автоматическая генерация русских поисковых тегов (ruNames) для базы Adopt Me.
 *
 * Зачем: ручные ruNames были только у топ-100 предметов, поэтому «Crystal Egg»,
 * зелья, подарки и новые петы из базы на 946 предметов не находились по
 * русскому запросу. Модуль строит теги из двух источников:
 *
 *   1. перевод токенов названия по словарю GAME_WORDS (мягкие варианты через '/');
 *   2. транслитерация всего названия (и каждого слова), чтобы искать «на слух».
 *
 * Пример: generateRuNames('Crystal Egg')
 *   -> ['кристальное яйцо', 'кристалл яйцо', 'кристальное', 'кристалл',
 *       'яйцо', 'кристал эгг', 'кристал эг', 'кристал', 'эгг']
 *
 * Модуль не зависит от Electron и от сети — чистые функции, поэтому его же
 * использует тест и пересборка базы.
 */

// Словарь Adopt Me!: ключ — английский токен (или фраза) в нижнем регистре,
// значение — варианты перевода, разделённые ' / '. Первый вариант — основной.
const GAME_WORDS = {
  // --- категории и служебные слова ---
  egg: 'яйцо / эгг',
  eggs: 'яйца / эггс',
  pet: 'пет / питомец',
  pets: 'петы / питомцы',
  potion: 'зелье / поушен',
  potions: 'зелья / зелье',
  gift: 'подарок / гифт',
  gifts: 'подарки / гифты',
  box: 'коробка / бокс',
  pack: 'набор / пак',
  bundle: 'набор / бандл',
  food: 'еда / корм',
  toy: 'игрушка / той',
  vehicle: 'транспорт / машина',
  stroller: 'коляска',
  sticker: 'стикер / наклейка',

  // --- популярные петы ---
  dragon: 'дракон / дрэгон',
  dragons: 'драконы / драконы',
  unicorn: 'единорог / юникорн',
  griffin: 'грифон / гриффин',
  cat: 'кот / кошка',
  cats: 'коты / кошки',
  dog: 'собака / пёс',
  dogs: 'собаки / псы',
  puppy: 'щенок',
  cow: 'корова / ков',
  cows: 'коровы / ковы',
  bull: 'бык',
  pig: 'свинья / хрюша',
  bunny: 'кролик / зайчик',
  rabbit: 'кролик / заяц',
  hare: 'заяц',
  frog: 'лягушка',
  turtle: 'черепаха / тертл',
  tortoise: 'черепаха',
  owl: 'сова / оул',
  parrot: 'попугай',
  crow: 'ворон / ворона',
  bat: 'летучая мышь / бэт',
  bear: 'медведь / беар',
  panda: 'панда',
  monkey: 'обезьяна / манки',
  gorilla: 'горилла',
  giraffe: 'жираф',
  elephant: 'слон',
  horse: 'лошадь / конь',
  pony: 'пони',
  reindeer: 'олень',
  deer: 'олень',
  fox: 'лиса / лис',
  wolf: 'волк',
  lion: 'лев',
  tiger: 'тигр',
  zebra: 'зебра',
  penguin: 'пингвин',
  seal: 'тюлень',
  walrus: 'морж',
  flamingo: 'фламинго',
  peacock: 'павлин',
  chicken: 'курица',
  duck: 'утка',
  goose: 'гусь',
  lizard: 'ящерица',
  snake: 'змея',
  spider: 'паук',
  scorpion: 'скорпион',
  crab: 'краб',
  shark: 'акула',
  whale: 'кит',
  dolphin: 'дельфин',
  octopus: 'осьминог',
  goat: 'коза',
  sheep: 'овца',
  llama: 'лама',
  alpaca: 'альпака',
  koala: 'коала',
  sloth: 'ленивец',
  hedgehog: 'ёжик / ежик',
  squirrel: 'белка',
  raccoon: 'енот',
  skunk: 'скунс',
  meerkat: 'сурикат',
  otter: 'выдра',
  beaver: 'бобр',
  hamster: 'хомяк',
  mouse: 'мышь',
  rat: 'крыса',
  mole: 'крот',
  badger: 'барсук',
  weasel: 'ласка',
  ferret: 'хорёк',
  ram: 'баран',
  lamb: 'ягнёнок',
  calf: 'телёнок',
  chick: 'цыплёнок',
  dragonfly: 'стрекоза',
  butterfly: 'бабочка',
  bee: 'пчела',
  worm: 'червяк',
  snail: 'улитка',

  // --- магические/редкие существа ---
  evil: 'злой / ивел',
  shadow: 'шэдоу / теневой',
  frost: 'фрост / ледяной',
  ice: 'лёд / айс',
  snow: 'снег / сноу',
  crystal: 'кристальное / кристалл',
  diamond: 'алмазный / даймонд',
  amethyst: 'аметист',
  sapphire: 'сапфир',
  ruby: 'рубин',
  emerald: 'изумруд',
  golden: 'золотой / голден',
  gold: 'золото / голд',
  silver: 'серебряный / силвер',
  bronze: 'бронзовый',
  royal: 'королевский / роял',
  king: 'король / кинг',
  queen: 'королева / квин',
  prince: 'принц',
  princess: 'принцесса',
  guardian: 'страж / гардиан',
  knight: 'рыцарь',
  wizard: 'волшебник / визард',
  witch: 'ведьма',
  ghost: 'призрак / гост',
  zombie: 'зомби',
  skeleton: 'скелет',
  demon: 'демон',
  angel: 'ангел',
  devil: 'дьявол',
  spirit: 'дух / спирит',
  phantom: 'фантом',
  mystic: 'мистический',
  magic: 'магический / мэджик',
  enchanted: 'зачарованный',
  glowing: 'светящийся / глоу',
  neon: 'неон',
  mega: 'мега',
  aurora: 'аврора',
  celestial: 'небесный',
  cosmic: 'космический',
  galaxy: 'галактика / гэлакси',
  star: 'звезда / стар',
  moon: 'луна / мун',
  sun: 'солнце / сан',
  eclipse: 'затмение',
  comet: 'комета',
  meteor: 'метеорит',

  // --- прилагательные/состояния ---
  retired: 'устаревшее / ретайред',
  reborn: 'перерождённый',
  ancient: 'древний',
  legend: 'легенда / ледженд',
  legendary: 'легендарный',
  mythic: 'мифический',
  rare: 'редкий / рэр',
  ultra: 'ультра',
  special: 'особый / спешл',
  exclusive: 'эксклюзивный',
  limited: 'лимитированный',
  event: 'ивент / событие',
  christmas: 'рождество / крисмас',
  halloween: 'хэллоуин',
  easter: 'пасха / истер',
  spring: 'весна / спринг',
  summer: 'лето / саммер',
  autumn: 'осень',
  fall: 'осень',
  winter: 'зима / винтер',
  holiday: 'праздник / холидей',
  birthday: 'день рождения',
  anniversary: 'годовщина',

  // --- зелья/бустеры ---
  ride: 'райд / езда',
  fly: 'флай / полёт',
  riding: 'езда / райдинг',
  flying: 'полёт / флайинг',
  age: 'возраст / эйдж',
  up: 'ап / прокачка',
  ageup: 'возраст / прокачка',
  buck: 'бакс / баксy',
  bucks: 'баксы / баки',
  candy: 'конфета / кэнди',
  cookie: 'печенье / куки',
  pizza: 'пицца',
  cupcake: 'кекс / капкейк',
  cake: 'торт / кейк',
  donut: 'пончик / донат',
  burger: 'бургер',
  hotdog: 'хот-дог',
  sandwich: 'бутерброд',
  fries: 'фри / картошка',

  // --- цвета и окрасы ---
  black: 'чёрный / блэк',
  white: 'белый / вайт',
  red: 'красный / ред',
  blue: 'синий / блю',
  green: 'зелёный / грин',
  yellow: 'жёлтый / еллоу',
  orange: 'оранжевый',
  purple: 'фиолетовый / пёрпл',
  pink: 'розовый / пинк',
  brown: 'коричневый / браун',
  gray: 'серый / грэй',
  grey: 'серый / грэй',
  rainbow: 'радужный / рэйнбоу',
  strawberry: 'клубничный / страубери',
  chocolate: 'шоколадный / чоколейт',
  chip: 'чип / кусок',
  lemonade: 'лимонад',
  lemon: 'лимон',
  lime: 'лайм',
  mint: 'мятный / минт',
  honey: 'медовый / хани',
  cotton: 'хлопковый / коттон',
  candyfloss: 'сахарная вата',
  fluffy: 'пушистый',
  tiny: 'крошечный',
  mini: 'мини',
  giant: 'гигантский',
  small: 'маленький',
  big: 'большой',

  // --- прочее из базы ---
  shortcake: 'коржик / шорткейк',
  rice: 'рис',
  wheat: 'пшеница',
  carrot: 'морковь',
  apple: 'яблоко',
  banana: 'банан',
  pumpkin: 'тыква',
  seed: 'семечко',
  seeds: 'семена',
  bone: 'кость',
  milk: 'молоко',
  water: 'вода',
  fish: 'рыба',
  meat: 'мясо',
  corn: 'кукуруза',
  berry: 'ягода',
  cherry: 'вишня',
  grape: 'виноград',
  peach: 'персик',
  melon: 'дыня',
  mango: 'манго',
  coconut: 'кокос',
  pineapple: 'ананас'
};

// Составные названия: переводятся как одна фраза ДО поштучной токенизации.
// Порядок важен — длинные фразы выше коротких.
const COMPOUNDS = [
  ['hot dog', 'хот-дог / хот дог'],
  ['hotdog', 'хот-дог / хот дог'],
  ['age-up', 'возраст / прокачка'],
  ['age up', 'возраст / прокачка'],
  ['ice cream', 'мороженое / айс крим'],
  ['snow cone', 'снежный конус'],
  ['candy floss', 'сахарная вата'],
  ['cotton candy', 'сахарная вата / коттон кэнди'],
  ['sugar glider', 'сахарный поссум'],
  ['sea turtle', 'морская черепаха'],
  ['space whale', 'космический кит'],
  ['ride-a-pet', 'райд'],
  ['fly-a-pet', 'флай']
];

// Служебные токены, которые не дают отдельного тега (артикли, союзы, «of»).
const STOP_TOKENS = new Set(['of', 'the', 'a', 'an', 'and', 'in', 'on', 'for', 'to']);

// Таблица транслитерации (ГОСТ-подобная, читаемая игроком).
const TRANSLIT = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и',
  j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р',
  s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з'
};

// Сочетания, которые транслитерация должна читать как одно (иначе «Shadow» -> «схадоу»).
const TRANSLIT_PAIRS = [
  ['sh', 'ш'], ['ch', 'ч'], ['th', 'т'], ['ph', 'ф'], ['kh', 'х'],
  ['zh', 'ж'], ['ya', 'я'], ['yu', 'ю'], ['yo', 'ё'], ['oo', 'у'],
  ['ee', 'и'], ['ai', 'ай'], ['ay', 'эй'], ['ey', 'эй'], ['oa', 'оу'],
  ['ck', 'к'], ['qu', 'кв'], ['ng', 'нг']
];

/** Транслитерация одного английского слова в русское написание. */
function transliterateWord(word) {
  const src = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!src) return '';
  let out = '';
  let i = 0;
  while (i < src.length) {
    const pair = src.slice(i, i + 2);
    const matched = TRANSLIT_PAIRS.find(([en]) => en === pair);
    if (matched) {
      out += matched[1];
      i += 2;
      continue;
    }
    const ch = src[i];
    // «Egg» -> «эгг», а не «егг»: начальная e перед согласной читается как «э».
    if (ch === 'e' && i === 0 && /[bcdfghjklmnpqrstvwxz]/.test(src[1] || '')) {
      out += 'э';
      i += 1;
      continue;
    }
    out += TRANSLIT[ch] || '';
    i += 1;
  }
  return out;
}

/** Транслитерация целой фразы: каждое слово отдельно, слова через пробел. */
function transliterate(text) {
  return String(text || '')
    .split(/[^a-zA-Z]+/)
    .filter(Boolean)
    .map(transliterateWord)
    .filter(Boolean)
    .join(' ');
}

/** Разбивает значение словаря на чистые варианты. */
function variantsOf(value) {
  return String(value || '')
    .split('/')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Токенизация названия: «Ride-A-Pet Potion» -> ['ride','pet','potion'].
 * Токены, которых нет в словаре и которые короче 2 символов, отбрасываются
 * только при построения фразы, но сохраняются в транслитерации.
 */
function tokenize(name) {
  return String(name || '')
    .replace(/['’]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token && !STOP_TOKENS.has(token));
}

/** Перевод одного токена: массив вариантов или пустой массив. */
function translateToken(token) {
  const key = String(token || '').toLowerCase();
  const raw = GAME_WORDS[key];
  if (!raw) return [];
  return variantsOf(raw);
}

/**
 * Разбивает название на сегменты с учётом составных фраз:
 * «Hot Dog Stand» -> [['хот-дог','хот дог'], ['стенд']].
 * Возвращает массив массивов вариантов (пустой массив = слова нет в словаре).
 */
function segmentVariants(lowerName, tokens) {
  const segments = [];
  const consumed = new Set();
  let cursor = 0;

  for (const [en, ru] of COMPOUNDS) {
    if (!lowerName.includes(en)) continue;
    const at = lowerName.indexOf(en, 0);
    // Составная фраза должна начинаться там, где ещё ничего не занято.
    if (at < cursor) continue;
    let overlaps = false;
    const words = en.split(/[^a-z]+/).filter(Boolean);
    for (const word of words) {
      if (consumed.has(word)) overlaps = true;
    }
    if (overlaps) continue;
    words.forEach((word) => consumed.add(word));
    segments.push({ at, variants: variantsOf(ru) });
    cursor = at + en.length;
  }

  for (const token of tokens) {
    if (consumed.has(token)) continue;
    segments.push({ at: lowerName.indexOf(token), variants: translateToken(token) });
  }

  segments.sort((a, b) => a.at - b.at);
  return segments.map((segment) => segment.variants);
}

/**
 * Главная функция: строит ruNames в порядке приоритета:
 *   1. смысловая фраза (основные переводы всех слов);
 *   2. альтернативные смысловые фразы (по вариантам словаря, максимум 3);
 *   3. каждое переведённое слово отдельно;
 *   4. транслитерация всей фразы;
 *   5. транслитерация отдельных слов.
 *
 * Например, «Crystal Egg» -> «кристальное яйцо», «кристалл яйцо»,
 * «кристальное», «яйцо», «кристал егг», «кристал», «егг».
 */
function generateRuNames(enName) {
  const name = String(enName || '').trim();
  if (!name) return [];

  const tokens = tokenize(name);
  if (!tokens.length) return [];

  const lowerName = name.toLowerCase().replace(/['’]/g, '');
  const segments = segmentVariants(lowerName, tokens);
  const translated = segments.filter((variants) => variants.length);

  const out = [];

  // 1–2. Смысловые фразы.
  if (translated.length) {
    const combos = Math.min(translated.reduce((acc, v) => acc * Math.max(v.length, 1), 1), 4);
    for (let combo = 0; combo < combos; combo += 1) {
      let remainder = combo;
      const words = [];
      for (const variants of translated) {
        const pick = remainder % variants.length;
        remainder = Math.floor(remainder / variants.length);
        words.push(variants[pick]);
      }
      out.push(words.join(' '));
    }
  }

  // 3. Отдельные слова.
  for (const variants of translated) {
    for (const word of variants) out.push(word);
  }

  // 4–5. Транслитерация (по звучанию).
  const full = transliterate(name);
  if (full) out.push(full);
  for (const token of tokens) {
    const word = transliterateWord(token);
    if (word && word.length >= 2) out.push(word);
  }

  return out;
}

/**
 * Финальная нормализация: нижний регистр, «ё» -> «е», без дублей и мусора.
 * Обрезает список до MAX_RU_NAMES (20), чтобы база не разрослась,
 * но смысловые фразы и транслитерация помещаются целиком.
 */
const MAX_RU_NAMES = 20;

function normalizeRuNames(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const value = String(raw || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
    if (!value || value.length < 2) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_RU_NAMES) break;
  }
  return out;
}

/**
 * Объединяет существующие ruNames с автогенерацией (ручные теги сохраняются
 * первыми и никогда не выкидываются из-за лимита автогенерации).
 */
function mergeRuNames(existing, enName) {
  const manual = normalizeRuNames(existing);
  const generated = normalizeRuNames(generateRuNames(enName));
  const seen = new Set(manual);
  const merged = manual.slice();
  for (const value of generated) {
    if (seen.has(value)) continue;
    seen.add(value);
    merged.push(value);
    if (merged.length >= MAX_RU_NAMES) break;
  }
  return merged;
}

/**
 * Проходит по payload базы и возвращает НОВЫЙ объект с дополненными ruNames.
 * Без аргумента возвращает счётчики изменений — используется refresh-ом и
 * скриптом пересборки, чтобы не писать файл зря.
 */
function applyRuNames(payload) {
  if (!payload || !Array.isArray(payload.items)) return { payload, changed: 0, total: 0 };
  let changed = 0;
  const items = payload.items.map((item) => {
    if (!item || !item.name) return item;
    const before = Array.isArray(item.ruNames) ? item.ruNames : [];
    const after = mergeRuNames(before, item.name);
    if (after.length !== before.length || after.some((value, index) => value !== before[index])) {
      changed += 1;
    }
    return { ...item, ruNames: after };
  });
  return { payload: { ...payload, items }, changed, total: items.length };
}

module.exports = {
  GAME_WORDS,
  MAX_RU_NAMES,
  generateRuNames,
  transliterate,
  transliterateWord,
  tokenize,
  normalizeRuNames,
  mergeRuNames,
  applyRuNames,
  segmentVariants,
  COMPOUNDS
};
