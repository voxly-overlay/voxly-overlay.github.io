'use strict';

// Ground-truth labelling helper for the trade fixtures.
//
// Feeds each screenshot through the scanner's own pixel classifiers and prints
// the brightness/greyness profile so panel rows and columns can be read off
// directly instead of eyeballed. Used while calibrating detectPanelTradeWindow;
// it is not part of `npm test`.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { loadImage } = require(path.join(__dirname, 'scan-probe.js'));
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const scanner = require(path.join(ROOT, 'tradeScanner'));

const files = fs.readdirSync(FIXTURES).filter((n) => /\.(png|jpe?g)$/i.test(n) && !/_small/.test(n)).sort();

const argFile = process.argv[2];
const list = argFile ? files.filter((f) => f.includes(argFile)) : files;

for (const name of list) {
  const bmp = loadImage(path.join(FIXTURES, name));
  const W = bmp.width;
  const H = bmp.height;
  const step = Math.max(1, Math.round(W / 480));
  const grey = (x, y) => {
    const o = (y * W + x) * 3;
    const r = bmp.data[o], g = bmp.data[o + 1], b = bmp.data[o + 2];
    return r >= 165 && r <= 235 && g >= 165 && g <= 235 && b >= 165 && b <= 235 && Math.max(r, g, b) - Math.min(r, g, b) < 15;
  };
  const rowP = [];
  for (let y = 0; y < H; y += 1) {
    let c = 0;
    for (let x = 0; x < W; x += step) if (grey(x, y)) c += 1;
    rowP.push(c);
  }
  const peak = Math.max(...rowP);
  const peakY = rowP.indexOf(peak);
  const cols = [];
  const y0 = Math.max(0, peakY - 60);
  const y1 = Math.min(H, peakY + 60);
  for (let x = 0; x < W; x += 1) {
    let c = 0;
    for (let y = y0; y < y1; y += 2) if (grey(x, y)) c += 1;
    cols.push(c);
  }
  const colPeak = Math.max(...cols);
  let x0 = cols.findIndex((v) => v >= colPeak * 0.5);
  let x1 = cols.length - 1 - [...cols].reverse().findIndex((v) => v >= colPeak * 0.5);
  console.log(`\n=== ${name} ${W}x${H} rowPeak=${peak}@y${peakY} colPeak=${colPeak} x=${x0}..${x1} w=${x1 - x0}`);
  const rowsAbove = rowP.map((v, y) => [y, v]).filter(([, v]) => v >= peak * 0.35);
  if (rowsAbove.length) {
    console.log(`  rows>=35%: ${rowsAbove[0][0]}..${rowsAbove[rowsAbove.length - 1][0]} (h=${rowsAbove[rowsAbove.length - 1][0] - rowsAbove[0][0]})`);
  }
}
