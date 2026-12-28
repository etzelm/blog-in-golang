// The verdicts of the limits gate (e2e/limits.mjs) without a browser.
import { describe, expect, it } from "vitest";
import config from "../e2e/limits.json";
import { judge, median } from "../e2e/limits-judge.mjs";

const { limits, pages } = config;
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
  it("blocks on a number that is missing", () => {
    expect(missed("home", "mobile", { performance: null, lcp: undefined, tbt: NaN })).toEqual(["performance", "lcp", "tbt"]);
    expect(judge({ lcp: limits.lcp }, "home", "mobile", {})[0].got).toBe("none");
  });
  it("takes the middle of the runs, and nothing when one run gave no number", () => {
    expect(median([5, 1, 9])).toBe(5);
    expect(median([5, null, 9])).toBeNull();
  });
});
