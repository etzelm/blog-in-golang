import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

window.__SITE_NO_AUTO_INIT__ = true;
const site = await import("../../blog/public/js/site.js");
const {
  currentTheme, setTheme, toggleTheme, initTheme, initMenu, initReveal, progressValue, initProgress,
  slugify, initToc, copyText, initCopy, initSliders, initForm, matches, inText, escapeHTML, parsePosts, initPalette,
  PALETTE_ITEMS, init, revealRadius, centerOf,
} = site;

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeDoc(html = "") {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = html;
  return doc;
}

// A minimal window double. Real jsdom window pieces are borrowed where needed.
function makeWin(extra = {}) {
  const win = new EventTarget();
  Object.assign(win, {
    innerHeight: 1000,
    navigator: { platform: "Linux x86_64", userAgent: "Linux" },
    isSecureContext: false,
    DOMParser: window.DOMParser,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    setTimeout: vi.fn(),
    open: vi.fn(),
    location: { assign: vi.fn() },
  }, extra);
  return win;
}

const media = (map) => (q) => ({ matches: !!map[q], media: q });
const REDUCE = "(prefers-reduced-motion: reduce)";

class FakeIO {
  static instances = [];
  constructor(cb, opts) {
    this.cb = cb;
    this.opts = opts;
    this.observed = [];
    this.unobserved = [];
    FakeIO.instances.push(this);
  }
  observe(el) { this.observed.push(el); }
  unobserve(el) { this.unobserved.push(el); }
}

beforeEach(() => { FakeIO.instances = []; });
afterEach(() => { vi.restoreAllMocks(); });

