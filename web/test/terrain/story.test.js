import { describe, expect, it } from "vitest";
import { EXAG, sectionShots, climbShot, mixShot, cameraAt, underClouds, UNDER_KM, OVER_KM, toWorld, orbit, smooth } from "../../../blog/public/js/terrain/shots.js";
import { ROUTE_PTS, catmull, drape, ribbon, waypoints, profile, span, timeline, thin } from "../../../blog/public/js/terrain/route.js";
import { LIMITS, createOrbit, limit, drag, pan, zoomBy, step, reset, key, lonLat, heading, hud } from "../../../blog/public/js/terrain/interact.js";
import { peaksDoc } from "./data.js";

describe("the camera under a cloud layer", () => {
  const flat = (km) => () => km * 1000;
  const low = (baseKm, over = () => 1) => ({ baseKm, over });
  // a marker at 1.6 km seen from 3.5 km, 5 km to the west
  const stop = climbShot({ x: 0, n: 0, h: 1.6, dir: [-1, 0] }, 3);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  it("comes below the base on its own line to the marker, and looks down at the ground", () => {
    const s = underClouds(stop, low(2.5), flat(1.5));
    expect(s).toMatchObject({ name: "climb-3", waypoint: 3, route: true, fov: 46, under: 1 });
    expect(s.eye).toEqual([stop.eye[0], stop.eye[1], expect.closeTo(2.5 - UNDER_KM)]);
    expect(s.look.slice(0, 2)).toEqual([expect.closeTo(stop.look[0]), expect.closeTo(stop.look[1])]);
    expect((s.eye[2] - s.look[2]) / dist(s.eye, s.look)).toBeGreaterThanOrEqual(Math.tan((9 * Math.PI) / 180) - 1e-9);
    // a shot that looks down more steeply already keeps its aim
    expect(underClouds({ ...stop, look: [0, 0, 0.2] }, low(2.5), flat(1.5)).look[2]).toBe(0.2);
  });

  it("is the same shot, untouched, where no layer hides the ground", () => {
    for (const sky of [null, low(9), low(stop.eye[2] + UNDER_KM), low(2.5, () => 0), low(2.5, (x) => (x < -4 ? 1 : 0.2))]) expect(underClouds(stop, sky, flat(1.5))).toBe(stop);
    // half the way under cloud is enough to go under
    expect(underClouds(stop, low(2.5, (x) => (x < -2 ? 1 : 0)), flat(1.5)).under).toBe(1);
  });

  it("stays above for a marker in the cloud or over it, and in fog", () => {
    expect(underClouds(stop, low(1.6), flat(1.2))).toBe(stop);
    expect(underClouds(stop, low(1.4), flat(1.2))).toBe(stop);
    // the marker is under the base, but there is no room for the camera
    expect(underClouds(stop, low(1.5 + UNDER_KM + OVER_KM - 0.01), flat(1.5))).toBe(stop);
    expect(underClouds(stop, low(1.5 + UNDER_KM + OVER_KM + 0.01), flat(1.5)).under).toBe(1);
    // over the edge of the map the ground counts as sea level
    expect(underClouds(stop, low(2.5), () => null).under).toBe(1);
  });

  it("goes closer, then around, where a hill is in the way", () => {
    const far = dist(stop.eye, stop.at);
    // a wall four kilometres from the marker, on every side
    const ring = (x, n) => (Math.abs(Math.hypot(x, n) - 4) < 0.4 ? 3000 : 1500);
    const near = underClouds(stop, low(2.5), ring);
    expect(dist(near.eye, stop.at)).toBeCloseTo(0.6 * far);
    // seen from there the marker is as far to the side as before
    const across = (s) => Math.atan2(s.at[1] - s.eye[1], s.at[0] - s.eye[0]) - Math.atan2(s.look[1] - s.eye[1], s.look[0] - s.eye[0]);
    expect(across(near)).toBeCloseTo(across(stop));
    // a wall over the usual side of it, near enough that no closer place is free
    const side = (x, n) => (x < -0.6 && n > 0.6 ? 3000 : 1500);
    const round = underClouds(stop, low(2.5), side);
    expect(round.under).toBe(1);
    expect(dist(round.eye, stop.at)).toBeCloseTo(far);
    expect(side(round.eye[0], round.eye[1])).toBe(1500);
    // it turns as a whole: the look point stays on the far side of the marker
    expect(dist(round.look, stop.at)).toBeCloseTo(dist(stop.look, stop.at));
    expect((round.look[0] - round.eye[0]) * (stop.at[0] - round.eye[0]) + (round.look[1] - round.eye[1]) * (stop.at[1] - round.eye[1])).toBeGreaterThan(0);
    // walls all around, close by: from above, as before
    expect(underClouds(stop, low(2.5), (x, n) => (Math.hypot(x, n) > 0.5 ? 3000 : 1500))).toBe(stop);
  });

  it("only comes down a little where the view looks up from the valley", () => {
    const up = { name: "hero", eye: [9, 0, 1.65], look: [-30, 0, 5.9], fov: 24 };
    expect(underClouds(up, low(1.7), flat(1.1))).toEqual({ ...up, eye: [9, 0, expect.closeTo(1.7 - UNDER_KM)], under: 1 });
    expect(underClouds(up, low(1.4), flat(1.1))).toBe(up);
  });

  it("looks at a mountain that stands in the cloud from below it", () => {
    const peak = { name: "summit-light", eye: [10, 0, 3.4], look: [0, 0, 2.75], fov: 34 };
    const s = underClouds(peak, low(2.5), (x, n) => 1500 + 1600 * Math.max(0, 1 - Math.hypot(x, n) / 4));
    expect(s.eye).toEqual([10, 0, expect.closeTo(2.5 - UNDER_KM)]);
  });
});

