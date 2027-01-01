import { describe, it, expect } from "vitest";
import { R_KM, MAX_AGE_MS, STATION_KM, STATION_DBZ, toKm, dbzOf, rateOf, densityOf, precipTexture, texGeo, curtains, ago, scene, dim, cloudLight, throughCloud } from "../../../blog/public/js/terrain/wx.js";
import { nearDeck, overDeck, PASS_KM } from "../../../blog/public/js/terrain/wx.js";
import { UNDER_KM } from "../../../blog/public/js/terrain/shots.js";
import { daylight } from "../../../blog/public/js/terrain/light.js";
import { smokeLight } from "../../../blog/public/js/terrain/smoke.js";
import { programs } from "../../../blog/public/js/terrain/shaders.js";

const NOW = Date.parse("2026-12-21T20:03:00Z");
const iso = (ms) => new Date(ms).toISOString();
const enc = (arr) => btoa(String.fromCharCode(...arr));

// a radar box of rows x cols cells, 0.01 degree each, filled with `fill`
function radar(rows, cols, fill = 0, over = {}) {
  const dbz = new Array(rows * cols).fill(fill);
  return { rows, cols, step: 0.01, west: -121.5, north: 44.2, echo: 3, time: iso(NOW - 4 * 60000), dbz: enc(dbz), ...over };
}

function snap(over = {}) {
  return {
    v: 1,
    status: "live",
    now: iso(NOW),
    bend: { name: "Bend", station: "KBDN", time: iso(NOW - 4 * 60000), tempF: 41, text: "Light Rain", windMph: 6, windDir: "SW", gustMph: 15, visMi: 10, stale: false },
    clouds: { cover: 1, baseM: 1955, source: "ceilometer" },
    wind: { fromDeg: 270, kmh: 18 },
    snowLevel: { m: 1500, source: "forecast" },
    fog: { density: 0.3 },
    radar: radar(4, 5, 60),
    precipSource: "radar",
    localPrecip: [],
    fixture: "",
    ...over,
  };
}

const on = { enabled: true, now: NOW, zone: "UTC" };

describe("units", () => {
  it("toKm is the local equirectangular frame", () => {
    expect(toKm(-121, 44, -121, 44)).toEqual([0, 0]);
    const [, n] = toKm(-121, 45, -121, 44);
    expect(n).toBeCloseTo((R_KM * Math.PI) / 180, 6);
    const [x60] = toKm(-120, 60, -121, 60);
    expect(x60).toBeCloseTo(((R_KM * Math.PI) / 180) * 0.5, 6);
    const [xw] = toKm(-122, 44, -121, 44);
    expect(xw).toBeLessThan(0);
  });

  it("dbzOf maps cell codes", () => {
    expect(dbzOf(0)).toBe(0);
    expect(dbzOf(60)).toBe(30);
    expect(dbzOf(253)).toBe(126.5);
    expect(dbzOf(254)).toBeNaN();
    expect(dbzOf(255)).toBeNaN();
  });

  it("rateOf follows Marshall-Palmer and is 0 below 5 dBZ or unseen", () => {
    expect(rateOf(4.9)).toBe(0);
    expect(rateOf(NaN)).toBe(0);
    expect(rateOf(30)).toBeCloseTo(Math.pow(5, 1 / 1.6), 9);
    expect(rateOf(40)).toBeGreaterThan(rateOf(30));
  });

  it("densityOf is 0 for none, rises, and caps at 1 from 25 mm/h", () => {
    expect(densityOf(0)).toBe(0);
    expect(densityOf(NaN)).toBe(0);
    expect(densityOf(20)).toBeGreaterThan(0);
    expect(densityOf(30)).toBeGreaterThan(densityOf(20));
    expect(densityOf(47)).toBe(1);
    expect(densityOf(70)).toBe(1);
  });

  it("ago formats minutes and hours, never negative", () => {
    expect(ago(0)).toBe("0 min ago");
    expect(ago(-5000)).toBe("0 min ago");
    expect(ago(4 * 60000)).toBe("4 min ago");
    expect(ago(59 * 60000)).toBe("59 min ago");
    expect(ago(65 * 60000)).toBe("1 h 5 min ago");
    expect(ago(59.6 * 60000)).toBe("1 h 0 min ago");
  });
});

