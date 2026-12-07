'use strict';
/* 0.9.53: предрелизная проверка модалки превью Магазина реальным рендером.
   Запускает скрытый Electron из node_modules клиента, грузит renderer/shop.html
   в окне 760x676 (SHOP_HEIGHT - 2), открывает оба экрана превью и проверяет:
   - .shop-shell не получает скроллбар (scrollHeight <= clientHeight);
   - .shop-modal-card не выходит за габариты окна;
   - обе метки и оба пузыря трейда присутствуют;
   - декоративные слои .fx не увеличивают высоту пузырей. */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const rootDir = path.join(__dirname, '..');
const clientDir = path.join(rootDir, 'client');
const electronBin = path.join(clientDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const probeFile = path.join(os.tmpdir(), 'voxly-preview-probe-' + process.pid + '.js');
const port = 9500 + (process.pid % 300);

const probeSrc = `
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
// 0.9.61: проба рендерит витрину как живой shopWindow из main.js —
// тот же preload.js (shopAPI/shopReady) и те же ответы shop:bootstrap /
// shop:get-state. Сервер в пробе не нужен, сеть не трогаем.
app.commandLine.appendSwitch('remote-debugging-port', '${port}');
ipcMain.handle('shop:bootstrap', () => ({ auth: { hwid: 'PROBE-HWID', userId: 'probe-user', username: 'METADPS' } }));
ipcMain.handle('shop:get-state', () => ({ trader: null, referral: null }));
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 760, height: 674, show: false, frame: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(${JSON.stringify(clientDir)}, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false
    }
  });
  win.loadFile(path.join(${JSON.stringify(path.join(clientDir, 'renderer'))}, 'shop.html'));
});
`;

fs.writeFileSync(probeFile, probeSrc);
const child = spawn(electronBin, [probeFile], { stdio: 'ignore', windowsHide: true });

const http = require('http');
function waitForPort(ms) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get({ host: '127.0.0.1', port, path: '/json/list' }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => {
          try {
            const list = JSON.parse(body);
            const page = list.find((t) => t.type === 'page');
            if (page) return resolve(page.webSocketDebuggerUrl);
          } catch (_) {}
          retry();
        });
      }).on('error', retry);
    };
    const retry = () => {
      if (Date.now() - t0 > ms) reject(new Error('debug port never opened'));
      else setTimeout(tick, 150);
    };
    tick();
  });
}

