import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

window.__SITE_NO_AUTO_INIT__ = true;
const fx = await import("../../blog/public/js/fx.js");
const {
  reducedMotion, finePointer, rafThrottle, parseCount, formatNumber, countText, easeOutExpo,
  initCountUp, initOffscreen, timelineProgress, initTimeline, initSpotlight,
  initNavScroll, initSlideGroups, initCardTransitions, init, initTerrain, frameLoad, initPictures,
} = fx;

const { dropRoom } = fx;
const REDUCE = "(prefers-reduced-motion: reduce)";
const FINE = "(hover: hover) and (pointer: fine)";
const media = (map) => (q) => ({ matches: !!map[q], media: q });

function makeDoc(html = "") {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = html;
  return doc;
}

// rAF that runs callbacks only when flushed, with a given timestamp
function makeRaf() {
  const queue = [];
  const raf = (cb) => { queue.push(cb); return queue.length; };
  raf.queue = queue;
  raf.flush = (now) => { queue.splice(0).forEach((cb) => cb(now)); };
  return raf;
}

// Window double; rAF runs synchronously unless a queue is passed in.
function makeWin(extra = {}) {
  const win = new EventTarget();
  Object.assign(win, {
    innerHeight: 1000,
    scrollY: 0,
    performance: { now: () => 0 },
    requestAnimationFrame: (cb) => { cb(); return 1; },
  }, extra);
  return win;
}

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

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const setRect = (el, r) => { el.getBoundingClientRect = () => r; };
const setBox = (el, x, y, w, h) => {
  Object.defineProperty(el, "offsetLeft", { value: x, configurable: true });
  Object.defineProperty(el, "offsetTop", { value: y, configurable: true });
  Object.defineProperty(el, "offsetWidth", { value: w, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: h, configurable: true });
};
const prop = (el, name) => el.style.getPropertyValue(name);

beforeEach(() => { FakeIO.instances = []; });
afterEach(() => { vi.restoreAllMocks(); });

describe("media helpers", () => {
  it("reducedMotion reads the media query and is false without matchMedia", () => {
    expect(reducedMotion({})).toBe(false);
    expect(reducedMotion({ matchMedia: media({ [REDUCE]: true }) })).toBe(true);
    expect(reducedMotion({ matchMedia: media({}) })).toBe(false);
  });

  it("finePointer reads the media query and is false without matchMedia", () => {
    expect(finePointer({})).toBe(false);
    expect(finePointer({ matchMedia: media({ [FINE]: true }) })).toBe(true);
    expect(finePointer({ matchMedia: media({ [REDUCE]: true }) })).toBe(false);
  });
});

describe("rafThrottle", () => {
  it("runs once per frame with the latest arguments", () => {
    const raf = makeRaf();
    const win = { requestAnimationFrame: raf };
    const fn = vi.fn();
    const throttled = rafThrottle(win, fn);
    throttled(1, 2);
    throttled(3, 4);
    throttled(5, 6);
    expect(raf.queue).toHaveLength(1);
    expect(fn).not.toHaveBeenCalled();
    raf.flush(0);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(5, 6);
    throttled(7, 8);
    raf.flush(0);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(7, 8);
  });
});

describe("count-up helpers", () => {
  it("parseCount splits text into strings and numbers", () => {
    const p = parseCount("~40-50% a month in cloud spend");
    expect(p.src).toBe("~40-50% a month in cloud spend");
    expect(p.parts).toEqual([
      "~",
      { value: 40, commas: false, decimals: 0 },
      "-",
      { value: 50, commas: false, decimals: 0 },
      "% a month in cloud spend",
    ]);
  });

  it("parseCount reads commas and decimals", () => {
    expect(parseCount(">$300,000 a month saved").parts).toEqual([
      ">$", { value: 300000, commas: true, decimals: 0 }, " a month saved",
    ]);
    expect(parseCount("3.25x").parts).toEqual([{ value: 3.25, commas: false, decimals: 2 }, "x"]);
  });

  it("parseCount handles text without digits, empty, null and undefined", () => {
    expect(parseCount("no digits")).toEqual({ src: "no digits", parts: ["no digits"] });
    expect(parseCount("")).toEqual({ src: "", parts: [] });
    expect(parseCount(null)).toEqual({ src: "", parts: [] });
    expect(parseCount(undefined)).toEqual({ src: "", parts: [] });
    expect(parseCount(42).parts).toEqual([{ value: 42, commas: false, decimals: 0 }]);
  });

  it("formatNumber handles commas, decimals and neither", () => {
    expect(formatNumber(1234567.891, true, 2)).toBe("1,234,567.89");
    expect(formatNumber(1234567.4, true, 0)).toBe("1,234,567");
    expect(formatNumber(999, true, 0)).toBe("999");
    expect(formatNumber(1234.5, false, 1)).toBe("1234.5");
    expect(formatNumber(0, false, 0)).toBe("0");
  });

  it("countText ends on the exact source text", () => {
    const a = "~40-50% a month in cloud spend";
    const b = ">$300,000 a month saved";
    expect(countText(parseCount(a), 1)).toBe(a);
    expect(countText(parseCount(b), 1)).toBe(b);
    expect(countText(parseCount(b), 2)).toBe(b);
  });

  it("countText keeps symbols, words and thousands commas while counting", () => {
    expect(countText(parseCount("~40-50% a month in cloud spend"), 0.5)).toBe("~20-25% a month in cloud spend");
    expect(countText(parseCount(">$300,000 a month saved"), 0.5)).toBe(">$150,000 a month saved");
    expect(countText(parseCount(">$300,000 a month saved"), 0)).toBe(">$0 a month saved");
    expect(countText(parseCount(">$300,000 a month saved"), 0.0123)).toBe(">$3,690 a month saved");
    expect(countText(parseCount("4.0x faster"), 0.5)).toBe("2.0x faster");
  });

  it("countText clamps negative progress to zero", () => {
    expect(countText(parseCount("~40-50%"), -3)).toBe("~0-0%");
  });

  it("easeOutExpo runs from 0 to 1 and clamps past the end", () => {
    expect(easeOutExpo(0)).toBe(0);
    expect(easeOutExpo(1)).toBe(1);
    expect(easeOutExpo(5)).toBe(1);
    expect(easeOutExpo(0.5)).toBeCloseTo(0.96875, 5);
    expect(easeOutExpo(0.25)).toBeLessThan(easeOutExpo(0.5));
  });
});

