'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');

const FALLBACK = Object.freeze({
  username: 'Guest_RU',
  userId: '0',
  placeId: '920587237',
  // 0.9.13: официальные плейсы Adopt Me! (universeId 383310974) — белый список
  // для оверлея. Синхронизирован с joinLink.ADOPT_ME_PLACE_IDS на сервере.
  placeIds: Object.freeze(['920587237', '101395111990323', '132388544979740']),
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
// 0.9.13: выход в меню — явные маркеры Roblox. `Client:Disconnect` считается
// выходом ТОЛЬКО когда сессия не закрывается новой строкой `Joining game`
// (телепорт в Trading Hub пишет этот дисконнект уже ПОСЛЕ джойна нового
// плейса) — это решается ниже через TELEPORT_RE, а не самим регэкспом.
const LEAVE_RE = /(?:leaveUGCGameInternal|leaveUGCGame:|navigation\/home|Client:Disconnect)/i;
const HARD_LEAVE_RE = /(?:leaveUGCGameInternal|leaveUGCGame:|navigation\/home)/i;
// "Перезайти" (Reconnect) after the 20-minute AFK kick: RobloxPlayerBeta.exe
// keeps running, the log gets a fresh join for a new jobId, sometimes without
// the classic "Joining game" line. The reconnect marker itself must never turn
// inGame off — it only signals that the same session continues.
const RECONNECT_RE = /(?:reconnect|rejoin|Reconnected to|connection to the game server was lost|LostConnection)/i;
// 0.8.8: the in-game «Reconnect» button after `Disconnected — Error Code: 278`
// writes a NEW log file line `LOG: rbxlx_signal_reconnect` while
// RobloxPlayerBeta.exe keeps the same PID. That line is the strongest possible
// "player came back" signal: it must re-arm the overlay even when the fresh log
// has no join line yet (and even when the room stays the same).
const REJOIN_MARK_RE = /(?:rbxlx_signal_reconnect|^Disconnected.*Error Code:?\s*278)/im;
// Roblox names every session log `..._last.log` and keeps exactly one of them:
// the file is REWRITTEN when a new session starts, so a reconnect can arrive
// with the SAME path and the SAME mtime bucket. Comparing only `logFile` misses
// that. 0.8.8 also compares size and inode/ctime so a truncated rewrite is seen
// as a fresh log, not as "nothing changed".
const LOG_SIZE_JUMP = 64 * 1024;
const CONNECT_LOG_RE = /(?:Connected to|Connecting to|rbxlx_signal_reconnect|Joining game)/i;
// 0.9.13: телепорт внутри игры (основной остров ⇄ Trading Hub) пишет
// `UgcExperienceController: doTeleport` и/или `GameJoinLoadTime … placeid:N`.
// Это НЕ выход из игры: placeId/jobId меняются, inGame остаётся true, поэтому
// оверлей не должен мигать и комната на сервере переключается по новому jobId.
const TELEPORT_RE = /(?:doTeleport|rbxlx_teleport|TeleportService|teleportToPlaceInstance|finishTeleportWithJoinScriptPayload)/i;
// 0.9.16: строка Roblox может нести и sid — это jobId сервера, к которому
// игрока только что подключили. Без него телепорт-маркер давал новый placeId
// при старом jobId, и сообщение уходило в комнату хаба со старым jobId.
// Строка целиком разбирается в extractJoinLoadTime(): поля sid/jobid ищутся
// только с якорем на запятую внутри той же строки.
const JOIN_LOAD_TIME_RE = /GameJoinLoadTime\]\s*Report game_join_loadtime:\s*(placeid:(\d+)[^\r\n]*)/gi;
// Внутри одной строки game_join_loadtime поля идут через запятую:
//   placeid:…, join_time:…, universeid:…, referral_page:…, sid:…, clienttime:…
// Ищем только поля с жёсткими якорями «, jobid:» / «, sid:» — посторонние UUID
// из соседних ключей (или из строки `AnalyticsSessionId is …`) не подходят.
const LOAD_TIME_JOBID_RE = /(?:^|,)\s*jobid\s*:\s*([0-9a-f-]{20,})/i;
const LOAD_TIME_SID_RE = /(?:^|,)\s*sid\s*:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const ROBLOX_JOB_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/**
 * 0.9.16: последняя строка `Report game_join_loadtime: …` в окне лога.
 * Возвращает { placeId, jobId, index } — index это позиция начала строки в
 * тексте, чтобы сравнивать её со временем телепорта.
 * jobId берётся из поля `sid` (Roblox кладёт туда jobId инстанса) или из
 * явного `jobid`-поля внутри той же строки; пустая строка, если их нет.
 */
function extractJoinLoadTime(text) {
  const match = lastMatch(JOIN_LOAD_TIME_RE, text);
  if (!match) return null;
  const tail = String(match[1] || '');
  const jobField = LOAD_TIME_JOBID_RE.exec(tail);
  const sidField = LOAD_TIME_SID_RE.exec(tail);
  const job = String((jobField && jobField[1]) || (sidField && sidField[1]) || '').trim();
  // Только настоящий UUID Roblox: поле может быть обрезано окном TAIL.
  const jobId = ROBLOX_JOB_RE.test(job) ? job : '';
  return { placeId: match[2], jobId, index: match.index };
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
  // 0.8.8: the explicit `rbxlx_signal_reconnect` line from the in-game button.
  const rejoinIndex = lastIndexMatch(REJOIN_MARK_RE, text);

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
  state.reconnect = (reconnectIndex >= 0 || rejoinIndex >= 0) &&
    Math.max(reconnectIndex, rejoinIndex) > leaveIndex &&
    (joinIndex < 0 || Math.max(reconnectIndex, rejoinIndex) > joinIndex);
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

  // 0.9.13: телепорт внутри игры (основной остров ⇄ Trading Hub) объявлен
  // `doTeleport` ДО строки `Joining game` нового плейса. Если телепорт новее
  // последнего явного выхода — это не выход из игры: placeId/jobId меняются,
  // inGame остаётся true, оверлей не мигает, а комната на сервере
  // переключается по новому jobId. `GameJoinLoadTime` — фолбэк, если строки
  // `Joining game` ещё нет (лог обрезан по HEAD/TAIL-окну).
  const teleportIndex = lastIndexMatch(TELEPORT_RE, text);
  const hardLeaveIndex = lastIndexMatch(HARD_LEAVE_RE, text);
  const teleporting = teleportIndex >= 0 && teleportIndex > hardLeaveIndex;
  if (teleporting) {
    const loadTime = extractJoinLoadTime(text);
    // 0.9.16: строка `Joining game` авторитетнее: внутри одной Roblox-сессии
    // после телепорта лог может остаться с прежним jobId (AFK-реконнект в тот
    // же инстанс), а sid несёт идентификатор, отличный от jobId сервера.
    // GameJoinLoadTime-фолбэк применяется только когда новой строки джойна нет
    // в том же окне (лог обрезан HEAD/TAIL-окном).
    if (loadTime && loadTime.index > teleportIndex) {
      // Строка джойна нового плейса уже разобрана выше и авторитетнее sid:
      // в ней jobId — это именно gameInstanceId. sid же совпадает с jobId
      // только тогда, когда Roblox сам об этом пишет; полагаться на него
      // можно лишь как на фолбэк, когда строка джойна выпала из окна лога.
      const joinInWindow = joinIndex >= 0 && joinIndex < loadTime.index;
      const sameNewPlace = joinInWindow && join[2] === loadTime.placeId;
      state.placeId = loadTime.placeId;
      if (joinInWindow && sameNewPlace) {
        // jobId уже стоит из `Joining game` — ничего не перезаписываем.
        found = true;
      } else {
        // Нет новой строки джойна: jobId старого плейса брать нельзя.
        // sid из той же строки — единственная зацепка; нет её — сбрасываем.
        const nextJob = loadTime.jobId;
        if (!nextJob || nextJob !== state.jobId) state.jobId = nextJob;
        found = true;
      }
    }
  }

  if (joinIndex >= 0 && joinIndex > leaveIndex) {
    state.inGame = true;
  } else if (leaveIndex >= 0 && leaveIndex > joinIndex && !teleporting) {
    state.inGame = false;
  } else if (teleporting && state.jobId) {
    // Телепорт без новой строки `Joining game` — игрок всё ещё на сервере.
    state.inGame = true;
  }

  // 0.8.8: «Reconnect» after `Disconnected — Error Code: 278` ends a session
  // that the log already marked as left (Client:Disconnect). The rejoin marker
  // is newer than that leave, so the player IS on a server again — never keep
  // the overlay hidden waiting for a join line the client may write much later.
  // Must stay AFTER the join/leave decision: that block would overwrite it.
  if (rejoinIndex >= 0 && rejoinIndex > leaveIndex) {
    state.inGame = true;
    found = true;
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
      // 0.8.8: a reconnect can also REWRITE the same `*_last.log` path, so a
      // shrunken file (or one that lost more than LOG_SIZE_JUMP bytes) is a
      // fresh session too — otherwise the old tail was re-parsed as "no change"
      // and the overlay never came back.
      const sameFile = state.logFile === latest.path;
      const shrank = sameFile && latest.size < (state.logSize || 0);
      const jumped = sameFile && !shrank && latest.size - (state.logSize || 0) > LOG_SIZE_JUMP;
      const rotated = !sameFile || shrank;
      const base = rotated || jumped
        ? { ...state, placeId: '', jobId: '', inGame: false, source: 'idle', logFile: latest.path, reconnect: false }
        : { ...state, logFile: latest.path };

      const head = readHead(latest.path);
      const tail = readTail(latest.path);
      const identity = recoverUserIdentity({ head, tail }, recent[1] || null);
      // Head carries the launch/join event even in logs larger than the tail window.
      const combined = head ? `${head}\n${tail}` : tail;
      next = parseLogText(combined, base, identity);
      next.logFile = latest.path;
      next.logSize = latest.size;
      next.logStamp = `${latest.path}|${latest.size}|${Math.round(latest.mtimeMs)}`;
      // 0.8.8: a distinct value per reconnect so main.js can force-show the
      // overlay even if `inGame`/`jobId` were already true (same room, same PID).
      const joinCount = (combined.match(/Joining game ['"]/gi) || []).length;
      const rejoinCount = (combined.match(/rbxlx_signal_reconnect/gi) || []).length;
      next.sessionMark = `${next.logStamp}|${next.jobId || ''}|${joinCount}|${rejoinCount}`;
    }

    next.updatedAt = Date.now();

    const changed = ['username', 'userId', 'placeId', 'jobId', 'inGame', 'logFile', 'source', 'reconnect', 'sessionMark']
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

/**
 * 0.8.8: decides whether the main process must force the overlay back on.
 * The game window can be alive the whole time (same PID), so window state
 * alone never triggers a re-show; the session must move. A new log/room, a
 * reconnect marker or a rejoin mark all mean "the player is back in game".
 */
function shouldRestoreOverlay(previous, next) {
  if (!next || next.inGame !== true) return false;
  if (!previous) return false;
  if (previous.inGame !== true) return true;
  if (previous.jobId !== next.jobId) return true;
  if (previous.logFile !== next.logFile) return true;
  return next.sessionMark !== previous.sessionMark && Boolean(next.sessionMark);
}

module.exports = {
  FALLBACK,
  REJOIN_MARK_RE,
  TELEPORT_RE,
  JOIN_LOAD_TIME_RE,
  LOG_SIZE_JUMP,
  LOGS_CONNECT_RE: CONNECT_LOG_RE,
  getLogsDir,
  listLogFiles,
  findLatestLogFile,
  findRecentLogFiles,
  readHead,
  readTail,
  parseLogText,
  extractJoinLoadTime,
  extractJobAndPlace,
  extractUser,
  extractUserFields,
  normalizeLogText,
  recoverUserIdentity,
  fetchRobloxUsername,
  shouldRestoreOverlay,
  startLogWatcher
};
