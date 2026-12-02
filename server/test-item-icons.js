'use strict';

// 0.9.6: серверная копия иконок предметов (/api/amvgg-icons/<Name>.webp).
// Чат, пикер поиска WFL и строки «Я отдаю» / «Мне дают» берут картинку с
// того же origin, что и страница, — прямой hotlink amvgg в оверлее не рисовался.
// Здесь проверяем то, что можно проверить без сети: валидацию имени (SSRF),
// путь кеша и форму геттера/обработчика.

const assert = require('assert');
const http = require('http');
const path = require('path');

const proxy = require('./itemIconProxy');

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

check('безопасные имена предметов проходят', () => {
  for (const name of ['Crystal Egg', 'Balloon Unicorn', 'Fly-A-Pet Potion', 'NFR Cow', "Scarecrow Crow's Feet"]) {
    assert.strictEqual(proxy.safeFileNameFromRoute(encodeURIComponent(name)), name, `${name} разрешено`);
  }
});

check('траверсал, слэши и мусор отклоняются (SSRF)', () => {
  const bad = [
    '../../etc/passwd',
    encodeURIComponent('../../server/admin.config.json'),
    encodeURIComponent('c:\\windows\\win.ini'),
    'a/b',
    encodeURIComponent('..'),
    '',
    encodeURIComponent('x'.repeat(200)),
    '%E0%A4%A', // битый percent-encoding
    encodeURIComponent('.hidden')
  ];
  for (const raw of bad) {
    assert.strictEqual(proxy.safeFileNameFromRoute(raw), null, `${raw} отклонено`);
  }
});

check('расширение .webp отбрасывается из имени', () => {
  assert.strictEqual(proxy.safeFileNameFromRoute('Crystal%20Egg.webp'), 'Crystal Egg');
  assert.strictEqual(proxy.safeFileNameFromRoute('Cow.WEBP'), 'Cow');
});

check('кеш лежит внутри server/data/item-icons-cache', () => {
  assert.ok(proxy.CACHE_DIR.endsWith(path.join('data', 'item-icons-cache')), proxy.CACHE_DIR);
});

check('getIconBuffer и handleIconRequest экспортированы', () => {
  assert.strictEqual(typeof proxy.getIconBuffer, 'function');
  assert.strictEqual(typeof proxy.handleIconRequest, 'function');
});

// Обработчик без сети: подсовываем кеш-файл, чтобы проверить отдачу с диска.
function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(buffer) { this.body = buffer; return this; }
  };
}

async function testDiskServe() {
  const fs = require('fs');
  const file = path.join(proxy.CACHE_DIR, 'Crystal Egg.webp');
  const created = !fs.existsSync(file);
  if (created) {
    fs.mkdirSync(proxy.CACHE_DIR, { recursive: true });
    fs.writeFileSync(file, Buffer.from('RIFF0000WEBPVP8 ', 'ascii'));
  }
  try {
    const res = fakeRes();
    await proxy.handleIconRequest({ params: { name: 'Crystal%20Egg.webp' } }, res);
    assert.strictEqual(res.headers['Content-Type'], 'image/webp', 'отдаётся как image/webp');
    assert.ok(Buffer.isBuffer(res.body) && res.body.length, 'тело непустое');
    assert.strictEqual(res.headers['X-Content-Type-Options'], 'nosniff');
    console.log('  ok  handleIconRequest отдаёт файл из кеша как image/webp');
    passed += 1;

    const badRes = fakeRes();
    await proxy.handleIconRequest({ params: { name: encodeURIComponent('../../admin') } }, badRes);
    assert.strictEqual(badRes.statusCode, 400, 'плохое имя -> 400');
    console.log('  ok  handleIconRequest отклоняет небезопасное имя (400)');
    passed += 1;
  } finally {
    if (created) {
      try { fs.rmSync(file, { force: true }); } catch (err) { /* ignore */ }
    }
  }
}

testDiskServe().then(() => {
  console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
  process.exit(process.exitCode || 0);
});
