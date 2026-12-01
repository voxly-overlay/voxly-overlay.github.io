'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveServerUrl, DEFAULT_SERVER_URL, CONFIG_FILE_NAME } = require('./config');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-config-'));
const configPath = path.join(dir, CONFIG_FILE_NAME);

try {
  fs.writeFileSync(configPath, JSON.stringify({ serverUrl: 'https://tunnel.example.com/' }), 'utf8');
  const fromFile = resolveServerUrl({ env: {}, portableDir: dir, execPath: 'C:/nope/app.exe', cwd: 'C:/nope' });
  assert.strictEqual(fromFile.url, 'https://tunnel.example.com');
  assert.strictEqual(fromFile.source, 'file');

  const envWins = resolveServerUrl({ env: { ROBLOX_CHAT_SERVER_URL: 'http://10.0.0.5:3000' }, portableDir: dir, execPath: 'C:/nope/app.exe', cwd: 'C:/nope' });
  assert.strictEqual(envWins.url, 'http://10.0.0.5:3000');
  assert.strictEqual(envWins.source, 'env');

  fs.writeFileSync(configPath, JSON.stringify({ serverUrl: 'not-a-url' }), 'utf8');
  const invalid = resolveServerUrl({ env: {}, portableDir: dir, execPath: 'C:/nope/app.exe', cwd: 'C:/nope' });
  assert.strictEqual(invalid.url, DEFAULT_SERVER_URL);
  assert.strictEqual(invalid.source, 'default');

  fs.unlinkSync(configPath);
  const missing = resolveServerUrl({ env: {}, portableDir: dir, execPath: 'C:/nope/app.exe', cwd: 'C:/nope' });
  assert.strictEqual(missing.url, DEFAULT_SERVER_URL);
  assert.strictEqual(missing.source, 'default');

  console.log('[test] server-config.json resolution OK');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
