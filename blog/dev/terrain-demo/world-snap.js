// Renders one still of a world shot for the static path (no JS, no WebGL,
// reduced motion). Driven by web/scripts/terrain-snapshot.mjs.
import { decode, heightAt } from "/public/js/terrain/format.js";
import { meshOf } from "/public/js/terrain/mesh.js";
import { sectionShots, climbShot, EXAG } from "/public/js/terrain/shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints } from "/public/js/terrain/route.js";
import { resolveSky, dirFrom, PRESETS } from "/public/js/terrain/light.js";
import { createAtmosphere } from "/public/js/terrain/sky.js";
import { uploadPlan, glParams, rect } from "/public/js/terrain/detail.js";
import { decodeRoads, cut, roadData, createTown, streetLights } from "/public/js/terrain/town.js";
import { createForest, TILE_KM } from "/public/js/terrain/trees.js";
import { probe, createRenderer } from "/public/js/terrain/gl.js";
import { skyState } from "/public/js/terrain/astro.js";
import { moonLight } from "/public/js/terrain/moon.js";
import { decodeStars, starFrame, skyLimits } from "/public/js/terrain/stars.js";
import { decodeMilkyWay, galacticFrame, mwStrength } from "/public/js/terrain/milkyway.js";
import { planetsAt, planetData } from "/public/js/terrain/planets.js";
import { compose, SNOW_KM } from "/public/js/terrain/world.js";
import { decodeWater, lakeMesh, riverMesh, banksMesh, banksAt } from "/public/js/terrain/water.js";
import { decodeLamps, lampPoints, glowSources, glowProfile, lampsOn, glowOn } from "/public/js/terrain/lights.js";
import { season } from "/public/js/terrain/groundcolor.js";
import { perspective, multiply, invert } from "/public/js/terrain/mat.js";

