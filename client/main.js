'use strict';

const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  screen,
  desktopCapturer,
  shell,
} = require('electron');
const { startLogWatcher, shouldRestoreOverlay } = require('./logWatcher');
const { startWindowTracker } = require('./windowTracker');
const { MIN_WIDTH: MIN_GAME_WIDTH, MIN_HEIGHT: MIN_GAME_HEIGHT } = require('./winRules');
const { SERVER_URL } = require('./config');
const tradeScanner = require('./tradeScanner');
const { createIconIndexClient } = require('./iconIndexClient');
const updater = require('./updater');
const autostart = require('./autostart');

const ADOPT_ME_PLACE_ID = '920587237';
// 0.9.13: официальные плейсы Adopt Me! (universeId 383310974) — основной
// остров, Trading Hub и Trading Hub v2. Телепорт внутри игры меняет placeId,
// поэтому видимость оверлея считается по белому списку, а не по одному id.
// Тот же список живёт в joinLink.ADOPT_ME_PLACE_IDS (сервер + рендер).
const ADOPT_ME_PLACES = Object.freeze([
  '920587237',
  '101395111990323',
  '132388544979740'
]);
function isAdoptMePlaceId(value) {
  return ADOPT_ME_PLACES.indexOf(String(value == null ? '' : value).trim()) !== -1;
}
// 0.9.35: 380 -> 404. Шапка держит «Voxly vX.Y.Z | Сервер: 12 | Онлайн: 148» и три
// кнопки (.holo-actions); при 380 px и двузначных счётчиках строка уезжала под
// кнопки (−33 px на 380, −53 px на минимальной ширине 360). +24 px дают 8-10 px
// чистого зазора до «Магазина» (проверка: node tools/overlay-geometry-check.js).
const OVERLAY_WIDTH = 404;
// 0.9.32: 350 -> 374. Нижний футер с Discord (.overlay-footer, 24 px:
// height 24 при padding 0 8px 4px) стоит в потоке под полем ввода, поэтому
// вкладка «Текущий сервер» выросла ровно на его высоту.
const OVERLAY_HEIGHT = 374;
// WFL needs the full 9-slot columns without scrolling: 350 -> 425 (0.7.4).
// 0.8.6: +22 px for the Value Mode row (Frost | Ride Pot | Baseless) -> 447.
// 0.9.26: 447 -> 512. Строки стали выше 22 px (иконка 14 px + бейджи), и при
// 447 px 7-я строка налезала на «Спросить в трейд-чате», а 8–9-я уходили за
// край. 512 px = шапка 38 + вкладки 32 + тулбар/hint/toolbar-mode/verdict +
// 9 × 26 px списка в обеих колонках + «+ Добавить» + нижняя панель.
// 0.9.27: 512 -> 562 (+50 px сверх места, освобождённого удалённой мета-плашкой).
// 0.9.28: 562 -> 526. Карточка .wfl-chip снова 22 px (9 × 22 + 8 × 1 = 206 px),
// поэтому список стал на 36 px ниже (было 242 px при 26 px-строках). Окно
// уменьшено на те же 36 px: под кнопкой «+ Добавить» (26 px + 6 px отступ)
// сохраняется тот же запас, что и в 0.9.27.
// Требование: все 9 карточек .wfl-chip (по 22 px + зазоры) и «+ Добавить»
// помещаются целиком, а нижняя кнопка «Спросить в трейд-чате» не перекрывает
// 9-ю карточку (chips[8].bottom < footer.top, footer.bottom <= innerHeight).
//
// 0.9.29: 526 -> 532. Пиксельный бюджет WFL-вкладки по CSS:
//   шапка 38 + табы 32 + панель padding 12 (6+6) + тулбар 20 + режим 22
//   + вердикт 42 + нижняя кнопка 28 + 7 зазоров по 6 px (42)
//   + колонка: padding 8 + шапка 13 + зазор 4 + список 206 + зазор 4 + «+» 26
//   = 501 px. Запас до 526 был всего 25 px, а динамическая плашка о чёрной
//   теме (0.9.29) занимает ещё ~30 px — нижние «+ Добавить» обрезались.
//   Теперь база 532 px, а пока плашка видна, окно дополнительно растёт на
//   WFL_HINT_HEIGHT, поэтому кнопки видны целиком в обоих состояниях.
// 0.9.31: 532 -> 508. Пересчёт бюджета вкладки WFL:
//   рамка 2 + шапка 38 + табы 32 + панель padding 12 (6+6) + тулбар 20
//   + режим 22 + вердикт 42 + нижняя кнопка 28 + 7 зазоров по 6 px (42)
//   + колонка: padding 8 + рамка 2 + шапка 13 + зазор 4 + список 206
//   + зазор 4 + «+» 26 + margin-top 6  = 507 px. База 508 даёт зазор
//   ~7 px до «Спросить в трейд-чате» вместо прежней пустой полосы ~25 px.
// 0.9.32: 508 -> 532. Под панелью WFL появился нижний футер с Discord
//   (.overlay-footer, 24 px) — он в потоке, поэтому бюджет стал 507 + 24 = 531,
//   а база 532 сохраняет прежний компактный зазор 1-8 px до футера.
const WFL_OVERLAY_HEIGHT = 532;
// 0.9.29: высота динамической плашки «выберите чёрный цвет» (две строки 9 px
// при padding 4+4 и рамке 1+1). Запрашивается только пока плашка видна.
const WFL_HINT_HEIGHT = 30;
// 0.9.19: «Общий Трейд-чат» просит 510 px — панель фильтра, «Охота за петом»
// и строка чипов AMVGG. Только эта вкладка; server/wfl остаются компактными.
// 0.9.32: 510 -> 534 — плюс 24 px нижнего футера с Discord.
const TRADE_OVERLAY_HEIGHT = 534;
// Ручная высота: пользователь может растянуть окно (min 400, max 850).
const MIN_OVERLAY_HEIGHT = 400;
const MAX_OVERLAY_HEIGHT = 850;
// 0.9.35: 360 -> 384 — минимум тоже должен вмещать двузначные счётчики.
const MIN_OVERLAY_WIDTH = 384;
const OFFSET_X = 14;
const OFFSET_Y = 62;
const COLLAPSED_HEIGHT = 46;
// 0.9.36: константа оставлена для обратной совместимости тестов/публикаций,
// но высота окна от неё больше не зависит (плашка обновления удалена).
const UPDATE_BANNER_HEIGHT = 29;
const TRACK_INTERVAL_MS = 25;
const POSITION_EPSILON = 2;
const UPDATE_CHECK_DELAY_MS = 3000;
const UPDATE_CHECK_TIMEOUT_MS = 15000;
const UPDATE_POLL_INTERVAL_MS = 30 * 60 * 1000;
const UPDATE_QUIT_DELAY_MS = 400;
const IGNORE_FOCUS_FOR_TESTS = process.env.ROBLOX_CHAT_IGNORE_FOCUS === '1';
// 0.8.7: продакшен-сборка по умолчанию закрыта от инспектора. Флаг
// ROBLOX_CHAT_DEVTOOLS=1 оставляет инструменты разработчика даже в упаковке.
const DEVTOOLS_ALLOWED = process.env.ROBLOX_CHAT_DEVTOOLS === '1';

const BLOCKED_KEY_CODES = new Set([
  'F12',
  'Ctrl+Shift+I',
  'Ctrl+Shift+J',
  'Ctrl+Shift+C',
  'Ctrl+U',
]);
let mainWindow = null;
// 0.9.46: отдельное центрированное окно «Магазин Voxly» (singleton).
let shopWindow = null;
// Последний известный снимок для нового окна магазина (обновляется из рендера).
let shopSnapshot = { trader: null, referral: null };
// Auth активной сокет-сессии рендера (нужен, чтобы магазин подключался тем же
// HWID/ником, что и оверлей, и не открывал «второго» игрока на сервере).
let activeAuth = null;
let tray = null;
let autostartEnabled = false;
let logWatcher = null;
let windowTracker = null;
let iconClient = null;

