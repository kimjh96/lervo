import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLateImports } from "../lib/ci-proof-late-imports.mjs";
import { ModuleComparison, workspaceEntries } from "../lib/ci-proof-modules.mjs";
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
const entries = workspaceEntries({ "@lervo/two": `/root/${OTHER}` }, "/root");

const base = {
  [TEST]: `import "../src/start.js";\nconst { plain } = await import("../src/plain.js");\n`,
  [START]: `import { view } from "./view.js";\nexport const start = () => view();\n`,
  [FOLDER]: `export const folder = () => 1;\n`,
  [VIEW]: `import { lazy } from "react";
export const view = () => lazy(() => import("./sheet.js"));
export const broken = () =>
  import(
    "@lervo/two"
  );
`,
  [LAZY]: `import {\n  part,\n} from "./part";\nimport { folder } from "./folder";\nexport default () => part(folder());\n`,
  [PART]: `import style from "./part.module.css";\nexport const part = (name: string) => style[name];\n`,
  [STYLE]: `.a {}\n`,
  [OTHER]: `export const two = () => 2;\n`,
  [PLAIN]: `export const plain = () => 1;\nexport const kept = new Map<string, typeof import("./kinds.js")>();\n`,
  "apps/one/src/kinds.ts": `export const kinds = 1;\n`,
  "apps/one/src/alone.ts": `export const alone = 1;\n`,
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
    const comparison = new ModuleComparison({ trees, entries });
    return createLateImports({ trees, entries, comparison }).changedFor(new Set(inputs));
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
    ["types alone", { [PART]: base[PART].replace("name: string", "name: keyof typeof style") }],
    ["a module that only a type names", { "apps/one/src/kinds.ts": `export const kinds = 2;\n` }],
    ["a module that nothing imports", { "apps/one/src/alone.ts": `export const alone = 2;\n` }],
    ["a module that is new", { "apps/one/src/new.ts": `export const added = 2;\n` }],
  ])("leaves out a change to %s", async (_name, files) => {
    expect(await changedFor([...loaded, PLAIN], files)).toBeNull();
  });
});