describe("precipTexture", () => {
  it("is null without a snapshot or radar", () => {
    expect(precipTexture(null)).toBeNull();
    expect(precipTexture(undefined)).toBeNull();
    expect(precipTexture({})).toBeNull();
  });

  it("is null when a payload length does not match rows x cols", () => {
    const r = radar(4, 5, 60);
    expect(precipTexture({ radar: { ...r, rows: 3 } })).toBeNull();
    expect(precipTexture({ radar: { ...r, kind: enc([1, 2, 3]) } })).toBeNull();
    expect(precipTexture({ radar: { ...r, dbz: undefined } })).toBeNull();
  });

  it("encodes density, kind, seen and alpha per cell", () => {
    const dbz = [0, 60, 254, 255, 94, 0];
    const kind = [0, 1, 2, 3, 5, 254];
    const t = precipTexture({ radar: { rows: 2, cols: 3, step: 0.01, west: -121.5, north: 44.2, dbz: enc(dbz), kind: enc(kind) } });
    expect(t.w).toBe(3);
    expect(t.h).toBe(2);
    const px = (i) => Array.from(t.px.slice(i * 4, i * 4 + 4));
    expect(px(0)).toEqual([0, 0, 255, 255]); // seen, no rain
    expect(px(1)).toEqual([Math.round(densityOf(30) * 255), 80, 255, 255]);
    expect(px(2)).toEqual([0, 160, 0, 255]); // unseen
    expect(px(3)).toEqual([0, 240, 0, 255]);
    expect(px(4)).toEqual([255, 240, 255, 255]); // kind above 3 clamps
    expect(px(5)).toEqual([0, 0, 255, 255]); // kind 254 is none
  });

  it("without a kind plane the kind is 0", () => {
    const t = precipTexture({ radar: radar(2, 2, 60) });
    expect(t.px[1]).toBe(0);
  });

  const big = (extra) => ({ radar: radar(30, 40, 0), ...extra });
  const at = (t, row, col) => {
    const i = (row * t.w + col) * 4;
    return Array.from(t.px.slice(i, i + 4));
  };
  const stationAt = (row, col, over = {}) => ({ lat: 44.2 - row * 0.01, lon: -121.5 + col * 0.01, intensity: "moderate", kind: "rain", station: "KSXX", ...over });

  it("a station report fills a disc where the radar shows nothing", () => {
    const t = precipTexture(big({ localPrecip: [stationAt(15, 20)] }));
    const c = at(t, 15, 20);
    expect(c[0]).toBeGreaterThan(0);
    expect(c[1]).toBe(80);
    expect(c[3]).toBe(128);
    // a cell beyond the radius stays untouched
    expect(at(t, 15, 39)).toEqual([0, 0, 255, 255]);
    expect(STATION_KM).toBe(8);
    expect(STATION_DBZ.moderate).toBe(30);
  });

  it("station kinds: snow 160, mix 240, anything else rain 80; unknown intensity is moderate", () => {
    const snow = precipTexture(big({ localPrecip: [stationAt(15, 20, { kind: "snow", intensity: "heavy" })] }));
    expect(at(snow, 15, 20)[1]).toBe(160);
    expect(at(snow, 15, 20)[0]).toBe(Math.round(densityOf(40) * 255 * 1));
    const mix = precipTexture(big({ localPrecip: [stationAt(15, 20, { kind: "mix", intensity: "light" })] }));
    expect(at(mix, 15, 20)[1]).toBe(240);
    const odd = precipTexture(big({ localPrecip: [stationAt(15, 20, { kind: "hail", intensity: "weird" })] }));
    expect(at(odd, 15, 20)[1]).toBe(80);
    expect(at(odd, 15, 20)[0]).toBe(Math.round(densityOf(30) * 255));
  });

  it("a stronger radar cell is not overwritten by a station", () => {
    const r = radar(30, 40, 0);
    const dbz = Array.from({ length: 30 * 40 }, (_, i) => (i === 15 * 40 + 20 ? 100 : 0));
    const t = precipTexture({ radar: { ...r, dbz: enc(dbz) }, localPrecip: [stationAt(15, 20, { intensity: "light", kind: "snow" })] });
    expect(at(t, 15, 20)).toEqual([255, 0, 255, 255]);
  });

  it("stations at or past the box edge clamp to the grid", () => {
    const t = precipTexture(big({ localPrecip: [stationAt(-2, -2), stationAt(31, 41), stationAt(0, 20)] }));
    expect(t.px.length).toBe(30 * 40 * 4);
    expect(at(t, 0, 20)[3]).toBe(128);
    expect(at(t, 0, 0)[3]).toBe(128);
  });

  it("a snapshot without localPrecip draws radar only", () => {
    const t = precipTexture({ radar: radar(2, 2, 60) });
    expect(t.px[3]).toBe(255);
  });

  it("a station outside the radar box changes nothing", () => {
    const t = precipTexture(big({ localPrecip: [stationAt(500, 500)] }));
    expect(Array.from(t.px).every((v, i) => (i % 4 === 2 ? v === 255 : i % 4 === 3 ? v === 255 : v === 0))).toBe(true);
  });
});

