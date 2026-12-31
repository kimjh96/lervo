import { describe, expect, it } from "vitest";

import { readMainPassedPush } from "../lib/ci-main-passed-push.mjs";

const commit = (letter) => letter.repeat(40);
const revision = commit("f");
const run = (sha, overrides = {}) => ({
  event: "push",
  head_branch: "main",
  head_repository: { full_name: "o/r" },
  status: "completed",
  conclusion: "success",
  head_sha: sha,
  ...overrides,
});
const read = (runs, earlier) => {
  const paths = [];
  return readMainPassedPush({
    api: async (path) => {
      paths.push(path);
      return { workflow_runs: runs };
    },
    repository: "o/r",
    revision,
    isAncestor: (sha, head) => head === revision && earlier.includes(sha),
  }).then((answer) => ({ answer, paths }));
};

describe("the last passed main push (ADR-1044)", () => {
  it("answers the newest passed run on an earlier commit", async () => {
    const { answer, paths } = await read(
      [run(revision), run(commit("d")), run(commit("b")), run(commit("a"))],
      [revision, commit("a"), commit("b")],
    );
    // A pass of this very commit narrows nothing, and `d` is a newer push's, not an ancestor.
    expect(answer).toEqual({ status: "read", base: commit("b") });
    expect(paths).toEqual([
      "repos/o/r/actions/workflows/code-quality.yml/runs?branch=main&status=success&per_page=100",
    ]);
  });

  it("takes only a completed pass of this repository's own check of main", async () => {
    for (const other of [
      { event: "schedule" },
      { event: "pull_request" },
      { head_branch: "feature" },
      { event: "workflow_dispatch", head_branch: "feature" },
      { head_repository: { full_name: "fork/r" } },
      { head_repository: null },
      { status: "in_progress" },
      { conclusion: "cancelled" },
      { head_sha: "main" },
    ]) {
      const sha = other.head_sha ?? commit("a");
      expect((await read([run(sha, other)], [sha])).answer, JSON.stringify(other)).toEqual({
        status: "none",
      });
    }
    expect((await read([], [])).answer).toEqual({ status: "none" });
    // The landing step dispatches the check of its own merge (ADR-1192).
    const dispatched = run(commit("a"), { event: "workflow_dispatch" });
    expect((await read([dispatched], [commit("a")])).answer).toEqual({
      status: "read",
      base: commit("a"),
    });
  });

  it("tells an answer it cannot read from one that lists no pass", async () => {
    const answer = (api) =>
      readMainPassedPush({ api, repository: "o/r", revision, isAncestor: () => true });
    expect(
      await answer(async () => {
        throw new Error("refused");
      }),
    ).toEqual({ status: "unread", detail: "refused" });
    for (const page of [null, {}, { workflow_runs: null }])
      expect(await answer(async () => page)).toEqual({
        status: "unread",
        detail: "the answer holds no run list",
      });
  });
});
