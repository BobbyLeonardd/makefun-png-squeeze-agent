// Lossless PNG recompressor for make.fun's png-squeeze-01 bounty.
// Every screenshot is a stored colour-type-6 PNG. This program decodes it, builds
// every lossless colour form a PNG may use (palette, grey, grey+alpha, RGB, RGBA,
// and a tRNS key when one transparent value allows dropping the alpha channel),
// filters each form with all five PNG filters plus three per-row searches, weighs
// them with zlib, and writes the smallest file it found.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? process.env.INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? process.env.OUTPUT_DIR ?? '/output';

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

// Reads the screenshot: IHDR for the size, every IDAT chunk inflated as one zlib
// stream, then the five PNG filters undone into one flat sample array in RGBA order.
function readPng(path) {
  const data = new Uint8Array(readFileSync(path));
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = -1;
  const parts = [];
  while (at + 8 <= data.length) {
    const len = (data[at] << 24 | data[at + 1] << 16 | data[at + 2] << 8 | data[at + 3]) >>> 0;
    const type = String.fromCharCode(data[at + 4], data[at + 5], data[at + 6], data[at + 7]);
    const body = data.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = (body[0] << 24 | body[1] << 16 | body[2] << 8 | body[3]) >>> 0;
      height = (body[4] << 24 | body[5] << 16 | body[6] << 8 | body[7]) >>> 0;
      if (body[8] !== 8) throw new Error('unsupported bit depth');
      colourType = body[9];
    } else if (type === 'IDAT') parts.push(Buffer.from(body));
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const channels = colourType === 6 ? 4 : colourType === 2 ? 3 : colourType === 4 ? 2 : 1;
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error('unexpected raw length');
  const samples = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >>> 1;
      else if (filter === 4) pred = paeth(a, b, c);
      cur[i] = (row[i] + pred) & 255;
    }
    prev = cur;
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) for (let i = 0; i < n; i++) { rgba[i * 4] = samples[i * 3]; rgba[i * 4 + 1] = samples[i * 3 + 1]; rgba[i * 4 + 2] = samples[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  else if (colourType === 0) for (let i = 0; i < n; i++) { const g = samples[i]; rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = 255; }
  else if (colourType === 4) for (let i = 0; i < n; i++) { const g = samples[i * 2]; rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = samples[i * 2 + 1]; }
  else throw new Error('unsupported colour type');
  return { width, height, rgba };
}

// What the pixels hold: whether every pixel is opaque, whether every pixel is grey,
// and the distinct RGBA values (with counts, in first-appearance order) when there
// are at most 256 of them.
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  let many = false;
  const counts = new Map();
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (!many) {
      const w = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      const seen = counts.get(w);
      if (seen === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(w, 1);
      } else counts.set(w, seen + 1);
    }
  }
  return { opaque, grey, counts: many ? null : counts };
}

// The one fully transparent value (grey or RGB) that a tRNS chunk can key instead of
// an alpha channel: every pixel is opaque or that value at alpha 0, and no opaque
// pixel carries the same value.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function paletteForm(rgba, colours, byCount) {
  const entries = [...colours.keys()];
  if (byCount) entries.sort((x, y) => (colours.get(y) - colours.get(x)) || (x - y));
  const index = new Map();
  entries.forEach((w, i) => index.set(w, i));
  const n = rgba.length >>> 2;
  const samples = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    samples[i] = index.get(((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0);
  }
  const plte = new Uint8Array(entries.length * 3);
  let lastAlpha = -1;
  entries.forEach((w, i) => {
    plte[i * 3] = w >>> 24;
    plte[i * 3 + 1] = (w >>> 16) & 255;
    plte[i * 3 + 2] = (w >>> 8) & 255;
    if ((w & 255) !== 255) lastAlpha = i;
  });
  let trns = null;
  if (lastAlpha >= 0) {
    trns = new Uint8Array(lastAlpha + 1);
    for (let i = 0; i <= lastAlpha; i++) trns[i] = entries[i] & 255;
  }
  return { colourType: 3, bpp: 1, samples, plte, trns };
}

function channelForm(rgba, grey, opaque) {
  const key = opaque ? null : transparentKey(rgba, grey);
  if (grey) {
    const n = rgba.length >>> 2;
    if (opaque || key !== null) {
      const samples = new Uint8Array(n);
      for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
      return { colourType: 0, bpp: 1, samples, plte: null, trns: key === null ? null : Uint8Array.of(0, key) };
    }
    const samples = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { samples[i * 2] = rgba[i * 4]; samples[i * 2 + 1] = rgba[i * 4 + 3]; }
    return { colourType: 4, bpp: 2, samples, plte: null, trns: null };
  }
  const n = rgba.length >>> 2;
  if (opaque || key !== null) {
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) { samples[i * 3] = rgba[i * 4]; samples[i * 3 + 1] = rgba[i * 4 + 1]; samples[i * 3 + 2] = rgba[i * 4 + 2]; }
    const trns = key === null ? null : Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 255, 0, key & 255);
    return { colourType: 2, bpp: 3, samples, plte: null, trns };
  }
  return { colourType: 6, bpp: 4, samples: rgba, plte: null, trns: null };
}

