/* site.js: small, dependency-free enhancements for mitchelletzel.com.
   Loaded as an ES module (deferred). Every feature is optional: the pages
   work without this file. Each feature is an exported function so it can be
   unit tested (blog/web/test). init() wires them up on page load. */

const $ = (sel, ctx) => ctx.querySelector(sel);
const $$ = (sel, ctx) => Array.from(ctx.querySelectorAll(sel));
const prefersReducedMotion = (win) => !!(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);

/* ---------- theme ---------- */
export function currentTheme(doc) {
  return doc.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

// circle radius that covers the viewport from (x, y)
export function revealRadius(x, y, w, h) {
  return Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
}

function applyTheme(doc, win, theme) {
  doc.documentElement.setAttribute("data-theme", theme);
  try { win.localStorage.setItem("theme", theme); } catch (e) { /* storage blocked */ }
  const toggle = $("[data-theme-toggle]", doc);
  if (toggle) toggle.setAttribute("aria-label", "Switch to " + (theme === "dark" ? "light" : "dark") + " theme");
}

export function setTheme(doc, win, theme, origin) {
  const apply = () => applyTheme(doc, win, theme);
  if (!doc.startViewTransition || prefersReducedMotion(win)) return apply();
  const root = doc.documentElement;
  const circle = !!(origin && typeof root.animate === "function");
  if (circle) root.classList.add("theme-vt");
  let t;
  try {
    t = doc.startViewTransition(apply);
  } catch (e) {
    root.classList.remove("theme-vt");
    return apply();
  }
  // A skipped or aborted transition (hidden tab, rapid toggles) rejects these
  // promises; the theme is applied either way, so the rejection is expected.
  [t && t.ready, t && t.finished, t && t.updateCallbackDone].forEach((p) => {
    if (p && typeof p.catch === "function") p.catch(() => {});
  });
  if (!circle || !t) return;
  const done = () => root.classList.remove("theme-vt");
  if (t.finished && typeof t.finished.then === "function") t.finished.then(done, done);
  if (t.ready && typeof t.ready.then === "function") {
    t.ready.then(() => {
      const r = revealRadius(origin.x, origin.y, win.innerWidth, win.innerHeight);
      root.animate(
        { clipPath: ["circle(0px at " + origin.x + "px " + origin.y + "px)", "circle(" + r + "px at " + origin.x + "px " + origin.y + "px)"] },
        { duration: 560, easing: "cubic-bezier(0.16, 1, 0.3, 1)", pseudoElement: "::view-transition-new(root)" }
      );
    }, () => {});
  }
}

export function toggleTheme(doc, win, origin) {
  setTheme(doc, win, currentTheme(doc) === "dark" ? "light" : "dark", origin);
}

// center of an element, the origin of the circular theme reveal
export function centerOf(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return undefined;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}

export function initTheme(doc, win) {
  const toggle = $("[data-theme-toggle]", doc);
  if (!toggle) return null;
  const next = currentTheme(doc) === "dark" ? "light" : "dark";
  toggle.setAttribute("aria-label", "Switch to " + next + " theme");
  toggle.addEventListener("click", () => toggleTheme(doc, win, centerOf(toggle)));
  // a page the browser kept for the back button missed a change made since
  win.addEventListener("pageshow", (e) => {
    let saved = null;
    try { saved = e.persisted && win.localStorage.getItem("theme"); } catch (err) { /* storage blocked */ }
    if ((saved === "light" || saved === "dark") && saved !== currentTheme(doc)) applyTheme(doc, win, saved);
  });
  return toggle;
}

/* ---------- mobile menu (a <details>): close on link, Escape, outside tap ---------- */
export function initMenu(doc) {
  const menu = $(".mobile-menu", doc);
  if (!menu) return null;
  menu.addEventListener("click", (e) => { if (e.target.closest("a")) menu.open = false; });
  doc.addEventListener("click", (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.open) { menu.open = false; $("summary", menu).focus(); }
  });
  return menu;
}

/* ---------- scroll reveal ---------- */
export function initReveal(doc, win) {
  const items = $$(".reveal", doc);
  if (!items.length) return items;
  const showAll = () => items.forEach((el) => el.classList.add("is-visible"));
  if (prefersReducedMotion(win) || !("IntersectionObserver" in win)) {
    showAll();
  } else {
    const io = new win.IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) { en.target.classList.add("is-visible"); io.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.04 });
    items.forEach((el) => io.observe(el));
    // armed here, not by theme-init.js, and only once the observer is watching,
    // so the content stays visible when this module never runs or fails first
    doc.documentElement.classList.add("reveal-armed");
  }
  win.addEventListener("beforeprint", showAll);
  return items;
}

