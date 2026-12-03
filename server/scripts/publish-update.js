'use strict';

// 0.9.20 — публикация portable в server/updates/ и refresh живого сервера.
// Пароль админки читается из server/admin.config.json В ПАМЯТИ и никуда не
// печатается: в stdout попадают только версия, размер, хеш и HTTP-статусы.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
// Источник сборки: portable-цель в отдельной папке (dist/Voxly-Overlay.exe
// бывает залочен запущенным оверлеем и перезаписать его нельзя).
const CLIENT_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'package.json'), 'utf8')).version;
const REL_DIR = 'rel' + String(CLIENT_VERSION).replace(/\./g, '').replace(/^0+(?=\d)/, '');
const SRC = fs.existsSync(path.join(ROOT, 'client', 'dist', REL_DIR, 'Voxly-Overlay.exe'))
  ? path.join(ROOT, 'client', 'dist', REL_DIR, 'Voxly-Overlay.exe')
  : path.join(ROOT, 'client', 'dist', 'Voxly-Overlay.exe');
const DST_DIR = path.join(ROOT, 'server', 'updates');
const DST = path.join(DST_DIR, 'Voxly-Overlay.exe');
const LATEST = path.join(DST_DIR, 'latest.json');
const VERSION = CLIENT_VERSION;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function request(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const NOTES =
  VERSION + ': «Авто» теперь включено по умолчанию для VIP и синхронизировано с чекбоксом (снятие галочки реально останавливает скан и запоминается); короткая подсказка про чёрную тему Adopt Me! (Settings -> Favorite Color: Black); сборка релиза идёт в отдельную папку dist/rel<версия> и не блокируется открытым окном оверлея.';

(async () => {
  if (!fs.existsSync(SRC)) throw new Error('нет собранного portable exe: ' + SRC);
  fs.mkdirSync(DST_DIR, { recursive: true });

  // Копируем рядом: живой .exe не перезаписываем атомарно поверх занятого.
  const tmp = DST + '.new-' + process.pid;
  fs.copyFileSync(SRC, tmp);
  const hashSrc = await sha256File(SRC);
  const hashTmp = await sha256File(tmp);
  if (hashSrc !== hashTmp) throw new Error('копия повреждена при копировании');
  try {
    fs.renameSync(tmp, DST);
  } catch (err) {
    // На Windows rename поверх открытого файла может не пройти — пишем потоком.
    fs.copyFileSync(tmp, DST);
    fs.unlinkSync(tmp);
  }
  const size = fs.statSync(DST).size;

  const latest = {
    version: VERSION,
    fileName: 'Voxly-Overlay.exe',
    size,
    sha256: hashSrc,
    notes: NOTES
  };
  fs.writeFileSync(LATEST, JSON.stringify(latest, null, 2) + '\n', 'utf8');

  console.log(JSON.stringify({ copied: true, version: VERSION, size, sha256: hashSrc }));

  // Refresh на живом сервере. Пароль — только в памяти процесса.
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'admin.config.json'), 'utf8'));
      password = cfg.adminPassword;
    } catch (err) {
      console.log(JSON.stringify({ refresh: 'skipped', reason: 'admin config недоступен' }));
      return;
    }
  }
  if (!password) {
    console.log(JSON.stringify({ refresh: 'skipped', reason: 'нет пароля админки' }));
    return;
  }

  const loginBody = JSON.stringify({ password });
  const login = await request(
    {
      host: '127.0.0.1',
      port: 3000,
      path: '/api/admin/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(loginBody) }
    },
    loginBody
  );
  let token = null;
  try {
    token = JSON.parse(login.body).token || null;
  } catch (err) {
    token = null;
  }
  if (!token) {
    console.log(JSON.stringify({ refresh: 'failed', loginStatus: login.status }));
    return;
  }

  const refresh = await request({
    host: '127.0.0.1',
    port: 3000,
    path: '/api/admin/updates/refresh',
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  console.log(JSON.stringify({ refresh: refresh.status, refreshBody: refresh.body.slice(0, 200) }));

  const ver = await request({ host: '127.0.0.1', port: 3000, path: '/api/version', method: 'GET' });
  console.log(JSON.stringify({ apiVersion: ver.status, body: ver.body }));
  token = null;
  password = null;
})().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exitCode = 1;
});
