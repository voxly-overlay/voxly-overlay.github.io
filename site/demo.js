'use strict';

/**
 * Живое демо оверлея Voxly для сайта.
 *
 * Никаких внешних зависимостей и картинок: чат, трейд-чат и WFL-калькулятор
 * работают полностью на данных из этого файла. Демо интерактивное:
 *   - вкладка «Текущий сервер»: посетитель пишет сообщения (Enter/кнопка);
 *   - вкладка «Общий Трейд-чат»: метка 🎯 ОХОТА и кнопка Go с тостом;
 *   - вкладка «⇄ WFL»: переключатель единиц, добавление/удаление петов,
 *     мгновенный вердикт и публикация трейда в трейд-чат.
 * Ссылка `#wfl` в шапке скроллит к виджету и открывает вкладку WFL.
 */
(function () {
  var root = document.getElementById('wfl');
  if (!root) return;

  /* ===================== Данные ===================== */

  // Цены петов в единицах Frost / Ride Pot / Baseless (как на AMVGG).
  var PETS = [
    { id: 'frost',   name: 'Frost Dragon',        price: { frost: 1.00, ridepot: 3.10, baseless: 2.40 } },
    { id: 'cow',     name: 'Cow',                 price: { frost: 0.42, ridepot: 1.30, baseless: 1.00 } },
    { id: 'turtle',  name: 'Turtle',              price: { frost: 0.26, ridepot: 0.80, baseless: 0.62 } },
    { id: 'ridepot', name: 'Ride-A-Pet Potion',   price: { frost: 0.32, ridepot: 1.00, baseless: 0.78 } },
    { id: 'cryptid', name: 'Cryptid',             price: { frost: 0.18, ridepot: 0.56, baseless: 0.44 } },
    { id: 'kit',     name: 'Kitsune',             price: { frost: 0.88, ridepot: 2.72, baseless: 2.10 } },
    { id: 'shark',   name: 'Shark Puppy',         price: { frost: 0.09, ridepot: 0.28, baseless: 0.22 } },
    { id: 'bat',     name: 'Bat Dragon',          price: { frost: 2.35, ridepot: 7.30, baseless: 5.60 } }
  ];

  var UNIT_LABELS = { frost: 'Frost', ridepot: 'Ride Pot', baseless: 'Baseless' };

  var SERVER_NICKS = ['Mila_Adopt', 'Nikita_RU', 'sofa_x', 'MegaNebula', 'Kir4ik', 'sun_ny'];
  var TRADER_NICKS = ['HAWWKE', 'Pixel_Trade', 'Anyuta', 'MrFrost'];

  /* ===================== Общее состояние демо ===================== */
  // Объявлено заранее: сообщения рендерятся ниже по файлу, но пользуются
  // рамкой ника, списком своих ников и демо-режимом VIP.
  var vipMode = 'free';          // 'free' | 'vip'
  var currentFrame = null;       // выбранная рамка ника (см. FRAMES ниже)
  var meNicks = [];              // узлы ников «Ты» — к ним применяется рамка
  var goRows = [];               // кнопки Go в трейд-чате — зависят от VIP
  var huntPets = [];             // 🔍 Охота за петом: до 3 петов (см. блок ниже)
  var HUNT_LIMIT = 3;

  function frameClass(frame) { return frame ? frame.cls : 'nick-frame--white'; }

  /* ===================== Фильтр модерации ===================== */
  // Портирован из server/moderation.js (те же списки и порядок проверок) плюс
  // антиспам/анти-дубликат из server/server.js: в демо фильтр работает на
  // клиенте, но правила и тексты причин совпадают с боевыми.

  var MAX_MESSAGE_LENGTH = 200;
  var RATE_LIMIT_MS = 2500;
  var MAX_EMOJI_RUN = 6;

  var BLOCKED_CONTACTS = [
    'http', 'https', 'www', 't.me', 'telegram', 'телеграм', 'телега',
    'discord.gg', 'discord', 'дискорд', 'vk.com', 'vk.ru', 'vkontakte',
    'вконтакте', '.ru', '.com', '.net', '.org', '.me', '.gg', '.xyz', '.io',
    '@', 'инстаграм', 'whatsapp', 'ватсап'
  ];

  var BLOCKED_CONTACT_WORDS = [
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

  // Основа площадки внутри русского слова: "в телеге", "пиши в инсту".
  var BLOCKED_PLATFORM_STEMS = [
    'тгк', 'телег', 'телегра', 'дискорд', 'вконтакт',
    'инстагра', 'инсте', 'инсту', 'инстой', 'тикток', 'тиктока',
    'ютуб', 'ватсап', 'вайбер'
  ];

  var LONG_DIGIT_RUN = /(?<!\d)(?:\+?\d[\s\-().]*){7,}/;
  var PHONE_TEMPLATES = [
    /(?<!\d)\+7(?:\D{0,2}\d){10}/,
    /(?<!\d)\+?\d{10,15}(?!\d)/,
    /(?<!\d)8[\s\-()]*9(?:\D{0,2}\d){8,}/,
    /(?<!\d)998(?:\D{0,2}\d){9}/
  ];

  var NUMBER_WORDS = [
    'ноль', 'один', 'одна', 'одно', 'два', 'две', 'три', 'четыре', 'четыри',
    'пять', 'шесть', 'семь', 'восемь', 'девять'
  ];
  var NUMBER_WORD_SEQUENCE = new RegExp(
    '(?:' + NUMBER_WORDS.join('|') + '|\\d+)(?:[\\s._\\-]*(?:' + NUMBER_WORDS.join('|') + '|\\d+)){2,}',
    'i'
  );

  // 18+ / NSFW (зеркало server/moderation.js): только по границам слова,
  // поэтому "аналогия" не блокируется, а связка "продам секс" — блокируется.
  var ADULT_NSFW_WORDS = [
    'секс', 'порно', 'хентай', 'эротик',
    'минет', 'куни', 'анал', 'орал', 'мастурб', 'дроч', 'конч', 'сперм',
    'пенис', 'вагин', 'сиськ', 'титьк', 'путан', 'шлюх', 'шалав',
    'sex', 'porn', 'hentai', 'erotic', 'anal', 'oral', 'cum',
    'penis', 'vagina', 'boobs', 'tits', 'whore', 'slut', 'dick', 'cock', 'pussy'
  ];

  // трах-/вытрах- и формы глагола "сосать". "страх"/"штраф"/"сосед"/"сосиска"/
  // "насос"/"пылесос" не попадают — см. логику в findAdultNsfw.
  var ADULT_NSFW_STEMS = [
    'трах\\w*',
    'вытрах\\w*',
    'сос(?:у|и(?![а-яё])|ешь|ёт|ал|ут|ать|а[лн]?)',
    '(?:от|по|под|рас|про)?сос(?:ал|ать|ут|ёт|ет)\\w*',
    '(?:от|по|под|рас|про)сос\\w*'
  ];

  var PROFANITY_ROOTS = [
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

  var TRANSLIT_PROFANITY_ROOTS = [
    'zaeb', 'ebal', 'ebat', 'blya', 'bliat', 'suka', 'cyka',
    'nahui', 'nahuy', 'pizd', 'pidor', 'xui', 'huy'
  ];

  var INSULT_WORDS = ['лох', 'дурак', 'идиот', 'кретин', 'дебил', 'тупой', 'тупая', 'тупые', 'урод'];

  var SCAM_PATTERNS = [
    /скам/i,
    /взлом/i,
    /продам\s+за\s+реал/i,
    /рубл/i,
    /кидалово/i,
    /обман(?:ю|ыва|ул|н)?/i
  ];

  var SEXUAL_EMOJI = ['🍆', '🍑', '💦', '👅', '🍌', '🍒', '🌭', '🥒'];
  var BLOCKED_EMOJI_SEQUENCES = ['👉👌', '👉🏻👌', '👉🏼👌', '👉🏽👌', '👉🏾👌', '👉🏿👌'];
  var EMOJI_CHAR = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/u;

  function normalizeText(text) {
    return String(text === undefined || text === null ? '' : text)
      .toLowerCase()
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function compactText(text) {
    return normalizeText(text).replace(/\s+/g, '');
  }

  function hasWord(text, word) {
    var escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^а-яёa-z])' + escaped + '([^а-яёa-z]|$)', 'i').test(text);
  }

  function hasPlatformStem(text, stem) {
    var escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^а-яёa-z])' + escaped, 'i').test(text);
  }

  function findBlockedContact(text) {
    var compact = compactText(text);
    for (var i = 0; i < BLOCKED_CONTACTS.length; i += 1) {
      if (compact.indexOf(BLOCKED_CONTACTS[i]) !== -1) return BLOCKED_CONTACTS[i];
    }
    var lower = normalizeText(text);
    for (var j = 0; j < BLOCKED_CONTACT_WORDS.length; j += 1) {
      if (hasWord(lower, BLOCKED_CONTACT_WORDS[j])) return BLOCKED_CONTACT_WORDS[j];
    }
    for (var k = 0; k < BLOCKED_PLATFORM_STEMS.length; k += 1) {
      if (hasPlatformStem(lower, BLOCKED_PLATFORM_STEMS[k])) return BLOCKED_PLATFORM_STEMS[k];
    }
    return null;
  }

  // Номера телефонов, длинные коды и >= 3 числительных подряд/вперемешку.
  function findHiddenContacts(text) {
    var raw = String(text === undefined || text === null ? '' : text);
    if (LONG_DIGIT_RUN.test(raw)) return 'DIGIT_RUN';
    for (var p = 0; p < PHONE_TEMPLATES.length; p += 1) {
      if (PHONE_TEMPLATES[p].test(raw)) return 'DIGIT_RUN';
    }
    var lower = normalizeText(raw);
    if (NUMBER_WORD_SEQUENCE.test(lower)) {
      var match = lower.match(NUMBER_WORD_SEQUENCE);
      if (match && /[а-яё]/i.test(match[0])) return 'NUMBER_WORDS';
    }
    return null;
  }

  function hasLatinRoot(text, root) {
    var escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^a-z])' + escaped + '[a-z]*(?![a-z])', 'i').test(text);
  }

  function findProfanity(text) {
    var compact = compactText(text);
    if (PROFANITY_ROOTS.some(function (root) { return compact.indexOf(root) !== -1; })) return true;
    var lower = normalizeText(text);
    if (INSULT_WORDS.some(function (word) { return hasWord(lower, word); })) return true;
    return TRANSLIT_PROFANITY_ROOTS.some(function (root) { return hasLatinRoot(lower, root); });
  }

  function findAdultNsfw(text) {
    var lower = normalizeText(text);
    for (var w = 0; w < ADULT_NSFW_WORDS.length; w += 1) {
      if (hasWord(lower, ADULT_NSFW_WORDS[w])) return ADULT_NSFW_WORDS[w];
    }
    for (var s = 0; s < ADULT_NSFW_STEMS.length; s += 1) {
      if (new RegExp('(?<![а-яёa-z])' + ADULT_NSFW_STEMS[s], 'i').test(lower)) return ADULT_NSFW_STEMS[s];
    }
    return null;
  }

  function findScam(text) {
    var lower = normalizeText(text);
    return SCAM_PATTERNS.some(function (re) { return re.test(lower); });
  }

  function stripEmojiModifiers(char) {
    return String(char).replace(/[\uFE0F\uFE0E\u{1F3FB}-\u{1F3FF}\u200D]/gu, '');
  }

  function findBadEmoji(text) {
    var raw = String(text === undefined || text === null ? '' : text);
    var compact = raw.replace(/\s+/g, '');

    for (var s = 0; s < BLOCKED_EMOJI_SEQUENCES.length; s += 1) {
      if (compact.indexOf(BLOCKED_EMOJI_SEQUENCES[s]) !== -1) return 'SEXUAL_SEQUENCE';
    }
    for (var e = 0; e < SEXUAL_EMOJI.length; e += 1) {
      if (raw.indexOf(SEXUAL_EMOJI[e]) !== -1) return 'SEXUAL_EMOJI';
    }

    var run = 0;
    var chars = Array.from(raw);
    for (var i = 0; i < chars.length; i += 1) {
      var char = chars[i];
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
   * @returns {{ok: boolean, code: string, title: string, reason: string, text?: string}}
   */
  function checkMessage(input) {
    var raw = String(input === undefined || input === null ? '' : input);
    if (!raw.trim()) {
      return { ok: false, code: 'EMPTY', title: 'пустое сообщение', reason: 'Нечего отправлять — напиши текст.' };
    }
    if (raw.length > MAX_MESSAGE_LENGTH) {
      return {
        ok: false,
        code: 'TOO_LONG',
        title: 'слишком длинное сообщение',
        reason: 'Сообщение длиннее ' + MAX_MESSAGE_LENGTH + ' символов.'
      };
    }

    var contact = findBlockedContact(raw);
    if (contact) {
      return {
        ok: false,
        code: 'CONTACT',
        title: 'ссылки и контакты',
        reason: 'публикация ссылок, доменов, соцсетей и контактов (@, ТГ, ДС) запрещена.'
      };
    }

    if (findHiddenContacts(raw)) {
      return {
        ok: false,
        code: 'DIGIT_RUN',
        title: 'номера и цифры',
        reason: 'номера телефонов, длинные коды и цифры прописью запрещены.'
      };
    }

    if (findProfanity(raw)) {
      return {
        ok: false,
        code: 'PROFANITY',
        title: 'мат и оскорбления',
        reason: 'мат и оскорбления запрещены в чате Voxly.'
      };
    }

    if (findAdultNsfw(raw)) {
      return {
        ok: false,
        code: 'NSFW',
        title: '18+ и NSFW',
        reason: 'контент 18+, NSFW и сексуальные предложения запрещены в чате Voxly.'
      };
    }

    if (findScam(raw)) {
      return {
        ok: false,
        code: 'SCAM',
        title: 'скам и продажа',
        reason: 'признаки скама и продажи за реальные деньги запрещены — здесь только трейды.'
      };
    }

    var emojiIssue = findBadEmoji(raw);
    if (emojiIssue === 'EMOJI_SPAM') {
      return {
        ok: false,
        code: 'EMOJI_SPAM',
        title: 'слишком много эмодзи',
        reason: 'максимум ' + MAX_EMOJI_RUN + ' эмодзи подряд, иначе это выглядит как спам.'
      };
    }
    if (emojiIssue) {
      return {
        ok: false,
        code: emojiIssue,
        title: 'пошлые эмодзи',
        reason: 'пошлые и двусмысленные эмодзи запрещены.'
      };
    }

    return { ok: true, code: 'OK', text: raw.trim() };
  }

  // Ключи антиспама отдельные для каждого чата.
  var lastSentAt = { server: 0, trade: 0 };
  var lastSentText = { server: '', trade: '' };

  /**
   * Проверяет сообщение с учётом канала (антиспам + дубликаты).
   */
  function moderate(channel, input) {
    var verdict = checkMessage(input);
    if (!verdict.ok) return verdict;

    var now = Date.now();
    if (now - lastSentAt[channel] < RATE_LIMIT_MS) {
      return {
        ok: false,
        code: 'RATE_LIMIT',
        title: 'антиспам',
        reason: 'не чаще одного сообщения раз в ' + (RATE_LIMIT_MS / 1000) + ' сек.'
      };
    }

    if (lastSentText[channel] === normalizeText(verdict.text)) {
      return {
        ok: false,
        code: 'DUPLICATE',
        title: 'повтор',
        reason: 'нельзя отправлять одинаковые сообщения подряд.'
      };
    }

    lastSentAt[channel] = now;
    lastSentText[channel] = normalizeText(verdict.text);
    return verdict;
  }

  /* ===================== Утилиты ===================== */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function petById(id) {
    for (var i = 0; i < PETS.length; i += 1) {
      if (PETS[i].id === id) return PETS[i];
    }
    return null;
  }

  function num(value, digits) {
    var fixed = Number(value).toFixed(digits === undefined ? 2 : digits);
    return fixed.replace(/\.?0+$/, '') || '0';
  }

  var toastTimer = null;
  function toast(message) {
    var node = document.getElementById('vxl-toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.classList.remove('is-visible');
    }, 3400);
  }

  /* ===================== Вкладки ===================== */

  var tabButtons = Array.prototype.slice.call(root.querySelectorAll('[data-tab-btn]'));
  var panes = Array.prototype.slice.call(root.querySelectorAll('[data-pane]'));
  var shell = root.querySelector('.vxl');
  var msgInput = document.getElementById('vxl-msg-input');
  var msgForm = document.getElementById('vxl-form');
  var huntPanel = document.getElementById('vxl-hunt');

  // 0.9.12: плейсхолдеры — слово в слово как INPUT_PLACEHOLDERS в оверлее.
  var INPUT_PLACEHOLDERS = {
    server: 'Написать в чат (ссылки и мат запрещены).',
    trade: 'Кого меняете или ищете? (только трейды)',
    wfl: 'Написать в чат (ссылки и мат запрещены).'
  };

  var currentTab = 'server';

  function activateTab(name, focusInput) {
    var known = panes.some(function (pane) { return pane.getAttribute('data-pane') === name; });
    if (!known) name = 'server';
    currentTab = name;
    root.setAttribute('data-tab', name);
    if (shell) shell.classList.toggle('wfl-mode', name === 'wfl');
    tabButtons.forEach(function (btn) {
      var on = btn.getAttribute('data-tab-btn') === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach(function (pane) {
      pane.classList.toggle('is-active', pane.getAttribute('data-pane') === name);
    });
    // Панель охоты видна только в трейд-чате — как в оверлее.
    if (huntPanel) huntPanel.hidden = name !== 'trade';
    if (msgInput) msgInput.placeholder = INPUT_PLACEHOLDERS[name] || INPUT_PLACEHOLDERS.server;
    if (focusInput && name !== 'wfl' && msgInput) msgInput.focus({ preventScroll: true });
  }

  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      activateTab(btn.getAttribute('data-tab-btn'));
    });
  });

  /* ===================== Текущий сервер ===================== */

  var serverChat = document.getElementById('vxl-chat-server');
  var tradeChat = document.getElementById('vxl-chat-trade');

  /** Системное предупреждение модератора: 🛡️ Модератор: сообщение удалено — … */
  function moderatorMessage(verdict, chat) {
    var box = chat || serverChat;
    if (!box) return;
    var row = el('div', 'vxl__msg vxl__msg--mod');
    var top = el('div', 'vxl__msg-top');
    top.appendChild(el('span', 'vxl__nick', 'Модератор'));
    row.appendChild(top);
    var body = el('div', 'vxl__text');
    body.textContent = 'сообщение удалено — ' + verdict.reason;
    row.appendChild(body);
    box.appendChild(row);
    while (box.children.length > 14) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  function serverMessage(nick, text) {
    var row = el('div', 'vxl__msg');
    var nickNode = el('span', 'vxl__nick', nick + ':');
    if (nick === 'Ты') {
      nickNode.classList.add('vxl__nick--me');
      meNicks.push(nickNode);
      nickNode.classList.add(frameClass(currentFrame));
    } else {
      nickNode.classList.add('vxl__nick--' + 'abcde'.charAt(nick.length % 5));
      bindNick(nickNode, nick);
    }
    row.appendChild(nickNode);
    var body = el('span', 'vxl__text', ' ' + text);
    row.appendChild(body);
    serverChat.appendChild(row);
    while (serverChat.children.length > 16) serverChat.removeChild(serverChat.firstChild);
    serverChat.scrollTop = serverChat.scrollHeight;
  }

  // 🛡️ Правила Voxly — серый курсивный блок сверху ленты (как локальная
  // notice оверлея, app.js::ensureRulesNotice).
  function rulesNotice(chat) {
    if (!chat || chat.querySelector('.vxl__msg--rules')) return;
    var row = el('div', 'vxl__msg vxl__msg--rules');
    var body = el('span', 'vxl__text',
      '🛡️ Правила Voxly: запрещены мат, оскорбления, обман (скам), любая реклама и ссылки на социальные сети/соцсети. Нарушители автоматически блокируются.');
    row.appendChild(body);
    chat.insertBefore(row, chat.firstChild);
  }

  rulesNotice(serverChat);
  rulesNotice(tradeChat);

  serverMessage('Mila_Adopt', 'кто меняет фрост? пишите в трейд-чат 🙂');
  serverMessage('Nikita_RU', 'выменял мегу за хороший оверпей 😋');

  var input = msgInput;

  function sendMessage() {
    if (!input) return;
    var value = input.value.replace(/\s+/g, ' ').trim();
    if (!value) return;

    if (currentTab === 'trade') {
      sendTradeMessage(value);
      return;
    }

    // Фильтр модерации: нарушение -> сообщение не публикуется, только
    // предупреждение, и бот не отвечает.
    var verdict = moderate('server', value);
    if (!verdict.ok) {
      moderatorMessage(verdict, serverChat);
      input.value = '';
      return;
    }

    serverMessage('Ты', verdict.text.slice(0, 120));
    input.value = '';
    input.focus({ preventScroll: true });
    var replies = [
      'и тебе привет 👋',
      'го трейд?',
      'норм тема, держи 5',
      'найди меня в общем трейд-чате'
    ];
    var reply = replies[Math.floor(Math.random() * replies.length)];
    var nick = SERVER_NICKS[Math.floor(Math.random() * SERVER_NICKS.length)];
    setTimeout(function () { if (currentTab === 'server') serverMessage(nick, reply); }, 900 + Math.random() * 900);
  }

  // Сообщение, отправленное посетителем в «Общий Трейд-чат».
  function sendTradeMessage(value) {
    var verdict = moderate('trade', value);
    if (!verdict.ok) {
      moderatorMessage(verdict, tradeChat);
      input.value = '';
      return;
    }
    var text = verdict.text.slice(0, 160);
    tradeMessage({ nick: 'Ты', me: true, rich: true, text: text, scanHunt: true });
    input.value = '';
    input.focus({ preventScroll: true });
    // Ответ игрока: иногда с трейдом, иногда короткая реплика.
    var replies = ['WFL норм, пиши в игре', 'смотрю, есть интерес', 'го обмен, жду на сервере'];
    setTimeout(function () {
      var nick = TRADER_NICKS[Math.floor(Math.random() * TRADER_NICKS.length)];
      tradeMessage({ nick: nick, text: replies[Math.floor(Math.random() * replies.length)] });
    }, 1200 + Math.random() * 1000);
  }

  if (msgForm) {
    msgForm.addEventListener('submit', function (event) {
      event.preventDefault();
      sendMessage();
    });
  }

  /* ===================== Общий трейд-чат ===================== */

  // 0.9.12: визуализация «как в оверлее» — [иконка пета] Имя [N][F][R].
  // Бейджи в тексте стоят ПЕРЕД именем (FR Parrot), в чате переносятся ПОСЛЕ
  // названия, как в item-visuals.js. Совместимо со старым префиксом «WFL:».
  var PET_ICON_SLUG = {
    'Frost Dragon': 'frost-dragon',
    'Cow': 'cow',
    'Turtle': 'turtle',
    'Ride-A-Pet Potion': 'ride-a-pet-potion',
    'Cryptid': 'cryptid',
    'Kitsune': 'kitsune',
    'Shark Puppy': 'shark-puppy',
    'Bat Dragon': 'bat-dragon',
    Owl: 'owl',
    Hedgehog: 'hedgehog',
    Pelican: 'pelican',
    Parrot: 'parrot',
    'Safari Egg': 'safari-egg'
  };
  var BADGE_KIND = { M: 'mega', N: 'neon', F: 'fly', R: 'ride' };

  // «NFR» / «FR» / «M» -> ['N','F','R'] (порядок как в игре: M, N, F, R).
  function badgeLetters(tag) {
    var up = String(tag || '').toUpperCase();
    var out = [];
    if (up.indexOf('M') !== -1) out.push('M');
    if (up.indexOf('N') !== -1) out.push('N');
    if (up.indexOf('F') !== -1) out.push('F');
    if (up.indexOf('R') !== -1) out.push('R');
    return out;
  }

  function badgeNode(letters) {
    var wrap = el('span', 'vx-tag');
    letters.forEach(function (letter) {
      wrap.appendChild(el('span', 'vx-badge vx-' + BADGE_KIND[letter], letter));
    });
    return wrap;
  }

  // Длинные имена первыми, чтобы «Bat Dragon» не съелся как «Dragon».
  var PET_NAME_LIST = Object.keys(PET_ICON_SLUG).sort(function (a, b) { return b.length - a.length; });

  /**
   * Раскладывает текст сообщения на узлы DOM: иконка → имя → бейджи.
   * Только textContent, никакого innerHTML на пользовательский ввод.
   * Предмет без бейджа («Safari Egg», «2 Cow») тоже получает иконку и имя.
   */
  var PLAIN_RE = new RegExp('^(' +
    PET_NAME_LIST.map(function (n) { return n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')');
  var BADGE_RE = new RegExp('^([A-Za-z]{1,3})\\s+(' +
    PET_NAME_LIST.map(function (n) { return n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')');

  function emitPet(body, petName, letters) {
    var img = document.createElement('img');
    img.className = 'vx-item-icon';
    img.src = 'assets/pets/' + PET_ICON_SLUG[petName] + '.webp';
    img.alt = '';
    img.setAttribute('draggable', 'false');
    img.setAttribute('decoding', 'async');
    body.appendChild(img);
    body.appendChild(el('span', 'vx-item', petName));
    if (letters && letters.length) body.appendChild(badgeNode(letters));
  }

  function renderTradeText(body, text) {
    var source = String(text || '');
    var cursor = 0;

    while (cursor < source.length) {
      var rest = source.slice(cursor);

      // 1. Бейджи перед именем предмета: «FR Parrot», «NFR Frost Dragon».
      var m = BADGE_RE.exec(rest);
      if (m && badgeLetters(m[1]).length) {
        var after = rest.slice(m[0].length);
        if (!after || /[^A-Za-z]/.test(after.charAt(0))) {
          emitPet(body, m[2], badgeLetters(m[1]));
          cursor += m[0].length;
          continue;
        }
      }

      // 2. Предмет без бейджей: «Safari Egg», «2 Cow».
      var p = PLAIN_RE.exec(rest);
      if (p) {
        var tail = rest.slice(p[0].length);
        var prev = cursor > 0 ? source.charAt(cursor - 1) : '';
        // Не рвём слова посередине: перед именем — не буква.
        if (/[^A-Za-z]|^$/.test(prev) && (!tail || /[^A-Za-z]/.test(tail.charAt(0)))) {
          emitPet(body, p[1], null);
          cursor += p[0].length;
          continue;
        }
      }

      body.appendChild(document.createTextNode(source.charAt(cursor)));
      cursor += 1;
    }
  }

  function tradeMessage(opts) {
    var isMe = Boolean(opts.me);
    var showTrader = isMe ? vipMode === 'vip' : (opts.trader !== false);
    var row = el('div', 'vxl__msg' + (opts.system ? ' vxl__msg--sys' : '') + (opts.rules ? ' vxl__msg--rules' : ''));

    // Бейдж TRADER — перед ником, как в оверлее (trader-tag → msg-author).
    if (showTrader) {
      var tag = el('span', 'vxl__badge-vip', 'TRADER');
      if (isMe) tag.setAttribute('data-me-badge', '');
      row.appendChild(tag);
    }

    var nick = el('span', 'vxl__nick' + (isMe ? '' : ' vxl__nick--trader'), opts.nick + ':');
    if (isMe) {
      meNicks.push(nick);
      nick.classList.add(frameClass(currentFrame));
    } else {
      bindNick(nick, opts.nick);
    }
    row.appendChild(nick);

    var body = el('span', 'vxl__text');
    if (opts.rich) renderTradeText(body, opts.text);
    else body.textContent = ' ' + opts.text;
    row.appendChild(body);

    // Компактная зелёная «Go» в конце строки — только VIP, как в оверлее.
    if (opts.go) {
      var go = el('button', 'vxl__go', 'Go');
      go.type = 'button';
      go.title = 'Телепортироваться на сервер этого игрока';
      go.addEventListener('click', function (event) {
        event.stopPropagation();
        if (vipMode !== 'vip') {
          toast('Кнопка Go доступна со статусом TRADER (VIP): включи VIP в панели статуса.');
          return;
        }
        toast('В игре: мгновенный телепорт на сервер нужного игрока Adopt Me!');
      });
      row.appendChild(go);
      goRows.push({ row: row, btn: go });
    }

    // 🎯 ОХОТА — только если сообщение содержит отслеживаемого пета.
    if (opts.scanHunt !== false) applyHunt(row, opts.text || '');

    tradeChat.appendChild(row);
    while (tradeChat.children.length > 18) {
      var first = tradeChat.firstChild;
      // Правила всегда остаются сверху ленты.
      if (first && first.classList && first.classList.contains('vxl__msg--rules')) break;
      tradeChat.removeChild(first);
    }
    tradeChat.scrollTop = tradeChat.scrollHeight;
  }

  function syncGoButtons() {
    goRows.forEach(function (item) {
      if (!item.row.parentNode) return;
      var vip = vipMode === 'vip';
      item.btn.classList.toggle('vxl__go--locked', !vip);
      item.btn.setAttribute('aria-label', vip ? 'Перейти на сервер игрока' : 'Доступно со статусом TRADER (VIP)');
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-me-badge]'), function (badge) {
      badge.hidden = vipMode !== 'vip';
    });
    var huntVip = document.getElementById('vxl-hunt-vip');
    if (huntVip) huntVip.classList.toggle('is-active', vipMode === 'vip');
  }

  tradeMessage({
    nick: 'HAWWKE',
    rich: true,
    text: 'Отдаю FR Owl → Мне дают NFR Frost Dragon',
    go: true
  });
  tradeMessage({
    nick: 'Pixel_Trade',
    rich: true,
    text: 'Отдаю MFR Hedgehog → Мне дают NFR Pelican',
    go: true
  });
  tradeMessage({
    nick: 'VOXLY',
    system: true,
    text: 'Добро пожаловать в Общий Трейд-чат. Пиши по делу, без спама.'
  });
  tradeMessage({
    nick: 'Anyuta',
    rich: true,
    text: 'Отдаю R Cryptid → Мне дают Safari Egg'
  });

  /* ===================== WFL-калькулятор ===================== */

  var state = {
    unit: 'frost',
    give: ['cow'],
    get: ['frost']
  };

  var unitsBox = root.querySelector('.vxl__units');
  var shelf = document.getElementById('vxl-shelf');
  var giveBox = document.getElementById('vxl-give');
  var getBox = document.getElementById('vxl-get');
  var verdictBox = document.getElementById('vxl-verdict');
  var askBtn = document.getElementById('vxl-ask');

  function sumSide(ids) {
    var total = 0;
    ids.forEach(function (id) {
      var pet = petById(id);
      if (pet) total += pet.price[state.unit];
    });
    return total;
  }

  function renderSide(box, ids, side) {
    box.innerHTML = '';
    if (!ids.length) {
      box.appendChild(el('span', 'vxl__empty', 'пусто'));
      return;
    }
    var counts = {};
    ids.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    Object.keys(counts).forEach(function (id) {
      var pet = petById(id);
      if (!pet) return;
      var label = pet.name + (counts[id] > 1 ? ' ×' + counts[id] : '');
      var chip = el('span', 'vxl__chip');
      chip.appendChild(document.createTextNode(label));
      var remove = el('button', 'vxl__chip-x', '✕');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Убрать ' + pet.name);
      remove.addEventListener('click', function () {
        var index = state[side].indexOf(id);
        if (index !== -1) state[side].splice(index, 1);
        render();
      });
      chip.appendChild(remove);
      box.appendChild(chip);
    });
  }

  function renderShelf() {
    if (!shelf) return;
    shelf.innerHTML = '';
    PETS.forEach(function (pet) {
      var used = state.give.indexOf(pet.id) !== -1 || state.get.indexOf(pet.id) !== -1;
      var btn = el('button', 'vxl__pet' + (used ? ' is-off' : ''), '+ ' + pet.name);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        // Первый клик кладёт пета в «получаешь», повторный — в «отдаёшь»,
        // третий — убирает из трейда. Так обе стороны собираются без меню.
        var inGet = state.get.indexOf(pet.id);
        var inGive = state.give.indexOf(pet.id);
        if (inGet === -1 && inGive === -1) state.get.push(pet.id);
        else if (inGive === -1) state.give.push(pet.id);
        else state.give.splice(inGive, 1);
        render();
      });
      shelf.appendChild(btn);
    });
  }

  function renderVerdict() {
    if (!verdictBox) return;
    var giveValue = sumSide(state.give);
    var getValue = sumSide(state.get);
    var unit = UNIT_LABELS[state.unit];

    verdictBox.className = 'vxl__verdict';
    verdictBox.innerHTML = '';

    if (!state.give.length || !state.get.length) {
      verdictBox.classList.add('vxl__verdict--idle');
      verdictBox.appendChild(el('span', 'vxl__verdict-label', 'Добавь пета с обеих сторон'));
      verdictBox.appendChild(el('span', 'vxl__verdict-detail', 'единица: ' + unit));
      return;
    }

    var diff = getValue - giveValue;
    var pct = giveValue > 0 ? (diff / giveValue) * 100 : 0;
    var verdict;
    var cls;

    if (pct >= 25) { verdict = 'BIG WIN'; cls = 'bigwin'; }
    else if (pct >= 7) { verdict = 'WIN'; cls = 'win'; }
    else if (pct > -7) { verdict = 'FAIR'; cls = 'fair'; }
    else { verdict = 'LOSE'; cls = 'lose'; }

    verdictBox.classList.add('vxl__verdict--' + cls);
    verdictBox.appendChild(el('span', 'vxl__verdict-label', verdict));
    verdictBox.appendChild(el(
      'span',
      'vxl__verdict-detail',
      (diff >= 0 ? '+' : '') + num(pct, 0) + '% · ' + num(getValue) + ' vs ' + num(giveValue) + ' ' + unit
    ));
  }

  function renderUnit() {
    if (!unitsBox) return;
    var buttons = unitsBox.querySelectorAll('[data-unit]');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-unit') === state.unit);
    });
  }

  function render() {
    renderSide(giveBox, state.give, 'give');
    renderSide(getBox, state.get, 'get');
    renderShelf();
    renderUnit();
    renderVerdict();
  }

  if (unitsBox) {
    unitsBox.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-unit]');
      if (!btn) return;
      state.unit = btn.getAttribute('data-unit');
      render();
    });
  }

  function sideText(ids) {
    if (!ids.length) return '—';
    var counts = {};
    ids.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    return Object.keys(counts).map(function (id) {
      var pet = petById(id);
      return pet ? pet.name + (counts[id] > 1 ? ' ×' + counts[id] : '') : '';
    }).filter(Boolean).join(', ');
  }

  if (askBtn) {
    askBtn.addEventListener('click', function () {
      if (!state.give.length || !state.get.length) {
        toast('Собери трейд: нужен хотя бы один пет с каждой стороны.');
        return;
      }
      verdictBox.classList.remove('vxl__verdict--idle');
      var verdictText = verdictBox.querySelector('.vxl__verdict-label');
      var label = verdictText ? verdictText.textContent : '';

      tradeMessage({
        nick: 'Ты',
        me: true,
        rich: true,
        text: 'Отдаю ' + sideText(state.give) + ' → Мне дают ' + sideText(state.get)
      });

      activateTab('trade');
      toast('Трейд опубликован в общем трейд-чате — ждём мнения игроков.');
    });
  }

  render();

  /* ===================== Якорь #wfl в шапке ===================== */

  function openWfl(shouldScroll) {
    activateTab('wfl');
    if (!shouldScroll) return;
    var target = root;
    var header = document.querySelector('.header');
    var offset = header ? header.offsetHeight + 16 : 0;
    var y = target.getBoundingClientRect().top + window.pageYOffset - offset;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  }

  Array.prototype.forEach.call(document.querySelectorAll('a[href="#wfl"]'), function (link) {
    link.addEventListener('click', function (event) {
      event.preventDefault();
      openWfl(true);
      if (history.replaceState) history.replaceState(null, '', '#wfl');
      var nav = document.getElementById('nav');
      var burger = document.getElementById('burger');
      if (nav) nav.classList.remove('nav--open');
      if (burger) {
        burger.classList.remove('burger--open');
        burger.setAttribute('aria-expanded', 'false');
      }
    });
  });

  if (window.location.hash === '#wfl') {
    setTimeout(function () { openWfl(false); }, 60);
  }

  /* ===================== Панели шапки оверлея ===================== */

  // Захват ника: сначала Clipboard API, при отказе — textarea + execCommand.
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () {
        return true;
      }, function () {
        return Promise.resolve(fallbackCopy(text));
      });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }

  // Клик по нику копирует его.
  function bindNick(node, text) {
    node.classList.add('vxl__nick--click');
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('title', 'Скопировать ник');
    var handler = function (event) {
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      copyText(text).then(function (ok) {
        toast(ok ? 'Ник скопирован' : 'Не удалось скопировать ник');
      });
    };
    node.addEventListener('click', handler);
    node.addEventListener('keydown', handler);
  }

  /* ---------- Рамки ника ---------- */

  var FRAMES = [
    { id: 'white', name: 'Белый', cls: 'nick-frame--white', free: true },
    { id: 'pink', name: 'Розовый', cls: 'nick-frame--pink', free: true },
    { id: 'blue', name: 'Синий', cls: 'nick-frame--blue', free: true },
    { id: 'green', name: 'Зелёный', cls: 'nick-frame--green', free: true },
    { id: 'gold', name: 'Золото', cls: 'nick-frame--gold', free: false },
    { id: 'neon', name: 'Неон', cls: 'nick-frame--neon', free: false },
    { id: 'mega', name: 'Мега-перелив', cls: 'nick-frame--mega', free: false },
    { id: 'diamond', name: 'Алмаз', cls: 'nick-frame--diamond', free: false }
  ];

  function applyFrame(frame, silent) {
    currentFrame = frame;
    meNicks.forEach(function (node) {
      FRAMES.forEach(function (f) { node.classList.remove(f.cls); });
      node.classList.add(frameClass(frame));
    });
    var preview = document.getElementById('vxl-preview-nick');
    if (preview) {
      FRAMES.forEach(function (f) { preview.classList.remove(f.cls); });
      preview.classList.add(frameClass(frame));
    }
    Array.prototype.forEach.call(root.querySelectorAll('[data-frame]'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-frame') === frame.id);
    });
    if (silent) return;
    var hint = frame.free ? '' : ' (VIP-градиент)';
    toast('Рамка ника: ' + frame.name + hint);
  }

  function buildFrameButtons() {
    var freeBox = document.getElementById('vxl-frames-free');
    var vipBox = document.getElementById('vxl-frames-vip');
    FRAMES.forEach(function (frame) {
      var box = frame.free ? freeBox : vipBox;
      if (!box) return;
      var btn = el('button', 'vxl__frame ' + frame.cls, frame.name);
      btn.type = 'button';
      btn.setAttribute('data-frame', frame.id);
      btn.title = frame.free ? 'Бесплатная рамка' : 'Рамка TRADER (VIP)';
      btn.addEventListener('click', function () { applyFrame(frame); });
      box.appendChild(btn);
    });
  }

  /* ---------- Панели ---------- */

  var settingsBtn = document.getElementById('vxl-settings-btn');
  var vipBtn = document.getElementById('vxl-vip-btn');

  // 0.9.12: кнопка ▲ сворачивает демо до шапки, как в оверлее.
  var collapseBtn = document.getElementById('vxl-collapse-btn');
  if (collapseBtn) {
    collapseBtn.addEventListener('click', function () {
      var shell = collapseBtn.closest('.vxl');
      if (!shell) return;
      var collapsed = shell.classList.toggle('is-collapsed');
      collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      collapseBtn.textContent = collapsed ? '▼' : '▲';
      collapseBtn.setAttribute('aria-label', collapsed ? 'Развернуть демо' : 'Свернуть демо');
    });
  }
  var panels = Array.prototype.slice.call(root.querySelectorAll('[data-panel]'));

  function closePanels() {
    panels.forEach(function (panel) { panel.hidden = true; });
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
    if (vipBtn) vipBtn.setAttribute('aria-expanded', 'false');
  }

  function togglePanel(key, trigger) {
    var panel = panels.filter(function (p) { return p.getAttribute('data-panel') === key; })[0];
    if (!panel) return;
    var willOpen = panel.hidden;
    closePanels();
    if (!willOpen) return;
    panel.hidden = false;
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }

  if (settingsBtn) settingsBtn.addEventListener('click', function () { togglePanel('settings', settingsBtn); });
  if (vipBtn) vipBtn.addEventListener('click', function () { togglePanel('vip', vipBtn); });

  Array.prototype.forEach.call(root.querySelectorAll('.vxl__panel-x'), function (btn) {
    btn.addEventListener('click', closePanels);
  });

  root.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closePanels();
  });

  /* ---------- VIP: режим, реф-код, охоты ---------- */

  function setVipMode(mode) {
    vipMode = mode === 'vip' ? 'vip' : 'free';
    Array.prototype.forEach.call(root.querySelectorAll('[data-vip-mode]'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-vip-mode') === vipMode);
    });
    if (vipBtn) vipBtn.classList.toggle('is-active', vipMode === 'vip');
    root.classList.toggle('vxl--vip', vipMode === 'vip');
    syncGoButtons();
    toast(vipMode === 'vip' ? 'Режим VIP: бейдж TRADER и кнопки Go активны.' : 'Режим Free: кнопки Go требуют статус TRADER (VIP).');
  }

  Array.prototype.forEach.call(root.querySelectorAll('[data-vip-mode]'), function (btn) {
    btn.addEventListener('click', function () { setVipMode(btn.getAttribute('data-vip-mode')); });
  });

  var refCopy = document.getElementById('vxl-ref-copy');
  if (refCopy) {
    refCopy.addEventListener('click', function () {
      copyText('VOX-A7K9M2').then(function (ok) {
        toast(ok ? 'Реферальный код скопирован' : 'Не удалось скопировать код');
        if (ok) {
          refCopy.textContent = 'Скопировано';
          setTimeout(function () { refCopy.textContent = 'Копировать'; }, 1600);
        }
      });
    });
  }

  var HUNTS = [
    { pet: 'Mega Frost Dragon', server: '41', online: true },
    { pet: 'Neon Cow', server: '112', online: true },
    { pet: 'Kitsune', server: '8', online: false }
  ];

  var huntList = document.getElementById('vxl-hunt-list');
  if (huntList) {
    HUNTS.forEach(function (hunt) {
      var li = document.createElement('li');
      var title = el('span', '', '');
      title.appendChild(el('b', '', hunt.pet));
      title.appendChild(document.createTextNode(' · сервер ' + hunt.server));
      li.appendChild(title);
      li.appendChild(el('span', 'vxl__hunt-state', hunt.online ? 'онлайн' : 'офлайн'));
      huntList.appendChild(li);
    });
  }

  /* ---------- Мелкие кнопки шапки (Discord) ---------- */

  Array.prototype.forEach.call(root.querySelectorAll('[data-demo-toast]'), function (btn) {
    btn.addEventListener('click', function () {
      toast(btn.getAttribute('data-demo-toast'));
    });
  });

  buildFrameButtons();
  applyFrame(FRAMES[0], true);
  activateTab('server');
  syncGoButtons();

  /* ===================== 🔍 Охота за петом VIP ===================== */
  // Доступно со статусом TRADER (VIP), как в оверлее: 1-строчная панель над
  // вводом, до 3 петов, сообщения с ними подсвечиваются и получают 🎯 ОХОТА.

  var huntChipsBox = document.getElementById('vxl-hunt-chips');
  var huntAddBtn = document.getElementById('vxl-hunt-add');
  var huntSound = document.getElementById('vxl-hunt-sound');
  var huntSearch = document.getElementById('vxl-hunt-search');
  var huntInput = document.getElementById('vxl-hunt-input');
  var huntResults = document.getElementById('vxl-hunt-results');
  var huntStatus = document.getElementById('vxl-hunt-status');
  var huntHint = document.getElementById('vxl-hunt-hint');

  var HUNT_CATALOG = Object.keys(PET_ICON_SLUG);

  function renderHuntChips() {
    if (!huntChipsBox) return;
    huntChipsBox.innerHTML = '';
    huntPets.forEach(function (name) {
      var chip = el('span', 'vxl__hunt-chip');
      var slug = PET_ICON_SLUG[name];
      if (slug) {
        var img = document.createElement('img');
        img.className = 'vx-item-icon';
        img.src = 'assets/pets/' + slug + '.webp';
        img.alt = '';
        img.setAttribute('draggable', 'false');
        chip.appendChild(img);
      }
      chip.appendChild(document.createTextNode(name));
      var remove = el('button', 'vxl__hunt-chip-remove', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Убрать ' + name);
      remove.addEventListener('click', function () {
        huntPets = huntPets.filter(function (n) { return n !== name; });
        renderHuntChips();
        reprocessHunt();
      });
      chip.appendChild(remove);
      huntChipsBox.appendChild(chip);
    });
    if (huntHint) {
      huntHint.textContent = huntPets.length >= HUNT_LIMIT
        ? 'Лимит: ' + HUNT_LIMIT + ' пета максимум'
        : 'Добавьте до ' + HUNT_LIMIT + ' петов — сообщения с ними подсветятся';
    }
  }

  /** Подсвечивает строку, если она содержит отслеживаемого пета. */
  function applyHunt(row, text) {
    if (!row || !huntPets.length) return false;
    var lower = String(text || '').toLowerCase();
    var hit = huntPets.some(function (name) { return lower.indexOf(name.toLowerCase()) !== -1; });
    if (!hit) return false;
    row.classList.add('is-hunt-hit');
    if (!row.querySelector('.vxl__poke')) row.appendChild(el('span', 'vxl__poke', '🎯 ОХОТА'));
    return true;
  }

  /** Переоценка ленты при изменении списка охоты. */
  function reprocessHunt() {
    if (!tradeChat) return;
    Array.prototype.forEach.call(tradeChat.querySelectorAll('.vxl__msg'), function (row) {
      var textNode = row.querySelector('.vxl__text');
      var text = textNode ? textNode.textContent : '';
      row.classList.remove('is-hunt-hit');
      var poke = row.querySelector('.vxl__poke');
      if (poke) poke.remove();
      applyHunt(row, text);
    });
  }

  function renderHuntResults(query) {
    if (!huntResults) return;
    huntResults.innerHTML = '';
    var q = String(query || '').trim().toLowerCase();
    var list = HUNT_CATALOG.filter(function (name) {
      return !q || name.toLowerCase().indexOf(q) !== -1;
    }).slice(0, 8);
    if (!list.length) {
      if (huntStatus) huntStatus.textContent = 'Ничего не найдено';
      return;
    }
    if (huntStatus) huntStatus.textContent = '';
    list.forEach(function (name) {
      var btn = el('button', 'vxl__hunt-result');
      btn.type = 'button';
      var slug = PET_ICON_SLUG[name];
      if (slug) {
        var img = document.createElement('img');
        img.className = 'vx-item-icon';
        img.src = 'assets/pets/' + slug + '.webp';
        img.alt = '';
        img.setAttribute('draggable', 'false');
        btn.appendChild(img);
      }
      btn.appendChild(document.createTextNode(name));
      btn.addEventListener('click', function () {
        if (huntPets.length >= HUNT_LIMIT) {
          toast('Добавьте до ' + HUNT_LIMIT + ' петов — больше нельзя');
          return;
        }
        if (huntPets.indexOf(name) !== -1) {
          toast('«' + name + '» уже в охоте');
          return;
        }
        huntPets.push(name);
        renderHuntChips();
        reprocessHunt();
        if (huntSearch) huntSearch.hidden = true;
        if (huntInput) huntInput.value = '';
        toast('Охота: «' + name + '» — сообщения подсветятся');
      });
      huntResults.appendChild(btn);
    });
  }

  function openHuntSearch() {
    if (!huntSearch) return;
    if (huntPets.length >= HUNT_LIMIT) {
      toast('Лимит охоты: ' + HUNT_LIMIT + ' пета максимум');
      return;
    }
    huntSearch.hidden = false;
    renderHuntResults('');
    if (huntInput) huntInput.focus({ preventScroll: true });
  }

  if (huntAddBtn) {
    huntAddBtn.addEventListener('click', function () {
      if (vipMode !== 'vip') {
        toast('Охота за петом доступна со статусом TRADER (VIP). Включи VIP в панели статуса.');
      }
      openHuntSearch();
    });
  }

  if (huntInput) {
    huntInput.addEventListener('input', function () { renderHuntResults(huntInput.value); });
  }

  var huntClose = document.getElementById('vxl-hunt-close');
  if (huntClose) {
    huntClose.addEventListener('click', function () {
      if (huntSearch) huntSearch.hidden = true;
      if (huntInput) huntInput.value = '';
      if (huntStatus) huntStatus.textContent = '';
    });
  }

  if (huntSound) {
    huntSound.addEventListener('change', function () {
      toast(huntSound.checked ? 'Звук охоты включён 🔔' : 'Звук охоты выключен');
    });
  }

  renderHuntChips();

  /* ===================== Палитра безопасных эмодзи ===================== */
  // Тот же список, что SAFE_EMOJIS в client/renderer/app.js (38 эмодзи).

  var SAFE_EMOJIS = [
    '😀', '😂', '😅', '😊', '😍', '🥺', '😎', '😭',
    '😱', '🤔', '🙏', '🔥', '❤️', '✨', '⭐', '💎',
    '👑', '🎉', '✅', '❌', '⚡', '🔄', '💰', '🎁',
    '🐶', '🐱', '🦊', '🐻', '🐼', '🦁', '🐮', '🐷',
    '🐸', '🐵', '🦄', '🐉', '🐢', '🦉', '🐧'
  ];

  var emojiBtn = document.getElementById('vxl-emoji-btn');
  var emojiPanel = document.getElementById('vxl-emoji-panel');

  function closeEmojiPanel() {
    if (!emojiPanel) return;
    emojiPanel.hidden = true;
    if (emojiBtn) emojiBtn.setAttribute('aria-expanded', 'false');
  }

  if (emojiBtn && emojiPanel) {
    SAFE_EMOJIS.forEach(function (emoji) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = emoji;
      btn.setAttribute('aria-label', 'Вставить ' + emoji);
      btn.addEventListener('click', function () {
        if (!msgInput) return;
        var start = msgInput.selectionStart != null ? msgInput.selectionStart : msgInput.value.length;
        var end = msgInput.selectionEnd != null ? msgInput.selectionEnd : msgInput.value.length;
        msgInput.value = msgInput.value.slice(0, start) + emoji + msgInput.value.slice(end);
        var pos = start + emoji.length;
        msgInput.focus({ preventScroll: true });
        msgInput.setSelectionRange(pos, pos);
        closeEmojiPanel();
      });
      emojiPanel.appendChild(btn);
    });

    emojiBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      var willOpen = emojiPanel.hidden;
      if (!willOpen) {
        closeEmojiPanel();
        return;
      }
      emojiPanel.hidden = false;
      emojiBtn.setAttribute('aria-expanded', 'true');
    });

    document.addEventListener('click', function (event) {
      if (!emojiPanel.hidden && !emojiPanel.contains(event.target) && !emojiBtn.contains(event.target)) {
        closeEmojiPanel();
      }
    });
  }
})();
