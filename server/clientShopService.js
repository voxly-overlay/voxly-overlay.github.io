'use strict';

// ============================================================================
// 0.9.50 — VoxCoin (VC) и серверная экономика Магазина.
//
// Единая валюта VoxCoin (VC), курс 1 VC = 1 ₽. Стартовый баланс 0.
// Хранилище: server/data/shop-economy.json (override SHOP_DATA_FILE — тесты и
// изолированные прогоны). Всё атомарно в одном процессе Node: мутации идут
// через `mutate()`, который держит синхронную критическую секцию (read-modify-
// write без await), поэтому два одновременных HTTP-запроса не могут списать VC
// дважды или активировать один код дважды.
//
// Сущности:
//  - codes:   Map<code, { code, amountVc, note, createdAt, activatedAt,
//                        activatedBy, revoked }>
//  - users:   Map<key,  профиль>. key — стабильный идентификатор пользователя
//             (hwid; fallback userId / username). HWID общий с traderService,
//             поэтому купленный VIP продлевает ТУ ЖЕ запись, что и ключ VOXLY.
//  - catalog: цены и тексты витрины, редактируются в админке без пересборки.
//  - ledger:  журнал последних операций (активации кодов и покупки).
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const traderService = require('./traderService');

const DAY_MS = 24 * 60 * 60 * 1000;
const VC_PER_RUB = 1;

// Единый формат кодов пополнения: VOXLY-XXXX-XXXX (2 блока по 4).
const CODE_REGEX = /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const MAX_CODE_BATCH = 100;
const MAX_CODE_AMOUNT = 1000000; // 1 млн VC — верхняя граница номинала
const MAX_ADJUST = 1000000;      // ручная правка баланса в админке
const LEDGER_LIMIT = 400;        // храним последние операции (журнал)

const DEFAULT_FILE = path.join(__dirname, 'data', 'shop-economy.json');
// SHOP_ECONOMY_FILE — актуальное имя (0.9.58), SHOP_DATA_FILE — историческое
// (только для совместимости со старыми тестовыми прогонами).
const DATA_FILE = process.env.SHOP_ECONOMY_FILE
  ? path.resolve(process.env.SHOP_ECONOMY_FILE)
  : (process.env.SHOP_DATA_FILE
    ? path.resolve(process.env.SHOP_DATA_FILE)
    : DEFAULT_FILE);

// ----- Каталог по умолчанию ------------------------------------------------

const DEFAULT_ITEMS = [
  {
    id: 'trader_7d',
    kind: 'vip',
    icon: 'bolt',
    title: 'TRADER · 7 дней',
    subtitle: 'На неделю / под ивент',
    description: 'Значок TRADER, 4 премиум-стиля ника и ускоренные кулдауны',
    priceVc: 149,
    days: 7,
    permanent: false,
    badge: null,
    featured: false,
    enabled: true
  },
  {
    id: 'trader_30d',
    kind: 'vip',
    icon: 'bolt',
    title: 'TRADER · 30 дней',
    subtitle: 'Месяц без ограничений',
    description: 'Всё то же самое на 30 дней — лучшая цена за день',
    priceVc: 349,
    days: 30,
    permanent: false,
    badge: 'Популярный',
    featured: true,
    enabled: true
  },
  {
    id: 'hunt_slots_2',
    kind: 'upgrade',
    icon: 'slots',
    title: '+2 слота Охоты за петом',
    subtitle: 'Разово, навсегда',
    description: 'Отслеживай до 5 петов одновременно вместо 3',
    priceVc: 50,
    maxHuntSlots: 5,
    permanent: true,
    badge: null,
    featured: false,
    enabled: true
  },
  {
    id: 'exclusive_nick_styles',
    kind: 'upgrade',
    icon: 'frame',
    title: 'Эксклюзивные стили ника',
    subtitle: 'Разово, навсегда',
    description: '4 коллекционных живых эффекта ника: Сакура, Голограмма, Золото, Бездна',
    priceVc: 790,
    permanent: true,
    preview: 'nick-styles',
    badge: null,
    featured: false,
    enabled: true
  },
  {
    id: 'trade_highlight',
    kind: 'upgrade',
    icon: 'megaphone',
    // 0.9.61: лот 990 VC — радужное мерцание рамки + золотой анонс входа (см. shop-catalog.js).
    title: 'Эксклюзивный стиль ника',
    subtitle: 'Разово, навсегда',
    description: 'Эксклюзивное радужное мерцание твоих сообщений и трейдов + золотой анонс входа на текущем сервере и в общем трейд-чате навсегда',
    priceVc: 990,
    permanent: true,
    preview: 'trade-highlight',
    badge: null,
    featured: false,
    enabled: true
  }
];

const DEFAULT_DISPLAY = {
  shopBadge: 'Пополнение через FunPay · 1 VC = 1 ₽',
  rate: '1 VC = 1 ₽'
};

