'use strict';

/**
 * Server-side automoderation.
 * Every message goes through checkMessage() BEFORE it is broadcast.
 */

const MAX_MESSAGE_LENGTH = 200;

// Checked against text with all whitespace removed, so "t . m e" -> "t.me".
const BLOCKED_CONTACTS = [
  'http',
  'https',
  'www',
  't.me',
  'telegram',
  'телеграм',
  'телега',
  'discord.gg',
  'discord',
  'дискорд',
  'vk.com',
  'vk.ru',
  'vkontakte',
  'вконтакте',
  '.ru',
  '.com',
  '.net',
  '.org',
  '.me',
  '.gg',
  '.xyz',
  '.io',
  '@',
  'инстаграм',
  'whatsapp',
  'ватсап'
];

// Short markers are matched by word boundaries only: adding "вк" as a
// substring would block innocent words like "вклад". Транслит/латиница тоже
// идут сюда (а не в подстрочный BLOCKED_CONTACTS), иначе "ds"/"tg"/"vk" ломают
// обычные латинские слова ("kids", "widgets"), а "инста"/"тикток" — формы слов.
const BLOCKED_CONTACT_WORDS = [
  // русские
  'тг', 'тгк', 'телега', 'телеграм', 'телеграмм',
  'дс', 'дискорд', 'дискордик',
  'вк', 'вконтакте',
  'инст', 'инста', 'инстаграм',
  'тикток', 'тт', 'ютуб', 'ют',
  'ватсап', 'вайбер',
  // латиница / транслит
  'tg', 'tgk', 'telega', 'telegram', 'ds', 'discord',
  'vk', 'vkontakte', 'inst', 'insta', 'tiktok', 'yt', 'youtube',
  'whatsapp', 'viber'
];

// Маркеры площадок, которые надо ловить и с приставками: "в телеге",
// "инсте", "из дискорда". Для них проверяем не только границы слова, но и
// основу внутри слова с русским окончанием (см. hasPlatformStem).
const BLOCKED_PLATFORM_STEMS = [
  'тгк', 'телег', 'телегра', 'дискорд', 'вконтакт',
  'инстагра', 'инсте', 'инсту', 'инстой', 'тикток', 'тиктока',
  'ютуб', 'ватсап', 'вайбер'
];

// Номера и длинные коды: >= 7 цифр подряд, учитывая пробелы, дефисы, точки,
// скобки и "+" между цифрами. Короткие числа (123, 2500) и дробные цены
// (0.0072) под шаблон не попадают.
const LONG_DIGIT_RUN = /(?<!\d)(?:\+?\d[\s\-().]*){7,}/;
const PHONE_TEMPLATES = [
  /(?<!\d)\+7(?:\D{0,2}\d){10}/,          // +7 999 123-45-67
  /(?<!\d)\+?\d{10,15}(?!\d)/,            // 998746387746 / 79991234567
  /(?<!\d)8[\s\-()]*9(?:\D{0,2}\d){8,}/,  // 8 999 123 45 67 / 8-999-...
  /(?<!\d)998(?:\D{0,2}\d){9}/            // 998 xx xxx xx xx
];

// Цифры прописью: >= 3 числительных подряд, в т.ч. слитно
// ("девятьчетырисемь122") и с цифрами вперемешку ("два 3 четыре").
const NUMBER_WORDS = [
  'ноль', 'один', 'одна', 'одно', 'два', 'две', 'три', 'четыре', 'четыри',
  'пять', 'шесть', 'семь', 'восемь', 'девять'
];
const NUMBER_WORD_SEQUENCE = new RegExp(
  `(?:${NUMBER_WORDS.join('|')}|\\d+)(?:[\\s._\\-]*(?:${NUMBER_WORDS.join('|')}|\\d+)){2,}`,
  'i'
);

