// The readers of the scene's packed files, in one script because every script
// costs a request with its headers (limit W4): the height grids, the range
// coder they share with the trees and the buildings, reading a large file piece
// by piece, and the measured trees. Pure: numbers in, numbers out.
//
// The height grids are those written by blog/dev/cmd/terrain. Layout
// (little-endian): "TRN2", u16 version, u16 w, u16 h, u16 reserved, f32 cellM,
// f32 minM, f32 stepM, f32 maxM, u32 pad, f64 lon0, f64 lat0, f32 x0M, f32 y0M
// (56 bytes), then the cells from north to south, range coded (dev/terrain/
// pack.go): what each differs from a guess made of the cells west and north of
// it. Height = minM + q * stepM. "TRN1" is the same grid before Pack: w*h low
// bytes, then w*h high bytes of the folded residuals against left + above -
// above left.

export const HEADER_BYTES = 56;
// the largest grid a reader accepts (the finest shipped grid is under 1M cells)
export const MAX_CELLS = 1 << 21;

// every reader of fetched bytes or JSON throws this and nothing else
export class FormatError extends Error {
  constructor(message) {
    super(message);
    this.name = "FormatError";
  }
}

// a DataView over buf, or a FormatError when buf is not a buffer
export function viewOf(buf) {
  try {
    return new DataView(buf);
  } catch (e) {
    throw new FormatError("not a buffer");
  }
}

export function decode(buf) {
  const it = decoding(buf);
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
}

// the same a few rows at a time (it yields in between), for a page that has
// something else to do
export function* decoding(buf) {
  const v = viewOf(buf);
  const kind = buf.byteLength < HEADER_BYTES ? 0 : v.getUint32(0, false);
  if (kind !== 0x54524e31 && kind !== 0x54524e32) throw new FormatError("terrain: bad magic");
  if (v.getUint16(4, true) !== 2) throw new FormatError("terrain: unsupported version");
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  const n = w * h;
  if (n < 1 || n > MAX_CELLS) throw new FormatError("terrain: bad size");
  if (kind === 0x54524e31 && buf.byteLength < HEADER_BYTES + n * 2) throw new FormatError("terrain: truncated");
  if (kind === 0x54524e31 && buf.byteLength > HEADER_BYTES + n * 2) throw new FormatError("terrain: wrong length");
  const t = {
    w,
    h,
    cell: v.getFloat32(12, true),
    minM: v.getFloat32(16, true),
    stepM: v.getFloat32(20, true),
    maxM: v.getFloat32(24, true),
    lon0: v.getFloat64(32, true),
    lat0: v.getFloat64(40, true),
    x0: v.getFloat32(48, true),
    y0: v.getFloat32(52, true),
  };
  const inside = (x, lo, hi) => x >= lo && x <= hi;
  if (!(t.cell > 0 && t.cell <= 1e5 && t.stepM > 0 && t.stepM <= 1000 && inside(t.minM, -1e5, 1e5) && inside(t.maxM, -1e5, 1e5) && inside(t.lon0, -180, 180) && inside(t.lat0, -90, 90) && inside(t.x0, -1e8, 1e8) && inside(t.y0, -1e8, 1e8))) {
    throw new FormatError("terrain: bad header");
  }
  const q = kind === 0x54524e31 ? plain(buf, w, n) : yield* packed(new Uint8Array(buf, HEADER_BYTES), w, h);
  const heights = new Float32Array(n);
  for (let i = 0; i < n; i++) heights[i] = t.minM + q[i] * t.stepM;
  t.heights = heights;
  return t;
}

function plain(buf, w, n) {
  const lo = new Uint8Array(buf, HEADER_BYTES, n);
  const hi = new Uint8Array(buf, HEADER_BYTES + n, n);
  // the Uint16Array wraps the sums as the writer did
  const q = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const z = lo[i] | (hi[i] << 8);
    const west = i % w > 0;
    q[i] = ((z >> 1) ^ -(z & 1)) + (west ? q[i - 1] : 0) + (i >= w ? q[i - w] - (west ? q[i - w - 1] : 0) : 0);
  }
  return q;
}

