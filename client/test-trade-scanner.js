'use strict';

// Tests for the VIP trade scanner (client/tradeScanner.js) on a synthetic
// 2026 Adopt Me! trade window: yellow frame, light-grey panel, dark header,
// red Decline / green Accept, three cell kinds and M/N/F/R badges.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const scanner = require('./tradeScanner');
const fixtures = require('./test-trade-fixtures');
const { createIconIndexClient } = require('./iconIndexClient');

function buildIconEntries(count) {
  const entries = [];
  for (let seed = 0; seed < count; seed += 1) {
    const bitmap = fixtures.makeBitmap(80, 80);
    fixtures.fillRect(bitmap, { x: 0, y: 0, width: 80, height: 80 }, fixtures.COLORS.occupiedCell);
    fixtures.drawPet(bitmap, { x: 0, y: 0, width: 80, height: 80 }, seed);
    const crop = scanner.cropRgb(bitmap, {
      x: 80 * 0.12,
      y: 80 * 0.12,
      width: 80 * 0.76,
      height: 80 * 0.62
    });
    const fingerprint = scanner.computeFingerprintFromRgb(crop.data, crop.width, crop.height);
    entries.push({
      id: `pet-${seed}`,
      name: `Pet ${seed}`,
      category: 'pet',
      ...fingerprint
    });
  }
  return entries;
}

function testBadges() {
  assert.strictEqual(scanner.classifyBadge(168, 85, 247), 'M');
  assert.strictEqual(scanner.classifyBadge(109, 219, 66), 'N');
  assert.strictEqual(scanner.classifyBadge(59, 130, 246), 'F');
  assert.strictEqual(scanner.classifyBadge(236, 72, 153), 'R');

  // Live Ride ring (0.6.2 measurement): saturated crimson-pink, RGB ≈ 235, 65, 135.
  assert.strictEqual(scanner.classifyBadge(235, 65, 135), 'R', 'live Ride core');
  assert.strictEqual(scanner.classifyBadge(248, 104, 168), 'R', 'Ride highlight');
  assert.strictEqual(scanner.classifyBadge(206, 44, 112), 'R', 'Ride shadow');
  assert.strictEqual(scanner.classifyBadge(197, 58, 118), 'R', 'dimmed Ride pixel');
  assert.strictEqual(scanner.classifyBadge(216, 78, 150), 'R', 'mid-gradient Ride pixel');

  // Live Mega ring is violet with B dominating R (≈ 145, 90, 210): the two
  // codes must never cross-classify, whatever the shading.
  assert.strictEqual(scanner.classifyBadge(145, 90, 210), 'M', 'live Mega core');
  assert.notStrictEqual(scanner.classifyBadge(145, 90, 210), 'R', 'Mega is not Ride');
  assert.notStrictEqual(scanner.classifyBadge(235, 65, 135), 'M', 'Ride is not Mega');
  assert.notStrictEqual(scanner.classifyBadge(186, 96, 232), 'R', 'bright Mega shading is not Ride');
  assert.strictEqual(scanner.classifyBadge(255, 236, 245), null, 'white R glyph / pale pink is not a badge');
  assert.strictEqual(scanner.classifyBadge(212, 212, 212), null, 'panel grey is not a badge');
  assert.strictEqual(scanner.classifyBadge(250, 250, 250), null, 'white item background is not a badge');
  assert.strictEqual(scanner.classifyBadge(245, 210, 45), null, 'yellow frame is not a badge');
  assert.strictEqual(scanner.classifyBadge(127, 127, 127), null, 'empty cell is not a badge');
  assert.ok(scanner.BADGE_TOLERANCE.R > scanner.BADGE_TOLERANCE.M, 'Ride gets the wider gradient tolerance');

  assert.strictEqual(scanner.variantForMods(['M', 'F', 'R']), 'mega');
  assert.strictEqual(scanner.variantForMods(['N', 'R']), 'neon');
  assert.strictEqual(scanner.variantForMods(['R']), 'regular');
  assert.strictEqual(scanner.potionForMods(['F', 'R']), 'fr');
  assert.strictEqual(scanner.potionForMods(['F']), 'f');
  assert.strictEqual(scanner.potionForMods(['R']), 'r');
  assert.strictEqual(scanner.potionForMods([]), 'noPot');
  console.log('[test-trade-scanner] badge classification OK');
}

