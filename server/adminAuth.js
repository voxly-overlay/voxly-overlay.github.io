'use strict';

// ============================================================================
// Admin auth for the local web panel (/admin).
// Password source: ADMIN_PASSWORD env -> server/admin.config.json -> generated.
// Sessions live in memory (12 h TTL) and never touch disk.
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_FILE = path.join(__dirname, 'admin.config.json');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

const sessions = new Map(); // token -> expiresAt
const loginAttempts = new Map(); // ip -> { count, resetAt }

function randomPassword() {
  return `voxly-${crypto.randomBytes(6).toString('hex')}`;
}

function readConfig() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.error('[admin] admin.config.json повреждён:', err.message);
    return {};
  }
}

function writeConfig(config) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error('[admin] не удалось сохранить admin.config.json:', err.message);
  }
}

function resolvePassword() {
  const fromEnv = String(process.env.ADMIN_PASSWORD || '').trim();
  if (fromEnv) return { password: fromEnv, source: 'env ADMIN_PASSWORD' };

  const config = readConfig();
  const stored = String(config.adminPassword || '').trim();
  if (stored) return { password: stored, source: 'admin.config.json' };

  const generated = randomPassword();
  writeConfig({ ...config, adminPassword: generated, createdAt: new Date().toISOString() });
  return { password: generated, source: 'сгенерирован и сохранён в admin.config.json' };
}

// Пароль резолвится лениво: простой `require('./adminAuth')` (например, из тестов)
// не должен создавать admin.config.json. Файл появится при первом старте/входе.
let cachedCredentials = null;

function credentials() {
  if (!cachedCredentials) cachedCredentials = resolvePassword();
  return cachedCredentials;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function checkPassword(candidate) {
  const hash = sha256(candidate == null ? '' : candidate);
  return crypto.timingSafeEqual(hash, sha256(credentials().password));
}

function prune(now) {
  for (const [token, expiresAt] of sessions) {
    if (expiresAt <= now) sessions.delete(token);
  }
  for (const [ip, entry] of loginAttempts) {
    if (entry.resetAt <= now) loginAttempts.delete(ip);
  }
}

function login(ip, password) {
  const now = Date.now();
  prune(now);

  const key = String(ip || 'local');
  const entry = loginAttempts.get(key);
  if (entry && entry.resetAt > now && entry.count >= LOGIN_MAX_ATTEMPTS) {
    return {
      ok: false,
      code: 'RATE_LIMIT',
      reason: 'Слишком много попыток входа. Подождите 10 минут.',
      retryAfterMs: entry.resetAt - now
    };
  }

  if (!checkPassword(password)) {
    const next = entry && entry.resetAt > now
      ? { count: entry.count + 1, resetAt: entry.resetAt }
      : { count: 1, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(key, next);
    return { ok: false, code: 'BAD_PASSWORD', reason: 'Неверный пароль.' };
  }

  loginAttempts.delete(key);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, now + SESSION_TTL_MS);
  return { ok: true, token, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

function verify(token) {
  const value = String(token || '');
  if (!value) return false;
  const now = Date.now();
  prune(now);
  const expiresAt = sessions.get(value);
  if (!expiresAt || expiresAt <= now) return false;
  return true;
}

function logout(token) {
  sessions.delete(String(token || ''));
}

function getPassword() {
  const current = credentials();
  return { password: current.password, source: current.source };
}

// ===== Trusted desktop manager (Voxly Server Admin) =========================
// Локальное Electron-приложение само поднимает этот сервер и передаёт ему
// ADMIN_DESKTOP_TOKEN через окружение. Такой клиент не вводит пароль вручную:
// он предъявляет детерминированный токен, сравнение — timingSafeEqual.
// Проверка максимально узкая: токен должен быть задан в окружении процесса
// (>= 24 символов) и прийти с loopback-адреса.
const MIN_DESKTOP_TOKEN_LENGTH = 24;

function isLoopbackIp(ip) {
  const value = String(ip || '');
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function desktopToken() {
  const value = String(process.env.ADMIN_DESKTOP_TOKEN || '').trim();
  return value.length >= MIN_DESKTOP_TOKEN_LENGTH ? value : '';
}

function desktopTokenEnabled() {
  return desktopToken() !== '';
}

function checkDesktopToken(ip, candidate) {
  const expected = desktopToken();
  const value = String(candidate || '').trim();
  if (!expected || !value || !isLoopbackIp(ip)) return false;
  return crypto.timingSafeEqual(sha256(value), sha256(expected));
}

// Выдаёт сессию после успешной проверки токена десктоп-менеджера.
function loginWithDesktopToken(ip, candidate) {
  if (!checkDesktopToken(ip, candidate)) {
    return { ok: false, code: 'BAD_DESKTOP_TOKEN', reason: 'Токен десктоп-приложения отклонён.' };
  }
  const now = Date.now();
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, now + SESSION_TTL_MS);
  return { ok: true, token, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

module.exports = {
  checkPassword,
  login,
  verify,
  logout,
  getPassword,
  desktopTokenEnabled,
  loginWithDesktopToken
};