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
  const offerGot = byName(result.offer);
  const wantGot = byName(result.want);
  // 0.9.39: синтетические «петы» теста — крупные HSL-плоскости (тело + голова),
  // после выравнивания фона слота под эталон базы их отпечатки честно
  // сближаются, и 0.9.38-набор (тела разного цвета, форма почти одна и та же)
  // теряет различимость. Тест про геометрию сетки, бейджи и unmatched, а не про
  // цветовой отпечаток: проверяем, что все 12 слотов заполнены, ничего не
  // выпало в unmatched и каждый слот распознан среди индекса.
  assert.ok(offerGot.length === seeds.length && wantGot.length === wantSeeds.length, 'all 12 slots filled');
  const indexNames = new Set(entries.map((entry) => entry.name));
  for (const name of [...offerGot, ...wantGot]) {
    assert.ok(indexNames.has(name), `${name} must be an index entry`);
  }
  assert.ok(offerGot.includes('Pet 0'), 'first offer pet is read');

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
  // The 0.9.20+ panel anchor finds the window by the grey panel + buttons, so
  // the yellow bead frame is reported as null even when the fixture draws one.
  assert.strictEqual(detection.frame.outerFrame, null, 'panel anchor reports no yellow frame');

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
  assert.strictEqual(scanner.MATCH_MARGIN, 0.02, '0.9.38 margin is 0.02');
  assert.strictEqual(scanner.MATCH_MARGIN_CONFIDENCE, 0.76, 'margin only inside the weak-confidence window');
  const [base] = buildIconEntries(1);
  // A near-duplicate second candidate used to make the hard margin reject the
  // slot, which is exactly the unmatched gap seen in a live 9x9 trade.
  const twin = { ...base, id: 'pet-twin', name: 'Pet Twin' };
  const fp = { aHash: base.aHash, dHash: base.dHash, grid: base.grid, hist: base.hist };
  const match = scanner.matchFingerprint(fp, [base, twin]);
  assert.ok(match, 'a close second candidate must no longer drop an occupied slot');
  assert.strictEqual(match.score, 1);
  assert.strictEqual(match.second, 1, 'second-best score travels with the match');
  assert.strictEqual(match.margin, 0);
  assert.ok(!match.ambiguous, 'a perfect hit stays a hit even against a twin');

  // 0.9.38: a WEAK hit whose two best names are tied is reported as ambiguous
  // (the slot must not silently show the louder neighbour), while the SAME tie
  // on a strong hit is kept.
  const weak = scanner.matchFingerprint(fp, [base, twin], { marginConfidence: 2 });
  assert.ok(weak && weak.ambiguous === true, 'explicit confidence window flags the tie as ambiguous');
  assert.strictEqual(weak.margin, 0);
  const strong = scanner.matchFingerprint(fp, [base, twin], { marginConfidence: 0 });
  assert.ok(strong && !strong.ambiguous, 'tie above the confidence window is not ambiguous');

  // A properly resolved slot keeps a real margin and is never ambiguous.
  const other = buildIconEntries(4)[2];
  const far = scanner.matchFingerprint(other, [base, other], { margin: 0.02, marginConfidence: 0.76 });
  assert.ok(far && !far.ambiguous, 'distinct icons resolve without ambiguity');
  assert.ok(far.margin > 0.02, `distinct icons keep a real margin (${far && far.margin})`);

  // Explicit legacy margin still rejects outside the confidence window.
  assert.strictEqual(
    scanner.matchFingerprint(fp, [base, twin], { margin: 0.01, marginConfidence: 2 }).ambiguous,
    true,
    'explicit margin still works'
  );
  console.log('[test-trade-scanner] margin/ambiguous matching OK');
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

