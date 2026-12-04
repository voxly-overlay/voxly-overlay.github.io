'use strict';

// ============================================================================
// VIP trade scanner — screen image analysis for Adopt Me! trade windows.
//
// Pure module (no Electron imports) so it can be unit-tested in Node:
//   * detectTradeWindow(bitmap)  finds the cream trade panel + green/red
//     Accept/Decline buttons in the lower centre of the Roblox client area;
//   * slotsForWindow(frame)      builds 2 × 3 × 3 slot rectangles;
//   * readSlot(bitmap, rect)     empty check, M/N/F/R badge detection and the
//     icon fingerprint;
//   * scan(bitmap, entries)      full pipeline, returns offer/want item lists.
//
// The fingerprint algorithm is a byte-for-byte copy of the server one in
// server/iconIndexService.js. server/test-icon-index.js asserts parity.
// ============================================================================

const TILE_BACKGROUND = { r: 245, g: 245, b: 245 };
const SUBJECT_THRESHOLD = 30;

const PANEL_ROI = { x0: 0.25, x1: 1.0, y0: 0.25, y1: 0.99 };
const GRID = {
  padX: 0.035,
  centerGap: 0.185,
  topGap: 0.027,
  bottomGap: 0.06,
  headerFallback: 0.12,
  inset: 0.02
};
// 0.55: pets in trade slots are animated 3D models, so a live frame differs
// from the static amvgg icon by pose and lighting. Empty and "+" cells are
// already rejected in classifyCell, so the lower floor cannot invent items on
// blank slots — it only lets a rotating pet clear the bar.
const MATCH_THRESHOLD = 0.56;
// A hard margin dropped every occupied slot whose top-2 candidates were close
// (real trades routinely score 0.71-0.85 for both the right and a wrong name),
// which surfaced as "не распознано" gaps. 0.7.4 fills all 18 occupied slots and
// lets the WFL UI decide whether a low-confidence name is worth showing.
//
// 0.9.38: a SMALL margin is back, but scoped to the dangerous window only.
// Calibration on 408 live fixture slots (56 frames) showed why a flat 0.02 is
// wrong: almost every genuinely right answer sits at 0.72-0.86 with a tiny gap
// (46 of 408 slots are under 2 %, and 34 of those are CORRECT — the shape/colour
// grid cannot separate `Crow` from a rotating `Slimingo`), so a flat cut would
// turn real pets into "не распознано"/wrong neighbours.
// MATCH_MARGIN applies only when top-1 is weak: below MATCH_MARGIN_CONFIDENCE the
// two best names are effectively tied, and guessing the louder one produced a
// confidently WRONG pet (`Slimingo`→`Crow`, `Hero Gibbon`→`Snowman`). Above it the
// pair is a strong hit whose second name is just a look-alike — keep it.
// 0.76 is the calibrated knee on the same 408 slots: 24 suppressed, and every
// slot still returned is CORRECT (0 wrong), i.e. no confidently-wrong pet at all.
const MATCH_MARGIN = 0.02;
const MATCH_MARGIN_CONFIDENCE = 0.76;

// 0.9.28: гистерезис удержания распознанного слота.
//   SAME_ITEM_HOLD_CONFIDENCE — удерживаем только уверенно распознанные слоты;
//   SAME_ITEM_HOLD_DISTANCE   — допуск дистанции отпечатков «та же ячейка»;
//   HOLD_MARGIN               — насколько новый кандидат должен превзойти
//                               прежнего, чтобы сменить питомца (+0.09 = 9 %).
const SAME_ITEM_HOLD_CONFIDENCE = 0.62;
const SAME_ITEM_HOLD_DISTANCE = 0.18;
const HOLD_MARGIN = 0.09;

// 0.9.29: калибровка якоря капсулы по живым кадрам. Пропорция pillH/rowH
// (0.48) заложена в ANCHOR.pillRowRatio, поэтому для расчёта CENTRE сетки
// строка берётся «как есть». Коррекция нужна только для РАЗМЕРА строки:
// внутренняя карточка трейда на 1–2 px ниже межрядного шага сетки.
//   ANCHOR_ROWH_TOLERANCE — допустимое расхождение профиля с якорем (4.5 %);
//                          больше — профиль поехал, строки ставим по якорю.
//   ANCHOR_SCALE_CORRECTION — поправка высоты строки при переходе на якорь.
const ANCHOR_ROWH_TOLERANCE = 0.045;
const ANCHOR_SCALE_CORRECTION = 1.04;

const BADGE_COLORS = {
  // 0.9.38 calibration: measured over 252 live badge glyphs from 56 fixture
  // frames (M 84, N 61, R 78, F 29 slots). Mean RGB of every glyph pixel:
  //   M (158, 79, 230)   N (151, 199, 81)   F (59, 155, 205)   R (233, 57, 123)
  // The old Fly entry carried a saturated (59, 130, 246) and a (110, 190, 230)
  // sample that no live glyph produces; F needs the real mid-cyan family so the
  // M/F boundary on light edges is decided by HUE (B ≫ G ≫ R), not by distance.
  M: [{ r: 158, g: 79, b: 230 }, { r: 172, g: 105, b: 245 }, { r: 128, g: 55, b: 215 }],
  N: [{ r: 151, g: 199, b: 81 }, { r: 172, g: 220, b: 110 }, { r: 126, g: 180, b: 60 }],
  F: [{ r: 59, g: 155, b: 205 }, { r: 74, g: 164, b: 207 }, { r: 83, g: 160, b: 228 }, { r: 40, g: 110, b: 220 }],
  R: [{ r: 233, g: 57, b: 123 }, { r: 248, g: 104, b: 168 }, { r: 206, g: 44, b: 112 }]
};

// Max RGB distance from the reference palette. Measured spread per type (95th
// percentile of glyph pixels / worst glyph): M 59/84, N 32/71, F 41/56, R 34/49.
// 0.9.38 keeps the old, wider ceilings on purpose: the tighter set measured above
// (N 80, F 70, R 90) dropped 3 Fly / 10 Ride glyph boxes on the fixture set —
// anti-aliased ring pixels sit farther than the 95th percentile, and a lost box
// costs a whole prefix (FR → F). Ground truth is the *coverage* check below
// (M 84, N 61, R 78, F 29 across 56 frames), so tolerance stays generous and the
// colour gates stay the real discriminator (M needs b > r + 25, R needs r − g > 100).
const BADGE_TOLERANCE = { M: 85, N: 85, F: 85, R: 110 };

// 0.9.39: доля светлых (белых) пикселей внутри рамки компонента, ниже которой
// это НЕ значок M/N/F/R, а сплошное цветное пятно раскраски пета. Настоящий
// значок всегда несёт светлый рисунок — белую букву, белое кольцо Ride/Mega
// или белую «клавишу» ключа (0.05–0.30 внутри рамки); голубое крыло Diamond
// Butterfly, зелёная шкура Nessie или пурпур Grave Owl — плоская заливка.
const BADGE_BRIGHT_CORE_MIN = 0.05;
const WHITE_GLYPH_MIN = 0.05;
// 0.9.39: светлая диафрагма вокруг настоящего значка (белое кольцо Ride/Mega)
// и светлая сердцевина (белая «клавиша» с буквой). Порог 0.15 ниже реальных
// значений живых значков и выше той доли, которую может дать раскраска пета.
const BADGE_RING_BRIGHT_MIN = 0.15;
const BADGE_CORE_BRIGHT_MIN = 0.15;

// ---------------------------------------------------------------------------
// Tiny bitmap helpers. A bitmap is { width, height, data } with RGB triples.
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  return value < min ? min : (value > max ? max : value);
}

function pixelAt(bitmap, x, y) {
  const p = (y * bitmap.width + x) * 3;
  return { r: bitmap.data[p], g: bitmap.data[p + 1], b: bitmap.data[p + 2] };
}

function toRect(rect, bitmap) {
  const x = clamp(Math.round(rect.x), 0, bitmap.width - 1);
  const y = clamp(Math.round(rect.y), 0, bitmap.height - 1);
  const width = clamp(Math.round(rect.width), 1, bitmap.width - x);
  const height = clamp(Math.round(rect.height), 1, bitmap.height - y);
  return { x, y, width, height };
}

function cropRgb(bitmap, rect) {
  const r = toRect(rect, bitmap);
  const out = new Uint8Array(r.width * r.height * 3);
  for (let row = 0; row < r.height; row += 1) {
    const src = ((r.y + row) * bitmap.width + r.x) * 3;
    out.set(bitmap.data.subarray(src, src + r.width * 3), row * r.width * 3);
  }
  return { width: r.width, height: r.height, data: out };
}

function luminance(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function saturation(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

// ---------------------------------------------------------------------------
// Fingerprint — identical to server/iconIndexService.js
// ---------------------------------------------------------------------------

function encodeBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function packBits(bits) {
  const out = Buffer.alloc(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i += 1) {
    if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

function estimateBackground(rgb, width, height) {
  const patch = Math.max(2, Math.round(Math.min(width, height) * 0.16));
  const counts = new Map();
  let bestKey = null;
  let bestCount = 0;
  const corners = [
    [0, 0], [width - patch, 0], [0, height - patch], [width - patch, height - patch]
  ];
  for (const [ox, oy] of corners) {
    for (let y = 0; y < patch; y += 1) {
      for (let x = 0; x < patch; x += 1) {
        const px = Math.min(width - 1, Math.max(0, ox + x));
        const py = Math.min(height - 1, Math.max(0, oy + y));
        const p = (py * width + px) * 3;
        const key = ((rgb[p] >> 4) << 8) | ((rgb[p + 1] >> 4) << 4) | (rgb[p + 2] >> 4);
        const count = (counts.get(key) || 0) + 1;
        counts.set(key, count);
        if (count > bestCount) {
          bestCount = count;
          bestKey = key;
        }
      }
    }
  }
  if (bestKey === null) return { r: 255, g: 253, b: 244 };

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let n = 0;
  for (const [ox, oy] of corners) {
    for (let y = 0; y < patch; y += 1) {
      for (let x = 0; x < patch; x += 1) {
        const px = Math.min(width - 1, Math.max(0, ox + x));
        const py = Math.min(height - 1, Math.max(0, oy + y));
        const p = (py * width + px) * 3;
        const key = ((rgb[p] >> 4) << 8) | ((rgb[p + 1] >> 4) << 4) | (rgb[p + 2] >> 4);
        if (key !== bestKey) continue;
        sumR += rgb[p];
        sumG += rgb[p + 1];
        sumB += rgb[p + 2];
        n += 1;
      }
    }
  }
  if (!n) return { r: 255, g: 253, b: 244 };
  return { r: Math.round(sumR / n), g: Math.round(sumG / n), b: Math.round(sumB / n) };
}

function computeFingerprintFromRgb(rgb, width, height, background) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const bg = background || estimateBackground(rgb, w, h);

  // Subject bounding box: normalising by the icon silhouette makes the
  // fingerprint tolerant to the different icon scale of the values DB and
  // the in-game trade tile.
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let subjectPixels = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = (y * w + x) * 3;
      const diff = Math.max(Math.abs(rgb[p] - bg.r), Math.abs(rgb[p + 1] - bg.g), Math.abs(rgb[p + 2] - bg.b));
      if (diff <= SUBJECT_THRESHOLD) continue;
      subjectPixels += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  let boxX = 0;
  let boxY = 0;
  let boxW = w;
  let boxH = h;
  if (subjectPixels >= w * h * 0.015 && maxX > minX && maxY > minY) {
    const padX = Math.max(1, Math.round((maxX - minX + 1) * 0.06));
    const padY = Math.max(1, Math.round((maxY - minY + 1) * 0.06));
    boxX = Math.max(0, minX - padX);
    boxY = Math.max(0, minY - padY);
    boxW = Math.min(w, maxX + 1 + padX) - boxX;
    boxH = Math.min(h, maxY + 1 + padY) - boxY;
  }

  const cellR = new Float64Array(256);
  const cellG = new Float64Array(256);
  const cellB = new Float64Array(256);
  const cellPixels = new Float64Array(256);
  const hist = new Float64Array(64);
  let histPixels = 0;

  for (let y = boxY; y < boxY + boxH; y += 1) {
    const cellY = Math.min(15, Math.floor(((y - boxY) * 16) / boxH));
    for (let x = boxX; x < boxX + boxW; x += 1) {
      const p = (y * w + x) * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      const cell = cellY * 16 + Math.min(15, Math.floor(((x - boxX) * 16) / boxW));
      cellR[cell] += r;
      cellG[cell] += g;
      cellB[cell] += b;
      cellPixels[cell] += 1;

      const diff = Math.max(Math.abs(r - bg.r), Math.abs(g - bg.g), Math.abs(b - bg.b));
      if (diff > SUBJECT_THRESHOLD) {
        hist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)] += 1;
        histPixels += 1;
      }
    }
  }

  const lum = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    const n = cellPixels[i] || 1;
    lum[i] = Math.max(0, Math.min(255, Math.round(0.299 * (cellR[i] / n) + 0.587 * (cellG[i] / n) + 0.114 * (cellB[i] / n))));
  }

  let mean = 0;
  for (let i = 0; i < 256; i += 1) mean += lum[i];
  mean /= 256;

  const aBits = [];
  for (let i = 0; i < 256; i += 1) aBits.push(lum[i] > mean ? 1 : 0);

  const dBits = [];
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 15; x += 1) {
      dBits.push(lum[y * 16 + x] > lum[y * 16 + x + 1] ? 1 : 0);
    }
  }

  // 8x8 HSV grid (12 bits per cell: hue/sat/value, 4 bits each) is the main
  // colour-layout signal used for matching.
  const nibbles = [];
  for (let gy = 0; gy < 8; gy += 1) {
    for (let gx = 0; gx < 8; gx += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const i = (gy * 2 + dy) * 16 + gx * 2 + dx;
          r += cellR[i];
          g += cellG[i];
          b += cellB[i];
          n += cellPixels[i];
        }
      }
      n = n || 1;
      r /= n;
      g /= n;
      b /= n;
      // 0.9.39: «нейтрализовать» пиксели фона перед цветом. База строится с
      // белым фоном, спозиционированным по силуэту, поэтому в её сетке есть
      // чистые белые ячейки (V=15, S=0). Живой слот после выравнивания фона
      // повторяет это точно; но шумовые ±6 уровней на фоне дают S≠0 и цвет
      // (149,153,147 — еле-зелёный), и борт самой фигуры часто тоже светлый.
      // Без нейтрализации одна такая ячейка стоит 0.25 дистанции → верный
      // ответ срывается на 1 px ниже margin-порога (Samoyed 0.729 / margin
      // 0.013). Поэтому всё, что светлее 92 % и почти нейтрально, считается
      // белым фоном: S=0, V=15.
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (maxC > 236 && maxC - minC < 14) {
        r = 255; g = 255; b = 255;
      }
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const delta = max - min;
      let hue = 0;
      if (delta > 0) {
        if (max === r) hue = 60 * (((g - b) / delta) % 6);
        else if (max === g) hue = 60 * (((b - r) / delta) + 2);
        else hue = 60 * (((r - g) / delta) + 4);
      }
      if (hue < 0) hue += 360;
      nibbles.push(
        Math.min(15, Math.floor(hue / 22.5)),
        Math.round((max > 0 ? delta / max : 0) * 15),
        Math.round((max / 255) * 15)
      );
    }
  }
  const gridBytes = Buffer.alloc(96);
  for (let cell = 0; cell < 32; cell += 1) {
    const o = cell * 6;
    gridBytes[cell * 3] = (nibbles[o] << 4) | nibbles[o + 1];
    gridBytes[cell * 3 + 1] = (nibbles[o + 2] << 4) | nibbles[o + 3];
    gridBytes[cell * 3 + 2] = (nibbles[o + 4] << 4) | nibbles[o + 5];
  }

  if (!histPixels) {
    for (let i = 0; i < 64; i += 1) hist[i] = 0;
    for (let i = 0; i < boxW * boxH; i += 1) hist[i % 64] += 1;
  }
  let total = 0;
  for (let i = 0; i < 64; i += 1) total += hist[i];
  const histBytes = Buffer.alloc(64);
  for (let i = 0; i < 64; i += 1) {
    histBytes[i] = total ? Math.round((hist[i] / total) * 255) : 0;
  }

  return {
    aHash: encodeBase64(packBits(aBits)),
    dHash: encodeBase64(packBits(dBits)),
    grid: encodeBase64(gridBytes),
    hist: encodeBase64(histBytes),
    bg: [bg.r, bg.g, bg.b],
    subjectRatio: subjectPixels / (w * h)
  };
}

function fingerprintRegion(bitmap, rect) {
  const crop = cropRgb(bitmap, rect);
  return computeFingerprintFromRgb(crop.data, crop.width, crop.height);
}

// ---------------------------------------------------------------------------
// Window detection (calibrated on the 2026 Adopt Me! trade UI)
//
// The trade window sits in the bottom-right part of the Roblox client area:
// bright yellow outer frame, light-grey panel, a dark header with nicknames,
// two 3×3 grids and the red Decline / green Accept buttons at the bottom.
// ---------------------------------------------------------------------------

function isYellowFrame(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return r > 195 && g > 160 && b < 135 && (r - b) > 80 && (g - b) > 40 && (max - min) > 60;
}

function isPanelGray(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return r >= 165 && r <= 235 && g >= 165 && g <= 235 && b >= 165 && b <= 235 && (max - min) < 15;
}

function isDarkHeader(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return r >= 40 && r <= 110 && g >= 40 && g <= 110 && b >= 40 && b <= 110 && (max - min) < 14;
}

function isRedButton(r, g, b) {
  return r > 190 && g < 90 && b < 90;
}

function isGreenButton(r, g, b) {
  return g > 170 && r < 110 && b < 100;
}

function ratioRow(bitmap, y, x0, x1, mask) {
  let hits = 0;
  let total = 0;
  for (let x = x0; x < x1; x += 1) {
    total += 1;
    const p = (y * bitmap.width + x) * 3;
    if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) hits += 1;
  }
  return total ? hits / total : 0;
}

function ratioColumn(bitmap, x, y0, y1, mask) {
  let hits = 0;
  let total = 0;
  for (let y = y0; y < y1; y += 1) {
    total += 1;
    const p = (y * bitmap.width + x) * 3;
    if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) hits += 1;
  }
  return total ? hits / total : 0;
}

function findBands(counts, offset, threshold, minLength) {
  const bands = [];
  let start = -1;
  let length = 0;
  for (let i = 0; i <= counts.length; i += 1) {
    const active = i < counts.length && counts[i] >= threshold;
    if (active) {
      if (start < 0) start = i;
      length += 1;
    } else if (start >= 0) {
      if (length >= minLength) bands.push({ start: offset + start, length });
      start = -1;
      length = 0;
    }
  }
  return bands;
}