describe("initCountUp", () => {
  const html = '<p data-countup>~40-50% a month in cloud spend</p><p data-countup> &gt;$300,000 a month saved </p>';
  const ioWin = (extra = {}) => makeWin({ matchMedia: media({}), IntersectionObserver: FakeIO, ...extra });

  it("returns [] without elements", () => {
    expect(initCountUp(makeDoc(), ioWin())).toEqual([]);
    expect(FakeIO.instances).toHaveLength(0);
  });

  it("leaves the text alone under reduced motion", () => {
    const doc = makeDoc(html);
    expect(initCountUp(doc, ioWin({ matchMedia: media({ [REDUCE]: true }) }))).toEqual([]);
    expect(doc.querySelector("[data-countup]").textContent).toBe("~40-50% a month in cloud spend");
    expect(doc.querySelector(".countup-live")).toBeNull();
  });

  it("leaves the text alone without IntersectionObserver", () => {
    const doc = makeDoc(html);
    expect(initCountUp(doc, makeWin({ matchMedia: media({}) }))).toEqual([]);
    expect(doc.querySelector(".countup-live")).toBeNull();
  });

  it("arms each element with a source span and an aria-hidden live span", () => {
    const doc = makeDoc(html);
    const runs = initCountUp(doc, ioWin());
    expect(runs).toHaveLength(2);
    const [first, second] = runs;
    expect(first.el.classList.contains("countup-armed")).toBe(true);
    expect(first.el.querySelector(".countup-src").textContent).toBe("~40-50% a month in cloud spend");
    expect(first.live.className).toBe("countup-live");
    expect(first.live.getAttribute("aria-hidden")).toBe("true");
    expect(first.live.textContent).toBe("~0-0% a month in cloud spend");
    expect(second.el.querySelector(".countup-src").textContent).toBe(">$300,000 a month saved");
    expect(second.live.textContent).toBe(">$0 a month saved");
    const io = FakeIO.instances[0];
    expect(io.opts).toEqual({ threshold: 0.15 });
    expect(io.observed).toEqual([first.el, second.el]);
  });

  it("starts once on intersection, counts up and ends on the exact text", () => {
    const raf = makeRaf();
    const doc = makeDoc(html);
    const win = ioWin({ requestAnimationFrame: raf, performance: { now: () => 100 } });
    const [a, b] = initCountUp(doc, win);
    const io = FakeIO.instances[0];

    io.cb([{ isIntersecting: false, target: b.el }]);
    expect(raf.queue).toHaveLength(0);
    expect(io.unobserved).toEqual([]);

    io.cb([{ isIntersecting: true, target: b.el }]);
    expect(io.unobserved).toEqual([b.el]);
    expect(raf.queue).toHaveLength(1);
    io.cb([{ isIntersecting: true, target: b.el }]);
    expect(raf.queue).toHaveLength(1);

    raf.flush(100 + 800);
    expect(b.live.textContent).toBe(">$" + formatNumber(300000 * easeOutExpo(0.5), true, 0) + " a month saved");
    expect(b.live.textContent).toMatch(/^>\$\d{3},\d{3} a month saved$/);
    expect(raf.queue).toHaveLength(1);
    raf.flush(100 + 1600);
    expect(b.live.textContent).toBe(">$300,000 a month saved");
    expect(raf.queue).toHaveLength(0);
    expect(a.live.textContent).toBe("~0-0% a month in cloud spend");
  });

  it("honours a custom duration", () => {
    const raf = makeRaf();
    const doc = makeDoc('<p data-countup>50%</p>');
    const win = ioWin({ requestAnimationFrame: raf });
    const [r] = initCountUp(doc, win, 200);
    FakeIO.instances[0].cb([{ isIntersecting: true, target: r.el }]);
    raf.flush(100);
    expect(r.live.textContent).not.toBe("50%");
    raf.flush(200);
    expect(r.live.textContent).toBe("50%");
  });

  it("ignores intersecting targets it does not know but still unobserves them", () => {
    const doc = makeDoc(html);
    initCountUp(doc, ioWin());
    const io = FakeIO.instances[0];
    const stray = doc.createElement("div");
    io.cb([{ isIntersecting: true, target: stray }]);
    expect(io.unobserved).toEqual([stray]);
  });

  it("finishes every number before print", () => {
    const win = ioWin();
    const doc = makeDoc(html);
    const [a, b] = initCountUp(doc, win);
    win.dispatchEvent(new Event("beforeprint"));
    expect(a.live.textContent).toBe("~40-50% a month in cloud spend");
    expect(b.live.textContent).toBe(">$300,000 a month saved");
  });
});