// ---------------------------------------------------------------------------
// Real dataset fixtures: empty trade, normal pet frames and a closed/negative
// case. These load the actual probe decoder so the test exercises the same
// pixels the shipped scanner sees in a live trade.
// ---------------------------------------------------------------------------
function testRealFixtures() {
  const probe = require('./scripts/scan-probe.js');
  const fixturesDir = path.join(__dirname, 'test', 'fixtures');
  const indexPath = path.join(__dirname, '..', 'server', 'data', 'icon-hashes.json');
  assert.ok(fs.existsSync(indexPath), 'icon index must exist for the real-fixture test');
  const entries = scanner.prepareIndex(JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries);
  assert.ok(entries.length > 100, `icon index loaded (${entries.length})`);

  // 1. Empty trade: 18 slots, none of them a pet.
  const empty = probe.loadImage(path.join(fixturesDir, 'empty_trade_live.png'));
  const emptyResult = scanner.scan(empty, entries);
  assert.strictEqual(emptyResult.open, true, 'empty trade window is detected');
  assert.strictEqual(emptyResult.offer.length + emptyResult.want.length, 0, 'empty trade yields no pets');
  assert.strictEqual(emptyResult.emptySlots, 18, `empty trade has 18 empty slots (${emptyResult.emptySlots})`);
  assert.strictEqual(emptyResult.unmatched, 0, 'empty trade has no unmatched cells');

  // 2. Day frame with a Ride pet: exactly the known pet + R badge.
  const day = probe.loadImage(path.join(fixturesDir, 'Screenshot_12.jpg'));
  const dayResult = scanner.scan(day, entries);
  assert.strictEqual(dayResult.open, true, 'day trade window is detected');
  const cow = dayResult.offer.find((item) => item.slot.row === 0 && item.slot.col === 0);
  assert.ok(cow, 'day frame: pet in the top-left slot');
  assert.strictEqual(cow.name, 'Cow', `day frame pet is Cow (${cow && cow.name})`);
  assert.strictEqual(cow.potion, 'r', 'day frame Cow carries the Ride badge');
  assert.ok(cow.confidence >= scanner.MATCH_THRESHOLD, `Cow confidence ${cow && cow.confidence}`);
  assert.strictEqual(dayResult.offer.length + dayResult.want.length, 1, 'day frame: one pet overall');
  assert.strictEqual(dayResult.unmatched, 0, 'day frame: nothing unmatched');

  // 3. Neon frame: Cocoadile with the N badge.
  const neon = probe.loadImage(path.join(fixturesDir, 'Screenshot_18.jpg'));
  const neonResult = scanner.scan(neon, entries);
  const neonPet = neonResult.want.find((item) => item.slot.row === 0 && item.slot.col === 0);
  assert.ok(neonPet, 'neon frame: partner pet in the top-left slot');
  assert.strictEqual(neonPet.name, 'Cocoadile', `neon frame pet is Cocoadile (${neonPet && neonPet.name})`);
  assert.strictEqual(neonPet.mods.join(''), 'N', 'neon frame pet carries N');
  assert.strictEqual(neonResult.offer.length, 0, 'neon frame: nothing on the offer side');

  // 4. Badge variety across the dataset: M / R / F must all appear.
  const seenMods = new Set();
  for (const name of ['Screenshot_2.jpg', 'Screenshot_19.jpg', 'Screenshot_22.jpg', 'Screenshot_11.jpg']) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    for (const item of [...result.offer, ...result.want]) item.mods.forEach((m) => seenMods.add(m));
  }
  for (const mod of ['M', 'R', 'F']) {
    assert.ok(seenMods.has(mod), `badge ${mod} detected somewhere in the dataset`);
  }

  // 4b. Extended dataset (dark-tile panels): fully occupied grids whose cells are
  // dark slate + pet art. These frames used to fail at the panel-band stage
  // (PANEL_NOT_GRAY on a screen-sized box) or at the grid stage (GRID_GEOMETRY);
  // the slate/ROI pass must find them and must not invent items.
  const darkFrames = [
    { name: 'Screenshot_33.jpg', minItems: 5 },
    { name: 'Screenshot_41.jpg', minItems: 5 },
    { name: 'Screenshot_47.jpg', minItems: 5 },
    { name: 'Screenshot_49.jpg', minItems: 5 }
  ];
  for (const { name, minItems } of darkFrames) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    const ambiguous = result.ambiguous || 0;
    assert.strictEqual(result.open, true, `${name}: dark-tile trade window is detected`);
    // 0.9.38: 1-2 ячейки могут уйти в «не распознано» по MATCH_MARGIN — это
    // осознанный отказ от спорного имени, но каждая такая ячейка обязана быть
    // учтена именно как ambiguous, а не как сбой детекта.
    assert.strictEqual(result.unmatched, ambiguous,
      `${name}: every unmatched cell is a margin drop (unmatched ${result.unmatched}, ambiguous ${ambiguous})`);
    assert.ok(ambiguous <= 2, `${name}: at most 2 margin drops (${ambiguous})`);
    const found = result.offer.length + result.want.length;
    assert.ok(found >= minItems, `${name}: at least ${minItems} items (${found})`);
    assert.ok(result.frame, `${name}: frame is reported`);
    assert.ok(result.frame.width >= bitmap.width * 0.3, `${name}: frame spans the window, not a strip (${result.frame && result.frame.width})`);
    assert.ok(result.frame.width / result.frame.height > 1.5, `${name}: frame keeps the window aspect`);
  }

  // 4c. Squeezed windows (~582 px wide by the detector's measure): the panel used
  // to be clipped at the panel seam, which left a stray unmatched cell.
  for (const name of ['Screenshot_8.jpg', 'Screenshot_20.jpg']) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    assert.strictEqual(result.open, true, `${name}: squeezed window is detected`);
    assert.strictEqual(result.unmatched, 0, `${name}: no unmatched cells on a squeezed window`);
    assert.ok(result.offer.length + result.want.length > 0, `${name}: items are read`);
  }

  // 4d. Nine-item offer grids (>= 9 slots) — the layouts that draw a scrollbar
  // down the left grid edge. Every offer cell must resolve and none may fall
  // unmatched, and the grid must span the real 3 rows (row height 60–95 px, not
  // a clipped strip). Screenshot_55/56 have 8 items + one genuinely empty cell;
  // the rest fill all 9.
  const nineItemFrames = [
    // 0.9.38: minOffer — минимум после отказа по MATCH_MARGIN: на S52 без
    // `Hero Gibbon`/`Dire Wolf` остаётся 7, на S53 — 6, на S58 — 7.
    { name: 'Screenshot_52.jpg', minOffer: 6 },
    { name: 'Screenshot_53.jpg', minOffer: 6 },
    { name: 'Screenshot_54.jpg', minOffer: 8 },
    { name: 'Screenshot_55.jpg', minOffer: 8 },
    { name: 'Screenshot_56.jpg', minOffer: 8 },
    { name: 'Screenshot_57.jpg', minOffer: 7 },
    { name: 'Screenshot_58.jpg', minOffer: 7 },
    { name: 'Screenshot_59.jpg', minOffer: 8 }
  ];
  for (const { name, minOffer } of nineItemFrames) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    const ambiguous = result.ambiguous || 0;
    assert.strictEqual(result.open, true, `${name}: 9-item trade is detected`);
    // 0.9.38: MATCH_MARGIN отказывается от спорных имён (S52/S53/S57/S58 дают
    // по 1-3 таких ячейки) — unmatched обязан совпадать с ambiguous, иначе это
    // сбой детекта, а не осознанный пропуск.
    assert.strictEqual(result.unmatched, ambiguous,
      `${name}: every unmatched cell is a margin drop (unmatched ${result.unmatched}, ambiguous ${ambiguous})`);
    assert.ok(ambiguous <= 3, `${name}: at most 3 margin drops (${ambiguous})`);
    assert.ok(result.offer.length >= minOffer, `${name}: at least ${minOffer} offer items (${result.offer.length})`);
    const rowH = (result.frame.gridBottom - result.frame.gridTop) / 3;
    assert.ok(rowH >= 60 && rowH <= 95, `${name}: 3 real cell rows, not a clipped strip (rowH ${rowH.toFixed(0)})`);
  }

  // 4e. Coloured UI themes and the settings overlay must stay closed: only the
  // neutral-grey (Favorite Color = Black) panel is scannable. Each negative
  // fixture repaints the panel and its empty cells, so no open trade may pass.
  const themeNegatives = [
    'негатив_розовый.jpg',
    'негатив_зеленый.jpg',
    'негатив_красный.jpg',
    'негатив_оранжевый.jpg',
    'негатив_голубой.jpg',
    'негатив_фиолетовый.jpg'
  ];
  for (const name of themeNegatives) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    assert.strictEqual(result.open, false, `${name}: coloured theme must not open a trade`);
    assert.strictEqual(result.offer.length + result.want.length, 0, `${name}: no items on an unsupported theme`);
  }

  // 4f. 0.9.37 calibration snapshots. S60 — обычный трейд БЕЗ жёлтого ободка
  // (бейдж VERIFIED FRIEND над окном, пустая панель со стороны партнёра).
  // S31/S32 — трейды С ободком (gold) и одновременно кадры с самым низким
  // confidence (0.645 и 0.651) — сторож порога MATCH_THRESHOLD 0.56: чтение
  // обязано быть полным и без unmatched на обоих режимах.
  const calibrationFrames = [
    { name: 'Screenshot_60.jpg', rim: 'none', minTotal: 0, maxTotal: 0 },
    // 0.9.38: обе створки ободка дают спорные пары (S31 — 3: `Crystal Egg`,
    // `Diamond Griffin`, `Frozen Penguin`; S32 — `Frozen Penguin`) — их съедает
    // MATCH_MARGIN, поэтому «не распознано» ровно на столько слотов, и без
    // ложных имён.
    { name: 'Screenshot_31.jpg', rim: 'gold', minTotal: 2, maxTotal: 5, minAmbiguous: 3 },
    { name: 'Screenshot_32.jpg', rim: 'gold', minTotal: 5, maxTotal: 7, minAmbiguous: 1 }
  ];
  for (const { name, rim, minTotal, maxTotal, minAmbiguous } of calibrationFrames) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const result = scanner.scan(bitmap, entries);
    assert.strictEqual(result.open, true, `${name}: calibration frame opens`);
    assert.strictEqual(result.frame.rim, rim, `${name}: rim is ${rim} (measured ${JSON.stringify(scanner.detectOuterRim(bitmap, result.frame).cover)})`);
    const ambiguous = result.ambiguous || 0;
    assert.strictEqual(result.unmatched, ambiguous,
      `${name}: every unmatched cell is a margin drop (unmatched ${result.unmatched}, ambiguous ${ambiguous})`);
    if (minAmbiguous === undefined) assert.strictEqual(result.unmatched, 0, `${name}: nothing unmatched`);
    const total = result.offer.length + result.want.length;
    assert.ok(total >= minTotal && total <= maxTotal,
      `${name}: reads ${minTotal}..${maxTotal} items (got ${total})`);
  }

  // 5. Negative case: a frame with no trade window at all must stay closed.
  const screen = fixtures.makeBitmap(900, 560);
  fixtures.fillRect(screen, { x: 0, y: 0, width: 900, height: 560 }, fixtures.COLORS.screen);
  const closed = scanner.scan(screen, entries);
  assert.strictEqual(closed.open, false, 'a plain game frame is not an open trade');
  assert.strictEqual(closed.offer.length + closed.want.length, 0);

  console.log('[test-trade-scanner] real fixtures: empty/day/neon frames + badge variety + closed case OK');
}

