/* fx.js: visual effects for mitchelletzel.com (count-up, timeline, spotlight,
   floating nav, sliding highlights, hero
   pausing, post-to-article view transitions). Loaded as a separate ES module.
   Every effect is optional: without this file all content is visible and
   static. Pointer effects only run for fine pointers, motion effects only
   without prefers-reduced-motion. Work happens in requestAnimationFrame and
   only writes CSS custom properties or classes. Tested in web/test/fx.test.js. */

const $$ = (sel, ctx) => Array.from(ctx.querySelectorAll(sel));
const mq = (win, q) => !!(win.matchMedia && win.matchMedia(q).matches);
export const reducedMotion = (win) => mq(win, "(prefers-reduced-motion: reduce)");
export const finePointer = (win) => mq(win, "(hover: hover) and (pointer: fine)");
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- rAF-throttled callback ---------- */
export function rafThrottle(win, fn) {
  let queued = false;
  let lastArgs = [];
  return (...args) => {
    lastArgs = args;
    if (queued) return;
    queued = true;
    win.requestAnimationFrame(() => { queued = false; fn(...lastArgs); });
  };
}

/* ---------- count-up: animate only the numbers, end on the exact text ---------- */
// "~40-50% a month" -> pieces ["~", 40, "-", 50, "% a month"]
export function parseCount(text) {
  const src = String(text == null ? "" : text);
  const re = /\d[\d,]*(?:\.\d+)?/g;
  const parts = [];
  let last = 0, m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) parts.push(src.slice(last, m.index));
    const raw = m[0];
    const dot = raw.indexOf(".");
    parts.push({ value: Number(raw.replace(/,/g, "")), commas: raw.includes(","), decimals: dot === -1 ? 0 : raw.length - dot - 1 });
    last = m.index + raw.length;
  }
  if (last < src.length) parts.push(src.slice(last));
  return { src, parts };
}

export function formatNumber(n, commas, decimals) {
  const fixed = n.toFixed(decimals);
  if (!commas) return fixed;
  const [i, f] = fixed.split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f ? "." + f : "");
}

export function countText(parsed, t) {
  if (t >= 1) return parsed.src;
  const k = clamp(t, 0, 1);
  return parsed.parts.map((p) => (typeof p === "string" ? p : formatNumber(p.value * k, p.commas, p.decimals))).join("");
}

export const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

export function initCountUp(doc, win, duration = 1600) {
  const els = $$("[data-countup]", doc);
  if (!els.length || reducedMotion(win) || !("IntersectionObserver" in win)) return [];
  const runs = els.map((el) => {
    const parsed = parseCount(el.textContent.trim());
    const src = doc.createElement("span");
    src.className = "countup-src";
    src.textContent = parsed.src;
    const live = doc.createElement("span");
    live.className = "countup-live";
    live.setAttribute("aria-hidden", "true");
    live.textContent = countText(parsed, 0);
    el.textContent = "";
    el.append(src, live);
    el.classList.add("countup-armed");
    let started = false;
    const finish = () => { live.textContent = parsed.src; };
    const start = () => {
      if (started) return;
      started = true;
      const t0 = win.performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        live.textContent = countText(parsed, easeOutExpo(t));
        if (t < 1) win.requestAnimationFrame(step); else finish();
      };
      win.requestAnimationFrame(step);
    };
    return { el, parsed, live, start, finish };
  });
  const io = new win.IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const r = runs.find((x) => x.el === en.target);
      if (r) r.start();
      io.unobserve(en.target);
    });
  }, { threshold: 0.15 });
  runs.forEach((r) => io.observe(r.el));
  win.addEventListener("beforeprint", () => runs.forEach((r) => r.finish()));
  return runs;
}

/* ---------- pause decorative animation while off-screen ---------- */
export function initOffscreen(doc, win, selector = "[data-hero]") {
  const els = $$(selector, doc);
  if (!els.length || !("IntersectionObserver" in win)) return els;
  const io = new win.IntersectionObserver((entries) => {
    entries.forEach((en) => en.target.classList.toggle("is-offscreen", !en.isIntersecting));
  });
  els.forEach((el) => io.observe(el));
  return els;
}