describe("initOffscreen", () => {
  it("returns the empty list without elements", () => {
    expect(initOffscreen(makeDoc(), makeWin({ IntersectionObserver: FakeIO }))).toEqual([]);
    expect(FakeIO.instances).toHaveLength(0);
  });

  it("returns the elements without IntersectionObserver and observes nothing", () => {
    const doc = makeDoc('<div data-hero></div><div data-hero></div>');
    const els = initOffscreen(doc, makeWin());
    expect(els).toHaveLength(2);
    expect(els[0].classList.contains("is-offscreen")).toBe(false);
  });

  it("toggles is-offscreen from intersection entries", () => {
    const doc = makeDoc('<div data-hero></div><div data-hero></div>');
    const [hero, second] = initOffscreen(doc, makeWin({ IntersectionObserver: FakeIO }));
    const io = FakeIO.instances[0];
    expect(io.observed).toEqual([hero, second]);
    io.cb([{ isIntersecting: false, target: hero }, { isIntersecting: true, target: second }]);
    expect(hero.classList.contains("is-offscreen")).toBe(true);
    expect(second.classList.contains("is-offscreen")).toBe(false);
    io.cb([{ isIntersecting: true, target: hero }]);
    expect(hero.classList.contains("is-offscreen")).toBe(false);
  });

  it("accepts a custom selector", () => {
    const doc = makeDoc('<div data-hero></div><i class="x"></i>');
    const els = initOffscreen(doc, makeWin({ IntersectionObserver: FakeIO }), ".x");
    expect(els).toHaveLength(1);
    expect(els[0].className).toBe("x");
  });
});

describe("timeline", () => {
  it("timelineProgress maps position to 0..1", () => {
    expect(timelineProgress(0, 0, 1000)).toBe(1);
    expect(timelineProgress(0, -5, 1000)).toBe(1);
    expect(timelineProgress(200, 1000, 1000)).toBeCloseTo(0.4, 5);
    expect(timelineProgress(900, 1000, 1000)).toBe(0);
    expect(timelineProgress(-5000, 1000, 1000)).toBe(1);
  });

  const page = '<div data-timeline><div class="tl-item" id="a"></div><div class="tl-item" id="b"></div></div>';

  it("returns null without a timeline or under reduced motion", () => {
    const doc = makeDoc();
    expect(initTimeline(doc, makeWin({ matchMedia: media({}) }))).toBeNull();
    expect(doc.documentElement.classList.contains("fx")).toBe(false);
    const doc2 = makeDoc(page);
    expect(initTimeline(doc2, makeWin({ matchMedia: media({ [REDUCE]: true }) }))).toBeNull();
    expect(doc2.documentElement.classList.contains("fx")).toBe(false);
    expect(doc2.querySelector("[data-timeline]").style.getPropertyValue("--tl-p")).toBe("");
  });

  it("adds the fx class, sets --tl-p and lights the nodes above the line", () => {
    const doc = makeDoc(page);
    const win = makeWin({ matchMedia: media({}) });
    const wrap = doc.querySelector("[data-timeline]");
    const a = doc.getElementById("a");
    const b = doc.getElementById("b");
    setRect(wrap, rect(0, 200, 800, 1000));
    setRect(a, rect(0, 100, 800, 50));
    setRect(b, rect(0, 900, 800, 50));
    const update = initTimeline(doc, win);
    expect(typeof update).toBe("function");
    expect(doc.documentElement.classList.contains("fx")).toBe(true);
    expect(prop(wrap, "--tl-p")).toBe("0.4000");
    expect(a.classList.contains("is-lit")).toBe(true);
    expect(b.classList.contains("is-lit")).toBe(false);

    setRect(wrap, rect(0, -800, 800, 1000));
    setRect(a, rect(0, 700, 800, 50));
    setRect(b, rect(0, 500, 800, 50));
    win.dispatchEvent(new Event("scroll"));
    expect(prop(wrap, "--tl-p")).toBe("1.0000");
    expect(a.classList.contains("is-lit")).toBe(false);
    expect(b.classList.contains("is-lit")).toBe(true);

    setRect(wrap, rect(0, 950, 800, 1000));
    win.dispatchEvent(new Event("resize"));
    expect(prop(wrap, "--tl-p")).toBe("0.0000");
  });

  it("removes the fx class before print", () => {
    const doc = makeDoc(page);
    const win = makeWin({ matchMedia: media({}) });
    initTimeline(doc, win);
    expect(doc.documentElement.classList.contains("fx")).toBe(true);
    win.dispatchEvent(new Event("beforeprint"));
    expect(doc.documentElement.classList.contains("fx")).toBe(false);
  });
});

