'use strict';

// One-shot live diagnostic (dev only, not shipped):
//   npx electron debug-live.js
// Captures the Roblox window via desktopCapturer, saves the frame plus every
// occupied slot crop, and prints per-slot badge / match diagnostics.

const { app, desktopCapturer } = require('electron');
const fs = require('fs');
const path = require('path');
const tradeScanner = require('./tradeScanner');

const OUT = process.env.OUT_DIR || 'C:/Users/Admin/AppData/Local/hermes/cache/scratch/voxly-live';

function imageToRgbBitmap(image) {
  const size = image.getSize();
  const bgra = image.toBitmap();
  const rgb = new Uint8Array(size.width * size.height * 3);
  for (let i = 0, p = 0; i < rgb.length; i += 3, p += 4) {
    rgb[i] = bgra[p + 2];
    rgb[i + 1] = bgra[p + 1];
    rgb[i + 2] = bgra[p];
  }
  return { width: size.width, height: size.height, data: rgb };
}

function writePpm(file, crop) {
  const header = Buffer.from(`P6\n${crop.width} ${crop.height}\n255\n`, 'ascii');
  fs.writeFileSync(file, Buffer.concat([header, Buffer.from(crop.data)]));
}

function loadEntries() {
  const userData = path.join(process.env.APPDATA, 'roblox-chat-overlay-client');
  const files = [
    path.join(userData, 'icon-hashes.json'),
    path.join(__dirname, '..', 'server', 'data', 'icon-hashes.json')
  ];
  for (const file of files) {
    if (fs.existsSync(file)) {
      const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(payload.entries) && payload.entries.length) {
        return { file, entries: payload.entries };
      }
    }
  }
  return { file: null, entries: [] };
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

function topMatches(fingerprint, entries, count = 5) {
  const prepared = tradeScanner.prepareIndex(entries);
  const decoded = fingerprint ? decodeFingerprint(fingerprint) : null;
  if (!decoded) return [];
  const scored = prepared.map((entry) => ({
    id: entry.id,
    name: entry.name,
    score: Math.round(tradeScanner.compareDecoded(decoded, entry._fp) * 10000) / 10000
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, count);
}

app.commandLine.appendSwitch('disable-background-timer-throttling');

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 1920, height: 1920 },
    fetchWindowIcons: false
  });
  const candidates = sources
    .filter((s) => /roblox/i.test(s.name))
    .sort((a, b) => (b.thumbnail.getSize().width * b.thumbnail.getSize().height)
      - (a.thumbnail.getSize().width * a.thumbnail.getSize().height));
  if (!candidates.length) {
    console.log(JSON.stringify({ error: 'NO_ROBLOX_WINDOW', names: sources.map((s) => s.name).slice(0, 40) }));
    app.quit();
    return;
  }
  const source = candidates[0];
  const image = source.thumbnail;
  if (!image || image.isEmpty()) {
    console.log(JSON.stringify({ error: 'EMPTY_THUMB' }));
    app.quit();
    return;
  }
  fs.writeFileSync(path.join(OUT, 'live-window.png'), image.toPNG());
  const bitmap = imageToRgbBitmap(image);

  const detection = tradeScanner.detectTradeWindow(bitmap);
  const index = loadEntries();
  const report = {
    out: OUT,
    window: { name: source.name, width: bitmap.width, height: bitmap.height },
    index: { file: index.file, count: index.entries.length },
    detection: {
      open: detection.open,
      reason: detection.reason,
      frame: detection.frame
        ? {
          x: detection.frame.x, y: detection.frame.y,
          width: detection.frame.width, height: detection.frame.height,
          gridTop: detection.frame.gridTop, gridBottom: detection.frame.gridBottom,
          headerBottom: detection.frame.headerBottom
        }
        : null
    },
    slots: []
  };

  if (detection.open) {
    for (const slot of tradeScanner.slotsForWindow(detection.frame)) {
      const read = tradeScanner.readSlot(bitmap, slot);
      const crop = tradeScanner.cropRgb(bitmap, slot.rect);
      const tag = `${slot.side}-${slot.row}${slot.col}`;
      writePpm(path.join(OUT, `slot-${tag}.ppm`), crop);
      const entry = {
        tag,
        rect: slot.rect,
        kind: read.kind,
        empty: read.empty,
        mods: read.mods,
        stats: read.stats
          ? {
            mean: {
              r: Math.round(read.stats.mean.r),
              g: Math.round(read.stats.mean.g),
              b: Math.round(read.stats.mean.b)
            },
            std: Math.round(read.stats.std * 10) / 10,
            spread: Math.round(read.stats.spread * 10) / 10,
            green: Math.round(read.stats.greenRatio * 1000) / 1000
          }
          : null,
        top: read.empty ? [] : topMatches(read.fingerprint, index.entries)
      };
      report.slots.push(entry);
    }
  }

  // Badge-region dump for the whole frame at pixel level (top-left of each
  // occupied cell's badge band) so the live colours can be inspected offline.
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.quit();
}).catch((err) => {
  console.log(JSON.stringify({ error: err.message, stack: err.stack }));
  app.quit();
});