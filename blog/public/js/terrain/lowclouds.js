// The lowest tier's one sheet of cloud from the grid (cloudfeed.js, flat): the
// code for the volumes is never loaded there. Pure.

import { HEIGHT_KM, ROWS, drain, tauOf } from "./cloudsheet.js";
export { MAX_CLOUD_MS, decodingClouds } from "./cloudsheet.js";

// It marches no rays: it draws one flat sheet where the grid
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
