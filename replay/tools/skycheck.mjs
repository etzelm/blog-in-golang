// skycheck.mjs JSDIR SNAPS INPUTS OUT.json : what the scene would draw (the site's own wx.js) against the airport report of the same minute
import fs from "node:fs"; import path from "node:path";
const [, , js, snaps, inp, out] = process.argv; const wx = await import(path.resolve(js, "wx.js"));
const AM = { SKC: 0, CLR: 0, FEW: 0.19, SCT: 0.44, BKN: 0.75, OVC: 1, VV: 1 }, rows = [];
for (const f of fs.readdirSync(snaps).filter((f) => /^\d+T\d+\.json$/.test(f)).sort()) {
  const s = JSON.parse(fs.readFileSync(`${snaps}/${f}`)), h = f.slice(0, -5), raw = JSON.parse(fs.readFileSync(`${inp}/${h}/meta.json`)).raw;
  const now = Date.parse(s.now), v = wx.validSnapshot(s, now), w = wx.scene(v, { enabled: true, mode: "now", now, zone: "America/Los_Angeles" });
  const body = raw.split(" RMK")[0], lay = [...body.matchAll(/\b(SKC|CLR|FEW|SCT|BKN|OVC|VV)(\d{3})?\b/g)].map((m) => ({ a: AM[m[1]], m: m[2] ? 1055 + m[2] * 30.48 : null }));
  const cover = lay.length ? Math.max(...lay.map((l) => l.a)) : null, ceil = lay.filter((l) => l.a >= 0.75 && l.m).map((l) => l.m).sort((a, b) => a - b)[0] ?? null;
  const vis = (body.match(/\b(?:(\d+) )?(M?\d+(?:\/\d+)?)SM\b/) || []), vm = vis[2] ? (vis[1] ? +vis[1] : 0) + eval(vis[2].replace("M", "")) : null;
  const wxs = (body.match(/ (?:[-+]?(?:VC|MI|BC|DR|BL|SH|TS|FZ)*(?:RA|SN|DZ|GS|PL|UP|FG|BR|HZ|FU|TS)+)(?= )/g) || []).map((x) => x.trim());
  const P = [];
  if (cover !== null && cover >= 0.75 && w.cover < 0.5) P.push(["missing cloud", cover - w.cover, `report ${body.match(/\b(?:BKN|OVC|VV)\d{3}/)?.[0]}, drawn ${Math.round(w.cover * 100)}%`]);
  if (cover === 0 && w.cover > 0.4) P.push(["cloud on a clear report", w.cover, `report CLR, drawn ${Math.round(w.cover * 100)}% at ${w.baseKm?.toFixed(1)} km (${w.cloudSource})`]);
  if (ceil && w.baseKm && Math.abs(w.baseKm * 1000 - ceil) > 500 && w.cover >= 0.5) P.push(["cloud height", Math.abs(w.baseKm - ceil / 1000), `report ${Math.round(ceil)} m, drawn ${Math.round(w.baseKm * 1000)} m (${w.cloudSource})`]);
  if (wxs.some((x) => /RA|SN|DZ|GS|PL|UP/.test(x)) && !(w.echo > 0 || s.localPrecip?.length)) P.push(["missing rain or snow", 1, wxs.join(" ")]);
  if (vm !== null && vm < 3 && !(w.fog > 0.05)) P.push(["missing fog", 1 - vm / 3, `${vm} mi, drawn fog ${w.fog}`]);
  rows.push({ h, raw: body.slice(5), words: w.lines[0], cover: +w.cover.toFixed(2), base: w.baseKm, fog: w.fog, echo: w.echo, P });
}
fs.writeFileSync(out, JSON.stringify(rows, null, 0));
const by = {}; for (const r of rows) for (const p of r.P) (by[p[0]] ||= []).push([p[1], r.h, p[2], r.raw.slice(0, 60)]);
console.log(rows.length, "hours,", rows.filter((r) => !r.P.length).length, "agree"); for (const k in by) { console.log("##", k, by[k].length); by[k].sort((a, b) => b[0] - a[0]).slice(0, 7).forEach((x) => console.log("  ", x[1], x[2], "|", x[3])); }
