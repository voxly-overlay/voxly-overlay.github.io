'use strict';

// ============================================================================
// Roblox RU Chat Overlay — backend (Express + Socket.IO)
// Temporary data (users, mutes, reports) is stored in memory by design.
// ============================================================================

// ===== Telegram admin notifications (fill to enable) ========================
const TELEGRAM_BOT_TOKEN = ''; // example: '123456789:AA...'
const TELEGRAM_CHAT_ID = '';   // example: '123456789'
// ============================================================================

const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');
const { checkMessage, normalizeText, MAX_MESSAGE_LENGTH } = require('./moderation');
const { createTelegramNotifier } = require('./telegram');
const valuesService = require('./valuesService');
const iconIndexService = require('./iconIndexService');
const traderService = require('./traderService');
const referralService = require('./referralService');
const frameStyles = require('./frameStyles');
const joinLink = require('./joinLink');
const vipAccess = require('./vipAccess');
const adminAuth = require('./adminAuth');
const updateService = require('./updateService');
const reportsService = require('./reportsService');
const itemIconProxy = require('./itemIconProxy');
const clientShopService = require('./clientShopService');
const moderationState = require('./moderationState');

const PORT = Number(process.env.PORT || 3000);
const RATE_LIMIT_MS = 2500;
// 0.9.19: «Общий Трейд-чат RU» (game_universe_383310974) живёт на 100-500
// игроков, поэтому у него отдельные, адаптивные лимиты. Локальный «Текущий
// сервер» остаётся на быстром RATE_LIMIT_MS.
const TRADE_RATE_LIMIT_MS = 15 * 1000;
// 0.9.50: минимальный интервал анонса входа владельца «Выделения трейда».
// 0.9.63: персональный анти-спам анонса входа — только пара «комната + hwid».
// Глобального кулдауна на комнату больше нет: он на 10 минут глушил нормальные
// переходы между серверами и «крал» анонс у другого владельца стиля.
const ENTER_ANNOUNCE_ANTISPAM_MS = 30 * 1000;
const TRADE_RATE_LIMIT_VIP_MS = 8 * 1000;
const TRADE_DUPLICATE_WINDOW_MS = 60 * 1000;
const TRADE_DUPLICATE_WINDOW_VIP_MS = 30 * 1000;
const MUTE_MS = 60 * 60 * 1000;
const REPORT_WINDOW_MS = 15 * 60 * 1000;
const REPORT_THRESHOLD = 3;
const HISTORY_LIMIT = 100;
// Кольцевой буфер контекста для карточек жалоб (8 последних сообщений в снимке).
const CONTEXT_BUFFER_LIMIT = 30;
const TRADER_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const TRADER_ATTEMPT_MAX = 12;

const notifyTelegram = createTelegramNotifier({
  token: TELEGRAM_BOT_TOKEN,
  chatId: TELEGRAM_CHAT_ID
});

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingTimeout: 20000,
  pingInterval: 10000
});

/** @type {Map<string, {socketId:string, username:string, userId:string, placeId:string, jobId:string, hwid:string, joinedAt:number}>} */
const users = new Map();
// 0.9.50: последний анонс входа по комнате (анти-спам «фишки входа»).
const enterAnnouncedAt = new Map();
/** @type {Map<string, number>} hwid -> mute until timestamp */
const mutedHwids = new Map();
/** @type {Map<string, number>} lowercased username -> mute until timestamp */
const mutedUsernames = new Map();
/** @type {Map<string, Set<string>>} hwid -> постоянный бан, IP-адреса в наборе */
const bannedByHwid = new Map();
/** @type {Map<string, number>} ip -> ban until timestamp (постоянный бан = Infinity) */
const bannedIps = new Map();
/** @type {Map<string, number>} hwid -> last message timestamp */
const rateLimits = new Map();
/** @type {Map<string, number>} `trade:hwid` -> last message timestamp (трейд-чат) */
const tradeRateLimits = new Map();
/** @type {Map<string, {text:string, at:number}>} `trade:hwid` -> последнее объявление */
const tradeLastMessages = new Map();
/** @type {Map<string, string>} hwid -> normalized last message */
const lastMessages = new Map();
/** @type {Array<{targetUsername:string,targetHwid:string,reporterUsername:string,reporterId:string,reason:string,lastMessage:string,at:number}>} */
const reports = [];
/** @type {Map<string, Array<object>>} room -> recent messages */
const history = new Map();
/** @type {Map<string, Array<object>>} room -> последние 30 сообщений (контекст жалоб) */
const contextBuffers = new Map();
/** @type {Map<string, {count:number, resetAt:number}>} hwid -> activation attempts */
const traderAttempts = new Map();
/**
 * 0.9.65: последний HWID, с которым игрок был онлайн (lowercased ник → hwid).
 * Нужен для жалоб на офлайн-игрока: клиентский `payload.targetHwid` больше
 * не принимается, иначе тремя поддельными HWID можно было забанить любого.
 * @type {Map<string, string>}
 */
const knownHwids = new Map();

// ===== 0.9.65: персист мутов/банов ==========================================
// Источник — server/data/moderation.json (override MODERATION_FILE).
{
  const saved = moderationState.load();
  for (const [hwid, until] of saved.mutedHwids) mutedHwids.set(hwid, until);
  for (const [name, until] of saved.mutedUsernames) mutedUsernames.set(name, until);
  for (const [hwid, ips] of saved.bannedHwids) bannedByHwid.set(hwid, ips);
  for (const [ip, until] of saved.bannedIps) bannedIps.set(ip, until);
}

function persistModeration() {
  moderationState.save({ mutedHwids, mutedUsernames, bannedByHwid, bannedIps });
}

/**
 * 0.9.65: настоящий постоянный бан (HWID + IP + ник), а не 10-летний мут.
 * Раньше авто-эскалация ставила `mutedHwids = now + 10 лет`, поэтому
 * `isBanned()` при переподключении возвращал false, и бан обходился рестартом.
 */
function banIdentity({ hwid, username, ip } = {}) {
  const targetHwid = String(hwid || '').slice(0, 128);
  const nameLower = String(username || '').trim().toLowerCase();
  const targetIp = String(ip || '').slice(0, 64);
  if (targetHwid) {
    if (!bannedByHwid.has(targetHwid)) bannedByHwid.set(targetHwid, new Set());
    mutedHwids.set(targetHwid, Infinity);
  }
  if (nameLower) mutedUsernames.set(nameLower, Infinity);
  if (targetIp) {
    bannedIps.set(targetIp, Infinity);
    if (targetHwid) bannedByHwid.get(targetHwid).add(targetIp);
  }
  persistModeration();
  return { hwid: targetHwid, username: nameLower, ip: targetIp };
}

/** Разослать `you_banned` и отключить все живые сокеты забаненного. */
function disconnectBanned({ hwid, username, ip } = {}) {
  const targetHwid = String(hwid || '');
  const nameLower = String(username || '').trim().toLowerCase();
  const targetIp = String(ip || '');
  let kicked = 0;
  for (const [sid, u] of users) {
    const isTarget = (targetHwid && u.hwid === targetHwid)
      || (nameLower && u.username.toLowerCase() === nameLower)
      || (targetIp && u.ip === targetIp)
      || (u.ip && bannedIps.get(u.ip) === Infinity);
    if (!isTarget) continue;
    io.to(sid).emit('you_banned', {
      reason: 'Постоянная блокировка: нарушение правил чата Voxly.'
    });
    try {
      const s = io.sockets.sockets.get(sid);
      if (s) s.disconnect(true);
      kicked += 1;
    } catch (err) {
      console.error('[ban] disconnect failed:', err.message);
    }
  }
  return kicked;
}

// ===== Авто-варны фильтра модерации =========================================
// Скользящее окно 10 минут: 1-й и 2-й блок — предупреждение, 3-й — авто-мут
// на 15 минут и сброс счётчика. Вечный бан по фильтру НЕ выдаётся никогда.
const MOD_WARN_WINDOW_MS = 10 * 60 * 1000;
const MOD_WARN_LIMIT = 3;
const MOD_AUTOMUTE_MS = 15 * 60 * 1000;
// Коды, дающие варн: всё содержательное содержимое сообщения. EMPTY/TOO_LONG/
// RATE_LIMIT/DUPLICATE/MUTED обрабатываются отдельными ветками.
const FILTER_WARN_CODES = new Set([
  'CONTACT', 'DIGIT_RUN', 'NUMBER_WORDS',
  'PROFANITY', 'NSFW', 'SCAM', 'SEXUAL_EMOJI', 'SEXUAL_SEQUENCE', 'EMOJI_SPAM'
]);
/** @type {Map<string, {count:number, resetAt:number}>} hwid (или ip) -> модерационные варны */
const modWarns = new Map();

function modWarnKeyFor(user) {
  if (user && user.hwid) return `hwid:${user.hwid}`;
  if (user && user.ip) return `ip:${user.ip}`;
  return `socket:${user && user.socketId ? user.socketId : 'unknown'}`;
}

/**
 * Учитывает срабатывание фильтра и, если нужно, ставит авто-мут.
 * @returns {{count:number, autoMuted:boolean, mutedUntil:number}}
 */
function registerModerationWarn(user, now = Date.now()) {
  const key = modWarnKeyFor(user);
  const state = modWarns.get(key);
  const fresh = !state || now >= state.resetAt;
  const count = fresh ? 1 : state.count + 1;

  if (count >= MOD_WARN_LIMIT) {
    const until = now + MOD_AUTOMUTE_MS;
    if (user.hwid) mutedHwids.set(user.hwid, until);
    if (user.username) mutedUsernames.set(user.username.toLowerCase(), until);
    persistModeration();
    modWarns.set(key, { count: 0, resetAt: 0 });
    console.log(
      `[automod] ${user.username || 'unknown'} → авто-мут 15 мин ` +
      `(3 срабатывания фильтра за 10 мин, until ${new Date(until).toISOString()})`
    );
    return { count: MOD_WARN_LIMIT, autoMuted: true, mutedUntil: until };
  }

  modWarns.set(key, { count, resetAt: fresh ? now + MOD_WARN_WINDOW_MS : state.resetAt });
  return { count, autoMuted: false, mutedUntil: 0 };
}

// Чистка протухших записей: без неё Map растёт на каждом уникальном HWID/IP.
setInterval(() => {
  const now = Date.now();
  for (const [key, state] of modWarns) {
    if (!state.resetAt || now >= state.resetAt) modWarns.delete(key);
  }
}, 60 * 1000).unref?.();


let messageCounter = 0;
let sessionReports = 0;

const COLORS = ['#38bdf8', '#fbbf24', '#f472b6', '#4ade80', '#a78bfa', '#fb923c', '#22d3ee', '#e879f9'];

function colorFor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length];
}

function keyFor(user) {
  return user.hwid || `socket:${user.socketId}`;
}

function serverRoom(placeId, jobId) {
  return `server_${placeId}_${jobId}`;
}

// 0.9.16: единый «Общий Трейд-чат RU» — одна комната на всю вселенную Adopt Me!.
// Телепорт остров ⇄ Trading Hub меняет placeId, но трейд-лента у покупателя и
// продавца общая: иначе сообщение из хаба не доходит до острова и наоборот.
// Фактический placeId/jobId отправителя НЕ теряется — он живёт в сообщении
// (`placeId` и `join: { placeId, jobId }`) и используется кнопкой «Go».
const ADOPT_ME_UNIVERSE_ID = '383310974'; // universeId Adopt Me!
// Параметр оставлен намеренно: все точки, где раньше строился ключ по плейсу
// (`socket.join`, история, `io.to`), продолжают передавать placeId игрока, и
// ключ не зависит от того, на каком плейсе вселенной он сейчас находится.
function gameRoom() {
  return `game_universe_${ADOPT_ME_UNIVERSE_ID}`;
}