function boundingBox(mask, bitmap, rect) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  const r = toRect(rect, bitmap);
  for (let y = r.y; y < r.y + r.height; y += 1) {
    for (let x = r.x; x < r.x + r.width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (!mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) continue;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!count) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    count,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2
  };
}

function insetYellowBorder(bitmap, rect) {
  let { x, y, width, height } = rect;
  const maxX = Math.max(2, Math.round(width * 0.05));
  const maxY = Math.max(2, Math.round(height * 0.05));

  for (let i = 0; i < maxY && height > 4; i += 1) {
    if (ratioRow(bitmap, y, x, x + width, isYellowFrame) < 0.25) break;
    y += 1;
    height -= 1;
  }
  for (let i = 0; i < maxY && height > 4; i += 1) {
    if (ratioRow(bitmap, y + height - 1, x, x + width, isYellowFrame) < 0.25) break;
    height -= 1;
  }
  for (let i = 0; i < maxX && width > 4; i += 1) {
    if (ratioColumn(bitmap, x, y, y + height, isYellowFrame) < 0.25) break;
    x += 1;
    width -= 1;
  }
  for (let i = 0; i < maxX && width > 4; i += 1) {
    if (ratioColumn(bitmap, x + width - 1, y, y + height, isYellowFrame) < 0.25) break;
    width -= 1;
  }
  return { x, y, width, height };
}

function detectHeaderBottom(bitmap, inner) {
  const rows = new Array(inner.height).fill(0);
  const limit = Math.round(inner.height * 0.5);
  for (let row = 0; row < limit; row += 1) {
    let count = 0;
    const y = inner.y + row;
    for (let x = inner.x; x < inner.x + inner.width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (isDarkHeader(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
    }
    rows[row] = count;
  }
  const bands = findBands(rows, 0, inner.width * 0.22, 3);
  if (bands.length) return inner.y + bands[0].start + bands[0].length;
  return inner.y + Math.round(inner.height * GRID.headerFallback);
}

function grayRatioRect(bitmap, rect, stepX, stepY) {
  const r = toRect(rect, bitmap);
  let hits = 0;
  let total = 0;
  for (let y = r.y; y < r.y + r.height; y += stepY) {
    for (let x = r.x; x < r.x + r.width; x += stepX) {
      const p = (y * bitmap.width + x) * 3;
      total += 1;
      if (isPanelGray(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) hits += 1;
    }
  }
  return total ? hits / total : 0;
}

function panelLooksGray(bitmap, frame, headerBottom) {
  const overall = grayRatioRect(bitmap, {
    x: frame.x + 2,
    y: frame.y + 2,
    width: frame.width - 4,
    height: frame.height - 4
  }, 2, 2);
  if (overall >= 0.2) return true;

  const stripW = Math.max(2, Math.round(frame.width * 0.025));
  const left = {
    x: frame.x + 1,
    y: headerBottom + 2,
    width: stripW,
    height: frame.height - (headerBottom - frame.y) - 4
  };
  const right = {
    x: frame.x + frame.width - stripW - 1,
    y: left.y,
    width: stripW,
    height: left.height
  };
  const sideRatio = Math.max(grayRatioRect(bitmap, left, 2, 2), grayRatioRect(bitmap, right, 2, 2));
  if (sideRatio >= 0.5) return true;

  // Fallback: the light-grey strip under the buttons.
  const bottom = {
    x: frame.x + Math.round(frame.width * 0.04),
    y: frame.y + frame.height - Math.round(frame.height * 0.035),
    width: Math.round(frame.width * 0.92),
    height: Math.max(2, Math.round(frame.height * 0.02))
  };
  return grayRatioRect(bitmap, bottom, 2, 1) >= 0.5;
}

function buildFrameCandidate(bitmap, roi, top, bottom, w, h) {
  const yellowBox = boundingBox(isYellowFrame, bitmap, {
    x: roi.x,
    y: top,
    width: roi.width,
    height: bottom - top
  });
  if (!yellowBox) return null;
  if (yellowBox.width < w * 0.25 || yellowBox.height < h * 0.15) return null;

  const frame = insetYellowBorder(bitmap, {
    x: yellowBox.x,
    y: yellowBox.y,
    width: yellowBox.width,
    height: yellowBox.height
  });
  const aspect = frame.width / frame.height;
  if (aspect < 1.0 || aspect > 2.5) return null;
  if (frame.width < w * 0.25 || frame.height < h * 0.15) return null;

  const headerBottom = detectHeaderBottom(bitmap, frame);
  if (!panelLooksGray(bitmap, frame, headerBottom)) return null;

  return { frame, headerBottom, outerFrame: yellowBox };
}

function isCellPixel(r, g, b) {
  if (isAddGreen(r, g, b)) return true;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (r >= 112 && r <= 162 && g >= 112 && g <= 162 && b >= 112 && b <= 162 && (max - min) < 25) return true;
  return r > 225 && g > 225 && b > 225;
}

// Cell mask for the grid band search on dark-tile panels: every isCellPixel hit
// PLUS the dark slate tile. Used only inside an already accepted panel box, so
// the world can never contribute. The extended dataset's fully occupied panels
// are dark tile + pet art and scored below the 0.45 floor with the light-only
// mask (Screenshot_33/47/49 → GRID_GEOMETRY).
function isCellPixelOrSlate(r, g, b) {
  return isCellPixel(r, g, b) || isTradeCellSlate(r, g, b);
}

function detectGridVertical(bitmap, frame, headerBottom, buttonTop) {
  const x0 = frame.x + Math.round(frame.width * 0.03);
  const x1 = frame.x + frame.width - Math.round(frame.width * 0.03);
  const rows = [];
  for (let y = headerBottom; y < buttonTop; y += 1) {
    let hits = 0;
    for (let x = x0; x < x1; x += 2) {
      const p = (y * bitmap.width + x) * 3;
      if (isCellPixel(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) hits += 1;
    }
    rows.push(hits / Math.max(1, Math.ceil((x1 - x0) / 2)));
  }
  let first = -1;
  let last = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i] >= 0.3) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0 || last - first < frame.height * 0.3) return null;
  return { top: headerBottom + first, bottom: headerBottom + last + 1 };
}
// ---------------------------------------------------------------------------
// Panel anchors (0.9.20, calibrated on the fixtures dataset).
//
// The 2026 Adopt Me! trade window has no yellow bead frame: a light-grey
// rounded panel (#B3B3B3±), a dark header strip with both nick names, two 3×3
// grids of medium-grey cells separated by a dark "TRADE" band, and a bottom
// row [bell] [Decline] [Accept] [eyes]. Detection therefore anchors on the
// panel itself:
//   1. the widest vertical run of rows that contain a lot of light grey
//      (projection profile, borders bridged) — the panel band;
//   2. inside it, the widest run of columns with the same property;
//   3. the dark header strip right below the panel top;
//   4. a pink-red Decline pill plus a dark/neutral Accept pill in the bottom
//      quarter, in that left-to-right order.
// Green "+" add-buttons inside empty slots never disqualify the window: cell
// rows are counted with a classifier that accepts both empty grey cells and
// green plus tiles. A Voxly overlay never passes as a panel because every
// stage requires the grey statistics measured above.
// ---------------------------------------------------------------------------

const PANEL_MIN_WIDTH_RATIO = 0.18;
const PANEL_MAX_WIDTH_RATIO = 0.92;
// Device-pixel ceilings for the scaled floors below (a drag-minimised trade
// window is ~140 × 84 px at 100 %).
const PANEL_MIN_WIDTH = 120;
const PANEL_MIN_HEIGHT = 80;
// 0.9.25: the absolute floor used to be 120 × 80 px, which is 0.18·W only down
// to 667 px. Below that it would win over the ratio and let a sub-cell strip
// pass on a small (720p / 150 % DPI) capture. The floor now scales with the
// bitmap, clamped to sane device pixels so it stays meaningful at both extremes.
// 0.9.37: компактные окна (117 × 87 px) отбрасывались формулой 0.12·H: на
// захвате 400 × 216 она давала 26 px, но видимая панель рисуется мельче.
// Для битмапов ниже 400 px по высоте масштабная доля не применяется вообще —
// остаётся только абсолютный пол 24 px, иначе маленький кадр никогда не
// проходит (empty_trade_live_small.png был единственным PANEL_NOT_GRAY).
const PANEL_MIN_HEIGHT_SMALL = 24;
const PANEL_SMALL_CAPTURE_H = 400;
function minPanelWidthFor(w) {
  return Math.max(40, Math.min(PANEL_MIN_WIDTH, Math.round(w * PANEL_MIN_WIDTH_RATIO)));
}
function minPanelHeightFor(h) {
  if (h < PANEL_SMALL_CAPTURE_H) return PANEL_MIN_HEIGHT_SMALL;
  return Math.max(PANEL_MIN_HEIGHT_SMALL, Math.min(PANEL_MIN_HEIGHT, Math.round(h * 0.12)));
}

// Light-grey panel with a looser tolerance than isPanelGray: empty trade cells
// are #8f…#98 with a slight green tint ((152,154,149) on the fixture), still
// "panel grey" for bounding-box purposes but outside the strict ≤15 spread.
function isTradePanelGray(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return r >= 100 && r <= 225 && g >= 100 && g <= 225 && b >= 100 && b <= 225 && max - min < 20;
}

// One row/column sample of "panel grey or trade cell" for the projection
// profiles. Empty grey cells, occupied tiles, plus-buttons and the panel
// background all count; the darker cell borders do not, but the band bridge
// absorbs them.
function isTradePanelSample(r, g, b) {
  if (isTradePanelGray(r, g, b)) return true;
  if (isAddGreen(r, g, b)) return true;
  // medium cell grey with a green tint: (146…162, 148…164, 140…158)
  if (r >= 140 && r <= 168 && g >= 142 && g <= 168 && b >= 132 && b <= 162 && g >= r - 2 && r - b <= 26) return true;
  return false;
}

// Row sample for dark-tile panels. Same as isTradePanelSample plus the slate
// empty-cell tile (~51,51,51). Only the ROI pass uses it: on the extended
// dataset a fully occupied row is mostly slate (light-only rows scored
// 0.16–0.33), while the legacy yellow-frame path and the column pass must keep
// the strict light-only palette they were calibrated on.
function isTradePanelSampleDark(r, g, b) {
  return isTradePanelSample(r, g, b) || isTradeCellSlate(r, g, b);
}

// Number of mask hits per row (axis="row") or per column (axis="col").
// Columns can be restricted to [y0, y1) so chrome outside the panel band does
// not dilute the counts.
function projectionProfile(bitmap, axis, from, to, mask, y0, y1) {
  const startY = y0 === undefined ? 0 : y0;
  const endY = y1 === undefined ? bitmap.height : y1;
  const profile = new Array(to - from).fill(0);
  if (axis === 'row') {
    for (let i = from; i < to; i += 1) {
      let count = 0;
      for (let x = 0; x < bitmap.width; x += 1) {
        const p = (i * bitmap.width + x) * 3;
        if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
      }
      profile[i - from] = count;
    }
  } else {
    for (let i = from; i < to; i += 1) {
      let count = 0;
      for (let y = startY; y < endY; y += 1) {
        const p = (y * bitmap.width + i) * 3;
        if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
      }
      profile[i - from] = count;
    }
  }
  return profile;
}

// Longest run of profile entries >= threshold. bridgeGap lets a run survive
// short dropouts: rows of empty trade cells dip for 2–3 px on their near-black
// borders and columns dip for the same reason, and a strict run would cut the
// panel in half right there.
function longestBand(profile, threshold, bridgeGap = 0) {
  let best = null;
  let start = -1;
  let lastInside = -1;
  for (let i = 0; i < profile.length; i += 1) {
    const inside = profile[i] >= threshold;
    if (inside) {
      if (start < 0) start = i;
      lastInside = i;
    } else if (start >= 0 && i - lastInside > bridgeGap) {
      if (!best || lastInside - start + 1 > best.length) {
        best = { start, length: lastInside - start + 1 };
      }
      start = -1;
      lastInside = -1;
    }
  }
  if (start >= 0 && (!best || lastInside - start + 1 > best.length)) {
    best = { start, length: lastInside - start + 1 };
  }
  return best;
}

// First-to-last span whose entries reach the threshold. Isolated spikes are
// ignored: a qualifying entry only counts if another qualifying entry sits
// within `bridgeGap`, otherwise the long tail of noisy world rows would stretch
// the panel from the top of the screen to the bottom.
// The vertical window of `windowLength` rows with the highest total profile
// mass, restricted to starts where at least `minHits` rows are above the floor.
// This finds the trade panel even when individual cell rows dip far below the
// floor (dark pet art) and a second grey block (the chat panel) sits right
// below: the trade panel simply carries far more grey mass than any other band.
function densestCluster(profile, threshold, minHits, windowLength) {
  const n = profile.length;
  if (!n) return null;
  const weights = profile.map((v) => (v >= threshold ? v : 0));
  const prefix = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i += 1) prefix[i + 1] = prefix[i] + weights[i];
  const len = Math.min(windowLength, n);
  let best = null;
  for (let start = 0; start + len <= n; start += 1) {
    let hits = 0;
    for (let i = start; i < start + len; i += 1) {
      if (profile[i] >= threshold) {
        hits += 1;
        if (hits >= minHits) break;
      }
    }
    if (hits < minHits) continue;
    const mass = prefix[start + len] - prefix[start];
    if (!best || mass > best.mass) best = { start, length: len, mass };
  }
  return best;
}

function spanAbove(profile, threshold, bridgeGap = 1) {
  const hits = [];
  for (let i = 0; i < profile.length; i += 1) {
    if (profile[i] >= threshold) hits.push(i);
  }
  if (!hits.length) return null;
  // NOTE: the gap is measured to the *previous hit*, not to the previous array
  // element — a 7-row dropout between two hits is still a bridgeable gap and
  // must not split the panel band.
  const groups = [];
  let start = hits[0];
  let last = hits[0];
  for (let i = 1; i < hits.length; i += 1) {
    if (hits[i] - hits[i - 1] <= bridgeGap) {
      last = hits[i];
    } else {
      groups.push({ start, length: last - start + 1 });
      start = hits[i];
      last = hits[i];
    }
  }
  groups.push({ start, length: last - start + 1 });
  let best = groups[0];
  for (const group of groups) {
    if (group.length > best.length) best = group;
  }
  return best;
}

// Panel band search, calibrated on the 20-frame fixtures dataset
// (1916–1919×1005–1010 Roblox captures plus a 1000×539 window shot):
//   * A row "belongs" to the panel when its trade-grey pixel count reaches
//     PANEL_ROW_FLOOR_RATIO of the image width (0.28·W). Measured rows:
//     panel rows 0.30–0.42·W, world / HUD / dark header rows < 0.20·W, so the
//     floor sits in a wide empty gap on every frame of the set.
//   * Consecutive qualifying rows are stitched across gaps of up to
//     PANEL_BRIDGE_RATIO of the width (~45 px at 1917): dark pet art and a
//     white chat bubble over the lower panel punch short holes in the band,
//     and the cell borders drop out for 1–3 rows.
//   * The panel is the LAST band that also carries column density: the top
//     nickname strip (METADPS / partner nick) is a separate 40 px band above a
//     ~90 px world gap, while the panel body runs all the way to the buttons.
//     A band with no wide grey column run (< PANEL_COL_FILL_RATIO of its own
//     height) is chrome, not a panel, and is skipped.
//   * Columns are then searched inside the vertical band with the same
//     first-to-last rule (threshold PANEL_COL_FLOOR_RATIO of the band height,
//     same width-scaled bridge), so the box hugs the cells on both axes.
// Row floor for the panel band: 0.22·W. Measured on the dataset: panel rows
// score 0.24–0.45·W (occupied rows dip to ~0.24 on dark pet art), while every
// non-panel row — world, HUD, nickname strip, loader strip — stays under 0.20.
// At 0.28 the band used to split at dark rows and at the half-window crops;
// at 0.22 each fixture's panel forms ONE continuous band (h ≈ 0.19·H, 362 px
// on a 1917 shot, 188 px on the 1000×539 window shot) with no bridging needed
// beyond the 1–3 px cell borders, so the box no longer depends on luck.
const PANEL_ROW_FLOOR_RATIO = 0.22;
const PANEL_BRIDGE_RATIO = 0.0235;
// 0.9.21: the band bridge is now a share of the FRAME HEIGHT, not of the width.
// On the extended 52-frame dataset a fully occupied cell row (dark pet art on a
// slate tile) scores 0.30–0.37 of the frame width, so with the old 45 px bridge
// the panel split into a header strip and the body and `findPanelBox` returned
// null (19 frames fell through to the legacy yellow-frame path and reported
// PANEL_NOT_GRAY on a screen-sized box). 0.10·H stitches the header to the body
// on every frame while staying far below the ~0.28·H between window and HUD.
const PANEL_BAND_BRIDGE_RATIO = 0.10;
// Central ROI used to score rows: x 0.33–0.67 of the width. The trade window is
// always centred there, so the world (grass, waterfalls, rainbows) and the
// expanded Voxly overlay on the left never enter the row counts.
const PANEL_ROI_X0_RATIO = 0.33;
const PANEL_ROI_X1_RATIO = 0.67;
// A filled row covers 0.92–0.99 of that ROI (measured on 52 frames); an empty
// header row ~0.98; world rows under 0.20. 0.62 sits in the wide gap.
const PANEL_ROI_FILL_RATIO = 0.62;
// No trade window starts above a quarter of the frame height; the floor keeps a
// filled HUD/world strip there from being stitched onto the panel.
const PANEL_ROI_Y0_RATIO = 0.25;
const PANEL_COL_FLOOR_RATIO = 0.6;
// Columns are scanned from 0.30·W: the trade window's own left edge sits at
// 0.332·W on every fixture, while an expanded Voxly overlay starts left of 0.24·W.
const PANEL_COL_X0_RATIO = 0.30;

// Cell-row floor for the grid band search. 0.45 was tuned on light-tile panels;
// on dark-tile panels a row crossing dark pet art dips to 0.35–0.46 and broke
// the contiguous run (Screenshot_47 → GRID_GEOMETRY). The search is confined to
// an accepted panel box, so 0.35 cannot pick up world rows.
const GRID_ROW_FLOOR = 0.35;

const PANEL_MIN_ASPECT = 1.3;
const PANEL_MAX_ASPECT = 3.5;
// 0.25: a real trade window is 0.19–0.36·H tall on every fixture; a partial
// band above the window's own body (Screenshot_40/41 → 375×146, aspect 2.56)
// used to pass at 0.12 and blocked the slate fallback pass.
const PANEL_MIN_BAND_HEIGHT_RATIO = 0.25;

function countRowSamples(bitmap, y, x0, x1, dark) {
  const base = y * bitmap.width * 3;
  const from = x0 === undefined ? 0 : x0;
  const to = x1 === undefined ? bitmap.width : x1;
  const mask = dark ? isTradePanelSampleDark : isTradePanelSample;
  let count = 0;
  for (let x = from; x < to; x += 1) {
    const p = base + x * 3;
    if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
  }
  return count;
}

