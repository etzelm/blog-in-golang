// The trees around Bend as measured: every tree drawn here was found by the
// 2009 to 2011 laser scan of Deschutes County, or in the aerial photos of 2024
// where the scan has a gap, and stands at its measured place with its measured
// height and crown (forest.bin, built by dev/ground, read by format.js). Nothing
// is scattered.
//
// From far away not every tree can be drawn. The file is a pyramid: the tallest
// tree of every 80 m cell comes first, then of every 40, 20, 10 and 5 m cell. A
// frame draws each tile down to the cell size that its distance calls for, and
// a tree that stands for its cell grows as wide as the crowns the cell holds
// (their measured cover). Coming closer only ever adds trees; none moves or
// changes its height. Pure, apart from the GLSL.

import { header, grid, coreGrid, SHINE, HAZE, SHADE, THROUGH, TREE_KM, FADE_PX } from "./shaders.js";
import { frustum, inView } from "./mesh.js";
import { hash, houseKeep, HOUSE_KM, HOUSE_STRIDE, NEAR_PX } from "./town.js";
import { decodeHead, decodeBlock, FIELDS, HEAD_BYTES, TILES, TOP, UNIT_KM, WEST, SOUTH } from "./format.js";

export const TILE_KM = 1.28;
export const STRIDE = 20;
// by quality tier: the picture (square pixels) one drawn tree should stand for,
// the most to draw, and how many pieces of the file may be on their way at
// once. The lowest tier has no trees.
export const FOREST = {
  1: null,
  2: { area: 16, max: 60000, ask: 6 },
  3: { area: 7, max: 110000, ask: 6 },
};
// and never farther than this, whatever the screen
export const REACH_KM = 36;
// and the buildings
export const TOWN_KM = 20;
// the size on screen (pixels) at which a mean tree's own shadow is gone
export const CAST_PX = 9;
// higher above the ground than this, the ground colour does the job; the trees
// thin out over the last part of it (the houses go by their size alone)
export const MAX_ABOVE_KM = 2.6;
export const THIN_ABOVE_KM = 2.1;
// a level is asked for once this share of it would show: a piece of the file
// for a handful of trees is not worth its bytes
export const SPARE = 0.3;
// trees that come nearer than their level was shown grow over this long
export const GROW_MS = 700;
// as many trees may be made ready for the graphics card in one frame (some
// 5 ms), the nearest first; the others keep what they show until their turn
export const MAKE = 6000;
// as many trees as one drawn group may show
export const GROUP = 7;
// tiles kept with the graphics card: all that the page's own views show, and
// some of a reader's who flies about; the ones longest out of the picture go
// first
export const KEEP_TILES = 800;
const NONE = new Uint16Array(0);

// A tree as a tile keeps it: x, y, and in 16 bits the rest of its FIELDS
// (format.js): level 3, height 6, kind 2, crown class 2, cover class 3
export const tight = (list, o) => [list[o + 1], list[o + 2], (list[o] << 13) | (list[o + 3] << 7) | (list[o + 4] << 5) | (list[o + 5] << 3) | list[o + 6]];
// and the trees of some levels as FIELDS numbers each again
export function loose(raw) {
  const out = new Uint16Array((raw.reduce((n, r) => n + r.length, 0) / 3) * FIELDS);
  let o = 0;
  for (const r of raw) {
    for (let i = 0; i < r.length; i += 3, o += FIELDS) {
      const v = r[i + 2];
      out.set([v >> 13, r[i], r[i + 1], (v >> 7) & 63, (v >> 5) & 3, (v >> 3) & 3, v & 7], o);
    }
  }
  return out;
}
// the cells of level 4 (km)
const CELL_KM = 0.08;
const LEVELS = TOP + 1;
// the smallest cells of the file (km), and how many of all cells hold a tree
const FINEST_KM = 0.005, FILLED = 0.55;

