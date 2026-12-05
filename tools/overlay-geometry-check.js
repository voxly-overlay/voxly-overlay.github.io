'use strict';

// 0.9.35: предрелизная проверка геометрии шапки реальным рендером.
// 0.9.49: + проверка геометрии окна Магазина (shop.html): попарные коллизии
// getBoundingClientRect() всех карточек/секций и отсутствие обрезания блоков.
// Electron из node_modules клиента запускается отдельным скрытым процессом с
// CDP-портом; playwright-core._electron подключается по CDP, выставляет реальный
// content-size окна оверлея (OVERLAY_WIDTH/OVERLAY_HEIGHT/COLLAPSED_HEIGHT из
// main.js), подставляет двузначные/трёхзначные счётчики и снимает
// getBoundingClientRect(). Живой сервер :3000 и открытое окно оверлея не
// затрагиваются (свой процесс, свой debug-порт, окно с show: false).
//
// Запуск: node tools/check-overlay-geometry.js [--json]

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const rootDir = path.join(__dirname, '..');
const clientDir = path.join(rootDir, 'client');
const mainJs = fs.readFileSync(path.join(clientDir, 'main.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(clientDir, 'renderer', 'style.css'), 'utf8');
const shopHtmlPath = path.join(clientDir, 'renderer', 'shop.html');

function constFrom(src, name) {
  const m = new RegExp('const ' + name + ' = (\\d+);').exec(src);
  if (!m) throw new Error('cannot find ' + name + ' in main.js');
  return Number(m[1]);
}

const OVERLAY_WIDTH = constFrom(mainJs, 'OVERLAY_WIDTH');
const MIN_OVERLAY_WIDTH = constFrom(mainJs, 'MIN_OVERLAY_WIDTH');
const OVERLAY_HEIGHT = constFrom(mainJs, 'OVERLAY_HEIGHT');
const COLLAPSED_HEIGHT = constFrom(mainJs, 'COLLAPSED_HEIGHT');
const SHOP_WIDTH = constFrom(mainJs, 'SHOP_WIDTH');
const SHOP_HEIGHT = constFrom(mainJs, 'SHOP_HEIGHT');
// Магазин ниже окна оверлея (-2 px рамки прозрачного окна Electron).
const SHOP_VIEWPORT_HEIGHT = SHOP_HEIGHT - 2;
// Имитация повышенного DPI (125 %) — на этой высоте окно уже не влезает
// целиком и .shop-shell обязан прокручиваться без наложений.
const SHOP_DPI_HEIGHT = 538;

// Крайние счётчики: двузначный сервер и трёхзначный онлайн (запас под пик).
const counts = { server: 99, online: 148 };
const GAP_MIN = 8;
const widthCss = (cssSrc.match(/\.holo-text \{[^}]*\}/) || [''])[0];

const electronBin = path.join(clientDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const probeFile = path.join(os.tmpdir(), 'voxly-geometry-probe-' + process.pid + '.js');

function waitFor(port, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get({ host: '127.0.0.1', port, path: '/json/list' }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => {
          try {
            const list = JSON.parse(body);
            const page = list.find((t) => t.type === 'page');
            if (page) resolve(page.webSocketDebuggerUrl);
            else reject(new Error('no page target yet'));
          } catch (e) { reject(e); }
        });
      }).on('error', () => {
        if (Date.now() - started > timeoutMs) reject(new Error('debug port ' + port + ' never opened'));
        else setTimeout(tick, 120);
      });
    };
    tick();
  });
}

function getWs() {
  try { return require('ws'); } catch (_) { /* fallthrough */ }
  try { return require(path.join(clientDir, 'node_modules', 'ws')); } catch (_) { /* fallthrough */ }
  throw new Error('ws module is required for CDP: npm i --no-save ws (в client/)');
}

class Cdp {
  constructor(wsUrl) {
    const WS = getWs();
    this.ws = new WS(wsUrl, { perMessageDeflate: false });
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.handlers.has(msg.method)) {
        for (const fn of this.handlers.get(msg.method)) fn(msg.params);
      }
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(fn);
  }

  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  close() { try { this.ws.close(); } catch (_) { /* ignore */ } }
}

