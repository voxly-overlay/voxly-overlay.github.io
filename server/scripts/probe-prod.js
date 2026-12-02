'use strict';

// Проверка боевого сервера на :3000 (без вывода пароля и токена).

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const pw = JSON.parse(fs.readFileSync(path.join(ROOT, 'admin.config.json'), 'utf8')).adminPassword;

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 3000, path: p, method, headers }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const login = await req('POST', '/api/admin/login', { password: pw });
  const token = JSON.parse(login.body).token || '';
  console.log(`login=${login.status} token_len=${token.length}`);

  const reports = await req('GET', '/api/admin/reports', null, token);
  const reportsJson = JSON.parse(reports.body);
  console.log(`reports=${reports.status} ok=${reportsJson.ok} rows=${reportsJson.rows.length} stats=${JSON.stringify(reportsJson.stats)}`);

  const stats = JSON.parse((await req('GET', '/api/admin/stats', null, token)).body);
  console.log(`stats.openReports=${stats.openReports} reports.total=${stats.reports.total} traders=${stats.activeTraders} online=${stats.online}`);

  const unauth = await req('GET', '/api/admin/reports');
  console.log(`reports_unauth=${unauth.status}`);

  const clearUnauth = await req('POST', '/api/admin/reports/clear-closed', {});
  console.log(`clear_closed_unauth=${clearUnauth.status}`);

  const actionUnauth = await req('POST', '/api/admin/reports/nope/reject', {});
  console.log(`action_unauth=${actionUnauth.status}`);

  const admin = await req('GET', '/admin');
  const hasIcon = /rel="icon"/.test(admin.body);
  const hasBlock = /Жалобы игроков/.test(admin.body);
  const hasStat = /statOpenReports/.test(admin.body);
  console.log(`admin_html=${admin.status} favicon_link=${hasIcon} reports_block=${hasBlock} open_stat=${hasStat}`);

  const js = await req('GET', '/admin/admin.js');
  const clearClosed = /clear-closed/.test(js.body);
  const reject = /'reject'/.test(js.body);
  const suspicious = /Возможный слив/.test(js.body);
  const ladder = /8 сообщ/.test(js.body) || /Контекст чата/.test(js.body);
  console.log(`admin_js=${js.status} clear_closed=${clearClosed} reject_action=${reject} suspicious_badge=${suspicious} context_block=${ladder}`);

  const css = await req('GET', '/admin/admin.css');
  console.log(`admin_css=${css.status} report_card_css=${/report-card/.test(css.body)}`);

  const fav = await req('GET', '/favicon.ico');
  const magicOk = Buffer.from(fav.body, 'binary').slice(0, 4).equals(Buffer.from([0, 0, 1, 0]));
  console.log(`favicon=${fav.status} type=${fav.headers['content-type']} bytes=${Buffer.byteLength(fav.body, 'binary')} ico_magic=${magicOk}`);

  await req('POST', '/api/admin/logout', {}, token);
  console.log('logout=done (token not printed)');
})().catch((err) => {
  console.error('probe failed:', err.message);
  process.exit(1);
});