describe("theme", () => {
  it("currentTheme reads data-theme and defaults to dark", () => {
    const doc = makeDoc();
    expect(currentTheme(doc)).toBe("dark");
    doc.documentElement.setAttribute("data-theme", "light");
    expect(currentTheme(doc)).toBe("light");
    doc.documentElement.setAttribute("data-theme", "weird");
    expect(currentTheme(doc)).toBe("dark");
  });

  it("setTheme applies directly without startViewTransition and updates the toggle label", () => {
    const doc = makeDoc('<button data-theme-toggle aria-label="x"></button>');
    const win = makeWin({ localStorage: { setItem: vi.fn() } });
    setTheme(doc, win, "light");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    expect(win.localStorage.setItem).toHaveBeenCalledWith("theme", "light");
    expect(doc.querySelector("[data-theme-toggle]").getAttribute("aria-label")).toBe("Switch to dark theme");
    setTheme(doc, win, "dark");
    expect(doc.querySelector("[data-theme-toggle]").getAttribute("aria-label")).toBe("Switch to light theme");
  });

  it("setTheme works with no toggle and tolerates blocked storage", () => {
    const doc = makeDoc();
    const win = makeWin({ localStorage: { setItem() { throw new Error("blocked"); } } });
    expect(() => setTheme(doc, win, "light")).not.toThrow();
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("setTheme uses startViewTransition when present and motion is allowed", () => {
    const doc = makeDoc();
    doc.startViewTransition = vi.fn((fn) => fn());
    const win = makeWin({ localStorage: { setItem: vi.fn() }, matchMedia: media({ [REDUCE]: false }) });
    setTheme(doc, win, "light");
    expect(doc.startViewTransition).toHaveBeenCalledTimes(1);
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("setTheme swallows rejected transition promises", async () => {
    const doc = makeDoc();
    const rejected = () => { const p = Promise.reject(new Error("skipped")); return p; };
    doc.startViewTransition = vi.fn((fn) => { fn(); return { ready: rejected(), finished: rejected(), updateCallbackDone: "not a promise" }; });
    const win = makeWin({ localStorage: { setItem: vi.fn() }, matchMedia: media({ [REDUCE]: false }) });
    setTheme(doc, win, "light");
    await Promise.resolve();
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("setTheme applies directly when startViewTransition throws", () => {
    const doc = makeDoc();
    doc.startViewTransition = vi.fn(() => { throw new Error("invalid state"); });
    const win = makeWin({ localStorage: { setItem: vi.fn() }, matchMedia: media({ [REDUCE]: false }) });
    setTheme(doc, win, "light");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("setTheme skips startViewTransition for reduced motion", () => {
    const doc = makeDoc();
    doc.startViewTransition = vi.fn();
    const win = makeWin({ localStorage: { setItem: vi.fn() }, matchMedia: media({ [REDUCE]: true }) });
    setTheme(doc, win, "light");
    expect(doc.startViewTransition).not.toHaveBeenCalled();
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("toggleTheme flips both ways", () => {
    const doc = makeDoc();
    const win = makeWin({ localStorage: { setItem: vi.fn() } });
    toggleTheme(doc, win);
    expect(currentTheme(doc)).toBe("light");
    toggleTheme(doc, win);
    expect(currentTheme(doc)).toBe("dark");
  });

  it("initTheme returns null without a toggle", () => {
    expect(initTheme(makeDoc(), makeWin())).toBeNull();
  });

  it("initTheme labels the button and toggles on click", () => {
    const doc = makeDoc('<button data-theme-toggle></button>');
    const win = makeWin({ localStorage: { setItem: vi.fn() } });
    const btn = initTheme(doc, win);
    expect(btn.getAttribute("aria-label")).toBe("Switch to light theme");
    btn.click();
    expect(currentTheme(doc)).toBe("light");
    expect(btn.getAttribute("aria-label")).toBe("Switch to dark theme");
    doc.documentElement.setAttribute("data-theme", "light");
    const doc2 = makeDoc('<button data-theme-toggle></button>');
    doc2.documentElement.setAttribute("data-theme", "light");
    expect(initTheme(doc2, win).getAttribute("aria-label")).toBe("Switch to dark theme");
  });

  it("a kept page that is shown again takes the theme chosen since", () => {
    const doc = makeDoc('<button data-theme-toggle></button>'), store = { theme: "light" };
    const win = makeWin({ localStorage: { getItem: (k) => store[k], setItem: (k, v) => { store[k] = v; } } });
    const btn = initTheme(doc, win);
    const show = (persisted) => win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    show(false);
    expect(currentTheme(doc)).toBe("dark");
    show(true);
    expect(currentTheme(doc)).toBe("light");
    expect(btn.getAttribute("aria-label")).toBe("Switch to dark theme");
    for (const odd of ["weird", undefined, "light"]) { store.theme = odd; show(true); expect(currentTheme(doc)).toBe("light"); }
    win.localStorage.getItem = () => { throw new Error("blocked"); };
    show(true);
    expect(currentTheme(doc)).toBe("light");
  });
});

describe("circular theme reveal", () => {
  const origin = { x: 100, y: 50 };
  const motionWin = (extra = {}) =>
    makeWin({ innerWidth: 800, localStorage: { setItem: vi.fn() }, matchMedia: media({ [REDUCE]: false }), ...extra });
  // doc whose startViewTransition runs the update and returns controllable promises
  function vtDoc() {
    const doc = makeDoc();
    const ctl = {};
    const ready = new Promise((res, rej) => { ctl.ready = res; ctl.readyFail = rej; });
    const finished = new Promise((res, rej) => { ctl.finished = res; ctl.finishedFail = rej; });
    doc.startViewTransition = vi.fn((fn) => { fn(); return { ready, finished, updateCallbackDone: Promise.resolve() }; });
    doc.documentElement.animate = vi.fn();
    return { doc, ctl };
  }

  it("revealRadius reaches the farthest viewport corner", () => {
    expect(revealRadius(0, 0, 300, 400)).toBe(500);
    expect(revealRadius(300, 400, 300, 400)).toBe(500);
    expect(revealRadius(100, 50, 800, 600)).toBeCloseTo(Math.hypot(700, 550), 5);
    expect(revealRadius(400, 300, 800, 600)).toBeCloseTo(Math.hypot(400, 300), 5);
  });

  it("centerOf returns the rounded center of an element", () => {
    const el = { getBoundingClientRect: () => ({ left: 10.4, top: 20, width: 31, height: 10 }) };
    expect(centerOf(el)).toEqual({ x: 26, y: 25 });
  });

  it("centerOf is undefined without an element or getBoundingClientRect", () => {
    expect(centerOf(undefined)).toBeUndefined();
    expect(centerOf(null)).toBeUndefined();
    expect(centerOf({})).toBeUndefined();
  });

  it("adds theme-vt, then animates a growing circle on ready", async () => {
    const { doc, ctl } = vtDoc();
    const root = doc.documentElement;
    setTheme(doc, motionWin(), "light", origin);
    expect(root.classList.contains("theme-vt")).toBe(true);
    expect(root.animate).not.toHaveBeenCalled();
    ctl.ready();
    await tick();
    expect(root.animate).toHaveBeenCalledTimes(1);
    const [keyframes, opts] = root.animate.mock.calls[0];
    const r = Math.hypot(Math.max(100, 700), Math.max(50, 1000 - 50));
    expect(keyframes.clipPath).toEqual(["circle(0px at 100px 50px)", "circle(" + r + "px at 100px 50px)"]);
    expect(opts.pseudoElement).toBe("::view-transition-new(root)");
    expect(opts.duration).toBe(560);
    expect(root.classList.contains("theme-vt")).toBe(true);
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("removes theme-vt when the transition finishes", async () => {
    const { doc, ctl } = vtDoc();
    setTheme(doc, motionWin(), "light", origin);
    ctl.finished();
    await tick();
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
  });

  it("removes theme-vt when the transition is rejected and skips the animation", async () => {
    const { doc, ctl } = vtDoc();
    setTheme(doc, motionWin(), "light", origin);
    ctl.readyFail(new Error("skipped"));
    ctl.finishedFail(new Error("skipped"));
    await tick();
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
    expect(doc.documentElement.animate).not.toHaveBeenCalled();
  });

  it("does not add theme-vt or animate without an origin", async () => {
    const { doc, ctl } = vtDoc();
    setTheme(doc, motionWin(), "light");
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
    ctl.ready();
    ctl.finished();
    await tick();
    expect(doc.documentElement.animate).not.toHaveBeenCalled();
    expect(doc.startViewTransition).toHaveBeenCalledTimes(1);
  });

  it("does not add theme-vt when root.animate is unavailable", () => {
    const { doc } = vtDoc();
    doc.documentElement.animate = undefined;
    setTheme(doc, motionWin(), "light", origin);
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("removes theme-vt and applies directly when startViewTransition throws", () => {
    const doc = makeDoc();
    doc.documentElement.animate = vi.fn();
    doc.startViewTransition = vi.fn(() => { throw new Error("invalid state"); });
    setTheme(doc, motionWin(), "light", origin);
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("tolerates a transition object without promises or a null transition", () => {
    const doc = makeDoc();
    doc.documentElement.animate = vi.fn();
    doc.startViewTransition = vi.fn((fn) => { fn(); return {}; });
    expect(() => setTheme(doc, motionWin(), "light", origin)).not.toThrow();
    doc.startViewTransition = vi.fn((fn) => { fn(); return null; });
    expect(() => setTheme(doc, motionWin(), "dark", origin)).not.toThrow();
    expect(doc.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(doc.documentElement.animate).not.toHaveBeenCalled();
  });

  it("does not add theme-vt under reduced motion", () => {
    const { doc } = vtDoc();
    setTheme(doc, motionWin({ matchMedia: media({ [REDUCE]: true }) }), "light", origin);
    expect(doc.startViewTransition).not.toHaveBeenCalled();
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(false);
  });

  it("toggleTheme passes the origin through", () => {
    const { doc } = vtDoc();
    toggleTheme(doc, motionWin(), origin);
    expect(doc.documentElement.classList.contains("theme-vt")).toBe(true);
    expect(currentTheme(doc)).toBe("light");
  });

  it("initTheme click passes the center of the toggle as the origin", async () => {
    const { doc, ctl } = vtDoc();
    doc.body.innerHTML = '<button data-theme-toggle></button>';
    const btn = doc.querySelector("[data-theme-toggle]");
    btn.getBoundingClientRect = () => ({ left: 700, top: 10, width: 40, height: 20 });
    initTheme(doc, motionWin());
    btn.click();
    ctl.ready();
    await tick();
    const [keyframes] = doc.documentElement.animate.mock.calls[0];
    expect(keyframes.clipPath[0]).toBe("circle(0px at 720px 20px)");
  });
});

describe("mobile menu", () => {
  const html = '<details class="mobile-menu"><summary>Menu</summary><nav><a href="/x">X</a><span id="s">s</span></nav></details><p id="out">out</p>';

  it("returns null without a menu", () => {
    expect(initMenu(makeDoc())).toBeNull();
  });

  it("closes on a link click but not on other inner clicks", () => {
    const doc = makeDoc(html);
    const menu = initMenu(doc);
    menu.open = true;
    doc.getElementById("s").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.open).toBe(true);
    doc.querySelector("a").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.open).toBe(false);
  });

  it("closes on an outside click and ignores outside clicks while closed", () => {
    const doc = makeDoc(html);
    const menu = initMenu(doc);
    doc.getElementById("out").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.open).toBe(false);
    menu.open = true;
    doc.getElementById("out").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.open).toBe(false);
  });

  it("stays open for an inside click (not on a link)", () => {
    const doc = makeDoc(html);
    const menu = initMenu(doc);
    menu.open = true;
    menu.querySelector("nav").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.open).toBe(true);
  });

  it("closes on Escape and focuses the summary; ignores other keys and closed state", () => {
    const doc = makeDoc(html);
    document.body.appendChild(doc.body.firstChild.cloneNode(false));
    const menu = initMenu(doc);
    const focus = vi.spyOn(menu.querySelector("summary"), "focus");
    menu.open = true;
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(menu.open).toBe(true);
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.open).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(focus).toHaveBeenCalledTimes(1);
  });
});

describe("reveal", () => {
  const html = '<div class="reveal" id="a"></div><div class="reveal" id="b"></div>';

  it("returns the empty list when nothing reveals", () => {
    const win = makeWin();
    expect(initReveal(makeDoc(), win)).toEqual([]);
  });

  it("shows everything for reduced motion", () => {
    const doc = makeDoc(html);
    const items = initReveal(doc, makeWin({ matchMedia: media({ [REDUCE]: true }), IntersectionObserver: FakeIO }));
    expect(items.every((el) => el.classList.contains("is-visible"))).toBe(true);
    expect(FakeIO.instances).toHaveLength(0);
  });

  it("shows everything without IntersectionObserver (and without matchMedia)", () => {
    const doc = makeDoc(html);
    const items = initReveal(doc, makeWin());
    expect(items.every((el) => el.classList.contains("is-visible"))).toBe(true);
  });

  it("reveals on intersection and stops observing; ignores non-intersecting", () => {
    const doc = makeDoc(html);
    const win = makeWin({ matchMedia: media({ [REDUCE]: false }), IntersectionObserver: FakeIO });
    const [a, b] = initReveal(doc, win);
    const io = FakeIO.instances[0];
    expect(io.observed).toEqual([a, b]);
    io.cb([{ isIntersecting: false, target: a }, { isIntersecting: true, target: b }]);
    expect(a.classList.contains("is-visible")).toBe(false);
    expect(b.classList.contains("is-visible")).toBe(true);
    expect(io.unobserved).toEqual([b]);
  });

  it("arms html.reveal-armed only when it observes", () => {
    const armedDoc = makeDoc(html);
    initReveal(armedDoc, makeWin({ matchMedia: media({ [REDUCE]: false }), IntersectionObserver: FakeIO }));
    expect(armedDoc.documentElement.classList.contains("reveal-armed")).toBe(true);
    const reduced = makeDoc(html);
    initReveal(reduced, makeWin({ matchMedia: media({ [REDUCE]: true }), IntersectionObserver: FakeIO }));
    expect(reduced.documentElement.classList.contains("reveal-armed")).toBe(false);
    const noIO = makeDoc(html);
    initReveal(noIO, makeWin({ matchMedia: media({}) }));
    expect(noIO.documentElement.classList.contains("reveal-armed")).toBe(false);
  });

  it("shows everything before print", () => {
    const doc = makeDoc(html);
    const win = makeWin({ matchMedia: media({}), IntersectionObserver: FakeIO });
    const items = initReveal(doc, win);
    expect(items[0].classList.contains("is-visible")).toBe(false);
    win.dispatchEvent(new Event("beforeprint"));
    expect(items.every((el) => el.classList.contains("is-visible"))).toBe(true);
  });
});

describe("progress", () => {
  it("progressValue edge cases", () => {
    expect(progressValue(0, 100, 1000)).toBe(1); // short article: total <= 0
    expect(progressValue(0, 600, 1000)).toBe(1); // total exactly 0
    expect(progressValue(100, 2000, 1000)).toBe(0); // not reached yet
    expect(progressValue(0, 2000, 1000)).toBe(0);
    expect(progressValue(-700, 2000, 1000)).toBeCloseTo(0.5);
    expect(progressValue(-5000, 2000, 1000)).toBe(1);
  });

  it("returns null without body or bar", () => {
    expect(initProgress(makeDoc('<span data-progress></span>'), makeWin())).toBeNull();
    expect(initProgress(makeDoc('<div id="article-body"></div>'), makeWin())).toBeNull();
  });

  it("updates the bar on init, resize and (throttled) scroll", () => {
    const doc = makeDoc('<span data-progress></span><div id="article-body"></div>');
    const body = doc.getElementById("article-body");
    let rect = { top: -700, height: 2000 };
    body.getBoundingClientRect = () => rect;
    const frames = [];
    const win = makeWin({ requestAnimationFrame: (cb) => frames.push(cb) });
    const update = initProgress(doc, win);
    const bar = doc.querySelector("[data-progress]");
    expect(bar.style.transform).toBe("scaleX(0.5)");
    rect = { top: -5000, height: 2000 };
    win.dispatchEvent(new Event("scroll"));
    win.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(bar.style.transform).toBe("scaleX(1)");
    win.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(2);
    rect = { top: 50, height: 2000 };
    win.dispatchEvent(new Event("resize"));
    expect(bar.style.transform).toBe("scaleX(0)");
    expect(typeof update).toBe("function");
  });
});

describe("toc", () => {
  const toc = '<aside data-toc hidden><ol></ol></aside>';
  const build = (inner, extra = "") => makeDoc('<div id="article-body">' + inner + "</div>" + toc + extra);

  it("slugify", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
    expect(slugify("  --A--  ")).toBe("a");
    expect(slugify("???")).toBe("section");
    expect(slugify("")).toBe("section");
    expect(slugify(null)).toBe("section");
    expect(slugify(undefined)).toBe("section");
  });

  it("returns [] without body or toc element", () => {
    expect(initToc(makeDoc(toc), makeWin())).toEqual([]);
    expect(initToc(makeDoc('<div id="article-body"></div>'), makeWin())).toEqual([]);
  });

  it("builds nothing with fewer than 3 headings", () => {
    const doc = build("<h2>A</h2><h3>B</h3>");
    expect(initToc(doc, makeWin())).toEqual([]);
    expect(doc.querySelector("[data-toc]").hidden).toBe(true);
    expect(doc.querySelectorAll("li")).toHaveLength(0);
  });

  it("builds nothing with 2 headings even after the h4 fallback", () => {
    const doc = build("<h2>A</h2><h4>B</h4>");
    expect(initToc(doc, makeWin())).toEqual([]);
  });

  it("builds links, ids, sub entries and unhides the toc", () => {
    const doc = build("<h2>First:</h2><h3>Second  step</h3><h2 id=\"keep\">Third</h2>");
    const links = initToc(doc, makeWin());
    expect(links.map((a) => a.textContent)).toEqual(["First", "Second step", "Third"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["#first", "#second-step", "#keep"]);
    const lis = [...doc.querySelectorAll("[data-toc] li")];
    expect(lis.map((l) => l.className)).toEqual(["", "toc-sub", ""]);
    expect(doc.querySelector("[data-toc]").hidden).toBe(false);
  });

  it("falls back to h4 when there are fewer than 3 h2/h3", () => {
    const doc = build("<h2>One</h2><h4>Two</h4><h4>Three</h4>");
    const links = initToc(doc, makeWin());
    expect(links).toHaveLength(3);
    expect(doc.querySelectorAll(".toc-sub")).toHaveLength(2);
  });

  it("makes duplicate and colliding ids unique, and handles empty headings", () => {
    const doc = build("<h2>Setup</h2><h2>Setup</h2><h2>Setup</h2><h2></h2>", '<p id="setup-4"></p>');
    const links = initToc(doc, makeWin());
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["#setup", "#setup-2", "#setup-3", "#section"]);
    expect(links[3].textContent).toBe("");
    // a heading that already uses an id that was generated earlier is kept as is
    const ids = [...doc.querySelectorAll("h2")].map((h) => h.id);
    expect(new Set(ids).size).toBe(4);
  });

  it("skips the id search when a collision exists in the document only", () => {
    const doc = build("<h2>Setup</h2><h2>Other</h2><h2>Third</h2>", '<p id="setup"></p>');
    const links = initToc(doc, makeWin());
    expect(links[0].getAttribute("href")).toBe("#setup-2");
  });

  it("does not observe without IntersectionObserver", () => {
    initToc(build("<h2>A</h2><h2>B</h2><h2>C</h2>"), makeWin());
    expect(FakeIO.instances).toHaveLength(0);
  });

  it("marks the active link from IntersectionObserver entries", () => {
    const doc = build("<h2>A</h2><h2>B</h2><h2>C</h2>");
    const links = initToc(doc, makeWin({ IntersectionObserver: FakeIO }));
    const io = FakeIO.instances[0];
    const [ha, hb] = [...doc.querySelectorAll("h2")];
    expect(io.observed).toHaveLength(3);
    io.cb([{ isIntersecting: false, target: ha }]);
    expect(links.some((l) => l.classList.contains("is-active"))).toBe(false);
    io.cb([{ isIntersecting: true, target: ha }]);
    expect(links[0].classList.contains("is-active")).toBe(true);
    io.cb([{ isIntersecting: true, target: ha }]); // same link: no change
    expect(links[0].classList.contains("is-active")).toBe(true);
    io.cb([{ isIntersecting: true, target: hb }]);
    expect(links[0].classList.contains("is-active")).toBe(false);
    expect(links[1].classList.contains("is-active")).toBe(true);
    io.cb([{ isIntersecting: true, target: { id: "unknown" } }]); // no matching link
    expect(links[1].classList.contains("is-active")).toBe(true);
  });
});

describe("copy", () => {
  const secureWin = (writeText) => makeWin({ isSecureContext: true, navigator: { clipboard: { writeText } } });

  it("copyText uses the async clipboard in a secure context", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    await expect(copyText(makeDoc(), secureWin(writeText), "hi")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hi");
  });

  it("copyText falls back to execCommand when the clipboard rejects", async () => {
    const doc = makeDoc();
    doc.execCommand = vi.fn(() => true);
    const win = secureWin(() => Promise.reject(new Error("denied")));
    await expect(copyText(doc, win, "hi")).resolves.toBe(true);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    expect(doc.querySelector("textarea")).toBeNull();
  });

  it("copyText uses execCommand when the context is not secure", async () => {
    const doc = makeDoc();
    doc.execCommand = vi.fn(() => true);
    const writeText = vi.fn();
    const win = makeWin({ isSecureContext: false, navigator: { clipboard: { writeText } } });
    await expect(copyText(doc, win, "x")).resolves.toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copyText uses execCommand when there is no clipboard", async () => {
    const doc = makeDoc();
    doc.execCommand = vi.fn(() => false);
    await expect(copyText(doc, makeWin({ isSecureContext: true }), "x")).resolves.toBe(false);
  });

  it("copyText resolves false when execCommand throws", async () => {
    const doc = makeDoc();
    doc.execCommand = vi.fn(() => { throw new Error("nope"); });
    await expect(copyText(doc, makeWin(), "x")).resolves.toBe(false);
    expect(doc.querySelector("textarea")).toBeNull();
  });

  it("initCopy returns [] without an article body", () => {
    expect(initCopy(makeDoc(), makeWin())).toEqual([]);
  });

  it("initCopy wraps pre blocks, trims the leading newline and adds a button", () => {
    const doc = makeDoc('<div id="article-body"><pre><code>\n\ncode here\n</code></pre><pre></pre><pre><code><span>x</span></code></pre></div>');
    const btns = initCopy(doc, makeWin());
    expect(btns).toHaveLength(3);
    const blocks = doc.querySelectorAll(".code-block");
    expect(blocks).toHaveLength(3);
    const pre = blocks[0].querySelector("pre");
    expect(pre.textContent).toBe("code here\n");
    expect(pre.getAttribute("tabindex")).toBe("0");
    expect(btns[0].textContent).toBe("Copy");
    expect(btns[0].getAttribute("aria-label")).toBe("Copy code to clipboard");
    expect(btns[0].type).toBe("button");
  });

  it("clicking copies the trimmed text, shows Copied, then resets", async () => {
    const doc = makeDoc('<div id="article-body"><pre><code>\nhello\n\n</code></pre></div>');
    const writeText = vi.fn(() => Promise.resolve());
    const win = makeWin({ isSecureContext: true, navigator: { clipboard: { writeText } } });
    const [btn] = initCopy(doc, win);
    const said = doc.querySelector(".code-block [role=status]");
    expect(said.textContent).toBe("");
    btn.click();
    await tick();
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(btn.textContent).toBe("Copied");
    // told to a screen reader, which reads the button by its label
    expect(said.textContent).toBe("Copied");
    expect(btn.classList.contains("is-done")).toBe(true);
    const [reset, delay] = win.setTimeout.mock.calls[0];
    expect(delay).toBe(1600);
    reset();
    expect(btn.textContent).toBe("Copy");
    expect(said.textContent).toBe("");
    expect(btn.classList.contains("is-done")).toBe(false);
  });

  it("clicking does nothing visible when the copy fails (empty pre too)", async () => {
    const doc = makeDoc('<div id="article-body"><pre></pre></div>');
    doc.execCommand = vi.fn(() => false);
    const win = makeWin();
    const [btn] = initCopy(doc, win);
    btn.click();
    await tick();
    expect(btn.textContent).toBe("Copy");
    expect(win.setTimeout).not.toHaveBeenCalled();
  });
});

describe("sliders", () => {
  function slider(n, { scrollTo = true, width = 300, left = 0 } = {}) {
    const slides = Array.from({ length: n }, () => '<div class="slider__slide"></div>').join("");
    const doc = makeDoc('<div id="article-body"><div class="slider"><div class="slider__slides">' + slides + "</div></div></div>");
    const track = doc.querySelector(".slider__slides");
    let sl = left;
    Object.defineProperty(track, "scrollLeft", { get: () => sl, set: (v) => { sl = v; }, configurable: true });
    Object.defineProperty(track, "clientWidth", { value: width, configurable: true });
    Object.defineProperty(track, "scrollTo", { value: scrollTo ? vi.fn((o) => { sl = o.left; }) : undefined, configurable: true });
    return { doc, track, setLeft: (v) => { sl = v; } };
  }

  it("returns [] without an article body", () => {
    expect(initSliders(makeDoc(), makeWin())).toEqual([]);
  });

  it("ignores sliders without a track or with fewer than 2 slides", () => {
    const doc = makeDoc('<div id="article-body"><div class="slider"></div><div class="slider"><div class="slider__slides"><div class="slider__slide"></div></div></div></div>');
    expect(initSliders(doc, makeWin())).toEqual([]);
    expect(doc.querySelectorAll(".slider-controls")).toHaveLength(0);
  });

  it("builds controls and disables prev on the first slide", () => {
    const { doc, track } = slider(3);
    const [s] = initSliders(doc, makeWin());
    expect(track.getAttribute("aria-label")).toBe("Slides 1");
    expect(track.getAttribute("role")).toBe("region");
    expect(track.getAttribute("tabindex")).toBe("0");
    expect(s.label.textContent).toBe("1 / 3");
    expect(s.prev.disabled).toBe(true);
    expect(s.next.disabled).toBe(false);
  });

  it("numbers multiple sliders", () => {
    const doc = makeDoc('<div id="article-body">' + '<div class="slider"><div class="slider__slides"><i class="slider__slide"></i><i class="slider__slide"></i></div></div>'.repeat(2) + "</div>");
    const res = initSliders(doc, makeWin());
    expect(res).toHaveLength(2);
    expect([...doc.querySelectorAll(".slider__slides")].map((t) => t.getAttribute("aria-label"))).toEqual(["Slides 1", "Slides 2"]);
  });

  it("next and prev scroll smoothly and repaint", () => {
    const { doc, track } = slider(3);
    const [s] = initSliders(doc, makeWin({ matchMedia: media({ [REDUCE]: false }) }));
    s.next.click();
    expect(track.scrollTo).toHaveBeenCalledWith({ left: 300, behavior: "smooth" });
    expect(s.label.textContent).toBe("2 / 3");
    expect(s.prev.disabled).toBe(false);
    s.next.click();
    expect(s.label.textContent).toBe("3 / 3");
    expect(s.next.disabled).toBe(true);
    s.prev.click();
    expect(track.scrollTo).toHaveBeenLastCalledWith({ left: 300, behavior: "smooth" });
    expect(s.label.textContent).toBe("2 / 3");
  });

  it("shows the next slide when a slide is clicked, as the article says", () => {
    const { doc, track } = slider(2);
    const [s] = initSliders(doc, makeWin());
    track.querySelector(".slider__slide").click();
    expect(s.label.textContent).toBe("2 / 2");
  });

  it("uses auto behavior for reduced motion", () => {
    const { doc, track } = slider(2);
    const [s] = initSliders(doc, makeWin({ matchMedia: media({ [REDUCE]: true }) }));
    s.next.click();
    expect(track.scrollTo).toHaveBeenCalledWith({ left: 300, behavior: "auto" });
  });

  it("sets scrollLeft when scrollTo is unavailable", () => {
    const { doc, track } = slider(3, { scrollTo: false });
    const [s] = initSliders(doc, makeWin());
    s.next.click();
    expect(track.scrollLeft).toBe(300);
    expect(s.label.textContent).toBe("2 / 3");
  });

  it("repaints on scroll and handles a zero width track", () => {
    const { doc, track, setLeft } = slider(3, { width: 0 });
    const [s] = initSliders(doc, makeWin());
    setLeft(2);
    track.dispatchEvent(new Event("scroll"));
    expect(s.label.textContent).toBe("3 / 3");
    expect(s.next.disabled).toBe(true);
  });
});

describe("palette helpers", () => {
  it("matches requires every word in title, hint or group", () => {
    const it1 = { title: "GitHub", hint: "github.com/etzelm", group: "Links" };
    expect(matches(it1, "")).toBe(true);
    expect(matches(it1, undefined)).toBe(true);
    expect(matches(it1, "   ")).toBe(true);
    expect(matches(it1, "git links")).toBe(true);
    expect(matches(it1, "GIT etzelm")).toBe(true);
    expect(matches(it1, "git zzz")).toBe(false);
    expect(matches({ title: "Posts", group: "Pages" }, "pages posts")).toBe(true);
    expect(matches({ title: "Résumé", group: "Pages" }, "resume")).toBe(true);
    expect(matches({ title: "Résumé", group: "Pages" }, "RÉSUMÉ")).toBe(true);
  });

  it("inText finds entries by the start of their words", () => {
    const entries = [
      { title: "A post", href: "/article/5", words: "terraform modules c++" },
      { title: "A job", href: "/#job-0", words: "terraform kubernetes graphs" },
    ];
    const titles = (q) => inText(entries, q).map((e) => e.title);
    expect(titles("Terraform")).toEqual(["A post", "A job"]);
    expect(titles("terra kube")).toEqual(["A job"]);
    expect(titles("c++")).toEqual(["A post"]);
    expect(titles("form")).toEqual([]); // inside a word is not a match
    expect(titles("t")).toEqual([]);
    expect(titles("")).toEqual([]);
    expect(titles(undefined)).toEqual([]);
    expect(inText(entries, "modules")).toEqual([{ group: "In the text", title: "A post", hint: "/article/5", href: "/article/5", icon: "post" }]);
    expect(inText(entries, "graphs")[0].icon).toBe("page");
  });

  it("escapeHTML escapes & < > and quotes", () => {
    expect(escapeHTML('<a href="x">&</a>')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
    expect(escapeHTML(5)).toBe("5");
  });

  it("parsePosts reads post links and tolerates empty html", () => {
    const win = makeWin();
    expect(parsePosts("", win)).toEqual([]);
    expect(parsePosts(undefined, win)).toEqual([]);
    expect(parsePosts("<p>nothing</p>", win)).toEqual([]);
    const out = parsePosts('<h2 class="post-title"><a href="/posts/a"> Post A </a></h2><h2 class="post-title"><a href="/posts/b">B</a></h2>', win);
    expect(out).toEqual([
      { group: "Posts", title: "Post A", hint: "/posts/a", href: "/posts/a", icon: "post" },
      { group: "Posts", title: "B", hint: "/posts/b", href: "/posts/b", icon: "post" },
    ]);
  });

  it("PALETTE_ITEMS has pages, external links and a theme action", () => {
    expect(PALETTE_ITEMS.filter((i) => i.group === "Pages")).toHaveLength(4);
    expect(PALETTE_ITEMS.some((i) => /realtor/i.test(i.href) || /realtor/i.test(i.title))).toBe(false);
    expect(PALETTE_ITEMS.filter((i) => i.external).every((i) => i.href.startsWith("https://"))).toBe(true);
    expect(PALETTE_ITEMS.some((i) => i.action === "theme")).toBe(true);
  });
});

describe("palette", () => {
  const html =
    '<button data-palette-open>Search</button><kbd data-kbd>Ctrl K</kbd><kbd data-kbd></kbd>' +
    '<dialog id="palette"><input class="palette-input" type="text"><ul class="palette-list"></ul></dialog><p id="out"></p>';

  function setup({ win: winExtra = {}, markup = html, dialogApi = true } = {}) {
    const doc = makeDoc(markup);
    const dialog = doc.getElementById("palette");
    if (dialogApi && dialog) {
      Object.defineProperty(dialog, "showModal", { value: vi.fn(() => dialog.setAttribute("open", "")), configurable: true });
      Object.defineProperty(dialog, "close", { value: vi.fn(() => dialog.removeAttribute("open")), configurable: true });
    }
    const win = makeWin({ localStorage: { setItem: vi.fn() }, ...winExtra });
    const api = initPalette(doc, win);
    return { doc, win, dialog, api, input: doc.querySelector(".palette-input"), list: doc.querySelector(".palette-list") };
  }
  const key = (target, k, opts = {}) => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...opts });
    target.dispatchEvent(e);
    return e;
  };
  const textOf = (list) => [...list.querySelectorAll(".palette-item")].map((li) => li.querySelector("span").textContent);

  it("returns null without a dialog or without showModal", () => {
    expect(initPalette(makeDoc(), makeWin())).toBeNull();
    const doc = makeDoc(html);
    Object.defineProperty(doc.getElementById("palette"), "showModal", { value: undefined, configurable: true });
    expect(initPalette(doc, makeWin())).toBeNull();
  });

  it("labels the shortcut for mac and non-mac", () => {
    expect(setup({ win: { navigator: { platform: "MacIntel" } } }).doc.querySelector("[data-kbd]").textContent).toBe("\u2318K");
    expect(setup({ win: { navigator: { platform: "iPhone" } } }).doc.querySelector("[data-kbd]").textContent).toBe("\u2318K");
    expect(setup({ win: { navigator: { platform: "Win32" } } }).doc.querySelector("[data-kbd]").textContent).toBe("Ctrl K");
    expect(setup({ win: { navigator: { userAgent: "Macintosh" } } }).doc.querySelector("[data-kbd]").textContent).toBe("\u2318K");
    expect(setup({ win: { navigator: {} } }).doc.querySelector("[data-kbd]").textContent).toBe("Ctrl K");
  });

  it("opens from the button, renders grouped items and fetches posts once", async () => {
    const fetch = vi.fn(() => Promise.resolve({ ok: true, text: () => Promise.resolve('<h2 class="post-title"><a href="/posts/p1">Post One</a></h2>') }));
    const { doc, dialog, input, list } = setup({ win: { fetch } });
    doc.querySelector("[data-palette-open]").click();
    expect(dialog.showModal).toHaveBeenCalled();
    expect(list.querySelectorAll(".palette-group")).toHaveLength(3);
    expect(textOf(list)).toHaveLength(PALETTE_ITEMS.length);
    expect(list.querySelector('[aria-selected="true"]').id).toBe("pi-0");
    expect(input.getAttribute("aria-activedescendant")).toBe("pi-0");
    await tick();
    expect(fetch).toHaveBeenCalledWith("/posts", { credentials: "same-origin" });
    expect(textOf(list)).toContain("Post One");
    expect(list.querySelectorAll(".palette-group")).toHaveLength(4);
    doc.querySelector("[data-palette-open]").click(); // already open: no-op
    expect(dialog.showModal).toHaveBeenCalledTimes(1);
    dialog.close();
    doc.querySelector("[data-palette-open]").click();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks for the words at the first letter, once, and lists text matches after the titles", async () => {
    const entries = [
      { title: "Post One", href: "/posts/p1", words: "one terraform" },
      { title: "A job", href: "/#job-0", words: "terraform" },
    ];
    const fetch = vi.fn((url) => Promise.resolve(url === "/posts"
      ? { ok: true, text: () => Promise.resolve('<h2 class="post-title"><a href="/posts/p1">Post One</a></h2>') }
      : { ok: true, json: () => Promise.resolve({ entries }) }));
    const { api, input, list, win } = setup({ win: { fetch } });
    const type = async (q) => { input.value = q; input.dispatchEvent(new Event("input")); await tick(); };
    api.open();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    await type("terraform");
    expect(fetch).toHaveBeenLastCalledWith("/search.json", { credentials: "same-origin" });
    expect(textOf(list)).toEqual(["Post One", "A job"]);
    expect(list.querySelector(".palette-group").textContent).toBe("In the text");
    await type("one"); // found by its title: listed once
    expect(textOf(list)).toEqual(["Post One"]);
    expect(list.querySelector(".palette-group").textContent).toBe("Posts");
    expect(fetch).toHaveBeenCalledTimes(2);
    await type("terraform");
    key(input, "ArrowDown");
    key(input, "Enter");
    expect(win.location.assign).toHaveBeenCalledWith("/#job-0");
  });

  it("words that come after the box is closed do not redraw it", async () => {
    let resolve;
    const fetch = vi.fn((url) => (url === "/posts" ? Promise.resolve({ ok: false }) : new Promise((r) => { resolve = r; })));
    const { api, dialog, input, list } = setup({ win: { fetch } });
    api.open();
    input.value = "terraform";
    input.dispatchEvent(new Event("input"));
    dialog.close();
    const before = list.innerHTML;
    resolve({ ok: true, json: () => Promise.resolve({ entries: [{ title: "A job", href: "/#job-0", words: "terraform" }] }) });
    await tick();
    expect(list.innerHTML).toBe(before);
    expect(await api.loadTexts()).toHaveLength(1);
  });

  it("titles are still found when the words do not come", async () => {
    for (const answer of [() => Promise.resolve({ ok: false }), () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }), () => Promise.reject(new Error("offline"))]) {
      const { api, input, list } = setup({ win: { fetch: vi.fn(answer) } });
      api.open();
      input.value = "github";
      input.dispatchEvent(new Event("input"));
      await tick();
      expect(textOf(list)).toEqual(["GitHub"]);
      expect(await api.loadTexts()).toEqual([]);
    }
  });

  it("does not re-render posts if the dialog closed before the fetch finished", async () => {
    let resolve;
    const fetch = vi.fn(() => new Promise((r) => { resolve = r; }));
    const { api, dialog, list } = setup({ win: { fetch } });
    api.open();
    dialog.close();
    const before = list.innerHTML;
    resolve({ ok: true, text: () => Promise.resolve('<h2 class="post-title"><a href="/posts/p1">Late</a></h2>') });
    await tick();
    expect(list.innerHTML).toBe(before);
    expect(await api.loadPosts()).toHaveLength(1);
  });

  it("renders an empty hint for a post link that has no href", async () => {
    const fetch = vi.fn(() => Promise.resolve({ ok: true, text: () => Promise.resolve('<h2 class="post-title"><a>Bare</a></h2>') }));
    const { api, list } = setup({ win: { fetch } });
    api.open();
    await tick();
    const row = [...list.querySelectorAll(".palette-item")].find((li) => li.textContent.includes("Bare"));
    expect(row.querySelector(".palette-hint").textContent).toBe("");
  });

  it("copes with a non-ok response", async () => {
    const fetch = vi.fn(() => Promise.resolve({ ok: false, text: () => Promise.resolve("boom") }));
    const { api, list } = setup({ win: { fetch } });
    api.open();
    await tick();
    expect(textOf(list)).toHaveLength(PALETTE_ITEMS.length);
  });

  it("copes with a rejected fetch", async () => {
    const fetch = vi.fn(() => Promise.reject(new Error("offline")));
    const { api, list } = setup({ win: { fetch } });
    api.open();
    await tick();
    expect(textOf(list)).toHaveLength(PALETTE_ITEMS.length);
    expect(await api.loadPosts()).toEqual([]);
  });

  it("works without fetch", async () => {
    const { api } = setup({ win: { fetch: undefined } });
    api.open();
    expect(await api.loadPosts()).toEqual([]);
  });

  it("filters on input and shows an escaped empty state", () => {
    const { api, input, list } = setup();
    api.open();
    input.value = "github";
    input.dispatchEvent(new Event("input"));
    expect(textOf(list)).toEqual(["GitHub"]);
    input.value = '<b>"zz"';
    input.dispatchEvent(new Event("input"));
    expect(list.querySelector(".palette-empty").innerHTML).toBe('No results for "&lt;b&gt;"zz""');
    expect(list.querySelector(".palette-empty").textContent).toBe('No results for "<b>"zz""');
    expect(list.querySelector("b")).toBeNull();
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(api.items()).toEqual([]);
  });

  it("moves with ArrowDown/ArrowUp, wraps, and scrolls the item into view when possible", () => {
    const { api, input, list } = setup();
    const original = Element.prototype.scrollIntoView;
    api.open();
    expect(key(input, "ArrowDown").defaultPrevented).toBe(true);
    expect(api.selected()).toBe(1); // jsdom has no scrollIntoView: branch skipped
    Element.prototype.scrollIntoView = vi.fn();
    try {
      key(input, "ArrowUp");
      expect(api.selected()).toBe(0);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
      key(input, "ArrowUp");
      expect(api.selected()).toBe(PALETTE_ITEMS.length - 1);
      key(input, "ArrowDown");
      expect(api.selected()).toBe(0);
    } finally {
      if (original) Element.prototype.scrollIntoView = original;
      else delete Element.prototype.scrollIntoView;
    }
    expect(list.querySelector('[aria-selected="true"]').id).toBe("pi-0");
    expect(input.getAttribute("aria-activedescendant")).toBe("pi-0");
  });

  it("move does nothing with no results and tolerates a missing element", () => {
    const { api, input, list } = setup();
    api.open();
    input.value = "zzzz";
    input.dispatchEvent(new Event("input"));
    key(input, "ArrowDown");
    expect(api.selected()).toBe(0);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    list.innerHTML = "";
    expect(() => api.move(1)).not.toThrow();
    expect(api.selected()).toBe(1);
  });

  it("clamps the selection when a re-render has fewer results", () => {
    const { api, input } = setup();
    api.open();
    key(input, "ArrowUp");
    expect(api.selected()).toBe(PALETTE_ITEMS.length - 1);
    input.value = "github";
    api.render();
    expect(api.selected()).toBe(0);
  });

  it("ignores unrelated keys in the input", () => {
    const { api, input, dialog } = setup();
    api.open();
    expect(key(input, "a").defaultPrevented).toBe(false);
    expect(dialog.close).not.toHaveBeenCalled();
  });

  it("Enter opens an internal page with location.assign", () => {
    const { api, input, dialog, win } = setup();
    api.open();
    key(input, "ArrowDown");
    key(input, "ArrowDown");
    key(input, "Enter");
    expect(dialog.close).toHaveBeenCalled();
    expect(win.location.assign).toHaveBeenCalledWith("/posts");
    expect(win.open).not.toHaveBeenCalled();
  });

  it("an external link opens in a new tab", () => {
    const { api, input, win } = setup();
    api.open();
    input.value = "github";
    input.dispatchEvent(new Event("input"));
    key(input, "Enter");
    expect(win.open).toHaveBeenCalledWith("https://github.com/etzelm", "_blank", "noopener");
    expect(win.location.assign).not.toHaveBeenCalled();
  });

  it("the theme action toggles the theme", () => {
    const { api, input, doc, win } = setup();
    api.open();
    input.value = "theme";
    input.dispatchEvent(new Event("input"));
    key(input, "Enter");
    expect(doc.documentElement.getAttribute("data-theme")).toBe("light");
    expect(win.open).not.toHaveBeenCalled();
    expect(win.location.assign).not.toHaveBeenCalled();
  });

  it("choose ignores an out of range index; Enter with no results does nothing", () => {
    const { api, input, dialog, win } = setup();
    api.open();
    api.choose(99);
    input.value = "zzzz";
    input.dispatchEvent(new Event("input"));
    key(input, "Enter");
    expect(dialog.close).not.toHaveBeenCalled();
    expect(win.location.assign).not.toHaveBeenCalled();
  });

  it("clicking an item (or its child) chooses it; other list clicks do nothing", () => {
    const { api, list, dialog, win } = setup();
    api.open();
    list.querySelector(".palette-group").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(dialog.close).not.toHaveBeenCalled();
    list.querySelector('[data-i="3"] span').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(win.location.assign).toHaveBeenCalledWith("/contact");
  });

  it("clicking the backdrop closes; clicking inside does not", () => {
    const { api, dialog, input } = setup();
    api.open();
    input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(dialog.close).not.toHaveBeenCalled();
    dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(dialog.close).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+K and Meta+K toggle the dialog; plain k and other chords are ignored", () => {
    const { doc, dialog } = setup();
    expect(key(doc, "k").defaultPrevented).toBe(false);
    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(key(doc, "j", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(key(doc, "k", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(dialog.open).toBe(true);
    key(doc, "K", { metaKey: true });
    expect(dialog.open).toBe(false);
    key(doc, "k", { metaKey: true });
    expect(dialog.open).toBe(true);
  });
});

describe("contact form", () => {
  const make = () => {
    const doc = makeDoc('<form id="contactForm"><input id="n" required><input id="r" type="checkbox" required></form>');
    initForm(doc);
    const el = (id) => doc.getElementById(id);
    const tell = (id, type) => el(id).dispatchEvent(new Event(type, { bubbles: true }));
    return { doc, el, tell, said: () => ["n", "r"].map((id) => el(id).getAttribute("aria-invalid")) };
  };

  it("says nothing before a field was used, and says it once the field is left wrong", () => {
    const { el, tell, said } = make();
    tell("n", "input");
    expect(said()).toEqual([null, null]);
    tell("n", "change");
    expect(said()).toEqual(["true", null]);
    // still wrong while typing, then right
    tell("n", "input");
    expect(said()).toEqual(["true", null]);
    el("n").value = "Jane";
    tell("n", "input");
    expect(said()).toEqual([null, null]);
    tell("n", "change");
    expect(said()).toEqual([null, null]);
  });

  it("a try to send marks every wrong field, the tick box too, until it is put right", () => {
    const { doc, el, tell, said } = make();
    expect(doc.getElementById("contactForm").checkValidity()).toBe(false);
    expect(said()).toEqual(["true", "true"]);
    el("r").checked = true;
    tell("r", "change");
    expect(said()).toEqual(["true", null]);
  });
});

describe("init", () => {
  it("wires every feature on a full page", () => {
    const doc = makeDoc(
      '<button data-theme-toggle></button><details class="mobile-menu"><summary>m</summary></details>' +
      '<div class="reveal"></div><span data-progress></span><div id="article-body"><h2>A</h2><h2>B</h2><h2>C</h2><pre><code>x</code></pre></div>' +
      '<aside data-toc hidden><ol></ol></aside><dialog id="palette"><input class="palette-input"><ul class="palette-list"></ul></dialog>',
    );
    Object.defineProperty(doc.getElementById("palette"), "showModal", { value: vi.fn(), configurable: true });
    const r = init(doc, makeWin());
    expect(Object.keys(r)).toEqual(["theme", "menu", "reveal", "progress", "toc", "copy", "sliders", "form", "palette"]);
    expect(r.theme).not.toBeNull();
    expect(r.menu).not.toBeNull();
    expect(r.reveal).toHaveLength(1);
    expect(r.toc).toHaveLength(3);
    expect(r.copy).toHaveLength(1);
    expect(r.palette).not.toBeNull();
  });

  it("is safe on an empty page", () => {
    const r = init(makeDoc(), makeWin());
    expect(r).toEqual({ theme: null, menu: null, reveal: [], progress: null, toc: [], copy: [], sliders: [], form: null, palette: null });
  });
});

describe("auto init on import", () => {
  const load = async () => {
    vi.resetModules();
    return import("../../blog/public/js/site.js");
  };
  beforeEach(() => {
    document.body.innerHTML = '<button data-theme-toggle></button>';
    window.__SITE_NO_AUTO_INIT__ = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.__SITE_NO_AUTO_INIT__ = true;
  });

  it("runs init(document, window) when the flag is not set", async () => {
    await load();
    expect(document.querySelector("[data-theme-toggle]").getAttribute("aria-label")).toBe("Switch to light theme");
  });

  it("does nothing when the flag is set", async () => {
    window.__SITE_NO_AUTO_INIT__ = true;
    await load();
    expect(document.querySelector("[data-theme-toggle]").hasAttribute("aria-label")).toBe(false);
  });

  it("does nothing without a window", async () => {
    vi.stubGlobal("window", undefined);
    await expect(load()).resolves.toBeTruthy();
    vi.unstubAllGlobals();
    expect(document.querySelector("[data-theme-toggle]").hasAttribute("aria-label")).toBe(false);
  });

  it("does nothing without a document", async () => {
    const btn = document.querySelector("[data-theme-toggle]");
    vi.stubGlobal("document", undefined);
    await expect(load()).resolves.toBeTruthy();
    vi.unstubAllGlobals();
    expect(btn.hasAttribute("aria-label")).toBe(false);
  });
});