// Эксклюзивные стили ника (набор за exclusive_nick_styles).
// 0.9.53: коллекционные Nitro-эффекты. id неизменны — они лежат в профилях
// пользователей (selectedNickStyle / exclusiveNickStyles), меняются только метки.
const NICK_STYLES = [
  { id: 'x_aurora', label: 'Sakura Drift' },
  { id: 'x_prism', label: 'Cyber Glitch' },
  { id: 'x_royal', label: 'Solar Sovereign' },
  { id: 'x_plasma', label: 'Shadow Vortex' }
];
const NICK_STYLE_IDS = NICK_STYLES.map((style) => style.id);
const DEFAULT_NICK_STYLE = 'x_aurora';

// ----- Состояние ------------------------------------------------------------

const state = {
  codes: new Map(),
  users: new Map(),
  catalog: { items: DEFAULT_ITEMS.map((item) => ({ ...item })), display: { ...DEFAULT_DISPLAY } },
  ledger: []
};
let loaded = false;

function iso(ms) {
  return new Date(ms).toISOString();
}

function toMs(value) {
  if (!value) return 0;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function clampInt(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const i = Math.round(n);
  if (i < min || i > max) return null;
  return i;
}

// ----- Пользовательский ключ -----------------------------------------------

/** Стабильный ключ профиля: hwid → userId → username. Пусто = аноним. */
function userKeyOf(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const hwid = String(source.hwid || '').trim().slice(0, 128);
  if (hwid) return { key: `hwid:${hwid}`, hwid, username: String(source.username || '').slice(0, 24) || null };
  const userId = String(source.userId || '').trim().slice(0, 32);
  if (userId) return { key: `uid:${userId}`, hwid: null, username: String(source.username || '').slice(0, 24) || null };
  const username = String(source.username || '').trim().toLowerCase().slice(0, 24);
  if (username) return { key: `name:${username}`, hwid: null, username };
  return null;
}

function normalizeUserProfile(raw) {
  if (!raw || typeof raw !== 'object' || !raw.key) return null;
  const upgrades = {};
  const src = raw.upgrades && typeof raw.upgrades === 'object' ? raw.upgrades : {};
  for (const [id, value] of Object.entries(src)) {
    if (value === true) upgrades[id] = true;
  }
  return {
    key: String(raw.key).slice(0, 160),
    id: String(raw.id || '').slice(0, 64) || String(raw.key).slice(0, 64),
    hwid: raw.hwid ? String(raw.hwid).slice(0, 128) : null,
    username: raw.username ? String(raw.username).slice(0, 24) : null,
    userId: raw.userId ? String(raw.userId).slice(0, 32) : null,
    displayName: raw.displayName ? String(raw.displayName).slice(0, 24) : (raw.username || null),
    balanceVc: Math.max(0, Math.round(Number(raw.balanceVc) || 0)),
    upgrades,
    selectedNickStyle: NICK_STYLE_IDS.includes(raw.selectedNickStyle) ? raw.selectedNickStyle : null,
    createdAt: raw.createdAt ? iso(toMs(raw.createdAt) || Date.now()) : iso(Date.now()),
    updatedAt: raw.updatedAt ? iso(toMs(raw.updatedAt) || Date.now()) : iso(Date.now()),
    notes: raw.notes ? String(raw.notes).slice(0, 200) : null
  };
}

function normalizeCode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const code = String(raw.code || '').trim().toUpperCase();
  if (!CODE_REGEX.test(code)) return null;
  const amountVc = clampInt(raw.amountVc, 1, MAX_CODE_AMOUNT);
  if (!amountVc) return null;
  return {
    code,
    amountVc,
    note: raw.note ? String(raw.note).slice(0, 60) : '',
    createdAt: raw.createdAt ? iso(toMs(raw.createdAt) || Date.now()) : iso(Date.now()),
    activatedAt: raw.activatedAt ? iso(toMs(raw.activatedAt) || 0) : null,
    activatedBy: raw.activatedBy ? String(raw.activatedBy).slice(0, 160) : null,
    activatedByName: raw.activatedByName ? String(raw.activatedByName).slice(0, 24) : null,
    revoked: raw.revoked === true
  };
}

