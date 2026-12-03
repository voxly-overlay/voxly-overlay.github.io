'use strict';

// Prints row/column grey profiles for every fixture so the detector thresholds
// can be calibrated from numbers rather than guesses.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { loadImage } = require(path.join(__dirname, 'scan-probe.js'));
const scanner = require(path.join(ROOT, '.dbg.js'));
const FIXTURES = path.join(ROOT, 'test', 'fixtures');

const files = fs.readdirSync(FIXTURES).filter((n) => /\.(png|jpe?g)$/i.test(n) && !/_small/.test(n)).sort();

console.log('file | rows>=0.3W: first..last (n) | profile every 20 rows');
for (const name of files) {
  const bmp = loadImage(path.join(FIXTURES, name));
  const W = bmp.width;
  const H = bmp.height;
  const prof = scanner.projectionProfile(bmp, 'row', 0, H, scanner.isTradePanelSample);
  const floor = Math.round(W * 0.3);
  const hits = [];
  for (let y = 0; y < H; y += 1) if (prof[y] >= floor) hits.push(y);
  const first = hits.length ? hits[0] : -1;
  const last = hits.length ? hits[hits.length - 1] : -1;
  const sample = [];
  for (let y = Math.round(H * 0.28); y < Math.round(H * 0.75); y += 20) sample.push(`${y}:${Math.round(prof[y] / W * 100)}%`);
  console.log(`${name} ${W}x${H} floor=${floor} hits=${hits.length} ${first}..${last}`);
  console.log(`   ${sample.join(' ')}`);
}