describe("spotlight", () => {
  const html = '<div class="spot" id="a"></div><div class="spot" id="b"></div>';
  const fineWin = (extra) => makeWin({ matchMedia: media({ [FINE]: true }), ...extra });

  it("does nothing without a fine pointer", () => {
    const doc = makeDoc(html);
    expect(initSpotlight(doc, makeWin({ matchMedia: media({}) }))).toEqual([]);
    doc.getElementById("a").dispatchEvent(new MouseEvent("pointermove", { clientX: 5, clientY: 5 }));
    expect(prop(doc.getElementById("a"), "--mx")).toBe("");
  });

  it("sets --mx and --my relative to the card", () => {
    const doc = makeDoc(html);
    const cards = initSpotlight(doc, fineWin());
    expect(cards).toHaveLength(2);
    setRect(cards[0], rect(10, 20, 300, 200));
    cards[0].dispatchEvent(new MouseEvent("pointermove", { clientX: 50, clientY: 40 }));
    expect(prop(cards[0], "--mx")).toBe("40.0px");
    expect(prop(cards[0], "--my")).toBe("20.0px");
    expect(prop(cards[1], "--mx")).toBe("");
  });

  it("returns [] without cards", () => {
    expect(initSpotlight(makeDoc(), fineWin())).toEqual([]);
  });
});

describe("initNavScroll", () => {
  it("toggles is-scrolled past 12px on init and on scroll", () => {
    const doc = makeDoc();
    const win = makeWin({ scrollY: 0 });
    const update = initNavScroll(doc, win);
    const root = doc.documentElement;
    expect(root.classList.contains("is-scrolled")).toBe(false);
    win.scrollY = 12;
    win.dispatchEvent(new Event("scroll"));
    expect(root.classList.contains("is-scrolled")).toBe(false);
    win.scrollY = 13;
    win.dispatchEvent(new Event("scroll"));
    expect(root.classList.contains("is-scrolled")).toBe(true);
    win.scrollY = 0;
    update();
    expect(root.classList.contains("is-scrolled")).toBe(false);
  });

  it("treats a missing scrollY as 0 and starts scrolled when already scrolled", () => {
    const doc = makeDoc();
    initNavScroll(doc, makeWin({ scrollY: undefined }));
    expect(doc.documentElement.classList.contains("is-scrolled")).toBe(false);
    const doc2 = makeDoc();
    initNavScroll(doc2, makeWin({ scrollY: 500 }));
    expect(doc2.documentElement.classList.contains("is-scrolled")).toBe(true);
  });
});