function publicUser(user) {
  return {
    username: user.username,
    userId: user.userId,
    placeId: user.placeId,
    jobId: user.jobId
  };
}

function muteUntilFor(user) {
  const byHwid = user.hwid ? (mutedHwids.get(user.hwid) || 0) : 0;
  const byName = user.username ? (mutedUsernames.get(user.username.toLowerCase()) || 0) : 0;
  const byIp = user.ip ? (bannedIps.get(user.ip) || 0) : 0;
  // 0.9.18: мут, наложенный лестницей за ложные жалобы (живёт в report-stats.json).
  const byFalse = user.hwid ? reportsService.falseReportMuteUntilFor(user.hwid) : 0;
  return Math.max(byHwid, byName, byIp, byFalse);
}

/** Постоянный бан по HWID или IP (выдан из админки). */
function isBanned(user) {
  if (!user) return false;
  if (user.hwid && bannedByHwid.has(user.hwid)) return true;
  if (user.ip && bannedIps.get(user.ip) > Date.now()) return true;
  if (user.hwid && (mutedHwids.get(user.hwid) || 0) === Infinity) return true;
  return false;
}

function rememberMessage(room, message) {
  if (!history.has(room)) history.set(room, []);
  const list = history.get(room);
  list.push(message);
  if (list.length > HISTORY_LIMIT) list.splice(0, list.length - HISTORY_LIMIT);

  // Отдельный кольцевой буфер (30 сообщений) — сырьё для снимка контекста жалобы.
  if (!contextBuffers.has(room)) contextBuffers.set(room, []);
  const context = contextBuffers.get(room);
  context.push({
    id: message.id,
    author: message.author,
    userId: message.userId,
    text: message.text,
    frameStyle: message.frameStyle,
    isTrader: message.isTrader,
    ts: message.ts
  });
  if (context.length > CONTEXT_BUFFER_LIMIT) context.splice(0, context.length - CONTEXT_BUFFER_LIMIT);
}

/** Последние N сообщений комнаты с флагом «это сообщение обвиняемого». */
function contextSnapshot(room, targetUsername, limit = 8) {
  const list = contextBuffers.get(room) || [];
  const nameLower = String(targetUsername || '').toLowerCase();
  return list.slice(-limit).map((m) => ({
    author: m.author,
    text: m.text,
    ts: m.ts,
    isTarget: String(m.author || '').toLowerCase() === nameLower
  }));
}

/** Все сообщения этого чата для комнаты, в которой находится цель. */
function roomForUser(user, channel) {
  if (!user) return '';
  return channel === 'trade' || !user.jobId
    ? gameRoom(user.placeId)
    : serverRoom(user.placeId, user.jobId);
}

function historyFor(room) {
  return history.get(room) || [];
}

function pruneReports(now) {
  while (reports.length && reports[0].at < now - REPORT_WINDOW_MS) reports.shift();
}

function traderAttemptAllowed(hwid, now) {
  const key = String(hwid || 'unknown');
  const entry = traderAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    traderAttempts.set(key, { count: 1, resetAt: now + TRADER_ATTEMPT_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= TRADER_ATTEMPT_MAX;
}

// Overlay users online across the whole app (all places, jobs and rooms).
// 0.9.65: считаем УНИКАЛЬНЫЕ HWID, а не сокеты. Окно магазина открывает
// второй сокет с той же идентичностью, и раньше один игрок давал «+1 онлайн».
function totalOnlineCount() {
  try {
    const identities = new Set();
    for (const user of users.values()) {
      identities.add(user.hwid ? `hwid:${user.hwid}` : `socket:${user.socketId}`);
    }
    if (identities.size > 0) return identities.size;
    // Пока users пуст (сервер только поднялся) — транспортный счётчик.
    const namespaceCount = io.sockets && io.sockets.sockets ? io.sockets.sockets.size : 0;
    if (namespaceCount > 0) return namespaceCount;
    return Number(io.engine && io.engine.clientsCount) || 0;
  } catch (err) {
    console.error('[online]', err.message);
    return users.size;
  }
}

/** Уникальные игроки (по HWID) в наборе записей users. */
function uniqueOnlineWhere(predicate) {
  const identities = new Set();
  for (const user of users.values()) {
    if (!predicate(user)) continue;
    identities.add(user.hwid ? `hwid:${user.hwid}` : `socket:${user.socketId}`);
  }
  return identities.size;
}

/**
 * 0.9.65: кто именно сейчас онлайн. Один игрок может держать два сокета
 * (оверлей + окно магазина), поэтому группируем по HWID и сливаем поля.
 */
function onlineSnapshot() {
  const byIdentity = new Map();
  const now = Date.now();
  for (const user of users.values()) {
    const id = user.hwid ? `hwid:${user.hwid}` : `socket:${user.socketId}`;
    const current = byIdentity.get(id);
    if (current) {
      current.sockets += 1;
      current.joinedAt = Math.min(current.joinedAt, user.joinedAt || now);
      continue;
    }
    byIdentity.set(id, {
      username: user.username,
      userId: user.userId || null,
      hwidMasked: maskHwid(user.hwid),
      placeId: user.placeId,
      jobId: user.jobId,
      frameStyle: user.frameStyle,
      isTrader: traderService.isTraderHwid(user.hwid),
      sockets: 1,
      joinedAt: user.joinedAt || now
    });
  }
  return [...byIdentity.values()].sort((a, b) => a.joinedAt - b.joinedAt);
}

/** Короткий HWID: первые и последние символы, без полного значения. */
function maskHwid(hwid) {
  const value = String(hwid || '');
  if (!value) return '—';
  if (value.length <= 12) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

async function broadcastOnline(placeId, jobId) {
  try {
    const totalOnline = totalOnlineCount();
    const sRoom = serverRoom(placeId, jobId);
    io.to(sRoom).emit('online_count', {
      count: uniqueOnlineWhere((u) => u.placeId === placeId && u.jobId === jobId),
      totalOnline,
      placeId,
      jobId
    });

    const gRoom = gameRoom(placeId);
    io.to(gRoom).emit('game_online_count', {
      count: uniqueOnlineWhere((u) => u.placeId === placeId),
      totalOnline,
      placeId
    });
  } catch (err) {
    console.error('[online]', err.message);
  }
}

app.get('/', (_req, res) => {
  res.json({
    name: 'Roblox RU Chat Overlay Server',
    status: 'ok',
    users: users.size,
    reports: reports.length,
    uptime: Math.round(process.uptime())
  });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, users: users.size, reports: reports.length, uptime: Math.round(process.uptime()) });
});

// Adopt Me value database for the WFL calculator (built-in + amvgg refresh).
app.get('/api/values', (_req, res) => {
  try {
    const payload = valuesService.getValues();
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(payload);
  } catch (err) {
    console.error('[values] GET /api/values failed:', err.message);
    res.status(500).json({ error: 'values_unavailable' });
  }
});

// Icon fingerprints for the VIP trade scanner (server/iconIndexService.js).
app.get('/api/icon-hashes', (_req, res) => {
  try {
    const payload = iconIndexService.getIndex();
    res.set('Cache-Control', 'public, max-age=21600');
    res.json(payload);
  } catch (err) {
    console.error('[icons] GET /api/icon-hashes failed:', err.message);
    res.status(500).json({ error: 'icon_index_unavailable' });
  }
});

// 0.9.4: заглушки иконок зелий для чата/WFL. amvgg не публикует
// /items/Fly-A-Pet Potion.webp, поэтому клиент берёт реальные картинки зелий
// из server/data/fallback-icons (ride-potion.webp / fly-potion.webp).
const POTION_ICON_FILES = new Map([
  ['ride-potion', 'ride-potion.webp'],
  ['fly-potion', 'fly-potion.webp']
]);
// 0.9.6: иконки предметов с amvgg через свой origin (клиент берёт их из
// /api/amvgg-icons/, а не hotlink'ом — тот путь не рисовался в оверлее).
app.get('/api/amvgg-icons/:name', (req, res) => {
  itemIconProxy.handleIconRequest(req, res);
});

app.get('/api/item-icons/:name', (req, res) => {
  const key = String((req.params && req.params.name) || '').toLowerCase().replace(/\.webp$/, '');
  const fileName = POTION_ICON_FILES.get(key);
  if (!fileName) {
    res.status(404).json({ error: 'icon_not_found' });
    return;
  }
  res.sendFile(path.join(iconIndexService.FALLBACK_ICON_DIR, fileName), (err) => {
    if (err && !res.headersSent) {
      console.error('[icons] GET /api/item-icons failed:', err.message);
      res.status(404).json({ error: 'icon_not_found' });
    }
  });
});

// ===== Portable client auto-update ==========================================
// Metadata for the client updater: newest .exe in server/updates (or latest.json).
app.get('/api/version', (_req, res) => {
  try {
    const latest = updateService.getLatest();
    res.set('Cache-Control', 'no-store');
    res.json(latest);
  } catch (err) {
    console.error('[updates] GET /api/version failed:', err.message);
    res.status(500).json({ error: 'update_unavailable' });
  }
});

// Update binaries. express.static already sends Content-Length and supports
// Range requests; the MIME type is forced so the client can show progress.
app.use(
  '/updates',
  express.static(updateService.updatesDir, {
    fallthrough: false,
    setHeaders(res, filePath) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
      res.setHeader('Cache-Control', 'no-cache');
    }
  })
);

// ===== Ник-рамки и рефералы (0.8.0) =========================================
app.get('/api/frames', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ ok: true, ...frameStyles.catalog(), default: frameStyles.DEFAULT_FRAME_STYLE });
});

function referralApplyRewards(rewards) {
  const applied = [];
  for (const reward of rewards || []) {
    const result = traderService.extendHwid(reward.hwid, reward.ms, reward.reason);
    if (result.ok) applied.push({ hwid: reward.hwid, ms: reward.ms, reason: reward.reason, expiresAt: result.expiresAt });
    else console.error(`[referral] награда ${reward.reason} не выдана: ${result.reason}`);
  }
  return applied;
}

app.get('/api/referral/status', (req, res) => {
  try {
    const status = referralService.getStatus(req.query && req.query.hwid);
    res.set('Cache-Control', 'no-store');
    res.status(status.ok === false && status.code === 'NO_HWID' ? 400 : 200).json(status);
  } catch (err) {
    console.error('[referral] GET /api/referral/status failed:', err.message);
    res.status(500).json({ ok: false, error: 'referral_unavailable' });
  }
});

app.post('/api/referral/apply', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = referralService.applyCode({ hwid: body.hwid, code: body.code });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    console.log(`[referral] код применён: ${result.inviterHwid.slice(0, 8)}…`);
    res.json({ ok: true, code: result.code, status: referralService.getStatus(body.hwid) });
  } catch (err) {
    console.error('[referral] POST /api/referral/apply failed:', err.message);
    res.status(500).json({ ok: false, error: 'referral_unavailable' });
  }
});

// ===== 0.9.50: VoxCoin (VC), Магазин и серверная экономика ===================
// Публичные маршруты клиента. Идентичность берётся из query/body (hwid, userId,
// username) — тот же ключ, что и в socket auth, поэтому баланс и VIP общие.

function shopIdentity(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  return {
    hwid: body.hwid || query.hwid,
    userId: body.userId || query.userId,
    username: body.username || query.username,
    displayName: body.displayName || query.displayName || body.username || query.username || null
  };
}

