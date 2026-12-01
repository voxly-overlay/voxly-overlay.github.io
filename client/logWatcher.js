'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');

const FALLBACK = Object.freeze({
  username: 'Guest_RU',
  userId: '0',
  placeId: '920587237',
  jobId: 'local-test-server',
  inGame: false,
  source: 'fallback',
  logFile: null,
  reconnect: false
});

const TAIL_BYTES = 2 * 1024 * 1024;
const HEAD_BYTES = 150 * 1024;
const ROBLOX_USER_API = 'https://users.roblox.com/v1/users/';
const USER_FETCH_TIMEOUT_MS = 5000;
const USERNAME_CACHE = new Map();
const USERNAME_PENDING = new Map();

const JOIN_RE = /Joining game ['"]([^'"]+)['"]\s+place\s+(\d+)/i;
const LEAVE_RE = /(?:leaveUGCGameInternal|leaveUGCGame:|navigation\/home|Client:Disconnect)/i;
// "Перезайти" (Reconnect) after the 20-minute AFK kick: RobloxPlayerBeta.exe
// keeps running, the log gets a fresh join for a new jobId, sometimes without
// the classic "Joining game" line. The reconnect marker itself must never turn
// inGame off — it only signals that the same session continues.
const RECONNECT_RE = /(?:reconnect|rejoin|Reconnected to|connection to the game server was lost|LostConnection)/i;

function getLogsDir() {
  return process.env.ROBLOX_CHAT_LOG_DIR || path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'logs');
}

