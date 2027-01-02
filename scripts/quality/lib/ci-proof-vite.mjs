// The Vite that Vitest runs (ADR-1183, step 3). This repository does not depend on Vite itself, so
// it is found from Vitest, and with it the configuration the tests really use.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const VITEST_CONFIGURATION = "vitest.config.ts";

const vitestRequire = createRequire(createRequire(import.meta.url).resolve("vitest/node"));

/** The import aliases of the repository's Vitest configuration: import name to absolute path. */
export async function readVitestAliases(root) {
  const { loadConfigFromFile } = await import(pathToFileURL(vitestRequire.resolve("vite")).href);
  const { config } = await loadConfigFromFile(
    { command: "serve", mode: "test" },
    resolve(root, VITEST_CONFIGURATION),
  );
  return config.resolve.alias;
}
