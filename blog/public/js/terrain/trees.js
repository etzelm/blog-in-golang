// Standing trees in front of the camera. From the page's low views a 20 m
// pine three kilometres away is about ten pixels tall, so there the ground
// colour alone reads as a map. Where they stand follows the land cover: each
// cell of a fixed ground grid holds a tree if its random number is under the
// canopy share there (landcover.js), and the class sets the kind: ponderosa,
// mixed conifer or juniper. Which cells, sizes and shapes are a drawing
// choice, not a survey.
//
// The ground is cut into tiles. A tile is worked out once, on the CPU, a few
// milliseconds a frame, and kept; a frame only picks the tiles in the picture
// and how much of each to draw. The trees of a tile are in random order, so
// drawing the first part of it thins the forest evenly with distance, where
// the low angle lets fewer trees hide the ground. Pure, apart from the GLSL.

import { header, grid, SHINE, HAZE, SHADE } from "./shaders.js";
import { frustum, inView } from "./mesh.js";
import { houseKeep, HOUSE_KM, HOUSE_STRIDE, NEAR_PX } from "./town.js";
import { classAt, URBAN, PONDEROSA, CONIFER, JUNIPER, SAGE, SHRUB, DRY_GRASS } from "./landcover.js";

export const TILE_KM = 0.96;
// cells along a tile's side, 15 m each
export const SIDE = 64;
export const STRIDE = 20;
// by quality tier: how often the trees of a tile should cover the ground
// behind them, the most to draw, and the milliseconds a frame may spend on
// new tiles. The lowest tier has no trees.
export const FOREST = {
  1: null,
  2: { cover: 1, max: 30000, ms: 2 },
  3: { cover: 2.2, max: 80000, ms: 4 },
};
// a mean tree (km), the picture (sq km) one covers at 1:1, and the sizes on
// screen (pixels) between which the far trees melt into the ground colour
export const TREE_KM = 0.018;
export const TREE_AREA = 7.5e-5;
export const FADE_PX = [1.5, 3];
// and never farther than this, whatever the screen
export const REACH_KM = 36;
// the size on screen (pixels) at which a mean tree's own shadow is gone
export const CAST_PX = 9;
// where a mean tree is under this many pixels tall, one stands for a clump of
// up to FAR_WIDE + 1 times its width, so fewer are needed far away
export const FAR_PX = 9;
export const FAR_WIDE = 1.4;
// and there they need not hide the ground as well: this share of the cover is left
export const FAR_COVER = 0.45;
export const wideAt = (px) => 1 + FAR_WIDE * Math.min(1, Math.max(0, 1 - (px - FADE_PX[0]) / (FAR_PX - FADE_PX[0])));
// higher above the ground than this, the ground colour does the job; the trees
// thin out over the last part of it (the houses go by their size alone)
export const MAX_ABOVE_KM = 2.2;
export const THIN_ABOVE_KM = 1.6;
// a tile first drawn grows its trees over this long
export const GROW_MS = 700;
// kept tiles; the ones longest out of the picture go first
export const KEEP_TILES = 700;

