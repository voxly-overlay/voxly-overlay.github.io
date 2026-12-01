#!/usr/bin/env node
/**
 * Voxly Discord profile assets.
 *
 * Renders with sharp from inline SVG (no external deps beyond the icon script):
 *   server/assets/discord-avatar-1024.png   1024x1024  guild avatar / profile
 *   server/assets/discord-banner-680x240.png  680x240   guild banner (17:6)
 *
 * Banner text uses local Windows fonts via <image> masks only when needed —
 * the wordmark below is pure SVG paths, so it renders identically everywhere.
 *
 * Usage: node server/scripts/generate-discord-assets.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'server', 'assets');

const BG = '#0f172a';
const PLATE_TOP = '#1b2745';
const GRAD_FROM = '#f59e0b';
const GRAD_TO = '#ef4444';

const DEFS = `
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
      <stop offset="0%" stop-color="${PLATE_TOP}"/>
      <stop offset="100%" stop-color="${BG}"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${GRAD_FROM}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${GRAD_TO}" stop-opacity="0.16"/>
    </linearGradient>
  </defs>`;

/** 512-canvas mark: the same geometry as client/assets/icon.png. */
function markSvg(scale, dx, dy) {
  return `<g transform="translate(${dx} ${dy}) scale(${scale})">
    <rect x="16" y="16" width="480" height="480" rx="104" fill="url(#plate)"/>
    <rect x="22" y="22" width="468" height="468" rx="100" fill="none"
          stroke="url(#accent)" stroke-opacity="0.7" stroke-width="12"/>
    <path d="M132 208 h126" fill="none" stroke="#22d3ee" stroke-width="17" stroke-linecap="round"/>
    <path d="M238 190 l26 18 -26 18" fill="none" stroke="#22d3ee" stroke-width="15"
          stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M380 300 h-126" fill="none" stroke="#f8fafc" stroke-width="17" stroke-linecap="round" opacity="0.92"/>
    <path d="M274 282 l-26 18 26 18" fill="none" stroke="#f8fafc" stroke-width="15"
          stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>
    <path d="M176 150 L256 356 L336 150" fill="none" stroke="url(#accent)" stroke-width="56"
          stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="392" cy="124" r="30" fill="url(#accentH)"/>
    <circle cx="392" cy="124" r="12" fill="${BG}"/>
  </g>`;
}

/**
 * Wordmark "VOXLY" as SVG paths. Coordinates are hand-fit for a 100-unit
 * em-height on the y range 0..100 (cap top to baseline), stroke-based so it
 * stays part of the same vector pipeline as the V mark.
 */
