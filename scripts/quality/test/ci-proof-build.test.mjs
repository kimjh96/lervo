import { resolve } from "node:path";

import { expect, it } from "vitest";

import { workspaceBuilders } from "../lib/ci-proof-build.mjs";

it("finds what makes the built files of this repository", () => {
  const { files, packages } = workspaceBuilders(resolve(import.meta.dirname, "../../.."));
  for (const path of [
    "scripts/distribution/compile.mjs",
    "apps/cli/scripts/build-bundle.mjs",
    "scripts/distribution/lib/repository-runtime-bundle.mjs",
    "packages/schemas/scripts/generate-validators.mjs",
    "tsconfig.base.json",
  ])
    expect(files).toContain(path);
  expect(packages).toContainEqual({ importer: ".", name: "typescript-native" });
  expect(packages).toContainEqual({ importer: "apps/cli", name: "esbuild" });
});
