// The adaptive range coder (rangecoder.js): what the writer puts in comes out.
import { describe, expect, it } from "vitest";
import { decoder, flat } from "../../../blog/public/js/terrain/rangecoder.js";
import { encoder } from "./coder.js";

// a repeatable stream of numbers 0..1
const stream = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

describe("the range coder", () => {
  it("gives back every kind of number in the order it was written", () => {
    const r = stream(7), e = encoder(flat(300)), said = [];
    for (let i = 0; i < 20000; i++) {
      const kind = i % 4;
      const v = kind === 0 ? (r() < 0.02 ? 1 : 0) : kind === 1 ? Math.floor(r() * 2048) : kind === 2 ? Math.floor(r() * 77) : Math.floor(r() * r() * 32);
      said.push(v);
      [() => e.bit(3, v), () => e.raw(v, 11), () => e.pick(v, 77), () => e.tree(64, v, 5)][kind]();
    }
    const d = decoder(e.end(), flat(300));
    const got = said.map((_, i) => [() => d.bit(3), () => d.raw(11), () => d.pick(77), () => d.tree(64, 5)][i % 4]());
    expect(got).toEqual(said);
  });

  it("writes a run of the same bit in next to nothing", () => {
    const e = encoder(flat(2));
    for (let i = 0; i < 8000; i++) e.bit(1, 0);
    expect(e.end().length).toBeLessThan(80);
  });

  it("carries on with zeros past the end of cut bytes, without failing", () => {
    const d = decoder(new Uint8Array([200]), flat(64));
    for (let i = 0; i < 100; i++) expect(d.pick(5)).toBeLessThan(5);
    expect(d.tree(0, 5)).toBeLessThan(32);
  });
});