function testLiveRideBadge() {
  // Cow cell with a single Ride ring sitting low in the cell (93 % height),
  // plus a Mega-only cell: the live 1600x841 screenshot case in miniature.
  const shot = fixtures.buildTradeScreenshot({
    occupied: [
      { side: 'offer', row: 0, col: 0, seed: 0, mods: ['R'], align: 'right', badgeY: 0.93 },
      { side: 'want', row: 0, col: 0, seed: 1, mods: ['M'], align: 'right', badgeY: 0.93 }
    ]
  });

  const rideSlot = shot.slots.find((s) => s.side === 'offer' && s.row === 0 && s.col === 0);
  const rideRead = scanner.readSlot(shot.bitmap, rideSlot);
  assert.strictEqual(rideRead.empty, false);
  assert.deepStrictEqual(rideRead.mods, ['R'], 'live Ride ring must be detected');
  assert.strictEqual(scanner.potionForMods(rideRead.mods), 'r', 'Ride Cow -> ride potion');
  assert.strictEqual(scanner.variantForMods(rideRead.mods), 'regular', 'R alone keeps the variant');

  const megaSlot = shot.slots.find((s) => s.side === 'want' && s.row === 0 && s.col === 0);
  const megaRead = scanner.readSlot(shot.bitmap, megaSlot);
  assert.deepStrictEqual(megaRead.mods, ['M'], 'live Mega ring is not read as Ride');
  assert.strictEqual(scanner.variantForMods(megaRead.mods), 'mega');
  assert.strictEqual(scanner.potionForMods(megaRead.mods), 'noPot');
  console.log('[test-trade-scanner] live Ride / Mega rings OK');
}

function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shake(value, rnd, amplitude) {
  const delta = (rnd() * 2 - 1) * amplitude;
  return Math.max(0, Math.min(255, Math.round(value + delta)));
}

function drawLiveRing(bitmap, cx, cy, radius, color, rnd) {
  const x0 = Math.floor(cx - radius - 1);
  const y0 = Math.floor(cy - radius - 1);
  const x1 = Math.ceil(cx + radius + 1);
  const y1 = Math.ceil(cy + radius + 1);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) continue;
      const d = Math.hypot(x - cx, y - cy);
      const alpha = d <= radius - 0.5 ? 1 : (d >= radius + 1 ? 0 : (radius + 1 - d) / 1.5);
      if (alpha <= 0) continue;
      const p = (y * bitmap.width + x) * 3;
      bitmap.data[p] = shake(color.r * alpha + bitmap.data[p] * (1 - alpha), rnd, 6);
      bitmap.data[p + 1] = shake(color.g * alpha + bitmap.data[p + 1] * (1 - alpha), rnd, 6);
      bitmap.data[p + 2] = shake(color.b * alpha + bitmap.data[p + 2] * (1 - alpha), rnd, 6);
    }
  }
}

function buildLiveCell(ring, seed) {
  const size = 127;
  const bitmap = fixtures.makeBitmap(size, size);
  const rnd = makeRandom(seed);
  for (let i = 0; i < size * size; i += 1) {
    const p = i * 3;
    bitmap.data[p] = shake(238, rnd, 6);
    bitmap.data[p + 1] = shake(238, rnd, 6);
    bitmap.data[p + 2] = shake(238, rnd, 6);
  }
  // Pet artwork that bleeds into the badge strip, as the real icons do.
  drawLiveRing(bitmap, size * 0.5, size * 0.45, size * 0.3, { r: 90, g: 170, b: 235 }, rnd);
  drawLiveRing(bitmap, size * 0.80, size * ring.y, ring.radius, ring.color, rnd);
  return bitmap;
}

