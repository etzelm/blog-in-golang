// Smoke aloft for the world, from the `smoke` field of our /api/weather
// snapshot (NOAA HMS smoke polygons: smoke analysts see from above in
// satellite images, not air quality at the ground). Denser smoke over more
// of the box tints the sky and thickens the distance haze. With no data, or
// no smoke, the sky stays clear and the readout says nothing. Pure.

// haze strength per HMS density (a look, not a measured quantity)
export const WEIGHT = { none: 0, light: 0.3, medium: 0.6, heavy: 0.9 };
// the newest analysis that still counts (smoke is not mapped at night)
export const MAX_SMOKE_MS = 12 * 3600000;
const SKEW_MS = 5 * 60000;
const DENSITIES = ["none", "light", "medium", "heavy"];

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

// validSmoke: the snapshot's smoke field checked, or null
export function validSmoke(raw, serverMs, fixture) {
  if (!isObj(raw) || raw.source !== "hms" || !DENSITIES.includes(raw.density) || !DENSITIES.includes(raw.bend)) return null;
  if (!(typeof raw.coverage === "number" && raw.coverage >= 0 && raw.coverage <= 1)) return null;
  const out = { density: raw.density, bend: raw.bend, coverage: raw.coverage, time: null, stale: raw.stale === true };
  if (raw.density === "none") return out;
  const t = when(raw.time);
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_SMOKE_MS)) return null;
  out.time = new Date(t).toISOString();
  return out;
}

const hhmm = new Map();
function clock(ms, zone) {
  if (!hhmm.has(zone)) hhmm.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }));
  return hhmm.get(zone).format(ms);
}

const CLEAR = { k: 0, line: "" };

// scene state: k (0..1) is the haze strength. opts: { enabled, mode, zone }
export function smokeScene(snap, opts) {
  if (!opts.enabled) return { ...CLEAR, state: "off" };
  if (opts.mode && opts.mode !== "now") return { ...CLEAR, state: "moment" };
  const s = snap && snap.smoke;
  if (!s) return { ...CLEAR, state: "missing" };
  if (s.density === "none") return { ...CLEAR, state: "none" };
  const k = WEIGHT[s.density] * (0.5 + 0.5 * s.coverage);
  return { k, state: s.density, line: `smoke aloft: ${s.density} (NOAA HMS, ${clock(Date.parse(s.time), opts.zone || "America/Los_Angeles")})${s.stale ? " (stale)" : ""}` };
}

const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
// toward a darker warm brown of the same hue family: smoke dims, dulls and
// browns the sky without lighting up a night sky
const toward = (v, k) => {
  const m = lum(v) * (1 - 0.3 * k);
  const t = [m * 1.06, m * 0.94, m * 0.76];
  return v.map((x, i) => x + (t[i] - x) * k);
};

const SMOKY_SUN = [1, 0.45, 0.16];

// The sky under smoke. Its light, the glow around the sun most of all, is
// sunlight the smoke scatters toward the eye, and that light has crossed the
// smoke on the sun's slant path, which takes blue first. Smoke scatters more
// toward blue than clean haze (Angstrom exponent about 1.8 against sky.js's
// 1.3). Against red each colour keeps
// (nm / 610)^-0.5 exp(-(tau - tau red)), tau = AOD m (nm / 550)^-1.8, m = 1 /
// sin of the sun's height. The optical depth at 550 nm is SMOKE_AOD k: medium
// smoke over the whole box then stands near 0.9, what Bend's 5 mile sight on
// 10 September 2024 gives through a smoke layer 2.5 km deep (our estimate)
export const SMOKE_AOD = 1.5;
const NM = [610, 550, 450];
export function smokeTint(k, sinAlt) {
  const tau = NM.map((nm) => (SMOKE_AOD * k * (nm / 550) ** -1.8) / Math.max(0.1, sinAlt));
  return NM.map((nm, i) => Math.min(1, (nm / 610) ** -0.5 * Math.exp(tau[0] - tau[i])));
}

// light under smoke: duller, warmer sky and fog, a weaker and redder sun,
// fewer stars; unchanged when k is 0
export function smokeLight(L, k) {
  if (!(k > 0)) return L;
  const sun = (v) => v.map((x, i) => x * (1 - 0.35 * k) * [1, 0.94, 0.82][i]);
  // the sun's disc goes orange: a white dot looked like a hole in the sky. The
  // sky shader adds it to the sky behind it. Its light crosses more smoke the
  // lower it stands (1 / sin of its height): a low sun is orange under medium
  // smoke, a high one under light smoke nearly white
  const sunK = L.sunK * (1 - 0.5 * k), sky = toward(L.horizon, k);
  const w = L.atm && Math.min(1, k / (1.5 * Math.max(0.1, L.atm.sunDir[1])));
  const atm = L.atm && { atm: { ...L.atm, ...(sunK > 0.05 && { disc: L.atm.disc.map((x, i) => x + ((SMOKY_SUN[i] - sky[i]) / sunK - x) * w) }), smokeTint: smokeTint(k, L.atm.sunDir[1]) } };
  return { ...L, smoke: k, ...atm, ...(L.sunOpen && { sunOpen: sun(L.sunOpen) }), zenith: toward(L.zenith, k * 0.7), horizon: toward(L.horizon, k), fog: toward(L.fog, k), sun: sun(L.sun), sunK, stars: L.stars * (1 - 0.8 * k) };
}

// distance haze under smoke: it starts nearer and grows faster
export function smokeFog(fogK, k) {
  if (!(k > 0)) return fogK;
  return [fogK[0] * (1 - 0.45 * k), fogK[1] * (1 + 1.6 * k)];
}

// how far an eye sees (km) where a station reported visKm: 10 miles is as far
// as an automatic station counts, so from there on it says nothing
export const sightKm = (visKm) => (visKm > 0 && visKm < 16 ? visKm : Infinity);

// the haze that leaves 5 percent of the contrast at that distance, which is how
// a station measures sight (WMO: 2.996 / km); the shader takes 0.85 of it
export const sightFog = (km) => [0, 2.996 / 0.85 / km];

// under mapped smoke the station's "10 miles or more" is not a clear day: 30
// miles is assumed, so that far mountains are pale shapes
export const SMOKY_KM = 48;