describe("texGeo", () => {
  it("places the north-west corner and the cell size in grid km", () => {
    const r = radar(10, 20, 0);
    const [x, n, dx, dy] = texGeo({ radar: r }, r.west, r.north);
    expect(x).toBeCloseTo(0, 9);
    expect(n).toBeCloseTo(0, 9);
    const kmRow = 0.01 * (Math.PI / 180) * R_KM;
    expect(dy).toBeCloseTo(kmRow, 6);
    expect(dx).toBeCloseTo(kmRow * Math.cos((r.north * Math.PI) / 180), 6);
  });

  it("is relative to the grid origin", () => {
    const r = radar(10, 20, 0);
    const [x, n] = texGeo({ radar: r }, r.west + 1, r.north - 1);
    expect(x).toBeLessThan(0);
    expect(n).toBeGreaterThan(0);
  });
});

describe("curtains", () => {
  const tex = (cells, w = 3, h = 2) => {
    const px = new Uint8Array(w * h * 4);
    cells.forEach(([d, k], i) => {
      px[i * 4] = d;
      px[i * 4 + 1] = k * 80;
    });
    return { w, h, px };
  };
  const geo = [10, 20, 2, 3];

  it("is empty without a texture", () => {
    expect(curtains(null, geo)).toEqual([]);
  });

  it("one curtain per cell above density 8, densest first, at the cell centre", () => {
    const t = tex([[0, 0], [8, 0], [9, 1], [255, 2], [100, 3], [0, 0]]);
    const c = curtains(t, geo);
    expect(c.map((x) => x.d)).toEqual([1, 100 / 255, 9 / 255]);
    expect(c[0]).toEqual({ x: 10 + 0.5 * 2, n: 20 - 1.5 * 3, d: 1, kind: 2 });
    expect(c[1].kind).toBe(3);
    expect(c[2]).toEqual({ x: 10 + 2.5 * 2, n: 20 - 0.5 * 3, d: 9 / 255, kind: 1 });
  });

  it("the cap drops the faintest", () => {
    const t = tex([[200, 1], [100, 1], [50, 1], [20, 1], [30, 1], [40, 1]]);
    const c = curtains(t, geo, 1, 2);
    expect(c.map((x) => x.d)).toEqual([200 / 255, 100 / 255]);
  });

  it("blocks take the strongest cell's density and kind, and edge blocks are partial", () => {
    // 3x2 grid, blocks of 2: block (0,0) holds cells 0,1,3,4; block (2,0) holds 2,5
    const t = tex([[10, 1], [90, 2], [30, 3], [20, 1], [40, 1], [0, 0]]);
    const c = curtains(t, geo, 2);
    expect(c).toHaveLength(2);
    expect(c[0]).toEqual({ x: 10 + 1 * 2, n: 20 - 1 * 3, d: 90 / 255, kind: 2 });
    expect(c[1]).toEqual({ x: 10 + 3 * 2, n: 20 - 1 * 3, d: 30 / 255, kind: 3 });
  });

  it("defaults to a cap of 4096", () => {
    const w = 80, h = 60;
    const px = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) px[i * 4] = 200;
    expect(curtains({ w, h, px }, geo)).toHaveLength(4096);
  });
});