let logState = null;
let robloxState = { found: false };
let overlayVisible = false;
// 0.9.33: авто-сворачивание в трей. true — оверлей спрятал САМ main из-за
// свёрнутого окна Roblox (IsIconic). Ручное скрытие пользователем этот флаг не
// ставит, поэтому разворот игры не «воскресит» оверлей, который закрыли руками.
let hiddenByRobloxMinimize = false;
let overlayAllowed = false;
let collapsed = false;
let wflExpanded = false;
// 0.9.19: активна вкладка «Общий Трейд-чат» (renderer сообщает через
// set-window-height). От неё зависит базовая высота окна.
let tradeExpanded = false;
// Высота, которую пользователь выставил вручную (drag края окна).
// null = авто-режим; сбрасывается при возврате к автоподбору.
let customOverlayHeight = null;
// true, пока main сам меняет размер окна (иначе 'resize' счёл бы это ручным).
let resizingProgrammatically = false;
// 0.9.45: click-through свёрнутого оверлея. Рендер на каждый mousemove присылает
// только «курсор над шапкой / не над шапкой»; main держит последнее применённое
// состояние, чтобы не вызывать setIgnoreMouseEvents на каждое движение мыши.
// collapsed=false всегда сбрасывает ignore в false.
let ignoreMouseState = { ignore: false, forward: false };
// 0.9.45: пока пользователь тянет окно за шапку (mousedown без mouseup),
// click-through не включается — иначе drag теряет удержание курсора.

let updateBannerVisible = false;
// 0.9.29: плашка о цвете темы видна только когда сканер вернул PANEL_NOT_GRAY.
// Пока видна — окно WFL-вкладки выше на WFL_HINT_HEIGHT.
let wflThemeHintVisible = false;

let updateInfo = null;
let updateInFlight = false;
let updateTimer = null;
let updatePollTimer = null;

function send(e, t) {
  mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.send(e, t);
}

/* ===== 0.9.46: окно Магазина ==============================================
   Отдельный BrowserWindow 760×540 по центру активного экрана, тот же уровень
   «поверх игры», что и оверлей. Singleton: повторный клик по #btnShop только
   фокусирует. Геометрия основного окна (384 px) не меняется. */

const SHOP_WIDTH = 760;
// 0.9.49: 4 карточки «Подписки TRADER» + 3 аддона + футер = 652 px контента.
// 678 даёт окну запас 26 px (масштаб 100% — без скролла); при DPI 125–150%
// .shop-body скроллится внутри, окно в workArea уменьшается автоматически.
const SHOP_HEIGHT = 678;
// Запас под панель задач / DPI: окно всегда влезает в workArea.
const SHOP_MIN_MARGIN = 24;

function sendToShop(channel, payload) {
  if (shopWindow && !shopWindow.isDestroyed()) shopWindow.webContents.send(channel, payload);
}

function resolveShopBounds(screenModule, display) {
  const target = display || screenModule.getPrimaryDisplay();
  const work = target.workAreaSize || { width: 1280, height: 720 };
  const width = Math.min(SHOP_WIDTH, Math.max(320, work.width - SHOP_MIN_MARGIN));
  const height = Math.min(SHOP_HEIGHT, Math.max(320, work.height - SHOP_MIN_MARGIN));
  const origin = target.workArea || { x: 0, y: 0, width: work.width, height: work.height };
  const x = Math.round(origin.x + (origin.width - width) / 2);
  const y = Math.round(origin.y + (origin.height - height) / 2);
  return { x, y, width, height };
}

function notifyShopState(open) {
  send('shop:window-state', { open: open === true });
}

function createShopWindow() {
  const { screen } = require('electron');
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  const bounds = resolveShopBounds(screen, display);
  const locked = isDevToolsLocked(app.isPackaged, DEVTOOLS_ALLOWED);

  shopWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: hardenWebPreferences(
      {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      },
      locked
    )
  });

  shopTopMost = true;
  shopWindow.setMenuBarVisibility(false);
  shopWindow.setAlwaysOnTop(true, 'screen-saver');
  shopWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  shopWindow.loadFile(path.join(__dirname, 'renderer', 'shop.html'));

  shopWindow.once('ready-to-show', () => {
    if (!shopWindow || shopWindow.isDestroyed()) return;
    shopWindow.show();
    shopWindow.focus();
    notifyShopState(true);
  });

  shopWindow.on('blur', () => {
    if (!shopWindow || shopWindow.isDestroyed()) return;
    // Магазин живёт поверх игры; по фокусу не закрываем — только при клике по
    // крестику / Esc. Раньше скрытие по blur ломало ввод кода.
  });

  shopWindow.on('closed', () => {
    shopWindow = null;
    notifyShopState(false);
  });

  return shopWindow;
}

function closeShopWindow() {
  if (!shopWindow || shopWindow.isDestroyed()) {
    shopWindow = null;
    notifyShopState(false);
    return;
  }
  shopWindow.close();
  shopWindow = null;
  notifyShopState(false);
}

/* 0.9.50: умный фокус Магазина.
   Раньше shopWindow висел всегда поверх (screen-saver) и лез в браузер.
   Правила (пересчёт по каждому апдейту трекера окна Roblox):
     - Roblox свёрнут или не найден → Магазин закрывается (как по крестику);
     - Roblox не в фокусе и фокус ОС ушёл в чужое окно (браузер, Discord)
       → setAlwaysOnTop(false): Магазин остаётся открыт, но уходит на задний план;
     - фокус вернулся в Roblox или в окна Voxly (оверлей/Магазин)
       → setAlwaysOnTop(true, 'screen-saver');
     - состояния трекера нет → показываем (прежнее поведение, безопасный дефолт). */
let shopTopMost = true;

function isVoxlyForeground(fgPid) {
  const pid = Number(fgPid) || 0;
  if (!pid) return true; // неизвестно — не прячем окно зря
  const electronPid = process.pid;
  return pid === electronPid;
}

function applyShopFocus(focus) {
  if (!shopWindow || shopWindow.isDestroyed()) {
    shopTopMost = true;
    return;
  }
  const robloxFound = focus && focus.found === true;
  const minimized = focus && focus.minimized === true;
  if (!robloxFound || minimized) {
    closeShopWindow();
    return;
  }
  // Трекер присылает focused/foregroundPid; если данных нет — оставляем поверх.
  const hasFocusInfo = focus && (typeof focus.focused === 'boolean' || typeof focus.foregroundPid === 'number');
  if (!hasFocusInfo) return;
  const robloxFocused = focus.focused === true;
  const voxlyFocused = isVoxlyForeground(focus.foregroundPid);
  const shouldStayTop = robloxFocused || voxlyFocused;
  if (shouldStayTop === shopTopMost) return;
  shopTopMost = shouldStayTop;
  try {
    if (shouldStayTop) {
      shopWindow.setAlwaysOnTop(true, 'screen-saver');
      shopWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } else {
      shopWindow.setAlwaysOnTop(false);
    }
  } catch (err) {
    console.error('[shop:focus]', err.message);
  }
}

