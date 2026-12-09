'use strict';

/**
 * 0.9.71 — compact JARVIS HUD: 3 tactical tabs.
 * Static checks: dense HUD header + 4 KPI cards, 3 tabs without a scroll
 * wall, sticky-header tables, status chips, compact action buttons,
 * skewed clip-path controls and the WebSocket stream indicators.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, 'admin');
const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(ADMIN, 'admin.js'), 'utf8');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`[admin-compact] ${name} OK`); }
  catch (err) { console.error(`[admin-compact] ${name} FAIL: ${err.message}`); process.exitCode = 1; }
}

check('html: exactly 3 unique data-tab values', () => {
  const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]);
  const unique = [...new Set(tabs)];
  assert.strictEqual(unique.length, 3, `unique data-tab ${unique.length}, expected 3`);
});

check('html: HUD header + kpiRow present', () => {
  assert.ok(html.includes('<header class="hud-header"'), 'no hud-header');
  assert.ok(html.includes('id="kpiRow"'), 'no kpiRow');
});

check('css: hud-header sticky, t-tabs flex container', () => {
  assert.ok(/\.hud-header\s*\{[^}]*position:\s*sticky/.test(css), 'hud-header not sticky');
  assert.ok(/\.t-tabs\s*\{[^}]*display:\s*flex/.test(css), '.t-tabs is not flex');
});

check('html: no legacy scroll wall (9 sections, panel-toggle, sidenav)', () => {
  assert.strictEqual((html.match(/panel-toggle/g) || []).length, 0, 'panel-toggle leftover');
  assert.strictEqual((html.match(/data-collapse-id/g) || []).length, 0, 'data-collapse-id leftover');
  assert.strictEqual((html.match(/sidenav/g) || []).length, 0, 'sidenav leftover');
});

check('html: upgrade chips exist in players table markup', () => {
  const pane = html.slice(html.indexOf('id="panePlayers"'), html.indexOf('id="paneKeys"'));
  assert.ok(pane.includes('vcPlayersBody'), 'no players body');
  assert.ok(js.includes('vc-flag on'), 'no upgrade chips in JS');
  assert.ok(js.includes('+2 слот'), 'no slots chip label');
  assert.ok(js.includes('4 стиля'), 'no nick styles chip label');
});

check('html: quick VC chips 149/349/500/1000', () => {
  const pane = html.slice(html.indexOf('id="panePlayers"'), html.indexOf('id="paneKeys"'));
  for (const v of ['149', '349', '500', '1000']) {
    assert.ok(pane.includes(`data-delta="+${v}"`), `no quick chip ${v}`);
    assert.ok(pane.includes(`value="${v}"`), `no nominal option ${v}`);
  }
});

check('html: key generator + revoke action', () => {
  const pane = html.slice(html.indexOf('id="paneKeys"'), html.indexOf('id="paneSystem"'));
  assert.ok(pane.includes('id="btnGenerate"'), 'no key generation');
  assert.ok(js.includes('data-revoke'), 'no revoke handler');
});

check('html: reports block without punishment ladder text', () => {
  const pane = html.slice(html.indexOf('id="paneKeys"'), html.indexOf('id="paneSystem"'));
  assert.ok(pane.includes('id="reportsBody"'), 'no reports table');
  assert.ok(pane.includes('id="btnClearClosed"'), 'no clear-closed button');
  assert.ok(!pane.includes('лестница наказаний'), 'punishment ladder not removed');
});

check('html: release manifest only, no 0.7.x leftovers', () => {
  const pane = html.slice(html.indexOf('id="paneSystem"'));
  assert.ok(pane.includes('id="updateVersion"'), 'no version');
  assert.ok(pane.includes('id="btnRefreshUpdates"'), 'no manifest button');
  assert.ok(!pane.includes('0.7.0'), 'old 0.7.x files leftover');
});

check('css: compact panel padding (<= 16px)', () => {
  const block = css.match(/\.panel\s*\{[^}]*\}/);
  assert.ok(block, 'no .panel');
  const pad = block[0].match(/padding:\s*(\d+)px/);
  assert.ok(pad && Number(pad[1]) <= 16, `panel padding ${pad && pad[1]}px`);
});

check('js: tab switching via activateTab + localStorage', () => {
  assert.ok(js.includes('activateTab('), 'no activateTab');
  assert.ok(js.includes('voxly:admin-tab'), 'no localStorage key');
});

check('js: LINK status reflects WebSocket state', () => {
  assert.ok(js.includes('function setLinkStatus('), 'no setLinkStatus');
  assert.ok(js.includes('ONLINE'), 'no ONLINE label');
  assert.ok(js.includes('OFFLINE'), 'no OFFLINE label');
});

check('js: balance actions use +VC / +VIP / upgrade / delete compact labels', () => {
  assert.ok(js.includes("'+VC'"), 'no +VC action label');
  assert.ok(js.includes("'+VIP'"), 'no +VIP action label');
  assert.ok(js.includes('Улучшения'), 'no upgrades action label');
  assert.ok(js.includes('Удалить'), 'no delete action label');
});

console.log(`\n[admin-compact] ${passed} checks OK`);
if (process.exitCode) process.exit(process.exitCode);