/* ---------- experience timeline: line fills, nodes light up ---------- */
export function timelineProgress(top, height, viewport) {
  if (height <= 0) return 1;
  return clamp((viewport * 0.6 - top) / height, 0, 1);
}

export function initTimeline(doc, win) {
  const wrap = doc.querySelector("[data-timeline]");
  if (!wrap || reducedMotion(win)) return null;
  doc.documentElement.classList.add("fx");
  const items = $$(".tl-item", wrap);
  const update = () => {
    const vh = win.innerHeight;
    const r = wrap.getBoundingClientRect();
    wrap.style.setProperty("--tl-p", timelineProgress(r.top, r.height, vh).toFixed(4));
    items.forEach((it) => it.classList.toggle("is-lit", it.getBoundingClientRect().top < vh * 0.6));
  };
  const onScroll = rafThrottle(win, update);
  win.addEventListener("scroll", onScroll, { passive: true });
  win.addEventListener("resize", onScroll, { passive: true });
  win.addEventListener("beforeprint", () => doc.documentElement.classList.remove("fx"));
  update();
  return update;
}

/* ---------- spotlight cards: radial light follows the pointer ---------- */
export function initSpotlight(doc, win) {
  if (!finePointer(win)) return [];
  const cards = $$(".spot", doc);
  cards.forEach((card) => {
    const set = rafThrottle(win, (x, y) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", (x - r.left).toFixed(1) + "px");
      card.style.setProperty("--my", (y - r.top).toFixed(1) + "px");
    });
    card.addEventListener("pointermove", (e) => set(e.clientX, e.clientY), { passive: true });
  });
  return cards;
}

/* ---------- floating nav shrinks once the page scrolls ---------- */
export function initNavScroll(doc, win) {
  const root = doc.documentElement;
  const update = () => root.classList.toggle("is-scrolled", (win.scrollY || 0) > 12);
  win.addEventListener("scroll", rafThrottle(win, update), { passive: true });
  update();
  return update;
}

/* ---------- sliding highlight under nav links and category chips ---------- */
export function initSlideGroups(doc, win) {
  return $$("[data-slide-group]", doc).map((group) => {
    let ind = group.querySelector(".nav-indicator, .chip-indicator");
    if (!ind) {
      ind = doc.createElement("span");
      ind.className = "chip-indicator";
      ind.setAttribute("aria-hidden", "true");
      group.prepend(ind);
    }
    const links = $$("a", group);
    const current = () => links.find((a) => a.getAttribute("aria-current") === "page");
    let placed = false, at = null;
    const moveTo = (a) => {
      at = a;
      if (!a) { group.classList.remove("has-indicator"); return; }
      // first placement jumps into position instead of growing from zero
      if (!placed) ind.style.transition = "none";
      ind.style.setProperty("--ind-x", a.offsetLeft + "px");
      ind.style.setProperty("--ind-y", a.offsetTop + "px");
      ind.style.setProperty("--ind-w", a.offsetWidth + "px");
      ind.style.setProperty("--ind-h", a.offsetHeight + "px");
      group.classList.add("has-indicator");
      if (!placed) { void ind.offsetWidth; ind.style.transition = ""; placed = true; }
    };
    links.forEach((a) => {
      a.addEventListener("pointerenter", () => moveTo(a));
      a.addEventListener("focus", () => moveTo(a));
    });
    group.addEventListener("pointerleave", () => moveTo(current()));
    group.addEventListener("focusout", (e) => { if (!group.contains(e.relatedTarget)) moveTo(current()); });
    win.addEventListener("resize", rafThrottle(win, () => moveTo(current())), { passive: true });
    moveTo(current());
    // The links can still change size after this first look: Safari's engine
    // runs this script before the stylesheet is in, and the web font arrives
    // later in every browser. Measure again then, without gliding there.
    if (win.ResizeObserver) {
      const ro = new win.ResizeObserver(() => { placed = false; moveTo(at); });
      [group, ...links].forEach((el) => ro.observe(el));
    }
    return { group, ind, moveTo, current };
  });
}

