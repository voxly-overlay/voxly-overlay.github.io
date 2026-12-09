'use strict';

/**
 * 0.9.62 — сквозной тест цепочки «пополнение → покупка → закрытие/повторное
 * открытие магазина → эффекты в чате». Сеть изолирована: боевой
 * shop-economy.json не трогается (SHOP_DATA_FILE/TRADER_KEYS_FILE в tmp).
 *
 * Поднимается реальный server.js на свободном порту, клиентские ходы
 * эмулируются fetch-ом + socket.io-client с той же идентичностью (hwid),
 * которую собирает preload.js.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-e2e-shop-'));
process.env.SHOP_DATA_FILE = path.join(TMP, 'shop-economy.json');
process.env.TRADER_KEYS_FILE = path.join(TMP, 'trader-keys.json');
process.env.MODERATION_FILE = path.join(TMP, 'moderation.json');
// referrals.json: боевой файл нельзя трогать при прогоне тестов.
process.env.REFERRALS_FILE = path.join(TMP, 'referrals.json');
process.env.REPORTS_FILE = path.join(TMP, 'reports.json');
process.env.REPORT_STATS_FILE = path.join(TMP, 'report-stats.json');
process.env.VALUES_DISABLE_REMOTE = '1';
process.env.ADMIN_DESKTOP_TOKEN = 'e2e-test-desktop-token-0.9.62';
process.env.PORT = String(35700 + (process.pid % 2000));

const PORT = Number(process.env.PORT);
const BASE = `http://127.0.0.1:${PORT}`;
const AUTH = {
  username: 'METADPS_E2E',
  userId: '9999999901',
  hwid: 'e2e' + 'a'.repeat(28)
};

const results = [];
function check(name, fn, extra) {
  try {
    const out = fn && fn();
    results.push([name, true, extra || out]);
    console.log(`[e2e] OK   ${name}${extra ? ' :: ' + JSON.stringify(extra) : ''}`);
  } catch (err) {
    results.push([name, false, err.message]);
    console.error(`[e2e] FAIL ${name} :: ${err.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert failed'); }

function get(pathname) {
  return new Promise((resolve, reject) => {
    http.get(`${BASE}${pathname}`, { headers: { Accept: 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    }).on('error', reject);
  });
}
function post(pathname, payload, headers) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload || {});
    const req = http.request(`${BASE}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers || {}) }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

let adminToken = '';
async function adminHeaders() {
  if (!adminToken) {
    // Десктоп-токен сам по себе не авторизует маршруты: он выдаёт сессию.
    const r = await post('/api/admin/desktop-login', { desktopToken: process.env.ADMIN_DESKTOP_TOKEN });
    if (!r.body.ok || !r.body.token) throw new Error(`desktop-login: ${JSON.stringify(r.body).slice(0, 120)}`);
    adminToken = r.body.token;
  }
  return { Authorization: `Bearer ${adminToken}` };
}

function profileQuery(identity) {
  return new URLSearchParams(Object.entries(identity).filter(([, v]) => v !== '' && v != null)).toString();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---- Поднимаем боевой server.js (изолированные данные) -------------------
  const { spawn } = require('child_process');
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (c) => { serverLog += c; });
  server.stderr.on('data', (c) => { serverLog += c; });
  server.on('exit', (code) => { serverLog += `\n[exit ${code}]`; });

  let up = false;
  for (let i = 0; i < 60 && !up; i += 1) {
    try {
      await get('/api/version');
      up = true;
    } catch (_) { await sleep(300); }
  }
  check('server поднялся на изолированных данных', () => up);

  try {
    if (!up) return;
    let r;

    // ---- Шаг 1. Профиль в базе (админ начисляет только существующим) -----
    r = await post('/api/shop/profile', { ...AUTH });
    check('профиль регистрируется при подключении (0 VC)', () => {
      assert(r.body.ok && r.body.balanceVc === 0, JSON.stringify(r.body).slice(0, 120));
    });

    r = await post(`/api/admin/shop/users/${encodeURIComponent('hwid:' + AUTH.hwid)}/balance`,
      { deltaVc: 3510, note: 'e2e: начисление VC' }, await adminHeaders());
    check('админ-начисление 3510 VC', () => {
      assert(r.status === 200 && r.body.ok, `status ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      assert(r.body.profile && r.body.profile.balanceVc === 3510, 'баланс не 3510');
    });

    // ---- Шаг 2. Покупка КАЖДОГО предмета каталога --------------------------
    const catalog = await get('/api/shop/catalog');
    check('каталог из 5 товаров', () => {
      assert(catalog.body.ok && catalog.body.items.length === 5, 'не 5 товаров');
    }, { items: catalog.body.items.map((i) => `${i.id}:${i.priceVc}`) });

    const byId = Object.fromEntries(catalog.body.items.map((i) => [i.id, i]));

    // 2a. TRADER 7 дней (149) — VIP-лот.
    r = await post('/api/shop/purchase', { itemId: 'trader_7d', ...AUTH });
    check('покупка TRADER 7д (149 VC)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(r.body.profile.balanceVc === 3510 - 149, 'неверный баланс после покупки');
      assert(r.body.profile.isTrader === true, 'VIP не включён');
    });

    // 2b. TRADER 30 дней (349) — продление.
    r = await post('/api/shop/purchase', { itemId: 'trader_30d', ...AUTH });
    check('покупка TRADER 30д (349 VC)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(r.body.profile.isTrader === true, 'VIP не продлён');
    });

    // 2c. +2 слота охоты (50) — maxHuntSlots 5.
    r = await post('/api/shop/purchase', { itemId: 'hunt_slots_2', ...AUTH });
    check('покупка +2 слота охоты (50 VC → maxHuntSlots=5)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(r.body.profile.maxHuntSlots === 5 && r.body.profile.extraHuntSlots === 2,
        `slots=${r.body.profile.maxHuntSlots}/${r.body.profile.extraHuntSlots}`);
    });

    // 2d. Эксклюзивные стили ника (790) — 4 стиля доступны.
    r = await post('/api/shop/purchase', { itemId: 'exclusive_nick_styles', ...AUTH });
    check('покупка стилей ника (790 VC → 4 стиля)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(Array.isArray(r.body.profile.exclusiveNickStyles) && r.body.profile.exclusiveNickStyles.length === 4,
        `styles=${JSON.stringify(r.body.profile.exclusiveNickStyles)}`);
    });

    // 2e. Выделение трейда (990) — как у METADPS.
    r = await post('/api/shop/purchase', { itemId: 'trade_highlight', ...AUTH });
    check('покупка выделения трейда (990 VC → tradeHighlight)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(r.body.profile.tradeHighlight === true, 'tradeHighlight не включён');
    });

    // ---- Шаг 3. Код VOXLY-XXXX-XXXX ---------------------------------------
    r = await post('/api/admin/shop/codes', { amountVc: 500, count: 1, note: 'e2e' }, await adminHeaders());
    const vcCode = r.body.codes && r.body.codes[0]
      && (typeof r.body.codes[0] === 'string' ? r.body.codes[0] : r.body.codes[0].code);
    check('админ сгенерировал код 500 VC', () => {
      assert(r.body.ok && typeof vcCode === 'string' && /^VOXLY-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(vcCode),
        `code=${JSON.stringify(vcCode)}`);
    }, { code: vcCode });

    r = await post('/api/shop/redeem', { code: vcCode, ...AUTH });
    check('активация кода VOXLY (500 VC на баланс)', () => {
      assert(r.body.ok, `отказ: ${JSON.stringify(r.body).slice(0, 140)}`);
      assert(r.body.profile.balanceVc === 3510 - 149 - 349 - 50 - 790 - 990 + 500,
        `баланс ${r.body.profile.balanceVc}`);
    });

    // ---- Шаг 4. Закрытие и повторное открытие магазина ---------------------
    // Эмуляция: клиент заново запрашивает состояние с нуля (новые HTTP-соединения,
    // как это делает BrowserWindow после пересоздания окна).
    const reopen1 = await get(profilePath('/api/shop/profile'));
    const reopen2 = await get(profilePath('/api/shop/profile'));
    check('повторное открытие магазина: баланс и покупки на месте', () => {
      assert(reopen1.body.ok && reopen1.body.balanceVc === 3510 - 149 - 349 - 50 - 790 - 990 + 500,
        `баланс1 ${reopen1.body.balanceVc}`);
      assert(reopen1.body.tradeHighlight === true, 'tradeHighlight сброшен');
      assert(reopen1.body.maxHuntSlots === 5, 'слоты сброшены');
      assert(reopen1.body.exclusiveNickStyles.length === 4, 'стили сброшены');
      assert(reopen2.body.balanceVc === reopen1.body.balanceVc, 'баланс «плавает» между открытиями');
      assert(reopen2.body.upgrades.trade_highlight === true, 'upgrade trade_highlight сброшен');
    }, { balance: reopen1.body.balanceVc });

    // Повторная покупка купленного → ALREADY_OWNED (кнопка «Куплено»).
    r = await post('/api/shop/purchase', { itemId: 'trade_highlight', ...AUTH });
    check('повторная покупка 990 VC → ALREADY_OWNED', () => {
      assert(r.status === 400 && r.body.code === 'ALREADY_OWNED', JSON.stringify(r.body).slice(0, 140));
    });

    // Покупка без денег → INSUFFICIENT_FUNDS. Текущий остаток 1682 VC, поэтому
    // берём товар дороже остатка после искусственного списания админом.
    r = await post(`/api/admin/shop/users/${encodeURIComponent('hwid:' + AUTH.hwid)}/balance`,
      { deltaVc: -1600, note: 'e2e: обнуление до 82 VC' }, await adminHeaders());
    check('админ списал 1600 VC (остаток 82)', () => {
      assert(r.status === 200 && r.body.balanceVc === 82, `баланс ${r.body.balanceVc}`);
    });

    r = await post('/api/shop/purchase', { itemId: 'trader_30d', ...AUTH });
    check('баланс 82 VC → TRADER 30д INSUFFICIENT_FUNDS без списания', () => {
      assert(r.status === 400 && r.body.code === 'INSUFFICIENT_FUNDS', JSON.stringify(r.body).slice(0, 140));
      assert(r.body.profile && r.body.profile.balanceVc === 82, `баланс ${r.body.profile && r.body.profile.balanceVc}`);
    });

    // Возвращаем баланс в состояние 1682 VC для проверок переоткрытия и чата.
    r = await post(`/api/admin/shop/users/${encodeURIComponent('hwid:' + AUTH.hwid)}/balance`,
      { deltaVc: 1600, note: 'e2e: восстановление баланса' }, await adminHeaders());
    check('баланс восстановлен до 1682 VC', () => {
      assert(r.status === 200 && r.body.balanceVc === 1682, `баланс ${r.body.balanceVc}`);
    });

    // ---- Шаг 5. Чат: joined → shop-профиль, радужное выделение, анонс ------
    const { io } = require('socket.io-client');
    const socket = io(BASE, {
      auth: {
        username: AUTH.username,
        userId: AUTH.userId,
        placeId: '2753915549',
        jobId: 'e2e-job',
        hwid: AUTH.hwid
      },
      transports: ['websocket'],
      reconnection: false,
      timeout: 8000
    });
    const joined = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('joined не пришёл')), 10000);
      socket.on('joined', (d) => { clearTimeout(t); resolve(d); });
      socket.on('connect_error', (e) => { clearTimeout(t); reject(e); });
    });
    check('чат joined: shop-профиль передан основному окну', () => {
      assert(joined.shop && joined.shop.balanceVc === 1682, `баланс ${joined.shop && joined.shop.balanceVc}`);
      assert(joined.shop.tradeHighlight === true, 'tradeHighlight не дошёл в чат');
      assert(joined.shop.upgrades.exclusive_nick_styles === true, 'стили не дошли в чат');
    }, { shopBalance: joined.shop && joined.shop.balanceVc });

    // ---- Шаг 5b. 0.9.65: покупка применяется к ЖИВОМУ сокету --------------
    // Раньше профиль снимался на `connection`, и покупка в окне магазина
    // (REST) не доходила до чата до переподключения.
    const LIVE = {
      username: 'LiveShopE2E',
      userId: '9999999902',
      hwid: 'e2e' + 'b'.repeat(28)
    };
    await post('/api/shop/profile', { ...LIVE });
    await post(`/api/admin/shop/users/${encodeURIComponent('hwid:' + LIVE.hwid)}/balance`,
      { deltaVc: 2000, note: 'e2e: live-socket VC' }, await adminHeaders());

    const liveSocket = require('socket.io-client').io(BASE, {
      auth: {
        username: LIVE.username,
        userId: LIVE.userId,
        placeId: '2753915549',
        jobId: 'e2e-live-job',
        hwid: LIVE.hwid
      },
      transports: ['websocket'],
      reconnection: false,
      timeout: 8000
    });
    const waitFor = (event, predicate) => new Promise((resolve) => {
      const handler = (payload) => {
        if (predicate && !predicate(payload)) return;
        liveSocket.off(event, handler);
        resolve(payload);
      };
      liveSocket.on(event, handler);
    });
    const liveJoined = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('live joined не пришёл')), 10000);
      liveSocket.on('joined', (d) => { clearTimeout(t); resolve(d); });
      liveSocket.on('connect_error', (e) => { clearTimeout(t); reject(e); });
    });
    check('live-сокет подключён до покупок (профиль пустой)', () => {
      assert(liveJoined.shop && !liveJoined.shop.upgrades.exclusive_nick_styles, 'набор уже был куплен');
      assert(liveJoined.shop.tradeHighlight === false, 'выделение уже было включено');
    });

    const liveProfileEvent = waitFor('shop_profile', (p) => p.profile && p.profile.upgrades.exclusive_nick_styles === true);
    const liveStyleEvent = waitFor('frame_style', (p) => p.downgraded === false && /^x_/.test(p.frameStyle));
    r = await post('/api/shop/purchase', { itemId: 'exclusive_nick_styles', ...LIVE });
    check('покупка стилей на живом сокете принята', () => assert(r.body.ok, JSON.stringify(r.body).slice(0, 140)));
    const liveProfile = await liveProfileEvent;
    check('оверлей получил профиль магазина без перезахода', () => {
      assert(liveProfile.profile.upgrades.exclusive_nick_styles === true, 'upgrade не пришёл');
    });
    const liveStyle = await liveStyleEvent;
    check('купленный стиль сразу активен в чате (не downgraded)', () => {
      assert(/^x_/.test(liveStyle.frameStyle), `frameStyle=${liveStyle.frameStyle}`);
      assert(liveStyle.downgraded === false, `downgraded=${liveStyle.downgraded}`);
    }, { style: liveStyle.frameStyle });

    const selectedStyle = waitFor('frame_style', (p) => p.frameStyle === 'x_prism' && p.downgraded === false);
    r = await post('/api/shop/nick-style', { styleId: 'x_prism', ...LIVE });
    check('выбор стиля в магазине принят', () => assert(r.body.ok, JSON.stringify(r.body).slice(0, 140)));
    const appliedStyle = await selectedStyle;
    check('selectedNickStyle применён к чату', () => {
      assert(appliedStyle.frameStyle === 'x_prism', `frameStyle=${appliedStyle.frameStyle}`);
      assert(appliedStyle.downgraded === false, `downgraded=${appliedStyle.downgraded}`);
    });

    const liveTradeEvent = waitFor('shop_profile', (p) => p.profile && p.profile.tradeHighlight === true);
    r = await post('/api/shop/purchase', { itemId: 'trade_highlight', ...LIVE });
    check('покупка выделения трейда на живом сокете принята', () => assert(r.body.ok, JSON.stringify(r.body).slice(0, 140)));
    await liveTradeEvent;
    const highlighted = waitFor('chat_message', (m) => m.author === LIVE.username);
    liveSocket.emit('chat_message', { text: 'live highlight', channel: 'trade' });
    const liveMessage = await highlighted;
    check('tradeHighlight действует без реконнекта', () => {
      assert(liveMessage.tradeHighlight === true, `tradeHighlight=${liveMessage.tradeHighlight}`);
    });
    liveSocket.close();

    // ---- Шаг 6. Данные на диске: одна запись под этим ключом ---------------
    const store = JSON.parse(fs.readFileSync(process.env.SHOP_DATA_FILE, 'utf8'));
    const myUsers = store.users.filter((u) => (u.username || '').toUpperCase().startsWith('METADPS_E2E') || u.hwid === AUTH.hwid);
    check('в базе ровно одна запись пользователя (нет дублей по ключу)', () => {
      assert(myUsers.length === 1, `записей ${myUsers.length}`);
      assert(myUsers[0].key === `hwid:${AUTH.hwid}`, 'ключ не hwid:*');
      assert(myUsers[0].balanceVc === 1682, `диск: баланс ${myUsers[0].balanceVc}`);
    });

    socket.close();
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
    try { server.kill('SIGKILL'); } catch (_) {}
    console.log(`[e2e] server log saved: ${TMP}/server.log`);
    fs.writeFileSync(path.join(TMP, 'server.log'), serverLog);
  }

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n[e2e] Итого: ${results.length - failed.length}/${results.length} проверок пройдено`);
  if (failed.length) {
    failed.forEach(([name]) => console.error(`[e2e] FAIL: ${name}`));
    process.exit(1);
  }
  process.exit(0);

  // helpers
  function profilePath(p) { return `${p}?${profileQuery(AUTH)}`; }
})();
