import { describe, expect, it } from "vitest";
import { decode, FormatError, HEADER_BYTES, MAX_CELLS, parsePeaks, REQUIRED_PEAKS } from "../../../blog/public/js/terrain/format.js";
import { decodeStars } from "../../../blog/public/js/terrain/stars.js";
import { decodeRoads, cut } from "../../../blog/public/js/terrain/town.js";
import { sectionShots } from "../../../blog/public/js/terrain/shots.js";
import { bin, peaksDoc, trn } from "./data.js";

// a small seeded generator, so every run draws the same cases
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

// every reader may throw FormatError and nothing else; one call is bounded.
// The bound catches a reader that hangs or goes quadratic on bad input. It is
// wall-clock time on a shared CI runner, so it leaves room for a busy machine:
// at 1000 ms it failed runs that only had a loaded host (1,307 ms seen).
const MAX_CASE_MS = 5000;
function run(fn) {
  const t0 = performance.now();
  let out;
  let err = null;
  try {
    out = fn();
  } catch (e) {
    err = e;
  }
  expect(performance.now() - t0).toBeLessThan(MAX_CASE_MS);
  if (err) {
    expect(err).toBeInstanceOf(FormatError);
    expect(err.name).toBe("FormatError");
    expect(typeof err.message).toBe("string");
    return { err };
  }
  return { out };
}

const finite = (x) => typeof x === "number" && Number.isFinite(x);

function wellFormedGrid(t) {
  expect(Number.isInteger(t.w) && Number.isInteger(t.h) && t.w >= 1 && t.h >= 1 && t.w * t.h <= MAX_CELLS).toBe(true);
  for (const k of ["cell", "minM", "stepM", "maxM", "lon0", "lat0", "x0", "y0"]) expect(finite(t[k])).toBe(true);
  expect(t.cell).toBeGreaterThan(0);
  expect(t.stepM).toBeGreaterThan(0);
  expect(t.heights).toBeInstanceOf(Float32Array);
  expect(t.heights.length).toBe(t.w * t.h);
  for (let i = 0; i < t.heights.length; i++) if (!finite(t.heights[i])) throw new Error("non finite height at " + i);
}

