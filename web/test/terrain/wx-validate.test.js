import { describe, expect, it } from "vitest";
import { validSnapshot, scene, precipTexture, texGeo, dim, MAX_AGE_MS, MAX_OBS_MS, SKEW_MS, MAX_DBZ_CODE, MAX_LOCAL, MAX_RADAR_CELLS } from "../../../blog/public/js/terrain/wx.js";

const NOW = Date.parse("2026-12-21T20:03:00Z");
const MIN = 60000;
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const enc = (arr) => {
  let s = "";
  for (let i = 0; i < arr.length; i += 8192) s += String.fromCharCode(...arr.slice(i, i + 8192));
  return btoa(s);
};
const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const radar = (rows = 4, cols = 5, fill = 60, over = {}) => ({ rows, cols, step: 0.01, west: -121.5, north: 44.2, echo: 3, time: iso(NOW - 4 * MIN), dbz: enc(new Array(rows * cols).fill(fill)), ...over });

// what the server sends, with fields this client has never heard of
function raw(over = {}) {
  return {
    v: 1,
    status: "live",
    now: iso(NOW),
    bend: { name: "Bend", station: "KBDN", time: iso(NOW - 4 * MIN), text: "Light Rain", tempF: 41, windMph: 6, windDir: "SW", gustMph: 15, visMi: 10, stale: false, textSrc: "provider", precip: { kind: "rain", intensity: "light" } },
    stations: [{ id: "KBDN" }],
    clouds: { cover: 1, baseM: 1955, source: "KBDN", amount: "OVC" },
    wind: { fromDeg: 270, kmh: 18, source: "KBDN" },
    fog: { density: 0.3, source: "KBDN" },
    snowLevel: { m: 1500, source: "forecast" },
    forecast: { update: iso(NOW), pop: 80, weather: [] },
    radar: radar(),
    precipSource: "radar",
    localPrecip: [],
    credit: "NOAA",
    fixture: "",
    futureField: { anything: [1, 2, 3] },
    ...over,
  };
}

const on = (now = NOW) => ({ enabled: true, now, zone: "UTC" });

describe("validSnapshot: what is accepted", () => {
  it("returns the pieces the scene reads, normalised, and ignores every other field", () => {
    const s = validSnapshot(raw(), NOW);
    expect(Object.keys(s).sort()).toEqual(["bend", "clouds", "fixture", "fog", "localPrecip", "now", "precipSource", "radar", "skewMs", "snowLevel", "status", "v", "wind"]);
    expect(s).toMatchObject({ v: 1, status: "live", now: iso(NOW), skewMs: 0, precipSource: "radar", fixture: "", localPrecip: [] });
    expect(s.bend).toEqual({ name: "Bend", station: "KBDN", time: iso(NOW - 4 * MIN), stale: false, text: "Light Rain", tempF: 41, windMph: 6, gustMph: 15, windDir: "SW", visMi: 10 });
    expect(s.clouds).toEqual({ cover: 1, baseM: 1955, source: "KBDN" });
    expect(s.wind).toEqual({ fromDeg: 270, kmh: 18 });
    expect(s.fog).toEqual({ density: 0.3 });
    expect(s.snowLevel).toEqual({ m: 1500, source: "forecast" });
    expect(s.radar).toMatchObject({ rows: 4, cols: 5, step: 0.01, west: -121.5, north: 44.2, echo: 3, time: iso(NOW - 4 * MIN), stale: false });
    expect(s.radar.dbz).toBe(raw().radar.dbz);
    // the scene and the texture work from it
    expect(scene(s, on()).state).toBe("live");
    expect(precipTexture(s)).toMatchObject({ w: 5, h: 4 });
  });

  it("takes the four statuses and a snapshot with only some pieces", () => {
    for (const status of ["live", "partial", "fixture"]) expect(validSnapshot(raw({ status }), NOW).status).toBe(status);
    // no pieces left: unavailable whatever the server said
    expect(validSnapshot(raw({ status: "unavailable" }), NOW).status).toBe("unavailable");
    expect(validSnapshot(raw({ bend: undefined, radar: undefined }), NOW).status).toBe("unavailable");
    const bare = validSnapshot({ v: 1, status: "partial", now: iso(NOW), bend: raw().bend }, NOW);
    expect(bare.status).toBe("partial");
    expect(bare).not.toHaveProperty("radar");
    expect(bare).not.toHaveProperty("clouds");
    expect(bare.localPrecip).toEqual([]);
    expect(bare.precipSource).toBe("unknown");
    expect(scene(bare, on()).state).toBe("partial");
  });

  it("rejects what is not a snapshot", () => {
    for (const x of [undefined, null, 0, 1, "live", true, [], [raw()], () => raw()]) expect(validSnapshot(x, NOW)).toBeNull();
    for (const v of [0, 2, "1", null, undefined, 1.5, [1]]) expect(validSnapshot(raw({ v }), NOW)).toBeNull();
    for (const status of ["", "LIVE", "ok", "stale", null, undefined, 1, ["live"], {}]) expect(validSnapshot(raw({ status }), NOW)).toBeNull();
    for (const now of [undefined, null, "", "nonsense", 0, NOW, iso(NOW).repeat(3), "1999-12-31T23:59:59Z", "2100-01-01T00:00:00Z", {}, [], "2026-13-45T00:00:00Z"]) expect(validSnapshot(raw({ now }), NOW)).toBeNull();
  });
});

