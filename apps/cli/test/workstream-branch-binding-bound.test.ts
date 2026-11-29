import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  branchBindingRefusal,
  localBranches,
  withBranchBinding,
} from "../src/workstream-branch-binding-bound.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const workstream = `wks_${"a".repeat(24)}`;

function fullBindings() {
  return {
    schemaVersion: 1 as const,
    defaultBranch: "main",
    bindings: Object.fromEntries(
      Array.from({ length: 256 }, (_, index) => [`branch-${index}`, workstream]),
    ),
  };
}

describe("keeping the branch bindings within their bound", () => {
  it("adds a binding while the file has room, without asking Git", async () => {
    const outcome = await withBranchBinding(
      () => Promise.reject(new Error("Git must not run while the file has room.")),
      { schemaVersion: 1, defaultBranch: "main", bindings: {} },
      "feature",
      workstream,
    );
    expect(outcome).toEqual({
      kind: "bound",
      bindings: { schemaVersion: 1, defaultBranch: "main", bindings: { feature: workstream } },
    });
  });

  it("tells a full file apart from branches Git could not list", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-branch-bound-"));
    roots.push(root);
    // Outside a repository Git cannot list branches.
    const unlisted = await withBranchBinding(
      () => localBranches(root),
      fullBindings(),
      "one-more",
      workstream,
    );
    expect(unlisted).toEqual({ kind: "unlisted" });

    const listingFailed = branchBindingRefusal({ kind: "unlisted" });
    expect(listingFailed).toMatchObject({ code: "knowledge_reconciliation_conflict" });
    expect(listingFailed.message).toContain("Git could not list the branches");
    expect(listingFailed.message).toContain("Retry");
    expect(listingFailed.message).not.toContain("Delete");

    const full = branchBindingRefusal({ kind: "full" });
    expect(full.message).toContain("Delete merged local branches");
    expect(full.message).not.toContain("could not list");
  });
});