describe("decode (terrain grid)", () => {
  const good = () => trn(3, 2, [100, 5, -2, 3, 1, 1]);

  it("decodes the valid buffer and the committed grids", () => {
    wellFormedGrid(run(() => decode(good())).out);
    for (const f of ["terrain-wide-small.bin", "terrain-core-small.bin", "terrain-small.bin"]) wellFormedGrid(run(() => decode(bin(f))).out);
  });

  it("throws FormatError (a plain Error subclass with a name) for what is not a buffer", () => {
    for (const x of [undefined, null, 0, 5, "TRN1", {}, [], new Uint8Array(100), new Float32Array(20), () => 1]) {
      const { err } = run(() => decode(x));
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toBe("not a buffer");
    }
  });

  // each header field: offset, DataView type
  const FIELDS = [
    ["version", 4, "Uint16"],
    ["w", 6, "Uint16"],
    ["h", 8, "Uint16"],
    ["reserved", 10, "Uint16"],
    ["cell", 12, "Float32"],
    ["minM", 16, "Float32"],
    ["stepM", 20, "Float32"],
    ["maxM", 24, "Float32"],
    ["pad", 28, "Uint32"],
    ["lon0", 32, "Float64"],
    ["lat0", 40, "Float64"],
    ["x0", 48, "Float32"],
    ["y0", 52, "Float32"],
  ];
  const MAXV = { Uint16: 65535, Uint32: 4294967295 };

  it("takes every header field at off by one, zero, negative, maximum, NaN and infinity", () => {
    let cases = 0;
    let rejected = 0;
    for (const [, off, type] of FIELDS) {
      const cur = new DataView(good())[`get${type}`](off, true);
      const values = [cur - 1, cur + 1, 0, -1, -cur, MAXV[type] ?? 3.4e38, -3.4e38, 1e300, NaN, Infinity, -Infinity].filter((x) => type.startsWith("Float") || (Number.isInteger(x) && x >= 0 && x <= MAXV[type]));
      for (const x of values) {
        const b = good();
        new DataView(b)[`set${type}`](off, x, true);
        const { out, err } = run(() => decode(b));
        cases++;
        if (err) rejected++;
        else wellFormedGrid(out);
      }
    }
    expect(cases).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThan(40);
  });

  it("rejects the size fields that do not fit the byte length, and huge sizes without allocating", () => {
    const msg = (b) => run(() => decode(b)).err.message;
    const sized = (w, h, len) => {
      const b = new ArrayBuffer(len);
      const v = new DataView(b);
      v.setUint32(0, 0x54524e31, false);
      v.setUint16(4, 2, true);
      v.setUint16(6, w, true);
      v.setUint16(8, h, true);
      v.setFloat32(12, 100, true);
      v.setFloat32(20, 1, true);
      v.setFloat32(24, 100, true);
      v.setFloat64(32, -121, true);
      v.setFloat64(40, 44, true);
      return b;
    };
    expect(msg(sized(0, 5, 100))).toBe("terrain: bad size");
    expect(msg(sized(5, 0, 100))).toBe("terrain: bad size");
    expect(msg(sized(65535, 65535, HEADER_BYTES))).toBe("terrain: bad size");
    expect(msg(sized(2049, 1024, HEADER_BYTES))).toBe("terrain: bad size");
    // at the cap but the bytes are not there
    expect(msg(sized(2048, 1024, HEADER_BYTES + 2 * 2048 * 1024 - 2))).toBe("terrain: truncated");
    expect(msg(sized(3, 2, HEADER_BYTES + 11))).toBe("terrain: truncated");
    expect(msg(sized(3, 2, HEADER_BYTES + 13))).toBe("terrain: wrong length");
    expect(run(() => decode(sized(3, 2, HEADER_BYTES + 12))).out.heights.length).toBe(6);
  });

  it("rejects every truncation and every extension of a valid buffer", () => {
    const full = good();
    for (let n = 0; n < full.byteLength; n++) {
      const { err } = run(() => decode(full.slice(0, n)));
      expect(err).toBeInstanceOf(FormatError);
    }
    for (let extra = 1; extra <= 20; extra++) {
      const b = new Uint8Array(full.byteLength + extra);
      b.set(new Uint8Array(full));
      expect(run(() => decode(b.buffer)).err.message).toBe("terrain: wrong length");
    }
    wellFormedGrid(run(() => decode(full)).out);
  });

  it("survives 800 seeded byte flips of a small grid and 300 of a real header", () => {
    const rng = mulberry32(0xc0ffee);
    let ok = 0;
    for (let i = 0; i < 800; i++) {
      const b = good();
      const u = new Uint8Array(b);
      for (let k = 1 + Math.floor(rng() * 4); k > 0; k--) u[Math.floor(rng() * u.length)] = Math.floor(rng() * 256);
      const { out } = run(() => decode(b));
      if (out) {
        ok++;
        wellFormedGrid(out);
      }
    }
    // flips in the delta payload, the reserved fields and the pad leave a valid grid
    expect(ok).toBeGreaterThan(50);
    const real = new Uint8Array(bin("terrain-small.bin"));
    for (let i = 0; i < 300; i++) {
      const u = real.slice();
      for (let k = 1 + Math.floor(rng() * 3); k > 0; k--) u[Math.floor(rng() * HEADER_BYTES)] = Math.floor(rng() * 256);
      const { out } = run(() => decode(u.buffer));
      if (out) wellFormedGrid(out);
    }
  });
});

