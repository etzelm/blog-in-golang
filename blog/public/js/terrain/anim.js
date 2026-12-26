// Continuous animation for the world: when to draw, what time the scene
// shows, the time readout and the turn of the stars. Pure.

import { BEND, gmst, sunTimes } from "./astro.js";

export const FPS = 30;
export const FPS_PHONE = 20;
export const IDLE_MS = 20000;
export const SLOW_MS = 3000;

// how the loop runs: "stop" (draw on demand only), "slow" (a frame every
// SLOW_MS so the light can move) or "run" (capped frame rate)
export function animPlan(s) {
  if (!s.enabled || s.paused || s.hidden || s.reducedMotion || s.saveData || s.weak) return { mode: "stop", every: 0 };
  if (!s.focused || s.idleMs > IDLE_MS) return { mode: "slow", every: SLOW_MS };
  return { mode: "run", every: 1000 / (s.coarse ? FPS_PHONE : FPS) };
}

// formatters are costly to build: one per zone and kind, kept
const formats = new Map();
const fmt = (zone, kind) => {
  const key = zone + kind;
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("en-US", kind === "date" ? { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" } : { timeZone: zone, hour: "numeric", minute: "2-digit" }));
  return formats.get(key);
};

// the calendar date in Bend for a moment, as ms of 00:00 UTC of that date
export function bendDay0(ms, zone = "America/Los_Angeles") {
  const p = Object.fromEntries(fmt(zone, "date").formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
}

// the moment the scene shows for a time control setting
export const TIME_MODES = ["now", "day", "golden", "night"];
export function sceneMs(mode, now, place = BEND) {
  if (mode === "now") return now;
  const t = sunTimes(bendDay0(now), place.lat, place.lon);
  if (mode === "day") return t.noon;
  if (mode === "golden") return t.set - 20 * 60000;
  return t.noon + 10 * 3600000;
}

// "Bend 2:14 PM, sun 21° above the horizon"; at night the moon's light too
export function readout(ms, sky, zone = "America/Los_Angeles") {
  const time = fmt(zone, "time").format(ms);
  const a = Math.round(sky.sun.alt);
  const sun = a >= 0 ? `sun ${a}° above the horizon` : `sun ${-a}° below the horizon`;
  const moon = sky.state === "night" && sky.moon.alt > 0 ? `, moon ${Math.round(sky.moon.frac * 100)}% lit` : "";
  return `Bend ${time}, ${sun}${moon}`;
}

// a 3x3 rotation (column major, for a uniform mat3) that turns the star field
// with local sidereal time about the celestial pole of the place
export function starRotation(ms, place = BEND) {
  const th = ((gmst(ms) + place.lon) * Math.PI) / 180;
  const la = (place.lat * Math.PI) / 180;
  // pole in render space (x east, y up, z south): north and up by the latitude
  const k = [0, Math.sin(la), -Math.cos(la)];
  const c = Math.cos(th), s = Math.sin(th), v = 1 - c;
  const [x, y, z] = k;
  return new Float32Array([
    c + x * x * v, y * x * v + z * s, z * x * v - y * s,
    x * y * v - z * s, c + y * y * v, z * y * v + x * s,
    x * z * v + y * s, y * z * v - x * s, c + z * z * v,
  ]);
}

// slow drift for clouds and fog, km per second of animation (east, north);
// an art choice, not a measured wind
export const WIND = [0.035, 0.012];

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// strength of the procedural effects for a sky: cloud shadows by day (very
// faint at night); valley fog at night, dawn and dusk, gone once the sun is
// well up
export function effects(sky) {
  return { cloud: 0.15 + 0.75 * sky.dayK, valley: 0.55 * (1 - smooth(2, 18, sky.sun.alt)) };
}

// the angle (degrees) between two unit vectors
export const angle = (a, b) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;
