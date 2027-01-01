// The daytime and twilight sky from physics: single scattering of sunlight by
// air molecules (Rayleigh) and aerosol (Mie) in a spherical atmosphere, with
// ozone absorption (Nishita et al. 1993, "Display of the Earth taking into
// account atmospheric scattering"; Bruneton and Neyret 2008, "Precomputed
// atmospheric scattering"). The CPU integrates a small table (view elevation
// by azimuth from the sun) whenever the sun has moved; the sky shader reads it
// and applies the two phase functions per pixel, so the aureole stays sharp.
// The single scattering is the model; on top of it a small isotropic term
// stands for light scattered more than once (Hillaire 2020, "A scalable and
// production ready sky and atmosphere rendering technique", section 5.5),
// without which the horizon turns mustard at low sun and black opposite it
// after sunset. Light bounced off the ground is left out. Units are km. Pure.

import { toward } from "./astro.js";

// The integral runs at seven wavelengths and only the finished light is turned
// into red, green and blue, through the colour response of the eye: the ozone
// band around 600 nm, which keeps the zenith blue after sunset, falls between
// the three wavelengths a plain RGB model would use.
export const NM = [420, 460, 500, 540, 580, 620, 660];
const N = NM.length;
const each = (f) => NM.map((v, i) => f(v, i));

// heights and lengths in km, coefficients per km at sea level. Rayleigh:
// the vertical optical depth of sea-level air (Bodhaine et al. 1999, eq. 30) over
// an 8 km scale height. Aerosol: a
// clear day in central Oregon, optical depth 0.02 at 550 nm above Bend (a third
// of the yearly average in the extinction tables, Green 1992), 1.5 km scale height, by
// wavelength^-1.3, 0.94 of it scattered. Ozone: 300 Dobson units, absorption
// per km at the middle of the layer (cross-sections of Serdyuchenko et al.
// 2014, averaged over 30 nm), 25 km high, 15 km to each side. The ozone
// numbers are those of Bruneton's reference implementation (2017).
// g is the aerosol asymmetry (Cornette and Shanks 1992 phase function).
export function rayleighDepth(nm) {
  const q = (nm / 1000) ** 2;
  return (0.002152 * (1.0455996 - 341.29061 / q - 0.9023085 * q)) / (1 + 0.0027059889 / q - 85.968563 * q);
}
const AOD_550 = 0.02, AEROSOL_H = 1.5, AEROSOL_ALBEDO = 0.94;
export const ATMOS = {
  ground: 6360,
  top: 6460,
  rayleigh: each((nm) => rayleighDepth(nm) / 8),
  rayleighH: 8,
  mieExt: each((nm) => (AOD_550 / AEROSOL_H) * Math.exp(1.1 / AEROSOL_H) * Math.pow(nm / 550, -1.3)),
  mieAlbedo: AEROSOL_ALBEDO,
  mieH: AEROSOL_H,
  g: 0.76,
  ozone: [0.03e-3, 0.196e-3, 0.715e-3, 1.674e-3, 2.467e-3, 2.017e-3, 0.996e-3],
  ozoneMid: 25,
  ozoneHalf: 15,
};
// Bend stands about 1.1 km above sea level
export const OBSERVER_KM = 1.1;

const RAD = Math.PI / 180;
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const rayleighPhase = (mu) => (3 / (16 * Math.PI)) * (1 + mu * mu);
export const miePhase = (mu, g = ATMOS.g) => ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));

// relative densities of air, aerosol and ozone at height h
export function density(h, a = ATMOS) {
  return [Math.exp(-h / a.rayleighH), Math.exp(-h / a.mieH), Math.max(0, 1 - Math.abs(h - a.ozoneMid) / a.ozoneHalf)];
}

// distance from radius r to the top of the atmosphere, going at sin elevation mu
const toTop = (r, mu, a) => -r * mu + Math.sqrt(r * r * (mu * mu - 1) + a.top * a.top);
// the lowest mu that clears the ground from radius r
const horizonMu = (r, a) => -Math.sqrt(Math.max(0, 1 - (a.ground / r) ** 2));