function mergeCatalog(raw) {
  const items = Array.isArray(raw && raw.items) ? raw.items : [];
  const byId = new Map(DEFAULT_ITEMS.map((item) => [item.id, { ...item }]));
  for (const item of items) {
    if (!item || !byId.has(item.id)) continue;
    const base = byId.get(item.id);
    const price = clampInt(item.priceVc, 0, MAX_CODE_AMOUNT);
    base.priceVc = price === null ? base.priceVc : price;
    base.enabled = item.enabled !== false;
    if (typeof item.badge === 'string' || item.badge === null) base.badge = item.badge ? item.badge.slice(0, 24) : null;
    if (typeof item.featured === 'boolean') base.featured = item.featured;
    byId.set(item.id, base);
  }
  const display = { ...DEFAULT_DISPLAY };
  if (raw && raw.display && typeof raw.display === 'object') {
    if (typeof raw.display.shopBadge === 'string') display.shopBadge = raw.display.shopBadge.slice(0, 80);
    if (typeof raw.display.rate === 'string') display.rate = raw.display.rate.slice(0, 40);
  }
  return { items: [...byId.values()], display };
}

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return;
    for (const raw of Array.isArray(parsed.codes) ? parsed.codes : []) {
      const record = normalizeCode(raw);
      if (record) state.codes.set(record.code, record);
    }
    for (const raw of Array.isArray(parsed.users) ? parsed.users : []) {
      const profile = normalizeUserProfile(raw);
      if (profile) state.users.set(profile.key, profile);
    }
    if (Array.isArray(parsed.ledger)) state.ledger = parsed.ledger.slice(-LEDGER_LIMIT);
    state.catalog = mergeCatalog(parsed.catalog);
  } catch (err) {
    console.error('[shop] база экономики повреждена, начинаем с чистой:', err.message);
    try {
      fs.renameSync(DATA_FILE, `${DATA_FILE}.corrupt-${Date.now()}`);
    } catch (_) {
      // Файл мог исчезнуть между чтением и переименованием — не критично.
    }
    state.codes.clear();
    state.users.clear();
    state.ledger = [];
  }
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const payload = {
      version: 1,
      updatedAt: iso(Date.now()),
      catalog: state.catalog,
      codes: [...state.codes.values()],
      users: [...state.users.values()],
      ledger: state.ledger.slice(-LEDGER_LIMIT)
    };
    const tmp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
    return true;
  } catch (err) {
    console.error('[shop] не удалось сохранить базу экономики:', err.message);
    return false;
  }
}

/**
 * Синхронная критическая секция: мутация + персист + откат при исключении.
 * Никаких await внутри — иначе возможна гонка между двумя запросами.
 */
function mutate(fn) {
  ensureLoaded();
  const snapshot = JSON.stringify({
    codes: [...state.codes.values()],
    users: [...state.users.values()],
    ledger: state.ledger,
    catalog: state.catalog
  });
  try {
    const result = fn();
    persist();
    return result;
  } catch (err) {
    // Откат к снимку: гарантия того, что неудачная покупка не оставит
    // списанный баланс без активированного товара.
    try {
      const restored = JSON.parse(snapshot);
      state.codes = new Map(restored.codes.map((c) => [c.code, c]));
      state.users = new Map(restored.users.map((u) => [u.key, u]));
      state.ledger = restored.ledger;
      state.catalog = restored.catalog;
    } catch (_) {
      // ignore
    }
    throw err;
  }
}

function ledgerPush(entry) {
  state.ledger.push({
    id: crypto.randomBytes(6).toString('hex'),
    at: iso(Date.now()),
    ...entry
  });
  if (state.ledger.length > LEDGER_LIMIT) state.ledger = state.ledger.slice(-LEDGER_LIMIT);
}

// ----- Профиль для клиента -------------------------------------------------

function profileForClient(profile, now = Date.now()) {
  ensureLoaded();
  const trader = profile && profile.hwid ? traderService.getStatusForHwid(profile.hwid) : null;
  const upgrades = profile ? { ...profile.upgrades } : {};
  if (trader && trader.isTrader && trader.expiresAt) {
    upgrades.trader = true;
  }
  const ownsExclusive = upgrades.exclusive_nick_styles === true;
  return {
    ok: true,
    userId: profile ? profile.id : null,
    displayName: profile ? profile.displayName : null,
    balanceVc: profile ? profile.balanceVc : 0,
    rate: VC_PER_RUB,
    isTrader: Boolean(trader && trader.isTrader),
    vipUntil: trader && trader.isTrader ? trader.expiresAt : null,
    upgrades,
    extraHuntSlots: profile && profile.upgrades.hunt_slots_2 ? 2 : 0,
    maxHuntSlots: profile && profile.upgrades.hunt_slots_2 ? 5 : 3,
    exclusiveNickStyles: ownsExclusive ? NICK_STYLE_IDS.slice() : [],
    selectedNickStyle: ownsExclusive ? (profile.selectedNickStyle || DEFAULT_NICK_STYLE) : null,
    tradeHighlight: Boolean(profile && profile.upgrades.trade_highlight),
    updatedAt: profile ? profile.updatedAt : null,
    serverTime: iso(now)
  };
}

function guestProfile() {
  return profileForClient(null);
}

/**
 * 0.9.64: поиск существующего профиля по «слабым» признакам, когда hwid не дошёл.
 * Раньше `GET /api/shop/profile` без hwid, но с ником/userId, отдавал пустого
 * гостя (balanceVc 0) — окно магазина показывало «Баланс: 0 VC», хотя
 * профиль существовал. Теперь ник/userId — фолбэк ТОЛЬКО на чтение: новый
 * профиль по ним не создаётся, чтобы не плодить дубли.
 */
