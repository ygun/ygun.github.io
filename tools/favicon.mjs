// Generates the favicon set for ygun.github.io from a single vector spec.
// Usage: node tools/favicon.mjs [--preview]
//
// Design: rounded square with a diagonal blue gradient and a white "Y" monogram.
// Everything (SVG source, PNG rasters, ICO container) is derived from the constants below,
// so tweaking a colour or glyph point regenerates the whole set consistently.

import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// Design spec (canvas units, 64x64 grid)
// ---------------------------------------------------------------------------

const VIEW = 64;

const BG_TOP = [0x5b, 0x9d, 0xff]; // #5b9dff
const BG_BOTTOM = [0x1e, 0x40, 0xaf]; // #1e40af
const GLYPH = [0xff, 0xff, 0xff];

const CORNER_RADIUS = 14; // rounded square corners, 0 for full bleed
const STROKE = 9; // Y stroke width
const ARMS = [
  [20, 19.5, 32, 32],
  [44, 19.5, 32, 32],
  [32, 32, 32, 45],
];

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

const hex = ([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

function buildSvg(radius) {
  const path = `M${ARMS[0][0]} ${ARMS[0][1]} L${ARMS[0][2]} ${ARMS[0][3]} L${ARMS[1][0]} ${ARMS[1][1]} M${ARMS[2][0]} ${ARMS[2][1]} V${ARMS[2][3]}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW} ${VIEW}" role="img" aria-label="Ygun">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${hex(BG_TOP)}"/>
      <stop offset="1" stop-color="${hex(BG_BOTTOM)}"/>
    </linearGradient>
  </defs>
  <rect width="${VIEW}" height="${VIEW}" rx="${radius}" fill="url(#bg)"/>
  <path d="${path}" fill="none" stroke="${hex(GLYPH)}" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

function insideRoundedSquare(x, y, size, radius) {
  const qx = Math.abs(x - size / 2) - (size / 2 - radius);
  const qy = Math.abs(y - size / 2) - (size / 2 - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
  return outside <= 0;
}

function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

// ---------------------------------------------------------------------------
// Rasterizer: supersampled coverage, premultiplied accumulation
// ---------------------------------------------------------------------------

function render(size, { radius, glyph = true }) {
  const scale = size / VIEW;
  const samples = size <= 64 ? 8 : 4;
  const coverage = new Float64Array(size * size * 4); // premultiplied rgba accumulators
  const r = radius * scale;
  const halfStroke = (STROKE * scale) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;

          if (!insideRoundedSquare(px, py, size, r)) continue;

          let color = null;
          if (glyph) {
            for (const [x1, y1, x2, y2] of ARMS) {
              if (distanceToSegment(px, py, x1 * scale, y1 * scale, x2 * scale, y2 * scale) <= halfStroke) {
                color = GLYPH;
                break;
              }
            }
          }
          if (!color) {
            const t = (px + py) / (2 * size);
            color = [
              Math.round(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t),
              Math.round(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t),
              Math.round(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t),
            ];
          }

          ar += color[0];
          ag += color[1];
          ab += color[2];
          aa += 1;
        }
      }

      const alpha = aa / (samples * samples);
      const i = (y * size + x) * 4;
      if (aa > 0) {
        coverage[i] = ar / aa;
        coverage[i + 1] = ag / aa;
        coverage[i + 2] = ab / aa;
        coverage[i + 3] = alpha * 255;
      }
    }
  }

  return coverage;
}

// ---------------------------------------------------------------------------
// PNG / ICO encoding
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    for (let x = 0; x < size * 4; x++) {
      raw[y * (stride + 1) + 1 + x] = Math.round(rgba[y * stride + x]);
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(entries.length, 4);

  let offset = 6 + entries.length * 16;
  const directory = [];
  for (const { size, data } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    directory.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...directory, ...entries.map((e) => e.data)]);
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

function write(name, data) {
  const target = join(ROOT, name);
  writeFileSync(target, data);
  console.log(`  ${name}  ${(data.length / 1024).toFixed(1)} KiB`);
}

const files = [
  ["favicon.svg", () => buildSvg(CORNER_RADIUS)],
  ["favicon.ico", () => {
    const sizes = [16, 32, 48];
    return encodeIco(sizes.map((size) => ({ size, data: encodePng(size, render(size, { radius: CORNER_RADIUS })) })));
  }],
  ["apple-touch-icon.png", () => encodePng(180, render(180, { radius: 0 }))],
  ["icon-192.png", () => encodePng(192, render(192, { radius: CORNER_RADIUS }))],
  ["icon-512.png", () => encodePng(512, render(512, { radius: CORNER_RADIUS }))],
];

console.log("Writing favicon set:");
const generated = new Map();
for (const [name, build] of files) {
  const data = build();
  generated.set(name, data);
  write(name, data);
}

// ---------------------------------------------------------------------------
// Optional preview sheet: --preview writes a temp PNG to eyeball small sizes
// ---------------------------------------------------------------------------

if (process.argv.includes("--preview")) {
  const sizes = [16, 32, 48, 180];
  const cell = 200;
  const scale = cell / sizes[sizes.length - 1];
  const rows = [
    { bg: [0xf5, 0xf7, 0xfb], label: "light" },
    { bg: [0x20, 0x21, 0x24], label: "dark" },
  ];

  const width = sizes.length * cell;
  const height = rows.length * cell;
  const sheet = Buffer.alloc(width * height * 4);

  for (const row of rows) {
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < cell; y++) {
        const i = ((row === rows[0] ? y : cell + y) * width + x) * 4;
        sheet[i] = row.bg[0];
        sheet[i + 1] = row.bg[1];
        sheet[i + 2] = row.bg[2];
        sheet[i + 3] = 255;
      }
    }
  }

  sizes.forEach((size, index) => {
    const rgba = render(size, { radius: CORNER_RADIUS });
    // draw icon centred in each cell, scaled to half the cell height
    const target = Math.round(cell / 2);
    for (let y = 0; y < target; y++) {
      for (let x = 0; x < target; x++) {
        const sx = Math.min(size - 1, Math.floor((x * size) / target));
        const sy = Math.min(size - 1, Math.floor((y * size) / target));
        const si = (sy * size + sx) * 4;
        if (rgba[si + 3] < 128) continue;
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
          const py = rowIndex * cell + Math.floor(cell / 2) - Math.floor(target / 2) + y;
          const px = index * cell + Math.floor(cell / 2) - Math.floor(target / 2) + x;
          const di = (py * width + px) * 4;
          sheet[di] = rgba[si];
          sheet[di + 1] = rgba[si + 1];
          sheet[di + 2] = rgba[si + 2];
          sheet[di + 3] = 255;
        }
      }
    }
  });

  const preview = join(tmpdir(), "dsh-favicon-preview.png");
  writeFileSync(preview, encodePngCell(width, height, sheet));
  console.log(`Preview: ${preview}`);
}

function encodePngCell(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < stride; x++) raw[y * (stride + 1) + 1 + x] = Math.round(rgba[y * stride + x]);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}