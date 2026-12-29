import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decide, readEnv } from "../../blog/public/js/terrain/caps.js";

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

describe("theme-init.js", () => {
  beforeEach(() => {
    delete window.matchMedia;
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
});