// the kinds: how much of a spire the crown is (else round), and the colour of
// its needles in the photos, a quarter lighter because those see half of every
// crown in its own shade
export const KINDS = [
  { name: "ponderosa", spire: 0.48, rgb: [0.265, 0.29, 0.235] },
  { name: "juniper", spire: 0.05, rgb: [0.285, 0.31, 0.26] },
  { name: "conifer", spire: 1, rgb: [0.212, 0.25, 0.21] },
];
// crown width (m) of a tree h metres tall, and what the four classes of the
// file stand for as a share of it (dev/ground/pack.py)
export const crownOf = (h) => 1.2 + 0.17 * h;
export const CROWNS = [0.58, 0.85, 1.16, 1.6];

// instances: trees (format.js decodeBlock) of one level as STRIDE bytes each: x
// km, height km, z km (= -north) as floats, then eight bytes: rank, height
// (0.2 m), half crown as a share of the height, spire; red, green, blue (at
// half scale), cover of its cell. Sorted by rank, coarse levels first
export function instances(list, height) {
  const n = list.length / FIELDS;
  const idx = new Uint32Array(n), rank = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * FIELDS;
    rank[i] = Math.min(254, ((TOP - list[o] + hash(list[o + 1], list[o + 2])) / LEVELS) * 255);
    idx[i] = i;
  }
  idx.sort((a, b) => rank[a] - rank[b]);
  const u8 = new Uint8Array(n * STRIDE), f = new Float32Array(u8.buffer);
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < n; k++) {
    const i = idx[k], o = i * FIELDS;
    const ux = list[o + 1], uy = list[o + 2], tall = list[o + 3];
    const x = WEST + (ux + 0.5) * UNIT_KM, north = SOUTH + (uy + 0.5) * UNIT_KM;
    const h = height(x, north) ?? 0;
    const kind = KINDS[list[o + 4]];
    const r = hash(uy, ux), tone = 0.82 + 0.36 * r, warm = (hash(ux + 7, uy) - 0.5) * 0.09;
    f.set([x, h / 1000, -north], k * 5);
    const b = k * STRIDE + 12;
    u8[b] = rank[i];
    u8[b + 1] = Math.min(255, tall * 5);
    u8[b + 2] = Math.min(255, ((crownOf(tall) * CROWNS[list[o + 5]]) / 2 / tall) * 400);
    u8[b + 3] = 255 * Math.min(1, Math.max(0, kind.spire + (r - 0.5) * 0.1));
    for (let q = 0; q < 3; q++) u8[b + 4 + q] = Math.min(255, 255 * kind.rgb[q] * 1.05 * tone * (1 + [warm, 0, -warm][q]) * 2);
    // at the fine levels a tree stands for little more than itself
    u8[b + 7] = list[o] >= 2 ? ((list[o + 6] + 0.5) / 8) * 255 : 90;
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  // the ranks once more on their own: the rest is let go once it is with the
  // graphics card (gl.js)
  return { n, data: u8, rank: Uint8Array.from(idx, (i) => rank[i]), lo: lo / 1000, hi: hi / 1000 };
}

// count: how many of a tile's trees or buildings (sorted by rank) lie under
// `keep`
// two byte arrays one after the other
export const join = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

export function count(tile, keep) {
  if (keep >= 1) return tile.n;
  let a = 0, b = tile.n;
  const r = keep * 255;
  while (a < b) {
    const m = (a + b) >> 1;
    if (tile.rank[m] < r) a = m + 1;
    else b = m;
  }
  return a;
}

