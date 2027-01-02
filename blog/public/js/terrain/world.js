// The home page world: a fixed full-viewport terrain the résumé scrolls over.
// Loaded with a dynamic import after first paint; static section images stay
// until the first frame is drawn.

import { decoding, heightAt, parsePeaks, ranged } from "./format.js";
import { buildMesh } from "./mesh.js";
import { perspective, lookAt, multiply, invert, project } from "./mat.js";
import { decide, readEnv, pixelRatio, HARD_FRAME_MS } from "./caps.js";
import { sectionShots, climbShot, cameraAt, mixShot, underClouds, toWorld, orbit, EXAG } from "./shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints, profile, span, timeline, thin } from "./route.js";
import { resolve, resolveSky, themeBlend, firstLight, dirFrom, PRESETS } from "./light.js";
import { skyState, BEND } from "./astro.js";
import { createAtmosphere, prepareSky, tinted } from "./sky.js";
import { moonLight } from "./moon.js";
import { animPlan, paceMs, tickIn, same, due, moveScale, readout, effects, angle, WIND, SWEEP_MS, SWEEP_SLOW_MS, sweepFrom, sweepSkip, easeStart } from "./anim.js";
import { readings, renderReadings, fitReadings, pressReading, snowLineM } from "./readings.js";
import { decodeStars, starFrame, skyLimits, visibleCount } from "./stars.js";
import { planetsAt, planetData, planetsUp } from "./planets.js";
import { decodeWater, lakeMesh, riverMesh, banksMesh, banksAt } from "./water.js";
import { decodeMilkyWay, galacticFrame, mwStrength } from "./milkyway.js";
import { decodeLamps, lampPoints, lampSteps, glowSources, glowProfile, glowTowns, lampsOn, glowOn } from "./lights.js";
import { season, landMatches } from "./shaders.js";
import { occluded, worldPoint } from "./labels.js";
import { solve, priorityOf, covered } from "./labelsolve.js";
import { probe, prepare, createRenderer, rendererName } from "./gl.js";
import { TIERS, FLOOR, budgetMs, initialTier, tierFromProbe, adapt, SAMPLE_EVERY, SLOW_MS, CHOICES, choiceTier, readSession, writeSession, readChoice, longTaskStep } from "./tiers.js";
import { tierFor, uploadPlan, glParams, matches as detailMatches, rect as detailRect } from "./detail.js";
import { satBox, satOver } from "./sat.js";
import { createFeed } from "./cloudfeed.js";
import { ago, scene as wxScene, dim as wxDim, overDeck, toKm, texGeo, curtains, validSnapshot } from "./wx.js";
import { snowScene, snowGeo, validSnow, CREST_LON as SHADOW_LON } from "./snow.js";
import { smokeScene, smokeLight, smokeFog, validSmoke, sightFog, sightKm, SMOKY_KM } from "./smoke.js";
import { fireScene, validFires } from "./fires.js";
import { inversionScene, validInversion, clearAbove, CREST_LON } from "./inversion.js";
import { createForest, TILE_KM } from "./trees.js";
import { decodeRoads, cut, roadData, createTown, streetLights, ROAD_FLOATS } from "./town.js";
import { waterScene, riverAttr, lakeState, iceLine, snowAt, validFlow, validTemps } from "./flow.js";
import { auroraScene, auroraLight, auroraState, validAurora } from "./aurora.js";
import { createOrbit, drag, pan, zoomBy, step, reset, key, lonLat, heading, hud } from "./interact.js";

export const SNOW_KM = 2.25;
export const TAKEOVER_MS = 600;
const WARM = 3;
const PROBE_FRAMES = 10;
// the longest wait for the later layers' programs before their data is loaded
// all the same
const BUILD_MS = 8000;
// the canvas never draws more pixels than a 4K screen at 1x (fill rate on
// big high-density screens)
const MAX_PIXELS = 3840 * 2160;
// what peak labels must stay clear of; in explore the panels are gone
// the controls one by one: their box spans the screen on phones and tablets
const CONTROLS = ".world-ui .btn, .world-hud, .world-time, .world-wx, .world-now, .world-past";
const KEEP_OUT = `.site-header, .hero-title, .hero-text, .terrain-readout, ${CONTROLS}, main > .section, .vista-caption`;
const KEEP_OUT_EXPLORE = `.site-header, ${CONTROLS}`;
const NO_SIZE = { w: 0, h: 0, cw: 0, ch: 0 };
// re-bake shadows once the sun or moon has moved this far (degrees), and not
// more often than every BAKE_MS
const BAKE_DEG = 1.5;
const BAKE_MS = 250;
const TIME_EASE_MS = 1500;
// the opening plays only where a frame takes at most this long (GPU included),
// and gives way to the visitor this fast
const SWEEP_FRAME_MS = 8;
const SETTLE_MS = 250;
// how long the camera takes to a recorded day's place
const VIEW_MS = 1400;
// the lights and the smoke of a recorded day move slowly: this often is smooth
const RECORD_MS = 250;
// and the camera takes this long to come down under clouds, or back up
const SKY_EASE_MS = 2500;
// a scroll or a turn of the wheel counts as a move this long; the picture is
// drawn sharp this long after the last frame of a move
const HAND_MS = 250;
const REST_MS = 120;
// how often the sky's colour behind the name is looked for once asked for
const READ_MS = 20;
// how slowly the view follows the pointer
const LEAN_MS = 200;
// live weather: fetched from our own origin (the server caches upstream);
// refreshed this often while the page is visible
export const WX_REFRESH_MS = 5 * 60000;
// a weather request that has not answered by then is abandoned (the last good
// copy stays until it ages out); terrain assets get longer
export const WX_TIMEOUT_MS = 10000;
// the still stays on top this long at most while the first weather is on its way,
// so that it gives way once, to the sky of the hour
export const SKY_WAIT_MS = 2000;
// how long the still takes to fade (site.css)
const STILL_FADE_MS = 500;
// how long what arrives late takes to show (site.css, world-was)
export const SOFT_MS = 900;
export // long work on the main thread gives the page room after this long
const STEP_MS = 5;
const ASSET_TIMEOUT_MS = 30000;
const WX_UNAVAILABLE = { v: 1, status: "unavailable", now: "" };
// the camera's slow sway runs through the intro, then holds, so animated
// frames that only move the light leave the page layout alone
const SWAY_S = 7;
// terrain-freeze without a time pins one: Bend at night for the dark theme,
// at midday for the light theme (the 2026 winter solstice)
export const FREEZE_TIMES = { dark: "2026-12-22T06:00:00Z", light: "2026-12-21T20:03:00Z" };
// space the hero framing keeps above the summits besides the label height:
// leader, the solver gap and its hysteresis margin, and a little air
const LABEL_ROOM = 14 + 8 + 6 + 12;
// Mount Bachelor and North Sister in the hero's stills, wide and narrow (share of
// the picture's width and height)
const STILL_PEAKS = [[[0.155, 0.707], [0.8, 0.703]], [[0.09, 0.862], [0.86, 0.861]]];
// glide: what lays the still over the scene, those two summits on their places in
// it. box: the still on the screen, which it covers; size: of the picture itself;
// a, b: where the scene draws the summits. "" where that would be no small move
export function glide(box, size, a, b) {
  const k = Math.max(box.width / size.w, box.height / size.h);
  const [p, q] = STILL_PEAKS[size.w < size.h ? 1 : 0].map(([x, y]) => [box.width / 2 + (x - 0.5) * size.w * k, box.height / 2 + (y - 0.5) * size.h * k]);
  const s = (b.x - a.x) / (q[0] - p[0]), x = a.x - box.left - s * p[0], y = (a.y + b.y) / 2 - box.top - (s * (p[1] + q[1])) / 2;
  return s > 0.7 && s < 1.5 && Math.abs(y) < box.height / 3 ? `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(4)})` : "";
}
// what a phone keeps open for the summits above its controls (px)
const PEAK_PX = 40;
// a peak's ring this close to a card (px) would be cut in half by it
const DOT_ROOM = 8;

// software rasterisers draw the scene on the CPU; they get the stills
export const isSoftwareGL = (name) => /swiftshader|llvmpipe|softpipe|software/i.test(name);

export const themeK = (doc) => (doc.documentElement.dataset.theme === "light" ? 1 : 0);

// how far to move a label centred on x so it stays margin px inside from..w;
// where it does not fit there, inside 0..w
export const clampShift = (x, half, w, margin, from = 0) => Math.max(0, margin + half - x + (w - from < 2 * (half + margin) ? 0 : from)) - Math.max(0, x + half - (w - margin));

// how far off a lookout's camera looks (km), see turnTo
const STAND_KM = 0.2;

// how smoke leans: the wind's direction, all the way over from 6 m/s (km/s in)
export const smokeWind = (w) => {
  const v = w ? Math.hypot(w[0], w[1]) : 0;
  return v > 0 ? [(w[0] / v) * Math.min(1, v / 0.006), (w[1] / v) * Math.min(1, v / 0.006)] : [0, 0];
};

// ink for text drawn straight on the sky: dark on a bright zenith
export const inkFor = (z) => (0.2126 * z[0] + 0.7152 * z[1] + 0.0722 * z[2] > 0.3 ? "dark" : "light");
// The zenith says little about the sky behind the name on a tall screen: once
// the colour drawn there is known, it decides. Light ink reads better on the
// middle blues and greys, down to a contrast of 3.8 (large text needs 3)
const INKS = { light: [243, 245, 249] };
const light = (rgb) => rgb.reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v > 10 ? ((v / 255 + 0.055) / 1.055) ** 2.4 : v / 3294.6), 0);
export function readableInk(sky) {
  return (light(INKS.light) + 0.05) / (light(sky) + 0.05) >= 3.8 ? "light" : "dark";
}

// the visitor's choice to pause the animation, remembered across visits
export function pausedPref(win) {
  try {
    return win.localStorage.getItem("terrain-anim") === "paused";
  } catch (e) {
    return false;
  }
}

// the opening plays once a visit (a browser session)
export function sweepSeen(win, mark) {
  try {
    if (mark) win.sessionStorage.setItem("terrain-opening", "1");
    return win.sessionStorage.getItem("terrain-opening") === "1";
  } catch (e) {
    return true;
  }
}

// e2e only: localStorage "terrain-frame-ms" = a number of milliseconds
// replaces each probe frame's measured time, so tests can drive the slow-frame
// path without depending on how fast the host renders; 0 when unset or invalid
export function frameMsOf(win) {
  try {
    const v = Number(win.localStorage.getItem("terrain-frame-ms"));
    return v > 0 && v < Infinity ? v : 0;
  } catch (e) {
    return 0;
  }
}

