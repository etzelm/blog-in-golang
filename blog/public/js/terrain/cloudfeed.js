// Gets the cloud grid (/api/clouds) for the devices that draw clouds as volumes
// and keeps the one shown: the code and the shaders come with the first grid and
// are built in the background, a new scan fades in over the one before it, and
// anything missing or old leaves the flat sheet of cloud (sat.js) as it was.
// flat: for the lowest tier, which draws no volumes: only the grid's sheet
// (cloudsheet.js), with no code for the volumes and no fade between scans.

import { same } from "./anim.js";

export const FADE_MS = 20000;
export const FEED_TIMEOUT_MS = 10000;
const POLL_MS = 60, BUILD_MS = 20000;
// the server makes a grid in a few seconds when nobody has asked for a while
export const AGAIN_MS = 20000;
// a new grid is read in slices of about this long, with the page's frames in
// between: at once it was a long task of 15 to 40 ms, and more on a slow device
export const SLICE_MS = 6;

export function createFeed({ win, renderer, later, now, before, onChange, again, url, ground, flat = false, load = () => Promise.all([import("./cloudgl.js"), import("./clouds.js")]) }) {
  const s = { state: "off", cur: null, next: null, since: 0, busy: null, lib: null, retried: false, litIn: [], lit: null };
  // now is the page's clock; again asks once more, if the page still wants clouds
  const old = (d, ms) => Math.abs(ms - d.time) > s.lib.MAX_CLOUD_MS;
  const drop = () => {
    if (s.cur && !flat) renderer.setVolumes(null);
    s.cur = s.next = null;
  };
  const say = (state) => {
    s.state = state;
    onChange();
  };
  // runs a generator in slices; called off, it ends with null
  const slices = (it, signal) => new Promise((done, fail) => {
    const run = () => {
      try {
        const until = win.performance.now() + SLICE_MS;
        for (let r = it.next(); ; r = it.next()) {
          if (r.done || signal.aborted) return done(signal.aborted ? null : r.value);
          if (win.performance.now() > until) return later(run, 0);
        }
      } catch (e) {
        fail(e);
      }
    };
    run();
  });
  // a scan to show: readable, not old, newer than the newest shown
  const fresh = (d) => d && !old(d, now()) && !(s.cur && d.time <= (s.next || s.cur).time);

  // the shaders link in the background; a driver that takes too long, or a
  // program that does not link, leaves the sheet
  const built = () => new Promise((done, fail) => {
    const until = win.performance.now() + BUILD_MS;
    const look = () => {
      if (renderer.compiled()) done();
      else if (win.performance.now() > until) fail(new Error("clouds: shaders"));
      else later(look, POLL_MS);
    };
    look();
  });

  async function code(signal) {
    const [gl, lib] = await load();
    // stopped meanwhile: nothing is built for a scene that is gone
    if (signal.aborted) return;
    if (!flat) {
      renderer.addVolumes(gl);
      await built();
      renderer.checkVolumes(gl.CLOUD_PROGRAMS);
    }
    s.lib = lib;
  }

  async function ask() {
    if (s.busy || s.state === "broken") return;
    const ac = (s.busy = new win.AbortController());
    const to = win.setTimeout(() => ac.abort("slow"), FEED_TIMEOUT_MS);
    let body = null;
    try {
      const r = await win.fetch(url, { priority: "low", signal: ac.signal });
      if (r.status === 200) body = await r.arrayBuffer();
      // the server has none (switched off, a source is down)
      else if (r.status === 204 && s.cur) {
        drop();
        say("none");
      }
    } catch (e) { /* offline, slow, called off: the last grid stays until it is old */ }
    win.clearTimeout(to);
    if (body) {
      try {
        if (!s.lib) await code(ac.signal);
        const d = ac.signal.aborted ? null : await slices(s.lib.decodingClouds(body, ground), ac.signal);
        // how far each cell is from cloud, once per grid (cloudgl.js), or the sheet
        if (fresh(d)) d[flat ? "sheet" : "near"] = await slices(flat ? s.lib.sheeting(d) : s.lib.nearing(d), ac.signal);
        if (!ac.signal.aborted) show(d);
      } catch (e) {
        // this device cannot draw them: not tried again on this page
        if (!ac.signal.aborted) {
          drop();
          say("broken");
        }
      }
    }
    if (s.busy !== ac) return;
    s.busy = null;
    // none yet, or only an old one: once more soon, then with the weather
    if (!s.cur && !s.retried && s.state !== "broken") {
      s.retried = true;
      later(again, AGAIN_MS);
    }
  }

  function show(d) {
    // a body the page cannot read, or an old scan: the last good grid stays
    // until it is old itself
    if (!fresh(d)) return;
    s.retried = false;
    if (flat) {
      s.cur = d;
      return say("live");
    }
    if (s.next) s.cur = s.next;
    const first = !s.cur;
    // the first grid takes the flat sheet's place
    if (first) {
      before();
      s.cur = d;
    } else s.next = d;
    s.since = win.performance.now();
    renderer.setVolumes(s.cur, first ? null : d);
    say("live");
  }

  // for one picture: L the clear sky's light, eye in km (east, north, up)
  function frame(L, ms, eye, tier, moving) {
    const newest = s.next || s.cur;
    if (!newest) return null;
    if (old(newest, ms)) {
      drop();
      s.state = "old";
      // the readout and the camera go back to the sheet, after this picture
      later(onChange, 0);
      return null;
    }
    let mix = 0;
    if (s.next) {
      mix = Math.min(1, (win.performance.now() - s.since) / FADE_MS);
      if (mix === 1) {
        s.cur = s.next;
        s.next = null;
        mix = 0;
        renderer.setVolumes(s.cur);
      }
    }
    const [x, n, z] = eye;
    const a = s.lib.overLand(s.cur, z), b = s.next ? s.lib.overLand(s.next, z) : a;
    const under = { down: a.down + (b.down - a.down) * mix, beam: a.beam + (b.beam - a.beam) * mix, near: s.lib.sunNear(newest, x, n, L.dir), high: s.lib.overLow(newest, x, n, z) };
    // the same light over the same clouds is lit the same: kept until either changes
    const litIn = [L, under.down, under.beam, under.near, under.high];
    if (!same(s.litIn, litIn)) {
      s.litIn = litIn;
      s.lit = s.lib.under(L, under);
    }
    return { L: s.lit, beam: under.beam, high: under.high, scan: newest.time, clouds: { ms, tier, moving, mix, under, clear: s.lib.within(newest, x, n, z) ? s.lib.NEAR_KM : 0 } };
  }

  // is a point (km east, north, up) lost in the clouds for this eye? A summit that
  // one can make out has more than half of the sight left, one in cloud a fifth
  const hides = (eye, p) => !!s.cur && s.lib.seen(s.next || s.cur, eye, p) < 0.3;

  // the share of Bend's sky with cloud in it
  const cover = () => s.lib.skyCover(s.next || s.cur);

  // the readout's words: what is measured, and what is not
  function line(ms, ago) {
    const d = s.next || s.cur;
    if (!d) return "";
    const base = d.lower.any && d.lower.from && d.lower.from !== "forecast" ? `, base from ${d.lower.from}` : "";
    return `clouds: top and thickness measured by GOES-18 ${ago(ms - d.time)}${base}, detail finer than 2 km filled in`;
  }

  // where the camera would have to go to see the ground (underClouds in shots.js)
  const sky = () => (flat ? s.lib.sheetSky(s.cur.sheet) : s.lib.skyFor(s.next || s.cur));

  // the sheet to draw (flat), until it is old
  function sheet(ms) {
    if (s.cur && old(s.cur, ms)) {
      drop();
      s.state = "old";
    }
    return s.cur && s.cur.sheet;
  }

  function stop() {
    // a reason of its own: the browser's keeps the call stack, and with it the
    // whole scene, in memory
    if (s.busy) s.busy.abort("gone");
    s.busy = null;
    drop();
    s.state = "off";
  }
  return { ask, cover, frame, hides, line, sheet, sky, stop, state: () => s.state };
}