describe("scene", () => {
  it("is off when weather is disabled, loading before the snapshot", () => {
    const off = scene(snap(), { ...on, enabled: false });
    expect(off).toMatchObject({ state: "off", active: false, lines: [] });
    const loading = scene(null, on);
    expect(loading).toMatchObject({ state: "loading", active: false, lines: [] });
  });

  it("is unavailable for the unavailable status, an old or unparsable snapshot, or no data", () => {
    const msg = [];
    expect(scene(snap({ status: "unavailable" }), on)).toMatchObject({ state: "unavailable", active: false, lines: msg });
    // a snapshot built `ms` ago, its observations just before it
    const built = (ms) => snap({ now: iso(NOW - ms), bend: { ...snap().bend, time: iso(NOW - ms - 4 * 60000) }, radar: radar(4, 5, 60, { time: iso(NOW - ms - 4 * 60000) }) });
    expect(scene(built(MAX_AGE_MS + 1), on).state).toBe("unavailable");
    expect(scene(built(MAX_AGE_MS - 1000), on).state).toBe("live");
    expect(scene(snap({ now: "nonsense" }), on).state).toBe("unavailable");
    expect(scene(snap({ bend: null, radar: null }), on).state).toBe("unavailable");
  });

  it("recorded fixture data is never live and keeps its recorded times", () => {
    const then = NOW - 30 * 24 * 3600000;
    const old = snap({ status: "fixture", fixture: "rain", now: iso(then), bend: { ...snap().bend, time: iso(then - 4 * 60000) }, radar: radar(4, 5, 60, { time: iso(then - 4 * 60000) }) });
    const s = scene(old, on);
    expect(s.state).toBe("fixture");
    expect(s.active).toBe(true);
    expect(s.lines.join(" ")).toContain('Fixture "rain"');
  });

  it("a moment other than Now shows clear sky with an explanation", () => {
    for (const mode of ["day", "golden", "night"]) {
      expect(scene(snap(), { ...on, mode })).toMatchObject({ state: "moment", active: false, lines: ["Live weather applies to Now; clear sky shown"] });
    }
    expect(scene(snap(), { ...on, mode: "now" }).state).toBe("live");
    expect(scene(snap(), { ...on, mode: "" }).state).toBe("live");
  });

  it("unavailable wins over moment", () => {
    expect(scene(snap({ status: "unavailable" }), { ...on, mode: "day" }).state).toBe("unavailable");
  });

  it("a live snapshot maps onto scene parameters", () => {
    const s = scene(snap({ fixture: "rain" }), on);
    expect(s.active).toBe(true);
    expect(s.state).toBe("live");
    expect(s.cover).toBe(1);
    expect(s.baseKm).toBeCloseTo(1.955, 9);
    expect(s.cloudSource).toBe("ceilometer");
    expect(s.snowKm).toBe(1.5);
    expect(s.snowSource).toBe("forecast");
    expect(s.fog).toBe(0.3);
    expect(s.visKm).toBeCloseTo(10 * 1.609344, 9);
    expect(s.precipSource).toBe("radar");
    expect(s.echo).toBe(3);
    expect(s.tex.w).toBe(5);
    expect(s.fixture).toBe("rain");
  });

  it("a partial snapshot has state partial", () => {
    expect(scene(snap({ status: "partial" }), on).state).toBe("partial");
  });

  it("wind blows toward from + 180 at its real speed", () => {
    const v = 18 / 3600;
    const w = scene(snap({ wind: { fromDeg: 270, kmh: 18 } }), on).wind; // from the west: east
    expect(w[0]).toBeCloseTo(v, 9);
    expect(w[1]).toBeCloseTo(0, 9);
    const s = scene(snap({ wind: { fromDeg: 180, kmh: 18 } }), on).wind; // from the south: north
    expect(s[0]).toBeCloseTo(0, 9);
    expect(s[1]).toBeCloseTo(v, 9);
    const ne = scene(snap({ wind: { fromDeg: 225, kmh: 36 } }), on).wind; // from the south west
    expect(ne[0]).toBeGreaterThan(0);
    expect(ne[1]).toBeGreaterThan(0);
    expect(scene(snap({ wind: null }), on).wind).toBeNull();
    expect(scene(snap({ wind: { fromDeg: 0, kmh: 0 } }), on).wind).toEqual([0, 0].map((x) => expect.closeTo(x, 9)));
  });

  it("missing pieces fall back", () => {
    const s = scene(snap({ clouds: null, snowLevel: null, fog: null, radar: null, bend: { ...snap().bend, visMi: null } }), on);
    expect(s).toMatchObject({ cover: 0, baseKm: null, cloudSource: null, snowKm: null, snowSource: null, fog: 0, visKm: null, echo: 0, tex: null });
    expect(scene(snap({ clouds: { cover: 0.5, baseM: null, source: "forecast" } }), on).baseKm).toBeNull();
    const radarOnly = scene(snap({ bend: null }), on);
    expect(radarOnly.visKm).toBeNull();
    expect(radarOnly.lines).toHaveLength(1);
  });

  it("names the sky it draws where that denies the airport's words", () => {
    const word = (text, cover) => { const s = snap({ clouds: { cover, baseM: null, source: "forecast" } }); s.bend.text = text; const v = scene(s, on); expect(v.lines[0]).toContain(v.denied || text); return v.denied; };
    expect([word("Clear", 0.1), word("Clear", 0.6), word("Clear", 0.95), word("Few Clouds", 0.9)]).toEqual(["", "Some high cloud", "High cloud", "High cloud"]);
    expect([word("Cloudy", 0.9), word("Cloudy", 0.02), word("Cloudy", 0.3), word("Partly Cloudy", 0.97), word("Partly Cloudy", 0.02)]).toEqual(["", "Clear", "Mostly clear", "Cloudy", "Clear"]);
  });

  it("keeps the station's broken or overcast sky where the drawn sky has a gap over Bend", () => {
    const word = (text, clouds, over) => { const s = snap({ clouds }); s.bend.text = text; return scene(s, { ...on, solid: "clouds: measured", over }).denied; };
    const bkn = { cover: 0.75, baseM: 2575, source: "KBDN" };
    // Dec 22 10:55 PM: KBDN broken at 2,575 m, nothing drawn over Bend
    expect([word("Mostly Cloudy", bkn, 0.02), word("Cloudy", { ...bkn, cover: 1 }, 0.02)]).toEqual(["", ""]);
    // a forecast cover or a scattered layer does not hold the word; a clear report still gives way to cloud
    expect([word("Cloudy", { ...bkn, source: "forecast" }, 0.02), word("Partly Cloudy", { ...bkn, cover: 0.4375 }, 0.02), word("Clear", { cover: 0, baseM: null, source: "KBDN" }, 0.9)]).toEqual(["Clear", "Clear", "High cloud"]);
  });

  it("goes by the clouds drawn as volumes, not by the older picture of them", () => {
    const word = (text, over) => { const s = snap({ clouds: { cover: 0, baseM: null, source: "forecast" } }); s.bend.text = text; return scene(s, { ...on, solid: "clouds: measured", over }).denied; };
    expect([word("Clear", 0.05), word("Clear", 0.15), word("Clear", 0.9), word("Mostly Cloudy", 0.86)]).toEqual(["", "Mostly clear", "High cloud", ""]);
  });

  it("the readout names the station observation and the radar age", () => {
    const { lines } = scene(snap(), on);
    expect(lines[0]).toBe("Bend: Light Rain, 41°F, wind SW 6 mph, gusts 15");
    expect(lines[1]).toMatch(/^KBDN 7:59\sPM · radar 4 min ago · NOAA$/);
  });

  it("formats the station time in the given zone, default Los Angeles", () => {
    const la = scene(snap(), { enabled: true, now: NOW }).lines[1];
    expect(la).toMatch(/KBDN 11:59\sAM/);
    const again = scene(snap(), { ...on, zone: "America/New_York" }).lines[1];
    expect(again).toMatch(/KBDN 2:59\sPM/);
    expect(scene(snap(), on).lines[1]).toMatch(/KBDN 7:59\sPM/);
  });

  it("observation parts are optional", () => {
    const bare = scene(snap({ bend: { name: "Bend", station: "KBDN", time: iso(NOW - 60000), text: "", tempF: null, windMph: null, stale: true } }), on).lines;
    expect(bare[0]).toBe("Bend: Conditions not reported");
    expect(bare[1]).toContain("(stale)");
    const calm = scene(snap({ bend: { ...snap().bend, windMph: 0 } }), on).lines[0];
    expect(calm).toBe("Bend: Light Rain, 41°F, calm");
    const noDir = scene(snap({ bend: { ...snap().bend, windDir: "", gustMph: 0 } }), on).lines[0];
    expect(noDir).toBe("Bend: Light Rain, 41°F, wind 6 mph");
  });

  it("says when the radar is missing or sees no echo", () => {
    expect(scene(snap({ radar: null }), on).lines[1]).toContain("radar unavailable");
    const quiet = scene(snap({ radar: radar(4, 5, 0, { echo: 0 }) }), on).lines[1];
    expect(quiet).toContain("no echo (weak coverage east of the crest)");
  });

  it("names the stations that add precipitation the radar misses", () => {
    const lp = [{ station: "KRDM", lat: 44.25, lon: -121.15 }, { station: "KSXT", lat: 44.1, lon: -121.5 }];
    for (const precipSource of ["station", "radar+station"]) {
      expect(scene(snap({ precipSource, localPrecip: lp }), on).lines[1]).toContain("precipitation also from KRDM, KSXT (radar shows none there)");
    }
    expect(scene(snap({ precipSource: "radar", localPrecip: lp }), on).lines[1]).not.toContain("precipitation also");
  });

  it("flags forecast cloud cover and prefixes a fixture", () => {
    const f = scene(snap({ clouds: { cover: 0.4, baseM: null, source: "forecast" }, fixture: "overcast" }), on).lines[1];
    expect(f.startsWith('Fixture "overcast" · KBDN')).toBe(true);
    expect(f).toContain("cloud cover: forecast");
    expect(f.endsWith(" · NOAA")).toBe(true);
    const plain = scene(snap(), on).lines[1];
    expect(plain).not.toContain("Fixture");
    expect(plain).not.toContain("cloud cover: forecast");
  });
});