function toggleShopWindow() {
  if (shopWindow && !shopWindow.isDestroyed()) {
    closeShopWindow();
    return;
  }
  createShopWindow();
}
function isDevToolsLocked(e, t) {
  return e === !0 && t !== !0;
}
function isBlockedDevtoolsShortcut(e) {
  if (!e || typeof e != 'object') return !1;
  if (String(e.key || '') === 'F12' || String(e.code || '') === 'F12') return !0;
  if (!(e.control === !0 || e.meta === !0) || e.alt === !0) return !1;
  const o = e.shift === !0,
    s = String(e.key || '').toLowerCase(),
    r = String(e.code || ''),
    i = /^[a-z]$/.test(s) ? s : r.startsWith('Key') ? r.slice(3).toLowerCase() : '';
  return !!((o && (i === 'i' || i === 'j' || i === 'c')) || (!o && i === 'u'));
}
function applyBrowserHardening(e, { enabled: t } = {}) {
  if (!e || (typeof e.isDestroyed == 'function' && e.isDestroyed())) return null;
  const o = e.webContents;
  return !o || t !== !0
    ? null
    : (o.on('before-input-event', (s, r) => {
        isBlockedDevtoolsShortcut(r) && s.preventDefault();
      }),
      o.on('devtools-opened', () => {
        o.closeDevTools();
      }),
      o.setWindowOpenHandler(() => ({
        action: 'deny',
      })),
      o.on('will-navigate', (s, r) => {
        const i = o.getURL();
        r !== i && s.preventDefault();
      }),
      o.on('context-menu', (s) => {
        s && typeof s.preventDefault == 'function' && s.preventDefault();
      }),
      {
        enabled: !0,
        blockedKeys: [...BLOCKED_KEY_CODES],
      });
}
function hardenWebPreferences(e, t) {
  return t
    ? {
        ...e,
        devTools: !1,
      }
    : e;
}
function resolveInstallTarget() {
  return updater.resolveInstallTarget({ env: process.env, execPath: process.execPath });
}
function canSelfInstall() {
  return app.isPackaged && resolveInstallTarget().ok;
}
function getUpdateState() {
  return {
    available: !!updateInfo,
    version: updateInfo ? updateInfo.version : null,
    size: updateInfo ? updateInfo.size : 0,
    notes: updateInfo ? updateInfo.notes : '',
  };
}
async function checkForUpdates() {
  // 0.9.48: во время скачивания фоновый поллинг не перезаписывает updateInfo,
  // но и не блокирует проверку навсегда (раньше здесь возвращался кэш, и
  // после смены релиза клиент жил со старым снимком).
  if (updateInFlight) return getUpdateState();
  const e = await updater.checkForUpdate({
    serverUrl: SERVER_URL,
    currentVersion: app.getVersion(),
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
  });
  return e.ok
    ? e.available
      ? ((updateInfo = {
          version: e.version,
          downloadUrl: e.downloadUrl,
          size: e.size,
          sha256: e.sha256 || null,
          notes: e.notes,
          fileName: e.fileName,
        }),
        console.log(`[updater] доступна версия ${e.version} (текущая ${app.getVersion()})`),
        send('update_available', {
          version: e.version,
          size: e.size,
          notes: e.notes,
        }),
        getUpdateState())
      : ((updateInfo = null), getUpdateState())
    : (console.error('[updater] проверка не удалась:', e.reason), getUpdateState());
}
/**
 * 0.9.48: манифест ПЕРЕД скачиванием.
 *
 * Причина бага: installUpdate() брал downloadUrl/size/sha256 из снимка,
 * сделанного checkForUpdates(). Между проверкой и кликом по «Обновить»
 * сервер мог выпустить следующий релиз и перезаписать
 * server/updates/Voxly-Overlay.exe — тогда свежий файл не совпадал с
 * закэшированным sha256, verify падал с HASH_MISMATCH и кнопка уходила в
 * «Повторить» навсегда (снимок так и оставался старым). Теперь каждый заход
 * заново спрашивает /api/version и качает ровно то, что сервер отдаёт сейчас.
 * Возвращает { ok, code, reason } либо обновлённый updateInfo.
 */
async function refreshUpdateInfoBeforeDownload() {
  const result = await updater.checkForUpdate({
    serverUrl: SERVER_URL,
    currentVersion: app.getVersion(),
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
  });
  if (!result.ok) {
    console.error(`[updater] не удалось перепроверить обновление (${result.code}): ${result.reason}`);
    return { ok: !1, code: result.code || 'CHECK_FAILED', reason: result.reason || 'Не удалось проверить обновление.' };
  }
  if (!result.available) {
    // Сервер обогнал сам себя: то, что предлагали, уже не новее нас.
    updateInfo = null;
    return { ok: !1, code: 'UP_TO_DATE', reason: 'Обновление больше не требуется — вы на актуальной версии.' };
  }
  if (!result.downloadUrl) {
    return { ok: !1, code: 'NO_DOWNLOAD', reason: `Версия ${result.version} опубликована без файла обновления.` };
  }
  const previous = updateInfo;
  updateInfo = {
    version: result.version,
    downloadUrl: result.downloadUrl,
    size: result.size,
    sha256: result.sha256 || null,
    notes: result.notes,
    fileName: result.fileName,
  };
  if (!previous || previous.version !== updateInfo.version || previous.sha256 !== updateInfo.sha256) {
    console.log(
      `[updater] манифест обновлён перед скачиванием: ${previous ? previous.version : '—'} -> ${updateInfo.version} (${String(updateInfo.sha256 || 'без sha256').slice(0, 12)}…)`,
    );
    send('update_available', { version: updateInfo.version, size: updateInfo.size, notes: updateInfo.notes });
  }
  return { ok: !0 };
}

/** Число повторов при HASH_MISMATCH/SIZE_MISMATCH: сервер мог обновиться на лету. */
const UPDATE_DOWNLOAD_ATTEMPTS = 2;

async function installUpdate() {
  if (!updateInfo)
    return {
      ok: !1,
      code: 'NO_UPDATE',
      reason: 'Обновление не найдено.',
    };
  if (updateInFlight)
    return {
      ok: !1,
      code: 'BUSY',
      reason: 'Обновление уже загружается.',
    };
  updateInFlight = !0;
  try {
    let lastFailure = null;
    for (let attempt = 1; attempt <= UPDATE_DOWNLOAD_ATTEMPTS; attempt += 1) {
      // Свежий манифест на каждой попытке — прыжок через любое число версий
      // и смена релиза «на лету» лечатся именно здесь.
      const refreshed = await refreshUpdateInfoBeforeDownload();
      if (!refreshed.ok) {
        return {
          ok: !1,
          code: refreshed.code,
          reason: refreshed.reason,
        };
      }
      const result = await downloadAndInstallOnce();
      if (result.ok) return result;
      lastFailure = result;
      const retryable = result.code === 'HASH_MISMATCH' || result.code === 'SIZE_MISMATCH' || result.code === 'HTTP_404';
      if (!retryable || attempt === UPDATE_DOWNLOAD_ATTEMPTS) return result;
      console.error(
        `[updater] попытка ${attempt}/${UPDATE_DOWNLOAD_ATTEMPTS} не удалась (${result.code}): ${result.reason} — перезапрашиваю манифест и качаю заново.`,
      );
      send('update_progress', { version: updateInfo ? updateInfo.version : '', percent: 0 });
    }
    return lastFailure || { ok: !1, code: 'DOWNLOAD_FAILED', reason: 'Не удалось скачать обновление.' };
  } finally {
    updateInFlight = !1;
  }
}

/**
 * Одна полная попытка: скачать по updateInfo, проверить PE/размер/sha256 и
 * запустить .bat подмены. Возвращает { ok } либо { ok:!1, code, reason }.
 */
