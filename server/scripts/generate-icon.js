#!/usr/bin/env node
/**
 * Voxly brand icon generator.
 *
 * Renders one SVG master (dark rounded square #0f172a, amber->red gradient
 * accent, stylised "V" with chat bubble + trade arrows) and rasterises it with
 * sharp into the three assets the client ships:
 *
 *   client/assets/icon.png       512x512  Discord guild avatar / Electron window
 *   client/assets/tray-icon.png   32x32   Windows tray
 *   client/assets/icon.ico       16/32/48/256  Portable exe + Startup shortcut
 *
 * Usage: node server/scripts/generate-icon.js
 * Idempotent: overwrites the three files, never touches anything else.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'client', 'assets');
const ICO_SIZES = [16, 32, 48, 256];

const BG = '#0f172a';
const GRAD_FROM = '#f59e0b';
const GRAD_TO = '#ef4444';

/**
 * Master artwork on a 512x512 canvas. Kept as a template so every raster size
 * is rendered from the same geometry (sharp re-rasterises SVG per size, so the
 * 16 px tray icon stays legible instead of being a downscaled 512).
 */
function buildSvg(size = 512) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${GRAD_FROM}"/>
      <stop offset="100%" stop-color="${GRAD_TO}"/>
    </linearGradient>
    <linearGradient id="accentH" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${GRAD_FROM}"/>
      <stop offset="100%" stop-color="${GRAD_TO}"/>
    </linearGradient>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#16213c"/>
      <stop offset="100%" stop-color="${BG}"/>
    </linearGradient>
  </defs>

  <!-- dark rounded square body -->
  <rect x="16" y="16" width="480" height="480" rx="104" ry="104" fill="url(#plate)"/>
  <rect x="22" y="22" width="468" height="468" rx="100" ry="100" fill="none"
        stroke="url(#accent)" stroke-opacity="0.7" stroke-width="12"/>

  <!-- трейд-стрелки: две встречные, симметрично вокруг V -->
  <path d="M132 208 h126" fill="none" stroke="#22d3ee" stroke-width="17"
        stroke-linecap="round"/>
  <path d="M238 190 l26 18 -26 18" fill="none" stroke="#22d3ee" stroke-width="15"
        stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M380 300 h-126" fill="none" stroke="#f8fafc" stroke-width="17"
        stroke-linecap="round" opacity="0.92"/>
  <path d="M274 282 l-26 18 26 18" fill="none" stroke="#f8fafc" stroke-width="15"
        stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>

  <!-- стилизованная V -->
  <path d="M176 150 L256 356 L336 150"
        fill="none" stroke="url(#accent)" stroke-width="56"
        stroke-linecap="round" stroke-linejoin="round"/>

  <!-- статус-точка (чат онлайн) -->
  <circle cx="392" cy="124" r="30" fill="url(#accentH)"/>
  <circle cx="392" cy="124" r="12" fill="#0f172a"/>
</svg>`;
}

/** Build a multi-image .ico container from PNG buffers (Vista+ supports PNG payloads). */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;

  for (const { size, data } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 == 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
    entry.writeUInt8(0, 2); // palette colours
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8); // payload size
    entry.writeUInt32LE(offset, 12); // payload offset
    entries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const svg512 = Buffer.from(buildSvg(512));

  // 1. icon.png — 512x512 master (Discord guild avatar, Electron window icon)
  const iconPng = await sharp(svg512, { density: 384 })
    .resize(512, 512)
    .png({ compressionLevel: 9 })
    .toBuffer();
  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), iconPng);

  // 2. tray-icon.png — rendered at 32 px from its own SVG pass so lines stay crisp
  const trayPng = await sharp(Buffer.from(buildSvg(32)), { density: 384 })
    .resize(32, 32, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer();
  fs.writeFileSync(path.join(OUT_DIR, 'tray-icon.png'), trayPng);

  // 3. icon.ico — 16/32/48/256
  const frames = [];
  for (const size of ICO_SIZES) {
    const data = await sharp(Buffer.from(buildSvg(size)), { density: 384 })
      .resize(size, size, { kernel: 'lanczos3' })
      .png({ compressionLevel: 9 })
      .toBuffer();
    frames.push({ size, data });
  }
  fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), buildIco(frames));

  for (const name of ['icon.png', 'tray-icon.png', 'icon.ico']) {
    const p = path.join(OUT_DIR, name);
    console.log(`${name}: ${fs.statSync(p).size} bytes`);
  }
}

main().catch((err) => {
  console.error('[generate-icon] failed:', err && err.message ? err.message : err);
  process.exit(1);
});
