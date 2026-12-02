'use strict';

// ============================================================================
// 0.9.18: предупреждение о ложных жалобах в модалке жалобы + персональный
// статус репортов (ложные жалобы / активный запрет / мут).
//
// Electron здесь не запускается: проверяем статический HTML/CSS/preload и
// чистую функцию reportStatusText из renderer/app.js (извлечена по маркерам).
// Так тест остаётся быстрым и не зависит от окна оверлея.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'renderer', 'style.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
let pass = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('[ok] ' + name);
  } catch (err) {
    console.error('[FAIL] ' + name + ' — ' + err.message);
    process.exitCode = 1;
    throw err;
  }
}

/** Кусок HTML модалки жалобы (между #reportModal и следующим закрытием блока). */
function reportModalHtml() {
  const start = html.indexOf('id="reportModal"');
  assert.ok(start > 0, 'report modal missing in index.html');
  const end = html.indexOf('id="btnCancelReport"', start);
  assert.ok(end > start, 'cancel button missing');
  return html.slice(start, end);
}

const modal = reportModalHtml();

check('report modal: плашка предупреждения о ложных жалобах перед вариантами', () => {
  assert.ok(/id="reportFalseWarning"/.test(modal), 'warning banner must have id reportFalseWarning');
  assert.ok(/Ложные жалобы наказываются/.test(modal), 'warning title text missing');
  assert.ok(/предупреждение → мут 1 ч\. → мут 24 ч\. и блокировка репортов/.test(modal),
    'penalty ladder text missing');
  const warningPos = modal.indexOf('reportFalseWarning');
  const firstOption = modal.indexOf('report-option');
  assert.ok(warningPos > 0 && warningPos < firstOption, 'warning must precede the report options');
});

check('report modal: блок персонального статуса (ложные жалобы / таймер блокировки)', () => {
  assert.ok(/id="reportUserStatus"/.test(modal), 'status box missing');
  assert.ok(/id="reportUserStatus"\s+hidden|hidden[^>]*id="reportUserStatus"/.test(modal) ||
    /id="reportUserStatus"[^>]*hidden/.test(modal), 'status box must start hidden');
});

check('css: плашка и статус компактны для ширины 380 px', () => {
  assert.ok(/\.report-warning\s*\{/.test(css), '.report-warning rule missing');
  const warningRule = css.slice(css.indexOf('.report-warning {'), css.indexOf('.report-warning {') + 400);
  assert.ok(/font-size:\s*10\.5px/.test(warningRule), 'warning must stay small (10.5px)');
  assert.ok(/overflow-wrap:\s*anywhere/.test(warningRule), 'long words must wrap inside 380px');
  assert.ok(/\.report-user-status\s*\{/.test(css), '.report-user-status rule missing');
  assert.ok(/\.report-user-status\.is-warn/.test(css), 'warning style for the 1/3 case missing');
  assert.ok(/\.report-user-status\[hidden\]\s*\{\s*display:\s*none/.test(css), 'hidden status must not render');
});

check('preload: chatAPI отдаёт report_status', () => {
  assert.ok(/'report_status'/.test(preload) || /getReportStatus/.test(preload),
    'preload must expose report status');
  assert.ok(/getReportStatus:\s*\(\)\s*=>\s*emitWithAck\('report_status'/.test(preload),
    'getReportStatus must emit report_status');
});

check('app.js: статус запрашивается при открытии модалки и обновляется из joined/ack', () => {
  assert.ok(/function openReport\(message\)[\s\S]{0,700}refreshReportStatus\(\)/.test(app),
    'openReport must refresh the status');
  assert.ok(/data\.reportStatus\) applyReportStatus/.test(app), 'joined must apply reportStatus');
  assert.ok(/data\.pendingFalseNotices/.test(app), 'joined must show pending false-report notices');
  assert.ok(/FALSE_REPORT_PENALTY/.test(app), 'system_warn must handle FALSE_REPORT_PENALTY');
  assert.ok(/result\.reportStatus\) applyReportStatus/.test(app), 'report_user ack must update status');
});

check('app.js: текст статуса строится по счётчику ложных жалоб и таймеру', () => {
  assert.ok(/function reportStatusText\(/.test(app), 'reportStatusText missing');
  const start = app.indexOf('function reportStatusText(');
  const end = app.indexOf('function renderReportStatus(');
  assert.ok(start > 0 && end > start, 'reportStatusText body not found');
  // Извлекаем чистую функцию без DOM-зависимостей.
  const helperStart = app.indexOf('function formatReportUntil(');
  const source = app.slice(helperStart, end);
  // eslint-disable-next-line no-new-func
  const factory = new Function(`${source}; return { reportStatusText };`);
  const { reportStatusText } = factory();

  assert.strictEqual(reportStatusText(null), '', 'no status → empty');
  assert.strictEqual(reportStatusText({ falseReportsCount: 0, blockedUntil: 0, chatMuteUntil: 0 }), '',
    'clean reporter → no personal banner');

  const one = reportStatusText({ falseReportsCount: 1, blockedUntil: 0, chatMuteUntil: 0, limit: 3 });
  assert.ok(/1 ложная жалоба/.test(one), one);
  assert.ok(/мут/.test(one), one);

  const two = reportStatusText({ falseReportsCount: 2, blockedUntil: 0, chatMuteUntil: 0, limit: 3 });
  assert.ok(/2 ложных/.test(two), two);
  assert.ok(/7 дн/.test(two), two);

  const blocked = reportStatusText({
    falseReportsCount: 2,
    blockedUntil: Date.now() + 3 * 60 * 60 * 1000,
    chatMuteUntil: 0,
    limit: 3
  });
  assert.ok(/заблокирована до/.test(blocked), blocked);
});

check('report modal: порядок модалок и кнопка отмены сохранены', () => {
  const settings = html.indexOf('id="settingsModal"');
  const report = html.indexOf('id="reportModal"');
  assert.ok(settings > 0 && report > settings, 'report modal must stay after settings modal');
  assert.ok(/id="btnCancelReport"/.test(html), 'cancel button lost');
});

console.log(`[test:report-warning] ${pass} checks OK (false-report warning UI + HWID report status)`);
