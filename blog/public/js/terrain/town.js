// The towns by day. The streets are the USGS National Transportation Dataset
// (roads.bin, built once by dev/cmd/roads). The buildings are real too: every
// box is a building outline (Overture Maps: OpenStreetMap and Microsoft) with
// the wall and roof height that the laser scan measured inside it and the roof
// colour of the 2024 aerial photo (homes.bin, dev/ground/homes.py). They carry
// no name, number or address. Houses belong to the tiles of the forest
// (trees.js), which picks the ones in the picture. Pure: numbers and GLSL, no
// DOM, no GL.

import { FormatError, viewOf } from "./format.js";
import { header, grid, coreGrid, HAZE, THROUGH, SHADE, SHINE } from "./shaders.js";
import { decoder, flat } from "./rangecoder.js";
import { order, WEST, SOUTH } from "./pack.js";

export const HIGHWAY = 0;
export const STREET = 1;
// metres to a step of the asset
const UNIT = 2;
// a real file stays far inside both: how far a point may lie from the middle
// of the map, and all roads together (km)
const FAR_KM = 100;
const ALL_KM = 20000;
// width on the ground, km, by class: rounded typical values, shoulders included
export const ROAD_KM = [0.015, 0.0095];

export function decodeRoads(buf) {
  const v = viewOf(buf);
  if (buf.byteLength < 12 || v.getUint32(0) !== 0x52445331) throw new FormatError("not a road file");
  const lines = v.getUint32(4, true), points = v.getUint32(8, true);
  let p = 12;
  const num = () => {
    let r = 0, k = 1;
    for (let i = 0; i < 5; i++) {
      if (p >= buf.byteLength) throw new FormatError("roads: cut short");
      const b = v.getUint8(p++);
      r += (b & 127) * k;
      if (b < 128) return r;
      k *= 128;
    }
    throw new FormatError("roads: number too long");
  };
  const zig = () => { const n = num(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  // every point takes two bytes or more
  if (points * 2 > buf.byteLength || lines > points) throw new FormatError("roads: counts");
  const out = [];
  let sx = 0, sy = 0, total = 0, km = 0;
  for (let i = 0; i < lines; i++) {
    const cls = num(), n = num();
    if (cls > STREET || n < 2 || (total += n) > points) throw new FormatError("roads: line");
    const xy = new Float32Array(n * 2);
    let x = sx, y = sy;
    for (let k = 0; k < n; k++) {
      x += zig();
      y += zig();
      xy[2 * k] = (x * UNIT) / 1000;
      xy[2 * k + 1] = (y * UNIT) / 1000;
      if (k) km += Math.hypot(xy[2 * k] - xy[2 * k - 2], xy[2 * k + 1] - xy[2 * k - 1]);
      if (Math.max(Math.abs(x), Math.abs(y)) * UNIT > FAR_KM * 1000 || km > ALL_KM) throw new FormatError("roads: off the map");
      if (!k) [sx, sy] = [x, y];
    }
    out.push({ cls, xy });
  }
  if (total !== points || p !== buf.byteLength) throw new FormatError("roads: length");
  return out;
}

// The page runs these generators a step at a time: each yields after about a
// thousand pieces, so none holds up a frame.
const STEP = 1000;

// the roads cut into pieces of at most PIECE_KM, so each hugs the ground and
// belongs to one place. Five numbers a piece: both ends (x, n) and the class
export const PIECE_KM = 0.12;
export function* cut(roads) {
  const out = [];
  let next = STEP;
  for (const { cls, xy } of roads) {
    for (let k = 2; k < xy.length; k += 2) {
      const [ax, an, bx, bn] = [xy[k - 2], xy[k - 1], xy[k], xy[k + 1]];
      const n = Math.ceil(Math.hypot(bx - ax, bn - an) / PIECE_KM);
      for (let i = 0; i < n; i++) out.push(ax + ((bx - ax) * i) / n, an + ((bn - an) * i) / n, ax + ((bx - ax) * (i + 1)) / n, an + ((bn - an) * (i + 1)) / n, cls);
    }
    if (out.length > next * PIECE) {
      next += STEP;
      yield;
    }
  }
  return new Float32Array(out);
}
export const PIECE = 5;

// the pieces as instances, ROAD_FLOATS each: both ends (x, height, z: km) and
// half the width. height(x, n): metres, or null off the map (no road there)
export const ROAD_FLOATS = 7;
export function* roadData(P, height) {
  const out = new Float32Array((P.length / PIECE) * ROAD_FLOATS);
  let k = 0;
  for (let i = 0; i < P.length; i += PIECE) {
    const h0 = height(P[i], P[i + 1]), h1 = height(P[i + 2], P[i + 3]);
    if (h0 !== null && h1 !== null) {
      out.set([P[i], h0 / 1000, -P[i + 1], P[i + 2], h1 / 1000, -P[i + 3], ROAD_KM[P[i + 4]] / 2], k);
      k += ROAD_FLOATS;
    }
    if (i % (STEP * PIECE) === 0) yield;
  }
  return out.slice(0, k);
}

// a fixed number 0..1 for a place
export function hash(x, y) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// how far (km) a place is from piece i
export function pieceDist(P, i, x, n) {
  const dx = P[i + 2] - P[i], dn = P[i + 3] - P[i + 1];
  const t = Math.min(1, Math.max(0, ((x - P[i]) * dx + (n - P[i + 1]) * dn) / (dx * dx + dn * dn)));
  return Math.hypot(x - P[i] - t * dx, n - P[i + 1] - t * dn);
}

// the size of a mean house, for how large one looks
export const HOUSE_KM = 0.015;
// under NEAR_PX pixels two faces of a house are enough
export const NEAR_PX = 7;
export const HOUSE_STRIDE = 20;
// homes.bin holds three classes: large buildings, houses, and garages and
// sheds. For each the size (km) that counts and the pixels between which it
// comes in; below, the colour of the ground does the job
export const CLASSES = [[0.03, 1, 2.5], [0.014, 1, 2.6], [0.008, 1.8, 3.5]];
// how much of a tile's buildings to draw where a kilometre is pxKm pixels wide:
// 0 to 1, a third for each class
export const houseKeep = (pxKm) => CLASSES.reduce((v, [km, from, to]) => v + Math.min(1, Math.max(0, (km * pxKm - from) / (to - from))), 0) / CLASSES.length;

// The file, as in dev/ground/homes.py: blocks of 2.56 km from the corner of the
// forest's map, places in steps of 1.25 m
const HOMES_WIDE = 20, HOMES_HIGH = 16, HOMES_KM = 2.56, STEPS = 2048;
export const HOMES_HEAD = 2048;
const CNT = 0, DIR = 256, LEN = DIR + 192, DEP = LEN + 192, WALL = DEP + 128, RISE = WALL + 384, COL = RISE + 96, HOMES_ALL = COL + 192;
export const LENGTH = 1.13;
export function decodeHomesHead(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length < 6 || String.fromCharCode(...u8.subarray(0, 4)) !== "HOM1") throw new FormatError("not a file of buildings");
  const size = u8[4] | (u8[5] << 8);
  if (size > u8.length) throw new FormatError("buildings: header cut short");
  const d = decoder(u8.subarray(6, size), flat(1024));
  const start = new Uint16Array(HOMES_ALL);
  for (let i = 0; i < HOMES_ALL; i++) start[i] = d.tree(0, 8) * 16 + 8;
  const at = new Map();
  let from = size;
  for (let k = 0; k < CLASSES.length; k++) {
    for (const [x, y] of order(HOMES_WIDE, HOMES_HIGH)) {
      const hi = d.tree(256, 8) * 256, len = hi + d.tree(512, 8);
      if (len) at.set(k + "," + x + "," + y, [from, from + len]);
      from += len;
    }
  }
  return { start, at, size: from };
}
// the buildings of a block of class k: { x, y (steps from its corner), dir (of
// 48 to the half turn), long, deep (m), wall, rise (m), roof (palette) }
export function decodeHomes(u8, start, k) {
  const d = decoder(u8, start);
  const n = d.raw(14), places = [];
  const fine = k === 0 ? 1 : 2;
  const split = (m, x, y, s, up) => {
    if (!m) return;
    if (s === fine && !up) {
      for (let i = 0; i < m; i++) places.push([x + fine / 2, y + fine / 2]);
      return;
    }
    const a = m < 16 ? d.tree(CNT + m * 16, 4) : d.pick(m + 1);
    if (a > m) throw new FormatError("buildings: count");
    const h = s / 2;
    split(a, x, y, up ? h : s, !up);
    split(m - a, up ? x : x + h, up ? y + h : y, up ? h : s, !up);
  };
  split(n, 0, 0, STEPS, false);
  let dir = 0, roof = 0;
  return places.map(([x, y]) => {
    dir = (dir + d.tree(DIR + k * 64, 6)) % 48;
    const l = d.tree(LEN + k * 64, 6);
    const deep = d.tree(DEP + Math.min(7, Math.floor(l / 3)) * 16, 3), b = k * 4 + Math.min(3, Math.floor(l / 6));
    const wall = 2 + 0.8 * d.tree(WALL + b * 32, 5), rise = 0.9 * d.tree(RISE + b * 8, 3);
    roof = d.tree(COL + (k * 8 + roof) * 8, 3);
    const long = 4 * LENGTH ** l;
    return { x, y, dir, long, deep: (long * (deep + 2)) / 10, wall, rise, roof };
  });
}

// houses stand back from the middle of their road by about this (km), for the
// lights in their windows
const SETBACK_KM = 0.018;

// Lights stand along streets, not anywhere in a town. The satellite's cells
// (half a kilometre) say how much light there is; streetLights puts each point
// of it on a piece of street that comes within LAMP_KM: LAMP_STREET of them are
// street lamps, one to a stretch of LAMP_STEP_KM, the others, and those that find
// their lamp post taken, windows and porches beside it. None is lost.
// Where no street is near the light stays. Which lamp stands where is a drawing
// choice.
export const LAMP_KM = 0.2, LAMP_STEP_KM = 0.045, LAMP_STREET = 0.6;
export function* streetLights(P) {
  const side = 0.25;
  const at = new Map();
  const t = (v) => Math.floor(v / side);
  const key = (i, j) => i * 65536 + j;
  for (let p = 0; p < P.length; p += PIECE) {
    const k = key(t((P[p] + P[p + 2]) / 2), t((P[p + 1] + P[p + 3]) / 2));
    at.has(k) ? at.get(k).push(p) : at.set(k, [p]);
    if (p % (STEP * PIECE) === 0) yield;
  }
  const taken = new Set();
  return (x, n, a, b) => {
    const near = [];
    let km = 0;
    for (let j = t(n) - 1; j <= t(n) + 1; j++) {
      for (let i = t(x) - 1; i <= t(x) + 1; i++) {
        for (const p of at.get(key(i, j)) || []) {
          if (pieceDist(P, p, x, n) > LAMP_KM) continue;
          near.push(p);
          km += Math.hypot(P[p + 2] - P[p], P[p + 3] - P[p + 1]);
        }
      }
    }
    if (!near.length) return [x, n];
    // a place along all of them end to end
    let d = a * km, p = near[0], l = 0;
    for (p of near) {
      l = Math.hypot(P[p + 2] - P[p], P[p + 3] - P[p + 1]);
      if (d < l) break;
      d -= l;
    }
    let f = Math.min(1, d / l), off = (b * 64) % 1 < 0.5 ? SETBACK_KM : -SETBACK_KM;
    const slots = Math.max(1, Math.round(l / LAMP_STEP_KM)), slot = Math.min(slots - 1, Math.floor(f * slots));
    if (b < LAMP_STREET && !taken.has(p * 8 + slot)) {
      taken.add(p * 8 + slot);
      f = (slot + 0.5) / slots;
      off = ROAD_KM[P[p + 4]] / 2;
    }
    const [dx, dn] = [P[p + 2] - P[p], P[p + 3] - P[p + 1]];
    return [P[p] + f * dx - (dn / l) * off, P[p + 1] + f * dn + (dx / l) * off];
  };
}

// The three smokestacks of the Old Mill, as the 2010 scan measured them: where
// they stand (km east and north of the middle of the map), how wide and how
// tall (m). The flag on the middle one is left out
export const STACKS = [[24.3503, -2.6388, 2.4, 61.3], [24.3593, -2.6288, 2.4, 62.3], [24.3672, -2.6204, 2.4, 62]];
// drawn in bare metal instead of a roof's colour
export const METAL = 8;

// what a block keeps of each building (decodeHomes), as numbers in a row:
// tens of thousands of objects would weigh several times as much
const KEPT = ["x", "y", "dir", "long", "deep", "wall", "rise", "roof"];

// as many pieces of the file as are asked for together. Many: most are smaller
// than the headers of a request, and neighbours travel as one (ranged.js)
export const ROOM = 40;

// createTown reads the buildings of the tiles (size km a side) that a view
// shows. read(from, to): a promise of those bytes; arrived(): called when more
// came in
export function createTown(read, size, arrived = () => {}) {
  const blocks = new Map();
  let head = null, busy = 0;
  const per = Math.round(HOMES_KM / size);
  const T0 = Math.round(WEST / size), T1 = Math.round(SOUTH / size);
  const open = read(0, HOMES_HEAD).then((buf) => {
    head = decodeHomesHead(buf);
    arrived();
  });
  // class k of the block; null until it is here
  function block(k, bx, by, room) {
    const key = k + "," + bx + "," + by;
    let b = blocks.get(key);
    if (!b && room) {
      const at = head.at.get(key);
      b = { list: at ? null : [] };
      blocks.set(key, b);
      if (at) {
        busy++;
        read(at[0], at[1]).then((buf) => { b.list = Float32Array.from(decodeHomes(new Uint8Array(buf), head.start, k).flatMap((h) => KEPT.map((f) => h[f]))); }).catch(() => { b.list = []; }).then(() => {
          busy--;
          arrived();
        });
      }
    }
    return b ? b.list : null;
  }
  // the buildings of tile (ti, tj) down to `keep` (houseKeep). was: what this
  // gave before. Returns { n, data, have, gpu } and in `asked` whether more is
  // on its way. data holds HOUSE_STRIDE bytes each: x, height, z (km) as
  // floats, then half length and half depth (0.2 m), wall (0.25 m), roof rise
  // (0.05 m), direction (half turn / 255), seed, rank, roof colour
  function houses(ti, tj, keep, height, was, room = ROOM) {
    const want = Math.ceil(keep * CLASSES.length);
    if (!head) return { homes: was, asked: want > 0 };
    let have = was ? was.have : 0;
    if (have >= want) return { homes: was, asked: false };
    const i = ti - T0, j = tj - T1;
    if (i < 0 || j < 0 || i >= HOMES_WIDE * per || j >= HOMES_HIGH * per) return { homes: { n: 0, data: new Uint8Array(0), rank: new Uint8Array(0), have: CLASSES.length }, asked: false };
    const parts = [];
    for (let k = 0; k < want; k++) {
      const list = block(k, Math.floor(i / per), Math.floor(j / per), busy < room);
      if (!list) break;
      parts.push(list);
    }
    if (parts.length <= have) return { homes: was, asked: true };
    have = parts.length;
    const found = [];
    parts.forEach((list, k) => {
      for (let q = 0; q < list.length; q += KEPT.length) {
        const x = (list[q] * HOMES_KM) / STEPS, y = (list[q + 1] * HOMES_KM) / STEPS;
        if (Math.floor(x / size) !== i % per || Math.floor(y / size) !== j % per) continue;
        const h = Object.fromEntries(KEPT.map((f, n) => [f, list[q + n]]));
        const X = WEST + Math.floor(i / per) * HOMES_KM + x, N = SOUTH + Math.floor(j / per) * HOMES_KM + y;
        const seed = hash(Math.round(X * 1e4), Math.round(N * 1e4));
        found.push({ ...h, X, N, seed, rank: Math.min(254, ((k + hash(Math.round(N * 1e4), Math.round(X * 1e4))) / CLASSES.length) * 255) });
      }
    });
    for (const [X, N, wide, tall] of STACKS) {
      if (Math.floor(X / size) === ti && Math.floor(N / size) === tj) found.push({ X, N, long: wide, deep: wide, wall: tall, rise: 0, dir: 0, seed: 0.5, rank: 0, roof: METAL });
    }
    found.sort((a, b) => a.rank - b.rank);
    const data = new Uint8Array(found.length * HOUSE_STRIDE);
    const f = new Float32Array(data.buffer);
    found.forEach((h, q) => {
      f.set([h.X, (height(h.X, h.N) ?? 0) / 1000, -h.N], q * 5);
      data.set([Math.min(255, h.long * 2.5), Math.min(255, h.deep * 2.5), Math.min(255, h.wall * 4), h.rise * 20, (h.dir / 48) * 255, h.seed * 255, h.rank, h.roof], q * HOUSE_STRIDE + 12);
    });
    return { homes: { n: found.length, data, rank: Uint8Array.from(found, (h) => h.rank), have }, asked: have < want };
  }
  return { houses, open, idle: () => !busy };
}

// what of a building can be seen, in its own frame (u along, v across, both
// turned toward the eye; h 0 ground, 1 eaves, 2 ridge) and the face it is on:
// the long wall, the near slope of the roof, the gable, the far slope. Far away
// the first two are all there is to see: HOUSE_FAR vertices
const FACES = [
  [[-1, 1, 0], [1, 1, 0], [1, 1, 1], [-1, 1, 0], [1, 1, 1], [-1, 1, 1]],
  [[-1, 1, 1], [1, 1, 1], [1, 0, 2], [-1, 1, 1], [1, 0, 2], [-1, 0, 2]],
  [[1, 1, 0], [1, -1, 0], [1, -1, 1], [1, 1, 0], [1, -1, 1], [1, 1, 1], [1, 1, 1], [1, -1, 1], [1, 0, 2]],
  [[-1, -1, 1], [1, -1, 1], [1, 0, 2], [-1, -1, 1], [1, 0, 2], [-1, 0, 2]],
];
export const HOUSE_VERTS = new Float32Array(FACES.flatMap((f, i) => f.flatMap((p) => [...p, i])));
export const HOUSE_FAR = 12;

// roof colours: the eight means of all roofs in the photos, without the haze
export const ROOFS = [[0.2, 0.21, 0.23], [0.3, 0.31, 0.32], [0.38, 0.39, 0.4], [0.5, 0.45, 0.4], [0.47, 0.48, 0.49], [0.57, 0.56, 0.54], [0.68, 0.69, 0.69], [0.84, 0.84, 0.83]];

const houseVS = `
attribute vec4 aPart;
attribute vec3 aAt;
attribute vec4 aSize;
attribute vec4 aKind;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uShadowW;
uniform float uRoofSnow;
const vec3 uRoofs[8] = vec3[8](${ROOFS.map((c) => `vec3(${c.join(", ")})`).join(", ")});
uniform vec2 uKeep;
${grid("W")}
${coreGrid}
uniform float uHasCore;
uniform sampler2D uSW;
uniform sampler2D uSC;
${SHINE}
${HAZE}
${SHADE}
varying vec3 vCol;
void main() {
  // sizes in km: see createTown
  vec2 half_ = aSize.xy * 0.051 * uKeep.y;
  float wall = aSize.z * 0.06375, rise = aSize.w * 0.01275;
  float dir = aKind.x * 3.14159265;
  vec3 u = vec3(cos(dir), 0.0, -sin(dir)), v = vec3(sin(dir), 0.0, cos(dir));
  vec3 at = vec3(aAt.x, aAt.y * uExag, aAt.z);
  vec3 to = uEye - at;
  // turn both axes toward the eye: only faces that can be seen are drawn
  u *= dot(u, to) < 0.0 ? -1.0 : 1.0;
  v *= dot(v, to) < 0.0 ? -1.0 : 1.0;
  // the foot goes a little into the ground, which slopes
  float y = aPart.z < 0.5 ? -0.003 : aPart.z < 1.5 ? wall : wall + rise;
  vec3 p = at + u * aPart.x * half_.x + v * aPart.y * half_.y + vec3(0.0, y * uKeep.y, 0.0);
  if (aKind.z > uKeep.x) p = at;
  vec2 xn = vec2(at.x, -at.z);
  float lit = dot(uHasCore > 0.5 && inC(xn, 1.0) ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb, uShadowW) * sunLeft(xn, aAt.y);
  vec3 l = normalize(uLight);
  bool roof = aPart.w == 1.0 || aPart.w == 3.0;
  vec3 n = aPart.w < 0.5 ? v : !roof ? u : normalize(vec3(0.0, half_.y, 0.0) + v * rise * (aPart.w < 2.0 ? 1.0 : -1.0));
  float seed = aKind.y, s2 = fract(seed * 17.3);
  // the roof as the photo shows it
  int roofing = int(aKind.w * 255.0 + 0.5);
  bool metal = roofing == 8;
  vec3 tile = metal ? vec3(0.6, 0.61, 0.62) : uRoofs[roofing];
  tile = mix(tile * (0.94 + 0.12 * s2), vec3(0.88, 0.9, 0.93), uRoofSnow);
  vec3 paint = s2 < 0.3 ? vec3(0.36, 0.31, 0.25) : s2 < 0.6 ? vec3(0.47, 0.44, 0.38) : s2 < 0.88 ? vec3(0.33, 0.36, 0.36) : vec3(0.6, 0.59, 0.56);
  if (metal) paint = tile;
  // walls also get the sun back from the ground in front of them
  float lam = (max(dot(n, l), 0.0) + (roof ? 0.0 : 0.18 * max(l.y, 0.0))) * lit;
  vCol = hazed(shoulder(roof ? tile * shine(lam, 0.95) : paint * shine(lam, 0.68 + 0.17 * aPart.z)), distance(p, uEye), -to.xz);
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const houseFS = `
varying vec3 vCol;
void main() { gl_FragColor = vec4(vCol, 1.0); }`;

const roadVS = `
attribute vec2 aCorner;
attribute vec3 aFrom;
attribute vec3 aTo;
attribute float aHalf;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec2 uView;
uniform vec3 uShadowW;
${HAZE}
${grid("W")}
uniform sampler2D uSW;
${SHADE}
varying vec3 vAir;
varying vec3 vThru;
varying float vEdge;
varying float vHalf;
varying float vShare;
varying float vLit;
void main() {
  // this corner's end of the piece, and the other one
  bool to = aCorner.y > 0.5;
  vec3 p = (to ? aTo : aFrom) * vec3(1.0, uExag, 1.0);
  vec3 q = (to ? aFrom : aTo) * vec3(1.0, uExag, 1.0);
  float side = aCorner.x < 0.5 != to ? -1.0 : 1.0;
  // the edge on the ground, and how far out it looks on screen
  vec2 along = normalize(q.xz - p.xz + 1e-7);
  vec3 across = vec3(-along.y, 0.0, along.x) * aHalf;
  // drawn a little toward the eye, so the ground it lies on does not cut it
  // by what lifts it about a pixel, which is how far off the mesh may be
  float dist = distance(p, uEye);
  vAir = airlight(p.xz - uEye.xz);
  vThru = clearAir(dist);
  // far away, where a drawn tree stands for a group (trees.js), a street shows
  // through the treetops: that is a gap which is really there
  float lift = mix(0.0006, 0.04, smoothstep(4.0, 7.0, dist));
  p += (uEye - p) * min(mix(0.004, 0.03, smoothstep(4.0, 7.0, dist)), lift / max(uEye.y - p.y, 1e-4));
  vec4 a = uMVP * vec4(p, 1.0);
  vec4 b = uMVP * vec4(p + across, 1.0);
  vec4 c = uMVP * vec4(q, 1.0);
  vec2 s = a.xy / max(a.w, 1e-4), d = (c.xy / max(c.w, 1e-4) - s) * uView;
  vec2 n = length(d) > 1e-5 ? vec2(-d.y, d.x) / length(d) : vec2(0.0, 1.0);
  float half_ = abs(dot((b.xy / max(b.w, 1e-4) - s) * uView, n));
  // thinner than a pixel: a pixel wide, and fainter by as much
  float wide = max(half_, 0.5) + 0.5;
  vShare = min(1.0, half_ / 0.5);
  vEdge = (aCorner.x * 2.0 - 1.0) * wide;
  vHalf = wide;
  a.xy += n * side * wide / uView * a.w;
  vec2 xn = vec2(p.x, -p.z);
  vLit = dot(texture2D(uSW, uvW(xn)).rgb, uShadowW) * sunLeft(xn, (to ? aTo : aFrom).y);
  gl_Position = a.w > 0.0 && c.w > 0.0 ? a : vec4(2.0, 2.0, 2.0, 1.0);
}`;

const roadFS = `
uniform vec3 uLight;
${SHINE}
varying vec3 vAir;
varying vec3 vThru;
${THROUGH}
varying float vEdge;
varying float vHalf;
varying float vShare;
varying float vLit;
void main() {
  // asphalt gone grey with age, sidewalks and drives; cleared of snow
  vec3 col = shoulder(vec3(0.66, 0.65, 0.63) * shine(max(normalize(uLight).y, 0.0) * vLit, 1.0));
  col = through(vAir, col, vThru);
  // one soft pixel at the edge
  float a = vShare * clamp(vHalf - abs(vEdge), 0.0, 1.0);
  gl_FragColor = vec4(col * a, a);
}`;

export const houseSource = () => ({ vs: header(true, "vs") + houseVS, fs: header(true, "fs") + houseFS });
export const roadSource = () => ({ vs: header(true, "vs") + roadVS, fs: header(true, "fs") + roadFS });
