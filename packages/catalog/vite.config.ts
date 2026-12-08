import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The design system catalog (ADR-0760): the owner's review page for every shared component, and
// the source of the site's live examples. `pnpm --filter @lervo/catalog dev` serves it.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // The port the catalog had in the ADE, so it still runs beside the app's dev server.
  server: { port: 1421, strictPort: true },
  build: { target: "safari16", emptyOutDir: true },
});
