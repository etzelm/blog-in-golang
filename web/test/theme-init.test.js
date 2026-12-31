import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decide, readEnv } from "../../blog/public/js/terrain/caps.js";
import { BEND, sunPosition } from "../../blog/public/js/terrain/astro.js";

const SCRIPT_PATH = resolve(process.cwd(), "../blog/public/js/theme-init.js");

// The script is a classic IIFE that reads globals. Importing it runs it
// against the jsdom globals (and is attributed to the file for coverage).
async function run({ stored, media, storageThrows = false } = {}) {
  vi.resetModules();
  const root = document.documentElement;
  root.removeAttribute("data-theme");
  root.className = "";
  if (storageThrows) {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
    });
  } else {
    vi.stubGlobal("localStorage", { getItem: (k) => (k === "theme" ? stored ?? null : null) });
  }
  if (media === undefined) delete window.matchMedia;
  else window.matchMedia = vi.fn((q) => ({ matches: media, media: q }));
  await import("../../blog/public/js/theme-init.js");
  return root;
}

// An element's name can be registered once per page, and every test runs the
// script again
const registry = window.customElements;
let names = 0;
const once = (seen = () => {}) => ({ define: (n, C) => seen((registry.define(`${n}-${++names}`, C), `${n}-${names}`)) });