async function downloadAndInstallOnce() {
  const e = updateInfo.version;
  try {
    // 0.9.48: свежая папка под каждую попытку — старая (с .part/.old от
    // отклонённого файла) удаляется ниже, чтобы .bat подмены не путался.
    const t = updater.prepareDownloadDir();
    const o = updater.normalizeUpdateFileName(updateInfo.fileName || updater.defaultFileName());
    const s = path.join(t, path.basename(o));
    send('update_progress', {
      version: e,
      percent: 0,
    });
    const r = await updater.downloadUpdate({
      serverUrl: SERVER_URL,
      downloadUrl: updateInfo.downloadUrl,
      destPath: s,
      expectedSize: updateInfo.size,
      expectedSha256: updateInfo.sha256,
      onProgress: (w) =>
        send('update_progress', {
          version: e,
          percent: w,
        }),
    });
    if (!r.ok) {
      updater.removeFileQuietly(s);
      try {
        fs.rmSync(t, {
          recursive: !0,
          force: !0,
        });
      } catch {}
      return (
        console.error(`[updater] обновление отклонено (${r.code}): ${r.reason}`),
        send('update_error', {
          version: e,
          reason: r.reason,
          code: r.code || null,
        }),
        r
      );
    }
    console.log(
      `[updater] скачано ${r.size} байт (sha256 ${r.sha256 ? r.sha256.slice(0, 12) + '…' : 'не задан'}): ${r.path}`,
    );
    const i = await updater.verifyDownloadedFile(r.path, updateInfo.sha256);
    if (!i.ok) {
      updater.removeFileQuietly(r.path);
      try {
        fs.rmSync(t, {
          recursive: !0,
          force: !0,
        });
      } catch {}
      return (
        console.error(`[updater] проверка целостности не пройдена: ${i.reason}`),
        send('update_error', {
          version: e,
          reason: i.reason,
          code: i.code || null,
        }),
        i
      );
    }
    // 0.9.42: раньше любая неудача здесь уходила в тихий `fallback` —
    // файл скачивался, папка открывалась, версия оставалась старой, и
    // пользователь видел «Готово». Теперь причина называется вслух, а
    // замена выполняется по пути, который выбрал resolveInstallTarget()
    // (portable-лаунчер ИЛИ сам .exe вне временной папки).
    const installTarget = resolveInstallTarget();
    if (!installTarget.ok) {
      updater.removeFileQuietly(r.path);
      try {
        fs.rmSync(t, {
          recursive: !0,
          force: !0,
        });
      } catch {}
      const fail = {
        ok: !1,
        code: installTarget.code,
        reason: installTarget.reason,
      };
      console.error(`[updater] самоустановка невозможна (${fail.code}): ${fail.reason}`);
      return (
        send('update_error', {
          version: e,
          reason: fail.reason,
          code: fail.code,
        }),
        fail
      );
    }
    const f = updater.launchUpdateScript({
      downloadedPath: r.path,
      targetPath: installTarget.targetPath,
      pid: process.pid,
      // 0.9.42: добивать по имени процесса можно только когда целью является
      // собственный .exe (распакованная/копийная сборка). Для portable-лаунчера
      // имя лаунчера не совпадает с именем дочернего процесса — `/T` довольно.
      imageKill: installTarget.mode === 'exec',
    });
    return f.ok
      ? (console.log(
          `[updater] установка через ${f.scriptPath} (скрытая обёртка ${f.vbsPath}), цель ${installTarget.mode}: ${installTarget.targetPath}`,
        ),
        send('update_progress', {
          version: e,
          percent: 100,
          message: 'Установка обновления и перезапуск...',
        }),
        setTimeout(() => app.quit(), UPDATE_QUIT_DELAY_MS),
        {
          ok: !0,
          restarting: !0,
          version: e,
        })
      : (send('update_error', {
          version: e,
          reason: f.reason,
        }),
        f);
  } catch (t) {
    console.error('[updater] установка не удалась:', t);
    const o = `Ошибка обновления: ${t.message}`;
    return (
      send('update_error', {
        version: e,
        reason: o,
      }),
      {
        ok: !1,
        code: 'UPDATE_FAILED',
        reason: o,
      }
    );
  }
}
function isAdoptMeActive() {
  return !!(
    logState &&
    logState.inGame === !0 &&
    isAdoptMePlaceId(logState.placeId) &&
    logState.jobId
  );
}
function isRobloxReady() {
  const e = robloxState;
  return !!(
    e &&
    e.found &&
    e.visible &&
    !e.minimized &&
    Number(e.width) >= MIN_GAME_WIDTH &&
    Number(e.height) >= MIN_GAME_HEIGHT
  );
}
// 0.9.36: плашки обновления в потоке больше нет (кнопка живёт в футере),
// поэтому высота окна от обновлений не зависит. Поле banner в IPC оставлено
// для совместимости рендера со старым main и игнорируется.
function autoOverlayHeight() {
  if (wflExpanded) {
    return WFL_OVERLAY_HEIGHT + (wflThemeHintVisible ? WFL_HINT_HEIGHT : 0);
  }
  if (tradeExpanded) return TRADE_OVERLAY_HEIGHT;
  return OVERLAY_HEIGHT;
}
function clampOverlayHeight(value) {
  const n = Math.round(Number(value) || 0);
  if (!n) return autoOverlayHeight();
  return Math.min(MAX_OVERLAY_HEIGHT, Math.max(MIN_OVERLAY_HEIGHT, n));
}
function overlayHeight() {
  if (collapsed) return COLLAPSED_HEIGHT;
  // 0.9.19: ручная высота главнее автоподбора, пока пользователь сам её не
  // сбросит (свернёт окно или переключится на WFL — тот требует свои 447+).
  if (customOverlayHeight && !wflExpanded) return clampOverlayHeight(customOverlayHeight);
  return autoOverlayHeight();
}
function getRobloxClientDipPoint() {
  if (!isRobloxReady()) return null;
  const e = {
    x: Number(robloxState.left),
    y: Number(robloxState.top),
  };
  return typeof screen.screenToDipPoint == 'function' ? screen.screenToDipPoint(e) : e;
}
const MAX_CAPTURE_WIDTH = 1600;
// 0.9.27: desktopCapturer.getSources() перебирает все дисплеи на каждый захват,
// поэтому выбор «дисплей Roblox → источник экрана» кэшируется: повторный поиск
// по display_id выполняется только при смене дисплея или истечении TTL.
const CAPTURE_SOURCE_TTL_MS = 10 * 60 * 1000;
let captureSourceCache = { displayId: null, sourceId: null, at: 0 };

function resetCaptureSourceCache() {
  captureSourceCache = { displayId: null, sourceId: null, at: 0 };
}