// columns (km at sea-level density) of air, aerosol and ozone from radius r to
// space along mu; steps grow with distance
export function columns(r, mu, steps = 40, a = ATMOS) {
  const len = toTop(r, mu, a);
  const out = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const t0 = len * (i / steps) ** 2, t1 = len * ((i + 1) / steps) ** 2;
    const t = (t0 + t1) / 2;
    const d = density(Math.sqrt(r * r + t * t + 2 * r * t * mu) - a.ground, a);
    for (let k = 0; k < 3; k++) out[k] += d[k] * (t1 - t0);
  }
  return out;
}

// transmittance for a set of columns
export function transmit(c, a = ATMOS) {
  return each((_, k) => Math.exp(-(a.rayleigh[k] * c[0] + a.mieExt[k] * c[1] + a.ozone[k] * c[2])));
}

// from the seven wavelengths to linear sRGB: the CIE 1931 colour matching
// functions (the fit of Wyman, Sloan and Shirley, JCGT 2(2), 2013) weighted by
// sunlight above the atmosphere (ASTM G-173), scaled so that sunlight is white
const SOLAR = [1.687, 2.022, 1.917, 1.851, 1.815, 1.682, 1.556];
const lobe = (x, m, s1, s2) => Math.exp(-0.5 * ((x - m) / (x < m ? s1 : s2)) ** 2);
const cie = (nm) => [
  1.056 * lobe(nm, 599.8, 37.9, 31) + 0.362 * lobe(nm, 442, 16, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
  0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
  1.217 * lobe(nm, 437, 11.8, 36) + 0.681 * lobe(nm, 459, 26, 13.8),
];
const XYZ_TO_RGB = [[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.204, 1.057]];
const TO_RGB = XYZ_TO_RGB.map((row) => {
  const w = each((nm, i) => { const c = cie(nm); return SOLAR[i] * (row[0] * c[0] + row[1] * c[1] + row[2] * c[2]); });
  const sum = w.reduce((x, y) => x + y, 0);
  return w.map((x) => x / sum);
});
export const toRgb = (spec) => TO_RGB.map((row) => row.reduce((sum, w, i) => sum + w * spec[i], 0));

// columns toward the sun by height and sun angle, built once. The angle axis
// runs from each height's own horizon to the zenith, finer near the horizon;
// below the horizon the point is in the earth's shadow.
const NH = 24, NMU = 64;
let lut = null;
function* buildSunLut() {
  const t = new Float64Array(NH * NMU * 3);
  for (let i = 0; i < NH; i++) {
    const r = ATMOS.ground + (ATMOS.top - ATMOS.ground) * (i / (NH - 1)) ** 2;
    const lo = horizonMu(r, ATMOS);
    for (let j = 0; j < NMU; j++) t.set(columns(r, lo + (1 - lo) * (j / (NMU - 1)) ** 2, 24), (i * NMU + j) * 3);
    if (i % 6 === 5) yield;
  }
  lut = t;
}
const drain = (steps) => { while (!steps.next().done); };
function sunLut() {
  if (!lut) drain(buildSunLut());
  return lut;
}
function sunColumns(r, mu, out) {
  const lo = horizonMu(r, ATMOS);
  if (mu < lo) return false;
  const table = sunLut();
  const x = Math.sqrt(Math.max(0, r - ATMOS.ground) / (ATMOS.top - ATMOS.ground)) * (NH - 1);
  const y = Math.sqrt(Math.min(1, (mu - lo) / (1 - lo))) * (NMU - 1);
  const i = Math.min(NH - 2, Math.floor(x)), j = Math.min(NMU - 2, Math.floor(y));
  const fx = Math.min(1, x - i), fy = y - j;
  for (let k = 0; k < 3; k++) {
    const p = (i * NMU + j) * 3 + k, q = p + NMU * 3;
    out[k] = (table[p] * (1 - fy) + table[p + 3] * fy) * (1 - fx) + (table[q] * (1 - fy) + table[q + 3] * fy) * fx;
  }
  return true;
}

// light scattered twice or more that reaches a point at height h with the sun
// at cosine mu (per unit of scattering there): the second order averaged over
// all directions, over 1 - the share the air scatters back again
export function multiple(h, mu) {
  const a = ATMOS;
  const r0 = a.ground + h;
  const second = new Float64Array(N), back = new Float64Array(N), sun = [0, 0, 0];
  const UP = 8, AROUND = 4, STEPS = 12;
  const sx = Math.sqrt(Math.max(0, 1 - mu * mu));
  for (let i = 0; i < UP; i++) {
    const vy = 1 - (2 * (i + 0.5)) / UP;
    const ground = vy < horizonMu(r0, a);
    const len = ground ? -r0 * vy - Math.sqrt(r0 * r0 * (vy * vy - 1) + a.ground * a.ground) : toTop(r0, vy, a);
    for (let j = 0; j < AROUND; j++) {
      // the sky is symmetric about the sun's vertical plane: half a turn does
      const vs = Math.sqrt(1 - vy * vy) * Math.cos((Math.PI * (j + 0.5)) / AROUND) * sx + vy * mu;
      const view = [0, 0, 0];
      for (let n = 0; n < STEPS; n++) {
        const t0 = len * (n / STEPS) ** 2, t1 = len * ((n + 1) / STEPS) ** 2;
        const t = (t0 + t1) / 2, ds = t1 - t0;
        const r = Math.sqrt(r0 * r0 + t * t + 2 * r0 * t * vy);
        const d = density(r - a.ground, a);
        const lit = sunColumns(r, Math.min(1, (r0 * mu + t * vs) / r), sun);
        for (let k = 0; k < N; k++) {
          const sca = a.rayleigh[k] * d[0] + a.mieAlbedo * a.mieExt[k] * d[1];
          const tv = Math.exp(-(a.rayleigh[k] * (view[0] + d[0] * ds / 2) + a.mieExt[k] * (view[1] + d[1] * ds / 2) + a.ozone[k] * (view[2] + d[2] * ds / 2)));
          back[k] += sca * tv * ds;
          if (lit) second[k] += (sca * tv * ds * Math.exp(-(a.rayleigh[k] * sun[0] + a.mieExt[k] * sun[1] + a.ozone[k] * sun[2]))) / (4 * Math.PI);
        }
        for (let k = 0; k < 3; k++) view[k] += d[k] * ds;
      }
    }
  }
  return Array.from(second, (v, k) => v / (UP * AROUND) / (1 - back[k] / (UP * AROUND)));
}

// the same by height (0 to the top, finer low down) and sun cosine (-0.3 to 1,
// finer near the horizon), built once
const MH = 6, MMU = 16, MU_MIN = -0.3;
let msLut = null;
function* buildMsLut() {
  const t = new Float64Array(MH * MMU * N);
  for (let i = 0; i < MH; i++) {
    const hi = (ATMOS.top - ATMOS.ground) * (i / (MH - 1)) ** 2;
    for (let j = 0; j < MMU; j++) {
      t.set(multiple(hi, MU_MIN + (1 - MU_MIN) * (j / (MMU - 1)) ** 2), (i * MMU + j) * N);
      if (j % 8 === 7) yield;
    }
  }
  msLut = t;
}
// prepareSky builds the two lookup tables in short steps (a generator), so a
// page can spread them out while it loads; without it the first bake builds them
export function* prepareSky() {
  if (!lut) yield* buildSunLut();
  if (!msLut) yield* buildMsLut();
}
function multipleAt(h, mu, out) {
  if (!msLut) drain(buildMsLut());
  const x = Math.sqrt(Math.min(1, Math.max(0, h) / (ATMOS.top - ATMOS.ground))) * (MH - 1);
  const y = Math.sqrt(Math.min(1, Math.max(0, (mu - MU_MIN) / (1 - MU_MIN)))) * (MMU - 1);
  const i = Math.min(MH - 2, Math.floor(x)), j = Math.min(MMU - 2, Math.floor(y));
  const fx = x - i, fy = y - j;
  for (let k = 0; k < N; k++) {
    const p = (i * MMU + j) * N + k, q = p + MMU * N;
    out[k] = (msLut[p] * (1 - fy) + msLut[p + N] * fy) * (1 - fx) + (msLut[q] * (1 - fy) + msLut[q + N] * fy) * fx;
  }
}

// in-scattered light along one view ray, before the phase functions: elevation
// and azimuth from the sun in degrees, sun altitude in degrees, sunlight 1
// (white) above the atmosphere, in linear sRGB. The multiply
// scattered part, the same in all directions, is returned apart (multi).
export function inscatter(elev, az, sunAlt, steps = 32) {
  const a = ATMOS;
  const r0 = a.ground + OBSERVER_KM;
  const se = Math.sin(elev * RAD), ss = Math.sin(sunAlt * RAD);
  const vs = Math.cos(elev * RAD) * Math.cos(sunAlt * RAD) * Math.cos(az * RAD) + se * ss;
  const len = toTop(r0, se, a);
  const rayleigh = new Float64Array(N), mie = new Float64Array(N), multi = new Float64Array(N), view = [0, 0, 0], sun = [0, 0, 0], ms = new Float64Array(N);
  for (let i = 0; i < steps; i++) {
    const t0 = len * (i / steps) ** 2, t1 = len * ((i + 1) / steps) ** 2;
    const t = (t0 + t1) / 2, ds = t1 - t0;
    const r = Math.sqrt(r0 * r0 + t * t + 2 * r0 * t * se);
    const d = density(r - a.ground, a);
    const muSun = Math.min(1, (r0 * ss + t * vs) / r);
    const lit = sunColumns(r, muSun, sun);
    multipleAt(r - a.ground, muSun, ms);
    for (let k = 0; k < N; k++) {
      const tv = Math.exp(-(a.rayleigh[k] * (view[0] + d[0] * ds / 2) + a.mieExt[k] * (view[1] + d[1] * ds / 2) + a.ozone[k] * (view[2] + d[2] * ds / 2)));
      multi[k] += (a.rayleigh[k] * d[0] + a.mieAlbedo * a.mieExt[k] * d[1]) * ms[k] * tv * ds;
    }
    for (let k = 0; lit && k < N; k++) {
      const tau = a.rayleigh[k] * (view[0] + d[0] * ds / 2 + sun[0]) + a.mieExt[k] * (view[1] + d[1] * ds / 2 + sun[1]) + a.ozone[k] * (view[2] + d[2] * ds / 2 + sun[2]);
      const T = Math.exp(-tau) * ds;
      rayleigh[k] += a.rayleigh[k] * d[0] * T;
      mie[k] += a.mieAlbedo * a.mieExt[k] * d[1] * T;
    }
    for (let k = 0; k < 3; k++) view[k] += d[k] * ds;
  }
  return { rayleigh: toRgb(rayleigh), mie: toRgb(mie), multi: toRgb(multi) };
}

// cosine of the angle between the view ray and the sun
export const scatterMu = (elev, az, sunAlt) => Math.cos(elev * RAD) * Math.cos(sunAlt * RAD) * Math.cos(az * RAD) + Math.sin(elev * RAD) * Math.sin(sunAlt * RAD);

// linear radiance of one sky direction
export function skyRadiance(elev, az, sunAlt, steps) {
  const s = inscatter(elev, az, sunAlt, steps);
  const mu = scatterMu(elev, az, sunAlt);
  return s.rayleigh.map((v, k) => v * rayleighPhase(mu) + s.mie[k] * miePhase(mu) + s.multi[k]);
}

// the table the shader samples: w azimuths (0 to 180 degrees from the sun) by
// h elevations (row j at 90 * (j / (h - 1))^2 degrees, finer at the horizon),
// RGB floats; the Rayleigh rows first, then the Mie rows
// (all rows in one step: it never pauses)
export const bake = (sunAlt, w, h, steps) => baking(sunAlt, w, h, steps).next().value;
// the same, pausing every `rows` rows (createAtmosphere bakes a few a frame)
export function* baking(sunAlt, w, h, steps, rows = h) {
  const data = new Float32Array(w * h * 2 * 3);
  for (let j = 0; j < h; j++) {
    if (j && j % rows === 0) yield;
    const elev = 90 * (j / (h - 1)) ** 2;
    for (let i = 0; i < w; i++) {
      const az = (180 * i) / (w - 1);
      const s = inscatter(elev, az, sunAlt, steps);
      // the even part rides in the Rayleigh rows, divided by the phase the
      // shader multiplies by (it is smooth, so this interpolates well)
      const phase = rayleighPhase(scatterMu(elev, az, sunAlt));
      data.set(s.rayleigh.map((v, k) => v + s.multi[k] / phase), (j * w + i) * 3);
      data.set(s.mie, ((j + h) * w + i) * 3);
    }
  }
  return { w, h, data, sunAlt };
}

export const toSrgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
// linear radiance to the screen: exposure, soft shoulder, sRGB (skyFS does the
// same). Around a setting sun red and green run into their stops and leave a neon
// yellow that no eye or camera sees: very bright light pales toward white
const PALE = 0.45;
export const display = (L, exposure) => {
  const c = L.map((v) => 1 - Math.exp(-exposure * Math.max(0, v)));
  const k = PALE * Math.min(c[0], c[1]) ** 3, top = Math.max(...c);
  return c.map((v) => toSrgb(v + k * (top - v)));
};

// the exposure that shows radiance L at display luminance y: the eye's (and a
// camera's) adaptation, so the zenith is as bright as the scene's palette asks
// and the physics decides hue and how brightness spreads over the sky
export function exposureFor(L, y) {
  let lo = -3, hi = 9;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (lum(display(L, 10 ** mid)) > y) hi = mid;
    else lo = mid;
  }
  return 10 ** lo;
}