/**
 * 0.9.64: пометка клиента для логов магазина: `METADPS (hwid:1375…)` или
 * `hwid:1375…`, если ника нет. Раньше логи магазина писали только сумму
 * («код активирован: 1000 VC») — по ним нельзя было понять, кто действие
 * совершил и на какой профиль легли VC.
 */
function shopLogWho(identity) {
  const ident = identity && typeof identity === 'object' ? identity : {};
  const hwid = String(ident.hwid || '').trim();
  const nick = String(ident.displayName || ident.username || '').trim();
  const shortHwid = hwid ? `hwid:${hwid.slice(0, 12)}…` : 'no-hwid';
  return nick ? `${nick} (${shortHwid})` : shortHwid;
}

function sendShopResult(res, result, okStatus = 200, badStatus = 400) {
  res.set('Cache-Control', 'no-store');
  if (!result || result.ok !== true) {
    res.status(result && result.code === 'ITEM_NOT_FOUND' ? 404 : badStatus).json(result || { ok: false });
    return;
  }
  res.status(okStatus).json(result);
}

// ===== 0.9.65: живой профиль магазина для сокета ============================
// Раньше при `connection` снимался снимок `shopProfile` и жил до переподключения:
// покупка в окне магазина (отдельный REST-запрос) не доходила до чата, поэтому
// `trade_highlight` и эксклюзивные стили включались только после реконнекта.
// Теперь каждая проверка читает актуальную запись (это дешёвый Map-lookup).

function liveShopProfile(user) {
  const source = user && typeof user === 'object' ? user : {};
  try {
    return clientShopService.getProfile({
      hwid: source.hwid,
      userId: source.userId,
      username: source.username
    });
  } catch (err) {
    console.error('[shop] профиль не прочитан:', err.message);
    return { ok: true, balanceVc: 0, upgrades: {}, tradeHighlight: false, selectedNickStyle: null };
  }
}

/** Сокеты (чат + окно магазина), принадлежащие этой личности. */
function liveSocketsFor(identity = {}) {
  const hwid = String(identity.hwid || '');
  const userId = String(identity.userId || '');
  const name = String(identity.username || '').trim().toLowerCase();
  const found = [];
  for (const [, user] of users) {
    const sameHwid = hwid && user.hwid === hwid;
    const sameUid = userId && user.userId === userId;
    const sameName = !hwid && !userId && name && user.username.toLowerCase() === name;
    if (sameHwid || sameUid || sameName) found.push(user);
  }
  return found;
}

/**
 * Пушит свежий профиль VoxCoin в живые сокеты игрока: оверлей обновляет
 * баланс/улучшения/стили без перезахода, а окно магазина — свой статус.
 */
function pushShopState(identity, profile, extra = {}) {
  const nextProfile = profile || liveShopProfile(identity);
  for (const user of liveSocketsFor(identity)) {
    const trader = traderService.getStatusForHwid(user.hwid);
    io.to(user.socketId).emit('shop_profile', {
      profile: nextProfile,
      trader,
      ...extra
    });
  }
  return nextProfile;
}

/** Применяет эксклюзивный стиль, выбранный в магазине, к живому чату. */
function pushSelectedStyle(identity, styleId) {
  if (!frameStyles.isExclusiveFrameStyle(styleId)) return false;
  let applied = false;
  for (const user of liveSocketsFor(identity)) {
    const owns = Boolean(liveShopProfile(user).upgrades.exclusive_nick_styles);
    if (!owns) continue;
    const resolved = frameStyles.resolveFrameStyle(
      styleId,
      traderService.isTraderHwid(user.hwid),
      owns
    );
    user.frameStyle = resolved.style;
    io.to(user.socketId).emit('frame_style', {
      ok: true,
      frameStyle: resolved.style,
      downgraded: resolved.downgraded,
      vip: resolved.vip,
      bubble: resolved.bubble
    });
    applied = true;
  }
  return applied;
}

/** `hwid:<...>` / `uid:<...>` / `name:<...>` из админки → идентичность сокета. */
function identityFromShopKey(key) {
  const value = String(key || '');
  if (value.startsWith('hwid:')) return { hwid: value.slice(5) };
  if (value.startsWith('uid:')) return { userId: value.slice(4) };
  if (value.startsWith('name:')) return { username: value.slice(5) };
  return {};
}

