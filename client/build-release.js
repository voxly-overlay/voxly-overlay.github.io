'use strict';

// 0.9.21 — сборка релиза строго по Правилу 6, шаг 2.
//
// Зачем отдельный скрипт: `npm run build` собирает nsis + portable в общий
// `client/dist`, где запущенное окно оверлея лочит Voxly-Overlay.exe. Тогда
// electron-builder печатает "output file is locked for writing ... waiting for
// unlock..." и висит бесконечно. Здесь собирается ТОЛЬКО portable и только в
// отдельную папку `client/dist/rel<версия>` (например dist/rel921).

const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const pkg = require('./package.json');
// '0.9.21' -> 'rel921' (ведущий ноль мажора не нужен)
const tag = 'rel' + String(pkg.version).replace(/\./g, '').replace(/^0+(?=\d)/, '');
const out = path.join('dist', tag);

execFileSync(process.execPath, ['build-staging.js'], { cwd: ROOT, stdio: 'inherit' });

// Node >= 20 отказывается spawn-ить .cmd без shell (EINVAL), поэтому зовём
// CLI electron-builder напрямую через тот же node.
const builderCli = require.resolve('electron-builder/cli.js');
execFileSync(
  process.execPath,
  [builderCli, '--win', 'portable', '-c.directories.output=' + out],
  { cwd: ROOT, stdio: 'inherit' }
);

const exe = path.join(ROOT, out, 'Voxly-Overlay.exe');
const size = require('fs').statSync(exe).size;
console.log(`[build:release] v${pkg.version} -> ${path.relative(ROOT, exe)} (${size} байт)`);
