'use strict';

// ============================================================================
// Client-side loader for GET /api/icon-hashes.
// Keeps the fingerprint index in memory for 6 hours and mirrors it to disk so
// the scanner keeps working when the chat server is temporarily unreachable.
// ============================================================================

const fs = require('fs');
const path = require('path');

const INDEX_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12000;

function createIconIndexClient(options = {}) {
  const serverUrl = String(options.serverUrl || 'http://localhost:3000').replace(/\/$/, '');
  const cacheFile = options.cacheFile || null;
  const fetchImpl = options.fetchImpl || global.fetch;
  const ttlMs = Number(options.ttlMs) || INDEX_TTL_MS;

  let memory = null;
  let inFlight = null;

  function readDisk() {
    if (!cacheFile) return null;
    try {
      const raw = fs.readFileSync(cacheFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries) || !parsed.entries.length) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function writeDisk(payload) {
    if (!cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, cacheFile);
    } catch (err) {
      console.error('[icons] failed to cache index on disk:', err.message);
    }
  }

  async function download() {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${serverUrl}/api/icon-hashes`, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'tuna-skip-browser-warning': '1' }
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const type = String(response.headers && response.headers.get ? response.headers.get('content-type') : '');
      if (type && !type.includes('application/json')) {
        throw new Error(`unexpected content-type: ${type}`);
      }
      const payload = await response.json();
      if (!payload || !Array.isArray(payload.entries)) throw new Error('malformed icon index');
      return {
        version: payload.version || 1,
        updatedAt: payload.updatedAt || null,
        background: payload.background || null,
        entries: payload.entries.filter((entry) => entry && entry.id && entry.aHash && entry.grid),
        source: 'network'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function getEntries(options2 = {}) {
    const force = options2.force === true;
    if (!force && memory && Date.now() - memory.fetchedAt < ttlMs) {
      return { ok: true, ...memory };
    }
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        const payload = await download();
        memory = { ...payload, fetchedAt: Date.now(), stale: false };
        writeDisk({ ...memory });
        return { ok: true, ...memory };
      } catch (err) {
        const disk = memory || readDisk();
        if (disk && Array.isArray(disk.entries) && disk.entries.length) {
          memory = { ...disk, fetchedAt: disk.fetchedAt || 0, stale: true };
          return { ok: true, ...memory, error: err.message };
        }
        return { ok: false, entries: [], stale: true, error: err.message };
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return { getEntries, clear: () => { memory = null; } };
}

module.exports = { createIconIndexClient, INDEX_TTL_MS };