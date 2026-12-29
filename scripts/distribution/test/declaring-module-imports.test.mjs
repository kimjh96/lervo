import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, expect, it } from "vitest";

import { declaringModuleImportsPlugin } from "../lib/declaring-module-imports.mjs";

const { build } = createRequire(new URL("../../../apps/cli/package.json", import.meta.url))(
  "esbuild",
);
const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const manifest = (name, exports) => JSON.stringify({ name, type: "module", exports });

/** A workspace whose package `one` re-exports by star, by name, and from package `two`. */
const workspace = {
  "packages/one/package.json": manifest("@lervo/one", {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./part": { import: "./dist/part.js" },
  }),
  "packages/one/dist/index.js": [
    'export * from "./light.js";',
    'export * from "./heavy.js";',
    'export * from "./index.js";',
    'export { inner as outer } from "./renamed.js";',
    'import { passed } from "./passed.js";',
    "export { passed };",
    'export { two } from "@lervo/two";',
    "export const { own, nested: [, deep], ...rest } = {",
    "  own: 'index', nested: [0, 'index'], left: 'index',",
    "};",
  ].join("\n"),
  "packages/one/dist/light.js": [
    "export const light = () => 'light';",
    "export const own = 'star', deep = 'star', rest = 'star';",
    "export default function named() {}",
  ].join("\n"),
  "packages/one/dist/heavy.js": "export class Heavy {}\nexport const named = 'heavy';\n",
  "packages/one/dist/renamed.js": "const inner = 'inner';\nexport { inner };\n",
  "packages/one/dist/passed.js": "export function passed() {\n  return 'passed';\n}\n",
  "packages/one/dist/part.js": "export const part = 'part';\n",
  "packages/two/package.json": manifest("@lervo/two", { ".": { import: "./dist/index.js" } }),
  "packages/two/dist/index.js": "export const two = 2;\n",
};

async function bundle(source) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-declaring-modules-"));
  roots.push(root);
  const files = { ...workspace, "apps/cli/src/entry.ts": source };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
  }
  const outfile = resolve(root, "out.mjs");
  const { metafile } = await build({
    absWorkingDir: root,
    alias: {
      "@lervo/one": resolve(root, "packages/one/dist/index.js"),
      "@lervo/two": resolve(root, "packages/two/dist/index.js"),
    },
    entryPoints: ["apps/cli/src/entry.ts"],
    outfile,
    bundle: true,
    format: "esm",
    logLevel: "silent",
    metafile: true,
    plugins: [declaringModuleImportsPlugin(root)],
  });
  return {
    inputs: Object.keys(metafile.inputs),
    text: await readFile(outfile, "utf8"),
    module: await import(pathToFileURL(outfile).href),
  };
}

it("imports each name from the module that declares it, and loads no other module of the package", async () => {
  const { inputs, module } = await bundle(
    [
      'import { light, outer as renamed, passed, two, type Heavy } from "@lervo/one";',
      "export const seen: unknown[] = [light(), renamed, passed(), two];",
      "export type Kept = Heavy;",
    ].join("\n"),
  );
  expect(module.seen).toEqual(["light", "inner", "passed", 2]);
  expect(inputs.toSorted()).toEqual([
    "apps/cli/src/entry.ts",
    "packages/one/dist/light.js",
    "packages/one/dist/passed.js",
    "packages/one/dist/renamed.js",
    "packages/two/dist/index.js",
  ]);
});

it("takes a destructured export for the module's own, over a star's export of the same name", async () => {
  const { module } = await bundle(
    'import { own, deep, rest } from "@lervo/one";\nexport const seen = [own, deep, rest];\n',
  );
  expect(module.seen).toEqual(["index", "index", { left: "index" }]);
});

it("does not take a default export's own name for an export", async () => {
  const { module } = await bundle(
    'import { named } from "@lervo/one";\nexport const seen = named;\n',
  );
  expect(module.seen).toBe("heavy");
});

it("leaves an import it cannot follow as written", async () => {
  const { inputs, module } = await bundle(
    'import * as one from "@lervo/one";\nexport const seen = one.light();\n',
  );
  expect(module.seen).toBe("light");
  expect(inputs).toContain("packages/one/dist/index.js");
  // esbuild itself names a missing export; the plugin neither hides it nor invents one.
  await expect(
    bundle('import { absent } from "@lervo/one";\nexport const seen = absent;\n'),
  ).rejects.toThrow(/No matching export .* "absent"/u);
});
