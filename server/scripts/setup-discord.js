#!/usr/bin/env node
/**
 * One-off Discord server setup for Voxly.
 *
 * Uses plain fetch against Discord REST API v10 — no discord.js, no deps.
 *
 * Usage:
 *   BOT_TOKEN="<bot token>" GUILD_ID="<server id>" node server/scripts/setup-discord.js
 *   ... or pass them as --token / --guild flags.
 *
 * Never commit the token: pass it via env or the flags; nothing is written to disk.
 *
 * The script is idempotent: channels are looked up by name, existing ones are
 * reused (permissions/moderated are patched), pins are only added when absent.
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
  const token = (process.env.BOT_TOKEN || flag('token') || '').trim();
  if (!token) {
    throw new Error(
      'BOT_TOKEN не задан. Запуск: BOT_TOKEN="<токен>" GUILD_ID="<id сервера>" node server/scripts/setup-discord.js'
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
  const id = (process.env.GUILD_ID || flag('guild') || '').trim();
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
  USE_EXTERNAL_EMOJIS: 1n << 18n,
  ADD_REACTIONS: 1n << 6n,
  MENTION_EVERYONE: 1n << 17n,
  MANAGE_MESSAGES: 1n << 13n,
  CREATE_PUBLIC_THREADS: 1n << 34n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n
};

function bits(...list) {
  return list.reduce((acc, bit) => acc | bit, 0n).toString();
}

/** allow/deny for @everyone. Read-only channels deny send-family bits explicitly. */
function everyoneOverwrites(allow, deny) {
  return [{ id: GUILD_ID, type: 0, allow: allow.toString(), deny: deny.toString() }];
}

const READ_ONLY = everyoneOverwrites(
  P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.ADD_REACTIONS,
  P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS | P.CREATE_PUBLIC_THREADS | P.MENTION_EVERYONE
);

const OPEN_CHAT = everyoneOverwrites(
  P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.SEND_MESSAGES | P.ATTACH_FILES |
    P.EMBED_LINKS | P.ADD_REACTIONS | P.USE_EXTERNAL_EMOJIS | P.SEND_MESSAGES_IN_THREADS,
  P.MENTION_EVERYONE
);

const CATEGORY_NAME = 'Voxly';

const CHANNELS = [
  {
    name: 'инфо-и-скачать',
    topic: 'Описание Voxly Overlay, первый запуск и статус обновлений.',
    overwrites: READ_ONLY
  },
  {
    name: 'vip-trader',
    topic: 'Статус TRADER (VIP): авто-сканер трейдов и золотой ник в чате.',
    overwrites: READ_ONLY
  },
  {
    name: 'баги-и-отзывы',
    topic: 'Скриншоты и баг-репорты. Медленный режим: 30 секунд.',
    overwrites: OPEN_CHAT,
    rateLimitPerUser: 30
  },
  {
    name: 'помощь',
    topic: 'Вопросы по запуску оверлея и активации ключей TRADER.',
    overwrites: OPEN_CHAT
  }
];

