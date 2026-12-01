'use strict';

/**
 * 0.7.7: пересборка русских тегов в server/data/adoptme-values.json.
 *
 * Запуск: node server/rebuild-ru-names.js
 * Идемпотентен: повторный прогон ничего не меняет (changed = 0).
 * Значения предметов, id, категории и порядок не трогаются — только ruNames.
 */

const fs = require('fs');
const path = require('path');
const { applyRuNames } = require('./ruNames');

const VALUES_PATH = path.join(__dirname, 'data', 'adoptme-values.json');
const BACKUP_PATH = path.join(__dirname, 'data', 'adoptme-values.json.bak');

function main() {
  let raw;
  try {
    raw = fs.readFileSync(VALUES_PATH, 'utf8');
  } catch (err) {
    console.error('[rebuild-ru] не удалось прочитать базу:', err.message);
    process.exitCode = 1;
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    console.error('[rebuild-ru] база повреждена (JSON):', err.message);
    process.exitCode = 1;
    return;
  }

  if (!Array.isArray(payload.items) || payload.items.length < 100) {
    console.error('[rebuild-ru] в базе меньше 100 предметов, отказ от записи');
    process.exitCode = 1;
    return;
  }

  const { payload: next, changed, total } = applyRuNames(payload);
  const covered = next.items.filter((item) => Array.isArray(item.ruNames) && item.ruNames.length > 0).length;

  console.log(`[rebuild-ru] предметов: ${total}, изменено: ${changed}, с тегами: ${covered}`);

  if (!changed) {
    console.log('[rebuild-ru] база уже актуальна, файл не перезаписан');
    return;
  }

  // Резервная копия — один раз на прогон, поверх старой.
  fs.writeFileSync(BACKUP_PATH, raw, 'utf8');

  const tmpPath = `${VALUES_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, VALUES_PATH);
  console.log(`[rebuild-ru] записано: ${VALUES_PATH}`);
}

main();