// 18+ / NSFW: стоп-слова оскорбительного/сексуального характера. Проверяются
// ТОЛЬКО по границам слова (hasWord), поэтому "аналогия" не блокируется.
// Включают связки вида "продам секс" — достаточно одного слова в связке.
const ADULT_NSFW_WORDS = [
  // 18+ RU
  'секс', 'порно', 'хентай', 'эротик',
  'минет', 'куни', 'анал', 'орал', 'мастурб', 'дроч', 'конч', 'сперм',
  'пенис', 'вагин', 'сиськ', 'титьк', 'путан', 'шлюх', 'шалав',
  // 18+ EN
  'sex', 'porn', 'hentai', 'erotic', 'anal', 'oral', 'cum',
  'penis', 'vagina', 'boobs', 'tits', 'whore', 'slut', 'dick', 'cock', 'pussy'
];

// Русские грубые глаголы: основы заданы так, чтобы входить в формы с
// приставкой (вытрах/отсос/посос), но не в невинные слова:
//   трах- → трах/трахаю/трахать/трахну/вытрах, НЕ "страх"/"страховка";
//   сос-  → сосу/соси/сосать/сосет/сосёт/сосал + приставоч. отсос/посос,
//           НЕ "сосед"/"сосна"/"сосиска"/"насос"/"пылесос".
const ADULT_NSFW_STEMS = [
  // трах-/вытрах- с любой русской формой на конце (трахаю, трахать, трахну).
  // Страх/страховка/штраф не подходят: перед "трах" нет ни начала слова, ни
  // приставки "вы" — см. проверку в findAdultNsfw.
  'трах\\w*',
  'вытрах\\w*',
  // "соси" отдельно — после него не может идти буква ("сосиска" пропускается),
  // а "сосу"/"сосёшь"/"сосал" — точные формы глагола.
  'сос(?:у|и(?![а-яё])|ешь|ёт|ал|ут|ать|а[лн]?)',
  '(?:от|по|под|рас|про)?сос(?:ал|ать|ут|ёт|ет)\\w*',
  '(?:от|по|под|рас|про)сос\\w*'
];

// Roots are intentionally broad: they catch most inflections.
const PROFANITY_ROOTS = [
  'хуй', 'хуя', 'хуе', 'хуё', 'хуи', 'хер',
  'пизд',
  'ебал', 'ебат', 'ебет', 'ебут', 'еби', 'ебуч', 'ебан', 'ёб',
  'бля', 'бляд',
  'сука', 'сучк',
  'мудак', 'мудил',
  'пидор', 'пидар', 'педик',
  'залуп', 'долбо', 'гандон',
  'шлюх', 'мразь', 'ублюд',
  'говню', 'жоп', 'срал', 'срак', 'нахуй'
];

const TRANSLIT_PROFANITY_ROOTS = [
  'zaeb', 'ebal', 'ebat', 'blya', 'bliat', 'suka', 'cyka',
  'nahui', 'nahuy', 'pizd', 'pidor', 'xui', 'huy'
];

const INSULT_WORDS = [
  'лох', 'дурак', 'идиот', 'кретин', 'дебил', 'тупой', 'тупая', 'тупые', 'урод'
];

const SCAM_PATTERNS = [
  /скам/i,
  /взлом/i,
  /продам\s+за\s+реал/i,
  /рубл/i,
  /кидалово/i,
  /обман(?:ю|ыва|ул|н)?/i
];

// Пошлые и двусмысленные эмодзи. Сравнение идёт по кодовым точкам, чтобы
// работало независимо от суррогатных пар и variation selector (U+FE0F).
const SEXUAL_EMOJI = ['🍆', '🍑', '💦', '👅', '🍌', '🍒', '🌭', '🥒'];

// Комбинации, которые по отдельности безобидны, но вместе читаются как
// «указательный палец в кольцо» — блокируем как одну строку без пробелов.
const BLOCKED_EMOJI_SEQUENCES = ['👉👌', '👉🏻👌', '👉🏼👌', '👉🏽👌', '👉🏾👌', '👉🏿👌'];

