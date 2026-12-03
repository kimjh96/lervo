import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  branchBindingRefusal,
  branchesInUse,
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
    expect(full.message).toContain("Delete local branches you no longer need");
    expect(full.message).not.toContain("could not list");
  });

  it("frees the bindings of merged branches no worktree has checked out", async () => {
    const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-branch-use-")));
    roots.push(base);
    const root = resolve(base, "repo");
    const git = (cwd: string, ...arguments_: string[]) =>
      execFileSync(
        "git",
        ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...arguments_],
        { encoding: "utf8" },
      ).trim();
    git(base, "init", "-q", "--bare", "-b", "main", resolve(base, "origin.git"));
    git(base, "init", "-q", "-b", "main", root);
    git(root, "remote", "add", "origin", resolve(base, "origin.git"));
    git(root, "commit", "-q", "--allow-empty", "-m", "base");
    git(root, "push", "-q", "-u", "origin", "main");
    const branch = (name: string, from = "main") => {
      git(root, "branch", name, from);
      git(root, "switch", "-q", name);
      git(root, "commit", "-q", "--allow-empty", "-m", name);
      git(root, "switch", "-q", "main");
    };
    branch("landed");
    branch("open-work");
    branch("upstream-landed");
    git(root, "merge", "-q", "--ff-only", "landed");
    git(root, "push", "-q", "--force", "origin", "upstream-landed:main");
    git(root, "fetch", "-q", "origin");
    git(root, "branch", "being-read", "main");
    git(root, "worktree", "add", "-q", resolve(base, "reader"), "being-read");
    // A merged branch a worktree has checked out keeps its binding, and so does the default.
    expect([...(await branchesInUse(root, "main"))!].sort()).toEqual([
      "being-read",
      "main",
      "open-work",
    ]);
    expect(await branchesInUse(base, "main")).toBeNull();
  });
});
