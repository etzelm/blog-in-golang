// The moon in the sky pass (gl.js, shaders.js skyFS): a disc of its true
// angular size, lit from the sun's direction so the phase and the bright limb
// come out right, and a small soft halo. No surface detail, no texture. Pure.
import { MOON_DEG, toward } from "./astro.js";

const RAD = Math.PI / 180;
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// the halo: two gaussians, [weight, width in degrees], peak 1 at the centre.
// Half brightness at 0.5 degrees from the centre (one moon diameter), under 1
// percent of the peak past 2.1 degrees. The GLSL uses these numbers.
export const HALO = [
  [0.6, 0.45],
  [0.4, 1.1],
];
export const halo = (deg) => HALO.reduce((s, [w, g]) => s + w * Math.exp(-((deg / g) ** 2)), 0);

// the disc is never drawn narrower than this many device pixels
export const MIN_PX = 2.5;
// radians per device pixel at the centre of a view fovY (radians) tall
export const pixelRad = (fovY, hPx) => (2 * Math.tan(fovY / 2)) / hPx;
// the drawn disc radius in radians: the true size, or MIN_PX wide if larger
export const discRad = (fovY, hPx) => Math.max((MOON_DEG * RAD) / 2, (MIN_PX / 2) * pixelRad(fovY, hPx));

const COL = [1, 0.96, 0.88];

// uniforms for the sky pass from astro.js skyState: directions to the moon and
// the sun, the lit colour of the disc and the halo strength. The disc fades
// out just under the horizon, turns pale by day (the daytime moon), and is
// dimmed by cloud cover (0 to 1) and smoke (0 to 1) the way the sun disc is;
// smoke spreads the halo.
export function moonLight(sky, cover, smoke) {
  const { sun, moon, dayK } = sky;
  const haze = Math.min(1, Math.max(0, smoke || 0));
  const seen = smooth(-1.5, 1, moon.alt) * (1 - Math.min(1, Math.max(0, cover || 0)));
  const b = seen * (0.6 + 0.35 * moon.frac) * (1 - 0.68 * dayK) * (1 - 0.5 * haze);
  return {
    moonDir: toward(moon),
    moonSun: toward(sun),
    moonCol: COL.map((c) => c * b),
    moonHalo: 0.22 * moon.frac * (1 - 0.85 * dayK) * (1 + 1.5 * haze),
  };
}
