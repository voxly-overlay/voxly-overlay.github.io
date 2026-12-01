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
// substring would block innocent words like "вклад".
const BLOCKED_CONTACT_WORDS = [
  'тг', 'tg', 'телега', 'телеграм', 'telegram',
  'дс', 'ds', 'дискорд', 'вк', 'vk',
  'ватсап', 'whatsapp', 'инста'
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

function findBlockedContact(text) {
  const compact = compactText(text);

  for (const fragment of BLOCKED_CONTACTS) {
    if (compact.includes(fragment)) return fragment;
  }

  const lower = normalizeText(text);
  for (const word of BLOCKED_CONTACT_WORDS) {
    if (hasWord(lower, word)) return word;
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
      reason: 'Ссылки, домены, соцсети и контакты (@) строго запрещены.',
      detail: contact
    };
  }

  if (findProfanity(raw)) {
    return { ok: false, code: 'PROFANITY', reason: 'Сообщение содержит мат или оскорбления.' };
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
  findProfanity,
  findScam,
  findBadEmoji
};
