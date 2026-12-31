/* theme-init.js: runs in <head> before first paint. Sets data-theme from the
   saved choice or prefers-color-scheme, and marks the page as JS-enabled and
   as waiting for the scene.
   External file so the CSP does not need 'unsafe-inline'. */
(function () {
  var d = document.documentElement, t = null;
  d.classList.add("js");
  // Where the live scene is likely, the work history keeps room for its parts
  // from the first paint (site.css, data-world-resting): the scene starts after
  // the load, and the text must not move under a reader by then. The same
  // hints as decide() in terrain/caps.js; fx.js gives the room up when the scene
  // does not come, and leaves the note "terrain-none".
  var n = navigator, none = null, q = function (s) { return !!window.matchMedia && window.matchMedia(s).matches; };
  try { none = localStorage.getItem("terrain-none"); } catch (e) {}
  if (location.pathname === "/" && !none && window.WebGL2RenderingContext && window.fetch && !(n.connection && n.connection.saveData) &&
    !(n.deviceMemory < 4) && !(n.hardwareConcurrency < 4) &&
    !q("(prefers-reduced-motion: reduce)") && !q("(forced-colors: active)") && !q("(prefers-contrast: more)")) d.setAttribute("data-world-resting", "1");

  try { t = localStorage.getItem("theme"); } catch (e) {}
  if (t !== "light" && t !== "dark") {
    t = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  d.setAttribute("data-theme", t);

  // The opening picture shows Bend as it is now, by day or by night, whatever
  // the theme and however old this copy of the page is: the live scene that
  // follows has the real light. Low-precision formula for the sun of the
  // Astronomical Almanac (0.1 degree is plenty here; astro.js has the exact
  // one); day until the sun is 3 degrees down, when the sky is still bright, then
  // the night's picture under the last light (site.css) until it is 12 down.
  function sunAt(ms) {
    var r = Math.PI / 180, sin = function (x) { return Math.sin(x * r); }, cos = function (x) { return Math.cos(x * r); };
    var n = ms / 864e5 - 10957.5, g = 357.529 + 0.98560028 * n;
    var l = 280.459 + 0.98564736 * n + 1.915 * sin(g) + 0.02 * sin(2 * g), dec = Math.asin(sin(23.439) * sin(l)) / r;
    var ha = 280.4606 + 360.98564737 * n - 121.3153 - Math.atan2(cos(23.439) * sin(l), cos(l)) / r;
    return { alt: Math.asin(sin(44.0582) * sin(dec) + cos(44.0582) * cos(dec) * cos(ha)) / r, am: sin(ha) < 0 };
  }
  if (window.customElements) {
    var sun = sunAt(Date.now()), still = sun.alt > -3 ? "light" : "dark";
    d.setAttribute("data-still", still);
    // a low sun: the day's picture is drawn at noon and the night's at midnight
    if (sun.alt > -12 && sun.alt < 5) {
      d.setAttribute("data-dusk", sun.am ? "am" : "pm");
      d.style.setProperty("--dusk", (still === "dark" ? Math.min(1, (sun.alt + 14) / 7) : (5 - sun.alt) / 8).toFixed(2));
    }
    customElements.define("bend-still", class extends HTMLElement {
      // the parser calls this on the spot, before it reads on: the first picture
      // the page asks for is the right one
      connectedCallback() {
        var el = this, p = document.createElement("picture"), img = document.createElement("img");
        ["narrow", "wide"].forEach(function (size) {
          var s = document.createElement("source");
          if (size === "narrow") s.media = "(max-width: 760px)";
          s.type = "image/avif";
          s.srcset = el.getAttribute(size + "-" + still);
          p.append(s);
        });
        var set = { width: 1600, height: 900, alt: "", decoding: "async" };
        // the hero's at once, the others when they are near
        if (el.hasAttribute("eager")) set.fetchpriority = "high";
        else set.loading = "lazy";
        for (var k in set) img.setAttribute(k, set[k]);
        p.append(img);
        // the picture for browsers without AVIF shows the night: by day they get
        // the plain sky (site.css)
        if (still === "dark") img.src = el.getAttribute("other");
        el.replaceWith(p);
      }
    });
  }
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
