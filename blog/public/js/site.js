/* site.js: small, dependency-free enhancements for mitchelletzel.com.
   Every feature is optional: the pages work without this file. */
(function () {
  "use strict";
  var doc = document, root = doc.documentElement;
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function $(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }

  /* ---------- theme toggle ---------- */
  var toggle = $("[data-theme-toggle]");
  function currentTheme() { return root.getAttribute("data-theme") === "light" ? "light" : "dark"; }
  function syncToggle() {
    if (!toggle) return;
    var next = currentTheme() === "dark" ? "light" : "dark";
    toggle.setAttribute("aria-label", "Switch to " + next + " theme");
  }
  function setTheme(t) {
    var apply = function () {
      root.setAttribute("data-theme", t);
      try { localStorage.setItem("theme", t); } catch (e) {}
      syncToggle();
    };
    if (doc.startViewTransition && !reduceMotion) doc.startViewTransition(apply); else apply();
  }
  function flipTheme() { setTheme(currentTheme() === "dark" ? "light" : "dark"); }
  if (toggle) { syncToggle(); toggle.addEventListener("click", flipTheme); }

  /* ---------- mobile menu (details): close on link, Escape, outside click ---------- */
  var menu = $(".mobile-menu");
  if (menu) {
    menu.addEventListener("click", function (e) { if (e.target.closest("a")) menu.open = false; });
    doc.addEventListener("click", function (e) { if (menu.open && !menu.contains(e.target)) menu.open = false; });
    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.open) { menu.open = false; $("summary", menu).focus(); }
    });
  }

  /* ---------- scroll reveal ---------- */
  var reveals = $$(".reveal");
  if (reveals.length) {
    if (reduceMotion || !("IntersectionObserver" in window)) {
      reveals.forEach(function (el) { el.classList.add("is-visible"); });
    } else {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add("is-visible"); io.unobserve(en.target); }
        });
      }, { rootMargin: "0px 0px -6% 0px", threshold: 0.04 });
      reveals.forEach(function (el) { io.observe(el); });
    }
    window.addEventListener("beforeprint", function () { reveals.forEach(function (el) { el.classList.add("is-visible"); }); });
  }

  /* ---------- article: progress, TOC, copy buttons, slider ---------- */
  var body = $("#article-body");
  if (body) {
    var bar = $("[data-progress]");
    if (bar) {
      var ticking = false;
      var update = function () {
        var r = body.getBoundingClientRect();
        var total = r.height - window.innerHeight * 0.6;
        var p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 1;
        bar.style.transform = "scaleX(" + p.toFixed(4) + ")";
        ticking = false;
      };
      window.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
      window.addEventListener("resize", update);
      update();
    }

    // Table of contents from the article's own headings.
    var toc = $("[data-toc]");
    var heads = $$("h2, h3", body);
    if (heads.length < 3) heads = $$("h2, h3, h4", body);
    if (toc && heads.length >= 3) {
      var list = $("ol", toc), used = {};
      var top = heads[0].tagName;
      heads.forEach(function (h) {
        if (!h.id) {
          var base = (h.textContent || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
          var id = base, n = 2;
          while (used[id] || doc.getElementById(id)) id = base + "-" + n++;
          h.id = id;
        }
        used[h.id] = true;
        var li = doc.createElement("li");
        if (h.tagName !== top && h.tagName > top) li.className = "toc-sub";
        var a = doc.createElement("a");
        a.href = "#" + h.id;
        a.textContent = (h.textContent || "").replace(/\s+/g, " ").trim().replace(/:$/, "");
        li.appendChild(a);
        list.appendChild(li);
      });
      toc.hidden = false;
      if ("IntersectionObserver" in window) {
        var links = $$("a", toc), active = null;
        var spy = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            if (!en.isIntersecting) return;
            var link = links.filter(function (l) { return l.getAttribute("href") === "#" + en.target.id; })[0];
            if (link && link !== active) {
              if (active) active.classList.remove("is-active");
              link.classList.add("is-active");
              active = link;
            }
          });
        }, { rootMargin: "-15% 0px -70% 0px" });
        heads.forEach(function (h) { spy.observe(h); });
      }
    }

    // Copy buttons on code blocks.
    $$("pre", body).forEach(function (pre) {
      // The stored markup starts code with a newline after <pre><code>; drop it.
      var first = pre.firstElementChild && pre.firstElementChild.firstChild;
      if (first && first.nodeType === 3) first.nodeValue = first.nodeValue.replace(/^\n+/, "");
      var wrap = doc.createElement("div");
      wrap.className = "code-block";
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);
      pre.setAttribute("tabindex", "0");
      var btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "Copy";
      btn.setAttribute("aria-label", "Copy code to clipboard");
      var done = function () {
        btn.textContent = "Copied";
        btn.classList.add("is-done");
        setTimeout(function () { btn.textContent = "Copy"; btn.classList.remove("is-done"); }, 1600);
      };
      // Clipboard API needs a secure context; fall back to execCommand on plain http.
      var fallback = function (text) {
        var ta = doc.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        doc.body.appendChild(ta);
        ta.select();
        try { if (doc.execCommand("copy")) done(); } catch (e) {}
        doc.body.removeChild(ta);
        btn.focus();
      };
      btn.addEventListener("click", function () {
        var text = pre.innerText.replace(/^\n+|\n+$/g, "");
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { fallback(text); });
        else fallback(text);
      });
      wrap.appendChild(btn);
    });

    // Sliders (awsEMR): scroll-snap track plus previous/next buttons.
    $$(".slider", body).forEach(function (slider, si) {
      var track = $(".slider__slides", slider);
      var slides = track ? $$(".slider__slide", track) : [];
      if (slides.length < 2) return;
      track.setAttribute("tabindex", "0");
      track.setAttribute("role", "region");
      track.setAttribute("aria-label", "Slides " + (si + 1));
      var ctl = doc.createElement("div");
      ctl.className = "slider-controls";
      ctl.innerHTML = '<button type="button" aria-label="Previous slide">&#8592;</button><span aria-live="polite"></span><button type="button" aria-label="Next slide">&#8594;</button>';
      var prev = ctl.children[0], label = ctl.children[1], next = ctl.children[2];
      slider.appendChild(ctl);
      var index = function () { return Math.round(track.scrollLeft / Math.max(1, track.clientWidth)); };
      var paint = function () {
        var i = index();
        label.textContent = (i + 1) + " / " + slides.length;
        prev.disabled = i <= 0;
        next.disabled = i >= slides.length - 1;
      };
      var go = function (d) { track.scrollTo({ left: (index() + d) * track.clientWidth, behavior: reduceMotion ? "auto" : "smooth" }); };
      prev.addEventListener("click", function () { go(-1); });
      next.addEventListener("click", function () { go(1); });
      track.addEventListener("scroll", function () { requestAnimationFrame(paint); }, { passive: true });
      paint();
    });
  }

  /* ---------- command palette (Cmd/Ctrl+K) ---------- */
  var dialog = $("#palette");
  if (!dialog || typeof dialog.showModal !== "function") return;
  var input = $(".palette-input", dialog), listEl = $(".palette-list", dialog);
  var isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $$("[data-kbd]").forEach(function (k) { k.textContent = isMac ? "\u2318K" : "Ctrl K"; });

  var icons = {
    page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
    post: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 19.5V5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M8 7h6"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>',
    action: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/></svg>'
  };
  var base = [
    { group: "Pages", title: "Résumé", hint: "/", href: "/", icon: "page" },
    { group: "Pages", title: "Experience", hint: "/#experience", href: "/#experience", icon: "page" },
    { group: "Pages", title: "Posts", hint: "/posts", href: "/posts", icon: "page" },
    { group: "Pages", title: "Realtor demo", hint: "/realtor", href: "/realtor", icon: "page" },
    { group: "Pages", title: "Contact", hint: "/contact", href: "/contact", icon: "page" },
    { group: "Links", title: "Download résumé (PDF)", hint: "PDF", href: "https://files.mitchelletzel.com/Mitchell-Etzel's-Resume.pdf", icon: "link", external: true },
    { group: "Links", title: "GitHub", hint: "github.com/etzelm", href: "https://github.com/etzelm", icon: "link", external: true },
    { group: "Links", title: "LinkedIn", hint: "linkedin.com/in/etzelm", href: "https://www.linkedin.com/in/etzelm/", icon: "link", external: true },
    { group: "Actions", title: "Toggle light / dark theme", hint: "theme", run: flipTheme, icon: "action" }
  ];
  var posts = [], postsLoaded = false, items = [], selected = 0;

  function loadPosts() {
    if (postsLoaded) return;
    postsLoaded = true;
    fetch("/posts", { credentials: "same-origin" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (html) {
      if (!html) return;
      var d = new DOMParser().parseFromString(html, "text/html");
      posts = $$(".post-title a", d).map(function (a) {
        return { group: "Posts", title: a.textContent.trim(), hint: a.getAttribute("href"), href: a.getAttribute("href"), icon: "post" };
      });
      render();
    }).catch(function () {});
  }
  // Every word of the query must appear in the title, hint or group.
  function score(item, q) {
    if (!q) return 1;
    var t = (item.title + " " + (item.hint || "") + " " + item.group).toLowerCase();
    return q.split(/\s+/).every(function (w) { return t.indexOf(w) !== -1; }) ? 1 : 0;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function render() {
    var q = input.value.trim().toLowerCase();
    items = base.concat(posts).filter(function (it) { return score(it, q) > 0; });
    if (selected >= items.length) selected = Math.max(0, items.length - 1);
    if (!items.length) { listEl.innerHTML = '<li class="palette-empty">No results for "' + esc(input.value) + '"</li>'; input.removeAttribute("aria-activedescendant"); return; }
    var html = "", group = "";
    items.forEach(function (it, i) {
      if (it.group !== group) { group = it.group; html += '<li class="palette-group label" role="presentation">' + esc(group) + "</li>"; }
      html += '<li class="palette-item" role="option" id="pi-' + i + '" data-i="' + i + '" aria-selected="' + (i === selected) + '">' + icons[it.icon] + "<span>" + esc(it.title) + '</span><span class="palette-hint">' + esc(it.hint || "") + "</span></li>";
    });
    listEl.innerHTML = html;
    input.setAttribute("aria-activedescendant", "pi-" + selected);
  }
  function move(d) {
    if (!items.length) return;
    selected = (selected + d + items.length) % items.length;
    $$(".palette-item", listEl).forEach(function (el) { el.setAttribute("aria-selected", String(Number(el.getAttribute("data-i")) === selected)); });
    input.setAttribute("aria-activedescendant", "pi-" + selected);
    var el = doc.getElementById("pi-" + selected);
    if (el) el.scrollIntoView({ block: "nearest" });
  }
  function choose(i) {
    var it = items[i];
    if (!it) return;
    dialog.close();
    if (it.run) { it.run(); return; }
    if (it.external) window.open(it.href, "_blank", "noopener"); else window.location.href = it.href;
  }
  function open() {
    if (dialog.open) return;
    input.value = ""; selected = 0; render(); loadPosts();
    dialog.showModal(); input.focus();
  }
  $$("[data-palette-open]").forEach(function (b) { b.addEventListener("click", open); });
  doc.addEventListener("keydown", function (e) {
    if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (dialog.open) dialog.close(); else open(); }
  });
  input.addEventListener("input", function () { selected = 0; render(); });
  input.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); choose(selected); }
  });
  listEl.addEventListener("click", function (e) { var li = e.target.closest(".palette-item"); if (li) choose(Number(li.getAttribute("data-i"))); });
  listEl.addEventListener("mousemove", function (e) {
    var li = e.target.closest(".palette-item");
    if (li && Number(li.getAttribute("data-i")) !== selected) { selected = Number(li.getAttribute("data-i")); move(0); }
  });
  dialog.addEventListener("click", function (e) { if (e.target === dialog) dialog.close(); });
})();