/* ---------- article: reading progress ---------- */
export function progressValue(top, height, viewport) {
  const total = height - viewport * 0.6;
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, -top / total));
}

export function initProgress(doc, win) {
  const body = $("#article-body", doc);
  const bar = $("[data-progress]", doc);
  if (!body || !bar) return null;
  let ticking = false;
  const update = () => {
    const r = body.getBoundingClientRect();
    bar.style.transform = "scaleX(" + progressValue(r.top, r.height, win.innerHeight).toFixed(4) + ")";
    ticking = false;
  };
  win.addEventListener("scroll", () => {
    if (!ticking) { ticking = true; win.requestAnimationFrame(update); }
  }, { passive: true });
  win.addEventListener("resize", update);
  update();
  return update;
}

/* ---------- article: table of contents ---------- */
export function slugify(text) {
  return (text || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
}

export function initToc(doc, win) {
  const body = $("#article-body", doc);
  const toc = $("[data-toc]", doc);
  if (!body || !toc) return [];
  let heads = $$("h2, h3", body);
  if (heads.length < 3) heads = $$("h2, h3, h4", body);
  if (heads.length < 3) return [];
  const list = $("ol", toc);
  const used = {};
  const top = heads[0].tagName;
  const links = heads.map((h) => {
    if (!h.id) {
      const base = slugify(h.textContent);
      let id = base, n = 2;
      while (used[id] || doc.getElementById(id)) id = base + "-" + n++;
      h.id = id;
    }
    used[h.id] = true;
    const li = doc.createElement("li");
    if (h.tagName > top) li.className = "toc-sub";
    const a = doc.createElement("a");
    a.href = "#" + h.id;
    a.textContent = (h.textContent || "").replace(/\s+/g, " ").trim().replace(/:$/, "");
    li.appendChild(a);
    list.appendChild(li);
    return a;
  });
  toc.hidden = false;
  if ("IntersectionObserver" in win) {
    let active = null;
    const spy = new win.IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        const link = links.find((l) => l.getAttribute("href") === "#" + en.target.id);
        if (link && link !== active) {
          if (active) active.classList.remove("is-active");
          link.classList.add("is-active");
          active = link;
        }
      });
    }, { rootMargin: "-15% 0px -70% 0px" });
    heads.forEach((h) => spy.observe(h));
  }
  return links;
}

/* ---------- article: copy buttons on code blocks ---------- */
export function copyText(doc, win, text) {
  if (win.navigator.clipboard && win.isSecureContext) {
    return win.navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(doc, text));
  }
  return Promise.resolve(legacyCopy(doc, text));
}

function legacyCopy(doc, text) {
  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.className = "visually-hidden";
  doc.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = doc.execCommand("copy"); } catch (e) { ok = false; }
  doc.body.removeChild(ta);
  return ok;
}

export function initCopy(doc, win) {
  const body = $("#article-body", doc);
  if (!body) return [];
  return $$("pre", body).map((pre) => {
    // The stored markup starts code with a newline after <pre><code>; drop it.
    const first = pre.firstElementChild && pre.firstElementChild.firstChild;
    if (first && first.nodeType === 3) first.nodeValue = first.nodeValue.replace(/^\n+/, "");
    const wrap = doc.createElement("div");
    wrap.className = "code-block";
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    pre.setAttribute("tabindex", "0");
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "copy-btn";
    btn.textContent = "Copy";
    btn.setAttribute("aria-label", "Copy code to clipboard");
    // the button's own label covers its text, so a screen reader is told here
    const said = doc.createElement("span");
    said.className = "visually-hidden";
    said.setAttribute("role", "status");
    btn.addEventListener("click", () => {
      const text = (pre.textContent || "").replace(/^\n+|\n+$/g, "");
      return copyText(doc, win, text).then((ok) => {
        if (!ok) return;
        btn.textContent = said.textContent = "Copied";
        btn.classList.add("is-done");
        win.setTimeout(() => { btn.textContent = "Copy"; said.textContent = ""; btn.classList.remove("is-done"); }, 1600);
      });
    });
    wrap.append(btn, said);
    return btn;
  });
}

