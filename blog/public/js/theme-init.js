/* theme-init.js: runs in <head> before first paint. Sets data-theme from the
   saved choice or prefers-color-scheme, and marks the page as JS-enabled.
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
})();
