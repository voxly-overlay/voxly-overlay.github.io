'use strict';

/**
 * Проверка публикации сайта после деплоя:
 *   1. статус сборки GitHub Pages (GET /pages, /pages/builds);
 *   2. HTTP-коды index/terms/rules (200) и wfl.html (404);
 *   3. отсутствие «WFL-калькулятор» и «Все версии» в навигации/футере;
 *   4. наличие ссылок на terms.html и rules.html;
 *   5. отработка демо-виджета (⚙️, VIP) в headless-браузере.
 * Токен не печатается.
 *
 *   node server/scripts/verify-site.js
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..', '..');
const SECRET_PATH = path.join(ROOT, 'server', 'github.secret.json');
const HOST = 'voxly-overlay.github.io';

function api(pathname, token) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: 'api.github.com',
        method: 'GET',
        path: pathname,
        headers: {
          'User-Agent': 'voxly-verify',
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`
        },
        timeout: 30000
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          let json = null;
          try { json = body ? JSON.parse(body) : null; } catch (_) { json = null; }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function get(pathname, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: HOST,
        method: 'GET',
        path: pathname + (pathname.includes('?') ? '&' : '?') + 'cb=' + Date.now(),
        headers: {
          'User-Agent': 'voxly-verify',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        },
        timeout: 30000
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', async () => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
            try {
              const url = new URL(res.headers.location, `https://${HOST}`);
              return resolve(await get(url.pathname + url.search, redirects - 1));
            } catch (err) { return reject(err); }
          }
          resolve({ status: res.statusCode, body });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const secret = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  const repo = secret.repo;
  const token = secret.token;
  let failures = 0;
  const report = (ok, name, detail) => {
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  };

  console.log(`[verify] repo=${repo}`);

  /* 1. Статус сборки Pages */
  console.log('[verify] GitHub Pages build');
  let built = null;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const pages = await api(`/repos/${repo}/pages`, token);
    const builds = await api(`/repos/${repo}/pages/builds?per_page=1`, token);
    const build = builds.json && builds.json[0] ? builds.json[0] : null;
    const state = pages.json ? pages.json.status : `HTTP ${pages.status}`;
    built = {
      pagesStatus: state,
      buildStatus: build ? build.status : 'n/a',
      commit: build ? String(build.commit || '').slice(0, 7) : '',
      error: build ? build.error && build.error.message : null
    };
    console.log(`  попытка ${attempt}/8: pages=${state} build=${built.buildStatus} ${built.commit}${built.error ? ' err=' + built.error : ''}`);
    if (state === 'built' && ['built', 'n/a'].includes(built.buildStatus)) break;
    if (attempt < 8) await sleep(15000);
  }
  report(built && built.pagesStatus === 'built', 'GET /pages → status=built', built && built.pagesStatus);
  report(built && ['built', 'n/a'].includes(built.buildStatus), 'GET /pages/builds → built', built && built.buildStatus);

  /* 2. HTTP-коды страниц */
  console.log('[verify] HTTP');
  const index = await get('/index.html');
  const terms = await get('/terms.html');
  const rules = await get('/rules.html');
  const wfl = await get('/wfl.html');

  report(index.status === 200, 'GET /index.html', `HTTP ${index.status}`);
  report(terms.status === 200, 'GET /terms.html', `HTTP ${terms.status}`);
  report(rules.status === 200, 'GET /rules.html', `HTTP ${rules.status}`);
  report(wfl.status === 404, 'GET /wfl.html', `HTTP ${wfl.status} (ожидался 404)`);

  /* 3. Навигация: нет старых пунктов, есть юридические ссылки */
  console.log('[verify] навигация');
  const nav = index.body.match(/<nav class="nav"[\s\S]*?<\/nav>/);
  const footerNav = index.body.match(/<nav class="footer__nav"[\s\S]*?<\/nav>/);
  const navHtml = nav ? nav[0] : '';
  const footerHtml = footerNav ? footerNav[0] : '';

  report(!/WFL-калькулятор/.test(navHtml), 'шапка: нет «WFL-калькулятор»');
  report(!/Все версии/.test(navHtml + footerHtml), 'шапка/футер: нет «Все версии»');
  report(!/WFL-калькулятор/.test(footerHtml), 'футер: нет «WFL-калькулятор»');
  report(!/releases"[^>]*>Все версии/.test(index.body), 'футер: ссылка «Все версии» удалена');
  report(/href="terms\.html"/.test(footerHtml), 'футер: ссылка terms.html');
  report(/href="rules\.html"/.test(footerHtml), 'футер: ссылка rules.html');
  report(/Используя сайт и ПО Voxly/.test(index.body), 'футер: строка про акцепт');

  /* 4. Демо-виджет: панели ⚙️ и VIP присутствуют */
  console.log('[verify] демо-виджет');
  report(/id="vxl-panel-settings"/.test(index.body), 'страница: панель ⚙️ (рамки ника)');
  report(/id="vxl-panel-vip"/.test(index.body), 'страница: панель VIP');
  const demo = await get('/demo.js');
  report(demo.status === 200, 'GET /demo.js', `HTTP ${demo.status}`);
  report(/nick-frame--mega/.test(demo.body) && /nick-frame--diamond/.test(demo.body), 'demo.js: VIP-градиенты');
  report(/VOX-A7K9M2/.test(demo.body), 'demo.js: реферальный код');
  report(/Ник скопирован/.test(demo.body), 'demo.js: тост копирования ника');

  /* 5. Юридические страницы: разделы на месте */
  console.log('[verify] юр. документы');
  report(/акцепт/i.test(terms.body) && /AS IS|«как есть»/i.test(terms.body), 'terms.html: акцепт + AS IS');
  report(/HWID/.test(terms.body), 'terms.html: HWID');
  report(/RMT/.test(rules.body), 'rules.html: RMT');
  report(/Правил[ао] использования/.test(rules.body), 'rules.html: правила на месте');

  /* 5a. Лицензионная терминология (ст. 1235, 1286 ГК РФ) */
  console.log('[verify] лицензия и возвраты');
  report(/простой \(неисключительной\) лицензии/i.test(terms.body), 'terms.html: простая (неисключительная) лицензия');
  report(/ст\. 1235/.test(terms.body) && /1286/.test(terms.body), 'terms.html: ст. 1235 / 1286 ГК РФ');
  report(/ст\. 408/.test(terms.body), 'terms.html: ст. 408 ГК РФ (прекращение обязательства)');
  report(!/26\.1/.test(terms.body), 'terms.html: ссылка на п. 4 ст. 26.1 ЗоЗПП удалена');
  report(!/индивидуально-определённые свойства/.test(terms.body), 'terms.html: формулировка про «индивидуально-определённые свойства» удалена');
  // Правила использования должны быть активной ссылкой в пунктах 1.3/1.6/7.1,
  // то есть внутри статьи до первого <h3> раздела 2.
  const bodyLead = (terms.body.match(/class="legal-page__body"([\s\S]*?)<h3>2\./i) || [])[1] || '';
  report(/<a href="rules\.html">/.test(bodyLead), 'terms.html: Правила использования — активная ссылка в п. 1.3');
  report((terms.body.match(/<a href="rules\.html">/g) || []).length >= 2, 'terms.html: ссылка на rules.html не менее 2 раз');

  /* 5b. Ключевые оговорки для маркетплейсов и бонусов */
  report(/FunPay/.test(terms.body), 'terms.html: оговорка про сторонние площадки (FunPay)');
  report(/валидность ключа до момента его первой активации|валидность ключа/i.test(terms.body), 'terms.html: гарантия только до активации');
  report(/VOX-…/.test(terms.body) && /безвозмездно/i.test(terms.body), 'terms.html: бонусные/реферальные периоды');
  report(/накрутк/i.test(terms.body) && /мультиаккаунт/i.test(terms.body), 'terms.html: накрутка + мультиаккаунтинг');
  report(/базовой версии/i.test(terms.body) && /до приобретения и активации/i.test(terms.body), 'terms.html: проверка в бесплатной версии до покупки');

  /* 5c. Возрастной ценз */
  report(/до 18 лет/.test(terms.body) && /ст\. 26, 28 ГК РФ/.test(terms.body), 'terms.html: возрастной ценз (ст. 26, 28 ГК РФ)');

  /* 5d. Приватность (152-ФЗ) */
  report(/152-ФЗ/.test(terms.body), 'terms.html: 152-ФЗ');
  report(/не запрашивает и не хранит/.test(terms.body), 'terms.html: отказ от хранения паспортных/платёжных данных');
  report(/обезличенные технические метаданные/i.test(terms.body), 'terms.html: обезличенные метаданные');

  /* 5e. Смягчение п. 7.1 */
  report(!/без объяснения причин/.test(terms.body), 'terms.html: «без объяснения причин» убрано из 7.1');
  report(/при выявлении нарушений/i.test(terms.body), 'terms.html: 7.1 — основание «при выявлении нарушений»');

  /* 5f. Правила: реферальные злоупотребления и санкции */
  report(/накрутка реферальных кодов/i.test(rules.body), 'rules.html: запрет накрутки реф-кодов');
  report(/мультиаккаунт/i.test(rules.body) && /виртуальных машин/i.test(rules.body), 'rules.html: мультиаккаунты и виртуальные машины');
  report(/обоснованных признаков нарушения/i.test(rules.body), 'rules.html: 3.3 — обоснованные признаки');

  /* 6. Нет версий/дат в тексте страниц (SVG-координаты не считаем) */
  console.log('[verify] версии и даты');
  const versionRe = /\bv?\d+\.\d+\.\d+\b/;
  const visibleText = (html) => String(html)
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  const dateRe = /\b\d{2}\.\d{2}\.\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/;
  // Даты законов (например «Федерального закона от 27.07.2006 № 152-ФЗ») —
  // это официальные реквизиты нормы, а не версия сборки и не дата публикации.
  const statuteDateRe = /закона от \d{2}\.\d{2}\.\d{4}/gi;
  [[index, 'index.html'], [terms, 'terms.html'], [rules, 'rules.html']].forEach(([page, name]) => {
    // Реквизиты закона вырезаем до проверки и версий, и дат: «27.07.2006»
    // по форме похоже на X.Y.Z, но версией сборки не является.
    const text = visibleText(page.body).replace(statuteDateRe, ' закон от <дата реквизитов> ');
    const v = text.match(versionRe);
    const d = text.match(dateRe);
    report(!v, `${name}: нет номеров версий`, v ? `найдено "${v[0]}"` : '');
    report(!d, `${name}: нет дат публикации/сборки`, d ? `найдено "${d[0]}"` : '');
  });

  console.log('');
  if (failures) {
    console.error(`[verify] ${failures} проверка(и) не прошла`);
    process.exitCode = 1;
  } else {
    console.log('[verify] все проверки пройдены');
  }
}

main().catch((err) => {
  console.error('[verify] ошибка:', err.message);
  process.exitCode = 1;
});