/* ---------- article: sliders (scroll-snap track plus buttons) ---------- */
export function initSliders(doc, win) {
  const body = $("#article-body", doc);
  if (!body) return [];
  const reduce = prefersReducedMotion(win);
  return $$(".slider", body).map((slider, si) => {
    const track = $(".slider__slides", slider);
    const slides = track ? $$(".slider__slide", track) : [];
    if (slides.length < 2) return null;
    track.setAttribute("tabindex", "0");
    track.setAttribute("role", "region");
    track.setAttribute("aria-label", "Slides " + (si + 1));
    const ctl = doc.createElement("div");
    ctl.className = "slider-controls";
    ctl.innerHTML = '<button type="button" aria-label="Previous slide">&#8592;</button><span aria-live="polite"></span><button type="button" aria-label="Next slide">&#8594;</button>';
    const [prev, label, next] = ctl.children;
    slider.appendChild(ctl);
    const index = () => Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    const paint = () => {
      const i = index();
      label.textContent = (i + 1) + " / " + slides.length;
      prev.disabled = i <= 0;
      next.disabled = i >= slides.length - 1;
    };
    const go = (d) => {
      const left = (index() + d) * track.clientWidth;
      if (track.scrollTo) track.scrollTo({ left, behavior: reduce ? "auto" : "smooth" });
      else track.scrollLeft = left;
      paint();
    };
    prev.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
    // the article tells readers to click or touch a slide to see the next one
    track.addEventListener("click", () => go(1));
    track.addEventListener("scroll", () => win.requestAnimationFrame(paint), { passive: true });
    paint();
    return { prev, next, label, paint };
  }).filter(Boolean);
}

/* ---------- contact form: the red border, for screen readers ---------- */
// The styles mark a wrong field with :user-invalid, which only the eye gets.
// aria-invalid says the same, from the same moments on.
export function initForm(doc) {
  const form = $("#contactForm", doc);
  if (!form) return null;
  const mark = (e) => {
    if (e.target.validity.valid) e.target.removeAttribute("aria-invalid");
    else e.target.setAttribute("aria-invalid", "true");
  };
  form.addEventListener("change", mark);
  form.addEventListener("input", (e) => { if (e.target.hasAttribute("aria-invalid")) mark(e); });
  // a try to send names every wrong field; the event does not bubble
  form.addEventListener("invalid", mark, true);
  return form;
}

/* ---------- command palette (button, Cmd/Ctrl+K) ---------- */
export const PALETTE_ITEMS = [
  { group: "Pages", title: "Home", hint: "/", href: "/", icon: "page" },
  { group: "Pages", title: "Résumé: experience", hint: "/#experience", href: "/#experience", icon: "page" },
  { group: "Pages", title: "Posts", hint: "/posts", href: "/posts", icon: "page" },
  { group: "Pages", title: "Contact", hint: "/contact", href: "/contact", icon: "page" },
  { group: "Links", title: "Download résumé (PDF)", hint: "PDF", href: "https://files.mitchelletzel.com/Mitchell-Etzel's-Resume.pdf", icon: "link", external: true },
  { group: "Links", title: "GitHub", hint: "github.com/etzelm", href: "https://github.com/etzelm", icon: "link", external: true },
  { group: "Links", title: "LinkedIn", hint: "linkedin.com/in/etzelm", href: "https://www.linkedin.com/in/etzelm/", icon: "link", external: true },
  { group: "Actions", title: "Toggle light / dark theme", hint: "theme", action: "theme", icon: "action" },
];

const ICONS = {
  page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
  post: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 19.5V5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M8 7h6"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>',
  action: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/></svg>',
};

// lower case without accents, so "resume" finds "Résumé"
const plain = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

// Every word of the query must appear in the title, hint or group.
export function matches(item, query) {
  const q = plain(query);
  if (!q) return true;
  const hay = plain(item.title + " " + (item.hint || "") + " " + item.group);
  return q.split(/\s+/).every((w) => hay.includes(w));
}

// The posts and résumé parts whose text has a word starting with each word of
// the query. One letter would find nearly all of them.
export function inText(entries, query) {
  const q = plain(query);
  if (q.length < 2) return [];
  return entries.filter((e) => q.split(/\s+/).every((w) => (" " + plain(e.words)).includes(" " + w))).map((e) => ({
    group: "In the text", title: e.title, hint: e.href, href: e.href, icon: e.href.startsWith("/article/") ? "post" : "page",
  }));
}

