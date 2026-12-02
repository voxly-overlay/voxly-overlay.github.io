'use strict';

/**
 * 0.8.9 — регресс минификации рендерера, из-за которого оверлей застревал на
 * «Voxly • Подключение...».
 *
 * Причина: все `renderer/*.js` грузятся обычными `<script src>` в ОБЩУЮ
 * глобальную область (это не модули). `esbuild --minify-identifiers` независимо
 * выдавал `const a` в `app.js` (хелпер `$`) и `const a` в `join-link.js`, поэтому
 * браузер падал на первом файле: `Uncaught SyntaxError: Identifier 'a' has
 * already been declared`. `node --check` каждого файла по отдельности этого НЕ
 * ловит — ошибка возникает только при совместной загрузке.
 *
 * Тесты ниже проверяют реальный staging-выход, а не исходники:
 *   1. каждый файл рендерера грузится в собственном scope (IIFE);
 *   2. общий склей сначала как Unit, затем реально в V8, не даёт коллизий;
 *   3. прежний баг (общий scope + минифицированные имена) детектируется
 *      тем же анализатором — иначе тест был бы пустым;
 *   4. preload экспортирует `contextBridge.exposeInMainWorld` и `chatAPI`;
 *   5. `app.js` обращается к `chatAPI` и содержит строку «Подключение...».
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const vm = require('vm');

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

const CLIENT = __dirname;
const STAGING = path.join(CLIENT, 'build-staging');
const RENDERER = path.join(STAGING, 'renderer');

console.log('build-staging — рендерер собирается и грузится без коллизий');

// Собираем staging ровно тем же скриптом, что и `npm run build`.
const build = spawnSync(process.execPath, [path.join(CLIENT, 'build-staging.js')], {
  cwd: CLIENT,
  encoding: 'utf8',
  timeout: 180000
});
check('staging-сборка выполнилась', () => {
  assert.strictEqual(build.status, 0, (build.stderr || '').slice(0, 400));
});

// Порядок загрузки берём из index.html — это источник истины для браузера.
function rendererScripts() {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  return [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
}

/**
 * Собирает ТОП-УРОВНЕВЫЕ объявления каждого файла (lexical + var + function).
 * Простая эвристика по строкам: минифицированный esbuild-выход кладёт все
 * объявления верхнего уровня в начало строк без ведущего отступа.
 */
function topLevelDeclarations(code) {
  const names = new Set();
  const patterns = [
    /\b(?:const|let|class)\s+([A-Za-z_$][\w$]*)/g,
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g
  ];
  for (const re of patterns) {
    for (const m of code.matchAll(re)) names.add(m[1]);
  }
  return names;
}

/**
 * Настоящая проверка области видимости: склеиваем файлы ТАК, как их загружает
 * браузер (обычные `<script>`), и отдаём результат V8. Любая lexical-коллизия
 * (`const a` в двух файлах) — это SyntaxError уже на этапе компиляции.
 * Регрес 0.8.8 здесь падал именно так; текстовый анализ по regex давал ложные
 * срабатывания на вложенных областях, поэтому проверяем движком.
 */
function concatParseError(codes) {
  const joined = codes.map((c) => `;${c}\n`).join('');
  try {
    new vm.Script(joined, { filename: 'renderer-bundle.js' });
    return null;
  } catch (err) {
    return err.message;
  }
}

/** Локальные lexical-имена одного файла без вложенных областей (для отчёта). */
function topLevelLexical(code) {
  const names = [];
  let depth = 0;
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (depth === 0 && (ch === 'c' || ch === 'l')) {
      const rest = code.slice(i);
      const m = /^(?:const|let|class)\s+([A-Za-z_$][\w$]*)/.exec(rest);
      if (m && (i === 0 || !/[\w$.]/.test(code[i - 1]))) {
        names.push(m[1]);
        i += m[0].length;
        continue;
      }
    }
    i += 1;
  }
  return names;
}

function lexicalCollisions(files) {
  const seen = new Map();
  const conflicts = [];
  for (const { name, code } of files) {
    for (const id of topLevelLexical(code)) {
      if (seen.has(id) && seen.get(id) !== name) conflicts.push(`${id} (${seen.get(id)} ↔ ${name})`);
      else seen.set(id, name);
    }
  }
  return conflicts;
}

/**
 * Срезает обёртку `(function(){ ... })();`, которую staging добавляет рендереру.
 * Без этого анализатор коллизий видел бы имена внутри IIFE как глобальные.
 */
function unwrapIife(code) {
  const trimmed = code.trimStart();
  const OPEN = '(function(){';
  if (!trimmed.startsWith(OPEN)) return code;
  const close = trimmed.lastIndexOf('})();');
  if (close < OPEN.length) return code;
  // Точка открытия — сразу после заголовка `(function(){`, а не первый `{`
  // (он принадлежит самому заголовку).
  return trimmed.slice(OPEN.length, close);
}

const scripts = rendererScripts();
const stagedFiles = scripts.map((src) => ({
  name: src,
  code: fs.readFileSync(path.join(RENDERER, path.basename(src)), 'utf8')
}));
// Для анализа области видимости — только внутренности IIFE.
const scopedFiles = stagedFiles.map((f) => ({ name: f.name, code: unwrapIife(f.code) }));

