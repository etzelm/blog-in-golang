// Renders one still of a world shot for the static path (no JS, no WebGL,
// reduced motion). Driven by web/scripts/terrain-snapshot.mjs.
import { decode, heightAt } from "/public/js/terrain/format.js";
import { vertices, triangles } from "/public/js/terrain/mesh.js";
import { sectionShots, climbShot, EXAG } from "/public/js/terrain/shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints } from "/public/js/terrain/route.js";
import { resolve } from "/public/js/terrain/light.js";
import { probe, createRenderer } from "/public/js/terrain/gl.js";
import { compose, SNOW_KM } from "/public/js/terrain/world.js";

const q = new URLSearchParams(location.search);
const w = Number(q.get("w")), h = Number(q.get("h")), dpr = Number(q.get("dpr") || 1);
const theme = q.get("theme") || "dark";
const shotName = q.get("shot") || "hero";
const nWp = Number(q.get("wps") || 9);
const canvas = document.createElement("canvas");
canvas.width = w * dpr;
canvas.height = h * dpr;
document.body.appendChild(canvas);
const ctx = probe(canvas);
const load = async (n) => decode(await (await fetch(`/public/terrain/terrain-${n}.bin`)).arrayBuffer());
const [wide, core] = await Promise.all([load("wide"), load("core")]);
const peaks = (await (await fetch("/public/terrain/peaks.json")).json()).peaks;
const r = createRenderer(ctx.gl);
r.setGrid("wide", wide, vertices(wide), triangles(wide.w, wide.h), EXAG);
r.setGrid("core", core, vertices(core), triangles(core.w, core.h), EXAG);
const hAt = (x, n) => heightAt(core, x, n) || heightAt(wide, x, n);
const p3 = drape(catmull(ROUTE_PTS, 0.08), hAt);
const wps = waypoints(p3, nWp);
r.setRoute(ribbon(p3, 0.022));
const shots = sectionShots(peaks);
const shot = shotName.startsWith("climb-") ? climbShot(wps[Number(shotName.slice(6))], Number(shotName.slice(6))) : shots[shotName];
const c = compose(shot, { w, h }, {});
const L = resolve(theme === "light" ? 1 : 0, shot.dusk, 0);
r.draw({ mvp: c.mvp, inv: c.inv, eye: c.eye, exag: c.exag, fogK: w < 760 ? [8, 0.022] : [12, 0.014], snowKm: SNOW_KM, contour: 100, route: shot.route ? 1 : 0, routeProgress: shot.waypoint !== undefined ? wps[shot.waypoint].k : 0 }, L);
window.__snap = { png: canvas.toDataURL("image/png"), webp: canvas.toDataURL("image/webp", 0.85), gl2: ctx.gl2 };