const q = new URLSearchParams(location.search);
const w = Number(q.get("w")), h = Number(q.get("h")), dpr = Number(q.get("dpr") || 1);
const theme = q.get("theme") || "dark";
const shotName = q.get("shot") || "hero";
const nWp = Number(q.get("wps") || 9);
// the sky of the stills over Bend: 27 December 2026, dark at 9:00 PM PST
// (05:00 UTC the 28th), light at 10:30 AM
const skyMs = Date.parse(q.get("time") || (theme === "light" ? "2026-12-27T18:30:00Z" : "2026-12-28T05:00:00Z"));
// pose=x,n,altitude,heading,pitch,roll,fovY (km, km, m, degrees): a real camera
// in place of a shot of the page, to compare with a photograph taken there.
// Then heights are drawn true, and the ground falls away with the Earth's curve
// (less 13 percent for the bending of light)
const pose = q.get("pose") ? q.get("pose").split(",").map(Number) : null;
const VEXAG = pose ? 1 : EXAG;
const drop = (x, n) => (pose ? (((x - pose[0]) ** 2 + (n - pose[1]) ** 2) * 1e6 * 0.87) / (2 * 6371008.8) : 0);
function bend(t) {
  if (pose) for (let j = 0, i = 0; j < t.h; j++) for (let k = 0; k < t.w; k++, i++) t.heights[i] -= drop((t.x0 + k * t.cell) / 1000, (t.y0 - j * t.cell) / 1000);
  // room below for the ground that fell away
  if (pose) t.minM -= 1000;
  return t;
}
function poseCamera([x, n, alt, heading, pitch, roll, fov]) {
  const rad = Math.PI / 180, ch = Math.cos(heading * rad), sh = Math.sin(heading * rad), cp = Math.cos(pitch * rad), sp = Math.sin(pitch * rad), cr = Math.cos(roll * rad), sr = Math.sin(roll * rad);
  const eye = [x, alt / 1000, -n];
  const fwd = [sh * cp, sp, -ch * cp], right0 = [ch, 0, sh], up0 = [-sh * sp, cp, ch * sp];
  const right = right0.map((v, i) => v * cr - up0[i] * sr), up = up0.map((v, i) => v * cr + right0[i] * sr);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const view = new Float32Array([right[0], up[0], -fwd[0], 0, right[1], up[1], -fwd[1], 0, right[2], up[2], -fwd[2], 0, -dot(right, eye), -dot(up, eye), dot(fwd, eye), 1]);
  const fovY = fov * rad, mvp = multiply(perspective(fovY, w / h, 0.003, 220), view);
  return { eye, exag: 1, mvp, inv: invert(mvp), fovY, eyeR: [x, n, alt / 1000] };
}
const canvas = document.createElement("canvas");
canvas.width = w * dpr;
canvas.height = h * dpr;
document.body.appendChild(canvas);
// class=1: what every pixel shows instead of its colour, for comparing with a
// labelled photograph: 0 sky, 1 tree, 2 open ground, rock or road, 3 building,
// 4 water. The same shaders decide what is drawn; only the last colour differs.
// Where the trees are too far to be drawn, a pixel counts as tree when crowns
// cover more than half of what the line of sight crosses
const classes = q.get("class") === "1";
function classShader(src) {
  const is = src.includes("gFineLand") && src.includes("uTreePx") ? "gTree > 0.5 ? 1.0 : 2.0" : src.includes("vCrowns") ? "1.0" : src.includes("uRiver") ? "4.0" : src.includes("vHalf") ? "2.0" : /varying vec3 vCol;\s*void main\(\) \{ gl_FragColor = vec4\(vCol, 1\.0\)/.test(src) ? "3.0" : "0.0";
  let out = src.replace("void main()", (is[0] === "g" ? "float gTree;\n" : "") + "void mainOf()");
  if (is[0] === "g") out = out.replace("  float slope = ", "  gTree = 0.0;\n  float slope = ").replace("gCanopy = land.a * mix(1.0, far, gFineLand);", "gCanopy = land.a * mix(1.0, far, gFineLand);\n    gTree = far * (1.0 - pow(1.0 - min(land.a, 0.98), min(gLook, 3.0)));");
  return `${out}\nvoid main() { ${src.includes("vCrowns") ? "if (uCast > 0.5) discard; " : ""}mainOf(); if (gl_FragColor.a < 0.5) discard; gl_FragColor = vec4((${is}) / 255.0, 0.0, 0.0, 1.0); }`;
}
if (classes) {
  const get = canvas.getContext.bind(canvas);
  canvas.getContext = (kind, a) => {
    const gl = get(kind, { ...a, antialias: false });
    const source = gl.shaderSource.bind(gl), enable = gl.enable.bind(gl);
    const frag = new Set(), create = gl.createShader.bind(gl);
    gl.createShader = (t) => {
      const sh = create(t);
      if (t === gl.FRAGMENT_SHADER) frag.add(sh);
      return sh;
    };
    gl.shaderSource = (sh, src) => source(sh, frag.has(sh) && !src.includes("march(") ? classShader(src) : src);
    gl.enable = (k) => (k === gl.BLEND || k === gl.SAMPLE_ALPHA_TO_COVERAGE ? undefined : enable(k));
    return gl;
  };
}
const ctx = probe(canvas);
const load = async (n) => bend(decode(await (await fetch(`/public/terrain/terrain-${n}.bin`)).arrayBuffer()));
const [wide, core, townT] = await Promise.all([load("wide"), load("core"), load("town")]);
const peaks = (await (await fetch("/public/terrain/peaks.json")).json()).peaks;
const r = createRenderer(ctx.gl);
r.setGrid("wide", wide, meshOf(wide), VEXAG);
r.setGrid("core", core, meshOf(core), VEXAG, { t: townT, mesh: meshOf(townT) });
// the 30 m mesh and the 12.5 m detail map, as at the live page's best quality
const fine = await load("core-fine");
r.setFine(meshOf(fine));
const plan = uploadPlan("t3", { gl2: true, maxAnisotropy: 4 });
const img = await createImageBitmap(await (await fetch("/public/terrain/detail/terrain-detail-t3.jpg")).blob(), plan.decode);
r.setDetail({ img, plan, params: glParams(ctx.gl, plan), rect: rect(core) });
const hAt = (x, n) => heightAt(fine, x, n) || heightAt(core, x, n) || heightAt(townT, x, n) || heightAt(wide, x, n);
const p3 = drape(catmull(ROUTE_PTS, 0.08), hAt);
const wps = waypoints(p3, nWp);
r.setRoute(ribbon(p3, 0.022));
// lakes and rivers, the same asset and code as the live page
const water = decodeWater(await (await fetch("/public/terrain/water.bin")).arrayBuffer());
const banks = decodeWater(await (await fetch("/public/terrain/river.bin")).arrayBuffer());
if (pose) for (const l of water.lakes) l.heightM -= drop(water.xy[2 * l.v0] / 1000, water.xy[2 * l.v0 + 1] / 1000);
r.setWater("lakes", lakeMesh(water));
r.setWater("banks", banksMesh(banks, hAt));
r.setWater("rivers", riverMesh(water, hAt, undefined, banksAt(banks)));
// ground colours from the pictures, the same asset and code as the live page
const land = await createImageBitmap(await (await fetch(q.get("ground") || "/public/terrain/ground.webp")).blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
r.setLand({ img: land, season: season(skyMs) });
const read = async (a, b) => (await (await fetch(q.get('forest') || '/public/terrain/forest.bin')).arrayBuffer()).slice(a, b);
const forest = createForest(q.get('trees') === '0' ? null : read, hAt, () => performance.now());
await forest.open;
// the streets and the houses along them
const all = (it) => { let s = it.next(); while (!s.done) s = it.next(); return s.value; };
const roads = all(cut(decodeRoads(await (await fetch("/public/terrain/roads.bin")).arrayBuffer())));
r.setRoads(all(roadData(roads, hAt)));
const town = createTown(async (a, b) => (await (await fetch('/public/terrain/homes.bin')).arrayBuffer()).slice(a, b), TILE_KM);
if (q.get('homes') !== '0') {
  await town.open;
  forest.setTown(town);
}
const shots = sectionShots(peaks);
const shot = shotName.startsWith("climb-") ? climbShot(wps[Number(shotName.slice(6))], Number(shotName.slice(6))) : shots[shotName];
const c = pose ? poseCamera(pose) : compose(shot, { w, h }, {});
// the light and the sky of that moment, as the live page works them out
const sky = skyState(skyMs);
const L = createAtmosphere()(resolveSky(sky, shot.dusk, 0), sky.sun, shot.dusk * sky.dayK, dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt), false, undefined);
// the shadows for where the sun and moon stand
r.setLights(L.bake);
// every look asks for the next pieces of the forest until the view has them all
const pick = () => forest.pick(c, hAt(c.eyeR[0], c.eyeR[1]) / 1000, 3, canvas.height, 0, true);
for (let k = 0; k < 200; k++) {
  const got = pick();
  if (!got.asked) break;
  while (!forest.idle() || !town.idle()) await new Promise((r) => setTimeout(r, 5));
}
const frame = { mvp: c.mvp, inv: c.inv, fovY: c.fovY, eye: c.eye, exag: c.exag, fogK: w < 760 ? [8, 0.022] : [12, 0.014], snowKm: SNOW_KM, contour: 100, route: shot.route && !pose ? 1 : 0, roads: true, trees: pick(), routeProgress: shot.waypoint !== undefined ? wps[shot.waypoint].k : 0 };
if (theme !== "light") {
  // the real sky of that moment, the same catalogue, planets and maths as the live page
  r.setStars(decodeStars(await (await fetch("/public/terrain/stars.bin")).arrayBuffer()));
  r.setPlanets(planetData(planetsAt(skyMs)));
  r.setMilkyWay(decodeMilkyWay(await (await fetch("/public/terrain/milkyway.bin")).arrayBuffer()));
  Object.assign(frame, { galRot: galacticFrame(starFrame(skyMs)), mwK: mwStrength(sky, 0, 0) });
  const lim = skyLimits(sky);
  Object.assign(frame, { starRot: starFrame(skyMs), starLim: lim.lim, starDim: lim.dim });
  // the moon at that moment, true size and phase (clear sky, no smoke)
  Object.assign(L, moonLight(sky, 0, 0));
  // the town lights and their glow, the same asset and code
  const g = decodeLamps(await (await fetch("/public/terrain/lights.bin")).arrayBuffer());
  r.setLamps(lampPoints(g, hAt, wide.lon0, wide.lat0, 40, all(streetLights(roads))));
  const { sun, moon } = sky;
  Object.assign(frame, { lamps: lampsOn(sun.alt), town: { k: glowOn(sun.alt, moon), az: glowProfile(glowSources(g, wide.lon0, wide.lat0), c.eye[0], -c.eye[2]) } });
}
r.draw(frame, L);
// for timing a pass from outside: the renderer and what it was given
window.__bench = { r, frame, L };
window.__snap = { info: { cam: q.get("cam") ? { inv: [...c.inv], eye: [...c.eye] } : undefined, trees: frame.trees.total, homes: frame.trees.homes, tiles: frame.trees.list.length, reachKm: frame.trees.list.length ? Math.round(frame.trees.list.at(-1).near) : 0 }, png: canvas.toDataURL("image/png"), webp: canvas.toDataURL("image/webp", 0.85), gl2: ctx.gl2 };