// table size and how far the sun may move before a new bake, by quality tier;
// while the sun is being moved (a time or section change) every tier uses the
// small table, and the full one follows once it has been still for SETTLE_MS
export const SKY_TABLE = { low: { w: 16, h: 24, steps: 20, stepDeg: 0.25 }, full: { w: 32, h: 48, steps: 32, stepDeg: 0.25 } };
export const SETTLE_MS = 250;
// the full table that follows the sun's slow motion is baked this many rows a
// task between frames, the one before it shown meanwhile
export const BAKE_ROWS = 8;
// slow motion is a sun that moved less than this since the last frame; a jump
// (a time or section change) is baked at once, as before
export const DRIFT_DEG = 0.1;
// the eye takes a moment to adapt: the exposure closes in on its goal with this
// time constant (scene frames count for at most 100 ms each)
export const ADAPT_MS = 500;
// the model takes over from the night colours between these sun altitudes
export const NIGHT_ALT = -12, DAY_ALT = -4;
// adaptation stops here (the model has no light left to show below about -12)
export const MAX_EXPOSURE = 3e5;
// how bright the zenith and the low sky look on screen while the eye adapts to
// the falling light, by sun altitude: the blue hour is dim, not black
const TWILIGHT = [[2, 0.26, 0.55], [0, 0.22, 0.5], [-3, 0.13, 0.36], [-6, 0.06, 0.2], [-9, 0.022, 0.09], [-12, 0.008, 0.05]];
export function twilightLevel(alt, i) {
  if (alt >= TWILIGHT[0][0]) return 0;
  let n = 1;
  while (n < TWILIGHT.length - 1 && TWILIGHT[n][0] > alt) n++;
  const a = TWILIGHT[n - 1], b = TWILIGHT[n];
  const t = Math.min(1, (a[0] - alt) / (a[0] - b[0]));
  return Math.exp(Math.log(a[i]) * (1 - t) + Math.log(b[i]) * t);
}
// the page draws light text on a sky whose zenith is dimmer than LIGHT_INK
// (world.js inkFor); the sky it stands on (around 12 degrees up) may then be
// no brighter than BAND, which keeps the large heading readable
// away from the glow right around a low sun, within BAND_AZ degrees of it
export const LIGHT_INK = 0.3, BAND = 0.5, BAND_AZ = 45;
// the sunlight's exposure in the drawn disc
const DISC_GAIN = 30;