export function escapeHTML(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// Reads post links out of the /posts page HTML.
export function parsePosts(html, win) {
  if (!html) return [];
  const d = new win.DOMParser().parseFromString(html, "text/html");
  return $$(".post-title a", d).map((a) => ({
    group: "Posts", title: a.textContent.trim(), hint: a.getAttribute("href"), href: a.getAttribute("href"), icon: "post",
  }));
}

export function initPalette(doc, win) {
  const dialog = $("#palette", doc);
  if (!dialog || typeof dialog.showModal !== "function") return null;
  const input = $(".palette-input", dialog);
  const listEl = $(".palette-list", dialog);
  const isMac = /Mac|iPhone|iPad/.test(win.navigator.platform || win.navigator.userAgent || "");
  $$("[data-kbd]", doc).forEach((k) => { k.textContent = isMac ? "\u2318K" : "Ctrl K"; });

  let posts = [];
  let postsRequested = false;
  let texts = [];
  let textsRequested = false;
  let items = [];
  let selected = 0;

  const render = () => {
    items = PALETTE_ITEMS.concat(posts).filter((it) => matches(it, input.value));
    items = items.concat(inText(texts, input.value).filter((t) => !items.some((it) => it.href === t.href)));
    if (selected >= items.length) selected = Math.max(0, items.length - 1);
    if (!items.length) {
      listEl.innerHTML = '<li class="palette-empty">No results for "' + escapeHTML(input.value) + '"</li>';
      input.removeAttribute("aria-activedescendant");
      return;
    }
    let html = "", group = "";
    items.forEach((it, i) => {
      if (it.group !== group) { group = it.group; html += '<li class="palette-group label" role="presentation">' + escapeHTML(group) + "</li>"; }
      html += '<li class="palette-item" role="option" id="pi-' + i + '" data-i="' + i + '" aria-selected="' + (i === selected) + '">' +
        ICONS[it.icon] + "<span>" + escapeHTML(it.title) + '</span><span class="palette-hint">' + escapeHTML(it.hint || "") + "</span></li>";
    });
    listEl.innerHTML = html;
    input.setAttribute("aria-activedescendant", "pi-" + selected);
  };
  const move = (d) => {
    if (!items.length) return;
    selected = (selected + d + items.length) % items.length;
    $$(".palette-item", listEl).forEach((el) => el.setAttribute("aria-selected", String(Number(el.getAttribute("data-i")) === selected)));
    input.setAttribute("aria-activedescendant", "pi-" + selected);
    const el = doc.getElementById("pi-" + selected);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  };
  const loadPosts = () => {
    if (postsRequested || !win.fetch) return Promise.resolve(posts);
    postsRequested = true;
    return win.fetch("/posts", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((html) => { posts = parsePosts(html, win); if (dialog.open) render(); return posts; })
      .catch(() => posts);
  };
  // asked for at the first letter: most visits never search
  const loadTexts = () => {
    if (textsRequested || !win.fetch) return Promise.resolve(texts);
    textsRequested = true;
    return win.fetch("/search.json", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : {}))
      .then((j) => { texts = j.entries || []; if (dialog.open) render(); return texts; })
      .catch(() => texts);
  };
  const choose = (i) => {
    const it = items[i];
    if (!it) return;
    dialog.close();
    if (it.action === "theme") toggleTheme(doc, win);
    else if (it.external) win.open(it.href, "_blank", "noopener");
    else win.location.assign(it.href);
  };
  const open = () => {
    if (dialog.open) return;
    input.value = "";
    selected = 0;
    render();
    dialog.showModal();
    input.focus();
    loadPosts();
  };

  $$("[data-palette-open]", doc).forEach((b) => b.addEventListener("click", open));
  doc.addEventListener("keydown", (e) => {
    if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (dialog.open) dialog.close(); else open();
    }
  });
  input.addEventListener("input", () => { selected = 0; render(); loadTexts(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); choose(selected); }
  });
  listEl.addEventListener("click", (e) => {
    const li = e.target.closest(".palette-item");
    if (li) choose(Number(li.getAttribute("data-i")));
  });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  return { open, render, move, choose, loadPosts, loadTexts, items: () => items, selected: () => selected };
}

/* ---------- boot ---------- */
// guard runs one feature; a feature that throws is skipped (and named in
// <html data-init-error>), so the others still run and the page stays usable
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
    theme: g("theme", () => initTheme(doc, win)),
    menu: g("menu", () => initMenu(doc)),
    reveal: g("reveal", () => initReveal(doc, win)),
    progress: g("progress", () => initProgress(doc, win)),
    toc: g("toc", () => initToc(doc, win)),
    copy: g("copy", () => initCopy(doc, win)),
    sliders: g("sliders", () => initSliders(doc, win)),
    form: g("form", () => initForm(doc)),
    palette: g("palette", () => initPalette(doc, win)),
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__SITE_NO_AUTO_INIT__) {
  init(document, window);
}