describe("initSlideGroups", () => {
  const nav = (cur) => (
    '<nav data-slide-group><a id="a" href="/a">A</a><a id="b" href="/b"' + (cur === "b" ? ' aria-current="page"' : "") + '>B</a>' +
    '<a id="c" href="/c">C</a></nav>'
  );
  const boxes = (doc) => {
    setBox(doc.getElementById("a"), 0, 0, 40, 20);
    setBox(doc.getElementById("b"), 50, 2, 60, 22);
    setBox(doc.getElementById("c"), 120, 4, 80, 24);
  };

  it("returns [] without groups", () => {
    expect(initSlideGroups(makeDoc(), makeWin())).toEqual([]);
  });

  it("creates a .chip-indicator when missing and prepends it", () => {
    const doc = makeDoc(nav("b"));
    const [g] = initSlideGroups(doc, makeWin());
    expect(g.ind.className).toBe("chip-indicator");
    expect(g.ind.getAttribute("aria-hidden")).toBe("true");
    expect(g.group.firstElementChild).toBe(g.ind);
  });

  it("reuses an existing .nav-indicator", () => {
    const doc = makeDoc('<nav data-slide-group><span class="nav-indicator"></span><a href="/a">A</a></nav>');
    const [g] = initSlideGroups(doc, makeWin());
    expect(g.ind).toBe(doc.querySelector(".nav-indicator"));
    expect(doc.querySelectorAll(".chip-indicator")).toHaveLength(0);
  });

  it("places on the current link, disabling then restoring the transition only on first placement", () => {
    const doc = makeDoc(nav("b"));
    boxes(doc);
    const seen = [];
    const ind = doc.createElement("span");
    ind.className = "nav-indicator";
    Object.defineProperty(ind, "offsetWidth", { get() { seen.push(ind.style.transition); return 0; } });
    doc.querySelector("nav").prepend(ind);
    const [g] = initSlideGroups(doc, makeWin());
    expect(seen).toEqual(["none"]);
    expect(ind.style.transition).toBe("");
    expect(prop(ind, "--ind-x")).toBe("50px");
    expect(prop(ind, "--ind-y")).toBe("2px");
    expect(prop(ind, "--ind-w")).toBe("60px");
    expect(prop(ind, "--ind-h")).toBe("22px");
    expect(g.group.classList.contains("has-indicator")).toBe(true);
    expect(g.current()).toBe(doc.getElementById("b"));
    g.moveTo(doc.getElementById("c"));
    expect(seen).toEqual(["none"]);
    expect(ind.style.transition).toBe("");
  });

  it("moves on pointerenter and focus, returns on pointerleave and focusout", () => {
    const doc = makeDoc(nav("b"));
    boxes(doc);
    const [g] = initSlideGroups(doc, makeWin());
    const a = doc.getElementById("a");
    const c = doc.getElementById("c");
    a.dispatchEvent(new Event("pointerenter"));
    expect(prop(g.ind, "--ind-x")).toBe("0px");
    g.group.dispatchEvent(new Event("pointerleave"));
    expect(prop(g.ind, "--ind-x")).toBe("50px");
    c.dispatchEvent(new Event("focus"));
    expect(prop(g.ind, "--ind-x")).toBe("120px");
    expect(prop(g.ind, "--ind-w")).toBe("80px");
    g.group.dispatchEvent(new FocusEvent("focusout", { relatedTarget: a }));
    expect(prop(g.ind, "--ind-x")).toBe("120px");
    g.group.dispatchEvent(new FocusEvent("focusout", { relatedTarget: doc.body }));
    expect(prop(g.ind, "--ind-x")).toBe("50px");
    c.dispatchEvent(new Event("focus"));
    g.group.dispatchEvent(new FocusEvent("focusout", { relatedTarget: null }));
    expect(prop(g.ind, "--ind-x")).toBe("50px");
  });

  it("hides the indicator when no link is current", () => {
    const doc = makeDoc(nav(null));
    boxes(doc);
    const [g] = initSlideGroups(doc, makeWin());
    expect(g.current()).toBeUndefined();
    expect(g.group.classList.contains("has-indicator")).toBe(false);
    doc.getElementById("a").dispatchEvent(new Event("pointerenter"));
    expect(g.group.classList.contains("has-indicator")).toBe(true);
    g.group.dispatchEvent(new Event("pointerleave"));
    expect(g.group.classList.contains("has-indicator")).toBe(false);
  });

  it("re-measures the current link on resize", () => {
    const doc = makeDoc(nav("b"));
    boxes(doc);
    const win = makeWin();
    const [g] = initSlideGroups(doc, win);
    setBox(doc.getElementById("b"), 70, 2, 90, 22);
    win.dispatchEvent(new Event("resize"));
    expect(prop(g.ind, "--ind-x")).toBe("70px");
    expect(prop(g.ind, "--ind-w")).toBe("90px");
  });

  it("measures again, without a transition, when a link changes size: a late stylesheet or font", () => {
    let fire; const watched = [];
    class FakeRO { constructor(cb) { fire = cb; } observe(el) { watched.push(el); } }
    const doc = makeDoc(nav("b"));
    boxes(doc);
    const [g] = initSlideGroups(doc, makeWin({ ResizeObserver: FakeRO }));
    expect(watched).toEqual([g.group, ...doc.querySelectorAll("a")]);
    const seen = [];
    Object.defineProperty(g.ind, "offsetWidth", { get() { seen.push(g.ind.style.transition); return 0; } });
    setBox(doc.getElementById("b"), 70, 2, 90, 22);
    fire();
    expect(prop(g.ind, "--ind-x")).toBe("70px");
    expect(prop(g.ind, "--ind-w")).toBe("90px");
    expect(seen).toEqual(["none"]);
    expect(g.ind.style.transition).toBe("");
    // under the pointer it stays with the link it is on
    doc.getElementById("c").dispatchEvent(new Event("pointerenter"));
    setBox(doc.getElementById("c"), 160, 4, 85, 24);
    fire();
    expect(prop(g.ind, "--ind-x")).toBe("160px");
    expect(prop(g.ind, "--ind-w")).toBe("85px");
  });

  it("handles several groups independently", () => {
    const doc = makeDoc(nav("b") + '<div data-slide-group><a href="/z">Z</a></div>');
    const groups = initSlideGroups(doc, makeWin());
    expect(groups).toHaveLength(2);
    expect(groups[1].group.classList.contains("has-indicator")).toBe(false);
  });
});

describe("dropRoom", () => {
  const part = '<section id="experience"></section>';
  const store = (items = {}) => ({ items, setItem: (k, v) => { items[k] = v; }, removeItem: (k) => { delete items[k]; } });
  const see = (io, isIntersecting) => io.cb([{ isIntersecting: !isIntersecting }, { isIntersecting }]);

  it("keeps the room while it is on or above the screen and drops it below", () => {
    const doc = makeDoc(part), html = doc.documentElement, localStorage = store();
    html.dataset.world = "static";
    dropRoom(doc, makeWin({ IntersectionObserver: class extends FakeIO { disconnect() { this.off = true; } }, localStorage }));
    const [io] = FakeIO.instances;
    expect(io.observed).toEqual([doc.getElementById("experience")]);
    expect(io.opts.rootMargin).toMatch(/^1000000px 0px/);
    see(io, true);
    expect([html.dataset.worldResting, io.off]).toEqual(["1", undefined]);
    see(io, false);
    expect([html.dataset.worldResting, io.off]).toEqual([undefined, true]);
    expect(localStorage.items).toEqual({ "terrain-none": "1" });
  });

  it("leaves the room alone when the scene started again meanwhile", () => {
    const doc = makeDoc(part), html = doc.documentElement;
    dropRoom(doc, makeWin({ IntersectionObserver: class extends FakeIO { disconnect() {} } }));
    see(FakeIO.instances[0], false);
    expect(html.dataset.worldResting).toBe("1");
  });

  it("drops it at once without the section or the observer", () => {
    const strict = class extends FakeIO { observe(el) { if (!el) throw new TypeError("not an Element"); } };
    for (const [html, win] of [["", makeWin({ IntersectionObserver: strict })], [part, makeWin()]]) {
      const doc = makeDoc(html);
      doc.documentElement.dataset.worldResting = "1";
      dropRoom(doc, win);
      expect(doc.documentElement.dataset.worldResting).toBeUndefined();
    }
  });
});

