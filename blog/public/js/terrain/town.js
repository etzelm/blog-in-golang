// The towns by day: real streets, and houses along them. The streets are the
// USGS National Transportation Dataset (roads.bin, built once by
// dev/cmd/roads). Where a house stands on its street, its size, shape and
// colour are not known: they are scattered by a fixed hash, a drawing choice,
// not a survey. Houses belong to the tiles of the forest (trees.js), which
// picks the ones in the picture. Pure: numbers and GLSL, no DOM, no GL.

import { FormatError, viewOf } from "./format.js";
import { header, grid, HAZE, SHADE, SHINE } from "./shaders.js";
import { classAt, URBAN, WATER } from "./landcover.js";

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

// a fixed hash of a place (km) and a number, 0..1
export function hash(x, n, k) {
  let h = (Math.imul(Math.round(x * 1e4), 374761393) + Math.imul(Math.round(n * 1e4), 668265263) + Math.imul(k, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// how far (km) a place is from piece i
export function pieceDist(P, i, x, n) {
  const dx = P[i + 2] - P[i], dn = P[i + 3] - P[i + 1];
  const t = Math.min(1, Math.max(0, ((x - P[i]) * dx + (n - P[i + 1]) * dn) / (dx * dx + dn * dn)));
  return Math.hypot(x - P[i] - t * dx, n - P[i + 1] - t * dn);
}

// a house: lot width along the street, how far its middle stands back from the
// middle of the road (km), and the chance that a lot is built on, by whether
// the land cover calls the place built up
export const LOT_KM = 0.024;
// a mean house, for how large one looks
export const HOUSE_KM = 0.015;
export const SETBACK_KM = 0.018;
export const BUILT = { town: 0.93, else: 0.6 };
// how many of a tile's houses are drawn where one would be px pixels wide: all
// of them from 3 pixels up, none under 1, where the colour of the ground takes
// over. Under NEAR_PX two faces of a house are enough
export const HOUSE_PX = [1, 3];
export const NEAR_PX = 7;
export const houseKeep = (pxKm) => Math.min(1, Math.max(0, (HOUSE_KM * pxKm - HOUSE_PX[0]) / (HOUSE_PX[1] - HOUSE_PX[0])));
// larger buildings along the highways through town
const SHOP_KM = 0.075;
const SHOP_BACK_KM = 0.042;
export const HOUSE_STRIDE = 20;

// The space a building takes, as a circle: this share of its half length
const ROOM = 0.9;
// how far from a tile a road can still matter to it: a tree beside the tile's
// edge, the house it may stand in, the house that one may give way to, the
// road that one belongs to, and that road's neighbours
const REACH = 0.2;
// roads and buildings are looked up by squares of this size
const NEAR_KM = 0.06;

// lookup sorts things into squares, each under every square within r of its box
function lookup() {
  const at = new Map();
  const key = (i, j) => i * 65536 + j;
  const t = (v) => Math.floor(v / NEAR_KM);
  return {
    add(v, x0, x1, n0, n1, r) {
      for (let j = t(n0 - r); j <= t(n1 + r); j++) for (let i = t(x0 - r); i <= t(x1 + r); i++) at.has(key(i, j)) ? at.get(key(i, j)).push(v) : at.set(key(i, j), [v]);
    },
    get: (x, n) => at.get(key(t(x), t(n))) || [],
  };
}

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

// createTown sorts the road pieces (cut) into square tiles of `size` km
export function* createTown(P, land, size) {
  const tiles = new Map();
  for (let p = 0; p < P.length; p += PIECE) {
    const [ax, an, bx, bn] = [P[p], P[p + 1], P[p + 2], P[p + 3]];
    const [i0, i1] = [Math.min(ax, bx) - REACH, Math.max(ax, bx) + REACH].map((v) => Math.floor(v / size));
    const [j0, j1] = [Math.min(an, bn) - REACH, Math.max(an, bn) + REACH].map((v) => Math.floor(v / size));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = i + "," + j;
        if (!tiles.has(k)) tiles.set(k, []);
        tiles.get(k).push(p);
      }
    }
    if (p % (STEP * PIECE) === 0) yield;
  }

  // the lots along piece p that a building could stand on, whatever else does
  function lots(p, out) {
    const [ax, an, bx, bn, cls] = [P[p], P[p + 1], P[p + 2], P[p + 3], P[p + 4]];
    const l = Math.hypot(bx - ax, bn - an);
    const [ux, un] = [(bx - ax) / l, (bn - an) / l];
    const count = Math.floor(l / (cls === HIGHWAY ? SHOP_KM : LOT_KM) + hash(ax, an, 1));
    for (let k = 0; k < count; k++) {
      for (const side of [-1, 1]) {
        const id = 8 * k + (side + 1) / 2;
        const r = (q) => hash(ax + bx, an + bn, 16 * id + q);
        const s = ((k + 0.5 + (r(0) - 0.5) * 0.2) / count) * l;
        const back = (cls === HIGHWAY ? SHOP_BACK_KM : SETBACK_KM) + (r(1) - 0.5) * 0.005;
        const x = ax + ux * s - un * side * back, n = an + un * s + ux * side * back;
        const ground = classAt(land, x, n);
        if (ground === WATER) continue;
        const town = ground === URBAN;
        if (r(2) > (cls === HIGHWAY ? (town ? 0.75 : 0) : BUILT[town ? "town" : "else"])) continue;
        // now and then a school, a church or a block of flats among the houses
        const big = cls === HIGHWAY || r(3) < 0.025;
        const [hl, hd, wall, rise] = big ? [0.011 + 0.017 * r(4), 0.008 + 0.009 * r(5), 0.005 + 0.004 * r(6), 0] : [0.006 + 0.004 * r(4), 0.0045 + 0.002 * r(5), r(6) < 0.4 ? 0.0055 : 0.003, 0.0018 + 0.0015 * r(7)];
        // some stand with the gable to the street
        const turn = !big && r(8) < 0.3 ? Math.PI / 2 : 0;
        const dir = (Math.atan2(un, ux) + turn + 2 * Math.PI) % Math.PI;
        // large ones come first where two want the same ground
        out.push({ x, n, hl, hd, wall, rise, dir, seed: r(10), rank: r(9), room: ROOM * hl, first: r(11) + (big ? 1 : 0) });
      }
    }
  }

  // is a point within r of a road among these pieces?
  function onRoads(near) {
    const roads = lookup();
    for (const p of near) roads.add(p, Math.min(P[p], P[p + 2]), Math.max(P[p], P[p + 2]), Math.min(P[p + 1], P[p + 3]), Math.max(P[p + 1], P[p + 3]), 0.034);
    return (x, n, r) => roads.get(x, n).some((p) => pieceDist(P, p, x, n) < r + ROAD_KM[P[p + 4]] / 2);
  }

  // the buildings of a tile, in random order: { n, data, room }, or null where
  // no road comes near; room: what busy() needs of them. data holds
  // HOUSE_STRIDE bytes each: x, height, z (km) as floats, then half length and
  // half depth (0.2 m), wall height (0.1 m), roof rise (0.05 m), direction
  // (half turn / 255), seed, rank, 0. A lot is built on unless a road runs over
  // it or a lot that comes first is too close. That rule does not know of
  // tiles, so neighbours agree about the houses at their edge
  function houses(ti, tj, height) {
    const near = tiles.get(ti + "," + tj);
    if (!near) return null;
    const all = [], some = lookup(), onRoad = onRoads(near);
    for (const p of near) lots(p, all);
    const inside = (h, r) => h.x >= ti * size - r && h.x < (ti + 1) * size + r && h.n >= tj * size - r && h.n < (tj + 1) * size + r;
    const lot = all.filter((h) => inside(h, 0.1) && !onRoad(h.x, h.n, h.room));
    for (const h of lot) some.add(h, h.x, h.x, h.n, h.n, 0.051);
    const built = lot.filter((h) => inside(h, 0.03) && !some.get(h.x, h.n).some((o) => o.first > h.first && Math.hypot(o.x - h.x, o.n - h.n) < o.room + h.room));
    const found = [];
    for (const h of built) {
      const y = inside(h, 0) ? height(h.x, h.n) : null;
      if (y !== null) found.push({ ...h, y });
    }
    found.sort((a, b) => a.rank - b.rank);
    const data = new Uint8Array(found.length * HOUSE_STRIDE);
    const f = new Float32Array(data.buffer);
    found.forEach((h, i) => {
      f.set([h.x, h.y / 1000, -h.n], i * 5);
      data.set([h.hl * 5000, h.hd * 5000, h.wall * 10000, h.rise * 20000, (h.dir / Math.PI) * 255, h.seed * 255, h.rank * 255, 0], i * HOUSE_STRIDE + 12);
    });
    return { n: found.length, data, room: new Float64Array(built.flatMap((h) => [h.x, h.n, h.hl])) };
  }

  // busy(x, n) for a tile with these buildings: no room for a tree there? It
  // looks things up in thousands of small lists, so it is made for one planting
  // and not kept: over a town that would be megabytes
  function busy(ti, tj, room) {
    const onRoad = onRoads(tiles.get(ti + "," + tj)), taken = lookup();
    for (let k = 0; k < room.length; k += 3) taken.add(k, room[k], room[k], room[k + 1], room[k + 1], 0.03);
    return (x, n) => onRoad(x, n, 0.002) || taken.get(x, n).some((k) => Math.hypot(room[k] - x, room[k + 1] - n) < room[k + 2] + 0.002);
  }
  return { houses, busy };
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
uniform vec2 uKeep;
${grid("W")}
${grid("C")}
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
  float wall = aSize.z * 0.0255 * uExag, rise = aSize.w * 0.01275 * uExag;
  float dir = aKind.x * 3.14159265;
  vec3 u = vec3(cos(dir), 0.0, -sin(dir)), v = vec3(sin(dir), 0.0, cos(dir));
  vec3 at = vec3(aAt.x, aAt.y * uExag, aAt.z);
  vec3 to = uEye - at;
  // turn both axes toward the eye: only faces that can be seen are drawn
  u *= dot(u, to) < 0.0 ? -1.0 : 1.0;
  v *= dot(v, to) < 0.0 ? -1.0 : 1.0;
  // the foot goes a little into the ground, which slopes
  float y = aPart.z < 0.5 ? -0.002 * uExag : aPart.z < 1.5 ? wall : wall + rise;
  vec3 p = at + u * aPart.x * half_.x + v * aPart.y * half_.y + vec3(0.0, y * uKeep.y, 0.0);
  if (aKind.z > uKeep.x) p = at;
  vec2 xn = vec2(at.x, -at.z);
  float lit = dot(uHasCore > 0.5 && inC(xn, 1.0) ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb, uShadowW) * sunLeft(xn, aAt.y);
  vec3 l = normalize(uLight);
  bool roof = aPart.w == 1.0 || aPart.w == 3.0;
  vec3 n = aPart.w < 0.5 ? v : !roof ? u : normalize(vec3(0.0, half_.y, 0.0) + v * rise * (aPart.w < 2.0 ? 1.0 : -1.0));
  float seed = aKind.y, s2 = fract(seed * 17.3);
  bool flat_ = aSize.w < 0.002;
  // roofs: grey, brown and dark shingle, pale membrane on the large flat ones
  vec3 tile = seed < 0.35 ? vec3(0.29, 0.29, 0.3) : seed < 0.65 ? vec3(0.36, 0.315, 0.27) : vec3(0.44, 0.43, 0.415);
  if (flat_) tile = seed < 0.6 ? vec3(0.62, 0.62, 0.6) : vec3(0.42, 0.42, 0.42);
  tile = mix(tile * (0.85 + 0.3 * s2), vec3(0.88, 0.9, 0.93), uRoofSnow);
  vec3 paint = s2 < 0.3 ? vec3(0.36, 0.31, 0.25) : s2 < 0.6 ? vec3(0.47, 0.44, 0.38) : s2 < 0.88 ? vec3(0.33, 0.36, 0.36) : vec3(0.6, 0.59, 0.56);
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
  p += (uEye - p) * min(0.004, 0.0006 * dist / max(uEye.y - p.y, 1e-4));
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
varying float vEdge;
varying float vHalf;
varying float vShare;
varying float vLit;
void main() {
  // asphalt gone grey with age, sidewalks and drives; cleared of snow
  vec3 col = shoulder(vec3(0.5, 0.5, 0.505) * shine(max(normalize(uLight).y, 0.0) * vLit, 1.0));
  col = mix(vAir, col, vThru);
  // one soft pixel at the edge
  float a = vShare * clamp(vHalf - abs(vEdge), 0.0, 1.0);
  gl_FragColor = vec4(col * a, a);
}`;

export const houseSource = () => ({ vs: header(true, "vs") + houseVS, fs: header(true, "fs") + houseFS });
export const roadSource = () => ({ vs: header(true, "vs") + roadVS, fs: header(true, "fs") + roadFS });
