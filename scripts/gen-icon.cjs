/*
 * Generates a 256x256 "statistics" app icon (rounded blue tile + ascending bar
 * chart) with zero external deps: hand-rolls a PNG (zlib) and wraps it in an ICO.
 * Output: public/icon.ico (PNG-in-ICO) and public/icon.png.
 *
 * Run: node scripts/gen-icon.cjs
 */
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const W = 256
const H = 256

// RGBA canvas (transparent).
const px = Buffer.alloc(W * H * 4, 0)
const set = (x, y, r, g, b, a = 255) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  // simple source-over onto existing pixel
  const ba = px[i + 3] / 255
  const sa = a / 255
  const oa = sa + ba * (1 - sa)
  if (oa === 0) return
  px[i] = Math.round((r * sa + px[i] * ba * (1 - sa)) / oa)
  px[i + 1] = Math.round((g * sa + px[i + 1] * ba * (1 - sa)) / oa)
  px[i + 2] = Math.round((b * sa + px[i + 2] * ba * (1 - sa)) / oa)
  px[i + 3] = Math.round(oa * 255)
}

// Rounded-rect background (brand blue).
const rad = 52
const inRounded = (x, y) => {
  const cx = x < rad ? rad : x > W - 1 - rad ? W - 1 - rad : x
  const cy = y < rad ? rad : y > H - 1 - rad ? H - 1 - rad : y
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= rad * rad
}
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (inRounded(x, y)) set(x, y, 37, 99, 235, 255) // #2563EB
  }
}

// Filled rectangle helper (clipped to canvas).
const rect = (x0, y0, x1, y1, r, g, b, a = 255) => {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) set(x, y, r, g, b, a)
}

// Ascending bar chart (white), baseline near the bottom.
const baseline = 196
const barW = 30
const xs = [47, 91, 135, 179]
const tops = [150, 120, 90, 58]
for (let k = 0; k < xs.length; k++) {
  rect(xs[k], tops[k], xs[k] + barW, baseline, 255, 255, 255, 255)
}
// Baseline rule + a soft trend dot on the tallest bar.
rect(40, baseline, 216, baseline + 6, 255, 255, 255, 235)
rect(xs[3] + 2, tops[3] - 14, xs[3] + barW - 2, tops[3] - 4, 191, 219, 254, 255) // #BFDBFE cap

/* ---- PNG encode (RGBA, no interlace) ---- */
function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const t = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
  return Buffer.concat([len, t, data, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // color type RGBA
const raw = Buffer.alloc(H * (1 + W * 4))
for (let y = 0; y < H; y++) {
  const ro = y * (1 + W * 4)
  raw[ro] = 0 // filter: none
  px.copy(raw, ro + 1, y * W * 4, (y + 1) * W * 4)
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

/* ---- ICO wrapper (single 256x256 PNG entry) ---- */
const dir = Buffer.alloc(6)
dir.writeUInt16LE(0, 0)
dir.writeUInt16LE(1, 2)
dir.writeUInt16LE(1, 4)
const entry = Buffer.alloc(16)
entry[0] = 0 // width 0 => 256
entry[1] = 0 // height 0 => 256
entry.writeUInt16LE(1, 4) // planes
entry.writeUInt16LE(32, 6) // bpp
entry.writeUInt32LE(png.length, 8)
entry.writeUInt32LE(22, 12) // offset = 6 + 16
const ico = Buffer.concat([dir, entry, png])

const outDir = path.join(__dirname, '..', 'public')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico)
fs.writeFileSync(path.join(outDir, 'icon.png'), png)
console.log(`icon.ico: ${ico.length} bytes, icon.png: ${png.length} bytes (256x256)`)
