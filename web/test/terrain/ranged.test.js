// Reading a large file piece by piece (ranged.js).
import { describe, expect, it, vi } from "vitest";
import { GAP, ranged } from "../../../blog/public/js/terrain/ranged.js";

const FILE = Uint8Array.from({ length: 20000 }, (_, i) => i % 251).buffer;
const part = vi.fn(async (from, to) => ({ buf: FILE.slice(from, to), at: from }));
const same = (buf, from, to) => expect(new Uint8Array(buf)).toEqual(new Uint8Array(FILE.slice(from, to)));

describe("reading pieces", () => {
  it("fetches near pieces asked for together in one request, far ones apart", async () => {
    part.mockClear();
    const read = ranged(part);
    const got = await Promise.all([read(5000, 5100), read(100, 200), read(200 + GAP, 300 + GAP), read(150, 180)]);
    expect(part.mock.calls).toEqual([[100, 300 + GAP], [5000, 5100]]);
    same(got[0], 5000, 5100);
    same(got[1], 100, 200);
    same(got[2], 200 + GAP, 300 + GAP);
    same(got[3], 150, 180);
    await read(0, 10);
    expect(part).toHaveBeenCalledTimes(3);
  });

  it("keeps a file that came whole and asks no more", async () => {
    const whole = vi.fn(async () => ({ buf: FILE, at: 0 }));
    const read = ranged(whole);
    same(await read(300, 400), 300, 400);
    same(await read(9000, 9100), 9000, 9100);
    expect(whole).toHaveBeenCalledTimes(1);
  });

  it("gives fewer bytes past the end, and passes a failure to everyone who asked", async () => {
    const read = ranged(part);
    expect((await read(19990, 20100)).byteLength).toBe(10);
    const broken = ranged(async () => { throw new Error("offline"); });
    const all = await Promise.allSettled([broken(0, 5), broken(5, 9)]);
    expect(all.map((r) => r.reason.message)).toEqual(["offline", "offline"]);
  });
});