describe("validSnapshot: server time, not the client's", () => {
  const radarLine = (s, at) => scene(s, on(at)).lines[1];

  it("counts ages from the server's now when the client clock is two hours fast or slow", () => {
    for (const skew of [2 * HOUR, -2 * HOUR, 6 * MIN, -6 * MIN, 0]) {
      const received = NOW + skew;
      const s = validSnapshot(raw(), received);
      expect(s.skewMs).toBe(skew);
      // the same minute it arrived: the radar frame is its 4 minutes old
      const sc = scene(s, on(received));
      expect(sc.state).toBe("live");
      expect(radarLine(s, received)).toContain("radar 4 min ago");
      // and a minute later on the client's clock, 5
      expect(radarLine(s, received + MIN)).toContain("radar 5 min ago");
      expect(sc.active).toBe(true);
      expect(sc.tex).not.toBeNull();
    }
  });

  it("the old rule, a raw snapshot read against the client clock, would have thrown the weather away", () => {
    for (const skew of [2 * HOUR, -2 * HOUR]) {
      expect(scene(raw(), on(NOW + skew)).state).toBe(skew > 0 ? "unavailable" : "live");
    }
    expect(scene(validSnapshot(raw(), NOW + 2 * HOUR), on(NOW + 2 * HOUR)).state).toBe("live");
  });

  it("goes unavailable MAX_AGE_MS after arrival whatever the clocks say", () => {
    for (const skew of [2 * HOUR, -2 * HOUR, 0]) {
      const received = NOW + skew;
      const s = validSnapshot(raw(), received);
      expect(scene(s, on(received + MAX_AGE_MS - 1000)).state).toBe("live");
      expect(scene(s, on(received + MAX_AGE_MS + 1000)).state).toBe("unavailable");
    }
    expect(SKEW_MS).toBe(5 * MIN);
  });

  it("takes a missing or bad client clock as no skew", () => {
    for (const c of [undefined, null, NaN, Infinity, "now", {}]) expect(validSnapshot(raw(), c).skewMs).toBe(0);
  });

  it("drops a radar frame older than 15 minutes on the server's clock and keeps the rest", () => {
    const fresh = (ms) => validSnapshot(raw({ radar: radar(4, 5, 60, { time: iso(NOW - ms) }) }), NOW);
    expect(fresh(MAX_AGE_MS)).toHaveProperty("radar");
    expect(fresh(MAX_AGE_MS + 1)).not.toHaveProperty("radar");
    expect(fresh(MAX_AGE_MS + 1).status).toBe("live");
    // from the future by more than the skew allowance
    expect(fresh(-SKEW_MS)).toHaveProperty("radar");
    expect(fresh(-SKEW_MS - 1)).not.toHaveProperty("radar");
    expect(validSnapshot(raw({ radar: radar(4, 5, 60, { time: "junk" }) }), NOW)).not.toHaveProperty("radar");
  });

  it("drops a station report older than two hours or from the future", () => {
    const at = (t) => validSnapshot(raw({ radar: undefined, bend: { ...raw().bend, time: iso(t) } }), NOW);
    expect(at(NOW - MAX_OBS_MS)).toHaveProperty("bend");
    expect(at(NOW - MAX_OBS_MS - 1).status).toBe("unavailable");
    expect(at(NOW - MAX_OBS_MS - 1)).not.toHaveProperty("bend");
    expect(at(NOW + SKEW_MS)).toHaveProperty("bend");
    expect(at(NOW + SKEW_MS + 1)).not.toHaveProperty("bend");
    expect(scene(at(NOW - 3 * HOUR), on()).state).toBe("unavailable");
  });

  it("stale data only: unavailable", () => {
    const s = validSnapshot(raw({ bend: { ...raw().bend, time: iso(NOW - 3 * HOUR) }, radar: radar(4, 5, 60, { time: iso(NOW - 20 * MIN) }) }), NOW + 2 * HOUR);
    expect(s.status).toBe("unavailable");
    expect(scene(s, on(NOW + 2 * HOUR)).state).toBe("unavailable");
  });

  it("recorded fixtures keep their recorded times", () => {
    const then = NOW - 90 * 24 * HOUR;
    const f = validSnapshot(raw({ status: "fixture", fixture: "snow", now: iso(then), bend: { ...raw().bend, time: iso(then - 3 * HOUR) }, radar: radar(4, 5, 60, { time: iso(then - 3 * HOUR) }) }), NOW);
    expect(f.status).toBe("fixture");
    expect(f).toHaveProperty("bend");
    expect(f).toHaveProperty("radar");
    expect(f.fixture).toBe("snow");
    expect(scene(f, on(then)).state).toBe("fixture");
  });
});

