// Reader for forest.bin, the measured trees of dev/ground/pack.py: one file
// that the page reads piece by piece (HTTP ranges), so a view costs only the
// trees it shows. Pure: numbers in, numbers out.
//
// The trees form a pyramid. Level 4 holds the tallest tree of every 80 m cell,
// level 3 the tallest of every 40 m cell that has none yet, and so on to the
// 5 m cells of level 0. Reading on only ever adds trees, and every tree stands
// where the laser scan (or the aerial photo) found it, to 2.5 m.
//
// A block holds BLOCK x BLOCK cells of its level: 10.24 km a side at level 4,
// 1.28 km at level 1, whose blocks carry level 0 as well. The header has the
// first probabilities of the coder and the length of every block.

import { FormatError } from "./format.js";
import { decoder, flat } from "./rangecoder.js";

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

// head: the first bytes of the file
export function decodeHead(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length < 8 || String.fromCharCode(...u8.subarray(0, 4)) !== "TRE1") throw new FormatError("not a tree file");
  const size = u8[4] | (u8[5] << 8);
  if (size > u8.length) throw new FormatError("trees: header cut short");
  const d = decoder(u8.subarray(6, size), flat(1024));
  const start = new Uint16Array(ALL);
  for (let i = 0; i < ALL; i++) start[i] = d.tree(0, 8) * 16 + 8;
  const at = new Map();
  let from = size;
  for (let l = TOP; l >= 1; l--) {
    const s = 1 << (TOP - l);
    for (const [x, y] of order(WIDE * s, HIGH * s)) {
      const n = d.tree(256, 8) * 256;
      const len = n + d.tree(512, 8);
      if (len) at.set(l + "," + x + "," + y, [from, from + len]);
      from += len;
    }
  }
  return { start, at, size: from };
}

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