// contexts as in pack.go: 16 classes of how far off the guesses beside a cell
// were, 32 for the number of bits, then 16 for each class and number
const CTX = 512 + 16 * 20 * 16;
const STEPS = [0, 1, 2, 3, 5, 7, 10, 14, 20, 28, 40, 60, 90, 140, 260];
const ROWS = 24;
function* packed(u8, w, h) {
  const d = decoder(u8, flat(CTX));
  const cls = new Uint8Array(262);
  for (let s = 0, k = 0; s < cls.length; s++) {
    while (k < 15 && s > STEPS[k]) k++;
    cls[s] = k;
  }
  // what lies outside the grid is filled in as the writer did
  const q = new Int32Array(w * h), off = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    if (y % ROWS === ROWS - 1) yield;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, up = i - w, last = x === w - 1;
      let n = y ? q[up] : 0;
      const west = x ? q[i - 1] : n;
      if (!y) n = west;
      const nw = x && y ? q[up - 1] : n, ne = y && !last ? q[up + 1] : n;
      const ww = x > 1 ? q[i - 2] : west, nne = y > 1 && !last ? q[up - w + 1] : ne;
      const guess = (4 * (west + n - nw) + 2 * (west + ne - n) + 2 * west - ww + n + ne - nne + 4) >> 3;
      const eu = y ? Math.abs(off[up]) : 0;
      const s = 2 * (x ? Math.abs(off[i - 1]) : 0) + 2 * eu + (y && !last ? Math.abs(off[up + 1]) : eu) + (x && y ? Math.abs(off[up - 1]) : eu);
      const c = cls[Math.min(s, 261)];
      const k = d.tree(c * 32, 5);
      if (k > 18) throw new FormatError("terrain: bad cell");
      const top = Math.min(k, 3);
      const z = (1 << k) + (d.tree(512 + (c * 20 + k) * 16, top) << (k - top)) + d.raw(k - top) - 1;
      off[i] = (z >> 1) ^ -(z & 1);
      q[i] = guess + off[i];
    }
  }
  return q;
}

// heightAt samples the grid bilinearly at local km (x east, north). Null
// outside the grid.
export function heightAt(t, xKm, nKm) {
  const c = (xKm * 1000 - t.x0) / t.cell;
  const r = (t.y0 - nKm * 1000) / t.cell;
  if (c < 0 || r < 0 || c > t.w - 1 || r > t.h - 1) return null;
  const c0 = Math.min(t.w - 2, Math.floor(c)), r0 = Math.min(t.h - 2, Math.floor(r));
  const fc = c - c0, fr = r - r0;
  const H = t.heights, i = r0 * t.w + c0;
  const top = H[i] * (1 - fc) + H[i + 1] * fc;
  const bot = H[i + t.w] * (1 - fc) + H[i + t.w + 1] * fc;
  return top * (1 - fr) + bot * fr;
}

// the peaks the page's shots are built from (shots.js sectionShots)
export const REQUIRED_PEAKS = ["South Sister", "Broken Top", "Mount Bachelor"];
const num = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

// parsePeaks: the peaks of a peaks.json document, each with the fields the
// scene reads checked; bad entries are dropped. FormatError when the document
// has no peaks array or lacks the place and the peaks the shots need.
export function parsePeaks(doc) {
  const list = doc && Array.isArray(doc.peaks) ? doc.peaks : null;
  if (!list || list.length > 1000) throw new FormatError("peaks: no list");
  const peaks = [];
  for (const p of list) {
    if (!p || typeof p !== "object") continue;
    const id = typeof p.id === "number" && Number.isFinite(p.id) ? String(p.id) : p.id;
    if (typeof id !== "string" || !id || typeof p.name !== "string" || !p.name || p.name.length > 200) continue;
    if (p.kind !== "summit" && p.kind !== "place") continue;
    if (!(num(p.lat, -90, 90) && num(p.lon, -180, 180) && num(p.elevM, -500, 9000) && num(p.x, -1e6, 1e6) && num(p.y, -1e6, 1e6))) continue;
    peaks.push({ ...p, id });
  }
  const named = (n) => peaks.some((p) => p.kind === "summit" && p.name === n);
  if (!peaks.some((p) => p.kind === "place") || !REQUIRED_PEAKS.every(named)) throw new FormatError("peaks: missing required entries");
  return peaks;
}