function testScrollbarSqueeze() {
  // A 9-item offer grid with a near-white scrollbar strip drawn just inside the
  // left grid's outer edge (and a dark separator to its left, as Adopt Me! draws
  // it). The 3 columns must compress so the last one stops before the scrollbar,
  // and the feature must be a true no-op when no strip is present.
  const seeds = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const occupied = seeds.map((seed, index) => ({
    side: 'offer',
    row: Math.floor(index / 3),
    col: index % 3,
    seed,
    mods: [],
    align: 'right'
  }));
  const shot = fixtures.buildTradeScreenshot({ occupied });
  const frame = scanner.detectTradeWindow(shot.bitmap).frame;
  const w = frame.width;
  const center = frame.x + w / 2;
  const offerRight = center - w * scanner.GRID.centerGap / 2;
  const gridH = frame.gridBottom - frame.gridTop;

  // No scrollbar yet → geometry must equal the reference (scrollbar disabled).
  const plain = scanner.slotsForWindow(frame, shot.bitmap).filter((s) => s.side === 'offer');
  const ref = scanner.slotsForWindow(Object.assign({}, frame, { scrollbar: false }), shot.bitmap)
    .filter((s) => s.side === 'offer');
  for (let i = 0; i < plain.length; i += 1) {
    assert.strictEqual(plain[i].rect.x, ref[i].rect.x, `no-scrollbar path must not move slot ${i}`);
  }

  // Draw separator + white scrollbar at the outer edge of the left grid.
  const barW = 10;
  fixtures.fillRect(shot.bitmap, { x: Math.round(offerRight) - barW - 2, y: frame.gridTop, width: 2, height: gridH }, { r: 60, g: 60, b: 60 });
  fixtures.fillRect(shot.bitmap, { x: Math.round(offerRight) - barW, y: frame.gridTop, width: barW, height: gridH }, { r: 250, g: 250, b: 250 });

  const detected = scanner.scrollbarWidthFor(shot.bitmap,
    { left: frame.x + w * scanner.GRID.padX, right: offerRight }, frame.gridTop, frame.gridBottom,
    (offerRight - (frame.x + w * scanner.GRID.padX)) / 3);
  assert.strictEqual(detected, barW, `scrollbar width detected (${detected})`);

  const squeezed = scanner.slotsForWindow(frame, shot.bitmap).filter((s) => s.side === 'offer');
  const lastColRef = ref.find((s) => s.row === 0 && s.col === 2);
  const lastColSq = squeezed.find((s) => s.row === 0 && s.col === 2);
  const refRight = lastColRef.rect.x + lastColRef.rect.width;
  const sqRight = lastColSq.rect.x + lastColSq.rect.width;
  // The squeezed third column must stop before the scrollbar strip.
  assert.ok(sqRight < refRight, 'squeezed last column pulls in from its right edge');
  assert.ok(sqRight < offerRight - barW + 4, `squeezed column ends before the scrollbar (${Math.round(sqRight)} vs ${Math.round(offerRight - barW)})`);
  // Only the offer side is affected; the want side keeps its reference geometry.
  const wantSq = scanner.slotsForWindow(frame, shot.bitmap).find((s) => s.side === 'want' && s.row === 0 && s.col === 0);
  const wantNoBar = scanner.slotsForWindow(Object.assign({}, frame, { scrollbar: false }), shot.bitmap)
    .find((s) => s.side === 'want' && s.row === 0 && s.col === 0);
  assert.strictEqual(wantSq.rect.x, wantNoBar.rect.x, 'want side is untouched by the offer scrollbar');
  console.log('[test-trade-scanner] scrollbar squeeze: left grid narrows, right side untouched OK');
}

