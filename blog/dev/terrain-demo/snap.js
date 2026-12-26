// Renders one settled frame of the hero terrain for the static fallback and
// reports the label anchors in percent. Driven by web/scripts/terrain-snapshot.mjs.
import { decode, heightAt } from "/public/js/terrain/format.js";
import { vertices, triangles, ridgeLines, pointIndices } from "/public/js/terrain/mesh.js";
import { place } from "/public/js/terrain/labels.js";
import { stars } from "/public/js/terrain/stars.js";
import { scene, labelPeaks, light } from "/public/js/terrain/scene.js";
import { probe, createRenderer } from "/public/js/terrain/gl.js";
import { compose } from "/public/js/terrain/hero.js";

const q = new URLSearchParams(location.search);
const w = Number(q.get("w")), h = Number(q.get("h")), dpr = Number(q.get("dpr") || 2);
const theme = q.get("theme") || "dark";
const small = q.get("grid") === "small";
const style = q.get("style") || "ridge";
const canvas = document.createElement("canvas");
canvas.width = w * dpr;
canvas.height = h * dpr;
canvas.style.width = w + "px";
canvas.style.height = h + "px";
document.body.appendChild(canvas);
const ctx = probe(canvas);
const t = decode(await (await fetch(`/public/terrain/terrain-${small ? "small" : "main"}.bin`)).arrayBuffer());
const peaks = (await (await fetch("/public/terrain/peaks.json")).json()).peaks;
const sc = scene(peaks);
const r = createRenderer(ctx.gl, ctx.gl2, {
  verts: vertices(t), tris: triangles(t.w, t.h), lines: ridgeLines(t.w, t.h, small ? 1 : 2), points: pointIndices(t.w, t.h, 1), stars: stars(small ? 160 : 320),
});
const c = compose(sc, { w, h }, { s: 0, load: 1, time: 0, glow: 0 }, dpr, light());
r.draw(c.u, theme, style);
const png = canvas.toDataURL("image/png");
const webp = canvas.toDataURL("image/webp", 0.9);
const labels = {};
for (const l of place(labelPeaks(peaks), c.mvp, c.f.eye, { w, h }, (x, n) => heightAt(t, x, n), sc.base, c.f.exag)) {
  if (l.visible) labels[l.id] = { x: +(l.x / w * 100).toFixed(2), y: +(l.y / h * 100).toFixed(2), ly: +(l.ly / h * 100).toFixed(2) };
}
window.__snap = { png, webp, labels, gl2: ctx.gl2 };