// withTown puts the ground around Bend (grid town) under the rows of grid core,
// for one texture: both must have the same cells. Heights keep their metres.
export function withTown(core, town) {
  if (Math.abs(core.cell - town.cell) > 1e-3) throw new FormatError("terrain: town cells");
  const w = Math.max(core.w, town.w), h = core.h + town.h;
  const heights = new Float32Array(w * h).fill(core.minM);
  for (let r = 0; r < core.h; r++) heights.set(core.heights.subarray(r * core.w, (r + 1) * core.w), r * w);
  for (let r = 0; r < town.h; r++) heights.set(town.heights.subarray(r * town.w, (r + 1) * town.w), (core.h + r) * w);
  return { w, h, heights, minM: Math.min(core.minM, town.minM), stepM: core.stepM, cell: core.cell, parts: [[0, core.h, core.w], [core.h, town.h, town.w]] };
}

// ---- the range coder ----
// of the grids, the measured trees and the buildings: an adaptive binary range
// coder as in LZMA. Every bit is read with a probability that
// follows the bits read before it in the same context; the encoder is
// dev/ground/rc.py.

const HALF = 2048;

// u8: the coded bytes. start: the first probabilities (0..4095), one a context
export function decoder(u8, start) {
  const p = Uint16Array.from(start);
  let at = 0, code = 0, range = 0xffffffff;
  const next = () => (at < u8.length ? u8[at++] : 0);
  for (let i = 0; i < 4; i++) code = ((code << 8) | next()) >>> 0;
  const fill = () => {
    while (range < 0x1000000) {
      range = (range << 8) >>> 0;
      code = ((code << 8) | next()) >>> 0;
    }
  };
  const bit = (c) => {
    const q = p[c], r = (range >>> 12) * q;
    const b = code < r ? 0 : 1;
    if (b) {
      code -= r;
      range -= r;
      p[c] = q - (q >> 5);
    } else {
      range = r;
      p[c] = q + ((4096 - q) >> 5);
    }
    fill();
    return b;
  };
  // k bits without a guess, highest first
  const raw = (k) => {
    let v = 0;
    for (; k > 0; k--) {
      range >>>= 1;
      const b = code < range ? 0 : 1;
      if (b) code -= range;
      v = v * 2 + b;
      fill();
    }
    return v;
  };
  // one of n values, all as likely
  const pick = (n) => {
    range = Math.floor(range / n);
    const v = Math.min(n - 1, Math.floor(code / range));
    code -= v * range;
    fill();
    return v;
  };
  // a number of k bits, each bit in the context of the ones above it
  const tree = (c, k) => {
    let m = 1;
    for (let i = 0; i < k; i++) m = m * 2 + bit(c + m);
    return m - (1 << k);
  };
  return { bit, raw, pick, tree };
}

export const flat = (n) => new Uint16Array(n).fill(HALF);

// ---- pieces ----
// Reads pieces of a large file. The trees and the buildings each lie in one
// file whose pieces a view asks for one by one; pieces asked for in the same
// moment that lie close together in the file travel as one request. The
// request itself comes from outside.

// pieces with no more than this many bytes between them are fetched together:
// about what the headers of another request would cost
export const GAP = 1500;

// whoever asked works on its piece for some milliseconds; a press or a scroll
// gets its turn before the next piece is handed over
const breath = () => new Promise((r) => setTimeout(r));

