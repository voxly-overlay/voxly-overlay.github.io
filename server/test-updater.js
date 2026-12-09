'use strict';

/**
 * Auto-update tests:
 *   1. strict semver comparison;
 *   2. updateService metadata resolution (latest.json / scan / package.json);
 *   3. temporary .bat script generation on real files in os.tmpdir();
 *   4. client updater network flow against a local mock server
 *      (/api/version, download, PE validation, Tuna HTML guard);
 *   5. server routes /api/version + /updates/* and the admin updates block.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync: childProcessSpawnSync } = require('child_process');

const updater = require('../client/updater');
const { createUpdateService, compareVersions } = require('./updateService');

const MOCK_PORT = 3122;
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
const SERVER_PORT = 3123;
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const ADMIN_PASSWORD = 'test-admin-pass-updater';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-updater-test-'));

function silenceLogger() {
  const noop = () => {};
  return { error: noop, warn: noop, log: noop };
}

function fakeExeBuffer(label) {
  const buffer = Buffer.alloc(2048, 0);
  buffer.write('MZ', 0, 'ascii');
  buffer.write(label, 2, 'ascii');
  return buffer;
}

function writeFakeExe(dir, name, label) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), fakeExeBuffer(label || name));
}

function tmpDir(name) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* ===== 1. Semver ========================================================== */

function testSemver() {
  assert.strictEqual(updater.compareSemver('0.7.0', '0.6.3'), 1);
  assert.strictEqual(updater.compareSemver('0.6.3', '0.7.0'), -1);
  assert.strictEqual(updater.compareSemver('0.7.0', '0.7.0'), 0);
  assert.strictEqual(updater.compareSemver('0.10.0', '0.9.9'), 1, 'numeric, not lexicographic');
  assert.strictEqual(updater.compareSemver('1.0.0', '0.99.99'), 1);
  assert.strictEqual(updater.compareSemver('0.7', '0.7.0'), null);
  assert.strictEqual(updater.compareSemver('v0.7.0', '0.7.0'), null);
  assert.strictEqual(updater.compareSemver('0.7.0-beta', '0.7.0'), null);
  assert.strictEqual(updater.compareSemver(null, '0.7.0'), null);

  assert.strictEqual(updater.isNewerVersion('0.7.0', '0.6.3'), true);
  assert.strictEqual(updater.isNewerVersion('0.7.0', '0.7.0'), false);
  assert.strictEqual(updater.isNewerVersion('0.6.3', '0.7.0'), false);

  assert.strictEqual(compareVersions('0.7.0', '0.6.3'), 1);
  assert.strictEqual(compareVersions('0.7.0', '0.7'), null);

  console.log('[test:updater] semver comparison OK');
}

/* ===== 2. updateService =================================================== */

