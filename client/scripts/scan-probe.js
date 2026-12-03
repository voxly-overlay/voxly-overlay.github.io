'use strict';

// scan-probe.js — runs the trade scanner over every fixture screenshot and
// reports what it sees, then writes annotated PNGs for eyeballing.
//
//   node scripts/scan-probe.js [--json] [--no-images]
//
// The client has no dependencies beyond Electron, so JPEG decoding goes through
// a tiny baseline JPEG decoder that shells out to nothing: Electron's own
// `nativeImage` is not available in a plain Node process, and adding an npm
// dependency just for debugging is against the project rules. Instead the
// decoder below handles baseline (SOF0) JPEGs, which is what Windows'
// Snipping Tool / Game Bar produce.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const OUT_DIR = path.join(ROOT, 'test', 'debug-out');

const scanner = require(path.join(ROOT, 'tradeScanner'));
const { decodePngFile } = require(path.join(ROOT, 'test', 'fixtures', 'png'));

// Icon index: the probe must compare slots against the real AMVGG database or
// every occupied cell shows up as `unmatched`, which is useless for calibration.
// Preferred sources, first hit wins:
//   1. server/data/icon-hashes.json  (full 900+ entry index, repo reference data)
//   2. test/icon-hashes-cache.json / icon-hashes.json inside the client (CI/warm cache)
// The server file is read-only here; nothing is written back.
const ICON_INDEX_CANDIDATES = [
  path.join(ROOT, '..', 'server', 'data', 'icon-hashes.json'),
  path.join(ROOT, 'test', 'icon-hashes-cache.json'),
  path.join(ROOT, 'icon-hashes.json')
];

function loadIconIndex(explicitPath) {
  const candidates = explicitPath ? [explicitPath] : ICON_INDEX_CANDIDATES;
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const entries = Array.isArray(raw) ? raw : (raw.entries || []);
      if (!entries.length) continue;
      return { path: file, entries };
    } catch (err) {
      // A broken cache must not abort the probe; try the next candidate.
    }
  }
  return { path: null, entries: [] };
}

// ---------------------------------------------------------------------------
// Baseline JPEG decoder (ITU T.81, huffman + DCT, no progressive support).
// ---------------------------------------------------------------------------

const ZIGZAG = new Int32Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
]);

function buildHuffmanTable(counts, symbols) {
  const table = new Map();
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length += 1) {
    for (let i = 0; i < counts[length - 1]; i += 1) {
      table.set(`${length}:${code}`, symbols[k]);
      code += 1;
      k += 1;
    }
    code <<= 1;
  }
  return table;
}

function buildIdct8() {
  const cos = new Float64Array(64);
  for (let x = 0; x < 8; x += 1) {
    for (let u = 0; u < 8; u += 1) {
      cos[x * 8 + u] = Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
  return cos;
}

const IDCT_COS = buildIdct8();

function idct8x8(block, out) {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let u = 0; u < 8; u += 1) {
        const cu = u === 0 ? Math.SQRT1_2 : 1;
        sum += cu * block[y * 8 + u] * IDCT_COS[x * 8 + u];
      }
      tmp[y * 8 + x] = sum / 2;
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) {
        const cv = v === 0 ? Math.SQRT1_2 : 1;
        sum += cv * tmp[v * 8 + x] * IDCT_COS[y * 8 + v];
      }
      out[y * 8 + x] = sum / 2;
    }
  }
}