// load(from, to): a promise of { buf, at }: the bytes that came and where in
// the file they start (0 when the server sent all of it, which is then kept).
// Returns read(from, to): a promise of those bytes; past the end of the file
// they are fewer
export function ranged(load, gap = GAP) {
  let queue = [], whole = null;
  const cut = (buf, at, q) => buf.slice(Math.max(0, q.from - at), Math.max(0, q.to - at));
  function flush() {
    const all = queue.sort((a, b) => a.from - b.from);
    queue = [];
    const groups = [];
    for (const q of all) {
      const g = groups[groups.length - 1];
      if (g && q.from <= g.to + gap) {
        g.to = Math.max(g.to, q.to);
        g.list.push(q);
      } else groups.push({ from: q.from, to: q.to, list: [q] });
    }
    for (const g of groups) {
      (whole ? Promise.resolve({ buf: whole, at: 0 }) : load(g.from, g.to)).then(async ({ buf, at }) => {
        if (at === 0 && buf.byteLength > g.to) whole = buf;
        for (const [i, q] of g.list.entries()) {
          if (i) await breath();
          q.done(cut(buf, at, q));
        }
      }).catch((e) => { for (const q of g.list) q.fail(e); });
    }
  }
  return (from, to) => new Promise((done, fail) => {
    if (queue.push({ from, to, done, fail }) === 1) Promise.resolve().then(flush);
  });
}

// ---- the measured trees ----
// Reader for forest.bin (dev/ground/pack.py): one file
// that the page reads piece by piece (HTTP ranges), so a view costs only the
// trees it shows.
//
// The trees form a pyramid. Level 4 holds the tallest tree of every 80 m cell,
// level 3 the tallest of every 40 m cell that has none yet, and so on to the
// 5 m cells of level 0. Reading on only ever adds trees, and every tree stands
// where the laser scan (or the aerial photo) found it, to 2.5 m.
//
// A block holds BLOCK x BLOCK cells of its level: 10.24 km a side at level 4,
// 1.28 km at level 1, whose blocks carry level 0 as well. The header has the
// first probabilities of the coder and the length of every block.

export const BLOCK = 128;
export const UNIT_KM = 0.0025;
// the ground covered: west and south edge (km), blocks of level 4 across and up
export const WEST = -15.36, SOUTH = -20.48, WIDE = 5, HIGH = 4;
export const TOP = 4;
// what to ask for first: the whole header fits in it
export const HEAD_BYTES = 4096;
// tiles of the page (trees.js TILE_KM) along a block's side, by level
export const TILES = [1, 1, 2, 4, 8];

// contexts of the coder, as in dev/ground/pyr.py
const OCC = 0, TALL = 64, KIND = TALL + 16 * 64, CROWN = KIND + 16, COVER = CROWN + 60, ALL = COVER + 80;
const step = (h) => Math.max(0, Math.min(15, Math.floor((h - 3) / 3)));

// morton order keeps neighbours together in the file, so one request can
// bring several
export function order(w, h) {
  const out = [];
  const go = (x, y, s) => {
    if (x >= w || y >= h) return;
    if (s === 1) out.push([x, y]);
    else for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) go(x + (dx * s) / 2, y + (dy * s) / 2, s / 2);
  };
  go(0, 0, 64);
  return out;
}

// the head of forest.bin or homes.bin, from the first bytes of the file: the
// first probabilities of n contexts, then the length of every block. keys: the
// blocks' names in the file's order
export function readHead(buf, magic, n, keys) {
  const u8 = new Uint8Array(buf);
  if (u8.length < 8 || String.fromCharCode(...u8.subarray(0, 4)) !== magic) throw new FormatError("not a file of " + magic);
  const size = u8[4] | (u8[5] << 8);
  if (size > u8.length) throw new FormatError(magic + ": header cut short");
  const d = decoder(u8.subarray(6, size), flat(1024));
  const start = new Uint16Array(n).map(() => d.tree(0, 8) * 16 + 8);
  const at = new Map();
  let from = size;
  for (const key of keys) {
    const high = d.tree(256, 8) * 256, len = high + d.tree(512, 8);
    if (len) at.set(key, [from, from + len]);
    from += len;
  }
  return { start, at, size: from };
}
export const decodeHead = (buf) => readHead(buf, "TRE1", ALL, [4, 3, 2, 1].flatMap((l) => order(WIDE << (TOP - l), HIGH << (TOP - l)).map((p) => l + "," + p)));

