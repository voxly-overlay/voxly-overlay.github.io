'use strict';

// ============================================================================
// 0.9.12 — сайт: демо-виджет приведён к виду оверлея.
//
// Проверяем без браузера (стабильно в CI):
//   1. демо публикует трейд БЕЗ префикса «WFL:» и в формате оверлея
//      «Отдаю … → Мне дают …»;
//   2. в ленте демо есть визуализация [иконка] Имя [M][N][F][R]:
//      парсер renderTradeText() и локальные иконки assets/pets/*.webp;
//   3. шапка демо: Discord с иконкой, «VIP ✓», ⚙️ и ▲ (сворачивание);
//   4. на сайте нет номеров версий и дат (только вечная ссылка на GitHub).
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const DEMO = fs.readFileSync(path.join(SITE, 'demo.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(SITE, 'style.css'), 'utf8');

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

console.log('site-demo — демо-виджет соответствует оверлею 0.9.12');

/* ===== 1. Формат публикуемого трейда ===================================== */

check('демо публикует трейд без префикса «WFL:»', () => {
  assert.ok(!/text:\s*'WFL:/.test(DEMO), 'в demo.js остался текст сообщения с «WFL:»');
  assert.ok(!/WFL:\s*отдаю/i.test(DEMO), 'остался старый формат «WFL: отдаю»');
});

check('демо использует формат оверлея «Отдаю … → Мне дают …»', () => {
  assert.ok(/text:\s*'Отдаю '\s*\+\s*sideText\(state\.give\)\s*\+\s*' → Мне дают '\s*\+\s*sideText\(state\.get\)/.test(DEMO),
    'нет строки «Отдаю … → Мне дают …»');
});

/* ===== 2. Визуализация предметов ========================================= */

check('в demo.js есть парсер [иконка] Имя [бейджи]', () => {
  assert.ok(/function renderTradeText/.test(DEMO), 'нет renderTradeText()');
  assert.ok(/function badgeLetters/.test(DEMO), 'нет badgeLetters()');
  assert.ok(/vx-item-icon/.test(DEMO), 'иконка не создаётся');
  assert.ok(/vx-tag/.test(DEMO) && /vx-badge/.test(DEMO), 'бейджи не создаются');
  assert.ok(/assets\/pets\//.test(DEMO), 'иконки не берутся из локальной папки assets/pets');
});

check('бейджи рисуются ПОСЛЕ имени (img → item → tag)', () => {
  const fn = DEMO.slice(DEMO.indexOf('function emitPet'), DEMO.indexOf('function renderTradeText'));
  const imgAt = fn.indexOf("img.className = 'vx-item-icon'");
  const itemAt = fn.indexOf("el('span', 'vx-item'");
  const tagAt = fn.indexOf('badgeNode(letters)');
  assert.ok(imgAt !== -1 && itemAt !== -1 && tagAt !== -1, 'структура emitPet не найдена');
  assert.ok(imgAt < itemAt && itemAt < tagAt, `порядок неверный: img=${imgAt} item=${itemAt} tag=${tagAt}`);
});

check('текст сообщения собирается только через DOM-узлы (без innerHTML)', () => {
  const fn = DEMO.slice(DEMO.indexOf('function renderTradeText'), DEMO.indexOf('function tradeMessage'));
  assert.ok(!/innerHTML/.test(fn), 'в renderTradeText используются innerHTML');
  assert.ok(/createTextNode/.test(fn), 'нет createTextNode для пользовательского текста');
});

check('иконки петов лежат локально и не тянутся с внешних сайтов', () => {
  const pets = path.join(SITE, 'assets', 'pets');
  assert.ok(fs.existsSync(pets), 'нет папки site/assets/pets');
  const need = ['frost-dragon', 'cow', 'turtle', 'ride-a-pet-potion', 'cryptid',
    'kitsune', 'shark-puppy', 'bat-dragon', 'owl', 'parrot', 'safari-egg'];
  for (const slug of need) {
    const f = path.join(pets, slug + '.webp');
    assert.ok(fs.existsSync(f), `нет ${slug}.webp`);
    const head = fs.readFileSync(f).subarray(0, 12);
    assert.strictEqual(head.toString('latin1', 0, 4), 'RIFF', `${slug}.webp не RIFF`);
    assert.strictEqual(head.toString('latin1', 8, 12), 'WEBP', `${slug}.webp не WebP`);
  }
});

/* ===== 3. Шапка демо ===================================================== */

check('шапка: Discord с SVG-иконкой, «VIP ✓», ⚙️ и ▲', () => {
  assert.ok(/vxl__hbtn--discord/.test(INDEX), 'нет класса кнопки Discord');
  assert.ok(/vxl__hbtn-ico/.test(INDEX) && /<svg/.test(INDEX), 'у Discord нет иконки');
  assert.ok(/vxl__hbtn--vip[^>]*>VIP <span class="vxl__hbtn-check"/.test(INDEX), 'у VIP нет «✓»');
  assert.ok(/id="vxl-settings-btn"/.test(INDEX), 'нет кнопки ⚙️');
  assert.ok(/id="vxl-collapse-btn"/.test(INDEX), 'нет кнопки сворачивания ▲');
  assert.ok(/▲/.test(INDEX), 'кнопка сворачивания без «▲»');
});

check('кнопка ▲ сворачивает демо (обработчик + CSS)', () => {
  assert.ok(/vxl-collapse-btn/.test(DEMO) && /is-collapsed/.test(DEMO), 'нет обработчика сворачивания');
  assert.ok(/\.vxl\.is-collapsed .vxl__tabs/.test(CSS), 'нет CSS-правила для свёрнутого состояния');
});

check('в шапке демо нет номера версии', () => {
  const head = INDEX.slice(INDEX.indexOf('class="vxl__head"'), INDEX.indexOf('class="vxl__head"') + 900);
  assert.ok(!/[vV]\d+\.\d+/.test(head), 'в шапке демо есть номер версии');
});

/* ===== 4. На сайте нет версий и дат ====================================== */

check('на страницах сайта нет номеров версий вида v0.9.x', () => {
  const files = ['index.html', 'rules.html', 'terms.html', 'demo.js', 'style.css'];
  for (const name of files) {
    const text = fs.readFileSync(path.join(SITE, name), 'utf8');
    // «0.9.12» в комментариях кода допустимо только как версия ПО в коде,
    // но на публикуемых страницах версия быть не должна.
    const visible = name.endsWith('.html')
      ? text.replace(/<!--[\s\S]*?-->/g, '')
      : '';
    assert.ok(!/v\d+\.\d+\.\d+/.test(visible), `${name}: найден номер версии vX.Y.Z`);
  }
});

check('ссылки на релизы/скачивание — вечные (releases/latest)', () => {
  const downloads = INDEX.match(/href="([^"]*releases[^"]*)"/g) || [];
  assert.ok(downloads.length > 0, 'на сайте нет ссылок на релизы');
  for (const raw of downloads) {
    // Допустимы две «вечные» формы: файл релиза (releases/latest/download/…)
    // и страница последнего релиза (releases/latest). Обе не прибиты к тегу.
    const href = raw.replace(/^href="|"$/g, '');
    assert.ok(/\/releases(\/latest(\/download(\/[^\/]+)?)?)?\/?$/.test(href), `ссылка не вечная: ${href}`);
    assert.ok(!/releases\/tag\/v\d/.test(href), `ссылка прибита к тегу: ${href}`);
    assert.ok(!/releases\/download\/v\d/.test(href), `ссылка прибита к версии: ${href}`);
  }
});

/* ===== 5. Паритет с client/renderer (демо = оверлей) ====================== */

check('шапка: индикатор + «Voxly • Сервер: N | Онлайн: N» одной строкой', () => {
  assert.ok(/class="vxl__badge"[\s\S]{0,200}class="vxl__dot"/.test(INDEX), 'нет зелёного индикатора в шапке');
  assert.ok(/Voxly • Сервер: <b>12<\/b> \| Онлайн: <b>148<\/b>/.test(INDEX), 'нет строки «Voxly • Сервер: 12 | Онлайн: 148»');
});

check('вкладки: активная — голубой #38bdf8, WFL прижат вправо', () => {
  assert.ok(/\.vxl__tab\.is-active\s*\{[^}]*border-bottom-color:\s*#38bdf8/.test(CSS), 'активная вкладка не голубая');
  assert.ok(!/\.vxl__tab\.is-active\s*\{[^}]*var\(--amber\)/.test(CSS), 'у активной вкладки остался оранжевый акцент');
  assert.ok(/\.vxl__tab--wfl\s*\{\s*margin-left:\s*auto/.test(CSS), 'WFL не прижат вправо');
  assert.ok(/data-tab-btn="wfl"/.test(INDEX), 'нет вкладки WFL');
});

check('блок правил Voxly сверху ленты обеих вкладок', () => {
  assert.ok(/function rulesNotice/.test(DEMO), 'нет rulesNotice()');
  assert.ok(/🛡️ Правила Voxly: запрещены мат, оскорбления, обман \(скам\), любая реклама и ссылки на социальные сети\/соцсети/.test(DEMO),
    'текст правил не совпадает');
  const body = DEMO.slice(DEMO.indexOf('function rulesNotice'), DEMO.indexOf('rulesNotice(serverChat)'));
  assert.ok(/insertBefore\(row,\s*chat\.firstChild\)/.test(body), 'правила добавляются не сверху ленты');
  assert.ok(/rulesNotice\(serverChat\)/.test(DEMO) && /rulesNotice\(tradeChat\)/.test(DEMO), 'правила не в обеих лентах');
  assert.ok(/\.vxl__msg--rules[^}]*font-style:\s*italic/.test(CSS), 'блок правил не курсивный');
});

check('строки: TRADER перед ником, ник с двоеточием, текст в той же строке', () => {
  const fn = DEMO.slice(DEMO.indexOf('function tradeMessage'), DEMO.indexOf('function syncGoButtons'));
  assert.ok(fn.indexOf("el('span', 'vxl__badge-vip', 'TRADER')") < fn.indexOf("el('span', 'vxl__nick"),
    'бейдж TRADER должен идти до ника');
  assert.ok(/opts\.nick \+ ':'/.test(fn), 'у ника нет двоеточия');
  assert.ok(/vxl__text[\s\S]{0,80}display:\s*inline/.test(CSS), 'текст сообщения не inline (рвётся на строки)');
  assert.ok(!/text:\s*'WFL:/.test(DEMO), 'в демо вернулся префикс WFL:');
  assert.ok(/\.vx-item-icon\s*\{[^}]*display:\s*inline-block/.test(CSS), 'иконка пета должна быть inline-block');
});

check('Go — компактная зелёная пилюля в конце строки (15px в строке)', () => {
  const go = CSS.slice(CSS.indexOf('.vxl__go {'), CSS.indexOf('.vxl__go:hover'));
  assert.ok(/height:\s*15px/.test(go), 'высота Go не 15px');
  assert.ok(/background:\s*#16a34a/.test(go), 'Go не зелёная');
  assert.ok(!/vxl__go-row/.test(CSS), 'остался отдельный ряд Go');
  assert.ok(/row\.appendChild\(go\)/.test(DEMO), 'Go не добавляется в строку сообщения');
});

check('иконки Hedgehog и Pelican есть и распознаются', () => {
  for (const slug of ['hedgehog', 'pelican']) {
    const f = path.join(SITE, 'assets', 'pets', slug + '.webp');
    assert.ok(fs.existsSync(f), `нет ${slug}.webp`);
    const head = fs.readFileSync(f).subarray(0, 12);
    assert.strictEqual(head.toString('latin1', 0, 4), 'RIFF', `${slug}.webp не RIFF`);
  }
  assert.ok(/Hedgehog:\s*'hedgehog'/.test(DEMO) && /Pelican:\s*'pelican'/.test(DEMO), 'нет слогов иконок');
  assert.ok(/text:\s*'Отдаю FR Owl → Мне дают NFR Frost Dragon'/.test(DEMO), 'нет демо-сделки Owl/Frost Dragon');
  assert.ok(/text:\s*'Отдаю MFR Hedgehog → Мне дают NFR Pelican'/.test(DEMO), 'нет демо-сделки Hedgehog/Pelican');
});

check('панель «Охота за петом»: заголовок, один VIP-бейдж, 🔔, +, подсказка', () => {
  assert.ok(/id="vxl-hunt"/.test(INDEX), 'нет панели охоты');
  assert.ok(/>Охота за петом<\/span>/.test(INDEX), 'нет заголовка охоты');
  // 0.9.31: «VIP» в заголовке убран — бейдж ровно один (класс vxl__hunt-vip).
  assert.ok(!/Охота за петом VIP/.test(INDEX), 'в заголовке охоты остался дубль «VIP»');
  assert.ok(/class="vxl__hunt-vip"[^>]*>VIP</.test(INDEX), 'нет оранжевого VIP-бейджа');
  assert.ok(/id="vxl-hunt-sound"[^>]*>|type="checkbox" id="vxl-hunt-sound"/.test(INDEX), 'нет колокольчика');
  assert.ok(/id="vxl-hunt-add"/.test(INDEX), 'нет кнопки +');
  assert.ok(/Добавьте до 3 петов — сообщения с ними подсветятся/.test(INDEX), 'нет подсказки охоты');
  assert.ok(/function applyHunt/.test(DEMO) && /is-hunt-hit/.test(DEMO), 'охота не подсвечивает сообщения');
  assert.ok(/huntPanel\.hidden = name !== 'trade'/.test(DEMO), 'панель охоты не привязана к трейд-чату');
});

check('карточка «Автоскан»: акцент «бесплатно для всех» + фрост вместо фракта', () => {
  assert.ok(/<strong class="card__lead">Ручной WFL-калькулятор бесплатен для всех:<\/strong> добавь предметы с обеих сторон и мгновенно узнай, W, F или L\./.test(INDEX),
    'нет акцента на бесплатном калькуляторе / устаревшая формулировка');
  assert.ok(!/видь, W это или L/.test(INDEX), 'осталась старая формулировка «видь, W это или L»');
  assert.ok(!/фракт/.test(INDEX), 'осталась опечатка «фракт»');
  assert.ok(/на сову \+ фрост, WFL\?/.test(INDEX), 'демо-сообщение не исправлено на «фрост»');
});

check('нижняя панель: 😊, плейсхолдеры оверлея, голубая кнопка с самолётиком', () => {
  assert.ok(/id="vxl-emoji-btn"[^>]*>😊</.test(INDEX), 'нет жёлтой кнопки 😊');
  assert.ok(/id="vxl-emoji-panel"/.test(INDEX) && /SAFE_EMOJIS/.test(DEMO), 'нет панели эмодзи');
  assert.ok(/'Написать в чат \(ссылки и мат запрещены\)\.'/.test(DEMO), 'нет плейсхолдера сервера');
  assert.ok(/'Кого меняете или ищете\? \(только трейды\)'/.test(DEMO), 'нет плейсхолдера трейд-чата');
  assert.ok(/id="vxl-send"[\s\S]{0,200}<svg/.test(INDEX), 'нет SVG-самолётика в кнопке отправки');
  assert.ok(/\.vxl__send\s*\{[^}]*background:\s*#0284c7/.test(CSS), 'кнопка отправки не голубая');
});

console.log(`\nsite-demo: ${passed} проверок пройдено`);
