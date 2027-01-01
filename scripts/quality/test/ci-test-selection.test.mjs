import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  RECORDED_READERS,
  TEST_REACH,
  ciTestInclude,
  importedUnits,
  namedPackages,
  namedUnits,
  readCiTestWorkspace,
  selectCiTests,
  withFailingFiles,
  withUnits,
} from "../lib/ci-test-selection.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

// core <- knowledge <- cli; ade stands alone; scripts/release names the CLI, scripts/quality nothing.
const workspace = {
  packages: {
    "packages/core": { name: "@lervo/core", dependencies: [] },
    "packages/knowledge": { name: "@lervo/knowledge", dependencies: ["@lervo/core"] },
    "apps/cli": { name: "@lervo/cli", dependencies: ["@lervo/knowledge"] },
    "apps/ade": { name: "@lervo/ade", dependencies: [] },
    // Imports core by an alias without declaring it.
    "packages/plugin": { name: "@lervo/plugin", dependencies: [] },
    // Declares no dependency on the CLI, but its tests run the CLI's built bundle.
    "apps/runtime": { name: "@lervo/runtime", dependencies: [] },
  },
  scripts: {
    "scripts/quality": [],
    "scripts/release": ["apps/cli"],
    "scripts/evaluation": [],
    "scripts/shared": [],
  },
  // Code imports outside tests, followed transitively: release imports shared.
  imports: { "scripts/release": ["scripts/shared"], "packages/plugin": ["packages/core"] },
  packageTests: {
    "apps/runtime": ["apps/cli"],
    "apps/cli": ["scripts/quality"],
  },
};
const select = (paths, eventName = "pull_request") =>
  selectCiTests({ eventName, paths, workspace });