// Спам: больше 6 эмодзи подряд в одном сообщении.
const MAX_EMOJI_RUN = 6;

// Диапазоны эмодзи и пиктограмм (без цифр/кириллицы/латиницы).
const EMOJI_CHAR = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/u;

function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactText(text) {
  return normalizeText(text).replace(/\s+/g, '');
}

function hasWord(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^а-яёa-z])${escaped}([^а-яёa-z]|$)`, 'i').test(text);
}

function hasPlatformStem(text, stem) {
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Русская основа перед окончанием: "в телеге", "напиши в инсту" — ловим.
  // Латинские буквы рядом не допускаем, чтобы не цеплять транслит-слова.
  return new RegExp(`(^|[^а-яёa-z])${escaped}`, 'i').test(text);
}

function findBlockedContact(text) {
  const compact = compactText(text);

  for (const fragment of BLOCKED_CONTACTS) {
    if (compact.includes(fragment)) return fragment;
  }

  const lower = normalizeText(text);
  for (const word of BLOCKED_CONTACT_WORDS) {
    if (hasWord(lower, word)) return word;
  }
  for (const stem of BLOCKED_PLATFORM_STEMS) {
    if (hasPlatformStem(lower, stem)) return stem;
  }

  return null;
}

/**
 * Номера телефонов, длинные коды и цифры прописью.
 * @returns {string|null} код: 'DIGIT_RUN' | 'NUMBER_WORDS'
 */
function findHiddenContacts(text) {
  const raw = String(text ?? '');

  if (LONG_DIGIT_RUN.test(raw)) return 'DIGIT_RUN';
  if (PHONE_TEMPLATES.some((re) => re.test(raw))) return 'DIGIT_RUN';

  // Точки/подчёркивания внутри последовательностей считаем разделителями,
  // но "0.0072" не должно распадаться на числительные — цифровые токены
  // при этом склеиваются обратно в одно число.
  const lower = normalizeText(raw);
  if (NUMBER_WORD_SEQUENCE.test(lower)) {
    // "2 500" и "10 000" — числа, а не попытка спрятать цифры прописью;
    // пропускаем, если в найденном фрагменте нет ни одного слова-числительного.
    const match = lower.match(NUMBER_WORD_SEQUENCE);
    if (match && /[а-яё]/i.test(match[0])) return 'NUMBER_WORDS';
  }

  return null;
}

function hasLatinRoot(text, root) {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Root at the start of a Latin word, any suffix allowed: "zaebal" matches
  // "zaeb", while "debate" does not match "ebat".
  return new RegExp(`(^|[^a-z])${escaped}[a-z]*(?![a-z])`, 'i').test(text);
}

function findProfanity(text) {
  const compact = compactText(text);
  if (PROFANITY_ROOTS.some((root) => compact.includes(root))) return true;
  const lower = normalizeText(text);
  if (INSULT_WORDS.some((word) => hasWord(lower, word))) return true;
  return TRANSLIT_PROFANITY_ROOTS.some((root) => hasLatinRoot(lower, root));
}

/**
 * 18+ / NSFW: стоп-слова по границам слова + грубые глагольные формы.
 * @returns {string|null} найденный маркер (для detail) или null
 */
function findAdultNsfw(text) {
  const lower = normalizeText(text);

  for (const word of ADULT_NSFW_WORDS) {
    if (hasWord(lower, word)) return word;
  }

  // "трах" внутри слова допустим только с приставкой "вы" (вытрахнул) —
  // иначе "страх", "страховка", "штраф" дали бы ложные срабатывания.
  for (const stem of ADULT_NSFW_STEMS) {
    const re = new RegExp(`(?<![а-яёa-z])${stem}`, 'i');
    if (re.test(lower)) return stem;
  }

  return null;
}

function findScam(text) {
  const lower = normalizeText(text);
  return SCAM_PATTERNS.some((re) => re.test(lower));
}

/**
 * Приводит символ к базовой форме: U+FE0F (variation selector), тона кожи
 * и ZWJ убираются, поэтому 👍🏽 и 👍 сравниваются одинаково.
 */
function stripEmojiModifiers(char) {
  return String(char).replace(/[\uFE0F\uFE0E\u{1F3FB}-\u{1F3FF}\u200D]/gu, '');
}

/**
 * Пошлые/двусмысленные эмодзи и их комбинации.
 * @returns {string|null} код причины: 'SEXUAL_EMOJI' | 'SEXUAL_SEQUENCE' | 'EMOJI_SPAM'
 */
function findBadEmoji(text) {
  const raw = String(text ?? '');
  const compact = raw.replace(/\s+/g, '');

  for (const sequence of BLOCKED_EMOJI_SEQUENCES) {
    if (compact.includes(sequence)) return 'SEXUAL_SEQUENCE';
  }

  for (const emoji of SEXUAL_EMOJI) {
    if (raw.includes(emoji)) return 'SEXUAL_EMOJI';
  }

  // Спам: считаем подряд идущие эмодзи, пропуская пробелы между ними.
  let run = 0;
  for (const char of Array.from(raw)) {
    if (EMOJI_CHAR.test(char)) {
      if (stripEmojiModifiers(char)) run += 1;
      else continue;
    } else if (/\s/.test(char)) {
      continue;
    } else {
      run = 0;
    }
    if (run > MAX_EMOJI_RUN) return 'EMOJI_SPAM';
  }

  return null;
}

/**
 * @param {string} input
 * @returns {{ok: boolean, code: string, reason?: string, text?: string, detail?: string}}
 */
function checkMessage(input) {
  const raw = String(input ?? '');
  if (!raw.trim()) {
    return { ok: false, code: 'EMPTY', reason: 'Сообщение пустое.' };
  }
  if (raw.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, code: 'TOO_LONG', reason: `Сообщение длиннее ${MAX_MESSAGE_LENGTH} символов.` };
  }

  const contact = findBlockedContact(raw);
  if (contact) {
    return {
      ok: false,
      code: 'CONTACT',
      reason: 'Ссылки, домены, соцсети и контакты (@, ТГ, ДС) строго запрещены.',
      detail: contact
    };
  }

  const hidden = findHiddenContacts(raw);
  if (hidden) {
    return {
      ok: false,
      code: hidden,
      reason: 'Номера телефонов, длинные коды и цифры прописью строго запрещены.',
      detail: hidden
    };
  }

  if (findProfanity(raw)) {
    return { ok: false, code: 'PROFANITY', reason: 'Сообщение содержит мат или оскорбления.' };
  }

  const nsfw = findAdultNsfw(raw);
  if (nsfw) {
    return {
      ok: false,
      code: 'NSFW',
      reason: 'Контент 18+, NSFW и сексуальные предложения в чате запрещены.',
      detail: nsfw
    };
  }

  if (findScam(raw)) {
    return {
      ok: false,
      code: 'SCAM',
      reason: 'Сообщение содержит признаки скама или продажи за реальные деньги.'
    };
  }

  const emojiIssue = findBadEmoji(raw);
  if (emojiIssue === 'EMOJI_SPAM') {
    return {
      ok: false,
      code: 'EMOJI_SPAM',
      reason: `Слишком много эмодзи подряд — максимум ${MAX_EMOJI_RUN}.`,
      detail: emojiIssue
    };
  }
  if (emojiIssue) {
    return {
      ok: false,
      code: emojiIssue,
      reason: 'Пошлые и двусмысленные эмодзи запрещены.',
      detail: emojiIssue
    };
  }

  return { ok: true, code: 'OK', text: raw.trim() };
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  MAX_EMOJI_RUN,
  checkMessage,
  normalizeText,
  findBlockedContact,
  findHiddenContacts,
  findProfanity,
  findAdultNsfw,
  findScam,
  findBadEmoji
};