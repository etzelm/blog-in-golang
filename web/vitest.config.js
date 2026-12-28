import { defineConfig } from "vitest/config";

// Unit tests for the browser scripts in ../blog/public/js (served by the Go app).
export default defineConfig({
  test: {
    // the seeded fuzz and frame budget tests take 2 to 4 s alone, more on a busy machine
    testTimeout: 20_000,
    environment: "jsdom",
    include: ["test/**/*.test.js"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "../blog/public/js/site.js",
        "../blog/public/js/theme-init.js",
        "../blog/public/js/fx.js",
        "../blog/public/js/terrain/*.js",
      ],
      allowExternal: true,
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
