'use strict';

// ============================================================================
// 0.8.7 — staging-сборка клиента для упаковки в asar.
//
// Что делает:
//   1. копирует whitelisted файлы (из build.files в package.json) в
//      `client/build-staging/` — исходники в `client/` остаются читаемыми;
//   2. минифицирует через esbuild ТОЛЬКО чистый JS нашего кода:
//        main.js, preload.js, updater.js, config.js, autostart.js,
//        logWatcher.js, robloxWatcher.js, windowTracker.js, winRules.js,
//        tradeScanner.js, iconIndexClient.js, renderer/*.js
//      — синтаксис сохраняется (esbuild `minifySyntax` идёт с осторожностью),
//        имена верхнего уровня НЕ искажаются (`minifyWhitespace` +
//        `minifyIdentifiers` только внутри функций), потому что IPC-каналы
//        и require-пути строковые, а модули связаны через `require('./x')`;
//   3. НЕ трогает node_modules, нативные модули, assets и HTML/CSS;
//   4. пишет `package.json` staging-копии с полем `main: index.js`, который
//      подключает минифицированные модули в правильном порядке.
//
// Запуск: node build-staging.js  (вызывается из `npm run build`)
// ============================================================================

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'build-staging');

// Порядок важен: main.js требует остальные модули через require, поэтому
// они копируются отдельными файлами (а не бандлятся в один), и минификация
// не меняет их пути.
const MODULE_FILES = [
  'main.js',
  'preload.js',
  'updater.js',
  'config.js',
  'autostart.js',
  'logWatcher.js',
  'robloxWatcher.js',
  'windowTracker.js',
  'winRules.js',
  'tradeScanner.js',
  'autoScan.js',
  'iconIndexClient.js'
];

const RENDERER_DIR = path.join(ROOT, 'renderer');
// Порядок загрузки в index.html — сохраняем его при минификации.
const RENDERER_FILES = [
  'wfl-core.js',
  // 0.9.20: чистый движок авто-сканера (без DOM) грузится до wfl-ui.js.
  'auto-scan-core.js',
  'item-visuals.js',
  'wfl-ui.js',
  'pet-hunt-core.js',
  'pet-hunt-ui.js',
  // 0.9.19: фильтр «Общего Трейд-чата» (поиск по пету, сторона сделки).
  'trade-filter-core.js',
  'join-link.js',
  // 0.9.46: каталог магазина грузится до app.js (окно shop.html берёт его же).
  'shop-catalog.js',
  'app.js'
];

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

/**
 * Минифицирует один файл esbuild'ом в новое место.
 * `minifyWhitespace` + `minifySyntax` безопасны для обычного CJS/UMD-кода;
 * `minifyIdentifiers` включён, но `keepNames` сохраняет имена функций и
 * классов, поэтому `app.isPackaged`-ветки и отладочные логи не теряют
 * читаемость в стектрейсах.
 */
function minifyFile(sourcePath, targetPath, { scope = false } = {}) {
  const code = fs.readFileSync(sourcePath, 'utf8');
  const result = esbuild.transformSync(code, {
    loader: 'js',
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: true,
    keepNames: true,
    legalComments: 'none',
    format: 'cjs',
    platform: 'node',
    charset: 'utf8',
    target: 'node18'
  });
  let out = result.code;
  // 0.8.9 — критично для рендерера. Все renderer/*.js грузятся в ОДНОЙ глобальной
  // области (`<script src>`, не модули), поэтому `minifyIdentifiers` выдавал
  // `const a` в app.js и `const a` в join-link.js → «Identifier 'a' has already
  // been declared» на первом же файле, app.js не исполнялся вообще, и оверлей
  // навсегда застревал на «Voxly • Подключение...». Оборачиваем минифицированный
  // рендерер в IIFE: каждый файл получает собственный scope, публичный API
  // (window.WFLUI / VoxlyPetHuntUI / VoxlyJoin) и глобальные события работают как
  // раньше, а коллизии имён между файлами становятся невозможны.
  if (scope) {
    out = `(function(){\n${out}\n})();\n`;
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, out, 'utf8');
  return { from: fs.statSync(sourcePath).size, to: Buffer.byteLength(out) };
}

function main() {
  rmrf(OUT);
  fs.mkdirSync(OUT, { recursive: true });

  let before = 0;
  let after = 0;

  // 1. Модули главного процесса.
  for (const file of MODULE_FILES) {
    const src = path.join(ROOT, file);
    if (!fs.existsSync(src)) throw new Error(`staging: отсутствует модуль ${file}`);
    const sizes = minifyFile(src, path.join(OUT, file));
    before += sizes.from;
    after += sizes.to;
  }

  // 2. Рендерер: index.html и style.css копируются как есть, JS — минифицируется.
  fs.mkdirSync(path.join(OUT, 'renderer'), { recursive: true });
  for (const file of ['index.html', 'style.css']) {
    fs.copyFileSync(path.join(RENDERER_DIR, file), path.join(OUT, 'renderer', file));
  }
  for (const file of RENDERER_FILES) {
    const src = path.join(RENDERER_DIR, file);
    if (!fs.existsSync(src)) throw new Error(`staging: отсутствует renderer/${file}`);
    const sizes = minifyFile(src, path.join(OUT, 'renderer', file), { scope: true });
    before += sizes.from;
    after += sizes.to;
  }
  // Любые другие JS/HTML/CSS в renderer (если появятся) копируются без правок.
  // 0.9.10: только настоящий web-код. `.bak`/`.orig`/`.*.tmp` в renderer/ не
  // должны попадать в asar — ранее копия `item-visuals.js.bak` уезжала в
  // пакет вместе с боевым файлом.
  const STAGING_SKIP_RE = /(\.bak|\.orig|\.old|\.tmp|\.swp|~)$/i;
  for (const entry of fs.readdirSync(RENDERER_DIR)) {
    if (RENDERER_FILES.includes(entry) || entry === 'index.html' || entry === 'style.css') continue;
    if (STAGING_SKIP_RE.test(entry)) continue;
    const src = path.join(RENDERER_DIR, entry);
    if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(OUT, 'renderer', entry));
  }

  // 3. Ассеты (иконки трея и окна) — бинарники, только копирование.
  copyDir(path.join(ROOT, 'assets'), path.join(OUT, 'assets'));

  // 4. package.json staging-копии: main остаётся main.js (он минифицирован),
  //    версия и build-секция берутся из исходника.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(OUT, 'package.json'),
    JSON.stringify({ ...pkg, main: 'main.js' }, null, 2),
    'utf8'
  );

  console.log(
    `[staging] минифицировано ${MODULE_FILES.length + RENDERER_FILES.length} файлов: ` +
      `${(before / 1024).toFixed(1)} → ${(after / 1024).toFixed(1)} КБ ` +
      `(-${(100 - (after / before) * 100).toFixed(0)}%)`
  );
  console.log('[staging] исходники в client/ не изменены; пакет: client/build-staging/');
}

main();