function decodeJpeg(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new Error('not a JPEG');
  const quantTables = [];
  const huffTables = {};
  let frame = null;
  let restartInterval = 0;
  let pos = 2;

  const readSegment = () => {
    while (pos < buffer.length && buffer[pos] !== 0xff) pos += 1;
    while (pos < buffer.length && buffer[pos] === 0xff) pos += 1;
    const marker = buffer[pos];
    pos += 1;
    const length = buffer.readUInt16BE(pos);
    const data = buffer.subarray(pos + 2, pos + length);
    pos += length;
    return { marker, data, length: length - 2 };
  };

  let scanData = null;
  while (pos < buffer.length) {
    const seg = readSegment();
    if (seg.marker === 0xd9) break;
    if (seg.marker === 0xdb) {
      let o = 0;
      while (o < seg.data.length) {
        const pq = seg.data[o] >> 4;
        const tq = seg.data[o] & 15;
        o += 1;
        const table = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          if (pq) {
            table[i] = seg.data.readUInt16BE(o);
            o += 2;
          } else {
            table[i] = seg.data[o];
            o += 1;
          }
        }
        quantTables[tq] = table;
      }
    } else if (seg.marker === 0xc0 || seg.marker === 0xc1) {
      const d = seg.data;
      const precision = d[0];
      if (precision !== 8) throw new Error('only 8-bit JPEG supported');
      const height = d.readUInt16BE(1);
      const width = d.readUInt16BE(3);
      const count = d[5];
      const components = [];
      for (let i = 0; i < count; i += 1) {
        const o = 6 + i * 3;
        components.push({
          id: d[o],
          h: d[o + 1] >> 4,
          v: d[o + 1] & 15,
          tq: d[o + 2]
        });
      }
      frame = { width, height, components };
    } else if (seg.marker === 0xc2) {
      throw new Error('progressive JPEG is not supported; re-save as baseline');
    } else if (seg.marker === 0xc4) {
      let o = 0;
      while (o < seg.data.length) {
        const tc = seg.data[o] >> 4;
        const th = seg.data[o] & 15;
        o += 1;
        const counts = Array.from(seg.data.subarray(o, o + 16));
        o += 16;
        const total = counts.reduce((a, b) => a + b, 0);
        const symbols = Array.from(seg.data.subarray(o, o + total));
        o += total;
        huffTables[`${tc}${th}`] = buildHuffmanTable(counts, symbols);
      }
    } else if (seg.marker === 0xdd) {
      restartInterval = seg.data.readUInt16BE(0);
    } else if (seg.marker === 0xda) {
      const d = seg.data;
      const count = d[0];
      const comps = [];
      for (let i = 0; i < count; i += 1) {
        const o = 1 + i * 2;
        comps.push({ id: d[o], dc: d[o + 1] >> 4, ac: d[o + 1] & 15 });
      }
      scanData = { comps, start: pos };
      break;
    }
  }
  if (!frame || !scanData) throw new Error('JPEG frame or scan missing');

  const { width, height, components } = frame;
  const maxH = Math.max(...components.map((c) => c.h));
  const maxV = Math.max(...components.map((c) => c.v));
  const mcuW = maxH * 8;
  const mcuH = maxV * 8;
  const mcusX = Math.ceil(width / mcuW);
  const mcusY = Math.ceil(height / mcuH);

  const planes = components.map((c) => ({
    component: c,
    h: c.h,
    v: c.v,
    stride: mcusX * c.h * 8,
    rows: mcusY * c.v * 8,
    data: new Uint8Array(mcusX * c.h * 8 * mcusY * c.v * 8)
  }));

  // Bit reader over the entropy-coded segment, undoing byte stuffing and
  // restart markers.
  let bitBuf = 0;
  let bitCount = 0;
  let dataPos = scanData.start;
  let mcuCount = 0;

  const resetBits = () => {
    bitBuf = 0;
    bitCount = 0;
  };
  const nextByte = () => {
    if (dataPos >= buffer.length) return 0;
    const byte = buffer[dataPos];
    if (byte === 0xff) {
      const next = buffer[dataPos + 1];
      if (next === 0x00) {
        dataPos += 2;
        return 0xff;
      }
      if (next >= 0xd0 && next <= 0xd7) {
        // restart marker: handled by the caller
        return null;
      }
      return null;
    }
    dataPos += 1;
    return byte;
  };
  const readBit = () => {
    if (bitCount === 0) {
      const byte = nextByte();
      if (byte === null) return 0;
      bitBuf = byte;
      bitCount = 8;
    }
    bitCount -= 1;
    return (bitBuf >> bitCount) & 1;
  };
  const decodeHuffman = (table) => {
    let code = 0;
    for (let length = 1; length <= 16; length += 1) {
      code = (code << 1) | readBit();
      const symbol = table.get(`${length}:${code}`);
      if (symbol !== undefined) return symbol;
    }
    return 0;
  };
  const receiveExtend = (size) => {
    if (size === 0) return 0;
    let value = 0;
    for (let i = 0; i < size; i += 1) value = (value << 1) | readBit();
    const threshold = 1 << (size - 1);
    return value < threshold ? value - (1 << size) + 1 : value;
  };

  const decodeBlock = (plane, blockOut, dcTable, acTable, quant) => {
    blockOut.fill(0);
    const dcSize = decodeHuffman(dcTable);
    plane.dcPredictor += receiveExtend(dcSize);
    blockOut[0] = plane.dcPredictor * quant[0];
    for (let k = 1; k < 64; k += 1) {
      const rs = decodeHuffman(acTable);
      const run = rs >> 4;
      const size = rs & 15;
      if (size === 0) {
        if (run === 15) {
          k += 15;
          continue;
        }
        break;
      }
      k += run;
      if (k > 63) break;
      blockOut[ZIGZAG[k]] = receiveExtend(size) * quant[k];
    }
    idct8x8(blockOut, plane.block);
  };

  for (const plane of planes) {
    plane.dcPredictor = 0;
    plane.block = new Float64Array(64);
  }

  const block = new Float64Array(64);
  for (let my = 0; my < mcusY; my += 1) {
    for (let mx = 0; mx < mcusX; mx += 1) {
      if (restartInterval && mcuCount > 0 && mcuCount % restartInterval === 0) {
        // consume RST marker and reset DC predictors
        while (dataPos < buffer.length && !(buffer[dataPos] === 0xff && buffer[dataPos + 1] >= 0xd0 && buffer[dataPos + 1] <= 0xd7)) {
          dataPos += 1;
        }
        dataPos += 2;
        resetBits();
        for (const plane of planes) plane.dcPredictor = 0;
      }
      for (let ci = 0; ci < planes.length; ci += 1) {
        const plane = planes[ci];
        const scan = scanData.comps.find((c) => c.id === plane.component.id) || scanData.comps[ci];
        const dcTable = huffTables[`0${scan.dc}`];
        const acTable = huffTables[`1${scan.ac}`];
        const quant = quantTables[plane.component.tq];
        for (let by = 0; by < plane.v; by += 1) {
          for (let bx = 0; bx < plane.h; bx += 1) {
            decodeBlock(plane, block, dcTable, acTable, quant);
            const baseX = (mx * plane.h + bx) * 8;
            const baseY = (my * plane.v + by) * 8;
            for (let y = 0; y < 8; y += 1) {
              const rowOff = (baseY + y) * plane.stride + baseX;
              for (let x = 0; x < 8; x += 1) {
                const value = plane.block[y * 8 + x] + 128;
                plane.data[rowOff + x] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
              }
            }
          }
        }
      }
      mcuCount += 1;
    }
  }

  // Upsample chroma and convert YCbCr → RGB.
  const out = Buffer.alloc(width * height * 3);
  const [yPlane, cbPlane, crPlane] = planes;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const yy = yPlane.data[Math.floor(y * yPlane.v / maxV) * yPlane.stride + Math.floor(x * yPlane.h / maxH)];
      let cb = 128;
      let cr = 128;
      if (cbPlane) cb = cbPlane.data[Math.floor((y * cbPlane.v) / maxV) * cbPlane.stride + Math.floor((x * cbPlane.h) / maxH)];
      if (crPlane) cr = crPlane.data[Math.floor((y * crPlane.v) / maxV) * crPlane.stride + Math.floor((x * crPlane.h) / maxH)];
      const r = yy + 1.402 * (cr - 128);
      const g = yy - 0.344136 * (cb - 128) - 0.714136 * (cr - 128);
      const b = yy + 1.772 * (cb - 128);
      const o = (y * width + x) * 3;
      out[o] = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
      out[o + 1] = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
      out[o + 2] = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
    }
  }
  return { width, height, data: out };
}

