// The weight of a first visit to the home page with the live scene at the
// highest quality (limit W2: 2,667 KiB). The scene runs here against the real
// files, at the addresses the template gives it, with the clock moved: the
// night sky, the lamps and the pictures by day only weigh something in their
// own case. The merge check's browser has no graphics card and never
// sees any of this.
//
// Not a browser: what the browser itself decides (which pictures it loads) is
// read from the page's rules, and REST covers what the files here cannot show.
// On develop 163b056 the sums came within 4 KiB of a real Chromium's in all
// four cases (measured: 2,435, 2,515, 2,608 and 2,688). A visit as the limit
// has it: nobody scrolls, and the scene is live within eight seconds. A reader
// who scrolls sooner, or waits longer, also gets the lower stills near them.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { BEND, sunPosition } from "../../../blog/public/js/terrain/astro.js";
import { LAND_SIZE } from "../../../blog/public/js/terrain/shaders.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const LIMIT = 2667;
// clear room, so that the next small thing does not put the page over
const ROOM = 50;
// the page itself, icons, the weather and the headers, less what the build takes
// off the scripts, and the trees that the camera's first slow sway brings in: set
// so that the sum by night meets a real Chromium's (2,320 on Dec 30, 2026). A
// visitor's pointer turns the camera and brings in some 150 KiB more; the limits
// gate (web/e2e/limits-live.mjs) measures that
const REST = 50;
// the cloud grid from /api/clouds: 13 to 18 on the skies of December 28, 2026
const GRID = 18;

const BLOG = resolve(process.cwd(), "../blog");
const read = (path) => readFileSync(join(BLOG, path));
// text and grids travel compressed, pictures and fonts as they are
const wire = (path) => (/\.(avif|jpg|webp|woff2)$/.test(path) ? read(path).length : gzipSync(read(path), { level: 9 }).length) / 1024;
const sum = (paths) => paths.reduce((n, p) => n + wire(p), 0);
const about = String(read("templates/about.html"));
const css = String(read("public/css/site-min.css"));

// the scene's addresses as the template gives them to the hero
const hero = about.split("\n").find((l) => l.includes("data-world-wide="));
const attrs = [...hero.matchAll(/ (data-[\w-]+)="\{\{ asset "\/(public\/[^"]+)" \}\}"/g)].map((m) => [m[1], m[2]]);
const HTML = MARKUP.replace(/data-world-animate="0"[^>]*/, `data-world-animate="1" ${attrs.map(([k, v]) => `${k}="${v}"`).join(" ")}`)
  .replace("<p data-world-hud></p>", "<p data-world-hud></p><button data-world-quality hidden>Auto</button>");

const bytes = (path) => Uint8Array.from(read(path)).buffer;
const files = Object.fromEntries(attrs.map(([, path]) => [path, () => Promise.resolve({
  arrayBuffer: async () => bytes(path), json: async () => JSON.parse(read(path)), blob: async () => ({ size: 1 }),
})]));
// the trees and the buildings are read in pieces: what came of each, and what
// the headers of one more request weigh
const PIECES = ["public/terrain/forest.bin", "public/terrain/homes.bin"];
const HEADERS = 0.3;
let got = {};
for (const path of PIECES) {
  const all = bytes(path);
  files[path] = (o) => {
    const [, a, b] = o.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    const buf = all.slice(Number(a), Number(b) + 1);
    got[path] = (got[path] || 0) + buf.byteLength / 1024 + HEADERS;
    return Promise.resolve({ ok: true, status: 206, arrayBuffer: async () => buf });
  };
}

// every script the page loads, followed through its imports
function scripts() {
  const seen = new Set();
  const walk = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const m of String(read(path)).matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) walk(join(dirname(path), m[1]));
  };
  ["public/js/theme-init.js", "public/js/site.js", "public/js/fx.js", "public/js/terrain/world.js"].forEach(walk);
  return [...seen];
}

// the still pictures a wide screen loads: the hero's, and the lower sections'
// only when nothing holds them back until the scene covers them
function stills(theme, near = []) {
  const held = css.includes("html[data-world-wait]:not([data-world]) .vista:not([data-near]) .still{display:none}")
    && String(read("public/js/theme-init.js")).includes('setAttribute("data-world-wait"');
  // left to itself, Chromium gets as far as the third section at 1440x900
  const lower = held ? near : ["featured", "education", "about"];
  return ["hero", ...lower].map((s) => `public/terrain/stills/${s}-wide-${theme}.avif`);
}

const SITE = scripts().concat("public/css/site-min.css", "public/fonts/geist-latin-wght-normal.woff2", "public/fonts/geist-mono-latin-wght-normal.woff2");

// Bend at noon and at ten in the evening
const DAY = "2026-12-28T20:00:00Z";
const NIGHT = "2026-12-29T06:00:00Z";
// and just after sunset, the sun 2 degrees down: the stars and the lamps are
// there already and the pictures are still those by day (theme-init.js), which
// weigh the most
const DUSK = "2026-12-29T00:42:00Z";

