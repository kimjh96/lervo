import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { changedPaths } from "../lib/landing-git-diff.mjs";
import { LandingGitError } from "../lib/landing-git-merge.mjs";

/** A Git port that answers each command by its first word and records what it ran. */
function gitThat(answers) {
  const ran = [];
  const git = (args) => {
    ran.push(args[0]);
    return { status: 0, stdout: "", stderr: "", ...answers[args[0]] };
  };
  return { git, ran };
}

describe("the paths two commits differ in", () => {
  it("fetches what is not here and reads every path as it is written", () => {
    const { git, ran } = gitThat({
      "cat-file": { status: 1 },
      diff: { stdout: "docs/a b.md\0scripts/ë.mjs\0" },
    });
    assert.deepEqual(changedPaths({ git, before: "a", after: "b" }), [
      "docs/a b.md",
      "scripts/ë.mjs",
    ]);
    assert.deepEqual(ran, ["cat-file", "cat-file", "fetch", "diff"]);
  });

  it("never answers with no path when Git gave no answer", () => {
    const { git } = gitThat({ diff: { status: 128, stderr: "fatal: bad object" } });
    assert.throws(() => changedPaths({ git, before: "a", after: "b" }), LandingGitError);
  });
});
