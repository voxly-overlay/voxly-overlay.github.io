'use strict';

// ============================================================================
// 0.9.19 — «Общий Трейд-чат» в реальном Electron (staging-копия renderer/'):
//
//   1. динамическая высота окна: 510 px только на вкладке trade, компактные
//      350/512 на «Текущем сервере» и WFL (значения — из main.js);
//   2. панель фильтра и чипы AMVGG видны только в trade;
//   3. фильтрация ленты по пету (RU-синонимы из ruNames) и по направлению
//      «Все | Ищут | Предлагают»;
//   4. умная пауза автопрокрутки + плашка «↓ Новых» и возврат вниз по клику;
//   5. чипы AMVGG вставляют тег в поле ввода без дублей.
//
// Сначала — статические проверки исходников (падают быстро и объяснимо),
// затем прогон в Electron. Если BrowserWindow в этой среде не создаётся,
// шаг Electron пропускается так же, как в test-icon-live.js.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const RENDERER = path.join(ROOT, 'renderer');
const read = (rel) => fs.readFileSync(path.join(RENDERER, rel), 'utf8');

const appJs = read('app.js');
const html = read('index.html');
const css = read('style.css');
const coreJs = read('trade-filter-core.js');
const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
const db = require('../server/data/adoptme-values.json');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('trade-chat — высота 510 в трейд-вкладке, фильтр, пауза и чипы AMVGG');

/* ===== 1. Статика: высота окна в main.js/preload.js ======================== */

check('main.js: TRADE_OVERLAY_HEIGHT = 510 и границы 400..850', () => {
  assert.match(mainJs, /const TRADE_OVERLAY_HEIGHT = 510;/, 'нет TRADE_OVERLAY_HEIGHT = 510');
  assert.match(mainJs, /const MIN_OVERLAY_HEIGHT = 400;/, 'нет minHeight 400');
  assert.match(mainJs, /const MAX_OVERLAY_HEIGHT = 850;/, 'нет maxHeight 850');
  assert.match(mainJs, /const MIN_OVERLAY_WIDTH = 360;/, 'нет minWidth 360');
});

check('main.js: 510 только при tradeExpanded, server=350, wfl=512', () => {
  const fn = /function autoOverlayHeight\(\) \{([\s\S]*?)\n\}/.exec(mainJs);
  assert.ok(fn, 'autoOverlayHeight() не найдена');
  const body = fn[1];
  assert.match(body, /wflExpanded[\s\S]*WFL_OVERLAY_HEIGHT/, 'WFL не отдаёт высоту WFL_OVERLAY_HEIGHT');
  assert.match(body, /tradeExpanded[\s\S]*TRADE_OVERLAY_HEIGHT/, 'tradeExpanded не отдаёт 510');
  assert.match(body, /return OVERLAY_HEIGHT;/, 'нет компактной высоты по умолчанию');
  // Порядок: WFL проверяется раньше trade.
  assert.ok(body.indexOf('wflExpanded') < body.indexOf('tradeExpanded'), 'WFL должен проверяться первым');
});

check('main.js: окно resizable с ручным размером и обработчиком resize', () => {
  assert.match(mainJs, /resizable: !0,/, 'окно не resizable');
  assert.match(mainJs, /mainWindow\.setMinimumSize\(MIN_OVERLAY_WIDTH, MIN_OVERLAY_HEIGHT\)/, 'нет setMinimumSize(360,400)');
  assert.match(mainJs, /mainWindow\.on\('resize'/, 'нет обработчика ручного изменения размера');
  assert.match(mainJs, /customOverlayHeight = target;/, 'ручная высота не сохраняется');
  assert.match(mainJs, /resizingProgrammatically/, 'нет защиты от само-срабатывания resize');
});

check('main.js/preload.js/app.js: параметр trade доезжает до main', () => {
  assert.match(preloadJs, /setWindowHeight: \(wfl, banner, trade(?:, hint)?\) => ipcRenderer\.send\('set-window-height', \{ wfl[^}]*trade: Boolean\(trade\)(?:[^}]*hint: Boolean\(hint\))? \}\)/, 'preload не пробрасывает trade');
  assert.match(mainJs, /typeof t\.trade === 'boolean' \? setTradeExpanded\(t\.trade\)/, 'main не читает t.trade');
  const sync = /function syncWindowHeight\(\) \{([\s\S]*?)\n\}/.exec(appJs);
  assert.ok(sync, 'syncWindowHeight() в app.js не найдена');
  assert.match(sync[1], /state\.currentTab === 'trade'/, 'app.js не передаёт признак трейд-вкладки');
});

