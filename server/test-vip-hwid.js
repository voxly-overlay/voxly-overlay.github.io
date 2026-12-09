'use strict';

// 0.8.7: строгая серверная проверка VIP по HWID.
//   1. vipAccess: клиентский isVip игнорируется, решает база ключей;
//   2. живой сервер: Free получает VIP_REQUIRED на «Go» и не публикует jobId,
//      VIP получает ссылку roblox:// и рамку/бейдж из базы.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const vipAccess = require('./vipAccess');

const PORT = 3139;
const BASE = `http://127.0.0.1:${PORT}`;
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

const VIP_HWID = 'hwid-vip-0.8.7';
const FREE_HWID = 'hwid-free-0.8.7';
const JOB = '4a7f7bd2-1d5e-4f7b-9f6c-2c1cf1a4b9d0';
const PLACE = '920587237';

/* ===== 1. Модуль vipAccess =============================================== */

check('vipAccess: клиентский isVip:true без HWID не даёт прав', () => {
  const verdict = vipAccess.resolveVip({ hwid: '', isVip: true });
  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.isVip, false);
  assert.strictEqual(verdict.code, 'NO_HWID');
});

check('vipAccess: HWID без статуса → VIP_REQUIRED на Go', () => {
  const verdict = vipAccess.checkJoinAccess({ hwid: FREE_HWID, isVip: true, isTrader: false });
  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.code, 'VIP_REQUIRED');
});

check('vipAccess: статус берётся из переданного isTrader (уже проверен по базе)', () => {
  const verdict = vipAccess.checkJoinAccess({ hwid: VIP_HWID, isTrader: true });
  assert.strictEqual(verdict.ok, true);
  assert.strictEqual(verdict.isVip, true);
});

check('vipAccess: база спрашивается, когда isTrader не передан', () => {
  const fakeService = { isTraderHwid: (hwid) => hwid === VIP_HWID };
  assert.strictEqual(vipAccess.resolveVip({ hwid: VIP_HWID, traderService: fakeService }).isVip, true);
  assert.strictEqual(vipAccess.resolveVip({ hwid: FREE_HWID, traderService: fakeService }).isVip, false);
});

check('vipAccess: падение базы не выдаёт VIP (fail-closed)', () => {
  const broken = {
    isTraderHwid: () => {
      throw new Error('db down');
    }
  };
  assert.strictEqual(vipAccess.resolveVip({ hwid: VIP_HWID, traderService: broken }).isVip, false);
});

check('vipAccess: sanitizeVipFlags выбрасывает клиентский флаг', () => {
  const clean = vipAccess.sanitizeVipFlags({ isVip: true, frameVip: true }, { isVip: false });
  assert.strictEqual(clean.isVip, false);
  assert.strictEqual(clean.clientClaimedVip, true);
});