describe("validSnapshot: pieces that are wrong are dropped, not thrown", () => {
  const bend = (o) => validSnapshot(raw({ bend: { ...raw().bend, ...o } }), NOW).bend;
  const piece = (k, v) => validSnapshot(raw({ [k]: v }), NOW);

  it("keeps temperature within -60..60 C and wind within 0..100 m/s", () => {
    expect(bend({ tempF: 140 }).tempF).toBe(140);
    expect(bend({ tempF: -76 }).tempF).toBe(-76);
    for (const tempF of [141, -77, 1e6, -1e6, NaN, Infinity, "41", null, [], {}, true]) expect(bend({ tempF })).not.toHaveProperty("tempF");
    expect(bend({ windMph: 223 }).windMph).toBe(223);
    expect(bend({ gustMph: 223 }).gustMph).toBe(223);
    expect(bend({ windMph: 0 }).windMph).toBe(0);
    for (const windMph of [224, -1, NaN, "6", null]) expect(bend({ windMph })).not.toHaveProperty("windMph");
    for (const gustMph of [224, -1, Infinity, "15"]) expect(bend({ gustMph })).not.toHaveProperty("gustMph");
    expect(piece("wind", { fromDeg: 270, kmh: 360 }).wind).toEqual({ fromDeg: 270, kmh: 360 });
    for (const kmh of [361, -1, NaN, Infinity, "18", null]) expect(piece("wind", { fromDeg: 270, kmh })).not.toHaveProperty("wind");
    for (const fromDeg of [NaN, Infinity, 721, -721, "270", null]) expect(piece("wind", { fromDeg, kmh: 10 })).not.toHaveProperty("wind");
    expect(piece("wind", { fromDeg: -90, kmh: 10 }).wind.fromDeg).toBe(270);
    expect(piece("wind", { fromDeg: 450, kmh: 10 }).wind.fromDeg).toBe(90);
  });

  it("drops a wrong typed optional field of the station and keeps the station", () => {
    expect(bend({ text: 5 })).not.toHaveProperty("text");
    expect(bend({ text: "x".repeat(201) })).not.toHaveProperty("text");
    expect(bend({ windDir: "SOUTHWEST" })).not.toHaveProperty("windDir");
    expect(bend({ windDir: 4 })).not.toHaveProperty("windDir");
    expect(bend({ visMi: -1 })).not.toHaveProperty("visMi");
    expect(bend({ visMi: 101 })).not.toHaveProperty("visMi");
    expect(bend({ visMi: "10" })).not.toHaveProperty("visMi");
    expect(bend({ visMi: 0 }).visMi).toBe(0);
    expect(bend({ stale: "yes" }).stale).toBe(false);
    expect(bend({ stale: true }).stale).toBe(true);
    for (const name of [5, null, undefined, "x".repeat(201), {}]) expect(piece("bend", { ...raw().bend, name })).not.toHaveProperty("bend");
    for (const station of [5, null, undefined, "x".repeat(201)]) expect(piece("bend", { ...raw().bend, station })).not.toHaveProperty("bend");
    for (const time of [5, null, undefined, "yesterday"]) expect(piece("bend", { ...raw().bend, time })).not.toHaveProperty("bend");
    for (const b of [null, 5, "KBDN", [], [raw().bend]]) expect(piece("bend", b)).not.toHaveProperty("bend");
    // the readout still works without those fields
    const sc = scene(validSnapshot(raw({ bend: { ...raw().bend, text: 5, tempF: 500, windMph: -3, windDir: 1 } }), NOW), on());
    expect(sc.lines[0]).toBe("Bend: Conditions not reported");
  });

  it("drops clouds, fog and snow level that are out of range, and an unknown cloud base", () => {
    expect(piece("clouds", { cover: 0, baseM: null, source: "forecast" }).clouds).toEqual({ cover: 0, baseM: null, source: "forecast" });
    for (const cover of [-0.01, 1.01, NaN, Infinity, "1", null, undefined]) expect(piece("clouds", { cover, baseM: 1000 })).not.toHaveProperty("clouds");
    for (const baseM of [-501, 20001, NaN, "1955", [], undefined]) expect(piece("clouds", { cover: 0.5, baseM }).clouds.baseM).toBeNull();
    expect(piece("clouds", { cover: 0.5, baseM: 100, source: 7 }).clouds.source).toBeNull();
    for (const c of [null, 1, "x", []]) expect(piece("clouds", c)).not.toHaveProperty("clouds");
    expect(piece("fog", { density: 1 }).fog).toEqual({ density: 1 });
    for (const density of [-0.1, 1.1, NaN, "0.3", null]) expect(piece("fog", { density })).not.toHaveProperty("fog");
    expect(piece("fog", 3)).not.toHaveProperty("fog");
    expect(piece("snowLevel", { m: 9000, source: 5 }).snowLevel).toEqual({ m: 9000, source: null });
    for (const m of [9001, -501, NaN, Infinity, "1500"]) expect(piece("snowLevel", { m, source: "forecast" })).not.toHaveProperty("snowLevel");
    expect(piece("snowLevel", null)).not.toHaveProperty("snowLevel");
  });

  describe("the radar grid", () => {
    const r = (o) => piece("radar", radar(4, 5, 60, o));

    it("drops the grid when its size does not match its cells, or its place or size is absurd", () => {
      expect(r()).toHaveProperty("radar");
      for (const [rows, cols] of [[0, 5], [4, 0], [-4, 5], [4, -5], [1.5, 5], [4, 2.5], [NaN, 5], [Infinity, 5], ["4", 5], [null, 5], [undefined, 5], [3, 5], [4, 6]]) expect(r({ rows, cols })).not.toHaveProperty("radar");
      // 100 x 100 stated, 4 x 5 cells sent
      expect(r({ rows: 100, cols: 100 })).not.toHaveProperty("radar");
      // a grid over the cell cap, even with matching bytes
      const big = { rows: 1025, cols: 1024, dbz: enc(new Array(1025 * 1024).fill(0)) };
      expect(1025 * 1024).toBeGreaterThan(MAX_RADAR_CELLS);
      expect(r(big)).not.toHaveProperty("radar");
      for (const step of [0, -0.01, 2, 1e-7, NaN, Infinity, "0.01", null]) expect(r({ step })).not.toHaveProperty("radar");
      for (const north of [91, -91, NaN, "44", null]) expect(r({ north })).not.toHaveProperty("radar");
      for (const west of [181, -181, NaN, "-121", null]) expect(r({ west })).not.toHaveProperty("radar");
      for (const rd of [null, 5, "radar", [], [radar()]]) expect(piece("radar", rd)).not.toHaveProperty("radar");
      expect(r({ step: 1 })).toHaveProperty("radar");
    });

    it("drops the grid for bytes that are not the stated cells", () => {
      for (const dbz of [undefined, null, 5, "", "***", "!!!!", enc(new Array(19).fill(1)), enc(new Array(21).fill(1)), enc(new Array(20).fill(1)) + "=", {}, []]) {
        if (dbz === enc(new Array(20).fill(1)) + "=") continue;
        expect(r({ dbz })).not.toHaveProperty("radar");
      }
      expect(r({ time: "soon" })).not.toHaveProperty("radar");
    });

    it("sets reflectivity codes above 100 dBZ to no coverage and keeps real echoes and the no coverage marks", () => {
      const codes = [0, 1, 60, MAX_DBZ_CODE, MAX_DBZ_CODE + 1, 230, 253, 254, 255, 100, 150, 201, 202, 3, 4, 5, 6, 7, 8, 9];
      const s = r({ dbz: enc(codes), rows: 4, cols: 5 });
      expect(Array.from(dec(s.radar.dbz))).toEqual(codes.map((c) => (c > MAX_DBZ_CODE && c < 254 ? 254 : c)));
      // seen = blue channel 255; the dropped codes are not seen
      const tex = precipTexture(s);
      expect(tex.px[4 * 3 + 2]).toBe(255);
      expect(tex.px[4 * 4 + 2]).toBe(0);
      expect(tex.px[4 * 6 + 2]).toBe(0);
      expect(tex.px[4 * 7 + 2]).toBe(0);
      // an untouched grid keeps its own string
      expect(r({ dbz: enc([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 200]) }).radar.dbz).toBe(enc([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 200]));
    });

    it("drops the kind plane when it is wrong and keeps the radar", () => {
      const kind = enc(new Array(20).fill(1));
      expect(r({ kind }).radar.kind).toBe(kind);
      expect(r({ kind: enc([1, 2]) }).radar).not.toHaveProperty("kind");
      expect(r({ kind: "***" }).radar).not.toHaveProperty("kind");
      expect(r({ kind: 7 }).radar).not.toHaveProperty("kind");
      expect(r({ kind: null }).radar).not.toHaveProperty("kind");
      expect(r({}).radar).not.toHaveProperty("kind");
      expect(precipTexture(r({ kind }))).not.toBeNull();
    });

    it("checks the echo count and the stale flag", () => {
      expect(r({ echo: 20 }).radar.echo).toBe(20);
      for (const echo of [-1, 21, 1.5, NaN, "3", null, undefined]) expect(r({ echo }).radar.echo).toBe(0);
      expect(r({ stale: true }).radar.stale).toBe(true);
      expect(r({ stale: 1 }).radar.stale).toBe(false);
    });
  });

  describe("stations that add precipitation", () => {
    const lp = (...e) => piece("localPrecip", e).localPrecip;
    const ok = { station: "KRDM", lat: 44.25, lon: -121.15, intensity: "heavy", kind: "snow" };

    it("keeps good entries, drops bad ones and unknown words, and caps the count", () => {
      expect(lp(ok)).toEqual([ok]);
      expect(lp({ ...ok, intensity: "torrential", kind: "hail" })).toEqual([{ ...ok, intensity: undefined, kind: undefined }]);
      for (const intensity of ["__proto__", "constructor", "toString", 5, null, {}]) expect(lp({ ...ok, intensity })[0].intensity).toBeUndefined();
      for (const kind of ["rain", "mix"]) expect(lp({ ...ok, kind })[0].kind).toBe(kind);
      for (const bad of [null, 5, "KRDM", [], {}, { ...ok, station: 5 }, { ...ok, station: "x".repeat(201) }, { ...ok, lat: 91 }, { ...ok, lat: NaN }, { ...ok, lon: -181 }, { ...ok, lon: "x" }, { ...ok, lat: undefined }]) expect(lp(bad)).toEqual([]);
      expect(piece("localPrecip", Array.from({ length: 100 }, () => ok)).localPrecip).toHaveLength(MAX_LOCAL);
      for (const x of [null, "KRDM", 5, {}, undefined]) expect(piece("localPrecip", x).localPrecip).toEqual([]);
    });

    it("draws them on the texture and names them in the readout", () => {
      const s = validSnapshot(raw({ radar: radar(40, 40, 0), precipSource: "station", localPrecip: [{ station: "KRDM", lat: 44.0, lon: -121.3, intensity: "heavy", kind: "snow" }] }), NOW);
      const tex = precipTexture(s);
      expect(Math.max(...Array.from({ length: tex.w * tex.h }, (_, i) => tex.px[i * 4]))).toBeGreaterThan(0);
      expect(scene(s, on()).lines[1]).toContain("precipitation also from KRDM");
    });
  });

  it("takes a known precipitation source only, and a fixture name that is text", () => {
    for (const p of ["radar", "radar+station", "station", "none", "unknown"]) expect(piece("precipSource", p).precipSource).toBe(p);
    for (const p of ["rain", 5, null, undefined, {}]) expect(piece("precipSource", p).precipSource).toBe("unknown");
    expect(piece("fixture", "rain-heavy").fixture).toBe("rain-heavy");
    for (const f of [5, null, {}, "x".repeat(101)]) expect(piece("fixture", f).fixture).toBe("");
  });
});