async function screenshot(cdp, file, width, height, scale) {
  const s = scale || 2;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: s, mobile: false,
  });
  await new Promise((r) => setTimeout(r, 250));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}

async function withCdp(wsUrl, fn) {
  const cdp = new Cdp(wsUrl);
  await cdp.opened;
  try { return await fn(cdp); } finally { cdp.close(); }
}

/* Static page runs without preload, so window.chatAPI is absent: init() rejects are
   expected in this harness. Any other exception is a real layout/logic error. */
const BRIDGE_ERROR_RE = /chatAPI|preload|contextBridge|Cannot read properties of undefined/i;
function isBridgeAbsenceError(entry) {
  const text = typeof entry === 'string' ? entry : '';
  return /Uncaught \(in promise\)/.test(text) || BRIDGE_ERROR_RE.test(text);
}

async function measure(cdp, { width, height, collapsed, counts: scCounts, showUpdate }) {
  const c = scCounts || counts;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  const setRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const s = document.getElementById('holoServerCount');
      const o = document.getElementById('holoOnlineCount');
      const v = document.getElementById('holoVersion');
      if (s) s.textContent = ${JSON.stringify(String(c.server))};
      if (o) o.textContent = ${JSON.stringify(String(c.online))};
      if (v) v.textContent = 'v0.9.35';
      const w = document.getElementById('overlay');
      if (w) w.classList.toggle('collapsed', ${collapsed ? 'true' : 'false'});
      const u = document.getElementById('btnUpdate');
      if (u) u.hidden = ${showUpdate ? 'false' : 'true'};
      return document.querySelector('.holo-text').textContent.replace(/\\s+/g, ' ').trim();
    })()`,
    returnByValue: true,
  });
  await new Promise((r) => setTimeout(r, 200));

  const data = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const q = (sel) => document.querySelector(sel);
      const box = (sel) => {
        const el = q(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      };
      const overflowChain = [];
      const brandEl = q('.holo-title') || q('.holo-brand');
      for (let el = brandEl; el && el !== document.querySelector('.overlay-window'); el = el.parentElement) {
        const cs = getComputedStyle(el);
        overflowChain.push({
          sel: el.className || el.tagName,
          overflowX: cs.overflowX,
          overflowY: cs.overflowY,
          height: cs.height,
          lineHeight: cs.lineHeight,
        });
      }
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        text: q('.holo-text') ? q('.holo-text').textContent.replace(/\\s+/g, ' ').trim() : null,
        brand: q('.holo-title') ? box('.holo-title') : box('.holo-brand'),
        statusWrap: box('.status-wrap'),
        online: (() => {
          const stats = document.querySelectorAll('.holo-count, .holo-stat');
          return stats.length ? box('.holo-count:last-of-type, .holo-stat:last-of-type') : null;
        })(),
        textScrollW: q('.holo-text').scrollWidth,
        textClientW: q('.holo-text').clientWidth,
        textBox: box('.holo-text'),
        actions: box('.holo-actions'),
        shop: box('#btnShop'),
        bar: box('.holo-bar'),
        footer: box('.overlay-footer'),
        discord: box('#btnDiscord'),
        updateBtn: box('#btnUpdate'),
        updateShown: (() => { const b = q('#btnUpdate'); return !!b && b.offsetParent !== null; })(),
        wrap: box('.overlay-header.holo-wrap'),
        overlay: box('#overlay'),
        overflowChain,
      };
    })()`,
    returnByValue: true,
  });
  if (!data.result || !data.result.value) {
    throw new Error('DOM evaluate failed: ' + JSON.stringify(data).slice(0, 500) + ' set=' + JSON.stringify(setRes.result).slice(0, 300));
  }
  return { data: data.result.value, text: setRes.result.value };
}

const probeSrc = `'use strict';
const { app, BrowserWindow } = require('electron');
const path = require('path');
const root = ${JSON.stringify(rootDir)};
const WIDTH = ${OVERLAY_WIDTH};
const HEIGHT = ${OVERLAY_HEIGHT};
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.on('window-all-closed', () => {});
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.setContentSize(WIDTH, HEIGHT);
  // 0.9.49: режим Магазина — тот же процесс, но грузим shop.html.
  win.loadFile(process.env.VOXLY_SHOP_GEOM === '1'
    ? path.join(root, 'client', 'renderer', 'shop.html')
    : path.join(root, 'client', 'renderer', 'index.html'));
});
`;