describe("dim", () => {
  const L = { sun: [1, 0.8, 0.6], amb: [0.2, 0.2, 0.3], zenith: [0.3, 0.5, 0.9], horizon: [0.9, 0.7, 0.5], fog: [0.6, 0.6, 0.7], sunK: 1, stars: 1, glow: 1, keep: "x" };

  it("returns the light untouched when off, inactive or clear", () => {
    expect(dim(L, null)).toBe(L);
    expect(dim(L, undefined)).toBe(L);
    expect(dim(L, { active: false, cover: 1 })).toBe(L);
    expect(dim(L, { active: true, cover: 0 })).toBe(L);
    expect(dim(L, { active: true, cover: NaN })).toBe(L);
  });

  it("full cover: a quarter of the sun, more ambient, no stars or glow, grey sky", () => {
    const d = dim(L, { active: true, cover: 1 });
    expect(d.sun).toEqual([0.25, 0.2, 0.15]);
    expect(d.amb.map((v) => +v.toFixed(6))).toEqual([0.27, 0.27, 0.405]);
    expect(d.sunK).toBe(0);
    expect(d.stars).toBe(0);
    expect(d.glow).toBe(0);
    expect(d.keep).toBe("x");
    const m = (0.3 + 0.5 + 0.9) / 3;
    expect(d.zenith[0]).toBeCloseTo(0.3 + (m - 0.3) * 0.7, 9);
    expect(d.zenith[2]).toBeCloseTo(0.9 + (m - 0.9) * 0.7, 9);
    // a grey is closer to its mean than the original
    expect(Math.abs(d.horizon[0] - d.horizon[2])).toBeLessThan(Math.abs(L.horizon[0] - L.horizon[2]));
    expect(Math.abs(d.fog[0] - d.fog[2])).toBeLessThan(Math.abs(L.fog[0] - L.fog[2]));
  });

  it("half cover scales in proportion and does not mutate the input", () => {
    const copy = JSON.parse(JSON.stringify(L));
    const d = dim(L, { active: true, cover: 0.5 });
    expect(d.sun[0]).toBeCloseTo(1 - 0.75 * 0.5, 9);
    expect(d.sunK).toBe(0.5);
    expect(d.stars).toBe(0.5);
    expect(L).toEqual(copy);
  });
});