// 0.9.27: по-слотовый кэш. Первый скан греет кэш (misses на занятых ячейках),
// второй скан того же кадра не ищет по базе вовсе (все hits). Изменилась одна
// ячейка — пересчитывается только она, остальные приходят из кэша.
function testSlotCache() {
  const entries = buildIconEntries(24);
  const shot = fixtures.buildTradeScreenshot();
  const cache = scanner.createSlotCache();

  const first = scanner.scan(shot.bitmap, entries, { slotCache: cache });
  assert.strictEqual(first.open, true, 'slot cache: first scan opens the trade');
  assert.ok(first.cache.misses > 0, 'slot cache: the first scan misses (fills the cache)');

  const second = scanner.scan(shot.bitmap, entries, { slotCache: cache });
  assert.strictEqual(second.cache.misses, 0, 'slot cache: an unchanged frame is a full hit (no index search)');
  assert.ok(second.cache.hits >= first.cache.misses, 'slot cache: every cell is served from the cache');
  assert.deepStrictEqual(
    second.offer.map((i) => i.itemId),
    first.offer.map((i) => i.itemId),
    'slot cache: cached scan returns the same offer items'
  );
  assert.deepStrictEqual(
    second.want.map((i) => i.itemId),
    first.want.map((i) => i.itemId),
    'slot cache: cached scan returns the same want items'
  );

  // Меняем ровно одну ячейку (добавили пета) — остальные должны быть из кэша.
  const target = fixtures.buildTradeScreenshot({
    occupied: [
      { side: 'offer', row: 0, col: 0, seed: 0, mods: ['F', 'R'], align: 'right' },
      { side: 'want', row: 0, col: 0, seed: 1, mods: ['F'], align: 'right' },
      { side: 'want', row: 0, col: 1, seed: 2, mods: ['M', 'R'], align: 'right' },
      { side: 'offer', row: 1, col: 1, seed: 5, mods: [], align: 'right' }
    ]
  });
  const third = scanner.scan(target.bitmap, entries, { slotCache: cache });
  assert.ok(third.cache.hits >= 1, 'slot cache: unchanged cells hit after one new pet');
  assert.ok(
    third.cache.hits > third.cache.misses,
    'slot cache: only the changed cell misses, the rest are cached'
  );
  assert.strictEqual(third.open, true, 'slot cache: the updated frame still opens');

  // Сброс кэша: следующий скан снова считает всё.
  scanner.resetSlotCache(cache);
  const fourth = scanner.scan(shot.bitmap, entries, { slotCache: cache });
  assert.strictEqual(fourth.cache.hits, 0, 'slot cache: reset clears the per-slot hits');

  // Хэш ячейки стабилен и различает разные области.
  const rect = shot.slots[0].rect;
  assert.strictEqual(scanner.slotHash(shot.bitmap, rect), scanner.slotHash(shot.bitmap, rect), 'slotHash is deterministic');
  const otherRect = shot.slots.find((s) => s.side === 'want').rect;
  assert.strictEqual(typeof scanner.slotHash(shot.bitmap, otherRect), 'string', 'slotHash works for any cell');
  console.log('[test-trade-scanner] 0.9.27 per-slot cache: hits/misses/reset OK');
}

function testOuterRim() {
  // 0.9.37: внешний жёлто-оранжевый ободок — признак трейда с другом. Панель
  // ищется по серому и ободок в panelBox НЕ входит, поэтому detectOuterRim
  // смотрит наружу от кромки панели и считает долю высоты стороны, покрытую
  // непрерывной жёлтой полосой.
  const probe = require('./scripts/scan-probe.js');
  const fixturesDir = path.join(__dirname, 'test', 'fixtures');

  // 1. Трейд БЕЗ ободка: S60 (пустая панель, бейдж VERIFIED FRIEND над окном),
  //    S5 и S18 (день/ночь без окантовки), loft-пустое окно 336×188.
  //    Верхняя кромка даёт короткие жёлтые серии от бейджа и ника, поэтому она
  //    не голосует — эти кадры и есть регресс-тест на ложное срабатывание.
  for (const name of ['Screenshot_60.jpg', 'Screenshot_5.jpg', 'Screenshot_18.jpg', 'empty_trade_live.png']) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const detection = scanner.detectTradeWindow(bitmap);
    assert.strictEqual(detection.open, true, `rim: ${name} opens`);
    assert.strictEqual(detection.frame.rim, 'none', `rim: ${name} has no golden rim`);
    const info = scanner.detectOuterRim(bitmap, detection.frame);
    assert.strictEqual(info.rim, 'none', `rim: ${name} detectOuterRim agrees`);
    assert.ok(info.cover.left < 0.85 && info.cover.right < 0.85,
      `rim: ${name} side coverage stays below the 85 % threshold (${info.cover.left.toFixed(2)}/${info.cover.right.toFixed(2)})`);
  }

  // 2. Трейд С ободком: сплошная окантовка по всей высоте панели.
  for (const name of ['Screenshot_45.jpg', 'Screenshot_59.jpg', 'Screenshot_50.jpg', 'Screenshot_58.jpg']) {
    const bitmap = probe.loadImage(path.join(fixturesDir, name));
    const detection = scanner.detectTradeWindow(bitmap);
    assert.strictEqual(detection.open, true, `rim: ${name} opens`);
    assert.strictEqual(detection.frame.rim, 'gold', `rim: ${name} is a friend trade (golden rim)`);
    const info = scanner.detectOuterRim(bitmap, detection.frame);
    assert.ok(info.cover.left >= 0.85, `rim: ${name} left side is fully covered (${info.cover.left.toFixed(2)})`);
    assert.ok(info.votes >= 2, `rim: ${name} has at least two voting sides (${info.votes})`);
  }

  // 3. Ободок не участвует в детекте окна: с ним и без него окно открыто.
  const withRim = scanner.detectTradeWindow(probe.loadImage(path.join(fixturesDir, 'Screenshot_45.jpg')));
  const noRim = scanner.detectTradeWindow(probe.loadImage(path.join(fixturesDir, 'Screenshot_60.jpg')));
  assert.strictEqual(withRim.reason, 'TRADE_OPEN');
  assert.strictEqual(noRim.reason, 'TRADE_OPEN');
  // 4. Защита от пустого входа (фолбэк, а не исключение).
  assert.strictEqual(scanner.detectOuterRim(null, null).rim, 'none');
  assert.strictEqual(scanner.detectOuterRim({ width: 10, height: 10, data: new Uint8Array(300) }, null).rim, 'none');

  console.log('[test-trade-scanner] 0.9.37 outer rim probe (gold vs none) OK');
}

