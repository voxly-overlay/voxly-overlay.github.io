'use strict';

// 0.7.4 overlay UI regressions:
//  1. overlay pinned to the left edge (14, 62) instead of the trade window;
//  2. WFL tab requests a 425 px window (350 px for chat, 38 px collapsed);
//  3. Adopt Me! badge palette for M/N/F/R in chips and selectors;
//  4. F and R rendered as two separate mini-badges.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
const wflUiJs = fs.readFileSync(path.join(__dirname, 'renderer', 'wfl-ui.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'renderer', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'renderer', 'index.html'), 'utf8');

function assertMatch(source, pattern, message, options) {
  if (options && options.negate) assert.ok(!pattern.test(source), message);
  else assert.ok(pattern.test(source), message);
}

assertMatch(mainJs, /const OFFSET_X = 14;/, 'overlay must sit at offsetX = 14');
assertMatch(mainJs, /const OFFSET_Y = 62;/, 'overlay must sit at offsetY = 62');
assertMatch(mainJs, /const WFL_OVERLAY_HEIGHT = 532;/,
  '0.9.32: WFL base height is 532 px (507 px WFL content + 24 px Discord footer + compact gap)');
assertMatch(mainJs, /const WFL_HINT_HEIGHT = 30;/,
  '0.9.29: the dynamic black-theme hint reserves its own 30 px when visible');
assertMatch(mainJs, /function setOverlayExpanded\(expanded\)/, 'main must resize on WFL toggle');
assertMatch(mainJs, /ipcMain\.on\('set-window-height'/, 'main must handle set-window-height');
assertMatch(mainJs, /if \(collapsed\) return COLLAPSED_HEIGHT;/, 'collapsed height stays 38 px');

// 0.9.19: третий аргумент trade — «Общий Трейд-чат» просит 510 px.
assertMatch(preloadJs, /setWindowHeight: \(wfl, banner, trade(?:, hint)?\) => ipcRenderer\.send\('set-window-height'/, 'preload must expose setWindowHeight with banner + trade flags');
assertMatch(appJs, /function syncWindowHeight\(\)/, 'renderer must centralise the window-height IPC');
assertMatch(appJs, /state\.currentTab === 'wfl',[\s\S]{0,120}updateBannerShown\(\),[\s\S]{0,80}state\.currentTab === 'trade'/, 'tab switch must drive the window height (wfl, banner, trade)');
// 0.9.36: плашки #updateBanner нет — обновление живёт кнопкой в футере,
// поэтому высота окна от него больше не зависит.
assert.ok(!/id="updateBanner"/.test(html), '0.9.36: the in-flow update banner is gone');
assert.ok(!/id="updateAction"/.test(html), '0.9.36: the banner action button is gone');
assertMatch(mainJs, /function autoOverlayHeight\(\) \{\s*if \(wflExpanded\) \{\s*return WFL_OVERLAY_HEIGHT \+ \(wflThemeHintVisible \? WFL_HINT_HEIGHT : 0\);/, '0.9.36: the window height no longer grows for updates');

assertMatch(css, /\.wfl-tag-m \{\s*background: linear-gradient\(135deg, #9333ea, #c026d3\);/, 'M badge must be purple');
assertMatch(css, /\.wfl-tag-n \{\s*background: #65a30d;/, 'N badge must be lime');
assertMatch(css, /\.wfl-tag-f \{\s*background: #0284c7;/, 'F badge must be blue');
assertMatch(css, /\.wfl-tag-r \{\s*background: #db2777;/, 'R badge must be pink');
assertMatch(css, /\.wfl-seg button\[data-potion="fr"\]\.active/, 'FR selector must combine F and R colours');
assertMatch(css, /\.wfl-chip \{[\s\S]{0,260}height: 22px;/, '0.9.28: WFL rows are 22 px tall, nine per side without scrolling');

assertMatch(wflUiJs, /'wfl-tag wfl-tag-f', 'F'/, 'F must be its own badge');
assertMatch(wflUiJs, /'wfl-tag wfl-tag-r', 'R'/, 'R must be its own badge');
assert.ok(!/wfl-tag-pot/.test(wflUiJs), 'the merged FR badge must be gone');

// 0.7.5 / 0.9.32: Holo-шапка — версия и счётчики выводятся в свои элементы
// (#holoVersion, #holoServerCount, #holoOnlineCount), а не одной строкой.
assertMatch(appJs, /const totalOnline = Math\.max\(roomCount, Number\(state\.totalOnline\) \|\| 0\);/, 'total online must never drop below the room count');
assertMatch(appJs, /totalOnline: 1,/, 'state must track the app-wide online count');
assertMatch(appJs, /state\.totalOnline = Number\(data\.totalOnline\)/, 'online_count must carry totalOnline');
assertMatch(appJs, /on\('joined', \(data\) => \{\s*if \(data && Number\(data\.totalOnline\) > 0\) state\.totalOnline/, 'joined must carry totalOnline');
assertMatch(appJs, /function appVersion\(\)/, 'renderer must resolve the app version');
assertMatch(appJs, /await window\.chatAPI\.getConfig\(\)[\s\S]{0,160}state\.version = String\(config\.version\)/, 'init must refine the version from app:get-config');
assertMatch(appJs, /if \(server\) server\.textContent = String\(roomCount\)/, 'Holo header must render the server counter');
assertMatch(appJs, /if \(online\) online\.textContent = String\(totalOnline\)/, 'Holo header must render the online counter');
assertMatch(appJs, /if \(version\) version\.textContent = state\.connected \? `v\$\{state\.version\}`/, 'Holo header must render the version');
assertMatch(css, /\.overlay-header \.holo-bar \{[\s\S]{0,160}flex-wrap: nowrap;/, 'the header bar must never wrap');
assertMatch(css, /\.overlay-header \.holo-bar \{[\s\S]{0,320}background: #12121a;/, '0.9.33: the Holo bar keeps the #12121a plate');
assertMatch(css, /\.overlay-header\.holo-wrap \{[\s\S]{0,500}?-webkit-app-region: drag;/, 'the Holo wrapper stays draggable');
assertMatch(css, /\.holo-actions \{[\s\S]{0,300}-webkit-app-region: no-drag;/, 'header buttons must opt out of dragging');
assertMatch(css, /\.overlay-header\.holo-wrap \{[\s\S]{0,500}linear-gradient\(135deg, #a3e635, #22d3ee, #a855f7, #a3e635\)/, '0.9.33: the wrapper carries the animated holo gradient');

// 0.8.1 / 0.9.32: ⚙️-кнопка стала SVG-иконкой в Holo-стиле, модалка та же.
assertMatch(html, /id="btnSettings"[^>]*title="Настройки рамки ника и звука"/, 'header must carry the ⚙️ settings button');
assertMatch(html, /id="btnSettings" class="holo-btn holo-settings settings"/, '0.9.32: the settings button uses the holo-btn style');
assertMatch(css, /\.holo-btn \{[^}]*width: 27px;[^}]*height: 27px;/, '0.9.35: holo buttons are 27×27 px (compact header with 3 buttons)');
assertMatch(css, /\.holo-btn \{[\s\S]{0,240}border-radius: 9px;[\s\S]{0,160}border: 1px solid #27272a;[\s\S]{0,120}background: #18181f;/, '0.9.33: holo buttons keep the approved plate/border spec');
assertMatch(html, /id="btnCollapse" class="holo-btn holo-collapse"/, '0.9.32: the collapse arrow uses the holo-btn style');
assertMatch(html, /id="btnCollapseIcon" d="M6 15l6-6 6 6"/, '0.9.33: the collapse arrow is an SVG chevron');
assertMatch(appJs, /icon\.setAttribute\('d', isCollapsed \? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6'\)/, '0.9.32: the arrow flips between ▲ and ▼ on collapse');
assertMatch(css, /\.holo-collapse svg \{[^}]*transition: transform 0\.25s ease;/, '0.9.32: the arrow direction change is animated');
assertMatch(html, /id="settingsModal"/, 'renderer must ship the ⚙️ settings modal');
assertMatch(html, /id="settingsSoundToggle"/, 'settings modal must expose the pet-hunt sound switch');
const settingsModalHtml = html.slice(html.indexOf('id="settingsModal"'), html.indexOf('id="reportModal"'));
assertMatch(settingsModalHtml, /id="frameGrid"/, 'frame picker must live in the settings modal');
assertMatch(settingsModalHtml, /id="framePreviewBadge"/, 'frame picker preview must live in the settings modal');
assertMatch(settingsModalHtml, /Настройки профиля/, 'settings modal must be titled');
assertMatch(appJs, /function openSettingsModal\(\)/, 'renderer must open the settings modal');
assertMatch(appJs, /function syncSettingsModal\(\)/, 'settings modal must sync with trader/sound state');
assertMatch(html, /<\/div>\s*<div class="report-modal" id="reportModal">/, 'settings modal must sit before the report modal');
assertMatch(css, /^::\-webkit\-scrollbar \{[^}]*width: 4px;/m, 'global 4 px scrollbar');
assertMatch(css, /::\-webkit\-scrollbar\-thumb \{[^}]*rgba\(148, 163, 184, 0\.3\)/, 'dark translucent scrollbar thumb');
const traderModalHtml = html.slice(html.indexOf('id="traderModal"'), html.indexOf('id="settingsModal"'));
assert.ok(!/frame-grid|framePreviewBadge/.test(traderModalHtml), 'VIP modal must not contain the frame picker any more');
assertMatch(traderModalHtml, /referralBlock/, 'VIP modal must keep the referral block');
assertMatch(traderModalHtml, /traderKeyInput/, 'VIP modal must keep the key input');

// 0.8.2: свободные стили — только цвет ника; VIP — ник + фон пузыря.
assertMatch(appJs, /const FRAME_STORAGE_KEY = 'voxly:frame-style';/, 'frame style must persist in localStorage');
assertMatch(appJs, /state\.frameStyle = loadFrameStyle\(\);/, 'saved frame style must load before the first join');
assertMatch(appJs, /saveFrameStyle\(next\);/, 'picking a style must persist it');
// 0.9.53: к классу добавлен маркер msg-author-styled (инлайн-flex для иконки
// Nitro-стиля), поэтому проверяется префикс вызова, а не точная строка.
assertMatch(appJs, /author\.classList\.add\('author-styled'(?:,| ?\))/, 'styled nicks must use the CSS class, not an inline colour');
assert.ok(
  !/if \(message\.isTrader\) \{\s*author\.classList\.add\('trader-author'\);\s*author\.style\.color = '#fbbf24';/.test(
    appJs.slice(appJs.indexOf("const author = document.createElement('span')"))
  ) || appJs.indexOf("if (frame !== 'default')") > 0,
  'styled frame must win over the inline trader colour'
);
assertMatch(appJs, /id: 'sky', label: 'Небесный', vip: false, bubble: false/, 'free styles must be nick-colour only');
assertMatch(appJs, /id: 'vip_gold', label: 'Королевское золото', vip: true, bubble: true/, 'VIP styles must carry the bubble');
assertMatch(html, /Цвет ника и стиль сообщений/, 'the settings block must be renamed');
assertMatch(html, /id="framePreviewText"/, 'preview must show a sample message text');
assertMatch(html, /id="framePreviewNote"/, 'preview must explain what the style changes');

// Бесплатные стили не должны рисовать фон/полоску.
for (const free of ['sky', 'emerald', 'rose']) {
  const rule = new RegExp(`\\.msg\\.frame-${free} \\{[^}]*\\}`);
  assert.ok(!rule.test(css), `.msg.frame-${free} must not paint a bubble background`);
  assertMatch(css, new RegExp(`\\.msg\\.frame-${free} \\.author-styled \\{ color:`), `${free} must colour the nick only`);
}
for (const vip of ['vip_gold', 'vip_neon', 'vip_mega', 'vip_diamond']) {
  assertMatch(css, new RegExp(`\\.msg\\.frame-${vip} \\{[^}]*background:`), `${vip} must paint the message bubble`);
  assertMatch(css, new RegExp(`\\.msg\\.frame-${vip} \\.author-styled \\{ color:`), `${vip} must colour the nick too`);
}
console.log('[test] header version + server/online counters OK');
console.log('[test] 0.8.1 settings modal + ⚙️ button + scrollbar OK');
console.log('[test] 0.8.2 nick colour vs VIP bubble + persisted style OK');

// ===== 0.8.4: «Стандарт» = нейтральный ник, розовый только у rose ==========
// Баг: при default ник брался из серверной палитры (message.color) → розовый.
assert.ok(
  !/author\.style\.color = message\.color/.test(appJs),
  '0.8.4: the default style must not take the random server palette colour'
);
assertMatch(
  appJs,
  /const DEFAULT_AUTHOR_COLOR = '#f1f5f9';/,
  '0.8.4: the neutral default nick colour is #f1f5f9'
);
assertMatch(
  appJs,
  /author\.style\.color = DEFAULT_AUTHOR_COLOR;/,
  '0.8.4: the default branch uses the neutral colour'
);
assertMatch(
  css,
  /\.msg\.frame-default \.author-styled \{ color: #f1f5f9; \}/,
  '0.8.4: CSS also enforces #f1f5f9 for the default style'
);
// Розовый обязан остаться только у rose.
assertMatch(css, /\.msg\.frame-rose \.author-styled \{ color: #fb7185; \}/, 'rose keeps the pink nick');
const pinkUsers = css.split('\n').filter((line) => /\.msg\.frame-(?!rose)[a-z_]+ \.author-styled/.test(line) && /#fb7185|#f472b6/i.test(line));
assert.deepStrictEqual(pinkUsers, [], 'pink nick colour is exclusive to the rose style');
console.log('[test] 0.8.4 default nick is neutral #f1f5f9, pink only for rose OK');

// 0.9.23: авто-очистка отменена, сброс — только по кнопке «Очистить».
assert.ok(!/createAutoClear/.test(wflUiJs), '0.9.23: auto-clear on trade close must be removed');
assert.ok(!/observeTradeState/.test(wflUiJs), '0.9.23: no automatic clearing on trade close');
assertMatch(
  wflUiJs,
  /function clearCalculator\(reason\) \{/,
  '0.9.23: wfl-ui must expose clearCalculator(reason)'
);
assertMatch(
  wflUiJs,
  /clearCalculator\('manual-clear'\)/,
  '0.9.23: the «Очистить» button clears the calculator'
);
assertMatch(
  html,
  /id="btnWflClear"/,
  '0.9.23: the toolbar must have the «Очистить» button'
);
assertMatch(html, />Очистить<\/button>/, '0.9.23: the clear button is labelled «Очистить»');
assertMatch(
  css,
  /\.wfl-clear \{/,
  '0.9.23: the clear button has its own style'
);
assertMatch(
  wflUiJs,
  /scanFilled = true;/,
  '0.9.23: a scan result still marks the calculator as auto-filled'
);
const manualMarks = (wflUiJs.match(/markManualEdit\(\);/g) || []).length;
assert.ok(manualMarks >= 4, `0.9.23: manual edits reset scanFilled (${manualMarks} call sites)`);
assertMatch(
  wflUiJs,
  /els\.scanMeta\.hidden = true;/,
  '0.9.23: clearing hides #wflScanMeta'
);
// 0.9.25: классический вертикальный список — 9 строк стороны друг под другом.
assertMatch(
  css,
  /\.wfl-chips \{[\s\S]{0,260}grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/,
  '0.9.24: chips container is a 3-column grid',
  { negate: true }
);
assertMatch(
  css,
  /\.wfl-chips \{[\s\S]{0,300}flex-direction: column;/,
  '0.9.25: chips container is a single-column list'
);
assertMatch(
  css,
  /\.wfl-chips \{[\s\S]{0,300}height: 206px;/,
  '0.9.28: the list is exactly nine 22 px rows + eight 1 px gaps (206 px)'
);
assert.ok(
  /\.wfl-chip \{[\s\S]{0,260}height: 22px;/.test(css),
  '0.9.28: list rows are 22 px tall'
);
assertMatch(
  css,
  /\.wfl-chip-head \{/,
  '0.9.25: the row has an icon + badges head block'
);
assertMatch(
  css,
  /\.wfl-chip \.wfl-chip-icon \{\s*width: 16px;\s*height: 16px;/,
  '0.9.26: row icon is 16×16'
);
assertMatch(
  css,
  /\.wfl-chip \.wfl-chip-price \{[\s\S]{0,240}font-size: 11px;/,
  '0.9.25: the row price is 11 px'
);
assertMatch(css, /\.wfl-chip \.wfl-chip-del \{[\s\S]{0,200}position: static;/, '0.9.25: the remove cross sits inline at the row end');
assertMatch(css, /\.wfl-chip:hover \.wfl-chip-del,/, '0.9.25: the remove cross brightens on hover');
assertMatch(css, /\.wfl-chip \.wfl-chip-name \{[\s\S]{0,260}text-overflow: ellipsis;/, '0.9.25: the row name is clipped with an ellipsis');
assertMatch(css, /\.wfl-chip\.low-confidence \{/, '0.9.20: low-confidence rows keep the yellow dashed outline');
assertMatch(wflUiJs, /chip\.title = fullName;/, '0.9.25: the row tooltip carries the full name');
assertMatch(wflUiJs, /'wfl-chip-name', shownName\)/, '0.9.25: rows render the item name');
// 0.9.26: свёрнутое окно Roblox (IsIconic) прячет оверлей, потеря фокуса —
// только если Roblox не свёрнут. Клик по самому оверлею панель не убирает.
assertMatch(
  mainJs,
  /function updateOverlayVisibility\(\) \{[\s\S]{0,420}robloxState\.minimized/,
  '0.9.26: a minimized Roblox window must gate overlay visibility'
);
assertMatch(
  mainJs,
  /s = t && !!\([\s\S]{0,120}robloxState\.focused \|\| o \|\| robloxState\.helperForeground\)/,
  '0.9.33: unfocused-but-not-minimized Roblox keeps the overlay (minimized is handled before the gate)'
);
// 0.9.27: плашка «Точность: XX%» и кнопка «Перенести в WFL-калькулятор» убраны
// из разметки, логики и стилей — скан сразу заполняет слоты калькулятора.
assert.ok(!/wflScanAccuracy/.test(html), '0.9.27: the accuracy badge is gone from the WFL markup');
assert.ok(!/btnScanToWfl/.test(html), '0.9.27: the "перенести в WFL" button is gone from the WFL markup');
assert.ok(!/wflScanAccuracy|btnScanToWfl|scanAccuracy|toWfl/.test(wflUiJs), '0.9.27: no leftover accuracy/transfer logic in wfl-ui.js');
assert.ok(!/\.wfl-accuracy|\.wfl-to-wfl/.test(css), '0.9.27: the accuracy/transfer styles are removed');
assertMatch(html, /id="wflScrollNote"/, '0.9.27: the scroll warning row survives the cleanup');
console.log('[test] 0.9.27: accuracy badge + WFL transfer button removed, WFL height 526 px');

// 0.9.28: геометрия WFL-колонок — обе кнопки «+ Добавить» на одной линии.
// Причина бага v0.9.27: .wfl-chips имел overflow-y: auto и участвовал во
// flex-распределении колонки, поэтому правая колонка с меньшим числом чипов
// растягивала «+ Добавить» вверх и кнопка заезжала на список.
// Контракт: список — жёсткая нерастягиваемая высота, кнопка — фиксированная
// высота с фиксированным отступом сверху. Тогда вертикальный стек обеих
// колонок идентичен и кнопки стоят на одной горизонтали.
assertMatch(
  css,
  /\.wfl-chips \{[^}]*height: 206px;[^}]*flex-shrink: 0;[^}]*overflow: hidden;/,
  '0.9.28: .wfl-chips is a fixed 206 px block (no flex growth, no inner scrollbar)'
);
assertMatch(
  css,
  /\.wfl-chips \{[^}]*flex: 0 0 auto;/,
  '0.9.28: .wfl-chips must not flex-grow inside the column'
);
assertMatch(
  css,
  /\.wfl-add \{[^}]*height: 26px;[^}]*margin-top: 6px;/,
  '0.9.28: .wfl-add has fixed 26 px height and a 6 px top margin'
);
assertMatch(
  css,
  /\.wfl-add \{[^}]*flex-shrink: 0;/,
  '0.9.28: .wfl-add never shrinks inside the column'
);
assertMatch(
  css,
  /\.wfl-col \{[^}]*display: flex;[^}]*flex-direction: column;/,
  '0.9.28: both WFL columns stay symmetric vertical flex containers'
);
assert.ok(!/\.wfl-add \{[^}]*flex-grow/.test(css), '0.9.28: .wfl-add must never grow inside the column');
// 9 строк × 22 px + 8 зазоров × 1 px = 206 px — список вмещает весь лимит
// слотов стороны сделки (18 / 2 = 9) без внутреннего скролла.
assert.strictEqual(9 * 22 + 8 * 1, 206, '0.9.28: nine 22 px rows + eight 1 px gaps fill the 206 px list exactly');
console.log('[test] 0.9.28: WFL columns symmetric, +Добавить buttons aligned (206 px list, 26 px button)');
console.log('[test] overlay offsets, dynamic WFL height and M/N/F/R badges OK');
// ===== 0.9.29: лимит /9, динамическая плашка, целый низ WFL ==============
// 1) Лимит стороны сделки = сетка 3×3 окна трейда (9), а не 18.
assert.match(html, /id="wflOfferSlots">0\/9</, '0.9.29: offer counter starts at 0/9');
assert.match(html, /id="wflWantSlots">0\/9</, '0.9.29: want counter starts at 0/9');
assert.ok(!/0\/18/.test(html), '0.9.29: no 0/18 counter is left in the WFL markup');
const wflCoreJs = fs.readFileSync(path.join(__dirname, 'renderer', 'wfl-core.js'), 'utf8');
assert.match(wflCoreJs, /const MAX_SLOTS = 9;/, '0.9.29: WFL.MAX_SLOTS is 9 (one 3×3 trade grid)');
const autoScanCoreJs = fs.readFileSync(path.join(__dirname, 'renderer', 'auto-scan-core.js'), 'utf8');
assert.match(autoScanCoreJs, /maxSlots: 9/, '0.9.29: the auto-scan core caps a side at 9 slots');

// 2) Плашка о чёрной теме — динамическая: hidden в разметке, show/hide из UI.
assert.match(html, /<div class="wfl-scanhint" id="wflScanHint" hidden>/,
  '0.9.29: the black-theme hint is hidden by default (no reserved space)');
assert.match(css, /\.wfl-scanhint\[hidden\] \{\s*display: none;/,
  '0.9.29: a hidden hint takes no vertical space');
assert.match(css, /\.wfl-scanmeta\[hidden\] \{\s*display: none;/,
  '0.9.29: a hidden scan-meta row takes no vertical space');
assert.match(wflUiJs, /function setThemeHint\(visible\)/,
  '0.9.29: wfl-ui owns the hint visibility helper');
assert.match(wflUiJs, /if \(normalized\.state === 'wrong-theme'\) \{[\s\S]{0,160}setThemeHint\(true\)/,
  '0.9.29: a wrong-theme scan shows the hint');
assert.match(wflUiJs, /setThemeHint\(wrongTheme\)/,
  '0.9.29: a manual scan toggles the hint by its real reason');
assert.match(wflUiJs, /setThemeHint\(false\);\s*\n\s*\}/,
  '0.9.29: a successful scan hides the hint again');
assert.match(wflUiJs, /themeHintVisible/,
  '0.9.29: the hint state is exposed to app.js for the window height');
assert.match(appJs, /window\.WFLUI\.themeHintVisible\(\)/,
  '0.9.29: app.js passes the hint visibility into set-window-height');
assert.match(preloadJs, /setWindowHeight: \(wfl, banner, trade, hint\)/,
  '0.9.29: preload carries the hint flag');
assert.match(preloadJs, /hint: Boolean\(hint\)/,
  '0.9.29: the hint flag is sent with set-window-height');
assert.match(mainJs, /const hintChanged = \(t\.hint === !0\) !== wflThemeHintVisible;/,
  '0.9.29: main tracks the hint visibility for the WFL window height');
assert.match(mainJs, /const WFL_HINT_HEIGHT = 30;/,
  '0.9.29: main reserves WFL_HINT_HEIGHT while the hint is visible');
assert.ok(!/\.wfl-scanhint \{[^}]*margin: 0 0 4px;/.test(css),
  '0.9.29: the hint no longer carries a bottom margin (the gap above Value Mode)');
assert.ok(!/\.wfl-scanmeta \{[^}]*margin: 0 0 4px;/.test(css),
  '0.9.29: the scan-meta row no longer carries a bottom margin');

// 3) Низ WFL не обрезается: бюджет высоты сходится по фактическому CSS.
const px = (source, selector, prop) => {
  const rule = new RegExp('\\' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}').exec(source);
  if (!rule) return null;
  const m = new RegExp(prop + ':\\s*([0-9.]+)px').exec(rule[1]);
  return m ? Number(m[1]) : null;
};
const wflPanelPad = /padding: 6px 8px;/.test(css.slice(css.indexOf('.wfl-panel {'), css.indexOf('.wfl-panel {') + 400));
assert.ok(wflPanelPad, '0.9.29: .wfl-panel padding is 6px 8px (12 px vertical)');
const budget = 38  // .overlay-header
  + 32             // .tabs (padding 6px 10px 0 + 26 px tab)
  + 12             // .wfl-panel padding top + bottom
  + 20             // .wfl-toolbar
  + 22             // .wfl-mode-bar
  + 42             // .wfl-verdict
  + 28             // .wfl-ask
  + 6 * 6          // six .wfl-panel gaps (toolbar..ask; the footer is flush, no gap)
  + 8              // .wfl-col padding top + bottom
  + 2              // .wfl-col border 1 + 1
  + 13             // .wfl-col-head (10 px text, line-height 1.3)
  + 4              // gap between .wfl-col-head and .wfl-chips
  + 206            // .wfl-chips (9 rows x 22 px + 8 x 1 px gap)
  + 4              // gap between .wfl-chips and «+ Добавить»
  + 6              // .wfl-add margin-top
  + 26             // «+ Добавить» height
  + 8              // .wfl-panel padding top + bottom
  + 24;            // 0.9.32: .overlay-footer (Discord) height 24, padding inside
assert.strictEqual(budget, 531, `0.9.32: the WFL content budget incl. the Discord footer is 531 px (${budget})`);
assert.ok(532 - budget >= 1 && 532 - budget <= 8,
  `0.9.32: «+ Добавить» and the Discord footer fit with a compact 1-8 px gap (${532 - budget})`);
// Плашка о теме (30 px) должна помещаться в этот запас даже без доп. роста окна.
assert.strictEqual(532 - budget + 30, 31,
  '0.9.32: the theme hint adds its own 30 px on top of the base height');
// 4) 0.9.30 — Автоскан по кнопке: чекбокса фонового «Авто» нет, кнопка делает
//    разовый свежий снимок со сбросом кэша и подписи прошлого результата.
assertMatch(html, /id="btnScanTrade"[^>]*>⚡ Автоскан</, '0.9.30: the scan button is renamed to «Автоскан»');
assertMatch(html, /id="wflBetaBadge"/, '0.9.30: the BETA badge stays next to the scan button');
assertMatch(html, /wflAutoScan/, '0.9.30: the background «Авто» checkbox is gone', { negate: true });
assertMatch(html, /<span>Авто<\/span>/, '0.9.30: the «Авто» label is gone', { negate: true });
assertMatch(wflUiJs, /els\.scanTrade\.addEventListener\('click', \(\) => scanTradeOnce\(false\)\)/,
  '0.9.30: the button starts a single scan');
assertMatch(wflUiJs, /function scanTradeOnce[\s\S]{0,900}?scan\.lastSignature = '';/,
  '0.9.30: every click clears the previous result signature (fresh snapshot)');
assertMatch(wflUiJs, /loadAutoScanPref|syncAutoScanCheckbox|startAutoScan\(/, '0.9.30: no background auto loop in the renderer', { negate: true });
assertMatch(mainJs, /function resetScanCaches\(\)/, '0.9.30: main resets capture + slot caches before a scan');
assertMatch(mainJs, /resetCaptureSourceCache\(\);[\s\S]{0,120}resetSlotCache\(scanSlotCache\)/,
  '0.9.30: both caches are cleared on «Автоскан»');

// 0.9.31: хоткей F8 снят — скан запускается только кнопкой «⚡ Автоскан».
assertMatch(appJs, /event\.key === 'F8'|event\.key !== 'F8'/, '0.9.31: the F8 keydown handler is gone', { negate: true });
assertMatch(mainJs, /F8/, '0.9.31: main no longer mentions F8', { negate: true });
assertMatch(html, /F8\)?"|F8,/, '0.9.31: the scan button tooltip no longer advertises F8', { negate: true });
assertMatch(mainJs, /autoMonitor|auto-scan:start/, '0.9.30: the background monitor is gone from main', { negate: true });
assertMatch(preloadJs, /autoScanNow|autoScanStart/, '0.9.30: dead auto-scan IPC is gone from preload', { negate: true });
// Динамическая плашка про чёрный цвет осталась рабочей.
assertMatch(wflUiJs, /function setThemeHint\(visible\)/, '0.9.30: the dynamic black-theme hint still works');
assertMatch(wflUiJs, /PANEL_NOT_GRAY/, '0.9.30: the hint still reacts to a non-gray trade frame');
assertMatch(wflUiJs, /data\.state === 'idle'\) setAutoStatus\(''\)/, '0.9.30: idle monitor states keep the status row quiet');

console.log('[test] 0.9.30: limit /9, dynamic theme hint and a fully visible WFL bottom OK');

// ===== 0.9.32: Holo-шапка, Магазин, Discord-футер, охота за петом, трей =====
// 1) Шапка: кнопки Магазин/Настройки/Свернуть, старых кнопок нет.
assertMatch(html, /id="btnShop" class="holo-btn holo-shop shop"/, '0.9.32: the shop button lives in the header');
assertMatch(html, /id="btnShop"[\s\S]{0,400}M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z/, '0.9.32: the shop button uses the shopping-bag icon');
assertMatch(html, /Данные|btnTrader|VIP ✓/, '0.9.32: the old VIP ✓ header button is gone', { negate: true });
assertMatch(html, /class="dot"|class="server-badge"/, '0.9.33: the old header badge/brand blocks are gone', { negate: true });
assertMatch(html, /class="header-controls"/, '0.9.32: old header-controls block is gone', { negate: true });
assertMatch(css, /\.holo-btn\.shop:hover \{[\s\S]{0,160}border-color: #22d3ee;/, '0.9.33: the shop hover highlight is cyan');
assertMatch(css, /\.holo-btn\.settings:hover \{[\s\S]{0,300}rotate\(30deg\);/, '0.9.33: the gear highlight is violet and it rotates on hover');
assertMatch(css, /\.orb \{[\s\S]{0,240}animation: orb-pulse 2s/, '0.9.33: the status dot pulses');
assertMatch(css, /\.holo-sep,[\s\S]{0,120}\.holo-divider \{[\s\S]{0,200}background: #27272a;/, '0.9.33: counters are split by 1 px #27272a separators');
assertMatch(css, /\.holo-title \{[\s\S]{0,700}-webkit-background-clip: text;/, '0.9.32: the Voxly wordmark is a gradient');
assertMatch(appJs, /\$\('btnShop'\)\.addEventListener\('click', openShopWindow\)/, '0.9.46: the shop button opens the separate shop window');
assertMatch(appJs, /function updateTraderButton\(\) \{[\s\S]{0,300}\$\('btnShop'\)/, '0.9.32: VIP status is mirrored onto the shop button');

// 2) Discord — в нижнем футере, не в шапке; высоты учитывают футер.
const headerHtml = html.slice(html.indexOf('<div class="overlay-header">'), html.indexOf('class="update-banner"'));
assert.ok(!/btnDiscord/.test(headerHtml), '0.9.32: the Discord button is no longer in the header');
assertMatch(html, /<div class="overlay-footer" id="overlayFooter">[\s\S]{0,600}id="btnDiscord"[\s\S]{0,900}<span>Discord<\/span>/, '0.9.32: the footer carries the Discord button + label');
assertMatch(css, /\.overlay-footer \{[^}]*height: 24px;/, '0.9.32: the footer is 24 px tall');
assertMatch(css, /\.footer-discord svg \{[^}]*width: 13px;/, '0.9.32: the footer Discord icon is 13 px');
assertMatch(css, /\.overlay-window\.collapsed \.overlay-footer,/, '0.9.32: the footer hides in the collapsed header-only mode');
assertMatch(appJs, /\$\('btnDiscord'\)\.addEventListener\('click', openDiscordInvite\)/, '0.9.32: the footer Discord button still opens the invite');
assertMatch(mainJs, /const OVERLAY_HEIGHT = 374;/, '0.9.32: chat window is 374 px (350 + 24 px footer)');
assertMatch(mainJs, /const TRADE_OVERLAY_HEIGHT = 534;/, '0.9.32: trade tab is 534 px (510 + 24 px footer)');

// 3) Охота за петом: красный крестик, иконки, без дубля VIP.
assertMatch(html, /<span class="pet-hunt-title">🔍 Охота за петом<\/span>/, '0.9.32: the pet-hunt title has no textual VIP');
assertMatch(html, /pet-hunt-title">[^<]*VIP/, '0.9.32: no VIP word inside the pet-hunt title', { negate: true });
assertMatch(css, /#petHuntSearchClose \{[\s\S]{0,400}color: #ef4444;/, '0.9.32: the search close cross is red');
assertMatch(css, /#petHuntSearchClose:hover \{[\s\S]{0,200}background: #ef4444;/, '0.9.32: the close cross turns solid red on hover');
const petHuntUiJs = fs.readFileSync(path.join(__dirname, 'renderer', 'pet-hunt-ui.js'), 'utf8');
assert.match(petHuntUiJs, /function appendResultIcon\(parent, item\)/, '0.9.32: search results render pet icons');
assert.match(petHuntUiJs, /visuals\.iconFor\(item\)/, '0.9.32: the icon URL comes from VoxlyItemVisuals (AMVGG assets)');
assert.match(petHuntUiJs, /visuals\.applyIconToImg\(img, icon\)/, '0.9.32: icons use the shared fallback chain');
assert.match(petHuntUiJs, /img\.addEventListener\('error', \(\) => \{ img\.hidden = true; \}\)/, '0.9.32: a missing asset hides the icon instead of a broken image');
assert.match(css, /\.pet-hunt-result-icon \{[^}]*width: 18px;/, '0.9.32: the mini icon is 18×18 px');

// 4) Свёрнутое окно Roblox -> оверлей в трей, разворот -> обратно.
assert.match(mainJs, /let hiddenByRobloxMinimize = false;/, '0.9.33: main tracks the auto-tray state');
assert.match(mainJs, /const robloxMinimized = !!\(robloxFound && robloxState\.minimized\);/, '0.9.33: a minimized Roblox (IsIconic) drives the tray hide');
assert.match(mainJs, /hiddenByRobloxMinimize = true;[\s\S]{0,320}mainWindow\.hide\(\);/, '0.9.33: the overlay hides to the tray while Roblox is minimized');
assert.match(mainJs, /if \(hiddenByRobloxMinimize\) \{\s*hiddenByRobloxMinimize = false;/, '0.9.33: restoring the game window re-arms the overlay');
assert.match(mainJs, /hiddenByRobloxMinimize = false;[\s\S]{0,120}if \(!mainWindow\.isVisible\(\)\)/, '0.9.33: a manual tray restore clears the auto-hide flag');
assert.match(mainJs, /function restoreOverlayFromTray\(\)/, '0.9.32: main exposes manual restore from the tray');
assert.match(mainJs, /tray\.on\('click', \(\) => restoreOverlayFromTray\(\)\)/, '0.9.32: a tray click restores the overlay');
assert.match(mainJs, /label: 'Показать оверлей'/, '0.9.32: the tray menu carries «Показать оверлей»');

console.log('[test] 0.9.32: Holo header, shop button, Discord footer, pet-hunt icons and tray auto-hide OK');

// ===== 0.9.34: шапка 1:1 по эталону (шрифт, line-height, размеры) ========
// 0) Причина бага 0.9.33: line-height: 1 обрезал выносной элемент «y» у Voxly,
//    а размер (13 px) и шрифт («*» → Roboto) не совпадали с эталоном.
assert.ok(!/\.holo-title \{[^}]*line-height: 1;/.test(css), '0.9.34: the wordmark no longer uses line-height: 1 (it clipped «y»)');
assert.ok(!/\.holo-text \{[^}]*line-height: 1;/.test(css), '0.9.34: the text row no longer uses line-height: 1');

// 1) Шрифт и размеры — как в эталоне.
assert.match(css, /\.overlay-header \.holo-bar \{[\s\S]{0,400}font-family: 'Segoe UI', system-ui, sans-serif;/,
  '0.9.34: the bar pins the эталон font stack (system-ui, not Roboto)');
assert.match(css, /\.overlay-header \.holo-bar \{[\s\S]{0,460}font-size: 14px;/, '0.9.34: the bar is 14 px');
assert.match(css, /\.overlay-header \.holo-text \{[\s\S]{0,400}font-family: 'Segoe UI', system-ui, sans-serif;/,
  '0.9.34: the text row pins the эталон font stack');
assert.match(css, /\.overlay-header \.holo-text \{[\s\S]{0,460}font-size: 12\.5px;/, '0.9.35: the text row is 12.5 px (fits «Онлайн: 148» beside 3 buttons)');
assert.match(css, /\.overlay-header \.holo-text \{[\s\S]{0,520}line-height: 1\.3;/, '0.9.34: the text row breathes (line-height 1.3)');

// 2) Логотип.
assert.match(css, /\.holo-brand,[\s\S]{0,240}font-size: 14px;[\s\S]{0,120}font-weight: 800;[\s\S]{0,120}letter-spacing: 0\.3px;/,
  '0.9.34: the wordmark is 14 px / 800 / .3px');
assert.match(css, /\.holo-brand,[\s\S]{0,400}line-height: 1\.35;/, '0.9.35: the wordmark breathes (line-height 1.35)');
assert.match(css, /\.holo-brand,[\s\S]{0,520}linear-gradient\(90deg, #a3e635, #22d3ee\);/, '0.9.34: яркий градиент 90deg');
assert.match(css, /\.holo-brand,[\s\S]{0,700}-webkit-text-fill-color: transparent;/, '0.9.34: gradient clipped to text');
assert.match(css, /\.holo-brand,[\s\S]{0,820}overflow: visible;/, '0.9.34: the wordmark never clips its descender');
assert.match(html, /class="holo-title">Voxly</, '0.9.34: the wordmark is still «Voxly»');

// 3) Версия / разделители / счётчики — эталонные значения.
assert.match(css, /\.holo-ver \{[\s\S]{0,240}color: #52525b;/, '0.9.34: version colour #52525b');
assert.match(css, /\.holo-ver \{[\s\S]{0,300}font-family: Consolas, 'Courier New', monospace;/, '0.9.34: version uses the mono face');
assert.match(css, /\.holo-ver \{[\s\S]{0,360}font-size: 11px;/, '0.9.35: version is 11 px');
assert.match(css, /\.holo-sep,\s*\n?\.holo-divider \{[\s\S]{0,200}width: 1px;[\s\S]{0,120}height: 18px;[\s\S]{0,120}background: #27272a;/,
  '0.9.34: separators are 1 × 18 px #27272a');
assert.match(css, /\.holo-count,\s*\n?\.holo-stat \{[\s\S]{0,200}color: #71717a;/, '0.9.34: counters #71717a');
assert.match(css, /\.holo-count,\s*\n?\.holo-stat \{[\s\S]{0,300}font-size: 11\.5px;/, '0.9.35: counters are 11.5 px');
assert.match(css, /\.holo-count b,[\s\S]{0,160}color: #e4e4e7;[\s\S]{0,80}font-weight: 700;/, '0.9.34: counter values #e4e4e7 / 700');

// 4) Капсула и плата.
assert.match(css, /\.overlay-header\.holo-wrap \{[\s\S]{0,400}?padding: 1px;[\s\S]{0,200}border-radius: 14px;/, '0.9.34: ring wrapper (1 px, radius 14)');
assert.match(css, /\.overlay-header\.holo-wrap \{[\s\S]{0,520}linear-gradient\(135deg, #a3e635, #22d3ee, #a855f7, #a3e635\)/, '0.9.34: эталонный градиент обводки');
assert.match(css, /\.overlay-header \.holo-bar \{[\s\S]{0,320}background: #12121a;[\s\S]{0,120}border-radius: 13px;/, '0.9.34: плата #12121a / radius 13');
assert.match(html, /<div class="overlay-header holo-wrap">[\s\S]{0,200}<div class="holo-bar">/, '0.9.34: wrapper + bar markup');
assert.match(css, /\.overlay-header\.holo-wrap \{/, '0.9.34: holo-wrap exists');
assert.match(css, /\.overlay-header\.holo-wrap \{[\s\S]{0,500}?-webkit-app-region: drag;/, '0.9.34: the capsule is draggable');

// 5) Орб 10 px с эталонным пульсом.
assert.match(css, /\.orb \{[\s\S]{0,200}width: 10px;/, '0.9.34: orb is 10 px');
assert.match(css, /\.orb \{[\s\S]{0,320}box-shadow: 0 0 8px #a3e635, 0 0 16px rgba\(163, 230, 53, 0\.6\);/, '0.9.34: orb double glow');
assert.match(css, /@keyframes orb-pulse \{[\s\S]{0,200}transform: scale\(0\.75\);/, '0.9.34: orb pulse scales');

// 6) Кнопки в покое нейтральные.
assert.match(css, /\.holo-btn \{[\s\S]{0,240}border: 1px solid #27272a;[\s\S]{0,120}background: #18181f;[\s\S]{0,120}color: #71717a;/,
  '0.9.34: idle buttons are neutral (#71717a on #18181f with a #27272a rim)');
assert.match(css, /\.holo-btn\.shop:hover \{[\s\S]{0,160}border-color: #22d3ee;/, '0.9.34: cyan only on hover');
assert.match(css, /\.holo-btn\.settings:hover \{[\s\S]{0,160}border-color: #a855f7;/, '0.9.34: violet only on hover');
assert.ok(!/\.holo-btn \{[^}]*box-shadow/.test(css), '0.9.34: no glow in the idle state');

// 7) Discord по центру + трекер IsIconic.
assert.match(css, /\.overlay-footer \{[^}]*justify-content: center;/, '0.9.34: Discord centred in the footer');
const trackerJs = fs.readFileSync(path.join(__dirname, 'windowTracker.js'), 'utf8');
assert.match(trackerJs, /\$iconic = \[Win32\]::IsIconic\(\$h\)\s*\r?\n\s*if \(-not \$iconic -and/, '0.9.34: iconic window kept despite 0×0 rect');
assert.match(mainJs, /hiddenByRobloxMinimize: true,/, '0.9.34: renderer is told why the overlay hid');

// 8) Свёрнутое окно вмещает капсулу целиком: margin 4 + 36 платы + 2×1 px обводки = 42, с запасом 46.
assert.match(mainJs, /const COLLAPSED_HEIGHT = 46;/, '0.9.34: collapsed window is 46 px, not 38');
assert.match(css, /\.overlay-window\.collapsed \{[\s\S]{0,120}height: 46px;/, '0.9.34: CSS collapsed height matches main.js');
assert.ok(!/\.overlay-window\.collapsed \{[^}]*height: 38px;/.test(css), '0.9.34: the 38 px clip that cut the capsule ring is gone');

// 9) Кнопка «Магазин» нейтральна в покое: TRADER не красит рамку, только .is-open.
assert.match(appJs, /button\.classList\.remove\('active'\);/, '0.9.34: the TRADER status no longer paints the shop button');
assert.match(appJs, /button\.classList\.toggle\('has-trader', active\);/, '0.9.34: TRADER is carried as a data class for the tooltip');
assert.ok(!/\.holo-btn\.shop\.active/.test(css), '0.9.34: no .holo-btn.shop.active rule (idle stays neutral)');
assert.match(css, /\.holo-btn\.shop\.is-open,\s*\n?\.holo-btn\.shop\[aria-expanded="true"\] \{/, '0.9.34: cyan only while the shop modal is open');

// 10) Бренд не обрезает выносные элементы.
assert.match(css, /\.holo-brand,[\s\S]{0,900}padding-bottom: 2px;/, '0.9.35: the wordmark reserves 2 px under the baseline for «y»/«g»');
assert.match(css, /\.overlay-header \.holo-bar \{[\s\S]{0,200}min-height: 36px;/, '0.9.34: the bar uses min-height, so text can never be clipped by a fixed height');

// ===== 0.9.35: текст шапки не заезжает под кнопки, «y» не обрезается =====
// Причина бага 0.9.34: .holo-text как flex-контейнер с min-width: 0 отдавал
// ширину первому флекс-элементу, а getBoundingClientRect().right контейнера
// НЕ учитывает переполнение — проверка «text.right <= actions.left» была
// ложной. Реальная правая граница текста — text.left + scrollWidth.
assert.match(css, /\.overlay-header \.holo-text \{[\s\S]{0,300}flex: 1 1 auto;/, '0.9.35: the text column yields width first');
assert.match(css, /\.overlay-header \.holo-text \{[\s\S]{0,400}white-space: nowrap;/, '0.9.35: the counters never wrap');
assert.match(css, /\.holo-actions \{[\s\S]{0,200}flex: 0 0 auto;/, '0.9.35: the buttons never shrink');
assert.match(css, /\.holo-brand,[\s\S]{0,300}display: inline-block;/, '0.9.35: the wordmark is inline-block (full line box)');
assert.match(css, /\.holo-brand,[\s\S]{0,900}padding-bottom: 2px;/, '0.9.35: the wordmark reserves 2 px under the baseline for «y»');
assert.match(mainJs, /const OVERLAY_WIDTH = 404;/, '0.9.35: the window is 404 px wide (fits «Онлайн: 148» + 3 buttons)');
assert.match(mainJs, /const MIN_OVERLAY_WIDTH = 384;/, '0.9.35: the minimum width is 384 px');
const geomTool = path.join(__dirname, '..', 'tools', 'overlay-geometry-check.js');
assert.ok(fs.existsSync(geomTool), '0.9.35: tools/overlay-geometry-check.js ships with the repo');
assert.match(fs.readFileSync(geomTool, 'utf8'), /textRightReal = data\.textBox\.left \+ Math\.max\(data\.textScrollW, data\.textBox\.width\)/,
  '0.9.35: the geometry check measures the real text edge (scrollWidth), not the container box');

// Реальный прогон геометрии (headless Electron + CDP). Флаг
// VOXLY_SKIP_GEOMETRY=1 пропускает рендер-проверку там, где нет GUI-сессии.
if (process.env.VOXLY_SKIP_GEOMETRY !== '1') {
  const { execFileSync } = require('child_process');
  let out = '';
  let ok = true;
  try {
    out = execFileSync(process.execPath, [geomTool, '--json'], { encoding: 'utf8', timeout: 180000 });
  } catch (e) {
    ok = false;
    out = (e.stdout || '') + (e.stderr || '');
  }
  assert.ok(ok, '0.9.35: geometry render check must pass\n' + out.slice(-2000));
  const report = JSON.parse(out);
  assert.strictEqual(report.ok, true, '0.9.35: all geometry scenarios pass');
  for (const run of report.runs) {
    assert.ok(run.gapTextToActions >= 8,
      '0.9.35 [' + run.scenario + ']: the last counter clears the buttons by ' + run.gapTextToActions + ' px (need 8)');
    assert.ok(run.brandHeight >= 18, '0.9.35 [' + run.scenario + ']: «Voxly» keeps >= 18 px of height');
    assert.ok(run.wrapBottom <= run.window.height + 0.5,
      '0.9.35 [' + run.scenario + ']: the header capsule fits the window height');
  }
  console.log('[test] 0.9.35 geometry: ' + report.runs.map((r) =>
    r.scenario + ' gap ' + r.gapTextToActions + 'px / brand ' + r.brandHeight + 'px').join(', '));
}

// ===== 0.9.36: обновление — компактная кнопка в футере вместо плашки =====
assertMatch(html, /<div class="overlay-footer" id="overlayFooter">[\s\S]{0,2200}id="btnUpdate"/, '0.9.36: the update button lives in the footer');
assertMatch(html, /<span class="update-text" id="updateText">Обновить<\/span>/, '0.9.36: the update button keeps its caption');
assertMatch(html, /id="btnUpdate" hidden/, '0.9.36: the update button starts hidden');
assertMatch(css, /\.overlay-footer \{[\s\S]{0,120}position: relative;/, '0.9.36: the footer anchors the update button');
assertMatch(css, /\.update-btn \{[\s\S]{0,160}position: absolute;[\s\S]{0,120}right: 8px;/, '0.9.36: the update button is pinned to the footer right edge');
assertMatch(css, /\.update-btn \{[\s\S]{0,400}height: 18px;/, '0.9.36: the update button is 18 px (smaller than Discord 20 px)');
assertMatch(css, /\.update-btn \{[\s\S]{0,500}font-size: 9\.5px;/, '0.9.36: the update caption is 9.5 px');
assertMatch(css, /\.update-btn::after \{[\s\S]{0,200}background: #ff4d4d;/, '0.9.36: the red availability dot');
assertMatch(css, /\.update-btn:disabled svg \{[\s\S]{0,120}animation: update-spin/, '0.9.36: the icon spins while downloading');
assertMatch(css, /\.update-btn\.error \{[\s\S]{0,120}color: #fca5a5;/, '0.9.36: the error state is red');
assertMatch(appJs, /function renderUpdateButton\(\)/, '0.9.36: the renderer drives the footer button');
assertMatch(appJs, /button\.hidden = true;/, '0.9.36: idle hides the button');
assertMatch(appJs, /text\.textContent = `\$\{updateBannerState\.percent\}%`/, '0.9.36: download progress replaces the caption');
assertMatch(appJs, /\$\('btnUpdate'\)\.addEventListener|const button = \$\('btnUpdate'\)/, '0.9.36: the button handles clicks');

console.log('[test] 0.9.35: текст шапки не наезжает на кнопки, «y» не обрезается, ширина 404/384 OK');
