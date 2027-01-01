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
// nobody looking: no frame until something happens, or until the clock's next
// minute, when the readout and the sun move on (TICK_LATE_MS past it, so that
// the readout already shows the new minute)
export const TICK_MS = 60000;
export const TICK_LATE_MS = 200;
export const tickIn = (ms) => TICK_MS - (ms % TICK_MS) + TICK_LATE_MS;

// how often a picture nobody is moving is drawn again (ms). wind is what carries
// the clouds, the fog or the rain in it (km/s east, north), or null without any
export function paceMs(wind) {
  if (!wind) return STILL_MS;
  return 1000 / Math.min(WX_FPS, Math.max(1, Math.hypot(wind[0], wind[1]) / WX_STEP_KM));
}

// how the loop runs: "stop" (draw on demand only), "slow" (nobody is looking:
// only the clock's next minute, s.tick ms away) or "run" (a frame every s.pace ms)
export function animPlan(s) {
  if (!s.enabled || s.paused || s.hidden || s.reducedMotion || s.saveData || s.weak) return { mode: "stop", every: 0 };
  if (!s.focused || s.idleMs > IDLE_MS) return { mode: "slow", every: s.tick };
  return { mode: "run", every: s.pace };
}

// the inputs of a result kept from frame to frame, compared value by value
// (no key string built every frame): true when a and b hold the same ones
export const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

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
  const parts = { date: { year: "numeric", month: "2-digit", day: "2-digit" }, long: { year: "numeric", month: "short", day: "numeric" }, time: { hour: "numeric", minute: "2-digit" } };
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("en-US", { timeZone: zone, ...parts[kind] }));
  return formats.get(key);
};

// the calendar date in Bend for a moment, as ms of 00:00 UTC of that date
export function bendDay0(ms, zone = "America/Los_Angeles") {
  const p = Object.fromEntries(fmt(zone, "date").formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
}

// The opening: once a visit the sky runs from the last sunrise to this minute.
// Switched off: the page opens on the light Bend has right now. data-world-sweep="1"
// on the hero (about.html) switches it on
export const SWEEP_MS = 2600;
// a page that took longer than this to come alive is being read: no opening
export const SWEEP_BY_MS = 5000;
// a sweep with frames this slow, three in a row, is cut short
export const SWEEP_SLOW_MS = 90;
export function sweepFrom(now, place = BEND) {
  const day0 = bendDay0(now);
  const rise = sunTimes(day0, place.lat, place.lon).rise;
  return rise <= now ? rise : sunTimes(day0 - 86400000, place.lat, place.lon).rise;
}

// why the opening does not play, or "" when it may. o: what the page knows
export function sweepSkip(o) {
  if (o.off) return "off";
  if (o.pinned) return "pinned";
  if (o.seen) return "seen";
  if (o.paused) return "paused";
  if (o.hidden) return "hidden";
  if (o.touched || o.scrollY > 4 || o.hash) return "reading";
  if (o.sinceLoad > SWEEP_BY_MS) return "late";
  if (o.now - sweepFrom(o.now) < 3600000) return "sunrise";
  return "";
}

// where an eased change of the scene's moment starts: at the sky's present
// time of day, at most half a day from the target, so a jump of years turns the
// sky once and does not spin it
export function easeStart(from, target) {
  const day = 86400000;
  const d = (((from - target) % day) + day) % day;
  return target + (d > day / 2 ? d - day : d);
}

// "Bend 2:14 PM, sun 21° above the horizon"; at night the moon's light too;
// dated for any day but today
export function readout(ms, sky, zone = "America/Los_Angeles", dated = false) {
  const time = (dated ? `${fmt(zone, "long").format(ms)}, ` : "") + fmt(zone, "time").format(ms);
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
