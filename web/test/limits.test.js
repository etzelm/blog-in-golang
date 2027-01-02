// The verdicts of the limits gate (e2e/limits.mjs) without a browser.
import { describe, expect, it } from "vitest";
import config from "../e2e/limits.json";
import { judge, median, middle, textAt } from "../e2e/limits-judge.mjs";

const { limits, pages, live, seen } = config;
const good = { performance: 99, accessibility: 100, "best-practices": 96, seo: 100, lcp: 900, cls: 0, tbt: 20, js: 80, weight: 400, heap: 6, rest: 0.1 };
const missed = (page, form, change) => judge(limits, page, form, { ...good, ...change }).filter((r) => !r.ok).map((r) => r.name);

describe("limits gate", () => {
  it("passes a good page, on every page type", () => {
    for (const p of Object.keys(pages)) for (const f of ["mobile", "desktop"]) expect(missed(p, f, {})).toEqual([]);
  });
  it.each([
    ["performance", 89], ["accessibility", 89], ["best-practices", 89], ["seo", 89],
    ["lcp", 2501], ["cls", 0.11], ["tbt", 201], ["js", 171], ["weight", 1001], ["heap", 51], ["rest", 1.1],
  ])("blocks on %s at %d", (name, value) => {
    expect(missed("contact", "mobile", { [name]: value })).toEqual([name]);
  });
  it("counts a number at its limit as met", () => {
    expect(missed("contact", "desktop", { performance: 90, lcp: 2500, cls: 0.1, tbt: 200, js: 170, weight: 1000, heap: 50, rest: 1 })).toEqual([]);
  });
  it("gives the home page its own weight and rest limits", () => {
    expect(missed("home", "mobile", { weight: 1600, rest: 2 })).toEqual([]);
    expect(missed("home", "mobile", { weight: 1601, rest: 2.1 })).toEqual(["weight", "rest"]);
    expect(missed("home", "desktop", { weight: 2667 })).toEqual([]);
    expect(missed("home", "desktop", { weight: 2668 })).toEqual(["weight"]);
  });
  it("keeps an article to the code of a page without the scene", () => {
    expect(missed("article", "mobile", { js: 80 })).toEqual([]);
    expect(missed("article", "mobile", { js: 81 })).toEqual(["js"]);
    expect(missed("article", "desktop", { js: 81 })).toEqual(["js"]);
    expect(missed("posts", "desktop", { js: 170 })).toEqual([]);
  });
  it("blocks on a number that is missing", () => {
    expect(missed("home", "mobile", { performance: null, lcp: undefined, tbt: NaN })).toEqual(["performance", "lcp", "tbt"]);
    expect(judge({ lcp: limits.lcp }, "home", "mobile", {})[0].got).toBe("none");
  });
  it("takes the middle of the runs, and nothing when one run gave no number", () => {
    expect(median([5, 1, 9])).toBe(5);
    expect(median([5, null, 9])).toBeNull();
  });
  it("counts a run that failed as the worst: one of three does not decide, two do", () => {
    expect(middle([{}, { shift: 0.02 }, { shift: 0.01 }])).toEqual({ shift: 0.02 });
    expect(missedLive("phone", middle([{}, {}, { shift: 0.01 }]))).toEqual(["shift"]);
    expect(judge({ shift: live.phone.shift }, "home", "", middle([{ shift: null }]))[0].got).toBe("none");
  });
});

// judged as limits.mjs does it: only what a visit measured
const missedLive = (form, got) => judge(Object.fromEntries(Object.entries(live[form]).filter(([k]) => k in got)), "home", "", got).filter((r) => !r.ok).map((r) => r.name);

describe("limits gate, the live scene", () => {
  it("has the numbers of the ship check", () => {
    expect(live.phone).toMatchObject({ js: { max: 170 }, weight: { max: 1600 }, heap: { max: 50 }, rest: { max: 2 }, visits: { max: 5, share: 10 }, scrolls: { max: 5, share: 10 }, shift: { max: 0.1 }, press: { max: 200 } });
    expect(live.desktop).toMatchObject({ js: { max: 170 }, weight: { max: 2667 }, heap: { max: 100 }, rest: { max: 2 }, visits: { max: 5, share: 10 }, scrolls: { max: 5, share: 10 }, shift: { max: 0.1 }, press: { max: 200 } });
    expect(live.tablet).toMatchObject({ shift: { max: 0.1 }, press: { max: 200 } });
    expect(seen).toMatchObject({ "lcp seen": { max: 2500 }, "text seen": { max: 2500 } });
  });
  it.each([["weight", 2668], ["heap", 101], ["rest", 2.1], ["scrolls", 5.1], ["visits", 5.1], ["shift", 0.101], ["press", 201]])("blocks on %s at %d", (name, value) => {
    const good = { weight: 2600, heap: 17, rest: 0.1, scrolls: 1, visits: 4, shift: 0.01, press: 50 };
    expect(missedLive("desktop", good)).toEqual([]);
    expect(missedLive("desktop", { ...good, [name]: value })).toEqual([name]);
  });
  it("lets the heap grow by a tenth when that is more than 5 MB", () => {
    expect(missedLive("desktop", { heap: 80, visits: 8 })).toEqual([]);
    expect(missedLive("desktop", { heap: 80, visits: 8.1 })).toEqual(["visits"]);
  });
});

describe("limits gate, when the text shows", () => {
  it("takes the moment from which nine tenths of it stay", () => {
    expect(textAt([[100, 40], [300, 380], [900, 400]])).toBe(300);
    expect(textAt([[300, 400], [800, 10], [4300, 400]])).toBe(4300);
  });
  it("has no answer when no text shows", () => {
    expect(textAt([])).toBeNull();
    expect(textAt([[100, 40], [300, 0]])).toBeNull();
  });
});
