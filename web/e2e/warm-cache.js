// Global setup: request every cached page once, one after the other, before
// the workers start.
//
// The Go server keeps a year-long page cache (gin-contrib/cache). Several
// requests for the same URL that is not cached yet, as parallel workers make,
// leave a corrupted body in that cache (the page comes back with its markup
// duplicated and cut). Warming the cache serially keeps the parallel run
// deterministic. See the r3 test report for the app-side finding.
const base = `http://127.0.0.1:8080`;

const text = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.text() };
};

export default async function globalSetup() {
  const posts = await text("/posts");
  const links = new Set(["/", "/posts"]);
  for (const m of (await text("/")).body.matchAll(/href="(\/(?:article|category)\/[^"]+)"/g)) links.add(m[1]);
  for (const m of posts.body.matchAll(/href="(\/(?:article|category)\/[^"]+)"/g)) links.add(m[1]);
  for (const id of [0, 2, 3, 4, 5]) links.add(`/article/${id}`);
  for (const href of links) await text(href.replace(/&amp;/g, "&"));
}