function listLogFiles() {
  const dir = getLogsDir();
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.log$/i.test(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      files.push({ path: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
    } catch {
      // file may be locked/removed between readdir and stat — ignore
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

function findLatestLogFile() {
  return listLogFiles()[0] || null;
}

function findRecentLogFiles(limit = 2) {
  return listLogFiles().slice(0, Math.max(1, Number(limit) || 2));
}

function readHead(filePath, maxBytes = HEAD_BYTES) {
  try {
    const stat = fs.statSync(filePath);
    const length = Math.min(stat.size, maxBytes);
    if (length <= 0) return '';

    const fd = fs.openSync(filePath, 'r');
    try {
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, 0);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function readTail(filePath, maxBytes = TAIL_BYTES) {
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    if (length <= 0) return '';

    const fd = fs.openSync(filePath, 'r');
    try {
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, start);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function lastMatch(regex, text) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let match;
  let last = null;
  while ((match = re.exec(text)) !== null) {
    last = match;
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  return last;
}

function lastIndexMatch(regex, text) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let match;
  let lastIndex = -1;
  while ((match = re.exec(text)) !== null) {
    lastIndex = match.index;
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  return lastIndex;
}

function extractJobAndPlace(text) {
  const joinRe = /Joining game ['"]([^'"]+)['"]\s+place\s+(\d+)/i;
  const join = lastMatch(joinRe, text);
  if (join) return { jobId: join[1], placeId: join[2] };

  const job = lastMatch(/jobId["'\s:=]+([0-9a-f-]{20,})/i, text);
  const place = lastMatch(/(?:placeId|PlaceID)["'\s:=]+(\d+)/i, text);
  return {
    jobId: job ? job[1] : null,
    placeId: place ? place[1] : null
  };
}

function normalizeLogText(text) {
  // Roblox writes join data both as plain JSON and as URL-encoded query args.
  let normalized = String(text || '');
  for (let pass = 0; pass < 2; pass += 1) {
    normalized = normalized
      .replace(/%22/gi, '"')
      .replace(/%3a/gi, ':')
      .replace(/%2c/gi, ',')
      .replace(/%2f/gi, '/')
      .replace(/%7b/gi, '{')
      .replace(/%7d/gi, '}')
      .replace(/%3d/gi, '=')
      .replace(/%26/gi, '&');
  }
  return normalized;
}

function extractUserFields(text) {
  const namePatterns = [
    /"UserName"\s*:\s*"([A-Za-z0-9_]{3,24})"/i,
    /\bUserName\b\s*["']?\s*[:=]\s*["']?([A-Za-z0-9_]{3,24})\b/i,
    /[?&;]UserName\s*=\s*([A-Za-z0-9_]{3,24})\b/i,
    /"Username"\s*:\s*"([A-Za-z0-9_]{3,24})"/i,
    /(?:Username|PlayerName|AccountName)\s*[:=]\s*["']([A-Za-z0-9_]{3,24})["']/i,
    /(?:Username|PlayerName|AccountName)\s*[:=]\s*([A-Za-z0-9_]{3,24})\b/i,
    /Player\s+([A-Za-z0-9_]{3,24})\s*\((\d+)\)/i
  ];

  let username = null;
  let userId = null;

  for (const pattern of namePatterns) {
    const match = lastMatch(pattern, text);
    if (match) {
      username = match[1];
      userId = match[2] || null;
      break;
    }
  }

  if (!userId) {
    const idPatterns = [
      /"UserId"\s*:\s*"?(\d{1,20})"?/i,
      /\bUserId\b\s*["']?\s*[:=]\s*["']?(\d{1,20})\b/i,
      /[?&;]UserId\s*=\s*(\d{1,20})\b/i,
      /"UserID"\s*:\s*(\d{1,20})/i,
      /\buserId\b\s*["'\s:=]+(\d{1,20})/i,
      /\bPlayerId\b\s*[:=]\s*(\d{1,20})/i
    ];

    for (const pattern of idPatterns) {
      const match = lastMatch(pattern, text);
      if (match) {
        userId = match[1];
        break;
      }
    }
  }

  if (userId === '0') userId = null;
  return { username, userId };
}

function extractUser(text) {
  if (!text) return { username: null, userId: null };

  const normalized = normalizeLogText(text);
  const joinIndex = normalized.lastIndexOf('joinScriptUrl');
  if (joinIndex !== -1) {
    // The join URL can be long; only scan that single line, not the rest of the log.
    const lineEnd = normalized.indexOf('\n', joinIndex);
    const chunk = normalized.slice(joinIndex, lineEnd === -1 ? undefined : lineEnd);
    const joined = extractUserFields(chunk);
    if (joined.username || joined.userId) return joined;
  }

  return extractUserFields(normalized);
}

function mergeUsers(primary, secondary) {
  return {
    username: (primary && primary.username) || (secondary && secondary.username) || null,
    userId: (primary && primary.userId) || (secondary && secondary.userId) || null
  };
}

/**
 * Reads identity from the fresh log first: head (launch params / joinScriptUrl)
 * plus tail (late join data). If the fresh log has no identity, the previous
 * log is used, but only when its user id/name does not contradict the fresh one.
 */
function recoverUserIdentity(latestSample, previousFile) {
  const current = mergeUsers(extractUser(latestSample.head), extractUser(latestSample.tail));
  if ((current.username && current.userId) || !previousFile) return current;

  let previous = extractUser(readHead(previousFile.path));
  if (!previous.username || !previous.userId) {
    previous = mergeUsers(previous, extractUser(readTail(previousFile.path)));
  }

  if (!current.userId && !current.username) return previous;

  if (current.userId && !current.username) {
    if (previous.username && (!previous.userId || previous.userId === current.userId)) {
      current.username = previous.username;
    }
  } else if (!current.userId && current.username) {
    if (previous.userId && previous.username &&
        previous.username.toLowerCase() === current.username.toLowerCase()) {
      current.userId = previous.userId;
    }
  }

  return current;
}

function fetchRobloxUsername(userId) {
  const id = String(userId || '').trim();
  if (!/^\d{1,20}$/.test(id) || id === '0') return Promise.resolve(null);
  if (USERNAME_CACHE.has(id)) return Promise.resolve(USERNAME_CACHE.get(id));
  if (USERNAME_PENDING.has(id)) return USERNAME_PENDING.get(id);

  let resolvePromise;
  const promise = new Promise((resolve) => { resolvePromise = resolve; });
  USERNAME_PENDING.set(id, promise);

  let settled = false;
  const finish = (name) => {
    if (settled) return;
    settled = true;
    USERNAME_CACHE.set(id, name);
    USERNAME_PENDING.delete(id);
    resolvePromise(name);
  };

  const endpoint = `${ROBLOX_USER_API}${encodeURIComponent(id)}`;
  let request;
  try {
    request = https.get(endpoint, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Voxly-RobloxChatOverlay/0.3.4'
      }
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) request.destroy(new Error('response too large'));
      });
      response.on('end', () => {
        if (response.statusCode !== 200) {
          finish(null);
          return;
        }
        try {
          const data = JSON.parse(body);
          const name = String((data && data.name) || '');
          finish(/^[A-Za-z0-9_]{3,24}$/.test(name) ? name : null);
        } catch {
          finish(null);
        }
      });
    });
  } catch {
    finish(null);
    return promise;
  }

  request.setTimeout(USER_FETCH_TIMEOUT_MS, () => {
    request.destroy(new Error('timeout'));
  });
  request.on('error', () => finish(null));
  return promise;
}

/**
 * Parses Roblox log text.
 * The newest join/leave event wins, so leaving to the Roblox menu or joining
 * another place turns inGame off immediately.
 */
function parseLogText(text, previous = FALLBACK, identity = null) {
  const state = {
    ...FALLBACK,
    ...previous,
    source: previous.source === 'log' ? 'log' : 'idle',
    logFile: previous.logFile || null
  };

  if (!text) return state;

  const join = lastMatch(JOIN_RE, text);
  const joinIndex = join ? join.index : -1;
  const leaveIndex = lastIndexMatch(LEAVE_RE, text);
  const reconnectIndex = lastIndexMatch(RECONNECT_RE, text);

  let found = false;

  if (join) {
    state.jobId = join[1];
    state.placeId = join[2];
    found = true;
  }

  // Reconnect (AFK kick → "Перезайти"): the process is alive and the client is
  // back on a server. A plain reconnect without a new join line re-confirms the
  // current room; a new join line above already replaced the jobId. The marker
  // only counts while it is newer than any leave — leaving after a reconnect
  // must still hide the overlay.
  state.reconnect = reconnectIndex >= 0 &&
    reconnectIndex > leaveIndex &&
    (joinIndex < 0 || reconnectIndex > joinIndex);
  if (state.reconnect && !join && state.placeId && state.jobId) {
    found = true;
  }

  const user = identity || extractUser(text);
  if (user.username) {
    state.username = user.username;
    found = true;
  }
  if (user.userId) {
    state.userId = user.userId;
    found = true;
  }

  if (joinIndex >= 0 && joinIndex > leaveIndex) {
    state.inGame = true;
  } else if (leaveIndex >= 0 && leaveIndex > joinIndex) {
    state.inGame = false;
  }

  state.source = found ? 'log' : (state.inGame ? 'log' : 'idle');
  return state;
}

/**
 * Polls the newest Roblox log file every 3 seconds.
 * Calls onUpdate only when parsed identity/room fields change.
 */
function startLogWatcher({ intervalMs = 3000, onUpdate } = {}) {
  let state = {
    ...FALLBACK,
    updatedAt: Date.now()
  };
  let stopped = false;

  const poll = () => {
    if (stopped) return { ...state };

    const recent = findRecentLogFiles(2);
    const latest = recent[0] || null;
    let next;

    if (!latest) {
      next = {
        ...FALLBACK,
        username: state.username,
        userId: state.userId,
        inGame: false,
        source: 'idle',
        logFile: null
      };
    } else {
      // A new Roblox launch means a new log file: never carry the old room over.
      // Same contract on reconnect: the room is re-read from the log and the
      // renderer re-joins via `reconnect` + changed jobId (see app.js).
      const base = state.logFile && latest.path !== state.logFile
        ? { ...state, placeId: '', jobId: '', inGame: false, source: 'idle', logFile: latest.path, reconnect: false }
        : state;

      const head = readHead(latest.path);
      const tail = readTail(latest.path);
      const identity = recoverUserIdentity({ head, tail }, recent[1] || null);
      // Head carries the launch/join event even in logs larger than the tail window.
      const combined = head ? `${head}\n${tail}` : tail;
      next = parseLogText(combined, base, identity);
      next.logFile = latest.path;
    }

    next.updatedAt = Date.now();

    const changed = ['username', 'userId', 'placeId', 'jobId', 'inGame', 'logFile', 'source', 'reconnect']
      .some((field) => state[field] !== next[field]);

    state = next;

    if (next.userId && (!next.username || next.username === FALLBACK.username)) {
      const requestedId = next.userId;
      fetchRobloxUsername(requestedId).then((name) => {
        if (!name || String(state.userId) !== String(requestedId)) return;
        if (state.username && state.username !== FALLBACK.username) return;
        if (state.username === name) return;
        state.username = name;
        state.updatedAt = Date.now();
        if (typeof onUpdate === 'function') onUpdate({ ...state });
      }).catch(() => {});
    }

    if (changed && typeof onUpdate === 'function') {
      onUpdate({ ...state });
    }

    return { ...state };
  };

  const timer = setInterval(poll, intervalMs);
  if (timer.unref) timer.unref();

  // Run immediately so the renderer gets data without waiting 3 seconds.
  poll();

  return {
    getState: () => ({ ...state }),
    pollNow: poll,
    stop: () => {
      stopped = true;
      clearInterval(timer);
    }
  };
}

module.exports = {
  FALLBACK,
  getLogsDir,
  listLogFiles,
  findLatestLogFile,
  findRecentLogFiles,
  readHead,
  readTail,
  parseLogText,
  extractJobAndPlace,
  extractUser,
  extractUserFields,
  normalizeLogText,
  recoverUserIdentity,
  fetchRobloxUsername,
  startLogWatcher
};
