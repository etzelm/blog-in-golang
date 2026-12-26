// Turns peaks.json into the camera scene and the label list. Pure.

export const EXAG = 2.6;
export const EYE_ABOVE_KM = 0.55;
export const SNOW_FT = 7000;

export function scene(peaks) {
  const bend = peaks.find((p) => p.kind === "place");
  const tops = peaks.filter((p) => p.kind === "summit" && p.x < bend.x - 10000);
  // aim at the middle of the skyline by bearing, so the southern and northern
  // ends sit at equal distances from centre (angles measured from due west,
  // so the range never straddles +-180). Narrow screens frame the Three
  // Sisters and Broken Top only.
  const aimAt = (list) => {
    const brg = list.map((p) => Math.atan2(bend.y - p.y, bend.x - p.x));
    const mid = (Math.min(...brg) + Math.max(...brg)) / 2;
    return [bend.x / 1000 - Math.cos(mid) * 36, bend.y / 1000 - Math.sin(mid) * 36];
  };
  const [ax, an] = aimAt(tops);
  const core = tops.filter((p) => p.elevM >= 2700 && p.y > bend.y);
  return {
    eye: [bend.x / 1000, bend.y / 1000, bend.elevM / 1000],
    aim: [ax, an],
    aimNarrow: aimAt(core.length ? core : tops),
    base: Math.floor(bend.elevM / 100) / 10 - 0.1,
    exag: EXAG,
    eyeAbove: EYE_ABOVE_KM,
    snowKm: (SNOW_FT * 0.3048) / 1000,
  };
}

// labelPeaks: summits west of town, i.e. the skyline seen from Bend.
export function labelPeaks(peaks) {
  const bend = peaks.find((p) => p.kind === "place");
  return peaks.filter((p) => p.kind === "summit" && p.x < bend.x - 10000);
}

// sun: a low light from the east-south-east at dawn (alpenglow on the faces
// that look toward town), as a unit vector in world space.
export function light(altDeg = 9, azDeg = 112) {
  const a = (altDeg * Math.PI) / 180, z = (azDeg * Math.PI) / 180;
  return [Math.cos(a) * Math.sin(z), Math.sin(a), -Math.cos(a) * Math.cos(z)];
}
