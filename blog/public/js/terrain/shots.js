// Camera shots per section and the scroll mapping between them. Pure.
// A shot: eye and look as [x km, n km, elevation km (real)], fov in degrees,
// dusk 0..1 (light blend), labels (show peak labels), name.

// vertical exaggeration of the terrain: real USGS heights times 1.25 (one
// constant for the scene, shadows, labels, route and occlusion)
export const EXAG = 1.25;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len2 = (v) => Math.hypot(v[0], v[1]) || 1;

// phone defaults every shot carries, so blends between shots stay smooth
const PHONE = { hfovPhone: 46, phoneLift: 0 };

export function sectionShots(peaks) {
  const P = (name) => peaks.find((p) => p.name === name);
  const bend = peaks.find((p) => p.kind === "place");
  const ss = P("South Sister"), bt = P("Broken Top"), mb = P("Mount Bachelor");
  const k = (p) => [p.x / 1000, p.y / 1000, p.elevM / 1000];
  const B = k(bend), S = k(ss), T = k(bt), M = k(mb);
  const shots = {
    hero: { name: "hero", eye: [B[0] + 9, B[1] - 1.5, B[2] + 0.55], look: [(S[0] + T[0]) / 2, (S[1] + T[1]) / 2 - 2.5, 5.9], fov: 24, dusk: 0, labels: true, center: true, frame: 1, hfovPhone: 38, phoneLift: 0.29 },
    featured: { name: "summit-light", eye: [T[0] + 7, T[1] - 5, 3.4], look: [S[0], S[1] + 1.5, 2.75], fov: 34, dusk: 0, labels: true },
    education: { name: "foothills", eye: [B[0] - 3.5, B[1] - 3.8, B[2] + 0.6], look: [T[0] + 2, T[1] - 1, 2.0], fov: 26, dusk: 0, labels: false },
    about: { name: "deschutes", eye: [B[0] - 7, B[1] + 3.5, B[2] + 0.7], look: [T[0], T[1] + 3, 2.1], fov: 28, dusk: 0, labels: false },
    skills: { name: "high-vista", eye: [M[0] + 4, M[1] - 17, 5.6], look: [S[0] + 1, S[1] + 3, 2.2], fov: 52, dusk: 0, labels: true, route: true },
    writing: { name: "dusk-east", eye: [S[0] - 3.5, S[1] + 1.5, 3.9], look: [B[0], B[1], B[2]], fov: 42, dusk: 0, labels: false },
  };
  for (const k of Object.keys(shots)) shots[k] = { ...PHONE, ...shots[k] };
  return shots;
}

// climbShot frames waypoint w from behind and above, looking back down the
// route toward the trailhead (the page lists the newest job first)
export function climbShot(w, i) {
  const d = len2(w.dir);
  const ux = w.dir[0] / d, un = w.dir[1] / d; // uphill direction
  const side = [-un, ux];
  const eye = [w.x + ux * 4.5 + side[0] * 2.6, w.n + un * 4.5 + side[1] * 2.6, w.h + 1.9];
  const look = [w.x - ux * 2.5, w.n - un * 2.5, w.h - 0.2];
  return { ...PHONE, name: "climb-" + i, eye, look, at: [w.x, w.n, w.h], fov: 46, dusk: 0, labels: false, waypoint: i, route: true };
}

