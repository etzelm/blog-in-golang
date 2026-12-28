// Test of the window check with the Linux stand-ins:  bash test/window.sh
import fs from "node:fs"; import { windowGuard, sleep } from "../lib.mjs";
const S = process.env.FAKE_STATE, set = (k, v) => (v === null ? fs.rmSync(`${S}/${k}`, { force: true }) : fs.writeFileSync(`${S}/${k}`, String(v)));
const run = async (name, state, want, during) => {
  for (const k of ["front", "frontpid", "cover", "idle", "stubborn"]) set(k, null);
  set("kitpid", 4242); for (const [k, v] of Object.entries(state)) set(k, v);
  let raised = 0, takes = 0; const t0 = Date.now();
  const g = windowGuard({ pid: async () => 4242, forward: async () => { raised++; if (!state.stubborn) set("frontpid", 4242); } });
  const r = await g.sample(name, async (t) => { takes++; if (during) during(t); await sleep(2500); return t; }, 3);
  const got = `${r.window.clean} | ${r.window.window} | takes ${takes} | raised ${raised}`; console.log(got === want ? "ok  " : "FAIL", name.padEnd(34), got, got === want ? "" : `(wanted ${want})`, `${Math.round((Date.now() - t0) / 1000)} s`); if (got !== want) process.exitCode = 1;
};
await Promise.resolve();
const all = {
  a: () => run("in front already", { frontpid: 4242 }, "true | in front | takes 1 | raised 0"),
  b: () => run("other app active, not covered", { frontpid: 9 }, "true | not covered | takes 1 | raised 0"),
  c: () => run("covered, comes forward", { frontpid: 9, cover: "full" }, "true | in front | takes 1 | raised 1"),
  d: () => run("covered, won't come forward", { frontpid: 9, cover: "full", stubborn: 1 }, "false | another window was in front | takes 3 | raised 3"),
  e: () => run("covered, somebody is typing", { frontpid: 9, cover: "full", idle: 0 }, "false | another window was in front | takes 3 | raised 0"),
  f: () => run("half covered during the first try", { frontpid: 4242 }, "true | in front | takes 2 | raised 1", (t) => { if (t === 1) { set("frontpid", 9); set("cover", "half"); } }),
  g: () => run("no window list, not in front", { frontpid: 9, cover: "nolist", stubborn: 1 }, "false | another window was in front | takes 3 | raised 3"),
};
await all[process.argv[2]]();