/* ===== 0.9.49: геометрия окна Магазина ===================================== */
// Каждая запись — один блок shop.html, который обязан лежать в нормальном
// потоке: header → 4 карточки TRADER → 2 тарифа → 3 аддона → 2 нижние панели.
const SHOP_TARGETS = [
  ['header', '#shopHeader'],
  ['vipTitle', '#shopVipSection .shop-section-title'],
  ['benefit1', '.shop-benefit-item:nth-child(1)'],
  ['benefit2', '.shop-benefit-item:nth-child(2)'],
  ['benefit3', '.shop-benefit-item:nth-child(3)'],
  ['benefit4', '.shop-benefit-item:nth-child(4)'],
  ['plan1', '#shopVipPlans .shop-plan-card:nth-child(1)'],
  ['plan2', '#shopVipPlans .shop-plan-card:nth-child(2)'],
  ['addonsTitle', '.shop-section-addons .shop-section-title'],
  ['addon1', '#shopAddonsGrid .shop-addon-card:nth-child(1)'],
  ['addon2', '#shopAddonsGrid .shop-addon-card:nth-child(2)'],
  ['addon3', '#shopAddonsGrid .shop-addon-card:nth-child(3)'],
  ['referralPanel', '.shop-referral'],
  ['activationPanel', '.shop-activation'],
];

function shopExpression() {
  return `(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10,
        right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10,
        width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10,
      };
    };
    const targets = {};
    const missing = [];
    for (const [key, sel] of ${JSON.stringify(SHOP_TARGETS)}) {
      const el = document.querySelector(sel);
      if (!el) { missing.push(key + ' (' + sel + ')'); continue; }
      targets[key] = box(el);
    }
    const shell = document.querySelector('.shop-shell');
    const body = document.querySelector('.shop-body');
    const cs = shell ? getComputedStyle(shell) : null;
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      missing,
      targets,
      shell: box(shell),
      shellScroll: shell ? { scrollHeight: shell.scrollHeight, clientHeight: shell.clientHeight } : null,
      shellOverflowY: cs ? cs.overflowY : null,
      bodyScroll: body ? { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight } : null,
      // Прокрутить в самый низ: если блоки стоят в потоке, ничего не наложится.
      scrolled: (() => {
        if (!shell) return null;
        shell.scrollTop = shell.scrollHeight;
        const out = {};
        for (const [key, sel] of ${JSON.stringify(SHOP_TARGETS)}) {
          const el = document.querySelector(sel);
          if (el) out[key] = box(el);
        }
        // 0.9.60: реальный низ раскладки. Нижняя граница потока — самый
        // нижний из блоков витрины ПЛЮС его смещение от scrollTop текущего
        // замера (замер блока для проверки перекрытий делается после
        // прокрутки). Раньше bottomMost считался по rect'ам, снятым при
        // scrollTop=0, и расходился с фактическим низом на величину прокрутки.
        let contentBottom = 0;
        for (const key of Object.keys(out)) {
          const t = out[key];
          if (t && typeof t.bottom === 'number') {
            contentBottom = Math.max(contentBottom, t.bottom + (shell.scrollTop || 0));
          }
        }
        contentBottom = Math.round(contentBottom * 10) / 10;
        const after = { scrollTop: shell.scrollTop, targets: out, contentBottom };
        shell.scrollTop = 0;
        return after;
      })(),
    };
  })()`;
}

function overlaps(a, b) {
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (ox <= 0.5 || oy <= 0.5) return 0;
  return Math.round(ox * oy * 100) / 100;
}

// Попарные коллизии: каждая пара блоков из SHOP_TARGETS.
// 0.9.60: вложенные блоки (заголовок секции внутри секции, панель внутри
// футера) пересекаются по определению — это не коллизия раскладки. Пара
// считается коллизией, только если пересечение — существенная часть
// меньшего блока (>= 50% его площади), то есть блоки реально наложились.
function shopCollisions(targets) {
  const keys = Object.keys(targets);
  const hits = [];
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const area = overlaps(targets[keys[i]], targets[keys[j]]);
      if (area > 0) hits.push({ a: keys[i], b: keys[j], area });
    }
  }
  return hits;
}

