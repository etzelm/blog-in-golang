import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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

  it("holds back the stills further down until the scene is known, eight seconds at most", async () => {
    vi.useFakeTimers();
    try {
      const root = await run({ stored: "dark" });
      expect(root.hasAttribute("data-world-wait")).toBe(true);
      vi.advanceTimersByTime(7999);
      expect(root.hasAttribute("data-world-wait")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(root.hasAttribute("data-world-wait")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows them at the first scroll, so a slow or missing scene leaves no empty gap", async () => {
    const root = await run({ stored: "dark" });
    expect(root.hasAttribute("data-world-wait")).toBe(true);
    window.dispatchEvent(new Event("scroll"));
    expect(root.hasAttribute("data-world-wait")).toBe(false);
  });

  it("is a classic script (no module syntax) that evaluates standalone", () => {
    const src = readFileSync(SCRIPT_PATH, "utf8");
    expect(src).not.toMatch(/^\s*(import|export)\s/m);
    const doc = document.implementation.createHTMLDocument("");
    const fn = new Function("document", "window", "localStorage", src);
    fn(doc, { matchMedia: () => ({ matches: true }) }, { getItem: () => null });
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    expect(doc.documentElement.classList.contains("js")).toBe(true);
  });
});
