// Sun and moon for a place and a moment. Pure: milliseconds since the epoch
// (UTC) in, angles in degrees out. Sun: the NOAA solar position equations
// (after Meeus, Astronomical Algorithms). Moon: the low-precision series of
// the Astronomical Almanac (about 0.3 degrees), with Greenwich mean sidereal
// time for the hour angle.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const sin = (d) => Math.sin(d * RAD);
const cos = (d) => Math.cos(d * RAD);
const wrap = (d) => ((d % 360) + 360) % 360;
const clamp1 = (x) => Math.max(-1, Math.min(1, x));

// Bend, Oregon (USGS GNIS position, as in peaks.json)
export const BEND = { lat: 44.0582, lon: -121.3153 };

// 0 below a, 1 above b, smooth in between (GLSL smoothstep)
export const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const julian = (ms) => ms / 86400000 + 2440587.5;
const century = (ms) => (julian(ms) - 2451545) / 36525;

// altitude above the horizon and azimuth clockwise from north, from
// declination, hour angle and latitude
export function horizontal(dec, ha, lat) {
  const alt = Math.asin(clamp1(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha))) * DEG;
  const az = wrap(Math.atan2(sin(ha), cos(ha) * sin(lat) - Math.tan(dec * RAD) * cos(lat)) * DEG + 180);
  return { alt, az };
}

// the sun's declination, right ascension, apparent longitude and the
// equation of time (minutes) for a moment
export function sunEquator(ms) {
  const T = century(ms);
  const L0 = wrap(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * cos(omega);
  const dec = Math.asin(sin(eps) * sin(lambda)) * DEG;
  const ra = wrap(Math.atan2(cos(eps) * sin(lambda), cos(lambda)) * DEG);
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqTime = 4 * DEG * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0) - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
  return { dec, ra, lambda: wrap(lambda), eqTime };
}

export function sunPosition(ms, lat, lon) {
  const s = sunEquator(ms);
  const minutes = (((ms / 60000) % 1440) + 1440) % 1440;
  const ha = wrap((minutes + s.eqTime + 4 * lon) / 4) - 180;
  return { ...horizontal(s.dec, ha, lat), dec: s.dec };
}

// sunrise, solar noon and sunset (ms) for the calendar day that starts at
// day0 (ms of 00:00 UTC of that date); the sun's upper limb on a horizon with
// standard refraction (zenith 90.833). null for polar day or night.
export function sunTimes(day0, lat, lon) {
  const at = (guess, sign) => {
    let t = guess;
    for (let i = 0; i < 3; i++) {
      const s = sunEquator(t);
      const noon = 720 - 4 * lon - s.eqTime;
      const x = cos(90.833) / (cos(lat) * cos(s.dec)) - Math.tan(lat * RAD) * Math.tan(s.dec * RAD);
      if (sign && Math.abs(x) > 1) return null;
      t = day0 + (noon + sign * 4 * Math.acos(clamp1(x)) * DEG) * 60000;
    }
    return t;
  };
  const noon = at(day0 + 720 * 60000, 0);
  return { rise: at(noon - 6 * 3600000, -1), noon, set: at(noon + 6 * 3600000, 1) };
}

// Greenwich mean sidereal time, degrees
export function gmst(ms) {
  const d = julian(ms) - 2451545;
  const T = d / 36525;
  return wrap(280.46061837 + 360.98564736629 * d + T * T * (0.000387933 - T / 38710000));
}

export function moonEquator(ms) {
  const T = century(ms);
  const lambda = wrap(218.32 + 481267.881 * T + 6.29 * sin(135.0 + 477198.87 * T) - 1.27 * sin(259.3 - 413335.36 * T) + 0.66 * sin(235.7 + 890534.22 * T) + 0.21 * sin(269.9 + 954397.74 * T) - 0.19 * sin(357.5 + 35999.05 * T) - 0.11 * sin(186.5 + 966404.03 * T));
  const beta = 5.13 * sin(93.3 + 483202.02 * T) + 0.28 * sin(228.2 + 960400.89 * T) - 0.28 * sin(318.3 + 6003.15 * T) - 0.17 * sin(217.6 - 407332.21 * T);
  const eps = 23.4393 - 0.013 * T;
  const l = cos(beta) * cos(lambda);
  const m = cos(eps) * cos(beta) * sin(lambda) - sin(eps) * sin(beta);
  const n = sin(eps) * cos(beta) * sin(lambda) + cos(eps) * sin(beta);
  return { ra: wrap(Math.atan2(m, l) * DEG), dec: Math.asin(clamp1(n)) * DEG, lambda };
}

// the moon's place in the sky and its phase: frac = lit fraction of the
// disc, waxing while it runs ahead of the sun
export function moonPosition(ms, lat, lon) {
  const mo = moonEquator(ms);
  const su = sunEquator(ms);
  const ha = wrap(gmst(ms) + lon - mo.ra);
  const elong = Math.acos(clamp1(sin(su.dec) * sin(mo.dec) + cos(su.dec) * cos(mo.dec) * cos(su.ra - mo.ra))) * DEG;
  return { ...horizontal(mo.dec, ha, lat), dec: mo.dec, frac: (1 - cos(elong)) / 2, waxing: wrap(mo.lambda - su.lambda) < 180 };
}

// a unit vector toward a body in render space (x east, y up, z south)
export const toward = ({ alt, az }) => [sin(az) * cos(alt), sin(alt), -cos(az) * cos(alt)];

// the moon's mean angular diameter in degrees, 2 asin(1737.4 km / 384400 km).
// The series above carries no distance; the real size runs from about 0.49
// (apogee) to 0.56 (perigee).
export const MOON_DEG = 0.518;

// the bright limb's position angle as seen from the ground, in degrees: the
// direction on the sky from the moon's centre toward the sun, measured from
// straight up (toward the zenith) through the left (east when facing south).
// It is the usual position angle of the bright limb with the zenith in place
// of north. sun and moon: { alt, az } as from sunPosition and moonPosition.
export function moonLimb(sun, moon) {
  const m = toward(moon);
  const s = toward(sun);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // "up" on the sky at the moon: the zenith minus its part along m; "left" = up x m
  const up = [-m[1] * m[0], 1 - m[1] * m[1], -m[1] * m[2]];
  const left = [up[1] * m[2] - up[2] * m[1], up[2] * m[0] - up[0] * m[2], up[0] * m[1] - up[1] * m[0]];
  const sm = dot(s, m);
  const t = [s[0] - sm * m[0], s[1] - sm * m[1], s[2] - sm * m[2]];
  return wrap(Math.atan2(dot(t, left), dot(t, up)) * DEG);
}

// light state from the sun's altitude: night below -6 degrees (civil
// twilight), golden hour up to 6 degrees, day above; dayK eases 0 to 1
export function skyState(ms, place = BEND) {
  const sun = sunPosition(ms, place.lat, place.lon);
  const moon = moonPosition(ms, place.lat, place.lon);
  const t = Math.max(0, Math.min(1, (sun.alt + 6) / 12));
  const dayK = t * t * (3 - 2 * t);
  const state = sun.alt < -6 ? "night" : sun.alt < 0 ? "twilight" : sun.alt < 6 ? "golden" : "day";
  return { sun, moon, dayK, state };
}
