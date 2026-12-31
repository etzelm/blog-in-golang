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
    // the contour lines are pale at night: any stronger and they glow on dark ground
    ink: [0.78, 0.84, 0.95], inkK: 0.05, route: [0.32, 0.66, 1], stars: 1, glowCol: [1, 0.5, 0.3],
  },
  dusk: {
    az: 248, alt: 4, sun: [1.15, 0.72, 0.48], sunDisc: [1, 0.6, 0.35], sunK: 1,
    amb: [0.18, 0.16, 0.24], fog: [0.62, 0.52, 0.55], zenith: [0.16, 0.2, 0.42], horizon: [0.9, 0.6, 0.45],
    ink: [0.1, 0.08, 0.1], inkK: 0.18, route: [0.06, 0.4, 0.84], stars: 0, glowCol: [1, 0.5, 0.3],
  },
};

// Sunlight and skylight on the ground by the sun's altitude, from the same
// atmosphere as the sky (sky.js): the direct beam after the air has taken its
// share, and the whole sky summed over the hemisphere, as a camera set for
// midday daylight would show them. One exposure serves both, so their balance
// is physical: long blue shadows at low sun, crisp ones at noon. The exposure
// follows the scene, but not all the way (light^0.15 is left over, light^0.4
// with the sun under 4 degrees), so the evening does get darker. Values are
// on the screen's scale (linear light ^ 1/2.2); the shader adds them as light
// and gives the picture its contrast (shaders.js, uLin). light.test.js derives the
// table again and compares. Rows: altitude, sun, sky.
const DAYLIGHT = [
  [-6, [0.000, 0.000, 0.000], [0.174, 0.224, 0.334]],
  [-4, [0.000, 0.000, 0.000], [0.279, 0.349, 0.507]],
  [-2, [0.000, 0.000, 0.000], [0.400, 0.458, 0.597]],
  [0, [0.990, 0.457, 0.000], [0.441, 0.500, 0.610]],
  [1, [1.311, 0.776, 0.000], [0.406, 0.470, 0.569]],
  [2, [1.440, 0.983, 0.329], [0.382, 0.453, 0.550]],
  [3, [1.495, 1.115, 0.536], [0.368, 0.446, 0.545]],
  [4, [1.522, 1.205, 0.689], [0.359, 0.442, 0.546]],
  [6, [1.473, 1.253, 0.858], [0.333, 0.417, 0.527]],
  [8, [1.432, 1.269, 0.954], [0.318, 0.402, 0.518]],
  [11, [1.383, 1.269, 1.032], [0.304, 0.387, 0.509]],
  [15, [1.331, 1.252, 1.078], [0.292, 0.373, 0.498]],
  [20, [1.278, 1.223, 1.096], [0.281, 0.359, 0.486]],
  [30, [1.198, 1.166, 1.087], [0.265, 0.339, 0.466]],
  [45, [1.118, 1.100, 1.051], [0.248, 0.319, 0.443]],
  [70, [1.049, 1.038, 1.007], [0.234, 0.301, 0.422]],
];
export function daylight(alt) {
  const last = DAYLIGHT.length - 1;
  if (alt <= DAYLIGHT[0][0]) return { sun: [...DAYLIGHT[0][1]], amb: [...DAYLIGHT[0][2]] };
  if (alt >= DAYLIGHT[last][0]) return { sun: [...DAYLIGHT[last][1]], amb: [...DAYLIGHT[last][2]] };
  const i = DAYLIGHT.findIndex((r) => r[0] > alt);
  const [a, b] = [DAYLIGHT[i - 1], DAYLIGHT[i]];
  const t = (alt - a[0]) / (b[0] - a[0]);
  return { sun: lerp3(a[1], b[1], t), amb: lerp3(a[2], b[2], t) };
}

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
// horizon, moonlight on ground and air by the moon's phase and height. dir points at the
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

