// The star sky over Bend. Pure: the Yale Bright Star Catalogue asset (STR1,
// written by blog/dev/cmd/stars) in, one rotation matrix per frame out.
//
// Positions are J2000. precession() brings them to the date shown, then the
// local sidereal time (astro.js gmst plus the longitude) and the latitude turn
// equatorial coordinates into the world frame the sun and moon use: x east,
// y up, z south (astro.js toward(): azimuth 0 is north, clockwise). Proper
// motion is not applied (at most about 1 arcminute by 2026 for the stars kept).

import { BEND, gmst, julian } from "./astro.js";
import { extraMag } from "./extinction.js";
import { FormatError, viewOf } from "./format.js";

const RAD = Math.PI / 180;
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// the STR1 file: 8 byte header, then 6 bytes a star (u16 ra, u16 dec, u8 mag,
// u8 B-V). data holds 5 floats a star: unit vector x, y, z in J2000
// equatorial axes (x to RA 0, z to the pole), magnitude, B-V; brightest first.
export function decodeStars(buf) {
  const v = viewOf(buf);
  if (buf.byteLength < 8 || v.getUint32(0, false) !== 0x53545231) throw new FormatError("not a star file");
  const n = v.getUint16(4, true);
  if (buf.byteLength !== 8 + 6 * n) throw new FormatError("star file has the wrong length");
  const data = new Float32Array(5 * n);
  for (let i = 0; i < n; i++) {
    const o = 8 + 6 * i;
    const ra = (v.getUint16(o, true) / 65536) * 2 * Math.PI;
    const dec = (v.getUint16(o + 2, true) / 65535) * Math.PI - Math.PI / 2;
    const c = Math.cos(dec);
    data.set([c * Math.cos(ra), c * Math.sin(ra), Math.sin(dec), v.getUint8(o + 4) / 25 - 2, v.getUint8(o + 5) / 100 - 0.6], 5 * i);
  }
  return { n, cut: v.getUint8(6) / 10, data };
}

// precession from J2000 to the date: the IAU 1976 angles (Meeus, Astronomical
// Algorithms ch. 21), as a row major 3x3 acting on equatorial column vectors
export function precession(ms) {
  const T = (julian(ms) - 2451545) / 36525;
  const as = RAD / 3600;
  const zeta = (2306.2181 * T + (0.30188 + 0.017998 * T) * T * T) * as;
  const z = (2306.2181 * T + (1.09468 + 0.018203 * T) * T * T) * as;
  const th = (2004.3109 * T - (0.42665 + 0.041833 * T) * T * T) * as;
  const [cz, sz, cx, sx, ct, st] = [Math.cos(z), Math.sin(z), Math.cos(zeta), Math.sin(zeta), Math.cos(th), Math.sin(th)];
  return [
    cz * ct * cx - sz * sx, -cz * ct * sx - sz * cx, -cz * st,
    sz * ct * cx + cz * sx, -sz * ct * sx + cz * cx, -sz * st,
    st * cx, -st * sx, ct,
  ];
}

// the matrix (column major, for a uniform mat3) from J2000 equatorial axes to
// the world frame at a moment: rows east, up, south
export function starFrame(ms, place = BEND) {
  const P = precession(ms);
  const th = (gmst(ms) + place.lon) * RAD;
  const la = place.lat * RAD;
  const [ct, st, cl, sl] = [Math.cos(th), Math.sin(th), Math.cos(la), Math.sin(la)];
  const H = [-st, ct, 0, cl * ct, cl * st, sl, sl * ct, sl * st, -cl];
  const out = new Float32Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[3 * c + r] = H[3 * r] * P[c] + H[3 * r + 1] * P[3 + c] + H[3 * r + 2] * P[6 + c];
  return out;
}

// the world direction of star i under a frame from starFrame()
export function worldDir(stars, M, i) {
  const [x, y, z] = [stars.data[5 * i], stars.data[5 * i + 1], stars.data[5 * i + 2]];
  return [0, 1, 2].map((r) => M[r] * x + M[3 + r] * y + M[6 + r] * z);
}

// the faintest magnitude the sky shows for a light state (astro.js skyState):
// none by day, the brightest stars at the end of civil twilight, and by the end
// of astronomical twilight (sun 18 degrees down) 6.6, the naked-eye limit under
// a natural sky (lights.js nelm at 21.9 mag/arcsec2); air and town glow then
// take their share by direction, and the catalogue itself ends near 6. A
// bright moon above the horizon takes up to a magnitude off and dims the rest
export function skyLimits(sky) {
  const x = Math.min(1, Math.max(0, (-sky.sun.alt - 0.8) / 17.2));
  const glow = sky.moon.alt > 0 ? sky.moon.frac * smooth(0, 15, sky.moon.alt) : 0;
  return { lim: x === 0 ? -9 : -1.5 + 8.1 * Math.pow(x, 0.7) - glow, dim: 1 - 0.35 * glow };
}

// how many stars are above the horizon and bright enough for the limit after
// the air has dimmed them (extinction.js)
export function visibleCount(stars, M, lim) {
  let n = 0;
  for (let i = 0; i < stars.n; i++) {
    if (stars.data[5 * i + 3] > lim) break;
    const up = M[1] * stars.data[5 * i] + M[4] * stars.data[5 * i + 1] + M[7] * stars.data[5 * i + 2];
    if (up > 0 && stars.data[5 * i + 3] + extraMag(up) <= lim) n++;
  }
  return n;
}
