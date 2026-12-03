#!/usr/bin/env node
/**
 * One-off Discord server setup for Voxly (v2: closed showcase + embeds).
 *
 * Uses plain fetch against Discord REST API v10 — no discord.js, no deps.
 *
 * Usage:
 *   BOT_TOKEN="<токен>" GUILD_ID="<id сервера>" node server/scripts/setup-discord.js
 *
 * Never commit the token: pass it via env; nothing is written to disk.
 * Idempotent: channels are looked up by name, permissions are patched,
 * old bot "простыни" are deleted and replaced by pinned embed cards.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const API = 'https://discord.com/api/v10';

const ARGS = process.argv.slice(2);
function flag(name) {
  const i = ARGS.indexOf(`--${name}`);
  if (i === -1) return null;
  return ARGS[i + 1] || null;
}

function readToken() {
  let token = (process.env.BOT_TOKEN || flag('token') || '').trim();

  // Локальный секрет (в .gitignore): BOT_TOKEN=... / GUILD_ID=... по строкам.
  if (!token) {
    const secretFile = path.resolve(__dirname, '..', 'discord.secret.env');
    if (fs.existsSync(secretFile)) {
      const raw = fs.readFileSync(secretFile, 'utf8');
      const m = raw.match(/^\s*BOT_TOKEN\s*=\s*(.+)$/m);
      if (m) token = m[1].trim().replace(/^["']|["']$/g, '');
    }
  }

  if (!token) {
    throw new Error(
      'BOT_TOKEN не задан. Запуск: BOT_TOKEN="<токен>" GUILD_ID="<id сервера>" node server/scripts/setup-discord.js ' +
        '(или положите строку BOT_TOKEN=... в server/discord.secret.env — файл в .gitignore)'
    );
  }
  // A bot token has exactly 3 dot-separated segments. A snowflake ID must be all digits.
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error(
      `BOT_TOKEN имеет неверный формат (${parts.length} сегмент(ов) вместо 3 через точку). ` +
        'Скопируйте токен из Discord Developer Portal -> Bot -> Reset Token.'
    );
  }
  return token;
}

function readGuildId() {
  let id = (process.env.GUILD_ID || flag('guild') || '').trim();
  if (!id) {
    const secretFile = path.resolve(__dirname, '..', 'discord.secret.env');
    if (fs.existsSync(secretFile)) {
      const raw = fs.readFileSync(secretFile, 'utf8');
      const m = raw.match(/^\s*GUILD_ID\s*=\s*(\d+)\s*$/m);
      if (m) id = m[1];
    }
  }
  if (!id) throw new Error('GUILD_ID не задан (ID сервера: правый клик по серверу -> Копировать ID сервера).');
  if (!/^\d{17,20}$/.test(id)) {
    throw new Error(
      `GUILD_ID не похож на ID сервера: "${id.slice(0, 12)}..." — ожидается 17-20 цифр. ` +
        'Значение вида MTU3...GcC0eX... — это ТОКЕН, а не ID.'
    );
  }
  return id;
}

const TOKEN = readToken();
const GUILD_ID = readGuildId();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method, endpoint, body, attempt = 0) {
  const res = await fetch(`${API}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bot ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'VoxlySetup (https://voxly, 1.0)'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  // Глобальные лимиты Discord: ждём точное retry-after, а не угадываем.
  if (res.status === 429 && attempt < 6) {
    let waitMs = 1000 * (attempt + 1);
    try {
      const limited = await res.clone().json();
      if (limited && typeof limited.retry_after === 'number') waitMs = Math.ceil(limited.retry_after * 1000) + 250;
    } catch { /* тело не JSON — берём backoff */ }
    console.log(`[rate-limit] ${method} ${endpoint}: жду ${waitMs} мс (попытка ${attempt + 1})`);
    await sleep(waitMs);
    return api(method, endpoint, body, attempt + 1);
  }

  if (res.status >= 500 && attempt < 4) {
    const waitMs = 1000 * Math.pow(2, attempt);
    console.log(`[retry] ${method} ${endpoint}: HTTP ${res.status}, повтор через ${waitMs} мс`);
    await sleep(waitMs);
    return api(method, endpoint, body, attempt + 1);
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }

  if (!res.ok) {
    const code = data && data.code ? ` code=${data.code}` : '';
    const msg = data && data.message ? data.message : text;
    const err = new Error(`${method} ${endpoint} -> HTTP ${res.status}${code}: ${msg}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

// Permission bits (https://discord.com/developers/docs/topics/permissions)
const P = {
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  ADD_REACTIONS: 1n << 6n,
  MENTION_EVERYONE: 1n << 17n,
  CREATE_PUBLIC_THREADS: 1n << 34n,
  CREATE_PRIVATE_THREADS: 1n << 35n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n
};

function bits(...list) {
  return list.reduce((acc, bit) => acc | bit, 0n).toString();
}

/** allow/deny for @everyone. Read-only showcase: only view + history. */
function everyoneOverwrites(allow, deny) {
  return [{ id: GUILD_ID, type: 0, allow: allow.toString(), deny: deny.toString() }];
}

const READ_ONLY = everyoneOverwrites(
  P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY,
  P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS | P.CREATE_PUBLIC_THREADS |
    P.CREATE_PRIVATE_THREADS | P.ADD_REACTIONS
);

const BRAND = 0xf59e0b; // #F59E0B — оранжево-золотистая палитра
const SITE = 'https://voxly-overlay.github.io';

const CATEGORY_NAME = 'Voxly';

const CHANNELS = [
  {
    name: 'инфо-и-скачать',
    topic: 'Voxly Overlay: описание, первый запуск и вечная ссылка на актуальную версию.',
    overwrites: READ_ONLY
  },
  {
    name: 'новости',
    topic: 'Статус проекта Voxly: что уже работает и что в разработке.',
    overwrites: READ_ONLY
  },
  {
    name: 'vip-trader',
    topic: 'Статус TRADER (VIP): охота за петами, телепорт Go, градиенты и рефералы.',
    overwrites: READ_ONLY
  },
  {
    name: 'правила-и-соглашение',
    topic: 'Краткие правила общения и ссылки на полные юридические документы.',
    overwrites: READ_ONLY
  }
];

// Старые открытые чаты, превращённые в витрину, удаляем.
const REMOVED_CHANNELS = ['баги-и-отзывы', 'помощь'];

const EMBEDS = {
  'новости': [
    {
      key: 'status',
      title: '📢 Статус проекта Voxly: что работает и что в разработке',
      color: BRAND,
      fields: [
        {
          name: '✅ Что уже работает сейчас',
          value:
            '• Локальный чат по текущему серверу и единый **«Общий Трейд-чат RU»**, объединяющий игроков с **основного острова Adopt Me!** и из **Trading Hub**\n' +
            '• **Визуализация предметов в чате:** автоматические иконки петов и предметов с бейджами **M / N / F / R** прямо в ленте сообщений\n' +
            '• **Встроенный WFL-калькулятор** (база актуальных цен `amvgg.com`, русский и английский поиск, режимы `Frost | Ride Pot | Baseless`)\n' +
            '• **TRADER (VIP):** 🔍 **Охота за петом** (до 3 петов со словоформами + звук и подсветка), 🟢 **кнопка `Go`** (мгновенный телепорт на сервер или в Trading Hub игрока), эксклюзивные градиенты рамки ника и реферальная программа `VOX-XXXXXX`\n' +
            '• **Безопасность и порядок:** умная модерация (анти-спам, мат, ссылки), 40 безопасных эмодзи, система жалоб с защитой от ложных репортов и авто-обновление с проверкой `SHA-256`',
          inline: false
        },
        {
          name: '🛠️ Что сейчас в разработке',
          value:
            '• **Авто-сканер трейдов (доработка):** улучшение распознавания сложных сделок на экране',
          inline: false
        }
      ]
    },
    {
      key: 'trade-filters',
      title: '🔍 Умные фильтры и быстрые теги в «Общем Трейд-чате»',
      color: BRAND,
      description:
        'Теперь даже при большом онлайне в «Общем Трейд-чате» легко найти нужную сделку и не потеряться в потоке сообщений:',
      fields: [
        {
          name: '🔎 Поиск по пету или нику',
          value:
            'Введите название питомца на русском или английском (например, «черепаха» или «turtle») либо ник игрока — лента мгновенно скроет всё лишнее.',
          inline: false
        },
        {
          name: '⇄ Фильтр направления (`Все | Ищут | Предлагают`)',
          value:
            '• **Ищут** — покажет сделки, где нужный пет стоит в первой части (Отдаю ...)\n' +
            '• **Предлагают** — покажет сделки, где этого пета предлагают во второй части (→ Мне дают ...)\n' +
            '• **🎯** (для VIP TRADER) — в 1 клик оставляет только сообщения с петами из вашей «Охоты за петом».',
          inline: false
        },
        {
          name: '🏷️ Быстрые теги трейда над строкой ввода',
          value:
            '• **+ Add / + Small Add** — готовы добавить петов или зелья к своей стороне\n' +
            '• **Upgrade** — меняете несколько петов на одного более редкого\n' +
            '• **Downgrade** — меняете одного дорогого пета на несколько хороших подешевле',
          inline: false
        },
        {
          name: '⏸ Умная пауза ленты',
          value:
            'Прокрутите чат вверх или наведите курсор на сообщение — автопрокрутка встанет на паузу, чтобы вы спокойно успели нажать кнопку **Go** или скопировать ник.',
          inline: false
        }
      ]
    }
  ],
  'инфо-и-скачать': [
    {
      title: 'Voxly — русский оверлей и WFL-калькулятор поверх Adopt Me!',
      color: BRAND,
      description:
        '**Что умеет оверлей**\n' +
        '💬 Русский чат по текущему серверу\n' +
        '🌐 «Общий Трейд-чат RU» — объединяет игроков с **основного острова Adopt Me!** и из **Trading Hub**\n' +
        '🖼️ **Иконки петов и предметов** с бейджами **M / N / F / R** прямо в ленте сообщений\n' +
        '🧮 Встроенный WFL-калькулятор (база актуальных цен `amvgg.com`, русский и английский поиск, режимы `Frost | Ride Pot | Baseless`)\n' +
        '🛡️ Умная модерация: анти-спам, мат, ссылки + **40 безопасных эмодзи**\n' +
        '🚩 Система жалоб с защитой от ложных репортов\n' +
        '📋 Копирование ника в 1 клик\n' +
        '🎨 4 бесплатных цвета ника\n' +
        '🔄 Авто-обновление с проверкой `SHA-256`\n\n' +
        '**Как запустить (4 шага)**\n' +
        '1️⃣ Скачать `Voxly-Overlay.exe` с официального сайта — вечная ссылка на актуальный релиз.\n' +
        '2️⃣ Запустить файл. Если Windows SmartScreen насторожится: **«Подробнее» → «Выполнить в любом случае»**.\n' +
        '3️⃣ Подтвердить права администратора — они нужны, чтобы рисовать оверлей поверх окна Roblox.\n' +
        '4️⃣ Зайти в Adopt Me! — оверлей появится автоматически. Сворачивается и закрывается через иконку в системном трее.\n\n' +
        '**Официальные ссылки**\n' +
        `• Сайт: ${SITE}\n` +
        `• Пользовательское соглашение: ${SITE}/terms.html\n` +
        `• Правила использования: ${SITE}/rules.html\n\n` +
        '🟢 Файл проходит проверку в **Kaspersky OpenTIP** — зелёный статус и ссылка на отчёт есть на официальном сайте.\n\n' +
        'Скачивать заново при обновлениях не нужно — клиент сам скачает и поставит новую версию.'
    }
  ],
  'vip-trader': [
    {
      title: 'TRADER (VIP) — охота за петами и трейд на автопилоте',
      color: BRAND,
      description:
        '🔍 **Охота за петом** — отслеживайте до 3 желаемых петов со словоформами в реальном времени. Звуковой сигнал и подсветка **🎯 ОХОТА** не дадут пропустить сделку.\n\n' +
        '🟢 **Кнопка `Go` — телепорт в 1 клик** — мгновенно переносит как на обычный сервер Adopt Me!, так и сразу в нужный **Trading Hub** игрока из общего трейд-чата.\n\n' +
        '🤖 **Авто-сканер трейдов (Beta)** — распознаёт содержимое окна обмена на экране и подсказывает состав сделки.\n\n' +
        '🎨 **Эксклюзивное оформление** — градиенты рамки ника (Золото, Неон, Мега-перелив, Алмаз) и **особый стиль пузыря сообщения** в настройках профиля.\n\n' +
        '🎁 **Реферальная программа (`VOX-XXXXXX`)** — приглашайте друзей и получайте бесплатные часы VIP-доступа.\n\n' +
        '**Активация:** откройте оверлей → кнопка `VIP` в шапке → вставьте ключ `VOXLY-...` → «Активировать». Ключ привязывается к вашему ПК (HWID) и не сгорает после перезапуска.'
    }
  ],
  'правила-и-соглашение': [
    {
      title: 'Правила общения и использования Voxly',
      color: BRAND,
      description:
        '**Запрещено в чате оверлея:**\n' +
        '⛔ Мат, оскорбления и травля участников\n' +
        '🔗 Ссылки и реклама любых сторонних ресурсов\n' +
        '📣 Спам, флуд и капс-крик\n' +
        '🎣 Скам: обман при сделках, фейковые «продажи»\n' +
        '💸 RMT — продажа предметов и петов за реальные деньги\n' +
        '🚩 Ложные жалобы и спам репортами — используйте кнопку жалоб только по делу\n\n' +
        '**Защита от ложных жалоб:** система проверяет каждый репорт. За ложные жалобы и спам репортами наказание приходит автоматически: **предупреждение → мут и блокировка кнопки жалоб**.\n\n' +
        'Нарушения приводят к блокировке чата, ключа или HWID.\n\n' +
        '**Полные документы:**\n' +
        `• Правила использования: ${SITE}/rules.html\n` +
        `• Пользовательское соглашение: ${SITE}/terms.html`
    }
  ]
};

async function ensureCategory() {
  const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  const existing = channels.find((c) => c.type === 4 && c.name === CATEGORY_NAME);
  if (existing) {
    console.log(`[категория] переиспользую "${CATEGORY_NAME}" (${existing.id})`);
    return existing;
  }
  const created = await api('POST', `/guilds/${GUILD_ID}/channels`, {
    name: CATEGORY_NAME,
    type: 4,
    position: 0
  });
  console.log(`[категория] создана "${CATEGORY_NAME}" (${created.id})`);
  return created;
}

async function removeVoiceChannels() {
  const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  const voice = channels.filter((c) => c.type === 2 || c.type === 13); // GUILD_VOICE, GUILD_STAGE
  for (const ch of voice) {
    await api('DELETE', `/channels/${ch.id}`);
    console.log(`[голос] удалён "${ch.name}" (${ch.id})`);
  }
  if (!voice.length) console.log('[голос] лишних голосовых каналов нет');
}

/**
 * Удаляет старые открытые чаты (#баги-и-отзывы, #помощь): сервер переводится
 * в закрытую витрину, обратная связь собирается вне Discord.
 */
async function removeLegacyChatChannels() {
  const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  const legacy = channels.filter((c) => c.type === 0 && REMOVED_CHANNELS.includes(c.name));
  for (const ch of legacy) {
    try {
      await api('DELETE', `/channels/${ch.id}`);
      console.log(`[закрытие] удалён открытый чат #${ch.name} (${ch.id})`);
    } catch (err) {
      console.error(`[закрытие] не удалось удалить #${ch.name}: ${err.message}`);
    }
  }
  if (!legacy.length) console.log('[закрытие] открытых чатов из старой структуры нет');
}

