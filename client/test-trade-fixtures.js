'use strict';

// Synthetic 2026 Adopt Me! trade window for the trade scanner tests:
// yellow outer frame, light-grey panel, dark header, two 3×3 grids (empty
// dark cells, green "+" add cell, light occupied cells) and the red Decline /
// green Accept buttons at the bottom.

const scanner = require('./tradeScanner');

const COLORS = {
  screen: { r: 29, g: 38, b: 67 },
  yellow: { r: 245, g: 210, b: 45 },
  panel: { r: 212, g: 212, b: 212 },
  header: { r: 85, g: 85, b: 85 },
  emptyCell: { r: 127, g: 127, b: 127 },
  occupiedCell: { r: 238, g: 238, b: 238 },
  addGreen: { r: 30, g: 200, b: 70 },
  decline: { r: 220, g: 55, b: 55 },
  accept: { r: 40, g: 190, b: 80 }
};

function makeBitmap(width, height) {
  return { width, height, data: new Uint8Array(width * height * 3) };
}

function fillRect(bitmap, rect, color) {
  const x0 = Math.max(0, Math.round(rect.x));
  const y0 = Math.max(0, Math.round(rect.y));
  const x1 = Math.min(bitmap.width, Math.round(rect.x + rect.width));
  const y1 = Math.min(bitmap.height, Math.round(rect.y + rect.height));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      bitmap.data[p] = color.r;
      bitmap.data[p + 1] = color.g;
      bitmap.data[p + 2] = color.b;
    }
  }
}

function fillCircle(bitmap, cx, cy, radius, color) {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(bitmap.width, Math.ceil(cx + radius));
  const y1 = Math.min(bitmap.height, Math.ceil(cy + radius));
  const r2 = radius * radius;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > r2) continue;
      const p = (y * bitmap.width + x) * 3;
      bitmap.data[p] = color.r;
      bitmap.data[p + 1] = color.g;
      bitmap.data[p + 2] = color.b;
    }
  }
}

// Deterministic per-seed variation: real trade slots hold different species,
// and the fixtures need nine distinguishable silhouettes for the 9-pet scan.
function drawPet(bitmap, rect, seed) {
  const palettes = [
    { body: { r: 90, g: 170, b: 235 }, head: { r: 240, g: 220, b: 170 }, eye: { r: 30, g: 30, b: 40 } },
    { body: { r: 240, g: 130, b: 80 }, head: { r: 250, g: 235, b: 190 }, eye: { r: 20, g: 20, b: 20 } },
    { body: { r: 120, g: 210, b: 120 }, head: { r: 250, g: 245, b: 210 }, eye: { r: 30, g: 60, b: 30 } }
  ];
  const palette = palettes[seed % palettes.length];
  // Deterministic per-seed silhouette: a ring of 2-5 body lobes at a
  // seed-rotated angle, plus a seed-sized head. Real trade slots hold
  // different species, and the scanner's 0.01 runner-up margin needs
  // fixtures whose silhouettes actually differ - palette swaps alone leave
  // two synthetic pets within 0.002 of each other.
  const shiftX = ((seed % 5) - 2) * 0.045;
  const shiftY = ((Math.floor(seed / 5) % 3) - 1) * 0.04;
  const cx = rect.x + rect.width * (0.5 + shiftX);
  const cy = rect.y + rect.height * (0.46 + shiftY);
  const base = Math.min(rect.width, rect.height) * (0.2 + (seed % 4) * 0.02);
  const parts = 2 + (seed % 4);
  for (let k = 0; k < parts; k += 1) {
    const angle = (k / parts) * Math.PI * 2 + seed * 0.8;
    const radius = base * (0.5 + 0.14 * ((seed + k) % 3));
    fillCircle(bitmap, cx + Math.cos(angle) * base * 0.6, cy + Math.sin(angle) * base * 0.5, radius, palette.body);
  }
  const headScale = 0.42 + (seed % 3) * 0.12;
  const headY = cy - base * (0.75 + ((seed >> 1) % 3) * 0.1);
  fillCircle(bitmap, cx, headY, base * headScale, palette.head);
  fillCircle(bitmap, cx - base * 0.16, headY, base * 0.07, palette.eye);
  fillCircle(bitmap, cx + base * 0.16, headY, base * 0.07, palette.eye);
}

// Live Adopt Me! fills (screenshot-measured): the Ride ring is a saturated
// crimson-pink, the Mega ring a violet whose blue channel dominates red.
const BADGE_FILL = {
  M: { r: 145, g: 90, b: 210 },
  N: { r: 109, g: 219, b: 66 },
  F: { r: 59, g: 130, b: 246 },
  R: { r: 235, g: 65, b: 135 }
};

