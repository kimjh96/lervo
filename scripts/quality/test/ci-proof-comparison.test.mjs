import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { workspaceBuilders } from "../lib/ci-proof-build.mjs";
import { PROOF_ENDED_BY, createProofComparison } from "../lib/ci-proof-comparison.mjs";
import { workspaceEntries } from "../lib/ci-proof-modules.mjs";
import { compareTrees } from "../lib/ci-proof-trees.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const TEST = "packages/one/test/a.test.ts";
const LIMITS = "packages/one/src/limits.ts";
const INDEX = "packages/one/src/index.ts";
const TWO = "packages/two/src/index.ts";
const TWO_PART = "packages/two/src/part.ts";
const COMPILE = "scripts/compile.mjs";
const FLAGS = "scripts/flags.mjs";
const MANIFEST = "packages/one/package.json";
const BUILT = "packages/one/dist/index.js";
const SETUP_DATA = "packages/two/schema/first.json";
const entries = workspaceEntries(
  { "@lervo/two": `/root/${TWO}`, "@lervo/two/part": `/root/${TWO_PART}` },
  "/root",
);

const lockfile = (version, compiler = "7.1.2", platform = "1.0.0") => `lockfileVersion: "9.0"
importers:
  .:
    devDependencies:
      native-compiler:
        specifier: npm:compiler@^7
        version: compiler@${compiler}
  packages/one:
    devDependencies:
      bundler:
        specifier: ^1
        version: 1.0.0
snapshots:
  compiler@${compiler}:
    optionalDependencies:
      "@compiler/linux": ${platform}
  "@compiler/linux@${platform}": {}
  bundler@1.0.0: {}
packages:
  yaml@${version}:
    resolution: { integrity: sha512-${version} }
  "@scope/other@1.0.0":
    resolution: { integrity: sha512-other }
`;

const base = {
  [TEST]: `import { run } from "../src/index.js";`,
  [INDEX]: `export * from "./limits.js";\nexport { two } from "@lervo/two";\n`,
  [LIMITS]: `import { two } from "@lervo/two";
const LIMIT = 3;
/** Runs. */
export function run(values: string[]): number {
  const twice = (value: number) => value * 2;
  return values.map((value) => value.length + LIMIT).reduce((a, b) => a + twice(b), two());
}
export function never() {
  return "never";
}
`,
  [TWO]: `export const two = () => 2;\n`,
  "packages/one/package.json": JSON.stringify({
    name: "@lervo/one",
    version: "1.0.0",
    scripts: { build: "node ../../scripts/compile.mjs --project tsconfig.json", test: "vitest" },
    devDependencies: { bundler: "^1" },
  }),
  [COMPILE]: `import { flags } from "./flags.mjs";\nimport bundler from "native-compiler";\n`,
  [FLAGS]: `export const flags = [];\n`,
  "packages/one/fixtures/data.json": `{"a":1}`,
  "packages/one/native/addon.c": `int a;`,
  [SETUP_DATA]: "{}",
  "pnpm-lock.yaml": lockfile("2.0.0"),
  "README.md": "Read me.",
};

/** What the ledger keeps of a test that called `run` through the package's index. */
const proof = {
  file: TEST,
  inputs: [INDEX, LIMITS, TEST, TWO, "packages/one/fixtures/data.json"],
  read: ["packages/one/fixtures/data.json"],
  listings: [],
  trees: [],
  absent: [],
  dependencies: ["pnpm:yaml@2.0.0"],
  uncacheableReasons: [],
};
/** What Vitest's global setup used before the recorded test ran. */
const setup = {
  inputs: [SETUP_DATA],
  read: [SETUP_DATA],
  listings: [["packages/two/schema", "plain"]],
  trees: [],
  absent: [],
  dependencies: ["pnpm:@scope+other@1.0.0"],
  uncacheableReasons: [],
};

