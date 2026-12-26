// Peak labels: project summits, hide the ones the terrain hides, and stack
// labels that would overlap. Pure; the DOM writer lives in hero.js.

import { project } from "./mat.js";

export function worldPoint(peak, base, exag) {
  return [peak.x / 1000, (peak.elevM / 1000 - base) * exag, -peak.y / 1000];
}

// occluded walks from the eye to the summit and reports whether the terrain
// rises above the line of sight. height(xKm, northKm) returns metres or null.
export function occluded(eye, p, height, base, exag, steps = 64) {
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = eye[0] + (p[0] - eye[0]) * t;
    const y = eye[1] + (p[1] - eye[1]) * t;
    const z = eye[2] + (p[2] - eye[2]) * t;
    const h = height(x, -z);
    if (h !== null && (h / 1000 - base) * exag > y + 0.02) return true;
  }
  return false;
}

export function place(peaks, mvp, eye, size, height, base, exag, opts = {}) {
  const lead = opts.lead ?? 26;
  const lineH = opts.lineH ?? 30;
  const charW = opts.charW ?? 6.6;
  const margin = opts.margin ?? 8;
  const out = [];
  for (const pk of peaks) {
    const wp = worldPoint(pk, base, exag);
    const s = project(mvp, wp, size.w, size.h);
    const label = { id: pk.id, name: pk.name, visible: false, x: 0, y: 0, ly: 0, w: 0 };
    out.push(label);
    if (!s || exag <= 0.05) continue;
    label.x = s.x;
    label.y = s.y;
    label.w = Math.max(pk.name.length, String(pk.elevFt).length + 6) * charW + 10;
    if (s.x < margin + label.w / 2 || s.x > size.w - margin - label.w / 2 || s.y < lead + lineH || s.y > size.h) continue;
    if (occluded(eye, wp, height, base, exag)) continue;
    label.visible = true;
    label.ly = s.y - lead - lineH;
  }
  // stack overlapping labels: left to right, push a label up while it hits a placed one
  const shown = out.filter((l) => l.visible).sort((a, b) => a.x - b.x);
  const placed = [];
  for (const l of shown) {
    let moved = true;
    while (moved) {
      moved = false;
      for (const o of placed) {
        if (Math.abs(l.x - o.x) < (l.w + o.w) / 2 + 4 && Math.abs(l.ly - o.ly) < lineH) {
          l.ly = o.ly - lineH;
          moved = true;
        }
      }
    }
    if (l.ly < 0) l.visible = false;
    else placed.push(l);
  }
  return out;
}