describe("initCardTransitions", () => {
  const html =
    '<article class="post-card" id="p"><a id="l" href="/article/one"><span id="s">t</span></a><a id="o" href="/about">o</a></article>' +
    '<div data-vt-card id="v"><a id="vl" href="/article/two">v</a></div>';
  const click = (el, init = {}) => {
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    return e;
  };

  it("returns [] without cards", () => {
    expect(initCardTransitions(makeDoc(), makeWin())).toEqual([]);
  });

  it("marks the card on a plain left click of an article link (or a child of it)", () => {
    const doc = makeDoc(html);
    const cards = initCardTransitions(doc, makeWin());
    expect(cards).toHaveLength(2);
    click(doc.getElementById("l"));
    expect(doc.getElementById("p").classList.contains("vt-source")).toBe(true);
    click(doc.getElementById("vl"));
    expect(doc.getElementById("v").classList.contains("vt-source")).toBe(true);
    // only one card is the source at a time
    expect(doc.getElementById("p").classList.contains("vt-source")).toBe(false);
  });

  it("marks the card when the click lands on a child of the link, clearing earlier marks", () => {
    const doc = makeDoc(html);
    initCardTransitions(doc, makeWin());
    doc.getElementById("p").classList.add("vt-source");
    click(doc.getElementById("s"));
    expect(doc.getElementById("p").classList.contains("vt-source")).toBe(true);
  });

  it("ignores modifier keys, other buttons, prevented clicks and non-article links", () => {
    const doc = makeDoc(html);
    initCardTransitions(doc, makeWin());
    const p = doc.getElementById("p");
    const l = doc.getElementById("l");
    click(l, { metaKey: true });
    click(l, { ctrlKey: true });
    click(l, { shiftKey: true });
    click(l, { button: 1 });
    click(l, { button: 2 });
    click(doc.getElementById("o"));
    click(p);
    expect(p.classList.contains("vt-source")).toBe(false);
    l.addEventListener("click", (e) => e.preventDefault(), { once: true });
    click(l);
    expect(p.classList.contains("vt-source")).toBe(false);
  });

  it("ignores clicks whose target cannot match a selector", () => {
    const doc = makeDoc(html);
    initCardTransitions(doc, makeWin());
    const text = doc.getElementById("s").firstChild;
    text.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(doc.getElementById("p").classList.contains("vt-source")).toBe(false);
  });

  it("clears vt-source on pageshow", () => {
    const doc = makeDoc(html);
    const win = makeWin();
    initCardTransitions(doc, win);
    click(doc.getElementById("l"));
    click(doc.getElementById("vl"));
    win.dispatchEvent(new Event("pageshow"));
    expect(doc.querySelectorAll(".vt-source")).toHaveLength(0);
  });
});

describe("initPictures", () => {
  it("asks again for the pictures that failed when the connection is back, and only for those", () => {
    const doc = makeDoc('<img id="failed" src="/a.png"><img id="shown" src="/b.png"><img id="coming" src="/c.png"><picture><source srcset="/d.avif"><img id="chosen"></picture>');
    const state = { failed: [true, 0], shown: [true, 40], coming: [false, 0], chosen: [true, 0] };
    const asked = [];
    for (const [id, [complete, naturalWidth]] of Object.entries(state)) {
      const img = doc.getElementById(id), set = img.setAttribute.bind(img);
      Object.defineProperties(img, { complete: { value: complete }, naturalWidth: { value: naturalWidth } });
      img.setAttribute = (k, v) => { asked.push([id, k, v]); set(k, v); };
    }
    const put = vi.spyOn(doc.querySelector("picture"), "append");
    const win = makeWin();
    initPictures(doc, win);
    expect(asked).toEqual([]);
    win.dispatchEvent(new Event("online"));
    expect(asked).toEqual([["failed", "src", "/a.png"]]);
    expect(put.mock.calls).toEqual([[doc.getElementById("chosen")]]);
  });
});

describe("init", () => {
  it("is safe on an empty page", () => {
    const r = init(makeDoc(), makeWin({ matchMedia: media({}) }));
    expect(Object.keys(r).sort()).toEqual(
      ["cards", "countUp", "nav", "offscreen", "pictures", "slide", "spotlight", "terrain", "timeline"],
    );
    expect(typeof r.nav).toBe("function");
    expect(r.slide).toEqual([]);
    expect(r.countUp).toEqual([]);
    expect(r.offscreen).toEqual([]);
    expect(r.timeline).toBeNull();
    expect(r.spotlight).toEqual([]);
    expect(r.cards).toEqual([]);
  });

  it("wires every effect on a full page", () => {
    const doc = makeDoc(
      '<nav data-slide-group><a href="/" aria-current="page">h</a></nav>' +
            '<section data-hero></section><p data-countup>~40-50%</p><div data-timeline><div class="tl-item"></div></div>' +
      '<div class="spot"></div><div class="post-card"></div>',
    );
    const r = init(doc, makeWin({ matchMedia: media({ [FINE]: true }), IntersectionObserver: FakeIO }));
    expect(r.slide).toHaveLength(1);
    expect(r.countUp).toHaveLength(1);
    expect(r.offscreen).toHaveLength(1);
    expect(typeof r.timeline).toBe("function");
    expect(r.spotlight).toHaveLength(1);
    expect(r.cards).toHaveLength(1);
  });
});

