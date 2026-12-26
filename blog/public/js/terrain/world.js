// The home page world: a fixed full-viewport terrain the résumé scrolls over.
// Loaded with a dynamic import after first paint; static section images stay
// until the first frame is drawn.

import { decode, heightAt } from "./format.js";
import { vertices, triangles } from "./mesh.js";
import { perspective, lookAt, multiply, invert, project } from "./mat.js";
import { decide, readEnv, pixelRatio, slowFirstFrame } from "./caps.js";
import { sectionShots, climbShot, cameraAt, toWorld, orbit, EXAG } from "./shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints, profile } from "./route.js";
import { resolve, themeBlend, firstLight } from "./light.js";
import { occluded, place } from "./labels.js";
import { probe, prepare, createRenderer } from "./gl.js";

export const SNOW_KM = 2.25;
export const TAKEOVER_MS = 600;
const WARM = 3;
const PROBE_FRAMES = 10;
const SLICE_ROWS = 24;

export const themeK = (doc) => (doc.documentElement.dataset.theme === "light" ? 1 : 0);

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

// compose: camera + matrices for one frame. The look point sits right of
// centre on wide screens, where the panels leave the terrain open.
export function compose(shot, size, o = {}) {
  const exag = EXAG;
  const aspect = size.w / Math.max(1, size.h);
  const wide = size.w >= 1000;
  const eyeR = orbit(shot.eye, shot.look, (o.yaw || 0) + (o.px || 0) * 0.035 + Math.sin((o.time || 0) * 0.06) * 0.01, (o.pitch || 0) + (o.py || 0) * 0.012, o.zoom || 1);
  const eye = toWorld(eyeR, exag);
  let look = shot.look;
  let fovY = (shot.fov * Math.PI) / 180 / Math.max(1, Math.min(1.35, 1.6 / aspect));
  if (aspect < 0.9) {
    // portrait phones: keep a usable horizontal angle and, for shots that
    // carry phoneLift, aim higher so the skyline sits under the text
    const hf = ((shot.hfovPhone || 46) * Math.PI) / 180;
    fovY = Math.min(1.3, 2 * Math.atan(Math.tan(hf / 2) / aspect));
    if (shot.phoneLift) {
      const d = Math.hypot(look[0] - shot.eye[0], look[1] - shot.eye[1]);
      look = [look[0], look[1], look[2] + d * shot.phoneLift];
    }
  }
  const target = toWorld(look, exag);
  const proj = perspective(fovY, aspect, 0.05, 220, 0, wide && !o.free && !shot.center ? 0.22 : 0);
  const view = lookAt(eye, target);
  const mvp = multiply(proj, view);
  return { eye, target, exag, mvp, inv: invert(mvp), fovY };
}