function testLiveScaleRideRings() {
  // Cell geometry of the live 1600x841 screenshot (~127 px cells), anti-
  // aliased ring edges and +-6 screenshot noise: the Ride ring must survive
  // the connected-component filter at every position inside the 68-100 % band
  // while sitting in the bottom-right corner, where the UI always draws it.
  const rings = [
    { name: 'core', color: { r: 235, g: 65, b: 135 }, radius: 8.5, y: 0.90 },
    { name: 'core low', color: { r: 235, g: 65, b: 135 }, radius: 8.5, y: 0.93 },
    { name: 'core bottom', color: { r: 235, g: 65, b: 135 }, radius: 8.5, y: 0.96 },
    { name: 'dimmed', color: { r: 197, g: 58, b: 118 }, radius: 8.5, y: 0.93 },
    { name: 'highlight', color: { r: 248, g: 104, b: 168 }, radius: 8.5, y: 0.93 },
    { name: 'shadow', color: { r: 206, g: 44, b: 112 }, radius: 8.5, y: 0.93 },
    { name: 'small', color: { r: 235, g: 65, b: 135 }, radius: 6, y: 0.93 },
    { name: 'large', color: { r: 235, g: 65, b: 135 }, radius: 10.5, y: 0.90 }
  ];

  for (let i = 0; i < rings.length; i += 1) {
    const ring = rings[i];
    const cell = buildLiveCell(ring, 20261130 + i);
    const read = scanner.readSlot(cell, { rect: { x: 0, y: 0, width: 127, height: 127 } });
    assert.strictEqual(read.empty, false, `${ring.name}: cell must read as occupied`);
    assert.deepStrictEqual(read.mods, ['R'], `${ring.name}: Ride ring lost (${read.mods})`);
    assert.strictEqual(scanner.potionForMods(read.mods), 'r', `${ring.name}: potion`);
  }

  for (const y of [0.90, 0.93, 0.96]) {
    const cell = buildLiveCell({ color: { r: 145, g: 90, b: 210 }, radius: 8.5, y }, 771);
    const read = scanner.readSlot(cell, { rect: { x: 0, y: 0, width: 127, height: 127 } });
    assert.deepStrictEqual(read.mods, ['M'], `Mega ring at ${y} must not turn into Ride`);
  }
  console.log('[test-trade-scanner] live-scale Ring 127px + noise OK');
}

function testBadgeCornerWindow() {
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };
  const cell = fixtures.makeBitmap(size, size);
  fixtures.fillRect(cell, rect, { r: 238, g: 238, b: 238 });
  // Diamond Griffin: blue legs/paws in the lower LEFT half of the tile — the
  // exact shape that used to be reported as a false "F" (Fly).
  fixtures.fillCircle(cell, size * 0.22, size * 0.90, 8, { r: 59, g: 130, b: 246 });
  fixtures.fillCircle(cell, size * 0.36, size * 0.93, 7, { r: 79, g: 168, b: 240 });
  // Mega ring in the bottom-right corner.
  fixtures.fillCircle(cell, size * 0.80, size * 0.90, 8, { r: 145, g: 90, b: 210 });

  // Sanity: the old full-width strip really did flag those blue paws.
  const fullWidth = scanner.badgeStats(cell, {
    x: size * 0.02,
    y: size * 0.68,
    width: size * 0.96,
    height: size * 0.32
  }, { cellWidth: size });
  assert.ok(fullWidth.mods.includes('F'), 'sanity: a full-width strip sees the blue paws as Fly');

  const read = scanner.readSlot(cell, { rect });
  assert.strictEqual(read.empty, false);
  assert.ok(!read.mods.includes('F'), `blue paws must not add Fly (${read.mods})`);
  assert.deepStrictEqual(read.mods, ['M'], 'only the bottom-right Mega ring is read');
  assert.strictEqual(scanner.variantForMods(read.mods), 'mega');
  console.log('[test-trade-scanner] bottom-right badge window (no false F) OK');
}

