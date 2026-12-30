// Living water, from the `flow` and `lakeTemp` fields of our /api/weather
// snapshot: river lines as wide and as bright as their gauge says, and an
// estimate of which lakes are frozen. Pure. Sources, the model and its
// limits: blog/src/weather/DATA-SOURCES.md.

import { toKm, R_KM } from "./wx.js";
import { rainShadow, CREST_LON } from "./snow.js";

// Width follows the at-a-station hydraulic geometry of rivers, width
// proportional to discharge^0.26 (Leopold and Maddock, USGS Professional
// Paper 252, 1953), taken against the month's median flow and bounded so a
// line stays a line.
export const WIDTH_EXP = 0.26;
export const WIDTH_RANGE = [0.6, 1.6];
// brightness at percentile 0 and 100 (a look, not a measured quantity)
export const BRIGHT = 0.25;

// Ice. Growth is Stefan's equation, h = A * sqrt(freezing degree days), with
// A in the range USACE EM 1110-2-1612 (Ice Engineering) tables for an
// average lake with snow (1.7 to 2.4 cm per sqrt(C day)).
export const STEFAN_CM = 2.0;
// thaw, cm per thawing degree day (our assumption)
export const MELT_CM = 0.5;
// a lake gives up its summer heat before ice forms. We have no depths, so
// the degree days needed grow with the logarithm of the area (our
// assumption): ONSET[0] + ONSET[1] * log10(hectares)
export const ONSET = [30, 30];
export const MAX_ICE_CM = 100;
export const LAPSE_PER_KM = 6.5;
// ice starts to show at SHOW_CM and covers fully at FULL_CM; "frozen" is at
// least FROZEN_CM
export const SHOW_CM = 0.5;
export const FULL_CM = 8;
export const FROZEN_CM = 2;
// snow lies on the ice from this model depth (as snow.THRESHOLD_MM)
export const SNOW_MM = 25;
// with more days than this share missing there is no estimate
export const MAX_GAPS = 0.15;
export const MAX_GAUGES = 64;

const MAX_FLOW_MS = 12 * 3600000;
const MAX_TEMPS_MS = 5 * 86400000;
const SKEW_MS = 5 * 60000;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;
const text = (x) => typeof x === "string" && x.length > 0 && x.length <= 80;

function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

// validFlow: the snapshot's gauges checked, bad ones dropped, or null
export function validFlow(raw, serverMs, fixture) {
  if (!isObj(raw) || !Array.isArray(raw.gauges) || raw.gauges.length > MAX_GAUGES) return null;
  const gauges = [];
  for (const g of raw.gauges) {
    if (!isObj(g) || !text(g.id) || !text(g.name) || !text(g.river) || (g.agency !== "owrd" && g.agency !== "usgs")) continue;
    if (!fin(g.lat, -90, 90) || !fin(g.lon, -180, 180) || !fin(g.cfs, 0, 2e5) || !fin(g.median, 0, 2e5) || !fin(g.pct, 0, 100)) continue;
    const t = when(g.time);
    if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_FLOW_MS)) continue;
    gauges.push({ id: g.id, name: g.name, river: g.river, agency: g.agency, lat: g.lat, lon: g.lon, cfs: g.cfs, median: g.median, pct: g.pct, time: t, stale: g.stale === true });
  }
  return gauges.length ? { gauges } : null;
}

// validTemps: the season's daily temperatures checked, or null
export function validTemps(raw, serverMs, fixture) {
  if (!isObj(raw) || typeof raw.from !== "string" || !/^\d{4}-10-01$/.test(raw.from) || !fin(raw.refM, 0, 4000)) return null;
  const c = raw.c;
  if (!Array.isArray(c) || c.length < 1 || c.length > 366 || !c.every((v) => v === null || fin(v, -60, 50))) return null;
  const last = Date.parse(raw.from + "T00:00:00Z") + (c.length - 1) * 86400000;
  if (!(last <= serverMs + SKEW_MS) || (!fixture && serverMs - last > MAX_TEMPS_MS + 86400000)) return null;
  if (c.filter((v) => v === null).length > MAX_GAPS * c.length) return null;
  return { from: raw.from, refM: raw.refM, c: c.slice(), last, stale: raw.stale === true };
}