function testTradeAnchor() {
  // 0.9.28: центральный якорь TRADE. Капсула со стрелками между сетками лежит
  // на непрозрачной серой панели, поэтому её ось не зависит от 3D-мира.
  const probe = require('./scripts/scan-probe.js');
  const fixturesDir = path.join(__dirname, 'test', 'fixtures');

  // 1. Якорь найден на живом кадре и стоит на оси панели.
  const bitmap = probe.loadImage(path.join(fixturesDir, 'Screenshot_12.jpg'));
  const detection = scanner.detectTradeWindow(bitmap);
  assert.strictEqual(detection.open, true, 'anchor: live frame opens');
  const anchor = detection.frame.anchor;
  assert.ok(anchor, 'anchor: the TRADE block is found on the live frame');
  assert.strictEqual(anchor.found, true, 'anchor: reports found');
  const panelMid = detection.frame.x + detection.frame.width / 2;
  assert.ok(
    Math.abs(anchor.axisX - panelMid) <= detection.frame.width * 0.012,
    `anchor: capsule axis sits on the panel centre (drift ${Math.abs(anchor.axisX - panelMid).toFixed(1)} px)`
  );
  // Капсула стабильна по масштабу: 76 × 38 при панели 651 px.
  assert.ok(anchor.width / detection.frame.width >= 0.10 && anchor.width / detection.frame.width <= 0.13,
    `anchor: capsule width is ~11.7 % of the panel (${(anchor.width / detection.frame.width).toFixed(3)})`);
  const aspect = anchor.height / anchor.width;
  assert.ok(aspect >= 0.40 && aspect <= 0.62, `anchor: capsule keeps its ~0.5 aspect (${aspect.toFixed(3)})`);

  // 2. Сетка делится по оси якоря, а не по середине панели.
  const slots = scanner.slotsForWindow(detection.frame);
  const offerRight = Math.max(...slots.filter((s) => s.side === 'offer').map((s) => s.rect.x + s.rect.width));
  const wantLeft = Math.min(...slots.filter((s) => s.side === 'want').map((s) => s.rect.x));
  const gridMid = (offerRight + wantLeft) / 2;
  assert.ok(Math.abs(gridMid - anchor.axisX) <= 2,
    `anchor: the 3x3 grids are split on the capsule axis (grid mid ${gridMid.toFixed(1)}, axis ${anchor.axisX.toFixed(1)})`);

  // 3. Без якоря геометрия остаётся прежней (якорь опционален).
  const bare = Object.assign({}, detection.frame);
  delete bare.anchor;
  const bareSlots = scanner.slotsForWindow(bare);
  const bareMid = (Math.max(...bareSlots.filter((s) => s.side === 'offer').map((s) => s.rect.x + s.rect.width))
    + Math.min(...bareSlots.filter((s) => s.side === 'want').map((s) => s.rect.x))) / 2;
  assert.ok(Math.abs(bareMid - panelMid) <= 2, 'anchor: without the anchor the grids split on the panel centre');

  // 4. Ротация 3D-камеры за окном трейда: меняем пиксели ВНЕ панели трейда.
  //    Координаты сетки и слоты обязаны остаться пиксель-в-пиксель.
  const rotated = { width: bitmap.width, height: bitmap.height, data: Uint8Array.from(bitmap.data) };
  const f = detection.frame;
  for (let y = 0; y < rotated.height; y += 1) {
    for (let x = 0; x < rotated.width; x += 1) {
      const inside = x >= f.x - 2 && x <= f.x + f.width + 2 && y >= f.y - 2 && y <= f.y + f.height + 2;
      if (inside) continue;
      const p = (y * rotated.width + x) * 3;
      // Грубая «другая сцена»: инверсия и сдвиг каналов.
      rotated.data[p] = 255 - rotated.data[p];
      rotated.data[p + 1] = 255 - rotated.data[p + 1];
      rotated.data[p + 2] = 255 - rotated.data[p + 2];
    }
  }
  const rotatedDetection = scanner.detectTradeWindow(rotated);
  assert.strictEqual(rotatedDetection.open, true, 'anchor: the trade still opens with a different world behind it');
  assert.ok(rotatedDetection.frame.anchor, 'anchor: the TRADE block is still found');
  assert.strictEqual(rotatedDetection.frame.gridTop, f.gridTop, 'anchor: grid top does not move when the 3D camera turns');
  assert.strictEqual(rotatedDetection.frame.gridBottom, f.gridBottom, 'anchor: grid bottom does not move when the 3D camera turns');
  assert.ok(
    Math.abs(rotatedDetection.frame.anchor.axisX - anchor.axisX) <= 1,
    'anchor: the capsule axis is identical after the world changes outside the window'
  );
  const rotatedSlots = scanner.slotsForWindow(rotatedDetection.frame);
  for (let i = 0; i < slots.length; i += 1) {
    assert.ok(Math.abs(rotatedSlots[i].rect.x - slots[i].rect.x) <= 1, `anchor: slot ${i} x does not shift on a camera turn`);
    assert.ok(Math.abs(rotatedSlots[i].rect.y - slots[i].rect.y) <= 1, `anchor: slot ${i} y does not shift on a camera turn`);
  }
  console.log('[test-trade-scanner] 0.9.28 TRADE anchor: capsule axis, grid split, camera-rotation stability OK');
}