function testCellClassification() {
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };

  // Empty slot: flat grey, both the live 149,153,147 and the older 127 tile.
  const empty = fixtures.makeBitmap(size, size);
  fixtures.fillRect(empty, rect, { r: 149, g: 153, b: 147 });
  const emptyRead = scanner.readSlot(empty, { rect });
  assert.strictEqual(emptyRead.kind, 'empty');
  assert.strictEqual(emptyRead.empty, true);

  const oldEmpty = fixtures.makeBitmap(size, size);
  fixtures.fillRect(oldEmpty, rect, { r: 127, g: 129, b: 126 });
  assert.strictEqual(scanner.readSlot(oldEmpty, { rect }).kind, 'empty', 'older 127 grey tile is empty');

  // "+" button.
  const plus = fixtures.makeBitmap(size, size);
  fixtures.fillRect(plus, rect, { r: 30, g: 200, b: 70 });
  const plusRead = scanner.readSlot(plus, { rect });
  assert.strictEqual(plusRead.kind, scanner.CELL_KIND.PLUS_BUTTON);
  assert.strictEqual(plusRead.empty, true);

  // A large dark pet covers ~85 % of the tile. The old "light background
  // ratio" rule called this unknown/empty and dropped the pet; it must now be
  // occupied regardless of how little white is left.
  const bigPet = fixtures.makeBitmap(size, size);
  fixtures.fillRect(bigPet, rect, { r: 238, g: 238, b: 238 });
  fixtures.fillCircle(bigPet, size * 0.5, size * 0.5, size * 0.52, { r: 92, g: 61, b: 124 });

  let light = 0;
  let total = 0;
  const ring = { x: size * 0.25, y: size * 0.25, width: size * 0.5, height: size * 0.5 };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (x >= ring.x && x < ring.x + ring.width && y >= ring.y && y < ring.y + ring.height) continue;
      const p = (y * size + x) * 3;
      total += 1;
      if (bigPet.data[p] > 195 && bigPet.data[p + 1] > 195 && bigPet.data[p + 2] > 195) light += 1;
    }
  }
  assert.ok(light / total < 0.45, `sanity: ring light ratio ${(light / total).toFixed(2)} would fail the old rule`);

  const bigRead = scanner.readSlot(bigPet, { rect });
  assert.strictEqual(bigRead.kind, 'occupied', 'large dark pet is an occupied cell');
  assert.strictEqual(bigRead.empty, false);
  assert.ok(bigRead.fingerprint, 'occupied cell still yields a fingerprint');

  // Light tile with a small pet stays occupied as well.
  const smallPet = fixtures.makeBitmap(size, size);
  fixtures.fillRect(smallPet, rect, { r: 238, g: 238, b: 238 });
  fixtures.fillCircle(smallPet, size * 0.5, size * 0.45, size * 0.18, { r: 240, g: 130, b: 80 });
  assert.strictEqual(scanner.readSlot(smallPet, { rect }).kind, 'occupied');
  console.log('[test-trade-scanner] empty / plus / occupied cell rules OK');
}

function testDilutedPlusButton() {
  // 0.7.5: the live "+" is a bright-green square (RGB ~ 75,195,70) with a white
  // cross and a dark-grey rim. Both dilute the cell mean, so the old mean-only
  // rule (G > 155, R < 95, B < 95) called it `occupied` and the matcher tried
  // to name the button. The green-pixel share over the whole cell must decide.
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };
  const button = fixtures.makeBitmap(size, size);
  fixtures.fillRect(button, rect, { r: 75, g: 195, b: 70 });
  // Dark-grey rim (6 px on every side).
  fixtures.fillRect(button, { x: 0, y: 0, width: size, height: 6 }, { r: 58, g: 58, b: 58 });
  fixtures.fillRect(button, { x: 0, y: size - 6, width: size, height: 6 }, { r: 58, g: 58, b: 58 });
  fixtures.fillRect(button, { x: 0, y: 0, width: 6, height: size }, { r: 58, g: 58, b: 58 });
  fixtures.fillRect(button, { x: size - 6, y: 0, width: 6, height: size }, { r: 58, g: 58, b: 58 });
  // White cross through the middle.
  const bar = Math.round(size * 0.16);
  const centre = Math.round((size - bar) / 2);
  fixtures.fillRect(button, { x: centre, y: 0, width: bar, height: size }, { r: 255, g: 255, b: 255 });
  fixtures.fillRect(button, { x: 0, y: centre, width: size, height: bar }, { r: 255, g: 255, b: 255 });

  const read = scanner.readSlot(button, { rect });
  assert.strictEqual(read.kind, scanner.CELL_KIND.PLUS_BUTTON, 'a diluted "+" button is still a plus button');
  assert.strictEqual(read.empty, true, 'the "+" slot is skipped');
  assert.strictEqual(read.fingerprint, null, 'the "+" never reaches the matcher');

  const stats = read.stats;
  const meanDiluted = stats.mean.r > 95 || stats.mean.b > 95 || stats.mean.g < 156;
  assert.ok(meanDiluted, `sanity: the white cross + rim must dilute the mean (${JSON.stringify(stats.mean)})`);
  assert.ok(stats.greenRatio > scanner.PLUS_GREEN_RATIO, `green share ${(stats.greenRatio).toFixed(3)} > 0.28`);
  assert.strictEqual(scanner.PLUS_GREEN_RATIO, 0.28, 'the cutoff is 28 % of the cell');

  // A green pet artwork on a light tile covers far less than 28 % of the cell
  // and must stay occupied, so the cutoff cannot swallow real pets.
  const pet = fixtures.makeBitmap(size, size);
  fixtures.fillRect(pet, rect, { r: 238, g: 238, b: 238 });
  fixtures.fillCircle(pet, size * 0.5, size * 0.45, size * 0.2, { r: 90, g: 200, b: 80 });
  const petRead = scanner.readSlot(pet, { rect });
  assert.strictEqual(petRead.kind, scanner.CELL_KIND.OCCUPIED, 'a green pet below the cutoff stays occupied');
  assert.ok(petRead.stats.greenRatio < scanner.PLUS_GREEN_RATIO);
  console.log('[test-trade-scanner] diluted "+" button (white cross + rim) is skipped OK');
}

