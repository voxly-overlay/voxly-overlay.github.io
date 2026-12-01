'use strict';

/**
 * Аудит утечек в публичном репозитории GitHub Pages.
 *
 * Проверяет: есть ли в ветке main (и в истории коммитов) файлы секретов,
 * ключей, баз данных и пользовательских данных. Содержимое не печатает —
 * только имена путей и статусы.
 *
 *   node server/scripts/audit-remote-secrets.js
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..', '..');
const SECRET_PATH = path.join(ROOT, 'server', 'github.secret.json');

// Подозрительные пути: секреты, ключи, БД, пользовательские данные.
const SUSPICIOUS = [
  { label: 'github.secret.json', re: /(^|\/)github\.secret\.json$/i },
  { label: 'admin.config.json', re: /(^|\/)admin\.config\.json$/i },
  { label: 'trader-keys.json', re: /(^|\/)trader-keys\.json$/i },
  { label: 'referrals.json', re: /(^|\/)referrals\.json$/i },
  { label: '.env*', re: /(^|\/)\.env(\..*)?$/i },
  { label: '*.secret.*', re: /\.secret\.[a-z0-9]+$/i },
  { label: '*.key', re: /\.key$/i },
  { label: '*.pem', re: /\.pem$/i },
  { label: '*.sqlite/*.db', re: /\.(sqlite3?|db)$/i },
  { label: '*.bak', re: /\.bak$/i },
  { label: '*.log', re: /\.log$/i },
  { label: 'server data (любые *.json в data/)', re: /(^|\/)server\/data\//i },
  { label: 'updates/*.exe', re: /(^|\/)updates\/.*\.exe$/i }
];

function api(pathname, token, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      'User-Agent': 'voxly-security-audit',
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = https.request(
      { host: 'api.github.com', path: pathname, method, headers, timeout: 45000 },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          let json = null;
          try { json = data ? JSON.parse(data) : null; } catch (_) { json = null; }
          resolve({ status: res.statusCode, json, raw: data });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function listTree({ repo, token, ref }) {
  const out = [];
  let page = 1;
  for (;;) {
    const res = await api(`/repos/${repo}/git/trees/${ref}?recursive=1&per_page=100&page=${page}`, token);
    if (res.status !== 200 || !res.json || !Array.isArray(res.json.tree)) break;
    out.push(...res.json.tree.filter((e) => e.type === 'blob').map((e) => e.path));
    if (!res.json.truncated && res.json.tree.length < 100) break;
    page += 1;
    if (page > 20) break;
  }
  return out;
}

/* Полная история: все коммиты в main и все файлы, которые когда-либо были в них. */
async function listHistoryFiles({ repo, token }) {
  const seen = new Set();
  let page = 1;
  let commits = 0;
  for (;;) {
    const res = await api(`/repos/${repo}/commits?sha=main&per_page=100&page=${page}`, token);
    if (res.status !== 200 || !Array.isArray(res.json) || !res.json.length) break;
    for (const commit of res.json) {
      if (!commit.sha) continue;
      commits += 1;
      const tree = await api(`/repos/${repo}/git/trees/${commit.sha}?recursive=1`, token);
      if (tree.json && Array.isArray(tree.json.tree)) {
        for (const e of tree.json.tree) {
          if (e.type === 'blob') seen.add(e.path);
        }
      }
    }
    if (res.json.length < 100) break;
    page += 1;
    if (page > 10) break;
  }
  return { files: seen, commits };
}

function matchSuspicious(list) {
  const hits = [];
  for (const file of list) {
    for (const rule of SUSPICIOUS) {
      if (rule.re.test(file)) {
        hits.push({ file, label: rule.label });
        break;
      }
    }
  }
  return hits;
}

async function main() {
  const secret = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  const repo = secret.repo;
  const token = secret.token;

  console.log(`[audit] repo=${repo}`);

  const repoInfo = await api(`/repos/${repo}`, token);
  if (repoInfo.status === 200) {
    const r = repoInfo.json;
    console.log(`[audit] visibility=${r.visibility || (r.private ? 'private' : 'public')} default_branch=${r.default_branch}`);
    console.log(`[audit] security: dependabot_alerts=${r.security_and_analysis && r.security_and_analysis.dependabot_security_updates ? r.security_and_analysis.dependabot_security_updates.status : 'n/a'}`);
  } else {
    console.log(`[audit] не удалось прочитать репозиторий: HTTP ${repoInfo.status}`);
  }

  /* 1. Текущее состояние main */
  const treeRes = await api(`/repos/${repo}/git/trees/main?recursive=1`, token);
  const current = treeRes.json && Array.isArray(treeRes.json.tree)
    ? treeRes.json.tree.filter((e) => e.type === 'blob').map((e) => e.path)
    : [];
  console.log(`[audit] файлов в main: ${current.length}`);
  const currentHits = matchSuspicious(current);

  /* 2. История всех коммитов */
  const history = await listHistoryFiles({ repo, token });
  const historyHits = matchSuspicious([...history.files]);
  console.log(`[audit] коммитов просканировано: ${history.commits}, уникальных путей в истории: ${history.files.size}`);

  /* 3. Вердикт */
  let failures = 0;
  const check = (ok, name, detail) => {
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  };

  console.log('[audit] утечки в текущей ветке main');
  check(currentHits.length === 0, 'в main нет секретов/ключей/БД/пользовательских данных',
    currentHits.map((h) => h.file).join(', ') || 'чисто');

  console.log('[audit] утечки в истории коммитов');
  check(historyHits.length === 0, 'в истории нет секретов/ключей/БД/пользовательских данных',
    historyHits.map((h) => `${h.file} (${h.label})`).join('; ') || 'чисто');

  /* 4. Обязательные спец-пути */
  console.log('[audit] точечная проверка обязательных путей');
  for (const p of ['server/github.secret.json', 'server/admin.config.json', 'server/data/trader-keys.json', 'server/data/referrals.json', '.env']) {
    check(!history.files.has(p), `путь ${p} никогда не коммитился`);
  }

  console.log('');
  if (failures) {
    console.error(`[audit] НАЙДЕНЫ ПРОБЛЕМЫ: ${failures}`);
    process.exitCode = 1;
  } else {
    console.log('[audit] утечек не обнаружено');
  }
}

main().catch((err) => {
  console.error('[audit] ошибка:', err.message);
  process.exitCode = 1;
});
