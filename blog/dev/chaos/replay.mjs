// Build a chaos replay directory from raw upstream samples (dev only).
//
//   node blog/dev/chaos/replay.mjs <samples-dir> <out-dir>
//
// The weather disk cache stores the decoded, compact form of each answer, so
// it cannot be replayed: the injector hands bodies to the raw-response
// parsers. This script writes raw bodies in the layout the replay expects
// (<source>--<key>.body), from samples fetched once from each provider:
//   obs-<STATION>.json, grid-PDT-35-41.json, rala.grib2.gz, pflag.grib2.gz
// Every provider timestamp is moved by one whole-second offset, so the radar
// reference time lands 3 minutes before now and every other time keeps its
// distance to it. Without the shift the server correctly drops observations
// older than 2 h and radar older than 30 min, and the walk would show only
// "unavailable". The result is test data, never real weather: use it only with
// the chaos build on a private port.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error("usage: node replay.mjs <samples-dir> <out-dir>");
  process.exit(2);
}

// GRIB2: section 0 is 16 bytes; section 1 holds the reference time at bytes
// 12..18 (year u16, month, day, hour, minute, second).
const REF = 16 + 12;
function gribRef(raw) {
  const y = raw.readUInt16BE(REF);
  return Date.UTC(y, raw[REF + 2] - 1, raw[REF + 3], raw[REF + 4], raw[REF + 5], raw[REF + 6]);
}
function gribShift(gz, shiftMs) {
  const raw = zlib.gunzipSync(gz);
  if (raw.toString("latin1", 0, 4) !== "GRIB" || raw[16 + 4] !== 1) throw new Error("not GRIB2 with section 1");
  const t = new Date(gribRef(raw) + shiftMs);
  raw.writeUInt16BE(t.getUTCFullYear(), REF);
  raw[REF + 2] = t.getUTCMonth() + 1;
  raw[REF + 3] = t.getUTCDate();
  raw[REF + 4] = t.getUTCHours();
  raw[REF + 5] = t.getUTCMinutes();
  raw[REF + 6] = t.getUTCSeconds();
  return { body: zlib.gzipSync(raw), time: t };
}

// ISO 8601 times with an offset or Z, as NWS writes them.
const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/g;
function isoShift(text, shiftMs) {
  return text.replace(ISO, (s) => new Date(Date.parse(s) + shiftMs).toISOString().replace(".000Z", "+00:00"));
}

function stamp(t) {
  const p = (n) => String(n).padStart(2, "0");
  const d = `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}`;
  return { d, dt: `${d}-${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}` };
}
function s3List(product, t) {
  const { d, dt } = stamp(t);
  const key = `CONUS/${product}/${d}/MRMS_${product}_${dt}.grib2.gz`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>noaa-mrms-pds</Name><Prefix>CONUS/${product}/${d}/</Prefix><KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>${key}</Key><LastModified>${t.toISOString()}</LastModified><ETag>&quot;replay&quot;</ETag><Size>1</Size><StorageClass>STANDARD</StorageClass></Contents></ListBucketResult>\n`;
}

const rala = fs.readFileSync(path.join(src, "rala.grib2.gz"));
const ref = gribRef(zlib.gunzipSync(rala));
const shiftMs = Math.floor((Date.now() - 3 * 60e3 - ref) / 1000) * 1000;
fs.mkdirSync(out, { recursive: true });
const put = (name, body) => fs.writeFileSync(path.join(out, name), body);

const ral = gribShift(rala, shiftMs);
const pf = gribShift(fs.readFileSync(path.join(src, "pflag.grib2.gz")), shiftMs);
put("mrms-ral--ral.body", ral.body);
put("mrms-pflag--pflag.body", pf.body);
put("mrms-list--ral.body", s3List("ReflectivityAtLowestAltitude_00.50", ral.time));
put("mrms-list--pflag.body", s3List("PrecipFlag_00.00", pf.time));
put("nws-grid--pdt-35-41.body", isoShift(fs.readFileSync(path.join(src, "grid-PDT-35-41.json"), "utf8"), shiftMs));
for (const f of fs.readdirSync(src)) {
  const m = /^obs-(K[A-Z0-9]+)\.json$/.exec(f);
  if (m) put(`nws-obs--${m[1].toLowerCase()}.body`, isoShift(fs.readFileSync(path.join(src, f), "utf8"), shiftMs));
}
console.log(`replay: shift ${shiftMs / 1000} s, radar ${ral.time.toISOString()}, files ${fs.readdirSync(out).length}`);
