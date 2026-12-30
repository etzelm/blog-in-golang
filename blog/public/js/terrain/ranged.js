// Reads pieces of a large file. The trees and the buildings each lie in one
// file whose pieces a view asks for one by one; pieces asked for in the same
// moment that lie close together in the file travel as one request. Pure: the
// request itself comes from outside.

// pieces with no more than this many bytes between them are fetched together:
// about what the headers of another request would cost
export const GAP = 1500;

// whoever asked works on its piece for some milliseconds; a press or a scroll
// gets its turn before the next piece is handed over
const breath = () => new Promise((r) => setTimeout(r));

// load(from, to): a promise of { buf, at }: the bytes that came and where in
// the file they start (0 when the server sent all of it, which is then kept).
// Returns read(from, to): a promise of those bytes; past the end of the file
// they are fewer
export function ranged(load, gap = GAP) {
  let queue = [], whole = null;
  const cut = (buf, at, q) => buf.slice(Math.max(0, q.from - at), Math.max(0, q.to - at));
  function flush() {
    const all = queue.sort((a, b) => a.from - b.from);
    queue = [];
    const groups = [];
    for (const q of all) {
      const g = groups[groups.length - 1];
      if (g && q.from <= g.to + gap) {
        g.to = Math.max(g.to, q.to);
        g.list.push(q);
      } else groups.push({ from: q.from, to: q.to, list: [q] });
    }
    for (const g of groups) {
      (whole ? Promise.resolve({ buf: whole, at: 0 }) : load(g.from, g.to)).then(async ({ buf, at }) => {
        if (at === 0 && buf.byteLength > g.to) whole = buf;
        for (const [i, q] of g.list.entries()) {
          if (i) await breath();
          q.done(cut(buf, at, q));
        }
      }).catch((e) => { for (const q of g.list) q.fail(e); });
    }
  }
  return (from, to) => new Promise((done, fail) => {
    if (queue.push({ from, to, done, fail }) === 1) Promise.resolve().then(flush);
  });
}