// Возвращает source текущего снимка экрана. Кэшируется только выбор displayId →
// source.id: миниатюра обязана быть свежей на каждом захвате, поэтому
// getSources() вызывается всегда, но переиспользуется известный source.id
// (без повторного поиска по display_id) и не сбрасывается состояние кэша.
async function captureDisplaySource(display, thumbSize) {
  const displayId = String(display.id);
  const query = { types: ['screen'], thumbnailSize: thumbSize, fetchWindowIcons: !1 };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const list = await desktopCapturer.getSources(query);
      if (!list || !list.length) return null;
      const cachedId = captureSourceCache.sourceId;
      const cachedFresh =
        cachedId &&
        captureSourceCache.displayId === displayId &&
        Date.now() - captureSourceCache.at < CAPTURE_SOURCE_TTL_MS;
      let src = cachedFresh ? list.find((s) => s.id === cachedId) : null;
      if (!src) src = list.find((s) => String(s.display_id) === displayId);
      if (!src) src = list[0];
      // Кэш запоминает выбор displayId → source.id только при смене дисплея:
      // раньше не «протухаем», иначе теряется весь смысл кэша.
      if (!cachedFresh || cachedId !== src.id) {
        captureSourceCache = {
          displayId,
          sourceId: src.id,
          at: cachedFresh ? captureSourceCache.at : Date.now(),
        };
      }
      return src;
    } catch (err) {
      resetCaptureSourceCache();
    }
  }
  return null;
}
function imageToRgbBitmap(e) {
  const t = e.getSize(),
    o = e.toBitmap(),
    s = new Uint8Array(t.width * t.height * 3);
  for (let r = 0, i = 0; r < s.length; r += 3, i += 4)
    ((s[r] = o[i + 2]), (s[r + 1] = o[i + 1]), (s[r + 2] = o[i]));
  return {
    width: t.width,
    height: t.height,
    data: s,
  };
}
async function captureRobloxClient() {
  if (!isRobloxReady())
    return {
      ok: !1,
      code: 'NO_ROBLOX',
      reason: 'Окно Roblox не найдено или свёрнуто.',
    };
  const e = screen.getDisplayNearestPoint({
      x: Math.round(Number(robloxState.left) || 0),
      y: Math.round(Number(robloxState.top) || 0),
    }),
    t = Number(e.scaleFactor) || 1,
    o = Math.max(1, Math.round(e.bounds.width * t)),
    s = Math.max(1, Math.round(e.bounds.height * t)),
    r = await captureDisplaySource(e, {
      width: o,
      height: s,
    });
  if (!r)
    return {
      ok: !1,
      code: 'NO_SCREEN_SOURCE',
      reason: 'Не удалось захватить экран.',
    };
  const f = r.thumbnail;
  if (!f || f.isEmpty())
    return {
      ok: !1,
      code: 'EMPTY_CAPTURE',
      reason: 'Пустой снимок экрана.',
    };
  const w = f.getSize(),
    _e = Number(robloxState.left) - Math.round(e.bounds.x * t),
    Ae = Number(robloxState.top) - Math.round(e.bounds.y * t),
    se = w.width / o,
    ae = w.height / s,
    y = {
      x: Math.max(0, Math.round(_e * se)),
      y: Math.max(0, Math.round(Ae * ae)),
      width: Math.round(Number(robloxState.width) * se),
      height: Math.round(Number(robloxState.height) * ae),
    };
  if (
    ((y.width = Math.min(y.width, w.width - y.x)),
    (y.height = Math.min(y.height, w.height - y.y)),
    y.width < 120 || y.height < 120)
  )
    return {
      ok: !1,
      code: 'BAD_CROP',
      reason: 'Клиентская область Roblox вне экрана.',
    };
  let E = f.crop(y);
  const V = E.getSize();
  if (V.width > MAX_CAPTURE_WIDTH) {
    const I = MAX_CAPTURE_WIDTH / V.width;
    E = E.resize({
      width: MAX_CAPTURE_WIDTH,
      height: Math.max(1, Math.round(V.height * I)),
      quality: 'good',
    });
  }
  if (process.env.ROBLOX_CHAT_SCAN_DEBUG === '1')
    try {
      fs.writeFileSync(path.join(app.getPath('userData'), 'scan-debug.png'), E.toPNG());
    } catch (I) {
      console.error('[scan:debug]', I.message);
    }
  const $ = imageToRgbBitmap(E);
  return {
    ok: !0,
    bitmap: $,
    width: $.width,
    height: $.height,
  };
}
function computeOverlayPosition() {
  const e = getRobloxClientDipPoint();
  if (!e) return null;
  const t = Math.round(e.x) + OFFSET_X,
    o = Math.round(e.y) + OFFSET_Y,
    r = screen.getDisplayNearestPoint({
      x: Math.round(e.x),
      y: Math.round(e.y),
    }).workArea,
    i = Math.max(r.x, r.x + r.width - OVERLAY_WIDTH),
    f = Math.max(r.y, r.y + r.height - overlayHeight());
  return {
    x: Math.min(Math.max(t, r.x), i),
    y: Math.min(Math.max(o, r.y), f),
  };
}
function setOverlayBounds(next) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  resizingProgrammatically = true;
  try {
    mainWindow.setBounds(next, !1);
  } finally {
    resizingProgrammatically = false;
  }
}
function setOverlayPosition(e, t) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const o = mainWindow.getBounds(),
    s = overlayHeight(),
    r = o.width === OVERLAY_WIDTH && o.height === s,
    i = Math.abs(o.x - e) < POSITION_EPSILON && Math.abs(o.y - t) < POSITION_EPSILON;
  (r && i) ||
    setOverlayBounds({
      x: e,
      y: t,
      width: OVERLAY_WIDTH,
      height: s,
    });
}
// 0.9.45: единственная точка, которая трогает setIgnoreMouseEvents. В свёрнутом
// состоянии прозрачные пиксели окна должны пропускать мышь в Roblox, поэтому
// ignore=true + forward=true (mousemove продолжает доходить до рендера, и он
// сообщает, когда курсор вошёл в капсулу шапки). Развёрнутый оверлей и режим
// перетаскивания шапки принудительно снимают ignore.
function applyIgnoreMouseEvents(ignore, forward) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const nextIgnore = Boolean(ignore);
  const nextForward = nextIgnore ? Boolean(forward) : false;
  if (
    ignoreMouseState.ignore === nextIgnore &&
    ignoreMouseState.forward === nextForward
  ) {
    return;
  }
  ignoreMouseState = { ignore: nextIgnore, forward: nextForward };
  try {
    if (nextIgnore) mainWindow.setIgnoreMouseEvents(true, { forward: nextForward });
    else mainWindow.setIgnoreMouseEvents(false);
  } catch (err) {
    console.error('[overlay] setIgnoreMouseEvents не удался:', err && err.message);
  }
}
function resetIgnoreMouseEvents() {
  applyIgnoreMouseEvents(false, false);
}
function setOverlayExpanded(expanded) {
  const next = Boolean(expanded);
  if (wflExpanded !== next) {
    wflExpanded = next;
    // WFL диктует свою высоту — ручной размер трейд-вкладки снимаем.
    if (next) customOverlayHeight = null;
    applyOverlayHeight();
  }
}
function setTradeExpanded(expanded) {
  const next = Boolean(expanded);
  if (tradeExpanded === next) return false;
  tradeExpanded = next;
  // Смена вкладки отдаёт высоту автоподбору: у «Текущего сервера» и WFL свои
  // компактные размеры, свой ручной размер применяется на месте (см. resize).
  customOverlayHeight = null;
  return true;
}
function applyOverlayHeight() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const e = mainWindow.getBounds();
  // 0.9.19: высоту не отдаём «в размер меньше текущего», если пользователь уже
  // растянул окно: 510 из ТЗ — минимум, а не принудительный размер. Так окно
  // не сжимается при переключении вкладок, если его сознательно увеличили.
  const base = overlayHeight();
  const nextHeight = customOverlayHeight
    ? clampOverlayHeight(customOverlayHeight)
    : base;
  setOverlayBounds({
    x: e.x,
    y: e.y,
    width: OVERLAY_WIDTH,
    height: nextHeight,
  });
  const t = computeOverlayPosition();
  (t && setOverlayPosition(t.x, t.y), sendCollapsedState());
}
function sendCollapsedState() {
  send('overlay:collapsed', {
    collapsed: collapsed,
    width: OVERLAY_WIDTH,
    height: overlayHeight(),
  });
}
function toggleCollapse() {
  if (!mainWindow || mainWindow.isDestroyed() || !overlayVisible) return;
  collapsed = !collapsed;
  // 0.9.45: развёрнутый оверлей обязан ловить мышь — сбрасываем click-through
  // до setBounds, чтобы первый же клик по чату не ушёл в Roblox.
  if (!collapsed) resetIgnoreMouseEvents();
  const e = mainWindow.getBounds();
  // Разворот из полоски: ручной размер сохраняем, авто-высоту считаем заново.
  if (!collapsed && customOverlayHeight) customOverlayHeight = clampOverlayHeight(customOverlayHeight);
  setOverlayBounds({
    x: e.x,
    y: e.y,
    width: OVERLAY_WIDTH,
    height: overlayHeight(),
  });
  const t = computeOverlayPosition();
  (t && setOverlayPosition(t.x, t.y), sendCollapsedState(), updateTrayMenu());
}
function updateOverlayVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // 0.9.33: состояние окна Roblox. `minimized` приходит из WinAPI IsIconic в
  // windowTracker (свёрнуто в панель задач). Пока игра не найдена, состояние
  // считаем неизменным — иначе alt-tab в момент перезапуска прятал бы оверлей.
  const robloxFound = !!(robloxState && robloxState.found);
  const robloxMinimized = !!(robloxFound && robloxState.minimized);
  if (robloxMinimized) {
    // Спрятать надо ровно один раз: дальше флаг держит состояние, а ручное
    // восстановление из трея не отбирается авто-логикой.
    if (!hiddenByRobloxMinimize) {
      hiddenByRobloxMinimize = true;
      console.log('[overlay] окно Roblox свёрнуто (IsIconic) — оверлей в трей');
      if (overlayVisible) {
        overlayVisible = false;
        overlayAllowed = false;
        mainWindow.hide();
        send('overlay:visible', {
          visible: false,
          adoptMe: isAdoptMeActive(),
          hiddenByRobloxMinimize: true,
        });
      }
      updateTrayMenu();
    }
    return;
  }
  // Игра развернулась. Возвращаем ТОЛЬКО то, что спрятали сами: если оверлей
  // скрыт вручную (флага нет), он остаётся скрытым до клика в трее.
  if (hiddenByRobloxMinimize) {
    hiddenByRobloxMinimize = false;
    console.log('[overlay] окно Roblox восстановлено — возвращаю оверлей');
    if (mainWindow && !mainWindow.isDestroyed()) {
      reassertOverlayTopMost();
      const restored = computeOverlayPosition();
      restored && setOverlayPosition(restored.x, restored.y);
      overlayVisible = true;
      overlayAllowed = true;
      mainWindow.showInactive();
      sendCollapsedState();
      send('overlay:visible', { visible: true, adoptMe: isAdoptMeActive(), restored: true });
      updateTrayMenu();
    }
  }
  const e = isAdoptMeActive(),
    t = isRobloxReady(),
    o = mainWindow.isFocused(),
    // 0.9.26: свёрнутое окно Roblox (IsIconic) убирает оверлей с экрана, даже
    // если он сам в фокусе — иначе висящая панель над рабочим столом.
    s = t && !!(
      IGNORE_FOCUS_FOR_TESTS || robloxState.focused || o || robloxState.helperForeground);
  if (((overlayAllowed = e && t), overlayAllowed && s)) {
    const i = computeOverlayPosition();
    (i && setOverlayPosition(i.x, i.y),
      overlayVisible ||
        ((overlayVisible = !0),
        mainWindow.showInactive(),
        sendCollapsedState(),
        send('overlay:visible', {
          visible: !0,
          adoptMe: !0,
        })));
  } else
    overlayVisible &&
      ((overlayVisible = !1),
      mainWindow.hide(),
      send('overlay:visible', {
        visible: !1,
        adoptMe: e,
      }));
  updateTrayMenu();
}
// 0.8.8 — «Reconnect» in Roblox (Disconnected — Error Code: 278).
// The game process and its HWND never change, so the window tracker reports
// "nothing happened": the overlay was hidden while `inGame` was false and no
// event ever asked for it back. Whenever the session moves (new log, new jobId,
// reconnect/rejoin mark) re-assert the top-most band and re-show the window.
function reassertOverlayTopMost() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setAlwaysOnTop(!0, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(!0, { visibleOnFullScreen: !0 });
}
function restoreOverlayForSession() {
  if (!mainWindow || mainWindow.isDestroyed()) return !1;
  if (!isRobloxReady()) return !1;
  reassertOverlayTopMost();
  const pos = computeOverlayPosition();
  pos && setOverlayPosition(pos.x, pos.y);
  if (!overlayVisible) {
    overlayVisible = !0;
    overlayAllowed = true;
    mainWindow.showInactive();
    sendCollapsedState();
  }
  send('overlay:visible', { visible: !0, adoptMe: isAdoptMeActive(), restored: !0 });
  updateTrayMenu();
  return !0;
}
/**
 * Called by the log watcher on every state change. Returns true when the
 * overlay was force-restored.
 */