describe("daylight under cloud", () => {
  const day = (alt) => ({ ...L0, ...daylight(alt), lin: 1, dir: [Math.cos((alt * Math.PI) / 180), Math.sin((alt * Math.PI) / 180), 0] });
  const L0 = { zenith: [0.3, 0.5, 0.9], horizon: [0.9, 0.7, 0.5], fog: [0.6, 0.6, 0.7], sunK: 1, stars: 0, glow: 0 };
  const bright = (v) => 0.2126 * v[0] ** 2.2 + 0.7152 * v[1] ** 2.2 + 0.0722 * v[2] ** 2.2;
  const under = (cover) => ({ active: true, cover });
  // all the light on level ground, the sun at its height
  const level = (l, up) => bright(l.sun) * up + bright(l.amb);

  it("passes a quarter of the light at full cover and nearly all of it through scattered cloud", () => {
    expect(throughCloud(0)).toBe(1);
    expect(throughCloud(1)).toBe(0.25);
    expect(throughCloud(0.5)).toBeGreaterThan(0.9);
    for (const alt of [10, 23, 60]) {
      const l = day(alt);
      for (const k of [0.3, 0.8, 1]) {
        // from above the exposure stays, so the measured share shows
        expect(level(cloudLight(l, k, true), l.dir[1]) / level(l, l.dir[1])).toBeCloseTo(throughCloud(k), 2);
      }
    }
  });
  it("is nearly white under an overcast, not sky blue, and has no direct sun", () => {
    const d = dim(day(23), under(1));
    expect(Math.max(...d.sun)).toBe(0);
    expect(d.amb[2] / d.amb[0]).toBeLessThan(1.05);
    expect(day(23).amb[2] / day(23).amb[0]).toBeGreaterThan(1.5);
    // brighter on the picture than a quarter, duller than a clear day
    const clear = level(day(23), day(23).dir[1]);
    expect(bright(d.amb) / clear).toBeGreaterThan(0.5);
    expect(bright(d.amb) / clear).toBeLessThan(0.95);
  });
  it("keeps the open sun for places no cloud covers", () => {
    const l = day(23);
    dim(l, under(1), true).sunOpen.forEach((v, i) => expect(v).toBeCloseTo(l.sun[i], 9));
    dim(l, under(1), true).ambOpen.forEach((v, i) => expect(v).toBeCloseTo(l.amb[i], 9));
    expect(dim(l, under(0.6)).sunOpen[0]).toBeGreaterThan(l.sun[0]);
  });
  it("works without a light direction, and mixes with the plain dimming at dusk", () => {
    const { dir, ...l } = day(23);
    expect(dir).toHaveLength(3);
    expect(cloudLight(l, 1, false).amb.every(Number.isFinite)).toBe(true);
    const [night, noon, dusk] = [0, 1, 0.5].map((lin) => dim({ ...l, lin }, under(0.7)).amb[2]);
    expect(dusk).toBeCloseTo((night + noon) / 2, 9);
  });
  it("lights the ground with the open sun only when its cloud shadows are drawn", () => {
    const { fs } = programs.surface;
    expect(fs).toContain("lam *= 1.0 - mix(0.85, 1.0, uCover) * shade * below;");
    expect(fs).toContain("amb = mix(uAmbOpen, uAmb, below);");
    expect(fs).toContain("uDeckKm > 0.0 && uEye.y > uDeckKm * uExag");
  });
  it("smoke reddens the open sun like the mean one", () => {
    const d = smokeLight(dim(day(23), under(0.5)), 1);
    expect(d.sunOpen[2] / d.sunOpen[0]).toBeCloseTo(d.sun[2] / d.sun[0], 9);
  });
});