function testUpdateService() {
  const dir = tmpDir('updates-scan');
  writeFakeExe(dir, 'Roblox RU Chat Overlay-Portable-0.6.9-x64.exe', 'old');
  writeFakeExe(dir, 'Roblox RU Chat Overlay-Portable-0.7.0-x64.exe', 'new');
  writeFakeExe(dir, 'Roblox RU Chat Overlay-Portable-0.8.0-x64.exe', 'newest');
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'not an exe');
  fs.writeFileSync(path.join(dir, 'broken.exe'), '');

  const pkgFile = path.join(tmpRoot, 'fake-package.json');
  fs.writeFileSync(pkgFile, JSON.stringify({ version: '0.7.0' }));

  const service = createUpdateService({ updatesDir: dir, clientPackageFile: pkgFile, logger: silenceLogger() });
  const scanned = service.getLatest();
  assert.strictEqual(scanned.version, '0.8.0');
  assert.strictEqual(scanned.source, 'scan');
  assert.strictEqual(scanned.fileName, 'Roblox RU Chat Overlay-Portable-0.8.0-x64.exe');
  assert.strictEqual(scanned.downloadUrl, '/updates/Roblox%20RU%20Chat%20Overlay-Portable-0.8.0-x64.exe');
  assert.ok(scanned.size > 0);

  // latest.json wins only when its version is not older than the newest exe.
  fs.writeFileSync(
    path.join(dir, 'latest.json'),
    JSON.stringify({ version: '0.9.0', fileName: 'Roblox RU Chat Overlay-Portable-0.9.0-x64.exe', notes: 'beta' })
  );
  writeFakeExe(dir, 'Roblox RU Chat Overlay-Portable-0.9.0-x64.exe', 'meta');
  const metaLatest = service.getLatest();
  assert.strictEqual(metaLatest.version, '0.9.0');
  assert.strictEqual(metaLatest.source, 'latest.json');
  assert.strictEqual(metaLatest.notes, 'beta');

  fs.writeFileSync(
    path.join(dir, 'latest.json'),
    JSON.stringify({ version: '0.8.0', fileName: 'missing-0.8.0-x64.exe' })
  );
  const metaMissingFile = service.getLatest();
  assert.strictEqual(metaMissingFile.version, '0.9.0', 'stale metadata must be ignored');

  // Empty folder: fall back to client/package.json (metadata only).
  const emptyDir = tmpDir('updates-empty');
  const emptyService = createUpdateService({ updatesDir: emptyDir, clientPackageFile: pkgFile, logger: silenceLogger() });
  const fallback = emptyService.getLatest();
  assert.strictEqual(fallback.version, '0.7.0');
  assert.strictEqual(fallback.source, 'package.json');
  assert.strictEqual(fallback.downloadUrl, null);

  console.log('[test:updater] updateService metadata OK');
}

/* ===== 3. .bat generation on real temp files ============================= */