async function ensureChannel(spec, categoryId) {
  const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  await sleep(400); // мягкий темп: не упираться в глобальный лимит
  const payload = {
    name: spec.name,
    type: 0,
    topic: spec.topic,
    parent_id: categoryId || null,
    permission_overwrites: spec.overwrites,
    rate_limit_per_user: 0
  };
  const existing = channels.find((c) => c.type === 0 && c.name === spec.name);
  if (existing) {
    const updated = await api('PATCH', `/channels/${existing.id}`, payload);
    console.log(`[канал] обновлён #${spec.name} (${existing.id}) — read-only витрина`);
    return updated;
  }
  const created = await api('POST', `/guilds/${GUILD_ID}/channels`, payload);
  console.log(`[канал] создан #${spec.name} (${created.id})`);
  return created;
}

/**
 * Сравнение discord-снежинок. ID — 64-битный (больше 2^53), поэтому BigInt,
 * а не Number: иначе «самое свежее» сообщение определяется неверно.
 */
function isNewer(aId, bId) {
  try {
    return BigInt(aId) > BigInt(bId);
  } catch {
    return false;
  }
}

/**
 * Идемпотентно приводит канал к набору embed-карточек из EMBEDS.
 *
 * Раньше функция стирала ВСЕ сообщения бота и публиковала одну карточку —
 * для канала с несколькими постами (#новости) это убивало закреплённый статус
 * проекта. Теперь каждая карточка ищется по заголовку (`key` — для матчинга):
 *   • найдена ровно одна → PATCH (правим текст, не плодя дублей) + закрепление;
 *   • найдено несколько   → оставляем самую новую, дубли удаляем;
 *   • не найдена          → публикуем заново.
 * Сообщения бота, которых нет в EMBEDS, убираются — «старые простыни» не копятся.
 */
