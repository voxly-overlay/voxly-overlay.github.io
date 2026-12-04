'use strict';

/* 0.9.45: click-through свёрнутой капсулы.
   Проверяет по фактическому коду:
   1) IPC-канал `overlay:set-ignore-mouse` объявлен в main.js и preload.js;
   2) main.js трогает setIgnoreMouseEvents только через applyIgnoreMouseEvents
      (2 реальных вызова: true + false) и сбрасывает ignore при разворачивании;
   3) renderer/app.js hit-test по .overlay-header переключает ignore-состояние:
      вне шапки мышь пропускается, над шапкой — интерактив, drag не включает
      ignore до mouseup.
   Зависимостей нет: чтение исходников + прогон hit-test на синтетическом DOM. */

const fs = require('fs');
const path = require('path');

const root = __dirname;
const mainSrc = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('[click-through]', name, 'OK');
  else { failures++; console.log('[click-through]', name, 'FAIL', extra || ''); }
}

const SET_IGNORE = 'mainWindow.setIgnoreMouseEvents(';
function occurrences(haystack, needle) {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}

/* ---------- 1. IPC-канал ---------- */
check('main.js declares overlay:set-ignore-mouse',
  mainSrc.includes("ipcMain.on('overlay:set-ignore-mouse'"));
check('preload.js sends overlay:set-ignore-mouse',
  preloadSrc.includes("'overlay:set-ignore-mouse'"));
check('preload exposes setIgnoreMouseEvents on chatAPI',
  preloadSrc.includes('setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send('));
check('preload forwards Boolean(ignore) + forward',
  preloadSrc.includes('ignore: Boolean(ignore)') &&
  preloadSrc.includes('forward: Boolean(options && options.forward)'));
check('preload forwards dragging flag',
  preloadSrc.includes('dragging: Boolean(options && options.dragging)'));

/* ---------- 2. main.js: единая точка + сбросы ---------- */
const realCalls = occurrences(mainSrc, SET_IGNORE);
const afterHelper = mainSrc.slice(mainSrc.indexOf('function applyIgnoreMouseEvents'));
const callsInsideHelper = occurrences(afterHelper, SET_IGNORE);

check('main.js has applyIgnoreMouseEvents helper',
  mainSrc.includes('function applyIgnoreMouseEvents('));
check('main.js dedupes identical calls via ignoreMouseState',
  mainSrc.includes('ignoreMouseState.ignore === nextIgnore') &&
  mainSrc.includes('ignoreMouseState.forward === nextForward'));
check('main.js calls setIgnoreMouseEvents exactly twice (true/false)',
  realCalls === 2, 'found ' + realCalls);
check('both calls live inside applyIgnoreMouseEvents',
  callsInsideHelper === 2, 'found ' + callsInsideHelper);
check('toggleCollapse resets ignore on expand',
  mainSrc.indexOf('if (!collapsed) resetIgnoreMouseEvents();') !== -1 &&
  mainSrc.indexOf('if (!collapsed) resetIgnoreMouseEvents();') >
    mainSrc.indexOf('function toggleCollapse()'));
check('IPC handler forces interactive when not collapsed',
  mainSrc.indexOf("ipcMain.on('overlay:set-ignore-mouse'") !== -1 &&
  mainSrc.indexOf('if (!collapsed) {') > mainSrc.indexOf("ipcMain.on('overlay:set-ignore-mouse'") &&
  mainSrc.indexOf('resetIgnoreMouseEvents();', mainSrc.indexOf("ipcMain.on('overlay:set-ignore-mouse'")) !== -1);
check('IPC handler keeps interactive while dragging header',
  mainSrc.indexOf('data.dragging === true') > mainSrc.indexOf("ipcMain.on('overlay:set-ignore-mouse'") &&
  mainSrc.indexOf('applyIgnoreMouseEvents(false, false);', mainSrc.indexOf('data.dragging === true')) !== -1);
check('window show/hide/focus handlers reset ignore',
  mainSrc.includes("mainWindow.on('show'") &&
  mainSrc.includes("mainWindow.on('hide'") &&
  mainSrc.includes("mainWindow.on('focus'"));
