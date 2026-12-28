// Atmospheric extinction over Bend: how much the air dims and reddens a light
// from outside it, by its height above the horizon. Pure, and the numbers the
// star and Milky Way shaders use.
//
// Airmass: F. Kasten and A. T. Young, "Revised optical air mass tables and
// approximation formula", Applied Optics 28, 4735 (1989):
//   X = 1 / (sin h + 0.50572 (h + 6.07995)^-1.6364), h in degrees,
// 1.00 at the zenith, 5.6 at 10 degrees, 38 at the horizon.
//
// Coefficients (magnitudes per airmass) for Bend's 1.1 km: D. W. E. Green,
// "Magnitude corrections for atmospheric extinction", International Comet
// Quarterly 14, 55 (1992), after Hayes and Latham (1975) and Schaefer, at
// 510 nm (the night-adapted eye): Rayleigh 0.1451 exp(-h/7.996) = 0.127,
// aerosol 0.120 exp(-h/1.5) = 0.058, ozone 0.016, together 0.20. For the
// three colours the Rayleigh part is scaled as wavelength^-4 and the aerosol
// part as wavelength^-1.3 to 610, 550 and 450 nm (red, green, blue); the small
// ozone term is kept as it is.

export const HEIGHT_KM = 1.1;

export function coefficient(nm, hKm = HEIGHT_KM) {
  const k = nm / 510;
  return 0.1451 * Math.exp(-hKm / 7.996) * k ** -4 + 0.12 * Math.exp(-hKm / 1.5) * k ** -1.3 + 0.016;
}

export const K_EYE = coefficient(510);
export const K_RGB = [610, 550, 450].map((nm) => coefficient(nm));

export const KY = { a: 0.50572, b: 6.07995, c: 1.6364 };

export function airmass(altDeg) {
  const h = Math.max(0, altDeg);
  return 1 / (Math.sin((h * Math.PI) / 180) + KY.a * (h + KY.b) ** -KY.c);
}

// magnitudes a light loses compared with the same light at the zenith, from
// the sine of its altitude (the y of a world direction). Catalogue magnitudes
// are drawn as they look at the zenith, so only the extra path counts.
export function extraMag(sinAlt) {
  const alt = (Math.asin(Math.max(-1, Math.min(1, sinAlt))) * 180) / Math.PI;
  return K_EYE * (airmass(alt) - 1);
}

const f = (x) => x.toFixed(5);

// GLSL: airmass from the sine of the altitude, and the colour ratio left after
// x extra airmasses, relative to red (so red stays 1 and blue falls fastest),
// in display (gamma 2.2) terms
export const EXTINCTION_GLSL = `
float airmass(float y) {
  float s = clamp(y, 0.0, 1.0);
  return 1.0 / (s + ${f(KY.a)} * pow(degrees(asin(s)) + ${f(KY.b)}, -${f(KY.c)}));
}
vec3 reddening(float x) {
  return exp(-x * vec3(0.0, ${f(K_RGB[1] - K_RGB[0])}, ${f(K_RGB[2] - K_RGB[0])}) * ${f((0.4 * Math.LN10) / 2.2)});
}`;
