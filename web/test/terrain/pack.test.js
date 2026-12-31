// The measured trees in forest.bin (format.js): the whole committed file, block
// by block, and what happens with bytes that no writer made.
import { describe, expect, it } from "vitest";
import { BLOCK, decodeBlock, decodeHead, FIELDS, HEAD_BYTES, HIGH, order, TOP, WIDE } from "../../../blog/public/js/terrain/format.js";
import { bin } from "./data.js";

const file = bin("forest.bin");
const head = decodeHead(file.slice(0, HEAD_BYTES));
const block = (key) => new Uint8Array(file.slice(...head.at.get(key)));

describe("the header", () => {
  it("fits in the first request and accounts for every byte of the file", () => {
    expect(head.size).toBe(file.byteLength);
    let sum = 0;
    for (const [a, b] of head.at.values()) sum += b - a;
    expect(Math.min(...[...head.at.values()].map((v) => v[0])) + sum).toBe(head.size);
  });
  it("refuses other files and a cut one", () => {
    expect(() => decodeHead(new ArrayBuffer(4))).toThrow("not a file of TRE1");
    expect(() => decodeHead(bin("roads.bin"))).toThrow("not a file of TRE1");
    expect(() => decodeHead(file.slice(0, 40))).toThrow("cut short");
  });
  it("orders blocks so that neighbours lie together, each once", () => {
    const o = order(5, 4);
    expect(o).toHaveLength(20);
    expect(new Set(o.map(String)).size).toBe(20);
    expect(o.slice(0, 4)).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
  });
});

describe("the blocks", () => {
  // one stack of blocks from the top to the finest, where the file has them
  const stack = () => {
    for (const [x, y] of order(WIDE * 8, HIGH * 8)) {
      if (head.at.has(`1,${x},${y}`)) return [[1, x, y], [2, x >> 1, y >> 1], [3, x >> 2, y >> 2], [4, x >> 3, y >> 3]].reverse();
    }
    return [];
  };

  it("add trees level by level, each in its own cell, none taller than the one that stood for it", () => {
    const list = stack();
    expect(list).toHaveLength(4);
    let up = null, all = 0;
    for (const [l, x, y] of list) {
      const got = decodeBlock(block([l, x, y].join()), head.start, l, x, y, up && up.cells);
      const seen = new Set();
      for (let i = 0; i < got.trees.length; i += FIELDS) {
        const [v, ux, uy, tall, kind, crown, cover] = got.trees.slice(i, i + FIELDS);
        const side = 2 << v, cell = `${v},${Math.floor(ux / side)},${Math.floor(uy / side)}`;
        expect(seen.has(cell)).toBe(false);
        seen.add(cell);
        expect(v === l || (l === 1 && v === 0)).toBe(true);
        expect(Math.floor(ux / (BLOCK * (2 << l)))).toBe(x);
        expect(Math.floor(uy / (BLOCK * (2 << l)))).toBe(y);
        expect(tall).toBeGreaterThanOrEqual(3);
        expect([kind < 3, crown < 4, cover < 8]).toEqual([true, true, true]);
      }
      all += seen.size;
      if (up) {
        const half = BLOCK / 2, ox = (x & 1) * half, oy = (y & 1) * half;
        for (let i = 0; i < BLOCK * BLOCK; i++) {
          if (got.cells.tall[i]) expect(got.cells.tall[i]).toBeLessThanOrEqual(up.cells.tall[(oy + Math.floor(i / BLOCK / 2)) * BLOCK + ox + Math.floor((i % BLOCK) / 2)]);
        }
      }
      up = got;
    }
    expect(all).toBeGreaterThan(300);
    expect(list[0][0]).toBe(TOP);
  });

  it("refuse a kind of tree there is none of", () => {
    const key = [...head.at.keys()].find((k) => k.startsWith("4,"));
    const [, x, y] = key.split(",").map(Number);
    expect(() => {
      for (let s = 1; s < 60; s++) decodeBlock(Uint8Array.from({ length: 4000 }, (_, i) => (i * i * 31 + s * 89 + (i >> 3) * 57) & 255), head.start, 4, x, y, null);
    }).toThrow("trees: kind");
  });
});