function findProfileByWeakIdentity(source) {
  const uid = String(source.userId || '').trim();
  if (uid) {
    const direct = state.users.get(`uid:${uid}`);
    if (direct) return direct;
    for (const profile of state.users.values()) {
      if (profile.userId && String(profile.userId) === uid) return profile;
    }
  }
  const nick = String(source.username || source.displayName || '').trim().toLowerCase();
  if (nick) {
    const direct = state.users.get(`name:${nick}`);
    if (direct) return direct;
    for (const profile of state.users.values()) {
      const pn = String(profile.username || profile.displayName || '').trim().toLowerCase();
      if (pn && pn === nick) return profile;
    }
  }
  return null;
}

/** Профиль из памяти БЕЗ создания записи (GET /api/shop/profile). */
function getProfile(rawIdentity) {
  ensureLoaded();
  const ident = userKeyOf(rawIdentity);
  if (!ident) return guestProfile();
  const profile = state.users.get(ident.key);
  if (profile) return profileForClient(profile);
  // 0.9.64: точного ключа нет — пробуем найти тот же профиль по нику/userId.
  const source = rawIdentity && typeof rawIdentity === 'object' ? rawIdentity : {};
  const weak = findProfileByWeakIdentity(source);
  return profileForClient(weak || null);
}

/** Создание/обновление записи при подключении к чату (startup: 0 VC). */
function ensureUser(rawIdentity) {
  return mutate(() => {
    const ident = userKeyOf(rawIdentity);
    if (!ident) return guestProfile();
    let profile = state.users.get(ident.key);
    const now = Date.now();
    // Используем displayName из rawIdentity, если он передан
    const incomingDisplayName = rawIdentity && rawIdentity.displayName
      ? String(rawIdentity.displayName).slice(0, 24)
      : null;
    if (!profile) {
      profile = normalizeUserProfile({
        key: ident.key,
        id: crypto.createHash('sha1').update(ident.key).digest('hex').slice(0, 16),
        hwid: ident.hwid,
        username: ident.username,
        userId: rawIdentity && rawIdentity.userId ? String(rawIdentity.userId).slice(0, 32) : null,
        displayName: incomingDisplayName || ident.username,
        balanceVc: 0,
        upgrades: {},
        createdAt: iso(now),
        updatedAt: iso(now)
      });
      state.users.set(profile.key, profile);
      ledgerPush({ type: 'user_created', key: profile.key, name: profile.displayName, balanceVc: 0 });
    } else {
      let changed = false;
      // Обновляем username
      if (ident.username && profile.username !== ident.username) {
        profile.username = ident.username;
        changed = true;
      }
      // Обновляем displayName — всегда берем актуальный ник
      if (incomingDisplayName && profile.displayName !== incomingDisplayName) {
        profile.displayName = incomingDisplayName;
        changed = true;
      }
      // Заполняем HWID если его не было
      if (ident.hwid && !profile.hwid) {
        profile.hwid = ident.hwid;
        changed = true;
      }
      if (changed) profile.updatedAt = iso(now);
    }
    return profileForClient(profile, now);
  });
}

// ----- Каталог --------------------------------------------------------------

function getCatalog() {
  ensureLoaded();
  return {
    ok: true,
    currency: 'VC',
    rate: VC_PER_RUB,
    display: { ...state.catalog.display },
    items: state.catalog.items.map((item) => ({ ...item })),
    nickStyles: NICK_STYLES.map((style) => ({ ...style }))
  };
}

function saveCatalog(patch) {
  return mutate(() => {
    const next = mergeCatalog({
      items: state.catalog.items.map((item) => {
        const incoming = patch && Array.isArray(patch.items)
          ? patch.items.find((candidate) => candidate && candidate.id === item.id)
          : null;
        return incoming ? { ...item, ...incoming } : item;
      }),
      display: patch && patch.display ? patch.display : state.catalog.display
    });
    state.catalog = next;
    ledgerPush({
      type: 'catalog_update',
      items: next.items.map((item) => ({ id: item.id, priceVc: item.priceVc, enabled: item.enabled }))
    });
    return getCatalog();
  });
}

// ----- Коды VOXLY-XXXX-XXXX -------------------------------------------------

function randomBlock() {
  const bytes = crypto.randomBytes(4);
  let out = '';
  for (let i = 0; i < 4; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function generateCodeValue() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = `VOXLY-${randomBlock()}-${randomBlock()}`;
    if (!state.codes.has(code)) return code;
  }
  // Практически недостижимо: 36^8 вариантов на 50 попыток.
  throw new Error('не удалось сгенерировать уникальный код');
}

function normalizeCodeValue(value) {
  return String(value == null ? '' : value).trim().toUpperCase().replace(/\s+/g, '');
}

