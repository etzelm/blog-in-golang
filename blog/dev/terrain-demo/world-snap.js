// Renders one still of a world shot for the static path (no JS, no WebGL,
// reduced motion). Driven by web/scripts/terrain-snapshot.mjs.
import { decode, heightAt } from "/public/js/terrain/format.js";
import { vertices, triangles } from "/public/js/terrain/mesh.js";
import { sectionShots, climbShot, EXAG } from "/public/js/terrain/shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints } from "/public/js/terrain/route.js";
import { resolve } from "/public/js/terrain/light.js";
import { probe, createRenderer } from "/public/js/terrain/gl.js";
import { skyState } from "/public/js/terrain/astro.js";
import { moonLight } from "/public/js/terrain/moon.js";
import { decodeStars, starFrame, skyLimits } from "/public/js/terrain/stars.js";
import { decodeMilkyWay, galacticFrame, mwStrength } from "/public/js/terrain/milkyway.js";
import { planetsAt, planetData } from "/public/js/terrain/planets.js";
import { compose, SNOW_KM } from "/public/js/terrain/world.js";
import { decodeWater, lakeMesh, riverMesh } from "/public/js/terrain/water.js";
import { decodeLamps, lampPoints, glowSources, glowProfile, lampsOn, glowOn } from "/public/js/terrain/lights.js";
import { decodeLandCover, landTexture } from "/public/js/terrain/landcover.js";

const q = new URLSearchParams(location.search);
const w = Number(q.get("w")), h = Number(q.get("h")), dpr = Number(q.get("dpr") || 1);
const theme = q.get("theme") || "dark";
const shotName = q.get("shot") || "hero";
const nWp = Number(q.get("wps") || 9);
// the night sky of the dark stills: Bend on 27 December 2026 at 9:00 PM PST (05:00 UTC the 28th)
const skyMs = Date.parse(q.get("time") || "2026-12-28T05:00:00Z");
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
// lakes and rivers, the same asset and code as the live page
const water = decodeWater(await (await fetch("/public/terrain/water.bin")).arrayBuffer());
r.setWater("lakes", lakeMesh(water));
r.setWater("rivers", riverMesh(water, hAt));
// ground colours from land cover, the same asset and code as the live page
r.setLand(landTexture(decodeLandCover(await (await fetch("/public/terrain/landcover.bin")).arrayBuffer()), true));
const shots = sectionShots(peaks);
const shot = shotName.startsWith("climb-") ? climbShot(wps[Number(shotName.slice(6))], Number(shotName.slice(6))) : shots[shotName];
const c = compose(shot, { w, h }, {});
const L = resolve(theme === "light" ? 1 : 0, shot.dusk, 0);
const frame = { mvp: c.mvp, inv: c.inv, fovY: c.fovY, eye: c.eye, exag: c.exag, fogK: w < 760 ? [8, 0.022] : [12, 0.014], snowKm: SNOW_KM, contour: 100, route: shot.route ? 1 : 0, routeProgress: shot.waypoint !== undefined ? wps[shot.waypoint].k : 0 };
if (theme !== "light") {
  // the real sky of that moment, the same catalogue, planets and maths as the live page
  r.setStars(decodeStars(await (await fetch("/public/terrain/stars.bin")).arrayBuffer()));
  r.setPlanets(planetData(planetsAt(skyMs)));
  r.setMilkyWay(decodeMilkyWay(await (await fetch("/public/terrain/milkyway.bin")).arrayBuffer()));
  Object.assign(frame, { galRot: galacticFrame(starFrame(skyMs)), mwK: mwStrength(skyState(skyMs), 0, 0) });
  const lim = skyLimits(skyState(skyMs));
  Object.assign(frame, { starRot: starFrame(skyMs), starLim: lim.lim, starDim: lim.dim });
  // the moon at that moment, true size and phase (clear sky, no smoke)
  Object.assign(L, moonLight(skyState(skyMs), 0, 0));
  // the town lights and their glow, the same asset and code
  const g = decodeLamps(await (await fetch("/public/terrain/lights.bin")).arrayBuffer());
  r.setLamps(lampPoints(g, hAt, wide.lon0, wide.lat0));
  const { sun, moon } = skyState(skyMs);
  Object.assign(frame, { lamps: lampsOn(sun.alt), town: { k: glowOn(sun.alt, moon), az: glowProfile(glowSources(g, wide.lon0, wide.lat0), c.eye[0], -c.eye[2]) } });
}
r.draw(frame, L);
window.__snap = { png: canvas.toDataURL("image/png"), webp: canvas.toDataURL("image/webp", 0.85), gl2: ctx.gl2 };