describe("auto init on import", () => {
  const load = async () => {
    vi.resetModules();
    return import("../../blog/public/js/fx.js");
  };
  beforeEach(() => {
    document.body.innerHTML = '<div data-timeline></div>';
    document.documentElement.classList.remove("fx");
    window.__SITE_NO_AUTO_INIT__ = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.__SITE_NO_AUTO_INIT__ = true;
    document.documentElement.classList.remove("fx");
  });

  it("runs init(document, window) when the flag is not set", async () => {
    await load();
    expect(document.documentElement.classList.contains("fx")).toBe(true);
  });

  it("does nothing when the flag is set", async () => {
    window.__SITE_NO_AUTO_INIT__ = true;
    await load();
    expect(document.documentElement.classList.contains("fx")).toBe(false);
  });

  it("does nothing without a window", async () => {
    vi.stubGlobal("window", undefined);
    await expect(load()).resolves.toBeTruthy();
    vi.unstubAllGlobals();
    expect(document.documentElement.classList.contains("fx")).toBe(false);
  });

  it("does nothing without a document", async () => {
    vi.stubGlobal("document", undefined);
    await expect(load()).resolves.toBeTruthy();
    vi.unstubAllGlobals();
    expect(document.documentElement.classList.contains("fx")).toBe(false);
  });
});

