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
const MATCH_MARGIN = 0;

const BADGE_COLORS = {
  // Live 0.7.1 measurements (1920×1039 window, 77×78 px cells):
  // Mega ≈ (150, 75, 235), Neon ≈ (150, 202, 83), Ride ≈ (233, 70, 134),
  // Fly ≈ (74, 164, 207). Two entries per channel keep the distance check
  // valid for both the bright top-left shading and the darker bottom arc.
  M: [{ r: 150, g: 75, b: 235 }, { r: 172, g: 105, b: 245 }, { r: 128, g: 55, b: 215 }],
  N: [{ r: 150, g: 202, b: 83 }, { r: 172, g: 220, b: 110 }, { r: 126, g: 180, b: 60 }],
  F: [{ r: 74, g: 164, b: 207 }, { r: 59, g: 130, b: 246 }, { r: 110, g: 190, b: 230 }, { r: 40, g: 110, b: 220 }],
  R: [{ r: 235, g: 65, b: 135 }, { r: 248, g: 104, b: 168 }, { r: 206, g: 44, b: 112 }]
};

// Max RGB distance from the reference palette. R is measured live from a
// compressed screenshot, so its gradient spread needs a wider tolerance —
// safe because the R gate in classifyBadge rejects every magenta pixel
// (B > 185 or B > R) before the distance check ever runs.
const BADGE_TOLERANCE = { M: 85, N: 85, F: 85, R: 110 };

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

function slotsForWindow(frame) {
  const slots = [];
  const top = frame.gridTop !== undefined
    ? frame.gridTop
    : frame.y + frame.height * (GRID.headerFallback + GRID.topGap);
  const bottom = frame.gridBottom !== undefined
    ? frame.gridBottom
    : frame.y + frame.height * 0.8;

  const leftEdge = frame.x + frame.width * GRID.padX;
  const rightEdge = frame.x + frame.width * (1 - GRID.padX);
  const center = frame.x + frame.width / 2;
  const gap = frame.width * GRID.centerGap;

  const sides = [
    { side: 'offer', left: leftEdge, right: center - gap / 2 },
    { side: 'want', left: center + gap / 2, right: rightEdge }
  ];

  const cellW = (sides[0].right - sides[0].left) / 3;
  const cellH = (bottom - top) / 3;
  const insetX = cellW * GRID.inset;
  const insetY = cellH * GRID.inset;

  for (const side of sides) {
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
function cellStats(bitmap, rect) {
  const r = toRect(rect, bitmap);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumR2 = 0;
  let sumG2 = 0;
  let sumB2 = 0;
  let green = 0;
  let total = 0;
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
      total += 1;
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
    greenRatio: green / n
  };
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
function classifyCell(bitmap, rect) {
  const stats = cellStats(bitmap, rect);
  if (stats.greenRatio > PLUS_GREEN_RATIO) return { kind: CELL_KIND.PLUS_BUTTON, stats };
  const { r, g, b } = stats.mean;
  const greyish = r >= 108 && r <= 178 && g >= 108 && g <= 178 && b >= 108 && b <= 178;
  if (greyish && stats.spread <= 22 && stats.std <= 14) return { kind: CELL_KIND.EMPTY, stats };
  if (g > 155 && r < 95 && b < 95) return { kind: CELL_KIND.PLUS_BUTTON, stats };
  return { kind: CELL_KIND.OCCUPIED, stats };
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
  const background = estimateBackground(cellCrop.data, cellCrop.width, cellCrop.height);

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

  const similarity = 1 - (0.35 * gridDist + 0.15 * aDist + 0.10 * dDist + 0.40 * histDist);
  return Math.max(0, Math.min(1, similarity));
}

function scoreFingerprints(a, b) {
  return compareDecoded(decodeFingerprint(a), decodeFingerprint(b));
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
  if (second && best.score - second < margin) return null;
  return best;
}

// ---------------------------------------------------------------------------
// Full scan
// ---------------------------------------------------------------------------

function scan(bitmap, entries, options = {}) {
  const detection = detectTradeWindow(bitmap);
  if (!detection.open) {
    return { open: false, reason: detection.reason, frame: detection.frame || null, offer: [], want: [] };
  }

  const offer = [];
  const want = [];
  let unmatched = 0;
  let emptySlots = 0;

  for (const slot of slotsForWindow(detection.frame)) {
    const read = readSlot(bitmap, slot);
    if (read.empty) {
      emptySlots += 1;
      continue;
    }
    const match = read.fingerprint && entries && entries.length
      ? matchFingerprint(read.fingerprint, entries, options)
      : null;
    if (!match) {
      unmatched += 1;
      continue;
    }
    const item = {
      itemId: match.entry.id,
      name: match.entry.name,
      category: match.entry.category || 'pet',
      variant: variantForMods(read.mods),
      potion: potionForMods(read.mods),
      mods: read.mods.slice(),
      confidence: Math.round(match.score * 1000) / 1000,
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
    emptySlots,
    unmatched
  };
}

module.exports = {
  TILE_BACKGROUND,
  GRID,
  MATCH_THRESHOLD,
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
  detectTradeWindow,
  slotsForWindow,
  readSlot,
  scoreFingerprints,
  compareDecoded,
  prepareIndex,
  matchFingerprint,
  variantForMods,
  potionForMods,
  scan,
  cropRgb,
  pixelAt
};