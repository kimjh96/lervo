import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { COMPARE_FILE_LIMIT, readComparison } from "../lib/ci-compared-paths.mjs";
import { gitTree } from "./fixtures/github-git-tree.mjs";

const repository = "kimjh96/lervo";
const [base, head, mergeBase] = ["a", "b", "c"].map((digit) => digit.repeat(40));
const comparePath = `repos/${repository}/compare/${base}...${head}`;
const treePath = (revision) => `repos/${repository}/git/trees/${revision}?recursive=1`;
const listed = (count) =>
  Array.from({ length: count }, (_, index) => ({ filename: `docs/${index}.md` }));

/** Reads the comparison from `answers`, one body per path, and returns it with the calls made. */
async function read(answers) {
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    if (!(path in answers)) throw new Error(`no answer: ${path}`);
    return answers[path];
  };
  return { calls, comparison: await readComparison({ api, repository, base, head }) };
}

const cutOff = {
  status: "diverged",
  merge_base_commit: { sha: mergeBase },
  files: listed(COMPARE_FILE_LIMIT),
};

describe("the paths of a comparison", () => {
  it("takes a list below the limit as whole, with both names of a rename", async () => {
    const files = [
      ...listed(COMPARE_FILE_LIMIT - 2),
      { filename: "b/new.ts", previous_filename: "b/old.ts" },
    ];
    const { calls, comparison } = await read({ [comparePath]: { ...cutOff, files } });
    assert.deepEqual(calls, [comparePath]);
    assert.equal(comparison.status, "diverged");
    assert.equal(comparison.mergeBase, mergeBase);
    assert.deepEqual(comparison.files.slice(-2), ["b/new.ts", "b/old.ts"]);
    assert.equal(comparison.files.length, COMPARE_FILE_LIMIT);
  });

  it("reads a list at the limit from the trees of the merge base and the head", async () => {
    const { calls, comparison } = await read({
      [comparePath]: cutOff,
      [treePath(mergeBase)]: gitTree(["same.md", "a/edited.md", "a/run.sh", "a/old.md"]),
      [treePath(head)]: gitTree(["same.md", "a/edited.md", "a/run.sh", "a/new.md", "b/c/d.md"], {
        "a/edited.md": { sha: "another blob" },
        "a/run.sh": { mode: "100755" },
      }),
    });
    assert.deepEqual(calls, [comparePath, treePath(mergeBase), treePath(head)]);
    assert.deepEqual(comparison.files.toSorted(), [
      "a/edited.md",
      "a/new.md",
      "a/old.md",
      "a/run.sh",
      "b/c/d.md",
    ]);
  });

  it("names the cause when the paths cannot all be read", async () => {
    const whole = gitTree(["a.md"]);
    for (const [cause, answers] of [
      [/^compare_files_missing: /u, { [comparePath]: { status: "ahead" } }],
      [
        /^compare_merge_base_missing: /u,
        { [comparePath]: { ...cutOff, merge_base_commit: undefined } },
      ],
      [
        /^git_tree_incomplete: c/u,
        { [comparePath]: cutOff, [treePath(mergeBase)]: { ...whole, truncated: true } },
      ],
      [
        /^git_tree_incomplete: b/u,
        { [comparePath]: cutOff, [treePath(mergeBase)]: whole, [treePath(head)]: {} },
      ],
    ])
      await assert.rejects(read(answers), ({ message }) => cause.test(message));
  });
});