// iceCm: estimated ice thickness at the end of the record on a lake at
// elevM of areaHa hectares. Each day's temperature is moved to the lake
// with the standard lapse rate.
export function iceCm(temps, elevM, areaHa) {
  const move = (LAPSE_PER_KM * (temps.refM - elevM)) / 1000;
  const need = ONSET[0] + ONSET[1] * Math.log10(Math.max(1, areaHa));
  let cold = 0;
  let h = 0;
  for (const v of temps.c) {
    if (v === null) continue;
    const t = v + move;
    if (h > 0) {
      h = t < 0 ? Math.min(MAX_ICE_CM, Math.hypot(h, STEFAN_CM * Math.sqrt(-t))) : Math.max(0, h - MELT_CM * t);
      // thawed out: the water is still cold and freezes again quickly
      if (h === 0) cold = need;
    } else {
      cold = Math.max(0, cold - t);
      if (cold > need) h = Math.min(MAX_ICE_CM, STEFAN_CM * Math.sqrt(cold - need));
    }
  }
  return h;
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const iceAmount = (cm) => smooth(SHOW_CM, FULL_CM, cm);

// snow depth (mm) at a point from a validated snow field (snow.validSnow)
export function snowAt(snow) {
  if (!snow) return () => 0;
  if (snow.source !== "snodas") return (lat, lon, elevM) => Math.max(0, (elevM / 1000 - snow.fit.zeroKm) * snow.fit.mmPerKm) * rainShadow(toKm(lon, lat, CREST_LON, lat)[0]);
  const bin = atob(snow.depth);
  return (lat, lon) => {
    const row = Math.floor((snow.north - lat) / snow.step);
    const col = Math.floor((lon - snow.west) / snow.step);
    if (row < 0 || col < 0 || row >= snow.rows || col >= snow.cols) return 0;
    const code = bin.charCodeAt(row * snow.cols + col);
    return code === 255 ? 0 : code * 10;
  };
}

// lakeState: per lake vertex [ice 0..1, snow on the ice 0..1] for gl.js, and
// how many lakes are frozen. water is water.decodeWater's answer.
export function lakeState(water, temps, depthAt, lon0, lat0) {
  const attr = new Float32Array(water.xy.length);
  let frozen = 0;
  let snowy = 0;
  const k = Math.PI / 180;
  for (const l of water.lakes) {
    const cm = iceCm(temps, l.heightM, l.areaHa);
    const ice = iceAmount(cm);
    if (ice <= 0 || l.nv === 0) continue;
    let x = 0;
    let n = 0;
    for (let v = l.v0; v < l.v0 + l.nv; v++) {
      x += water.xy[2 * v] / 1000 / l.nv;
      n += water.xy[2 * v + 1] / 1000 / l.nv;
    }
    const lat = lat0 + n / (k * R_KM);
    const lon = lon0 + x / (k * R_KM * Math.cos(lat0 * k));
    const snow = depthAt(lat, lon, l.heightM) >= SNOW_MM ? 1 : 0;
    if (cm >= FROZEN_CM) {
      frozen++;
      snowy += snow;
    }
    for (let v = l.v0; v < l.v0 + l.nv; v++) attr.set([ice, snow], 2 * v);
  }
  return { attr, frozen, snowy, total: water.lakes.length };
}

// a gauge's look: [width factor, brightness change]
export function flowLook(g) {
  const w = g.median > 0 ? Math.pow(g.cfs / g.median, WIDTH_EXP) : 1;
  return [Math.min(WIDTH_RANGE[1], Math.max(WIDTH_RANGE[0], w)), ((g.pct - 50) / 50) * BRIGHT];
}

// riverAttr: per river vertex [width factor, brightness] for gl.js. Each
// segment takes the nearest gauge on a river of the same name; a river with
// no gauge keeps its plain look. segs is water.riverMesh's answer.
export function riverAttr(water, segs, gauges, lon0, lat0) {
  const at = gauges.map((g) => ({ river: g.river, p: toKm(g.lon, g.lat, lon0, lat0), look: flowLook(g) }));
  const out = new Float32Array(segs.length * 8);
  segs.forEach((s, i) => {
    const name = water.rivers[s.r].name;
    let best = null;
    let far = Infinity;
    for (const g of at) {
      if (g.river !== name) continue;
      const d = Math.hypot(g.p[0] - s.x, g.p[1] - s.n);
      if (d < far) [best, far] = [g, d];
    }
    const [w, b] = best ? best.look : [1, 0];
    for (let v = 0; v < 4; v++) out.set([w, b], 8 * i + 2 * v);
  });
  return out;
}

// USGS WaterWatch classes of a percentile
export function flowWord(pct) {
  if (pct < 10) return "much below normal";
  if (pct < 25) return "below normal";
  if (pct <= 75) return "normal";
  return pct <= 90 ? "above normal" : "much above normal";
}


// the gauge the readout names: Benham Falls, else the first
const NAMED = "14064500";

// The state asks users of unreviewed gauge values to call them provisional.
function flowLine(gauges) {
  const g = gauges.find((x) => x.id === NAMED) || gauges[0];
  const agencies = [...new Set(gauges.map((x) => x.agency.toUpperCase()))].sort().join(" and ");
  const stale = gauges.some((x) => x.stale) ? " (stale)" : "";
  return `river flow: ${g.name} ${Math.round(g.cfs)} cfs, ${flowWord(g.pct)} (${agencies}, provisional)${stale}`;
}

export function iceLine(state, temps) {
  const what = state.frozen ? `lake ice: ${state.frozen} of ${state.total} lakes frozen` : "lakes: open water";
  return `${what} (estimated from air temperatures)${temps.stale ? " (stale)" : ""}`;
}

// scene state for a validated snapshot. opts: { flow, ice (switches), low
// (lowest tier: static water), mode (time control) }
export function waterScene(snap, opts) {
  const state = (on, have) => {
    if (!on) return "off";
    if (opts.low) return "low";
    if (opts.mode && opts.mode !== "now") return "moment";
    return have ? "on" : "missing";
  };
  const flow = state(opts.flow, snap && snap.flow);
  const ice = state(opts.ice, snap && snap.lakeTemp);
  return {
    flowState: flow,
    iceState: ice,
    gauges: flow === "on" ? snap.flow.gauges : null,
    temps: ice === "on" ? snap.lakeTemp : null,
    line: flow === "on" ? flowLine(snap.flow.gauges) : "",
  };
}