function countColSamples(bitmap, x, y0, y1) {
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    const p = (y * bitmap.width + x) * 3;
    if (isTradePanelSample(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
  }
  return count;
}

// Column counter. isTradePanelSample now already accepts the slate cell tile, so
// the column pass uses the same mask as the row pass; the function is kept as a
// named seam because columns and rows are restricted by different guards
// (columns: x ≥ 0.30·W to dodge the Voxly overlay; rows: central ROI + y ≥ 0.25·H).
function countColSamplesDark(bitmap, x, y0, y1, dark) {
  let count = 0;
  const useDark = dark === true;
  for (let y = y0; y < y1; y += 1) {
    const p = (y * bitmap.width + x) * 3;
    const r = bitmap.data[p];
    const g = bitmap.data[p + 1];
    const b = bitmap.data[p + 2];
    if (isTradePanelSample(r, g, b) || (useDark && isDarkPixelAny(r, g, b))) count += 1;
  }
  return count;
}

// Any dark pixel, colour included. The dark panel pass needs it: a fully occupied
// panel's right half is dark pet art on a blue/violet tile (measured 49,63,90 /
// 44,46,43), so neither the panel-grey nor the neutral-slate test fires and the
// column band stopped at the panel seam (x 1011 of 1284 → w 375, aspect 1.05).
// Columns are scanned only from 0.30·W and only inside a band that already
// passed the row stage, so the world contributes very little.
function isDarkPixelAny(r, g, b) {
  return Math.max(r, g, b) < 110;
}

function isTradeCellSlate(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return r >= 38 && r < 100 && max - min < 16;
}

// Row bands whose grey count reaches the floor, stitched across bridgeable gaps.
// The sample counter can be restricted to [x0, x1) so rows are scored over the
// trade window only, never over the whole frame. [y0, y1) narrows the vertical
// search: the trade window never starts above 0.25·H, and without that floor a
// filled HUD/world strip above it could be stitched onto the panel (measured:
// Screenshot_33/50 came out 446/480 px tall instead of ~356).
function rowBands(bitmap, floor, bridge, x0, x1, y0, y1, dark) {
  const bands = [];
  const fromY = y0 === undefined ? 0 : y0;
  const toY = y1 === undefined ? bitmap.height : y1;
  let start = -1;
  let lastHit = -1;
  for (let y = fromY; y < toY; y += 1) {
    if (countRowSamples(bitmap, y, x0, x1, dark) >= floor) {
      if (start < 0) start = y;
      lastHit = y;
    } else if (start >= 0 && y - lastHit > bridge) {
      bands.push({ top: start, bottom: lastHit + 1 });
      start = -1;
      lastHit = -1;
    }
  }
  if (start >= 0) bands.push({ top: start, bottom: lastHit + 1 });
  return bands;
}

// Widest column band inside [top, bottom) with the same stitch rule. Runs are
// closed with the loop index (not the last hit) so the returned end is
// exclusive — the caller uses end - start as the width.
function colBand(bitmap, top, bottom, floor, bridge, from, to, dark) {
  let best = null;
  let start = -1;
  let lastHit = -1;
  const xStart = from === undefined ? 0 : from;
  const xEnd = to === undefined ? bitmap.width : to;
  // Close on lastHit + 1, not on the current x: the loop only breaks after the
  // gap exceeded the bridge, so endExclusive would glue up to `bridge` trailing
  // non-panel columns onto the right edge. On the fixtures that inflated the
  // panel 616 → 642 px (and a live frame 693) and shifted every slot.
  const close = () => {
    if (start >= 0 && (!best || lastHit + 1 - start > best.end - best.start)) {
      best = { start, end: lastHit + 1 };
    }
    start = -1;
    lastHit = -1;
  };
  for (let x = xStart; x < xEnd; x += 1) {
    if (countColSamplesDark(bitmap, x, top, bottom, dark) >= floor) {
      if (start < 0) start = x;
      lastHit = x;
    } else if (start >= 0 && x - lastHit > bridge) {
      close();
    }
  }
  close();
  return best;
}

function findPanelBox(bitmap) {
  const w = bitmap.width;
  const h = bitmap.height;
  const minPanelWidth = minPanelWidthFor(w);
  const bridge = Math.max(6, Math.round(h * PANEL_BAND_BRIDGE_RATIO));
  const roiX0 = Math.round(w * PANEL_ROI_X0_RATIO);
  const roiX1 = Math.round(w * PANEL_ROI_X1_RATIO);
  const roiY0 = Math.round(h * PANEL_ROI_Y0_RATIO);
  const roiFloor = Math.max(1, Math.round((roiX1 - roiX0) * PANEL_ROI_FILL_RATIO));
  const opts = { w, h, bridge, roiX0, roiX1, roiY0, roiFloor, minPanelWidth };

  // Two passes over the same ROI. `dark` adds the slate empty-cell tile to the
  // row mask, which the extended dataset needs (fully occupied panels are slate
  // + pet art and light-only rows scored 0.16–0.33). The strict pass runs first
  // so the original light-tile frames keep exactly the geometry they were
  // calibrated on; the slate pass only decides frames the strict pass rejects
  // as a WHOLE PANEL — the test is on the final box, not on raw row bands,
  // because a rejected frame can still produce short junk bands.
  const strict = findPanelBoxWith(bitmap, opts, false);
  if (strict) return strict;
  return findPanelBoxWith(bitmap, opts, true);
}

// One pass of the panel search: rows (over the ROI) → columns → geometry filters.
// Returns the largest accepted box or null.
function findPanelBoxWith(bitmap, opts, dark) {
  const { w, h, bridge, roiX0, roiX1, roiY0, roiFloor, minPanelWidth } = opts;
  const bands = rowBands(bitmap, roiFloor, bridge, roiX0, roiX1, roiY0, h, dark);
  const minBandHeight = Math.max(minPanelHeightFor(h), Math.round(h * PANEL_MIN_BAND_HEIGHT_RATIO));
  let best = null;
  for (let i = bands.length - 1; i >= 0; i -= 1) {
    const band = bands[i];
    const bandHeight = band.bottom - band.top;
    if (bandHeight < minBandHeight) continue;
    const colFloor = Math.round(bandHeight * PANEL_COL_FLOOR_RATIO);
    // Columns: same stitch rule, and the scan starts at 0.30·W so the expanded
    // Voxly panel (Screenshot_10: glued the window to w 829 at x 453) is out of
    // reach while the window's own left edge (0.332·W on every fixture) is not.
    const cols = colBand(bitmap, band.top, band.bottom, colFloor, bridge, Math.round(w * PANEL_COL_X0_RATIO), w - 1, dark);
    if (!cols) continue;
    const width = cols.end - cols.start;
    if (width < minPanelWidth || width > w * PANEL_MAX_WIDTH_RATIO) continue;
    const aspect = width / bandHeight;
    if (aspect < PANEL_MIN_ASPECT || aspect > PANEL_MAX_ASPECT) continue;
    if (width * bandHeight > (best ? best.area : 0)) best = { area: width * bandHeight, x: cols.start, y: band.top, width, height: bandHeight };
  }
  return best ? { x: best.x, y: best.y, width: best.width, height: best.height } : null;
}

// The nick-name strip: first run of rows below the panel top whose dark-header
// ratio is significant.
function detectPanelHeaderBottom(bitmap, panel) {
  // The nickname strip is the solid dark band below the panel top. The main
  // signal is the measured dark-header ratio: ≥0.5 of the width means the
  // strip spans the panel, and the strip ends where the ratio drops under 0.3.
  // A single row may dip inside the strip (a nickname glyph, an avatar border),
  // so the END is taken from the first row of a 3-row calm window, not from the
  // last isolated hit.
  const limit = Math.min(Math.round(panel.height * 0.35), 140);
  const ratios = [];
  for (let i = 0; i < limit; i += 1) {
    const y = panel.y + i;
    let count = 0;
    for (let x = panel.x; x < panel.x + panel.width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (isDarkHeader(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) count += 1;
    }
    ratios.push(count / panel.width);
  }
  const calm = (i) => {
    for (let k = 0; k < 3; k += 1) {
      if (i + k >= ratios.length || ratios[i + k] >= 0.3) return false;
    }
    return true;
  };
  let start = -1;
  for (let i = 0; i < ratios.length; i += 1) {
    if (ratios[i] >= 0.5) {
      start = i;
      break;
    }
  }
  if (start >= 0) {
    for (let i = start; i < ratios.length; i += 1) {
      if (calm(i)) return panel.y + i;
    }
    return panel.y + Math.round(panel.height * 0.05);
  }
  // No solid dark strip in the top third: the box may start at the cells
  // themselves (tight synthetic/short frames) OR carry a plain grey margin
  // above the header. Walk down past leading non-cell rows and stop at the
  // first row that looks like a cell, so the grid never starts inside the
  // header.
  if (start < 0) {
    const x0 = panel.x + Math.round(panel.width * 0.02);
    const x1 = panel.x + panel.width - Math.round(panel.width * 0.02);
    let run = 0;
    for (let i = 0; i < limit; i += 1) {
      const y = panel.y + i;
      let cells = 0;
      let total = 0;
      for (let x = x0; x < x1; x += 2) {
        const p = (y * bitmap.width + x) * 3;
        total += 1;
        if (isCellPixel(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) cells += 1;
      }
      // Longest run (>0.3 over ≥4 rows) skips 1–2 row specks in the header.
      if (total && cells / total >= 0.3) {
        run += 1;
        if (run >= 4) return y - run + 1;
      } else {
        run = 0;
      }
    }
    return panel.y + Math.round(panel.height * 0.05);
  }
  let end = start;
  while (end + 1 < ratios.length && ratios[end + 1] >= 0.3) end += 1;
  return panel.y + end + 1;
}

// Grid rows: share of "cell" pixels (empty grey, occupied tile or green plus)
// across the panel width. Header rows score low, grid rows high, so the first
// and last qualifying rows bracket both 3×3 grids.
function findGridArea(bitmap, panel, headerBottom, buttonTop) {
  // The grid is bracketed by the two 3×3 cell blocks. Header rows score ~0 on
  // the cell mask, cell rows 0.45–0.75, the dark "TRADE" band between the grids
  // ~0.00 (bridged over 3 rows), the button strip's first rows 0.13–0.28.
  // The search starts at the panel top, NOT at headerBottom (a header estimate
  // that overshoots by a few rows must not clip the top row of cells), and the
  // bottom then decides everything: the last contiguous run that is tall
  // enough is the grid.
  const x0 = panel.x + Math.round(panel.width * 0.02);
  const x1 = panel.x + panel.width - Math.round(panel.width * 0.02);
  const from = Math.min(panel.y, headerBottom);
  const rows = [];
  // Light-only profile (no slate). The slate mask is needed to FIND the run on
  // fully occupied dark-tile panels, but it also counts the dark inter-row
  // seams (~0.80 slate) as "cells", which bridges the three cell rows into one
  // band and stops the clamp from cutting the grid (measured on Screenshot_12:
  // the light-only profile splits it into 367–443 / 449–525 / 531–607, while
  // the slate profile collapses it into 361–637 → grid ran onto the header and
  // the status line). So band splitting uses lightRows, and the slate profile
  // only widens the search extent.
  const lightRows = [];
  for (let y = from; y < buttonTop; y += 1) {
    let hits = 0;
    let light = 0;
    let total = 0;
    for (let x = x0; x < x1; x += 2) {
      const p = (y * bitmap.width + x) * 3;
      total += 1;
      const pr = bitmap.data[p];
      const pg = bitmap.data[p + 1];
      const pb = bitmap.data[p + 2];
      if (isCellPixelOrSlate(pr, pg, pb)) hits += 1;
      if (isCellPixel(pr, pg, pb)) light += 1;
    }
    rows.push(total ? hits / total : 0);
    lightRows.push(total ? light / total : 0);
  }
  // Bridge across inter-cell gutters (5–7 px on the 1920 captures) and the
  // "TRADE" band between the two grids, otherwise one grid wins the "longest
  // band" race and the frame collapses to a single row of cells (measured on
  // Screenshot_12: grid 368–614 split into 368–444 / 452–528 / 531–614, the
  // last one being picked). 12 rows covers every gutter seen so far while
  // staying well below the header→grid gap.
  const bridge = 12;
  // Opening rule: a row may open the run only if it is part of a 3-row streak
  // AND (outside the top 12 % of the panel) or clearly solid (≥0.5). A lone
  // qualifying row inside the nickname strip (Screenshot_31/32: y=331 at 0.35,
  // empty right after) used to open the run, and the header→grid gap closed it
  // one row later, so the grid collapsed and the window failed GRID_GEOMETRY.
  const OPEN_RUN = 3;
  const headerGuardEdge = panel.y + Math.round(panel.height * 0.12);
  // A dark header strip surfaces as "cells" on the slate mask (row ratio up to
  // 1.00) and can therefore open the grid run ON the header itself. That only
  // ruins the grid top when a real grey GAP separates headerBottom from the
  // first true cell row (synthetic fixture: header 304-310, gap 311-322, cells
  // 323+ → the run used to open at 304 and every slot shifted up by the header).
  // headerBottom is trusted only when a solid cell band sits ABOVE it AND a gap
  // opens BELOW it. On live frames the cells are flush under the header (no
  // gap), so headerRunEnd stays -1 and no live grid geometry moves.
  let headerRunEnd = -1;
  if (headerBottom > panel.y + 4 && headerBottom <= panel.y + Math.round(panel.height * 0.35)) {
    const hb = headerBottom - from;
    let bandAbove = false;
    for (let j = Math.max(0, hb - 1); j >= 0 && rows[j] >= GRID_ROW_FLOOR; j -= 1) bandAbove = true;
    let gapBelow = false;
    for (let j = hb; j < rows.length && rows[j] < GRID_ROW_FLOOR; j += 1) gapBelow = true;
    if (bandAbove && gapBelow) headerRunEnd = headerBottom;
  }
  let first = -1;
  let lastHit = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i] >= GRID_ROW_FLOOR) {
      if (first < 0) {
        let streak = 0;
        while (i + streak < rows.length && rows[i + streak] >= GRID_ROW_FLOOR) streak += 1;
        const y = from + i;
        const headerRow = headerRunEnd >= 0 && y < headerRunEnd;
        const inHeader = headerRow || (y < headerGuardEdge && rows[i] < 0.5);
        if (streak < OPEN_RUN || inHeader) continue;
        first = i;
      }
      lastHit = i;
    } else if (first >= 0 && i - lastHit > bridge) {
      break;
    }
  }
  if (first < 0 || lastHit < 0) return null;
  let top = from + first;
  let bottom = from + lastHit + 1;
  if (bottom - top < panel.height * 0.18) return null;

  // Clamp to whole cell rows. Rows are grouped into cell rows: a cell row is a
  // run of rows >=0.45 separated from the next by a gap of at least 2 rows.
  // The live panel draws a status line under the grid ("... added Cocoadile.")
  // whose glyph rows also score 0.37–0.67 with no >bridge gap, so the naive
  // last-hit rule reported the status text as an extra pet row. Keep only the
  // first three cell-row bands (3×3 and 4×3 layouts both have 3 rows).
  const splitBands = (profile) => {
    const out = [];
    let sStart = -1;
    let sLast = -1;
    let sGap = 0;
    for (let i = first; i <= lastHit; i += 1) {
      if (profile[i] >= GRID_ROW_FLOOR) {
        if (sStart < 0) sStart = i;
        sLast = i;
        sGap = 0;
      } else if (sStart >= 0) {
        sGap += 1;
        if (sGap >= 2 && i - sLast >= 2) {
          let next = i;
          while (next <= lastHit && profile[next] < GRID_ROW_FLOOR) next += 1;
          if (next <= lastHit && next - sLast >= 3) {
            out.push({ start: sStart, end: sLast + 1 });
            sStart = -1;
            sLast = -1;
          }
        }
      }
    }
    if (sStart >= 0) out.push({ start: sStart, end: sLast + 1 });
    return out;
  };
  // Score a split for the "3 uniform cell rows" layout every Adopt Me panel
  // uses: exactly three bands whose heights are close wins. The light-only
  // profile is crisp on mostly-empty panels (Screenshot_12/18: three clean
  // bands) but fragments on fully-occupied grids (Screenshot_56/59: pet art
  // chops each row into 7–9 slivers). The slate profile is the opposite: it
  // splits fully-occupied grids but merges lightly-packed ones (dark seams read
  // as cells). So compute both and take the better three-row fit.
  const runSpan = lastHit - first + 1;
  // A real cell row is a tall band; anything under 10 % of the run is a pet-art
  // sliver or the status line. Keep only the first three substantial bands — the
  // layout is always 3 rows, and a 4th band is the "... added X." status line.
  const substantial = (bs) => bs.filter((b) => (b.end - b.start) >= runSpan * 0.1).slice(0, 3);
  const uniformity = (bs) => {
    if (bs.length !== 3) return -1;
    const hs = bs.map((b) => b.end - b.start);
    const spread = Math.max(...hs) - Math.min(...hs);
    return 1 / (1 + spread); // closer heights → higher score
  };
  const lightBands = substantial(splitBands(lightRows));
  const slateBands = substantial(splitBands(rows));
  const lightScore = uniformity(lightBands);
  const slateScore = uniformity(slateBands);
  let bands;
  let split;
  if (lightScore >= slateScore && lightScore >= 0) {
    bands = lightBands;
    split = lightRows;
  } else if (slateScore >= 0) {
    bands = slateBands;
    split = rows;
  } else {
    // Neither profile gave exactly three bands. Prefer the one with more bands
    // (a merged single band has the least information).
    bands = slateBands.length > lightBands.length ? slateBands : lightBands;
    split = bands === slateBands ? rows : lightRows;
  }
  const slateDominant = slateBands.reduce(
    (best, b) => (b.end - b.start > (best ? best.end - best.start : 0) ? b : best),
    null
  );
  const slateCoversRun = slateDominant && runSpan > 0 && (slateDominant.end - slateDominant.start) >= runSpan * 0.6;
  const lightCoverage = lightBands.reduce((s, b) => s + (b.end - b.start), 0);
  const lightSpansRun = runSpan > 0 && lightCoverage >= runSpan * 0.6;
  // Trust the light split only when it is three substantial bands AND at least
  // the two SMALLEST are real row height. A fragmented light profile emits two
  // pet-art slivers + one merged row (Screenshot_54: 28/28/159 → min two are
  // slivers), while a good split has row-sized bands and only the LAST one may
  // run a little long because the status line bled in (Screenshot_18:
  // 76/76/106) — the pitch cap trims that last band.
  const bandHeights = lightBands.map((b) => b.end - b.start);
  const expectedRow = runSpan / 3;
  const minTwo = bandHeights.length === 3
    ? bandHeights.slice().sort((a, b) => a - b).slice(0, 2)
    : [0, 0];
  const lightUniform = bandHeights.length === 3 && minTwo[0] >= expectedRow * 0.6;
  const lightTrusted = lightBands.length === 3 && lightSpansRun && lightUniform;
  if (slateCoversRun && !lightTrusted) {
    // Fully-occupied grids: the slate profile sees one (or two) continuous
    // bands because the dark inter-row seams count as cells, so the light
    // profile is the only source of row edges. Use the dominant slate band for
    // the grid extent and trim a flush status line off its tail. Only do this
    // when the light profile did NOT already yield three uniform rows — a crisp
    // three-row light split is trustworthy on mostly-empty panels.
    const band = slateDominant;
    const span = band.end - band.start;
    top = from + band.start;
    bottom = from + band.end;
    // Trim a flush status line off the tail: walk up from the band end and find
    // the start of the last SUSTAINED light run (>=12 rows at or above the
    // floor) — that is the true bottom edge of the last cell row. Pet-art
    // slivers are short (<12 rows) and the status glyphs thin out, so neither
    // survives this test.
    let run = 0;
    let lastSustainedEnd = band.end;
    for (let i = band.end - 1; i >= band.start; i -= 1) {
      if (lightRows[i] >= GRID_ROW_FLOOR) {
        run += 1;
        if (run >= 12) { lastSustainedEnd = i + run; break; }
      } else {
        run = 0;
        lastSustainedEnd = i; // lowest point above the next gap
      }
    }
    // Guard against collapsing the grid: never cut more than 15 % off the slate band.
    if (bottom - (from + lastSustainedEnd) < span * 0.15) bottom = from + lastSustainedEnd;
  } else if (bands.length >= 3) {
    // Trim the grid top to the first band's start when the light profile placed
    // it lower than the slate-derived run (Screenshot_12: run opened on the
    // header at 361, first light cell row starts at 367).
    const bandTop = from + bands[0].start;
    if (split === lightRows && bandTop > top) top = bandTop;
    bottom = from + bands[2].end;
    // The status line under the grid ("... added X.") sits flush under the last
    // cell row with no sub-floor gap, so it merges into the third band and
    // stretches the grid (Screenshot_18: row pitch ~80 px, band 3 measured
    // 534–637 → row-3 slots landed on the status glyphs and read phantom pets).
    // Cell rows are uniform: cap the third band at the pitch of the first two.
    const heights = bands.map((b) => b.end - b.start).sort((a, b) => a - b).slice(0, 2);
    const pitch = Math.max(1, Math.round((heights[0] + (heights[1] || heights[0])) / 2));
    const capBottom = from + bands[2].start + pitch;
    if (bottom - capBottom > pitch * 0.2) bottom = capBottom;
  } else if (bands.length >= 1) {
    const rowH = bands[0].end - bands[0].start;
    const stacked = top + Math.round(rowH * 3.35);
    if (stacked < bottom) bottom = stacked;
  }
  return { top, bottom };
}