describe("shots", () => {
  const shots = sectionShots(peaksDoc().peaks);

  it("frames every section from the peaks", () => {
    expect(EXAG).toBe(1.25);
    expect(Object.keys(shots)).toEqual(["hero", "featured", "education", "about", "skills", "writing"]);
    expect(shots.featured).toMatchObject({ name: "summit-light", labels: true, dusk: 0 });
    expect(shots.hero.name).toBe("hero");
    expect(shots.hero).toMatchObject({ labels: true, center: true, frame: 1, hfovPhone: 38, phoneLift: 0.29, dusk: 0 });
    // no section has an evening of its own: the scene shows Bend now
    for (const s of Object.values(shots)) expect(s.dusk).toBe(0);
    expect(shots.skills.route).toBe(true);
    // every shot carries the phone defaults so blends stay smooth
    expect(shots.about).toMatchObject({ hfovPhone: 46, phoneLift: 0 });
    for (const s of Object.values(shots)) {
      expect(s.eye).toHaveLength(3);
      expect(s.look).toHaveLength(3);
    }
  });

  it("frames a climb from behind and above", () => {
    const w = { x: 1, n: 2, h: 1.5, dir: [3, 4] };
    const c = climbShot(w, 4);
    expect(c).toMatchObject({ name: "climb-4", waypoint: 4, route: true, labels: false, fov: 46, hfovPhone: 46 });
    expect(c.eye[0]).toBeCloseTo(1 + 0.6 * 4.5 + -0.8 * 2.6);
    expect(c.eye[1]).toBeCloseTo(2 + 0.8 * 4.5 + 0.6 * 2.6);
    expect(c.eye[2]).toBeCloseTo(3.4);
    expect(c.look).toEqual([1 - 0.6 * 2.5, 2 - 0.8 * 2.5, 1.3].map((v) => expect.closeTo(v)));
    // a flat direction does not divide by zero
    expect(climbShot({ x: 0, n: 0, h: 0, dir: [0, 0] }, 0).eye.every(Number.isFinite)).toBe(true);
  });

  it("smooths", () => {
    expect([smooth(-1), smooth(0), smooth(0.5), smooth(1), smooth(2)]).toEqual([0, 0, 0.5, 1, 1]);
  });

  describe("mixShot", () => {
    it("blends numbers and vectors", () => {
      const m = mixShot({ a: 0, v: [0, 2, 4] }, { a: 10, v: [10, 4, 0] }, 0.5);
      expect(m).toEqual({ a: 5, v: [5, 3, 2] });
    });
    it("treats a missing number as 0", () => {
      expect(mixShot({ a: 4 }, {}, 0.5).a).toBe(2);
      expect(mixShot({}, { a: 4 }, 0.5).a).toBe(2);
    });
    it("switches everything else at the midpoint", () => {
      const a = { name: "a", labels: true, waypoint: 1, v: [1, 1, 1], s: "x" }, b = { name: "b", labels: false, waypoint: 2, v: undefined, s: 3 };
      expect(mixShot(a, b, 0.2)).toMatchObject({ name: "a", labels: true, waypoint: 1, v: [1, 1, 1], s: "x" });
      expect(mixShot(a, b, 0.8)).toMatchObject({ name: "b", labels: false, waypoint: 2, s: 3 });
      expect(mixShot(a, b, 0.8).v).toBeUndefined();
      expect(mixShot({ waypoint: 3 }, {}, 0.1).waypoint).toBe(3);
      expect(mixShot({}, { waypoint: 3 }, 0.9).waypoint).toBe(3);
    });
    // pitch down (degrees) and heading of a shot's view
    const down = (s) => (Math.asin((s.eye[2] - s.look[2]) / Math.hypot(...s.eye.map((v, i) => v - s.look[i]))) * 180) / Math.PI;
    const heading = (s) => (Math.atan2(s.look[1] - s.eye[1], s.look[0] - s.eye[0]) * 180) / Math.PI;
    it("never looks down steeper than its ends while the eye moves across the look point", () => {
      // about (low in the east, looking west) to a summit climb shot (up in
      // the west, looking back east), as at the Experience stop
      const a = { eye: [10, 0, 1.8], look: [-10, 0, 2.1] }, b = { eye: [-14, 1, 5], look: [-7, 0, 2.9] };
      const most = Math.max(down(a), down(b));
      for (let t = 0; t <= 1; t += 0.05) expect(down(mixShot(a, b, t))).toBeLessThanOrEqual(most + 1e-9);
      // the plain blend of both points looked nearly straight down on the way
      const lerp = (t) => ({ eye: a.eye.map((v, i) => v + (b.eye[i] - v) * smooth(t)), look: a.look.map((v, i) => v + (b.look[i] - v) * smooth(t)) });
      expect(Math.max(...Array.from({ length: 41 }, (_, i) => down(lerp(0.4 + i / 100))))).toBeGreaterThan(60);
      // the ends are the shots themselves
      expect(mixShot(a, b, 0).look).toEqual(a.look);
      expect(mixShot(a, b, 1).look).toEqual(b.look);
    });
    it("turns the short way round and keeps the look distance in between", () => {
      const a = { eye: [0, 0, 1], look: [Math.cos(3), Math.sin(3), 1] }, b = { eye: [0, 0, 1], look: [3 * Math.cos(-3), 3 * Math.sin(-3), 1] };
      const m = mixShot(a, b, 0.5);
      expect(Math.abs(heading(m))).toBeCloseTo(180);
      expect(Math.hypot(m.look[0], m.look[1])).toBeCloseTo(2);
      // a shot that looks at its own eye does not divide by zero
      expect(mixShot({ eye: [0, 0, 0], look: [0, 0, 0] }, { eye: [1, 0, 0], look: [2, 0, 0] }, 0.5).look.every(Number.isFinite)).toBe(true);
      // a shot without an eye or look keeps the plain blend
      expect(mixShot({ look: [0, 0, 0] }, { look: [2, 2, 2] }, 0.5).look).toEqual([1, 1, 1]);
    });
  });

  it("travels between anchors by page position", () => {
    const A = { name: "a", n: 0 }, B = { name: "b", n: 10 }, C = { name: "c", n: 20 };
    const anchors = [{ y: 100, shot: A }, { y: 200, shot: B }, { y: 400, shot: C }];
    expect(cameraAt(anchors, 0)).toBe(A);
    expect(cameraAt(anchors, 100)).toBe(A);
    expect(cameraAt(anchors, 150).n).toBe(5);
    expect(cameraAt(anchors, 200).n).toBe(10);
    expect(cameraAt(anchors, 300).n).toBe(15);
    expect(cameraAt(anchors, 999)).toBe(C);
    // two anchors at the same y do not divide by zero
    expect(cameraAt([{ y: 5, shot: A }, { y: 5, shot: B }, { y: 9, shot: C }], 5)).toBe(A);
    expect(cameraAt([{ y: 0, shot: A }, { y: 0, shot: B }], 0)).toBe(A);
  });

  it("maps real km to render space", () => {
    expect(toWorld([1, 2, 3])).toEqual([1, 3.75, -2]);
    expect(toWorld([1, 2, 3], 2)).toEqual([1, 6, -2]);
  });

  describe("orbit", () => {
    const eye = [3, 0, 4], look = [0, 0, 0];
    it("keeps the eye with no input", () => {
      orbit(eye, look, 0, 0).forEach((v, i) => expect(v).toBeCloseTo(eye[i]));
    });
    it("yaws, zooms and pitches around the look point", () => {
      const y = orbit([5, 0, 0], look, Math.PI / 2, 0);
      expect(y[0]).toBeCloseTo(0);
      expect(y[1]).toBeCloseTo(5);
      expect(orbit(eye, look, 0, 0, 2)[2]).toBeCloseTo(8);
      expect(orbit(eye, look, 0, 10)[2]).toBeCloseTo(5 * Math.sin(1.35));
      expect(orbit(eye, look, 0, -10)[2]).toBeCloseTo(5 * Math.sin(0.03));
      // a view that looks up keeps its eye low, and a drag cannot take it lower
      const low = [30, 0, 1];
      const peak = [0, 0, 3];
      orbit(low, peak, 0, 0).forEach((v, i) => expect(v).toBeCloseTo(low[i]));
      orbit(low, peak, 0, -1).forEach((v, i) => expect(v).toBeCloseTo(low[i]));
      expect(orbit(low, peak, 0, 0.1)[2]).toBeGreaterThan(1);
    });
    it("survives an eye on the look point", () => {
      expect(orbit(look, look, 1, 0).every(Number.isFinite)).toBe(true);
    });
  });
});

