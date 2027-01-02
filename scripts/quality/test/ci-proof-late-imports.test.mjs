import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLateImports } from "../lib/ci-proof-late-imports.mjs";
import { workspaceEntries } from "../lib/ci-proof-modules.mjs";
import { compareTrees } from "../lib/ci-proof-trees.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const TEST = "apps/one/test/a.test.ts";
const START = "apps/one/src/start.ts";
const VIEW = "apps/one/src/view.tsx";
const LAZY = "apps/one/src/sheet.tsx";
const PART = "apps/one/src/part.ts";
const FOLDER = "apps/one/src/folder/index.ts";
const STYLE = "apps/one/src/part.module.css";
const OTHER = "packages/two/src/index.ts";
const PLAIN = "apps/one/src/plain.ts";
/** Packages without an alias in this tree: one that a late module loads, and one loaded late. */
const LOOK = "packages/look/src/button.ts";
const SIZES = "packages/sizes/src/index.ts";
const MOTION = "packages/motion/src/motion.css";
const entries = workspaceEntries(
  { "@lervo/two": `/root/${OTHER}`, "@lervo/motion/motion.css": "/root/packages/motion/moved.css" },
  "/root",
);

const base = {
  [TEST]: `import "../src/start.js";\nconst { plain } = await import("../src/plain.js");\n`,
  [START]: `import { view } from "./view.js";\nexport const start = () => view();\nexport const move = () => import("@lervo/motion/motion.css");\n`,
  [FOLDER]: `export const folder = () => 1;\n`,
  [VIEW]: `import { lazy } from "react";
export const view = () => lazy(() => import("./sheet.js"));
export const broken = () =>
  import(
    "@lervo/two"
  );
`,
  [LAZY]: `import {\n  part,\n} from "./part";\nimport { folder } from "./folder";\nimport "@lervo/look";\nexport default () => part(folder());\n`,
  [PART]: `import style from "./part.module.css";\nexport const part = (name: string) => style[name];\n`,
  [STYLE]: `.a {}\n`,
  [OTHER]: `export const two = () => 2;\n`,
  [PLAIN]: `export const plain = () => 1;\nexport const kept = new Map<string, typeof import("./kinds.js")>();\n`,
  "apps/one/src/kinds.ts": `export const kinds = 1;\n`,
  "apps/one/src/alone.ts": `export const alone = 1;\n`,
  "packages/look/package.json": `{\n  "name": "@lervo/look"\n}\n`,
  "packages/look/fixtures/package.json": `{\n  "name": "@lervo/motion"\n}\n`,
  [LOOK]: `import { size } from "@lervo/sizes";\nexport const button = size;\n`,
  "packages/sizes/package.json": `{\n  "name": "@lervo/sizes"\n}\n`,
  [SIZES]: `export const size = 1;\n`,
  "packages/motion/package.json": `{\n  "name": "@lervo/motion",\n  "author": { "name": "@lervo/look" }\n}\n`,
  [MOTION]: `.a {}\n`,
};

describe("a module that a test may load later (ADR-1228)", () => {
  let repository;
  let before;
  beforeAll(async () => {
    repository = await createProofRepository();
    before = await repository.commit(base);
  });
  afterAll(() => repository.remove());

  async function changedFor(inputs, files) {
    repository.git("checkout", "--quiet", "--detach", before);
    const trees = compareTrees(repository.root, before, await repository.commit(files));
    return createLateImports({ trees, entries }).changedFor(new Set(inputs));
  }
  const loaded = [TEST, START, VIEW];

  it.each([
    ["the module itself", { [LAZY]: `export default () => 3;\n` }, LAZY],
    ["a module that it imports", { [PART]: base[PART].replace("style[name]", "style.b") }, PART],
    ["one named by its folder", { [FOLDER]: `export const folder = () => 2;\n` }, FOLDER],
    ["a file beside the code that it imports", { [STYLE]: `.b {}\n` }, STYLE],
    ["one named in a call over several lines", { [OTHER]: `export const two = () => 3;\n` }, OTHER],
    ["one that the test file imports late", { [PLAIN]: `export const plain = () => 2;\n` }, PLAIN],
    ["a module that is gone", { [LAZY]: null }, LAZY],
    [
      "types alone",
      { [PART]: base[PART].replace("name: string", "name: keyof typeof style") },
      PART,
    ],
    ["a package without an alias", { [LOOK]: `export const button = 2;\n` }, LOOK],
    ["what such a package imports", { [SIZES]: `export const size = 2;\n` }, SIZES],
    ["a part of a package without an alias", { [MOTION]: `.b {}\n` }, MOTION],
  ])("counts a change to %s", async (_name, files, path) => {
    expect(await changedFor(loaded, files)).toBe(path);
  });

  it("leaves out what the test has among its inputs, which the comparison judges itself", async () => {
    const files = { [LAZY]: `export default () => 3;\n` };
    expect(await changedFor([...loaded, LAZY], files)).toBeNull();
  });

  it("leaves out what a loaded module imports at once, which a replaced module never loads", async () => {
    expect(await changedFor([LAZY], { [PART]: base[PART].replace("style[name]", "1") })).toBeNull();
  });

  it("leaves out what only a module that the test never loaded would load", async () => {
    expect(await changedFor([START], { [LAZY]: `export default () => 3;\n` })).toBeNull();
  });

  it.each([
    ["a module that only a type names", { "apps/one/src/kinds.ts": `export const kinds = 2;\n` }],
    ["a module that nothing imports", { "apps/one/src/alone.ts": `export const alone = 2;\n` }],
    ["a module that is new", { "apps/one/src/new.ts": `export const added = 2;\n` }],
    ["a new file beside one in use", { "packages/look/src/new.ts": `export const added = 2;\n` }],
  ])("leaves out a change to %s", async (_name, files) => {
    expect(await changedFor([...loaded, PLAIN], files)).toBeNull();
  });
});