function voxlyWordmark(x, y, unit) {
  // S = unit/100; every coordinate is in 0..100 em space, y down from cap top.
  const S = (n) => (n * unit) / 100;
  const P = (d, w, extra = '') =>
    `<path d="${d}" fill="none" stroke="url(#wm)" stroke-width="${S(w)}" ` +
    `stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

  const X = x;
  const W = S(62); // letter advance for V/O/X
  const L = S(46); // narrower advance for L/Y

  // V: down-stroke to baseline mid, up-stroke back
  const v = `M${X} ${y} L${X + W / 2} ${y + S(100)} L${X + W} ${y}`;
  // O: rounded rectangle ring
  const ox = X + W + S(18);
  const ow = W - S(36);
  const o = `M${ox + ow / 2} ${y} a${ow / 2} ${S(50)} 0 0 1 0 ${S(100)} ` +
    `a${ow / 2} ${S(50)} 0 0 1 0 ${-S(100)}`;
  // X: two crossing strokes
  const xx = ox + ow + S(18);
  const xw = W;
  const xa = `M${xx} ${y} L${xx + xw} ${y + S(100)}`;
  const xb = `M${xx + xw} ${y} L${xx} ${y + S(100)}`;
  // L
  const lx = xx + xw + S(18);
  const l = `M${lx} ${y} L${lx} ${y + S(100)} L${lx + L} ${y + S(100)}`;
  // Y
  const yx = lx + L + S(18);
  const yw = W;
  const ya = `M${yx} ${y} L${yx + yw / 2} ${y + S(58)} L${yx + yw} ${y}`;
  const yb = `M${yx + yw / 2} ${y + S(58)} L${yx + yw / 2} ${y + S(100)}`;

  const width = yx + yw - X;
  // Градиент объявляем внутри этой же группы: глобальные <defs> для stroke
  // разрешаются в пространстве символа и на растре давали пустой путь.
  const localDefs =
    `<defs><linearGradient id="wm" gradientUnits="userSpaceOnUse" ` +
    `x1="${X}" y1="0" x2="${X + width}" y2="0">` +
    `<stop offset="0%" stop-color="${GRAD_FROM}"/><stop offset="55%" stop-color="#fb7185"/>` +
    `<stop offset="100%" stop-color="${GRAD_TO}"/></linearGradient></defs>`;
  return {
    width,
    svg:
      localDefs +
      P(v, 26) +
      P(o, 26) +
      P(xa, 26) + P(xb, 26) +
      P(l, 26) +
      P(ya, 26) + P(yb, 26)
  };
}

/** Sub-title from plain letters — rendered via sharp text input instead of paths. */
function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function subtitlePng(text, px, color, letterSpacing) {
  // Latin-only string -> sharp text renders without fontconfig surprises on Windows.
  const textSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(text.length * px * 0.9 + 80)}" height="${px * 2}">
       <text x="10" y="${px * 1.35}" font-family="Segoe UI, Arial" font-weight="700"
             font-size="${px}" letter-spacing="${letterSpacing}" fill="${color}">${escapeXml(text)}</text>
     </svg>`
  );
  const trimmed = await sharp(textSvg).png().toBuffer();
  return sharp(trimmed).trim().png().toBuffer();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // ---------- 1. avatar 1024x1024 ----------
  const avatarSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
      ${DEFS}
      <rect width="1024" height="1024" rx="0" fill="url(#plate)"/>
      ${markSvg(2, 0, 0)}
      <rect width="1024" height="1024" fill="url(#fade)"/>
    </svg>`
  );
  const avatar = await sharp(avatarSvg, { density: 384 }).resize(1024, 1024).png({ compressionLevel: 9 }).toBuffer();
  fs.writeFileSync(path.join(OUT_DIR, 'discord-avatar-1024.png'), avatar);

  // ---------- 2. banner 680x240 ----------
  const wm = voxlyWordmark(48, 62, 74); // unit 74 => cap height ~74px
  const subtitle = await subtitlePng('RU CHAT & WFL SCANNER • ADOPT ME!', 21, '#e2e8f0', 3.2);

  const bannerSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="240" viewBox="0 0 680 240">
      ${DEFS}
      <rect width="680" height="240" fill="url(#plate)"/>
      <!-- диагональный градиентный клин справа -->
      <path d="M0 0 L680 0 L680 240 L520 240 Z" fill="url(#fade)" opacity="0.5"/>
      <path d="M680 0 L680 240 L470 240 Z" fill="url(#accent)" opacity="0.08"/>
      <!-- крупный полупрозрачный знак V справа как водяной знак -->
      <g transform="translate(536 -26) scale(0.42)" opacity="0.16">
        <path d="M176 150 L256 356 L336 150" fill="none" stroke="url(#accentH)" stroke-width="56"
              stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <!-- верхняя тонкая градиентная линия -->
      <rect x="0" y="0" width="680" height="6" fill="url(#accentH)"/>
      <!-- wordmark -->
      ${wm.svg}
      <!-- subtitle composite goes below as raster overlay -->
    </svg>`
  );

  const wmEndX = Math.round(48 + wm.width);
  const base = sharp(bannerSvg, { density: 384 });
  const subtitleMeta = await sharp(subtitle).metadata();
  const composite = [
    {
      input: subtitle,
      left: 48,
      top: 150
    },
    {
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="240">
           <rect x="0" y="216" width="680" height="5" fill="url(#accentH)" opacity="0.85"/>
           <circle cx="${wmEndX + 26}" cy="99" r="7" fill="url(#accentH)"/>
         </svg>`
      ),
      left: 0,
      top: 0
    }
  ];
  const banner = await base
    .composite(composite)
    .resize(680, 240, { fit: 'fill' })
    .png({ compressionLevel: 9 })
    .toBuffer();
  fs.writeFileSync(path.join(OUT_DIR, 'discord-banner-680x240.png'), banner);

  for (const f of ['discord-avatar-1024.png', 'discord-banner-680x240.png']) {
    const meta = await sharp(path.join(OUT_DIR, f)).metadata();
    console.log(`${f}: ${meta.width}x${meta.height}, ${fs.statSync(path.join(OUT_DIR, f)).size} bytes`);
  }
}

main().catch((err) => {
  console.error('[discord-assets] failed:', err && err.message ? err.message : err);
  process.exit(1);
});
