'use strict';

/**
 * Настройка защиты ветки main через GitHub API.
 *
 * Политика (согласована с процессом публикации):
 *   - force pushes  — запрещены (историю нельзя переписать);
 *   - удаление main — запрещено;
 *   - обязательные ревью/статус-чеки НЕ включаются: deploy-github.js и
 *     релизы пишут в main напрямую через Contents API;
 *   - enforce_admins=false: владелец-токен сохраняет право bypass.
 *
 *   node server/scripts/setup-branch-protection.js [--dry-run]
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..', '..');
const SECRET_PATH = path.join(ROOT, 'server', 'github.secret.json');

const POLICY = {
  required_status_checks: null,
  enforce_admins: false,
  required_pull_request_reviews: null,
  restrictions: null,
  allow_force_pushes: false,
  allow_deletions: false,
  required_conversation_resolution: false,
  required_linear_history: false,
  lock_branch: false,
  allow_fork_syncing: false
};

function api({ pathname, token, method = 'GET', body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      'User-Agent': 'voxly-branch-protection',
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

function summarize(p) {
  return {
    force_pushes_blocked: p.allow_force_pushes === false || (p.allow_force_pushes && p.allow_force_pushes.enabled === false),
    deletions_blocked: p.allow_deletions === false || (p.allow_deletions && p.allow_deletions.enabled === false),
    enforce_admins: p.enforce_admins ? p.enforce_admins.enabled : null,
    required_reviews: p.required_pull_request_reviews
      ? p.required_pull_request_reviews.required_approving_review_count
      : 0,
    status_checks: p.required_status_checks ? p.required_status_checks.contexts : null
  };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const secret = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  const repo = secret.repo;
  const token = secret.token;
  const branch = 'main';

  console.log(`[protect] repo=${repo} branch=${branch}${dryRun ? ' (dry-run)' : ''}`);

  const before = await api({ pathname: `/repos/${repo}/branches/${branch}/protection`, token });
  if (before.status === 404 || (before.json && before.json.message === 'Branch not protected')) {
    console.log('[protect] было: ветка не защищена');
  } else if (before.status === 200) {
    console.log('[protect] было:', JSON.stringify(summarize(before.json)));
  } else {
    console.log(`[protect] было: HTTP ${before.status}`);
  }

  if (dryRun) {
    console.log('[protect] dry-run: PUT не выполняется. Политика:', JSON.stringify(POLICY));
    return;
  }

  const put = await api({
    pathname: `/repos/${repo}/branches/${branch}/protection`,
    token,
    method: 'PUT',
    body: POLICY
  });
  if (put.status !== 200) {
    throw new Error(`PUT protection: HTTP ${put.status} ${put.json && put.json.message ? put.json.message : ''}`);
  }
  console.log('[protect] PUT ok');

  const after = await api({ pathname: `/repos/${repo}/branches/${branch}/protection`, token });
  if (after.status !== 200) throw new Error(`не удалось перечитать защиту: HTTP ${after.status}`);
  const s = summarize(after.json);
  console.log('[protect] стало:', JSON.stringify(s));

  let failures = 0;
  const check = (ok, name) => {
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}`);
  };
  check(s.force_pushes_blocked, 'allow_force_pushes: false');
  check(s.deletions_blocked, 'allow_deletions: false');
  check(s.required_reviews === 0, 'нет обязательных ревью (авто-коммиты не блокируются)');
  check(s.status_checks === null, 'нет обязательных статус-чеков (Pages не блокируется)');
  check(s.enforce_admins === false, 'enforce_admins=false (владелец может bypass)');

  console.log('');
  if (failures) {
    console.error(`[protect] ${failures} проверка(и) не прошла`);
    process.exitCode = 1;
  } else {
    console.log('[protect] защита main настроена');
  }
}

main().catch((err) => {
  console.error('[protect] ошибка:', err.message);
  process.exitCode = 1;
});