function testNinePetStress() {
  // Nine pets on the offer side and three on the want side with a mix of
  // modifiers — the live stress-test layout that surfaced the false F, the
  // dropped large dark pet and the rotating-model misses.
  const seeds = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const entries = buildIconEntries(12);
  const occupied = seeds.map((seed, index) => ({
    side: 'offer',
    row: Math.floor(index / 3),
    col: index % 3,
    seed,
    mods: index % 4 === 0 ? ['R'] : (index % 4 === 1 ? ['M'] : (index % 4 === 2 ? ['F', 'R'] : [])),
    align: 'right'
  }));
  const wantSeeds = [9, 10, 11];
  wantSeeds.forEach((seed, col) => {
    occupied.push({ side: 'want', row: 0, col, seed, mods: col === 0 ? ['M'] : (col === 1 ? ['F', 'R'] : []), align: 'right' });
  });

  const shot = fixtures.buildTradeScreenshot({
    occupied,
    add: { side: 'want', row: 2, col: 2 }
  });
  const result = scanner.scan(shot.bitmap, entries);

  assert.strictEqual(result.open, true);
  assert.strictEqual(result.offer.length, 9, `offer pets (${result.offer.length})`);
  assert.strictEqual(result.want.length, 3, `want pets (${result.want.length})`);
  assert.strictEqual(result.unmatched, 0, 'no pet may fall below the match threshold');
  assert.strictEqual(result.emptySlots, 6, '5 empty slots + the "+" cell');

  const byName = (list) => list.map((item) => item.name).sort();
  assert.deepStrictEqual(byName(result.offer), seeds.map((seed) => `Pet ${seed}`).sort());
  assert.deepStrictEqual(byName(result.want), wantSeeds.map((seed) => `Pet ${seed}`).sort());

  for (const item of [...result.offer, ...result.want]) {
    assert.ok(item.confidence >= scanner.MATCH_THRESHOLD, `confidence ${item.confidence} for ${item.name}`);
  }
  const ride = result.offer.find((item) => item.name === 'Pet 4');
  assert.strictEqual(ride.potion, 'r');
  assert.strictEqual(ride.variant, 'regular');
  const mega = result.offer.find((item) => item.name === 'Pet 1');
  assert.strictEqual(mega.variant, 'mega');
  const fr = result.offer.find((item) => item.name === 'Pet 2');
  assert.strictEqual(fr.potion, 'fr');
  console.log('[test-trade-scanner] 9-pet scan: all slots matched, mods correct');
}