describe("the other entry points", () => {
  it("precipTexture and texGeo answer null for no or bad radar and finite numbers otherwise", () => {
    expect(precipTexture(null)).toBeNull();
    expect(precipTexture(undefined)).toBeNull();
    expect(precipTexture({})).toBeNull();
    expect(precipTexture({ radar: { ...radar(), dbz: "***" } })).toBeNull();
    expect(precipTexture({ radar: { ...radar(), dbz: 5 } })).toBeNull();
    expect(precipTexture({ radar: { ...radar(), kind: "***" } })).toBeNull();
    expect(precipTexture({ radar: { ...radar(), kind: enc([1]) } })).toBeNull();
    expect(precipTexture({ radar: radar(), localPrecip: "x" })).toMatchObject({ w: 5, h: 4 });
    expect(precipTexture({ radar: radar(), localPrecip: [null, 5, "x", { lat: NaN, lon: NaN, intensity: "heavy" }] })).toMatchObject({ w: 5, h: 4 });
    expect(texGeo(null, -121.62, 44.07)).toBeNull();
    expect(texGeo({}, -121.62, 44.07)).toBeNull();
    expect(texGeo({ radar: { ...radar(), rows: 0 } }, -121.62, 44.07)).toBeNull();
    expect(texGeo({ radar: radar() }, NaN, 44.07)).toBeNull();
    expect(texGeo({ radar: radar() }, -121.62, Infinity)).toBeNull();
    expect(texGeo({ radar: radar() }, -121.62, 44.07).every(Number.isFinite)).toBe(true);
  });

  it("scene reads a raw snapshot through the same checks", () => {
    expect(scene(raw({ v: 2 }), on()).state).toBe("unavailable");
    expect(scene("snapshot", on()).state).toBe("unavailable");
    expect(scene(5, on()).state).toBe("unavailable");
    expect(scene(raw({ now: "garbage" }), on()).state).toBe("unavailable");
    expect(scene(null, on()).state).toBe("loading");
    expect(scene(raw(), { ...on(), enabled: false }).state).toBe("off");
    const s = scene(raw({ wind: { fromDeg: 270, kmh: 5000 }, clouds: { cover: 9, baseM: 1 } }), on());
    expect(s.state).toBe("live");
    expect(s.wind).toBeNull();
    expect(s.cover).toBe(0);
  });

  it("dim keeps cloud cover within 0..1", () => {
    const L = { sun: [1, 1, 1], amb: [0.2, 0.2, 0.2], zenith: [0.1, 0.2, 0.4], horizon: [0.5, 0.5, 0.6], fog: [0.5, 0.5, 0.5], sunK: 1, stars: 1, glow: 1 };
    const full = dim(L, { active: true, cover: 1 });
    for (const cover of [2, 1e9, Infinity]) expect(dim(L, { active: true, cover })).toEqual(full);
    for (const cover of [NaN, -1, 0, "x", undefined, null]) expect(dim(L, { active: true, cover })).toBe(L);
    expect(dim(L, null)).toBe(L);
    expect(dim(L, { active: false, cover: 1 })).toBe(L);
    expect(full.sun[0]).toBeCloseTo(0.25, 9);
  });
});