export function freezeOf(win) {
  try {
    const raw = win.localStorage.getItem("terrain-freeze");
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// anchorsFrom: one anchor per [data-shot] section and per [data-waypoint]
// element, at the document y where its shot should be fully in place
export function anchorsFrom(items, shots, climb, vh) {
  const out = [];
  for (const it of items) {
    const shot = it.waypoint !== undefined ? climb[it.waypoint] : shots[it.shot];
    if (!shot) continue;
    out.push({ y: it.top + Math.min(it.height, vh) * (it.shot === "hero" ? 0 : 0.35), shot });
  }
  return out.sort((a, b) => a.y - b.y);
}

// overGaps: between two sections the page shows nothing but the picture, and the
// camera is on its way from one shot to the next. Where that spot (gaps: document
// y) lies in a cloud, keep gives it a shot of its own
export function overGaps(anchors, gaps, keep) {
  const more = gaps.map((y) => ({ y, was: cameraAt(anchors, y) })).map(({ y, was }) => ({ y, was, shot: keep(was), gap: true })).filter((g) => g.shot !== g.was);
  return more.length ? [...anchors, ...more].sort((a, b) => a.y - b.y) : anchors;
}

// how far (px) to move the picture down so the highest summit stands room px
// clear of the hero panel, or up (negative) where it would sit lower than
// SKYLINE of the height with open sky above it (tall screens); never closer
// than floor px to the bottom edge. weight blends it out as the page scrolls
// away from the hero shot
const SKYLINE = 0.7;
export function frameDrop(top, panelBottom, h, room, floor, weight) {
  if (!(weight > 0) || top === null || panelBottom === null) return 0;
  const clear = panelBottom + room;
  const want = Math.min(h - floor, Math.max(clear, Math.min(top, Math.max(clear, h * SKYLINE))));
  return (want - top) * weight;
}

// the eye stays at least this far above the ground
const CLEAR_KM = 0.08;

// compose: camera + matrices for one frame. The look point sits right of
// centre on wide screens, where the panels leave the terrain open.
export function compose(shot, size, o = {}) {
  const exag = EXAG;
  const aspect = size.w / Math.max(1, size.h);
  const wide = size.w >= 1000;
  const p = [o.panX || 0, o.panN || 0, 0];
  const base = { eye: [shot.eye[0] + p[0], shot.eye[1] + p[1], shot.eye[2]], look: [shot.look[0] + p[0], shot.look[1] + p[1], shot.look[2]] };
  const eyeR = orbit(base.eye, base.look, (o.yaw || 0) + (o.px || 0) * 0.035 + Math.sin((o.time || 0) * 0.06) * 0.01, (o.pitch || 0) + (o.py || 0) * 0.012, o.zoom || 1);
  // never inside a hill: at least CLEAR_KM above the ground under the eye
  const g = o.ground ? o.ground(eyeR[0], eyeR[1]) : null;
  if (g !== null) eyeR[2] = Math.max(eyeR[2], g / 1000 + CLEAR_KM);
  const eye = toWorld(eyeR, exag);
  let look = base.look;
  let fovY = (shot.fov * Math.PI) / 180 / Math.max(1, Math.min(1.35, 1.6 / aspect));
  if (aspect < 0.9) {
    // portrait phones: keep a usable horizontal angle and, for shots that
    // carry phoneLift, aim higher so the skyline sits under the text
    const hf = ((shot.hfovPhone || 46) * Math.PI) / 180;
    fovY = Math.min(1.3, 2 * Math.atan(Math.tan(hf / 2) / aspect));
    if (shot.phoneLift) {
      const d = Math.hypot(look[0] - base.eye[0], look[1] - base.eye[1]);
      look = [look[0], look[1], look[2] + d * shot.phoneLift];
    }
  }
  const target = toWorld(look, exag);
  const proj = perspective(fovY, aspect, 0.05, 220, -(o.drop || 0) / Math.max(1, size.h), wide && !o.free && !shot.center ? 0.22 : 0);
  const view = lookAt(eye, target);
  const mvp = multiply(proj, view);
  return { eye, target, exag, mvp, inv: invert(mvp), fovY, eyeR };
}

// The last argument is what fx.js does for the scene, from outside its frame:
// rest() is called when the browser keeps the page for the back button, after
// this scene has let go of everything, and longTasks() reports a busy main
// thread. load() fetches the time machine, into this same frame
export async function start(root, win = window, { rest, longTasks, load = (u) => import(u) } = {}) {
  const doc = root.ownerDocument;
  const host = doc.querySelector(".world");
  // every listener of this scene, so that stop() takes all of them back
  const offs = [];
  const on = (target, type, fn, o) => { target.addEventListener(type, fn, o); offs.push(() => target.removeEventListener(type, fn, o)); };
  const canvas = doc.createElement("canvas");
  canvas.className = "world-canvas";
  canvas.setAttribute("aria-hidden", "true");
  let ctx = null;
  const env = readEnv(win, () => (ctx = probe(canvas)));
  let choice = decide(env);
  if (choice.mode === "gl1" || (choice.mode === "gl2" && !ctx.vtf)) choice = { mode: "static", reason: "no-webgl2" };
  // e2e pins the scene with terrain-freeze and runs on software GL in CI
  else if (choice.mode === "gl2" && !freezeOf(win) && isSoftwareGL(rendererName(ctx.gl))) choice = { mode: "static", reason: "software-gl" };
  // state on the hero (tests) and on <html> (CSS for the world layer)
  const set = (k, v) => { root.dataset[k] = v; doc.documentElement.dataset[k] = v; };
  set("worldReason", choice.reason);
  // quality tier: the visitor's choice, else this session's measured tier,
  // else a start from hints that the probe then corrects
  const quality = readChoice(win);
  const sess = readSession(win);
  const forced = choiceTier(quality);
  const t0 = forced ? { tier: forced, reason: "choice-" + quality } : sess ? { tier: sess.tier, reason: "session" } : initialTier({ ...env, width: win.innerWidth });
  if (choice.mode !== "static" && t0.tier === 0) choice = { mode: "static", reason: "tier-0" };
  if (choice.mode === "static") {
    set("world", "static");
    return null;
  }
  set("worldTier", String(t0.tier));
  set("worldTierReason", t0.reason);
  const small = env.coarse || win.innerWidth < 760 || TIERS[t0.tier].grids === "small";
  // a wider route ribbon on the small grids
  const ROUTE_W = small ? 0.035 : 0.022;
  const perf = win.performance;
  // stop() clears these: a page kept for the back button keeps its timers too,
  // and one that waits holds on to all it would go on with, the whole scene
  const waits = new Set();
  const later = (f, ms) => {
    const wait = {};
    waits.add(wait);
    wait.id = win.setTimeout(() => { waits.delete(wait); f(); }, ms);
  };
  const pause = (ms = 0) => new Promise((r) => later(r, ms));
  // an asset that fails (HTTP error, timeout, offline) rejects; before the
  // world is live that leaves the still, after it only that layer is missing
  const timeout = (ms) => (win.AbortSignal && win.AbortSignal.timeout ? win.AbortSignal.timeout(ms) : undefined);
  // stop() calls off what is still on its way (a download holds the scene too)
  const gone = win.AbortSignal && win.AbortSignal.any ? new win.AbortController() : null;
  const until = (ms) => (gone ? win.AbortSignal.any([gone.signal, timeout(ms)]) : timeout(ms));
  const get = (u, kind) => win.fetch(u, { priority: "low", signal: until(ASSET_TIMEOUT_MS) }).then((r) => {
    if (r.ok === false) throw new Error("HTTP " + r.status);
    return kind === "json" ? r.json() : r.arrayBuffer();
  });
  // a file read piece by piece (format.js ranged); a server that sends all of it at
  // once is fine too
  const pieces = (u) => ranged((from, to) => win.fetch(u, { priority: "low", headers: { Range: `bytes=${from}-${to - 1}` }, signal: until(ASSET_TIMEOUT_MS) }).then(async (r) => {
    if (r.ok === false) throw new Error("HTTP " + r.status);
    return { buf: await r.arrayBuffer(), at: r.status === 206 ? from : 0 };
  }));
  const gl = ctx.gl;
  const prep = prepare(gl);
  const [wideBuf, peaksDoc] = await Promise.all([get(small ? root.dataset.worldWideSmall : root.dataset.worldWide), get(root.dataset.worldPeaks, "json")]);
  const peaks = parsePeaks(peaksDoc);
  // a row of ground chunks at a time, with room for the page in between
  // steps runs a generator, with a pause whenever ms are used up: on a slow page
  // every pause can cost a whole frame
  const steps = async (it, ms = STEP_MS) => {
    let from = perf.now();
    let s = it.next();
    for (; !s.done; s = it.next()) {
      if (perf.now() - from < ms) continue;
      await pause();
      from = perf.now();
    }
    return s.value;
  };
  const wideT = await steps(decoding(wideBuf));
  await pause();
  const build = (t) => steps(buildMesh(t), 0);
  const wideMesh = await build(wideT);
  // the sky's lookup tables, in short steps
  for (const _ of prepareSky()) await pause();
  while (!prep.ready()) await pause(16);
  const renderer = createRenderer(gl, prep.finish());
  renderer.setGrid("wide", wideT, wideMesh, EXAG);
  // the GPU could not hold the base scene: the still, with the reason
  if (renderer.oom()) {
    renderer.dispose();
    set("world", "static");
    set("worldReason", "gpu-oom");
    return null;
  }
  // the grid of the mountains and the one around Bend, once they are in
  let coreT = null, townGround = null;
  const hAt = (x, n) => (coreT && heightAt(coreT, x, n)) || (townGround && heightAt(townGround, x, n)) || heightAt(wideT, x, n);

  // the route and its waypoints
  const wpEls = [...doc.querySelectorAll("[data-waypoint]")];
  const p3 = drape(catmull(ROUTE_PTS, 0.08), hAt);
  // each stop stands at its start date (resume.json "Month YYYY - Month
  // YYYY"); a job with roles inside stands where its newest role does, so the
  // climb goes up through them in order
  const today = new Date((win.Date || Date).now());
  const dateOf = (el) => {
    const d = el.querySelector(".tl-dates, .tl-sub-dates");
    return d && span(d.textContent, today.getFullYear() + today.getMonth() / 12);
  };
  const spans = wpEls.map((el) => {
    const subs = [...el.querySelectorAll("[data-waypoint]")].map(dateOf).filter(Boolean);
    return subs.length ? { from: Math.max(...subs.map((s) => s.from)), to: Math.max(...subs.map((s) => s.to)) } : dateOf(el);
  });
  const line = timeline(spans.reverse());
  const wps = waypoints(p3, line.ks);
  // the strip's years: each job's start year where it began, the last year at
  // the summit
  const years = line.at ? wpEls.filter((el) => el.classList.contains("tl-item")).map(dateOf).filter(Boolean).map((s) => ({ k: line.at(s.from), text: String(Math.floor(s.from)) })) : [];
  if (years.length) years.push({ k: 1, text: String(Math.floor(line.end)) });
  years.sort((a, b) => a.k - b.k);
  const yearPts = waypoints(p3, years.map((y) => y.k));
  renderer.setRoute(ribbon(p3, ROUTE_W));
  const shots = sectionShots(peaks);
  const summits = peaks.filter((p) => p.kind !== "place").map((p) => [p.x / 1000, p.y / 1000, p.elevM / 1000]);
  const climb = wps.map((w, i) => climbShot(w, i));
  // waypoint markers and profile marks, built from the job text on the page
  // (title and dates from resume.json); route index 0 is the oldest entry
  const N = wpEls.length;
  const wpList = doc.querySelector(".world-wps");
  // what this scene adds to the page, for release()
  const drawn = [];
  const markerEls = wpEls.map((el, p) => {
    const i = N - 1 - p;
    const title = el.querySelector(".tl-title, h4");
    const dates = el.querySelector(".tl-dates, .tl-sub-dates");
    const li = doc.createElement("li");
    li.className = "wp";
    li.dataset.wpMarker = String(i);
    const a = doc.createElement("a");
    a.href = "#" + el.id;
    a.tabIndex = -1;
    a.innerHTML = '<span class="wp-dot"></span><span class="wp-label"></span>';
    a.querySelector(".wp-label").textContent = (title ? title.textContent.trim() : "") + (dates ? " · " + dates.textContent.trim() : "");
    li.appendChild(a);
    if (wpList) wpList.appendChild(li);
    drawn.push(li);
    return li;
  });
  const nameEl = root.querySelector("#hero-name");
  const strip = doc.querySelector("[data-route-profile]");
  // drawn at the width it has: stretched to it, years and dots are squeezed on
  // a phone
  let stripW = 0;
  const layStrip = () => {
    const w = (strip && strip.clientWidth) || 600;
    if (!strip || w === stripW) return;
    stripW = w;
    const pr = profile(p3, wps.concat(yearPts), w, 64, 8);
    strip.setAttribute("viewBox", `0 0 ${w} 64`);
    strip.querySelector("path").setAttribute("d", pr.d);
    strip.querySelectorAll("[data-mark]").forEach((g) => {
      const pt = pr.points[Number(g.getAttribute("data-mark"))];
      g.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
    });
    // years closer than a label (four 10 px digits, about 25 px) and a gap:
    // fewer of them (a phone shows every other one or so)
    const at = pr.points.slice(wps.length);
    const shown = new Set(thin(at.map((pt) => pt.x), 32));
    strip.querySelectorAll("[data-year]").forEach((tx, i) => {
      tx.setAttribute("x", at[i].x.toFixed(1));
      tx.setAttribute("y", (at[i].y - 8).toFixed(1));
      tx.setAttribute("visibility", shown.has(i) ? "visible" : "hidden");
    });
  };
  if (strip) {
    const ns = "http://www.w3.org/2000/svg";
    wpEls.forEach((el, p) => {
      const i = N - 1 - p;
      const g = doc.createElementNS(ns, "g");
      g.setAttribute("data-mark", String(i));
      const c = doc.createElementNS(ns, "circle");
      c.setAttribute("r", "3");
      g.appendChild(c);
      strip.appendChild(g);
      drawn.push(g);
    });
    years.forEach((y) => {
      const tx = doc.createElementNS(ns, "text");
      tx.setAttribute("data-year", y.text);
      tx.textContent = y.text;
      strip.appendChild(tx);
      drawn.push(tx);
    });
    layStrip();
  }
  host.insertBefore(canvas, host.firstChild);

  const heroCard = doc.querySelector(".hero-text");
  const uiEl = doc.querySelector(".world-ui");
  const peakEls = new Map();
  doc.querySelectorAll("[data-peak]").forEach((el) => peakEls.set(el.dataset.peak, el));
  const freeze = freezeOf(win);
  const fakeFrameMs = frameMsOf(win);
  // the wall clock: the real time, or the fixed time a test pins with
  // terrain-freeze {"time": ISO}
  const frozenAt = freeze && !freeze.animate ? Date.parse(freeze.time || FREEZE_TIMES[themeK(doc) ? "light" : "dark"]) : 0;
  const wallNow = () => (freeze && !freeze.animate ? frozenAt : (win.Date || Date).now());
  const fine = !!(win.matchMedia && win.matchMedia("(pointer: fine)").matches);
  const st = { w: 0, h: 0, dpr: 1, anchors: [], items: [], gaps: [], shots, climb, before: null, skyAt: -1e9, placed: JSON.stringify([shots, climb, []]), lowSky: null, y: 0, px: 0, py: 0, tx: 0, ty: 0, t0: 0, dirty: true, raf: 0, probe: [], lost: false, visible: true,
    day: themeK(doc), dayFrom: themeK(doc), dayTo: themeK(doc), themeAt: -1e9, orbit: createOrbit(), mode: "story", base: null, last: "", homeUntil: 0, prevNow: 0, hud: "", labelSize: new Map(), labels: null,
    // animation: real sun and moon, effects and the loop budget (data-world-animate="0" turns all of it off)
    anim: root.dataset.worldAnimate !== "0", paused: pausedPref(win), focused: !doc.hasFocus || doc.hasFocus(), lastInput: 0, trip: null, view: null, viewFrom: null, viewAt: 0, shown: null, touched: false, timeFrom: 0, timeAt: -1e9, timeEase: TIME_EASE_MS, sweep: "", sweepSlow: 0, afterSweep: null, sky: null, skyMs: NaN, baked: null, bakedAt: -1e9, plan: "", timer: 0, rest: 0, fast: false, scale: 1, moved: false, moving: true, drawnAt: -1e9, handAt: -1e9, air: null, airAt: 0, drift: [0, 0], movedMs: 0, bakeDue: false, clock: "", minute: NaN, draws: 0, domKey: [], skyKey: [], boxes: null, timerAt: 0, skyIn: [], skyL: null, lightIn: [], lightL: null, tier: t0.tier, tierState: { tier: t0.tier, samples: [], upAt: 0, raised: false }, measured: !!sess || !!forced, frames: 0, rests: 0, restLate: false,
    // the star catalogue (night and twilight only), the limits for the sky and the visible count
    cat: null, built: false, night: "", starsReq: false, mwReq: false, mw: false, lim: null, starN: 0, starsDirty: true, planetsUp: "",
    // town lights: the grid once loaded, its glow sources, the surface the points lie on and the glow seen from where the eye was last
    lampsReq: false, lampGrid: null, sources: null, ground: hAt, grounds: 0, lampTurn: 0, town: null };
  root.__world = st;
  const atmosphere = createAtmosphere({ later });
  // terrain-freeze {"opening": true} lets a pinned page play it (e2e)
  const sweepWhy = () => {
    const nav = win.navigator || {};
    return sweepSkip({ off: root.dataset.worldSweep !== "1" && !(freeze && freeze.opening), pinned: !st.anim || (!!freeze && !freeze.opening), seen: sweepSeen(win), paused: st.paused, hidden: doc.visibilityState === "hidden", touched: st.touched || !!(nav.userActivation && nav.userActivation.hasBeenActive), scrollY: win.scrollY, hash: win.location ? win.location.hash : "", sinceLoad: freeze ? 0 : perf.now(), now: wallNow() });
  };
  const skip = sweepWhy();
  if (!skip) {
    st.sweep = "wait";
    st.timeFrom = sweepFrom(wallNow());
    st.timeAt = Infinity;
  }
  set("worldOpening", skip || "wait");
  const DUSK_DIR = dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt);

  function measure() {
    st.domKey = [];
    st.boxes = null;
    layStrip();
    // phones and tablets: the controls and the readouts above them end at the
    // foot of the first screen, or start just below the hero card when there is
    // no room for that (44: one row of buttons, before they are shown)
    if (heroCard) {
      const r = heroCard.getBoundingClientRect();
      const now = doc.querySelector("[data-world-now]");
      if (now) fitReadings(now);
      const h = (uiEl && uiEl.offsetHeight) || 44;
      const top = Math.round(Math.max(win.innerHeight - 16 - h, r.bottom + win.scrollY + 16));
      doc.documentElement.style.setProperty("--world-ui-top", `${top}px`);
      // on a phone they cover the whole width: the summits stand clear of them
      st.uiTop = win.innerWidth <= 760 ? top : null;
    }
    const items = [];
    doc.querySelectorAll("[data-shot]").forEach((el) => {
      const r = el.getBoundingClientRect();
      items.push({ shot: el.dataset.shot, top: r.top + win.scrollY, height: r.height });
    });
    wpEls.forEach((el, p) => {
      const r = el.getBoundingClientRect();
      items.push({ waypoint: wpEls.length - 1 - p, top: r.top + win.scrollY, height: r.height });
    });
    st.items = items;
    st.gaps = [...doc.querySelectorAll(".vista")].map((el) => { const r = el.getBoundingClientRect(); return r.top + win.scrollY + r.height / 2; });
    // a camera on its way to a new sky's shots carries on in the new layout
    if (st.before) st.before = lay(...st.placedWas);
    st.anchors = lay(st.shots, st.climb);
  }
  // the page's shots at their places in it
  function lay(a, b) {
    const sky = st.lowSky, at = anchorsFrom(st.items, a, b, win.innerHeight);
    return sky && sky.keep ? overGaps(at, st.gaps, (s) => sky.keep(s, s, hAt, summits)) : at;
  }

  // the page's shots under this sky (underClouds): the camera eases over to the
  // new ones. sky: { baseKm, over(x, n) }, or null for no layer to go under; or a
  // function that gives this for a shot
  function placeCamera(sky) {
    st.lowSky = sky;
    const low = (s) => underClouds(s, typeof sky === "function" ? sky(s) : sky, hAt);
    const under = sky && sky.keep ? (s) => sky.keep(s, low(s), hAt, summits) : low;
    const next = Object.fromEntries(Object.entries(shots).map(([k, s]) => [k, under(s)])), up = climb.map(under);
    const at = lay(next, up), key = JSON.stringify([next, up, at.filter((a) => a.gap).map((a) => a.shot)]);
    if (key === st.placed) return;
    st.placed = key;
    st.placedWas = [st.shots, st.climb];
    st.shots = next;
    st.climb = up;
    set("worldUnder", [...Object.values(next), ...up].filter((s) => s.under).map((s) => s.name).join(" "));
    const before = st.anchors;
    st.anchors = at;
    // under the still nobody sees it move
    st.before = freeze || root.dataset.world !== "live" ? null : before;
    st.skyAt = perf.now();
    if (st.visible) kick();
  }
  // the shot for the reader's place in the page
  function shotAt(y, now) {
    const to = cameraAt(st.anchors, y);
    const k = (now - st.skyAt) / SKY_EASE_MS;
    return st.before && k < 1 ? mixShot(cameraAt(st.before, y), to, k) : to;
  }

  // label boxes measured once per layout: full (name over elevation) and
  // compact (name only)
  function measureLabels() {
    st.domKey = [];
    st.wpHalf = markerEls.map((el) => el.querySelector(".wp-label").offsetWidth / 2);
    peakEls.forEach((el, id) => {
      const lab = el.querySelector(".peak-label");
      if (!lab) return st.labelSize.set(id, NO_SIZE);
      const was = el.classList.contains("is-compact");
      el.classList.remove("is-compact");
      const w = lab.offsetWidth, h = lab.offsetHeight;
      el.classList.add("is-compact");
      st.labelSize.set(id, { w, h, cw: lab.offsetWidth, ch: lab.offsetHeight });
      el.classList.toggle("is-compact", was);
    });
  }

  function keepOut() {
    const out = [];
    doc.querySelectorAll(st.mode === "explore" ? KEEP_OUT_EXPLORE : KEEP_OUT).forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < st.h) out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    });
    return out;
  }

  // the boxes the markers keep out of, and the foot of the hero card: read
  // once a layout (a scroll, a size, a change to the page), not every frame
  function boxes() {
    if (!st.boxes) st.boxes = { avoid: keepOut(), card: heroCard ? heroCard.getBoundingClientRect().bottom : null };
    return st.boxes;
  }

  function resize() {
    st.w = win.innerWidth;
    st.h = win.innerHeight;
    st.dpr = Math.min(st.dprCap || 3, TIERS[st.tier].dpr, pixelRatio(win.devicePixelRatio, env.coarse), Math.max(1, Math.sqrt(MAX_PIXELS / Math.max(1, st.w * st.h))));
    const w = Math.round(st.w * st.dpr), h = Math.round(st.h * st.dpr);
    // setting a size empties the canvas, even the size it has
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      st.empty = true;
    }
    measure();
    measureLabels();
    // the canvas may be empty now: the next frame does not wait for its turn
    st.drawnAt = -1e9;
    st.dirty = true;
  }
  // a size that changes after this frame's picture was drawn would show an empty
  // canvas, a black screen for one frame: draw again before the page is painted
  function refill() {
    if (!st.empty || !st.draws || !st.visible || st.lost) return;
    try {
      draw(perf.now());
    } catch (e) {
      stop("error");
    }
  }

  // the highest summit on screen for a camera, or null
  function summitTop(c) {
    let top = null;
    for (const p of peaks) {
      if (p.kind !== "summit") continue;
      const s = project(c.mvp, worldPoint({ ...p, elevM: p.elevM + 20 }, 0, c.exag), st.w, st.h);
      if (s && s.x > 0 && s.x < st.w && (top === null || s.y < top)) top = s.y;
    }
    return top;
  }

  function frameAt(now, panelBottom = null) {
    const sec = st.t0 ? (now - st.t0) / 1000 : 0;
    const dt = st.prevNow ? Math.min(100, now - st.prevNow) : 16;
    st.prevNow = now;
    const y = freeze ? freeze.y || 0 : win.scrollY + st.h * 0.5;
    let shot = st.mode === "explore" && st.base ? st.base : shotAt(y, now);
    // a recorded day may have its own place to stand: from the hero's view (or
    // explore) the camera goes there and back; the other sections keep theirs
    const page = shot;
    // a recorded day is looked at with the card aside, from any section
    if (st.view) shot = { ...mixShot(shot, st.view, 1), labels: true };
    // on the way there, back, or from one such place to the next
    if (st.viewFrom) {
      const u = freeze ? 1 : (now - st.viewAt) / VIEW_MS;
      if (u < 1) shot = mixShot(st.viewFrom, shot, u);
      else st.viewFrom = null;
    }
    st.shown = shot;
    if (shot !== page) shot = { ...shot, name: page.name };
    // a new section eases any drag offset home so the story carries on
    if (st.mode === "story" && shot.name !== st.last) {
      if (st.last) st.homeUntil = now + 1600;
      st.last = shot.name;
    }
    st.orbitMoving = step(st.orbit, dt, st.mode, st.mode === "story" && now < st.homeUntil);
    st.day = themeBlend(st.dayFrom, st.dayTo, now - st.themeAt);
    const o = st.orbit;
    // a lookout is turned about, not left (turnTo)
    if (st.view && st.view.stand) o.panX = o.panN = 0;
    const opts = { px: st.mode === "story" ? st.px : 0, py: st.mode === "story" ? st.py : 0, time: freeze || st.mode === "explore" ? 0 : Math.min(sec, SWAY_S), yaw: o.yaw, pitch: o.pitch, zoom: o.zoom, panX: o.panX, panN: o.panN, free: st.mode === "explore", ground: hAt };
    let c = compose(shot, { w: st.w, h: st.h }, opts);
    // hero: keep the summits (and their labels) below the panel and on screen
    if (st.mode === "story" && shot.frame > 0) {
      let lh = 0;
      st.labelSize.forEach((m) => (lh = Math.max(lh, m.h)));
      // between the card and the controls, where both are over the picture
      const floor = st.uiTop && panelBottom !== null && st.uiTop < st.h ? Math.min(st.h - panelBottom - 14, st.h - st.uiTop + PEAK_PX) : 0;
      const drop = frameDrop(summitTop(c), panelBottom, st.h, LABEL_ROOM + (lh || 38), Math.max(90, floor), shot.frame);
      if (Math.abs(drop) > 0.5) c = compose(shot, { w: st.w, h: st.h }, { ...opts, drop });
    }
    const climbing = shot.waypoint !== undefined;
    if (!st.anim) {
      const glow = freeze ? 0 : firstLight(sec) * (1 - st.day);
      return { shot, c, L: resolve(st.day, shot.dusk, glow), climbing, sec };
    }
    // the real sky over Bend for the time control's moment (eased when it changes)
    const target = st.trip ? st.trip.ms : wallNow();
    const k = Math.min(1, Math.max(0, (now - st.timeAt) / st.timeEase));
    if (st.sweep === "on" && k === 1) endSweep();
    const ms = st.timeFrom + (target - st.timeFrom) * k * k * (3 - 2 * k);
    if (!(Math.abs(ms - st.skyMs) < 10000)) {
      st.sky = skyState(ms);
      st.skyMs = ms;
      st.lim = skyLimits(st.sky);
      st.starsDirty = true;
    }
    // the stars load only for a dark enough sky, once the probe frames are done
    // (a pinned clock measures nothing, so it asks at once; the fetch lands after the first paint)
    if (st.sky.sun.alt < 0 && nightReady()) loadStars();
    if (!st.sweep && st.sky.sun.alt < -12 && nightReady()) loadMilkyWay();
    const starsUp = st.cat && st.lim.lim > -1.5;
    if (starsUp) {
      c.starRot = starFrame(ms);
      c.starLim = st.lim.lim;
      c.starDim = st.lim.dim;
    }
    if (st.starsDirty) {
      st.starsDirty = false;
      st.starN = starsUp ? visibleCount(st.cat, starFrame(ms), st.lim.lim) : 0;
      // the planets ride with the stars: same pass, frame, limit and tier
      const planets = starsUp ? planetsAt(ms) : [];
      if (starsUp) renderer.setPlanets(planetData(planets));
      st.planetsUp = starsUp ? planetsUp(planets, starFrame(ms), st.lim.lim).join(" ") : "";
    }
    const glow = freeze ? 0 : firstLight(sec, st.sky.sun.alt) * (1 - st.sky.dayK);
    // the sky's colours from the atmosphere model; the lowest tier bakes a small table
    // the same sky, section and glow give the same light once the exposure has settled
    const skyIn = [st.sky, shot.dusk, glow, st.tier < 2];
    if (!same(st.skyIn, skyIn) || atmosphere.busy()) {
      st.skyIn = skyIn;
      st.skyL = { ...atmosphere(resolveSky(st.sky, shot.dusk, glow), st.sky.sun, shot.dusk * st.sky.dayK, DUSK_DIR, st.tier < 2, freeze && !freeze.animate ? undefined : now), ...effects(st.sky) };
    }
    const L = st.skyL;
    st.bakeDue = !st.baked || L.bake.some((d, i) => angle(d, st.baked[i]) > Math.max(BAKE_DEG, TIERS[st.tier].rebakeDeg));
    if (st.bakeDue && now - st.bakedAt > BAKE_MS) {
      st.bakeDue = false;
      renderer.setLights(L.bake);
      st.baked = L.bake;
      st.bakedAt = now;
    }
    if (!st.sweep && lampsOn(st.sky.sun.alt) > 0 && nightReady()) loadLamps();
    c.time = freeze ? 0 : sec;
    return { shot, c, L, climbing, sec, ms };
  }

  const solidNow = () => !!st.feed && st.tier > 1 && !st.trip && st.feed.state() === "live";

  // The name stands on the drawn sky, which no style sheet knows: --name-sky
  // tells it, so that a contrast check compares the name with what is really
  // behind it (site.css). Read from the drawn pixels, when the sky has changed
  function nameSky(scale, ink, key) {
    if (!nameEl || same(st.skyKey, key)) return;
    const r = nameEl.getBoundingClientRect(), k = (canvas.width * scale) / st.w;
    if (!(r.width > 0) || r.top < 0 || r.bottom > st.h) return;
    st.skyKey = key;
    // the pixels of this frame, picked up a few timer ticks later when the
    // graphics card has them (a read that waits held the frame 40 to 70 ms)
    const read = renderer.rowColor(Math.round(r.left * k), Math.round((st.h - (r.top + r.bottom) / 2) * k), Math.max(1, Math.floor(Math.min(r.width, st.w - r.left) * k)));
    const land = () => {
      if (st.skyKey !== key) return;
      const sky = read();
      if (!sky) return later(land, READ_MS);
      root.style.setProperty("--name-sky", `rgb(${sky})`);
      st.ink = [ink, readableInk(sky)];
      if (root.dataset.worldInk !== st.ink[1]) set("worldInk", st.ink[1]);
    };
    later(land, 0);
  }

  function draw(now) {
    st.draws++;
    st.empty = false;
    // layout reads first, before this frame writes anything
    const { avoid, card } = boxes();
    const fr = frameAt(now, card);
    const { shot, c, climbing, sec, ms } = fr;
    st.cam = c;
    // the lowest tier's sheet from the cloud grid has its own cover and base
    let W = st.wx && st.wx.active ? st.sheetWx || st.wx : null;
    let wxFrame = W ? st.wxFrame : null;
    // a valley inversion: clear above its top, and its own layer below (tiers
    // 2 and 3, seen from above) or the valley fog term (tier 1, or from inside)
    const inv = W && st.inv && st.inv.sigma > 0 ? st.inv : null;
    const layer = inv && TIERS[st.tier].inversionLayer && c.eye[1] > inv.topKm * c.exag ? inv : null;
    if (inv) ({ wx: W, frame: wxFrame } = clearAbove(W, wxFrame, inv));
    let L = fr.L;
    // clouds as volumes: they shade the ground and grey the light themselves.
    // Always as they are now, also while the sun still runs back from another time
    const vol = W && solidNow() && !inv ? st.feed.frame(L, wallNow(), c.eyeR, st.tier, st.moving) : null;
    if (vol) L = vol.L;
    // the same air on every tier and screen (the small grids cover the same land)
    let fogK = [12, 0.014];
    if (W) {
      // measured: cloud cover dims the sun, fog and visibility thicken the air
      // over a low cloud the airport's sight is not the reader's
      const see = W.visKm != null && W.visKm < 12 ? W.visKm + (12 - W.visKm) * (vol ? vol.high : 0) : 12;
      fogK = [fogK[0] * Math.max(0.2, see / 12), fogK[1] * Math.min(6, 12 / Math.max(0.5, see))];
    }
    // smoke aloft (NOAA HMS): a duller, warmer sky and more distance haze
    if (st.smokeK > 0) fogK = smokeFog(fogK, st.smokeK);
    // standing in the air that the airport measured, what lies beyond the sight
    // it reported is gone (smoke.js)
    st.sight = st.view && st.view.sight && W ? sightKm(W.visKm) : Infinity;
    if (st.sight < Infinity) fogK = sightFog(st.sight);
    else if (st.view && st.view.sight && st.smokeK > 0) fogK = sightFog(SMOKY_KM);
    const cover = vol ? 1 - vol.beam : W ? W.cover : 0;
    const deck = W && W.baseKm != null ? overDeck(c.eye[1] / c.exag - W.baseKm) : 0;
    // the light changes only with what it is made of: the clear sky's, the
    // weather and the eye's height under its deck, smoke, moon and aurora
    const lightIn = [L, W, inv, layer, deck, st.smokeK, cover, st.sky, st.aurora, st.tier];
    if (!same(st.lightIn, lightIn)) {
      st.lightIn = lightIn;
      L = tinted(L, (x) => smokeLight(vol ? { ...x, valley: W.fog } : W ? { ...wxDim(x, W, deck), valley: inv && !layer ? inv.valley : W.fog } : x, st.smokeK));
      // the moon at its true size and phase, dimmed by cloud and smoke like the sun
      if (st.anim) L = { ...L, ...moonLight(st.sky, cover, st.smokeK) };
      // northern lights: its own additive term in the sky pass (aurora.js)
      if (st.anim && st.aurora) {
        L = { ...L, aurora: auroraLight(st.aurora, st.sky, cover, st.smokeK, st.tier), auroraKm: st.aurora.reach };
        // bright enough to colour the ground a little
        if (st.aurora.reach) L.amb = L.amb.map((v, i) => v + [0.035, 0.018, 0.03][i] * L.aurora[0]);
        const a = auroraState(st.aurora, L.aurora, st.tier);
        if (root.dataset.worldAurora !== a) set("worldAurora", a);
      }
      st.lightL = L;
    }
    L = st.lightL;
    const atm = L.atm ? `${L.atm.table.w}x${L.atm.table.h}` : "off";
    if (root.dataset.worldAtm !== atm) set("worldAtm", atm);
    // the Milky Way (milkyway.js): strength from the dark, the moon, cloud and smoke
    const mwK = st.mw && st.dprCap !== 1 ? mwStrength(st.sky, cover, st.smokeK) : 0;
    const galRot = mwK > 0 ? galacticFrame(starFrame(ms)) : null;
    // what the wind carries in this picture sets how often it is drawn again;
    // without weather the night's faint cloud shadows are not worth a frame
    const wind = W && W.wind ? W.wind : WIND;
    st.air = (W ? W.cover > 0 || W.fog > 0 || /radar|station/.test(W.precipSource) : L.cloud > 0 && st.sky.dayK > 0) || inv ? wind : null;
    // how far it has carried it (km), so a new wind goes on from here
    const air = c.time - st.airAt;
    st.airAt = c.time;
    st.drift = [st.drift[0] + wind[0] * air, st.drift[1] + wind[1] * air];
    // while the view moves a dense screen gets fewer pixels, stretched over the page
    const scale = st.fast ? moveScale(st.dpr) : 1;
    if (scale !== st.scale) {
      st.scale = scale;
      canvas.style.transform = scale < 1 ? `scale(${canvas.width / Math.round(canvas.width * scale)}, ${canvas.height / Math.round(canvas.height * scale)})` : "";
    }
    renderer.draw({ scale, galRot, mwK, mvp: c.mvp, inv: c.inv, fovY: c.fovY, eye: c.eye, exag: c.exag, shadows: true, fogK, snowKm: SNOW_KM, low: st.tier < 2, micro: st.tier > 2, moment: st.trip ? (ms / 1000) % 86400 : 0, contour: 100, route: shot.route ? 1 : 0, routeProgress: climbing ? wps[shot.waypoint].k : 0, ...townFrame(c, vol ? 1 - 0.85 * vol.high : 1), time: c.time, drift: st.drift, clouds: vol && vol.clouds, starRot: c.starRot, starLim: st.view && cover >= 0.99 ? -9 : c.starLim - (L.auroraKm ? 1.5 * L.aurora[0] : 0), starDim: c.starDim, wx: wxFrame, snow: st.snowFrame, inversion: layer, trees: treesFor(c, now), roads: st.tier > 1, roofSnow: st.roofSnow, fire: st.fireTex ? { night: (1 - st.sky.dayK) * (st.front ? 0.1 : 1), lit: 1 - st.sky.dayK, wind: smokeWind(W && W.wind), baseKm: W && W.baseKm != null && cover > 0.5 ? W.baseKm : 99 } : null }, L);
    if (root.dataset.worldShot !== shot.name) root.dataset.worldShot = shot.name;
    const ink = inkFor(L.zenith);
    nameSky(scale, ink, [ink, Math.floor((ms || 0) / 300000), atmosphere.busy(), vol ? vol.scan : W && W.cover, st.smokeK, st.w, st.h]);
    const shown = st.ink && st.ink[0] === ink ? st.ink[1] : ink;
    if (root.dataset.worldInk !== shown) set("worldInk", shown);
    if (st.anim) {
      if (root.dataset.worldSky !== st.sky.state) set("worldSky", st.sky.state);
      if (root.dataset.worldStars !== String(st.starN)) set("worldStars", String(st.starN));
      if (root.dataset.worldPlanets !== st.planetsUp) set("worldPlanets", st.planetsUp);
      const mw = mwK > 0.005 ? "1" : "0";
      if (root.dataset.worldMilkyway !== mw) set("worldMilkyway", mw);
      // the readout changes once a minute at most
      // (the opening shows the minute it is heading for)
      const shown = st.sweep ? wallNow() : ms;
      const minute = Math.floor(shown / 60000);
      if (timeEl && minute !== st.minute) {
        st.minute = minute;
        timeEl.textContent = st.clock = readout(shown, st.sweep ? skyState(shown) : st.sky, undefined, !!(st.trip && st.trip.snap));
      }
    }
    if (hudEl) {
      const [lon, lat] = lonLat(c.eyeR[0], c.eyeR[1], wideT.lon0, wideT.lat0);
      const g = hAt(c.eyeR[0], c.eyeR[1]);
      const text = hud(lon, lat, (g === null ? 0 : g) / 0.3048, heading(c.eye, c.target));
      if (text !== st.hud) hudEl.textContent = st.hud = text;
    }
    // DOM work only when the view moved: same camera, scroll and size means
    // the markers, labels and HUD are already right
    const key = [st.w, st.h, win.scrollY, st.mode, st.sight, vol ? vol.scan : 0, ...c.mvp];
    st.moved = !same(key, st.domKey);
    // the first picture is drawn before the panel with the controls shows: names
    // placed then would tumble out from under it in the next one
    if (!st.moved || root.dataset.world !== "live") return sec;
    st.domKey = key;
    if (strip) strip.querySelectorAll("[data-mark]").forEach((g) => g.classList.toggle("is-active", climbing && wps[Number(g.dataset.mark)].k === wps[shot.waypoint].k));
    // markers: waypoints and peaks, real DOM positioned from projections
    const size = { w: st.w, h: st.h };
    const vis = (p) => {
      const s = project(c.mvp, p, st.w, st.h);
      return s && s.x > 8 && s.x < st.w - 8 && s.y > 60 && s.y < st.h - 8 && !(Math.hypot(p[0] - c.eye[0], p[2] - c.eye[2]) > st.sight) && !occluded(c.eye, p, hAt, 0, c.exag, 48) && !(vol && st.feed.hides(c.eyeR, [p[0], -p[2], p[1] / c.exag])) ? s : null;
    };
    const dots = [];
    markerEls.forEach((el, p) => {
      const i = Number(el.dataset.wpMarker);
      const w = wps[i];
      const s = w && vis(toWorld([w.x, w.n, w.h + 0.03], c.exag));
      // a marker under a card would shine through it, behind the text
      const on = !!s && (climbing || shot.name === "high-vista") && !covered(s, avoid, DOT_ROOM);
      if (on) {
        dots.push(s);
        el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
        // keep the job label inside the screen, and out from under the panel
        // to the left of its marker
        const from = avoid.reduce((m, b) => (b.x + b.w <= s.x && b.y < s.y - 14 && b.y + b.h > s.y - 36 ? Math.max(m, b.x + b.w) : m), 0);
        el.style.setProperty("--wx", `${clampShift(s.x, st.wpHalf[p], st.w, 8, from).toFixed(1)}px`);
      }
      el.classList.toggle("is-on", on);
      el.classList.toggle("is-active", on && climbing && shot.waypoint === i);
    });
    // peaks: callouts placed by the label solver (labelsolve.js); they show in
    // the wide shots and in explore, and on hover, tap or focus anywhere
    const items = [];
    for (const p of peaks) {
      if (p.kind !== "summit" || !peakEls.has(p.id)) continue;
      const wp = worldPoint({ ...p, elevM: p.elevM + 20 }, 0, c.exag);
      const s = c.exag > 0.05 && vis(wp);
      if (s && !covered(s, avoid, DOT_ROOM)) items.push({ id: p.id, x: s.x, y: s.y, depth: Math.hypot(wp[0] - c.eye[0], wp[2] - c.eye[2]), prio: priorityOf(p.name), ...st.labelSize.get(p.id) });
    }
    const sol = solve(items, { view: size, keepOut: avoid, dots, prev: st.labels });
    st.labels = sol;
    st.labelInput = { items, keepOut: avoid, dots, view: size };
    const showAll = !!shot.labels || st.mode === "explore";
    const at = new Map(items.map((it, i) => [it.id, [it, sol.labels[i]]]));
    peakEls.forEach((el, id) => {
      const hitP = at.get(id);
      el.classList.toggle("is-near", !!hitP);
      if (!hitP) {
        el.classList.remove("is-on");
        return;
      }
      const [it, l] = hitP;
      el.style.transform = `translate(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px)`;
      el.style.setProperty("--lx", `${(l.box.x - it.x).toFixed(1)}px`);
      el.style.setProperty("--ly", `${(l.box.y - it.y).toFixed(1)}px`);
      el.style.setProperty("--lt", `${(l.leader.y0 - it.y).toFixed(1)}px`);
      el.style.setProperty("--lead", `${(l.leader.y1 - l.leader.y0).toFixed(1)}px`);
      el.classList.toggle("is-compact", l.shown ? sol.compact : l.compact);
      el.classList.toggle("is-on", l.shown && showAll);
      el.dataset.label = l.shown ? (sol.compact ? "compact" : "full") : "tucked";
    });
    return sec;
  }

  // the star catalogue, asked for once, after first paint and only when the
  // sky at the scene time is dark (data-stars-src on the hero); no catalogue,
  // no stars; the lowest live tier (1x pixels after a slow probe) skips them
  function loadStars() {
    if (st.starsReq || !root.dataset.starsSrc || st.dprCap === 1) return;
    st.starsReq = true;
    get(root.dataset.starsSrc).then((buf) => {
      if (st.lost) return;
      const cat = decodeStars(buf);
      renderer.setStars(cat);
      st.cat = cat;
      st.starsDirty = true;
      kick();
    }).catch(() => {});
  }

  // the Milky Way map, asked for once and only under a dark sky (data-milkyway-src
  // on the hero); not on the lowest live tier; no map, no band
  function loadMilkyWay() {
    if (st.mwReq || !root.dataset.milkywaySrc || !TIERS[st.tier].milkyWay || st.dprCap === 1) return;
    st.mwReq = true;
    get(root.dataset.milkywaySrc).then((buf) => {
      if (st.lost || !TIERS[st.tier].milkyWay) return;
      renderer.setMilkyWay(decodeMilkyWay(buf));
      if (renderer.oom()) return stop("gpu-oom");
      st.mw = true;
      kick();
    }).catch(() => {});
  }

  // a frame that throws (a driver error, a bug) ends the live world: the
  // still comes back and the page carries on
  function tick(now) {
    try {
      frame(now);
    } catch (e) {
      st.raf = 0;
      stop("error");
    }
  }
  // the scene takes the still's place
  function reveal() {
    if (st.lost || root.dataset.world === "live") return;
    // while the still fades its mountains move onto the scene's: two ranges, one
    // under the other, would show for a moment
    const img = root.querySelector(".still img"), at = (name) => { const p = peaks.find((x) => x.name === name); return p && st.cam && project(st.cam.mvp, worldPoint(p, 0, st.cam.exag), st.w, st.h); };
    const a = at("Mount Bachelor"), b = at("North Sister");
    if (img && img.naturalWidth && a && b && win.scrollY < st.h / 4) {
      st.gliding = img;
      img.style.transformOrigin = "0 0";
      img.style.transition = `transform ${STILL_FADE_MS}ms ease-out`;
      img.style.transform = glide(img.getBoundingClientRect(), { w: img.naturalWidth, h: img.naturalHeight }, a, b);
    }
    set("world", "live");
    delete doc.documentElement.dataset.worldResting;
    kick();
  }
  function frame(now) {
    st.raf = 0;
    if (!freeze && perf.now() < TAKEOVER_MS) return loop(true);
    // no more frames than the kind of motion needs, however fast the screen is
    const hand = now - st.handAt < HAND_MS || st.orbitMoving || st.orbit.dragging;
    if (!freeze && st.probe.length >= PROBE_FRAMES && !due(now, st.drawnAt, hand)) return loop(true);
    if (!st.t0) st.t0 = now;
    // the lean toward the pointer, the same at any frame rate
    const gap = Math.max(0, now - st.drawnAt);
    const lean = 1 - Math.exp(-(st.moving ? Math.min(100, gap) : 16) / LEAN_MS);
    st.drawnAt = now;
    // the monitor's clock runs only while the view moves
    if (st.moving) st.movedMs += Math.min(1000, gap);
    st.px += (st.tx - st.px) * lean;
    st.py += (st.ty - st.py) * lean;
    const a = perf.now();
    const sec = draw(now);
    const n = st.probe.length;
    if (n < PROBE_FRAMES) {
      renderer.sync();
      const ms = fakeFrameMs || perf.now() - a;
      st.probe.push(ms);
      if (n === 0 && root.dataset.world !== "live") {
        if (freeze || st.trip || st.sweep || !wxOn || st.wxBroken) reveal();
        else later(reveal, SKY_WAIT_MS);
      }
      // quality ladder: one more try at 1x pixels before the static path
      const slow = () => {
        if (st.dpr > 1 || st.tier > 1) {
          setTier(1, "probe-slow-retry", false);
          st.dprCap = 1;
          st.probe = [];
          resize();
          refill();
          set("worldQuality", "1x");
          return loop(true);
        }
        writeSession(win, { tier: 0, reason: "probe-too-slow" });
        return stop("slow-first-frame");
      };
      if (n > 0 && ms > HARD_FRAME_MS && !freeze) {
        set("worldFrameMs", ms.toFixed(2));
        return slow();
      }
      if (n + 1 === PROBE_FRAMES) {
        // median of the measured frames, robust to one-off stalls
        const m = st.probe.slice(WARM).sort((x, y2) => x - y2);
        const med = m[m.length >> 1];
        set("worldFrameMs", med.toFixed(2));
        if (!st.measured && !freeze) {
          // the probe sets the tier; a slow probe gets one more try at tier 1
          const r = tierFromProbe(med, st.tier, { w: st.w, h: st.h, dpr: pixelRatio(win.devicePixelRatio, env.coarse), coarse: env.coarse });
          set("worldTierPredict", JSON.stringify(r.predict));
          if (r.tier === 0) {
            writeSession(win, r);
            return stop("slow-first-frame");
          }
          st.measured = true;
          setTier(r.tier, r.reason, true);
        // a tier this session measured before, or the visitor's choice, may use
        // its own frame budget: the first visit accepted it on those terms
        } else if (med > FLOOR * budgetMs(st.tier, env.coarse) && !freeze) {
          return slow();
        }
        if (st.afterProbe) {
          const f = st.afterProbe;
          st.afterProbe = null;
          startSweep(med);
          f();
        }
      }
    }
    // after the probe, time every SAMPLE_EVERY-th frame with a GPU sync (it
    // waits for the GPU to finish the frame) and let the rolling monitor move
    // the tier (not when the visitor chose one). At rest a frame says little,
    // the GPU has to wake up for it: there only a run of very slow ones counts,
    // so every rest frame is timed only after one took over half of that
    else if (st.sweep) {
      // a machine that cannot keep up gets the present sky at once
      st.sweepSlow = gap > SWEEP_SLOW_MS ? st.sweepSlow + 1 : 0;
      if (st.sweepSlow > 2 && !freeze) settle(0, "slow");
    } else if (!freeze && !forced && ((st.moving ? ++st.frames : st.restLate ? 0 : ++st.rests) % SAMPLE_EVERY === 0 || st.tierState.every === 1)) {
      renderer.sync();
      const tier = TIERS[st.tier], ms = perf.now() - a;
      st.restLate = !st.moving && ms > SLOW_MS / 2;
      const r = adapt({ ...st.tierState, tier: st.tier }, st.movedMs, ms, 1000 / (env.coarse ? tier.fpsPhone : tier.fps), st.moving && st.frames % SAMPLE_EVERY === 0);
      st.tierState = r.state;
      if (r.changed) {
        if (r.state.tier === 0) {
          writeSession(win, { tier: 0, reason: r.state.reason });
          return stop("adapt-too-slow");
        }
        setTier(r.state.tier, r.state.reason, true);
      }
    }
    // keep animating while something moves; otherwise wait for an event, or
    // for the animation budget's next frame
    const moving = Math.abs(st.tx - st.px) + Math.abs(st.ty - st.py) > 0.002 || now - st.themeAt < 1200 || now - st.timeAt < st.timeEase || !!st.viewFrom || (st.before && now - st.skyAt < SKY_EASE_MS) || sec < 7 || n < PROBE_FRAMES || st.orbitMoving || st.orbit.dragging || st.planting || st.bakeDue || atmosphere.busy();
    st.moving = moving || hand || st.moved;
    // fewer pixels from the second frame of a move on, all of them once it ends
    // (not in the slow sway of the start, which is looked at)
    if (!freeze && st.moved && sec >= SWAY_S && moveScale(st.dpr) < 1) {
      st.fast = true;
      if (st.rest) win.clearTimeout(st.rest);
      st.rest = win.setTimeout(() => {
        st.rest = 0;
        st.fast = false;
        kick();
      }, REST_MS);
    }
    loop((moving && !freeze) || !!st.sweep);
    schedule(perf.now() - a, n >= PROBE_FRAMES);
  }

  // The opening (anim.js): once a visit, on a page nobody has touched yet, the
  // sky runs from the last sunrise to this minute. The first frames wait at
  // sunrise ("wait"); the measured frame time decides whether it plays. Any
  // scroll, key, tap or press goes straight to the present, and what the scene
  // still has to load waits until it is over.
  function startSweep(ms) {
    if (st.sweep !== "wait") return;
    if (st.tier < 2 || ms > SWEEP_FRAME_MS || sweepWhy()) return settle(0, "slow");
    st.sweep = "on";
    st.timeAt = perf.now();
    st.timeEase = SWEEP_MS;
    sweepSeen(win, true);
    set("worldOpening", "on");
  }
  function endSweep(why = "played") {
    st.sweep = "";
    // a slow card has shown its sunrise too: once a visit is enough
    sweepSeen(win, true);
    st.timeEase = TIME_EASE_MS;
    set("worldOpening", why);
    const f = st.afterSweep;
    st.afterSweep = null;
    if (f) win.setTimeout(f, 0);
  }
  // to the present in ms milliseconds (0: with the next frame)
  function settle(ms, why = "cut") {
    if (!st.sweep) return;
    const from = st.skyMs;
    endSweep(why);
    st.timeFrom = Number.isFinite(from) ? from : wallNow();
    st.timeEase = ms || 1;
    // a pinned page has no next frame of its own to ease in
    st.timeAt = freeze ? -1e9 : perf.now();
    kick();
  }

  // the animation loop: a frame every plan.every ms while it runs
  function schedule(spent, armed) {
    // terrain-freeze {"animate": true} keeps the camera pinned but lets the loop run (e2e)
    const plan = animPlan({ enabled: st.anim && (!freeze || freeze.animate === true), paused: st.paused, hidden: !st.visible, reducedMotion: env.reducedMotion, saveData: env.saveData, weak: false, focused: st.focused, idleMs: perf.now() - st.lastInput, pace: st.trip && (st.front || (st.aurora && st.aurora.reach)) ? RECORD_MS : paceMs(st.air), tick: tickIn(wallNow()) });
    if (plan.mode !== st.plan) set("worldAnim", (st.plan = plan.mode));
    if (!armed || st.raf || plan.mode === "stop") return;
    // a timer for a later frame (an idle page's next minute) gives way to a sooner one
    const wait = Math.max(0, plan.every - spent), at = perf.now() + wait;
    if (st.timer) {
      if (st.timerAt <= at) return;
      win.clearTimeout(st.timer);
    }
    st.timerAt = at;
    st.timer = win.setTimeout(() => {
      st.timer = 0;
      kick();
    }, wait);
  }

  function loop(again = true) {
    if (again) st.dirty = true;
    if (!st.raf && st.dirty && st.visible && !st.lost) {
      st.dirty = false;
      st.raf = win.requestAnimationFrame(tick);
    }
  }
  const kick = () => { st.dirty = true; loop(); };

  // set later (weather, long tasks); stop() lets go of them
  let onOnline = null;
  let ltObs = null;
  function stop(reason) {
    if (st.raf) win.cancelAnimationFrame(st.raf);
    if (st.timer) win.clearTimeout(st.timer);
    if (st.rest) win.clearTimeout(st.rest);
    for (const w of waits) win.clearTimeout(w.id);
    // with a reason of its own: the browser's keeps the call stack, and with it
    // this whole scene, for as long as the page is kept
    if (gone) gone.abort("gone");
    if (st.feed) st.feed.stop();
    if (st.flat) st.flat.stop();
    st.timer = 0;
    st.raf = 0;
    st.lost = true;
    // the still is itself again: not where reveal() moved it
    if (st.gliding) Object.assign(st.gliding.style, { transform: "", transition: "" });
    set("world", "static");
    delete doc.documentElement.dataset.worldResting;
    try {
      clearForest();
      renderer.dispose();
    } catch (e) { /* context already gone */ }
    set("worldReason", reason);
    canvas.remove();
    if (was) was.remove();
    was = null;
    wxStop();
    if (detailAbort) detailAbort.abort("gone");
    if (ltObs) ltObs.disconnect();
    for (const off of offs.splice(0)) off();
    set("explore", "0");
    // a load still under way ends with the scene's frame: the next scene of a
    // page that is kept needs its button back
    if (st.pastWait) st.pastWait();
    if (st.pastOpen) {
      st.pastOpen.drop();
      st.pastOpen = null;
      set("worldPast", "");
    }
    mo.disconnect();
    lo.disconnect();
    ro.disconnect();
  }

  // what arrives after the scene is up (the first weather, the finer ground, the
  // land cover) can change the whole view at once. The view as it was is laid over
  // the scene and fades out (site.css, world-was), so the change is a slow one. A
  // second arrival meanwhile starts from what is on the screen then
  let was = null;
  function soften() {
    if (st.lost || !st.visible || root.dataset.world !== "live" || (freeze && !freeze.animate) || st.trip) return;
    const next = doc.createElement("canvas");
    const c = next.getContext("2d");
    if (!c) return;
    next.className = "world-canvas world-was";
    next.setAttribute("aria-hidden", "true");
    // at the size of the page's pixels: enough for a fade, light on a phone
    next.width = st.w;
    next.height = st.h;
    draw(perf.now());
    const w = Math.round(canvas.width * st.scale), h = Math.round(canvas.height * st.scale);
    c.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, st.w, st.h);
    if (was) {
      c.globalAlpha = Number(win.getComputedStyle(was).opacity);
      c.drawImage(was, 0, 0);
      was.remove();
    }
    was = next;
    canvas.after(next);
    later(() => {
      next.remove();
      if (was === next) was = null;
    }, SOFT_MS + 100);
  }
  const onScroll = () => { st.handAt = perf.now(); st.boxes = null; kick(); };
  const onResize = () => { resize(); loop(); };
  // WebKit repeats the last pointer position after a layout or a scroll: only a
  // pointer that has moved is worth a frame
  const onPointer = (e) => { if (e.clientX === st.cx && e.clientY === st.cy) return; st.cx = e.clientX; st.cy = e.clientY; st.tx = (e.clientX / st.w) * 2 - 1; st.ty = (e.clientY / st.h) * 2 - 1; st.lastInput = perf.now(); kick(); };
  // a hidden page drops the frame and the timer already asked for, so no
  // draw lands after it hides; kick() asks again once it is visible
  const park = () => {
    if (st.raf) win.cancelAnimationFrame(st.raf);
    if (st.timer) win.clearTimeout(st.timer);
    if (st.rest) win.clearTimeout(st.rest);
    st.raf = 0;
    st.timer = 0;
    st.fast = false;
  };
  const onVis = () => {
    st.visible = doc.visibilityState !== "hidden";
    if (!st.visible) {
      settle(0);
      park();
    }
    schedule(0, false);
    wxVisible();
    kick();
  };
  // any input restarts the full frame rate; focus and blur pick the budget
  const onInput = () => { st.touched = true; st.lastInput = perf.now(); settle(SETTLE_MS); if (st.plan === "slow") kick(); };
  const onFocus = (e) => { st.focused = e.type === "focus"; kick(); };
  const mo = new win.MutationObserver(() => {
    const k = themeK(doc);
    if (k !== st.dayTo) { st.dayFrom = st.day; st.dayTo = k; st.themeAt = perf.now(); kick(); }
  });
  mo.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const ro = new win.ResizeObserver(() => { measure(); kick(); });
  ro.observe(doc.body);
  // the hero card can change size without the page changing height; labels
  // and the hero framing follow it
  if (heroCard) ro.observe(heroCard);
  // the readouts come and go and the buttons wrap: the row moves up to fit
  if (uiEl) ro.observe(uiEl);
  // any other change to the page may move the boxes the markers keep out of;
  // the scene's own writes to its canvas, markers and peaks do not. Inline
  // styles are left out: the markers write theirs on every frame that moves
  const mine = new Set([canvas, ...markerEls, ...peakEls.values()]);
  const ours = (n) => {
    for (; n; n = n.parentNode) if (mine.has(n)) return true;
    return false;
  };
  const relayout = () => { st.boxes = null; };
  const lo = new win.MutationObserver((list) => { if (!list.every((m) => ours(m.target))) relayout(); });
  lo.observe(doc.body, { subtree: true, childList: true, characterData: true, attributeFilter: ["class", "hidden", "open"] });
  on(doc, "transitionend", relayout, true);
  on(doc, "animationend", relayout, true);
  on(canvas, "webglcontextlost", (e) => { e.preventDefault(); stop("context-lost"); });
  // a page that goes away lets go of the graphics card. The browser may keep
  // it for the back button, up to six copies of the home page: each would hold
  // a whole scene. So a kept page drops its scene too, shows the still, and
  // starts again when it is shown
  const onHide = (e) => {
    if (e.persisted) release();
    else stop("pagehide");
  };
  function release() {
    if (st.mode === "explore") setMode("story");
    stop("resting");
    for (const el of drawn) el.remove();
    const lose = gl.getExtension("WEBGL_lose_context");
    if (lose) lose.loseContext();
    root.__world = null;
    if (rest) rest();
  }
  on(win, "pagehide", onHide);
  on(win, "scroll", onScroll, { passive: true });
  for (const type of ["scroll", "pointerdown", "keydown", "wheel"]) on(win, type, onInput, { passive: true });
  on(win, "focus", onFocus);
  on(win, "blur", onFocus);
  on(win, "resize", onResize);
  // web fonts change label widths: measure again once they are in
  if (doc.fonts) doc.fonts.ready.then(() => { measureLabels(); kick(); });
  if (fine && !freeze) on(win, "pointermove", onPointer, { passive: true });
  on(doc, "visibilitychange", onVis);

  // interaction: drag in the open gaps (or anywhere in explore mode), keyboard,
  // explore mode with pan and zoom, peak and waypoint controls
  const hudEl = doc.querySelector("[data-world-hud]");
  const timeEl = doc.querySelector("[data-world-time]");
  // <html> carries data-explore and data-world-quality as well, from the first
  // scene of a page that the back button shows again
  const exploreBtn = doc.querySelector("button[data-explore]");
  const resetBtn = doc.querySelector("[data-world-reset]");
  const blocked = (t) => !!(t && t.closest && t.closest(".section, .hero-text, .hero-title, a, button, input, textarea, select, label, .site-header, .site-footer, .palette, .terrain-readout, .world-ui"));
  // in explore mode too, a press on a control is that control's: dragging the
  // time machine's slider moves the hour, not the view
  const onUi = (t) => !!(t && t.closest && t.closest("button, a, .world-ui"));
  const ptrs = new Map();
  let pinch = 0;
  const onDown = (e) => {
    if (st.lost || (st.mode === "story" && blocked(e.target)) || (st.mode === "explore" && onUi(e.target))) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, touch: e.pointerType === "touch", shift: e.shiftKey || e.button === 2 });
    st.orbit.dragging = true;
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onMove = (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (ptrs.size === 2 && st.mode === "explore") {
      p.x = e.clientX;
      p.y = e.clientY;
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) zoomBy(st.orbit, pinch / d, "explore");
      pinch = d;
    } else if (p.shift && st.mode === "explore") {
      pan(st.orbit, dx, dy, heading(...headingArgs()), 0.02, "explore");
    } else {
      // on touch in the story, only clearly horizontal drags turn the view
      if (p.touch && st.mode === "story" && Math.abs(dy) > Math.abs(dx)) return;
      drag(st.orbit, dx, dy, e.timeStamp - p.t, st.mode, p.touch);
    }
    p.x = e.clientX;
    p.y = e.clientY;
    p.t = e.timeStamp;
    kick();
  };
  const onUp = (e) => {
    ptrs.delete(e.pointerId);
    pinch = 0;
    if (!ptrs.size) st.orbit.dragging = false;
    kick();
  };
  const headingArgs = () => {
    const c = compose(st.base || shotAt(win.scrollY + st.h * 0.5, perf.now()), { w: st.w, h: st.h }, st.orbit);
    return [c.eye, c.target];
  };
  const onWheel = (e) => {
    if (st.mode !== "explore") return;
    e.preventDefault();
    zoomBy(st.orbit, Math.exp(e.deltaY * 0.0015), "explore");
    onScroll();
  };
  const onDbl = (e) => {
    if (st.mode === "story" ? blocked(e.target) : onUi(e.target)) return;
    reset(st.orbit);
    kick();
  };
  const setMode = (mode, base = null) => {
    if (mode === "story" && st.pastOpen && (st.alone || st.w <= 760 || st.h <= 500 || (st.trip && st.trip.snap))) st.pastOpen.close();
    st.mode = mode;
    st.base = mode === "explore" ? base || shotAt(win.scrollY + st.h * 0.5, perf.now()) : null;
    reset(st.orbit);
    set("explore", mode === "explore" ? "1" : "0");
    if (exploreBtn) {
      exploreBtn.setAttribute("aria-pressed", String(mode === "explore"));
      exploreBtn.textContent = mode === "explore" ? "Back to the résumé" : "Explore the terrain";
    }
    if (resetBtn) resetBtn.hidden = mode !== "explore";
    doc.querySelectorAll(".peak-btn, .wp a").forEach((b) => (b.tabIndex = mode === "explore" ? 0 : -1));
    kick();
  };
  const onKey = (e) => {
    if (st.mode !== "explore" || (e.target && e.target.closest && e.target.closest("input, textarea, select"))) return;
    if (e.key === "Escape") {
      const from = st.alone ? timeBtn : exploreBtn;
      setMode("story");
      if (from) from.focus();
      return;
    }
    // the arrows scroll the time machine's list of what is real
    if (e.target && e.target.closest && e.target.closest(".world-past")) return;
    if (key(st.orbit, e.key, "explore")) {
      e.preventDefault();
      kick();
    }
  };
  on(win, "pointerdown", onDown);
  on(win, "pointermove", onMove);
  on(win, "pointerup", onUp);
  on(win, "pointercancel", onUp);
  on(win, "dblclick", onDbl);
  on(host, "wheel", onWheel, { passive: false });
  on(doc, "keydown", onKey);
  if (exploreBtn) on(exploreBtn, "click", () => setMode(st.mode === "explore" ? "story" : "explore"));
  if (resetBtn) on(resetBtn, "click", () => { reset(st.orbit); kick(); });
  doc.querySelectorAll("[data-map-wp]").forEach((b) => {
    const el = b.closest("[data-waypoint]");
    const i = wpEls.length - 1 - wpEls.indexOf(el);
    on(b, "click", () => setMode("explore", climb[i]));
  });
  doc.querySelectorAll(".peak-btn").forEach((b) => on(b, "click", () => b.parentElement.classList.toggle("is-pinned")));
  // animation controls: pause (remembered) and the scene's time of day
  const pauseBtn = doc.querySelector("[data-world-pause]");
  const timeBtn = doc.querySelector("[data-world-time-mode]");
  // by class: <html> carries data-world-past too
  const pastEl = doc.querySelector(".world-past");
  const showPause = () => {
    pauseBtn.setAttribute("aria-pressed", String(st.paused));
    pauseBtn.textContent = st.paused ? "Play" : "Pause";
    pauseBtn.setAttribute("aria-label", st.paused ? "Play animation" : "Pause animation");
  };
  if (st.anim) {
    if (pauseBtn) {
      pauseBtn.hidden = false;
      showPause();
      on(pauseBtn, "click", () => {
        st.paused = !st.paused;
        try { win.localStorage.setItem("terrain-anim", st.paused ? "paused" : "on"); } catch (e) { /* storage blocked */ }
        showPause();
        kick();
      });
    }
    set("worldClock", "now");
    if (timeBtn && pastEl && root.dataset.worldMomentsSrc) {
      timeBtn.hidden = false;
      on(timeBtn, "click", timeMachine);
    }
  }
  // the scene at another moment: a recorded snapshot of it, null for a moment
  // of today without weather, or undefined to keep the one shown. ease in ms
  function travel(ms, raw, ease = 0, view) {
    if (view !== undefined) turnTo(view);
    const was = st.trip;
    const snap = raw === undefined && was ? was.snap : raw ? vet({ status: "fixture", ...raw }, ms) : null;
    st.trip = { ms, snap };
    if (raw !== undefined && st.aside) st.aside(!!raw);
    st.timeFrom = easeStart(st.skyMs, ms);
    st.timeAt = freeze || !ease ? -1e9 : perf.now();
    st.timeEase = ease || 1;
    if (!was || was.snap !== snap) showClock();
    st.minute = NaN;
    kick();
  }
  // view: { at, to: [lat, lon, km above the sea], fov }, or null for the page's own
  function turnTo(view) {
    const km = ([lat, lon, h]) => [...toKm(lon, lat, wideT.lon0, wideT.lat0), h];
    if (!view && !st.view) return;
    // another place starts straight ahead, not where the last one was turned to
    reset(st.orbit);
    st.viewFrom = st.shown;
    // on a lookout the camera turns about the eye: it looks at a point close by
    // in that direction, as a drag swings it around what it looks at
    const eye = view && km(view.at), to = view && km(view.to);
    const near = view && view.stand ? STAND_KM / Math.hypot(...to.map((v, i) => v - eye[i])) : 1;
    st.view = view && { name: "record", eye, look: to.map((v, i) => eye[i] + (v - eye[i]) * near), fov: view.fov, dusk: 0, frame: 0, sight: !!view.sight, stand: !!view.stand, center: true, hfovPhone: 46, phoneLift: -0.15 };
    st.viewAt = perf.now();
    kick();
  }
  function comeBack() {
    turnTo(null);
    if (!st.trip) return;
    st.trip = null;
    st.timeFrom = easeStart(st.skyMs, wallNow());
    st.timeAt = freeze ? -1e9 : perf.now();
    st.timeEase = TIME_EASE_MS;
    st.minute = NaN;
    showClock();
    kick();
  }
  function showClock() {
    set("worldClock", !st.trip ? "now" : st.trip.snap ? "recorded" : "moment");
    applyWx();
  }
  // the time machine (moments.js): its code and days load when it is opened
  async function timeMachine() {
    if (st.pastOpen) return st.pastOpen.close();
    if (timeBtn.getAttribute("aria-busy") === "true") return;
    settle(0);
    timeBtn.setAttribute("aria-busy", "true");
    // a slow line: the button says so, and a visitor who has moved on
    // meanwhile is left alone
    const name = timeBtn.textContent;
    const at = win.scrollY;
    const held = doc.activeElement;
    const wait = win.setTimeout(() => { timeBtn.textContent = "Loading…"; }, 300);
    const ready = () => {
      win.clearTimeout(wait);
      timeBtn.textContent = name;
      timeBtn.removeAttribute("aria-busy");
      st.pastWait = null;
    };
    st.pastWait = ready;
    try {
      const m = await load(root.dataset.worldMomentsSrc);
      ready();
      if (st.lost || doc.activeElement !== held || Math.abs(win.scrollY - at) > 100) return;
      timeBtn.removeAttribute("title");
      st.record = m;
      renderer.setRecord(m.layer);
      // the hero card lies over the sky a recorded day is about: it steps aside
      // as in explore, on a phone from the start, and comes back with the present
      const small = st.w <= 760 || st.h <= 500;
      const story = st.mode === "story";
      st.pastOpen = m.open({
        panel: pastEl, button: timeBtn, get: (u) => get(u, "json"), index: root.dataset.worldMoments, now: wallNow, travel, alone: () => st.alone || (small && story),
        closed: () => {
          st.pastOpen = st.aside = null;
          comeBack();
          showClock();
          set("worldPast", "");
          if (st.alone) setMode("story");
          st.alone = false;
        },
      });
      if (story) {
        st.aside = (on) => {
          if (st.alone === (on || small)) return;
          st.alone = on || small;
          set("worldPast", st.alone ? "alone" : "open");
          setMode(st.alone ? "explore" : "story");
        };
      }
      st.alone = small && !!st.aside;
      set("worldPast", st.alone ? "alone" : "open");
      if (st.alone) setMode("explore");
      showClock();
    } catch (e) {
      // offline or blocked: the button stays and can be tried again
      ready();
      timeBtn.title = "The time machine could not be loaded";
    }
  }
  // town lights (VIIRS radiance, built once; data-world-lights on the hero),
  // asked for once, and only when the real sky has the lamps on. Ground
  // lights on every live tier, the sky glow from tier 2. No asset, or a bad
  // one: no lights, the rest of the scene carries on.
  function loadLamps() {
    if (st.lampsReq || !root.dataset.worldLights) return;
    st.lampsReq = true;
    get(root.dataset.worldLights).then((buf) => {
      if (st.lost) return;
      st.lampGrid = decodeLamps(buf);
      st.sources = glowSources(st.lampGrid, wideT.lon0, wideT.lat0);
      st.towns = glowTowns(st.sources);
      drapeLamps();
    }).catch(() => {});
  }
  // the points lie on the finest grid loaded; a tier change thins or fills them
  function drapeLamps() {
    if (!st.lampGrid) return;
    // with the streets loaded they stand along them (a later call replaces this one)
    const turn = ++st.lampTurn;
    if (st.roads && st.tier > 1) return void strungLamps(turn).catch(() => {});
    showLamps(lampPoints(st.lampGrid, st.ground, wideT.lon0, wideT.lat0, TIERS[st.tier].lampCap));
  }
  async function strungLamps(turn) {
    const place = await steps(streetLights(st.roads));
    const pts = await steps(lampSteps(st.lampGrid, st.ground, wideT.lon0, wideT.lat0, TIERS[st.tier].lampCap, place));
    if (!st.lost && turn === st.lampTurn) showLamps(pts);
  }
  function showLamps(pts) {
    renderer.setLamps(pts);
    if (renderer.oom()) return stop("gpu-oom");
    set("worldLamps", String(pts.length / 5));
    kick();
  }
  // standing trees (trees.js; data-world-trees="0" turns them off)
  function treesFor(c, now) {
    st.planting = false;
    if (st.tier < 2 || !st.forest) return null;
    // a pinned page draws one picture: every tile at once
    const T = st.forest.pick(c, hAt(c.eyeR[0], c.eyeR[1]) / 1000, st.tier, canvas.height, now, !!freeze);
    st.planting = T.pending > 0;
    const n = String(T.total);
    if (root.dataset.worldTreeCount !== n) set("worldTreeCount", n);
    const h = String(T.homes);
    if (root.dataset.worldHouses !== h) set("worldHouses", h);
    return T;
  }
  // let go of every tree (the lowest tier, or the scene has stopped)
  function clearForest() {
    if (st.forest) renderer.dropTiles(st.forest.clear());
  }
  // the frame's share: how bright the lamps are, and the glow around the eye
  // (worked out again when it has moved half a kilometre)
  function townFrame(c, through) {
    if (!st.lampGrid) return { lamps: 0, town: null };
    const lamps = lampsOn(st.sky.sun.alt);
    const k = TIERS[st.tier].skyGlow ? glowOn(st.sky.sun.alt, st.sky.moon) * through : 0;
    let town = null;
    if (k > 0) {
      const x = c.eye[0];
      const n = -c.eye[2];
      if (!st.town || Math.hypot(x - st.town.x, n - st.town.n) > 0.5) st.town = { x, n, az: glowProfile(st.sources, x, n) };
      town = { k, az: st.town.az, over: st.towns };
    }
    const seen = town ? (k * Math.max(...town.az)).toFixed(2) : "0.00";
    if (root.dataset.worldSkyGlow !== seen) set("worldSkyGlow", seen);
    return { lamps, town };
  }

  // tier changes: pixels, frame cap and weather budget follow at once; grids
  // loaded for a higher tier stay (reloading would cost more than it saves)
  function setTier(t, reason, keep) {
    st.tier = t;
    st.tierState = { ...st.tierState, tier: t };
    st.dprCap = 0;
    set("worldTier", String(t));
    set("worldTierReason", reason);
    if (keep && !forced) writeSession(win, { tier: t, reason });
    resize();
    applyWx();
    drapeLamps();
    showLand();
    // a lower tier drops the extra geometry and the big maps at once
    if (t < 2) clearForest();
    if (st.feed && t < 2) st.feed.stop();
    if (st.flat && t > 1) st.flat.stop();
    const grid = t > 1 ? st.feed : st.flat;
    if (grid && grid.state() !== "live") askClouds();
    if (!TIERS[t].fineCore && root.dataset.worldFine === "1") {
      renderer.setFine(null);
      renderer.setRoute(ribbon(p3, ROUTE_W));
      set("worldFine", "0");
    }
    if (!TIERS[t].detail) {
      // what is still on its way is not wanted any more
      if (detailAbort) detailAbort.abort("gone");
      renderer.setDetail(null);
      st.detailTier = 0;
      set("worldDetail", "none");
    }
    else loadDetail();
    if (!TIERS[t].milkyWay && st.mwReq) { renderer.setMilkyWay(null); st.mw = false; st.mwReq = false; }
    refill();
    kick();
  }
  st.setTier = setTier;
  // Quality: Auto, Low, High (remembered); Auto goes back to measuring
  const qualityBtn = doc.querySelector("button[data-world-quality]");
  if (qualityBtn) {
    const label = { auto: "Auto", low: "Low", high: "High" };
    const show = (q) => {
      qualityBtn.textContent = "Quality: " + label[q];
      qualityBtn.setAttribute("aria-label", "Rendering quality: " + label[q]);
    };
    qualityBtn.hidden = false;
    show(quality);
    on(qualityBtn, "click", () => {
      const cur = readChoice(win);
      const next = CHOICES[(CHOICES.indexOf(cur) + 1) % CHOICES.length];
      try { win.localStorage.setItem("terrain-quality", next); } catch (e) { /* storage blocked */ }
      try { win.sessionStorage.removeItem("terrain-tier"); } catch (e) { /* storage blocked */ }
      show(next);
      // takes effect fully on the next visit (grids); pixels and budgets now
      const t = choiceTier(next) || 2;
      setTier(t, "choice-" + next, false);
    });
  }
  st.setMode = setMode;
  resize();
  loop();

  // finer core grid once the probe frames are done (they must measure the
  // steady state, not an upload)
  const loadCore = () => Promise.all([
    get(small ? root.dataset.worldCoreSmall : root.dataset.worldCore),
    // the ground around Bend, as fine as the mountains: without it that part
    // stays at 250 m
    small || !root.dataset.worldTownGround ? null : get(root.dataset.worldTownGround).then((b) => steps(decoding(b))).catch(() => null),
  ]).then(async ([buf, townT]) => {
    if (st.lost || !buf) return;
    const t = await steps(decoding(buf));
    const m = await build(t);
    const town = townT && { t: townT, mesh: await build(townT) };
    if (st.lost) return;
    soften();
    coreT = t;
    renderer.setGrid("core", t, m, EXAG, town);
    townGround = townT;
    newGround(hAt);
    placeCamera(st.lowSky);
    if (renderer.oom()) return stop("gpu-oom");
    kick();
    loadDetail();
  }).catch(() => {}).then(() => {
    st.coreDone = true;
    plantForest();
  });
  // finer terrain last, by tier: tier 2 the 25 m detail maps, tier 3 the
  // 12.5 m maps and the 30 m core mesh. Nothing for tier 1, Save-Data or
  // phones' coarse pointers at tier 3; all of it stops with the world.
  let detailAbort = null;
  function loadDetail() {
    const tier = TIERS[st.tier];
    if (st.lost || !coreT || !tier.detail || env.saveData || !detailMatches(coreT) || st.detailTier >= tier.detail) return;
    const caps = { maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), gl2: true, saveData: env.saveData, coarse: env.coarse, deviceMemory: env.deviceMemory };
    // tier 3 is a measured result, so it needs no memory hint (Safari and
    // Firefox report none): only the texture size limits the 12.5 m maps
    let name = tierFor(caps);
    if (!name) return;
    name = tier.detail >= 3 && !env.coarse && caps.maxTextureSize >= 2490 ? "t3" : "t2";
    st.detailTier = name === "t3" ? 3 : 2;
    // one set at a time: an older one must not land on top of this one
    // (a reason of our own: the browser's error would keep the call stack, and
    // with it the scene, in memory)
    if (detailAbort) detailAbort.abort("gone");
    detailAbort = new win.AbortController();
    const signal = detailAbort.signal;
    const plan = uploadPlan(name, { gl2: true, maxAnisotropy: 4 });
    const load = (src) => win.fetch(src, { priority: "low", signal })
      .then((r) => {
        if (r.ok === false) throw new Error("HTTP " + r.status);
        return r.blob();
      })
      .then((b) => win.createImageBitmap(b, plan.decode));
    const src = root.dataset["worldDetail" + name.toUpperCase()];
    // the same maps in a smaller file first; a browser that cannot read it gets
    // the usual one
    const next = root.dataset[name === "t3" ? "worldDetailNext" : "worldDetailNextT2"];
    const orUsual = (e) => {
      if (signal.aborted) throw e;
      return load(src);
    };
    (next ? load(next).catch(orUsual) : load(src))
      .then((img) => {
        if (signal.aborted) return;
        renderer.setDetail({ img, plan, params: glParams(gl, plan), rect: detailRect(coreT) });
        if (img.close) img.close();
        if (renderer.oom()) return stop("gpu-oom");
        set("worldDetail", name);
        kick();
        if (tier.fineCore && !small && root.dataset.worldCoreFine) return get(root.dataset.worldCoreFine).then(async (buf) => {
          if (signal.aborted || !buf || TIERS[st.tier].fineCore !== true) return;
          const ft = await steps(decoding(buf));
          const m = await build(ft);
          if (signal.aborted) return;
          renderer.setFine(m, ft);
          if (renderer.oom()) return stop("gpu-oom");
          // the route follows the finer surface it now lies on
          renderer.setRoute(ribbon(drape(catmull(ROUTE_PTS, 0.08), (x, n) => heightAt(ft, x, n) || hAt(x, n)), ROUTE_W));
          newGround((x, n) => heightAt(ft, x, n) || hAt(x, n));
          set("worldFine", "1");
          kick();
        });
      })
      .catch(() => { if (!signal.aborted) st.detailTier = 0; });
  }
  // lakes and rivers (USGS NHD, built once; data-world-water on the hero),
  // asked for once after the probe on every live tier; rivers drape on the
  // finest grid loaded and follow it when a finer one lands. No asset, or a
  // bad one: no water, the rest of the scene carries on.
  let water = null;
  let banks = null;
  let riverSegs = null;
  const newGround = (h) => {
    st.ground = h;
    st.grounds++;
    drapeLamps();
    // the trees stand on it in their shader; the buildings move onto it
    if (st.forest) st.forest.reground();
    drapeRivers();
    drapeRoads();
  };
  const drapeRivers = () => {
    if (!water) return;
    const m = riverMesh(water, st.ground, undefined, banks && banksAt(banks));
    if (banks) renderer.setWater("banks", banksMesh(banks, st.ground));
    riverSegs = m.segs;
    renderer.setWater("rivers", m);
    // a new mesh is plain: give it the gauges' looks again
    flowKey = "";
    lookRivers();
  };
  // live water (data-world-flow="0" and data-world-ice="0" keep it plain):
  // the looks are uploaded only when their inputs change
  // the first applyWx fills this before any water can be loaded
  let live = { gauges: null, temps: null };
  let flowKey = "";
  let iceKey = "";
  let lakes = null;
  function lookRivers() {
    if (!riverSegs) return false;
    const key = live.gauges ? live.gauges.map((g) => `${g.id}:${g.cfs}:${g.pct}`).join() : "";
    if (key === flowKey) return false;
    flowKey = key;
    renderer.setWaterLook("rivers", key ? riverAttr(water, riverSegs, live.gauges, wideT.lon0, wideT.lat0) : null);
    return true;
  }
  function lookLakes(snow) {
    if (!water) return false;
    const t = live.temps;
    const key = t ? `${t.from} ${t.c.join()} ${snow ? snow.time : ""}` : "";
    if (key === iceKey) return false;
    iceKey = key;
    lakes = key ? lakeState(water, t, snowAt(snow), wideT.lon0, wideT.lat0) : null;
    renderer.setWaterLook("lakes", lakes && lakes.attr);
    return true;
  }
  // the looks and the readout lines for this snapshot
  function showWater(snap) {
    live = waterScene(snap, { flow: wxOn && !st.wxBroken && root.dataset.worldFlow !== "0", ice: wxOn && !st.wxBroken && root.dataset.worldIce !== "0", low: st.tier === 1, mode: clockMode() });
    const r = lookRivers();
    const l = lookLakes(snap && snap.snow);
    set("worldFlowState", live.flowState);
    set("worldIceState", lakes ? (lakes.frozen ? "frozen" : "open") : live.iceState);
    set("worldIceLakes", String(lakes ? lakes.frozen : 0));
    return { changed: r || l, lines: [live.line, lakes ? iceLine(lakes, live.temps) : ""].filter(Boolean) };
  }
  // the banks of the river through Bend and the small ponds (data-world-river):
  // without them the river is a line of one width
  function loadBanks() {
    if (small || !root.dataset.worldRiver) return;
    get(root.dataset.worldRiver).then((buf) => {
      if (st.lost) return;
      banks = decodeWater(buf);
      drapeRivers();
      if (renderer.oom()) return stop("gpu-oom");
      set("worldBanks", String(banks.lakes.length));
      kick();
    }).catch(() => {});
  }
  function loadWater() {
    if (!root.dataset.worldWater) return;
    get(root.dataset.worldWater).then((buf) => {
      if (st.lost) return;
      water = decodeWater(buf);
      renderer.setWater("lakes", lakeMesh(water));
      drapeRivers();
      if (renderer.oom()) return stop("gpu-oom");
      set("worldLakes", String(water.lakes.length));
      set("worldRivers", String(water.rivers.length));
      loadBanks();
      applyWx();
      kick();
    }).catch(() => {});
  }
  // the ground's colour from the pictures (shaders.js; data-world-land-src
  // on the hero), asked for once after the probe on every live tier. Above the
  // lowest one the trees, buildings and streets come with it. No picture, or
  // another one than the code knows: the height bands stay.
  function showLand() {
    const full = st.tier > 1;
    if (!st.land || st.landFull === full) return;
    st.landFull = full;
    if (full) {
      plantForest();
      loadTown();
      drapeRoads();
    }
    if (renderer.oom()) return stop("gpu-oom");
    set("worldLand", full ? "full" : "low");
    kick();
  }
  // the trees and buildings stand on the core grid once it is here (or did not
  // come): planted on the wide grid, every tile of them would be made, sent to
  // the graphics card and moved onto the new ground again a second later. The
  // buildings' file may come first (loadTown); they are handed over here
  function plantForest() {
    if (st.forest || !st.landFull || !st.coreDone || st.lost) return;
    const trees = root.dataset.worldTrees !== "0" && root.dataset.worldForest;
    st.forest = createForest(trees ? pieces(trees) : null, (x, n) => st.ground(x, n), kick);
    if (st.buildings) st.forest.setTown(st.buildings);
    kick();
  }
  // the buildings (homes.bin, on the hero in data-world-homes) and the streets
  // (roads.bin, data-world-roads; both town.js), asked for once and only above
  // the lowest tier. No asset, or a bad one: none of them.
  // data-world-town="0" turns both off
  function loadTown() {
    if (st.roadsReq || root.dataset.worldTown === "0") return;
    st.roadsReq = true;
    if (root.dataset.worldHomes) {
      const town = createTown(pieces(root.dataset.worldHomes), TILE_KM, kick);
      town.open.then(() => {
        st.buildings = town;
        if (st.forest) st.forest.setTown(town);
      }).catch(() => {});
    }
    if (!root.dataset.worldRoads) return;
    get(root.dataset.worldRoads).then(async (buf) => {
      const roads = await steps(cut(decodeRoads(buf)));
      if (st.lost) return;
      st.roads = roads;
      drapeLamps();
      return drapeRoads();
    }).catch(() => {});
  }
  // the streets lie on the finest grid loaded; worked out in steps, and again
  // when the ground changed meanwhile
  const drapeRoads = () => layRoads().catch(() => {});
  async function layRoads() {
    const on = st.grounds;
    if (!st.roads || st.roadsOn === on || st.tier < 2) return;
    st.roadsOn = on;
    const data = await steps(roadData(st.roads, st.ground));
    if (st.lost || st.roadsOn !== on) return;
    renderer.setRoads(data);
    if (renderer.oom()) return stop("gpu-oom");
    set("worldStreets", String(data.length / ROAD_FLOATS));
    kick();
  }
  function loadLand() {
    const src = (small && root.dataset.worldLandSmall) || root.dataset.worldLandSrc;
    if (!src) return;
    win.fetch(src, { priority: "low", signal: until(ASSET_TIMEOUT_MS) }).then((r) => {
      if (r.ok === false) throw new Error("HTTP " + r.status);
      return r.blob();
    }).then((b) => win.createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" })).then((img) => {
      if (st.lost || !landMatches(img)) return;
      soften();
      renderer.setLand({ img, season: season(wallNow()) });
      if (img.close) img.close();
      st.land = true;
      showLand();
    }).catch(() => {});
  }
  // live weather, last: after the probe and the core grid request. One
  // request to our own origin per WX_REFRESH_MS while visible; none when
  // hidden, stopped, off (data-world-weather="0") or without animation.
  const wxEl = doc.querySelector("[data-world-wx-text]");
  const nowEl = doc.querySelector("[data-world-now]");
  if (nowEl) on(nowEl, "click", (e) => pressReading(nowEl, e.target));
  const wxOn = st.anim && root.dataset.worldWeather === "1";
  let wxAbort = null;
  let wxTimer = 0;
  st.snap = null;
  st.wx = null;
  // what the scene shows: now, a moment of today (no weather) or a recorded one
  const clockMode = () => (st.trip && !st.trip.snap ? "moment" : "now");
  const momentNow = () => (st.trip ? st.trip.ms : wallNow());
  // applyWx never throws out: a snapshot the scene cannot use (or weather
  // programs that do not compile) turns weather off for this page view
  // the cloud grid: only where volumes are drawn, only for now
  if (wxOn && root.dataset.worldVolumes !== "0") st.feed = createFeed({ win, renderer, later, ground: hAt, url: root.dataset.worldCloudsSrc || "/api/clouds", now: wallNow, again: askClouds, before: () => soften(), onChange: () => { set("worldCloudVolumes", st.feed.state()); applyWx(); kick(); } });
  // the lowest tier: the same grid places its one sheet (no volumes, no ray march)
  if (st.feed) st.flat = createFeed({ win, renderer, later, ground: hAt, url: root.dataset.worldCloudsSrc || "/api/clouds", now: wallNow, again: askClouds, flat: true, load: () => import("./cloudsheet.js").then((m) => [null, m]), onChange: () => { set("worldCloudSheet", st.flat.state()); applyWx(); kick(); } });
  function applyWx() {
    try {
      showWx();
    } catch (e) {
      st.wxBroken = true;
      st.snap = null;
      st.wxFrame = null;
      st.snowFrame = null;
      st.smokeK = 0;
      try {
        renderer.setWeather(null);
        renderer.setClouds(null);
      } catch (e2) { /* nothing was drawn */ }
      st.fireTex = null;
      try { renderer.setFires(null); } catch (e2) { /* nothing was drawn */ }
      st.inv = null;
      st.aurora = null;
      st.wx = null;
      try { showWx(); } catch (e3) { /* the scene stays clear */ }
      set("worldWx", "error");
    }
  }
  function showWx() {
    // no copy yet and the request failed: unavailable (not "loading" forever)
    const past = st.trip && st.trip.snap;
    const snap = past || st.snap || (st.wxFailed ? WX_UNAVAILABLE : null);
    // in a valley's fog the volumes are not drawn, so the readout has the sheet's words
    const foggy = () => inversionScene(snap, { enabled: root.dataset.worldInversion !== "0", mode: clockMode() }).sigma > 0;
    const solid = solidNow() && !foggy() && { solid: st.feed.line(wallNow(), ago), over: st.feed.cover() };
    const wx = wxScene(snap, { enabled: wxOn && !st.wxBroken, mode: clockMode(), now: momentNow(), ...solid });
    const was = st.wx;
    st.wx = wx;
    // the grid's sheet, on the lowest tier, for now
    const sheet = st.flat && st.tier === 1 && !st.trip && wx.active ? st.flat.sheet(wallNow()) : null;
    const sheetWas = st.sheet;
    st.sheet = sheet;
    st.sheetWx = sheet ? { ...wx, cover: sheet.cover, baseKm: sheet.baseKm } : null;
    // snow on the ground (data-world-snow="0" keeps the fixed line)
    const sn = snowScene(snap, { enabled: wxOn && !st.wxBroken && root.dataset.worldSnow !== "0", mode: clockMode() });
    const snWas = st.snow;
    st.snow = sn;
    set("worldSnowCover", sn.state);
    if (!snWas || snWas.tex !== sn.tex) renderer.setSnow(sn.tex ? { tex: sn.tex, geo: snowGeo(snap.snow, wideT.lon0, wideT.lat0) } : null);
    // roofs turn white with the snow lying in Bend (1,100 m): from 2 to 8 cm
    st.roofSnow = sn.mode ? Math.min(1, Math.max(0, (snowAt(snap.snow)(BEND.lat, BEND.lon, 1100) - 20) / 60)) : 0;
    st.snowFrame = sn.mode ? { mode: sn.mode, fit: sn.fit, crest: toKm(SHADOW_LON, wideT.lat0, wideT.lon0, wideT.lat0)[0] } : null;
    // the snow line joins a shown readout; with the weather unavailable the
    // readout stays hidden (no box over the peak labels) and the snow is drawn
    const sm = smokeScene(snap, { enabled: wxOn && !st.wxBroken, mode: clockMode() });
    const smWas = st.smokeK;
    st.smokeK = sm.k;
    set("worldSmoke", sm.state);
    // active fires (NASA FIRMS): a glow at each detection's pixel
    const fi = fireScene(snap, { enabled: wxOn && !st.wxBroken, mode: clockMode(), now: momentNow(), lon0: wideT.lon0, lat0: wideT.lat0, tier: st.tier });
    const fiWas = st.fireTex || null;
    st.fireTex = fi.tex;
    if (fiWas !== fi.tex) renderer.setFires(fi.tex);
    // a recorded day burns along the edge of the marks (record.js)
    // rebuilt when the marks change, and when one is too old to burn
    const alight = past && fi.tex && st.record ? past.fires.d.filter((v) => v[4] <= st.record.ACTIVE_MIN).length : -1;
    if (st.record && (fiWas !== fi.tex || st.alight !== alight)) {
      st.alight = alight;
      st.front = alight >= 0 ? st.record.fronts(past.fires.d, wideT.lon0, wideT.lat0, hAt) : null;
      renderer.setFront(st.front);
    }
    set("worldFires", fi.state);
    set("worldFireCount", String(fi.count));
    // a valley inversion (data-world-inversion="0" turns it off)
    const iv = inversionScene(snap, { enabled: wx.active && root.dataset.worldInversion !== "0", mode: clockMode() });
    const ivWas = st.inv;
    st.inv = iv;
    set("worldInversionState", iv.state);
    // volumes know their base over each place. Of the sheet, a layer whose height
    // nobody measured is not drawn from above, so there is nothing to go under
    placeCamera(wx.active && solidNow() && !(iv.sigma > 0) ? st.feed.sky() : sheet ? (iv.sigma > 0 ? null : st.flat.sky()) : wx.active && wx.cover > 0 && wx.baseKm != null && !wx.floor
      ? { baseKm: wx.baseKm, over: wx.sat ? satOver(wx.satField, satBox(wx.satField, wideT.lon0, wideT.lat0)) : () => wx.cover } : null);
    renderer.setInversion(iv.sigma > 0 ? { west: toKm(CREST_LON, wideT.lat0, wideT.lon0, wideT.lat0)[0] } : null);
    const wa = showWater(snap);
    // northern lights, only with live weather: without it the cloud over them is
    // unknown. The state is published with the next frame (draw)
    const au = auroraScene(snap, { enabled: wx.active || wx.state === "moment" || !!past, mode: clockMode() });
    const auWas = st.aurora;
    st.aurora = au;
    const extra = [iv.line, sn.line, sm.line, fi.line, au.line, ...wa.lines].filter(Boolean);
    const lines = extra.length && wx.lines.length ? [...wx.lines, ...extra] : wx.lines;
    set("worldWx", past ? "recorded" : wx.state);
    root.dataset.worldWxPrecip = wx.active ? wx.precipSource : "none";
    root.dataset.worldWxEcho = String(wx.active ? wx.echo : 0);
    root.dataset.worldWxSky = wx.active ? wx.cloudSource || "none" : "none";
    root.dataset.worldWxCloud = wx.active && wx.cover > 0 ? `${Math.round(wx.cover * 100)}% ${wx.baseKm != null ? Math.round(wx.baseKm * 1000) + " m" : "base unknown"}` : "none";
    if (wxEl) {
      // the time machine's own panel says what is known of its moment
      wxEl.hidden = !lines.length || !!st.pastOpen;
      wxEl.replaceChildren(...lines.map((t, i) => {
        const sp = doc.createElement("span");
        sp.className = "wx-line" + (i ? " wx-src" : "");
        sp.textContent = t;
        return sp;
      }));
    }
    if (nowEl) {
      const live = !st.trip && !st.pastOpen && (wx.active || wx.state === "fixture");
      const extra = [
        // the lights only at an hour and under a sky that could show them
        [au, "northern lights possible", au.line && st.sky.sun.alt < -8 && !(wx.cover > 0.5)],
        [fi, "fires on the map", fi.line], [sm, "smoke aloft", sm.line, sm.line && snap.smoke.time], [iv, "cold air in the valley", iv.line, iv.line && snap.inversion.time],
      ].find((x) => x[2]);
      const high = nowEl.offsetHeight;
      renderReadings(nowEl, live ? readings(snap, { now: wallNow(), denied: wx.denied, line: sn.mode ? snowLineM(snap.snow, (x, n) => heightAt(wideT, x, n), wideT.lon0, wideT.lat0) : null, extra: extra && { text: extra[1], time: extra[3], detail: extra[0].line.charAt(0).toUpperCase() + extra[0].line.slice(1) + "." } }) : [], wx.state === "fixture" ? "Test data" : "Bend now");
      // the row takes its new place with the text, not a frame later
      if (nowEl.offsetHeight !== high) measure();
    }
    if (wx.active && (wx.tex || wx.sat || sheet)) {
      if (!was || was.tex !== wx.tex || was.sat !== wx.sat || st.wxTier !== st.tier || sheetWas !== sheet) {
        st.wxTier = st.tier;
        const geo = texGeo(snap, wideT.lon0, wideT.lat0);
        const tier = TIERS[st.tier];
        const block = Math.max(tier.rainBlock, small ? 2 : 1);
        renderer.setWeather(wx.tex ? { tex: wx.tex, geo, curtains: curtains(wx.tex, geo, block, tier.rainMax), block } : null);
        // the lowest tier keeps the sheet and drops its detail and shadows
        const box = wx.sat && satBox(wx.satField, wideT.lon0, wideT.lat0);
        renderer.setClouds(sheet ? { tex: sheet, box: sheet.box, grid: true } : box ? { tex: wx.sat, box, detail: st.tier > 1 } : null);
      }
      const sl = wx.snowKm != null ? wx.snowKm : SNOW_KM;
      const slant = wx.wind ? [(wx.wind[0] / Math.hypot(wx.wind[0], wx.wind[1] || 1e-9)) * 0.25, (wx.wind[1] / Math.hypot(wx.wind[0] || 1e-9, wx.wind[1])) * 0.25] : [0, 0];
      // a deck is drawn at any known base; the curtains reach it only when a
      // station measured it (a forecast-only base is a lower bound, so the
      // renderer does not draw that sheet from above)
      st.wxFrame = { cover: sheet ? sheet.cover : wx.cover, deckKm: sheet ? sheet.baseKm : wx.baseKm || 0, topKm: wx.cloudSource && !wx.floor ? wx.baseKm || 0 : 0, floor: !sheet && wx.floor, snowKm: sl, slant };
    } else {
      if (was && was.active) {
        renderer.setWeather(null);
        renderer.setClouds(null);
      }
      st.wxFrame = null;
    }
    // redraw only for a real change, and never for a hidden page
    if (st.visible && (!was || was.state !== wx.state || was.tex !== wx.tex || was.sat !== wx.sat || was.cover !== wx.cover || was.baseKm !== wx.baseKm || !snWas || snWas.state !== sn.state || snWas.tex !== sn.tex || String(snWas.fit) !== String(sn.fit)) || smWas !== sm.k || fiWas !== fi.tex || wa.changed || (ivWas && ivWas.line) !== iv.line) kick();
    else if (st.visible && (!auWas || auWas.state !== au.state || auWas.k !== au.k || auWas.green !== au.green)) kick();
  }
  // a snapshot checked field by field, against its own time (now: ours); null
  // when it cannot be used at all
  function vet(raw, now) {
    const v = validSnapshot(raw, now);
    if (!v) return null;
    const at = Date.parse(v.now);
    const rec = raw.status === "fixture";
    for (const [k, valid] of [["snow", validSnow], ["smoke", validSmoke], ["fires", validFires], ["inversion", validInversion], ["flow", validFlow], ["lakeTemp", validTemps], ["aurora", validAurora]]) {
      const x = valid(raw[k], at, rec);
      if (x) v[k] = x;
    }
    return v;
  }
  // the cloud grid, with every weather report and when the quality comes up. A
  // reader who stopped at three pictures on the way has had this page's weight
  // already: the sheet stays (home-weight.test.js)
  function askClouds() {
    if (!st.feed || !st.snap || !st.visible || st.lost || doc.querySelectorAll(".vista[data-near]").length >= 3) return null;
    if (st.tier > 1) return st.feed.ask();
    // the lowest tier never waits for it: it comes after the first picture
    // (tier 0 has stopped the scene)
    later(st.flat.ask, 0);
    return null;
  }
  // the first weather is there: drawn once under the still, then shown
  function showSky() {
    if (root.dataset.world === "live" || st.lost || !st.probe.length) return;
    draw(perf.now());
    reveal();
  }
  function wxFetch() {
    wxTimer = 0;
    if (!wxOn || st.wxBroken || st.lost || !st.visible) return;
    const ac = (wxAbort = new win.AbortController());
    // slow or hanging: give up after WX_TIMEOUT_MS
    const to = win.setTimeout(() => ac.abort(), WX_TIMEOUT_MS);
    const done = () => {
      win.clearTimeout(to);
      if (wxAbort === ac) wxAbort = null;
    };
    win.fetch(root.dataset.worldWeatherSrc || "/api/weather", { priority: "low", signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then(async (snap) => {
        done();
        await st.skyBuilt;
        if (st.lost) return;
        const v = vet(snap, wallNow());
        // a snapshot the client cannot use counts as a failed request: the
        // last good copy stays until it ages out
        if (!v) throw new Error("invalid weather snapshot");
        if (!st.snap) soften();
        st.snap = v;
        // age by our own monotonic clock as well as the server's
        st.snapAt = perf.now();
        st.wxFailed = false;
        applyWx();
        // the still gives way once: to the scene with its clouds, if they come in time
        const grid = askClouds();
        if (grid) grid.then(showSky);
        else showSky();
        wxTimer = win.setTimeout(wxFetch, WX_REFRESH_MS);
      })
      .catch(() => {
        // 5xx, bad JSON, timeout, offline: keep the last good copy (the scene
        // drops it once it is older than wx.MAX_AGE_MS) and ask again later.
        // Called off because the page was hidden: no failure, wxVisible asks
        const off = ac.signal.reason === "hidden";
        done();
        if (st.lost || off) return;
        st.wxFailed = true;
        applyWx();
        showSky();
        wxTimer = win.setTimeout(wxFetch, WX_REFRESH_MS);
      });
  }
  function wxStop() {
    if (wxAbort) wxAbort.abort("hidden");
    if (wxTimer) win.clearTimeout(wxTimer);
    wxAbort = null;
    wxTimer = 0;
  }
  // hidden: stop asking; visible again: ask now if the copy is old
  function wxVisible() {
    if (!wxOn || !st.wxStarted) return;
    if (!st.visible) return wxStop();
    if (!wxAbort && !wxTimer) {
      // the larger of two ages: the monotonic one (wall clock jumps) and the
      // server-relative one (a device that slept, where performance.now paused)
      const age = st.snap && st.snapAt != null ? Math.max(perf.now() - st.snapAt, wallNow() - st.snap.skewMs - Date.parse(st.snap.now)) : Infinity;
      if (age > WX_REFRESH_MS) wxFetch();
      else wxTimer = win.setTimeout(wxFetch, WX_REFRESH_MS - age);
    }
  }
  // back online after a failed request: ask now instead of at the next refresh
  onOnline = () => {
    if (!wxOn || !st.wxStarted || st.lost || !st.visible || wxAbort || !st.wxFailed) return;
    // a failed request always left a refresh timer: ask now instead
    win.clearTimeout(wxTimer);
    wxFetch();
  };
  on(win, "online", onOnline);
  applyWx();
  const startWx = () => {
    st.wxStarted = true;
    if (wxOn) wxFetch();
  };
  const nightPrograms = () => ["lamps", "stars", ...(TIERS[st.tier].milkyWay ? ["milkyway"] : [])];
  // by day the night's programs are not built: they are when a night comes up,
  // in the background, so that the first night picked in the time machine does
  // not hold the page
  const nightReady = () => {
    if (freeze || st.night === "built") return true;
    if (st.built && !st.night) {
      st.night = "wait";
      whenBuilt(nightPrograms(), () => {
        st.night = "built";
        kick();
      });
    }
    return st.night === "built";
  };
  // the later layers: first their programs, built in the background, then
  // their data, so that no upload keeps the page waiting for the driver
  const whenBuilt = (names, go) => {
    renderer.compile(names);
    const until = perf.now() + BUILD_MS;
    const wait = () => {
      if (st.lost) return;
      if (!renderer.compiled() && perf.now() < until) return later(wait, 16);
      go();
    };
    wait();
  };
  st.afterProbe = () => {
    // during the opening only the weather is asked for: building ground and
    // houses would make it stutter
    if (!st.wxStarted) {
      // asked for while its programs are built, drawn when both are there
      st.skyBuilt = new Promise((ok) => whenBuilt(["deck", "rain"], ok));
      startWx();
    }
    const rest = () => {
      const night = st.sky && st.sky.sun.alt < 0;
      whenBuilt(["lake", "river", ...(st.tier > 1 ? ["inversion", "trees", "roads", "homes"] : []), ...(night ? nightPrograms() : [])], () => {
        st.built = true;
        if (night) st.night = "built";
        loadCore();
        loadWater();
        loadLand();
        watchLongTasks();
        kick();
      });
    };
    if (st.sweep) st.afterSweep = rest;
    else rest();
  };
  // a busy main thread (a slow CPU) shows as long tasks: too much blocking in
  // a window moves the tier down, and below tier 1 the still takes over
  function watchLongTasks() {
    if (freeze || forced || !longTasks) return;
    ltObs = longTasks((list) => {
      if (st.lost) return;
      for (const [at, ms] of list) {
        const r = longTaskStep({ ...st.ltState, tier: st.tier }, at + ms, ms);
        st.ltState = r.state;
        if (!r.changed) continue;
        set("worldLongTaskMs", String(Math.round(r.blockedMs)));
        if (r.state.tier === 0) {
          writeSession(win, { tier: 0, reason: "long-tasks" });
          return stop("long-tasks");
        }
        setTier(r.state.tier, "long-tasks", true);
        // the frame monitor may not raise it again this session
        st.tierState = { ...st.tierState, raised: true, upAt: 0, samples: [] };
      }
    });
    if (ltObs) st.ltState = { tier: st.tier, since: perf.now(), list: [] };
  }
  // a frozen page (tests, stills) draws on demand and may never finish the
  // probe: ask for the weather right away
  if (freeze) startWx();

  return { stop, state: st };
}

// fx.js runs this module in a frame and takes start() from its window
globalThis.startScene = start;
