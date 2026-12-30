// Continuous animation for the world: when to draw, what time the scene
// shows, the time readout and the turn of the stars. Pure.

import { BEND, sunTimes } from "./astro.js";

// A picture in which only the sun, the moon and the stars move: they cross less
// than a pixel in STILL_MS. Weather moves at its real speed, a few pixels a
// second at most: one frame for every WX_STEP_KM the wind carries it, between
// one and WX_FPS a second.
export const STILL_MS = 5000;
export const WX_STEP_KM = 0.005;
export const WX_FPS = 6;
export const IDLE_MS = 20000;
export const SLOW_K = 4;
export const SLOW_MS = 10000;

// how often a picture nobody is moving is drawn again (ms). wind is what carries
// the clouds, the fog or the rain in it (km/s east, north), or null without any
export function paceMs(wind) {
  if (!wind) return STILL_MS;
  return 1000 / Math.min(WX_FPS, Math.max(1, Math.hypot(wind[0], wind[1]) / WX_STEP_KM));
}

// how the loop runs: "stop" (draw on demand only), "slow" (nobody is looking:
// a quarter of the pace) or "run" (a frame every s.pace ms)
export function animPlan(s) {
  if (!s.enabled || s.paused || s.hidden || s.reducedMotion || s.saveData || s.weak) return { mode: "stop", every: 0 };
  if (!s.focused || s.idleMs > IDLE_MS) return { mode: "slow", every: Math.min(SLOW_MS, SLOW_K * s.pace) };
  return { mode: "run", every: s.pace };
}

// The view itself moves: while the visitor scrolls or drags, about 60 frames a
// second whatever the screen's own rate, and half of that for the slow moves
// (the sway of the start, the lean toward the pointer, light and trees easing
// in). due() tells whether a screen refresh now (ms) is worth a frame.
export const HAND_GAP_MS = 9.5;
export const EASE_GAP_MS = 25;
export const due = (now, last, hand) => !(now - last < (hand ? HAND_GAP_MS : EASE_GAP_MS));

// pixels while the view moves: at most MOVE_DPR a CSS pixel; the first frame
// at rest is drawn sharp again. Returns the share of the canvas's own pixels
export const MOVE_DPR = 1.4;
export const moveScale = (dpr) => Math.min(1, MOVE_DPR / dpr);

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

// drift for clouds and fog without a measured wind, km/s (east, north): a light
// west wind, 20 mph aloft
export const WIND = [0.0085, 0.003];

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
