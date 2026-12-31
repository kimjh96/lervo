import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Tauri shell loads the dev server on a fixed port and the built assets from dist/.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: [
      // Catalogs are compiled to ASTs at build time, so the runtime parser stays out of the bundle.
      {
        find: /^@formatjs\/icu-messageformat-parser$/u,
        replacement: "@formatjs/icu-messageformat-parser/no-parser.js",
      },
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "safari16",
    outDir: "dist",
    // One stylesheet, which the page loads before its first paint. WebKit applies no stylesheet that
    // arrives while another is still on its way, so with one for each view a view whose own had
    // loaded was painted without it (pli_5dd152a1).
    cssCodeSplit: false,
    // WebKit preloads modules itself since Safari 17. An older one only starts a view's chunks when
    // they are imported, from the app's own files, so the start screen does not carry the polyfill.
    // A view's chunk imports the scripts it shares with others itself, so the start screen carries
    // no list of them.
    modulePreload: { polyfill: false, resolveDependencies: () => [] },
    rolldownOptions: {
      output: {
        // Every module the start screen loads goes into one chunk. Left to itself, Rolldown puts
        // the modules a lazily loaded view shares with the start screen into chunks of their own,
        // which the page then preloads one by one and gzip compresses apart (ADE performance,
        // "Size").
        codeSplitting: { groups: [{ name: "start", tags: ["$initial"] }] },
      },
    },
  },
});
