#!/bin/bash
# Regenerates blog/public/css/site-min.css and site-min.css.map from site.css.
# Uses lightningcss from realtor/node_modules (Vite already depends on it), so
# no extra tool is needed: run `yarn install` in realtor/ first.
#
#   blog/src/scripts/minify-css.sh            # uses ../realtor/node_modules
#   NODE_MODULES=/path/to/node_modules blog/src/scripts/minify-css.sh
#
# Commit site.css, site-min.css and site-min.css.map together.
set -euo pipefail
cd "$(dirname "$0")/../.."
NODE_MODULES="${NODE_MODULES:-../realtor/node_modules}"
NODE_MODULES="$(cd "$NODE_MODULES" && pwd)" node - <<'JS'
const fs = require("fs");
const path = require("path");
const { transform } = require(path.join(process.env.NODE_MODULES, "lightningcss"));
const v = (major, minor = 0) => (major << 16) | (minor << 8);
const src = "public/css/site.css";
const { code, map } = transform({
  filename: "site.css",
  code: fs.readFileSync(src),
  minify: true,
  sourceMap: true,
  // Older targets keep hand-written fallbacks (100vh before 100dvh, plain colors before color-mix).
  targets: { chrome: v(100), edge: v(100), firefox: v(100), safari: v(15, 4), ios_saf: v(15, 4) },
});
fs.writeFileSync("public/css/site-min.css", code.toString() + "\n/*# sourceMappingURL=site-min.css.map */\n");
fs.writeFileSync("public/css/site-min.css.map", map.toString());
console.log("site-min.css", code.length, "bytes");
JS