// decodeBlock: the trees of block (l, bx, by). parent: the cells that
// decodeBlock gave for the block above it (null at the top). Returns { cells,
// trees }: for every cell of the block the tree that stands for it, its
// tallest (place in units from the corner of the map, height, kind), for the
// blocks below; and the trees this block adds, FIELDS numbers each: level, x
// and y (units), height (m), kind, crown class, cover class of its cell
export const FIELDS = 7;
const cellsOf = (side) => ({ x: new Uint16Array(side * side), y: new Uint16Array(side * side), tall: new Uint8Array(side * side), kind: new Uint8Array(side * side) });
export function decodeBlock(u8, start, l, bx, by, parent) {
  const d = decoder(u8, start);
  const trees = [];
  // the tree of cell (cx, cy) of level v (counted over the whole map), under
  // one of height ph and kind pk; kept as cell i of c
  const add = (c, i, v, cx, cy, ph, pk) => {
    const side = 1 << (v + 1), at = d.raw(2 * (v + 1));
    const x = cx * side + Math.floor(at / side), y = cy * side + (at % side);
    const tall = d.tree(TALL + step(ph) * 64, 6);
    const kind = d.tree(KIND + pk * 4, 2);
    if (kind > 2) throw new FormatError("trees: kind");
    const crown = d.tree(CROWN + (v * 3 + kind) * 4, 2);
    trees.push(v, x, y, tall, kind, crown, v >= 2 ? d.tree(COVER + v * 16, 3) : 0);
    set(c, i, x, y, tall, kind);
  };
  const set = (c, i, x, y, tall, kind) => {
    c.x[i] = x;
    c.y[i] = y;
    c.tall[i] = tall;
    c.kind[i] = kind;
  };
  // the cells of level v: four under each of n x n cells of `over` from (ox, oy)
  const under = (over, v, ox, oy, n) => {
    const side = 2 * n, c = cellsOf(side);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const p = (oy + y) * BLOCK + ox + x, ph = over.tall[p];
        if (!ph) continue;
        const own = ((over.x[p] >> (v + 1)) & 1) + 2 * ((over.y[p] >> (v + 1)) & 1);
        let near = 0;
        for (let q = 0; q < 4; q++) {
          const cx = 2 * x + (q & 1), cy = 2 * y + (q >> 1), i = cy * side + cx;
          if (q === own) set(c, i, over.x[p], over.y[p], ph, over.kind[p]);
          else if (d.bit(OCC + v * 3 + Math.min(near, 2) + 16 * (1 + Math.min(2, Math.floor(ph / 10))))) {
            add(c, i, v, bx * BLOCK * (v === l ? 1 : 2) + cx, by * BLOCK * (v === l ? 1 : 2) + cy, ph, over.kind[p]);
          } else continue;
          near++;
        }
      }
    }
    return c;
  };
  let cells;
  if (l === TOP) {
    cells = cellsOf(BLOCK);
    for (let y = 0; y < BLOCK; y++) {
      for (let x = 0; x < BLOCK; x++) {
        const i = y * BLOCK + x;
        const near = (x > 0 && cells.tall[i - 1] ? 1 : 0) + (y > 0 && cells.tall[i - BLOCK] ? 1 : 0);
        if (d.bit(OCC + TOP * 3 + near)) add(cells, i, TOP, bx * BLOCK + x, by * BLOCK + y, 63, 3);
      }
    }
  } else cells = under(parent, l, ((bx & 1) * BLOCK) / 2, ((by & 1) * BLOCK) / 2, BLOCK / 2);
  // the finest cells come with those of level 1
  if (l === 1) under(cells, 0, 0, 0, BLOCK);
  return { cells, trees: Uint16Array.from(trees) };
}