export async function start(root, win = window) {
  const doc = root.ownerDocument;
  const host = doc.querySelector(".world");
  const canvas = doc.createElement("canvas");
  canvas.className = "world-canvas";
  canvas.setAttribute("aria-hidden", "true");
  let ctx = null;
  const env = readEnv(win, () => (ctx = probe(canvas)));
  let choice = decide(env);
  if (choice.mode === "gl1" || (choice.mode === "gl2" && !ctx.vtf)) choice = { mode: "static", reason: "no-webgl2" };
  // state on the hero (tests) and on <html> (CSS for the world layer)
  const set = (k, v) => { root.dataset[k] = v; doc.documentElement.dataset[k] = v; };
  set("worldReason", choice.reason);
  if (choice.mode === "static") {
    set("world", "static");
    return null;
  }
  const small = env.coarse || win.innerWidth < 760;
  const perf = win.performance;
  const pause = (ms = 0) => new Promise((r) => win.setTimeout(r, ms));
  const get = (u, kind) => win.fetch(u, { priority: "low" }).then((r) => (kind === "json" ? r.json() : r.arrayBuffer()));
  const gl = ctx.gl;
  const prep = prepare(gl);
  const [wideBuf, peaksDoc] = await Promise.all([get(small ? root.dataset.worldWideSmall : root.dataset.worldWide), get(root.dataset.worldPeaks, "json")]);
  const peaks = peaksDoc.peaks;
  const wideT = decode(wideBuf);
  await pause();
  const build = async (t) => {
    const v = new Float32Array(t.w * t.h * 6);
    for (let r = 0; r < t.h; r += SLICE_ROWS) {
      vertices(t, v, r, Math.min(t.h, r + SLICE_ROWS));
      await pause();
    }
    const tri = triangles(t.w, t.h);
    await pause();
    return [v, tri];
  };
  const [wv, wt] = await build(wideT);
  while (!prep.ready()) await pause(16);
  const renderer = createRenderer(gl, prep.finish());
  renderer.setGrid("wide", wideT, wv, wt, EXAG);
  let coreT = null;
  const hAt = (x, n) => (coreT && heightAt(coreT, x, n)) || heightAt(wideT, x, n);

  // the route and its waypoints
  const wpEls = [...doc.querySelectorAll("[data-waypoint]")];
  const p3 = drape(catmull(ROUTE_PTS, 0.08), hAt);
  const wps = waypoints(p3, wpEls.length);
  renderer.setRoute(ribbon(p3, small ? 0.035 : 0.022));
  const shots = sectionShots(peaks);
  const climb = wps.map((w, i) => climbShot(w, i));
  // waypoint markers and profile marks, built from the job text on the page
  // (title and dates from resume.json); route index 0 is the oldest entry
  const N = wpEls.length;
  const wpList = doc.querySelector(".world-wps");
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
    return li;
  });
  const strip = doc.querySelector("[data-route-profile]");
  if (strip) {
    const pr = profile(p3, wps, 600, 64);
    strip.querySelector("path").setAttribute("d", pr.d);
    const ns = "http://www.w3.org/2000/svg";
    wpEls.forEach((el, p) => {
      const i = N - 1 - p;
      const pt = pr.points[i];
      const g = doc.createElementNS(ns, "g");
      g.setAttribute("data-mark", String(i));
      g.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
      const c = doc.createElementNS(ns, "circle");
      c.setAttribute("r", "3");
      g.appendChild(c);
      const dates = el.querySelector(".tl-dates, .tl-sub-dates");
      const yr = dates && (dates.textContent.match(/\d{4}/) || [])[0];
      if (yr && el.classList.contains("tl-item")) {
        const tx = doc.createElementNS(ns, "text");
        tx.setAttribute("y", "-8");
        tx.textContent = yr;
        g.appendChild(tx);
      }
      strip.appendChild(g);
    });
  }
  host.insertBefore(canvas, host.firstChild);

  const peakEls = new Map();
  doc.querySelectorAll("[data-peak]").forEach((el) => peakEls.set(el.dataset.peak, el));
  const freeze = freezeOf(win);
  const fine = !!(win.matchMedia && win.matchMedia("(pointer: fine)").matches);
  const st = { w: 0, h: 0, dpr: 1, anchors: [], y: 0, px: 0, py: 0, tx: 0, ty: 0, t0: 0, dirty: true, raf: 0, probe: [], lost: false, visible: true,
    day: themeK(doc), dayFrom: themeK(doc), dayTo: themeK(doc), themeAt: -1e9, yaw: 0, pitch: 0, zoom: 1 };
  root.__world = st;

  function measure() {
    const items = [];
    doc.querySelectorAll("[data-shot]").forEach((el) => {
      const r = el.getBoundingClientRect();
      items.push({ shot: el.dataset.shot, top: r.top + win.scrollY, height: r.height });
    });
    wpEls.forEach((el, p) => {
      const r = el.getBoundingClientRect();
      items.push({ waypoint: wpEls.length - 1 - p, top: r.top + win.scrollY, height: r.height });
    });
    st.anchors = anchorsFrom(items, shots, climb, win.innerHeight);
  }

  function resize() {
    st.w = win.innerWidth;
    st.h = win.innerHeight;
    st.dpr = pixelRatio(win.devicePixelRatio, env.coarse);
    canvas.width = Math.round(st.w * st.dpr);
    canvas.height = Math.round(st.h * st.dpr);
    measure();
    st.dirty = true;
  }

  function frameAt(now) {
    const sec = st.t0 ? (now - st.t0) / 1000 : 0;
    const y = freeze ? freeze.y || 0 : win.scrollY + st.h * 0.5;
    const shot = cameraAt(st.anchors, y);
    st.day = themeBlend(st.dayFrom, st.dayTo, now - st.themeAt);
    const c = compose(shot, { w: st.w, h: st.h }, { px: st.px, py: st.py, time: freeze ? 0 : sec, yaw: st.yaw, pitch: st.pitch, zoom: st.zoom, free: st.free });
    const glow = freeze ? 0 : firstLight(sec) * (1 - st.day);
    const L = resolve(st.day, shot.dusk, glow);
    const climbing = shot.waypoint !== undefined;
    return { shot, c, L, climbing, sec };
  }

  function draw(now) {
    const { shot, c, L, climbing, sec } = frameAt(now);
    renderer.draw({ mvp: c.mvp, inv: c.inv, eye: c.eye, exag: c.exag, shadows: true, fogK: small ? [8, 0.022] : [12, 0.014], snowKm: SNOW_KM, contour: 100, route: shot.route ? 1 : 0, routeProgress: climbing ? wps[shot.waypoint].k : 0 }, L);
    root.dataset.worldShot = shot.name;
    if (strip) strip.querySelectorAll("[data-mark]").forEach((g) => g.classList.toggle("is-active", climbing && Number(g.dataset.mark) === shot.waypoint));
    // markers: waypoints and peaks, real DOM positioned from projections
    const size = { w: st.w, h: st.h };
    const vis = (p) => {
      const s = project(c.mvp, p, st.w, st.h);
      return s && s.x > 8 && s.x < st.w - 8 && s.y > 60 && s.y < st.h - 8 && !occluded(c.eye, p, hAt, 0, c.exag, 48) ? s : null;
    };
    markerEls.forEach((el) => {
      const i = Number(el.dataset.wpMarker);
      const w = wps[i];
      const s = w && vis(toWorld([w.x, w.n, w.h + 0.03], c.exag));
      const on = !!s && (climbing || shot.name === "high-vista");
      if (on) el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
      el.classList.toggle("is-on", on);
      el.classList.toggle("is-active", on && climbing && shot.waypoint === i);
    });
    // peaks: stacked labels over summit dots; labels show in the wide shots
    // and on hover or focus
    const named = peaks.filter((p) => p.kind === "summit" && peakEls.has(p.id));
    const placed = place(named.map((p) => ({ ...p, elevM: p.elevM + 20 })), c.mvp, c.eye, size, hAt, 0, c.exag, { lead: 18, lineH: 24, charW: 7, margin: 10 });
    for (const l of placed) {
      const el = peakEls.get(l.id);
      const near = l.visible && l.y > 60;
      if (near) {
        el.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`;
        // label box bottom = dot - 14px - lift = ly + lineH (see place())
        el.style.setProperty("--lift", `${Math.max(0, l.y - l.ly - 38).toFixed(1)}px`);
      }
      el.classList.toggle("is-near", near);
      el.classList.toggle("is-on", near && !!shot.labels);
    }
    return sec;
  }

  function tick(now) {
    st.raf = 0;
    if (!freeze && perf.now() < TAKEOVER_MS) return loop(true);
    if (!st.t0) st.t0 = now;
    st.px += (st.tx - st.px) * 0.08;
    st.py += (st.ty - st.py) * 0.08;
    const a = perf.now();
    const sec = draw(now);
    const n = st.probe.length;
    if (n < PROBE_FRAMES) {
      renderer.sync();
      st.probe.push(perf.now() - a);
      if (n === 0) set("world", "live");
      if (n + 1 === PROBE_FRAMES) {
        const m = st.probe.slice(WARM);
        const avg = m.reduce((x, y2) => x + y2, 0) / m.length;
        set("worldFrameMs", avg.toFixed(2));
        if (slowFirstFrame(avg) && !freeze) return stop("slow-first-frame");
        if (st.afterProbe) st.afterProbe();
      }
    }
    // keep animating while something moves; otherwise wait for an event
    const moving = Math.abs(st.tx - st.px) + Math.abs(st.ty - st.py) > 0.002 || now - st.themeAt < 1200 || sec < 7 || n < PROBE_FRAMES;
    loop(moving && !freeze);
  }

  function loop(again = true) {
    if (again) st.dirty = true;
    if (!st.raf && st.dirty && st.visible && !st.lost) {
      st.dirty = false;
      st.raf = win.requestAnimationFrame(tick);
    }
  }
  const kick = () => { st.dirty = true; loop(); };

  function stop(reason) {
    if (st.raf) win.cancelAnimationFrame(st.raf);
    st.raf = 0;
    st.lost = true;
    renderer.dispose();
    set("world", "static");
    set("worldReason", reason);
    canvas.remove();
    win.removeEventListener("scroll", kick);
    win.removeEventListener("resize", onResize);
    win.removeEventListener("pointermove", onPointer);
    doc.removeEventListener("visibilitychange", onVis);
    mo.disconnect();
    ro.disconnect();
  }

  const onResize = () => { resize(); loop(); };
  const onPointer = (e) => { st.tx = (e.clientX / st.w) * 2 - 1; st.ty = (e.clientY / st.h) * 2 - 1; kick(); };
  const onVis = () => { st.visible = doc.visibilityState !== "hidden"; kick(); };
  const mo = new win.MutationObserver(() => {
    const k = themeK(doc);
    if (k !== st.dayTo) { st.dayFrom = st.day; st.dayTo = k; st.themeAt = perf.now(); kick(); }
  });
  mo.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const ro = new win.ResizeObserver(() => { measure(); kick(); });
  ro.observe(doc.body);
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop("context-lost"); });
  win.addEventListener("pagehide", () => stop("pagehide"), { once: true });
  win.addEventListener("scroll", kick, { passive: true });
  win.addEventListener("resize", onResize);
  if (fine && !freeze) win.addEventListener("pointermove", onPointer, { passive: true });
  doc.addEventListener("visibilitychange", onVis);
  resize();
  loop();

  // finer core grid once the probe frames are done (they must measure the
  // steady state, not an upload)
  const loadCore = () => get(small ? root.dataset.worldCoreSmall : root.dataset.worldCore).then(async (buf) => {
    if (st.lost || !buf) return;
    const t = decode(buf);
    const [cv, ct] = await build(t);
    if (st.lost) return;
    coreT = t;
    renderer.setGrid("core", t, cv, ct, EXAG);
    kick();
  }).catch(() => {});
  st.afterProbe = loadCore;

  return { stop, state: st };
}
