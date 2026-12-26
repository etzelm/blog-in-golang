import { start, fmtFt } from "/public/js/terrain/hero.js";
const q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = q.get("theme") || "dark";
const root = document.querySelector("[data-hero]");
root.dataset.terrainStyle = q.get("style") || "ridge";
if (q.get("freeze")) localStorage.setItem("terrain-freeze", q.get("freeze")); else localStorage.removeItem("terrain-freeze");
const peaks = (await (await fetch(root.dataset.terrainPeaks)).json()).peaks;
const ol = root.querySelector(".terrain-labels");
for (const p of peaks) {
  if (p.kind !== "summit") continue;
  const li = document.createElement("li");
  li.className = "peak";
  li.dataset.peak = p.id;
  li.innerHTML = `<span>${p.name}<br>${fmtFt(p.elevFt)} ft</span>`;
  ol.appendChild(li);
}
start(root);