function isValidCodeFormat(value) {
  return CODE_REGEX.test(normalizeCodeValue(value));
}

/**
 * Генерация партии кодов под номинал. amountVc: 1..1000000,
 * count: 1..100, note — произвольная пометка («FunPay», «Акция 8 марта»).
 */
function generateCodes({ amountVc, count, note } = {}) {
  const amount = clampInt(amountVc, 1, MAX_CODE_AMOUNT);
  const batch = clampInt(count, 1, MAX_CODE_BATCH);
  if (!amount) {
    return { ok: false, code: 'BAD_AMOUNT', reason: `Номинал должен быть целым числом от 1 до ${MAX_CODE_AMOUNT} VC.` };
  }
  if (!batch) {
    return { ok: false, code: 'BAD_COUNT', reason: `Количество должно быть целым числом от 1 до ${MAX_CODE_BATCH}.` };
  }
  return mutate(() => {
    const createdAt = iso(Date.now());
    const label = note ? String(note).slice(0, 60) : '';
    const created = [];
    for (let i = 0; i < batch; i += 1) {
      const code = generateCodeValue();
      const record = {
        code,
        amountVc: amount,
        note: label,
        createdAt,
        activatedAt: null,
        activatedBy: null,
        activatedByName: null,
        revoked: false
      };
      state.codes.set(code, record);
      created.push({ ...record });
    }
    ledgerPush({ type: 'codes_generated', count: created.length, amountVc: amount, note: label });
    return { ok: true, amountVc: amount, codes: created };
  });
}

function statusOfCode(record, now = Date.now()) {
  if (record.revoked) return 'revoked';
  if (record.activatedAt) return 'activated';
  return 'active';
}

function decorateCode(record, now = Date.now()) {
  return { ...record, status: statusOfCode(record, now) };
}

function listCodes(filter) {
  ensureLoaded();
  const now = Date.now();
  const all = [...state.codes.values()]
    .map((record) => decorateCode(record, now))
    .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
  if (!filter || filter === 'all') return all;
  return all.filter((record) => record.status === filter);
}

function revokeCode(code) {
  const normalized = normalizeCodeValue(code);
  if (!CODE_REGEX.test(normalized)) {
    return { ok: false, code: 'BAD_CODE', reason: 'Неверный формат кода. Ожидается VOXLY-XXXX-XXXX.' };
  }
  return mutate(() => {
    const record = state.codes.get(normalized);
    if (!record) return { ok: false, code: 'CODE_NOT_FOUND', reason: 'Код не найден.' };
    if (record.revoked) return { ok: true, record: decorateCode(record) };
    record.revoked = true;
    ledgerPush({ type: 'code_revoked', code: normalized, amountVc: record.amountVc });
    return { ok: true, record: decorateCode(record) };
  });
}

function deleteCode(code) {
  const normalized = normalizeCodeValue(code);
  return mutate(() => {
    if (!state.codes.has(normalized)) return { ok: false, code: 'CODE_NOT_FOUND', reason: 'Код не найден.' };
    const record = state.codes.get(normalized);
    // Активированные коды не удаляем физически — журнал должен сохраниться.
    if (record.activatedAt) {
      record.revoked = true;
      ledgerPush({ type: 'code_revoked', code: normalized, amountVc: record.amountVc, deleted: false });
      return { ok: true, code: 'REVOKED', record: decorateCode(record) };
    }
    state.codes.delete(normalized);
    ledgerPush({ type: 'code_deleted', code: normalized, amountVc: record.amountVc });
    return { ok: true, code: 'DELETED' };
  });
}

/**
 * Активация кода: проверка → зачисление VC → пометка. Всё в одной мутации,
 * поэтому повторный запрос с тем же кодом (в т.ч. параллельный) получает
 * CODE_USED, и баланс не удваивается.
 */
function redeemCode({ code, identity } = {}) {
  const normalized = normalizeCodeValue(code);
  if (!CODE_REGEX.test(normalized)) {
    return { ok: false, code: 'BAD_CODE', reason: 'Неверный формат кода. Ожидается VOXLY-XXXX-XXXX.' };
  }
  const ident = userKeyOf(identity);
  if (!ident) return { ok: false, code: 'NO_IDENTITY', reason: 'Не удалось определить пользователя.' };
  return mutate(() => {
    const record = state.codes.get(normalized);
    if (!record) return { ok: false, code: 'CODE_NOT_FOUND', reason: 'Код не найден. Проверьте ввод.' };
    if (record.revoked) return { ok: false, code: 'CODE_REVOKED', reason: 'Код отозван.' };
    if (record.activatedAt) {
      return { ok: false, code: 'CODE_USED', reason: 'Код уже активирован.' };
    }
    let profile = state.users.get(ident.key);
    const now = Date.now();
    if (!profile) {
      profile = normalizeUserProfile({
        key: ident.key,
        id: crypto.createHash('sha1').update(ident.key).digest('hex').slice(0, 16),
        hwid: ident.hwid,
        username: ident.username,
        displayName: ident.username,
        balanceVc: 0,
        upgrades: {},
        createdAt: iso(now),
        updatedAt: iso(now)
      });
      state.users.set(profile.key, profile);
    }
    const balanceBefore = profile.balanceVc;
    profile.balanceVc = balanceBefore + record.amountVc;
    profile.updatedAt = iso(now);
    record.activatedAt = iso(now);
    record.activatedBy = profile.key;
    record.activatedByName = profile.displayName || profile.username || null;
    ledgerPush({
      type: 'code_redeemed',
      code: normalized,
      amountVc: record.amountVc,
      key: profile.key,
      name: record.activatedByName,
      balanceBefore,
      balanceAfter: profile.balanceVc
    });
    return {
      ok: true,
      code: 'REDEEMED',
      amountVc: record.amountVc,
      balanceVc: profile.balanceVc,
      profile: profileForClient(profile, now)
    };
  });
}

