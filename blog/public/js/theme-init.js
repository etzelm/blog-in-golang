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
  // live scene covers them, and then they need not load. Eight seconds at most
  d.setAttribute("data-world-wait", "");
  setTimeout(function () { d.removeAttribute("data-world-wait"); }, 8000);
})();