// a STR1 file of n stars: header (magic, u16 n, cut, reserved), 6 bytes a star
function starFile(n, fill = (i) => [i * 1000, 30000 + i, 20 + i, 50]) {
  const b = new ArrayBuffer(8 + 6 * n);
  const v = new DataView(b);
  v.setUint32(0, 0x53545231, false);
  v.setUint16(4, n, true);
  v.setUint8(6, 58);
  for (let i = 0; i < n; i++) {
    const [ra, dec, mag, bv] = fill(i);
    v.setUint16(8 + 6 * i, ra & 65535, true);
    v.setUint16(10 + 6 * i, dec & 65535, true);
    v.setUint8(12 + 6 * i, mag & 255);
    v.setUint8(13 + 6 * i, bv & 255);
  }
  return b;
}

function wellFormedStars(s, byteLength) {
  expect(Number.isInteger(s.n)).toBe(true);
  expect(byteLength).toBe(8 + 6 * s.n);
  expect(finite(s.cut)).toBe(true);
  expect(s.data).toBeInstanceOf(Float32Array);
  expect(s.data.length).toBe(5 * s.n);
  for (let i = 0; i < s.data.length; i++) if (!finite(s.data[i])) throw new Error("non finite star value at " + i);
  for (let i = 0; i < s.n; i++) expect(Math.hypot(s.data[5 * i], s.data[5 * i + 1], s.data[5 * i + 2])).toBeCloseTo(1, 5);
}

describe("decodeStars (stars.bin)", () => {
  const good = () => starFile(3);

  it("decodes the valid file and the committed catalogue", () => {
    wellFormedStars(run(() => decodeStars(good())).out, good().byteLength);
    wellFormedStars(run(() => decodeStars(starFile(0))).out, 8);
    const real = bin("stars.bin");
    wellFormedStars(run(() => decodeStars(real)).out, real.byteLength);
  });

  it("throws FormatError for what is not a buffer", () => {
    for (const x of [undefined, null, 0, "STR1", {}, [], new Uint8Array(40)]) expect(run(() => decodeStars(x)).err.message).toBe("not a buffer");
  });

  it("rejects each magic byte changed, each count off by one, zero and maximum, and every truncation", () => {
    for (let i = 0; i < 4; i++) {
      const b = good();
      new Uint8Array(b)[i] ^= 0x20;
      expect(run(() => decodeStars(b)).err.message).toBe("not a star file");
    }
    for (const n of [0, 1, 2, 4, 5, 255, 256, 65534, 65535]) {
      const b = good();
      new DataView(b).setUint16(4, n, true);
      expect(run(() => decodeStars(b)).err.message).toBe("star file has the wrong length");
    }
    const full = good();
    for (let n = 0; n < full.byteLength; n++) expect(run(() => decodeStars(full.slice(0, n))).err).toBeInstanceOf(FormatError);
    const longer = new Uint8Array(full.byteLength + 1);
    longer.set(new Uint8Array(full));
    expect(run(() => decodeStars(longer.buffer)).err.message).toBe("star file has the wrong length");
  });

  it("takes any star value and the cut and reserved bytes as data, with finite output", () => {
    for (const [ra, dec, mag, bv] of [[0, 0, 0, 0], [65535, 65535, 255, 255], [65535, 0, 255, 0], [0, 65535, 0, 255], [32768, 32768, 128, 128]]) {
      const b = starFile(1, () => [ra, dec, mag, bv]);
      new Uint8Array(b)[6] = 255;
      new Uint8Array(b)[7] = 255;
      wellFormedStars(run(() => decodeStars(b)).out, b.byteLength);
    }
  });

  it("survives 800 seeded byte flips", () => {
    const rng = mulberry32(0x57a25);
    let ok = 0;
    for (let i = 0; i < 800; i++) {
      const b = starFile(5);
      const u = new Uint8Array(b);
      for (let k = 1 + Math.floor(rng() * 4); k > 0; k--) u[Math.floor(rng() * u.length)] = Math.floor(rng() * 256);
      const { out } = run(() => decodeStars(b));
      if (out) {
        ok++;
        wellFormedStars(out, b.byteLength);
      }
    }
    expect(ok).toBeGreaterThan(100);
  });
});