// ----- Покупки --------------------------------------------------------------

function findItem(id) {
  return state.catalog.items.find((item) => item.id === id) || null;
}

function ownsItem(profile, item) {
  if (!profile) return false;
  if (item.kind === 'vip') return false; // VIP можно продлевать сколько угодно
  return profile.upgrades[item.id] === true;
}

/**
 * Покупка за VC. Списание и активация — в одной мутации с откатом.
 *  - VIP: продлевает traderService.extendHwid (общая запись с VOXLY-ключами);
 *  - разовые апгрейды: повторная покупка → ALREADY_OWNED, VC не списываются;
 *  - недостаточно VC → INSUFFICIENT_FUNDS, ничего не меняется.
 */
function purchaseItem({ itemId, identity } = {}) {
  ensureLoaded();
  const ident = userKeyOf(identity);
  if (!ident) return { ok: false, code: 'NO_IDENTITY', reason: 'Не удалось определить пользователя.' };
  const item = findItem(String(itemId || ''));
  if (!item) return { ok: false, code: 'ITEM_NOT_FOUND', reason: 'Товар не найден.' };
  if (item.enabled === false) return { ok: false, code: 'ITEM_DISABLED', reason: 'Товар временно недоступен.' };
  const price = Math.max(0, Math.round(Number(item.priceVc) || 0));

  return mutate(() => {
    let profile = state.users.get(ident.key);
    if (!profile) {
      profile = normalizeUserProfile({
        key: ident.key,
        id: crypto.createHash('sha1').update(ident.key).digest('hex').slice(0, 16),
        hwid: ident.hwid,
        username: ident.username,
        displayName: ident.username,
        balanceVc: 0,
        upgrades: {},
        createdAt: iso(Date.now()),
        updatedAt: iso(Date.now())
      });
      state.users.set(profile.key, profile);
    }
    if (ownsItem(profile, item)) {
      return { ok: false, code: 'ALREADY_OWNED', reason: 'Улучшение уже куплено.', profile: profileForClient(profile) };
    }
    if (profile.balanceVc < price) {
      return {
        ok: false,
        code: 'INSUFFICIENT_FUNDS',
        reason: `Недостаточно VC: нужно ${price}, на балансе ${profile.balanceVc}.`,
        need: price - profile.balanceVc,
        profile: profileForClient(profile)
      };
    }

    const now = Date.now();
    if (item.kind === 'vip') {
      // VIP привязан к HWID: без него продление невозможно отдать серверу.
      if (!profile.hwid) {
        return { ok: false, code: 'NO_HWID', reason: 'Для покупки TRADER нужен идентификатор устройства.' };
      }
      const days = clampInt(item.days, 1, traderService.MAX_DAYS) || 7;
      const extended = traderService.extendHwid(profile.hwid, days * DAY_MS, `shop:${item.id}`);
      if (!extended.ok) {
        return { ok: false, code: extended.code || 'VIP_FAILED', reason: extended.reason || 'Не удалось выдать VIP.' };
      }
    }

    const balanceBefore = profile.balanceVc;
    profile.balanceVc = balanceBefore - price;
    profile.updatedAt = iso(now);

    if (item.kind !== 'vip') {
      profile.upgrades[item.id] = true;
      if (item.id === 'exclusive_nick_styles' && !profile.selectedNickStyle) {
        profile.selectedNickStyle = DEFAULT_NICK_STYLE;
      }
    } else {
      profile.upgrades.trader = true;
    }

    ledgerPush({
      type: 'purchase',
      itemId: item.id,
      title: item.title,
      priceVc: price,
      key: profile.key,
      name: profile.displayName || profile.username || null,
      balanceBefore,
      balanceAfter: profile.balanceVc
    });
    return { ok: true, code: 'PURCHASED', item: { ...item }, priceVc: price, profile: profileForClient(profile, now) };
  });
}