// Decline in 0.9.x is a pink-red pill (live ≈ 211,43,64), softer than the old
// pure-red button; the widened gate stays well clear of orange wood and magenta
// neon because it still requires r−g > 90 and g,b < 110.
function softRedButton(r, g, b) {
  return r > 185 && g < 110 && b < 120 && r - g > 90;
}

// Accept in 0.9.x is a dark neutral pill, not the old green button. Treat a
// button as Accept when it is either clearly green (older builds) or a dark
// desaturated pill of the same height class as Decline.
// Accept in 0.9.x is a neutral pill: dark (the live button reads ~68,69,71) or,
// in older builds / other skins, a clearly green button. The upper bound is
// raised to 180 because the pill is drawn on a grey panel and its anti-aliased
// edges blend towards 179, which made a 150-cut clip it into fragments.
function isAcceptButton(r, g, b) {
  if (isGreenButton(r, g, b)) return true;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 55 || max > 180 || max - min >= 24) return false;
  return true;
}

// The "Reloading!" placeholder: a short, vertically cropped window whose lower
// part is a dark loader strip instead of the [bell][Decline][Accept][eyes] row.
// Two signals together — no red pill anywhere in the button band AND a dark
// desaturated row dominating the band — keep real trades (which always draw the
// pink Decline pill) and the dark world behind the HUD out of this branch.
// The "Reloading!" placeholder: a temporary window that shows the trade frame
// but no button row — the loader strip sits exactly where [bell][Decline]
// [Accept][eyes] would be. Signature measured on the fixture: the button band
// is almost empty (red < 0.5 % after averaging the inner 70 % of the width: a
// live pill pair always covers ≥ 2 %) AND the band has vertical structure that
// a real button row never has — most rows are near-empty while the whole band
// stays drawn (non-grey) instead of showing the flat grey margin.
// Real trades always carry the pink Decline pill, so the red test alone already
// separates them; the second test keeps an empty-but-loaded trade from being
// misread as a loader.
function isReloadingFrame(bitmap, panel) {
  const bandTop = panel.y + Math.round(panel.height * 0.80);
  const bandBottom = panel.y + panel.height - Math.max(2, Math.round(panel.height * 0.02));
  const x0 = panel.x + Math.round(panel.width * 0.15);
  const x1 = panel.x + panel.width - Math.round(panel.width * 0.15);
  if (bandBottom - bandTop < 6 || x1 - x0 < 20) return false;

  let red = 0;
  let total = 0;
  let busyRows = 0;
  let rows = 0;
  for (let y = bandTop; y < bandBottom; y += 1) {
    let rowRed = 0;
    for (let x = x0; x < x1; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      total += 1;
      if (softRedButton(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) {
        red += 1;
        rowRed += 1;
      }
    }
    rows += 1;
    if (rowRed > (x1 - x0) * 0.01) busyRows += 1;
  }
  if (!total || !rows) return false;
  // A live Decline pill is ≥ 3 % of the band; the loader strip has ~0.
  if (red / total >= 0.015) return false;
  // No pill at all: require the band to be genuinely busy (text / progress
  // strip), not a flat empty margin of a freshly opened trade.
  return busyRows / rows >= 0.5;
}

// Button row search zone: the bottom quarter of the panel, starting at 0.86.
// Measured across the dataset the Decline pill spans 0.855–0.955 of the panel
// height, while the row just above it (0.84) still carries the eyes counter and
// the last cell border, which produced a 137 px "red" run on Screenshot_3 and
// poisoned the run-based search. 0.86 is below that row on every fixture.
const BUTTON_ZONE_TOP = 0.86;
const BUTTON_ZONE_LEFT = 0.02;
const BUTTON_ZONE_RIGHT = 0.99;

// ---------------------------------------------------------------------------
// Центральный якорь TRADE (0.9.28)
// ---------------------------------------------------------------------------
// Между двумя сетками 3×3 карточка трейда рисует чёрный блок: надпись
// «TRADE» и под ней капсулу со стрелками ⇄. Блок лежит на НЕПРОЗРАЧНОЙ серой
// панели, поэтому его координаты зависят только от самой карточки — поворот
// 3D-камеры за рамками окна их не меняет. Это жёсткий геометрический якорь:
//   • середина капсулы по X — истинная вертикальная ось карточки;
//   • высота капсулы — масштабный эталон: капсула = 0.48 высоты строки ячейки.
// Замеры на 60 живых кадрах: капсула 76 × 38 px при панели 651 × 364, ось
// капсулы отклоняется от середины панели не более чем на 4 px (0.006 ширины
// панели ≈ 2 % ячейки), высота строки 76–80 px. Якорь опционален: не нашли —
// геометрия остаётся прежней (старые скины, синтетические фикстуры).
const ANCHOR = {
  halfWidth: 0.075, // полуширина окна поиска = 7.5 % ширины панели
  strikeFloor: 0.02, // строка «с чернилами», если в окне >= 2 % чёрных пикселей
  minMarkH: 0.03, // надпись TRADE: не ниже 3 % высоты панели
  minPillH: 0.06, // капсула: не ниже 6 % (на 248 px сетки это 15 px)
  maxPillH: 0.2, // и не выше 20 %
  minPillW: 0.09, // и шириной не менее 9 % панели (на 651 px это 59 px; 0.9.37:
                  // 0.05 пропускало узкие окна, но 0.09 держит и 117 px панели)
  maxPillW: 0.2, // но не шире 20 %
  maxAxisDrift: 0.012, // ось капсулы не дальше 1.2 % ширины панели от середины
  pillRowRatio: 0.48, // высота капсулы / высота строки ячейки (76 / 38)
  // 0.9.37: коридор оси капсулы в долях ширины панели (живые кадры 0.4961…0.5023).
  relXMin: 0.49,
  relXMax: 0.51
};

function isAnchorDark(r, g, b) {
  // Чёрный блок надписи и капсулы. Гейт узкий намеренно: серые разделители
  // ячеек (≈127–180) и тёмные тайлы с пет-артом (≈60–90) в него не проходят.
  return r < 90 && g < 90 && b < 120;
}

// Строка «с чернилами»: количество чёрных пикселей в горизонтальном окне.
function anchorInkRow(bitmap, y, x0, x1) {
  let ink = 0;
  for (let x = x0; x <= x1; x += 1) {
    const p = (y * bitmap.width + x) * 3;
    if (isAnchorDark(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) ink += 1;
  }
  return ink;
}

// Горизонтальные границы (left/right) чёрных пикселей в диапазоне строк.
function anchorSpanX(bitmap, from, to, x0, x1) {
  let left = x1;
  let right = x0;
  for (let y = from; y <= to; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (isAnchorDark(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) {
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  return left <= right ? { left, right } : null;
}

// Внутренние просветы (полосы без чернил) в диапазоне строк: массив
// { top, bottom, height }. Именно просвет отделяет надпись «TRADE» от капсулы
// со стрелками — по нему блок разрезается без эвристик.
function anchorClearBands(bitmap, from, to, x0, x1, strikeFloor) {
  const bands = [];
  let start = -1;
  for (let y = from; y <= to; y += 1) {
    const clear = anchorInkRow(bitmap, y, x0, x1) < strikeFloor;
    if (clear) {
      if (start < 0) start = y;
    } else if (start >= 0) {
      bands.push({ top: start, bottom: y - 1, height: y - start });
      start = -1;
    }
  }
  if (start >= 0) bands.push({ top: start, bottom: to, height: to - start + 1 });
  return bands;
}

function detectTradeAnchor(bitmap, box) {
  if (!bitmap || !bitmap.width || !bitmap.data) return null;
  if (!box || !(box.right > box.left) || !(box.bottom > box.top)) return null;
  const panelW = box.right - box.left;
  const panelH = box.bottom - box.top;
  const halfW = Math.max(4, Math.round(panelW * ANCHOR.halfWidth));
  const cx = Math.round((box.left + box.right) / 2);
  const x0 = Math.max(0, cx - halfW);
  const x1 = Math.min(bitmap.width - 1, cx + halfW);
  // Блок TRADE висит чуть выше верхней кромки сетки (на части кадров его
  // надпись попадает в зону над gridTop), поэтому окно поиска поднимаем на
  // 25 % высоты сетки. Вниз окно НЕ расширяем: статусная строка и кнопки
  // под сеткой дают ложные «чернила».
  const above = Math.round((box.bottom - box.top) * 0.25);
  const y0 = Math.max(0, Math.floor(box.top) - above);
  const y1 = Math.min(bitmap.height - 1, Math.ceil(box.bottom));
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;

  const strikeFloor = Math.max(3, Math.round((x1 - x0 + 1) * ANCHOR.strikeFloor));
  const bands = anchorClearBands(bitmap, y0, y1, x0, x1, strikeFloor);

  const minMarkH = Math.round(panelH * ANCHOR.minMarkH);
  // Гейты капсулы привязаны к ШИРИНЕ панели, а не к высоте сетки: высоту сетки
  // краевые профили иногда усекают (Screenshot_25: grid 426–608 при живой
  // строке 38 px), а ширина панели от профилей не зависит и масштабируется
  // вместе с UI. Капсула на 651 px = 76 × 38, т.е. w/panelW ≈ 0.117,
  // h/panelW ≈ 0.058 — соотношение сторон капсулы постоянно.
  const minPillH = Math.max(6, Math.round(panelW * 0.035));
  const maxPillH = Math.round(panelW * 0.12);
  const minPillW = Math.round(panelW * ANCHOR.minPillW);
  const maxPillW = Math.round(panelW * ANCHOR.maxPillW);

  // Кандидаты в капсулу: каждый участок «чернил» между просветами
  // (с просветами внутри <= 5 строк, они принадлежат капсуле). Надпись
  // «TRADE» — это невысокая полоса над капсулой, поэтому отдельно её искать
  // не нужно: капсула определяется как СПЛОШНАЯ широкая плашка в правильном
  // диапазоне высот, стоящая на оси панели.
  let segStart = -1;
  const segments = [];
  for (let y = y0; y <= y1; y += 1) {
    const ink = anchorInkRow(bitmap, y, x0, x1);
    if (ink >= strikeFloor) {
      if (segStart < 0) segStart = y;
    } else if (segStart >= 0) {
      // Проверяем длину просвета — короткий оставляем внутри сегмента.
      let run = 1;
      while (y + run <= y1 && anchorInkRow(bitmap, y + run, x0, x1) < strikeFloor) run += 1;
      if (run >= 2) {
        segments.push({ top: segStart, bottom: y - 1 });
        segStart = -1;
      } else {
        y += run - 1;
      }
    }
  }
  if (segStart >= 0) segments.push({ top: segStart, bottom: y1 });

  // Проверить окно [top..bottom] как кандидата в капсулу: высота и ширина в
  // пределах, сплошная плашка (большинство строк заполнено), ось = середина
  // панели. Возвращает геометрию или null.
  const tryWindow = (top, bottom) => {
    const pillH = bottom - top + 1;
    if (pillH < minPillH || pillH > maxPillH) return null;
    const span = anchorSpanX(bitmap, top, bottom, x0, x1);
    if (!span) return null;
    const pillW = span.right - span.left + 1;
    if (pillW < minPillW || pillW > maxPillW) return null;
    // Соотношение сторон капсулы постоянно: 76 × 38 на 651 px → h/w ≈ 0.50
    // (на 95 px-кадрах — 95 × 36 → 0.379, это уже фрагмент сетки, не блок).
    const aspect = pillH / pillW;
    if (aspect < 0.40 || aspect > 0.62) return null;
    let solidRows = 0;
    for (let y = top; y <= bottom; y += 1) {
      if (anchorInkRow(bitmap, y, span.left, span.right) >= pillW * 0.5) solidRows += 1;
    }
    if (solidRows < pillH * 0.6) return null;
    const axisX = (span.left + span.right) / 2;
    if (Math.abs(axisX - cx) > panelW * ANCHOR.maxAxisDrift) return null;
    return { top, bottom, span, pillW, pillH, axisX };
  };

  // Капсула — сплошная плашка на оси панели. Перебираем сегменты «чернил»
  // сверху вниз и берём ПЕРВЫЙ, проходящий гейты tryWindow. Если сегмент
  // длиннее капсулы (на части кадров сетка тайлов даёт сплошные «чернила» и
  // сливается с блоком), внутри него проходим скользящим окном ровно
  // капсульной высоты — 0.058 ширины панели — с шагом 1 строка.
  const pillWinH = Math.max(6, Math.round(panelW * 0.058));
  for (const seg of segments) {
    const hit = tryWindow(seg.top, seg.bottom);
    if (hit) return anchorResult(hit, box, panelW);
    if (seg.bottom - seg.top + 1 > maxPillH) {
      for (let top = seg.top; top + pillWinH - 1 <= seg.bottom; top += 1) {
        const win = tryWindow(top, top + pillWinH - 1);
        if (win) return anchorResult(win, box, panelW);
      }
    }
  }
  return null;
}


function anchorResult(hit, box, panelW) {
  const relX = (hit.axisX - box.left) / panelW;
  return {
    found: true,
    x: hit.span.left,
    y: 0,
    width: hit.pillW,
    height: hit.pillH,
    axisX: hit.axisX,
    rowH: hit.pillH / ANCHOR.pillRowRatio,
    // 0.9.29: вертикальные границы капсулы ⇄. Второй геометрический якорь:
    // середина капсулы = середина сетки по вертикали, высота = масштаб строки.
    // Содержимое ячеек на эти числа не влияет.
    pillTop: hit.top,
    pillBottom: hit.bottom + 1,
    axisY: (hit.top + hit.bottom + 1) / 2,
    relX,
    // 0.9.37: ось капсулы обязана попадать в коридор 0.49…0.51 от левого края
    // панели (живые кадры дают 0.4961…0.5023). Выход за коридор — не повод
    // бросить детект (геометрия сетки тогда берётся из профилей), но кадр
    // помечается ANCHOR_DRIFT, чтобы деградацию было видно в отчётах.
    drift: relX < ANCHOR.relXMin || relX > ANCHOR.relXMax
  };
}

// ---------------------------------------------------------------------------
// 0.9.37: зонд внешнего ободка. В трейде с другом Adopt Me! рисует жёлто-
// оранжевую окантовку ВНЕ серой панели (3–25 px, HSV hue 25–62°, sat 0.30–0.80),
// в обычном трейде окантовки нет и панель примыкает к миру вплотную. Ободок
// НЕ входит в panelBox (панель ищется по серому), поэтому единственный способ
// его увидеть — узкий зонд от каждой кромки панели НАРУЖУ.
//
// Зонд сознательно не смотрит выше panelBox.y: бейдж VERIFIED FRIEND и красный
// ник партнёра над окном тоже жёлто-оранжевые, и широкий скан их бы зацепил.
// Проверяются только левая/правая и нижняя кромки + верхняя строго в пределах
// 10 px, где HUD-элементы не рисуются (замер: бейдж на S60 начинается на 20+ px
// выше панели).
// ---------------------------------------------------------------------------
const RIM = {
  // Геометрия зонда: ободок лежит в 2..12 px от кромки панели (замер S50:
  // 633 панель | 634 ребро | 635..636 панель, ободок 628..633 слева и
  // 1282..1285 справа), поэтому band ограничен 6..12 px, а стартовая точка
  // зонда по центру стороны берётся с запасом gapMax внутрь панели.
  gapMax: 8,
  maxDepth: 14, // глубина зонда наружу, px
  hue0: 25,
  hue1: 62,
  satMin: 0.4,
  valMin: 0.55
};

function rimHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const mx = Math.max(rn, gn, bn);
  const mn = Math.min(rn, gn, bn);
  const d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === rn) h = ((gn - bn) / d) % 6;
    else if (mx === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: mx > 0 ? d / mx : 0, v: mx };
}

function isRimPixel(r, g, b) {
  const { h, s, v } = rimHsv(r, g, b);
  return h >= RIM.hue0 && h <= RIM.hue1 && s >= RIM.satMin && v >= RIM.valMin;
}

// Длина непрерывной серии пикселей ободка от кромки панели наружу. Первые
// gapMax px вглубь панели пропускаются (между панелью и ободком лежит тёмный
// бортик 1–3 px), затем внутри gapMax находится собственно ободок, и только
// после этого серия продолжается наружу до maxDepth.
function rimRunLength(bitmap, x0, y0, dx, dy, gap) {
  const at = (x, y) => {
    const p = (y * bitmap.width + x) * 3;
    return isRimPixel(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2]);
  };
  const inside = (x, y) => x >= 0 && y >= 0 && x < bitmap.width && y < bitmap.height;
  // Ободок лежит СНАРУЖИ панели. Внутри панели делать нечего, поэтому зонд
  // начинается от внутренней точки k = -gap (чуть внутрь панели, на случай если
  // gap.v == 0 и ободок примыкает вплотную) и шагает НАРУЖУ до k = +maxDepth.
  // Профиль текучести: серия ободка должна быть >= runMin, но внутри маршрута
  // (0..maxDepth) допустимы короткие разрывы на 1–2 px — их съедают
  // антиалиасинг и JPEG-артефакты на границе «бортик ↔ ободок». Так ободок
  // 6–25 px считается цельным, а случайный жёлтый пиксель в мире — нет.
  const from = 0;
  const toMask = [];
  for (let k = -gap; k <= RIM.maxDepth; k += 1) {
    const x = Math.round(x0 + dx * k);
    const y = Math.round(y0 + dy * k);
    toMask.push(inside(x, y) && at(x, y) ? 1 : 0);
  }
  // Найти самый длинный участок с >= runMin единицами, где разрывы <= 1 px.
  let best = 0;
  for (let i = Math.max(0, gap - 2); i < toMask.length; i += 1) {
    let runLen = 0;
    let gapLen = 0;
    for (let j = i; j < toMask.length; j += 1) {
      if (toMask[j]) { runLen += 1; gapLen = 0; } else { gapLen += 1; if (gapLen > 1) break; }
    }
    if (runLen > best) best = runLen;
  }
  return best;
}

// Возвращает { rim: 'gold' | 'none', rimWidths, cover }.
// 0.9.37 (финальная калибровка): настоящий ободок — это не «толщина в px»,
// а НЕПРЕРЫВНАЯ вертикальная полоса вдоль всей стороны панели. Замер 62 живых
// кадров дал бинарное разделение без серой зоны:
//   с ободком   — покрытие стороны 100/100/100 % (все 30 кадров);
//   без ободка  — максимум 79 % на одной стороне, и >= 2 сторон никогда.
// Поэтому порог ставится высоко (0.85), а не «мягко»: он отделяет сплошную
// окантовку от бликов мира и пет-арта, которые дают 25–79 % на одной стороне.
const RIM_COVER_MIN = 0.85; // >= 85 % высоты стороны = сплошной ободок
const RIM_COVER_SIDES = ['left', 'right'];
const RIM_BOTTOM_COVER_MIN = 0.85; // низ считается по ширине, порог тот же

// Доля высоты [y0, y1), покрытая пикселями ободка в пределах ±bandPx от кромки.
// bandPx находят самую «жёлтую» колонку снаружи панели и считают её серию.
function rimCoverageColumn(bitmap, xFrom, xTo, y0, y1) {
  if (xTo < xFrom || y1 <= y0) return 0;
  let best = 0;
  for (let x = xFrom; x <= xTo; x += 1) {
    let run = 0;
    let bestRun = 0;
    let lastHit = -10;
    for (let y = y0; y < y1; y += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (isRimPixel(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) {
        run = (y - lastHit <= 2) ? run + 1 : 1;
        lastHit = y;
        if (run > bestRun) bestRun = run;
      }
    }
    if (bestRun > best) best = bestRun;
  }
  return (y1 - y0) > 0 ? best / (y1 - y0) : 0;
}

// То же по горизонтали — для нижней кромки панели.
function rimCoverageRow(bitmap, x0, x1, yFrom, yTo) {
  if (x1 <= x0 || yTo < yFrom) return 0;
  let best = 0;
  for (let y = yFrom; y <= yTo; y += 1) {
    let run = 0;
    let bestRun = 0;
    let lastHit = -10;
    for (let x = x0; x < x1; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (isRimPixel(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) {
        run = (x - lastHit <= 2) ? run + 1 : 1;
        lastHit = x;
        if (run > bestRun) bestRun = run;
      }
    }
    if (bestRun > best) best = bestRun;
  }
  return (x1 - x0) > 0 ? best / (x1 - x0) : 0;
}

function detectOuterRim(bitmap, frame) {
  const empty = { rim: 'none', rimWidths: { left: 0, right: 0, top: 0, bottom: 0 } };
  if (!bitmap || !frame || !(frame.width > 0) || !(frame.height > 0)) return empty;
  const midY = frame.y + Math.round(frame.height / 2);
  const midX = frame.x + Math.round(frame.width / 2);
  // Полоса поиска ободка: ободок лежит внутри 2..12 px от кромки (замер: S45
  // ободок 628..633 при panel.x = 635, S50 ободок 629..633). Ниже 12 px уже
  // начинается мир, выше 2 px — сама серая панель.
  const band = Math.max(6, Math.min(12, Math.round(frame.width * 0.012)));
  // Вертикаль: панель без шапки и без полосы кнопок — ободок вдоль сетки.
  const y0 = frame.y + Math.round(frame.height * 0.05);
  const y1 = frame.y + Math.round(frame.height * 0.95);
  const leftCover = rimCoverageColumn(bitmap, frame.x - band, frame.x - 2, y0, y1);
  const rightCover = rimCoverageColumn(bitmap, frame.x + frame.width + 1, frame.x + frame.width + band, y0, y1);
  // Низ: по ширине, отступ по 10 % с каждой стороны (углы перекрыты скруглением).
  const x0 = frame.x + Math.round(frame.width * 0.1);
  const x1 = frame.x + Math.round(frame.width * 0.9);
  const bottomCover = rimCoverageRow(bitmap, x0, x1, frame.y + frame.height + 1, frame.y + frame.height + band);
  // rimWidths остаётся для диагностики: реальная толщина серии по центру стороны.
  const gap = Math.max(6, Math.min(8, Math.round(Math.min(frame.width, frame.height) * 0.03)));
  const rimWidths = {
    left: rimRunLength(bitmap, frame.x, midY, -1, 0, gap),
    right: rimRunLength(bitmap, frame.x + frame.width - 1, midY, 1, 0, gap),
    top: rimRunLength(bitmap, midX, frame.y, 0, -1, gap),
    bottom: rimRunLength(bitmap, midX, frame.y + frame.height - 1, 0, 1, gap)
  };
  const cover = { left: leftCover, right: rightCover, bottom: bottomCover };
  // Голос: боковые стороны — по 60 % высоты, низ — по 55 % ширины. Верхняя
  // кромка в голосовании не участвует (бейдж VERIFIED FRIEND, ники, тултипы).
  const votes = RIM_COVER_SIDES.filter((s) => cover[s] >= RIM_COVER_MIN).length
    + (bottomCover >= RIM_BOTTOM_COVER_MIN ? 1 : 0);
  const rim = votes >= 2 ? 'gold' : 'none';
  return { rim, rimWidths, cover, votes, midX, midY };
}

function detectPanelTradeWindow(bitmap) {
  const panel = findPanelBox(bitmap);
  if (!panel) return { open: false, reason: 'FRAME_NOT_FOUND' };
  if (panel.width < minPanelWidthFor(bitmap.width) || panel.height < minPanelHeightFor(bitmap.height)) {
    return { open: false, reason: 'PANEL_GEOMETRY' };
  }
  // Temporary "Reloading!" window: the trade is not loaded yet, so this frame
  // must never be treated as an active trade (WFL would offer nothing and the
  // client would scan the world behind the loader).
  if (isReloadingFrame(bitmap, panel)) return { open: false, reason: 'RELOADING' };

  const headerBottom = detectPanelHeaderBottom(bitmap, panel);

  // ---- Buttons: row-band + horizontal run, not connected components --------
  // The Accept pill is the same dark grey as the cell borders, so a flood fill
  // over the button zone glues it to a neighbouring cell (measured: "Accept"
  // came back 557 px wide on Screenshot_8). The row profile is unambiguous
  // instead: on the pill rows the red mask is ~60 px wide, the accept mask is
  // a dense run. So find the pill rows first, then take the widest horizontal
  // run inside them, left-to-right.
  const zoneTop = panel.y + Math.round(panel.height * BUTTON_ZONE_TOP);
  const zoneBottom = panel.y + panel.height - Math.max(2, Math.round(panel.height * 0.01));
  const zoneLeft = panel.x + Math.round(panel.width * BUTTON_ZONE_LEFT);
  const zoneRight = panel.x + Math.round(panel.width * BUTTON_ZONE_RIGHT) - 1;
  if (zoneBottom - zoneTop < 8) return { open: false, reason: 'BUTTONS_NOT_FOUND' };
  const zoneWidth = zoneRight - zoneLeft + 1;
  // A pill row carries ~9 % of the panel width in red; a stray pet petal or a
  // HUD dot stays under 2 %.
  const redFloor = Math.max(6, Math.round(zoneWidth * 0.04));

  // Row selection: rows that contain ANY pill pixel (≥1 % of the panel width
  // in red). The pill pair spans 0.86–0.95 of the panel height on every
  // fixture; rows below 0.95 are the shadow/anti-aliasing tail. We take a
  // contiguous run around the densest row instead of a fixed offset, so a
  // half-size window (h 194) and a full window (h 364) agree.
  // Decline lives in the LEFT half; the right edge of the panel carries a
  // reddish trim on several skins (measured: x 0.94–1.0 of the panel), which
  // pulled the red centroid past the middle and produced BUTTONS_ORDER. The
  // Decline scan is therefore restricted to the left half, Accept to the right.
  const declineLeft = panel.x + Math.round(panel.width * BUTTON_ZONE_LEFT);
  const declineRight = panel.x + Math.round(panel.width * 0.52);
  let densestY = -1;
  let densestCount = 0;
  const rowCounts = [];
  for (let y = zoneTop; y <= zoneBottom; y += 1) {
    let count = 0;
    let sumX = 0;
    for (let x = declineLeft; x <= declineRight; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      if (softRedButton(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) {
        count += 1;
        sumX += x;
      }
    }
    rowCounts.push({ y, count, sumX });
    if (count > densestCount) {
      densestCount = count;
      densestY = y;
    }
  }
  const anyRedFloor = Math.max(4, Math.round((declineRight - declineLeft) * 0.02));
  if (densestY < 0 || densestCount < anyRedFloor) return { open: false, reason: 'BUTTONS_NOT_FOUND' };

  // Pill rows: neighbours of the densest row that still carry red, grown up and
  // down while the row keeps at least a quarter of the densest count (the pill
  // edges). This stops at the empty row right below the pills.
  const growFloor = Math.max(3, Math.round(densestCount * 0.2));
  let topIdx = rowCounts.findIndex((r) => r.y === densestY);
  let bottomIdx = topIdx;
  while (topIdx > 0 && rowCounts[topIdx - 1].count >= growFloor) topIdx -= 1;
  while (bottomIdx + 1 < rowCounts.length && rowCounts[bottomIdx + 1].count >= growFloor) bottomIdx += 1;
  const pillRows = rowCounts.slice(topIdx, bottomIdx + 1);
  const pillTop = pillRows[0].y;
  const pillBottom = pillRows[pillRows.length - 1].y;
  if (pillBottom - pillTop < Math.max(6, Math.round(panel.height * 0.02))) {
    return { open: false, reason: 'BUTTONS_NOT_FOUND' };
  }
  // Decline: instead of one "widest run" (which a neighbouring UI element can
  // stretch), take the MEDIAN red width over the pill rows and require the pill
  // to sit in the left half of the panel. Night/snow frames squeeze the pill and
  // the old aspect filter (w/h ≥ 1.2) rejected them; position + density do not
  // depend on the pill's exact shape.
  const redRows = pillRows.filter((r) => r.count >= redFloor).map((r) => ({ y: r.y, count: r.count, cx: r.sumX / r.count - panel.x }));
  const medianOf = (values) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  };
  const declineWidth = medianOf(redRows.map((r) => r.count));
  const declineCx = medianOf(redRows.map((r) => r.cx));
  if (!redRows.length) return { open: false, reason: 'BUTTONS_NOT_FOUND' };
  if (declineWidth < Math.max(10, Math.round(panel.width * 0.05))) {
    return { open: false, reason: 'BUTTONS_GEOMETRY' };
  }
  if (declineCx > panel.width * 0.5) return { open: false, reason: 'BUTTONS_ORDER' };
  const decline = {
    x: panel.x + Math.round(declineCx - declineWidth / 2),
    y: pillTop,
    width: Math.round(declineWidth),
    height: pillBottom - pillTop + 1,
    count: Math.round(declineWidth) * (pillBottom - pillTop + 1),
    cx: panel.x + declineCx,
    cy: (pillTop + pillBottom) / 2
  };

  // Accept must sit in the right half. Its pill is the same dark grey as the
  // cell borders, so the search uses the widest accept-run per row and the
  // median across the pill rows, restricted to the right half.
  const acceptLeft = panel.x + Math.round(panel.width * 0.5);
  const acceptRight = panel.x + Math.round(panel.width * 0.99) - 1;
  const acceptWidths = [];
  let acceptCxSum = 0;
  let acceptCxCount = 0;
  let acceptBestRow = null;
  for (let y = pillTop; y <= pillBottom; y += 1) {
    let runStart = -1;
    let bestRun = null;
    for (let x = acceptLeft; x <= acceptRight + 1; x += 1) {
      let inside = false;
      if (x <= acceptRight) {
        const p = (y * bitmap.width + x) * 3;
        inside = isAcceptButton(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2]);
      }
      if (inside) {
        if (runStart < 0) runStart = x;
      } else if (runStart >= 0) {
        const width = x - runStart;
        if (!bestRun || width > bestRun.width) bestRun = { x: runStart, width };
        runStart = -1;
      }
    }
    if (bestRun && bestRun.width >= Math.max(8, Math.round(panel.width * 0.03))) {
      acceptWidths.push(bestRun.width);
      acceptCxSum += bestRun.x + bestRun.width / 2;
      acceptCxCount += 1;
      if (!acceptBestRow || bestRun.width > acceptBestRow.width) acceptBestRow = { ...bestRun, y };
    }
  }
  if (!acceptWidths.length || !acceptBestRow) return { open: false, reason: 'BUTTONS_NOT_FOUND' };
  const acceptWidth = medianOf(acceptWidths);
  const acceptCx = acceptCxSum / acceptCxCount;
  const accept = {
    x: Math.round(acceptCx - acceptWidth / 2),
    y: pillTop,
    width: Math.round(acceptWidth),
    height: pillBottom - pillTop + 1,
    count: Math.round(acceptWidth) * (pillBottom - pillTop + 1),
    cx: acceptCx,
    cy: (pillTop + pillBottom) / 2
  };
  if (acceptCx <= decline.cx) return { open: false, reason: 'BUTTONS_ORDER' };

  const commonBottom = Math.min(decline.y + decline.height, accept.y + accept.height);
  const commonTop = Math.max(decline.y, accept.y);
  if (commonBottom - commonTop < Math.min(decline.height, accept.height) * 0.4) {
    return { open: false, reason: 'BUTTONS_GEOMETRY' };
  }

  const grid = findGridArea(bitmap, panel, headerBottom, Math.min(decline.y, accept.y));
  if (!grid) return { open: false, reason: 'GRID_GEOMETRY' };

  const frame = { x: panel.x, y: panel.y, width: panel.width, height: panel.height };
  frame.gridTop = grid.top;
  frame.gridBottom = grid.bottom;
  frame.headerBottom = headerBottom;
  // 0.9.37: внешний ободок (жёлто-оранжевая окантовка трейда с другом) —
  // независимый от panelBox зонд. Панель ищется по серому и ободок в неё не
  // входит, поэтому единственный способ отличить «с другом» от «с незнакомцем»
  // — смотреть наружу от кромки панели.
  const rimInfo = detectOuterRim(bitmap, panel);
  frame.rim = rimInfo.rim;
  frame.rimWidths = rimInfo.rimWidths;
  frame.outerFrame = null;
  frame.source = 'panel';

  // 0.9.28: центральный якорь TRADE + стрелки. Блок надписи «TRADE» и двух
  // круглых стрелок между сетками — единственный элемент карточки трейда,
  // нарисованный поверх непрозрачной серой панели и не зависящий от 3D-мира.
  // Он даёт (а) истинную вертикальную ось карточки и (б) истинную высоту
  // строки ячейки, поэтому сетка 18 слотов не съезжает при повороте камеры
  // за рамками окна. Когда якорь не виден (старые скины, кастомная тема,
  // синтетическая фикстура) геометрия остаётся ровно такой, как раньше.
  const anchor = detectTradeAnchor(bitmap, {
    left: frame.x,
    right: frame.x + frame.width,
    top: grid.top,
    bottom: grid.bottom,
    cellH: (grid.bottom - grid.top) / 3
  });
  if (anchor) frame.anchor = anchor;

  return {
    open: true,
    reason: 'TRADE_OPEN',
    frame,
    buttons: { decline, accept }
  };
}

function largestComponent(mask, bitmap, rect) {
  const r = toRect(rect, bitmap);
  const w = r.width;
  const h = r.height;
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = ((r.y + y) * bitmap.width + r.x + x) * 3;
      if (mask(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) cells[y * w + x] = 1;
    }
  }

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let best = null;

  for (let i = 0; i < cells.length; i += 1) {
    if (!cells[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = i;
    tail += 1;
    visited[i] = 1;
    let count = 0;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;

    while (head < tail) {
      const index = queue[head];
      head += 1;
      const cx = index % w;
      const cy = (index - cx) / w;
      count += 1;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const neighbours = [cx + 1, cx - 1, cx, cx];
      const rows = [cy, cy, cy + 1, cy - 1];
      for (let n = 0; n < 4; n += 1) {
        const nx = neighbours[n];
        const ny = rows[n];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (!cells[ni] || visited[ni]) continue;
        visited[ni] = 1;
        queue[tail] = ni;
        tail += 1;
      }
    }

    if (!best || count > best.count) {
      best = {
        count,
        x: r.x + minX,
        y: r.y + minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        cx: r.x + (minX + maxX) / 2,
        cy: r.y + (minY + maxY) / 2
      };
    }
  }
  return best;
}

function detectTradeWindow(bitmap) {
  if (!bitmap || !bitmap.width || !bitmap.height || !bitmap.data) {
    return { open: false, reason: 'BAD_BITMAP' };
  }
  const w = bitmap.width;
  const h = bitmap.height;
  // 0.9.20: panel anchors first — the current Adopt Me! window has no yellow
  // bead frame, and a fully empty trade must still be detected. The legacy
  // yellow-ring path stays as the second attempt because older captures and
  // skins still draw it.
  const anchored = detectPanelTradeWindow(bitmap);
  if (anchored.open) return anchored;
  const roi = {
    x: Math.round(w * PANEL_ROI.x0),
    y: Math.round(h * PANEL_ROI.y0),
    width: Math.round(w * (PANEL_ROI.x1 - PANEL_ROI.x0)) - 1,
    height: Math.round(h * (PANEL_ROI.y1 - PANEL_ROI.y0)) - 1
  };
  if (roi.width < 40 || roi.height < 40) return { open: false, reason: 'PANEL_NOT_FOUND' };

  // The yellow outer frame is one large connected component (an overlay can
  // cut a few pixels, but the ring stays connected in practice).
  const yellow = largestComponent(isYellowFrame, bitmap, roi);
  if (!yellow || yellow.count < 300) return { open: false, reason: 'FRAME_NOT_FOUND' };
  if (yellow.width < w * 0.25 || yellow.height < h * 0.15) return { open: false, reason: 'FRAME_GEOMETRY' };
  const outerAspect = yellow.width / yellow.height;
  if (outerAspect < 1.0 || outerAspect > 3.0) return { open: false, reason: 'FRAME_GEOMETRY' };

  const frame = insetYellowBorder(bitmap, {
    x: yellow.x,
    y: yellow.y,
    width: yellow.width,
    height: yellow.height
  });
  const aspect = frame.width / frame.height;
  if (aspect < 1.0 || aspect > 2.6) return { open: false, reason: 'PANEL_GEOMETRY' };
  if (frame.width < w * 0.2 || frame.height < h * 0.12) return { open: false, reason: 'PANEL_GEOMETRY' };

  const headerBottom = detectHeaderBottom(bitmap, frame);
  if (!panelLooksGray(bitmap, frame, headerBottom)) {
    return { open: false, reason: 'PANEL_NOT_GRAY', frame };
  }

  const buttonArea = {
    x: frame.x + Math.round(frame.width * 0.04),
    y: frame.y + Math.round(frame.height * 0.82),
    width: Math.round(frame.width * 0.92),
    height: Math.round(frame.height * 0.17)
  };
  const decline = largestComponent(isRedButton, bitmap, buttonArea);
  const accept = largestComponent(isGreenButton, bitmap, buttonArea);

  const minButtonPixels = Math.max(40, Math.round(frame.width * frame.height * 0.0008));
  if (!decline || !accept || decline.count < minButtonPixels || accept.count < minButtonPixels) {
    return { open: false, reason: 'BUTTONS_NOT_FOUND', frame };
  }
  if (decline.cx >= accept.cx) return { open: false, reason: 'BUTTONS_ORDER', frame };
  if (decline.width / decline.height < 1.3 || accept.width / accept.height < 1.3) {
    return { open: false, reason: 'BUTTONS_GEOMETRY', frame };
  }
  const areaRatio = (decline.width * decline.height) / Math.max(1, accept.width * accept.height);
  if (areaRatio < 0.35 || areaRatio > 2.85) return { open: false, reason: 'BUTTONS_GEOMETRY', frame };
  if (Math.abs(decline.cy - accept.cy) > Math.max(decline.height, accept.height) * 0.7) {
    return { open: false, reason: 'BUTTONS_GEOMETRY', frame };
  }

  const buttonTop = Math.min(decline.y, accept.y);
  const detectedGrid = detectGridVertical(bitmap, frame, headerBottom, buttonTop);
  const gridTop = detectedGrid ? detectedGrid.top : Math.round(headerBottom + frame.height * GRID.topGap);
  const gridBottom = detectedGrid ? detectedGrid.bottom : Math.round(buttonTop - frame.height * GRID.bottomGap);
  if (gridBottom - gridTop < frame.height * 0.3) {
    return { open: false, reason: 'GRID_GEOMETRY', frame };
  }

  frame.gridTop = gridTop;
  frame.gridBottom = gridBottom;
  frame.headerBottom = headerBottom;
  // 0.9.37: legacy-путь тоже отдаёт зонд ободка (yellow-ring кадры старых кож).
  const legacyRim = detectOuterRim(bitmap, frame);
  frame.rim = legacyRim.rim;
  frame.rimWidths = legacyRim.rimWidths;
  frame.outerFrame = {
    x: yellow.x,
    y: yellow.y,
    width: yellow.width,
    height: yellow.height
  };

  return {
    open: true,
    reason: 'TRADE_OPEN',
    frame,
    buttons: { decline, accept }
  };
}

// Vertical light scrollbar at the right edge of a 3×3 grid (>= 9 items). When a
// side overflows, Adopt Me! draws a near-white track down the right edge of that
// grid and narrows the columns to make room. Returns the strip width in px (0
// when absent).
//
// A scrollbar must NOT be confused with bright pet art inside an occupied cell,
// which is the dominant case on a fully-occupied 3×3 grid. Three conditions keep
// it strict: (1) the strip is narrow (≤ 14 px, well under a ~70–80 px cell);
// (2) it is BRIGHT (>= 236) for almost the whole grid height; (3) the column
// immediately to its LEFT is NOT bright (a panel/separator gap), which pet art
// feeding the edge does not have. Every calibrated fixture returns 0 here.
// 0.9.25: geometry is invariant to resolution and Windows DPI — every threshold
// that used to be a fixed pixel count is now a fraction of the trade-panel width
// (the real scale reference: the panel is drawn at the same relative size on
// 720p/1080p/1440p/4K and scales with the display scale factor), or of the
// captured bitmap width where no panel exists yet.
//   SCROLLBAR_MIN_WIDTH_RATIO — 4 px on a 1100 px frame, 14 px at 4K;
//   SCROLLBAR_MAX_WIDTH_RATIO — a bar is never wider than ~0.116 of a cell;
//   minPanelWidthFor / minPanelHeightFor — the smallest scannable panel
//   (140 × 84 px), i.e. a tiny dragged-down window.
// 0.9.37: полоса прокрутки у Adopt Me! уже 3–4 px на 1080p — прежний порог
// 0.0036 × W (2.3 px на 652 px панели) численно проходил, но stripBright >= 0.82
// отсекал реальные полосы на всех живых кадрах (0 детектов на 60 фикстурах).
// Сдвигаем ONLY нижнюю границу: 0.005 × W (= 3.2 px на 652 px) и жёсткий пол 3 px.
const SCROLLBAR_MIN_WIDTH_RATIO = 0.005;
const SCROLLBAR_MAX_WIDTH_RATIO = 0.35; // × cell width
const SCROLLBAR_MAX_OF_SIDE = 0.15; // never consume more than 15 % of a side

function scrollbarWidthFor(bitmap, side, top, bottom, baseCellW) {
  if (!bitmap || bottom - top <= 0) return 0;
  const cellW = baseCellW || (side.right - side.left) / 3;
  const sideW = side.right - side.left;
  // Bounds derived from the geometry, not from pixels: the floor is a small
  // share of the bitmap width, the ceiling is a share of the cell (a real bar is
  // ~10-14 % of a cell) and never more than 15 % of the whole side.
  const minWidth = Math.max(3, Math.round(bitmap.width * SCROLLBAR_MIN_WIDTH_RATIO));
  const maxWidth = Math.max(4, Math.min(
    Math.round(cellW * SCROLLBAR_MAX_WIDTH_RATIO),
    Math.round(sideW * SCROLLBAR_MAX_OF_SIDE)
  ));
  // Only the outer ~0.4 cell can hold a scrollbar; scanning further left would
  // reach the pet art inside the third column.
  const scanFrom = Math.max(Math.round(side.left), Math.round(side.right - cellW * 0.4));
  const scanTo = Math.round(side.right);
  const brightShare = (x) => {
    let bright = 0;
    let n = 0;
    for (let y = top; y < bottom; y += 2) {
      const p = (y * bitmap.width + x) * 3;
      const r = bitmap.data[p];
      const g = bitmap.data[p + 1];
      const b = bitmap.data[p + 2];
      n += 1;
      if (r >= 236 && g >= 236 && b >= 236) bright += 1;
    }
    return n ? bright / n : 0;
  };
  // Right-most contiguous run of near-white columns.
  let runEnd = -1;
  let runStart = -1;
  for (let x = scanTo - 1; x >= scanFrom; x -= 1) {
    if (brightShare(x) >= 0.82) {
      if (runEnd < 0) runEnd = x;
      runStart = x;
    } else if (runEnd >= 0) {
      break;
    }
  }
  if (runEnd < 0) return 0;
  const width = runEnd - runStart + 1;
  if (width < minWidth || width > maxWidth) return 0;
  // Require a non-bright separator directly left of the strip.
  if (runStart - 1 >= Math.round(side.left) && brightShare(runStart - 1) >= 0.5) return 0;
  return width;
}

function slotsForWindow(frame, bitmap) {
  const slots = [];
  const detectedTop = frame.gridTop !== undefined
    ? frame.gridTop
    : frame.y + frame.height * (GRID.headerFallback + GRID.topGap);
  const detectedBottom = frame.gridBottom !== undefined
    ? frame.gridBottom
    : frame.y + frame.height * 0.8;

  const leftEdge = frame.x + frame.width * GRID.padX;
  const rightEdge = frame.x + frame.width * (1 - GRID.padX);
  const gap = frame.width * GRID.centerGap;

  // 0.9.28: центральный якорь TRADE подтягивает ось карточки. Середина панели
  // и ось капсулы расходятся максимум на 2.5 px на живых кадрах; если якорь
  // найден, делим сетки по его оси, а не по геометрической середине панели.
  // Привязка к непрозрачной панели означает, что поворот 3D-камеры за
  // пределами карточки не сдвигает ни одну ячейку.
  const anchor = frame.anchor && Number.isFinite(frame.anchor.axisX) ? frame.anchor : null;
  const center = anchor ? anchor.axisX : frame.x + frame.width / 2;

  // 0.9.29: вертикаль берётся из ТОГО ЖЕ якоря. Профиль строк смотрит на
  // пиксели ячеек, поэтому 9-й пет (полоса прокрутки, отступ внутренней
  // карточки) сдвигает gridTop/gridBottom на десятки пикселей и те же иконки
  // читаются другими петами. Капсула ⇄ нарисована на непрозрачной панели:
  // её середина = середина сетки, высота = реальная высота строки ячейки.
  // Профиль принимается, только если он согласуется с якорем (допуск 4.5 %,
  // по калибровке живых кадров; больше — значит профиль поехал).
  let top = detectedTop;
  let bottom = detectedBottom;
  if (anchor && Number.isFinite(anchor.axisY) && anchor.rowH > 0 && detectedBottom > detectedTop) {
    const detectedRowH = (detectedBottom - detectedTop) / 3;
    const offBy = Math.abs(detectedRowH - anchor.rowH) / anchor.rowH;
    if (offBy > ANCHOR_ROWH_TOLERANCE) {
      // Верх и низ — от ЯКОРЯ (растёт вниз от верха сетки, не «раздувается»
      // вокруг середины), высота строки — калиброванный размер.
      const rowH = anchor.rowH * ANCHOR_SCALE_CORRECTION;
      top = Math.round(anchor.pillTop - rowH);
      bottom = Math.round(anchor.pillTop + rowH * 2);
    }
  }

  const sides = [
    { side: 'offer', left: leftEdge, right: center - gap / 2 },
    { side: 'want', left: center + gap / 2, right: rightEdge }
  ];

  // Independent per-side scrollbar squeeze. The 3-column span is computed
  // exactly as before (`leftEdge`, `center ± gap/2`, `rightEdge`), and a side is
  // narrowed ONLY when a real scrollbar strip is detected inside its outer edge.
  // With no scrollbar the geometry is byte-identical to the original code, so
  // every calibrated frame keeps its slot centres.
  const baseCellW = (sides[0].right - sides[0].left) / 3;
  for (const side of sides) {
    const barW = frame.scrollbar === false ? 0 : scrollbarWidthFor(bitmap, side, top, bottom, baseCellW);
    if (barW > 0) {
      side.right -= barW;
      side.scrollbar = barW;
    }
  }

  const cellH = (bottom - top) / 3;

  for (const side of sides) {
    const cellW = (side.right - side.left) / 3;
    const insetX = cellW * GRID.inset;
    const insetY = cellH * GRID.inset;
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        slots.push({
          side: side.side,
          row,
          col,
          rect: {
            x: side.left + col * cellW + insetX,
            y: top + row * cellH + insetY,
            width: cellW - insetX * 2,
            height: cellH - insetY * 2
          }
        });
      }
    }
  }
  return slots;
}

// ---------------------------------------------------------------------------
// Cells, badges and item fingerprints
// ---------------------------------------------------------------------------

function classifyBadge(r, g, b) {
  const gates = [];
  // Mega is violet: blue always dominates red by a wide margin
  // (live ≈ 150, 75, 235; 0.7.0 measured ≈ 145, 90, 210).
  if (b > 160 && r > 105 && g < 140 && b > r + 25) gates.push('M');
  // Neon is lime-green, not pure green: the live 0.7.1 badge measures
  // ≈ (150, 202, 83), so the old `r < 120` gate silently dropped every N.
  // G must dominate both R and B; B stays low to keep panel grey out.
  if (g > 165 && g - r > 30 && g - b > 70 && b < 150) gates.push('N');
  // Fly is mid-blue (live ≈ 74, 164, 207) or the saturated blue of old icons.
  if (b > 175 && r < 110 && g < 200 && b - g > 25) gates.push('F');
  // Ride is a saturated crimson-pink ring (live ≈ 235, 65, 135):
  //   R > 195, G < 110, B 100…190 and R − G > 100.
  // The B ceiling plus the R − G contrast keep M (B > R, RGB ≈ 150, 75, 235)
  // and the white "R" glyph / grey panel out of this gate entirely.
  if (r > 195 && g < 110 && b >= 100 && b <= 190 && (r - g) > 100) gates.push('R');
  if (!gates.length) return null;
  if (gates.length === 1) return gates[0];

  // Anti-aliased badge edges can satisfy two gates; pick the closest palette.
  let best = null;
  let bestDist = Infinity;
  for (const type of gates) {
    for (const color of BADGE_COLORS[type]) {
      const dr = r - color.r;
      const dg = g - color.g;
      const db = b - color.b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        best = type;
      }
    }
  }
  return best;
}

function isAddGreen(r, g, b) {
  return g > 160 && r < 90 && b < 90;
}

// Cell kinds. PLUS_BUTTON is the "+" add-slot button: it must never reach the
// fingerprint matcher, otherwise a bright-green button is reported as a pet.
const CELL_KIND = {
  EMPTY: 'empty',
  PLUS_BUTTON: 'PLUS_BUTTON',
  OCCUPIED: 'occupied'
};

// The live "+" button is a saturated add-green square (RGB ~ 75,195,70) with a
// white cross in the middle and a dark-grey rim. Both dilute the cell mean, so
// a mean-colour test alone let the button through as `occupied`. Counting the
// share of saturated green pixels over the WHOLE cell is immune to that: the
// button stays ~0.70-0.80 green, while pet artwork on a light tile sits far
// below the 0.28 cutoff.
const PLUS_GREEN_RATIO = 0.28;

// Pixel gate for the "+" green. Deliberately tight on red/blue so the white
// cross and the dark rim are not counted as green.
function isPlusGreen(r, g, b) {
  return g > 160 && r < 115 && b < 105 && g - r > 50;
}

// Whole-cell statistics: mean RGB, spread over all channels and the share of
// "+" green pixels. A slot has exactly three kinds, and the mean colour tells
// them apart without depending on how much light tile a large pet leaves over.
//
// `inset` is the share of the cell trimmed off every edge before the mean/std
// are taken. The live slot has a 2–3 px dark rim and dark rounded corners: on
// an otherwise flat 148,153,147 tile those ~8 % of dark pixels pushed the
// whole-cell std to 27–33 and every empty slot was classified as occupied
// (the "Gummy Guana on a blank tile" false positive). Measuring the inner
// core fixes that without weakening the pet test, which reads the artwork
// pixels that always live inside the core.
function cellStats(bitmap, rect, inset) {
  const outer = toRect(rect, bitmap);
  const pad = inset === undefined ? 0 : Math.round(Math.min(outer.width, outer.height) * inset);
  const r = {
    x: outer.x + pad,
    y: outer.y + pad,
    width: Math.max(1, outer.width - pad * 2),
    height: Math.max(1, outer.height - pad * 2)
  };
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumR2 = 0;
  let sumG2 = 0;
  let sumB2 = 0;
  let green = 0;
  let total = 0;
  // Brightness histogram (16 levels) to find the modal tile colour, then count
  // pixels that sit far away from it — the outlier share is what separates a
  // blank tile with its inner shadow from real artwork.
  const hist = new Uint32Array(16);
  for (let y = r.y; y < r.y + r.height; y += 1) {
    for (let x = r.x; x < r.x + r.width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      const pr = bitmap.data[p];
      const pg = bitmap.data[p + 1];
      const pb = bitmap.data[p + 2];
      sumR += pr;
      sumG += pg;
      sumB += pb;
      sumR2 += pr * pr;
      sumG2 += pg * pg;
      sumB2 += pb * pb;
      if (isPlusGreen(pr, pg, pb)) green += 1;
      hist[Math.min(15, Math.round((pr + pg + pb) / 3 / 16))] += 1;
      total += 1;
    }
  }
  let modeBin = 0;
  for (let i = 1; i < 16; i += 1) if (hist[i] > hist[modeBin]) modeBin = i;
  const modeLevel = modeBin * 16 + 8;
  let outliers = 0;
  for (let y = r.y; y < r.y + r.height; y += 1) {
    for (let x = r.x; x < r.x + r.width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      const lum = (bitmap.data[p] + bitmap.data[p + 1] + bitmap.data[p + 2]) / 3;
      if (Math.abs(lum - modeLevel) > 45) outliers += 1;
    }
  }
  const n = total || 1;
  const mean = { r: sumR / n, g: sumG / n, b: sumB / n };
  const varR = Math.max(0, sumR2 / n - mean.r * mean.r);
  const varG = Math.max(0, sumG2 / n - mean.g * mean.g);
  const varB = Math.max(0, sumB2 / n - mean.b * mean.b);
  return {
    total: n,
    mean,
    std: Math.sqrt((varR + varG + varB) / 3),
    spread: Math.max(mean.r, mean.g, mean.b) - Math.min(mean.r, mean.g, mean.b),
    greenRatio: green / n,
    outlierRatio: outliers / n
  };
}

// 0.9.39: привести захваченный кроп слота к эталонному белому фону БАЗЫ, не
// трогая пиксели предмета. Сдвиг: new = 255 − (255 − old)·255/(255 − bg).
//   * пиксель фона (old = bg) становится ровно 255;
//   * пиксель предмета сохраняет свою «тёмность относительно фона», поэтому
//     контраст силуэта не теряется, а произвольный тёмный слот (bg ≈ 48) не
//     проваливается в клиппинг;
//   * только осветление: если фон уже ярче эталона (белые/светлые иконки на
//     белом), пиксели не затемняются, чтобы не «съесть» светлый предмет.
function alignBackgroundToWhite(crop, background) {
  const levels = [background.r, background.g, background.b];
  for (let ch = 0; ch < 3; ch += 1) {
    const bg = Math.max(16, Math.min(224, levels[ch]));
    const span = 255 - bg;
    if (span <= 8) continue;
    const gain = 255 / span;
    for (let i = ch; i < crop.data.length; i += 3) {
      const old = crop.data[i];
      if (old >= 255) continue;
      const lifted = 255 - (255 - old) * gain;
      if (lifted > old) crop.data[i] = lifted > 255 ? 255 : Math.round(lifted);
    }
  }
}

// Ordered rules from the live 2026 UI (0.7.5 reordered):
//   1. "+" BUTTON - more than 28 % of the whole cell is saturated add-green
//      (greenRatio > 0.28). The white cross and the dark rim dilute the mean
//      but not the pixel share, so the button is always cut off here and can
//      never be reported as a pet.
//   2. EMPTY - the mean sits on the flat empty-slot grey (≈149,153,147; the
//      older tiles measured ≈127): channel spread and pixel std stay low
//      because nothing is drawn on the tile.
//   3. "+" BUTTON (legacy mean test) - a tile whose mean colour is still the
//      bright add-green (G > 155, R < 95, B < 95). Kept for a button whose
//      green drifted out of the pixel gate above.
//   4. OCCUPIED - everything else. A big dark pet can cover most of the light
//      tile, so "how much white background is left" is not a usable test; any
//      tile with artwork on it is occupied.
const CELL_CORE_INSET = 0.13;

// 0.9.39: резкость краёв силуэта — защита пустых слотов от «просвечивания»
// (Spectate: мир виден через серую ячейку как мягкое полупрозрачное пятно).
// Иконки в игре — 64–128 px спрайты с чёткими пиксельными краями; просвет мира
// приходит с масштабированием/блюром, и его переходы плавные.
//
// Метрика (после провала теста плоского тайла): средний модуль второй
// производной яркости по 4 направлениям для «фехтованных» границ (Ridge).
// Резкий край иконки даёт 5–10, размытый просвет — 0–1.4 на шкале контраста
// к фону тайла (darkSpan), поэтому порог 2.0 делит их с широким запасом.
//
// Калибровка (модель кропа readSlot, 944 иконки): оба слота детектят 100 %
// иконок; просвет α=0.15…0.30 даёт Ridge ≤1.4 при любом фоне.
const EDGE_RIDGE_MIN = 2.0;
// 0.9.39: контраст силуэта — максимальное отклонение пикселя от фона ячейки
// (по любому каналу, ×2). Реальная иконка имеет насыщенный пиксельный край
// (тёмная обводка, контрастные детали); просвет мира вплетён в тайл с альфой
// ~0.22 и не даёт ни одного пикселя дальше 98. Порог 120 — между ними.
const SOLID_CONTRAST_MIN = 120;

function cellPeakSpan(bitmap, rect, background) {
  const r = toRect(rect, bitmap);
  const pad = Math.round(Math.min(r.width, r.height) * CELL_CORE_INSET);
  const x0 = r.x + pad;
  const y0 = r.y + pad;
  const x1 = Math.max(x0 + 1, r.x + r.width - pad);
  const y1 = Math.max(y0 + 1, r.y + r.height - pad);
  const br = background ? background.r : 149;
  const bg = background ? background.g : 153;
  const bb = background ? background.b : 147;
  let peak = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      const dr = Math.abs(bitmap.data[p] - br);
      const dg = Math.abs(bitmap.data[p + 1] - bg);
      const db = Math.abs(bitmap.data[p + 2] - bb);
      const d = Math.max(dr, dg, db) * 2;
      if (d > peak) peak = d;
    }
  }
  return peak;
}