function testWindowAndSlots() {
  const { bitmap, panel, outerFrame, slots } = fixtures.buildTradeScreenshot();
  const detection = scanner.detectTradeWindow(bitmap);
  assert.strictEqual(detection.open, true, `window must be detected (${detection.reason})`);
  assert.ok(Math.abs(detection.frame.x - panel.x) <= 2, 'panel x');
  assert.ok(Math.abs(detection.frame.y - panel.y) <= 2, 'panel y');
  assert.ok(Math.abs(detection.frame.width - panel.width) <= 2, 'panel width');
  assert.ok(Math.abs(detection.frame.height - panel.height) <= 2, 'panel height');
  assert.ok(Math.abs(detection.frame.outerFrame.x - outerFrame.x) <= 2, 'yellow frame x');
  assert.ok(Math.abs(detection.frame.outerFrame.width - outerFrame.width) <= 2, 'yellow frame width');

  // The 2026 UI has Decline on the left and Accept on the right.
  assert.ok(detection.buttons.decline.cx < detection.buttons.accept.cx, 'Decline is left of Accept');

  const computed = scanner.slotsForWindow(detection.frame);
  assert.strictEqual(computed.length, 18, '2 sides × 3 rows × 3 columns');
  assert.strictEqual(computed.filter((slot) => slot.side === 'offer').length, 9);
  assert.strictEqual(computed.filter((slot) => slot.side === 'want').length, 9);
  for (let i = 0; i < slots.length; i += 1) {
    assert.ok(Math.abs(computed[i].rect.x - slots[i].rect.x) <= 3, `slot ${i} x`);
    assert.ok(Math.abs(computed[i].rect.y - slots[i].rect.y) <= 3, `slot ${i} y`);
    assert.ok(Math.abs(computed[i].rect.width - slots[i].rect.width) <= 3, `slot ${i} width`);
  }

  // No yellow frame → no trade window.
  const empty = fixtures.makeBitmap(1000, 620);
  fixtures.fillRect(empty, { x: 0, y: 0, width: 1000, height: 620 }, fixtures.COLORS.screen);
  assert.strictEqual(scanner.detectTradeWindow(empty).open, false, 'no yellow frame, no trade');

  // Yellow frame + grey panel without buttons must be rejected.
  const noButtons = fixtures.makeBitmap(1000, 620);
  fixtures.fillRect(noButtons, { x: 0, y: 0, width: 1000, height: 620 }, fixtures.COLORS.screen);
  fixtures.fillRect(noButtons, { x: 380, y: 270, width: 600, height: 300 }, fixtures.COLORS.yellow);
  fixtures.fillRect(noButtons, { x: 388, y: 278, width: 584, height: 284 }, fixtures.COLORS.panel);
  const noButtonsDetection = scanner.detectTradeWindow(noButtons);
  assert.strictEqual(noButtonsDetection.open, false);
  assert.strictEqual(noButtonsDetection.reason, 'BUTTONS_NOT_FOUND');
  console.log('[test-trade-scanner] yellow frame + light-grey panel + button order OK');
}

function testCellKinds() {
  const { bitmap } = fixtures.buildTradeScreenshot();
  const frame = scanner.detectTradeWindow(bitmap).frame;
  const slots = scanner.slotsForWindow(frame);

  const occupied = scanner.readSlot(bitmap, slots.find((slot) => slot.side === 'offer' && slot.row === 0 && slot.col === 0));
  assert.strictEqual(occupied.empty, false);
  assert.strictEqual(occupied.kind, 'occupied');
  assert.deepStrictEqual(occupied.mods, ['F', 'R'], 'bottom strip holds F + R badges');

  const occupiedLeft = scanner.readSlot(bitmap, slots.find((slot) => slot.side === 'want' && slot.row === 0 && slot.col === 1));
  assert.strictEqual(occupiedLeft.empty, false);
  assert.deepStrictEqual(occupiedLeft.mods, ['M', 'R'], 'M+R cluster in the bottom-right corner');

  const addCell = scanner.readSlot(bitmap, slots.find((slot) => slot.side === 'offer' && slot.row === 1 && slot.col === 2));
  assert.strictEqual(addCell.empty, true);
  assert.strictEqual(addCell.kind, scanner.CELL_KIND.PLUS_BUTTON, 'green plus cell must be skipped');

  const emptyCell = scanner.readSlot(bitmap, slots.find((slot) => slot.side === 'offer' && slot.row === 0 && slot.col === 1));
  assert.strictEqual(emptyCell.empty, true);
  assert.strictEqual(emptyCell.kind, 'empty');
  assert.strictEqual(emptyCell.fingerprint, null);
  console.log('[test-trade-scanner] empty / add / occupied cell classification OK');
}