// Under a cloud layer the page's shots, taken from high up, would show the top
// of the clouds and nothing of the ground. underClouds brings such a shot below
// the base, as high as it can be there. It keeps looking at what the stop is
// about (a job's marker, else the look point); where a hill is in the way it
// goes closer, then around. sky says where the clouds are, whatever draws them:
// { baseKm (above sea level), over(x, n) (share of the sky covered there, 0..1) };
// ground(x, n) is the terrain in metres. The shot stays as it is when
//  - no layer lies between it and the ground (clear, high or broken cloud)
//  - its marker stands in the cloud or above it: the peak rises out of them
//  - nothing fits between the ground and the base (fog): from inside there is
//    less to see than from above.
export const UNDER_KM = 0.2, OVER_KM = 0.2, UNDER_COVER = 0.5;
const CLOSER = [1, 0.8, 0.6, 0.45], AROUND = [0, 20, -20, 40, -40, 65, -65, 90, -90];
const LOOK_DOWN = Math.tan((9 * Math.PI) / 180);
export function underClouds(shot, sky, ground) {
  const { eye, look } = shot, about = shot.at || look;
  const top = sky ? sky.baseKm - UNDER_KM : Infinity;
  if (eye[2] <= top || (shot.at && about[2] >= sky.baseKm)) return shot;
  let cover = 0;
  for (let i = 0; i <= 8; i++) cover += sky.over(...lerp3(eye, about, i / 8).slice(0, 2)) / 9;
  if (cover < UNDER_COVER) return shot;
  const h = (x, n) => (ground(x, n) || 0) / 1000;
  // a view up from the valley only comes down a little
  if (look[2] >= eye[2]) return h(eye[0], eye[1]) + OVER_KM > top ? shot : { ...shot, eye: [eye[0], eye[1], top], under: 1 };
  const aim = shot.at ? about[2] + 0.03 : Math.min(about[2], top);
  for (const deg of AROUND) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    const turned = (p, f) => [about[0] + f * ((p[0] - about[0]) * c - (p[1] - about[1]) * s), about[1] + f * ((p[0] - about[0]) * s + (p[1] - about[1]) * c)];
    for (const f of CLOSER) {
      const at = turned(eye, f);
      if (h(...at) + OVER_KM > top) continue;
      let clear = true;
      // the last part of the way is the ground the marker stands on, or the
      // mountain that is looked at
      for (let i = 1; i < (shot.at ? 48 : 30) && clear; i++) {
        const p = lerp3([...at, top], [about[0], about[1], aim], i / 50);
        clear = h(p[0], p[1]) < p[2];
      }
      if (!clear) continue;
      // the ground is what this view is for: a little more of it than of the
      // base. The marker keeps its place across the picture
      const to = turned(look, f);
      return { ...shot, eye: [...at, top], look: [...to, Math.min(look[2], top - Math.hypot(to[0] - at[0], to[1] - at[1]) * LOOK_DOWN)], under: 1 };
    }
  }
  return shot;
}

const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// the way a shot looks: heading, pitch (radians) and distance from eye to look
const aim = (s) => {
  const v = sub(s.look, s.eye), d = Math.hypot(v[0], v[1], v[2]) || 1;
  return [Math.atan2(v[1], v[0]), Math.asin(v[2] / d), d];
};

// mixShot blends two shots: numbers and 3-vectors interpolate (a missing
// number counts as 0), everything else switches at the midpoint. The look
// point follows the blended heading and pitch from the blended eye: blended on
// its own, it passed under an eye that moved across it (about to the summit
// climb), and the view tipped to look straight down at ground too close to draw
export function mixShot(a, b, t) {
  const e = smooth(t);
  const o = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k], y = b[k];
    if (Array.isArray(x) && Array.isArray(y)) o[k] = lerp3(x, y, e);
    else if ((typeof x === "number" || x === undefined) && (typeof y === "number" || y === undefined) && k !== "waypoint") o[k] = lerp(x || 0, y || 0, e);
    else o[k] = e < 0.5 ? x : y;
  }
  if ([a.eye, a.look, b.eye, b.look].every(Array.isArray) && e > 0 && e < 1) {
    const [ha, pa, da] = aim(a), [hb, pb, db] = aim(b);
    const turn = hb - ha - 2 * Math.PI * Math.round((hb - ha) / (2 * Math.PI));
    const h = ha + turn * e, p = lerp(pa, pb, e), d = lerp(da, db, e);
    o.look = [o.eye[0] + d * Math.cos(p) * Math.cos(h), o.eye[1] + d * Math.cos(p) * Math.sin(h), o.eye[2] + d * Math.sin(p)];
  }
  return o;
}

// cameraAt: anchors are [{ y, shot }] in page order (y = document px where
// the shot is fully in place); between two anchors the camera travels.
export function cameraAt(anchors, y) {
  if (y <= anchors[0].y) return anchors[0].shot;
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1], b = anchors[i];
    if (y <= b.y) return mixShot(a.shot, b.shot, (y - a.y) / Math.max(1, b.y - a.y));
  }
  return anchors[anchors.length - 1].shot;
}

// toWorld maps a real-km point to render space (y exaggerated, z south)
export const toWorld = (p, exag = EXAG) => [p[0], p[2] * exag, -p[1]];

// orbit applies a yaw/pitch (radians) and a zoom factor around the look point
export function orbit(eye, look, yaw, pitch, zoom = 1) {
  const v = sub(eye, look);
  const r = Math.hypot(v[0], v[1], v[2]) * zoom;
  let az = Math.atan2(v[1], v[0]) + yaw;
  // a shot may look up from below its look point (the view from Bend); a drag
  // goes no lower than the shot itself, or 0.03 for one that looks down
  const el0 = Math.asin(Math.max(-1, Math.min(1, v[2] / (Math.hypot(v[0], v[1], v[2]) || 1))));
  const el = Math.max(Math.min(0.03, el0), Math.min(1.35, el0 + pitch));
  return [look[0] + r * Math.cos(el) * Math.cos(az), look[1] + r * Math.cos(el) * Math.sin(az), look[2] + r * Math.sin(el)];
}