function handleLogSessionChange(previous, next) {
  if (!shouldRestoreOverlay(previous, next)) return !1;
  if ((next && next.jobId) || (previous && previous.jobId)) {
    console.log('[overlay] сессия изменилась — восстанавливаю оверлей', {
      from: previous && previous.jobId,
      to: next && next.jobId,
      reconnect: Boolean(next && next.reconnect),
    });
  }
  return restoreOverlayForSession();
}
/**
 * 0.9.33: ручное восстановление оверлея из трея (клик по иконке / «Показать
 * оверлей»). Снимаем `hiddenByRobloxMinimize`, чтобы авто-логика не считала
 * этот показ «своим»: если игрок затем свернёт и развернёт Roblox, оверлей
 * вернётся как обычно; если окно уже развёрнуто — ничего не мигает.
 */
function restoreOverlayFromTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return !1;
  hiddenByRobloxMinimize = false;
  if (!mainWindow.isVisible()) {
    reassertOverlayTopMost();
    const pos = computeOverlayPosition();
    pos && setOverlayPosition(pos.x, pos.y);
    overlayVisible = true;
    mainWindow.showInactive();
    sendCollapsedState();
    send('overlay:visible', {
      visible: true,
      adoptMe: isAdoptMeActive(),
      restored: true,
      manual: true,
    });
  }
  mainWindow.focus();
  updateTrayMenu();
  return !0;
}

