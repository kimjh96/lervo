import { describe, expect, it } from "vitest";

import { rerunScope } from "../lib/ci-rerun-scope.mjs";
import { selectCiTests } from "../lib/ci-test-selection.mjs";

// core <- cli; the contract <- cli and ade; scripts/release names the CLI.
const workspace = {
  packages: {
    "packages/core": { name: "@lervo/core", dependencies: [] },
    "packages/session-host-contract": { name: "@lervo/session-host-contract", dependencies: [] },
    "apps/cli": {
      name: "@lervo/cli",
      dependencies: ["@lervo/core", "@lervo/session-host-contract"],
    },
    "apps/ade": { name: "@lervo/ade", dependencies: ["@lervo/session-host-contract"] },
  },
  scripts: { "scripts/quality": [], "scripts/release": ["apps/cli"], "scripts/evaluation": [] },
  imports: {},
  packageTests: {},
};
const quality = (name) => `scripts/quality/${name}`;
const fileUsers = new Map([
  ["text.mjs", [quality("format.mjs"), "apps/cli/scripts/build.mjs"]],
  ["format.mjs", ["packages/core/test/format.test.ts", quality("test/format.test.mjs")]],
  ["format.test.mjs", ["apps/ade/src/never.ts"]],
  ["probe.mjs", ["packages/core/test/fixture.ts"]],
  ["loop.mjs", [quality("format.mjs"), quality("loop.mjs")]],
  ["isolation.mjs", [quality("lib/test-user-state.mjs")]],
  ["ci-ade-scope.mjs", [quality("lib/ci-verification-plan.mjs")]],
  ["ci-verification-plan.mjs", [quality("ci-plan.mjs")]],
]);
const scope = (ownPaths, mainPaths) =>
  rerunScope({
    ownPaths,
    mainPaths,
    own: selectCiTests({ eventName: "pull_request", paths: ownPaths, workspace }),
    workspace,
    fileUsers,
  });
const units = (...scopes) => scope(...scopes).selection.testUnits;
const everything = ["package.json"];

describe("the scope of a rerun after a pass (ADR-1035)", () => {
  it("runs only scripts/quality when main changed nothing that reaches the pull request", () => {
    expect(scope(["packages/core/src/a.ts"], ["packages/core/src/b.ts"])).toEqual({
      ade: false,
      selection: {
        testSelection: "affected",
        testUnits: ["scripts/quality"],
        testSelectionReason: "main_reach",
      },
    });
  });

  it("runs what a path both changed affects, within the pull request's own selection", () => {
    expect(units(["packages/core/src/a.ts"], ["packages/core/src/a.ts"])).toEqual([
      "apps/cli",
      "packages/core",
      "scripts/quality",
      "scripts/release",
    ]);
    // main's change to a shared input reaches the CLI, which this pull request does not affect.
    expect(units(["scripts/evaluation/a.mjs"], [quality("text.mjs")])).toEqual(["scripts/quality"]);
  });

  it("narrows a full selection to what main reaches", () => {
    expect(units(everything, [".github/workflows/code-quality.yml"])).toEqual([
      "scripts/distribution",
      "scripts/quality",
      "scripts/release",
    ]);
    expect(units(everything, ["eslint.config.js"])).toEqual([
      "scripts/distribution",
      "scripts/quality",
    ]);
  });

  it("follows a changed check to the tests that use it", () => {
    // A test that names it runs by itself; the code that uses it counts as changed.
    expect(units(everything, [quality("format.mjs")])).toEqual([
      "packages/core/test/format.test.ts",
      "scripts/quality",
    ]);
    expect(units(everything, [quality("text.mjs")])).toEqual([
      "apps/cli",
      "packages/core/test/format.test.ts",
      "scripts/quality",
      "scripts/release",
    ]);
    // A test helper can serve any test of its unit.
    expect(units(everything, [quality("probe.mjs")])).toEqual(["packages/core", "scripts/quality"]);
    expect(units(everything, [quality("loop.mjs")])).toContain("packages/core/test/format.test.ts");
    // Tests of the directory always run, and nothing outside it loads them.
    expect(units(everything, [quality("test/format.test.mjs")])).toEqual(["scripts/quality"]);
    // The planner chooses tests; it does not change what they answer.
    expect(units(everything, [quality("lib/ci-ade-scope.mjs")])).toEqual(["scripts/quality"]);
  });

  it("runs a reached test file inside an own unit, and an own test's reached unit, once", () => {
    expect(units(["packages/core/src/a.ts"], [quality("format.mjs")])).toEqual([
      "packages/core/test/format.test.ts",
      "scripts/quality",
    ]);
    expect(
      units(["packages/core/src/a.ts"], ["packages/core/src/a.ts", quality("format.mjs")]),
    ).toEqual(["apps/cli", "packages/core", "scripts/quality", "scripts/release"]);
  });

  it("keeps the own selection when main reaches every test", () => {
    const own = selectCiTests({
      eventName: "pull_request",
      paths: ["packages/core/src/a.ts"],
      workspace,
    });
    for (const path of [
      "pnpm-lock.yaml",
      quality("ci-vitest.config.mjs"),
      quality("lib/test-user-state.mjs"),
      quality("isolation.mjs"),
    ]) {
      expect(scope(["packages/core/src/a.ts"], [path]).selection, path).toEqual(own);
      expect(scope(everything, [path]).selection.testSelection, path).toBe("full");
    }
  });

  it("verifies the ADE again only when both sides changed what its jobs read", () => {
    const contract = "packages/session-host-contract/src/a.ts";
    expect(scope(["apps/ade/src/a.ts"], ["packages/core/src/b.ts"]).ade).toBe(false);
    expect(scope(["packages/core/src/a.ts"], [contract]).ade).toBe(false);
    expect(scope(["apps/ade/src/a.ts"], ["package.json"]).ade).toBe(true);
    const both = scope([contract], ["apps/ade/src/b.ts"]);
    expect(both.ade).toBe(true);
    // The ADE's own tests run; the CLI, which only depends on the contract, was not reached.
    expect(both.selection.testUnits).toEqual([
      "apps/ade",
      "packages/session-host-contract",
      "scripts/quality",
    ]);
    // A shared root file main changed reaches the ADE jobs of a pull request with only root files.
    expect(scope(["package.json"], ["apps/ade/src/b.ts"]).ade).toBe(true);
  });
});
