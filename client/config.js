'use strict';

/**
 * Client configuration.
 *
 * Priority:
 *   1. ROBLOX_CHAT_SERVER_URL environment variable (advanced / tests);
 *   2. server-config.json next to the executable:
 *        { "serverUrl": "https://your-tunnel.example.com" }
 *      For the Portable build electron-builder exposes the original exe
 *      directory as PORTABLE_EXECUTABLE_DIR.
 *   3. https://jisxrk-85-15-176-102.a.2na.am
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_SERVER_URL = 'https://jisxrk-85-15-176-102.a.2na.am';
const CONFIG_FILE_NAME = 'server-config.json';

function normalizeServerUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) return null;
  return trimmed.replace(/\/+$/, '');
}

function readConfigFrom(dir) {
  if (!dir) return null;
  const file = path.join(dir, CONFIG_FILE_NAME);
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const url = normalizeServerUrl(parsed && parsed.serverUrl);
    if (!url) {
      console.error(`[config] ${file}: "serverUrl" must be an http(s) URL`);
      return null;
    }
    return url;
  } catch (err) {
    console.error(`[config] cannot read ${file}: ${err.message}`);
    return null;
  }
}

function resolveServerUrl(options = {}) {
  const env = options.env || process.env;

  const envUrl = normalizeServerUrl(env.ROBLOX_CHAT_SERVER_URL);
  if (envUrl) return { url: envUrl, source: 'env' };

  const execPath = options.execPath || process.execPath;
  const dirs = [
    options.portableDir != null ? options.portableDir : env.PORTABLE_EXECUTABLE_DIR,
    options.execDir || (execPath ? path.dirname(execPath) : null),
    options.cwd || process.cwd()
  ];

  const seen = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const url = readConfigFrom(dir);
    if (url) return { url, source: 'file' };
  }

  return { url: DEFAULT_SERVER_URL, source: 'default' };
}

const resolved = resolveServerUrl();

const DEFAULT_DISCORD_INVITE = 'https://discord.gg/CzxHVRduwF';

function normalizeInvite(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Discord invite URL. Overridable without a rebuild via
 *   ROBLOX_CHAT_DISCORD_INVITE env  or  `"discordInvite": "..."` in server-config.json.
 * Falls back to DEFAULT_DISCORD_INVITE.
 */
function getDiscordInvite(options = {}) {
  const env = options.env || process.env;
  const fromEnv = normalizeInvite(env.ROBLOX_CHAT_DISCORD_INVITE);
  if (fromEnv) return fromEnv;

  const execPath = options.execPath || process.execPath;
  const dirs = [
    options.portableDir != null ? options.portableDir : env.PORTABLE_EXECUTABLE_DIR,
    options.execDir || (execPath ? path.dirname(execPath) : null),
    options.cwd || process.cwd()
  ];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const file = path.join(dir, CONFIG_FILE_NAME);
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const invite = normalizeInvite(parsed && parsed.discordInvite);
      if (invite) return invite;
    } catch (err) {
      console.error(`[config] discordInvite lookup failed in ${dir}: ${err.message}`);
    }
  }
  return DEFAULT_DISCORD_INVITE;
}

module.exports = {
  DEFAULT_DISCORD_INVITE,
  getDiscordInvite,
  SERVER_URL: resolved.url,
  SERVER_URL_SOURCE: resolved.source,
  DEFAULT_SERVER_URL,
  CONFIG_FILE_NAME,
  resolveServerUrl
};