// the hash and noise of shaders.js NOISE, in JS
const fract = (x) => x - Math.floor(x);
export function vhash(x, y) {
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = a;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}
export function vnoise(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  let u = x - i, v = y - j;
  u *= u * (3 - 2 * u);
  v *= v * (3 - 2 * v);
  const a = vhash(i, j), b = vhash(i + 1, j), c = vhash(i, j + 1), d = vhash(i + 1, j + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

// what grows: height (km), half width as a share of it, how much of a spire it
// is (else a rounded crown), and its colour
export const KINDS = {
  [PONDEROSA]: { tall: 0.024, half: 0.2, spire: 0.62, rgb: [0.19, 0.222, 0.146] },
  [CONIFER]: { tall: 0.021, half: 0.17, spire: 1, rgb: [0.15, 0.192, 0.145] },
  [JUNIPER]: { tall: 0.0075, half: 0.42, spire: 0.08, rgb: [0.235, 0.25, 0.192] },
};

// open ground is not empty: junipers stand about in the sage and the dry grass,
// young pines and junipers in the brush. share: of the cells that hold one.
// West of JUNIPER_KM (east on the map) and above JUNIPER_M juniper gives way to
// small firs and hemlocks, and those stop at the tree line (TREE_LINE_M)
export const OPEN = {
  [SAGE]: { share: 0.05, kinds: [KINDS[JUNIPER]] },
  [SHRUB]: { share: 0.1, kinds: [KINDS[JUNIPER], { ...KINDS[PONDEROSA], tall: 0.012 }] },
  [DRY_GRASS]: { share: 0.02, kinds: [KINDS[JUNIPER]] },
};
export const JUNIPER_KM = 5, JUNIPER_M = 1450, TREE_LINE_M = [2050, 2250];
const SMALL_FIR = [{ ...KINDS[CONIFER], tall: 0.009 }];
function openGround(c, x, h) {
  const o = OPEN[c];
  const share = o.share * Math.min(1, Math.max(0, (TREE_LINE_M[1] - h) / (TREE_LINE_M[1] - TREE_LINE_M[0])));
  return { share, kinds: x < JUNIPER_KM || h > JUNIPER_M ? SMALL_FIR : o.kinds };
}

// in the yards of a town: some old pines, junipers, and broad street trees
export const YARD = [
  { tall: 0.017, half: 0.2, spire: 0.6, rgb: [0.19, 0.222, 0.146] },
  { tall: 0.007, half: 0.42, spire: 0.08, rgb: [0.225, 0.24, 0.18] },
  { tall: 0.0095, half: 0.46, spire: 0, rgb: [0.215, 0.215, 0.155] },
];
export const YARD_SHARE = 0.6;

// plant: the trees of tile (ti, tj) as instance data, STRIDE bytes each: x km,
// height km, z km (= -north) as floats, then eight bytes: rank, height, half
// width, spire; red, green, blue, canopy share. Sorted by rank; only ranks
// under `level` are worked out. busy(x, n): is there a house or a road?
export function plant(land, height, ti, tj, level, busy = () => false) {
  const s = TILE_KM / SIDE;
  const found = [];
  for (let j = 0; j < SIDE; j++) {
    for (let i = 0; i < SIDE; i++) {
      const cx = ti * SIDE + i, cy = tj * SIDE + j;
      const rank = vhash(cx + 131.3, cy + 57.7);
      if (rank < level) found.push([rank, cx, cy]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  const buf = new ArrayBuffer(found.length * STRIDE);
  const f = new Float32Array(buf), u8 = new Uint8Array(buf);
  let k = 0, lo = Infinity, hi = -Infinity;
  for (const [rank, cx, cy] of found) {
    const r1 = vhash(cx, cy), r2 = vhash(cx + 17.31, cy + 17.31), r4 = vhash(cx + 73.9, cy + 73.9);
    const x = (cx + 0.05 + 0.9 * r1) * s, n = (cy + 0.05 + 0.9 * r2) * s;
    // the edge of a stand is ragged (landcover.js landEdge)
    const ex = x + (vnoise(x * 11, n * 11) - 0.5) * 0.06, en = n + (vnoise(x * 11 + 37.2, n * 11 + 37.2) - 0.5) * 0.06;
    const c = classAt(land, ex, en);
    const few = c === URBAN ? { share: YARD_SHARE, kinds: YARD } : OPEN[c] && openGround(c, x, height(x, n) ?? Infinity);
    const kind = few ? few.kinds[Math.floor(vhash(cx + 9.3, cy + 9.3) * few.kinds.length)] : KINDS[c];
    if (!kind || busy(x, n)) continue;
    const canopy = land.palette[c * 4 + 3] / 255;
    // stands have gaps and thickets; open woodland comes in clumps
    const clump = vnoise(x * 5, n * 5) * 0.6 + vnoise(x * 17 + 3.1, n * 17 + 3.1) * 0.4;
    const open = Math.min(1, Math.max(0, (clump - 0.38) / 0.34));
    const share = few ? few.share * (0.4 + 1.2 * clump) : canopy * (open * open * (3 - 2 * open) * 1.3 * (1 - canopy) + (0.6 + 0.6 * clump) * canopy);
    if (vhash(cx + 41.7, cy + 41.7) > share) continue;
    const h = height(x, n);
    if (h === null) continue;
    // stands of one age, a few hundred metres across, with young trees and old
    // ones among them
    const age = 0.62 + 0.76 * vnoise(x * 2.3 + 5.5, n * 2.3 + 9.1);
    const tall = kind.tall * age * (r4 < 0.22 ? 0.3 + 1.6 * r4 : 0.62 + 0.62 * r4);
    const tone = (0.76 + 0.48 * r2) * (0.8 + 0.4 * vnoise(x * 1.9 + 7.7, n * 1.9 + 7.7));
    const warm = (r1 - 0.5) * 0.09;
    const o = k * 5, b = k * STRIDE + 12;
    f[o] = x;
    f[o + 1] = h / 1000;
    f[o + 2] = -n;
    u8[b] = rank * 255;
    u8[b + 1] = Math.min(255, tall * 5000);
    u8[b + 2] = Math.min(255, kind.half * (0.75 + 0.5 * r1) * 400);
    u8[b + 3] = 255 * Math.min(1, Math.max(0, kind.spire + (r4 - 0.5) * 0.3));
    for (let q = 0; q < 3; q++) u8[b + 4 + q] = Math.min(255, 255 * kind.rgb[q] * tone * (1 + [warm, 0, -warm][q]) * 2);
    u8[b + 7] = 255 * canopy;
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
    k++;
  }
  return { n: k, data: u8.slice(0, k * STRIDE), lo: k ? lo / 1000 : 0, hi: k ? hi / 1000 : 0 };
}

// count: how many of a tile's trees (sorted by rank) lie under `keep`
export function count(tile, keep, stride = STRIDE, at = 12) {
  if (keep >= 1) return tile.n;
  let a = 0, b = tile.n;
  const r = keep * 255;
  while (a < b) {
    const m = (a + b) >> 1;
    if (tile.data[m * stride + at] < r) a = m + 1;
    else b = m;
  }
  return a;
}

// createForest keeps the tiles. land: decodeLandCover, height(x, n): metres or
// null, clock(): milliseconds, wood: false = no trees, only the town
export function createForest(land, height, clock, wood = true) {
  const tiles = new Map();
  let town = null;
  let frame = 0;
  let last = null;
  const R = (TILE_KM * Math.SQRT2) / 2;
  const horizon = new Float64Array(720);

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
  // space) and how much of each to keep
  function look({ eye, mvp, exag }, F, pxKm) {
    const reach = Math.min(REACH_KM, (TREE_KM * exag * pxKm) / FADE_PX[0]);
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
      const wide = wideAt((TREE_KM * exag * pxKm) / d);
      const cover = F.cover * (1 - ((1 - FAR_COVER) * (wide - 1)) / FAR_WIDE);
      const keep = Math.min(1, (cover * sin * (TILE_KM / SIDE) ** 2) / (TREE_AREA * exag * wide));
      const key = s.ti + "," + s.tj, tile = tiles.get(key);
      list.push({ ...s, key, near: Math.max(0, d - R), keep, homes: town ? houseKeep((exag * pxKm) / d) : 0, whole: (HOUSE_KM * exag * pxKm) / d > NEAR_PX, share: tile ? tile.share : 0.4 });
    }
    return list;
  }

  // the tiles to draw, nearest first: { tile, count, keep, grow, near }. all:
  // finish every tile now (a pinned page)
  function pick(cam, groundKm, tier, screenH, now, all = false) {
    const F = FOREST[tier];
    const above = cam.eye[1] - groundKm * cam.exag;
    const thin = Math.min(1, (MAX_ABOVE_KM - above / cam.exag) / (MAX_ABOVE_KM - THIN_ABOVE_KM));
    if (!F || !(above > 0) || (thin <= 0 && !town)) return { list: [], pending: 0, total: 0, homes: 0 };
    // the same view again, with nothing left to plant or grow
    const key = [tier, screenH, groundKm, ...cam.mvp, ...cam.eye].join();
    if (last && last.key === key) return last.got;
    frame++;
    const pxKm = screenH / (2 * Math.tan(cam.fovY / 2));
    const seen = look(cam, F, pxKm);
    // more than the tier may draw: thin all of it, so the forest has no edge
    const want = seen.reduce((sum, v) => sum + v.keep * v.share, 0) * SIDE * SIDE;
    if (want > F.max) for (const v of seen) v.keep *= F.max / want;
    for (const v of seen) v.keep *= Math.max(0, thin);
    const start = clock();
    const list = [], gone = [];
    let pending = 0, total = 0, planted = 0, homes = 0;
    for (const s of seen) {
      let tile = tiles.get(s.key);
      if (!tile || tile.level < s.keep) {
        if (all || clock() - start < F.ms) {
          const level = s.keep > 0.5 ? 1 : s.keep > 0.2 ? 0.5 : 0.2;
          const born = tile ? tile.born : all ? -Infinity : now;
          // the buildings stay when only more trees are wanted
          const built = tile && tile.level ? tile.homes : town ? town.houses(s.ti, s.tj, height) : null;
          if (tile && tile.homes && tile.homes !== built) gone.push({ homes: tile.homes });
          const fresh = plant(land, height, s.ti, s.tj, wood ? level : 0, built && wood ? town.busy(s.ti, s.tj, built.room) : undefined);
          tile = { ...fresh, homes: built, level, share: fresh.n / (SIDE * SIDE * level), born, old: tile && (tile.gpu || tile.old) };
          tiles.set(s.key, tile);
          planted++;
        } else {
          pending++;
          if (!tile) continue;
        }
      }
      tile.used = frame;
      const grow = Math.min(1, (now - tile.born) / GROW_MS);
      if (grow < 1) pending++;
      const n = count(tile, s.keep);
      const m = tile.homes ? count(tile.homes, s.homes, HOUSE_STRIDE, 18) : 0;
      if (!n && !m) continue;
      total += n;
      homes += m;
      list.push({ tile, count: n, keep: s.keep, grow, near: s.near, homes: m, homesKeep: s.homes, whole: s.whole });
    }
    // let go of the tiles longest out of the picture
    if (tiles.size > KEEP_TILES) {
      const old = [...tiles].filter(([, v]) => v.used !== frame).sort((a, b) => a[1].used - b[1].used);
      for (const [k, v] of old.slice(0, tiles.size - KEEP_TILES)) {
        tiles.delete(k);
        gone.push(v);
      }
    }
    const got = { list, pending, gone, total, homes, pxKm, tiles: tiles.size };
    // a tile just planted changes how much of the others may be drawn
    last = pending || planted ? null : { key, got: { ...got, gone: [] } };
    return got;
  }

  // the ground changed (a finer grid landed): every tile is planted again when
  // there is time, and drawn as it is until then
  function reground() {
    last = null;
    for (const t of tiles.values()) t.level = 0;
  }
  // the streets arrived (town.js createTown)
  function setTown(t) {
    town = t;
    reground();
  }
  // forget every tile; they are handed back for their buffers to be freed
  function clear() {
    last = null;
    const gone = [...tiles.values()];
    tiles.clear();
    return gone;
  }
  return { pick, reground, setTown, clear };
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
uniform float uCastKm;
${HAZE}
${grid("W")}
${grid("C")}
uniform float uHasCore;
uniform sampler2D uSW;
uniform sampler2D uSC;
${SHADE}
varying vec2 vUv;
varying vec3 vCol;
varying vec4 vTree;
varying vec3 vRight;
varying vec2 vFar;
varying vec3 vAir;
varying vec3 vThru;
float ground(vec2 xn) { return uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn); }
void main() {
  vec2 xn = vec2(aAt.x, -aAt.z);
  vec3 at = vec3(aAt.x, (aAt.y - 0.0012) * uExag, aAt.z);
  // the last trees kept at this distance are still growing, so nothing pops
  float tall = aTree.y * 0.051 * uKeep.y * (uKeep.x >= 1.0 ? 1.0 : 1.0 - smoothstep(uKeep.x * 0.8, uKeep.x, aTree.x));
  float dist = distance(at, uEye);
  float px = tall * uExag * uPxKm / dist;
  vUv = vec2(aPos.x * 2.0 - 1.0, aPos.y);
  if (px < ${(FADE_PX[0] * 0.5).toFixed(2)}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // never thinner than most of a pixel, but fainter by as much
  float lod = clamp(1.0 - (${TREE_KM.toFixed(3)} * uExag * uPxKm / dist - ${FADE_PX[0].toFixed(2)}) / ${(FAR_PX - FADE_PX[0]).toFixed(2)}, 0.0, 1.0);
  float half_ = tall * aTree.z * 0.6375 * (1.0 + ${FAR_WIDE.toFixed(2)} * lod);
  float wide = max(half_, 0.45 * dist / uPxKm);
  vFar = vec2(dist, smoothstep(${FADE_PX[0].toFixed(2)}, ${FADE_PX[1].toFixed(2)}, px) * half_ / wide);
  vec3 to = uEye - at;
  vRight = normalize(vec3(to.z, 0.0, -to.x));
  vAir = airlight(-to.xz);
  vThru = clearAir(dist);
  vec3 shs = uHasCore > 0.5 && inC(xn, 1.0) ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb;
  vTree = vec4(aTree.w, fract(aTree.x * 91.7), dot(shs, uShadowW) * sunLeft(xn, aAt.y), aCol.a);
  vCol = aCol.rgb * 0.5;
  vec3 p = at + vRight * vUv.x * wide + vec3(0.0, aPos.y * tall * uExag, 0.0);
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
varying vec3 vRight;
varying vec2 vFar;
varying vec3 vAir;
varying vec3 vThru;
void main() {
  float v = vUv.y;
  // a conifer is a ragged spire on a bare foot, a juniper a rounded crown
  float tier = fract(v * (5.0 + 3.0 * vTree.y) + vTree.y * 3.0);
  float spire = pow(1.0 - v, 0.85) * (0.72 + 0.28 * (1.0 - tier)) * smoothstep(0.03, 0.12, v) + 0.06 * step(v, 0.12);
  float crown = sqrt(max(0.0, 1.0 - pow(abs(v * 1.9 - 0.95), 2.4))) * (0.86 + 0.14 * tier);
  // boughs: each side is ragged in its own way
  float side = step(0.0, vUv.x);
  float bough = sin(v * (17.0 + 9.0 * vTree.y) + vTree.y * 40.0 + side * 2.1) * 0.5 + sin(v * 41.0 + vTree.y * 90.0 + side * 4.0) * 0.5;
  // an old pine carries its crown high on a bare trunk
  float pine = (1.0 - abs(vTree.x * 2.0 - 1.1)) * smoothstep(0.3, 0.8, vTree.y);
  float foot = mix(1.0, smoothstep(0.2, 0.34, v), max(pine, 0.0));
  float w = mix(crown, spire, vTree.x) * (0.86 + 0.16 * bough) * foot + 0.05 * step(v, 0.4) * vTree.x;
  float d = w - abs(vUv.x);
  float a = clamp(d / max(fwidth(vUv.x), 1e-4) + 0.5, 0.0, 1.0) * vFar.y;
  if (a < uCut) discard;
  if (uCast > 0.5) {
    // in closed forest the class colour already holds the shade
    gl_FragColor = vec4(vec3(0.02, 0.03, 0.05), a * uCastK * vTree.z * (1.0 - 0.75 * vTree.w) * vThru.g);
    return;
  }
  float x = vUv.x / max(w, 0.05);
  vec3 face = normalize(vec3(-vRight.z, 0.0, vRight.x));
  vec3 n = normalize(vRight * x * 0.95 + face * sqrt(max(0.0, 1.0 - x * x)) * 0.8 + vec3(0.0, 0.45, 0.0));
  // needles let some light through: the sun wraps round the crown
  float lam = max(0.0, (dot(n, normalize(uLight)) + 0.3) / 1.3) * vTree.z;
  float sky = (0.4 + 0.6 * v) * (0.75 + 0.25 * abs(x));
  vec3 col = shoulder(vCol * shine(lam * (0.6 + 0.4 * v), sky));
  gl_FragColor = vec4(mix(vAir, col, vThru), a);
}`;

export const treeSource = () => ({ vs: header(true, "vs") + vs, fs: header(true, "fs") + fs });