/** Выбор активного эксклюзивного стиля ника (только после покупки набора). */
function selectNickStyle({ styleId, identity } = {}) {
  ensureLoaded();
  const ident = userKeyOf(identity);
  if (!ident) return { ok: false, code: 'NO_IDENTITY', reason: 'Не удалось определить пользователя.' };
  const style = String(styleId || '').trim().toLowerCase();
  if (!NICK_STYLE_IDS.includes(style)) {
    return { ok: false, code: 'BAD_STYLE', reason: 'Неизвестный стиль ника.' };
  }
  return mutate(() => {
    const profile = state.users.get(ident.key);
    if (!profile || profile.upgrades.exclusive_nick_styles !== true) {
      return { ok: false, code: 'NOT_OWNED', reason: 'Сначала купите набор «Эксклюзивные стили ника».' };
    }
    profile.selectedNickStyle = style;
    profile.updatedAt = iso(Date.now());
    ledgerPush({ type: 'nick_style', key: profile.key, name: profile.displayName, styleId: style });
    return { ok: true, code: 'SELECTED', selectedNickStyle: style, profile: profileForClient(profile) };
  });
}

/** Надел ли пользователь премиум-выделение трейда (для новостей о входе). */
function hasTradeHighlight(rawIdentity) {
  ensureLoaded();
  const ident = userKeyOf(rawIdentity);
  if (!ident) return false;
  const profile = state.users.get(ident.key);
  return Boolean(profile && profile.upgrades.trade_highlight === true);
}

// ----- Админка --------------------------------------------------------------

function listUsers(query, onlineSet) {
  ensureLoaded();
  const now = Date.now();
  const q = String(query || '').trim().toLowerCase();
  const rows = [...state.users.values()].map((profile) => ({
    key: profile.key,
    id: profile.id,
    hwid: profile.hwid,
    username: profile.username,
    displayName: profile.displayName,
    balanceVc: profile.balanceVc,
    upgrades: { ...profile.upgrades },
    selectedNickStyle: profile.selectedNickStyle,
    trader: profile.hwid ? traderService.getStatusForHwid(profile.hwid) : { isTrader: false, expiresAt: null, daysLeft: 0 },
    online: onlineSet ? onlineSet.has(profile.key) : false,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt
  }));
  const filtered = q
    ? rows.filter((row) =>
      String(row.displayName || '').toLowerCase().includes(q) ||
      String(row.username || '').toLowerCase().includes(q) ||
      String(row.id || '').toLowerCase().includes(q) ||
      String(row.key || '').toLowerCase().includes(q))
    : rows;
  filtered.sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt));
  return { ok: true, total: rows.length, now: iso(now), users: filtered.slice(0, 200) };
}

function findUserByKey(key) {
  ensureLoaded();
  return state.users.get(String(key || '')) || null;
}

/** Ручное начисление/списание VC (админ). */
function adjustBalance({ key, deltaVc, note } = {}) {
  const delta = clampInt(deltaVc, -MAX_ADJUST, MAX_ADJUST);
  if (!delta || delta === 0) {
    return { ok: false, code: 'BAD_DELTA', reason: `Сумма должна быть целым числом от -${MAX_ADJUST} до ${MAX_ADJUST} (не 0).` };
  }
  return mutate(() => {
    const profile = state.users.get(String(key || ''));
    if (!profile) return { ok: false, code: 'USER_NOT_FOUND', reason: 'Пользователь не найден.' };
    const before = profile.balanceVc;
    profile.balanceVc = Math.max(0, before + delta);
    profile.updatedAt = iso(Date.now());
    ledgerPush({
      type: 'admin_adjust',
      key: profile.key,
      name: profile.displayName || profile.username,
      deltaVc: delta,
      balanceBefore: before,
      balanceAfter: profile.balanceVc,
      note: note ? String(note).slice(0, 80) : ''
    });
    return { ok: true, balanceVc: profile.balanceVc, profile: profileForClient(profile) };
  });
}

/** Полное удаление пользователя (админ). По hwid или ключу профиля. */
function deleteUser({ hwid, key } = {}) {
  const targetHwid = String(hwid || '').trim();
  const targetKey = String(key || '').trim();
  if (!targetHwid && !targetKey) {
    return { ok: false, code: 'NO_USER', reason: 'Нужен HWID или ключ пользователя.' };
  }
  return mutate(() => {
    let foundKey = null;
    for (const [k, profile] of state.users) {
      if (targetHwid && profile.hwid === targetHwid) { foundKey = k; break; }
      if (targetKey && k === targetKey) { foundKey = k; break; }
    }
    if (!foundKey) return { ok: false, code: 'USER_NOT_FOUND', reason: 'Пользователь не найден.' };
    const profile = state.users.get(foundKey);
    state.users.delete(foundKey);
    ledgerPush({
      type: 'admin_delete_user',
      key: foundKey,
      name: profile.displayName || profile.username || foundKey,
      hwid: profile.hwid || '',
      balanceVc: profile.balanceVc || 0,
      note: 'пользователь удалён админом'
    });
    return { ok: true, deleted: { key: foundKey, hwid: profile.hwid || '', displayName: profile.displayName || profile.username || '' } };
  });
}