check('server.js: продовая рамка считается по isVip из HWID, а не по payload', () => {
  const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.ok(/const isVip = vipAccess\.resolveVip\(\{ hwid: current\.hwid, isTrader \}\)\.isVip;/.test(source), 'isVip must come from vipAccess');
  assert.ok(/frameVip: frameResolved\.vip === true && isVip === true/.test(source), 'frameVip must be gated by HWID VIP');
  assert.ok(/jobId: isVip \? joinJobId : ''/.test(source), 'free senders must not publish jobId');
  assert.ok(!/payload\.isVip/.test(source), 'client isVip must never be read');
  assert.ok(/socket\.on\('vip_join'/.test(source), 'vip_join gate missing');
});

/* ===== 2. Живой сервер =================================================== */

function request(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + pathname);
    const data = body ? JSON.stringify(body) : null;
    const req = require('http').request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {})
        },
        timeout: 15000
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => {
          raw += c;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runLiveTests() {
  const ioClient = require('socket.io-client');

  function connect(hwid, username) {
    const socket = ioClient(BASE, {
      transports: ['websocket'],
      reconnection: false,
      auth: { username, jobId: JOB, placeId: PLACE, hwid }
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('join timeout')), 10000);
      socket.on('joined', (payload) => {
        clearTimeout(timer);
        resolve({ socket, payload });
      });
      socket.on('connection_rejected', (payload) => {
        clearTimeout(timer);
        reject(new Error('rejected: ' + (payload && payload.reason)));
      });
      socket.on('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  const free = await connect(FREE_HWID, 'FreeTest87');
  check('join: Free подключён без VIP', () => {
    assert.strictEqual(free.payload.trader.isTrader, false);
  });

  // Free присылает isVip:true и vip_join — сервер обязан отказать.
  const freeJoin = await new Promise((resolve) => {
    free.socket.emit(
      'vip_join',
      { jobId: JOB, placeId: PLACE, isVip: true },
      (result) => resolve(result || {})
    );
  });
  check('vip_join: Free → VIP_REQUIRED (клиентский isVip не помогает)', () => {
    assert.strictEqual(freeJoin.ok, false);
    assert.strictEqual(freeJoin.code, 'VIP_REQUIRED');
    assert.ok(!freeJoin.url, 'free must not receive a roblox:// url');
  });

  // Free-сообщение не должно содержать jobId и VIP-рамку.
  const freeMessage = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 8000);
    free.socket.on('chat_message', (message) => {
      if (message && message.author === 'FreeTest87') {
        clearTimeout(timer);
        resolve(message);
      }
    });
    free.socket.emit(
      'chat_message',
      { text: 'free message test 0.8.7', channel: 'trade', frameStyle: 'vip_gold', isVip: true, frameVip: true },
      () => {}
    );
  });
  check('chat: Free-сообщение пришло', () => assert.ok(freeMessage, 'no chat_message'));
  check('chat: Free не публикует jobId', () => {
    assert.strictEqual(freeMessage.jobId, '');
    assert.strictEqual(freeMessage.join.jobId, '');
  });
  check('chat: VIP-рамка Free сброшена на default', () => {
    assert.strictEqual(freeMessage.frameStyle, 'default');
    assert.strictEqual(freeMessage.frameVip, false);
    assert.strictEqual(freeMessage.frameBubble, false);
  });

  // VIP-клиент: ключ выдан на HWID в базе.
  const vip = await connect(VIP_HWID, 'VipTest87');
  check('join: VIP подключён с бейджем TRADER', () => {
    assert.strictEqual(vip.payload.trader.isTrader, true);
  });

  const vipJoin = await new Promise((resolve) => {
    vip.socket.emit('vip_join', { jobId: JOB, placeId: PLACE }, (result) => resolve(result || {}));
  });
  check('vip_join: VIP получает ссылку roblox://', () => {
    assert.strictEqual(vipJoin.ok, true);
    assert.strictEqual(vipJoin.url, `roblox://placeId=${PLACE}&gameInstanceId=${JOB}`);
  });

  const vipJoinBad = await new Promise((resolve) => {
    vip.socket.emit('vip_join', { jobId: 'not-a-uuid' }, (result) => resolve(result || {}));
  });
  check('vip_join: мусорный jobId отклоняется', () => {
    assert.strictEqual(vipJoinBad.ok, false);
    assert.strictEqual(vipJoinBad.code, 'BAD_JOB_ID');
  });

  const vipMessage = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 8000);
    vip.socket.on('chat_message', (message) => {
      if (message && message.author === 'VipTest87') {
        clearTimeout(timer);
        resolve(message);
      }
    });
    vip.socket.emit(
      'chat_message',
      { text: 'vip message test 0.8.7', channel: 'trade', frameStyle: 'vip_gold' },
      () => {}
    );
  });
  check('chat: VIP-сообщение получило gold-рамку и jobId', () => {
    assert.ok(vipMessage, 'no vip chat_message');
    assert.strictEqual(vipMessage.frameStyle, 'vip_gold');
    assert.strictEqual(vipMessage.frameVip, true);
    assert.strictEqual(vipMessage.frameBubble, true);
    assert.strictEqual(vipMessage.join.jobId, JOB);
  });

  free.socket.close();
  vip.socket.close();
}

async function main() {
  const keysFile = path.join(os.tmpdir(), `voxly-vip-keys-${Date.now()}.json`);
  // Ключ активен 30 дней и привязан к VIP_HWID: база — единственный источник правды.
  const now = Date.now();
  const link = require('./joinLink');
  const http = require('http');
  void link;
  void http;
  fs.writeFileSync(
    keysFile,
    JSON.stringify({
      keys: [
        {
          key: 'VOXLY-VIP8-0000-0001',
          days: 30,
          createdAt: new Date(now - 1000).toISOString(),
          activatedAt: new Date(now - 1000).toISOString(),
          expiresAt: new Date(now + 30 * 24 * 3600 * 1000).toISOString(),
          boundHwid: VIP_HWID,
          boundUsername: 'VipTest87',
          revoked: false
        }
      ]
    }),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-vip-referrals-${process.pid}.json`),
      TRADER_KEYS_FILE: keysFile,
      VALUES_DISABLE_REMOTE: '1',
      SHOP_DATA_FILE: path.join(os.tmpdir(), `voxly-vip-shop-${process.pid}.json`),
      MODERATION_FILE: path.join(os.tmpdir(), `voxly-vip-moderation-${process.pid}.json`),
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });

  const deadline = Date.now() + 25000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await request('GET', '/api/version');
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch (_) {
      /* сервер ещё поднимается */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  try {
    assert.ok(ready, `server did not start in time:\n${output.slice(-1200)}`);
    await runLiveTests();
  } finally {
    try {
      child.kill();
    } catch (_) {
      /* ignore */
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      fs.rmSync(keysFile, { force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

main()
  .then(() => {
    console.log(`[test:vip] ${pass} checks OK (server-side HWID VIP gate)`);
  })
  .catch((err) => {
    console.error('[test:vip] FAILED:', err.message);
    process.exit(1);
  });