describe("passing the sheet of cloud", () => {
  it("thins out close to the eye and is whole at the camera's own distance below it", () => {
    expect([nearDeck(0), nearDeck(0.02), nearDeck(-0.02)]).toEqual([0, 0, 0]);
    expect(nearDeck(0.07)).toBeCloseTo(0.5);
    expect(nearDeck(-0.07)).toBeCloseTo(0.5);
    expect([nearDeck(PASS_KM), nearDeck(-UNDER_KM), nearDeck(3)]).toEqual([1, 1, 1]);
  });
  it("turns the light from below to above over the same stretch, without a step", () => {
    expect([overDeck(-UNDER_KM), overDeck(-PASS_KM), overDeck(0), overDeck(PASS_KM)]).toEqual([0, 0, 0.5, 1]);
    const L = { sun: [1, 0.95, 0.9], amb: [0.4, 0.45, 0.5], zenith: [0.3, 0.4, 0.6], horizon: [0.6, 0.7, 0.8], fog: [0.6, 0.7, 0.8], sunK: 1, stars: 0, glow: 0, lin: 1, dir: [0, 0.5, 0.5] };
    const at = (k) => dim(L, { active: true, cover: 1 }, k).ambOpen[1];
    expect(at(0)).toBe(dim(L, { active: true, cover: 1 }).ambOpen[1]);
    expect(at(1)).toBe(dim(L, { active: true, cover: 1 }, true).ambOpen[1]);
    expect(at(0.5)).toBeLessThan(at(0));
    expect(at(0.5)).toBeGreaterThan(at(1));
  });
});