/* ---------- post card -> article hero shared-element transition ---------- */
export function initCardTransitions(doc, win) {
  const cards = $$(".post-card, [data-vt-card]", doc);
  const clear = () => cards.forEach((c) => c.classList.remove("vt-source"));
  cards.forEach((card) => {
    card.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest('a[href^="/article/"]');
      if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button > 0) return;
      clear();
      card.classList.add("vt-source");
    });
  });
  win.addEventListener("pageshow", clear);
  return cards;
}

/* ---------- terrain: theme-matched static image, lazy live view ---------- */
// The work history keeps room for the scene's parts until the scene is up
// (theme-init.js and data-world-resting in site.css). When there is no scene
// after all, or it stops, that room goes as soon as it is all below the screen,
// where nothing the reader sees can move. This browser's next visit then starts
// without it, until a scene does come up.
export function dropRoom(doc, win) {
  const html = doc.documentElement, part = doc.getElementById("experience");
  remember(win, "1");
  html.dataset.worldResting = "1";
  const drop = () => { delete html.dataset.worldResting; };
  try {
    // the margin counts everything above the screen as seen
    const io = new win.IntersectionObserver((seen) => {
      if (seen[seen.length - 1].isIntersecting) return;
      io.disconnect();
      if (html.dataset.world === "static") drop();
    }, { rootMargin: "1000000px 0px 0px 0px" });
    io.observe(part);
  } catch (e) {
    // no section, no observer
    drop();
  }
}
const remember = (win, none) => {
  try { none ? win.localStorage.setItem("terrain-none", none) : win.localStorage.removeItem("terrain-none"); } catch (e) { /* storage blocked */ }
};

// The scene's modules run in a hidden frame. A page the browser keeps for the
// back button then lets go of all of them with the frame, compiled code
// included; a module the page itself imports stays for as long as the page.
export function frameLoad(doc, src) {
  return new Promise((ok, no) => {
    const frame = doc.createElement("iframe"), script = doc.createElement("script");
    script.type = "module";
    script.src = src;
    frame.style.display = "none";
    frame.title = "Terrain scene";
    // a script that does not load or parse is answered below, as a failed
    // import() would be; from then on the scene's errors are errors again
    // the frame is a document of its own and needs the page's import map, which
    // gives each module its hashed URL; it must come before the module script
    const map = doc.querySelector('script[type="importmap"]');
    frame.srcdoc = "<script>onerror = () => true</script>" + (map ? map.outerHTML : "") + script.outerHTML;
    const drop = () => frame.remove();
    frame.addEventListener("load", () => {
      const { contentWindow: w } = frame, start = w.startScene;
      w.onerror = null;
      if (start) return ok({ start, drop });
      drop();
      no(new Error("the scene did not load"));
    }, { once: true });
    doc.body.append(frame);
  });
}

// The page keeps its last long tasks, and each would keep the frame it was read
// in: read them here and pass on numbers, [start, length] in ms
export function longTasks(win, seen) {
  const PO = win.PerformanceObserver;
  if (!PO || !(PO.supportedEntryTypes || []).includes("longtask")) return null;
  const po = new PO((l) => seen(l.getEntries().map((e) => [e.startTime, e.duration])));
  po.observe({ type: "longtask" });
  return po;
}

// startOnShow: while the scene is away the page keeps its height (CSS), so the
// reader comes back to the same line; again() starts a scene once it is shown
export function startOnShow(root, win, again) {
  const html = root.ownerDocument.documentElement;
  const over = () => { delete html.dataset.worldResting; };
  html.dataset.worldResting = "1";
  win.addEventListener("pageshow", () => again().then((w) => { if (!w) over(); }, () => {
    over();
    for (const el of [root, html]) Object.assign(el.dataset, { world: "static", worldReason: "error" });
  }), { once: true });
}