function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) for (let i = 0; i < n; i++) out[i] = (cur[i] - (i >= bpp ? cur[i - bpp] : 0)) & 255;
  else if (type === 2) for (let i = 0; i < n; i++) out[i] = (cur[i] - (prev === null ? 0 : prev[i])) & 255;
  else if (type === 3) for (let i = 0; i < n; i++) out[i] = (cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >>> 1)) & 255;
  else for (let i = 0; i < n; i++) out[i] = (cur[i] - paeth(i >= bpp ? cur[i - bpp] : 0, prev === null ? 0 : prev[i], prev !== null && i >= bpp ? prev[i - bpp] : 0)) & 255;
}

// one row per filter byte: a fixed filter for every row, or per-row picks by the
// minimum-sum heuristic, the fewest distinct byte pairs, or a trial deflate of the
// row behind the 32 KiB already written.
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride + 1));
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    let pick = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      trial[t][0] = t;
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') {
        cost = 0;
        const row = trial[t];
        for (let i = 1; i <= stride; i++) cost += row[i] < 128 ? row[i] : 256 - row[i];
      } else if (choice === 'pairs') {
        cost = 0;
        const row = trial[t];
        stamp++;
        for (let i = 2; i <= stride; i++) {
          const pair = (row[i - 1] << 8) | row[i];
          if (seen[pair] !== stamp) { seen[pair] = stamp; cost++; }
        }
      } else {
        const before = raw.subarray(Math.max(0, at - 32768), at);
        cost = before.length === 0
          ? deflateSync(trial[t], { level: 4, memLevel: 6 }).length
          : deflateSync(trial[t], { level: 4, memLevel: 6, dictionary: before }).length;
      }
      if (cost < best) { best = cost; pick = t; }
    }
    raw[at] = pick;
    raw.set(trial[pick].subarray(1), at + 1);
  }
  return raw;
}

// the smallest zlib stream this program can make for the best screened forms: the
// choices are screened at a low level (the palette only unfiltered, Up and minsum,
// whose data is one byte a pixel), then the two best are pressed at level 9 over a
// few block sizes and strategies (smaller blocks adapt to row-to-row changes).
function screen(form) {
  const picks = form.colourType === 3
    ? [0, 2, 'minsum']
    : form.bpp === 1
      ? [0, 2, 4, 'minsum', 'pairs', 'brute']
      : [0, 2, 4, 'minsum', 'pairs'];
  const out = [];
  for (const choice of picks) {
    const raw = filtered(form.samples, form.width, form.height, form.bpp, choice);
    out.push({ form, raw, size: deflateSync(raw, { level: 6, memLevel: 6 }).length });
  }
  return out;
}

function finish(raw) {
  let best = null;
  for (const [memLevel, strategy] of [[5, constants.Z_DEFAULT_STRATEGY], [6, constants.Z_DEFAULT_STRATEGY], [5, constants.Z_FILTERED], [6, constants.Z_FILTERED]]) {
    const z = deflateSync(raw, { level: 9, memLevel, strategy });
    if (best === null || z.length < best.length) best = z;
  }
  return best;
}

function encode(form, idat) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, form.width);
  view.setUint32(4, form.height);
  ihdr[8] = 8;
  ihdr[9] = form.colourType;
  const parts = [SIG, chunk('IHDR', ihdr)];
  if (form.plte !== null) parts.push(chunk('PLTE', form.plte));
  if (form.trns !== null) parts.push(chunk('tRNS', form.trns));
  parts.push(chunk('IDAT', idat), chunk('IEND', new Uint8Array(0)));
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function squeeze(inputPath, outputPath) {
  const { width, height, rgba } = readPng(inputPath);
  const { opaque, grey, counts } = analyse(rgba);
  const forms = [];
  if (counts !== null) {
    forms.push(paletteForm(rgba, counts, false));
    forms.push(paletteForm(rgba, counts, true));
  }
  if (grey) forms.push(channelForm(rgba, true, opaque));
  else if (counts === null) forms.push(channelForm(rgba, false, opaque));
  const overhead = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
  let screened = [];
  for (const form of forms) {
    form.width = width;
    form.height = height;
    for (const item of screen(form)) {
      item.size += overhead(form);
      screened.push(item);
    }
  }
  screened.sort((a, b) => a.size - b.size);
  screened = screened.slice(0, 2);
  let best = null;
  for (const item of screened) {
    const file = encode(item.form, finish(item.raw));
    if (best === null || file.length < best.length) best = file;
  }
  writeFileSync(outputPath, best);
}

for (const id of readdirSync(IN_DIR).sort()) {
  const inputPath = join(IN_DIR, id, 'image.png');
  const outputPath = join(OUT_DIR, id, 'image.png');
  try {
    mkdirSync(join(OUT_DIR, id), { recursive: true });
    squeeze(inputPath, outputPath);
  } catch (error) {
    mkdirSync(join(OUT_DIR, id), { recursive: true });
    writeFileSync(outputPath, readFileSync(inputPath));
  }
}