// rain close by was a comb of 22 wide stripes
describe("rain close by", () => {
  const fs = programs.rain.fs, [, cols] = fs.match(/vUV\.x \* clamp\(([^;]*?)\) \+ vSeed/) || [];
  const at = (vDist) => new Function("clamp", "vDist", `return clamp(${cols});`)((x, a, b) => Math.min(b, Math.max(a, x)), vDist);
  it("gets finer columns the closer it is and keeps 22 from afar", () => {
    expect([at(0.1), at(1), at(3), at(20)]).toEqual([120, 120, 100, 22]);
    expect(at(5)).toBeGreaterThan(at(8));
  });
  it("breaks the columns into short dashes with no fixed comb", () => {
    expect(fs).not.toContain("vUV.x * 22.0");
    expect(fs).toContain("vH * 30.0");
    expect(fs).not.toContain("float rain = vnoise");
  });
  it("is a veil with fine texture up close, not a comb of dark and clear", () => {
    const [, lo, span] = fs.match(/float rain = ([\d.]+) \+ ([\d.]+) \* vnoise/);
    const [, tex] = fs.match(/float tex = ([^;]*);/);
    const step = (a, b, x) => ((t) => t * t * (3 - 2 * t))(Math.min(1, Math.max(0, (x - a) / (b - a))));
    const draw = (rain) => new Function("smoothstep", "mix", "rain", "flake", "snow", "near", `return ${tex};`)(step, (a, b, t) => a + (b - a) * t, rain, 0, 0, 1);
    // the thinnest streak still holds more than half the haze of the densest
    expect(draw(+lo) / draw(+lo + +span)).toBeGreaterThan(0.5);
    expect(draw(+lo + +span) - draw(+lo)).toBeGreaterThan(0.2);
  });
});

// showers far off hung over the ridges like the teeth of a comb
describe("rain as the shader draws it", () => {
  const [, near] = programs.rain.fs.match(/float near = ([^;]*);/) || [], [, tex] = programs.rain.fs.match(/float tex = ([^;]*);/);
  const clamp = (x) => Math.min(1, Math.max(0, x)), step = (a, b, x) => ((t) => t * t * (3 - 2 * t))(clamp((x - a) / (b - a))), mix = (a, b, t) => a + (b - a) * t;
  const at = (vDist, v, snow) => new Function("smoothstep", "mix", "vDist", "rain", "flake", "snow", `const near = ${near || 1}; return ${tex};`)(step, mix, vDist, v, v, snow);
  it.each([["rain", 0], ["snow", 1]])("shows the streaks of %s nearby and a soft veil in the distance", (_, snow) => {
    expect(at(1, 1, snow) - at(1, 0, snow)).toBeGreaterThan(0.6);
    expect(at(20, 1, snow) - at(20, 0, snow)).toBeLessThan(0.15);
    expect(at(20, 0, snow)).toBeGreaterThan(0.4);
  });
});