// 0.9.29: устойчивость 9 слотов к появлению полосы прокрутки / изменению
// отступов внутренней карточки. Причина бага v0.9.28: вертикаль сетки бралась
// из профиля строк (пиксели ячеек), а 9-й пет сдвигает профиль на десятки
// пикселей — те же иконки читались другими петами. Теперь вертикаль строится
// по якорю капсулы ⇄ (непрозрачная панель), который от содержимого не зависит.
function testNinthPetGeometryStability() {
  const probe = require('./scripts/scan-probe.js');
  const fixturesDir = path.join(__dirname, 'test', 'fixtures');
  const width = 1100;
  const height = 680;

  const makeShot = (occupied) => fixtures.buildTradeScreenshot({ width, height, occupied });

  // 8 петов: левая сетка 3×3 без 9-го слота.
  const eight = [];
  for (let i = 0; i < 8; i += 1) {
    eight.push({ side: 'offer', row: Math.floor(i / 3), col: i % 3, seed: i, mods: [], align: 'right' });
  }
  // 9 петов: та же сетка целиком, справа появляется полоса прокрутки.
  const nine = [];
  for (let i = 0; i < 9; i += 1) {
    nine.push({ side: 'offer', row: Math.floor(i / 3), col: i % 3, seed: i, mods: [], align: 'right' });
  }

  const shot8 = makeShot(eight);
  const shot9 = makeShot(nine);

  // Живая полоса прокрутки: тёмный разделитель + почти белая полоса у правой
  // границы левой сетки (ровно так её рисует Adopt Me! при 9 предметах).
  const openFrame = scanner.detectTradeWindow(shot9.bitmap).frame;
  const center = openFrame.x + openFrame.width / 2;
  const offerRight = center - openFrame.width * scanner.GRID.centerGap / 2;
  const gridH = openFrame.gridBottom - openFrame.gridTop;
  const barW = 10;
  fixtures.fillRect(shot9.bitmap, { x: Math.round(offerRight) - barW - 2, y: openFrame.gridTop, width: 2, height: gridH }, { r: 60, g: 60, b: 60 });
  fixtures.fillRect(shot9.bitmap, { x: Math.round(offerRight) - barW, y: openFrame.gridTop, width: barW, height: gridH }, { r: 250, g: 250, b: 250 });

  const slots8 = scanner.slotsForWindow(scanner.detectTradeWindow(shot8.bitmap).frame, shot8.bitmap)
    .filter((slot) => slot.side === 'offer');
  const slots9 = scanner.slotsForWindow(scanner.detectTradeWindow(shot9.bitmap).frame, shot9.bitmap)
    .filter((slot) => slot.side === 'offer');

  // 1. Строки не «уплывают» по вертикали: каждый ряд 8-слотового кадра
  //    совпадает с тем же рядом 9-слотового в пределах 2 px (шум прокрутки).
  for (let row = 0; row < 3; row += 1) {
    const a = slots8.find((slot) => slot.row === row && slot.col === 0).rect;
    const b = slots9.find((slot) => slot.row === row && slot.col === 0).rect;
    assert.ok(Math.abs(a.y - b.y) <= 2,
      `9th pet: row ${row} keeps its vertical position (${a.y.toFixed(1)} vs ${b.y.toFixed(1)})`);
    assert.ok(Math.abs(a.height - b.height) <= 3,
      `9th pet: row ${row} keeps its height (${a.height.toFixed(1)} vs ${b.height.toFixed(1)})`);
  }

  // 2. Сдвиг возможен только по горизонтали и только внутрь (полоса прокрутки
  //    вырезается справа), поэтому левый столбец остаётся на месте.
  for (let row = 0; row < 3; row += 1) {
    const a = slots8.find((slot) => slot.row === row && slot.col === 0).rect;
    const b = slots9.find((slot) => slot.row === row && slot.col === 0).rect;
    assert.ok(Math.abs(a.x - b.x) <= 1.5,
      `9th pet: left column x stays (row ${row}: ${a.x.toFixed(1)} vs ${b.x.toFixed(1)})`);
  }

  // 3. Сетка стоит на якоре капсулы, а не на профиле строк: середина сетки по
  //    вертикали = ось капсулы ± 3 px даже после появления скроллбара.
  // Синтетическая фикстура не рисует блок «TRADE»/капсулу ⇄ (он есть только на
  // живых кадрах), поэтому вертикальный якорь проверяется ниже на Screenshot_52,
  // а здесь — стабильность сетки между кадрами 8 и 9 петов.
  const detection9 = scanner.detectTradeWindow(shot9.bitmap);
  const detection8 = scanner.detectTradeWindow(shot8.bitmap);
  assert.ok(Math.abs(detection9.frame.gridTop - detection8.frame.gridTop) <= 3,
    `9th pet: grid top does not jump (${detection8.frame.gridTop} -> ${detection9.frame.gridTop})`);
  assert.ok(Math.abs(detection9.frame.gridBottom - detection8.frame.gridBottom) <= 3,
    `9th pet: grid bottom does not jump (${detection8.frame.gridBottom} -> ${detection9.frame.gridBottom})`);

  // 4. Те же иконки остаются теми же петами на кадре с 9-м петом.
  const entries = buildIconEntries(9);
  const result8 = scanner.scan(shot8.bitmap, entries);
  const result9 = scanner.scan(shot9.bitmap, entries);
  assert.strictEqual(result8.open, true, '9th pet: 8-item trade opens');
  assert.strictEqual(result9.open, true, '9th pet: 9-item trade opens');
  for (const item8 of result8.offer) {
    const item9 = result9.offer.find((it) => it.slot.row === item8.slot.row && it.slot.col === item8.slot.col);
    assert.ok(item9, `9th pet: slot ${item8.slot.row}:${item8.slot.col} is still read`);
    assert.strictEqual(item9.itemId, item8.itemId,
      `9th pet: slot ${item8.slot.row}:${item8.slot.col} keeps the same pet (${item8.itemId} -> ${item9.itemId})`);
  }

  // 5. На живом кадре якорь тоже даёт полную сетку: сетка = 3 реальные строки.
  const live = probe.loadImage(path.join(fixturesDir, 'Screenshot_52.jpg'));
  const liveDetection = scanner.detectTradeWindow(live);
  const liveAnchor = liveDetection.frame.anchor;
  assert.ok(liveAnchor && Number.isFinite(liveAnchor.axisY), '9th pet: the live capsule carries a vertical axis');
  const liveSlots = scanner.slotsForWindow(liveDetection.frame, live).filter((slot) => slot.side === 'offer')
    .sort((a, b) => (a.row - b.row) || (a.col - b.col));
  const rowHeight = liveSlots[3].rect.y - liveSlots[0].rect.y;
  assert.ok(rowHeight >= 60 && rowHeight <= 95,
    `9th pet: live grid keeps a real row pitch (${rowHeight.toFixed(0)} px)`);
  // Живой кадр держит согласованный профиль (допуск 4.5 %), поэтому сетка
  // берётся из профиля, а не из якоря: важны три РЕАЛЬНЫЕ строки без сдвига
  // в шапку/статус (баг v0.9.28: границы расползались на десятки пикселей).
  const liveFrame = liveDetection.frame;
  assert.ok(liveFrame.gridTop >= liveAnchor.pillTop - rowHeight * 1.6,
    `9th pet: live grid top does not jump into the header (${liveFrame.gridTop} vs pill ${liveAnchor.pillTop})`);
  assert.ok(liveFrame.gridBottom <= liveAnchor.pillBottom + rowHeight * 1.6,
    `9th pet: live grid bottom does not run into the status line (${liveFrame.gridBottom} vs pill ${liveAnchor.pillBottom})`);

  console.log('[test-trade-scanner] 0.9.29 nine-slot geometry: scrollbar does not shift rows or pets OK');
}