// createForest keeps the tiles. read(from, to): a promise of those bytes of
// the file (an ArrayBuffer), or null for no trees at all, only the town.
// height(x, n): metres or null. arrived(): called when
// new trees came in, so the page can draw them
export function createForest(read, height, arrived = () => {}) {
  const tiles = new Map();
  // blocks of the file by name: a promise's worth of state, then the cells
  const blocks = new Map();
  let head = null, busy = 0, failed = 0;
  let town = null;
  let frame = 0;
  let last = null;
  const R = (TILE_KM * Math.SQRT2) / 2;
  const horizon = new Float64Array(720);
  const tileAt = (ti, tj) => {
    const key = ti + "," + tj;
    if (!tiles.has(key)) tiles.set(key, { ti, tj, raw: [], n: 0, data: null, rank: null, have: 0, made: 0, shown: 0, since: -Infinity, homes: null, used: 0 });
    return tiles.get(key);
  };
  const T0 = Math.round(WEST / TILE_KM), T1 = Math.round(SOUTH / TILE_KM);

  // a block's trees go to the tiles they stand in
  function sort(l, bx, by, list) {
    const per = TILES[l], u = TILE_KM / UNIT_KM;
    const parts = Array.from({ length: per * per }, () => []);
    for (let i = 0; i < list.length; i += FIELDS) {
      const k = (Math.floor(list[i + 2] / u) - by * per) * per + Math.floor(list[i + 1] / u) - bx * per;
      parts[k].push(...tight(list, i));
    }
    parts.forEach((p, k) => {
      const t = tileAt(T0 + bx * per + (k % per), T1 + by * per + Math.floor(k / per));
      t.raw[TOP - l] = p.length ? Uint16Array.from(p) : NONE;
      t.have = Math.max(t.have, l === 1 ? LEVELS : TOP - l + 1);
      t.stale = true;
    });
  }

  // ask for the piece of the file that brings tile (ti, tj) one level further;
  // false when there is nothing more to ask for
  function ask(t, room) {
    const l = TOP - t.have;
    if (l < 1) return false;
    const bx = Math.floor((t.ti - T0) / TILES[l]), by = Math.floor((t.tj - T1) / TILES[l]);
    const key = l + "," + bx + "," + by;
    const have = blocks.get(key);
    if (have) return !have.done;
    if (!room) return true;
    const up = l < TOP ? blocks.get(l + 1 + "," + (bx >> 1) + "," + (by >> 1)) : null;
    const at = head.at.get(key);
    const b = { done: false, cells: null };
    blocks.set(key, b);
    if (!at) {
      // nothing grows here, or nothing finer
      b.done = true;
      sort(l, bx, by, []);
      return ask(t, room);
    }
    busy++;
    read(at[0], at[1]).then((buf) => {
      const got = decodeBlock(new Uint8Array(buf), head.start, l, bx, by, up && up.cells);
      // the blocks below start from its cells; there are none below level 1
      if (l > 1) b.cells = got.cells;
      b.done = true;
      sort(l, bx, by, got.trees);
    }).catch(() => {
      // left as it is: the levels above stay
      b.done = true;
      failed++;
    }).then(() => {
      busy--;
      last = null;
      arrived();
    });
    return true;
  }

  // hidden: does nearer ground cover the whole tile? The highest ground seen so
  // far is kept per half degree of azimuth; tiles come nearest first. lo, hi:
  // the lowest and highest of the tile, from the eye
  function hidden(s, lo, hi, ex, en) {
    if (s.flat < 2 * TILE_KM) return false;
    const az = (Math.atan2(s.x - ex, s.n - en) * 360) / Math.PI;
    const bins = (w) => (Math.atan2(w, s.flat) * 360) / Math.PI;
    const top = hi / (s.flat + (hi < 0 ? R : -R));
    const at = (i) => ((i % 720) + 720) % 720;
    let out = true;
    for (let i = Math.floor(az - bins(R)); out && i <= Math.ceil(az + bins(R)); i++) out = horizon[at(i)] > top;
    // what it hides itself: its lowest ground, where the middle of the
    // step lies on it
    for (let i = Math.ceil(az - bins(TILE_KM / 2) - 0.5); i <= az + bins(TILE_KM / 2) - 0.5; i++) horizon[at(i)] = Math.max(horizon[at(i)], lo / s.flat);
    return out;
  }

  // the tiles in the picture for a camera ({ eye, mvp, fovY, exag }, render
  // space) and how far down the pyramid to go in each
  function look({ eye, mvp, exag }, F, pxKm, fine) {
    const far = Math.min(REACH_KM, (TREE_KM * pxKm) / fine / FADE_PX[0]);
    // the town is seen from farther than its trees
    const reach = town ? Math.max(far, Math.min(TOWN_KM, REACH_KM)) : far;
    const ex = eye[0], en = -eye[2];
    const planes = frustum(mvp);
    const seen = [];
    const t = (v) => Math.floor(v / TILE_KM);
    for (let tj = t(en - reach); tj <= t(en + reach); tj++) {
      for (let ti = t(ex - reach); ti <= t(ex + reach); ti++) {
        const x = (ti + 0.5) * TILE_KM, n = (tj + 0.5) * TILE_KM;
        const flat = Math.hypot(x - ex, n - en);
        if (flat - R > reach) continue;
        const h = height(x, n);
        if (h !== null && inView(planes, x, (h / 1000) * exag, -n, R + 0.15)) seen.push({ ti, tj, x, n, flat, h });
      }
    }
    seen.sort((a, b) => a.flat - b.flat);
    const list = [];
    horizon.fill(-Infinity);
    for (const s of seen) {
      const y = (v) => ((v ?? s.h) / 1000) * exag;
      const cross = (e) => [height(s.x + e, s.n), height(s.x - e, s.n), height(s.x, s.n + e), height(s.x, s.n - e)].map(y);
      const hs = [...cross(TILE_KM / 2), y(s.h)];
      if (hidden(s, Math.min(...hs) - eye[1], Math.max(...hs) + 0.06 * exag - eye[1], ex, en)) continue;
      // how steeply the eye looks onto the ground here, slope included; the
      // slope over two tiles, so neighbours do not differ by much
      const g = cross(TILE_KM);
      const gx = (g[0] - g[1]) / (2 * TILE_KM), gn = (g[2] - g[3]) / (2 * TILE_KM);
      const up = eye[1] - hs[4];
      const d = Math.max(Math.hypot(s.flat, up), 0.2);
      const sin = Math.max(0.06, (up - gx * (ex - s.x) - gn * (en - s.n)) / d / Math.hypot(1, gx, gn));
      const near = Math.max(0.05, d - R);
      // cells of this size (km) cover F.area square pixels each
      const size = (Math.sqrt((F.area * fine) / sin) * near) / pxKm;
      list.push({ ...s, near: Math.max(0, d - R), size: s.flat - R > far ? Infinity : size, homes: town ? houseKeep(pxKm / d) : 0, whole: (HOUSE_KM * pxKm) / d > NEAR_PX });
    }
    // more cells than the tier may draw trees: larger ones everywhere, before
    // anything is asked for that would not be shown
    const cells = list.reduce((v, s) => (s.size === Infinity ? v : v + (TILE_KM / Math.min(CELL_KM, Math.max(FINEST_KM, s.size))) ** 2), 0) * FILLED;
    const wider = Math.sqrt(Math.max(1, cells / F.max));
    for (const s of list) s.size *= wider;
    return list;
  }
  // the share of the levels (0..1) that cells of `size` km need
  const depth = (size) => Math.min(1, Math.max(0.02, (1 + Math.log2(CELL_KM / size)) / LEVELS));

  // the tiles to draw, nearest first: { tile, count, keep, wide, near }. all:
  // draw what is here at once (a pinned page)
  function pick(cam, groundKm, tier, screenH, now, all = false) {
    const F = FOREST[tier];
    const above = cam.eye[1] - groundKm * cam.exag;
    const thin = Math.min(1, (MAX_ABOVE_KM - above / cam.exag) / (MAX_ABOVE_KM - THIN_ABOVE_KM));
    if (!F || !(above > 0) || (thin <= 0 && !town)) return { list: [], pending: 0, total: 0, homes: 0, asked: 0, stand: 0 };
    // the same view again, with nothing left to grow
    const key = [tier, screenH, groundKm, ...cam.mvp, ...cam.eye].join();
    if (last && last.key === key) return last.got;
    frame++;
    const pxKm = screenH / (2 * Math.tan(cam.fovY / 2));
    // twice the pixels on the same glass do not need four times the trees
    const fine = Math.max(1, screenH / 1000);
    const seen = look(cam, F, pxKm, fine);
    const list = [], gone = [];
    let pending = 0, total = 0, homes = 0, asked = 0, making = 0;
    for (const s of seen) {
      const t = tileAt(s.ti, s.tj);
      t.used = frame;
      s.tile = t;
      if (town && s.homes > 0) {
        const got = town.houses(s.ti, s.tj, s.homes, height, t.homes);
        if (got.homes !== t.homes) {
          if (t.homes && t.homes.gpu) gone.push({ homes: t.homes });
          t.homes = got.homes;
        }
        if (got.asked) asked++;
      }
      if (!head || thin <= 0 || s.size === Infinity) continue;
      const want = depth(s.size);
      if (want * LEVELS > t.have + (t.have ? SPARE : 0) && ask(t, busy < F.ask)) asked++;
      if (t.stale && !all && making >= MAKE) pending++;
      else if (t.stale && t.n) {
        // the levels that came in rank after all the tile has: only they are
        // made, and added behind the rest (gl.js sends only them)
        const add = instances(loose(t.raw.slice(t.part)), height), rank = new Uint8Array(t.n + add.n);
        rank.set(t.rank);
        rank.set(add.rank, t.n);
        if (t.data) t.data = join(t.data, add.data);
        else t.add = t.add ? join(t.add, add.data) : add.data;
        Object.assign(t, { n: t.n + add.n, rank, stale: false, made: t.have, part: t.raw.length });
        making += add.n;
      } else if (t.stale) {
        // a new tile, or one let go of (its buffer is freed already)
        const made = instances(loose(t.raw), height);
        Object.assign(t, made, { gpu: null, add: null, stale: false, made: t.have, part: t.raw.length });
        making += t.n;
      }
      const goal = Math.min(want, t.made / LEVELS);
      // what a tile shows follows the distance at once; levels that came in
      // later grow into it
      if (all || goal <= t.shown) t.shown = goal;
      else t.shown = Math.min(goal, t.shown + (Math.min(60, now - t.since) / GROW_MS) * 0.4);
      t.since = now;
      if (t.shown < goal) pending++;
      s.keep = t.shown;
      s.show = count(t, s.keep);
    }
    // more than the tier may draw: a little less of every tile, so the forest
    // has no edge
    let sum = seen.reduce((v, s) => v + (s.show || 0), 0);
    for (let k = 0; sum > F.max && k < 20; k++) {
      sum = 0;
      for (const s of seen) if (s.show) sum += s.show = count(s.tile, (s.keep *= 0.95));
    }
    for (const s of seen) {
      const { tile } = s;
      const n = (thin < 1 ? count(tile, s.keep * Math.max(0, thin)) : s.show) || 0;
      const m = tile.homes ? count(tile.homes, s.homes) : 0;
      if (!n && !m) continue;
      total += n;
      homes += m;
      // the cell a tree stands for at this depth (km)
      const wide = s.keep >= 1 ? 0 : CELL_KM * 2 ** -Math.max(0, s.keep * LEVELS - 1);
      list.push({ tile, count: n, keep: s.keep, wide, near: s.near, homes: m, homesKeep: s.homes, whole: s.whole });
    }
    // let go of the tiles longest out of the picture: their pictures, not
    // their trees
    const kept = [...tiles.values()].filter((v) => v.gpu || (v.homes && v.homes.gpu));
    if (kept.length > KEEP_TILES) {
      const old = kept.filter((v) => v.used !== frame).sort((a, b) => a.used - b.used);
      for (const v of old.slice(0, kept.length - KEEP_TILES)) {
        gone.push(v);
        forget(v);
      }
    }
    const got = { list, pending, gone, total, homes, pxKm, fine, tiles: tiles.size, asked, stand: head ? Math.max(0, thin) : 0 };
    last = pending || asked ? null : { key, got: { ...got, gone: [] } };
    return got;
  }

  const open = read ? read(0, HEAD_BYTES).then((buf) => {
    head = decodeHead(buf);
    last = null;
    arrived();
  }) : Promise.resolve();
  // without the file there are no trees, and nothing else goes wrong
  open.catch(() => {});

  // what the graphics card holds of a tile goes, or does not fit any more: it
  // is made again when the tile is next in the picture
  function again(t) {
    t.stale = t.raw.length > 0;
    if (t.homes) t.homes.have = 0;
  }
  // the same for a tile whose picture goes: until then it shows nothing
  function forget(t) {
    again(t);
    t.n = t.made = 0;
  }
  // the ground changed (a finer grid landed): the trees stand on whatever
  // ground is loaded in the shader (ground()), so nothing of theirs is made or
  // sent again; the buildings are stood on it again
  function reground() {
    last = null;
    for (const t of tiles.values()) if (t.homes) t.homes.have = 0;
  }
  // the buildings arrived (town.js createTown): the trees stay as they are
  function setTown(t) {
    town = t;
    last = null;
  }
  // forget every tile; they are handed back for their buffers to be freed
  function clear() {
    last = null;
    const gone = [...tiles.values()].map((t) => ({ gpu: t.gpu, homes: t.homes }));
    for (const t of tiles.values()) {
      t.gpu = null;
      forget(t);
    }
    return gone;
  }
  return { pick, reground, setTown, clear, open, idle: () => !busy, failed: () => failed };
}