function drawBadges(bitmap, rect, mods, align, fills, centerY) {
  const radius = Math.max(4, Math.min(rect.width, rect.height) * 0.06);
  const y = rect.y + rect.height * (centerY || 0.90);
  let x = align === 'left'
    ? rect.x + rect.width * 0.18
    : rect.x + rect.width * 0.90 - (mods.length - 1) * radius * 2.1;
  for (const mod of mods) {
    const color = (fills && fills[mod]) || BADGE_FILL[mod];
    fillCircle(bitmap, x, y, radius, color);
    x += radius * 2.1;
  }
}

function buildTradeScreenshot(options = {}) {
  const width = options.width || 1100;
  const height = options.height || 680;
  const bitmap = makeBitmap(width, height);
  fillRect(bitmap, { x: 0, y: 0, width, height }, COLORS.screen);

  const panel = {
    x: Math.round(width * 0.38),
    y: Math.round(height * 0.42),
    width: Math.round(width * 0.56),
    height: Math.round(height * 0.52)
  };
  const border = 7;
  const outerFrame = {
    x: panel.x - border,
    y: panel.y - border,
    width: panel.width + border * 2,
    height: panel.height + border * 2
  };
  fillRect(bitmap, outerFrame, COLORS.yellow);
  fillRect(bitmap, panel, COLORS.panel);

  // The live 2026 window carries a light-grey margin above the dark nickname
  // strip. The panel-box detector stitches qualifying grey rows across gaps no
  // wider than PANEL_BRIDGE_RATIO·imageWidth (0.0235 → 26 px at 1100). The dark
  // strip does not qualify, so it must be SHORTER than that bridge: at 0.075 it
  // split the panel into a 18 px lip and the grid. 0.02 (7 px) keeps lip + strip
  // + grid in one band, so the frame starts at the true panel top.
  const lipHeight = Math.max(4, Math.round(panel.height * 0.05));
  const headerHeight = Math.max(4, Math.round(panel.height * 0.02));
  const headerY = panel.y + lipHeight;
  fillRect(bitmap, { x: panel.x, y: headerY, width: panel.width, height: headerHeight }, COLORS.header);
  fillRect(bitmap, { x: panel.x + panel.width * 0.08, y: headerY + headerHeight * 0.30, width: panel.width * 0.18, height: headerHeight * 0.35 }, { r: 240, g: 240, b: 240 });
  fillRect(bitmap, { x: panel.x + panel.width * 0.74, y: headerY + headerHeight * 0.30, width: panel.width * 0.18, height: headerHeight * 0.35 }, { r: 240, g: 240, b: 240 });

  // Buttons: red Decline on the left, green Accept on the right.
  const buttonH = Math.round(panel.height * 0.07);
  const buttonW = Math.round(panel.width * 0.2);
  const gap = Math.round(panel.width * 0.015);
  const buttonY = panel.y + Math.round(panel.height * 0.84);
  const totalW = buttonW * 2 + gap;
  const buttonX = panel.x + Math.round((panel.width - totalW) / 2);
  fillRect(bitmap, { x: buttonX, y: buttonY, width: buttonW, height: buttonH }, COLORS.decline);
  fillRect(bitmap, { x: buttonX + buttonW + gap, y: buttonY, width: buttonW, height: buttonH }, COLORS.accept);

  const gridTop = panel.y + lipHeight + headerHeight + Math.round(panel.height * scanner.GRID.topGap);
  const gridBottom = buttonY - Math.round(panel.height * scanner.GRID.bottomGap);
  const slots = scanner.slotsForWindow(Object.assign({}, panel, { gridTop, gridBottom }));

  for (const slot of slots) {
    fillRect(bitmap, slot.rect, COLORS.emptyCell);
  }

  const add = options.add || { side: 'offer', row: 1, col: 2 };
  const addSlot = slots.find((s) => s.side === add.side && s.row === add.row && s.col === add.col);
  if (addSlot) fillRect(bitmap, addSlot.rect, COLORS.addGreen);

  const occupied = options.occupied || [
    { side: 'offer', row: 0, col: 0, seed: 0, mods: ['F', 'R'], align: 'right' },
    { side: 'want', row: 0, col: 0, seed: 1, mods: ['F'], align: 'right' },
    { side: 'want', row: 0, col: 1, seed: 2, mods: ['M', 'R'], align: 'right' }
  ];

  for (const entry of occupied) {
    const slot = slots.find((s) => s.side === entry.side && s.row === entry.row && s.col === entry.col);
    if (!slot) continue;
    fillRect(bitmap, slot.rect, COLORS.occupiedCell);
    drawPet(bitmap, slot.rect, entry.seed);
    drawBadges(bitmap, slot.rect, entry.mods || [], entry.align || 'right', entry.fills, entry.badgeY);
  }

  return { bitmap, panel, outerFrame, headerHeight, buttons: { buttonX, buttonY, buttonW, buttonH, gap }, slots, occupied, add };
}

module.exports = {
  COLORS,
  makeBitmap,
  fillRect,
  fillCircle,
  drawPet,
  drawBadges,
  buildTradeScreenshot
};