function autostartTarget() {
  return autostart.resolveTargetExecutable(process.env, process.execPath);
}
function autostartStartupDir() {
  return path.join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
  );
}
function refreshAutostartState() {
  const e = autostartTarget();
  return (
    (autostartEnabled = !!e && autostart.isEnabled(autostartStartupDir(), e)),
    autostartEnabled
  );
}
function autostartAvailable() {
  return process.platform !== 'win32' || !app.isPackaged ? !1 : !!autostartTarget();
}
function toggleAutostart() {
  if (!autostartAvailable()) return;
  const e = autostartTarget(),
    t = !autostartEnabled,
    o = autostart.setEnabled(app.getPath('userData'), autostartStartupDir(), t, e);
  (o.ok || console.error('[autostart] переключение не удалось:', o.error),
    refreshAutostartState(),
    updateTrayMenu());
}
function initAutostart() {
  if (!autostartAvailable()) return;
  const e = autostartTarget();
  try {
    const t = autostart.applyFirstRunDefault(app.getPath('userData'), autostartStartupDir(), e);
    t &&
      t.enabled &&
      t.changed &&
      t.ok &&
      console.log('[autostart] автозапуск включён/обновлён:', e);
  } catch (t) {
    console.error('[autostart] первичная настройка не удалась:', t && t.message ? t.message : t);
  }
  refreshAutostartState();
}
function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const e = isAdoptMeActive(),
    t = isRobloxReady();
  let o = 'Adopt Me! не запущен';
  e && overlayVisible
    ? (o = 'Adopt Me! — оверлей на экране')
    : hiddenByRobloxMinimize
      ? (o = 'Оверлей в трее — окно Roblox свёрнуто')
      : e && t
        ? (o = 'Adopt Me! — ожидание фокуса Roblox')
        : e && (o = 'Adopt Me! — окно Roblox не найдено');
  // 0.9.33: ручное восстановление из трея доступно всегда, когда оверлей скрыт.
  const manualRestore = hiddenByRobloxMinimize;
  const s = t
      ? `Roblox client: ${robloxState.width}×${robloxState.height} @ ${robloxState.left},${robloxState.top}`
      : 'Roblox: не найден или свернут',
    r = Menu.buildFromTemplate([
      {
        label: o,
        enabled: !1,
      },
      {
        label: s,
        enabled: !1,
      },
      {
        type: 'separator',
      },
      {
        label: 'Показать оверлей',
        enabled: manualRestore || !overlayVisible,
        click: () => restoreOverlayFromTray(),
      },
      {
        label: collapsed ? 'Развернуть чат' : 'Свернуть чат',
        enabled: overlayVisible,
        click: () => toggleCollapse(),
      },
      {
        label: 'Запускать вместе с Windows',
        type: 'checkbox',
        checked: autostartEnabled,
        enabled: autostartAvailable(),
        click: () => toggleAutostart(),
      },
      {
        type: 'separator',
      },
      {
        label: 'Выход',
        click: () => app.quit(),
      },
    ]);
  tray.setContextMenu(r);
}
function createTray() {
  const e = path.join(__dirname, 'assets', 'tray-icon.png');
  let t = nativeImage.createFromPath(e);
  if (t.isEmpty()) {
    const o = path.join(__dirname, 'assets', 'tray.png');
    t = nativeImage.createFromPath(o);
  }
  (t.isEmpty() &&
    (t = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    )),
    (tray = new Tray(t)),
    tray.setToolTip('Roblox RU Chat Overlay'),
    // 0.9.32: клик по иконке в трее возвращает оверлей (ручное восстановление
    // после авто-сворачивания или обычного скрытия).
    tray.on('click', () => restoreOverlayFromTray()),
    tray.on('double-click', () => {
      restoreOverlayFromTray();
      overlayVisible && toggleCollapse();
    }),
    updateTrayMenu());
}
function createWindow() {
  Menu.setApplicationMenu(null);
  const e = isDevToolsLocked(app.isPackaged, DEVTOOLS_ALLOWED);
  ((mainWindow = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    x: 16,
    y: 16,
    frame: !1,
    thickFrame: !1,
    transparent: !0,
    // 0.9.19: окно можно растягивать по высоте; ширина держится 360-380,
    // ручная высота запоминается (см. 'resize' ниже и overlayHeight()).
    resizable: !0,
    minWidth: MIN_OVERLAY_WIDTH,
    maxWidth: OVERLAY_WIDTH,
    minHeight: MIN_OVERLAY_HEIGHT,
    maxHeight: MAX_OVERLAY_HEIGHT,
    skipTaskbar: !1,
    alwaysOnTop: !0,
    show: !1,
    hasShadow: !1,
    backgroundColor: '#00000000',
    webPreferences: hardenWebPreferences(
      {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: !0,
        nodeIntegration: !1,
        sandbox: !1,
        backgroundThrottling: !1,
      },
      e,
    ),
  })),
    e &&
      (applyBrowserHardening(mainWindow, {
        enabled: !0,
      }),
      console.log('[security] DevTools заблокированы (packaged build)')));
  const t = path.join(__dirname, 'assets', 'icon.png');
  (fs.existsSync(t) && mainWindow.setIcon(t),
    mainWindow.setAlwaysOnTop(!0, 'screen-saver'),
    mainWindow.setMinimumSize(MIN_OVERLAY_WIDTH, MIN_OVERLAY_HEIGHT),
    mainWindow.setResizable(!0),
    // 0.9.19: ручная высота. Пока идёт наш собственный setBounds, resize — не
    // пользовательский: флаг resizingProgrammatically отсекает ложные записи.
    mainWindow.on('resize', () => {
      if (resizingProgrammatically || !mainWindow || mainWindow.isDestroyed()) return;
      if (collapsed) return;
      const bounds = mainWindow.getBounds();
      const target = clampOverlayHeight(bounds.height);
      if (target !== bounds.height) {
        resizingProgrammatically = true;
        mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: OVERLAY_WIDTH, height: target }, !1);
        resizingProgrammatically = false;
      }
      customOverlayHeight = target;
      sendCollapsedState();
    }),
    mainWindow.setVisibleOnAllWorkspaces(!0, {
      visibleOnFullScreen: !0,
    }),
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')),
    mainWindow.once('ready-to-show', () => {
      (mainWindow.hide(),
        sendCollapsedState(),
        send('overlay:visible', {
          visible: !1,
          adoptMe: !1,
        }));
    }),
    mainWindow.webContents.on('did-finish-load', () => {
      (send('log:update', logState || (logWatcher ? logWatcher.getState() : null)),
        sendCollapsedState(),
        send('overlay:visible', {
          visible: overlayVisible,
          adoptMe: isAdoptMeActive(),
        }));
    }),
    mainWindow.on('blur', () => {
      setTimeout(() => updateOverlayVisibility(), 50);
    }),    // 0.9.45: видимость окна управляет click-through. Скрытое окно мышь не
    // ловит в принципе, но при повторном show в свёрнутом режиме renderer
    // заново пришлёт точное состояние; при развороте — принудительно снимаем.
    mainWindow.on('show', () => {
      if (!collapsed) resetIgnoreMouseEvents();
      sendCollapsedState();
    }),
    mainWindow.on('hide', () => {
      resetIgnoreMouseEvents();
    }),
    mainWindow.on('focus', () => {
      // Фокус в свёрнутом режиме появляется только кликом по капсуле.
      if (!collapsed) resetIgnoreMouseEvents();
    }),
    mainWindow.on('closed', () => {
      // 0.9.46: магазин — дочернее окно оверлея, закрывается вместе с ним.
      closeShopWindow();
      mainWindow = null;
    }));
}
app.on('second-instance', () => {
  mainWindow && !mainWindow.isDestroyed() && updateOverlayVisibility();
});
const et = app.requestSingleInstanceLock();
(et
  ? app.whenReady().then(() => {
      try {
        const e = updater.cleanupStaleUpdates();
        e && console.log(`[updater] очищено временных файлов прошлых запусков: ${e}`);
      } catch (e) {
        console.error('[updater] очистка временных файлов не удалась:', e.message);
      }
      (createWindow(),
        initAutostart(),
        createTray(),
        (iconClient = createIconIndexClient({
          serverUrl: SERVER_URL,
          cacheFile: path.join(app.getPath('userData'), 'icon-hashes.json'),
        })),
        (logWatcher = startLogWatcher({
          intervalMs: 3e3,
          onUpdate: (e) => {
            const prev = logState;
            logState = e;
            send('log:update', e);
            // 0.8.8: force-show first (session moved), then the normal gate.
            handleLogSessionChange(prev, e);
            updateOverlayVisibility();
          },
        })),
        (windowTracker = startWindowTracker({
          intervalMs: TRACK_INTERVAL_MS,
          onUpdate: (e) => {
            const prev = robloxState;
            robloxState = e;
            // The game window reappeared/was restored after the reconnect
            // screen: re-assert top-most so the overlay is not left behind.
            if (!prev || prev.found !== e.found || prev.visible !== e.visible ||
                prev.hwnd !== e.hwnd || prev.minimized !== e.minimized) {
              reassertOverlayTopMost();
            }
            // 0.9.50: Магазин живёт по тем же правилам фокуса, что и оверлей.
            try {
              applyShopFocus(e);
            } catch (err) {
              console.error('[shop:focus]', err.message);
            }
            updateOverlayVisibility();
          },
          onLog: (e) => {
            /error|exception|failed/i.test(e) && console.error('[windowTracker]', e.slice(0, 300));
          },
        })),
        (updateTimer = setTimeout(() => {
          ((updateTimer = null),
            checkForUpdates().catch((e) => console.error('[updater]', e)),
            updatePollTimer ||
              ((updatePollTimer = setInterval(() => {
                checkForUpdates().catch((e) => console.error('[updater:poll]', e));
              }, UPDATE_POLL_INTERVAL_MS)),
              typeof updatePollTimer.unref == 'function' && updatePollTimer.unref()));
        }, UPDATE_CHECK_DELAY_MS)));
    })
  : app.quit(),
  ipcMain.on('overlay:toggle-collapse', () => toggleCollapse()),
  /* ===== 0.9.46: магазин ================================================= */
  ipcMain.on('shop:toggle', () => toggleShopWindow()),
  ipcMain.on('shop:close', () => closeShopWindow()),
  // Рендер оверлея присылает auth/снимок статуса — магазин берёт их отсюда.
  ipcMain.on('shop:sync', (_e, payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.auth && typeof payload.auth === 'object' && (payload.auth.hwid || payload.auth.username)) {
      activeAuth = payload.auth;
      // 0.9.63: окно магазина могло открыться раньше первого join, когда auth
      // ещё пуст. Будим preload магазина — ready() резолвится сразу, без
      // ожидания таймаута и без фолбэка на localHwid().
      sendToShop('shop:sync-auth', activeAuth);
    }
    if (payload.trader !== undefined) {
      shopSnapshot.trader = payload.trader;
      sendToShop('shop:trader-status', payload.trader);
    }
    if (payload.referral !== undefined) {
      shopSnapshot.referral = payload.referral;
      sendToShop('shop:referral-status', payload.referral);
    }
  }),
  ipcMain.handle('shop:bootstrap', () => ({ auth: activeAuth })),
  // 0.9.67: /api/* магазина через node в главном процессе. Часть пользователей
  // получает от туннеля Tuna HTML-заглушку «Требуется подтверждение» даже на
  // fetch из окна С tuna-skip-browser-warning; node-запрос заглушку не ловит.
  ipcMain.handle('shop:proxy', async (_e, request) => {
    const req = request && typeof request === 'object' ? request : {};
    let target;
    try { target = new URL(String(req.url || '')); } catch (_) { return { ok: false, status: 0, reason: 'proxy_bad_url' }; }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return { ok: false, status: 0, reason: 'proxy_bad_url' };
    }
    const headers = { accept: '*/*' };
    const src = req.headers && typeof req.headers === 'object' ? req.headers : {};
    for (const [key, value] of Object.entries(src)) {
      const lower = String(key).toLowerCase();
      if (value != null) headers[lower] = String(value);
    }
    headers['tuna-skip-browser-warning'] = '1';
    const method = String(req.method || 'GET').toUpperCase();
    const init = { method, headers };
    if (req.body != null && method !== 'GET' && method !== 'HEAD') init.body = String(req.body);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const response = await fetch(target.toString(), { ...init, signal: controller.signal });
      clearTimeout(timer);
      const body = await response.text();
      return {
        ok: true,
        status: response.status,
        ctype: response.headers.get('content-type') || '',
        body
      };
    } catch (err) {
      return { ok: false, status: 0, reason: String((err && err.message) || err) };
    }
  }),
  ipcMain.handle('shop:get-state', () => ({
    trader: shopSnapshot.trader,
    referral: shopSnapshot.referral
  })),
  // 0.9.45: click-through свёрнутой капсулы. Рендер присылает «курсор над
  // .overlay-header» (ignore=false) или «курсор вне шапки» (ignore=true с
  // forward=true, чтобы mousemove продолжал доходить до рендера).
  ipcMain.on('overlay:set-ignore-mouse', (_e, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const data = payload && typeof payload === 'object' ? payload : {};
    const wantIgnore = data.ignore === true;
    const wantForward = data.forward === true;
    // Развёрнутый оверлей всегда интерактивен: click-through там недопустим,
    // иначе чат, ввод и модалки перестанут ловить мышь.
    if (!collapsed) {
      resetIgnoreMouseEvents();
      return;
    }
    // Пока тянется шапка (data.dragging), keep interactive.
    if (data.dragging === true) {
      applyIgnoreMouseEvents(false, false);
      return;
    }
    applyIgnoreMouseEvents(wantIgnore, wantForward);
  }),
  ipcMain.on('set-window-height', (e, t) => {
    if (!t || typeof t != 'object' || typeof t.wfl != 'boolean') return;
    // 0.9.36: banner всегда false (кнопка в футере) — баннер больше не трогает высоту.
    const bannerChanged = updateBannerVisible !== false && t.banner === !0;
    updateBannerVisible = t.banner === !0;
    // 0.9.29: видимость плашки о цвете темы тоже задаёт высоту окна.
    const hintChanged = (t.hint === !0) !== wflThemeHintVisible;
    wflThemeHintVisible = t.hint === !0;
    // 0.9.19: трейд-вкладка просит 510 px. Высоту применяем только когда
    // «активный» режим реально сменился или пришёл/ушёл баннер обновления.
    const tradeChanged = typeof t.trade === 'boolean' ? setTradeExpanded(t.trade) : false;
    if (wflExpanded !== t.wfl) {
      setOverlayExpanded(t.wfl);
    } else if (bannerChanged || tradeChanged || hintChanged) {
      applyOverlayHeight();
    }
  }),
  ipcMain.handle('app:get-config', () => ({
    serverUrl: SERVER_URL,
    platform: process.platform,
    version: app.getVersion(),
    adoptMePlaceId: ADOPT_ME_PLACE_ID,
    adoptMePlaceIds: ADOPT_ME_PLACES.slice(),
    discordInvite: (() => {
      try {
        const { getDiscordInvite: e } = require('./config');
        return (typeof e == 'function' && e()) || re;
      } catch {
        return re;
      }
    })(),
  })));