describe("a passed test as a proof for another tree (ADR-1183, ADR-1228)", () => {
  let repository;
  let before;
  beforeAll(async () => {
    repository = await createProofRepository();
    before = await repository.commit(base);
  });
  afterAll(() => repository.remove());

  /** The reasons that end `over` beside the recorded proof once `files` changed. */
  async function endedBy(files, over = {}, outputs = new Map(), used = setup) {
    repository.git("checkout", "--quiet", "--detach", before);
    const after = await repository.commit(files);
    const comparison = createProofComparison({
      trees: compareTrees(repository.root, before, after),
      outputs,
      setup: used,
      entries,
      builders: workspaceBuilders(repository.root),
    });
    const causes = comparison.endedBy({ ...proof, ...over });
    for (const { reason } of causes) expect(PROOF_ENDED_BY).toContain(reason);
    return causes.map(({ reason, detail }) => `${reason} ${detail}`);
  }
  const edited = (path, from, to) => {
    expect(base[path]).toContain(from);
    return { [path]: base[path].replace(from, to) };
  };

  it.each([
    ["nothing", {}],
    ["a file the test never used", { "README.md": "Other." }],
    ["a comment", edited(LIMITS, "/** Runs. */", "/** Runs the values. */")],
    ["a type", edited(LIMITS, "values: string[]", "values: readonly string[]")],
    ["a new function", { [LIMITS]: `${base[LIMITS]}export function later() {}\n` }],
    [
      "a new module that only defines things",
      {
        [INDEX]: `${base[INDEX]}export * from "./more.js";\n`,
        "packages/one/src/more.ts": `import { join } from "node:path";\nexport const MORE = new Set(["a"]);\nexport const more = () => join("a", "b");\n`,
      },
    ],
    [
      "a new part of another package that only defines things",
      {
        [INDEX]: `${base[INDEX]}export * from "@lervo/two/part";\n`,
        [TWO_PART]: `export const part = () => 1;\n`,
      },
    ],
    [
      "a version in a manifest the test did not read",
      { "packages/one/package.json": base["packages/one/package.json"].replace("1.0.0", "1.0.1") },
    ],
    ["another package's version", { "pnpm-lock.yaml": lockfile("2.0.0", "7.2.0") }],
  ])("holds after a change to %s", async (_name, files) => {
    expect(await endedBy(files)).toEqual([]);
  });

  describe("over a built file", () => {
    const outputs = new Map([[BUILT, [INDEX]]]);
    const builds = [
      ["its script", { [COMPILE]: `${base[COMPILE]}// Other.\n` }, COMPILE],
      ["what its script imports", edited(FLAGS, "[]", `["--strict"]`), FLAGS],
      ["the command that starts it", edited(MANIFEST, "--project", "--build"), MANIFEST],
      ["its compiler", { "pnpm-lock.yaml": lockfile("2.0.0", "7.2.0") }, "native-compiler"],
      [
        "what its compiler needs",
        { "pnpm-lock.yaml": lockfile("2.0.0", "7.1.2", "1.0.1") },
        "native-compiler",
      ],
    ];

    it.each(builds)("ends with a change to %s", async (_name, files, detail) => {
      const causes = [`build_changed ${detail}`];
      for (const over of [
        { inputs: [...proof.inputs, BUILT] },
        { trees: [BUILT] },
        { listings: [[BUILT, "plain"]] },
      ])
        expect(await endedBy(files, over, outputs)).toEqual(causes);
    });

    it.each(builds)("holds without one after a change to %s", async (_name, files) => {
      expect(await endedBy(files, {}, outputs)).toEqual([]);
    });

    it("holds after a change to another script of the package or another package", async () => {
      const over = { inputs: [...proof.inputs, BUILT] };
      expect(await endedBy(edited(MANIFEST, `"vitest"`, `"vitest run"`), over, outputs)).toEqual(
        [],
      );
      const other = { "pnpm-lock.yaml": lockfile("2.0.0").replace("other@1", "other@2") };
      const noSetup = { ...setup, dependencies: [] };
      expect(await endedBy(other, over, outputs, noSetup)).toEqual([]);
    });
  });

  it.each([
    [
      "a function",
      edited(LIMITS, "value.length +", "value.length -"),
      "function_changed packages/one/src/limits.ts:run",
    ],
    [
      "a function that this run of the test did not run",
      edited(LIMITS, `"never"`, `"ever"`),
      "function_changed packages/one/src/limits.ts:never",
    ],
    [
      "a named function inside another",
      edited(LIMITS, "value * 2", "value * 3"),
      "function_changed packages/one/src/limits.ts:twice",
    ],
    [
      "a function that is gone",
      edited(LIMITS, "export function run", "export function ran"),
      "function_changed packages/one/src/limits.ts:run",
    ],
    [
      "what a used name is imported from",
      edited(LIMITS, `from "@lervo/two"`, `from "./other.js"`),
      "function_changed packages/one/src/limits.ts:run",
    ],
    [
      "a value the module makes on load",
      edited(LIMITS, "LIMIT = 3", "LIMIT = 4"),
      `load_changed ${LIMITS}`,
    ],
    [
      "an export that is gone",
      edited(INDEX, `export { two } from "@lervo/two";`, ""),
      `export_changed ${INDEX}:two`,
    ],
    [
      "a new module that acts on load",
      {
        [INDEX]: `${base[INDEX]}export * from "./acts.js";\n`,
        "packages/one/src/acts.ts": `globalThis.acted = true;\n`,
      },
      "new_module_runs packages/one/src/acts.ts",
    ],
    [
      "a module behind a new one that acts on load",
      {
        [INDEX]: `${base[INDEX]}export * from "./more.js";\n`,
        "packages/one/src/more.ts": `export * from "./acts.js";\n`,
        "packages/one/src/acts.ts": `register();\n`,
      },
      "new_module_runs packages/one/src/acts.ts",
    ],
    [
      "a package the test had not loaded",
      { [INDEX]: `${base[INDEX]}export { z } from "zod";\n` },
      "new_module_runs zod",
    ],
    ["a module that is gone", { [TWO]: null }, `module_gone ${TWO}`],
    ["the test file", { [TEST]: "// other" }, `test_file_changed ${TEST}`],
    [
      "a file the test read",
      { "packages/one/fixtures/data.json": "{}" },
      "input_changed packages/one/fixtures/data.json",
    ],
    [
      "the version of a loaded package",
      { "pnpm-lock.yaml": lockfile("2.0.1") },
      "dependency_changed yaml",
    ],
    [
      "how a used package's modules are read",
      { "packages/one/package.json": `{"name":"@lervo/one","type":"commonjs"}` },
      "manifest_changed packages/one/package.json",
    ],
    [
      "the test setup",
      { "vitest.config.ts": "export default {};" },
      "setup_changed vitest.config.ts",
    ],
    [
      "the recorder",
      { "scripts/quality/lib/ci-test-input-recorder.cjs": "" },
      "setup_changed scripts/quality/lib/ci-test-input-recorder.cjs",
    ],
  ])("ends after a change to %s", async (_name, files, reason) => {
    expect(await endedBy(files)).toContain(reason);
  });

  describe("through the global setup of its run (ADR-1225)", () => {
    it.each([
      ["a file it read", { [SETUP_DATA]: "{}\n" }, `input_changed ${SETUP_DATA}`],
      [
        "a directory it listed",
        { "packages/two/schema/second.json": "{}" },
        "listing_changed packages/two/schema/second.json",
      ],
      [
        "the version of a package it used",
        { "pnpm-lock.yaml": lockfile("2.0.0").replace("other@1", "other@2") },
        "dependency_changed @scope/other",
      ],
    ])("ends after a change to %s", async (_name, files, cause) => {
      expect(await endedBy(files)).toEqual([`setup_changed ${cause}`]);
    });

    it("ends when nobody recorded the setup, whatever changed", async () => {
      expect(await endedBy({}, {}, new Map(), null)).toEqual(["setup_unrecorded global setup"]);
    });

    it("ends after any change when something the setup used was not seen", async () => {
      const used = { ...setup, uncacheableReasons: ["unobserved_child"] };
      const files = { "packages/one/README.md": "Other.\n" };
      expect(await endedBy(files)).toEqual([]);
      expect(await endedBy(files, {}, new Map(), used)).toEqual([
        "setup_changed unseen_input unobserved_child: packages/one/README.md",
      ]);
      expect(await endedBy({}, {}, new Map(), used)).toEqual([]);
    });

    it("ends with the maker of a built file the setup used, unless its sources name makers", async () => {
      const used = { ...setup, inputs: [BUILT], read: [BUILT] };
      const files = { [COMPILE]: `${base[COMPILE]}// Other.\n` };
      const flags = edited(FLAGS, "[]", `["--strict"]`);
      const ended = (changed, sources) => endedBy(changed, {}, new Map([[BUILT, sources]]), used);
      expect(await ended(files, [INDEX])).toEqual([`build_changed ${COMPILE}`]);
      expect(await ended(files, [INDEX, COMPILE])).toEqual([
        `setup_changed input_changed ${COMPILE}`,
      ]);
      expect(await ended(flags, [INDEX, COMPILE])).toEqual([]);
    });
  });

  it("ends when a module that the test may load late has changed (ADR-1228)", async () => {
    const later = "packages/one/src/later.ts";
    const files = { [INDEX]: `export const load = () => import("./later.js");\n`, [later]: "1;\n" };
    repository.git("checkout", "--quiet", "--detach", before);
    const started = await repository.commit(files);
    const comparison = createProofComparison({
      trees: compareTrees(repository.root, started, await repository.commit({ [later]: "2;\n" })),
      outputs: new Map(),
      setup,
      entries,
      builders: workspaceBuilders(repository.root),
    });
    expect(comparison.endedBy(proof)).toEqual([{ reason: "late_import_changed", detail: later }]);
    expect(comparison.endedBy({ ...proof, inputs: [TEST, LIMITS] })).toEqual([]);
  });

  it("ends when a listed built directory follows a source whose text changed", async () => {
    const outputs = new Map([["packages/one/dist", [LIMITS]]]);
    const over = { inputs: [], listings: [["packages/one/dist", "plain", []]] };
    expect(await endedBy(edited(LIMITS, `"never"`, `"ever"`), over, outputs)).toEqual([
      `listing_changed ${LIMITS}`,
    ]);
  });

  it("counts a module by its bytes when a process read it", async () => {
    const files = edited(LIMITS, "/** Runs. */", "/** Runs the values. */");
    expect(await endedBy(files)).toEqual([]);
    expect(await endedBy(files, { read: [LIMITS] })).toEqual([`input_changed ${LIMITS}`]);
  });

  it("answers the same with the functions of one run and without any (ADR-1228)", async () => {
    const files = edited(LIMITS, `"never"`, `"ever"`);
    const modules = new Map([[LIMITS, ["", "run", "twice"]]]);
    const without = await endedBy(files, { modules: null });
    expect(without).toEqual([`function_changed ${LIMITS}:never`]);
    expect(await endedBy(files, { modules })).toEqual(without);
  });

  it("ends by a listing, a copied tree, and a path that appeared", async () => {
    const files = { "packages/one/fixtures/new/b.json": "{}" };
    const listing = (kind, path = "packages/one/fixtures") => ({ listings: [[path, kind, []]] });
    expect(await endedBy(files, listing("plain"))).toEqual([
      "listing_changed packages/one/fixtures/new/b.json",
    ]);
    expect(await endedBy(files, listing("recursive", "packages"))).toEqual([
      "listing_changed packages/one/fixtures/new/b.json",
    ]);
    // A plain listing of the folder above shows the same names.
    expect(await endedBy(files, listing("plain", "packages/one"))).toEqual([]);
    expect(await endedBy(files, { trees: ["packages/one/fixtures"] })).toEqual([
      "tree_changed packages/one/fixtures/new/b.json",
    ]);
    expect(await endedBy(files, { absent: ["packages/one/fixtures/new"] })).toEqual([
      "absent_path_appeared packages/one/fixtures/new",
    ]);
  });

  it("takes a built file for its sources, and an unnamed source for its whole package", async () => {
    const built = "packages/one/dist/limits.js";
    const addon = "packages/one/dist/native/addon.node";
    const outputs = new Map([
      [built, [LIMITS]],
      [addon, []],
    ]);
    const inputs = [built, addon];
    const files = edited(LIMITS, `"never"`, `"ever"`);
    // The built file may keep what the source's parts leave out, so the source counts by its bytes.
    expect(await endedBy(files, { inputs: [built] }, outputs)).toEqual([`input_changed ${LIMITS}`]);
    expect(await endedBy({ "packages/one/native/addon.c": "int b;" }, { inputs }, outputs)).toEqual(
      ["input_changed packages/one/native/addon.c"],
    );
  });

  it.each([
    "unobserved_child",
    "git_in_repository",
    "network",
    "module_graph_unavailable",
    "unobserved_input",
    "untracked_input",
  ])("ends a proof with an input hidden as %s after any change (ADR-1227)", async (reason) => {
    const unseen = { uncacheableReasons: ["host_state", reason] };
    // No input of the proof lies near this file: what hid the input may have read it all the same.
    expect(await endedBy({ "scripts/far/away.mjs": "1;" }, unseen)).toEqual([
      `unseen_input ${reason}: scripts/far/away.mjs`,
    ]);
    expect(await endedBy({}, unseen)).toEqual([]);
  });

  it("keeps a proof whose ledger only says that an input lies outside the tree", async () => {
    const outside = { uncacheableReasons: ["host_state", "shard_written_input"] };
    expect(await endedBy({ "scripts/far/away.mjs": "1;" }, outside)).toEqual([]);
  });

  it("ends when the runner's own tools differ", async () => {
    expect(await endedBy({}, { environmentChanged: "node v22 is node v24" })).toEqual([
      "environment_changed node v22 is node v24",
    ]);
  });
});