check('COLLAPSED_HEIGHT untouched (46)',
  mainSrc.includes('const COLLAPSED_HEIGHT = 46;'));
check('no overlay CSS / min-height change (MIN_OVERLAY_HEIGHT still 400)',
  mainSrc.includes('const MIN_OVERLAY_HEIGHT = 400;'));

/* ---------- 3. renderer ---------- */
check('renderer installs tracker from bindUi',
  appSrc.includes('function bindUi() {') &&
  appSrc.indexOf('bindCollapsedClickThrough();', appSrc.indexOf('function bindUi() {')) !== -1);
check('renderer hit-tests .overlay-header via getBoundingClientRect',
  appSrc.includes('function headerContainsPoint(clientX, clientY)') &&
  appSrc.includes('getBoundingClientRect()'));
check('renderer uses passive listeners for mousemove/mouseleave',
  appSrc.includes('document.addEventListener("mousemove"') &&
  appSrc.includes('{ passive: true }'));
check('renderer tracks drag (mousedown -> mouseup)',
  appSrc.includes('ignoreMouse.dragging = true;') &&
  appSrc.includes('document.addEventListener("mouseup", endDrag'));
check('applyCollapsed sets ignore=false when expanded and true when collapsed',
  appSrc.indexOf('if (!isCollapsed) {', appSrc.indexOf('function applyCollapsed')) !== -1 &&
  appSrc.indexOf('chatApiIgnore(true, { forward: true });', appSrc.indexOf('function applyCollapsed')) !== -1);

/* ---------- 4. прогон hit-test логики из app.js ---------- */
const fnBody = appSrc.slice(
  appSrc.indexOf('const ignoreMouse = {'),
  appSrc.indexOf('function bindCollapsedClickThrough()')
);
const calls = [];
const fakeHeader = { left: 10, top: 4, right: 394, bottom: 42, width: 384, height: 38 };
const documentStub = {
  querySelector: (sel) => (sel === '.overlay-header'
    ? { getBoundingClientRect: () => fakeHeader }
    : null)
};
const windowStub = { chatAPI: { setIgnoreMouseEvents: (ignore, options) => calls.push({ ignore, options }) } };
const stateStub = { collapsed: true };

const factory = new Function(
  'document', 'window', 'state',
  fnBody + '\nreturn { syncCollapsedHitTest, ignoreMouse, chatApiIgnore };'
);
const api = factory(documentStub, windowStub, stateStub);

api.syncCollapsedHitTest(200, 20);
check('collapsed: cursor over header => ignore=false',
  calls.length === 1 && calls[0].ignore === false, JSON.stringify(calls));

api.syncCollapsedHitTest(210, 22);
check('collapsed: repeated move over header => no duplicate IPC',
  calls.length === 1, JSON.stringify(calls));

api.syncCollapsedHitTest(200, 60);
check('collapsed: cursor below header => ignore=true forward=true',
  calls.length === 2 && calls[1].ignore === true && calls[1].options.forward === true,
  JSON.stringify(calls));

api.syncCollapsedHitTest(-5, 60);
check('collapsed: cursor left of header => click-through stays on',
  calls[calls.length - 1].ignore === true, JSON.stringify(calls));

api.ignoreMouse.dragging = true;
api.chatApiIgnore(false, { dragging: true });
api.syncCollapsedHitTest(200, 60);
check('dragging: ignore stays off while button is held',
  calls[calls.length - 1].ignore === false, JSON.stringify(calls));

api.ignoreMouse.dragging = false;
api.syncCollapsedHitTest(200, 60);
check('after mouseup: click-through restored',
  calls[calls.length - 1].ignore === true && calls[calls.length - 1].options.forward === true);

stateStub.collapsed = false;
api.syncCollapsedHitTest(200, 60);
check('expanded: ignore=false regardless of cursor',
  calls[calls.length - 1].ignore === false, JSON.stringify(calls));

if (failures) { console.error('[click-through] FAILURES:', failures); process.exit(1); }
console.log('[click-through] ALL TESTS PASSED');