function loadImage(file) {
  if (/\.png$/i.test(file)) return decodePngFile(file);
  return decodeJpeg(fs.readFileSync(file));
}

// ---------------------------------------------------------------------------
// PNG writer (RGB, no compression tricks — debug output only).
// ---------------------------------------------------------------------------

function writePng(file, bitmap) {
  const { width, height, data } = bitmap;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    data.copy ? data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
      : Buffer.from(data.subarray(y * stride, y * stride + stride)).copy(raw, y * (stride + 1) + 1);
  }
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const chunk = (type, payload) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  chunks.push(chunk('IHDR', ihdr));
  chunks.push(chunk('IDAT', zlib.deflateSync(raw, { level: 6 })));
  chunks.push(chunk('IEND', Buffer.alloc(0)));
  fs.writeFileSync(file, Buffer.concat(chunks));
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return c ^ 0xffffffff;
}

// ---------------------------------------------------------------------------
// Annotation overlay on top of a scanner bitmap.
// ---------------------------------------------------------------------------

const PEN = {
  frame: [0, 220, 90],
  cell: [60, 160, 255],
  badge: [255, 190, 0],
  absent: [255, 40, 40]
};

function put(bitmap, x, y, rgb, alpha = 1) {
  if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) return;
  const o = (y * bitmap.width + x) * 3;
  for (let i = 0; i < 3; i += 1) {
    bitmap.data[o + i] = Math.round(bitmap.data[o + i] * (1 - alpha) + rgb[i] * alpha);
  }
}

function rect(bitmap, box, rgb, thickness = 2) {
  for (let t = 0; t < thickness; t += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) {
      put(bitmap, x, box.y + t, rgb);
      put(bitmap, x, box.y + box.height - 1 - t, rgb);
    }
    for (let y = box.y; y < box.y + box.height; y += 1) {
      put(bitmap, box.x + t, y, rgb);
      put(bitmap, box.x + box.width - 1 - t, y, rgb);
    }
  }
}