const re = 'https://discord.gg/CzxHVRduwF';
ipcMain.handle('app:open-discord', async () => {
  let e = re;
  try {
    const { getDiscordInvite: t } = require('./config');
    typeof t == 'function' && (e = t() || e);
  } catch (t) {
    console.error('[open-discord] config lookup failed:', t.message);
  }
  try {
    return (
      await shell.openExternal(e),
      {
        ok: !0,
        url: e,
      }
    );
  } catch (t) {
    return (
      console.error('[open-discord] failed:', t.message),
      {
        ok: !1,
        error: t.message,
      }
    );
  }
});

// 0.8.5: быстрый переход на сервер Roblox кнопкой «Go». Ссылку собирает
// главный процесс из уже провалидированных placeId/jobId: рендерер не может
// подсунуть произвольный URL в shell.openExternal.
ipcMain.handle('app:join-server', async (_event, payload) => {
  const placeId = String(payload && payload.placeId != null ? payload.placeId : '').trim();
  const jobId = String(payload && payload.jobId != null ? payload.jobId : '').trim();
  // 0.9.13: только плейсы Adopt Me! из белого списка — main.js остаётся
  // последним барьером перед shell.openExternal.
  if (!isAdoptMePlaceId(placeId)) {
    return { ok: false, code: 'BAD_PLACE_ID', reason: 'Некорректный placeId.' };
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
    return { ok: false, code: 'BAD_JOB_ID', reason: 'Некорректный jobId сервера Roblox.' };
  }
  // prettier-ignore
  const url = 'roblox://placeId=' + encodeURIComponent(placeId) + '&gameInstanceId=' + encodeURIComponent(jobId);
  try {
    await shell.openExternal(url);
    return { ok: true, url };
  } catch (err) {
    console.error('[join-server] failed:', err.message);
    return { ok: false, code: 'OPEN_FAILED', error: err.message };
  }
});

ipcMain.handle('update:check', () => checkForUpdates());
ipcMain.handle('update:get-state', () => getUpdateState());
ipcMain.handle('update:install', () => installUpdate());

ipcMain.handle('log:get-state', () => logState || (logWatcher ? logWatcher.getState() : null));
let scanInFlight = false;

async function getIconEntriesForScan() {
  if (!iconClient) {
    const s = path.join(app.getPath('userData'), 'icon-hashes.json');
    iconClient = createIconIndexClient({
      serverUrl: SERVER_URL,
      cacheFile: s,
    });
  }
  const t = await iconClient.getEntries();
  if (!t.ok || !t.entries.length)
    return {
      ok: !1,
      code: 'ICON_INDEX_UNAVAILABLE',
      reason: t.error
        ? `База иконок недоступна: ${t.error}`
        : 'База иконок пуста. Дождитесь индексации на сервере.',
    };
  return { ok: !0, entries: t.entries, meta: t };
}

// 0.9.20: полный скан вынесен из IPC-хендлера, чтобы им пользовались и ручная
// кнопка «⚡ Автоскан»). Захват — полный кадр клиента Roblox.
// 0.9.27: по-слотовый кэш живёт между сканами. Когда игрок добавляет один
// предмет, остальные 17 ячеек не пересчитываются по всей базе иконок — только
// изменившийся слот. Кэш сбрасывается, когда трейд закрыт или сменился набор.
const scanSlotCache = tradeScanner.createSlotCache();
async function scanTradeFull() {
  if (scanInFlight)
    return { ok: !1, code: 'BUSY', reason: 'Сканер уже выполняет снимок.' };
  scanInFlight = true;
  try {
    const e = await captureRobloxClient();
    if (!e.ok) return e;
    const idx = await getIconEntriesForScan();
    if (!idx.ok) return idx;
    const o = tradeScanner.scan(e.bitmap, idx.entries, { slotCache: scanSlotCache });
    if (!o.open) tradeScanner.resetSlotCache(scanSlotCache);
    return {
      ok: !0,
      open: o.open,
      reason: o.reason,
      offer: o.offer,
      want: o.want,
      scroll: o.scroll || { left: !1, right: !1 },
      unmatched: o.unmatched,
      emptySlots: o.emptySlots,
      image: { width: e.width, height: e.height },
      index: {
        count: idx.entries.length,
        stale: idx.meta.stale === !0,
        updatedAt: idx.meta.updatedAt || null,
      },
      capturedAt: new Date().toISOString(),
    };
  } catch (e) {
    console.error('[scan:trade]', e);
    return { ok: !1, code: 'SCAN_FAILED', reason: `Ошибка сканера: ${e.message}` };
  } finally {
    scanInFlight = false;
  }
}

// 0.9.30 — фоновый цикл авто-скана убран. Ручной скан (кнопка «⚡ Автоскан»)
// всегда делает свежий снимок: перед захватом сбрасываются кэш подложки клиента
// и по-слотовый кэш, поэтому повторы одного и того же трейда не переиспользуют
// старые read-ы ячеек.
function resetScanCaches() {
  resetCaptureSourceCache();
  tradeScanner.resetSlotCache(scanSlotCache);
}

ipcMain.handle('scan:trade', () => {
  resetScanCaches();
  return scanTradeFull();
});

app.on('will-quit', () => {
  // 0.9.46: магазин не должен переживать основной процесс.
  if (shopWindow && !shopWindow.isDestroyed()) shopWindow.destroy();
  if (updateTimer) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
  if (logWatcher) logWatcher.stop();
  if (windowTracker) windowTracker.stop();
  if (tray && !tray.isDestroyed()) tray.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 0.8.7: функции продакшен-защиты экспортируются для unit-тестов
// (test-security.js проверяет их без запуска Electron).
module.exports = {
  isDevToolsLocked,
  isBlockedDevtoolsShortcut,
  applyBrowserHardening,
  hardenWebPreferences,
};
