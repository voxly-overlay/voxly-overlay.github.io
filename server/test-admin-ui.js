'use strict';

/**
 * 0.9.65 — админ-панель: sticky-topbar + навигация по разделам.
 *
 * Проверяем статикой (без Electron/CDP): в SPА админки появилась
 * панель якорей, у секций есть id, а scroll-margin-top не даёт sticky-
 * topbar закрывать заголовок. Отдельно — что подсветка активного
 * раздела подписана на scroll и работает без лишних перерисовок.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, '..', 'server', 'admin');
const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(ADMIN, 'admin.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[admin-nav] ${name} OK`);
  } catch (err) {
    console.error(`[admin-nav] ${name} FAIL: ${err.message}`);
    process.exitCode = 1;
  }
}

check('html: панель навигации присутствует', () => {
  assert.ok(html.includes('id="sidenav"'), 'нет #sidenav');
  assert.ok(html.includes('class="sidenav-link"'), 'нет ссылок .sidenav-link');
});

check('html: у каждой ссылки навигации есть секция-якорь', () => {
  const links = [...html.matchAll(/class="sidenav-link" data-section="([a-z]+)"/g)].map((m) => m[1]);
  assert.strictEqual(links.length, 4, `ссылок ${links.length}, ожидалось 4`);
  for (const section of links) {
    assert.ok(html.includes(`id="section-${section}"`), `нет id="section-${section}"`);
  }
});

check('html: href ссылки указывает на существующий id', () => {
  const hrefs = [...html.matchAll(/<a href="#(section-[a-z]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 4, `якорных ссылок ${hrefs.length}`);
  for (const id of hrefs) {
    assert.ok(html.includes(`id="${id}"`), `нет элемента #${id}`);
  }
});

check('css: topbar sticky', () => {
  assert.ok(/\.topbar\s*{[^}]*position:\s*sticky/s.test(css), 'topbar не sticky');
});

check('css: scroll-margin-top компенсирует sticky-панели', () => {
  assert.ok(css.includes('#section-reports'), 'нет правил scroll-margin для секций');
  assert.ok(/scroll-margin-top:\s*\d+px/.test(css), 'нет scroll-margin-top');
});

check('css: smooth-скролл отключается при prefers-reduced-motion', () => {
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(css), 'нет media prefers-reduced-motion');
  assert.ok(/scroll-behavior:\s*auto/.test(css), 'smooth-скролл не выключается');
});

check('js: подсветка активного раздела подписана на scroll', () => {
  assert.ok(js.includes('function bindSidenav('), 'нет bindSidenav');
  assert.ok(js.includes("addEventListener('scroll'"), 'нет обработчика scroll');
  assert.ok(js.includes('bindSidenav();'), 'bindSidenav не вызывается в init');
});

check('js: scroll-обработчик не дёргает DOM чаще кадра', () => {
  assert.ok(js.includes('requestAnimationFrame'), 'нет rAF-троттлинга');
});

check('js: заголовок и подвал не дублируют навигацию', () => {
  assert.strictEqual((html.match(/id="sidenav"/g) || []).length, 1, 'навигация продублирована');
});

/* ===== 0.9.65: «Кто сейчас онлайн» ====================================== */

check('html: карточка «Онлайн» открывает список', () => {
  assert.ok(html.includes('id="statOnlineCard"'), 'нет кликабельной карточки онлайн');
  assert.ok(html.includes('id="onlineModal"'), 'нет модалки онлайна');
  assert.ok(html.includes('id="onlineBody"'), 'нет таблицы онлайна');
});

check('html: в списке есть ник, HWID, VIP, комната', () => {
  const modal = html.slice(html.indexOf('id="onlineModal"'));
  for (const header of ['Ник', 'HWID', 'TRADER', 'Комната']) {
    assert.ok(modal.includes(`<th>${header}</th>`), `нет колонки «${header}»`);
  }
});

check('js: список грузится с /api/admin/online', () => {
  assert.ok(js.includes("'/api/admin/online'"), 'нет запроса к /api/admin/online');
  assert.ok(js.includes('function renderOnline('), 'нет renderOnline');
  assert.ok(js.includes('bindOnlineUi();'), 'bindOnlineUi не вызывается в init');
});

check('js: модалка закрывается по Escape и клику по фону', () => {
  assert.ok(/event\.key === 'Escape'/.test(js), 'нет Escape');
  assert.ok(js.includes('if (event.target === modal) closeOnlineModal();'), 'нет закрытия по фону');
});

check('server: /api/admin/online под requireAdmin и по уникальным HWID', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("app.get('/api/admin/online', requireAdmin"), 'эндпоинт без requireAdmin');
  assert.ok(serverSrc.includes('function onlineSnapshot('), 'нет onlineSnapshot');
  assert.ok(/online:\s*totalOnlineCount\(\)/.test(serverSrc), 'stats.online не по уникальным HWID');
  assert.ok(serverSrc.includes('maskHwid('), 'HWID в списке не маскируется');
});

console.log(`\n[admin-nav] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