function testBatchScript() {
  const dir = tmpDir('bat');
  const source = path.join(dir, 'Roblox RU Chat Overlay-Portable-0.7.0-x64.exe');
  const target = path.join(dir, 'Roblox RU Chat Overlay.exe');
  fs.writeFileSync(source, fakeExeBuffer('downloaded'));
  fs.writeFileSync(target, fakeExeBuffer('current'));

  const vbsPathForScript = path.join(dir, 'voxly-update.vbs');
  const script = updater.buildUpdateScript({
    downloadedPath: source,
    targetPath: target,
    pid: 4242,
    logPath: path.join(dir, 'update.log'),
    vbsPath: vbsPathForScript,
    waitSeconds: 3
  });

  assert.ok(script.startsWith('@echo off\r\n'), 'CRLF batch header');
  assert.ok(script.includes('\r\n'));
  assert.ok(script.includes('"PID=4242"'));
  assert.ok(script.includes('"%SYS%\\tasklist.exe" /FI "PID eq %PID%" /NH /FO CSV'), 'process check uses tasklist CSV');
  assert.ok(script.includes('"%SYS%\\findstr.exe" /C:%NEEDLE%'), 'process check matches the exact PID field');
  assert.ok(script.includes('set "SYS=%SystemRoot%\\System32"'), 'system tools are called by absolute path');
  assert.ok(!script.includes('| find /I '), 'never call bare find: git-bash GNU find breaks /I on Windows');
  assert.ok(script.includes('copy /Y "%SRC%" "%DST%"'));
  assert.ok(script.includes(':copy_loop'), 'copy retry loop for the Portable wrapper lock');
  assert.ok(script.includes('GEQ 5'), 'copy retries are bounded to 5 attempts');
  assert.ok(script.includes('if exist "%DST%\\*" goto copy_retry'), 'a directory at the target path is not accepted as a copy');
  assert.ok(script.includes('if exist "%DST%" goto copied'), 'the copy is verified with if exist as a separate statement');
  assert.ok(script.includes('start "" /D "%TARGET_DIR%" "%TARGET_EXE%"'), 'new build starts from its own folder');
  // 0.9.42: force-kill must take the whole tree (/T). GPU/utility/renderer
  // children of the same .exe outlive the parent and keep the file locked,
  // so a plain `/F /PID` left `copy /Y` returning Access denied.
  assert.ok(script.includes('"%SYS%\\taskkill.exe" /T /F /PID %PID%'), 'a hung Portable wrapper is force-killed with its process tree');
  assert.ok(!script.includes('"%SYS%\\taskkill.exe" /F /PID %PID%'), 'the tree-less kill is gone');
  assert.ok(script.includes('set "KILL_IMAGE=0"'), 'image-name kill is off unless the caller asks for it');
  assert.ok(
    script.includes('if "%KILL_IMAGE%"=="1" "%SYS%\\taskkill.exe" /F /T /IM "%TARGET_EXE%"'),
    'image-name kill is guarded by KILL_IMAGE (never kills a foreign process)'
  );
  assert.ok(script.includes(`set "VBS=${vbsPathForScript}"`), 'the .vbs path is embedded');
  assert.ok(script.includes('del /F /Q "%VBS%"'), 'the .vbs wrapper is deleted');
  assert.ok(script.includes('GEQ 3'), 'wait timeout comes from waitSeconds');
  assert.ok(!script.includes('exit /b 1'), 'the old "failed, start the target anyway" branch is gone');

  // 0.8.3: the swap must never leave the user without a working .exe.
  assert.ok(!/del \/F \/Q "%DST%"/.test(script), 'the target .exe is never deleted up front');
  assert.ok(!/del \/F \/Q "%SRC%"/.test(script), 'the downloaded .exe is kept until it is launched');
  assert.ok(script.includes('set "OLD=%TARGET_EXE_FULL%.old"'), 'the old build is renamed to .old, not deleted');
  assert.ok(script.includes('move /Y "%DST%" "%OLD%"'), 'move /Y is the antivirus-lock fallback');
  assert.ok(script.includes(':run_from_temp'), 'last resort runs the downloaded file directly');
  assert.ok(script.includes('start "" /D "%~dp0" "%SRC%"'), 'the temp fallback starts by absolute path with /D');
  assert.ok(script.includes('exit /b 2'), 'the temp fallback reports its own exit code');

  // Defaults for a real update: 10 s wait, kill at 5 s, 5 copy attempts.
  const defaults = updater.buildUpdateScript({
    downloadedPath: source,
    targetPath: target,
    pid: 4242
  });
  assert.ok(defaults.includes('GEQ 10'), 'default wait is 10 seconds');
  assert.ok(defaults.includes('GEQ 5'), 'default kill is at 5 seconds');
  assert.ok(!/GEQ 30/.test(defaults), 'the old 30x retry loop is gone');

  assert.ok(script.includes(source), 'source path is embedded');
  assert.ok(script.includes(target), 'target path is embedded');

  const written = updater.writeUpdateScript({
    downloadedPath: source,
    targetPath: target,
    pid: 4242,
    logPath: path.join(dir, 'update.log'),
    waitSeconds: 3,
    dir
  });
  const { scriptPath, vbsPath } = written;
  assert.ok(fs.existsSync(scriptPath), 'script must exist in os.tmpdir()');
  assert.ok(fs.existsSync(vbsPath), 'the .vbs wrapper is written next to the .bat');
  assert.ok(scriptPath.endsWith('.bat'), '.bat extension');
  assert.ok(vbsPath.endsWith('.vbs'), '.vbs extension');
  assert.strictEqual(path.dirname(scriptPath), dir);
  assert.strictEqual(path.dirname(vbsPath), dir);
  assert.ok(scriptPath.startsWith(os.tmpdir()), 'script lives in the OS temp dir');

  const writtenScript = fs.readFileSync(scriptPath, 'utf8');
  assert.ok(writtenScript.startsWith('@echo off\r\n'), 'written script keeps CRLF');
  // 0.8.3: LF-переводы ломают метки и goto в cmd.exe — файл обязан быть CRLF.
  assert.ok(!/(^|[^\r])\n/.test(writtenScript), 'every line ends with CRLF, no bare LF');
  assert.ok(writtenScript.includes(`set "VBS=${vbsPath}"`), 'written script points at its own .vbs');
  assert.ok(writtenScript.includes(source) && writtenScript.includes(target));

  const vbs = fs.readFileSync(vbsPath, 'utf8');
  const fourQuotes = '"'.repeat(4);
  assert.ok(
    vbs.includes(`CreateObject("WScript.Shell").Run ${fourQuotes} & WScript.Arguments(0) & ${fourQuotes}, 0, False`),
    'VBS runs the .bat with window style 0 (vbHide) and does not wait'
  );

  // launchUpdateScript must use the windowless wscript.exe host and stay detached.
  const spawned = [];
  const fakeChild = { on() {}, unref() {} };
  const launch = updater.launchUpdateScript({
    downloadedPath: source,
    targetPath: target,
    pid: 4242,
    waitSeconds: 3,
    dir: tmpDir('launch'),
    spawnFn: (command, args, options) => {
      spawned.push({ command, args, options });
      return fakeChild;
    }
  });
  assert.strictEqual(launch.ok, true);
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(spawned[0].command, 'wscript.exe', 'cmd.exe would map a Windows Terminal window');
  assert.strictEqual(spawned[0].args[0], launch.vbsPath, 'the .vbs path is argument 0');
  assert.strictEqual(spawned[0].args[1], launch.scriptPath, 'the .bat path is argument 1');
  assert.strictEqual(spawned[0].options.detached, true);
  assert.strictEqual(spawned[0].options.windowsHide, true);
  assert.strictEqual(spawned[0].options.stdio, 'ignore');
  assert.ok(fs.existsSync(launch.scriptPath) && fs.existsSync(launch.vbsPath), 'both temp files exist');
  fs.rmSync(launch.scriptPath, { force: true });
  fs.rmSync(launch.vbsPath, { force: true });

  // Quoting/percent escaping for cmd.exe.
  const escaped = updater.buildUpdateScript({
    downloadedPath: 'C:\\Temp\\100%\\new.exe',
    targetPath: 'C:\\Apps\\Overlay 0.7.0\\app.exe',
    pid: 1
  });
  assert.ok(escaped.includes('100%%'), 'percent must be doubled for .bat');
  assert.ok(escaped.includes('"SRC=C:\\Temp\\100%%\\new.exe"'));

  // PE validation used before the swap.
  assert.strictEqual(updater.isValidPeFile(source), true);
  fs.writeFileSync(path.join(dir, 'not-pe.exe'), 'NOTMZ');
  assert.strictEqual(updater.isValidPeFile(path.join(dir, 'not-pe.exe')), false);
  assert.strictEqual(updater.isValidPeFile(path.join(dir, 'missing.exe')), false);

  // 0.8.3: run the generated .bat for real (start is stubbed so no exe launches).
  const runDir = tmpDir('bat-run');
  const runTargetDir = path.join(runDir, 'app dir with spaces');
  fs.mkdirSync(runTargetDir, { recursive: true });
  const runTarget = path.join(runTargetDir, 'Voxly-Overlay.exe');

  const runScript = (label) => {
    const caseDir = path.join(runDir, label);
    const caseTargetDir = path.join(caseDir, 'app dir with spaces');
    fs.mkdirSync(caseTargetDir, { recursive: true });
    const caseTarget = path.join(caseTargetDir, 'Voxly-Overlay.exe');
    if (label === 'normal') {
      fs.writeFileSync(caseTarget, fakeExeBuffer('OLD'));
    } else {
      // Ловушка: по пути цели лежит КАТАЛОГ, поэтому copy /Y её не заменит.
      fs.mkdirSync(caseTarget, { recursive: true });
      fs.writeFileSync(path.join(caseTarget, 'keep.txt'), 'not an exe');
    }
    const runSource = path.join(caseDir, `downloaded-${label}.exe`);
    fs.writeFileSync(runSource, fakeExeBuffer(`NEW-${label}`));
    const written2 = updater.writeUpdateScript({
      downloadedPath: runSource,
      targetPath: caseTarget,
      pid: 0,
      logPath: path.join(caseDir, `${label}.log`),
      dir: caseDir
    });
    const text = fs.readFileSync(written2.scriptPath, 'utf8')
      .replace('start "" /D "%TARGET_DIR%" "%TARGET_EXE%"', '> "%~dp0started.txt" echo /D "%TARGET_DIR%" "%TARGET_EXE%"')
      .replace('start "" /D "%~dp0" "%SRC%"', '> "%~dp0started-temp.txt" echo /D "%~dp0" "%SRC%"');
    const safe = written2.scriptPath.replace(/\.bat$/, '-safe.bat');
    fs.writeFileSync(safe, text, 'utf8');
    const result = childProcessSpawnSync('cmd.exe', ['/d', '/c', safe], { encoding: 'utf8', timeout: 120000 });
    const read = (name) => {
      const p = path.join(caseDir, name);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null;
    };
    return { result, read, runSource, safe, written: written2, caseDir, caseTarget, caseTargetDir };
  };

  // (а) обычная замена: файл перезаписан, запуск по абсолютному пути с /D.
  const normal = runScript('normal');
  assert.strictEqual(normal.result.status, 0, `normal swap exit: ${normal.result.stdout}${normal.result.stderr}`);
  assert.ok(fs.readFileSync(normal.caseTarget).toString('latin1').includes('NEW-normal'), 'target .exe got the new build');
  const startedLine = normal.read('started.txt');
  assert.ok(startedLine, 'the updated build is started');
  assert.ok(startedLine.includes(`/D "${normal.caseTargetDir}"`), '/D points at the target folder');
  assert.ok(startedLine.includes('"Voxly-Overlay.exe"'), 'the exe is started by its own file name');
  assert.strictEqual(normal.read('started-temp.txt'), null, 'no temp fallback on a clean swap');

  // (б) цель — каталог: copy не может её заменить, поэтому запускается temp-копия.
  const trapped = runScript('trap');
  assert.strictEqual(trapped.read('started.txt'), null, 'never start a target that was not replaced');
  const tempLine = trapped.read('started-temp.txt');
  assert.ok(tempLine, 'falls back to running the downloaded file');
  assert.ok(tempLine.includes(`/D "${trapped.caseDir}`), 'temp fallback sets the working folder to the temp dir');
  assert.ok(tempLine.includes(trapped.runSource), 'temp fallback starts the downloaded .exe by absolute path');
  assert.ok(fs.existsSync(trapped.runSource), 'the downloaded file is kept for the fallback launch');
  console.log('[test:updater] .bat swap runs for real: normal replace + temp fallback OK');

  fs.rmSync(scriptPath, { force: true });
  fs.rmSync(vbsPath, { force: true });
  console.log('[test:updater] .bat + .vbs generation OK');
}