function cellEdgeSharpness(bitmap, rect, background) {
  const r = toRect(rect, bitmap);
  const pad = Math.round(Math.min(r.width, r.height) * CELL_CORE_INSET);
  const x0 = r.x + pad;
  const y0 = r.y + pad;
  const x1 = Math.max(x0 + 2, r.x + r.width - pad);
  const y1 = Math.max(y0 + 2, r.y + r.height - pad);
  const bgLum = background
    ? 0.299 * background.r + 0.587 * background.g + 0.114 * background.b
    : 0;
  const span = (x, y) => {
    const p = (y * bitmap.width + x) * 3;
    const lum = 0.299 * bitmap.data[p] + 0.587 * bitmap.data[p + 1] + 0.114 * bitmap.data[p + 2];
    return Math.max(0, bgLum - lum) * 2;
  };
  let sum = 0;
  let count = 0;
  for (let y = y0 + 1; y < y1 - 1; y += 1) {
    for (let x = x0 + 1; x < x1 - 1; x += 1) {
      const c = span(x, y);
      const left = span(x - 1, y);
      const right = span(x + 1, y);
      const up = span(x, y - 1);
      const down = span(x, y + 1);
      const ridge = Math.min(Math.abs(2 * c - left - right), Math.abs(2 * c - up - down));
      if (ridge > 0.6) {
        sum += ridge;
        count += 1;
      }
    }
  }
  return count ? sum / count : 0;
}