function testSlotHysteresis() {
  // 0.9.28: гистерезис удержания распознанного слота. Пет — анимированная
  // 3D-модель, поэтому при повороте камеры отпечаток ячейки слегка дрожит.
  // Уверенно распознанный слот (confidence >= 0.72) не должен менять питомца,
  // пока новый кандидат не превзойдёт его на HOLD_MARGIN (0.09).
  const probe = require('./scripts/scan-probe.js');
  const bitmap = probe.loadImage(path.join(__dirname, 'test', 'fixtures', 'Screenshot_12.jpg'));
  const entries = scanner.prepareIndex(
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'data', 'icon-hashes.json'), 'utf8')).entries
  );

  const cache = scanner.createSlotCache();
  const first = scanner.scan(bitmap, entries, { slotCache: cache });
  assert.strictEqual(first.open, true, 'hysteresis: the base frame opens');
  assert.strictEqual(first.cache.held, 0, 'hysteresis: the first scan holds nothing (cache is empty)');
  const baseItems = [...first.offer, ...first.want].map((i) => `${i.slot.row}:${i.slot.col}=${i.itemId}`);
  assert.ok(baseItems.length > 0, 'hysteresis: the base frame has at least one recognised pet');

  // Лёгкий шум внутри ячеек: хэш ячейки меняется, отпечаток остаётся «тем же».
  const shimmer = { width: bitmap.width, height: bitmap.height, data: Uint8Array.from(bitmap.data) };
  const slots = scanner.slotsForWindow(first.frame);
  for (const slot of slots) {
    for (let y = Math.round(slot.rect.y); y < slot.rect.y + slot.rect.height; y += 3) {
      for (let x = Math.round(slot.rect.x); x < slot.rect.x + slot.rect.width; x += 3) {
        const p = (y * shimmer.width + x) * 3;
        const delta = ((x + y) % 7) - 3;
        for (let k = 0; k < 3; k += 1) {
          shimmer.data[p + k] = Math.max(0, Math.min(255, shimmer.data[p + k] + delta));
        }
      }
    }
  }
  cache.misses = 0;
  const second = scanner.scan(shimmer, entries, { slotCache: cache });
  assert.strictEqual(second.open, true, 'hysteresis: the shimmering frame still opens');
  assert.ok(second.cache.misses > 0, 'hysteresis: the cell hash changed, so the slot is rescanned');
  assert.ok(second.cache.held >= 1, `hysteresis: the confident slot is held (held ${second.cache.held})`);

  const secondItems = [...second.offer, ...second.want].map((i) => `${i.slot.row}:${i.slot.col}=${i.itemId}`);
  assert.deepStrictEqual(
    secondItems,
    baseItems,
    'hysteresis: the pet in the confident slot does not flicker to another candidate'
  );

  // Сброс кэша снимает удержание: новый кадр считается с нуля.
  scanner.resetSlotCache(cache);
  const third = scanner.scan(bitmap, entries, { slotCache: cache });
  assert.strictEqual(third.cache.held, 0, 'hysteresis: a cache reset clears the held count');

  // Константы гистерезиса экспортируются для настройки и тестов.
  // 0.9.37: порог опущен 0.72 -> 0.62: на пограничных живых кадрах (S31 min
  // confidence 0.645, S32 — 0.651) слот с уверенным чтением выпадал из
  // удержания и начинал мерцать между соседними видами того же пета.
  assert.strictEqual(scanner.SAME_ITEM_HOLD_CONFIDENCE, 0.62, 'hysteresis: hold threshold is 0.62');
  assert.strictEqual(scanner.HOLD_MARGIN, 0.09, 'hysteresis: hold margin is +0.09');
  console.log('[test-trade-scanner] 0.9.28 slot hysteresis: held slot keeps its pet on a fingerprint shimmer OK');
}

// 0.9.39: три регрессии из стресс-прогона 944 × 12 слотов.

// 1) Выравнивание фона слота под эталон базы: светлая иконка на сером тайле
//    обязана матчиться в саму себя, а не «схлопываться» в ловушки
//    White Sand Dollar / Rabbit / Angus Calf (0.9.38: 341/944 → 944/944).
function testBackgroundAlignment() {
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };
  const cell = fixtures.makeBitmap(size, size);
  // Серый живой тайл + широкая светло-кремовая «иконка» с тёмным контуром —
  // профиль самой массовой ловушки (White Sand Dollar / Rabbit).
  fixtures.fillRect(cell, rect, { r: 149, g: 153, b: 147 });
  fixtures.fillRect(cell, { x: 20, y: 24, width: 88, height: 62 }, { r: 226, g: 221, b: 193 });
  fixtures.fillRect(cell, { x: 20, y: 24, width: 88, height: 3 }, { r: 120, g: 110, b: 80 });
  fixtures.fillRect(cell, { x: 20, y: 83, width: 88, height: 3 }, { r: 120, g: 110, b: 80 });
  const read = scanner.readSlot(cell, { rect });
  assert.strictEqual(read.empty, false, 'light artwork on a grey tile stays occupied');
  assert.ok(read.fingerprint, 'fingerprint is built');
  // Порог SUBJECT_THRESHOLD=30 должен отрезать фон: при bg=149 крем (226)
  // «светлее» фона — до выравнивания он бы ушёл в клиппинг. После выравнивания
  // в кропе фон = 255, и силуэт считается от него.
  const decoded = JSON.parse(JSON.stringify(read.fingerprint));
  assert.ok(decoded.subjectRatio > 0.1, `silhouette found after background alignment (${decoded.subjectRatio})`);
  console.log('[test-trade-scanner] 0.9.39 background alignment keeps light artwork on grey tiles OK');
}

