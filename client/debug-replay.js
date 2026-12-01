'use strict';

// Dev-only: replays the saved live PPM crops through the current scanner so
// badge/match changes can be compared without recapturing the game window.
//   node debug-replay.js <dir>

const fs = require('fs');
const path = require('path');
const tradeScanner = require('./tradeScanner');

const DIR = process.argv[2] || 'C:/Users/Admin/AppData/Local/hermes/cache/scratch/voxly-live';

function readPpm(file) {
  const buf = fs.readFileSync(file);
  let pos = 0;
  const tokens = [];
  while (tokens.length < 4) {
    while (buf[pos] === 32 || buf[pos] === 10 || buf[pos] === 13 || buf[pos] === 9) pos += 1;
    if (buf[pos] === 35) { while (buf[pos] !== 10) pos += 1; continue; }
    let start = pos;
    while (pos < buf.length && ![32, 10, 13, 9].includes(buf[pos])) pos += 1;
    tokens.push(buf.slice(start, pos).toString('ascii'));
  }
  pos += 1;
  const width = Number(tokens[1]);
  const height = Number(tokens[2]);
  return { width, height, data: new Uint8Array(buf.slice(pos, pos + width * height * 3)) };
}

function decodeFingerprint(fp) {
  if (!fp || !fp.aHash || !fp.dHash || !fp.grid || !fp.hist) return null;
  return {
    a: Buffer.from(fp.aHash, 'base64'),
    d: Buffer.from(fp.dHash, 'base64'),
    g: Buffer.from(fp.grid, 'base64'),
    h: Buffer.from(fp.hist, 'base64')
  };
}

const payload = JSON.parse(fs.readFileSync('C:/Users/Admin/AppData/Roaming/roblox-chat-overlay-client/icon-hashes.json', 'utf8'));
const entries = tradeScanner.prepareIndex(payload.entries);
const report = JSON.parse(fs.readFileSync(path.join(DIR, 'report.json'), 'utf8'));

let recognised = 0;
for (const slot of report.slots) {
  const bitmap = readPpm(path.join(DIR, `slot-${slot.tag}.ppm`));
  const read = tradeScanner.readSlot(bitmap, { rect: { x: 0, y: 0, width: bitmap.width, height: bitmap.height } });
  const decoded = decodeFingerprint(read.fingerprint);
  let best = null;
  let second = 0;
  for (const entry of entries) {
    const score = tradeScanner.compareDecoded(decoded, entry._fp);
    if (!best || score > best.score) { second = best ? best.score : 0; best = { entry, score }; }
    else if (score > second) second = score;
  }
  const conf = best ? best.score : 0;
  if (conf >= tradeScanner.MATCH_THRESHOLD) recognised += 1;
  console.log(
    `${slot.tag.padEnd(9)} mods=${(read.mods.join(',') || '-').padEnd(5)} ` +
    `best=${(best ? best.entry.name : '-').padEnd(26)} ${conf.toFixed(3)} margin=${(conf - second).toFixed(3)}`
  );
}
console.log(`recognised ${recognised}/${report.slots.length}`);