// Peak labels: where a summit sits in render space and whether the terrain
// hides it. Layout of the labels themselves is labelsolve.js. Pure.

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