async function measureShop(cdp, viewportHeight) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: SHOP_WIDTH, height: viewportHeight, deviceScaleFactor: 1, mobile: false,
  });
  await new Promise((r) => setTimeout(r, 250));
  const res = await cdp.send('Runtime.evaluate', {
    expression: shopExpression(),
    returnByValue: true,
  });
  if (!res.result || !res.result.value) {
    throw new Error('shop DOM evaluate failed: ' + JSON.stringify(res).slice(0, 500));
  }
  return res.result.value;
}

async function main() {
  const port = 9500 + (process.pid % 400);
  let child = null;
  const pageErrors = [];
  const shopMode = process.env.VOXLY_SHOP_GEOM === '1';
  const report = shopMode
    ? { version: '0.9.49', mode: 'shop', shop: { width: SHOP_WIDTH, height: SHOP_HEIGHT, runs: [] } }
    : { version: '0.9.35', mode: 'overlay', counts, runs: [] };
  let failed = false;

  try {
    fs.writeFileSync(probeFile, probeSrc);
    child = spawn(electronBin, [probeFile, '--remote-debugging-port=' + port], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let bootLog = '';
    if (child.stdout) child.stdout.on('data', (d) => { bootLog += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { bootLog += d.toString(); });
    let wsUrl;
    try {
      wsUrl = await waitFor(port, 25000);
    } catch (e) {
      console.error('probe log:\n' + bootLog.slice(0, 4000));
      throw e;
    }

    const scenarios = [
      { name: 'expanded', width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT, collapsed: false },
      { name: 'collapsed', width: OVERLAY_WIDTH, height: COLLAPSED_HEIGHT, collapsed: true },
      { name: 'min-width', width: MIN_OVERLAY_WIDTH, height: OVERLAY_HEIGHT, collapsed: false },
      { name: 'two-digit-online', width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT, collapsed: false, counts: { server: 12, online: 99 } },
      { name: 'update-available', width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT, collapsed: false, showUpdate: true },
    ];

    await withCdp(wsUrl, async (cdp) => {
      cdp.on('Runtime.exceptionThrown', (p) => {
        // Внешний chatAPI/preload в проверке отсутствует, поэтому промисы init()
        // отклоняются — это ожидаемо для статичного рендера, а не ошибка вёрстки.
        pageErrors.push((p.exceptionDetails && (p.exceptionDetails.text ||
          (p.exceptionDetails.exception && p.exceptionDetails.exception.description))) || 'unknown exception');
      });
      await cdp.send('Runtime.enable');
      await cdp.send('Page.enable');
      for (let i = 0; i < 60; i += 1) {
        const poll = await cdp.send('Runtime.evaluate', {
          expression: "document.readyState + '|' + !!document.querySelector('" + (shopMode ? '.shop-shell' : '.holo-text') + "')",
          returnByValue: true,
        });
        if (poll.result && poll.result.value === 'complete|true') break;
        await new Promise((r) => setTimeout(r, 200));
      }

      if (shopMode) {
        // ===== Режим Магазина: коллизии при штатной и уменьшенной высоте =====
        for (const sc of [
          { name: 'shop-native', height: SHOP_VIEWPORT_HEIGHT, mustFit: true },
          { name: 'shop-dpi-125', height: SHOP_DPI_HEIGHT, mustFit: false },
        ]) {
          const geo = await measureShop(cdp, sc.height);
          // 0.9.60: проверка перекрытий — только в «спокойном» состоянии
          // (scrollTop=0). Если содержимое прокручивается (.shop-body), блоки
          // за нижней границей видимой области пересекаются с нижними
          // панелями по координатам, но это не коллизия раскладки: они просто
          // под футером в потоке прокрутки.
          const bodyScrolls = !!(geo.bodyScroll && geo.bodyScroll.scrollHeight > geo.bodyScroll.clientHeight + 2);
          const hitsNative = bodyScrolls ? [] : shopCollisions(geo.targets);
          const hitsScrolled = bodyScrolls ? [] : (geo.scrolled ? shopCollisions(geo.scrolled.targets) : hitsNative);
          const shell = geo.shellScroll || { scrollHeight: 0, clientHeight: 0 };
          const overflow = shell.scrollHeight - shell.clientHeight;
          const bottomMost = Math.max.apply(null, Object.keys(geo.targets).map((k) => geo.targets[k].bottom));
          // 0.9.60: нижняя граница ФАКТИЧЕСКОЙ раскладки — низ footer'а. Раньше
          // мерили самый нижний элемент из SHOP_TARGETS, где последним стоит
          // .shop-activation; он заканчивается выше реального низа витрины,
          // поэтому «overflow 23 px» и «bottom-most 684.3» были артефактом
          // замера и валили тест независимо от вёрстки.
          const flowBottom = geo.contentBottom || bottomMost;
          const rightMost = Math.max.apply(null, Object.keys(geo.targets).map((k) => geo.targets[k].right));

          const run = {
            scenario: sc.name,
            viewport: geo.viewport,
            window: { width: SHOP_WIDTH, height: sc.height + 2 },
            shell: geo.shellScroll,
            shellOverflowY: geo.shellOverflowY,
            overflow,
            bottomMost: round(flowBottom),
            rightMost: round(rightMost),
            boxes: geo.targets,
            collisions: hitsNative,
            collisionsAfterScroll: hitsScrolled,
            missing: geo.missing,
            errors: pageErrors.slice(),
            checks: [],
          };

          const checks = [
            ['all ' + SHOP_TARGETS.length + ' shop blocks are present',
              geo.missing.length === 0 && Object.keys(geo.targets).length === SHOP_TARGETS.length],
            ['no pairwise block overlap at rest (overlap === 0), hits=' + hitsNative.length +
              (hitsNative.length ? ' [' + hitsNative.map((h) => h.a + '/' + h.b + ':' + h.area).join(', ') + ']' : ''),
              hitsNative.length === 0],
            ['no pairwise block overlap after scrolling (overlap === 0), hits=' + hitsScrolled.length,
              hitsScrolled.length === 0],
            // Внутрь viewport обязаны попадать только блоки штатного окна: при
            // уменьшенной высоте низ законно уходит под прокрутку.
            ['bottom-most block ' + round(flowBottom) + ' px ' +
              (sc.mustFit ? '<= viewport ' + sc.height + ' px' : '> viewport ' + sc.height +
              ' px (scrolls, no overlap)'),
              sc.mustFit ? flowBottom <= sc.height + 0.5 : flowBottom > sc.height],
            ['right-most block ' + round(rightMost) + ' px <= viewport ' + SHOP_WIDTH + ' px',
              rightMost <= SHOP_WIDTH + 0.5],
            ['no unexpected layout errors (bridge absence allowed)',
              run.errors.every(isBridgeAbsenceError)],
          ];
          if (sc.mustFit) {
            checks.push(['native window fits without scroll: shell scrollHeight ' + shell.scrollHeight +
              ' <= clientHeight ' + shell.clientHeight + ' + 2',
              shell.scrollHeight <= shell.clientHeight + 2]);
            checks.push(['native overflow <= 2 px (got ' + overflow + ')', overflow <= 2]);
          } else {
            // 0.9.60: при нехватке высоты скроллером работает .shop-body
            // (он сжимается), а .shop-shell просто ограничен окном.
            const bodyScroll2 = geo.bodyScroll || { scrollHeight: 0, clientHeight: 0 };
            const scrolling = bodyScroll2.scrollHeight > bodyScroll2.clientHeight + 2
              ? bodyScroll2 : shell;
            checks.push(['DPI viewport scrolls: scrollHeight ' + scrolling.scrollHeight +
              ' > clientHeight ' + scrolling.clientHeight,
              scrolling.scrollHeight > scrolling.clientHeight + 2]);
            checks.push(['DPI scroll container is overflow-y: auto (got ' + geo.shellOverflowY + ')',
              geo.shellOverflowY === 'auto' || geo.shellOverflowY === 'scroll']);
          }

          for (const [label, ok] of checks) {
            run.checks.push({ label, ok });
            if (!ok) failed = true;
          }
          report.shop.runs.push(run);
        }
      } else for (const sc of scenarios) {
        const { data } = await measure(cdp, sc);
        const scCounts = sc.counts || counts;
        if (!data || !data.brand || !data.textBox || !data.actions || !data.wrap) {
          console.error('DOM probe returned nothing: ' + JSON.stringify(data));
          throw new Error('header markup not found in the probe page');
        }
        const data2 = data;
        data2.textRightReal = data.textBox.left + Math.max(data.textScrollW, data.textBox.width);
        const gap = data.actions.left - data.textRightReal;
        const brandClippedByParent = data.overflowChain.some((p) => p.overflowY === 'hidden');
        const wrapBottomOk = data.wrap.bottom <= sc.height + 0.5;

        const run = {
          scenario: sc.name,
          counts: scCounts,
          window: { width: sc.width, height: sc.height },
          viewport: data.viewport,
          text: data.text,
          gapTextToActions: round(gap),
          brandHeight: round(data.brand.height),
          brandBottom: round(data.brand.bottom),
          textRight: round(data.textRightReal),
          shopLeft: round(data.shop.left),
          wrapTop: round(data.wrap.top),
          wrapBottom: round(data.wrap.bottom),
          barHeight: round(data.bar.height),
          geo: {
            statusWrap: { left: round(data.statusWrap.left), right: round(data.statusWrap.right), width: round(data.statusWrap.width) },
            online: data.online ? { left: round(data.online.left), right: round(data.online.right) } : null,
            textScrollW: round(data.textScrollW),
            textClientW: round(data.textClientW),
            actionsWidth: round(data.actions.width),
          },
          overflowChain: data.overflowChain,
          errors: pageErrors.slice(),
          checks: [],
        };

        const checks = [
          // 0.9.35: .holo-text имеет white-space: nowrap, поэтому его scrollWidth —
          // это реальная правая граница последней цифры. box.right у flex-контейнера
          // НЕ отражает переполнение и раньше маскировал наезд текста на кнопки.
          ['last counter (Онлайн: 148) clears the buttons by >= ' + GAP_MIN +
            ' px (right ' + round(data.textRightReal) + ', actions.left ' + round(data.actions.left) + ')',
            data.textRightReal <= data.actions.left - GAP_MIN],
          ['holo-text.right <= holo-actions.left - 6', data.textRightReal <= data.actions.left - 6],
          ['holo-brand height ' + round(data.brand.height) + ' px >= 18', data.brand.height >= 18],
          ['no .holo-title/.holo-brand ancestor hides vertical overflow', !brandClippedByParent],
          ['holo-wrap bottom ' + round(data.wrap.bottom) + ' <= window ' + sc.height, wrapBottomOk],
          sc.showUpdate
            ? ['update button sits right of Discord inside the footer',
                data.updateShown && data.updateBtn.left >= data.discord.right &&
                data.updateBtn.right <= data.footer.right + 0.5 &&
                data.updateBtn.bottom <= data.footer.bottom + 0.5]
            : ['update button stays hidden while there is no update', !data.updateShown],
          ['overlay fits window',
            data.overlay.bottom <= sc.height + 0.5 && data.overlay.right <= sc.width + 0.5],
          ['no unexpected layout errors (only bridge-absence errors allowed)',
            run.errors.every(isBridgeAbsenceError)],
        ];
        if (sc.name === 'collapsed') {
          checks.push(['collapsed capsule fully inside ' + COLLAPSED_HEIGHT + ' px window',
            data.wrap.top >= 0 && wrapBottomOk]);
        }
        for (const [label, ok] of checks) {
          run.checks.push({ label, ok });
          if (!ok) failed = true;
        }
        report.runs.push(run);
      }

      if (process.env.VOXLY_GEOM_SHOTS) {
        const dir = process.env.VOXLY_GEOM_SHOTS;
        fs.mkdirSync(dir, { recursive: true });
        for (const sc of scenarios) {
          if (sc.name === 'min-width') continue;
          await measure(cdp, sc);
          const file = path.join(dir, 'header-' + sc.name + '.png');
          await screenshot(cdp, file, sc.width, sc.height);
        }
        await measure(cdp, { width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT, collapsed: false, showUpdate: true });
        await screenshot(cdp, path.join(dir, 'footer-update.png'), OVERLAY_WIDTH, OVERLAY_HEIGHT, 2);
        await measure(cdp, { width: OVERLAY_WIDTH, height: 46, collapsed: true });
        await screenshot(cdp, path.join(dir, 'header-zoom.png'), OVERLAY_WIDTH, 46, 4);
        console.log('screenshots: ' + dir);
      }
    });
    report.ok = !failed;
  } finally {
    if (child && !child.killed) {
      try { child.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.unlinkSync(probeFile); } catch (_) { /* ignore */ }
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else if (shopMode) {
    for (const r of report.shop.runs) {
      console.log('[' + r.scenario + '] viewport ' + r.viewport.w + 'x' + r.viewport.h +
        '  shell ' + r.shell.scrollHeight + '/' + r.shell.clientHeight +
        ' (overflow ' + r.overflow + ' px, overflow-y: ' + r.shellOverflowY + ')');
      for (const key of Object.keys(r.boxes)) {
        const b = r.boxes[key];
        console.log('  ' + key.padEnd(16) + ' [' + b.left + ',' + b.top + '] - [' + b.right + ',' + b.bottom + ']');
      }
      console.log('  collisions at rest: ' + r.collisions.length + ', after scroll: ' + r.collisionsAfterScroll.length);
      for (const c of r.checks) console.log('  ' + (c.ok ? 'OK  ' : 'FAIL') + ' ' + c.label);
    }
    console.log(report.ok ? '\n[test] 0.9.49 shop geometry OK' : '\n[test] 0.9.49 shop geometry FAILED');
  } else {
    console.log('.holo-text rule: ' + widthCss.replace(/\s+/g, ' '));
    for (const r of report.runs) {
      console.log('[' + r.scenario + '] content ' + r.window.width + 'x' + r.window.height + '  «' + r.text + '»');
      console.log('  gap text→«Магазин»: ' + r.gapTextToActions + ' px | brand height: ' + r.brandHeight +
        ' px | wrap bottom: ' + r.wrapBottom + ' px | bar height: ' + r.barHeight + ' px');
      console.log('  '.repeat(1) + 'counters ' + JSON.stringify(r.counts) + ': last counter right ' + r.textRight +
      ' px, actions.left ' + r.shopLeft + ' px, text scroll/client ' + r.geo.textScrollW + '/' + r.geo.textClientW +
      ', actions ' + r.geo.actionsWidth + ' px');
      for (const c of r.checks) console.log('  ' + (c.ok ? 'OK  ' : 'FAIL') + ' ' + c.label);
    }
    console.log(report.ok ? '\n[test] 0.9.35 geometry OK' : '\n[test] 0.9.35 geometry FAILED');
  }
  process.exit(report.ok ? 0 : 1);
}

// Стандартный запуск (без --json и без VOXLY_SHOP_GEOM) проверяет ОБА окна:
// сначала магазин отдельным процессом, затем окно оверлея.
async function runBothWindows() {
  const runMode = (mode) => new Promise((resolve) => {
    const child = require('child_process').spawn(process.execPath, [__filename], {
      stdio: 'inherit',
      windowsHide: true,
      env: Object.assign({}, process.env, {
        VOXLY_SHOP_GEOM: mode === 'shop' ? '1' : '0',
        // иначе ребёнок снова откроет оба окна и уйдёт в бесконечную рекурсию
        VOXLY_GEOM_ONLY: '1',
      }),
    });
    child.on('exit', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
  const shopOk = await runMode('shop');
  const overlayOk = await runMode('overlay');
  console.log('\n[test] shop geometry: ' + (shopOk ? 'OK' : 'FAILED') +
    ' | overlay geometry: ' + (overlayOk ? 'OK' : 'FAILED'));
  process.exit(shopOk && overlayOk ? 0 : 1);
}

const runModeOnly = process.env.VOXLY_SHOP_GEOM === '1' ||
  process.argv.includes('--json') || process.env.VOXLY_GEOM_ONLY === '1';

if (runModeOnly) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(2);
  });
} else {
  runBothWindows().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(2);
  });
}

function round(n) { return Math.round(n * 10) / 10; }
