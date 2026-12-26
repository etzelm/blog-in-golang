import { defineConfig } from "vitest/config";

// Unit tests for the browser scripts in ../blog/public/js (served by the Go app).
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.js"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["../blog/public/js/site.js", "../blog/public/js/theme-init.js", "../blog/public/js/fx.js"],
      allowExternal: true,
    },
  },
});