// Витрина: цены, статус плашки шапки и набор эксклюзивных стилей.
app.get('/api/shop/catalog', (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(clientShopService.getCatalog());
  } catch (err) {
    console.error('[shop] GET /api/shop/catalog failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

// Профиль: баланс VC, VIP, купленные улучшения, выбранный стиль.
app.get('/api/shop/profile', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(clientShopService.getProfile(shopIdentity(req)));
  } catch (err) {
    console.error('[shop] GET /api/shop/profile failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

// Регистрация/обновление профиля при подключении (стартовый баланс 0 VC).
app.post('/api/shop/profile', (req, res) => {
  try {
    sendShopResult(res, clientShopService.ensureUser(shopIdentity(req)));
  } catch (err) {
    console.error('[shop] POST /api/shop/profile failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

app.post('/api/shop/redeem', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const identity = shopIdentity(req);
    const result = clientShopService.redeemCode({ code: body.code, identity });
    if (result.ok) {
      const p = result.profile || {};
      const after = Number(p.balanceVc) || 0;
      const before = after - (Number(result.amountVc) || 0);
      console.log(`[shop] redeem ${shopLogWho(identity)}: code=${String(body.code || '').toUpperCase()} +${result.amountVc} VC (${before} -> ${after})`);
      // 0.9.65: баланс в оверлее обновляется сразу, без перезахода.
      pushShopState(identity, result.profile);
    } else {
      console.log(`[shop] error redeem ${shopLogWho(identity)}: ${result.code || 'FAILED'} code=${String(body.code || '').toUpperCase()} — ${result.reason || ''}`.trim());
    }
    sendShopResult(res, result);
  } catch (err) {
    console.error('[shop] POST /api/shop/redeem failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

app.post('/api/shop/purchase', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const identity = shopIdentity(req);
    const result = clientShopService.purchaseItem({
      itemId: body.itemId,
      identity
    });
    if (result.ok) {
      const p = result.profile || {};
      const after = Number(p.balanceVc) || 0;
      const before = after + (Number(result.priceVc) || 0);
      console.log(`[shop] purchase ${shopLogWho(identity)}: item=${result.itemId || result.item.id} -${result.priceVc} VC (${before} -> ${after})`);
      // 0.9.65: покупка применяется к живому сокету СРАЗУ: trade_highlight и
      // набор стилей больше не ждут переподключения.
      pushShopState(identity, result.profile);
      const boughtId = result.itemId || (result.item && result.item.id);
      if (boughtId === 'exclusive_nick_styles') {
        const style = result.profile && result.profile.selectedNickStyle;
        if (style) pushSelectedStyle(identity, style);
      }
    } else {
      console.log(`[shop] error purchase ${shopLogWho(identity)}: ${result.code || 'FAILED'} item=${body.itemId || ''} — ${result.reason || ''}`.trim());
    }
    sendShopResult(res, result);
  } catch (err) {
    console.error('[shop] POST /api/shop/purchase failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

app.post('/api/shop/nick-style', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const identity = shopIdentity(req);
    const result = clientShopService.selectNickStyle({ styleId: body.styleId, identity });
    if (result.ok) {
      console.log(`[shop] style ${shopLogWho(identity)}: activeStyle=${result.selectedNickStyle || result.styleId || body.styleId || ''}`);
      // 0.9.65: выбранный стиль сразу становится активным в чате.
      pushShopState(identity, result.profile);
      pushSelectedStyle(identity, result.selectedNickStyle || body.styleId);
    } else {
      console.log(`[shop] error style ${shopLogWho(identity)}: ${result.code || 'FAILED'} style=${body.styleId || ''} — ${result.reason || ''}`.trim());
    }
    sendShopResult(res, result);
  } catch (err) {
    console.error('[shop] POST /api/shop/nick-style failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

// ===== Local web admin (/admin) ==============================================
const ADMIN_DIR = path.join(__dirname, 'admin');

app.get('/admin', (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(ADMIN_DIR, 'index.html'));
});
// 0.9.52: окно Voxly-Server-Admin.exe — evergreen (Electron-окно или обычный
// браузер), поэтому файлы админки всегда отдаём без кэша — иначе правки
// admin.js/index.html не доезжают до пользователя без ручного сброса кэша.
app.use('/admin', express.static(ADMIN_DIR, {
  index: 'index.html',
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

function requireAdmin(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.get('x-admin-token') || '');
  if (!adminAuth.verify(token)) {
    res.status(401).json({ ok: false, error: 'unauthorized', reason: 'Требуется вход в админ-панель.' });
    return;
  }
  req.adminToken = token;
  next();
}

app.post('/api/admin/login', (req, res) => {
  const password = req.body && req.body.password;
  const result = adminAuth.login(req.ip, password);
  if (!result.ok) {
    res.status(result.code === 'RATE_LIMIT' ? 429 : 401).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  adminAuth.logout(req.adminToken);
  res.json({ ok: true });
});

// Десктоп-менеджер (Voxly Server Admin): обмен loopback-токена на сессию.
// Включается только если процесс запущен с ADMIN_DESKTOP_TOKEN в окружении.
app.get('/api/admin/desktop', (req, res) => {
  res.json({ ok: true, desktopTokenEnabled: adminAuth.desktopTokenEnabled() });
});

app.post('/api/admin/desktop-login', (req, res) => {
  const token = req.body && req.body.desktopToken;
  const result = adminAuth.loginWithDesktopToken(req.ip, token);
  if (!result.ok) {
    res.status(401).json(result);
    return;
  }
  res.json(result);
});

app.get('/api/admin/stats', requireAdmin, (_req, res) => {
  const traders = traderService.stats();
  res.json({
    ok: true,
    version: 'voxly-server',
    port: PORT,
    // 0.9.65: уникальные игроки по HWID (окно магазина — второй сокет).
    online: totalOnlineCount(),
    onlineSessions: users.size,
    activeTraders: traders.activeTraders,
    totalKeys: traders.total,
    sessionReports,
    reportsLast15Min: reports.length,
    openReports: reportsService.stats().open,
    reports: reportsService.stats(),
    traders,
    referrals: referralService.stats(),
    uptime: Math.round(process.uptime())
  });
});

app.get('/api/admin/online', requireAdmin, (_req, res) => {
  const rows = onlineSnapshot();
  res.json({
    ok: true,
    count: rows.length,
    sessions: users.size,
    users: rows.map((row) => ({
      ...row,
      onlineForSec: Math.max(0, Math.round((Date.now() - row.joinedAt) / 1000))
    }))
  });
});

app.get('/api/admin/referrals', requireAdmin, (req, res) => {
  try {
    const limit = req.query && req.query.limit;
    res.json({ ok: true, stats: referralService.stats(), rows: referralService.listReferrals(limit) });
  } catch (err) {
    console.error('[admin] GET /api/admin/referrals failed:', err.message);
    res.status(500).json({ ok: false, error: 'referral_unavailable' });
  }
});

app.get('/api/admin/keys', requireAdmin, (_req, res) => {
  res.json({ ok: true, keys: traderService.listKeys(), stats: traderService.stats() });
});

app.post('/api/admin/keys', requireAdmin, (req, res) => {
  const result = traderService.generateKeys({
    days: req.body && req.body.days,
    count: req.body && req.body.count
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  console.log(`[admin] сгенерировано ключей: ${result.keys.length} на ${result.keys[0].days} дн.`);
  pushAdminEvent('stats', { reason: 'keys_generated', count: result.keys.length });
  res.json({ ok: true, keys: result.keys, stats: traderService.stats() });
});

app.post('/api/admin/keys/:key/revoke', requireAdmin, (req, res) => {
  const result = traderService.revoke(req.params.key);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  console.log(`[admin] ключ отозван: ${result.record.key}`);
  pushAdminEvent('stats', { reason: 'key_revoked' });
  res.json(result);
});

// ===== 0.9.50: админ — коды VC, пользователи, витрина, журнал =================

app.get('/api/admin/shop/stats', requireAdmin, (_req, res) => {
  try {
    res.json(clientShopService.stats());
  } catch (err) {
    console.error('[admin] GET /api/admin/shop/stats failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

app.get('/api/admin/shop/codes', requireAdmin, (req, res) => {
  const filter = ['all', 'active', 'activated', 'revoked'].includes(String(req.query && req.query.status))
    ? String(req.query.status)
    : 'all';
  res.json({ ok: true, filter, codes: clientShopService.listCodes(filter), stats: clientShopService.stats() });
});

app.post('/api/admin/shop/codes', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = clientShopService.generateCodes({
    amountVc: body.amountVc,
    count: body.count,
    note: body.note
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  console.log(`[admin] сгенерировано кодов VOXLY: ${result.codes.length} × ${result.amountVc} VC`);
  pushAdminEvent('ledger', { reason: 'codes_generated' });
  res.json({ ...result, stats: clientShopService.stats() });
});

app.post('/api/admin/shop/codes/:code/revoke', requireAdmin, (req, res) => {
  const result = clientShopService.revokeCode(req.params.code);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

app.delete('/api/admin/shop/codes/:code', requireAdmin, (req, res) => {
  const result = clientShopService.deleteCode(req.params.code);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

app.get('/api/admin/shop/users', requireAdmin, (req, res) => {
  try {
    // Собираем ключи профилей онлайн-игроков
    const onlineSet = new Set();
    for (const [, user] of users) {
      // shopIdentity key: hwid:* / uid:* / name:*
      if (user.hwid) onlineSet.add(`hwid:${user.hwid}`);
      else if (user.userId) onlineSet.add(`uid:${user.userId}`);
      else if (user.username) onlineSet.add(`name:${String(user.username).toLowerCase()}`);
    }
    res.json(clientShopService.listUsers(req.query && req.query.q, onlineSet));
  } catch (err) {
    console.error('[admin] GET /api/admin/shop/users failed:', err.message);
    res.status(500).json({ ok: false, error: 'shop_unavailable' });
  }
});

app.post('/api/admin/shop/users/:key/balance', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const key = decodeURIComponent(req.params.key);
  const result = clientShopService.adjustBalance({
    key,
    deltaVc: body.deltaVc,
    note: body.note
  });
  if (result.ok && result.profile) pushShopState(identityFromShopKey(key), result.profile);
  if (result.ok) pushAdminEvent('balances', { key, balanceVc: result.profile && result.profile.balanceVc });
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/admin/shop/users/:key/vip', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const key = decodeURIComponent(req.params.key);
  const result = clientShopService.adminVip({ key, days: body.days });
  if (result.ok && result.profile) pushShopState(identityFromShopKey(key), result.profile);
  if (result.ok) pushAdminEvent('balances', { key, reason: 'vip' });
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/admin/shop/users/:key/upgrade', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const key = decodeURIComponent(req.params.key);
  const result = clientShopService.adminUpgrade({
    key,
    upgradeId: body.upgradeId,
    grant: body.grant !== false
  });
  if (result.ok && result.profile) pushShopState(identityFromShopKey(key), result.profile);
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/admin/shop/users/:key/delete', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = clientShopService.deleteUser({
    key: decodeURIComponent(req.params.key || ''),
    hwid: body.hwid
  });
  res.status(result.ok ? 200 : (result.code === 'USER_NOT_FOUND' ? 404 : 400)).json(result);
});

app.post('/api/admin/shop/user/delete', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = clientShopService.deleteUser({ hwid: body.hwid, key: body.key });
  res.status(result.ok ? 200 : (result.code === 'USER_NOT_FOUND' ? 404 : 400)).json(result);
});

app.get('/api/admin/shop/catalog', requireAdmin, (_req, res) => {
  res.json(clientShopService.getCatalog());
});

app.put('/api/admin/shop/catalog', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const result = clientShopService.saveCatalog(body);
  console.log('[admin] витрина сохранена:', result.items.map((item) => `${item.id}=${item.priceVc}`).join(', '));
  pushAdminEvent('ledger', { reason: 'catalog_update' });
  res.json(result);
});

app.get('/api/admin/shop/ledger', requireAdmin, (req, res) => {
  res.json(clientShopService.listLedger(req.query && req.query.limit));
});

// «Обновления клиента»: текущая версия на сервере + список exe в server/updates.
app.get('/api/admin/updates', requireAdmin, (_req, res) => {
  try {
    res.json({ ok: true, ...updateService.getInfo() });
  } catch (err) {
    console.error('[admin] GET /api/admin/updates failed:', err.message);
    res.status(500).json({ ok: false, error: 'update_unavailable', reason: 'Не удалось прочитать папку updates.' });
  }
});

app.post('/api/admin/updates/refresh', requireAdmin, (_req, res) => {
  try {
    const info = updateService.getInfo();
    console.log(`[admin] список обновлений перечитан: ${info.files.length} файл(ов), версия ${info.version || '—'}`);
    res.json({ ok: true, ...info });
  } catch (err) {
    console.error('[admin] POST /api/admin/updates/refresh failed:', err.message);
    res.status(500).json({ ok: false, error: 'update_unavailable', reason: 'Не удалось перечитать папку updates.' });
  }
});

/**
 * Применяет шаг лестницы наказаний к живым игрокам.
 * MUTE_1H/MUTE_24H — временный мут по HWID + нику: игрок читает чат и пользуется
 * WFL, но на попытку написать получает системный ответ со временем до конца мута.
 * BAN — постоянная блокировка по HWID + нику (механизм банов 0.8.x).
 * @param {{action:'MUTE_1H'|'MUTE_24H'|'BAN', label:string, step:number}} ladder
 * @returns {{ok:boolean, until:number, action:string, label:string}}
 */
function applyLadderStep(ladder, { targetHwid, targetUsername, targetIp, reason }) {
  const now = Date.now();
  const nameLower = String(targetUsername || '').toLowerCase();
  const duration = ladder.action === 'MUTE_1H'
    ? reportsService.MUTE_1H_MS
    : ladder.action === 'MUTE_24H'
      ? reportsService.MUTE_24H_MS
      : 0;

  // 0.9.65: BAN — это настоящий бан (bannedByHwid/bannedIps), а не мут на
  // 10 лет. Иначе `isBanned()` при переподключении возвращал false, и бан
  // снимался рестартом сервера.
  if (ladder.action === 'BAN') {
    banIdentity({ hwid: targetHwid, username: targetUsername, ip: targetIp });
    disconnectBanned({ hwid: targetHwid, username: targetUsername, ip: targetIp });
    console.log(`[moderation] ${targetUsername} → BAN HWID+IP`);
    return { ok: true, until: Infinity, action: ladder.action, label: ladder.label, step: ladder.step };
  }

  const until = now + duration;
  if (targetHwid) mutedHwids.set(targetHwid, until);
  if (nameLower) mutedUsernames.set(nameLower, until);
  persistModeration();

  for (const [sid, u] of users) {
    const isTarget = (targetHwid && u.hwid === targetHwid) || u.username.toLowerCase() === nameLower;
    if (!isTarget) continue;
    const minutes = Math.max(1, Math.round(duration / 60000));
    io.to(sid).emit('you_muted', {
      until,
      reason: `Модератор выдал мут на ${minutes >= 60 ? `${Math.round(minutes / 60)} ч.` : `${minutes} мин.`}: ${reason || 'жалоба игроков'}`
    });
  }

  console.log(
    `[moderation] ${targetUsername} → ${ladder.label} ` +
    `(until ${new Date(until).toISOString()})`
  );
  return { ok: true, until, action: ladder.action, label: ladder.label, step: ladder.step };
}

// ===== Модерация жалоб: API для /admin ======================================

// Favicon админки — фирменная иконка Voxly (сгенерирована из site/assets/icon.png).
const FAVICON_FILE = path.join(__dirname, 'voxly-server.ico');
app.get('/favicon.ico', (_req, res) => {
  if (!fs.existsSync(FAVICON_FILE)) {
    res.status(404).end();
    return;
  }
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(FAVICON_FILE);
});

app.get('/api/admin/reports', requireAdmin, (req, res) => {
  try {
    const status = String(req.query.status || 'all');
    res.json({
      ok: true,
      stats: reportsService.stats(),
      rows: reportsService.listReports({ status })
    });
  } catch (err) {
    console.error('[admin] GET /api/admin/reports failed:', err.message);
    res.status(500).json({ ok: false, error: 'reports_unavailable', reason: 'Не удалось прочитать reports.json.' });
  }
});

app.post('/api/admin/reports/clear-closed', requireAdmin, (_req, res) => {
  try {
    const result = reportsService.clearClosed();
    console.log(`[admin] закрытые жалобы очищены: ${result.removed}`);
    pushAdminEvent('reports', { reason: 'cleared', removed: result.removed });
    res.json({ ok: true, ...result, stats: reportsService.stats() });
  } catch (err) {
    console.error('[admin] POST /api/admin/reports/clear-closed failed:', err.message);
    res.status(500).json({ ok: false, error: 'reports_unavailable', reason: 'Не удалось очистить reports.json.' });
  }
});

/**
 * Действия модератора по жалобе.
 *  reject   — ложная жалоба: закрыть, отправителю falseReportsCount + 1
 *  warn     — системное сообщение в оверлей обвиняемого, жалоба рассмотрена
 *  mute     — временный мут (body.muteHours: 1 | 24, по умолчанию по лестнице)
 *  ban      — постоянная блокировка HWID + IP
 */
app.post('/api/admin/reports/:id/:action', requireAdmin, (req, res) => {
  const action = String(req.params.action || '');
  const record = reportsService.findReport(req.params.id);
  if (!record) {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', reason: 'Жалоба не найдена.' });
    return;
  }
  if (record.status !== 'open') {
    res.status(409).json({ ok: false, code: 'ALREADY_CLOSED', reason: 'Жалоба уже закрыта.' });
    return;
  }

  const targetHwid = record.target.hwid || '';
  const targetUsername = record.target.username || '';
  const nameLower = targetUsername.toLowerCase();
  const now = Date.now();

  try {
    if (action === 'reject' || action === 'reject-no-penalty') {
      const withPenalty = action === 'reject';
      const result = reportsService.rejectReport(record.id, now, { withPenalty });
      if (!result.ok) {
        res.status(409).json(result);
        return;
      }

      let delivered = false;
      if (withPenalty && result.notice) {
        // Заявитель онлайн → уведомление сразу; офлайн → очередь в report-stats.json,
        // сервер отдаст её в `joined` при следующем подключении.
        const reporterHwid = record.reporter.hwid || '';
        const reporterName = String(record.reporter.username || '').toLowerCase();
        for (const [sid, u] of users) {
          const isReporter = (reporterHwid && u.hwid === reporterHwid)
            || (reporterName && u.username.toLowerCase() === reporterName);
          if (!isReporter) continue;
          io.to(sid).emit('system_warn', {
            code: 'FALSE_REPORT_PENALTY',
            falseCount: result.notice.falseCount,
            level: result.notice.level,
            mutedUntil: result.chatMuteUntil || 0,
            blockedUntil: result.reporterBlockedUntil || 0,
            reason: result.notice.reason
          });
          if (result.chatMuteUntil > now) {
            io.to(sid).emit('you_muted', {
              until: result.chatMuteUntil,
              reason: 'Модератор: ложные жалобы. Отправка сообщений и жалоб ограничена.'
            });
          }
          delivered = true;
        }
        // Доставленное сразу уведомление не нужно повторять при следующем входе.
        if (delivered) reportsService.clearPendingNoticesFor({ hwid: reporterHwid, ip: record.reporter.ip }, [record.id]);
        console.log(
          `[admin] жалоба ${record.id} отклонена как ложная: у отправителя ${result.reporterFalseCount} ` +
          `(${result.penalty ? result.penalty.label : '—'}, ${delivered ? 'уведомление доставлено' : 'уведомление отложено'})`
        );
      } else {
        console.log(`[admin] жалоба ${record.id} отклонена без штрафа`);
      }
      res.json({ ok: true, action, delivered, ...result, stats: reportsService.stats() });
      return;
    }

    if (action === 'warn') {
      let delivered = false;
      for (const [sid, u] of users) {
        const isTarget = (targetHwid && u.hwid === targetHwid) || u.username.toLowerCase() === nameLower;
        if (!isTarget) continue;
        io.to(sid).emit('system_warn', {
          code: 'MODERATOR_WARN',
          reason: '🛡️ Модератор: на вас поступила жалоба. Соблюдайте правила чата Voxly'
        });
        delivered = true;
      }
      const result = reportsService.resolveReport(record.id, 'warned', {
        punishment: { action: 'WARN', label: 'Предупреждение', online: delivered }
      });
      console.log(`[admin] жалоба ${record.id}: предупреждение ${delivered ? 'доставлено' : 'офлайн'} (${targetUsername})`);
      res.json({ ok: true, action, delivered, ...result, stats: reportsService.stats() });
      return;
    }

    if (action === 'mute') {
      const hours = Number(req.body && req.body.muteHours) === 24 ? 24 : 1;
      const ladder = {
        action: hours === 24 ? 'MUTE_24H' : 'MUTE_1H',
        label: `Мут ${hours} ч`,
        step: reportsService.confirmedViolationsFor(record.target) + 1
      };
      const applied = applyLadderStep(ladder, {
        targetHwid,
        targetUsername,
        reason: record.reason || 'жалоба игроков'
      });
      const result = reportsService.resolveReport(record.id, 'muted', {
        punishment: { action: ladder.action, label: ladder.label, until: applied.until }
      });
      console.log(`[admin] жалоба ${record.id}: ${ladder.label} для ${targetUsername}`);
      res.json({ ok: true, action, hours, punishment: applied, ...result, stats: reportsService.stats() });
      return;
    }

    if (action === 'ban') {
      // Постоянный бан: HWID + IP + ник (0.9.65 — с записью на диск).
      const targetIp = record.target.ip && record.target.ip !== '—' ? record.target.ip : '';
      banIdentity({ hwid: targetHwid, username: targetUsername, ip: targetIp });
      const kicked = disconnectBanned({ hwid: targetHwid, username: targetUsername, ip: targetIp });
      const result = reportsService.resolveReport(record.id, 'banned', {
        punishment: { action: 'BAN', label: 'Бан HWID + IP' }
      });
      console.log(`[admin] жалоба ${record.id}: бан ${targetUsername} (HWID + IP), отключено сокетов: ${kicked}`);
      res.json({ ok: true, action, kicked, ...result, stats: reportsService.stats() });
      return;
    }

    res.status(400).json({ ok: false, code: 'BAD_ACTION', reason: 'Неизвестное действие модерации.' });
  } catch (err) {
    console.error(`[admin] POST /api/admin/reports/${record.id}/${action} failed:`, err.message);
    res.status(500).json({ ok: false, error: 'moderation_failed', reason: 'Действие модерации не выполнено.' });
  }
});

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const username = String(auth.username || '').trim().slice(0, 24);
  const jobId = String(auth.jobId || '').trim().slice(0, 64);

  if (!username || !jobId) {
    socket.emit('connection_rejected', { reason: 'Не передан username или jobId — подключение отклонено.' });
    socket.disconnect(true);
    return;
  }

  // 0.9.65: профиль магазина читаем ДО создания user: от него зависит
  // стартовый стиль ника (selectedNickStyle после покупки набора).
  let shopProfile = null;
  try {
    shopProfile = clientShopService.ensureUser({
      hwid: String(auth.hwid || `sock_${socket.id}`).slice(0, 128),
      userId: String(auth.userId || '').slice(0, 32),
      username,
      displayName: username || auth.displayName || null
    });
  } catch (err) {
    console.error('[shop] профиль не создан:', err.message);
  }

  const userHwid = String(auth.hwid || `sock_${socket.id}`).slice(0, 128);
  const requestedStyle = frameStyles.normalizeFrameStyle(auth.frameStyle);
  const user = {
    socketId: socket.id,
    username,
    userId: String(auth.userId || '').slice(0, 32),
    placeId: joinLink.normalizeAdoptMePlaceId(auth.placeId),
    jobId,
    hwid: userHwid,
    // IP берём только у самого сокета — клиент его не присылает.
    ip: String((socket.handshake && socket.handshake.address) || '').replace(/^::ffff:/, '').slice(0, 64),
    joinedAt: Date.now(),
    // 0.9.65: серверный учёт игрового времени для рефералки. Клиент присылает
    // дельту, но больше реально прошедшего времени зачесть нельзя.
    playClockAt: Date.now(),
    // Рамка ника: VIP-стиль без статуса сбрасывается на default ещё до join.
    frameStyle: frameStyles.resolveFrameStyle(
      requestedStyle || (shopProfile && shopProfile.selectedNickStyle),
      traderService.isTraderHwid(userHwid),
      Boolean(shopProfile && shopProfile.upgrades.exclusive_nick_styles)
    ).style
  };

  users.set(socket.id, user);
  knownHwids.set(username.toLowerCase(), user.hwid);

  if (isBanned(user)) {
    users.delete(socket.id);
    socket.emit('connection_rejected', { reason: 'Вы заблокированы по HWID/IP за нарушение правил чата Voxly.' });
    socket.disconnect(true);
    console.log(`[ban] отклонено подключение заблокированного: ${user.username}`);
    return;
  }

  socket.join(serverRoom(user.placeId, user.jobId));
  socket.join(gameRoom(user.placeId));

  socket.emit('joined', {
    user: publicUser(user),
    mutedUntil: muteUntilFor(user),
    rateLimitMs: RATE_LIMIT_MS,
    trader: traderService.getStatusForHwid(user.hwid),
    frameStyle: user.frameStyle,
    referral: referralService.getStatus(user.hwid),
    // 0.9.50: баланс VC и купленные улучшения (без создания записи).
    shop: shopProfile || clientShopService.getProfile({ hwid: user.hwid, userId: user.userId, username: user.username }),
    reportStatus: reportsService.reportStatusFor({ hwid: user.hwid, ip: user.ip }),
    pendingFalseNotices: reportsService.takePendingNotices({ hwid: user.hwid, ip: user.ip }),
    totalOnline: totalOnlineCount()
  });

  // 0.8.7: «Go» больше не отдаётся бесплатным клиентам. jobId живёт только в
  // сообщениях, отправленных VIP-аккаунтом (HWID с активным ключом в базе);
  // у Free сервер вычищает UUID из общего трейд-чата, чтобы прямой переход
  // не обходил VIP_REQUIRED.
  socket.on('vip_join', (payload = {}, ack) => {
    const current = users.get(socket.id);
    const respond = (result) => {
      if (typeof ack === 'function') ack(result);
      return result;
    };
    if (!current) return respond({ ok: false, code: 'NO_USER', reason: 'Соединение не авторизовано.' });

    const verdict = vipAccess.checkJoinAccess({
      hwid: current.hwid,
      isTrader: traderService.isTraderHwid(current.hwid)
    });
    if (!verdict.ok) {
      console.log(`[vip] Go отклонён: ${current.username} (${verdict.code})`);
      return respond(verdict);
    }

    const jobId = joinLink.normalizeJobId(payload && payload.jobId);
    if (!jobId) {
      return respond({ ok: false, code: 'BAD_JOB_ID', reason: 'Некорректный jobId сервера Roblox.' });
    }
    const placeId = joinLink.normalizeAdoptMePlaceId(
      payload && payload.placeId,
      joinLink.normalizeAdoptMePlaceId(current.placeId, joinLink.DEFAULT_PLACE_ID)
    );
    return respond({ ok: true, placeId, jobId, url: joinLink.buildJoinUrl(placeId, jobId) });
  });

  const combinedHistory = [
    ...historyFor(serverRoom(user.placeId, user.jobId)),
    ...historyFor(gameRoom(user.placeId))
  ].sort((a, b) => a.ts - b.ts);

  if (combinedHistory.length) {
    socket.emit('chat_history', { messages: combinedHistory });
  }

  const mutedUntil = muteUntilFor(user);
  if (mutedUntil > Date.now()) {
    socket.emit('system_warn', {
      code: 'MUTED',
      reason: `Вы в муте до ${new Date(mutedUntil).toLocaleTimeString('ru-RU')}. Отправка сообщений недоступна.`,
      mutedUntil
    });
  }

  broadcastOnline(user.placeId, user.jobId);
  // J.A.R.V.I.S HUD: живой пуш онлайна в админ-стрим (без ожидания polling).
  pushAdminEvent('online', { reason: 'join', online: totalOnlineCount() });

  // 0.9.50: «фишка входа» — владелец «Выделения трейда» анонсируется в шапке
  // чата у всех в комнате.
  // 0.9.63: (1) анонс уходит в ОБЕ ленты — server и trade (раньше только
  // serverRoom, поэтому в общем трейд-чате плашки входа не было никогда);
  // (2) глобальный 10-минутный кулдаун на комнату убран — анонс срабатывает
  // при каждом новом join (вход в игру / смена сервера / телепорт через Go),
  // остаётся только персональный анти-спам 30 с на пару «комната + hwid»,
  // чтобы мгновенный релог не флудил.
  if (shopProfile && shopProfile.tradeHighlight) {
    const roomKey = serverRoom(user.placeId, user.jobId);
    const now = Date.now();
    const antispamKey = `${roomKey}#${user.hwid}`;
    const last = enterAnnouncedAt.get(antispamKey) || 0;
    if (now - last > ENTER_ANNOUNCE_ANTISPAM_MS) {
      enterAnnouncedAt.set(antispamKey, now);
      // Чистим устаревшие записи, чтобы Map не рос бесконечно.
      for (const [key, at] of enterAnnouncedAt) {
        if (now - at > 10 * 60 * 1000) enterAnnouncedAt.delete(key);
      }
      const announce = {
        username: user.username,
        userId: user.userId,
        text: 'зашёл в чат',
        ts: now
      };
      for (const room of new Set([roomKey, gameRoom(user.placeId)])) {
        if (socket.rooms && typeof socket.rooms.has === 'function' && !socket.rooms.has(room)) continue;
        socket.to(room).emit('enter_announce', announce);
      }
    }
  }

  console.log(`[join] ${username} @ place ${user.placeId} / job ${user.jobId} (users: ${users.size})`);

  socket.on('activate_trader', (payload = {}, ack) => {
    const current = users.get(socket.id);
    const respond = (result) => {
      if (typeof ack === 'function') ack(result);
      return result;
    };

    if (!current) return respond({ ok: false, code: 'NO_USER', reason: 'Соединение не авторизовано.' });

    const now = Date.now();
    if (!traderAttemptAllowed(current.hwid, now)) {
      return respond({ ok: false, code: 'RATE_LIMIT', reason: 'Слишком много попыток активации. Подождите 10 минут.' });
    }

    const result = traderService.activate({
      key: payload && payload.key,
      hwid: current.hwid,
      username: current.username
    });

    if (!result.ok) {
      console.log(`[trader] ${current.username}: отказ (${result.code})`);
      return respond({ ok: false, code: result.code, reason: result.reason });
    }

    const status = traderService.getStatusForHwid(current.hwid);
    socket.emit('trader_status', status);
    console.log(`[trader] ${current.username}: ${result.code} ${result.record.key} до ${result.record.expiresAt}`);
    return respond({
      ok: true,
      code: result.code,
      status,
      key: result.record.key,
      expiresAt: result.record.expiresAt
    });
  });

  socket.on('get_trader_status', (_payload, ack) => {
    const current = users.get(socket.id);
    if (!current) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER' });
      return;
    }
    const status = traderService.getStatusForHwid(current.hwid);
    socket.emit('trader_status', status);
    if (typeof ack === 'function') ack({ ok: true, status });
  });

  // Смена стиля ника. VIP-стиль без статуса → default + флаг downgraded.
  socket.on('set_frame_style', (payload = {}, ack) => {
    const current = users.get(socket.id);
    if (!current) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER' });
      return;
    }
    // 0.9.65: права читаем из актуального профиля, а не из снимка на connection.
    const shopNow = liveShopProfile(current);
    const ownsExclusive = Boolean(shopNow && shopNow.upgrades.exclusive_nick_styles);
    const resolved = frameStyles.resolveFrameStyle(
      payload && payload.frameStyle,
      traderService.isTraderHwid(current.hwid),
      ownsExclusive
    );
    current.frameStyle = resolved.style;
    // Выбор эксклюзивного стиля в настройках = выбор в магазине: одна запись,
    // чтобы превью и чат не расходились.
    if (ownsExclusive && frameStyles.isExclusiveFrameStyle(resolved.style)
        && shopNow.selectedNickStyle !== resolved.style) {
      try {
        clientShopService.selectNickStyle({
          styleId: resolved.style,
          identity: { hwid: current.hwid, userId: current.userId, username: current.username }
        });
      } catch (err) {
        console.error('[shop] стиль не сохранён:', err.message);
      }
    }
    const result = {
      ok: true,
      frameStyle: resolved.style,
      downgraded: resolved.downgraded,
      vip: resolved.vip,
      bubble: resolved.bubble
    };
    socket.emit('frame_style', result);
    if (typeof ack === 'function') ack(result);
  });

  // Реферальный прогресс по запросу (первый GET мог быть до соединения).
  socket.on('referral_status', (_payload, ack) => {
    const current = users.get(socket.id);
    if (!current) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER' });
      return;
    }
    const status = referralService.getStatus(current.hwid);
    if (typeof ack === 'function') ack(status);
  });

  // Учёт игрового времени для квалификации реферала. Клиент присылает ДЕЛЬТУ
  // секунд, сыгранных с прошлого отчёта. 0.9.65: сервер зачитывает не больше
  // реально прошедшего времени с прошлого отчёта (плюс referralService режет
  // каждую дельту по MAX_PLAUSIBLE_SECONDS). Один запрос `{seconds:900}` сразу
  // после коннекта больше не квалифицирует друга.
  socket.on('referral_playtime', (payload = {}, ack) => {
    const current = users.get(socket.id);
    if (!current) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER' });
      return;
    }
    const now = Date.now();
    const elapsedSeconds = Math.max(0, Math.floor((now - (current.playClockAt || now)) / 1000));
    current.playClockAt = now;
    const requested = Math.max(0, Math.floor(Number(payload && payload.seconds) || 0));
    const seconds = Math.min(requested, elapsedSeconds);
    const result = referralService.addPlayTime({
      hwid: current.hwid,
      seconds
    });
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    const applied = referralApplyRewards(result.rewards);
    if (applied.length) {
      const status = traderService.getStatusForHwid(current.hwid);
      socket.emit('trader_status', status);
      // Пригласивший может быть онлайн в другом сокете — ему прилетит новый статус.
      for (const [sid, other] of users) {
        if (other.hwid !== current.hwid) continue;
        if (sid !== socket.id) io.to(sid).emit('trader_status', status);
      }
      // 0.9.65: и приглашённому, и пригласившему обновляем профиль магазина
      // (VIP-статус в шапке) сразу, без перезахода.
      for (const reward of applied) {
        const rewardProfile = liveShopProfile({ hwid: reward.hwid });
        pushShopState({ hwid: reward.hwid }, rewardProfile);
      }
      const qualified = applied.some((reward) => reward.reason === 'friend_bonus');
      const referrerReward = applied.some((reward) => reward.reason === 'referrer_reward');
      console.log(
        `[referral] квалифицирован ${current.username}: friend_bonus=${qualified} referrer_reward=${referrerReward}`
      );
    }
    const response = {
      ok: true,
      added: Number(result.added) || 0,
      playSeconds: result.playSeconds,
      requiredSeconds: result.requiredSeconds,
      qualified: result.qualified === true,
      rewards: applied.map((reward) => ({ reason: reward.reason, ms: reward.ms, expiresAt: reward.expiresAt }))
    };
    if (typeof ack === 'function') ack(response);
    socket.emit('referral_progress', response);
  });

  socket.on('chat_message', (payload, ack) => {
    const current = users.get(socket.id);
    if (!current) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER', reason: 'Соединение не авторизовано.' });
      return;
    }

    const rawText = typeof payload === 'string' ? payload : payload && payload.text;
    const channel = payload && payload.channel === 'trade' ? 'trade' : 'server';
    const text = String(rawText ?? '').replace(/\s+/g, ' ').trim();

    const reject = (code, reason, extra = {}) => {
      socket.emit('system_warn', { code, reason, ...extra });
      // 0.9.19: остаток кулдауна (waitMs/retryAfterSec) уходит и в ack, иначе
      // клиент не может показать «Подождите ещё N сек» после отказа.
      if (typeof ack === 'function') ack({ ok: false, code, reason, ...extra });
    };

    if (!text) return reject('EMPTY', 'Сообщение пустое.');
    if (text.length > MAX_MESSAGE_LENGTH) {
      return reject('TOO_LONG', `Сообщение длиннее ${MAX_MESSAGE_LENGTH} символов.`);
    }

    const now = Date.now();
    const mutedUntil = muteUntilFor(current);
    if (mutedUntil > now) {
      const minutes = Math.max(1, Math.ceil((mutedUntil - now) / 60000));
      return reject('MUTED', `Вы в муте ещё ${minutes} мин. Отправка сообщений недоступна.`, { mutedUntil });
    }

    const isTraderNow = traderService.isTraderHwid(current.hwid);
    const rateKey = keyFor(current);
    const normalized = normalizeText(text);

    // 0.9.19: адаптивные лимиты «Общего Трейд-чата» (канал trade). Кулдаун —
    // 15 сек. (VIP TRADER 8 сек.), анти-дубль одного объявления — 60 сек.
    // (VIP 30 сек.). Ключ отдельный (`trade:`), чтобы трейд-пауза не глушила
    // «Текущий сервер», где по-прежнему RATE_LIMIT_MS = 2.5 сек.
    if (channel === 'trade') {
      const tradeKey = `trade:${rateKey}`;
      const cooldownMs = isTraderNow ? TRADE_RATE_LIMIT_VIP_MS : TRADE_RATE_LIMIT_MS;
      const tradeLastAt = tradeRateLimits.get(tradeKey) || 0;
      if (now - tradeLastAt < cooldownMs) {
        const waitMs = cooldownMs - (now - tradeLastAt);
        return reject(
          'RATE_LIMIT',
          `Трейд-чат: не чаще одного объявления раз в ${Math.round(cooldownMs / 1000)} сек. `
            + `Подождите ещё ${Math.max(1, Math.ceil(waitMs / 1000))} сек.`,
          { waitMs, cooldownMs, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) }
        );
      }
      const duplicateWindowMs = isTraderNow ? TRADE_DUPLICATE_WINDOW_VIP_MS : TRADE_DUPLICATE_WINDOW_MS;
      const previous = tradeLastMessages.get(tradeKey);
      if (previous && previous.text === normalized && now - previous.at < duplicateWindowMs) {
        const waitMs = duplicateWindowMs - (now - previous.at);
        return reject(
          'DUPLICATE',
          `Такое объявление уже было. Повторить его можно через ${Math.max(1, Math.ceil(waitMs / 1000))} сек.`,
          { waitMs, duplicateWindowMs, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) }
        );
      }
      // Фиксируем отправку только после проверки фильтра — иначе сообщение,
      // отклонённое модератором, всё равно занимало бы кулдаун.
    } else {
      const lastAt = rateLimits.get(rateKey) || 0;
      if (now - lastAt < RATE_LIMIT_MS) {
        const waitMs = RATE_LIMIT_MS - (now - lastAt);
        return reject('RATE_LIMIT', `Антиспам: не чаще одного сообщения раз в ${RATE_LIMIT_MS / 1000} сек.`, { waitMs });
      }
      rateLimits.set(rateKey, now);

      if (lastMessages.get(rateKey) === normalized) {
        return reject('DUPLICATE', 'Нельзя отправлять одинаковые сообщения подряд.');
      }
    }

    const verdict = checkMessage(text);
    if (!verdict.ok) {
      // Варны считаем только по «содержательным» нарушениям: пустое сообщение,
      // слишком длинное и антиспам/дубликат уже наказываются сами по себе.
      if (!FILTER_WARN_CODES.has(verdict.code)) {
        return reject(verdict.code, verdict.reason);
      }

      const warn = registerModerationWarn(current, now);
      if (warn.autoMuted) {
        socket.emit('you_muted', {
          until: warn.mutedUntil,
          reason: 'За многократные нарушения правил чата'
        });
        socket.emit('system_warn', {
          code: 'AUTO_MUTE',
          reason: '🛡️ Модератор: вы получили авто-мут на 15 минут за многократные нарушения правил чата.',
          mutedUntil: warn.mutedUntil
        });
        if (typeof ack === 'function') {
          ack({ ok: false, code: 'AUTO_MUTE', reason: verdict.reason, mutedUntil: warn.mutedUntil });
        }
        return;
      }

      // 1-й и 2-й варны: сообщение отклонено + отметка (предупреждение N/3).
      const note = `(предупреждение ${warn.count}/${MOD_WARN_LIMIT})`;
      socket.emit('system_warn', {
        code: verdict.code,
        reason: `${verdict.reason} ${note}`,
        warnings: warn.count,
        warnLimit: MOD_WARN_LIMIT
      });
      if (typeof ack === 'function') {
        ack({ ok: false, code: verdict.code, reason: verdict.reason, warnings: warn.count, warnLimit: MOD_WARN_LIMIT });
      }
      return;
    }

    if (channel === 'trade') {
      tradeRateLimits.set(`trade:${rateKey}`, now);
      // Окно дубля отсчитывается от первой отправки этого текста: повторное
      // (отклонённое) сообщение не сдвигает срок, иначе «60 сек» превращалось
      // бы в «60 сек после последней попытки».
      const tradeKey = `trade:${rateKey}`;
      const saved = tradeLastMessages.get(tradeKey);
      if (!saved || saved.text !== normalized) tradeLastMessages.set(tradeKey, { text: normalized, at: now });
    } else {
      lastMessages.set(rateKey, normalized);
    }

    const targetRoom = channel === 'trade'
      ? gameRoom(current.placeId)
      : serverRoom(current.placeId, current.jobId);

    messageCounter += 1;
    // 0.8.7: единственный источник VIP-прав — активный ключ по HWID в базе.
    // Клиентский `isVip`/`frameVip` из payload не читается вообще.
    const isTrader = traderService.isTraderHwid(current.hwid);
    const isVip = vipAccess.resolveVip({ hwid: current.hwid, isTrader }).isVip;
    // 0.9.65: покупка в окне магазина уже могла случиться после подключения —
    // читаем актуальный профиль, иначе trade_highlight/стили «не видны» до реконнекта.
    const shopNow = liveShopProfile(current);
    // Стиль приходит с каждым сообщением (клиент дублирует его, чтобы сбой
    // localStorage/переключение вкладки не «снимал» оформление). Права
    // проверяются здесь же: VIP-стиль без статуса молча сбрасывается на
    // default, поэтому подделать платный фон через payload невозможно.
    const incomingStyle = payload && payload.frameStyle != null ? payload.frameStyle : current.frameStyle;
    const frameResolved = frameStyles.resolveFrameStyle(
      incomingStyle,
      isTrader,
      Boolean(shopNow && shopNow.upgrades.exclusive_nick_styles)
    );
    current.frameStyle = frameResolved.style;
    if (frameResolved.downgraded && payload && payload.frameStyle != null) {
      socket.emit('frame_style', { frameStyle: frameStyles.DEFAULT_FRAME_STYLE, downgraded: true });
    }

    // 0.8.5: «Go» на сервер отправителя. placeId — только цифры (по умолчанию
    // Adopt Me!), jobId — UUID текущего сервера Roblox или пустая строка.
    // В payload с клиента эти поля не принимаем: комнату и job знает сервер.
    const joinPlaceId = joinLink.normalizeAdoptMePlaceId(current.placeId, current.placeId || joinLink.DEFAULT_PLACE_ID);
    // Free не публикует jobId: без активного VIP в базе байтов UUID в рассылке нет.
    const joinJobId = isVip ? joinLink.normalizeJobId(current.jobId) : '';

    const message = {
      id: `${Date.now()}-${messageCounter}`,
      type: 'user',
      author: current.username,
      userId: current.userId,
      color: colorFor(current.username),
      isTrader,
      frameStyle: current.frameStyle,
      // Явные флаги, чтобы клиент не угадывал: фон пузыря существует только
      // у VIP-стилей и только при живом статусе.
      frameVip: frameResolved.vip === true && isVip === true,
      frameBubble: frameResolved.bubble === true && isVip === true,
      text: verdict.text,
      channel,
      placeId: current.placeId,
      // 0.8.7: сырой jobId отправителя в общий чат не уходит — только VIP,
      // и только в очищенном виде внутри `join`.
      jobId: isVip ? joinJobId : '',
      // Адрес кнопки «Go» (0.8.5): очищенные placeId/joinJobId — источник
      // истины для клиента, а не сырой текущий jobId.
      join: { placeId: joinPlaceId, jobId: joinJobId },
      // 0.9.50: владелец «Выделения трейда» — яркое объявление в трейд-чате.
      // 0.9.63: флаг не привязан к каналу — фон/рамка включаются и в «Текущем
      // сервере», и в общем трейд-чате (раньше `channel === 'trade'` оставлял
      // server-ленту без выделения, что и было вторым багом 0.9.62).
      // 0.9.65: флаг из актуального профиля, покупка действует без перезахода.
      tradeHighlight: Boolean(shopNow && shopNow.tradeHighlight),
      ts: Date.now()
    };

    rememberMessage(targetRoom, message);
    io.to(targetRoom).emit('chat_message', message);
    if (typeof ack === 'function') ack({ ok: true, id: message.id });
  });

  socket.on('switch_room', (payload = {}) => {
    const current = users.get(socket.id);
    if (!current) return;

    const nextPlaceId = joinLink.normalizeAdoptMePlaceId(payload.placeId, current.placeId);
    const nextJobId = String(payload.jobId || '').trim().slice(0, 64);
    if (!nextJobId) {
      socket.emit('system_warn', { code: 'BAD_ROOM', reason: 'Не передан jobId для смены комнаты.' });
      return;
    }
    // 0.9.16: jobId принадлежит инстансу КОНКРЕТНОГО плейса. Клиент не
    // присылает пару «новый плейс + jobId старого» (app.js держит комнату
    // закрытой до строки `Joining game`), поэтому здесь достаточно normalise.
    if (nextPlaceId === current.placeId && nextJobId === current.jobId) return;

    const oldPlaceId = current.placeId;
    const oldJobId = current.jobId;

    socket.leave(serverRoom(oldPlaceId, oldJobId));
    // 0.9.16: глобальная комната одна на всю вселенную Adopt Me! — телепорт
    // остров ⇄ хаб и смена jobId НЕ должны выкидывать игрока из трейд-ленты.
    if (gameRoom(oldPlaceId) !== gameRoom(nextPlaceId)) socket.leave(gameRoom(oldPlaceId));

    current.placeId = nextPlaceId;
    current.jobId = nextJobId;
    if (payload.username) {
      const nextName = String(payload.username).trim().slice(0, 24);
      if (nextName) current.username = nextName;
    }

    socket.join(serverRoom(current.placeId, current.jobId));
    socket.join(gameRoom(current.placeId));

    socket.emit('room_changed', {
      placeId: current.placeId,
      jobId: current.jobId,
      username: current.username,
      // Стиль переживает смену комнаты: клиенту не нужно перезапрашивать его
      // и он не «слетает» при переходе между вкладками/серверами.
      frameStyle: frameStyles.resolveFrameStyle(
        current.frameStyle,
        traderService.isTraderHwid(current.hwid),
        Boolean(liveShopProfile(current).upgrades.exclusive_nick_styles)
      ).style
    });

    knownHwids.set(current.username.toLowerCase(), current.hwid);

    broadcastOnline(oldPlaceId, oldJobId);
    broadcastOnline(current.placeId, current.jobId);
    console.log(`[switch] ${current.username}: ${oldPlaceId}/${oldJobId} -> ${current.placeId}/${current.jobId}`);
  });

  socket.on('report_status', (_payload, ack) => {
    const current = users.get(socket.id);
    const respond = (result) => {
      if (typeof ack === 'function') ack(result);
      return result;
    };
    if (!current) return respond({ ok: false, code: 'NO_USER' });
    const status = reportsService.reportStatusFor({ hwid: current.hwid, ip: current.ip });
    console.log(`[report] статус для ${current.username}: ложных=${status.falseReportsCount} за24ч=${status.sentLast24h} блок=${status.blockedUntil ? 'да' : 'нет'}`);
    return respond({ ok: true, ...status });
  });

  socket.on('report_user', (payload = {}, ack) => {
    const reporter = users.get(socket.id);
    if (!reporter) {
      if (typeof ack === 'function') ack({ ok: false, code: 'NO_USER' });
      return;
    }

    const targetUsername = String(payload.targetUsername || '').trim().slice(0, 24);
    if (!targetUsername) {
      socket.emit('system_warn', { code: 'BAD_REPORT', reason: 'Не указан пользователь для жалобы.' });
      if (typeof ack === 'function') ack({ ok: false, code: 'BAD_REPORT' });
      return;
    }

    if (targetUsername.toLowerCase() === reporter.username.toLowerCase()) {
      socket.emit('system_warn', { code: 'SELF_REPORT', reason: 'Нельзя жаловаться на самого себя.' });
      if (typeof ack === 'function') ack({ ok: false, code: 'SELF_REPORT' });
      return;
    }

    const now = Date.now();
    pruneReports(now);

    const targetUser = [...users.values()].find(
      (u) => u.username.toLowerCase() === targetUsername.toLowerCase()
    );
    // 0.9.65: HWID цели берём ТОЛЬКО из серверных данных (онлайн-запись или
    // последний известный HWID этого ника). Клиентский `payload.targetHwid`
    // больше не принимается: иначе тремя поддельными HWID можно было
    // авто-эскалацией забанить любого игрока.
    const targetHwid = String(
      (targetUser && targetUser.hwid)
      || knownHwids.get(targetUsername.toLowerCase())
      || ''
    ).slice(0, 128);
    const reason = String(payload.reason || 'Не указана').slice(0, 120);
    const lastMessage = String(payload.lastMessage || '').slice(0, MAX_MESSAGE_LENGTH);

    // The channel the report came from decides which ring buffer gives context:
    // trade chat lives in the per-place room, server chat in place+job room.
    const channel = payload.channel === 'trade' ? 'trade' : 'server';
    const targetPlaceId = (targetUser && targetUser.placeId) || reporter.placeId;
    const targetJobId = (targetUser && targetUser.jobId) || reporter.jobId;
    const reportRoom = channel === 'trade'
      ? gameRoom(targetPlaceId)
      : serverRoom(targetPlaceId, targetJobId);

    // 1) Блок за ложные жалобы (≥5 отклонённых → 24 ч пауза).
    const allowed = reportsService.checkReporterAllowed(
      { hwid: reporter.hwid, ip: reporter.ip },
      now
    );
    if (!allowed.ok) {
      socket.emit('system_warn', { code: allowed.code, reason: allowed.reason, retryAfterMs: allowed.retryAfterMs });
      if (typeof ack === 'function') ack({ ...allowed, reportStatus: reportsService.reportStatusFor({ hwid: reporter.hwid, ip: reporter.ip }, now) });
      return;
    }

    // 2) Не более 1 жалобы на одного игрока за 10 минут.
    const duplicate = reportsService.checkDuplicate(
      { hwid: reporter.hwid, ip: reporter.ip },
      { username: targetUsername, hwid: targetHwid },
      now
    );
    if (!duplicate.ok) {
      socket.emit('system_warn', { code: duplicate.code, reason: duplicate.reason, retryAfterMs: duplicate.retryAfterMs });
      if (typeof ack === 'function') ack({ ...duplicate, reportStatus: reportsService.reportStatusFor({ hwid: reporter.hwid, ip: reporter.ip }, now) });
      return;
    }

    // 3) Не более 3 жалоб за 24 ч с одного HWID (анти-спам).
    const daily = reportsService.checkDailyLimit({ hwid: reporter.hwid, ip: reporter.ip }, now);
    if (!daily.ok) {
      socket.emit('system_warn', { code: daily.code, reason: daily.reason, retryAfterMs: daily.retryAfterMs });
      if (typeof ack === 'function') ack({ ...daily, reportStatus: reportsService.reportStatusFor({ hwid: reporter.hwid, ip: reporter.ip }, now) });
      return;
    }

    const isVipTarget = Boolean(targetHwid) && vipAccess.resolveVip({
      hwid: targetHwid,
      isTrader: traderService.isTraderHwid(targetHwid)
    }).isVip;

    const record = reportsService.addReport({
      at: now,
      reason,
      lastMessage,
      channel,
      room: reportRoom,
      context: contextSnapshot(reportRoom, targetUsername, reportsService.CONTEXT_MESSAGES),
      target: {
        username: targetUsername,
        hwid: targetHwid,
        ip: (targetUser && targetUser.ip) || '',
        online: Boolean(targetUser),
        isVip: isVipTarget
      },
      reporter: {
        username: reporter.username,
        hwid: reporter.hwid,
        ip: reporter.ip
      }
    });

    reports.push({
      targetUsername,
      targetHwid,
      reporterUsername: reporter.username,
      reporterId: keyFor(reporter),
      reason,
      lastMessage,
      at: now
    });
    sessionReports += 1;

    const targetNameLower = targetUsername.toLowerCase();
    const matching = reports.filter((r) => {
      if (r.at < now - REPORT_WINDOW_MS) return false;
      const sameHwid = Boolean(targetHwid) && r.targetHwid === targetHwid;
      const sameName = r.targetUsername.toLowerCase() === targetNameLower;
      return sameHwid || sameName;
    });
    const uniqueReporters = new Set(matching.map((r) => r.reporterId));
    // Авто-эскалация — только по уникальным HWID за 24 ч, ложные жалобы не считаются.
    const uniqueHwidReporters = reportsService.uniqueReportersFor(
      { username: targetUsername, hwid: targetHwid },
      now
    );

    notifyTelegram(
      `🚩 Жалоба на ${targetUsername}\n` +
      `От: ${reporter.username}${record.reporter.suspiciousReporter ? ' ⚠️ (частый жалобщик)' : ''}\n` +
      `Причина: ${reason}\n` +
      `Сообщение: ${lastMessage || '—'}\n` +
      `Уникальных HWID за 24 ч: ${uniqueHwidReporters}/${reportsService.AUTO_ESCALATE_UNIQUE_HWID}`
    );

    console.log(
      `[report] ${reporter.username} → ${targetUsername} (${record.id}) ` +
      `open=${reportsService.stats().open} uniqueHwid=${uniqueHwidReporters}` +
      `${record.reporter.suspiciousReporter ? ' SUSPICIOUS_REPORTER' : ''}`
    );

    let escalated = false;

    // Авто-эскалация: ≥3 уникальных HWID, цель ещё не наказана по этой волне.
    if (uniqueHwidReporters >= reportsService.AUTO_ESCALATE_UNIQUE_HWID) {
      const alreadyMuted = muteUntilFor({ hwid: targetHwid, username: targetUsername }) > now;
      if (!alreadyMuted) {
        const ladder = reportsService.nextLadderStep({ username: targetUsername, hwid: targetHwid });
        escalated = true;
        const result = applyLadderStep(ladder, {
          targetHwid,
          targetUsername,
          targetIp: record.target.ip || '',
          reason: `Авто-эскалация: ${uniqueHwidReporters} уникальных HWID за 24 ч.`
        });
        // Все открытые жалобы на этого игрока закрываются одним решением.
        for (const open of reportsService.openReportsFor({ username: targetUsername, hwid: targetHwid })) {
          reportsService.resolveReport(open.id, ladder.action === 'BAN' ? 'banned' : 'muted', {
            punishment: { action: ladder.action, label: ladder.label, until: result.until }
          });
        }
        notifyTelegram(`⛔ Авто-эскалация: ${targetUsername} → ${ladder.label} (${uniqueHwidReporters} уникальных HWID).`);
      }
    }

    if (typeof ack === 'function') {
      ack({
        ok: true,
        count: uniqueHwidReporters,
        uniqueReporters: uniqueReporters.size,
        autoBan: escalated,
        reportId: record.id,
        reportStatus: reportsService.reportStatusFor({ hwid: reporter.hwid, ip: reporter.ip }, now)
      });
    }
  });

  socket.on('disconnect', (reason) => {
    const current = users.get(socket.id);
    if (!current) return;
    users.delete(socket.id);
    broadcastOnline(current.placeId, current.jobId);
    pushAdminEvent('online', { reason: 'leave', online: totalOnlineCount() });
    console.log(`[leave] ${current.username} (${reason}) (users: ${users.size})`);
  });
});

function printBanner() {
  const admin = adminAuth.getPassword();
  const adminUrl = `http://localhost:${PORT}/admin`;
  const line = '='.repeat(64);
  const thin = '-'.repeat(64);
  const version = require('./package.json').version;

  console.log(line);
  console.log(`  Voxly • RobloxChat server ${version}`);
  console.log(line);
  console.log(`  Веб-админка  : ${adminUrl}`);
  console.log(`  Админ-пароль : ${admin.password}`);
  console.log(`  Источник     : ${admin.source}`);
  console.log(`  Ключи TRADER : ${traderService.KEYS_FILE}`);
  console.log(thin);
  console.log('  Команды в этой консоли:');
  console.log('    help            — эта подсказка');
  console.log('    gen 30 5        — сгенерировать 5 ключей на 30 дней');
  console.log('    list            — список ключей');
  console.log('    revoke <KEY>    — отозвать ключ (бан)');
  console.log('    stats           — статистика ключей и онлайн');
  console.log(line);
}

const STATUS_LABELS = {
  new: 'Новый',
  active: 'Активен',
  expired: 'Истёк',
  revoked: 'Отозван'
};

function consoleList() {
  const list = traderService.listKeys();
  if (!list.length) {
    console.log('[console] Ключей пока нет. Используйте: gen 30 5');
    return;
  }
  console.log(`[console] Всего ключей: ${list.length}`);
  for (const record of list) {
    const expiry = record.expiresAt ? new Date(record.expiresAt).toLocaleDateString('ru-RU') : '—';
    const status = record.status === 'active'
      ? `Активен до ${expiry} (${record.daysLeft} дн.)`
      : STATUS_LABELS[record.status] || record.status;
    const owner = record.boundUsername ? `${record.boundUsername} / ${String(record.boundHwid || '').slice(0, 8)}…` : '—';
    console.log(`  ${record.key}  ${status}  ${owner}`);
  }
}

function consoleStats() {
  const s = traderService.stats();
  console.log(
    `[console] онлайн: ${users.size} | TRADER активных: ${s.activeTraders} | ключей: ${s.total} ` +
    `(новых ${s.newKeys}, активных ${s.active}, истёкших ${s.expired}, отозванных ${s.revoked})` +
    ` | жалоб за сессию: ${sessionReports}`
  );
}

function runConsoleCommand(rawLine) {
  const input = String(rawLine || '').trim();
  if (!input) return;
  const [command, ...args] = input.split(/\s+/);

  switch (command.toLowerCase()) {
    case 'help':
      printBanner();
      break;

    case 'gen': {
      const days = args[0] === undefined ? 30 : Number(args[0]);
      const count = args[1] === undefined ? 1 : Number(args[1]);
      const result = traderService.generateKeys({ days, count });
      if (!result.ok) {
        console.log(`[console] ${result.reason}`);
        return;
      }
      console.log(`[console] Сгенерировано ${result.keys.length} ключ(ей) на ${days} дн.:`);
      for (const record of result.keys) console.log(`  ${record.key}`);
      break;
    }

    case 'list':
      consoleList();
      break;

    case 'revoke': {
      if (!args[0]) {
        console.log('[console] Укажите ключ: revoke VOXLY-XXXX-XXXX-XXXX');
        return;
      }
      const result = traderService.revoke(args[0]);
      if (!result.ok) {
        console.log(`[console] ${result.reason}`);
        return;
      }
      console.log(`[console] Ключ ${result.record.key} отозван.`);
      break;
    }

    case 'stats':
      consoleStats();
      break;

    default:
      console.log(`[console] Неизвестная команда «${command}». Введите help.`);
  }
}

function startConsole() {
  if (!process.stdin.isTTY) return;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    prompt: 'voxly> '
  });

  rl.prompt();
  rl.on('line', (line) => {
    try {
      runConsoleCommand(line);
    } catch (err) {
      console.error('[console]', err.message);
    }
    rl.prompt();
  });
}

// ===== J.A.R.V.I.S admin WebSocket stream ==================================
// `/api/admin/stream` пушит события изменения онлайна, балансов, покупок,
// жалоб и новых записей журнала. Токен проверяется по query (?token=...) —
// браузер не умеет отправлять заголовок Authorization в WebSocket handshake.
const { WebSocketServer } = require('ws');

const adminStream = new WebSocketServer({ noServer: true });

function adminTokenFromRequest(req) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const queryToken = url.searchParams.get('token') || '';
    if (queryToken && adminAuth.verify(queryToken)) return queryToken;
  } catch (_) { /* ignore */ }
  const header = req.headers && req.headers.authorization ? String(req.headers.authorization) : '';
  const headerToken = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (headerToken && adminAuth.verify(headerToken)) return headerToken;
  return '';
}

httpServer.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (_) { pathname = ''; }
  if (pathname !== '/api/admin/stream') return; // остальные upgrade обрабатывает socket.io
  const token = adminTokenFromRequest(req);
  if (!token) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  adminStream.handleUpgrade(req, socket, head, (ws) => {
    ws.adminToken = token;
    adminStream.emit('connection', ws, req);
  });
});

const adminStreamClients = new Set();

adminStream.on('connection', (ws) => {
  adminStreamClients.add(ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('close', () => adminStreamClients.delete(ws));
  ws.on('error', () => adminStreamClients.delete(ws));
  ws.send(JSON.stringify({ type: 'hello', at: Date.now(), online: totalOnlineCount() }));
});

// Heartbeat: мёртвые соединения (закрытый ноутбук, спящий режим) не висят вечно.
setInterval(() => {
  for (const ws of adminStreamClients) {
    if (ws.isAlive === false) { adminStreamClients.delete(ws); try { ws.terminate(); } catch (_) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) { adminStreamClients.delete(ws); }
  }
}, 30 * 1000).unref?.();

/**
 * Пуш события всем подключённым админ-клиентам.
 * @param {string} type stats|online|balances|purchases|reports|ledger|log
 * @param {object} [data]
 */
function pushAdminEvent(type, data = {}) {
  if (!adminStreamClients.size) return;
  const payload = JSON.stringify({ type, at: Date.now(), ...data });
  for (const ws of adminStreamClients) {
    if (ws.readyState !== 1) { adminStreamClients.delete(ws); continue; }
    try { ws.send(payload); } catch (_) { adminStreamClients.delete(ws); }
  }
}

app.get('/api/admin/stream/info', requireAdmin, (_req, res) => {
  res.json({ ok: true, clients: adminStreamClients.size, path: '/api/admin/stream' });
});

// ===== Heatmap активности (7×24) ===========================================
// Считается по реальным данным: журнал экономики (ledger) и профили игроков
// (updatedAt). День недели — понедельник первый (1 = Пн … 7 = Вс).
function buildActivityHeatmap() {
  const heatmap = [];
  for (let d = 0; d < 7; d += 1) {
    const row = [];
    for (let h = 0; h < 24; h += 1) row.push(0);
    heatmap.push(row);
  }
  const now = Date.now();
  const weekMs = 7 * 24 * 60 * 60 * 1000;

  const bump = (iso) => {
    if (!iso) return;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return;
    if (now - date.getTime() > weekMs) return;
    const dayIndex = (date.getDay() + 6) % 7; // 0=Пн
    heatmap[dayIndex][date.getHours()] += 1;
  };

  try {
    const ledger = clientShopService.listLedger(500);
    for (const entry of ledger.entries || []) bump(entry.at);
  } catch (err) {
    console.error('[admin] heatmap ledger:', err.message);
  }

  try {
    const usersList = clientShopService.listUsers('');
    for (const user of usersList.users || []) bump(user.updatedAt);
  } catch (err) {
    console.error('[admin] heatmap users:', err.message);
  }

  return heatmap;
}

app.get('/api/admin/shop/activity', requireAdmin, (_req, res) => {
  try {
    res.json({ ok: true, days: 7, hours: 24, heatmap: buildActivityHeatmap() });
  } catch (err) {
    console.error('[admin] GET /api/admin/shop/activity failed:', err.message);
    res.status(500).json({ ok: false, error: 'activity_unavailable' });
  }
});

function start() {
  valuesService.start();
  iconIndexService.start();
  httpServer.listen(PORT, () => {
    console.log(`[server] Roblox RU Chat Overlay listening on http://localhost:${PORT}`);
    console.log(`[server] Telegram notifications: ${TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID ? 'enabled' : 'disabled (console only)'}`);
    console.log(`[server] Values: ${JSON.stringify(valuesService.getStatus())}`);
    printBanner();
    startConsole();
  });
}

if (require.main === module) {
  start();
}

module.exports = { app, httpServer, io, start, runConsoleCommand, referralApplyRewards };
