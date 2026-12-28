/* theme-init.js: runs in <head> before first paint. Sets data-theme from the
   saved choice or prefers-color-scheme, and marks the page as JS-enabled and
   as waiting for the scene.
   External file so the CSP does not need 'unsafe-inline'. */
(function () {
  var d = document.documentElement, t = null;
  d.classList.add("js");
  try { t = localStorage.getItem("theme"); } catch (e) {}
  if (t !== "light" && t !== "dark") {
    t = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  d.setAttribute("data-theme", t);
  // the stills further down wait until the scene is live or not (site.css): a
  // live scene covers them, and then they need not load. From the first scroll,
  // or after eight seconds, the ones near the reader show meanwhile, and only
  // those: all of them on top of the scene make the page too heavy. A gap that
  // only flies past (a jump to a section) is not near
  function near(list, io) {
    list.forEach(function (e) {
      clearTimeout(e.target.stay);
      if (e.isIntersecting) e.target.stay = setTimeout(function () {
        io.unobserve(e.target);
        e.target.setAttribute("data-near", "");
      }, 150);
    });
  }
  function show() {
    clearTimeout(late);
    removeEventListener("scroll", show);
    // the page may still be arriving
    if (document.readyState === "loading") return document.addEventListener("readystatechange", show, { once: true });
    try {
      var io = new IntersectionObserver(near, { rootMargin: "50% 0px" });
      document.querySelectorAll(".vista").forEach(function (v) { io.observe(v); });
    } catch (e) { d.removeAttribute("data-world-wait"); }
  }
  d.setAttribute("data-world-wait", "");
  var late = setTimeout(show, 8000);
  addEventListener("scroll", show, { passive: true });
})();