describe("theme-init.js", () => {
  beforeEach(() => {
    delete window.matchMedia;
    vi.stubGlobal("customElements", once());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.matchMedia;
  });

  it("adds the js class to <html>", async () => {
    const root = await run({ stored: "dark" });
    expect(root.classList.contains("js")).toBe(true);
  });

  // The room for the live scene's parts follows the same hints as decide(),
  // which has the last word later: whenever they differ, the text moves or a
  // gap stays, so each hint is asked in both places.
  describe("room for the live scene", () => {
    const gl = { gl2: true, gl1: true, uint: true, deriv: true };
    const room = async ({ path = "/", nav = {}, on = [], store = {}, win = {} } = {}) => {
      vi.resetModules();
      const html = document.documentElement;
      delete html.dataset.worldResting;
      const w = { matchMedia: (q) => ({ matches: on.includes(q) }), fetch() {}, WebGL2RenderingContext: class {}, navigator: nav, localStorage: { getItem: (k) => store[k] ?? null }, ...win };
      for (const [k, v] of Object.entries(w)) vi.stubGlobal(k, v);
      history.replaceState(null, "", path);
      await import("../../blog/public/js/theme-init.js");
      history.replaceState(null, "", "/");
      return { room: html.dataset.worldResting === "1", mode: decide(readEnv(w, () => (w.WebGL2RenderingContext ? gl : {}))).mode };
    };

    it.each([
      ["a capable browser", {}, true],
      ["enough memory and cores", { nav: { deviceMemory: 4, hardwareConcurrency: 4, connection: { saveData: false } } }, true],
      ["little memory", { nav: { deviceMemory: 2 } }, false],
      ["few cores", { nav: { hardwareConcurrency: 2 } }, false],
      ["data saver", { nav: { connection: { saveData: true } } }, false],
      ["reduced motion", { on: ["(prefers-reduced-motion: reduce)"] }, false],
      ["forced colours", { on: ["(forced-colors: active)"] }, false],
      ["more contrast", { on: ["(prefers-contrast: more)"] }, false],
      ["no WebGL2", { win: { WebGL2RenderingContext: undefined } }, false],
      ["no fetch", { win: { fetch: undefined } }, false],
    ])("%s", async (_, o, want) => {
      expect(await room(o)).toEqual({ room: want, mode: want ? "gl2" : "static" });
    });

    it("only on the home page, and not where the last visit had no scene", async () => {
      expect((await room({ path: "/posts" })).room).toBe(false);
      expect((await room({ store: { "terrain-none": "1" } })).room).toBe(false);
    });
  });

  it("uses a saved light theme over the media query", async () => {
    const root = await run({ stored: "light", media: false });
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(window.matchMedia).not.toHaveBeenCalled();
  });

  it("uses a saved dark theme over the media query", async () => {
    const root = await run({ stored: "dark", media: true });
    expect(root.getAttribute("data-theme")).toBe("dark");
  });

  it("falls back to a light color scheme preference when nothing is saved", async () => {
    const root = await run({ media: true });
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
  });

  it("falls back to dark when the preference is not light", async () => {
    const root = await run({ media: false });
    expect(root.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores an invalid saved value", async () => {
    const root = await run({ stored: "purple", media: true });
    expect(root.getAttribute("data-theme")).toBe("light");
  });

  it("defaults to dark when matchMedia does not exist", async () => {
    const root = await run({ stored: "nope" });
    expect(root.getAttribute("data-theme")).toBe("dark");
  });

  it("survives localStorage throwing", async () => {
    const root = await run({ storageThrows: true, media: true });
    expect(root.classList.contains("js")).toBe(true);
    expect(root.getAttribute("data-theme")).toBe("light");
  });

  it("survives localStorage throwing with no matchMedia", async () => {
    const root = await run({ storageThrows: true });
    expect(root.getAttribute("data-theme")).toBe("dark");
  });

  it("gives the night's picture the last light while the sun is not far down", async () => {
    const root = document.documentElement;
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = async (time) => {
      delete root.dataset.dusk;
      root.style.removeProperty("--dusk");
      vi.setSystemTime(new Date(time));
      await run({ stored: "dark" });
      return [root.dataset.still, root.dataset.dusk, root.style.getPropertyValue("--dusk")];
    };
    // Bend on July 20, 9:23 PM (7 degrees down) and 10 PM (12.5 down), on Dec 23 at 6:43 AM and at noon
    expect(await at("2026-07-21T04:23:00Z")).toEqual(["dark", "pm", expect.stringMatching(/^(0\.9\d|1\.00)$/)]);
    expect(await at("2026-07-21T05:05:00Z")).toEqual(["dark", undefined, ""]);
    expect(await at("2026-12-23T14:43:00Z")).toEqual(["dark", "am", expect.stringMatching(/^0\.\d\d$/)]);
    expect(await at("2026-12-23T20:00:00Z")).toEqual(["light", undefined, ""]);
    // the day's picture under a low sun: Bend on July 29, 8:35 PM, a degree down
    expect(await at("2026-07-30T03:35:00Z")).toEqual(["light", "pm", expect.stringMatching(/^0\.[67]\d$/)]);
    vi.useRealTimers();
  });

  it("keeps the yellow of a low sun over the peaks, not on them: their snow melted into it", () => {
    const css = readFileSync(resolve(process.cwd(), "../blog/public/css/site.css"), "utf8");
    const rules = [...css.matchAll(/data-dusk[^{\n]*data-still="light"[^{]*\{([^}]*)\}/g)];
    expect(rules).toHaveLength(2);
    for (const [, body] of rules) {
      // the peaks stand at 74 to 82 percent of the still
      const on = [...body.matchAll(/#(\w{2})\w{2}(\w{2}) (\d+)%/g)].filter((m) => m[3] >= 74 && m[3] <= 82);
      expect(on.length).toBeGreaterThan(0);
      for (const [, red, blue] of on) expect(parseInt(blue, 16) / parseInt(red, 16)).toBeGreaterThan(0.85);
    }
  });

  describe("the stills further down", () => {
    // three gaps, and an observer the test moves by hand
    let seen;
    const gaps = () => [...document.querySelectorAll(".vista")];
    const near = () => gaps().map((v) => v.hasAttribute("data-near"));
    const move = (i, isIntersecting) => seen.cb([{ target: gaps()[i], isIntersecting }], seen);
    beforeEach(() => {
      vi.useFakeTimers();
      document.body.innerHTML = '<div class="vista"></div>'.repeat(3);
      seen = null;
      vi.stubGlobal("IntersectionObserver", class {
        constructor(cb, o) { this.cb = cb; this.o = o; this.on = new Set(); this.made = (seen ? seen.made : 0) + 1; seen = this; }
        observe(el) { this.on.add(el); }
        unobserve(el) { this.on.delete(el); }
      });
    });
    afterEach(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.clearAllTimers();
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("wait for the scene, eight seconds at most, then only those near the reader show", async () => {
      const root = await run({ stored: "dark" });
      expect(root.hasAttribute("data-world-wait")).toBe(true);
      vi.advanceTimersByTime(7999);
      expect(seen).toBeNull();
      vi.advanceTimersByTime(1);
      expect([...seen.on]).toEqual(gaps());
      expect(seen.o).toEqual({ rootMargin: "50% 0px" });
      move(0, true);
      move(1, false);
      vi.advanceTimersByTime(150);
      expect(near()).toEqual([true, false, false]);
      // shown once, it stays, and the others go on waiting
      expect([...seen.on]).toEqual(gaps().slice(1));
      expect(root.hasAttribute("data-world-wait")).toBe(true);
    });

    it("show from the first scroll on, once, and not where the reader only flies past", async () => {
      await run({ stored: "dark" });
      window.dispatchEvent(new Event("scroll"));
      expect(seen.made).toBe(1);
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(8000);
      expect(seen.made).toBe(1);
      // a jump over the first two to the last
      move(0, true);
      vi.advanceTimersByTime(100);
      move(0, false);
      move(2, true);
      vi.advanceTimersByTime(150);
      expect(near()).toEqual([false, false, true]);
    });

    it("look for the gaps only when the page has arrived", async () => {
      await run({ stored: "dark" });
      const state = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
      window.dispatchEvent(new Event("scroll"));
      expect(seen).toBeNull();
      state.mockReturnValue("interactive");
      document.dispatchEvent(new Event("readystatechange"));
      expect(seen.on.size).toBe(3);
      state.mockRestore();
    });

    it("all show in a browser that cannot say what is near", async () => {
      vi.stubGlobal("IntersectionObserver", undefined);
      const root = await run({ stored: "dark" });
      window.dispatchEvent(new Event("scroll"));
      expect(root.hasAttribute("data-world-wait")).toBe(false);
    });
  });

  it("is a classic script (no module syntax) that evaluates standalone", () => {
    const src = readFileSync(SCRIPT_PATH, "utf8");
    expect(src).not.toMatch(/^\s*(import|export)\s/m);
    const doc = document.implementation.createHTMLDocument("");
    const fn = new Function("document", "window", "localStorage", "navigator", "location", src);
    fn(doc, { matchMedia: () => ({ matches: true }) }, { getItem: () => null }, {}, { pathname: "/" });
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    expect(doc.documentElement.classList.contains("js")).toBe(true);
  });

  // Mitchell, Dec 30: "seems like it loads into a dark night each time and then
  // goes to time of day". The first picture has to show the light the live
  // scene comes up with, in both themes and from a page cached hours ago.
  describe("the opening picture", () => {
    const about = readFileSync(resolve(process.cwd(), "../blog/templates/about.html"), "utf8");
    const still = (s) => about.split('{{- define "still" -}}')[1].split("{{- end -}}")[0]
      .replace(/\{\{- \/\*[\s\S]*?\*\/ -\}\}/, "")
      .replace(/\{\{ asset \(printf "([^"]+)" \.S\) \}\}/g, (_, path) => path.replace("%s", s))
      .replace(/\{\{ asset "([^"]+)" \}\}/g, "$1")
      .replace(/\{\{ if \.Eager \}\}(.*?)(?:\{\{ else \}\}(.*?))?\{\{ end \}\}/g, (_, yes, no = "") => (s === "hero" ? yes : no));
    const open = async (theme, time, html = still("hero")) => {
      vi.useFakeTimers({ now: Date.parse(time), toFake: ["Date"] });
      let tag;
      vi.stubGlobal("customElements", once((name) => { tag = name; }));
      const root = await run({ stored: theme });
      document.body.innerHTML = html.replaceAll("bend-still", tag);
      vi.useRealTimers();
      return { by: root.dataset.still, plain: html.match(/<img[^>]*>/)[0], sources: [...document.querySelectorAll(".still > picture > source")].map((s) => [s.media, s.getAttribute("srcset")]), img: document.querySelector(".still > picture > img") };
    };
    afterEach(() => { document.body.innerHTML = ""; });

    it.each([
      ["dark", "a winter morning", "2026-12-30T17:25:57Z", "light"],
      ["light", "a winter morning", "2026-12-30T17:25:57Z", "light"],
      ["dark", "ten in the evening", "2026-12-31T06:00:00Z", "dark"],
      ["light", "ten in the evening", "2026-12-31T06:00:00Z", "dark"],
      ["dark", "a summer evening", "2026-06-22T03:00:00Z", "light"],
      ["light", "a summer night", "2026-06-22T05:00:00Z", "dark"],
    ])("%s theme, %s: the picture shows Bend's light, not the theme's", async (theme, _, time, want) => {
      const p = await open(theme, time);
      expect(p.by).toBe(want);
      // one picture for phones and one for the rest, and nothing that could load the other
      expect(p.sources).toEqual([["(max-width: 760px)", `/public/terrain/stills/hero-narrow-${want}.avif`], ["", `/public/terrain/stills/hero-wide-${want}.avif`]]);
      expect(p.img.getAttribute("src")).toBe(want === "dark" ? "/public/terrain/stills/hero-wide-dark.webp" : null);
      expect(document.documentElement.dataset.theme).toBe(theme);
    });

    it("is the picture that visitors without scripts get: the hero's at once, the others when they are near", async () => {
      for (const s of ["hero", "about"]) {
        const { img, plain } = await open("dark", "2026-12-31T06:00:00Z", still(s));
        const attrs = (el) => [...el.attributes].map((a) => `${a.name}=${a.value}`).sort();
        document.body.innerHTML = plain;
        expect(attrs(img)).toEqual(attrs(document.body.firstChild));
        expect(img.getAttribute("loading")).toBe(s === "hero" ? null : "lazy");
      }
    });

    it("is the only picture in the page that a browser with scripts can see", () => {
      expect(still("hero").replace(/<noscript>[\s\S]*?<\/noscript>/, "")).not.toMatch(/<(img|source|picture)/);
    });

    it("changes from night to day with the sun 3 degrees below the horizon, all year and for years", async () => {
      for (const day of ["2026-12-31", "2027-03-20", "2027-06-21", "2029-10-02", "2036-02-29"]) {
        const at = (m) => Date.parse(`${day}T08:00:00Z`) + m * 60000;
        const alt = (m) => sunPosition(at(m), BEND.lat, BEND.lon).alt;
        for (const [from, to] of [[0, 720], [1440, 720]]) {
          const step = Math.sign(to - from);
          let m = from;
          while (alt(m) < -3) m += step;
          expect((await open("dark", new Date(at(m + 3 * step)).toISOString())).by, `${day} ${m}`).toBe("light");
          expect((await open("dark", new Date(at(m - 3 * step)).toISOString())).by, `${day} ${m}`).toBe("dark");
        }
      }
    });

    it("leaves the plain page to browsers without custom elements", async () => {
      vi.stubGlobal("customElements", undefined);
      delete document.documentElement.dataset.still;
      expect((await run({ stored: "dark" })).dataset.still).toBeUndefined();
    });
  });
});