// visit runs the scene and returns the addresses it asked for. press: the
// visitor presses the quality button until it says High. early: before the maps
// that were on their way have come
async function visit(time, { tier = 3, press = false, early = false } = {}) {
  got = {};
  const session = { "terrain-tier": JSON.stringify({ tier, reason: "probe" }) };
  const store = {};
  const t = build({ html: HTML, fetchOver: files, width: 1440, height: 900, store });
  t.win.Date = { now: () => Date.parse(time) };
  t.win.AbortController = AbortController;
  t.win.createImageBitmap = async () => ({ width: LAND_SIZE[0], height: LAND_SIZE[1], close() {} });
  t.win.sessionStorage = { getItem: (k) => session[k] ?? null, setItem() {}, removeItem() {} };
  t.win.localStorage.setItem = (k, v) => { store[k] = v; };
  const param = t.gl.getParameter;
  t.gl.getParameter = (p) => (p === "MAX_TEXTURE_SIZE" ? 16384 : param(p));
  const mid = "public/terrain/detail/terrain-detail-t2-next.avif";
  let come;
  if (early) t.win.fetch = ((ask) => (u, o) => (u === mid ? (ask(u, o), new Promise((r) => { come = () => r(files[mid]()); })) : ask(u, o)))(t.win.fetch);
  const w = await start(t.root, t.win);
  t.fire("focus", { type: "focus" });
  t.frame(700);
  t.run(9);
  const rest = async () => {
    // the trees come a few pieces at a time
    for (let i = 0; i < 80; i++) {
      await t.settle();
      t.fire("scroll");
      t.run(3, 100);
    }
  };
  await rest();
  if (press) {
    const btn = t.doc.querySelector("[data-world-quality]");
    while (btn.textContent !== "Quality: High") btn.click();
    await rest();
    if (early) come();
    await rest();
  }
  expect(w.state.lost).toBeFalsy();
  expect([t.root.dataset.worldTier, t.root.dataset.worldDetail, t.root.dataset.worldFine]).toEqual(["3", "t3", "1"]);
  // the browser keeps what came once
  return [...new Set(t.requests.map((r) => r[0]))];
}

// three stills or more, and world.js leaves the clouds a flat sheet
const CLOUDS = ["clouds", "cloudgl"].map((f) => `public/js/terrain/${f}.js`);
const weigh = (theme, asked, near = []) => Math.round(REST + (near.length < 3 ? GRID + sum(CLOUDS) : 0) + sum(SITE.filter((f) => !CLOUDS.includes(f))) + sum(stills(theme, near)) + sum(asked.filter((p) => !PIECES.includes(p))) + PIECES.reduce((n, p) => n + (got[p] || 0), 0));

describe("the home page at the highest quality stays under its weight limit", () => {
  // the pictures follow the sun over Bend, whatever the theme
  const CASES = [["light", "day", DAY], ["light", "dusk", DUSK], ["dark", "night", NIGHT]];

  it("the pictures of each case are the ones the page takes at that hour", () => {
    for (const [by, when, time] of CASES) {
      const { alt } = sunPosition(Date.parse(time), BEND.lat, BEND.lon);
      expect(alt > -3 ? "light" : "dark", when).toBe(by);
      if (when === "dusk") expect(alt).toBeLessThan(-1.5);
    }
  });

  it.each(CASES)("%s pictures, %s in Bend", async (theme, when, time) => {
    const asked = await visit(time);
    // the case is the one it says: the night's files come at night only
    for (const f of ["stars", "milkyway", "lights"]) expect(asked.includes(`public/terrain/${f}.bin`), f).toBe(when === "night" || (when === "dusk" && f !== "milkyway"));
    const kib = weigh(theme, asked);
    console.log(`home, highest quality, ${theme} pictures, ${when}: ${kib} KiB of ${LIMIT}`);
    expect(kib).toBeLessThanOrEqual(LIMIT - ROOM);
    // and the sum is a whole page, not one that lost its files
    expect(got[PIECES[0]]).toBeGreaterThan(400);
    expect(got[PIECES[1]]).toBeGreaterThan(100);
    expect(kib).toBeGreaterThan(2100);
  });

  it.each(CASES)("%s pictures, %s: High pressed after the page chose medium", async (theme, when, time) => {
    const asked = await visit(time, { tier: 2, press: true });
    // both sets of maps come in such a visit
    expect(asked.filter((u) => u.includes("/detail/"))).toEqual(["public/terrain/detail/terrain-detail-t2-next.avif", "public/terrain/detail/terrain-detail-t3-next.avif"]);
    const kib = weigh(theme, asked);
    console.log(`home, High after medium, ${theme} pictures, ${when}: ${kib} KiB of ${LIMIT}`);
    expect(kib).toBeLessThanOrEqual(LIMIT - ROOM);
  });

  it("a reader on the page before the scene is: at the first gap, at Experience, at any two gaps in a row, and at the first three", async () => {
    const asked = await visit(DUSK);
    expect(weigh("light", asked, ["featured"])).toBeLessThanOrEqual(LIMIT - ROOM);
    expect(weigh("light", asked, ["experience"])).toBeLessThanOrEqual(LIMIT - ROOM);
    const order = ["featured", "education", "about", "experience", "skills", "writing"];
    for (let i = 1; i < order.length; i++) expect(weigh("light", asked, order.slice(i - 1, i + 1)), order[i]).toBeLessThanOrEqual(LIMIT);
    // three in a row from the top as well. (Three with Experience among them come to 2,677.)
    expect(weigh("light", asked, order.slice(0, 3))).toBeLessThanOrEqual(LIMIT);
  });

  it("High pressed while the medium maps are still on their way: the same files, and the finer maps stay", async () => {
    const asked = await visit(DUSK, { tier: 2, press: true, early: true });
    expect(asked.filter((u) => u.includes("/detail/"))).toEqual(["public/terrain/detail/terrain-detail-t2-next.avif", "public/terrain/detail/terrain-detail-t3-next.avif"]);
    expect(weigh("light", asked)).toBeLessThanOrEqual(LIMIT - ROOM);
  });

  it("the smaller file of the 12.5 m maps is the same size in pixels as the usual one", () => {
    const b = read("public/terrain/detail/terrain-detail-t3-next.avif");
    // the image size box: "ispe", version and flags, width, height
    const at = b.indexOf("ispe");
    expect([b.readUInt32BE(at + 8), b.readUInt32BE(at + 12)]).toEqual([2172, 2490]);
  });
});