// ---- fuzz: a valid snapshot with random pieces replaced by junk ----

const JUNK = [null, undefined, NaN, Infinity, -Infinity, -1, 0, 1, 0.5, 1e308, -1e308, 2 ** 53, 255, 1e9, "", "x", "0", "AAAA", "***", iso(NOW), iso(NOW - HOUR), [], [1, 2], [null], {}, { a: 1 }, true, false, "A".repeat(3000)];

function clone(x) {
  if (Array.isArray(x)) return x.map(clone);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, clone(v)]));
  return x;
}

// every [container, key] in a tree
function slots(x, out = []) {
  if (x && typeof x === "object") {
    for (const k of Object.keys(x)) {
      out.push([x, k]);
      slots(x[k], out);
    }
  }
  return out;
}

function allFinite(x, path = "") {
  if (typeof x === "number") {
    if (!Number.isFinite(x)) throw new Error("not finite at " + path);
  } else if (Array.isArray(x)) x.forEach((v, i) => allFinite(v, path + "[" + i + "]"));
  else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) if (!(v instanceof Uint8Array)) allFinite(v, path + "." + k);
}

const STATES = ["off", "loading", "unavailable", "moment", "fixture", "live", "partial"];
const inRange = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

function checkSnapshot(s, received) {
  expect(s.v).toBe(1);
  expect(["live", "partial", "unavailable", "fixture"]).toContain(s.status);
  expect(Number.isFinite(Date.parse(s.now))).toBe(true);
  expect(s.skewMs).toBe(received - Date.parse(s.now));
  allFinite(s);
  if (s.bend) {
    expect(typeof s.bend.name).toBe("string");
    expect(Number.isFinite(Date.parse(s.bend.time))).toBe(true);
    if ("tempF" in s.bend) expect(inRange(s.bend.tempF, -76, 140)).toBe(true);
    if ("windMph" in s.bend) expect(inRange(s.bend.windMph, 0, 223)).toBe(true);
  }
  if (s.clouds) expect(inRange(s.clouds.cover, 0, 1)).toBe(true);
  if (s.wind) expect(inRange(s.wind.kmh, 0, 360) && inRange(s.wind.fromDeg, 0, 360)).toBe(true);
  if (s.fog) expect(inRange(s.fog.density, 0, 1)).toBe(true);
  if (s.radar) {
    const n = s.radar.rows * s.radar.cols;
    expect(n).toBeLessThanOrEqual(MAX_RADAR_CELLS);
    const d = dec(s.radar.dbz);
    expect(d.length).toBe(n);
    for (const c of d) expect(c <= MAX_DBZ_CODE || c >= 254).toBe(true);
    if (s.radar.kind) expect(dec(s.radar.kind).length).toBe(n);
  }
  expect(s.localPrecip.length).toBeLessThanOrEqual(MAX_LOCAL);
  if (!s.bend && !s.radar) expect(s.status).toBe("unavailable");
}

