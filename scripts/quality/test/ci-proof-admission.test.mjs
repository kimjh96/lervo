import { describe, expect, it } from "vitest";

import { withoutProven } from "../lib/ci-proof-admission.mjs";

const UNITS = { testSelection: "affected", testUnits: ["packages/one"], testSelectionReason: "u" };
const CHANGE = {
  proofs: "on",
  eventName: "pull_request",
  headRef: "haru/a",
  landedPush: null,
  paths: ["packages/one/src/index.ts"],
};
const selects = (over = {}, selection = UNITS) =>
  withoutProven(selection, { ...CHANGE, ...over }).testSelection;
const whole = (forced) => ({ status: "whole", reason: "r", forced });

describe("which runs test only what has no proof (ADR-1211, decision 5)", () => {
  it("is a pull request and a landing once the variable is on, and keeps the units to compare", () => {
    expect(withoutProven(UNITS, CHANGE)).toEqual({ ...UNITS, testSelection: "unproven" });
    expect(selects({ headRef: "landing/1" })).toBe("unproven");
    for (const proofs of [undefined, "", "observe", "off", "true"])
      expect(selects({ proofs })).toBe("affected");
  });

  it("is a push to main only when nothing asks it for every test", () => {
    const push = { eventName: "push", headRef: undefined };
    const full = {
      testSelection: "full",
      testUnits: [],
      testSelectionReason: "not_a_pull_request",
    };
    expect(selects({ ...push, landedPush: whole(false) }, full)).toBe("unproven");
    for (const landedPush of [whole(true), null])
      expect(selects({ ...push, landedPush }, full)).toBe("full");
  });

  it("is never a release candidate, a probe, or the daily run", () => {
    expect(selects({ headRef: "lervo/release-cli" })).toBe("affected");
    for (const eventName of ["workflow_dispatch", "schedule"])
      expect(selects({ eventName })).toBe("affected");
  });

  it.each([
    "scripts/quality/ci-proof-choose.mjs",
    "scripts/quality/lib/ci-proof-comparison.mjs",
    "scripts/quality/lib/ci-proof-admission.mjs",
    "scripts/quality/lib/ci-verification-plan.mjs",
    "scripts/quality/lib/ci-test-sequencer.mjs",
  ])("is never a change to what records, compares, or chooses: %s", (path) => {
    expect(selects({ paths: [...CHANGE.paths, path] })).toBe("affected");
  });

  it("needs to know what changed and what a red main reaches", () => {
    expect(selects({ paths: null })).toBe("affected");
    for (const reason of ["workspace_unreadable", "main_red_unreadable", "main_red_not_tests"])
      expect(selects({}, { ...UNITS, testSelection: "full", testSelectionReason: reason })).toBe(
        "full",
      );
  });
});