(async () => {
  let ws;
  try { ws = require('ws'); } catch (_) { ws = require(path.join(clientDir, 'node_modules', 'ws')); }
  const url = await waitForPort(30000);
  const socket = new ws(url, { perMessageDeflate: false });
  let idSeq = 0;
  const pending = new Map();
  socket.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++idSeq;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((r) => socket.on('open', r));
  await send('Runtime.enable');
  // Ответ CDP приходит как { id, result: { result: { type, value } } }.
  const payload = (msg) => (msg && msg.result && msg.result.result) ? msg.result.result : null;
  const evalExpr = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.result && res.result.exceptionDetails) {
      throw new Error('eval failed: ' + JSON.stringify(res.result.exceptionDetails).slice(0, 400));
    }
    const out = payload(res);
    return out ? out.value : undefined;
  };

  for (let i = 0; i < 60; i += 1) {
    const poll = await evalExpr("document.readyState + '|' + !!document.querySelector('.shop-shell')");
    if (poll === 'complete|true') break;
    await new Promise((r) => setTimeout(r, 200));
  }
  let ready = false;
  for (let i = 0; i < 50; i += 1) {
    ready = (await evalExpr('!!(window.VoxlyShopPreview && window.VoxlyShopCatalog && typeof init === "function")')) === true;
    if (ready) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error('shop scripts did not initialise');

  const failures = [];
  const check = (name, cond, detail) => {
    console.log((cond ? '  OK   ' : '  FAIL ') + name + (cond ? '' : ' :: ' + (detail || '')));
    if (!cond) failures.push(name);
  };

  // Оба экрана: nick styles и trade highlight.
  const scenarios = [
    ['nick', 'window.VoxlyShopPreview.open("exclusive_nick_styles")'],
    ['trade', 'window.VoxlyShopPreview.open("trade_highlight")'],
  ];

  const baselineShell = await evalExpr(`(() => {
    const shell = document.querySelector('.shop-shell');
    return shell ? { sh: shell.scrollHeight, ch: shell.clientHeight } : { sh: 0, ch: 0 };
  })()`);
  console.log('baseline .shop-shell: ' + JSON.stringify(baselineShell));


  // 0.9.61: витрину меряем ДО открытия превью — модалка растягивает
  // .shop-modal-card и с последнего прохода страница остаётся «прокрученной».
  async function measureBoard() {
    return evalExpr(`(() => {
      const body = document.querySelector('.shop-body');
      const shell = document.querySelector('.shop-shell');
      const cards = [...document.querySelectorAll('#shopAddonsGrid .shop-addon-card')];
      const grid = document.querySelector('#shopAddonsGrid');
      const descs = cards.map((c) => c.querySelector('.shop-addon-desc'));
      const prices = cards.map((c) => c.querySelector('.shop-addon-price'));
      const actions = cards.map((c) => c.querySelector('.shop-addon-actions'));
      const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
      const low = (list) => Math.max(...list.map((el) => (el ? el.getBoundingClientRect().bottom : 0)));
      const lowTop = (list) => Math.min(...list.map((el) => (el ? el.getBoundingClientRect().top : 1e9)));
      const referral = document.querySelector('.shop-referral');
      return {
        body: body ? { sh: body.scrollHeight, ch: body.clientHeight } : null,
        shell: shell ? { sh: shell.scrollHeight, ch: shell.clientHeight } : null,
        addonBottom: Math.round(low(cards)),
        /* 0.9.64: горизонтальные габариты карточек. Обрезка слева (карточка
           уезжает за левый край окна) не видна ни по высоте, ни по скроллу
           вертикали — раньше её не ловил ни один тест. */
        addonBoxes: cards.map(box),
        addonRowLeft: Math.round(Math.min(...cards.map((c) => c.getBoundingClientRect().left))),
        addonRowRight: Math.round(Math.max(...cards.map((c) => c.getBoundingClientRect().right))),
        addonGridLeft: grid ? Math.round(grid.getBoundingClientRect().left) : null,
        addonGridScrollW: grid ? grid.scrollWidth : null,
        addonGridClientW: grid ? grid.clientWidth : null,
        viewportW: innerWidth,
        priceBottom: Math.round(low(prices)),
        priceTop: Math.round(lowTop(prices)),
        actsBottom: Math.round(low(actions)),
        descLines: descs.map((d) => (d ? Math.round(d.getBoundingClientRect().height / parseFloat(getComputedStyle(d).lineHeight)) : 0)),
        descClipped: descs.map((d) => (d ? d.scrollHeight > d.clientHeight + 1 : null)),
        descs: descs.map((d) => (d ? d.textContent.trim() : '')),
        referral: referral ? box(referral) : null
      };
    })()`);
  }

  for (const [name, openExpr] of scenarios) {
    await evalExpr(openExpr);
    await new Promise((r) => setTimeout(r, 350));
    const geo = await evalExpr(`(() => {
      const modal = document.querySelector('.shop-modal');
      const card = document.querySelector('.shop-modal-card');
      const shell = document.querySelector('.shop-shell');
      const body = document.querySelector('.shop-modal-body');
      const bubbles = [...document.querySelectorAll('.pv-msg')];
      const heights = bubbles.map((b) => Math.round(b.getBoundingClientRect().height));
      return {
        shell: shell ? { sh: shell.scrollHeight, ch: shell.clientHeight, oy: getComputedStyle(shell).overflowY } : null,
        modal: modal ? { hidden: modal.hidden } : null,
        card: card ? { top: Math.round(card.getBoundingClientRect().top), bottom: Math.round(card.getBoundingClientRect().bottom), left: Math.round(card.getBoundingClientRect().left), right: Math.round(card.getBoundingClientRect().right), w: innerWidth, h: innerHeight } : null,
        bodyOverflow: body ? { sh: body.scrollHeight, ch: body.clientHeight } : null,
        bubbleCount: bubbles.length,
        bubbleHeights: heights,
        baselineShell: ${JSON.stringify(baselineShell)},
        title: (document.getElementById('shopPreviewTitle') || {}).textContent || ''
      };
    })()`);
    console.log('[' + name + '] title: ' + geo.title);
    check('[' + name + '] preview modal is open', geo.modal && geo.modal.hidden === false);
    // 0.9.53: .shop-shell прокручивается сам по себе и ДО открытия модалки
    // (заглушки «VOX-······»/VIP-статуса занимают лишние строки). Превью не
    // должно ДОБАВЛЯТЬ прокрутку — сравниваем с состоянием при закрытой модалке.
    check('[' + name + '] preview modal adds no scroll to .shop-shell',
      Boolean(geo.shell) && geo.shell.sh === geo.baselineShell.sh && geo.shell.ch === geo.baselineShell.ch,
      JSON.stringify({ modal: geo.shell, closed: geo.baselineShell }));
    check('[' + name + '] modal card fits 760x676', geo.card && geo.card.top >= 0 && geo.card.bottom <= geo.card.h + 0.5 && geo.card.left >= 0 && geo.card.right <= geo.card.w + 0.5, JSON.stringify(geo.card));
    if (name === 'nick') {
      check('[nick] hero preview + 4 tiles render', geo.bubbleCount === 5, 'bubbles=' + geo.bubbleCount);
      check('[nick] bubble heights stay compact (<=34px)', geo.bubbleHeights.every((h) => h <= 34), JSON.stringify(geo.bubbleHeights));
      const fx = await evalExpr('document.querySelectorAll(".pv-msg .fx").length');
      check('[nick] every bubble has exactly one .fx layer', fx === geo.bubbleCount, 'fx=' + fx);
      const icons = await evalExpr('document.querySelectorAll(".pv-msg .msg-nick-icon svg").length');
      check('[nick] every bubble has a nick icon', icons === geo.bubbleCount, 'icons=' + icons);
      const grads = await evalExpr('[...document.querySelectorAll(".pv-msg .msg-author-text")].length');
      check('[nick] gradient nick wrapper present in all bubbles', grads === geo.bubbleCount, 'grads=' + grads);
      const badges = await evalExpr('document.querySelectorAll(".pv-msg .msg-nitro-badge").length');
      check('[nick] every bubble carries the nick badge capsule', badges === geo.bubbleCount, 'badges=' + badges);
      const tiles = await evalExpr('document.querySelectorAll(".pv-tile[data-tile-style]").length');
      check('[nick] 2x2 grid has 4 selectable tiles', tiles === 4, 'tiles=' + tiles);
      const heroText = await evalExpr('(document.querySelector(".pv-hero-msg .msg-text") || {}).textContent || ""');
      check('[nick] hero message text is visible next to the badge', /привет, куплю неона/.test(heroText), JSON.stringify(heroText));
    } else {
      // 0.9.58: один наглядный hero-трейд + пара колонок «без покупки / с покупкой».
      // Подписи и футер с кнопкой возвращены по образцу окна стилей ника.
      const lead = await evalExpr('document.querySelectorAll(".pv-lead, .pv-tile-name, .pv-tile-note, .pv-hint, .pv-hint-inline").length');
      check('[trade] no stray explanatory text left', lead === 0, 'texts=' + lead);
      const hero = await evalExpr('document.querySelectorAll(".pv-hero-stage .msg-trade-hl").length');
      check('[trade] hero shows the highlighted trade exactly once', hero === 1, 'hero=' + hero);
      const hlEverywhere = await evalExpr('document.querySelectorAll(".msg-trade-hl").length');
      check('[trade] highlighted card not duplicated', hlEverywhere === 1, 'hl=' + hlEverywhere);
      // 0.9.59: одноколоночная секция — один широкий блок с капсулой анонса.
      const pair = await evalExpr('document.querySelectorAll(".pv-trade-pair, .pv-trade-slot, .pv-trade-slot-label").length');
      check('[trade] old two-column compare section removed', pair === 0, 'leftovers=' + pair);
      const solo = await evalExpr('document.querySelectorAll(".pv-banner-solo .chat-enter-banner").length');
      check('[trade] single banner capsule in a solo block', solo === 1, 'solo=' + solo);
      const soloNote = await evalExpr('(document.querySelector(".pv-banner-solo .pv-hero-note") || {}).textContent || ""');
      check('[trade] banner note names both chats', /При входе на текущий сервер и в общий трейд-чат/.test(soloNote), JSON.stringify(soloNote));
      const soloWidth = await evalExpr('(() => { const s = document.querySelector(".pv-banner-solo-stage"); const h = document.querySelector(".pv-hero-stage--trade"); if (!s || !h) return null; return [Math.round(s.getBoundingClientRect().width), Math.round(h.getBoundingClientRect().width)]; })()');
      const heroStyle = await evalExpr('(() => { const b = document.querySelector(".pv-hero-stage .msg-trade-hl"); return b ? [...b.classList].filter((c) => c.startsWith("frame-x_")).join(",") : ""; })()');
      check('[trade] hero nick carries a collectible style', /frame-x_/.test(heroStyle), JSON.stringify(heroStyle));
      const rainbow = await evalExpr('(() => { const b = document.querySelector(".pv-hero-stage .msg-trade-hl"); if (!b) return null; const cs = getComputedStyle(b, "::before"); return { bg: cs.backgroundImage.slice(0, 20), mask: cs.maskImage.slice(0, 10), anim: cs.animationName }; })()');
      check('[trade] rainbow ring is animated around the bubble', rainbow && /conic-gradient/.test(rainbow.bg) && /rainbow-spin/.test(rainbow.anim), JSON.stringify(rainbow));
      check('[trade] banner stage is as wide as the trade hero', Array.isArray(soloWidth) && Math.abs(soloWidth[0] - soloWidth[1]) <= 2, JSON.stringify(soloWidth));
      const crown = await evalExpr('document.querySelectorAll(".msg-trade-hl-crown").length');
      check('[trade] crown badge present', crown >= 1, 'crown=' + crown);
      const banner = await evalExpr('document.querySelectorAll(".chat-enter-banner").length');
      check('[trade] exactly one enter banner', banner === 1, 'banner=' + banner);
      // Реальный ник вместо «Твой ник» и живой текст внутри капсулы анонса.
      const nickProbe = await evalExpr(`(() => {
        const texts = [...document.querySelectorAll('.chat-enter-banner .chat-enter-text')];
        const bad = texts.filter((el) => el.textContent.includes('Твой ник'));
        return { count: texts.length, bad: bad.length };
      })()`);
      check('[trade] no placeholder nick in banners', nickProbe.count === 1 && nickProbe.bad === 0, JSON.stringify(nickProbe));
      const capGeo = await evalExpr(`(() => {
        const caps = [...document.querySelectorAll('.pv-banner-solo .chat-enter-banner')];
        return caps.map((cap) => {
          const r = cap.getBoundingClientRect();
          const t = cap.querySelector('.chat-enter-text');
          const tr = t ? t.getBoundingClientRect() : null;
          let overlap = null;
          if (tr) {
            const others = [...document.querySelectorAll('.shop-modal-card *')].filter((el) => el !== cap && !cap.contains(el) && !el.contains(cap));
            overlap = others.some((el) => {
              const o = el.getBoundingClientRect();
              return o.width > 0 && o.height > 0 &&
                tr.left < o.right - 0.5 && tr.right > o.left + 0.5 &&
                tr.top < o.bottom - 0.5 && tr.bottom > o.top + 0.5;
            });
          }
          return {
            capW: Math.round(r.width), capH: Math.round(r.height),
            textW: tr ? Math.round(tr.width) : 0, textH: tr ? Math.round(tr.height) : 0,
            text: (t ? t.textContent : '').trim(), overlap
          };
        });
      })()`);
      check('[trade] banner capsule has non-zero size', capGeo.length === 1 && capGeo.every((c) => c.capW > 20 && c.capH > 10), JSON.stringify(capGeo));
      check('[trade] banner text has non-zero box', capGeo.every((c) => c.textW > 10 && c.textH > 8), JSON.stringify(capGeo));
      check('[trade] banner text carries the nick', capGeo.every((c) => /вошёл в трейд-чат/.test(c.text) && c.text.length > 20), JSON.stringify(capGeo));
      check('[trade] banner text is not overlapped', capGeo.every((c) => c.overlap === false), JSON.stringify(capGeo));
      // 0.9.61: нижний футер модалки убран — покупка только из карточки витрины.
      // Модалка закрывается крестиком сверху справа.
      const footVisible = await evalExpr('(() => { const f = document.getElementById("shopPreviewFoot"); return !!f && !f.hidden && f.getBoundingClientRect().height > 0; })()');
      check('[trade] modal has no bottom footer panel', footVisible === false, JSON.stringify(footVisible));
      const footBuy = await evalExpr('document.querySelectorAll("#shopPreviewFoot [data-preview-buy], .shop-modal-foot [data-preview-buy]").length');
      check('[trade] modal has no buy button in the footer', footBuy === 0, 'buttons=' + footBuy);
      const footText = await evalExpr('(document.getElementById("shopPreviewFoot") || {}).textContent || ""');
      check('[trade] no legacy footer copy («после покупки»)', !/после покупки/.test(footText), JSON.stringify(footText.slice(0, 60)));
      const closeBtn = await evalExpr('(() => { const b = document.getElementById("btnShopPreviewClose"); if (!b) return "missing"; const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 0 && r.height > 0 }; })()');
      check('[trade] close cross in the top-right corner is clickable', closeBtn !== 'missing' && closeBtn.visible === true, JSON.stringify(closeBtn));
      check('[trade] body keeps no scrollbar (sh<=ch)', geo.bodyOverflow && geo.bodyOverflow.sh <= geo.bodyOverflow.ch + 0.5, JSON.stringify(geo.bodyOverflow));
      const heroNote = await evalExpr('(document.querySelector(".pv-hero-note") || {}).textContent || ""');
      check('[trade] hero note describes the rainbow frame, not 4 nick styles',
        /радужн/i.test(heroNote) && !/коллекцион|Sakura|4 стил/i.test(heroNote), JSON.stringify(heroNote));
      const allCopy = await evalExpr('document.querySelector(".shop-modal-card").textContent || ""');
      check('[trade] preview mentions no 4 collectible nick styles',
        !/Sakura Drift|Cyber Glitch|Solar Sovereign|Shadow Vortex/.test(allCopy), JSON.stringify(allCopy.slice(0, 120)));
      // Закрытие крестиком возвращает на витрину.
      await evalExpr('document.getElementById("btnShopPreviewClose").click()');
      await new Promise((r) => setTimeout(r, 150));
      const closedByX = await evalExpr('document.getElementById("shopPreviewModal").hidden');
      check('[trade] cross closes the modal', closedByX === true, JSON.stringify(closedByX));
    }
    if (name === 'nick') {
      const beforeCls = await evalExpr('(document.querySelector(".pv-hero-msg") || {}).className || ""');
      await evalExpr("document.querySelector('.pv-tile[data-tile-style=\"x_plasma\"]').click()");
      await new Promise((r) => setTimeout(r, 260));
      const afterCls = await evalExpr('(document.querySelector(".pv-hero-msg") || {}).className || ""');
      check('[nick] clicking a tile switches the big preview', beforeCls !== afterCls && /x_plasma/.test(afterCls), beforeCls + ' -> ' + afterCls);
      const appliedTitle = await evalExpr('(document.querySelector("[data-apply-style]") || {}).textContent || ""');
      check('[nick] apply button names the previewed style', /Применить/.test(appliedTitle), JSON.stringify(appliedTitle));
    }
    await evalExpr('window.VoxlyShopPreview.close()');
    await new Promise((r) => setTimeout(r, 120));
  }
  const board = await measureBoard();
  console.log('board at rest: ' + JSON.stringify(board));
  check('shop body has no vertical scroll (sh<=ch)', Boolean(board.body) && board.body.sh <= board.body.ch + 2, JSON.stringify(board.body));
  check('shop shell has no vertical scroll (sh<=ch)', Boolean(board.shell) && board.shell.sh <= board.shell.ch + 2, JSON.stringify(board.shell));
  check('3 addon descriptions have equal height (3-4 lines, no clipping)',
    new Set(board.descLines).size === 1 && board.descLines.every((n) => n >= 3 && n <= 4) && board.descClipped.every((c) => c === false),
    JSON.stringify({ lines: board.descLines, clipped: board.descClipped }));
  check('all 3 prices fully visible above card buttons',
    board.priceTop > 0 && board.priceBottom < board.actsBottom,
    JSON.stringify({ priceTop: board.priceTop, priceBottom: board.priceBottom, actsBottom: board.actsBottom }));
  check('addon buttons clear the referral/key block by >= 12 px',
    Boolean(board.referral) && board.referral.top - board.actsBottom >= 12,
    JSON.stringify({ actsBottom: board.actsBottom, referralTop: board.referral ? board.referral.top : null }));
  check('no gap between addon cards row and referral block is negative',
    Boolean(board.referral) && board.referral.top > board.addonBottom,
    JSON.stringify({ addonBottom: board.addonBottom, referralTop: board.referral ? board.referral.top : null }));
  const descTexts = Array.isArray(board.descs) ? board.descs : [];
  check('3 addon descriptions are present', descTexts.length === 3, JSON.stringify(descTexts));
  /* 0.9.64: ни одна карточка аддона не смеет выходить за окно по горизонтали.
     Обрезка слева (отрицательный left) — регрессия, которую не ловили высотные тесты. */
  const addonBoxes = Array.isArray(board.addonBoxes) ? board.addonBoxes : [];
  check('all 3 addon cards fit horizontally inside the window (left >= 0, right <= vw)',
    addonBoxes.length === 3
      && addonBoxes.every((b) => b.left >= 0 && b.right <= board.viewportW)
      && board.addonRowRight <= board.viewportW,
    JSON.stringify({ boxes: addonBoxes, vw: board.viewportW, rowRight: board.addonRowRight }));
  check('addon row starts flush with the shop padding (no negative offset)',
    Number.isFinite(board.addonRowLeft) && board.addonRowLeft >= 8,
    JSON.stringify({ rowLeft: board.addonRowLeft, gridLeft: board.addonGridLeft }));
  check('addons grid does not overflow its own box horizontally',
    board.addonGridScrollW === null || board.addonGridScrollW <= board.addonGridClientW + 1,
    JSON.stringify({ scrollW: board.addonGridScrollW, clientW: board.addonGridClientW }));
  check('trade_highlight (990 VC) copy mentions the rainbow frame, not 4 styles',
    /радужн/i.test(descTexts[2] || '') && !/Sakura Drift|Cyber Glitch|Solar Sovereign|Shadow Vortex/.test(descTexts[2] || ''),
    JSON.stringify(descTexts[2]));
  check('exclusive_nick_styles (790 VC) keeps the 4 collectible styles',
    /4 коллекционных|Sakura|4 стил/i.test(descTexts[1] || ''), JSON.stringify(descTexts[1]));

  const errors = await evalExpr('window.__pageErrors || []');
  if (Array.isArray(errors) && errors.length) failures.push('page errors: ' + errors.join('; '));

  console.log(failures.length === 0 ? '\n[test] 0.9.53 shop preview geometry OK' : '\n[test] shop preview geometry FAILED');
  socket.close();
  process.exit(failures.length === 0 ? 0 : 1);
})().catch((err) => {
  console.error('probe failed:', err.message);
  child.kill();
  process.exit(1);
});

// Electron дочернего процесса гасим всегда: иначе он держит поток Node.
process.on('exit', () => {
  try { child.kill(); } catch (_) {}
  try { fs.unlinkSync(probeFile); } catch (_) {}
});
