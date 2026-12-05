import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ciTestInclude,
  namedPackages,
  namedUnits,
  readCiTestWorkspace,
  selectCiTests,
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
    // Declares no dependency on the CLI, but its tests run the CLI's built bundle.
    "apps/runtime": { name: "@lervo/runtime", dependencies: [] },
  },
  scripts: {
    "scripts/quality": [],
    "scripts/release": ["apps/cli"],
    "scripts/evaluation": [],
  },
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
        "scripts/quality",
        "scripts/release",
      ],
      testSelectionReason: "affected_units",
    });
    expect(select(["apps/ade/src/app.tsx"]).testUnits).toEqual(["apps/ade", "scripts/quality"]);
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

  it("runs the recorded readers of root files and documentation without their dependents", () => {
    expect(select([".prettierignore"]).testUnits).toEqual([
      "packages/repository-knowledge-runtime",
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
