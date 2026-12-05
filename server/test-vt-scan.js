'use strict';

/**
 * 0.9.48 — vt-scan.js: разбор адресов VirusTotal API.
 *
 * Причина появления файла: для файлов >32 МБ VT отдаёт одноразовый
 * upload_url на bigfiles.virustotal.com, а httpRequest() слал его в `path`
 * при жёстком `host: www.virustotal.com`. Запрос уходил на
 * www.virustotal.com/api/v3/files/2026/… => 404, и релизы 0.9.46/0.9.47
 * оставались без VT-отчёта. buildTarget() должен разбирать абсолютный URL.
 */

const assert = require('assert');
const { buildTarget, vtFileUrl, normalizeStats, API_HOST } = require('./scripts/vt-scan');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[vt-scan] ${name} OK`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.error(`[vt-scan] ${name} FAIL: ${err.message}`);
  }
}

check('API path stays on www.virustotal.com', () => {
  const t = buildTarget('/api/v3/files/upload_url');
  assert.strictEqual(t.hostname, API_HOST);
  assert.strictEqual(t.path, '/api/v3/files/upload_url');
});

check('absolute bigfiles URL keeps its own host and path', () => {
  const t = buildTarget('https://bigfiles.virustotal.com/_ah/upload/AMmfu6brAzE1u7Usi2F');
  assert.strictEqual(t.hostname, 'bigfiles.virustotal.com', 'must NOT be rewritten to www');
  assert.strictEqual(t.path, '/_ah/upload/AMmfu6brAzE1u7Usi2F');
  assert.strictEqual(t.hostHeader, 'bigfiles.virustotal.com');
});

check('query string survives (chunked upload params)', () => {
  const t = buildTarget('https://bigfiles.virustotal.com/x/upload?partNumber=2&uploadId=abc');
  assert.strictEqual(t.path, '/x/upload?partNumber=2&uploadId=abc');
});

check('relative path without /api prefix gets one', () => {
  const t = buildTarget('/files/abc123');
  assert.strictEqual(t.path, '/api/v3/files/abc123');
});

check('the 0.9.46/0.9.47 failure shape is gone', () => {
  // Старое поведение: host=www + path=https://... => 404 на тот же объект.
  const big = 'https://bigfiles.virustotal.com/_ah/upload/xyz';
  const t = buildTarget(big);
  assert.ok(!t.path.startsWith('https://'), 'an absolute URL must never be used as a path');
  assert.notStrictEqual(t.hostname, API_HOST, 'bigfile uploads must not go to the plain API host');
});

check('vtFileUrl builds the public report link', () => {
  const h = 'a'.repeat(64);
  assert.strictEqual(vtFileUrl(h), `https://www.virustotal.com/gui/file/${h}`);
});

check('normalizeStats keeps numeric fields only', () => {
  const stats = normalizeStats({ attributes: { last_analysis_stats: { malicious: 0, suspicious: 1, undetected: 60, bogus: 5 } } });
  assert.deepStrictEqual(stats, { malicious: 0, suspicious: 1, undetected: 60 });
});

console.log(`\n[vt-scan] ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const line of failures) console.error(`  FAIL: ${line}`);
  process.exit(1);
}