/** Выдать/снять VIP вручную (bits: days>0 — выдать, days<0 — срезать). */
function adminVip({ key, days } = {}) {
  const amount = clampInt(days, -traderService.MAX_DAYS, traderService.MAX_DAYS);
  if (!amount || amount === 0) {
    return { ok: false, code: 'BAD_DAYS', reason: 'Укажите число дней (положительное — выдать, отрицательное — снять).' };
  }
  return mutate(() => {
    const profile = state.users.get(String(key || ''));
    if (!profile || !profile.hwid) return { ok: false, code: 'NO_HWID', reason: 'У пользователя нет HWID — VIP не выдать.' };
    // extendHwid принимает только положительную длительность, поэтому снятие
    // VIP идёт через сокращение записи BONUS-<hwid> (та же, что выдал grant).
    const result = amount > 0
      ? traderService.extendHwid(profile.hwid, amount * DAY_MS, `admin:vip:${amount}d`)
      : traderService.shrinkHwid(profile.hwid, -amount * DAY_MS);
    if (!result.ok) return { ok: false, code: result.code, reason: result.reason };
    profile.updatedAt = iso(Date.now());
    ledgerPush({ type: 'admin_vip', key: profile.key, name: profile.displayName, days: amount, expiresAt: result.expiresAt });
    return { ok: true, expiresAt: result.expiresAt, profile: profileForClient(profile) };
  });
}

/** Выдать/снять разовое улучшение вручную. */
function adminUpgrade({ key, upgradeId, grant } = {}) {
  const id = String(upgradeId || '');
  const known = { hunt_slots_2: true, exclusive_nick_styles: true, trade_highlight: true };
  if (!known[id]) return { ok: false, code: 'BAD_UPGRADE', reason: 'Неизвестное улучшение.' };
  return mutate(() => {
    const profile = state.users.get(String(key || ''));
    if (!profile) return { ok: false, code: 'USER_NOT_FOUND', reason: 'Пользователь не найден.' };
    if (grant) {
      profile.upgrades[id] = true;
      if (id === 'exclusive_nick_styles' && !profile.selectedNickStyle) profile.selectedNickStyle = DEFAULT_NICK_STYLE;
    } else {
      delete profile.upgrades[id];
      if (id === 'exclusive_nick_styles') profile.selectedNickStyle = null;
    }
    profile.updatedAt = iso(Date.now());
    ledgerPush({ type: 'admin_upgrade', key: profile.key, name: profile.displayName, upgradeId: id, grant: Boolean(grant) });
    return { ok: true, upgrades: { ...profile.upgrades }, profile: profileForClient(profile) };
  });
}

function listLedger(limit) {
  ensureLoaded();
  const count = clampInt(limit, 1, LEDGER_LIMIT) || 120;
  return { ok: true, entries: state.ledger.slice(-count).reverse() };
}

function stats() {
  ensureLoaded();
  let active = 0;
  let activated = 0;
  let revoked = 0;
  let balanceSum = 0;
  for (const record of state.codes.values()) {
    const status = statusOfCode(record);
    if (status === 'active') active += 1;
    else if (status === 'activated') activated += 1;
    else revoked += 1;
  }
  for (const profile of state.users.values()) balanceSum += profile.balanceVc;
  return {
    ok: true,
    codes: { total: state.codes.size, active, activated, revoked },
    users: state.users.size,
    balanceSumVc: balanceSum,
    ledger: state.ledger.length
  };
}

/** Для тестов: сбросить загруженное состояние (файл не трогается). */
function resetForTests() {
  loaded = false;
  state.codes.clear();
  state.users.clear();
  state.ledger = [];
  state.catalog = { items: DEFAULT_ITEMS.map((item) => ({ ...item })), display: { ...DEFAULT_DISPLAY } };
}

module.exports = {
  DAY_MS,
  VC_PER_RUB,
  CODE_REGEX,
  NICK_STYLES,
  NICK_STYLE_IDS,
  DEFAULT_NICK_STYLE,
  DATA_FILE,
  isValidCodeFormat,
  normalizeCodeValue,
  userKeyOf,
  getCatalog,
  saveCatalog,
  generateCodes,
  listCodes,
  revokeCode,
  deleteCode,
  redeemCode,
  purchaseItem,
  selectNickStyle,
  hasTradeHighlight,
  getProfile,
  ensureUser,
  profileForClient,
  listUsers,
  findUserByKey,
  adjustBalance,
  deleteUser,
  adminVip,
  adminUpgrade,
  listLedger,
  stats,
  resetForTests
};
