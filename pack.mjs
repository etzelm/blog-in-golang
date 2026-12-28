// Packs ~/blog-dev-evidence into ~/blog-dev-evidence.zip. Recordings exported from
// Safari are cut to their processor and memory records first, so no addresses,
// headers or page contents from them leave the Mac.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { execFileSync } from "node:child_process";
const dir = process.argv[2] || path.join(os.homedir(), "blog-dev-evidence"), names = fs.readdirSync(dir);
for (const n of names.filter((x) => /\.json$/i.test(x) && x !== "summary.json" && !/^safari-.*-cut\.json$/.test(x))) {
  const f = path.join(dir, n), r = JSON.parse(fs.readFileSync(f, "utf8")).recording;
  if (!r) { console.log("not a Safari recording, left out:", n); continue; }
  const records = (r.records || []).filter((x) => /cpu|memory/i.test(x.type || ""));
  const name = `safari-${n.replace(/\.json$/i, "").replace(/[^\w-]+/g, "-").toLowerCase()}-cut.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ startTime: r.startTime, endTime: r.endTime, instruments: r.instrumentTypes, memoryPressureEvents: r.memoryPressureEvents, records }));
  console.log(name, records.length, "records");
}
const list = fs.readdirSync(dir).filter((n) => /\.(gz|txt|log)$/.test(n) || n === "summary.json" || /-cut\.json$/.test(n)), zip = dir + ".zip";
fs.rmSync(zip, { force: true });
execFileSync("zip", ["-q", zip, ...list], { cwd: dir });
console.log(zip, Math.round(fs.statSync(zip).size / 2 ** 20), "MB,", list.length, "files");
