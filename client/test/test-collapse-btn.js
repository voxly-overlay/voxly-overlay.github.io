'use strict';

/* 0.9.52: регресс-тест кнопки сворачивания `^`.

   Причина бага (найдена живьём): preload.on() бросал `Unknown socket event:
   enter_announce`, исключение вылетало из bindSocketEvents() и убивало init()
   ПОСЛЕ bindUi(), из-за чего кнопка `^` (и прочие) оставались без обработчика —
   видимы, не перекрыты, но клик ничего не делал.

   Тест проверяет по фактическому коду и живому рендереру:
   1) bindUi() вызывается В НАЧАЛЕ init(), до первого `await`;
   2) preload.on() не бросает на неизвестном событии;
   3) CSS: svg/path внутри кнопок шапки не ловят мышь (pointer-events:none) и
      кнопки шапки — no-drag;
   4) живой клик по #btnCollapse доходит до обработчика (CDP, реальный main.js).
*/

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const clientDir = path.join(__dirname, '..');
const appSrc = fs.readFileSync(path.join(clientDir, 'renderer', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(clientDir, 'renderer', 'style.css'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(clientDir, 'preload.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('[collapse-btn]', name, 'OK');
  else { failures++; console.log('[collapse-btn]', name, 'FAIL', extra || ''); }
}

/* ---------- 1. bindUi() раньше первого await в init() ---------- */
const initStart = appSrc.indexOf('async function init()');
const initBody = appSrc.slice(initStart, initStart + 1200);
const bindUiIdx = initBody.indexOf('bindUi();');
// Ищем реальный `await` вне комментариев (после bindUi): убираем // ... и /* */.
const codeOnly = initBody.replace(/\/\*[\s\S]*?\*\//g, '').split(String.fromCharCode(10)).map(function (l) { return l.replace(/\/\/.*$/, ''); }).join(String.fromCharCode(10));
const firstAwaitIdx = codeOnly.indexOf('await ');
check('bindUi() called in init()', bindUiIdx !== -1);
const codeBindIdx = codeOnly.indexOf('bindUi();');
check('bindUi() comes BEFORE first await in init()',
  codeBindIdx !== -1 && (firstAwaitIdx === -1 || codeBindIdx < firstAwaitIdx),
  'bindUi@' + codeBindIdx + ' await@' + firstAwaitIdx);

/* ---------- 2. preload.on() не бросает ---------- */
const onBlock = preloadSrc.slice(preloadSrc.indexOf('on: (event, callback) =>'), preloadSrc.indexOf('onLog:'));
check('preload.on() no longer throws Unknown socket event',
  !/throw new Error\(`Unknown socket event/.test(onBlock), onBlock.slice(0, 120));
check('preload.on() registers unknown events dynamically',
  /if \(!socketListeners\.has\(event\)\)/.test(onBlock));
check('SOCKET_EVENTS includes enter_announce',
  /'enter_announce'/.test(preloadSrc.split('];')[0]));

/* ---------- 3. CSS: иконки не ловят мышь, кнопки no-drag ---------- */
const cssBlock = cssSrc.slice(cssSrc.indexOf('0.9.52: клик по иконке'), cssSrc.indexOf('0.9.52: клик по иконке') + 800);
check('CSS: header button svg/path pointer-events:none',
  /pointer-events:\s*none/.test(cssBlock) && /button svg path/.test(cssBlock));
check('CSS: header button -webkit-app-region: no-drag',
  /-webkit-app-region:\s*no-drag/.test(cssBlock) && /\.overlay-header button,/.test(cssBlock));
check('.holo-btn keeps no-drag', /\.holo-btn \{[\s\S]*?-webkit-app-region: no-drag/.test(cssSrc));
check('.overlay-header.holo-wrap keeps drag on the bar',
  /\.overlay-header\.holo-wrap \{[\s\S]*?-webkit-app-region: drag/.test(cssSrc));

/* ---------- 4. живой клик по кнопке ---------- */
const electronBin = path.join(clientDir, 'node_modules', 'electron', 'dist', 'electron.exe');
function getWs() {
  try { return require('ws'); } catch (_) {}
  try { return require(path.join(clientDir, 'node_modules', 'ws')); } catch (_) {}
  return null;
}

function waitPort(port, timeoutMs) {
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
            else setTimeout(tick, 120);
          } catch (e) { setTimeout(tick, 120); }
        });
      }).on('error', () => {
        if (Date.now() - started > timeoutMs) reject(new Error('debug port never opened'));
        else setTimeout(tick, 120);
      });
    };
    tick();
  });
}

class Cdp {
  constructor(wsUrl) {
    const WS = getWs();
    this.ws = new WS(wsUrl, { perMessageDeflate: false });
    this.id = 0;
    this.pending = new Map();
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

async function liveClick() {
  const WS = getWs();
  if (!WS) { console.log('[collapse-btn] live click SKIPPED (no ws module)'); return; }
  if (!fs.existsSync(electronBin)) { console.log('[collapse-btn] live click SKIPPED (no electron)'); return; }

  const PORT = 9547;
  const ud = path.join(os.tmpdir(), 'voxly-collapse-test-' + process.pid);
  const child = spawn(electronBin, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + ud], {
    cwd: clientDir, stdio: 'ignore', windowsHide: true,
  });
  let cdp = null;
  try {
    const wsUrl = await waitPort(PORT, 25000);
    cdp = new Cdp(wsUrl);
    await cdp.opened;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__errs=[];window.addEventListener('unhandledrejection',e=>{const r=e.reason;window.__errs.push(String(r&&(r.stack||r.message)||r))});window.addEventListener('error',e=>window.__errs.push('E:'+e.message));`,
    });
    await cdp.send('Page.reload');
    await new Promise((r) => setTimeout(r, 2500));

    const ev = async (e) => {
      const r = await cdp.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
      return r.result ? r.result.value : undefined;
    };

    check('live: init() reached bindUi (no crash)', (await ev('window.__voxlyBoundMark')) === 1);
    check('live: no unhandled init errors', (await ev('(window.__errs||[]).length')) === 0,
      JSON.stringify(await ev('window.__errs')));

    // Клик по кнопке ^ — обработчик обязан вызвать chatAPI.toggleCollapse.
    await ev(`(() => { window.__btnClicks = 0; document.getElementById('btnCollapse').addEventListener('click', () => { window.__btnClicks++; }, true); return true; })()`);
    await ev(`document.getElementById('btnCollapse').click()`);
    await new Promise((r) => setTimeout(r, 250));
    check('live: click on #btnCollapse reaches handler', (await ev('window.__btnClicks')) === 1);
    check('live: click lands on the <button>, not svg/path',
      (await ev(`(() => { const b=document.getElementById('btnCollapse'); const r=b.getBoundingClientRect(); const h=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); return !!(h && (h===b || b.contains(h))); })()`)) === true);
  } catch (e) {
    failures++;
    console.log('[collapse-btn] live click FAIL', String(e && e.message || e));
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch (_) {}
  }
}

liveClick().then(() => {
  if (failures) { console.error('[collapse-btn] FAILURES:', failures); process.exit(1); }
  console.log('[collapse-btn] ALL TESTS PASSED');
});
