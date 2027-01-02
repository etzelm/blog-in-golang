// The cloud grid (/api/clouds) read from its bytes: two layers, each with a
// measured top, base and optical depth per cell. Shared by the volumes (clouds.js)
// and the lowest tier's sheet (lowclouds.js). Pure.

export const HEIGHT_KM = 0.125 * 255, DEPTH_K = 5;
export const MAX_CLOUD_MS = 40 * 60000;
export const tauOf = (code) => 0.1 * (Math.pow(2, code / DEPTH_K) - 1);

const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;
const pair = (v, m) => Array.isArray(v) && v.length === 2 && fin(v[0], -m, m) && fin(v[1], -m, m);

function layer(raw) {
  if (!raw || !fin(raw.ice, 0, 1) || !fin(raw.broken, 0, 1) || !fin(raw.wave, 0, 1) || !pair(raw.wind, 150)) return null;
  return { ice: raw.ice, broken: raw.broken, wave: raw.wave, split: fin(raw.split, 0, 1) ? raw.split : 0, wind: raw.wind, any: raw.any === true, from: typeof raw.from === "string" ? raw.from.slice(0, 20) : "" };
}

// a plane back from its differences (encode.go expect)
function undo2(d, n) {
  const p = new Uint8Array(d.length);
  for (let i = 0; i < p.length; i++) {
    const l = i % n ? p[i - 1] : 0, a = i >= n ? p[i - n] : 0, c = i % n && i >= n ? p[i - n - 1] : 0;
    p[i] = d[i] + (c >= Math.max(l, a) ? Math.min(l, a) : c <= Math.min(l, a) ? Math.max(l, a) : l + a - c);
  }
  return p;
}

// the value at cell (x, y) of a plane that was sent at half the size (m cells)
function between4(p, m, x, y) {
  const a = x >> 1, b = y >> 1;
  const c = Math.max(0, Math.min(m - 1, a + (x % 2 ? 1 : -1))), d = Math.max(0, Math.min(m - 1, b + (y % 2 ? 1 : -1)));
  return Math.round((9 * p[b * m + a] + 3 * p[b * m + c] + 3 * p[d * m + a] + p[d * m + c]) / 16);
}

// a generator run to its end at once
export const drain = (it) => {
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
};
// the steps below pause every ROWS rows, so the page can run one in slices
// between its frames: a grid of 512 done at once was a long task
export const ROWS = 8;

// decodeClouds checks the body and turns it into two RGBA textures: top, base,
// depth code; or null for anything it cannot use. ground: the land's height (m)
// at local km, null where it is not known
export const decodeClouds = (buf, ground) => drain(decodingClouds(buf, ground));
// the same in steps (cloudfeed.js)
export function* decodingClouds(buf, ground = () => null) {
  let head;
  const n0 = buf ? buf.byteLength : 0;
  if (!(n0 > 8)) return null;
  const v = new DataView(buf);
  const len = v.getUint32(4, true);
  if (v.getUint32(0, false) !== 0x434c4431 || !(len > 1 && len < 4096 && 8 + len < n0)) return null;
  try {
    head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  } catch (e) {
    return null;
  }
  const { n, half, warp, mid } = head;
  const upper = layer(head.upper), lower = layer(head.lower);
  const time = Date.parse(head.time);
  if (head.v !== 1 || !(n >= 8 && n <= 512 && n % 1 === 0) || !fin(half, 10, 1000) || !fin(warp, 0.1, 6) || !pair(mid, 500) || !fin(head.cover, 0, 1) || !(time > 0) || !upper || !lower) return null;
  const cells = n * n;
  if (n % 2 || n0 !== 8 + len + cells * 3) return null;
  const span = { upper: [99, 0], lower: [99, 0] };
  const tex = {};
  const km = (i) => half * Math.sinh((((i + 0.5) / n) * 2 - 1) * warp) / Math.sinh(warp);
  let from = 8 + len;
  const plane = (m) => {
    const p = undo2(new Uint8Array(buf, from, m * m), m);
    from += m * m;
    return p;
  };
  for (const name of ["upper", "lower"]) {
    const px = new Uint8Array(cells * 4);
    const tops = plane(n / 2), bases = plane(n / 2), depth = plane(n);
    const s = span[name];
    for (let i = 0; i < cells; i++) {
      const x = i % n, y = Math.floor(i / n);
      const top = between4(tops, n / 2, x, y);
      // no part of a cloud is under the land: all its depth is over it. A base
      // that comes within a step or two (125 m, all that is known of it) lies on
      // the land: a slit of clear air there would only be rounding
      const land = depth[i] ? ground(mid[0] + km(x), mid[1] - km(y)) : null;
      const floor = land === null ? -9 : Math.floor(land / 1000 / HEIGHT_KM * 255), low = between4(bases, n / 2, x, y);
      const b = Math.min(low <= floor + 1 ? floor : low, Math.max(0, top - 1));
      px[i * 4] = top;
      px[i * 4 + 1] = b;
      px[i * 4 + 2] = depth[i];
      px[i * 4 + 3] = 255;
      if (x === n - 1 && y % ROWS === ROWS - 1) yield;
      if (!depth[i]) continue;
      s[0] = Math.min(s[0], (b / 255) * HEIGHT_KM);
      s[1] = Math.max(s[1], (top / 255) * HEIGHT_KM);
    }
    tex[name] = px;
  }
  return { n, half, warp, mid, time, cover: head.cover, night: head.night === true, wave: head.wave, upper: { ...upper, span: span.upper, px: tex.upper }, lower: { ...lower, span: span.lower, px: tex.lower } };
}

