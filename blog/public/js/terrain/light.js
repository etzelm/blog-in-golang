// Light presets for the world and their interpolation. Pure.
// Directions are unit vectors in world space (x east, y up, z south).

export function dirFrom(azDeg, altDeg) {
  const a = (altDeg * Math.PI) / 180, z = (azDeg * Math.PI) / 180;
  return [Math.cos(a) * Math.sin(z), Math.sin(a), -Math.cos(a) * Math.cos(z)];
}

// day: a clear winter morning, sun low in the south-south-east.
// night: moonlight from the south-west, stars, a faint first-light band.
// dusk: low sun in the west-south-west, used for the last section.
export const PRESETS = {
  day: {
    az: 152, alt: 21, sun: [1.2, 1.14, 1.04], sunDisc: [1, 0.95, 0.85], sunK: 1,
    amb: [0.3, 0.36, 0.46], fog: [0.8, 0.85, 0.9], zenith: [0.27, 0.47, 0.78], horizon: [0.8, 0.86, 0.92],
    ink: [0.08, 0.09, 0.1], inkK: 0.2, route: [0.06, 0.4, 0.84], stars: 0, glowCol: [1, 0.55, 0.35],
  },
  night: {
    az: 205, alt: 33, sun: [0.78, 0.86, 1.06], sunDisc: [0.75, 0.8, 0.9], sunK: 0.35,
    amb: [0.1, 0.12, 0.18], fog: [0.04, 0.05, 0.08], zenith: [0.005, 0.01, 0.028], horizon: [0.05, 0.065, 0.1],
    ink: [0.78, 0.84, 0.95], inkK: 0.16, route: [0.32, 0.66, 1], stars: 1, glowCol: [1, 0.5, 0.3],
  },
  dusk: {
    az: 248, alt: 4, sun: [1.15, 0.72, 0.48], sunDisc: [1, 0.6, 0.35], sunK: 1,
    amb: [0.18, 0.16, 0.24], fog: [0.62, 0.52, 0.55], zenith: [0.16, 0.2, 0.42], horizon: [0.9, 0.6, 0.45],
    ink: [0.1, 0.08, 0.1], inkK: 0.18, route: [0.06, 0.4, 0.84], stars: 0, glowCol: [1, 0.5, 0.3],
  },
};

const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export function mixPreset(a, b, t) {
  const o = {};
  for (const k of Object.keys(a)) o[k] = Array.isArray(a[k]) ? lerp3(a[k], b[k], t) : lerp(a[k], b[k], t);
  return o;
}

// resolve: the light for a theme blend (0 = night, 1 = day), a dusk amount and
// the first-light glow, as uniforms for gl.js
export function resolve(dayK, duskK = 0, glow = 0) {
  let p = mixPreset(PRESETS.night, PRESETS.day, dayK);
  if (duskK > 0) p = mixPreset(p, PRESETS.dusk, duskK * dayK);
  // weights of the baked night, day and dusk shadows
  const shadowW = [1 - dayK, dayK * (1 - duskK), dayK * duskK];
  // sunShare: the part of sunK the sky may draw as the sun's lobe (no moon here)
  return { ...p, dir: dirFrom(p.az, p.alt), glow, shadowW, sunShare: dayK };
}

// resolveSky: the light for the real sky (astro.js skyState) instead of the
// theme: day and night presets by the sun's altitude, warm colours near the
// horizon, moonlight scaled by the moon's phase and height. dir points at the
// sun by day and the moon by night; bake holds the directions the shadows are
// baked for (night = moon, day = sun, dusk = the preset).
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const unit = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
export function resolveSky(sky, duskK = 0, glow = 0) {
  const dayK = sky.dayK;
  const golden = smooth(8, 1, sky.sun.alt) * smooth(-6, -1, sky.sun.alt);
  const dk = Math.max(golden, duskK * dayK);
  let p = mixPreset(PRESETS.night, PRESETS.day, dayK);
  if (dk > 0) p = mixPreset(p, PRESETS.dusk, dk);
  const moonUp = sky.moon.alt > 0;
  const moonK = moonUp ? (0.3 + 0.7 * sky.moon.frac) * smooth(-2, 10, sky.moon.alt) : 0;
  const nightLight = 0.35 + 0.65 * moonK;
  p.sun = p.sun.map((c) => c * (dayK + (1 - dayK) * nightLight));
  const lit = dayK + (1 - dayK) * moonK;
  p.sunK = p.sunK * lit;
  // the sky draws only the sun's part as a lobe; the moon is a disc (moon.js)
  const sunShare = lit > 0 ? dayK / lit : 0;
  const day = dirFrom(sky.sun.az, Math.max(2, sky.sun.alt));
  const night = moonUp ? dirFrom(sky.moon.az, Math.max(8, sky.moon.alt)) : dirFrom(PRESETS.night.az, PRESETS.night.alt);
  const duskDir = dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt);
  let dir = unit(lerp3(night, day, dayK));
  if (duskK > 0) dir = unit(lerp3(dir, duskDir, duskK * dayK));
  const shadowW = [1 - dayK, dayK * (1 - duskK), dayK * duskK];
  return { ...p, dir, glow, shadowW, bake: [night, day, duskDir], sunShare };
}

// the theme toggle animates the light over `ms`
export const THEME_MS = 1100;
export function themeBlend(from, to, elapsed, ms = THEME_MS) {
  const t = Math.min(1, Math.max(0, elapsed / ms));
  const e = t * t * (3 - 2 * t);
  return from + (to - from) * e;
}

// first light at load in the night theme: swells, then settles
export function firstLight(sec) {
  if (sec <= 0) return 0;
  const up = Math.min(1, sec / 1.2);
  const down = sec < 2.5 ? 1 : Math.max(0, 1 - (sec - 2.5) / 4);
  return 0.9 * up * down;
}