async function refreshPosts(channel) {
  const cards = EMBEDS[channel.name];
  if (!cards) return;

  const recent = await api('GET', `/channels/${channel.id}/messages?limit=100`).catch(() => []);
  const messages = Array.isArray(recent) ? recent : [];

  const embedsOf = (m) => (Array.isArray(m.embeds) ? m.embeds : []).filter((e) => e && (e.title || e.description));
  const titleOf = (m) => {
    const first = embedsOf(m)[0];
    return first && typeof first.title === 'string' ? first.title.trim() : '';
  };

  // Какая карточка соответствует сообщению: точное совпадение заголовка,
  // иначе — единственная карточка канала, у которой в живом сообщении нет
  // заголовка (так публиковался embed до появления нескольких постов).
  const cardFor = (m) => {
    const title = titleOf(m);
    const byTitle = cards.find((c) => c.title.trim() === title);
    if (byTitle) return byTitle;
    if (!title && cards.length === 1) return cards[0];
    return null;
  };

  const kept = new Map(); // card.key -> message (самое свежее)
  const duplicates = [];
  const stale = [];

  for (const m of messages) {
    const isBot = m.author && m.author.bot;
    const mentionsOldExe = typeof m.content === 'string' && m.content.includes('Voxly-Portable-x64.exe');
    const card = isBot ? cardFor(m) : null;
    // Системные сообщения (type !== 0) править нельзя, но УДАЛЯТЬ можно —
    // и нужно: прошлая версия публиковала embed и текст отдельными запросами,
    // и от неудачных прогонов остаются пустые системные «хвосты».
    const systemMessage = m.type !== undefined && m.type !== 0;
    const isEmptySystemMessage = systemMessage && !m.content && !(m.embeds || []).length;

    if (!card) {
      if (isEmptySystemMessage || ((isBot || mentionsOldExe) && !systemMessage)) stale.push(m);
      continue;
    }
    if (systemMessage) continue; // карточку в системном сообщении не обновить — оставляем как есть
    const prev = kept.get(card.key);
    if (prev && isNewer(prev.id, m.id)) {
      duplicates.push(m);
    } else {
      if (prev) duplicates.push(prev);
      kept.set(card.key, m);
    }
  }
  for (const m of [...duplicates, ...stale]) {
    await api('DELETE', `/channels/${channel.id}/messages/${m.id}`).catch(() => {});
    await sleep(250);
  }
  if (duplicates.length) console.log(`[пост] #${channel.name}: удалено дублей: ${duplicates.length}`);
  if (stale.length) console.log(`[пост] #${channel.name}: удалено устаревших сообщений: ${stale.length}`);

  for (const card of cards) {
    const existing = kept.get(card.key);
    // key не уходит в Discord: это служебное поле нашей модели.
    const embed = { ...card };
    delete embed.key;
    let msgId = existing && existing.id;
    if (existing) {
      await api('PATCH', `/channels/${channel.id}/messages/${existing.id}`, { embeds: [embed] });
      console.log(`[пост] #${channel.name}: «${card.title}» обновлён (${existing.id})`);
    } else {
      const created = await api('POST', `/channels/${channel.id}/messages`, { embeds: [embed] });
      msgId = created.id;
      console.log(`[пост] #${channel.name}: «${card.title}» опубликован (${created.id})`);
      await sleep(250);
    }
    await api('PUT', `/channels/${channel.id}/pins/${msgId}`);
  }
}