describe("initTerrain", () => {
  class FakeMO {
    constructor(cb) { this.cb = cb; this.observed = []; FakeMO.last = this; }
    observe(node, opts) { this.observed.push([node, opts]); }
  }
  const html = '<div data-terrain-src="/js/terrain/hero.js"></div>';
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const setReady = (doc, v) => Object.defineProperty(doc, "readyState", { value: v, configurable: true });

  it("returns null without a terrain root", () => {
    expect(initTerrain(makeDoc(), makeWin())).toBeNull();
  });

  it("watches for the scene, not for the theme: the stills follow the sun (theme-init.js)", () => {
    const doc = makeDoc(html);
    setReady(doc, "loading");
    const r = initTerrain(doc, makeWin({ MutationObserver: FakeMO }), () => new Promise(() => {}));
    expect(r.root).toBe(doc.querySelector("[data-terrain-src]"));
    expect(FakeMO.last.observed).toEqual([[doc.documentElement, { attributes: true, attributeOldValue: true, attributeFilter: ["data-world"] }]]);
  });

  it.each([
    ["the scene was expected and does not come", { world: "static", worldReason: "software-gl", worldResting: "1" }, null, "1"],
    ["a live scene stops", { world: "static", worldReason: "slow-first-frame" }, "live", "1"],
    ["the scene was never expected", { world: "static", worldReason: "reduced-motion" }, null, undefined],
    ["the page is kept for the back button", { world: "static", worldReason: "resting" }, "live", undefined],
    ["the page is left", { world: "static", worldReason: "pagehide" }, "live", undefined],
    ["the scene comes up", { world: "live" }, null, undefined],
  ])("room for the scene's parts when %s", (_, state, oldValue, room) => {
    const doc = makeDoc(html + '<section id="experience"></section>'), note = vi.fn(), forget = vi.fn();
    setReady(doc, "loading");
    initTerrain(doc, makeWin({ MutationObserver: FakeMO, IntersectionObserver: FakeIO, localStorage: { setItem: note, removeItem: forget } }));
    Object.assign(doc.documentElement.dataset, state);
    FakeMO.last.cb([{ oldValue }]);
    expect(doc.documentElement.dataset.worldResting).toBe(room);
    expect(note).toHaveBeenCalledTimes(room ? 1 : 0);
    expect(forget).toHaveBeenCalledTimes(state.world === "live" ? 1 : 0);
  });

  it("loads the module with requestIdleCallback once the page is complete", async () => {
    const doc = makeDoc(html);
    setReady(doc, "complete");
    const start = vi.fn();
    const load = vi.fn(() => Promise.resolve({ start }));
    const ric = vi.fn((cb) => cb());
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: ric });
    const { root } = initTerrain(doc, win, load);
    await settle();
    expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 2000 });
    expect(load).toHaveBeenCalledWith("/js/terrain/hero.js");
    expect(start).toHaveBeenCalledWith(root, win, { rest: expect.any(Function), longTasks: expect.any(Function) });
  });

  it("waits for the load event while the page is loading, and falls back to setTimeout", async () => {
    const doc = makeDoc(html);
    setReady(doc, "loading");
    const start = vi.fn();
    const load = vi.fn(() => Promise.resolve({ start }));
    const setTimeoutFn = vi.fn((cb) => cb());
    const win = makeWin({ MutationObserver: FakeMO, setTimeout: setTimeoutFn });
    initTerrain(doc, win, load);
    expect(load).not.toHaveBeenCalled();
    win.dispatchEvent(new Event("load"));
    await settle();
    expect(setTimeoutFn).toHaveBeenCalledWith(expect.any(Function), 200);
    expect(start).toHaveBeenCalledTimes(1);
    win.dispatchEvent(new Event("load"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("marks the hero static when the loader rejects", async () => {
    const doc = makeDoc(html);
    setReady(doc, "complete");
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    const { root } = initTerrain(doc, win, () => Promise.reject(new Error("x")));
    await settle();
    expect(root.dataset.terrain).toBe("static");
    expect(root.dataset.terrainReason).toBe("error");
  });

  it("marks the hero static when start throws", async () => {
    const doc = makeDoc(html);
    setReady(doc, "complete");
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    const { root } = initTerrain(doc, win, () => Promise.resolve({ start: () => { throw new Error("y"); } }));
    await settle();
    expect(root.dataset.terrainReason).toBe("error");
  });

  it("tries again when the connection is back, once per failure and without the first frame", async () => {
    const doc = makeDoc(html), root_ = doc.documentElement.dataset;
    setReady(doc, "complete");
    const drop = vi.fn(), start = vi.fn()
      .mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")))
      .mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")))
      .mockImplementationOnce(async () => { root_.world = "live"; });
    const load = vi.fn(() => Promise.resolve({ start, drop }));
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    initTerrain(doc, win, load);
    await settle();
    for (const n of [1, 2]) {
      expect([root_.world, root_.worldReason]).toEqual(["static", "error"]);
      expect([start.mock.calls.length, drop.mock.calls.length]).toEqual([n, n]);
      win.dispatchEvent(new Event("online"));
      await settle();
    }
    expect(root_.world).toBe("live");
    win.dispatchEvent(new Event("online"));
    await settle();
    expect([start.mock.calls.length, drop.mock.calls.length]).toEqual([3, 2]);
  });

  it.each([["live", "error"], ["static", "reduced-motion"]])("leaves a page alone that is %s (%s) by the time the connection is back", async (world, worldReason) => {
    const doc = makeDoc(html);
    setReady(doc, "complete");
    const load = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    initTerrain(doc, win, load);
    await settle();
    Object.assign(doc.documentElement.dataset, { world, worldReason });
    win.dispatchEvent(new Event("online"));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps the frame of a scene that is live when its start fails late", async () => {
    const doc = makeDoc(html), drop = vi.fn();
    setReady(doc, "complete");
    const start = async () => { doc.documentElement.dataset.world = "live"; throw new Error("late"); };
    initTerrain(doc, makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() }), async () => ({ start, drop }));
    await settle();
    expect(drop).not.toHaveBeenCalled();
    expect(doc.documentElement.dataset.world).toBe("live");
  });

  it("lets go of the scene with its frame when the page is kept, and starts a new one when it is shown again", async () => {
    const doc = makeDoc(html);
    setReady(doc, "complete");
    const starts = [], drop = vi.fn();
    const load = vi.fn(async () => ({ start: async (...a) => { starts.push(a); return {}; }, drop }));
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    initTerrain(doc, win, load);
    await settle();
    expect(drop).not.toHaveBeenCalled();
    starts[0][2].rest();
    expect(starts[0][2].longTasks(() => {})).toBeNull();
    expect(drop).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(doc.documentElement.dataset.worldResting).toBe("1");
    win.dispatchEvent(new Event("pageshow"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(starts).toHaveLength(2);
    // once per return
    win.dispatchEvent(new Event("pageshow"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("runs the module in a hidden frame, and takes the frame away again", async () => {
    const doc = makeDoc();
    const start = () => {}, got = frameLoad(doc, "/js/world.js?v=1");
    const frame = doc.querySelector("iframe");
    expect(frame.style.display).toBe("none");
    expect(frame.srcdoc).toBe('<script>onerror = () => true</script><script type="module" src="/js/world.js?v=1"></script>');
    Object.defineProperty(frame, "contentWindow", { value: { startScene: start, onerror: () => true } });
    frame.dispatchEvent(new Event("load"));
    expect(frame.contentWindow.onerror).toBeNull();
    const m = await got;
    expect(m.start).toBe(start);
    m.drop();
    expect(doc.querySelector("iframe")).toBeNull();
  });

  it("gives the frame the page's import map, ahead of the module script", () => {
    const doc = makeDoc();
    const map = doc.createElement("script");
    map.type = "importmap";
    map.textContent = '{"imports":{"/js/a.js":"/js/a.js?v=1"}}';
    doc.head.append(map);
    frameLoad(doc, "/js/world.js?v=1");
    expect(doc.querySelector("iframe").srcdoc).toBe('<script>onerror = () => true</script><script type="importmap">{"imports":{"/js/a.js":"/js/a.js?v=1"}}</script><script type="module" src="/js/world.js?v=1"></script>');
  });

  it("uses a frame by default, and gives up when the module does not load", async () => {
    const doc = makeDoc(html.replace("/js/terrain/hero.js", "/missing/never.js"));
    setReady(doc, "complete");
    const win = makeWin({ MutationObserver: FakeMO, requestIdleCallback: (cb) => cb() });
    const { root } = initTerrain(doc, win);
    const frame = doc.querySelector("iframe");
    expect(frame.srcdoc).toContain("/missing/never.js");
    Object.defineProperty(frame, "contentWindow", { value: {} });
    frame.dispatchEvent(new Event("load"));
    expect(doc.querySelector("iframe")).toBeNull();
    await vi.waitFor(() => expect(root.dataset.terrain).toBe("static"));
    expect(root.dataset.terrainReason).toBe("error");
  });
});