const POSTS = {
  'инфо-и-скачать': [
    '**🎮 Voxly Overlay — чат и торговля в Adopt Me**',
    '',
    '**Что это:** прозрачный оверлей поверх Roblox. Чат «Текущий сервер» + общий трейд-чат RU,' +
      ' калькулятор WFL и скан трейда.',
    '',
    '**Первый запуск:**',
    '1. Скачайте `Voxly-Portable-x64.exe` и положите в отдельную папку (переносить можно вместе с папкой).',
    '2. Запустите — Windows спросит права администратора (нужно для оверлея над игрой).',
    '3. Зайдите в Adopt Me: иконка появится в системном трее, а оверлей всплывёт над игрой.',
    '4. Окно закрывается только через трей (правый клик → «Выход»).',
    '',
    '**Обновления ставятся автоматически:** клиент сам проверяет новую версию и показывает баннер' +
      ' «Доступно обновление». Скачивать заново ничего не нужно.',
    '',
    '**Русский поиск:** в WFL можно искать по-русски — `череп`, `кристал эгг`, `райд зелье`.',
    '',
    'Проблемы — в #баги-и-отзывы, вопросы по установке — в #помощь.'
  ].join('\n'),
  'vip-trader': [
    '**⭐ Статус TRADER (VIP)**',
    '',
    'Что входит:',
    '• Золотой ник и тег **TRADER** в чате — вас видно, вам доверяют.',
    '• Авто-сканер трейдов (**Beta**): оверлей распознаёт предметы в открытом окне трейда,' +
      ' заполняет WFL-калькулятор за вас и считает ценность сделки.',
    '• Привязка ключа к вашему ПК — статус сохраняется после перезапуска и переустановки.',
    '',
    '**Как активировать:**',
    '1. Откройте оверлей → кнопка **VIP** в шапке.',
    '2. Вставьте ключ `VOXLY-XXXX-XXXX-XXXX` → «Активировать».',
    '3. Ключ привязывается к этому ПК при первой активации, срок начинает идти с неё же.',
    '',
    '**Купить ключ:** <ссылка на покупку будет добавлена здесь>',
    '',
    'Сканер трейдов пока в Beta: возможны неточности на похожих петах. Баг-репорты — в #баги-и-отзывы.'
  ].join('\n'),
  'баги-и-отзывы': [
    '**🐞 Баги, скриншоты и отзывы**',
    '',
    'Пишите сюда, если что-то работает криво. Чтобы починить быстрее, приложите:',
    '• скриншот или короткое видео окна Voxly (и Roblox, если проблема в оверлее);',
    '• версию из шапки оверлея (`Voxly v0.7.x`);',
    '• что делали перед багом — какой трейд, какая вкладка, был ли скан.',
    '',
    'Медленный режим 30 секунд: одно вдумчивое сообщение вместо десяти мелких спасибо 🙏',
    '',
    'Отзывы и идеи тоже сюда — читаем всё.'
  ].join('\n'),
  'помощь': [
    '**❓ Помощь по установке и ключам**',
    '',
    'Спрашивайте здесь:',
    '• оверлей не появляется над игрой / не виден в игре;',
    '• антивирус или SmartScreen ругается на Portable-сборку;',
    '• ключ не активируется, ошибка `INVALID_KEY` / `HWID_MISMATCH` / `EXPIRED`;',
    '• чат пишет «Восстанавливаем связь с сервером».',
    '',
    'Приложите текст ошибки и версию клиента — так ответим быстрее.'
  ].join('\n')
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
 * Removes the stock Discord scaffolding users always end up with: empty
 * default categories ("Текстовые каналы" / "Голосовые каналы" / Text Channels)
 * and the auto-created `#основной` / `#general` when it carries no messages.
 * Channels we created live under the Voxly category and are never touched.
 */
async function cleanupStockChannels() {
  const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);
  const ours = new Set([CATEGORY_NAME, ...CHANNELS.map((c) => c.name)]);
  const stockNames = new Set(['основной', 'general', 'текстовые каналы', 'голосовые каналы',
    'text channels', 'voice channels', 'правила', 'rules']);

  for (const ch of channels) {
    const name = String(ch.name || '').toLowerCase();
    if (ours.has(ch.name)) continue;
    const isCategory = ch.type === 4;
    const isEmptyCategory = isCategory && !channels.some((c) => c.parent_id === ch.id);
    const isStockChannel = ch.type === 0 && stockNames.has(name);

    if (!isEmptyCategory && !isStockChannel) continue;

    if (isStockChannel) {
      const msgs = await api('GET', `/channels/${ch.id}/messages?limit=10`).catch(() => []);
      // type 7 (GUILD_MEMBER_JOIN) — служебная плашка о боте, не пользовательский контент.
      const real = Array.isArray(msgs) ? msgs.filter((m) => m.type !== 7 && m.type !== 8) : [];
      if (real.length > 0) {
        console.log(`[чистка] #${ch.name}: есть сообщения, оставляю`);
        continue;
      }
    }
    try {
      await api('DELETE', `/channels/${ch.id}`);
      console.log(`[чистка] удалён "${ch.name}" (${ch.id})`);
    } catch (err) {
      console.error(`[чистка] не удалось удалить "${ch.name}": ${err.message}`);
    }
  }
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
    rate_limit_per_user: spec.rateLimitPerUser || 0
  };
  const existing = channels.find((c) => c.type === 0 && c.name === spec.name);
  if (existing) {
    const updated = await api('PATCH', `/channels/${existing.id}`, payload);
    console.log(`[канал] обновлён #${spec.name} (${existing.id})`);
    return updated;
  }
  const created = await api('POST', `/guilds/${GUILD_ID}/channels`, payload);
  console.log(`[канал] создан #${spec.name} (${created.id})`);
  return created;
}

async function publishPost(channel) {
  const text = POSTS[channel.name];
  if (!text) return;

  // Дедуп по реальной истории: GET /channels/:id/pins отдаёт {items:[...]} и на
  // части серверов приходит пустым, поэтому сверяемся с последними сообщениями.
  const recent = await api('GET', `/channels/${channel.id}/messages?limit=50`).catch(() => []);
  const head = text.slice(0, 40);
  const already = (Array.isArray(recent) ? recent : []).some(
    (m) => m.author && m.author.bot && typeof m.content === 'string' &&
      m.content.slice(0, 40) === head
  );
  if (already) {
    console.log(`[пост] #${channel.name}: сообщение уже опубликовано, пропускаю`);
    return;
  }

  const msg = await api('POST', `/channels/${channel.id}/messages`, { content: text });
  await api('PUT', `/channels/${channel.id}/pins/${msg.id}`);
  console.log(`[пост] #${channel.name}: опубликовано и закреплено (${msg.id})`);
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
  console.log(`[бот] авторизован как ${me.username}#${me.discriminator || '0'} (${me.id})`);

  const guild = await api('GET', `/guilds/${GUILD_ID}`);
  console.log(`[сервер] ${guild.name} (участников: ${guild.approximate_member_count || '?'})`);

  await setGuildIcon();
  await removeVoiceChannels();

  const category = await ensureCategory();
  const channels = [];
  for (const spec of CHANNELS) {
    channels.push(await ensureChannel(spec, category.id));
  }

  for (const ch of channels) {
    await publishPost(ch);
  }

  // Чистка стандартных заготовок — только после того, как наши каналы на месте.
  await cleanupStockChannels();

  const infoChannel = channels.find((c) => c.name === 'инфо-и-скачать');
  const inviteUrl = await ensureInvite(infoChannel);

  console.log('\n================ ГОТОВО ================');
  console.log(`invite: ${inviteUrl}`);
  console.log('=======================================');
}

main().catch(async (err) => {
  console.error('\n[ОШИБКА]', err.message);
  if (err.status === 401) console.error('→ Токен недействителен или сброшен. Перевыпустите в Developer Portal.');
  if (err.status === 403) console.error('→ У бота нет прав. Нужны: Manage Channels, Manage Roles, Manage Guild, Create Instant Invite.');
  if (err.status === 404) console.error('→ Бот не добавлен на сервер или GUILD_ID неверный.');
  process.exit(1);
});