const vs = `
attribute vec2 aPos;
attribute vec3 aAt;
attribute vec4 aTree;
attribute vec4 aCol;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uShadowW;
uniform float uCast;
uniform vec2 uKeep;
uniform float uPxKm;
uniform float uFine;
uniform float uCastKm;
${HAZE}
${grid("W")}
${coreGrid}
uniform float uHasCore;
${grid("F")}
uniform float uHasFine;
uniform sampler2D uSW;
uniform sampler2D uSC;
${SHADE}
varying vec2 vUv;
varying vec3 vCol;
varying vec4 vTree;
varying vec4 vGroup;
varying vec3 vRight;
varying vec3 vTo;
varying vec2 vFar;
varying vec3 vAir;
varying vec3 vThru;
// the finest ground loaded, as the surface under the trees is drawn
float ground(vec2 xn) { return uHasFine > 0.5 && inF(xn, 1.0) ? hF(xn) : uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn); }
void main() {
  vec2 xn = vec2(aAt.x, -aAt.z);
  // a tree stands on the ground of now, not the one it was made on (aAt.y):
  // a finer grid landing moves it with the surface, nothing is made again
  float h = ground(xn);
  vec3 at = vec3(aAt.x, h * uExag - 0.0008, aAt.z);
  // the last trees kept at this distance are still growing, so nothing pops
  float tall = aTree.y * 0.051 * (uKeep.x >= 1.0 ? 1.0 : 1.0 - smoothstep(uKeep.x * 0.8, uKeep.x, aTree.x));
  float dist = distance(at, uEye);
  float px = tall * uPxKm / uFine / dist;
  vUv = vec2(aPos.x * 2.0 - 1.0, aPos.y);
  if (px < ${(FADE_PX[0] * 0.5).toFixed(2)}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // a tree that stands for a whole cell is drawn with its neighbours: as many
  // crowns as the cover of the cell holds, up to GROUP, spread over the cell
  float own = tall * aTree.z * 0.6375;
  float cell = uKeep.y;
  float many = uCast > 0.5 ? 1.0 : min(${GROUP.toFixed(1)}, aCol.a * cell * cell / max(2.0 * own * own, 1e-9));
  bool group = many > 1.5 && cell > 2.2 * own;
  float half_ = group ? 0.5 * cell + own : own;
  // never thinner than most of a pixel, but fainter by as much
  float wide = max(half_, 0.45 * dist / uPxKm);
  vFar = vec2(dist, smoothstep(${FADE_PX[0].toFixed(2)}, ${FADE_PX[1].toFixed(2)}, px) * half_ / wide);
  vec3 to = uEye - at;
  vTo = to;
  vRight = normalize(vec3(to.z, 0.0, -to.x));
  vAir = airlight(-to.xz);
  vThru = clearAir(dist);
  vec3 shs = uHasCore > 0.5 && inC(xn, 1.0) ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb;
  vTree = vec4(aTree.w, fract(aTree.x * 91.7), dot(shs, uShadowW) * sunLeft(xn, h), aCol.a);
  vCol = aCol.rgb * 0.5;
  vec3 p = at + vRight * vUv.x * wide + vec3(0.0, aPos.y * tall, 0.0);
  vGroup = vec4(1.0, 0.0, 1.0, 0.0);
  if (group) {
    // the picture of the group leans back over the cell, from the near ground to
    // the tops of the far trees; how much of its height is ground, on screen
    vec2 near = normalize(to.xz) * 0.5 * cell;
    vec3 f = vec3(at.x + near.x, ground(xn + vec2(near.x, -near.y)) * uExag, at.z + near.y);
    vec3 b = vec3(at.x - near.x, ground(xn - vec2(near.x, -near.y)) * uExag, at.z - near.y);
    vec4 cf = uMVP * vec4(f, 1.0), cb = uMVP * vec4(b, 1.0), ct = uMVP * vec4(b + vec3(0.0, tall, 0.0), 1.0);
    float flat_ = cb.y / cb.w - cf.y / cf.w, up = max(ct.y / ct.w - cb.y / cb.w, 1e-6);
    vGroup = vec4(many, clamp(flat_ / (flat_ + up), 0.0, 0.95), own / half_, 0.0);
    p = mix(f, b, aPos.y) + vRight * vUv.x * wide + vec3(0.0, aPos.y * tall - 0.0008, 0.0);
  }
  if (uCast > 0.5) {
    // the shadows fade out before the last tile that casts any
    vFar.y *= 1.0 - smoothstep(0.7 * uCastKm, uCastKm, dist);
    vec3 sun = normalize(uLight);
    vec2 away = -normalize(sun.xz + 1e-5) * vec2(1.0, -1.0);
    float reach = tall * min(5.0, length(sun.xz) / max(sun.y, 0.05)) * aPos.y;
    vec2 q = xn + away * reach + vec2(-away.y, away.x) * vUv.x * half_;
    p = vec3(q.x, (ground(q) + 0.0006) * uExag, -q.y);
  }
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const fs = `
uniform vec3 uEye;
uniform vec3 uLight;
uniform float uCast;
uniform float uCut;
uniform float uCastK;
${SHINE}
varying vec2 vUv;
varying vec3 vCol;
varying vec4 vTree;
varying vec4 vGroup;
varying vec3 vRight;
varying vec3 vTo;
varying vec2 vFar;
varying vec3 vAir;
varying vec3 vThru;
${THROUGH}
float speck(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f *= f * (3.0 - 2.0 * f);
  vec4 h = fract(sin(vec4(dot(i, vec2(127.1, 311.7)), dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7)), dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7)), dot(i + 1.0, vec2(127.1, 311.7)))) * 43758.5);
  return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}