describe("decodeRoads (roads.bin)", () => {
  // what is accepted is finite and can be cut without filling the memory
  const wellFormed = (roads) => {
    let pieces = 0;
    for (const r of roads) if (![0, 1].includes(r.cls) || r.xy.length < 4 || !r.xy.every((v) => Math.abs(v) <= 100)) throw new Error("bad road");
    const it = cut(roads);
    let s = it.next();
    while (!s.done) s = it.next();
    pieces = s.value.length / 5;
    expect(pieces).toBeLessThan(300_000);
  };
  it("decodes the committed file", () => wellFormed(run(() => decodeRoads(bin("roads.bin"))).out));

  it("throws FormatError for what is not a buffer, and for every short cut", () => {
    for (const x of [undefined, null, 0, "RDS1", {}, [], new Uint8Array(40)]) expect(run(() => decodeRoads(x)).err.message).toBe("not a buffer");
    const full = bin("roads.bin");
    for (let n = 0; n < 60; n++) expect(run(() => decodeRoads(full.slice(0, n))).err).toBeInstanceOf(FormatError);
  });

  it("survives 150 seeded byte flips", () => {
    const rng = mulberry32(0x20ad5);
    const full = bin("roads.bin");
    let bad = 0;
    for (let i = 0; i < 150; i++) {
      const b = full.slice(0);
      const u = new Uint8Array(b);
      for (let k = 1 + Math.floor(rng() * 4); k > 0; k--) u[Math.floor(rng() * u.length)] = Math.floor(rng() * 256);
      const { out } = run(() => decodeRoads(b));
      if (out) wellFormed(out);
      else bad++;
    }
    expect(bad).toBeGreaterThan(5);
  });
});

// a copy of a value with plain data only
function clone(x) {
  if (Array.isArray(x)) return x.map(clone);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, clone(v)]));
  return x;
}

const JUNK = [null, undefined, NaN, Infinity, -Infinity, -1, 0, 1, 1e308, -1e308, 2 ** 53, "", "x", "7", [], [1], {}, { a: 1 }, true, false, "A".repeat(5000)];

function wellFormedPeaks(peaks) {
  expect(Array.isArray(peaks)).toBe(true);
  expect(peaks.length).toBeLessThanOrEqual(1000);
  for (const p of peaks) {
    expect(typeof p.id === "string" && p.id.length > 0).toBe(true);
    expect(typeof p.name === "string" && p.name.length > 0 && p.name.length <= 200).toBe(true);
    expect(["summit", "place"]).toContain(p.kind);
    for (const k of ["lat", "lon", "elevM", "x", "y"]) expect(finite(p[k])).toBe(true);
    expect(Math.abs(p.lat)).toBeLessThanOrEqual(90);
    expect(Math.abs(p.lon)).toBeLessThanOrEqual(180);
  }
  expect(peaks.some((p) => p.kind === "place")).toBe(true);
  for (const n of REQUIRED_PEAKS) expect(peaks.some((p) => p.kind === "summit" && p.name === n)).toBe(true);
  // the consumer: the shots read x, y and elevM of these entries
  const shots = sectionShots(peaks);
  for (const s of Object.values(shots)) for (const v of [...s.eye, ...s.look]) expect(finite(v)).toBe(true);
}