function annotate(bitmap, result) {
  if (!result.open || !result.frame) return;
  const f = result.frame;
  rect(bitmap, { x: f.x, y: f.y, width: f.width, height: f.height }, PEN.frame, 3);
  for (const slot of scanner.slotsForWindow(f, bitmap)) {
    const s = Math.round(slot.rect);
    const found = [...result.offer, ...result.want].some((i) => i.slot.row === slot.row && i.slot.col === slot.col && i.side === slot.side);
    rect(bitmap, { x: Math.round(slot.rect.x), y: Math.round(slot.rect.y), width: Math.round(slot.rect.width), height: Math.round(slot.rect.height) }, found ? PEN.cell : PEN.absent, 1);
    // badge band: x 22…100 %, y 55…100 %
    const bx = Math.round(slot.rect.x + slot.rect.width * 0.22);
    const by = Math.round(slot.rect.y + slot.rect.height * 0.55);
    rect(bitmap, {
      x: bx,
      y: by,
      width: Math.round(slot.rect.width * 0.78),
      height: Math.round(slot.rect.height * 0.45)
    }, PEN.badge, 1);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const args = process.argv.slice(2);
  const jsonOnly = args.includes('--json');
  const noImages = args.includes('--no-images');

  const files = fs.readdirSync(FIXTURES)
    .filter((name) => /\.(png|jpg|jpeg)$/i.test(name))
    .filter((name) => !/_small\.png$/i.test(name))
    .sort();
  if (!files.length) {
    console.log('no fixtures found in', FIXTURES);
    return;
  }
  if (!noImages) fs.mkdirSync(OUT_DIR, { recursive: true });

  const indexInfo = loadIconIndex(process.env.VOXLY_ICON_INDEX || null);
  const index = scanner.prepareIndex(indexInfo.entries);
  if (!jsonOnly) {
    console.log(indexInfo.path
      ? `icon index: ${index.length} entries from ${path.relative(ROOT, indexInfo.path)}`
      : 'icon index: NOT FOUND — slots will report unmatched (set VOXLY_ICON_INDEX)');
  }
  const rows = [];
  let failures = 0;

  for (const name of files) {
    const file = path.join(FIXTURES, name);
    let bitmap;
    try {
      bitmap = loadImage(file);
    } catch (err) {
      rows.push({ name, error: err.message });
      failures += 1;
      continue;
    }
    const started = process.hrtime.bigint();
    const result = scanner.scan(bitmap, index);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;

    const slots = [...(result.offer || []).map((i) => ({ ...i, side: 'offer' })), ...(result.want || []).map((i) => ({ ...i, side: 'want' }))];
    rows.push({
      name,
      size: `${bitmap.width}x${bitmap.height}`,
      open: result.open,
      reason: result.reason,
      box: result.frame ? { x: result.frame.x, y: result.frame.y, width: result.frame.width, height: result.frame.height } : null,
      slots: slots.map((s) => `${s.side}[${s.slot.row},${s.slot.col}] ${s.name || '?'} ${(s.mods || []).join('') || '-'} conf=${s.confidence} margin=${s.margin === undefined ? '-' : s.margin}`),
      emptySlots: result.emptySlots,
      unmatched: result.unmatched,
      ms: Math.round(ms * 10) / 10
    });

    if (!noImages) {
      const copy = { width: bitmap.width, height: bitmap.height, data: Buffer.from(bitmap.data) };
      annotate(copy, result);
      writePng(path.join(OUT_DIR, name.replace(/\.[^.]+$/, '') + '.probe.png'), copy);
    }
  }

  if (jsonOnly) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    for (const row of rows) {
      if (row.error) {
        console.log(`${row.name.padEnd(28)} ERROR ${row.error}`);
        continue;
      }
      const box = row.box ? `${row.box.x},${row.box.y} ${row.box.width}x${row.box.height}` : '-';
      console.log(`${row.name.padEnd(28)} open=${String(row.open).padEnd(5)} ${String(row.reason).padEnd(16)} box=${box.padEnd(22)} empty=${row.emptySlots} unmatched=${row.unmatched} ${row.ms}ms`);
      for (const slot of row.slots) console.log(`${' '.repeat(29)}${slot}`);
    }
    console.log(`\n${rows.length} files, ${failures} decode errors, open=${rows.filter((r) => r.open).length}`);
    if (!noImages) console.log(`annotated: ${OUT_DIR}`);
  }
  process.exitCode = failures ? 1 : 0;
}

if (require.main === module) main();

module.exports = { decodeJpeg, writePng, loadImage };