describe("route", () => {
  const poly = catmull(ROUTE_PTS, 0.5);

  it("samples a spline through the control points", () => {
    expect(poly[0].slice(0, 2)).toEqual(ROUTE_PTS[0]);
    expect(poly[poly.length - 1].slice(0, 2)).toEqual(ROUTE_PTS[ROUTE_PTS.length - 1]);
    for (let i = 1; i < poly.length; i++) expect(poly[i][2]).toBeGreaterThanOrEqual(poly[i - 1][2]);
    expect(catmull(ROUTE_PTS).length).toBeGreaterThan(poly.length);
    const two = catmull([[0, 0], [0, 0.01]], 1);
    expect(two.length).toBe(3);
  });

  it("drapes the line on the ground and treats a gap as sea level", () => {
    const d = drape(poly, (x) => (x > 0 ? 1500 : null));
    expect(d[0][2]).toBe(1.5);
    expect(d.find((p) => p[0] <= 0)[2]).toBe(0);
    expect(d[1]).toHaveLength(4);
  });

  const p3 = drape(catmull(ROUTE_PTS, 0.2), (x, n) => 1000 + 20 * x + 5 * n);

  it("builds a triangle strip with the progress along the route", () => {
    const r = ribbon(p3, 0.05);
    expect(r.length).toBe(p3.length * 12);
    expect(r[3]).toBe(0);
    expect(r[9]).toBe(0);
    expect(r[r.length - 3]).toBeCloseTo(1);
    // both edges start at the route itself and reach w to either side
    expect(Array.from(r.slice(0, 3))).toEqual(Array.from(r.slice(6, 9)));
    expect(Math.hypot(r[4] - r[10], r[5] - r[11])).toBeCloseTo(0.1);
    expect(ribbon(p3).length).toBe(r.length);
  });

  it("survives a route with no length", () => {
    const r = ribbon([[1, 1, 0, 0], [1, 1, 0, 0]]);
    expect(Array.from(r).every(Number.isFinite)).toBe(true);
  });

  it("places waypoints from the trailhead to the summit", () => {
    const w = waypoints(p3, 4);
    expect(w).toHaveLength(4);
    expect(w[0].k).toBe(0.06);
    expect(w[3].k).toBe(1);
    expect(w[3].x).toBeCloseTo(ROUTE_PTS[ROUTE_PTS.length - 1][0], 1);
    expect(w[1].k).toBeCloseTo(0.06 + 0.94 / 3);
    expect(w[0]).toHaveProperty("dir");
    expect(waypoints(p3, 1)).toEqual([expect.objectContaining({ k: 1 })]);
    expect(waypoints(p3, 2, 0.5)[0].k).toBe(0.5);
  });

  it("places waypoints at the k it is given", () => {
    const w = waypoints(p3, [0.06, 0.5, 1]);
    expect(w.map((q) => q.k)).toEqual([0.06, 0.5, 1]);
    expect(w[2].x).toBeCloseTo(ROUTE_PTS[ROUTE_PTS.length - 1][0], 1);
    expect(waypoints(p3, [])).toEqual([]);
  });

  it("reads a job's dates as the page shows them", () => {
    expect(span("December 2024 - February 2026", 0)).toEqual({ from: 2024 + 11 / 12, to: 2026 + 1 / 12 });
    expect(span("January 2017 - June 2017", 0)).toEqual({ from: 2017, to: 2017 + 5 / 12 });
    expect(span("Sept. 2020", 0)).toEqual({ from: 2020 + 8 / 12, to: 2020 + 8 / 12 });
    expect(span("2015 to 2019", 0)).toEqual({ from: 2015, to: 2019 });
    expect(span("2022 - Present", 2026.5)).toEqual({ from: 2022, to: 2026.5 });
    expect(span("Current", 2026.5)).toEqual({ from: 2026.5, to: 2026.5 });
    // a word before the year that is no month leaves the year whole
    expect(span("the 2019 season", 0)).toEqual({ from: 2019, to: 2019 });
    expect(span("", 0)).toBeNull();
    expect(span("Intern", 0)).toBeNull();
  });

  it("spaces stops by date, from the earliest start to the latest end", () => {
    const line = timeline([{ from: 2017, to: 2018 }, null, { from: 2019, to: 2020 }, { from: 2020, to: 2021 }]);
    expect(line.ks).toEqual([0.06, 0.06, 0.06 + 0.94 * 0.5, 0.06 + 0.94 * 0.75]);
    expect(line.at(2021)).toBe(1);
    expect(line.end).toBe(2021);
    expect(timeline([null, { from: 2017, to: 2021 }], 0).ks).toEqual([0, 0]);
    // too few dates to tell apart: evenly, as before
    expect(timeline([null, null, null]).ks).toEqual([0.06, 0.53, 1]);
    expect(timeline([{ from: 2020, to: 2020 }])).toEqual({ ks: [1], at: null, end: 2020 });
    expect(timeline([]).ks).toEqual([]);
  });

  it("thins labels to a gap, keeping the first and the summit", () => {
    expect(thin([0, 10, 40, 50, 90, 95], 30)).toEqual([0, 2, 5]);
    expect(thin([0, 40, 80], 30)).toEqual([0, 1, 2]);
    expect(thin([0, 5], 30)).toEqual([1]);
    expect(thin([7], 30)).toEqual([0]);
    expect(thin([], 30)).toEqual([]);
  });

  it("interpolates over duplicate distances", () => {
    const dup = [[0, 0, 0, 0], [1, 0, 0, 1], [1, 0, 0, 1], [2, 0, 0, 2]];
    const w = waypoints(dup, 3, 0);
    expect(w.map((q) => q.x)).toEqual([0, 1, 2]);
    expect(waypoints([[0, 0, 0, 0], [0, 0, 0, 0], [5, 0, 0, 0.0000001]], 1)[0].x).toBeDefined();
    // a zero-length first segment gives t = 0
    expect(waypoints([[0, 0, 0, 0], [3, 0, 0, 0]], 2, 0)[0].x).toBe(0);
  });

  it("draws the elevation strip", () => {
    const wps = waypoints(p3, 3);
    const pr = profile(p3, wps, 600, 64);
    expect(pr.d.startsWith("M")).toBe(true);
    expect(pr.d).toContain("L");
    expect(pr.points).toHaveLength(3);
    for (const p of pr.points) {
      expect(p.x).toBeGreaterThanOrEqual(4);
      expect(p.x).toBeLessThanOrEqual(596);
      expect(p.y).toBeGreaterThanOrEqual(4);
      expect(p.y).toBeLessThanOrEqual(60);
    }
    const big = Array.from({ length: 500 }, (_, i) => [i, 0, i % 7, i]);
    expect(profile(big, [], 100, 10).d.split("L").length).toBeLessThan(260);
    const flat = profile([[0, 0, 1, 0], [1, 0, 1, 1]], [{ k: 0, h: 1 }], 100, 20);
    expect(flat.points[0].y).toBe(16);
  });
});