describe("parsePeaks (peaks.json)", () => {
  const good = () => peaksDoc();
  const spare = (doc) => doc.peaks.findIndex((p) => p.kind === "summit" && !REQUIRED_PEAKS.includes(p.name));

  it("keeps the committed peaks, including those with numeric ids", () => {
    const doc = good();
    expect(run(() => parsePeaks(doc)).out).toHaveLength(doc.peaks.length);
    doc.peaks[0].id = 1147062;
    const out = run(() => parsePeaks(doc)).out;
    expect(out[0].id).toBe("1147062");
    wellFormedPeaks(out);
  });

  it("throws FormatError for documents that are not a list, or lack what the shots need", () => {
    for (const x of [undefined, null, 0, "peaks", [], {}, { peaks: null }, { peaks: {} }, { peaks: "x" }, { peaks: [] }, { peaks: [null, 1, "x", []] }]) expect(run(() => parsePeaks(x)).err).toBeInstanceOf(FormatError);
    const many = good();
    many.peaks = Array.from({ length: 1001 }, () => many.peaks[0]);
    expect(run(() => parsePeaks(many)).err.message).toBe("peaks: no list");
    for (const name of REQUIRED_PEAKS) {
      const doc = good();
      doc.peaks = doc.peaks.filter((p) => p.name !== name);
      expect(run(() => parsePeaks(doc)).err.message).toBe("peaks: missing required entries");
    }
    const noPlace = good();
    noPlace.peaks = noPlace.peaks.filter((p) => p.kind !== "place");
    expect(run(() => parsePeaks(noPlace)).err.message).toBe("peaks: missing required entries");
  });

  it("drops entries with a bad field and keeps the rest", () => {
    for (const field of ["id", "name", "kind", "lat", "lon", "elevM", "x", "y"]) {
      for (const junk of JUNK) {
        const doc = good();
        doc.peaks[spare(doc)][field] = junk;
        const { out, err } = run(() => parsePeaks(doc));
        if (err) throw err;
        wellFormedPeaks(out);
        // a number is a good id (read as text), 0, 1 and -1 are fine places and heights
        const keeps = { id: typeof junk === "string" ? junk !== "" : finite(junk), name: typeof junk === "string" && junk !== "" && junk.length <= 200, kind: false, lat: junk === 0 || junk === 1 || junk === -1, lon: junk === 0 || junk === 1 || junk === -1, elevM: junk === 0 || junk === 1 || junk === -1, x: junk === 0 || junk === 1 || junk === -1, y: junk === 0 || junk === 1 || junk === -1 }[field];
        expect(out.length).toBe(doc.peaks.length - (keeps ? 0 : 1));
      }
    }
    // out of range values
    for (const [field, value] of [["lat", 91], ["lat", -91], ["lon", 181], ["elevM", 9001], ["elevM", -501], ["x", 1e6 + 1], ["y", -1e6 - 1]]) {
      const doc = good();
      doc.peaks[spare(doc)][field] = value;
      expect(run(() => parsePeaks(doc)).out).toHaveLength(doc.peaks.length - 1);
    }
  });

  it("survives 800 seeded mutations of the document", () => {
    const rng = mulberry32(0x9ea5);
    let kept = 0;
    let rejected = 0;
    for (let i = 0; i < 800; i++) {
      const doc = clone(good());
      for (let k = 1 + Math.floor(rng() * 3); k > 0; k--) {
        const mode = rng();
        const p = pick(rng, doc.peaks.filter((x) => x && typeof x === "object" && !Array.isArray(x)));
        if (!p) break;
        if (mode < 0.15) doc.peaks.splice(Math.floor(rng() * doc.peaks.length), 1);
        else if (mode < 0.25) doc.peaks.push(pick(rng, JUNK));
        else if (mode < 0.35) delete p[pick(rng, Object.keys(p))];
        else if (mode < 0.4) doc.peaks = pick(rng, JUNK);
        else p[pick(rng, Object.keys(p))] = pick(rng, JUNK);
        if (!Array.isArray(doc.peaks)) break;
      }
      const { out } = run(() => parsePeaks(doc));
      if (out) {
        kept++;
        wellFormedPeaks(out);
      } else rejected++;
    }
    expect(kept).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThan(20);
  });
});
