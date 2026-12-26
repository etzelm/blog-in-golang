// Orbit state for the world camera: drag with inertia and limits, keyboard
// steps, pan and zoom in explore mode, and an ease back to the scripted shot.
// Pure: callers feed pointer deltas and time steps.

export const LIMITS = {
  story: { yaw: 0.9, pitchLo: -0.18, pitchHi: 0.3, zoomLo: 1, zoomHi: 1, pan: 0 },
  explore: { yaw: Infinity, pitchLo: -0.35, pitchHi: 1.1, zoomLo: 0.35, zoomHi: 2.4, pan: 25 },
};
const RAD_PER_PX = 0.0025;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function createOrbit() {
  return { yaw: 0, pitch: 0, zoom: 1, panX: 0, panN: 0, vy: 0, vp: 0, dragging: false };
}

export function limit(o, mode) {
  const L = LIMITS[mode];
  o.yaw = clamp(o.yaw, -L.yaw, L.yaw);
  o.pitch = clamp(o.pitch, L.pitchLo, L.pitchHi);
  o.zoom = clamp(o.zoom, L.zoomLo, L.zoomHi);
  const r = Math.hypot(o.panX, o.panN);
  if (r > L.pan) {
    const k = L.pan / r;
    o.panX *= k;
    o.panN *= k;
  }
  return o;
}

// drag: pixel deltas over dt ms; touch drags only turn (vertical swipes are
// left to the page scroll)
export function drag(o, dx, dy, dt, mode, touch = false) {
  const a = dx * RAD_PER_PX, b = touch && mode === "story" ? 0 : dy * RAD_PER_PX;
  o.yaw -= a;
  o.pitch += b;
  const k = 1000 / Math.max(8, dt);
  o.vy = -a * k;
  o.vp = b * k;
  return limit(o, mode);
}

// pan moves the look point (km) along the camera's ground axes
export function pan(o, dx, dy, heading, scaleKm, mode) {
  const h = (heading * Math.PI) / 180;
  const right = [Math.cos(h), -Math.sin(h)], fwd = [Math.sin(h), Math.cos(h)];
  o.panX += (-dx * right[0] + dy * fwd[0]) * scaleKm;
  o.panN += (-dx * right[1] + dy * fwd[1]) * scaleKm;
  return limit(o, mode);
}

export function zoomBy(o, factor, mode) {
  o.zoom *= factor;
  return limit(o, mode);
}

// step advances inertia (and the ease home when `home` is set); returns true
// while anything still moves
export function step(o, dt, mode, home = false) {
  const s = dt / 1000;
  let moving = false;
  if (!o.dragging && (Math.abs(o.vy) > 1e-3 || Math.abs(o.vp) > 1e-3)) {
    o.yaw += o.vy * s;
    o.pitch += o.vp * s;
    const d = Math.pow(0.04, s);
    o.vy *= d;
    o.vp *= d;
    moving = true;
  }
  if (home && !o.dragging) {
    const k = 1 - Math.pow(0.02, s);
    for (const key of ["yaw", "pitch", "panX", "panN"]) o[key] -= o[key] * k;
    o.zoom += (1 - o.zoom) * k;
    if (Math.abs(o.yaw) + Math.abs(o.pitch) + Math.abs(o.zoom - 1) + Math.abs(o.panX) + Math.abs(o.panN) > 1e-3) moving = true;
  }
  limit(o, mode);
  return moving;
}

export function reset(o) {
  Object.assign(o, createOrbit());
  return o;
}

// keyboard: arrows orbit, + and - zoom (explore), Home resets
export function key(o, k, mode) {
  const st = 0.08;
  if (k === "ArrowLeft") o.yaw += st;
  else if (k === "ArrowRight") o.yaw -= st;
  else if (k === "ArrowUp") o.pitch += st * 0.6;
  else if (k === "ArrowDown") o.pitch -= st * 0.6;
  else if ((k === "+" || k === "=") && mode === "explore") o.zoom /= 1.15;
  else if (k === "-" && mode === "explore") o.zoom *= 1.15;
  else if (k === "Home") reset(o);
  else return false;
  o.vy = o.vp = 0;
  limit(o, mode);
  return true;
}

// lonLat inverts the local equirectangular frame of the grids
export function lonLat(xKm, nKm, lon0, lat0, R = 6371.0088) {
  const lat = lat0 + ((nKm / R) * 180) / Math.PI;
  const lon = lon0 + ((xKm / (R * Math.cos((lat0 * Math.PI) / 180))) * 180) / Math.PI;
  return [lon, lat];
}

// heading of the view in degrees from north, clockwise
export function heading(eye, target) {
  const dx = target[0] - eye[0], dn = -(target[2] - eye[2]);
  return ((Math.atan2(dx, dn) * 180) / Math.PI + 360) % 360;
}

export function hud(lon, lat, ft, hdg) {
  const f = (v, p, n) => `${Math.abs(v).toFixed(4)}° ${v < 0 ? n : p}`;
  return `${f(lat, "N", "S")} ${f(lon, "E", "W")} · ${Math.round(ft).toLocaleString("en-US")} ft · heading ${String(Math.round(hdg) % 360).padStart(3, "0")}°`;
}