describe("affected test selection (ADR-0725)", () => {
  it("selects a changed package and every package that depends on it", () => {
    expect(select(["packages/core/src/index.ts"])).toEqual({
      testSelection: "affected",
      testUnits: [
        "apps/cli",
        "apps/runtime",
        "packages/core",
        "packages/knowledge",
        "packages/plugin",
        "scripts/quality",
        "scripts/release",
      ],
      testSelectionReason: "affected_units",
    });
    expect(select(["apps/ade/src/app.tsx"]).testUnits).toEqual(["apps/ade", "scripts/quality"]);
  });

  it("runs the changed units and the products for a head a landing verifies again (ADR-1159)", () => {
    const near = (...paths) =>
      selectCiTests({ eventName: "pull_request", paths, workspace, reach: TEST_REACH.change });
    // The CLI is a product; knowledge, plugin, runtime and release wait for the landing.
    expect(near("packages/core/src/index.ts")).toEqual({
      testSelection: "affected",
      testUnits: ["apps/cli", "packages/core", "scripts/quality"],
      testSelectionReason: "changed_units",
    });
    // A product the change does not reach stays out.
    expect(near("apps/ade/src/app.tsx").testUnits).toEqual(["apps/ade", "scripts/quality"]);
    // What reads a changed document or release intent still runs.
    expect(
      near(".prettierignore", "docs/x.md", ".changes/minor-x.yaml", "apps/runtime/src/a.ts")
        .testUnits,
    ).toEqual([
      "apps/runtime",
      "packages/repository-knowledge-runtime/test/knowledge-output-format.test.ts",
      "scripts/evaluation",
      "scripts/quality",
      "scripts/release",
    ]);
    // It never narrows a full selection.
    expect(near("pnpm-lock.yaml", "packages/core/src/index.ts").testSelection).toBe("full");
    expect(near("scripts/quality/ci-plan.mjs").testSelection).toBe("full");
  });

  it("selects a scripts directory that changed or names a selected package", () => {
    expect(select(["scripts/evaluation/run.mjs"]).testUnits).toEqual([
      "scripts/evaluation",
      "scripts/quality",
    ]);
    expect(select(["apps/cli/src/main.ts"]).testUnits).toEqual([
      "apps/cli",
      "apps/runtime",
      "scripts/quality",
      "scripts/release",
    ]);
  });

  it("runs a package's tests when a unit they load or run changed, declared or not", () => {
    // Bora's finding: node-runtime's supervision tests run apps/cli/dist/bin.js undeclared.
    expect(select(["apps/cli/src/main.ts"]).testUnits).toContain("apps/runtime");
    // The always-selected scripts/quality pulls in nothing until it changes itself.
    expect(select(["apps/ade/src/app.tsx"]).testUnits).not.toContain("apps/cli");
    expect(select(["scripts/quality/check-docs.mjs"]).testUnits).toContain("apps/cli");
  });

  it("names only recorded readers that exist", () => {
    const root = resolve(import.meta.dirname, "../../..");
    for (const [path, readers] of Object.entries(RECORDED_READERS))
      for (const entry of [path, ...readers])
        expect(existsSync(resolve(root, entry)), entry).toBe(true);
  });

  it("runs the recorded readers of root files and documentation without their dependents", () => {
    expect(select([".prettierignore"]).testUnits).toEqual([
      "packages/repository-knowledge-runtime/test/knowledge-output-format.test.ts",
      "scripts/quality",
    ]);
    expect(select(["docs/foundation/code-convention.md", "apps/ade/src/a.ts"]).testUnits).toEqual([
      "apps/ade",
      "scripts/evaluation",
      "scripts/quality",
    ]);
    expect(
      select(["docs/specifications/execution/product-surfaces/ade-motion.md"]).testUnits,
    ).toContain("apps/ade");
    expect(select([".changes/minor-x.yaml"]).testUnits).toContain("scripts/release");
  });

  it("selects the full suite outside pull requests, outside units, and for the test toolchain", () => {
    for (const eventName of ["push", "workflow_dispatch", "schedule"])
      expect(select(["apps/ade/src/app.tsx"], eventName).testSelection).toBe("full");
    for (const [path, reason] of [
      ["pnpm-lock.yaml", "path_outside_units"],
      [".github/workflows/code-quality.yml", "path_outside_units"],
      ["tsconfig.json", "path_outside_units"],
      ["README.md", "path_outside_units"],
      ["scripts/code-convention-reviews-extra.json", "path_outside_units"],
      ["scripts/unknown/tool.mjs", "path_outside_units"],
      ["scripts/quality/lib/test-user-state-isolation.mjs", "test_toolchain_changed"],
      ["scripts/quality/lib/ci-test-selection.mjs", "test_toolchain_changed"],
      ["scripts/quality/ci-vitest.config.mjs", "test_toolchain_changed"],
      ["scripts/quality/ci-test-durations.json", "test_toolchain_changed"],
      ["packages/removed/src/index.ts", "package_unknown"],
    ])
      expect(select(["apps/ade/src/app.tsx", path])).toEqual({
        testSelection: "full",
        testUnits: [],
        testSelectionReason: reason,
      });
    expect(select(null).testSelectionReason).toBe("changed_paths_unknown");
    expect(select([]).testSelectionReason).toBe("changed_paths_unknown");
    // The shadow's own modules read finished ledgers and never change a test's result.
    expect(select(["scripts/quality/lib/ci-test-shadow-run.mjs"]).testSelection).toBe("affected");
  });

  it("follows code imports, declared or not, but never a test's or a script's names", () => {
    expect(select(["scripts/shared/hash.mjs"]).testUnits).toEqual([
      "scripts/quality",
      "scripts/release",
      "scripts/shared",
    ]);
    expect(select(["packages/core/src/a.ts"]).testUnits).toContain("packages/plugin");
    // apps/runtime's tests load the CLI, but nothing that imports apps/runtime follows from it.
    expect(select(["apps/cli/src/main.ts"]).testUnits).not.toContain("packages/plugin");
  });

  it("selects the full suite when the planner itself changes", () => {
    for (const path of [
      "scripts/quality/ci-plan.mjs",
      "scripts/quality/lib/ci-verification-plan.mjs",
      "scripts/quality/lib/ci-change-classification.mjs",
      "scripts/quality/lib/main-red-marker.mjs",
      "scripts/quality/lib/main-guard.mjs",
      "scripts/quality/lib/landing-queue.mjs",
    ])
      expect(select([path]).testSelectionReason, path).toBe("test_toolchain_changed");
  });

  it("covers every import between units in this repository", () => {
    // Orin's check: a change to any unit that code imports selects the importing unit's tests.
    const root = resolve(import.meta.dirname, "../../..");
    const real = readCiTestWorkspace(root);
    const scripts = new Set(Object.keys(real.scripts));
    const files = execFileSync("git", ["ls-files", "apps", "packages", "scripts"], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\n")
      .filter((path) => /\.(?:[cm]?[jt]sx?)$/u.test(path));
    const selected = new Map();
    const misses = [];
    for (const path of files) {
      const unit = /^((?:apps|packages|scripts)\/[^/]+)\//u.exec(path)?.[1];
      if (unit === undefined) continue;
      const text = readFileSync(resolve(root, path), "utf8");
      for (const imported of importedUnits(text, dirname(path), real.packages, scripts)) {
        if (imported === unit) continue;
        if (!selected.has(imported))
          selected.set(
            imported,
            selectCiTests({
              eventName: "pull_request",
              paths: [`${imported}/x.mjs`],
              workspace: real,
            }).testUnits,
          );
        if (!selected.get(imported).includes(unit)) misses.push(`${imported} -> ${path}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it("names a unit a test loads or runs, never one in fixture data", () => {
    const scripts = new Set(["scripts/distribution"]);
    const packages = { ...workspace.packages };
    const names = (text) => [...namedUnits(text, "apps/runtime/test", packages, scripts)];
    expect(names('spawn(resolve("apps/cli/dist/bin.js"))')).toEqual(["apps/cli"]);
    expect(names('import { x } from "../../cli/src/main.js";')).toEqual(["apps/cli"]);
    expect(names('import "../../../packages/core/src/a.js"')).toEqual(["packages/core"]);
    expect(names('vi.mock("@lervo/knowledge")')).toEqual(["packages/knowledge"]);
    expect(names('run("scripts/distribution/render.mjs")')).toEqual(["scripts/distribution"]);
    expect(names('const fixture = ["apps/ade/src/app.tsx", "@lervo/core is a name"];')).toEqual([]);
  });

  it("adds a red main's failing files that the selection does not already run", () => {
    expect(
      withFailingFiles(select(["apps/ade/src/app.tsx"]), [
        "apps/cli/test/a.test.ts",
        "apps/ade/test/b.test.ts",
        "../x.test.ts",
      ]).testUnits,
    ).toEqual(["apps/ade", "apps/cli/test/a.test.ts", "scripts/quality"]);
    expect(ciTestInclude('["apps/ade","apps/cli/test/a.test.ts"]', []).include).toEqual([
      "apps/ade/**/*.test.ts",
      "apps/cli/test/a.test.ts",
    ]);
  });

  it("adds units to an affected selection alone, each once and without its own files (ADR-1183)", () => {
    const own = withFailingFiles(select([".changes/ade/relint_x.yaml"]), [
      "apps/ade/test/b.test.ts",
      "apps/cli/test/a.test.ts",
    ]);
    expect(own.testUnits).toContain("apps/ade/test/b.test.ts");
    const { testSelection, testUnits } = withUnits(own, ["apps/ade", "packages/ui"]);
    expect(testSelection).toBe("affected");
    expect(testUnits).toEqual([
      "apps/ade",
      "apps/cli/test/a.test.ts",
      "packages/ui",
      "scripts/quality",
      "scripts/release",
    ]);
    const full = select(["unknown.file"]);
    expect(full.testSelection).toBe("full");
    expect(withUnits(full, ["apps/ade"])).toBe(full);
  });

  it("reads package names by scope or path, never by a prefix of another name", () => {
    expect([...namedPackages('import "@lervo/core"; "apps/cli/dist"', workspace.packages)]).toEqual(
      ["packages/core", "apps/cli"],
    );
    expect([
      ...namedPackages('"@lervo/core-extra" packages/core-extra', workspace.packages),
    ]).toEqual([]);
  });

  it("reads the workspace graph from tracked manifests and scripts", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-selection-"));
    roots.push(root);
    const files = {
      "packages/core/package.json": { name: "@lervo/core" },
      "apps/cli/package.json": {
        name: "@lervo/cli",
        dependencies: { "@lervo/core": "workspace:*", yaml: "^2.0.0" },
        devDependencies: { "@lervo/core": "workspace:^" },
      },
      "scripts/release/lib/pack.mjs": 'import "../../../apps/cli/dist/index.js";',
      "scripts/quality/test/a.test.mjs": "export {};",
      "apps/cli/test/run.test.ts": 'spawn("scripts/release/lib/pack.mjs"); "apps/ade/src/x.ts";',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(
        resolve(root, path),
        typeof content === "string" ? content : JSON.stringify(content),
      );
    }
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });
    expect(readCiTestWorkspace(root)).toEqual({
      packages: {
        "apps/cli": { name: "@lervo/cli", dependencies: ["@lervo/core"] },
        "packages/core": { name: "@lervo/core", dependencies: [] },
      },
      scripts: { "scripts/quality": [], "scripts/release": ["apps/cli"] },
      packageTests: { "apps/cli": ["scripts/release"] },
      imports: { "scripts/release": ["apps/cli"] },
    });
  });

  it("builds the shard include from the plan's units and refuses anything else", () => {
    const base = ["apps/**/*.test.ts"];
    expect(ciTestInclude(undefined, base)).toEqual({ include: base });
    expect(ciTestInclude("", base)).toEqual({ include: base });
    expect(ciTestInclude('["apps/ade","scripts/quality"]', base)).toEqual({
      include: ["apps/ade/**/*.test.ts", "scripts/quality/**/*.test.mjs"],
      passWithNoTests: true,
    });
    for (const written of ["[]", "{", '["../etc"]', '["apps/ade","apps/ade"]', '["apps/ade/src"]'])
      expect(() => ciTestInclude(written, base), written).toThrow("ci_test_selection_invalid");
  });
});