/**
 * Порядок внутри категории: #инфо-и-скачать сверху, сразу под ним — #новости,
 * далее #vip-trader и #правила-и-соглашение. Идемпотентно (position по порядку).
 */
async function arrangeChannelOrder(channelIds) {
  for (let i = 0; i < channelIds.length; i++) {
    await api('PATCH', `/channels/${channelIds[i]}`, { position: i });
    await sleep(300);
  }
  console.log(`[порядок] ${channelIds.length} каналов выстроены в инфо-секции`);
}

/**
 * Итоговая проверка через API: все каналы на месте, @everyone read-only,
 * в каждом ровно одно embed-сообщение от бота (без дублей).
 */
async function verifyChannels(channels) {
  console.log('\n[проверка] каналы, права и embed-сообщения:');
  let ok = true;

  const guildChannels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  for (const spec of CHANNELS) {
    const live = guildChannels.find((c) => c.type === 0 && c.name === spec.name);
    if (!live) {
      console.error(`  ✗ #${spec.name}: канал не найден`);
      ok = false;
      continue;
    }

    const ow = (live.permission_overwrites || []).find((o) => o.id === GUILD_ID);
    const allow = ow ? BigInt(ow.allow) : 0n;
    const deny = ow ? BigInt(ow.deny) : 0n;
    const canView = (allow & P.VIEW_CHANNEL) !== 0n;
    const canSend = (allow & P.SEND_MESSAGES) !== 0n && (deny & P.SEND_MESSAGES) !== 0n;
    const readOnly = canView && !canSend;

    const msgs = await api('GET', `/channels/${live.id}/messages?limit=100`).catch(() => []);
    const botEmbeds = (Array.isArray(msgs) ? msgs : []).filter(
      (m) => m.author && m.author.bot && Array.isArray(m.embeds) && m.embeds.length > 0
    );
    // Ожидаем ровно по одному embed-сообщению на карточку из EMBEDS
    // (#новости — два поста, остальные каналы — по одному). Больше — дубли.
    const expected = (EMBEDS[spec.name] || []).length;

    const status = readOnly && botEmbeds.length === expected;
    ok = ok && status;
    console.log(
      `  ${status ? '✓' : '✗'} #${spec.name} (${live.id}) — ${readOnly ? 'read-only' : 'права НЕ read-only'}, ` +
        `embed-сообщений бота: ${botEmbeds.length} (ожидается ${expected})`
    );
  }
  return ok;
}

