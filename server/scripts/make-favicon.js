'use strict';

// Генерирует server/voxly-server.ico (многоразмерный ICO: 16/24/32/48/64/128/256)
// из site/assets/icon.png. Формат ICO собирается вручную: заголовок + каталог
// записей + PNG-кадры (Windows Vista+ читает PNG-кадры внутри .ico).
//
// Запуск: node server/scripts/make-favicon.js

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = process.env.FAVICON_SOURCE || path.join(ROOT, 'site', 'assets', 'icon.png');
const TARGET = path.join(__dirname, '..', 'voxly-server.ico');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

function buildIco(frames) {
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = icon
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + dir.length;

  frames.forEach((frame, i) => {
    const base = i * 16;
    dir.writeUInt8(frame.size >= 256 ? 0 : frame.size, base + 0);         // width
    dir.writeUInt8(frame.size >= 256 ? 0 : frame.size, base + 1);         // height
    dir.writeUInt8(0, base + 2);                                          // palette
    dir.writeUInt8(0, base + 3);                                          // reserved
    dir.writeUInt16LE(1, base + 4);                                       // planes
    dir.writeUInt16LE(32, base + 6);                                      // bpp
    dir.writeUInt32LE(frame.data.length, base + 8);                       // size
    dir.writeUInt32LE(offset, base + 12);                                 // offset
    offset += frame.data.length;
  });

  return Buffer.concat([header, dir, ...frames.map((f) => f.data)]);
}

async function main() {
  if (!fs.existsSync(SOURCE)) {
    throw new Error(`Исходная иконка не найдена: ${SOURCE}`);
  }

  const frames = [];
  for (const size of SIZES) {
    const data = await sharp(SOURCE)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    frames.push({ size, data });
  }

  const ico = buildIco(frames);
  fs.writeFileSync(TARGET, ico);
  console.log(`[favicon] ${path.relative(ROOT, TARGET)} — ${ico.length} байт, ${SIZES.join('/')} px`);
}

main().catch((err) => {
  console.error('[favicon] ошибка:', err.message);
  process.exit(1);
});