void main() {
  float v = vUv.y, x0 = vUv.x, seed = vTree.y;
  // mixed conifer is fir and hemlock spires, but as much lodgepole, whose
  // crown is narrow and round-topped: about a third of them each way
  float cone = smoothstep(0.62, 0.95, vTree.x) * smoothstep(0.25, 0.65, fract(seed * 7.13)), pine = smoothstep(0.12, 0.35, vTree.x) * (1.0 - cone);
  float fine = max(fwidth(vUv.x), 1e-4), tone = 1.0, best = 0.0, bw = 0.0;
  if (vGroup.x > 1.5) {
    // the trees of the group, the near ones first, no two alike
    float bv = 0.0, bx = 0.0, s0 = seed;
    for (int i = 0; i < ${GROUP}; i++) {
      float k = float(i);
      if (k + 0.5 > vGroup.x) break;
      float r1 = fract(s0 * 17.13 + k * 0.618), r2 = fract(s0 * 9.71 + k * 0.371), h = i == int(vGroup.x * s0) ? 1.0 : 0.5 + 0.45 * r2;
      float t = (v - (k + r2) / vGroup.x * vGroup.y) / (h * (1.0 - vGroup.y));
      if (t < 0.0 || t > 1.0) continue;
      float size = vGroup.z * (0.6 + 0.4 * h);
      float x = (vUv.x - (r1 * 2.0 - 1.0) * (1.0 - vGroup.z)) / size;
      float full = mix(sqrt(max(0.0, 1.0 - pow(abs(t * 1.7 - 0.7), 2.3))), 1.0 - 0.9 * t, cone);
      float a = clamp((full - abs(x)) * size / fine + 0.5, 0.0, 1.0);
      if (a <= best) continue;
      best = a; bv = t; bx = x; bw = full; seed = r1; tone = 0.82 + 0.36 * r2;
      if (a > 0.9) break;
    }
    v = bv;
    x0 = bx;
  }
  // boughs in tiers, each side ragged in its own way
  float side = step(0.0, x0);
  float tier = fract(v * (5.0 + 4.0 * seed) + seed * 3.0);
  float bough = sin(v * (17.0 + 9.0 * seed) + seed * 40.0 + side * 2.1) * 0.5 + sin(v * 41.0 + seed * 90.0 + side * 4.0) * 0.5;
  // where the crown starts: a third of the way up an old pine, lower on a young one
  float base = pine * (0.12 + 0.24 * seed) + 0.04 * cone;
  float u = clamp((v - base) / (1.0 - base), 0.0, 1.0);
  float egg = pow(max(0.0, 1.0 - pow(abs(u * 1.72 - 0.72), 2.3)), 0.55);
  float round_ = pow(max(0.0, 1.0 - pow(abs(u * 1.9 - 0.9), 2.6)), 0.5);
  float spire = pow(1.0 - u, 0.72) * smoothstep(0.0, 0.1, u) * (0.78 + 0.22 * (1.0 - tier));
  float w = (mix(mix(round_, egg, pine), spire, cone)) * (0.86 + 0.24 * bough) * step(base, v);
  // a round-topped lodgepole fills more of its crown's width than a spire:
  // narrower by as much, so the measured cover (and the snow between) holds
  w *= 1.0 - 0.3 * smoothstep(0.62, 0.95, vTree.x) * (1.0 - cone);
  // near the eye the outline breaks up into twigs
  float close = 1.0 - smoothstep(0.02, 0.09, fine);
  if (close > 0.0) w *= 1.0 + close * (0.7 * (speck(vec2(v * 31.0, seed * 90.0 + side * 7.0)) - 0.5) + 0.5 * (speck(vec2(v * 83.0, seed * 50.0 + side * 9.0)) - 0.5));
  w = max(w, 0.055 * step(v, base + 0.1) * step(0.12, vTree.x));
  float a = clamp((w - abs(x0)) / fine + 0.5, 0.0, 1.0);
  if (vGroup.x > 1.5) {
    a = best;
    w = bw;
  }
  a *= vFar.y;
  if (a < uCut) discard;
  if (uCast > 0.5) {
    // in closed forest the class colour already holds the shade
    gl_FragColor = vec4(vec3(0.02, 0.03, 0.05), 0.62 * a * uCastK * vTree.z * (1.0 - 0.6 * vTree.w) * vThru.g);
    return;
  }
  float x = x0 / max(w, 0.05);
  // the side of the crown that is seen: from above that is more of its top
  vec3 n = normalize(vRight * x * 0.95 + normalize(vTo) * sqrt(max(0.0, 1.0 - x * x)) * 0.8 + vec3(0.0, 0.2 + 0.6 * u, 0.0));
  // needles let some light through: the sun wraps round the crown. Boughs stand
  // out light over dark gaps, and the lower a bough the less sky it sees past
  // its neighbours
  float gap = 0.72 + 0.28 * sin(u * (19.0 + 11.0 * seed) + x * 4.0 + seed * 50.0) * sin(x * 7.0 + u * 13.0 + seed * 21.0);
  if (close > 0.0) gap = mix(gap, 0.4 + 0.95 * (0.55 * speck(vec2(x * 3.5 + seed * 31.0, u * 17.0 + abs(x) * 3.0)) + 0.45 * speck(vec2(x * 11.0 + seed * 17.0, u * 47.0))), close);
  float open_ = mix(0.3, 1.0, smoothstep(-0.1, 0.95, v)) * gap;
  float lam = max(0.0, (dot(n, normalize(uLight)) + 0.3) / 1.3) * vTree.z * open_;
  float sky = (0.35 + 0.65 * v) * (0.7 + 0.3 * gap);
  vec3 col = shoulder(vCol * tone * shine(lam, sky));
  gl_FragColor = vec4(through(vAir, col, vThru), a);
}`;

export const treeSource = () => ({ vs: header(true, "vs") + vs, fs: header(true, "fs") + fs });