function classifyCell(bitmap, rect) {
  // Green share is measured over the whole cell (the "+" fills it edge to edge).
  // Flatness is measured on the inner core, and with an outlier share instead
  // of std: the empty Adopt Me tile is not flat — it carries a soft inner
  // shadow and a 1 px highlight ring, so ~8–10 % of the core pixels sit ~100
  // grey levels away from the tile colour. A std test reads those as artwork.
  // `outlierRatio` (share of pixels > 45 levels off the modal tile colour)
  // stays ~0.10 on a blank tile and 0.35+ on any pet silhouette.
  const stats = cellStats(bitmap, rect);
  const core = cellStats(bitmap, rect, CELL_CORE_INSET);
  // Фон тайла для метрики резкости: модальная яркость кропа (серый слот ≈149,
  // тёмный слот Spectate — темнее, белый — 255). Берётся один раз, чтобы шкала
  // «контраст к фону» была общей для любой подсветки.
  const background = estimateBackground((() => {
    const crop = cropRgb(bitmap, rect);
    return crop.data;
  })(), Math.max(1, Math.round(toRect(rect, bitmap).width)), Math.max(1, Math.round(toRect(rect, bitmap).height)));
  const merged = {
    total: stats.total,
    mean: stats.mean,
    std: core.std,
    spread: core.spread,
    greenRatio: stats.greenRatio,
    outlierRatio: core.outlierRatio,
    core
  };
  if (stats.greenRatio > PLUS_GREEN_RATIO) return { kind: CELL_KIND.PLUS_BUTTON, stats: merged };
  const { r, g, b } = stats.mean;
  const greyish = r >= 108 && r <= 195 && g >= 108 && g <= 195 && b >= 108 && b <= 195;
  if (greyish && core.spread <= 22 && core.outlierRatio <= 0.22) return { kind: CELL_KIND.EMPTY, stats: merged };
  if (g > 155 && r < 95 && b < 95) return { kind: CELL_KIND.PLUS_BUTTON, stats: merged };
  // 0.9.39: всё, что не прошло тест плоского тайла, ещё не значит «предмет».
  // Полупрозрачный просвет мира сквозь пустую ячейку (Spectate) даёт мягкие
  // переходы: средняя резкость 11–14 против 21+ у самой бледной иконки.
  // Проверяем только после остальных правил, чтобы не трогать «+» и empty.
  const sharpness = cellEdgeSharpness(bitmap, rect, background);
  merged.sharpness = Math.round(sharpness * 10) / 10;
  // 0.9.39: решающий признак просвета — КОНТРАСТ от фона тайла. У реальной
  // иконки предмет заметно темнее/светлее тайла (пиксельный край, обводка), у
  // просвета мира весь силуэт вплетён в тайл с альфой 0.18–0.30 и ни один
  // пиксель не уходит от фона дальше 98 (×2). Измерено на 944 иконках (серый и
  // белый слот): peak ≥ 212. Порог 120 лежит между ними с запасом.
  // Ridge просвет проходит на крупных деталях силуэта, поэтому резкость сама
  // по себе его не отсекает — решает именно контраст.
  const peakSpan = cellPeakSpan(bitmap, rect, background);
  merged.peak = Math.round(peakSpan);
  if (peakSpan < SOLID_CONTRAST_MIN) return { kind: CELL_KIND.EMPTY, stats: merged };
  return { kind: CELL_KIND.OCCUPIED, stats: merged };
}