// moonlight against the full moon's, by the lit fraction of the disc: a half
// moon gives a tenth, not a half, because low light on the moon falls into its
// own shadows (K. Krisciunas and B. E. Schaefer, "A model of the brightness of
// moonlight", PASP 103, 1033, 1991, eq. 20)
export function moonPhaseLight(frac) {
  const phase = (Math.acos(Math.min(1, Math.max(-1, 2 * frac - 1))) * 180) / Math.PI;
  return Math.pow(10, -0.4 * (0.026 * phase + 4e-9 * phase ** 4));
}
// what a high full moon adds to the night sky, as screen values: moonlight is
// sunlight, so the air it lights is blue too. A clear full-moon sky is about 25
// times brighter than a moonless one (same paper), which the picture, like the
// eye, compresses to a deep blue. The levels are our choice
export const MOON_SKY = { zenith: [0.02, 0.045, 0.1], horizon: [0.05, 0.08, 0.14] };

export function resolveSky(sky, duskK = 0, glow = 0) {
  const dayK = sky.dayK;
  const golden = smooth(8, 1, sky.sun.alt) * smooth(-6, -1, sky.sun.alt);
  const dk = Math.max(golden, duskK * dayK);
  // the last section turns the light toward its own low sun: go by that height
  const day = dirFrom(sky.sun.az, Math.max(2, sky.sun.alt));
  const duskDir = dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt);
  const turned = duskK > 0 ? (Math.asin(unit(lerp3(day, duskDir, duskK))[1]) * 180) / Math.PI : 0;
  const light = daylight(duskK > 0 && dayK > 0 ? turned + (Math.min(2, sky.sun.alt) - 2) * (1 - duskK) : sky.sun.alt);
  let p = mixPreset(PRESETS.night, { ...PRESETS.day, ...light }, dayK);
  if (dk > 0) p = mixPreset(p, { ...PRESETS.dusk, ...light }, dk);
  const moonUp = sky.moon.alt > 0;
  // as screen values, like the presets
  const moonK = moonUp ? Math.pow(moonPhaseLight(sky.moon.frac), 1 / 2.2) * smooth(-2, 10, sky.moon.alt) : 0;
  // a third is left without a moon, so the peaks can still be made out
  const nightLight = 0.35 + 0.43 * moonK;
  // twilight outshines the moonlit air until the sun is well down
  const airK = moonK * smooth(-6, -14, sky.sun.alt);
  const air = (v, add) => v.map((c, i) => c + add[i] * airK);
  p.zenith = air(p.zenith, MOON_SKY.zenith);
  p.horizon = air(p.horizon, MOON_SKY.horizon);
  p.fog = air(p.fog, MOON_SKY.horizon);
  p.sun = p.sun.map((c) => c * (dayK + (1 - dayK) * nightLight));
  const lit = dayK + (1 - dayK) * moonK;
  p.sunK = p.sunK * lit;
  // the sky draws only the sun's part as a lobe; the moon is a disc (moon.js)
  const sunShare = lit > 0 ? dayK / lit : 0;
  const night = moonUp ? dirFrom(sky.moon.az, Math.max(8, sky.moon.alt)) : dirFrom(PRESETS.night.az, PRESETS.night.alt);
  let dir = unit(lerp3(night, day, dayK));
  if (duskK > 0) dir = unit(lerp3(dir, duskDir, duskK * dayK));
  const shadowW = [1 - dayK, dayK * (1 - duskK), dayK * duskK];
  // moon: how much of the night's light on the land the moon really gives (light,
  // not screen value)
  return { ...p, dir, glow, shadowW, bake: [night, day, duskDir], sunShare, lin: dayK, moon: 1 - Math.pow(0.35 / nightLight, 2.2) };
}

// the theme toggle animates the light over `ms`
export const THEME_MS = 1100;
export function themeBlend(from, to, elapsed, ms = THEME_MS) {
  const t = Math.min(1, Math.max(0, elapsed / ms));
  const e = t * t * (3 - 2 * t);
  return from + (to - from) * e;
}

// first light at load, before sunrise: swells, then settles. Not in the dead of
// night, when the sun is far below the horizon (sunAlt in degrees)
export function firstLight(sec, sunAlt = 0) {
  if (sec <= 0 || sunAlt <= -12) return 0;
  const up = Math.min(1, sec / 1.2);
  const down = sec < 2.5 ? 1 : Math.max(0, 1 - (sec - 2.5) / 4);
  return 0.9 * up * down * Math.min(1, (sunAlt + 12) / 4);
}
