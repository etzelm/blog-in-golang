// Layer 1 (client) failure modes at page start: one failing enhancement
// never stops the others, the reveal is never armed without an observer,
// and a terrain failure before the world is live leaves the static still.
import { describe, expect, it, vi } from "vitest";

window.__SITE_NO_AUTO_INIT__ = true;
const site = await import("../../blog/public/js/site.js");
const fx = await import("../../blog/public/js/fx.js");

function makeDoc(html = "") {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = html;
  return doc;
}

describe("guard (site.js and fx.js)", () => {
  for (const [name, mod] of [["site", site], ["fx", fx]]) {
    it(`${name}: returns the feature's value when it works`, () => {
      const doc = makeDoc();
      expect(mod.guard(doc, "a", () => 7)).toBe(7);
      expect(doc.documentElement.dataset.initError).toBeUndefined();
    });
    it(`${name}: a throwing feature returns null and is named, in order`, () => {
      const doc = makeDoc();
      expect(mod.guard(doc, "a", () => { throw new Error("x"); })).toBeNull();
      expect(mod.guard(doc, "b", () => { throw new TypeError("y"); })).toBeNull();
      expect(doc.documentElement.dataset.initError).toBe("a b");
    });
  }
});

describe("site init with a broken window", () => {
  it("every step still runs when matchMedia and IntersectionObserver throw", () => {
    const doc = makeDoc('<p class="reveal">résumé text</p><button data-theme-toggle></button>');
    const win = new EventTarget();
    win.matchMedia = () => { throw new Error("matchMedia broken"); };
    win.IntersectionObserver = function () { throw new Error("no observer"); };
    win.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
    win.requestAnimationFrame = (cb) => { cb(); return 1; };
    win.setTimeout = vi.fn();
    win.navigator = { platform: "x", userAgent: "x" };
    const r = site.init(doc, win);
    expect(Object.keys(r)).toEqual(["theme", "menu", "reveal", "progress", "toc", "copy", "sliders", "form", "palette"]);
    // the reveal failed before arming: the text is not hidden
    expect(doc.documentElement.classList.contains("reveal-armed")).toBe(false);
    expect(doc.documentElement.dataset.initError).toContain("reveal");
  });

  it("arms the reveal only after the observer watches every item", () => {
    const doc = makeDoc('<p class="reveal">a</p><p class="reveal">b</p>');
    const seen = [];
    const win = new EventTarget();
    win.matchMedia = () => ({ matches: false });
    win.IntersectionObserver = function () {
      this.observe = (el) => seen.push([el.textContent, doc.documentElement.classList.contains("reveal-armed")]);
      this.unobserve = () => {};
    };
    site.initReveal(doc, win);
    expect(seen).toEqual([["a", false], ["b", false]]);
    expect(doc.documentElement.classList.contains("reveal-armed")).toBe(true);
  });
});

describe("fx init", () => {
  it("a throwing effect does not stop the terrain loader", () => {
    const doc = makeDoc('<section data-terrain-src="/x.js"></section>');
    const win = new EventTarget();
    win.matchMedia = () => { throw new Error("broken"); };
    win.MutationObserver = window.MutationObserver;
    win.requestAnimationFrame = () => 1;
    win.setTimeout = vi.fn();
    win.innerHeight = 800;
    const r = fx.init(doc, win);
    expect(doc.documentElement.dataset.initError).toBeTruthy();
    expect(r.terrain).not.toBeNull();
    expect(r.terrain.root.dataset.terrainSrc).toBe("/x.js");
  });
});

describe("initTerrain failure before the world is live", () => {
  const html = '<section data-terrain-src="/t.js"></section>';
  const run = async (doc, load) => {
    Object.defineProperty(doc, "readyState", { value: "complete", configurable: true });
    const win = new EventTarget();
    win.MutationObserver = window.MutationObserver;
    win.requestIdleCallback = (cb) => cb();
    const r = fx.initTerrain(doc, win, load);
    await new Promise((res) => setTimeout(res, 0));
    await new Promise((res) => setTimeout(res, 0));
    return r;
  };
  for (const [what, load] of [
    ["the module fails to load", () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"))],
    ["start throws", () => Promise.resolve({ start: () => { throw new Error("init step"); } })],
    ["start rejects (bad asset)", () => Promise.resolve({ start: () => Promise.reject(new Error("FormatError")) })],
  ]) {
    it(`${what}: <html> says static (error), the CSS keeps the still`, async () => {
      const doc = makeDoc(html);
      await run(doc, load);
      expect(doc.documentElement.dataset.world).toBe("static");
      expect(doc.documentElement.dataset.worldReason).toBe("error");
    });
  }
  it("a live world is never overwritten by a late failure", async () => {
    const doc = makeDoc(html);
    doc.documentElement.dataset.world = "live";
    await run(doc, () => Promise.reject(new Error("late")));
    expect(doc.documentElement.dataset.world).toBe("live");
  });
});