function badgeDistance(type, r, g, b) {
  let best = Infinity;
  for (const color of BADGE_COLORS[type]) {
    const dr = r - color.r;
    const dg = g - color.g;
    const db = b - color.b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < best) best = dist;
  }
  return Math.sqrt(best);
}

// A live badge is a small square glyph with a white letter punched out
// (M/F/R row measured at 14-16 px inside a 77 px cell, white share 0.09-0.30).
// Pet artwork that reaches the same corner is a solid blob with no white
// glyph, so the white share separates a real badge from a blue paw.
function whiteGlyphRatio(bitmap, x0, y0, width, height) {
  let white = 0;
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      const p = (y * bitmap.width + x) * 3;
      const r = bitmap.data[p];
      const g = bitmap.data[p + 1];
      const b = bitmap.data[p + 2];
      if (Math.min(r, g, b) > 185 && Math.max(r, g, b) - Math.min(r, g, b) < 25) white += 1;
    }
  }
  return white / Math.max(1, width * height);
}

// 0.9.39: доля светлых пикселей в диафрагме вокруг компонента (белое кольцо
// Ride/Mega) и внутри его рамки (белая «клавиша»/буква). У сплошного цветного
// пятна раскраски пета оба значения у нуля; у настоящего значка — 0.15+.
function isBrightNeutral(r, g, b) {
  const mx = Math.max(r, g, b);
  return mx > 200 && mx - Math.min(r, g, b) < 60;
}

function brightPerimeterRatio(bitmap, x0, y0, w, h) {
  const gap = 2;
  let bright = 0;
  let total = 0;
  const check = (x, y) => {
    if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) return;
    const p = (y * bitmap.width + x) * 3;
    total += 1;
    if (isBrightNeutral(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) bright += 1;
  };
  for (let g = gap; g >= 1; g -= 1) {
    for (let x = x0 - g; x < x0 + w + g; x += 1) {
      check(x, y0 - g);
      check(x, y0 + h - 1 + g);
    }
    for (let y = y0; y < y0 + h; y += 1) {
      check(x0 - g, y);
      check(x0 + w - 1 + g, y);
    }
  }
  return total ? bright / total : 0;
}

function brightCoreRatio(bitmap, x0, y0, w, h) {
  const insetX = Math.max(1, Math.round(w * 0.15));
  const insetY = Math.max(1, Math.round(h * 0.15));
  let bright = 0;
  let total = 0;
  for (let y = y0 + insetY; y < y0 + h - insetY; y += 1) {
    for (let x = x0 + insetX; x < x0 + w - insetX; x += 1) {
      if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) continue;
      const p = (y * bitmap.width + x) * 3;
      total += 1;
      if (isBrightNeutral(bitmap.data[p], bitmap.data[p + 1], bitmap.data[p + 2])) bright += 1;
    }
  }
  return total ? bright / total : 0;
}

function badgeComponents(bitmap, rect, type, context = {}) {
  const r = toRect(rect, bitmap);
  const w = r.width;
  const h = r.height;
  const cellWidth = context.cellWidth || Math.round(w / 0.46);
    // A live badge glyph is a 14-16 px square on a 77 px cell (≈ 0.19); the
    // window spans 0.075…0.30 so both the small legacy rings (0.09) and the
    // large live glyphs (0.21) clear the gate.
    const minSide = Math.max(7, Math.round(cellWidth * 0.075));
    const maxSide = Math.max(12, Math.round(cellWidth * 0.30));
    const borderX = Math.max(0, Math.round(context.borderX || 0));
    const borderY = Math.max(0, Math.round(context.borderY || 0));
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = ((r.y + y) * bitmap.width + r.x + x) * 3;
      const pr = bitmap.data[p];
      const pg = bitmap.data[p + 1];
      const pb = bitmap.data[p + 2];
      if (classifyBadge(pr, pg, pb) !== type) continue;
      if (badgeDistance(type, pr, pg, pb) > BADGE_TOLERANCE[type]) continue;
      cells[y * w + x] = 1;
    }
  }

  // 3x3 morphological closing (dilate -> erode). Screenshot noise punches
  // salt-and-pepper holes into a ring that sits near the gate boundary, which
  // drops the bbox fill ratio under the 0.5 filter and silently kills the
  // badge. Closing repairs those holes without growing the blob's outer edge.
  const dilated = new Uint8Array(w * h);
  const closed = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let on = false;
      for (let dy = -1; dy <= 1 && !on; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (cells[yy * w + xx]) {
            on = true;
            break;
          }
        }
      }
      dilated[y * w + x] = on ? 1 : 0;
    }
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let on = true;
      for (let dy = -1; dy <= 1 && on; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) {
          on = false;
          break;
        }
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) {
            on = false;
            break;
          }
          if (!dilated[yy * w + xx]) {
            on = false;
            break;
          }
        }
      }
      closed[y * w + x] = on ? 1 : 0;
    }
  }

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const comps = [];
  const minArea = Math.max(15, Math.round(w * h * 0.002));

  for (let i = 0; i < cells.length; i += 1) {
    if (!closed[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = i;
    tail += 1;
    visited[i] = 1;
    let area = 0;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;

    while (head < tail) {
      const index = queue[head];
      head += 1;
      const cx = index % w;
      const cy = (index - cx) / w;
      area += 1;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const neighbours = [cx + 1, cx - 1, cx, cx];
      const rows = [cy, cy, cy + 1, cy - 1];
      for (let n = 0; n < 4; n += 1) {
        const nx = neighbours[n];
        const ny = rows[n];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (!closed[ni] || visited[ni]) continue;
        visited[ni] = 1;
        queue[tail] = ni;
        tail += 1;
      }
    }

    if (area < minArea) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    // A modifier badge is a small isolated glyph fully inside the badge band.
    // Anything clipped by the strip margin is a fragment of the pet's own
    // artwork rather than a badge; the guard is 1 px because the leftmost
    // badge of an MFR row starts at ~49 % of the cell and must survive.
    if (minX < borderX || minY < borderY) continue;
    const fill = area / (bw * bh);
    const aspect = bw / bh;
    // Live glyphs are square with a white letter punched out (fill 0.58-0.82);
    // solid legacy rings fill 0.9+. Anything below 0.42 or clearly non-square
    // is pet artwork (legs, wings, eyes), not a badge.
    if (fill < 0.42 || aspect < 0.72 || aspect > 1.45) continue;
    if (bw < minSide || bh < minSide) continue;
    // A badge glyph is at most ~30 % of the cell width, and never taller than
    // the whole scan strip. The limit is derived from the cell, not the strip:
    // a percentage of the strip would reject a legitimately large glyph while
    // still admitting a wide pet leg.
    if (bw > maxSide || bh > maxSide) continue;
    // Left two-thirds of the band also holds pet legs and paws. Real badges
    // there must show their white letter; a solid coloured blob is artwork.
    // The synthetic paw regression test and the badgeStats() full-width
    // sanity check do not set glyphCheck, so their fixtures stay valid.
    const compCentre = r.x + minX + bw / 2;
    const inLeftZone = context.cellLeft !== undefined
      ? compCentre - context.cellLeft < context.cellWidth * 0.62
      : minX < w * 0.66;
    if (context.glyphCheck && inLeftZone) {
      // Only the glyph's interior counts: a solid disc's bbox corners are
      // light tile background, which would otherwise read as a white letter.
      const insetX = Math.max(1, Math.round(bw * 0.15));
      const insetY = Math.max(1, Math.round(bh * 0.15));
      const glyph = whiteGlyphRatio(
        bitmap,
        r.x + minX + insetX,
        r.y + minY + insetY,
        Math.max(1, bw - insetX * 2),
        Math.max(1, bh - insetY * 2)
      );
      if (glyph < 0.08) continue;
    }
    // 0.9.39: у настоящего значка есть ещё один признак, которого нет у
    // раскраски пета — светлое обрамление по внешнему контуру: белое кольцо
    // Ride/Mega (пиксели ярче 200 сразу ЗА контуром кольца), белая «клавиша»
    // с буквой (сплошной белый фон внутри рамки). У сплошного цветного пятна
    // (голубые крылья Diamond Butterfly, зелёная шкура Nessie, пурпур Grave Owl)
    // по всему периметру — либо та же заливка, либо серый фон слота, и внутри
    // рамки нет ни одного белого пикселя. Гейт не зависит от того, нарисована
    // ли буква: диафрагма 2 px вокруг компонента + “белая сердцевина”.
    const ringBright = brightPerimeterRatio(bitmap, r.x + minX, r.y + minY, bw, bh);
    const coreBright = brightCoreRatio(bitmap, r.x + minX, r.y + minY, bw, bh);
    if (ringBright < BADGE_RING_BRIGHT_MIN && coreBright < BADGE_CORE_BRIGHT_MIN) continue;
    comps.push({ area, bw, bh, fill, x: r.x + minX, y: r.y + minY });
  }
  return comps;
}

function badgeStats(bitmap, rect, context = {}) {
  const counts = { M: 0, N: 0, F: 0, R: 0 };
  const comps = { M: [], N: [], F: [], R: [] };
  for (const type of ['M', 'N', 'F', 'R']) {
    comps[type] = badgeComponents(bitmap, rect, type, context);
    counts[type] = comps[type].reduce((sum, comp) => sum + comp.area, 0);
  }
  return {
    mods: ['M', 'N', 'F', 'R'].filter((type) => comps[type].length > 0),
    counts,
    components: comps
  };
}

// Replaces every detected badge box (padded by 2 px) with the tile background
// so the colour blob of an M/N/F/R glyph cannot sway the artwork fingerprint.
// The copy is mutated in place: `crop.data` belongs to a private cropRgb copy.
function blankBadgeBoxes(crop, badges, itemRect, background) {
  if (!crop || !badges || !badges.components) return;
  const pad = 2;
  for (const type of ['M', 'N', 'F', 'R']) {
    for (const comp of badges.components[type] || []) {
      const x0 = Math.max(0, Math.round(comp.x - itemRect.x) - pad);
      const y0 = Math.max(0, Math.round(comp.y - itemRect.y) - pad);
      const x1 = Math.min(crop.width, Math.round(comp.x - itemRect.x + comp.bw) + pad);
      const y1 = Math.min(crop.height, Math.round(comp.y - itemRect.y + comp.bh) + pad);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const p = (y * crop.width + x) * 3;
          crop.data[p] = background.r;
          crop.data[p + 1] = background.g;
          crop.data[p + 2] = background.b;
        }
      }
    }
  }
}