// initTerrain loads the WebGL module only on pages with a terrain hero, after
// load and when the browser is idle, so it never competes with first paint.
export function initTerrain(doc, win, load = (src) => frameLoad(doc, src)) {
  const root = doc.querySelector("[data-terrain-src]");
  if (!root) return null;
  const mo = new win.MutationObserver((marks) => {
    const { world, worldReason, worldResting } = doc.documentElement.dataset;
    if (world === "live") remember(win);
    // the other two reasons mean that the page is being left
    else if (world === "static" && worldReason !== "resting" && worldReason !== "pagehide" && (worldResting || marks.some((m) => m.oldValue === "live"))) dropRoom(doc, win);
  });
  mo.observe(doc.documentElement, { attributes: true, attributeOldValue: true, attributeFilter: ["data-world"] });
  // any failure before the world is live (module load, a thrown init step, a
  // bad asset) leaves the static still on screen: say so on <html> as well,
  // which is what the CSS reads
  // a function of its own: what waits for the page to be shown again must not
  // hold on to m, the scene that is gone
  const rest = () => startOnShow(root, win, run);
  const watch = (seen) => longTasks(win, seen);
  const { dataset } = doc.documentElement;
  const run = () => load(root.dataset.terrainSrc).then((m) => Promise.resolve(m.start(root, win, {
    rest: () => {
      m.drop();
      rest();
    },
    longTasks: watch,
  })).catch((e) => {
    // a scene that never came up leaves no frame behind
    if (dataset.world !== "live") m.drop();
    throw e;
  }));
  const go = () => run().catch(() => {
    root.dataset.terrain = "static";
    root.dataset.terrainReason = "error";
    if (dataset.world === "live") return;
    dataset.world = "static";
    dataset.worldReason = "error";
    // what failed may have been the connection: once it is back, try again,
    // unless the page has got its scene another way or decided against it
    win.addEventListener("online", () => { if (dataset.world === "static" && dataset.worldReason === "error") go(); }, { once: true });
  });
  const idle = () => (win.requestIdleCallback ? win.requestIdleCallback(go, { timeout: 2000 }) : win.setTimeout(go, 200));
  if (doc.readyState === "complete") idle();
  else win.addEventListener("load", idle, { once: true });
  return { root, observer: mo };
}

/* ---------- pictures: ask again when the connection is back ---------- */
// A browser does not ask again for a picture that failed: it stays broken until
// the page is loaded anew.
export function initPictures(doc, win) {
  const again = () => doc.querySelectorAll("img").forEach((img) => {
    if (!img.complete || img.naturalWidth) return;
    const src = img.getAttribute("src");
    // in a <picture> an image can do without an address of its own; put in
    // place again, it chooses one anew
    if (src === null) img.parentNode.append(img);
    else img.setAttribute("src", src);
  });
  win.addEventListener("online", again);
  return again;
}

/* ---------- boot ---------- */
// guard runs one effect; an effect that throws is skipped (and named in
// <html data-init-error>), so the others, and the terrain, still run
export function guard(doc, name, fn) {
  try {
    return fn();
  } catch (e) {
    const el = doc.documentElement;
    el.dataset.initError = el.dataset.initError ? el.dataset.initError + " " + name : name;
    return null;
  }
}

export function init(doc, win) {
  const g = (name, fn) => guard(doc, name, fn);
  return {
    nav: g("nav", () => initNavScroll(doc, win)),
    slide: g("slide", () => initSlideGroups(doc, win)),
    countUp: g("count-up", () => initCountUp(doc, win)),
    offscreen: g("offscreen", () => initOffscreen(doc, win)),
    timeline: g("timeline", () => initTimeline(doc, win)),
    spotlight: g("spotlight", () => initSpotlight(doc, win)),
    cards: g("cards", () => initCardTransitions(doc, win)),
    terrain: g("terrain", () => initTerrain(doc, win)),
    pictures: g("pictures", () => initPictures(doc, win)),
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__SITE_NO_AUTO_INIT__) {
  init(document, window);
}
