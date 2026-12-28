// The recorded days (blog/public/terrain/moments/, written by
// blog/dev/cmd/moments): every frame passes the checks the live weather
// passes, with nothing dropped.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validSnapshot } from "../../../blog/public/js/terrain/wx.js";
import { validAurora } from "../../../blog/public/js/terrain/aurora.js";
import { validFires, WINDOW_MIN } from "../../../blog/public/js/terrain/fires.js";
import { validSmoke } from "../../../blog/public/js/terrain/smoke.js";
import { validSnow } from "../../../blog/public/js/terrain/snow.js";
import { validFlow } from "../../../blog/public/js/terrain/flow.js";
import { validInversion } from "../../../blog/public/js/terrain/inversion.js";

const dir = resolve(process.cwd(), "../blog/public/terrain/moments") + "/";
// the index names each file with a hash of what is in it (?v=)
const text = (file) => readFileSync(dir + file.split("?")[0], "utf8");
const doc = (file) => JSON.parse(text(file));
const index = doc("index.json");
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const FRAME = ["v", "now", "bend", "stations", "clouds", "wind", "fog", "aurora", "smoke", "flow", "inversion", "precipSource", "localPrecip"];

describe("the index", () => {
  it("lists every file, in the days' own words", () => {
    expect(index.v).toBe(1);
    expect(index.days.map((d) => d.file.split("?")[0]).concat("index.json").sort()).toEqual(readdirSync(dir).sort());
    for (const d of index.days) {
      const m = doc(d.file);
      // static files are cached for a year: a changed day needs a new address
      const hash = createHash("sha256").update(text(d.file).trimEnd()).digest("hex").slice(0, 10);
      expect(d.file).toBe(`${d.id}.json?v=${hash}`);
      expect({ id: m.id, title: m.title, label: m.label, from: m.from, to: m.to, at: m.at, file: d.file }).toEqual(d);
      for (const t of [d.from, d.to, d.at]) expect(t).toMatch(ISO);
      expect(Date.parse(d.from) <= Date.parse(d.at) && Date.parse(d.at) <= Date.parse(d.to)).toBe(true);
    }
  });
});

describe.each(index.days.map((d) => [d.id, doc(d.file)]))("%s", (id, m) => {
  it("has frames in order that say only what the contract allows", () => {
    expect(m.v).toBe(1);
    expect(m.frames[0].now).toBe(m.from);
    let last = 0;
    for (const f of m.frames) {
      expect(f.now).toMatch(ISO);
      const t = Date.parse(f.now);
      expect(t > last && t < Date.parse(m.to)).toBe(true);
      last = t;
      for (const k of Object.keys(f)) expect(FRAME).toContain(k);
    }
  });

  it("passes the browser's checks in every frame", () => {
    for (const f of m.frames) {
      const ms = Date.parse(f.now);
      const v = validSnapshot({ ...f, status: "fixture" }, ms);
      expect(v).not.toBeNull();
      // everything a frame carries survives the check
      for (const k of ["bend", "clouds", "wind", "fog"]) expect(v[k] !== undefined).toBe(f[k] !== undefined);
      if (f.bend) {
        for (const k of ["name", "station", "text", "tempF", "windMph", "gustMph", "windDir", "visMi"]) expect(v.bend[k]).toEqual(f.bend[k]);
        expect(v.status).toBe("fixture");
      }
      if (f.clouds) expect([v.clouds.cover, v.clouds.baseM]).toEqual([f.clouds.cover, f.clouds.baseM ?? null]);
      expect(v.localPrecip).toHaveLength((f.localPrecip || []).length);
      if (f.aurora) expect(validAurora(f.aurora, ms, true)).toMatchObject({ kp: f.aurora.kp, visible: f.aurora.visible });
      if (f.smoke) expect(validSmoke(f.smoke, ms, true)).toMatchObject({ density: f.smoke.density, coverage: f.smoke.coverage });
      if (f.flow) expect(validFlow(f.flow, ms, true).gauges).toHaveLength(f.flow.gauges.length);
      if (f.inversion) expect(validInversion(f.inversion, ms, true)).toMatchObject({ kind: f.inversion.kind, topM: f.inversion.topM });
    }
    if (m.snow) expect(validSnow(m.snow, Date.parse(m.from), true)).not.toBeNull();
  });

  it("has fires the browser accepts from their satellite pass on", () => {
    if (!m.fires) return;
    const from = Date.parse(m.from);
    for (const f of [...m.frames.map((x) => x.now), m.at, m.to]) {
      const min = (Date.parse(f) - from) / 60000;
      const d = m.fires.rows.filter((r) => min >= r[4] && min - r[4] <= WINDOW_MIN).map((r) => [...r.slice(0, 4), min - r[4], r[5], r[6]]);
      expect(validFires({ source: "firms", asOf: f, d }, Date.parse(f), true).d).toHaveLength(d.length);
      if (f === m.at) expect(d.length).toBeGreaterThan(300);
    }
  });

  it("says where each thing comes from", () => {
    for (const f of m.facts) {
      expect(["recorded", "modelled", "computed", "drawn", "unknown"]).toContain(f.kind);
      expect(f.text).toMatch(/^[A-Z][^-–—]*\.$/);
      if (f.url) expect(f.url).toMatch(/^https:\/\//);
    }
    // a frame never carries what the facts call unknown
    const lost = m.facts.filter((f) => f.kind === "unknown").map((f) => f.what);
    const field = { sky: "clouds", wind: "wind", smoke: "smoke", river: "flow", inversion: "inversion", temperature: "stations" };
    for (const what of lost) if (field[what]) expect(m.frames.some((f) => f[field[what]] !== undefined)).toBe(false);
    if (lost.includes("snow")) expect(m.snow).toBeUndefined();
  });
});