/* ===== 4. client updater against a mock server =========================== */

function startMockServer(payload) {
  const reply = payload || {
    version: '0.7.0',
    downloadUrl: '/updates/fake-0.7.0.exe',
    size: fakeExeBuffer('update').length,
    notes: 'test update'
  };
  const server = http.createServer((request, response) => {
    if (request.url === '/api/version') {
      if (reply.html) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<html>Tuna interstitial</html>');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(reply));
      return;
    }
    if (request.url === '/updates/fake-0.7.0.exe' || request.url === '/updates/not-pe.exe') {
      const body = request.url.endsWith('not-pe.exe') ? Buffer.from('NOTMZ') : fakeExeBuffer('update');
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length
      });
      response.end(body);
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

async function testClientNetworkFlow() {
  const server = await startMockServer();
  const downloadDir = tmpDir('downloads');

  try {
    const newer = await updater.checkForUpdate({ serverUrl: MOCK_URL, currentVersion: '0.6.3', timeoutMs: 5000 });
    assert.strictEqual(newer.ok, true);
    assert.strictEqual(newer.available, true);
    assert.strictEqual(newer.version, '0.7.0');
    assert.strictEqual(newer.downloadUrl, `${MOCK_URL}/updates/fake-0.7.0.exe`);
    assert.strictEqual(newer.fileName, 'fake-0.7.0.exe');
    assert.strictEqual(newer.notes, 'test update');

    const same = await updater.checkForUpdate({ serverUrl: MOCK_URL, currentVersion: '0.7.0', timeoutMs: 5000 });
    assert.strictEqual(same.available, false);

    const older = await updater.checkForUpdate({ serverUrl: MOCK_URL, currentVersion: '1.0.0', timeoutMs: 5000 });
    assert.strictEqual(older.available, false);

    const badLocal = await updater.checkForUpdate({ serverUrl: MOCK_URL, currentVersion: '0.7', timeoutMs: 5000 });
    assert.strictEqual(badLocal.ok, false);
    assert.strictEqual(badLocal.code, 'BAD_LOCAL_VERSION');

    // Download + progress + PE validation.
    const dest = path.join(downloadDir, 'fake-0.7.0.exe');
    const percents = [];
    const downloaded = await updater.downloadUpdate({
      serverUrl: MOCK_URL,
      downloadUrl: '/updates/fake-0.7.0.exe',
      destPath: dest,
      expectedSize: fakeExeBuffer('update').length,
      onProgress: (percent) => percents.push(percent),
      timeoutMs: 5000
    });
    assert.strictEqual(downloaded.ok, true, JSON.stringify(downloaded));
    assert.strictEqual(downloaded.size, fakeExeBuffer('update').length);
    assert.strictEqual(updater.isValidPeFile(dest), true);
    assert.ok(percents.length >= 1, `progress events expected, got ${percents.length}`);
    assert.strictEqual(percents[percents.length - 1], 100);
    assert.ok(percents.every((value, index) => index === 0 || value >= percents[index - 1]), 'progress is monotonic');

    // 0.8.7: SHA-256 из /api/version сверяется до появления целевого файла.
    const goodHash = crypto.createHash('sha256').update(fakeExeBuffer('update')).digest('hex');
    const hashedDest = path.join(downloadDir, 'hashed.exe');
    const hashedDownload = await updater.downloadUpdate({
      serverUrl: MOCK_URL,
      downloadUrl: '/updates/fake-0.7.0.exe',
      destPath: hashedDest,
      expectedSize: fakeExeBuffer('update').length,
      expectedSha256: goodHash,
      timeoutMs: 5000
    });
    assert.strictEqual(hashedDownload.ok, true, JSON.stringify(hashedDownload));
    assert.strictEqual(hashedDownload.sha256, goodHash);

    const mismatchDest = path.join(downloadDir, 'mismatch.exe');
    const mismatchDownload = await updater.downloadUpdate({
      serverUrl: MOCK_URL,
      downloadUrl: '/updates/fake-0.7.0.exe',
      destPath: mismatchDest,
      expectedSha256: 'f'.repeat(64),
      timeoutMs: 5000
    });
    assert.strictEqual(mismatchDownload.ok, false, 'wrong hash must abort the update');
    assert.strictEqual(mismatchDownload.code, 'HASH_MISMATCH');
    assert.strictEqual(fs.existsSync(mismatchDest), false, 'corrupted file must not be kept');
    assert.strictEqual(fs.existsSync(`${mismatchDest}.part`), false, '.part must be removed too');

    // A non-PE body must be rejected and removed.
    const badDest = path.join(downloadDir, 'not-pe.exe');
    const badDownload = await updater.downloadUpdate({
      serverUrl: MOCK_URL,
      downloadUrl: '/updates/not-pe.exe',
      destPath: badDest,
      timeoutMs: 5000
    });
    assert.strictEqual(badDownload.ok, false);
    assert.strictEqual(badDownload.code, 'BAD_EXE');
    assert.strictEqual(fs.existsSync(badDest), false, 'bad file must be cleaned up');

    console.log('[test:updater] client network flow OK');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Tuna HTML interstitial must be rejected by Content-Type.
  const htmlServer = await startMockServer({ html: true });
  try {
    const result = await updater.fetchVersionInfo(MOCK_URL, { timeoutMs: 5000 });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'BAD_CONTENT_TYPE');
    console.log('[test:updater] Tuna HTML guard OK');
  } finally {
    await new Promise((resolve) => htmlServer.close(resolve));
  }
}

/* ===== 5. server routes =================================================== */

function waitForServer(url, attempts = 40) {
  return new Promise((resolve, reject) => {
    let left = attempts;
    const tick = () => {
      fetch(`${url}/health`)
        .then((response) => {
          if (response.ok) return response.json().then(() => resolve());
          throw new Error(`health ${response.status}`);
        })
        .catch((err) => {
          left -= 1;
          if (left <= 0) reject(new Error(`server did not start: ${err.message}`));
          else setTimeout(tick, 250);
        });
    };
    tick();
  });
}

async function testServerRoutes() {
  const updatesDir = tmpDir('server-updates');
  const exeName = 'Roblox RU Chat Overlay-Portable-9.9.9-x64.exe';
  writeFakeExe(updatesDir, exeName, 'server update');
  const exeSize = fs.statSync(path.join(updatesDir, exeName)).size;
  fs.writeFileSync(
    path.join(updatesDir, 'latest.json'),
    JSON.stringify({ version: '9.9.9', fileName: exeName, notes: 'server test notes' })
  );

  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      REFERRALS_FILE: path.join(os.tmpdir(), `voxly-updater-referrals-${process.pid}.json`),
      ADMIN_PASSWORD,
      UPDATES_DIR: updatesDir,
      TRADER_KEYS_FILE: path.join(tmpRoot, 'trader-keys.json'),
      ICON_HASHES_FILE: path.join(tmpRoot, 'icon-hashes.json'),
      VALUES_DISABLE_REMOTE: '1',
      ICONS_DISABLE_REMOTE: '1',
      MODERATION_FILE: path.join(tmpRoot, 'moderation.json')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });

  try {
    await waitForServer(SERVER_URL);

    const versionResponse = await fetch(`${SERVER_URL}/api/version`, {
      headers: { 'tuna-skip-browser-warning': '1' }
    });
    assert.strictEqual(versionResponse.status, 200);
    assert.match(versionResponse.headers.get('content-type') || '', /application\/json/);
    const version = await versionResponse.json();
    assert.strictEqual(version.version, '9.9.9');
    assert.strictEqual(version.fileName, exeName);
    assert.strictEqual(version.size, exeSize);
    assert.strictEqual(version.notes, 'server test notes');
    assert.strictEqual(version.downloadUrl, `/updates/${encodeURIComponent(exeName)}`);

    const fileResponse = await fetch(`${SERVER_URL}${version.downloadUrl}`);
    assert.strictEqual(fileResponse.status, 200);
    assert.strictEqual(fileResponse.headers.get('content-type'), 'application/octet-stream');
    assert.strictEqual(Number(fileResponse.headers.get('content-length')), exeSize);
    const fileBody = Buffer.from(await fileResponse.arrayBuffer());
    assert.strictEqual(fileBody.length, exeSize);
    assert.strictEqual(fileBody.subarray(0, 2).toString('ascii'), 'MZ');
    console.log('[test:updater] GET /api/version + /updates file OK');

    // The admin page must expose the update block.
    const adminPage = await fetch(`${SERVER_URL}/admin`);
    assert.match(await adminPage.text(), /Манифест релиза/);

    const login = await fetch(`${SERVER_URL}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: ADMIN_PASSWORD })
    });
    const auth = await login.json();
    assert.strictEqual(auth.ok, true);

    const adminUpdates = await fetch(`${SERVER_URL}/api/admin/updates`, {
      headers: { Authorization: `Bearer ${auth.token}` }
    });
    assert.strictEqual(adminUpdates.status, 200);
    const adminInfo = await adminUpdates.json();
    assert.strictEqual(adminInfo.ok, true);
    assert.strictEqual(adminInfo.version, '9.9.9');
    assert.strictEqual(adminInfo.files.length, 1);
    assert.strictEqual(adminInfo.files[0].fileName, exeName);

    const refreshed = await fetch(`${SERVER_URL}/api/admin/updates/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.token}` }
    });
    assert.strictEqual(refreshed.status, 200);
    console.log('[test:updater] admin updates block + refresh OK');
  } catch (err) {
    throw new Error(`${err.message}\n--- server output ---\n${output.slice(-3000)}`);
  } finally {
    child.kill();
  }
}

/* ===== Run ================================================================ */

async function main() {
  testSemver();
  testUpdateService();
  testBatchScript();
  await testClientNetworkFlow();
  await testServerRoutes();

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log('[test:updater] all tests passed');
}

main().catch((err) => {
  console.error('[test:updater] FAILED:', err);
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});