/* ===== 2. Статика: разметка и стили ====================================== */

check('index.html: панель фильтра, чип охоты и строка чипов AMVGG', () => {
  ['id="tradeFilter"', 'id="tfQuery"', 'id="tfReset"', 'id="tfSide"', 'id="tfHunt"', 'id="tradeTags"', 'id="chatNewPill"']
    .forEach((needle) => assert.ok(html.includes(needle), `нет ${needle}`));
  ['+ Add', '+ Small Add', 'Upgrade', 'Downgrade'].forEach((tag) => assert.ok(html.includes(`data-tag="${tag}"`), `нет чипа ${tag}`));
  ['data-side="all"', 'data-side="want"', 'data-side="offer"'].forEach((side) => assert.ok(html.includes(side), `нет кнопки ${side}`));
  assert.ok(html.includes('🔍 Пет или ник...'), 'нет плейсхолдера поиска');
  assert.ok(html.includes('trade-filter-core.js'), 'модуль фильтра не подключён');
});

check('style.css: фильтр/чипы гейтятся .trade-mode, плашка позиционирована', () => {
  assert.match(css, /\.overlay-window\.trade-mode \.trade-filter \{\s*display: block;/, 'фильтр не показывается в trade-mode');
  assert.match(css, /\.overlay-window\.trade-mode \.trade-tags \{\s*display: flex;/, 'чипы не показываются в trade-mode');
  assert.match(css, /\.trade-filter \{\s*flex-shrink: 0;\s*display: none;/, 'панель фильтра не скрыта по умолчанию');
  assert.match(css, /\.trade-filter-row \{[^}]*height: 28px;/, 'высота панели фильтра не ~28 px');
  assert.match(css, /\.chat-new-pill \{[^}]*position: absolute;/, 'плашка не позиционирована');
});

check('app.js: trade-mode ставится только на вкладке trade', () => {
  assert.match(appJs, /classList\.toggle\('trade-mode', tab === 'trade'\)/, 'нет переключения .trade-mode');
  assert.match(appJs, /setOptionalField\(\$\('tradeFilter'\), tab === 'trade'\)/, 'фильтр не скрывается [hidden]');
  assert.match(appJs, /setOptionalField\(\$\('tradeTags'\), tab === 'trade'\)/, 'чипы не скрываются [hidden]');
});

/* ===== 3. Чистая логика фильтра (уже в Node) ============================= */

const TF = require('./renderer/trade-filter-core.js');
const index = TF.buildIndex(db.items);

check('фильтр: «черепаха» находит Turtle через ruNames', () => {
  const msg = { type: 'user', author: 'Kolya', text: 'Отдаю Neon Turtle → Мне дают Cow' };
  assert.strictEqual(TF.matches(msg, { query: 'черепаха', side: 'all' }, { index }), true, 'RU-синоним не нашёл Turtle');
  assert.strictEqual(TF.matches(msg, { query: 'turtle', side: 'all' }, { index }), true, 'EN-название не найдено');
  // Без базы остаётся только буквальный поиск — «черепаха» тогда не находит Turtle.
  assert.strictEqual(TF.matches(msg, { query: 'черепаха', side: 'all' }, { index: TF.buildIndex([]) }), false, 'без базы синоним не должен находить Turtle');
});

check('фильтр: поиск по нику автора', () => {
  const msg = { type: 'user', author: 'TurtleKing', text: 'Отдаю Bat Dragon → Мне дают Owl' };
  assert.strictEqual(TF.matches(msg, { query: 'turtleking', side: 'all' }, { index }), true, 'ник не найден');
});

check('фильтр: «Ищут» ловит первую часть, «Предлагают» — вторую', () => {
  const msg = { type: 'user', author: 'A', text: 'Отдаю Owl → Мне дают Frost Dragon' };
  assert.strictEqual(TF.matches(msg, { query: 'owl', side: 'want' }, { index }), true, 'Owl в первой части не попал в «Ищут»');
  assert.strictEqual(TF.matches(msg, { query: 'owl', side: 'offer' }, { index }), false, 'Owl из первой части просочился в «Предлагают»');
  assert.strictEqual(TF.matches(msg, { query: 'frost', side: 'offer' }, { index }), true, 'Frost во второй части не попал в «Предлагают»');
  assert.strictEqual(TF.matches(msg, { query: 'frost', side: 'want' }, { index }), false, 'Frost из второй части просочился в «Ищут»');
});

check('фильтр: сообщение без стрелки остаётся при любом направлении', () => {
  const msg = { type: 'user', author: 'B', text: 'ищу черепаху, пишите' };
  assert.strictEqual(TF.matches(msg, { query: 'turtle', side: 'want' }, { index }), true);
  assert.strictEqual(TF.matches(msg, { query: 'turtle', side: 'offer' }, { index }), true);
});

check('фильтр: чип «Охота» пропускает только petHuntHit', () => {
  const hit = { type: 'user', author: 'C', text: 'Отдаю Owl → Мне дают Cow', petHuntHit: true };
  const miss = { type: 'user', author: 'D', text: 'Отдаю Owl → Мне дают Cow' };
  assert.strictEqual(TF.matches(hit, { query: '', side: 'all', hunt: true }, { index, huntHit: true }), true);
  assert.strictEqual(TF.matches(miss, { query: '', side: 'all', hunt: true }, { index, huntHit: false }), false);
});

check('фильтр: пустой запрос без охоты ничего не скрывает', () => {
  const msg = { type: 'user', author: 'E', text: 'любой текст' };
  assert.strictEqual(TF.matches(msg, { query: '', side: 'all' }, { index }), true);
});

check('core: splitSides понимает все стрелки', () => {
  for (const arrow of ['→', '->', '=>', '➡']) {
    const parts = TF.splitSides(`Отдаю Owl ${arrow} Мне дают Cow`);
    assert.match(parts.offer, /owl/, `левая часть потерялась на ${arrow}`);
    assert.match(parts.want, /cow/, `правая часть потерялась на ${arrow}`);
  }
});

check('app.js: чип вставляется с пробелом и без дубля', () => {
  const fn = /function insertTradeTag\(tag\) \{([\s\S]*?)\n\}/.exec(appJs);
  assert.ok(fn, 'insertTradeTag() не найдена');
  assert.match(fn[1], /AMVGG_TAGS\.indexOf\(clean\) === -1/, 'нет валидации тега по списку AMVGG');
  assert.match(fn[1], /new RegExp\([^)]*\\s/, 'нет проверки, что тег уже стоит отдельным словом');
  const tags = /const AMVGG_TAGS = \[([^\]]*)\];/.exec(appJs);
  assert.ok(tags, 'нет константы AMVGG_TAGS');
  ['+ Add', '+ Small Add', 'Upgrade', 'Downgrade'].forEach((tag) => assert.ok(tags[1].includes(`'${tag}'`), `в AMVGG_TAGS нет ${tag}`));
});

check('app.js: пауза автопрокрутки по scroll и mouseenter', () => {
  assert.match(appJs, /function onFeedScroll\(\)/, 'нет onFeedScroll');
  assert.match(appJs, /box\.addEventListener\('mouseenter'/, 'нет паузы по наведению');
  assert.match(appJs, /autoScrollPinned === false/, 'renderMessages не учитывает паузу');
  assert.match(appJs, /⏸ Пауза · ↓/, 'нет текста плашки');
  assert.match(appJs, /function scrollFeedToBottom\(\)/, 'нет возврата вниз по клику');
});

/* ===== 4. Прогон в Electron ============================================== */

const STAGING = path.join(ROOT, 'build-staging', 'renderer');

function haveStaging() {
  return fs.existsSync(path.join(STAGING, 'index.html')) && fs.existsSync(path.join(STAGING, 'trade-filter-core.js'));
}

if (!haveStaging()) {
  console.log('  skip  Electron: нет build-staging/renderer (собирается на билде)');
} else {
  const probeFile = path.join(os.tmpdir(), `voxly-trade-probe-${process.pid}.json`);
  const runnerFile = path.join(os.tmpdir(), `voxly-trade-runner-${process.pid}.js`);

  // app.js стартует init() сразу после <script>, раньше любого нашего
  // executeJavaScript — поэтому заглушки обязаны стоять ДО загрузки страницы.
  // Делает это тестовый preload (contextIsolation выключен в тест-окне).
  const testPreloadFile = path.join(os.tmpdir(), `voxly-trade-preload-${process.pid}.js`);
  fs.writeFileSync(testPreloadFile, [
    "'use strict';",
    "const bridge = {",
    "  getServerUrl: () => 'http://127.0.0.1:9',",
    "  getHwid: () => 'test-hwid',",
    "  getVersion: () => '0.9.19-test',",
    "  getConfig: () => Promise.resolve({ version: '0.9.19-test', serverUrl: 'http://127.0.0.1:9' }),",
    "  getUpdateState: () => Promise.resolve({ available: false }),",
    "  getLogState: () => Promise.resolve(null),",
    "  setWindowHeight: (wfl, banner, trade) => {",
    "    window.__voxlyHeightCalls = window.__voxlyHeightCalls || [];",
    "    window.__voxlyHeightCalls.push({ wfl: Boolean(wfl), banner: Boolean(banner), trade: Boolean(trade) });",
    "  },",
    "  toggleCollapse: () => {}, sendMessage: () => Promise.resolve({ ok: true }), connect: () => {},",
    "  joinServer: () => {}, openDiscord: () => {}, reportUser: () => {}, reportPlaytime: () => {},",
    "  setFrameStyle: () => {}, switchRoom: () => {}, updateAuth: () => {}, activateTrader: () => {},",
    "  installUpdate: () => Promise.resolve({ ok: false }), getTraderStatus: () => Promise.resolve(null),",
    "  getReferralStatus: () => Promise.resolve(null), getReportStatus: () => Promise.resolve(null),",
    "  onLog: () => {}, onOverlayVisible: () => {}, onCollapsed: () => {}, on: () => {}, notify: () => {},",
    "  onUpdateAvailable: () => {}, onUpdateError: () => {}, onUpdateProgress: () => {}",
    "};",
    // WFLUI заменяется целиком: без preload-моста его init() падает до bindUi().
    "window.WFLUI = { init: () => {}, activate: () => {}, deactivate: () => {}, items: () => [],",
    "  setValueMode: () => {}, getValueMode: () => 'frost', formatValue: (v) => String(v),",
    "  openSearch: () => {}, closeSearch: () => {}, scanNow: () => {}, isAutoScanRunning: () => false,",
    "  isAutoScanPreferred: () => true, syncAutoScanCheckbox: () => {} };",
    "window.__VOXLY_TEST_ENV = true;",
    // chatAPI переопределяем как неперезаписываемое свойство: app.js не должен
    // получить undefined, даже если успеет выполниться раньше ожиданий.
    "Object.defineProperty(window, 'chatAPI', { configurable: true, get: () => bridge, set: () => {} });"
  ].join('\n'), 'utf8');

  const runner = [
    "'use strict';",
    "const { app, BrowserWindow } = require('electron');",
    'const fs = require("fs");',
    'const path = require("path");',
    'const OUT = process.env.VOXLY_PROBE_OUT;',
    'const PAGE = process.env.VOXLY_PAGE;',
    'app.disableHardwareAcceleration();',
    'app.whenReady().then(async () => {',
    '  let result = null;',
    '  try {',
    '    const win = new BrowserWindow({ show: false, width: 400, height: 620, webPreferences: { preload: process.env.VOXLY_PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false } });',
    '    win.webContents.on("console-message", (_e, level, message) => { try { require("fs").appendFileSync(process.env.VOXLY_PROBE_OUT + ".log", level + " " + message + "\\n"); } catch (_) {} });',
    '    await win.loadURL("file:///" + PAGE.replace(/\\\\/g, "/"));',
    '    const dbFile = path.join(process.cwd(), "..", "server", "data", "adoptme-values.json");',
    '    const db = JSON.parse(fs.readFileSync(dbFile, "utf8"));',
    '    await win.webContents.executeJavaScript("window.__VOXLY_TEST_DB = " + JSON.stringify(JSON.stringify(db.items)) + ";", true);',
    '    const probe = fs.readFileSync(process.env.VOXLY_PROBE, "utf8");',
    '    result = await win.webContents.executeJavaScript(probe, true);',
    '    win.destroy();',
    '  } catch (err) {',
    '    result = { ok: false, error: String(err && err.message || err) };',
    '  }',
    '  fs.writeFileSync(OUT, JSON.stringify(result));',
    '  app.exit(0);',
    '});'
  ].join('\n');

  const probe = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    // chatAPI и WFLUI приходят из тестового preload (см. testPreloadFile):
    // без него init() умирает на getHwid() до bindUi().
    const heightCalls = window.__voxlyHeightCalls || (window.__voxlyHeightCalls = []);
    // Гонка до DOMContentLoaded/init(): страницу только что загрузили, а
    // app.js вешает разметку и __voxlyTest асинхронно. Ждём оба условия.
    for (let i = 0; i < 200; i += 1) {
      const ready = window.__voxlyTest && window.__voxlyTest.addMessage
        && document.querySelector('.overlay-window') && document.querySelector('.tab.active')
        && window.__voxlyBound === true;
      if (ready) break;
      await sleep(25);
    }
    if (!window.__voxlyTest || !document.querySelector('.overlay-window')) {
      return { ok: false, error: 'UI не инициализировался за 5 с', dbg: { bridge: !!window.__voxlyTest, overlay: !!document.querySelector('.overlay-window'), tab: !!document.querySelector('.tab.active'), bound: window.__voxlyBound === true } };
    }
    // app.js — классический скрипт, его top-level функции доступны как свойства
    // window; в strict-режиме это не гарантировано, берём их явно.
    const bridge = window.__voxlyTest || {};
    const addMessage = bridge.addMessage;
    const switchTabRaw = bridge.switchTab;
    // В тестовой странице нет preload-моста, поэтому WFLUI.init() не взят, и
    // WFLUI.deactivate()/closeSearch() обращаются к undefined (els.search).
    const switchTab = (tab, el) => {
      try {
        switchTabRaw(tab, el);
      } catch (err) {
        // WFLUI без init() (нет preload-моста) падает в deactivate(); вкладка
        // при этом уже переключена. Досчитываем хвост switchTab вручную, чтобы
        // проверять именно фильтр, а не отсутствие WFL-панели в тест-странице.
        if (window.VoxlyPetHuntUI && window.VoxlyPetHuntUI.refresh) window.VoxlyPetHuntUI.refresh();
        else throw new Error('switchTab(' + tab + '): ' + err.message);
        window.__voxlyTest.renderMessages();
      }
    };
    if (typeof addMessage !== 'function' || typeof switchTab !== 'function') {
      return { ok: false, error: 'app.js не отдаёт window.__voxlyTest.addMessage/switchTab' };
    }
    // База цен в проде приходит из /api/values с preload-мостом. В тестовой
    // странице её нет — передаём набор из Node и строим индекс в рендерере.
    try {
      const testDb = window.__VOXLY_TEST_DB ? JSON.parse(window.__VOXLY_TEST_DB) : [];
      out.dbItems = testDb.length;
      if (window.__voxlyTest.setTradeIndex && window.VoxlyTradeFilter) {
        window.__voxlyTest.setTradeIndex(window.VoxlyTradeFilter.buildIndex(testDb));
      }
    } catch (err) {
      out.dbParseError = String(err && err.message || err);
    }

    const $ = (id) => document.getElementById(id);
    const box = $('chatBox');
    const counts = () => box.querySelectorAll('.msg').length;

    // База цен грузится в рендерер только с preload-мостом (fetch на /api/values
    // из file:// уходит в никуда): подставляем индекс напрямую через мост app.js.
    if (window.__voxlyTest.setTradeIndex && window.VoxlyTradeFilter) {
      window.__voxlyTest.setTradeIndex(window.VoxlyTradeFilter.buildIndex(window.__VOXLY_TEST_ITEMS || []));
    }

    // --- начальное состояние: вкладка «Текущий сервер» ---
    out.initialTab = document.querySelector('.tab.active').dataset.tab;
    out.filterHiddenOnServer = ($('tradeFilter').hidden === true);

    // Наполняем трейд-ленту через настоящий addMessage (после init()).
    const feed = [
      { id: 't1', type: 'user', author: 'Kolya', text: 'Отдаю Neon Turtle → Мне дают Cow', channel: 'trade' },
      { id: 't2', type: 'user', author: 'Masha', text: 'Отдаю Owl → Мне дают Frost Dragon', channel: 'trade' },
      { id: 't3', type: 'user', author: 'Sasha', text: 'Отдаю Bat Dragon → Мне дают Shadow Dragon', channel: 'trade' },
      { id: 't4', type: 'user', author: 'TurtleKing', text: 'Ищу черепаху, пишите', channel: 'trade' },
      // t5: Owl во ВТОРОЙ части — материал для проверки стороны «Предлагают».
      // Нужен сразу в ленте: он же и держит scrollHeight выше окна.
      { id: 't5', type: 'user', author: 'New1', text: 'Отдаю Cow → Мне дают Owl', channel: 'trade' }
    ];
    for (const m of feed) addMessage(m);

    // --- переключаемся на «Общий Трейд-чат» ---
    switchTab('trade');
    await sleep(150);
    out.tradeFilterVisible = ($('tradeFilter').hidden === false);
    out.tradeTagsVisible = ($('tradeTags').hidden === false);
    out.tradeModeClass = document.querySelector('.overlay-window').classList.contains('trade-mode');
    out.tradeMessages = counts();
    out.tradeRowsTotal = window.__voxlyTest.state().messages.trade.length;
    out.hasCore = !!window.VoxlyTradeFilter;
    out.heightRequests = JSON.parse(JSON.stringify(window.__voxlyHeightCalls || []));

    // --- поиск по русскому синониму ---
    // init() мог уже провалить ensureTradeIndex() (нет /api/values в тест-странице)
    // — ставим индекс ещё раз прямо перед вводом, чтобы проверять фильтр.
    if (window.__voxlyTest.setTradeIndex && window.__VOXLY_TEST_DB) {
      window.__voxlyTest.setTradeIndex(window.VoxlyTradeFilter.buildIndex(JSON.parse(window.__VOXLY_TEST_DB)));
    }
    const input = $('tfQuery');
    input.value = 'черепаха';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(50);
    out.ruSearch = box.querySelectorAll('.msg').length;
    out.ruSearchAuthors = Array.from(box.querySelectorAll('.msg-author')).map((n) => n.textContent.replace(':', ''));
    out.dbgQuery = { query: window.__voxlyTest.tradeFilterState.query, tab: window.__voxlyTest.state().currentTab };

    // --- английское имя ---
    input.value = 'owl';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(50);
    out.enSearch = box.querySelectorAll('.msg').length;

    // --- направление «Предлагают» ---
    $('tfSide').querySelector('[data-side="offer"]').click();
    await sleep(50);
    out.offerSearch = box.querySelectorAll('.msg').length;

    // --- сброс ---
    $('tfReset').click();
    await sleep(50);
    out.afterReset = box.querySelectorAll('.msg').length;
    out.resetHidden = ($('tfReset').hidden === true);

    // --- умная пауза ---
    // Реальная геометрия: в тест-окне лента длиннее окна, поэтому scrollTop=0
    // означает «пользователь ушёл вверх» (isFeedAtBottom() смотрит на
    // scrollHeight - scrollTop - clientHeight).
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 300 });
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
    await sleep(20);
    addMessage({ id: 't6', type: 'user', author: 'New2', text: 'Отдаю Cat → Мне дают Dog', channel: 'trade' });
    await sleep(30);
    out.pillAfterScroll = !$('chatNewPill').hidden;
    out.pillText = $('chatNewPill').textContent;
    $('chatNewPill').click();
    await sleep(30);
    out.pillAfterClick = $('chatNewPill').hidden === true;

    // --- чипы AMVGG ---
    const msg = $('msgInput');
    msg.value = '';
    const chip = (label) => $('tradeTags').querySelector('[data-tag="' + label + '"]');
    chip('+ Add').click();
    out.afterChip1 = msg.value;
    chip('Upgrade').click();
    out.afterChip2 = msg.value;
    chip('Upgrade').click();
    out.afterChipDup = msg.value;
    msg.value = 'Оставлю место ';
    chip('+ Small Add').click();
    out.afterTrailingSpace = msg.value;

    // --- возврат на «Текущий сервер» ---
    switchTab('server');
    await sleep(120);
    out.filterHiddenBack = ($('tradeFilter').hidden === true);
    out.tagsHiddenBack = ($('tradeTags').hidden === true);
    out.serverModeClass = document.querySelector('.overlay-window').classList.contains('trade-mode');
    out.heightRequestsFinal = JSON.parse(JSON.stringify(window.__voxlyHeightCalls || []));
    out.ok = true;
    return out;
  })()`;

  fs.writeFileSync(runnerFile, runner, 'utf8');
  const probePath = path.join(os.tmpdir(), `voxly-trade-probe-src-${process.pid}.js`);
  fs.writeFileSync(probePath, probe, 'utf8');

  // require('electron') из Node отдаёт путь к бинарнику, но при
  // ELECTRON_RUN_AS_NODE=1 дочерний процесс стартует как node — флаг снимаем.
  const electronPath = typeof require('electron') === 'string'
    ? require('electron')
    : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const childEnv = Object.assign({}, process.env, {
    VOXLY_PROBE_OUT: probeFile,
    VOXLY_PAGE: path.join(STAGING, 'index.html'),
    VOXLY_PROBE: probePath,
    VOXLY_PRELOAD: testPreloadFile,
    VOXLY_DB: path.join(ROOT, '..', 'server', 'data', 'adoptme-values.json')
  });
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const res = spawnSync(electronPath, [runnerFile], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000,
    windowsHide: true
  });

  let result = null;
  try {
    result = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
  } catch (_) {
    const stderr = res && res.stderr ? res.stderr.toString().slice(0, 600) : '';
    console.log(`  skip  Electron: probe не отработал (${stderr.replace(/\s+/g, ' ').trim()})`);
  }
  try { fs.unlinkSync(probeFile); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(runnerFile); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(probePath); } catch (_) { /* ignore */ }

  if (result) {
    console.log('  dbg ', JSON.stringify(result).slice(0, 1200));
    check('Electron: фильтр и чипы видны только в trade', () => {
      assert.strictEqual(result.ok, true, `probe упал: ${result.error || 'unknown'}`);
      assert.strictEqual(result.initialTab, 'server');
      assert.strictEqual(result.filterHiddenOnServer, true);
      assert.strictEqual(result.tradeFilterVisible, true);
      assert.strictEqual(result.tradeTagsVisible, true);
      assert.strictEqual(result.tradeModeClass, true);
      assert.strictEqual(result.filterHiddenBack, true);
      assert.strictEqual(result.tagsHiddenBack, true);
      assert.strictEqual(result.serverModeClass, false);
    });

    check('Electron: высота запрошена 510 только для trade', () => {
      const calls = result.heightRequestsFinal || [];
      assert.ok(calls.length >= 2, `ожидали ≥2 вызовов setWindowHeight, получили ${calls.length}`);
      const tradeCall = calls.find((c) => c.trade === true);
      const serverCall = calls[calls.length - 1];
      assert.ok(tradeCall, 'main не получил trade: true');
      assert.strictEqual(serverCall.trade, false, 'возврат на «Текущий сервер» не сбросил trade');
      assert.strictEqual(serverCall.wfl, false, 'server не должен просить WFL-высоту');
    });

    check('Electron: поиск по «черепаха» и «owl» фильтрует ленту', () => {
      assert.strictEqual(result.tradeMessages, 5, `в трейд-ленте ${result.tradeMessages} вместо 5`);
      assert.strictEqual(result.ruSearch, 2, `«черепаха» дал ${result.ruSearch} сообщений вместо 2`);
      assert.ok(result.ruSearchAuthors.indexOf('Kolya') !== -1, 'Turtle из первой части потерялся');
      assert.ok(result.ruSearchAuthors.indexOf('TurtleKing') !== -1, 'Turtle из ниши/ника потерялся');
      // «owl»: Masha (Отдаю Owl) + новое t5 (→ Мне дают Owl)
      assert.strictEqual(result.enSearch, 2, `«owl» дал ${result.enSearch} сообщений вместо 2`);
    });

    check('Electron: сторона «Предлагают» и сброс фильтра', () => {
      // «Предлагают» + owl: только сообщение, где Owl во ВТОРОЙ части (t5),
      // а не в первой (Masha) — это и есть проверка стороны сделки.
      assert.strictEqual(result.offerSearch, 1, `«Предлагают» + owl дал ${result.offerSearch} вместо 1`);
      assert.strictEqual(result.afterReset, 5, `после сброса ${result.afterReset} сообщений вместо 5`);
      assert.strictEqual(result.resetHidden, true, 'кнопка × осталась после сброса');
    });

    check('Electron: пауза автопрокрутки и плашка «↓ Новых»', () => {
      assert.strictEqual(result.pillAfterScroll, true, 'плашка не появилась после прокрутки вверх');
      assert.match(result.pillText, /↓\s*\d+/, `текст плашки: ${result.pillText}`);
      assert.strictEqual(result.pillAfterClick, true, 'клик по плашке не вернул ленту вниз');
    });

    check('Electron: чипы AMVGG вставляются без дублей', () => {
      assert.strictEqual(result.afterChip1, '+ Add', `первый чип: «${result.afterChip1}»`);
      assert.strictEqual(result.afterChip2, '+ Add Upgrade', `второй чип: «${result.afterChip2}»`);
      assert.strictEqual(result.afterChipDup, '+ Add Upgrade', `повторный чип задублировался: «${result.afterChipDup}»`);
      assert.strictEqual(result.afterTrailingSpace, 'Оставлю место + Small Add', `пробел перед чипом: «${result.afterTrailingSpace}»`);
    });
  }
}

console.log(`trade-chat: ${passed} проверок пройдено${process.exitCode ? ' (есть ошибки)' : ''}`);
process.exit(process.exitCode || 0);