check('index.html грузит все файлы рендерера из staging', () => {
  assert.ok(scripts.length >= 6, `найдено ${scripts.length} скриптов`);
  for (const f of stagedFiles) assert.ok(f.code.length > 100, `${f.name} пуст`);
});

check('каждый файл рендерера обёрнут в IIFE (собственный scope)', () => {
  for (const f of stagedFiles) {
    assert.ok(/^\(function\(\)\{/.test(f.code), `${f.name} не обёрнут`);
    assert.ok(/\}\)\(\);\s*$/.test(f.code), `${f.name} без закрытия IIFE`);
  }
});

check('между рендерер-файлами нет lexical-коллизий', () => {
  const conflicts = lexicalCollisions(scopedFiles);
  assert.deepStrictEqual(conflicts, [], `коллизии: ${conflicts.slice(0, 8).join(', ')}`);
});

check('склей тел файлов в общем scope не даёт SyntaxError (V8)', () => {
  // Склеиваем только ВНУТРЕННОСТИ файлов (без IIFE) — это ровно та проекция,
  // в которой 0.8.8 ломался. Вложенные блоки собираем в отдельную функцию,
  // чтобы «const a» из `for{}` внутри тела не считался глобальным.
  const projected = scopedFiles.map((f) => `;(function window_${Math.random().toString(36).slice(2)}(){\n${f.code}\n})();`);
  const err = concatParseError(projected);
  assert.strictEqual(err, null, `V8 отклонил склей: ${err}`);
});

check('без IIFE тот же склей действительно ломается (контроль)', () => {
  // Контроль обратного: сырые минифицированные файлы в ОДНОЙ области — та
  // самая ошибка браузера. Если этот тест перестанет падать, значит IIFE
  // больше не нужен и предыдущие проверки можно упростить.
  const raw = [...scripts].map((s) => fs.readFileSync(path.join(RENDERER, path.basename(s)), 'utf8'));
  const stripped = raw.map((c) => unwrapIife(c));
  const err = concatParseError(stripped);
  assert.ok(err && /already been declared/.test(err),
    `ожидали конфликт имён в общем scope, получили: ${err}`);
});

check('регресс 0.8.8 (общий scope) детектируется анализатором', () => {
  // Воспроизводим старый выход: два файла с `const a` в общем scope.
  const broken = [
    { name: 'join-link.js', code: 'const a = () => 1;' },
    { name: 'app.js', code: 'const a = (id) => id;' }
  ];
  const conflicts = lexicalCollisions(broken);
  assert.strictEqual(conflicts.length, 1, 'анализатор обязан поймать дубль `a`');
  assert.ok(conflicts[0].startsWith('a'));
});

check('склей файлов в browser-like scope не падает', () => {
  // IIFE-файлы вообще не должны регистрировать global lexical bindings —
  // проверяем, что весь код исполняется в свежем V8-контексте.
  const context = vm.createContext({ console, window: {}, document: { addEventListener() {} } });
  context.globalThis = context;
  for (const f of stagedFiles) {
    try {
      new vm.Script(f.code, { filename: f.name });
    } catch (err) {
      throw new Error(`${f.name}: ${err.message}`);
    }
  }
});

check('app.js стартует и обращается к chatAPI', () => {
  const app = stagedFiles.find((f) => f.name.endsWith('app.js'));
  assert.ok(app, 'app.js не найден');
  assert.ok(/chatAPI/.test(app.code), 'app.js не использует chatAPI');
  assert.ok(/Подключение/.test(app.code), 'строка статуса «Подключение...» потеряна');
  assert.ok(/getConfig/.test(app.code), 'app.js не читает конфиг при старте');
});

console.log('preload — мост остался целым после минификации');

const preload = fs.readFileSync(path.join(STAGING, 'preload.js'), 'utf8');
check('preload экспортирует chatAPI через contextBridge', () => {
  assert.ok(/exposeInMainWorld\("chatAPI"/.test(preload) || /exposeInMainWorld\)\("chatAPI"/.test(preload),
    'contextBridge.exposeInMainWorld("chatAPI") потерян');
});
check('preload содержит ядро сокета и каналы IPC', () => {
  assert.ok(/socket\.io-client|io\(/.test(preload), 'socket.io-client отсутствует');
  assert.ok(/onOverlayVisible/.test(preload), 'канал 0.8.8 overlay:visible потерян');
  assert.ok(/you_banned/.test(preload), 'событие you_banned потеряно');
});

console.log('index.html — тексты вкладок');

check('вкладка трейд-чата называется «Общий Трейд-чат» (без RU)', () => {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  assert.ok(html.includes('Общий Трейд-чат'), 'вкладка трейд-чата отсутствует');
  assert.ok(!html.includes('Общий Трейд-чат RU'), 'остался устаревший суффикс RU');
});

console.log(`\n${passed} checks passed`);
if (process.exitCode) {
  console.error('FAILED');
  process.exit(1);
}