function readSlot(bitmap, slot) {
  const rect = toRect(slot.rect, bitmap);
  const cell = classifyCell(bitmap, rect);

  if (cell.kind !== 'occupied') {
    return {
      empty: true,
      kind: cell.kind,
      mods: [],
      fingerprint: null,
      stats: cell.stats
    };
  }

  const cellCrop = cropRgb(bitmap, rect);
  // 0.9.39: фон слота выравнивается под эталон базы (icon-hashes.json строится
  // с .flatten(white)). Живая ячейка — плоский серый (≈149,153,147) или тёмный
  // слот, поэтому estimateBackground давал bg≈149, и каждый пиксель фона уходил
  // в дельту к белому эталону: отпечаток на 60–80 % состоял из разницы фонов, а
  // силуэт (bbox) объезжал весь кроп — при 94 %-белых иконках (Rabbit,
  // White Sand Dollar) subjectPixels не набирался вовсе. Стресс-прогон 944
  // иконок: топ-1 341/944 → 944/944. Бейджи к этому моменту уже срезаны
  // blankBadgeBoxes, поэтому в кропе только сам предмет.
  const rawBackground = estimateBackground(cellCrop.data, cellCrop.width, cellCrop.height);
  const background = TILE_BACKGROUND;
  if (rawBackground && rawBackground.r !== TILE_BACKGROUND.r) {
    alignBackgroundToWhite(cellCrop, rawBackground);
  }

  // M/N/F/R badges sit in a row along the tile's bottom edge. A single badge
  // hugs the right corner (~71-91 % of the cell width), but a full M+F+R row
  // is laid out left-to-right from ~26 % and sits higher (~58 % of the cell
  // height). The 0.7.0 band (x >= 52 %, y >= 64 %) clipped the leftmost glyph
  // of every composite pet, so MR/MFR came back as R or F only. The band now
  // spans the whole bottom strip; the white-glyph test keeps pet paws out.
  const badgeRegion = {
    x: rect.x + rect.width * 0.22,
    y: rect.y + rect.height * 0.55,
    width: rect.width * 0.78,
    height: rect.height * 0.45
  };
  const badges = badgeStats(bitmap, badgeRegion, {
    cellWidth: rect.width,
    cellLeft: rect.x,
    borderX: 1,
    borderY: 1,
    glyphCheck: true
  });

  // Item artwork: 12 % off every side, 26 % off the bottom. The badge row
  // overlaps the lower-right corner of that crop, and a magenta Mega glyph or
  // a lime Neon glyph is a strong colour blob for the fingerprint hashes —
  // enough to drag a correct pet below a wrong one. Blank every badge box
  // (padded by 2 px) with the tile background before hashing.
  const itemRect = {
    x: rect.x + rect.width * 0.12,
    y: rect.y + rect.height * 0.12,
    width: rect.width * 0.76,
    height: rect.height * 0.62
  };
  const itemCrop = cropRgb(bitmap, itemRect);
  blankBadgeBoxes(itemCrop, badges, itemRect, background);
  const fingerprint = computeFingerprintFromRgb(itemCrop.data, itemCrop.width, itemCrop.height, background);

  return {
    empty: false,
    kind: cell.kind,
    mods: badges.mods,
    fingerprint,
    stats: cell.stats
  };
}

function variantForMods(mods) {
  if (mods.includes('M')) return 'mega';
  if (mods.includes('N')) return 'neon';
  return 'regular';
}

function potionForMods(mods) {
  const fly = mods.includes('F');
  const ride = mods.includes('R');
  if (fly && ride) return 'fr';
  if (fly) return 'f';
  if (ride) return 'r';
  return 'noPot';
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function decodeFingerprint(fp) {
  if (!fp || !fp.aHash || !fp.dHash || !fp.grid || !fp.hist) return null;
  return {
    a: Buffer.from(fp.aHash, 'base64'),
    d: Buffer.from(fp.dHash, 'base64'),
    g: Buffer.from(fp.grid, 'base64'),
    h: Buffer.from(fp.hist, 'base64')
  };
}

function popcount(byte) {
  let n = byte;
  n -= (n >> 1) & 0x55;
  n = (n & 0x33) + ((n >> 2) & 0x33);
  return (n + (n >> 4)) & 0x0f;
}

function hamming(a, b, length) {
  let diff = 0;
  for (let i = 0; i < length; i += 1) diff += popcount((a[i] || 0) ^ (b[i] || 0));
  return diff;
}

function cellHsv(buffer, cell) {
  const pair = Math.floor(cell / 2);
  const o = pair * 3;
  if (cell % 2 === 0) return [buffer[o] >> 4, buffer[o] & 15, buffer[o + 1] >> 4];
  return [buffer[o + 1] & 15, buffer[o + 2] >> 4, buffer[o + 2] & 15];
}

function gridDistance(a, b) {
  let total = 0;
  for (let cell = 0; cell < 64; cell += 1) {
    const ca = cellHsv(a, cell);
    const cb = cellHsv(b, cell);
    let dh = Math.abs(ca[0] - cb[0]);
    if (dh > 8) dh = 16 - dh;
    total += 0.5 * (dh / 8) + 0.25 * (Math.abs(ca[1] - cb[1]) / 15) + 0.25 * (Math.abs(ca[2] - cb[2]) / 15);
  }
  return total / 64;
}

function compareDecoded(da, db) {
  if (!da || !db) return 0;

  const gridDist = gridDistance(da.g, db.g);
  const aDist = hamming(da.a, db.a, 32) / 256;
  const dDist = hamming(da.d, db.d, 30) / 240;
  let histDist = 0;
  for (let i = 0; i < 64; i += 1) histDist += Math.abs(da.h[i] - db.h[i]);
  histDist /= 2 * 255;

  // 0.9.38: grid (силуэт) весит больше цвета. Живой пет — повёрнутая 3D-модель:
  // цвет (hist) на ней плавает от света сильнее, чем форма, поэтому сдвиг
  // 0.35→0.40 / hist 0.40→0.35 поднял медиану правильных ответов 0.8518→0.8643
  // и уменьшил число уверенно-НЕВЕРНЫХ слотов (12 → 8 на 408 слотах). Дальше
  // (0.45/0.28) даёт хуже: верные top-1 начинают срываться на соседние имена.
  const similarity = 1 - (0.40 * gridDist + 0.15 * aDist + 0.10 * dDist + 0.35 * histDist);
  return Math.max(0, Math.min(1, similarity));
}

function scoreFingerprints(a, b) {
  return compareDecoded(decodeFingerprint(a), decodeFingerprint(b));
}

// 0.9.28: дистанция между отпечатками для гистерезиса удержания слота.
// 0 — идентично, 1 — максимально далеко. Строится на той же метрике, что и
// scoreFingerprints, поэтому пороги согласованы с MATCH_THRESHOLD.
function fingerprintDistance(a, b) {
  if (!a || !b) return 1;
  return 1 - scoreFingerprints(a, b);
}

function prepareIndex(entries) {
  if (!Array.isArray(entries)) return [];
  for (const entry of entries) {
    if (!entry || !entry.id || !entry.aHash) continue;
    if (!entry._fp) {
      Object.defineProperty(entry, '_fp', {
        value: decodeFingerprint(entry),
        enumerable: false,
        configurable: true
      });
    }
  }
  return entries.filter((entry) => entry && entry._fp);
}

function matchFingerprint(fingerprint, entries, options = {}) {
  const threshold = Number(options.threshold) || MATCH_THRESHOLD;
  const margin = options.margin === undefined ? MATCH_MARGIN : Number(options.margin);
  const marginConfidence = options.marginConfidence === undefined
    ? MATCH_MARGIN_CONFIDENCE
    : Number(options.marginConfidence);
  const prepared = prepareIndex(entries);
  if (!prepared.length || !fingerprint) return null;

  const decoded = decodeFingerprint(fingerprint);
  if (!decoded) return null;

  let best = null;
  let second = 0;
  for (const entry of prepared) {
    const score = compareDecoded(decoded, entry._fp);
    if (!best || score > best.score) {
      second = best ? best.score : 0;
      best = { entry, score };
    } else if (score > second) {
      second = score;
    }
  }

  if (!best || best.score < threshold) return null;
  // 0.9.38: маржа, second и ambiguous едут в результат слота — WFL-UI и тесты
  // должны видеть, насколько уверенно выбран пет, а не только сам факт.
  const gap = best.score - second;
  const ambiguous = margin > 0 && best.score < marginConfidence && gap < margin;
  const match = {
    entry: best.entry,
    score: best.score,
    second: Math.round(second * 1000) / 1000,
    margin: Math.round(gap * 1000) / 1000
  };
  if (ambiguous) {
    match.ambiguous = true;
    return match;
  }
  return match;
}

// ---------------------------------------------------------------------------
// Per-slot recognition cache (0.9.27)
//
// A live Adopt Me! trade is mostly static: when the player adds one pet, the
// other 17 cells are unchanged. Re-matching them against the whole icon index
// (1000s of 1024-bit comparisons each) used to dominate the scan time. The
// cache keys a cell on a cheap 8x8 luminance hash of its inner area, so an
// unchanged cell returns the previous read/match without any index search.
// ---------------------------------------------------------------------------

function slotHash(bitmap, rect, size) {
  const n = Number(size) > 0 ? Number(size) : 8;
  let hash = 2166136261;
  const x0 = Math.max(0, Math.round(rect.x));
  const y0 = Math.max(0, Math.round(rect.y));
  const rw = Math.max(1, Math.round(rect.width));
  const rh = Math.max(1, Math.round(rect.height));
  const padX = Math.max(0, Math.round((rw * 0.14) | 0));
  const padY = Math.max(0, Math.round((rh * 0.14) | 0));
  const innerX = x0 + padX;
  const innerY = y0 + padY;
  const innerW = Math.max(1, rw - padX * 2);
  const innerH = Math.max(1, rh - padY * 2);
  for (let gy = 0; gy < n; gy += 1) {
    const yy = innerY + Math.min(innerH - 1, Math.floor(((gy + 0.5) * innerH) / n));
    if (yy >= bitmap.height) {
      hash = (hash * 16777619) >>> 0;
      continue;
    }
    for (let gx = 0; gx < n; gx += 1) {
      const xx = innerX + Math.min(innerW - 1, Math.floor(((gx + 0.5) * innerW) / n));
      const p = (yy * bitmap.width + xx) * 3;
      const lum = (bitmap.data[p] * 3 + bitmap.data[p + 1] * 6 + bitmap.data[p + 2]) / 10;
      hash = ((hash ^ (lum | 0)) * 16777619) >>> 0;
    }
  }
  return hash.toString(16).padStart(8, '0');
}

// slotCache (0.9.27) — непрозрачный объект из createSlotCache(): для каждой
// стороны хранит 8x8-хэш ячейки и готовый read/match, чтобы неизменённые
// ячейки трейда не пересканировались по всей базе иконок.
function createSlotCache() {
  return { sides: { offer: new Map(), want: new Map() }, size: 8, hits: 0, misses: 0 };
}

function resetSlotCache(cache) {
  if (!cache || !cache.sides) return;
  cache.sides.offer.clear();
  cache.sides.want.clear();
  cache.hits = 0;
  cache.misses = 0;
}

// ---------------------------------------------------------------------------
// Full scan
// ---------------------------------------------------------------------------

function scan(bitmap, entries, options = {}) {
  const detection = detectTradeWindow(bitmap);
  if (!detection.open) {
    return { open: false, reason: detection.reason, frame: detection.frame || null, offer: [], want: [], scroll: { left: false, right: false } };
  }

  const offer = [];
  const want = [];
  let unmatched = 0;
  // 0.9.38: сколько ячеек отброшено по MATCH_MARGIN (top-1 и top-2 почти равны).
  let ambiguous = 0;
  let emptySlots = 0;
  const cache = options.slotCache && options.slotCache.sides ? options.slotCache : null;
  let cacheHits = 0;
  let cacheMisses = 0;
  // 0.9.28: сколько слотов удержано гистерезисом (питомец не сменился при
  // лёгком дрожании отпечатка от поворота 3D-камеры).
  let heldSlots = 0;

  // 0.9.20: скроллбар на стороне (>9 предметов) определяется не по «empty»
  // ячейкам, а по самой полосе: slotsForWindow вырезает её и помечает сторону.
  const scroll = { left: false, right: false };
  const slots = slotsForWindow(detection.frame, bitmap);
  if (slots.some((slot) => slot.side === 'offer' && slot.scrollbar > 0)) scroll.left = true;
  if (slots.some((slot) => slot.side === 'want' && slot.scrollbar > 0)) scroll.right = true;

  // 0.9.44: в трейд-окно попадают только петы, яйца, зелья и еда. amvgg с
  // этого релиза отдаёт ещё petwear/vehicles/toys/stickers/strollers/houses,
  // и их иконки (Igloo Home, Bathtub, стикеры) начали подбираться как «второе
  // имя» к настоящим петам: gap падал ниже MATCH_MARGIN, и сканер честно
  // отбрасывал верного пета как спорного (Screenshot_32 читал 4 вместо 6).
  // Фильтруем индекс по допустимым категориям ДО скоринга — чужая иконка
  // больше не может занять второе место.
  const TRADEABLE_CATEGORIES = new Set(['pet', 'egg', 'potion', 'food']);
  const tradeable = entries && entries.length
    ? entries.filter((entry) => TRADEABLE_CATEGORIES.has((entry && entry.category) || 'pet'))
    : entries;
  const preparedEntries = tradeable && tradeable.length ? prepareIndex(tradeable) : null;

  for (const slot of slots) {
    // 0.9.27: по-слотовый кэш. Хэш ячейки дешёвый (64 сэмпла), поэтому его
    // считаем всегда, а тяжёлый readSlot + matchFingerprint — только для
    // ячеек, чьё содержимое реально изменилось.
    const cell = cache ? cache.sides[slot.side] : null;
    const keyFor = `${slot.row}:${slot.col}`;
    let read;
    let match = null;
    let hit = false;
    let hashKey = null;
    if (cache) {
      hashKey = slotHash(bitmap, toRect(slot.rect, bitmap), cache.size);
      const prev = cell.get(keyFor);
      if (prev && prev.hash === hashKey) {
        read = prev.read;
        match = prev.match;
        hit = true;
        cacheHits += 1;
        cache.hits += 1;
      } else {
        cacheMisses += 1;
        cache.misses += 1;
      }
    }
    if (!hit) {
      read = readSlot(bitmap, slot);
      if (!read.empty && read.fingerprint && preparedEntries && preparedEntries.length) {
        match = matchFingerprint(read.fingerprint, preparedEntries, options);
      }
      // 0.9.28: гистерезис удержания распознанного слота. Пет — анимированная
      // 3D-модель: поворот камеры за окном трейда почти не меняет пиксели
      // ячейки (кэш по хэшу), но когда хэш всё же дрогнул, новый кандидат
      // легко перескакивает на соседний вид. Если предыдущий слот был уверенно
      // распознан и содержимое ячейки в основном то же, оставляем прежнего
      // питомца, пока новый кандидат не превзойдёт его на HOLD_MARGIN.
      const prevCell = cell ? cell.get(keyFor) : null;
      if (prevCell && prevCell.match && prevCell.read && !prevCell.read.empty) {
        const prevConfidence = prevCell.match.score;
        if (prevConfidence >= SAME_ITEM_HOLD_CONFIDENCE) {
          const sameFingerprint = read.fingerprint && prevCell.read.fingerprint
            && fingerprintDistance(read.fingerprint, prevCell.read.fingerprint) <= SAME_ITEM_HOLD_DISTANCE;
          const prevName = prevCell.match.entry.id;
          const newName = match ? match.entry.id : null;
          if (sameFingerprint && (newName === null || newName === prevName || (match && match.score < prevConfidence + HOLD_MARGIN))) {
            // Держим прежнего питомца: содержимое ячейки не поменялось, а
            // новый кандидат не доказал превосходство на HOLD_MARGIN.
            match = prevCell.match;
            heldSlots += 1;
          } else if (sameFingerprint && newName === prevName && match) {
            // Тот же питомец — оставляем лучший score, чтобы сгладить шум.
            if (match.score < prevConfidence) {
              match = prevCell.match;
              heldSlots += 1;
            }
          }
        }
      }
      if (cell) cell.set(keyFor, { hash: hashKey, read, match });
    }
    if (read.empty) {
      emptySlots += 1;
      continue;
    }
    if (!match) {
      unmatched += 1;
      continue;
    }
    // 0.9.38: два лучших имени практически сравнялись — не подставляем
    // «громкого» соседа (это давало уверенно неверного пета), а честно
    // показываем ячейку как нераспознанную.
    if (match.ambiguous) {
      ambiguous += 1;
      unmatched += 1;
      continue;
    }
    const item = {
      itemId: match.entry.id,
      name: match.entry.name,
      category: match.entry.category || 'pet',
      variant: variantForMods(read.mods),
      potion: potionForMods(read.mods),
      side: slot.side,
      mods: read.mods.slice(),
      confidence: Math.round(match.score * 1000) / 1000,
      second: match.second === undefined ? null : match.second,
      margin: match.margin === undefined ? null : match.margin,
      slot: { row: slot.row, col: slot.col }
    };
    if (slot.side === 'offer') offer.push(item);
    else want.push(item);
  }

  return {
    open: true,
    reason: 'OK',
    frame: detection.frame,
    buttons: detection.buttons,
    offer,
    want,
    scroll,
    emptySlots,
    unmatched,
    // 0.9.38: сколько ячеек не отдано из-за спорной пары (margin < MATCH_MARGIN).
    ambiguous,
    // 0.9.27: сколько ячеек вернулось из по-слотового кэша (без поиска по базе).
    // 0.9.28: held — сколько слотов удержано гистерезисом.
    cache: { hits: cacheHits, misses: cacheMisses, held: heldSlots }
  };
}

module.exports = {
  TILE_BACKGROUND,
  GRID,
  MATCH_THRESHOLD,
  MATCH_MARGIN,
  MATCH_MARGIN_CONFIDENCE,
  BADGE_COLORS,
  BADGE_TOLERANCE,
  CELL_KIND,
  PLUS_GREEN_RATIO,
  classifyCell,
  isPlusGreen,
  classifyBadge,
  badgeComponents,
  badgeStats,
  computeFingerprintFromRgb,
  fingerprintRegion,
  estimateBackground,
  findPanelBox,
  detectPanelTradeWindow,
  detectTradeWindow,
  slotsForWindow,
  scrollbarWidthFor,
  readSlot,
  scoreFingerprints,
  compareDecoded,
  prepareIndex,
  matchFingerprint,
  slotHash,
  createSlotCache,
  resetSlotCache,
  SAME_ITEM_HOLD_CONFIDENCE,
  SAME_ITEM_HOLD_DISTANCE,
  ANCHOR_ROWH_TOLERANCE,
  HOLD_MARGIN,
  detectTradeAnchor,
  detectOuterRim,
  variantForMods,
  potionForMods,
  scan,
  cropRgb,
  pixelAt
};