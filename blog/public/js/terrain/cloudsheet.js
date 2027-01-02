// The cloud grid (/api/clouds) read from its bytes: two layers, each with a
// measured top, base and optical depth per cell. Shared by the volumes (clouds.js)
// and the lowest tier, which draws its flat sheet where the grid has cloud. Pure.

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

// The lowest tier marches no rays: it draws its one flat sheet where the grid
// has cloud, at the base of the layer seen from below and at its top seen from
// above. sheeting turns a grid into a regular texture SHEET_KM either side of
// its middle, north row first: R = the share of the light its cloud stops, G =
// base, B = top (in steps of HEIGHT_KM / 255), of the lower layer where it has
// cloud of its own, else of the upper. Where there is none the heights are
// those of the cloud nearby, so that the sheet does not fold down to its edge.
// cover is its mean share, baseKm its mean base by share
export const SHEET_KM = 80, SHEET_N = 128;
const OWN_TAU = 0.3, FILL = 4, BLUR = 2;
export const sheetOf = (d) => drain(sheeting(d));
export function* sheeting(d) {
  const { n, half, warp, mid } = d, m = half / Math.sinh(warp), N = SHEET_N, step = (2 * SHEET_KM) / N;
  // the cell over a texel's middle, with the part of the way to the next
  const pos = Float32Array.from({ length: N }, (_, k) => Math.min(n - 1, Math.max(0, ((Math.asinh(((k + 0.5) * step - SHEET_KM) / m) / warp) * 0.5 + 0.5) * n - 0.5)));
  const px = new Uint8Array(N * N * 4);
  let share = 0, base = 0, top = 0;
  for (let j = 0; j < N; j++) {
    const y0 = Math.floor(pos[j]), ty = pos[j] - y0;
    for (let i = 0; i < N; i++) {
      const x0 = Math.floor(pos[i]), tx = pos[i] - x0, o = (j * N + i) * 4;
      // per layer: depth, and base and top weighted by it
      const l = [0, 0, 0, 0, 0, 0];
      for (let q = 0; q < 4; q++) {
        const w = (q & 1 ? tx : 1 - tx) * (q & 2 ? ty : 1 - ty), g = (Math.min(n - 1, y0 + (q >> 1)) * n + Math.min(n - 1, x0 + (q & 1))) * 4;
        for (let k = 0; k < 2; k++) {
          const p = (k ? d.upper : d.lower).px, t = w * tauOf(p[g + 2]);
          l[k * 3] += t;
          l[k * 3 + 1] += t * p[g + 1];
          l[k * 3 + 2] += t * p[g];
        }
      }
      const k = l[0] >= OWN_TAU || !l[3] ? 0 : 3;
      px[o] = Math.round(255 * (1 - Math.exp(-0.7 * (l[0] + l[3]))));
      if (px[o]) {
        px[o + 1] = Math.round(l[k + 1] / l[k]);
        px[o + 2] = Math.max(px[o + 1], Math.round(l[k + 2] / l[k]));
        px[o + 3] = 255;
        share += px[o];
        base += px[o] * px[o + 1];
        top += px[o] * px[o + 2];
      }
    }
    if (j % ROWS === ROWS - 1) yield;
  }
  // the heights spread a few texels into the clear air, then the mean
  for (let f = 0; f < FILL; f++) {
    const was = px.slice();
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const o = (j * N + i) * 4;
        if (was[o + 3]) continue;
        let k = 0, b = 0, t = 0;
        for (let q = 0; q < 4; q++) {
          const u = i + (q === 0 ? -1 : q === 1 ? 1 : 0), v = j + (q === 2 ? -1 : q === 3 ? 1 : 0), e = (v * N + u) * 4;
          if (u < 0 || u >= N || v < 0 || v >= N || !was[e + 3]) continue;
          k++;
          b += was[e + 1];
          t += was[e + 2];
        }
        if (k) [px[o + 1], px[o + 2], px[o + 3]] = [Math.round(b / k), Math.round(t / k), 255];
      }
      if (j % ROWS === ROWS - 1) yield;
    }
  }
  const mb = share ? Math.round(base / share) : 0, mt = share ? Math.round(top / share) : 0;
  for (let o = 0; o < px.length; o += 4) {
    if (!px[o + 3]) [px[o + 1], px[o + 2]] = [mb, mt];
    px[o + 3] = 255;
  }
  // the heights smoothed over a few km, across and then along, twice: seen from
  // just under it, the grid's 125 m steps would show as facets of the sheet
  for (let pass = 0; pass < 4; pass++) {
    const was = px.slice(), [a, c] = pass % 2 ? [N * 4, 4] : [4, N * 4];
    for (let j = 0; j < N; j++) {
      // a running sum along the line, BLUR texels either side
      for (const ch of [1, 2]) {
        let sum = 0, k = 0;
        for (let d = 0; d < BLUR; d++) sum += was[j * c + d * a + ch], k++;
        for (let i = 0; i < N; i++) {
          if (i + BLUR < N) sum += was[j * c + (i + BLUR) * a + ch], k++;
          if (i - BLUR - 1 >= 0) sum -= was[j * c + (i - BLUR - 1) * a + ch], k--;
          px[j * c + i * a + ch] = Math.round(sum / k);
        }
      }
      if (j % ROWS === ROWS - 1) yield;
    }
  }
  return { w: N, h: N, px, box: [mid[0] - SHEET_KM, mid[1] - SHEET_KM, mid[0] + SHEET_KM, mid[1] + SHEET_KM], cover: share / 255 / (N * N), baseKm: (mb / 255) * HEIGHT_KM };
}

// what lies between a shot's camera and what it looks at, as underClouds
// (shots.js) wants it: the lowest base where the sheet hides most of the way,
// to 100 m, and its share over each point; null where the way is clear
export function sheetSky(s) {
  const { box, px } = s, N = SHEET_N;
  const at = (x, n) => {
    const i = Math.floor(((x - box[0]) / (box[2] - box[0])) * N), j = Math.floor(((box[3] - n) / (box[3] - box[1])) * N);
    return i >= 0 && i < N && j >= 0 && j < N ? (j * N + i) * 4 : -1;
  };
  const over = (x, n) => (at(x, n) < 0 ? 0 : px[at(x, n)] / 255);
  return ({ eye, look, at: mark }) => {
    const to = mark || look;
    let low = 256;
    for (let i = 0; i <= 8; i++) {
      const o = at(eye[0] + ((to[0] - eye[0]) * i) / 8, eye[1] + ((to[1] - eye[1]) * i) / 8);
      if (o >= 0 && px[o] >= 128) low = Math.min(low, px[o + 1]);
    }
    return low < 256 ? { baseKm: Math.floor((low / 255) * HEIGHT_KM * 10) / 10, over } : null;
  };
}