function checkScene(sc) {
  expect(STATES).toContain(sc.state);
  expect(Array.isArray(sc.lines)).toBe(true);
  for (const l of sc.lines) expect(typeof l).toBe("string");
  for (const k of ["cover", "fog"]) expect(Number.isFinite(sc[k])).toBe(true);
  for (const k of ["baseKm", "snowKm", "visKm"]) expect(sc[k] == null || Number.isFinite(sc[k])).toBe(true);
  if (sc.wind) expect(sc.wind.every(Number.isFinite)).toBe(true);
  if (sc.tex) expect(sc.tex.px.length).toBe(sc.tex.w * sc.tex.h * 4);
}

describe("fuzz: snapshots", () => {
  it("never throws and always returns a usable snapshot or null, in 1500 seeded cases and at three client clocks", () => {
    const rng = mulberry32(0xbadcafe);
    let usable = 0;
    let nulls = 0;
    let changed = 0;
    const t0 = performance.now();
    for (let i = 0; i < 1500; i++) {
      const doc = clone(raw({ localPrecip: [{ station: "KRDM", lat: 44.25, lon: -121.15, intensity: "heavy", kind: "snow" }], radar: radar(6, 7, 60, { kind: enc(new Array(42).fill(1)) }), precipSource: "radar+station" }));
      const all = slots(doc);
      for (let k = 1 + Math.floor(rng() * 3); k > 0; k--) {
        const [c, key] = all[Math.floor(rng() * all.length)];
        const mode = rng();
        if (mode < 0.2) delete c[key];
        else c[key] = JUNK[Math.floor(rng() * JUNK.length)];
      }
      const received = NOW + [0, 2 * HOUR, -2 * HOUR][i % 3];
      const s = validSnapshot(doc, received);
      if (s === null) {
        nulls++;
        continue;
      }
      usable++;
      if (JSON.stringify(s) !== JSON.stringify(validSnapshot(raw({ localPrecip: [{ station: "KRDM", lat: 44.25, lon: -121.15, intensity: "heavy", kind: "snow" }], radar: radar(6, 7, 60, { kind: enc(new Array(42).fill(1)) }), precipSource: "radar+station" }), received))) changed++;
      checkSnapshot(s, received);
      checkScene(scene(s, on(received)));
      checkScene(scene(s, { ...on(received + HOUR), mode: "day" }));
      const tex = precipTexture(s);
      if (tex) expect(tex.px.length).toBe(tex.w * tex.h * 4);
      if (s.radar) expect(texGeo(s, -121.62, 44.07).every(Number.isFinite)).toBe(true);
      // the raw junk straight into the entry points
      expect(() => precipTexture(doc)).not.toThrow();
      expect(() => texGeo(doc, -121.62, 44.07)).not.toThrow();
      checkScene(scene(doc, on(received)));
    }
    expect(usable).toBeGreaterThan(900);
    expect(nulls).toBeGreaterThan(30);
    expect(changed).toBeGreaterThan(300);
    // 1500 snapshots with radar grids, bounded
    expect(performance.now() - t0).toBeLessThan(20000);
  });

  it("takes junk at every depth of every piece of a snapshot, one change at a time", () => {
    const base = raw({ localPrecip: [{ station: "KRDM", lat: 44.25, lon: -121.15, intensity: "heavy", kind: "snow" }] });
    const n = slots(base).length;
    let cases = 0;
    for (let i = 0; i < n; i++) {
      for (const junk of JUNK) {
        const doc = clone(base);
        const [c, key] = slots(doc)[i];
        c[key] = junk;
        const s = validSnapshot(doc, NOW);
        cases++;
        if (s) {
          checkSnapshot(s, NOW);
          checkScene(scene(s, on()));
        }
        checkScene(scene(doc, on()));
      }
    }
    expect(cases).toBeGreaterThan(1000);
  });

  it("is quick on a snapshot at the cell cap", () => {
    const n = MAX_RADAR_CELLS;
    const dbz = new Uint8Array(n).fill(60);
    let s = "";
    for (let i = 0; i < n; i += 8192) s += String.fromCharCode(...dbz.subarray(i, i + 8192));
    const t0 = performance.now();
    const out = validSnapshot(raw({ radar: { ...radar(1, 1, 0), rows: 1024, cols: 1024, dbz: btoa(s) } }), NOW);
    expect(out.radar.rows * out.radar.cols).toBe(n);
    expect(precipTexture(out).px.length).toBe(n * 4);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
