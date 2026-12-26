// Live terrain for the home hero. Loaded with a dynamic import after first
// paint; the static image stays in place until the first frame is drawn.

import { decode, heightAt } from "./format.js";
import { vertices, triangles, ridgeLines, pointIndices } from "./mesh.js";
import { frame, smooth, clamp01 } from "./camera.js";
import { perspective, lookAt, multiply } from "./mat.js";
import { place } from "./labels.js";
import { decide, readEnv, pixelRatio, slowFirstFrame } from "./caps.js";
import { stars } from "./stars.js";
import { scene as makeScene, labelPeaks, light } from "./scene.js";
import { probe, prepare, createRenderer } from "./gl.js";

// frames 0-3 warm up (shader compile, uploads); 4..12 are measured
const WARM = 4;
// rows of the height grid built per task (about 3 ms on a 4x slowed CPU)
const SLICE_ROWS = 24;
const PROBE_FRAMES = 12;

export function themeOf(doc) {
  return doc.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function freezeOf(win) {
  try {
    const raw = win.localStorage.getItem("terrain-freeze");
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function fmtFt(ft) {
  return Math.round(ft).toLocaleString("en-US");
}

// the CSS draw-in of the static image runs this long; the live view takes
// over only after it, at the same settled frame, so nothing jumps
export const TAKEOVER_MS = 1300;

// glow: warm light on the high faces that swells after takeover and settles
export function glowAt(sec) {
  return 0.85 * smooth(0, 0.9, sec) * (1 - smooth(1.6, 6, sec));
}

// scrollProgress: 0 while the band floor is at the bottom of the viewport,
// 1 when it has risen to 35% from the top, so the fly and the flatten into
// the section rule finish while the rule is still in clear view.
export const HANDOFF_AT = 0.35;
export function scrollProgress(rect, vh) {
  return clamp01((vh - rect.bottom) / Math.max(1, vh * (1 - HANDOFF_AT)));
}

// compose turns a moment (scroll, time, pointer, glow) into the camera frame,
// the MVP matrix and the draw uniforms. Shared by the live view and the
// static-image snapshot (dev/terrain-demo/snap.js).
export function compose(sc, size, p, dpr, lightDir) {
  const narrow = size.w / Math.max(1, size.h) < 2;
  const f = frame(narrow ? { ...sc, aim: sc.aimNarrow } : sc, size, { s: p.s || 0, load: p.load ?? 1, time: p.time || 0, px: p.px || 0, py: p.py || 0, hfov: narrow ? 24 : 42, horizon: narrow ? 0.22 : 0.2 });
  const mvp = multiply(perspective(f.fovY, f.aspect, 0.05, 140, f.shiftY), lookAt(f.eye, f.target));
  const u = { mvp, eye: f.eye, exag: f.exag, base: sc.base, fade: f.fade, glow: p.glow || 0, light: lightDir, snowKm: sc.snowKm, fog: [40, 90], near: [8, 30], horizon: 0.5 + f.shiftY, point: 2.2 * dpr, dpr, contour: 50 };
  return { f, mvp, u };
}

export async function start(root, win = window) {
  const doc = root.ownerDocument;
  const wrap = root.querySelector(".terrain");
  const canvas = doc.createElement("canvas");
  canvas.className = "terrain-canvas";
  canvas.setAttribute("aria-hidden", "true");
  let ctx = null;
  const env = readEnv(win, () => (ctx = probe(canvas)));
  const choice = decide(env);
  root.dataset.terrainReason = choice.reason;
  if (choice.mode === "static") {
    root.dataset.terrain = "static";
    return null;
  }
  const small = env.coarse || wrap.clientWidth < 700;
  const perf = win.performance;
  const style = root.dataset.terrainStyle || "ridge";
  const [buf, peaksDoc] = await Promise.all([
    win.fetch(small ? root.dataset.terrainGridSmall : root.dataset.terrainGrid, { priority: "low" }).then((r) => r.arrayBuffer()),
    win.fetch(root.dataset.terrainPeaks, { priority: "low" }).then((r) => r.json()),
  ]);
  // build in slices with a yield between them so no task runs long on a
  // slow phone; shaders compile in parallel meanwhile
  const pause = () => new Promise((r) => win.setTimeout(r, 0));
  const gl = ctx.gl;
  const prep = prepare(gl, ctx.gl2);
  const t = decode(buf);
  const peaks = peaksDoc.peaks;
  const sc = makeScene(peaks);
  const named = labelPeaks(peaks);
  await pause();
  const verts = new Float32Array(t.w * t.h * 6);
  for (let r = 0; r < t.h; r += SLICE_ROWS) {
    vertices(t, verts, r, Math.min(t.h, r + SLICE_ROWS));
    await pause();
  }
  const tris = triangles(t.w, t.h);
  await pause();
  const geo = { verts, tris, lines: ridgeLines(t.w, t.h, small ? 1 : 2), points: pointIndices(t.w, t.h, 1), stars: stars(small ? 160 : 320) };
  await pause();
  while (!prep.ready()) await new Promise((r) => win.setTimeout(r, 16));
  let renderer = createRenderer(gl, ctx.gl2, geo, prep.finish());
  wrap.insertBefore(canvas, wrap.firstChild);

  const labelEls = new Map();
  root.querySelectorAll("[data-peak]").forEach((el) => labelEls.set(el.dataset.peak, el));
  const lightDir = light();
  const freeze = freezeOf(win);
  const fine = !!(win.matchMedia && win.matchMedia("(pointer: fine)").matches);
  const st = { w: 0, h: 0, dpr: 1, s: 0, px: 0, py: 0, tx: 0, ty: 0, t0: 0, visible: true, onscreen: true, raf: 0, probe: [], lost: false };

  function resize() {
    st.w = wrap.clientWidth;
    st.h = wrap.clientHeight;
    st.dpr = pixelRatio(win.devicePixelRatio, env.coarse);
    canvas.width = Math.round(st.w * st.dpr);
    canvas.height = Math.round(st.h * st.dpr);
  }

  function scroll() {
    st.s = scrollProgress(wrap.getBoundingClientRect(), win.innerHeight);
  }

  function draw(now) {
    const sec = (now - st.t0) / 1000;
    const p = freeze || { s: st.s, load: 1, time: sec };
    if (!freeze) {
      st.px += (st.tx - st.px) * 0.06;
      st.py += (st.ty - st.py) * 0.06;
    }
    const c = compose(sc, { w: st.w, h: st.h }, { ...p, px: freeze ? 0 : st.px, py: freeze ? 0 : st.py, glow: glowAt(freeze ? (p.glow ?? 9) : sec) }, st.dpr, lightDir);
    const f = c.f, mvp = c.mvp;
    renderer.draw(c.u, themeOf(doc), style);
    const labels = place(named, mvp, f.eye, { w: st.w, h: st.h }, (x, n) => heightAt(t, x, n), sc.base, f.exag);
    for (const l of labels) {
      const el = labelEls.get(l.id);
      if (!el) continue;
      const show = l.visible && f.fade > 0.85 && f.flat > 0.5;
      if (show) {
        el.style.transform = `translate(${l.x.toFixed(1)}px, ${l.ly.toFixed(1)}px)`;
        el.style.setProperty("--lead", `${Math.max(0, l.y - l.ly - 34).toFixed(1)}px`);
      }
      if (el.classList.contains("is-on") !== show) el.classList.toggle("is-on", show);
    }
  }

  function tick(now) {
    st.raf = 0;
    if (!freeze && perf.now() < TAKEOVER_MS) return loop();
    if (!st.t0) st.t0 = now;
    const a = perf.now();
    draw(now);
    const n = st.probe.length;
    if (n < PROBE_FRAMES) {
      // probe frames: wait for the GPU so the cost is real, not queued
      renderer.sync();
      st.probe.push(perf.now() - a);
      if (n === 0) root.dataset.terrain = "live";
      if (n + 1 === PROBE_FRAMES) {
        const m = st.probe.slice(WARM);
        const avg = m.reduce((x, y) => x + y, 0) / m.length;
        root.dataset.terrainFrameMs = avg.toFixed(2);
        if (slowFirstFrame(avg) && !freeze) return stop("slow-first-frame");
      }
    }
    root.dataset.terrainDrawMs = (perf.now() - a).toFixed(2);
    loop();
  }

  function loop() {
    if (!st.raf && st.visible && st.onscreen && !st.lost) st.raf = win.requestAnimationFrame(tick);
  }

  function stop(reason) {
    if (st.raf) win.cancelAnimationFrame(st.raf);
    st.raf = 0;
    dispose();
    root.dataset.terrain = "static";
    root.dataset.terrainReason = reason;
    canvas.remove();
  }

  function dispose() {
    if (renderer) renderer.dispose();
    renderer = null;
    st.lost = true;
    io.disconnect();
    ro.disconnect();
    win.removeEventListener("scroll", onScroll);
    win.removeEventListener("pointermove", onPointer);
    doc.removeEventListener("visibilitychange", onVis);
  }

  const onScroll = () => { scroll(); loop(); };
  const onPointer = (e) => { st.tx = (e.clientX / win.innerWidth) * 2 - 1; st.ty = (e.clientY / win.innerHeight) * 2 - 1; };
  const onVis = () => { st.visible = doc.visibilityState !== "hidden"; loop(); };
  const io = new win.IntersectionObserver((es) => { st.onscreen = es[es.length - 1].isIntersecting; loop(); });
  const ro = new win.ResizeObserver(() => { resize(); loop(); });
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); st.lost = true; if (st.raf) win.cancelAnimationFrame(st.raf); st.raf = 0; root.dataset.terrain = "static"; root.dataset.terrainReason = "context-lost"; });
  canvas.addEventListener("webglcontextrestored", () => { renderer = createRenderer(gl, ctx.gl2, geo); st.lost = false; root.dataset.terrain = "live"; loop(); });
  win.addEventListener("pagehide", () => stop("pagehide"), { once: true });
  win.addEventListener("scroll", onScroll, { passive: true });
  if (fine && !freeze) win.addEventListener("pointermove", onPointer, { passive: true });
  doc.addEventListener("visibilitychange", onVis);
  io.observe(root);
  ro.observe(wrap);
  resize();
  scroll();
  loop();
  return { stop, state: st };
}
