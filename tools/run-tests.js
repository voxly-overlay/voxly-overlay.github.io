'use strict';
/**
 * Cross-platform `npm test` runner for the Voxly server.
 *
 * Guarantees the production data files are never touched by the suite:
 * `server/data/referrals.json` picked up junk entries (`fake-1-2`, `fake-2-2`,
 * `fake-3-2`, `owner-11`) because several tests spawn `node server.js` without
 * redirecting REFERRALS_FILE. This runner sets the env once for the whole
 * chain, so every spawned server inherits a temp path.
 *
 * Individual tests may still override these with their own isolated files.
 */
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');

const SERVER_DIR = path.join(__dirname, '..', 'server');
const stamp = `${process.pid}-${Date.now()}`;

const isolated = {
  REFERRALS_FILE: path.join(os.tmpdir(), `voxly-test-referrals-${stamp}.json`),
  REPORTS_FILE: path.join(os.tmpdir(), `voxly-test-reports-${stamp}.json`),
  REPORT_STATS_FILE: path.join(os.tmpdir(), `voxly-test-report-stats-${stamp}.json`),
  MODERATION_FILE: path.join(os.tmpdir(), `voxly-test-moderation-${stamp}.json`),
  SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-test-shop-${stamp}.json`),
  TRADER_KEYS_FILE: path.join(os.tmpdir(), `voxly-test-trader-keys-${stamp}.json`)
};

const CHAIN = [
  'test-smoke.js',
  'test-values.js',
  'test-trader.js',
  'test-icon-index.js',
  'test-item-icons.js',
  'test-updater.js',
  'test-referral.js',
  'test-join-link.js',
  'test-trading-hub-route.js',
  'test-vip-hwid.js',
  'test-reports.js',
  'test-trade-rate.js',
  'test-vt-scan.js',
  'test-shop-service.js',
  'test-moderation-state.js',
  'test-admin-ui.js',
  'test-admin-compact.js'
];

console.log('[test] isolated REFERRALS_FILE=' + isolated.REFERRALS_FILE);

function runOne(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], {
      cwd: SERVER_DIR,
      env: { ...process.env, ...isolated },
      stdio: 'inherit'
    });
    child.on('exit', (code) => resolve({ file, code: code === null ? 1 : code }));
    child.on('error', () => resolve({ file, code: 1 }));
  });
}

(async () => {
  const failures = [];
  for (const file of CHAIN) {
    const result = await runOne(file);
    if (result.code !== 0) failures.push(result);
  }

  if (failures.length) {
    console.error('\n[test] FAILED suites:');
    for (const f of failures) console.error(`  - ${f.file} (exit ${f.code})`);
    process.exit(1);
  }
  console.log('\n[test] all suites passed');
})();
