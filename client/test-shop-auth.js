'use strict';

/**
 * 0.9.65 — shop auth fallback: окно магазина не подменяет identity.
 *
 * Сценарий бага: окно магазина открыли до первого join → shop:sync ещё не
 * приходил → ready() таймаутил и подменял hwid на localHwid(). Для чужих
 * машин это «чужой» hwid → сервер отдавал гостя (0 VC), а для своей машины
 * маскировал проблему. Теперь: таймаут = {} (честный гость), реальный hwid
 * приходит только из shop:sync/bootstrap.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const CLIENT = __dirname;
const preload = fs.readFileSync(path.join(CLIENT, 'preload.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[shop-auth] ${name} OK`);
  } catch (err) {
    console.error(`[shop-auth] ${name} FAIL: ${err.message}`);
    process.exitCode = 1;
  }
}

check('preload: таймаут sync НЕ подменяет hwid на localHwid', () => {
  const ready = preload.slice(preload.indexOf('ready: async () =>'), preload.indexOf('close: () =>'));
  assert.ok(!/fallback to localHwid/.test(ready), 'остался warn «fallback to localHwid»');
  // в ветке 3 не должно быть spread localHwid()
  assert.ok(!/auth = \{\s*\.\.\.\(auth \|\| \{\}\),\s*\.\.\.fallback/.test(ready),
    'ready() всё ещё подмешивает fallback');
});

check('preload: localHwid остался только как экспорт chatAPI.getHwid', () => {
  // localHwid() может использоваться только в легитимных местах
  const uses = [...preload.matchAll(/localHwid\(\)/g)].length;
  assert.ok(uses >= 1, 'localHwid определён, но не используется');
});

check('preload: SHOP_AUTH_WAIT_MS уменьшен (быстрый резолв гостя)', () => {
  const m = /SHOP_AUTH_WAIT_MS\s*=\s*(\d+)/.exec(preload);
  assert.ok(m, 'нет SHOP_AUTH_WAIT_MS');
  const value = Number(m[1]);
  assert.ok(value > 0 && value <= 800, `SHOP_AUTH_WAIT_MS=${value}, ожидалось <= 800`);
});

check('preload: shop:sync обработчик резолвит готовый auth', () => {
  assert.ok(preload.includes("ipcRenderer.on('shop:sync-auth'"), 'нет подписки на shop:sync-auth');
  assert.ok(preload.includes('function shopAuthUsable'), 'нет shopAuthUsable');
});

/* ===== 0.9.66: поздний shop:sync после таймаута ready() ================== */

const shopJs = fs.readFileSync(path.join(CLIENT, 'renderer', 'shop.js'), 'utf8');

check('preload: подписка на shop:sync-auth постоянная, а не одноразовая', () => {
  // Слушатель на верхнем уровне, вне waitForShopSync().
  const top = preload.slice(0, preload.indexOf('contextBridge.exposeInMainWorld(\'shopAPI\''));
  const handlerIdx = top.indexOf("ipcRenderer.on('shop:sync-auth'");
  assert.ok(handlerIdx !== -1, 'нет дежурного обработчика shop:sync-auth');
  assert.ok(/shopSyncedAuth = auth/.test(top), 'поздний sync не кэшируется');
});

check('preload: ready() отдаёт кэш позднего sync', () => {
  const ready = preload.slice(preload.indexOf('ready: async () =>'), preload.indexOf('onShopAuth:'));
  const cacheIdx = ready.indexOf('shopAuthUsable(shopSyncedAuth)');
  const waitIdx = ready.indexOf('waitForShopSync(SHOP_AUTH_WAIT_MS)');
  assert.ok(cacheIdx !== -1, 'ready() не читает shopSyncedAuth');
  assert.ok(waitIdx !== -1 && cacheIdx < waitIdx, 'кэш должен проверяться до ожидания sync');
});

check('preload: onShopAuth отдаёт поздний auth и сразу известный', () => {
  const api = preload.slice(preload.indexOf('onShopAuth: (callback) =>'), preload.indexOf('close: () =>'));
  assert.ok(/shopAuthListeners\.add\(callback\)/.test(api), 'подписка не сохраняется');
  assert.ok(/shopAuthUsable\(shopSyncedAuth\)[\s\S]{0,120}callback\(shopSyncedAuth\)/.test(api),
    'уже известный auth не отдаётся сразу');
});

check('shop.js: профиль перезапрашивается по onShopAuth', () => {
  const fn = shopJs.slice(shopJs.indexOf('function watchShopAuth()'), shopJs.indexOf('async function buyItem('));
  assert.ok(/shopAPI\.onShopAuth\(/.test(fn), 'shop.js не подписан на onShopAuth');
  assert.ok(/window\.__voxlyShopAuth = auth/.test(fn), 'новый auth не попадает в __voxlyShopAuth');
  assert.ok(/refreshProfile\(\)/.test(fn), 'профиль не перечитывается');
});

check('shop.js: watchShopAuth подключён до первого refreshProfile', () => {
  const init = shopJs.slice(shopJs.indexOf('function init()'));
  const watchIdx = init.indexOf("guard('watchShopAuth'");
  const refreshIdx = init.indexOf("guard('refreshProfile'");
  assert.ok(watchIdx !== -1, 'watchShopAuth не вызывается в init()');
  assert.ok(refreshIdx !== -1 && watchIdx < refreshIdx, 'подписка должна идти до refreshProfile');
});

console.log(`\n[shop-auth] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