// Near sunset the lowest sky is several times brighter than the sky above it.
// The eye adapts to each part of a view by itself, so the rim looks luminous,
// not the brown that one exposure for all of it gives. The rim's exposure is
// raised by up to RIM_LOW at the horizon, gone a few RIM_DEG up, while the sun is low
export const RIM_LOW = 0.7, RIM_DEG = 3.5;
export const rimLow = (alt) => RIM_LOW * (1 - smooth(5, 16, alt));
export const rimGain = (elev, alt) => 1 + rimLow(alt) * Math.exp(-Math.max(0, elev) / RIM_DEG);

// createAtmosphere keeps the last table. apply(L, sun, dusk, duskDir, low, now)
// gives the light of light.js the physical zenith, horizon and haze colours
// and the sky pass's uniforms (L.atm). sun is astro.js { alt, az }; dusk (0 to
// 1) leans the sun toward duskDir, the last section's evening look. now (ms)
// spreads the exposure over the following frames; without it (stills, a pinned
// clock) the result is final at once. busy() tells whether another frame is
// needed to finish. Below NIGHT_ALT the light is returned unchanged and nothing
// is computed.
const altAz = (d) => ({ alt: Math.asin(Math.max(-1, Math.min(1, d[1]))) / RAD, az: Math.atan2(d[0], -d[2]) / RAD });
// a few directions, integrated once per bake, set the exposure and haze
const probe = (t, steps) => {
  const at = (elev, a) => skyRadiance(elev, a, t.sunAlt, steps);
  t.probe = { zenith: at(90, 90), around: [45, 90, 135].map((a) => at(1.5, a)), rim: [45, 90, 180].map((a) => at(0, a)), band: [BAND_AZ, 90, 180].map((a) => at(12, a)) };
  return t;
};
function* rebake(alt, size) {
  const t = yield* baking(alt, size.w, size.h, size.steps, BAKE_ROWS);
  yield;
  return probe(t, size.steps);
}
// later(f, 0): the page's timer. With it, the full table that follows the
// sun's slow drift is baked a few rows a task between frames, and the next
// frame takes it; without it (stills, tests) every table is baked at once
export function createAtmosphere({ later } = {}) {
  let table = null, bakedAt = 0, shown = 0, last = 0, busy = false, next = null, was = null;
  const bakeLater = (alt) => {
    const it = rebake(alt, SKY_TABLE.full), job = (next = { alt, table: null });
    const run = () => {
      if (next !== job) return;
      const s = it.next();
      if (s.done) job.table = s.value;
      else later(run, 0);
    };
    later(run, 0);
  };
  const apply = (L, sun, dusk, duskDir, low, now) => {
    let { alt, az } = sun;
    if (dusk > 0) {
      // along the sky by height and bearing, never over the zenith
      const to = altAz(duskDir);
      alt += (to.alt - alt) * dusk;
      az += ((((to.az - az) % 360) + 540) % 360 - 180) * dusk;
    }
    const dir = toward({ alt, az });
    const w = smooth(NIGHT_ALT, DAY_ALT, alt);
    busy = false;
    if (!(w > 0)) {
      shown = 0;
      return L;
    }
    const live = now !== undefined;
    const drift = Math.abs(alt - was) < DRIFT_DEG;
    was = alt;
    // the sun's own slow motion over a full table: the last table is shown
    // until the next is done (a step is a minute or more of the sun's path)
    const slow = later && live && table && drift && !low && table.w === SKY_TABLE.full.w && now - bakedAt >= SETTLE_MS;
    if (slow && next && next.table) {
      table = next.table;
      bakedAt = now;
      next = null;
    }
    const moved = !table || Math.abs(table.sunAlt - alt) >= SKY_TABLE.full.stepDeg;
    const moving = live && table && now - bakedAt < SETTLE_MS;
    const size = low || (moving && (moved || table.w === SKY_TABLE.low.w)) ? SKY_TABLE.low : SKY_TABLE.full;
    if (slow && moved) {
      if (!next || Math.abs(next.alt - alt) >= SKY_TABLE.full.stepDeg) bakeLater(alt);
    } else if (moved || table.w !== size.w) {
      table = bake(alt, size.w, size.h, size.steps);
      bakedAt = now;
      next = null;
    }
    // the small table is only for the move: come back for the full one
    if (!low && table.w === SKY_TABLE.low.w) busy = true;
    if (!table.probe) probe(table, size.steps);
    const { zenith, around, rim, band } = table.probe;
    // halfway (geometric) between matching the palette's zenith and its
    // horizon (in twilight at least TWILIGHT): neither a dim dome nor a washed-out rim
    const low3 = [0, 1, 2].map((k) => (around[0][k] + around[1][k] + around[2][k]) / 3);
    let goal = Math.min(MAX_EXPOSURE, Math.sqrt(exposureFor(zenith, Math.max(lum(L.zenith), twilightLevel(alt, 1))) * exposureFor(low3, Math.max(lum(L.horizon), twilightLevel(alt, 2)))));
    if (lum(display(zenith, goal)) <= LIGHT_INK) goal = Math.min(goal, ...band.map((v) => exposureFor(v, BAND) / rimGain(12, alt)));
    // never further than a factor of two off, so a jump in time does not glare
    shown = shown > 0 ? Math.min(goal * 2, Math.max(goal / 2, shown)) : goal;
    const gap = Math.log(goal / shown);
    if (!live || Math.abs(gap) < 0.01) shown = goal;
    else {
      shown *= Math.exp(gap * (1 - Math.exp(-Math.min(100, Math.max(0, now - last)) / ADAPT_MS)));
      busy = true;
    }
    last = now;
    const exposure = shown;
    const mean = (v) => [0, 1, 2].map((k) => (v[0][k] + v[1][k] + v[2][k]) / 3);
    const horizon = mean(around.map((v) => display(v, exposure * rimGain(1.5, alt))));
    // haze is the colour of the sky right at the horizon, into which the land
    // fades: about its mean, by the cosine of the angle from the sun as
    // c0 + c1 cos + c2 cos^2, through the three directions looked at
    const air0 = rim.map((v) => display(v, exposure * rimGain(0, alt)));
    const fog = mean(air0);
    const [near, side, far] = air0;
    const c2 = side.map((v, k) => (near[k] - v + (far[k] - v) * Math.SQRT1_2) / (0.5 + Math.SQRT1_2));
    const c1 = side.map((v, k) => c2[k] - (far[k] - v));
    const fogDir = [side.map((v, k) => v - fog[k]), c1, c2].flat().map((v) => v * w);
    const across = Math.max(1e-9, Math.hypot(dir[0], dir[2]));
    const mix = (a, b) => a.map((v, k) => v + (b[k] - v) * w);
    // the disc's colour is what is left of the sunlight after the air
    const air = sunColumns(ATMOS.ground + OBSERVER_KM, dir[1], [0, 0, 0]) ? toRgb(transmit(columns(ATMOS.ground + OBSERVER_KM, dir[1]))) : [0, 0, 0];
    return {
      ...L,
      zenith: mix(L.zenith, display(zenith, exposure)),
      horizon: mix(L.horizon, horizon),
      fog: mix(L.fog, fog),
      fogDir,
      fogSun: [dir[0] / across, dir[2] / across],
      atm: { table, w, exposure, low: rimLow(alt), sunDir: dir, disc: display(air, DISC_GAIN), mieK: 1, tintZ: IDENTITY, tintH: IDENTITY, sunK: L.sunK },
    };
  };
  apply.busy = () => busy;
  return apply;
}

export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// weather and smoke recolour zenith and horizon with linear maps (wx.js dim,
// smoke.js smokeLight). Feeding them the three unit colours gives the same
// maps as column-major 3x3 matrices for the sky table, and the loss of direct
// sun fades the aureole. L is the light before them, apply(L) after.
export function tinted(L, apply) {
  const out = apply(L);
  if (!L.atm) return out;
  const tintZ = [], tintH = [], fogDir = Array(9).fill(0);
  for (let i = 0; i < 3; i++) {
    const e = [0, 0, 0];
    e[i] = 1;
    const p = apply({ ...L, zenith: e, horizon: e, fog: e });
    tintZ.push(...p.zenith);
    tintH.push(...p.horizon);
    for (let j = 0; j < 9; j++) fogDir[j] += p.fog[j % 3] * L.fogDir[j - (j % 3) + i];
  }
  const mieK = L.atm.sunK > 0 ? Math.min(1, out.sunK / L.atm.sunK) : 0;
  // what the haze adds toward the sun is its aureole, which the cloud takes away
  return { ...out, fogDir: fogDir.map((v) => v * mieK), atm: { ...(out.atm || L.atm), tintZ, tintH, mieK } };
}