describe("interact", () => {
  it("creates an idle orbit", () => {
    expect(createOrbit()).toEqual({ yaw: 0, pitch: 0, zoom: 1, panX: 0, panN: 0, vy: 0, vp: 0, dragging: false });
  });

  it("limits by mode", () => {
    const o = { ...createOrbit(), yaw: 5, pitch: 5, zoom: 5, panX: 30, panN: 40 };
    limit(o, "story");
    expect(o).toMatchObject({ yaw: 0.9, pitch: 0.3, zoom: 1, panX: 0, panN: 0 });
    const e = { ...createOrbit(), yaw: 50, pitch: -5, zoom: 0.01, panX: 30, panN: 40 };
    limit(e, "explore");
    expect(e.yaw).toBe(50);
    expect(e.pitch).toBe(LIMITS.explore.pitchLo);
    expect(e.zoom).toBe(0.35);
    expect(Math.hypot(e.panX, e.panN)).toBeCloseTo(25);
    expect(limit({ ...createOrbit(), zoom: 9, panX: 3 }, "explore")).toMatchObject({ zoom: 2.4, panX: 3 });
  });

  it("drags with velocity, and touch drags only turn in the story", () => {
    const o = createOrbit();
    drag(o, 100, 40, 100, "story");
    expect(o.yaw).toBeCloseTo(-0.25);
    expect(o.pitch).toBeCloseTo(0.1);
    expect(o.vy).toBeCloseTo(-2.5);
    expect(o.vp).toBeCloseTo(1);
    const t = createOrbit();
    drag(t, 100, 40, 100, "story", true);
    expect(t.pitch).toBe(0);
    const e = createOrbit();
    drag(e, 0, 40, 1, "explore", true);
    expect(e.pitch).toBeCloseTo(0.1);
    expect(e.vp).toBeCloseTo(0.1 * 125);
  });

  it("pans along the ground axes", () => {
    const o = createOrbit();
    pan(o, 10, 0, 0, 0.1, "explore");
    expect(o.panX).toBeCloseTo(-1);
    expect(o.panN).toBeCloseTo(0);
    const p = createOrbit();
    pan(p, 0, 10, 90, 0.1, "explore");
    expect(p.panX).toBeCloseTo(1);
    expect(p.panN).toBeCloseTo(0);
    expect(pan(createOrbit(), 1000, 0, 0, 1, "story").panX).toBeCloseTo(0);
  });

  it("zooms within limits", () => {
    const o = createOrbit();
    zoomBy(o, 0.5, "explore");
    expect(o.zoom).toBe(0.5);
    zoomBy(o, 100, "explore");
    expect(o.zoom).toBe(2.4);
    expect(zoomBy(createOrbit(), 2, "story").zoom).toBe(1);
  });

  describe("step", () => {
    it("coasts and decays", () => {
      const o = { ...createOrbit(), vy: 1, vp: 0.5 };
      expect(step(o, 100, "explore")).toBe(true);
      expect(o.yaw).toBeCloseTo(0.1);
      expect(o.pitch).toBeCloseTo(0.05);
      expect(o.vy).toBeCloseTo(Math.pow(0.04, 0.1));
      const slow = { ...createOrbit(), vp: 0.01 };
      expect(step(slow, 16, "story")).toBe(true);
    });
    it("stops when still, and while dragging", () => {
      expect(step(createOrbit(), 16, "story")).toBe(false);
      const d = { ...createOrbit(), vy: 1, dragging: true };
      expect(step(d, 16, "story")).toBe(false);
      expect(d.yaw).toBe(0);
      expect(step({ ...createOrbit(), yaw: 0.5, dragging: true }, 16, "explore", true)).toBe(false);
    });
    it("eases home", () => {
      const o = { ...createOrbit(), yaw: 0.5, pitch: 0.2, zoom: 0.5, panX: 1, panN: 1 };
      expect(step(o, 100, "explore", true)).toBe(true);
      expect(Math.abs(o.yaw)).toBeLessThan(0.5);
      expect(o.zoom).toBeGreaterThan(0.5);
      for (let i = 0; i < 400; i++) step(o, 100, "explore", true);
      expect(step(o, 100, "explore", true)).toBe(false);
      expect(o.yaw).toBeCloseTo(0);
    });
  });

  it("resets", () => {
    const o = { ...createOrbit(), yaw: 1, zoom: 2, dragging: true };
    expect(reset(o)).toBe(o);
    expect(o).toEqual(createOrbit());
  });

  describe("key", () => {
    it("steps with the arrows", () => {
      const o = createOrbit();
      expect(key(o, "ArrowLeft", "story")).toBe(true);
      expect(o.yaw).toBeCloseTo(0.08);
      key(o, "ArrowRight", "story");
      key(o, "ArrowRight", "story");
      expect(o.yaw).toBeCloseTo(-0.08);
      key(o, "ArrowUp", "story");
      expect(o.pitch).toBeCloseTo(0.048);
      key(o, "ArrowDown", "story");
      key(o, "ArrowDown", "story");
      expect(o.pitch).toBeCloseTo(-0.048);
    });
    it("zooms in explore only", () => {
      const o = createOrbit();
      expect(key(o, "+", "explore")).toBe(true);
      expect(o.zoom).toBeCloseTo(1 / 1.15);
      expect(key(o, "=", "explore")).toBe(true);
      expect(key(o, "-", "explore")).toBe(true);
      expect(o.zoom).toBeCloseTo(1 / 1.15);
      const s = createOrbit();
      expect(key(s, "+", "story")).toBe(false);
      expect(key(s, "=", "story")).toBe(false);
      expect(key(s, "-", "story")).toBe(false);
      expect(s.zoom).toBe(1);
    });
    it("homes and ignores other keys", () => {
      const o = { ...createOrbit(), yaw: 0.5, vy: 3, vp: 2 };
      expect(key(o, "Home", "explore")).toBe(true);
      expect(o).toEqual(createOrbit());
      expect(key(o, "x", "explore")).toBe(false);
    });
  });

  it("converts local km to lon and lat and back to a heading and a readout", () => {
    const [lon, lat] = lonLat(0, 0, -121.3, 44.05);
    expect([lon, lat]).toEqual([-121.3, 44.05]);
    const [lon2, lat2] = lonLat(10, 10, -121.3, 44.05);
    expect(lat2).toBeGreaterThan(44.05);
    expect(lon2).toBeGreaterThan(-121.3);
    expect(lonLat(1, 1, 0, 0, 1)[1]).toBeCloseTo(57.29578);
    expect(heading([0, 0, 0], [0, 0, -1])).toBeCloseTo(0);
    expect(heading([0, 0, 0], [1, 0, 0])).toBeCloseTo(90);
    expect(heading([0, 0, 0], [0, 0, 1])).toBeCloseTo(180);
    expect(heading([0, 0, 0], [-1, 0, 0])).toBeCloseTo(270);
    expect(hud(-121.3, 44.05, 12345.6, 7)).toBe("44.0500° N 121.3000° W · 12,346 ft · heading 007°");
    expect(hud(10, -20, 0, 359.9)).toBe("20.0000° S 10.0000° E · 0 ft · heading 000°");
  });
});