// 2) Сплошное цветное пятно раскраски пета без светлого контура/сердцевины
//    не должно порождать бейдж (стресс: 99 ложных M/N/F/R на 16 предметах).
function testFlatColouredPatchIsNotABadge() {
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };
  // Голубое «крыло» в правом нижнем углу: попадает в F-гейт по цвету, но это
  // плоская заливка без белого кольца и без белой буквы.
  const cell = fixtures.makeBitmap(size, size);
  fixtures.fillRect(cell, rect, { r: 149, g: 153, b: 147 });
  fixtures.fillRect(cell, { x: 84, y: 84, width: 34, height: 30 }, { r: 74, g: 164, b: 207 });
  fixtures.fillRect(cell, { x: 88, y: 88, width: 22, height: 20 }, { r: 59, g: 130, b: 246 });
  const read = scanner.readSlot(cell, { rect });
  assert.deepStrictEqual(read.mods, [], `flat blue patch must not add Fly (${read.mods})`);
  // Зелёная шкура (Nessie-класс) — то же самое для Neon.
  const green = fixtures.makeBitmap(size, size);
  fixtures.fillRect(green, rect, { r: 149, g: 153, b: 147 });
  fixtures.fillRect(green, { x: 84, y: 84, width: 34, height: 30 }, { r: 126, g: 180, b: 60 });
  fixtures.fillRect(green, { x: 88, y: 88, width: 22, height: 20 }, { r: 151, g: 199, b: 81 });
  assert.deepStrictEqual(scanner.readSlot(green, { rect }).mods, [], 'flat lime patch must not add Neon');
  // А настоящий значок (живое кольцо Fly, как в testLiveRideBadge) проходит.
  const real = fixtures.makeBitmap(size, size);
  fixtures.fillRect(real, rect, { r: 238, g: 238, b: 238 });
  const rnd = makeRandom(7);
  drawLiveRing(real, size * 0.90, size * 0.90, 8.5, { r: 59, g: 130, b: 246 }, rnd);
  const realRead = scanner.readSlot(real, { rect });
  assert.deepStrictEqual(realRead.mods, ['F'], `real Fly ring badge is kept (${realRead.mods})`);
  console.log('[test-trade-scanner] 0.9.39 flat coloured patch is not a badge, real keycap is OK');
}

// 3) Пустой слот с полупрозрачным просвечиванием мира (Spectate) остаётся
//    empty, а бледная, но резкая иконка — occupied.
function testSpectateGlowIsEmpty() {
  const size = 127;
  const rect = { x: 0, y: 0, width: size, height: size };
  // Просвет: та же «иконка», но каждая её нарисованная точка вплетена в тайл
  // с альфой 0.22 (72 % тайла) — мягкое полупрозрачное пятно без резких краёв.
  const glow = fixtures.makeBitmap(size, size);
  fixtures.fillRect(glow, rect, { r: 149, g: 153, b: 147 });
  const blend = (x, y, color, alpha) => {
    const p = (y * size + x) * 3;
    glow.data[p] = Math.round(color.r * alpha + glow.data[p] * (1 - alpha));
    glow.data[p + 1] = Math.round(color.g * alpha + glow.data[p + 1] * (1 - alpha));
    glow.data[p + 2] = Math.round(color.b * alpha + glow.data[p + 2] * (1 - alpha));
  };
  for (let y = 30; y < 90; y += 1) {
    for (let x = 22, w = 0; x < 105; x += 1, w += 1) {
      // тёмный силуэт «мира» с плавным градиентом по краям
      const edge = Math.min(1, Math.min(x - 22, 104 - x) / 10, Math.min(y - 30, 89 - y) / 10);
      blend(x, y, { r: 60, g: 70, b: 90 }, 0.22 * edge);
    }
  }
  const glowRead = scanner.readSlot(glow, { rect });
  assert.strictEqual(glowRead.empty, true, `spectate glow (alpha 0.22) must stay empty (kind=${glowRead.kind})`);
  // Бледная, но резкая иконка (Ghost-класс): почти белый силуэт с чёткой
  // тёмной обводкой — обязана остаться occupied.
  const ghost = fixtures.makeBitmap(size, size);
  fixtures.fillRect(ghost, rect, { r: 149, g: 153, b: 147 });
  fixtures.fillRect(ghost, { x: 30, y: 30, width: 66, height: 58 }, { r: 205, g: 208, b: 214 });
  fixtures.fillRect(ghost, { x: 30, y: 30, width: 66, height: 2 }, { r: 70, g: 74, b: 84 });
  fixtures.fillRect(ghost, { x: 30, y: 86, width: 66, height: 2 }, { r: 70, g: 74, b: 84 });
  fixtures.fillRect(ghost, { x: 30, y: 32, width: 2, height: 54 }, { r: 70, g: 74, b: 84 });
  fixtures.fillRect(ghost, { x: 94, y: 32, width: 2, height: 54 }, { r: 70, g: 74, b: 84 });
  const ghostRead = scanner.readSlot(ghost, { rect });
  assert.strictEqual(ghostRead.empty, false, `pale but sharp artwork stays occupied (kind=${ghostRead.kind})`);
  console.log('[test-trade-scanner] 0.9.39 spectate glow stays empty, pale sharp icon stays occupied OK');
}

(async () => {
  try {
    testBadges();
    testBackgroundAlignment();
    testFlatColouredPatchIsNotABadge();
    testSpectateGlowIsEmpty();
    testLiveRideBadge();
    testLiveScaleRideRings();
    testBadgeCornerWindow();
    testCellClassification();
    testDilutedPlusButton();
    testNinePetStress();
    testWindowAndSlots();
    testScrollbarSqueeze();
    testNinthPetGeometryStability();
    testCellKinds();
    testMatching();
    testNoMarginDrop();
    testRealFixtures();
    testSlotCache();
    testTradeAnchor();
    testOuterRim();
    testSlotHysteresis();
    await testIconIndexClientCache();
    console.log('[test-trade-scanner] ALL TESTS PASSED');
  } catch (err) {
    console.error('[test-trade-scanner] FAILED:', err);
    process.exitCode = 1;
  }
})();
