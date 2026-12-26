// Camera path. Pure: the same inputs always give the same frame, so tests and
// screenshots can pin any moment of the motion.
//
// World units are km: x east, z south, y = (elevation - base) * exag.

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const easeOut = (v) => 1 - Math.pow(1 - clamp01(v), 3);

// scene: { eye: [xKm, northKm, elevKm], aim: [xKm, northKm], base, exag, eyeAbove }
// size: { w, h } in CSS px. hfov in degrees: the range must fit across.
// s: scroll progress through the hero 0..1, load: 0..1 since start,
// time: seconds of idle drift, px/py: pointer -1..1 (0 when coarse).
export function frame(scene, size, { s = 0, load = 1, time = 0, px = 0, py = 0, hfov = 38, horizon = 0.42 } = {}) {
  const aspect = size.w / Math.max(1, size.h);
  const fovY = 2 * Math.atan(Math.tan((hfov * Math.PI) / 360) / aspect);
  const fly = smooth(0, 0.85, s);
  const flat = 1 - smooth(0.6, 1, s);
  const rise = easeOut(load);
  const exag = scene.exag * rise * flat;

  const [ex, en, ee] = scene.eye;
  const [ax, an] = scene.aim;
  const dx = ax - ex, dn = an - en;
  const dist = Math.hypot(dx, dn);
  // fly toward the range along the line of sight, a quarter of the way,
  // climbing as it goes so the eye stays well above the foothills
  const k = 0.25 * fly;
  const drift = Math.sin(time * 0.05) * 0.012 + px * 0.02;
  const ux = dx / dist, un = dn / dist;
  // drift and parallax swing the eye sideways (perpendicular to sight)
  const sx = -un * drift * dist, sn = ux * drift * dist;
  // the eye glides down to just above the flattened plane, so the range ends
  // as a thin ridgeline on the band floor (the next section's top rule)
  const up = (ee - scene.base) * scene.exag * rise + scene.eyeAbove * (1 + fly * 2.5);
  const eyeY = 0.04 + (up - 0.04) * flat;
  const eye = [ex + dx * k + sx, eyeY, -(en + dn * k + sn)];
  const target = [ax, eyeY + py * 0.004 * dist - 0.012 * dist * fly, -an];
  // horizon sinks to the bottom edge as the terrain flattens (hand-off line)
  const hb = 0.015 + (horizon - 0.015) * flat;
  return { eye, target, fovY, aspect, shiftY: hb - 0.5, exag, fade: rise, flat };
}