async function setGuildIcon() {
  const iconPath = path.resolve(__dirname, '..', '..', 'client', 'assets', 'icon.png');
  if (!fs.existsSync(iconPath)) {
    console.log('[иконка] client/assets/icon.png не найден — пропускаю');
    return;
  }
  const base64 = fs.readFileSync(iconPath).toString('base64');
  const dataUri = `data:image/png;base64,${base64}`;
  try {
    await api('PATCH', `/guilds/${GUILD_ID}`, { icon: dataUri });
    console.log('[иконка] аватар сервера обновлён');
  } catch (err) {
    console.error(`[иконка] не удалось обновить: ${err.message}`);
    throw err;
  }
}

async function ensureInvite(channel) {
  // max_age: 0 и max_uses: 0 — бессрочная ссылка без лимита входов.
  const invite = await api('POST', `/channels/${channel.id}/invites`, {
    max_age: 0,
    max_uses: 0,
    unique: false
  });
  return `https://discord.gg/${invite.code}`;
}

async function main() {
  console.log(`[start] сервер ${GUILD_ID}, API v10`);

  const me = await api('GET', '/users/@me');
  console.log(`[бот] авторизован как ${me.username} (${me.id})`);

  const guild = await api('GET', `/guilds/${GUILD_ID}`);
  console.log(`[сервер] ${guild.name}`);

  await setGuildIcon();
  await removeVoiceChannels();
  await removeLegacyChatChannels();

  const category = await ensureCategory();
  const channels = [];
  for (const spec of CHANNELS) {
    channels.push(await ensureChannel(spec, category.id));
  }

  for (const ch of channels) {
    await refreshPosts(ch);
  }

  // Инфо-секция: #инфо-и-скачать → #новости → #vip-trader → #правила-и-соглашение.
  await arrangeChannelOrder(channels.map((c) => c.id));

  const infoChannel = channels.find((c) => c.name === 'инфо-и-скачать');
  const inviteUrl = await ensureInvite(infoChannel);

  const verified = await verifyChannels(channels);

  console.log('\n================ ГОТОВО ================');
  console.log(`invite: ${inviteUrl}`);
  console.log(`проверка: ${verified ? 'ВСЁ ОК' : 'ЕСТЬ РАСХОЖДЕНИЯ (см. выше)'}`);
  console.log('=======================================');
  if (!verified) process.exitCode = 2;
}

main().catch(async (err) => {
  console.error('\n[ОШИБКА]', err.message);
  if (err.status === 401) console.error('→ Токен недействителен или сброшен. Перевыпустите в Developer Portal.');
  if (err.status === 403) console.error('→ У бота нет прав. Нужны: Manage Channels, Manage Roles, Manage Guild, Create Instant Invite, Manage Messages.');
  if (err.status === 404) console.error('→ Бот не добавлен на сервер или GUILD_ID неверный.');
  process.exit(1);
});