function testMatching() {
  const entries = buildIconEntries(3);
  const { bitmap } = fixtures.buildTradeScreenshot();
  const result = scanner.scan(bitmap, entries);

  assert.strictEqual(result.open, true);
  assert.strictEqual(result.emptySlots, 15);
  assert.strictEqual(result.unmatched, 0);
  assert.strictEqual(result.offer.length, 1);
  assert.strictEqual(result.want.length, 2);

  assert.strictEqual(result.offer[0].name, 'Pet 0');
  assert.strictEqual(result.offer[0].potion, 'fr');
  assert.strictEqual(result.want[0].name, 'Pet 1');
  assert.strictEqual(result.want[0].potion, 'f');
  assert.strictEqual(result.want[1].name, 'Pet 2');
  assert.strictEqual(result.want[1].variant, 'mega');
  assert.strictEqual(result.want[1].potion, 'r');
  for (const item of [...result.offer, ...result.want]) {
    assert.ok(item.confidence >= scanner.MATCH_THRESHOLD, `confidence ${item.confidence}`);
  }

  const blind = scanner.scan(bitmap, []);
  assert.strictEqual(blind.offer.length, 0);
  assert.strictEqual(blind.want.length, 0);
  assert.strictEqual(blind.unmatched, 3);

  const noise = fixtures.makeBitmap(40, 40);
  fixtures.fillRect(noise, { x: 0, y: 0, width: 40, height: 40 }, fixtures.COLORS.occupiedCell);
  fixtures.fillRect(noise, { x: 4, y: 4, width: 32, height: 8 }, { r: 30, g: 30, b: 30 });
  fixtures.fillRect(noise, { x: 4, y: 28, width: 32, height: 8 }, { r: 200, g: 60, b: 200 });
  const noiseFp = scanner.computeFingerprintFromRgb(noise.data, noise.width, noise.height);
  assert.strictEqual(scanner.matchFingerprint(noiseFp, entries), null, 'unknown icon must not match');
  console.log('[test-trade-scanner] icon matching + confidence threshold OK');
}

function testNoMarginDrop() {
  assert.strictEqual(scanner.MATCH_THRESHOLD, 0.56, '0.7.4 floor is 0.56');
  const [base] = buildIconEntries(1);
  // A near-duplicate second candidate used to make the hard margin reject the
  // slot, which is exactly the unmatched gap seen in a live 9x9 trade.
  const twin = { ...base, id: 'pet-twin', name: 'Pet Twin' };
  const fp = { aHash: base.aHash, dHash: base.dHash, grid: base.grid, hist: base.hist };
  const match = scanner.matchFingerprint(fp, [base, twin]);
  assert.ok(match, 'a close second candidate must no longer drop an occupied slot');
  assert.strictEqual(match.score, 1);
  assert.strictEqual(scanner.matchFingerprint(fp, [base, twin], { margin: 0.01 }), null, 'explicit margin still works');
  console.log('[test-trade-scanner] zero-margin matching fills every occupied slot OK');
}

async function testIconIndexClientCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxly-client-icons-'));
  const cacheFile = path.join(dir, 'icon-hashes.json');
  const entries = buildIconEntries(1);
  const payload = { version: 1, updatedAt: new Date().toISOString(), entries };

  const failures = [];
  const offlineClient = createIconIndexClient({
    serverUrl: 'http://127.0.0.1:3999',
    cacheFile,
    fetchImpl: async () => { failures.push(1); throw new Error('offline'); }
  });
  const first = await offlineClient.getEntries();
  assert.strictEqual(first.ok, false);
  assert.strictEqual(first.entries.length, 0);

  fs.writeFileSync(cacheFile, JSON.stringify(payload));

  const cached = createIconIndexClient({
    serverUrl: 'http://127.0.0.1:3999',
    cacheFile,
    fetchImpl: async () => { throw new Error('offline'); }
  });
  const second = await cached.getEntries();
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.stale, true);
  assert.strictEqual(second.entries.length, 1);

  const online = createIconIndexClient({
    serverUrl: 'http://127.0.0.1:3999',
    cacheFile,
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => payload
    })
  });
  const third = await online.getEntries();
  assert.strictEqual(third.ok, true);
  assert.strictEqual(third.stale, false);
  assert.strictEqual(third.entries.length, 1);
  assert.strictEqual(failures.length, 1);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('[test-trade-scanner] icon index client cache fallback OK');
}

(async () => {
  try {
    testBadges();
    testLiveRideBadge();
    testLiveScaleRideRings();
    testBadgeCornerWindow();
    testCellClassification();
    testDilutedPlusButton();
    testNinePetStress();
    testWindowAndSlots();
    testCellKinds();
    testMatching();
    testNoMarginDrop();
    await testIconIndexClientCache();
    console.log('[test-trade-scanner] ALL TESTS PASSED');
  } catch (err) {
    console.error('[test-trade-scanner] FAILED:', err);
    process.exitCode = 1;
  }
})();
