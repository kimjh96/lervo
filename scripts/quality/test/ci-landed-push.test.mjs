import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { landingReceipt, readLandedPush, WHOLE_REASON } from "../lib/ci-landed-push.mjs";
import { WHOLE_MAIN_ARTIFACT, WHOLE_MAIN_INTERVAL_MS } from "../lib/ci-main-whole-run.mjs";

/** ADR-1187: which push to `main` takes the pass of the landing that made it. */

const NOW = Date.parse("2027-01-01T12:00:00Z");
const TREE = "a".repeat(40);
const own = { path: ".github/workflows/code-quality.yml", status: "completed" };
const inside = { repository: { full_name: "o/r" }, head_repository: { full_name: "o/r" } };
const landing = {
  ...own,
  ...inside,
  id: 7,
  event: "workflow_dispatch",
  conclusion: "success",
  head_branch: "landing/12-abc",
};
const whole = {
  ...own,
  id: 5,
  conclusion: "success",
  created_at: new Date(NOW - WHOLE_MAIN_INTERVAL_MS + 1).toISOString(),
};
const leftBy = (name, id, source = {}) => ({
  name,
  workflow_run: { id, head_branch: "main", repository_id: 1, head_repository_id: 1, ...source },
});

/** GitHub with one whole run of `main` and one landing, each as `with*` changes it. */
function github({ runs = {}, artifacts = {}, status = null, fails = null, failed = {} } = {}) {
  const known = { 5: whole, 7: landing, ...runs };
  const left = {
    [WHOLE_MAIN_ARTIFACT]: [leftBy(WHOLE_MAIN_ARTIFACT, 5)],
    [landingReceipt(TREE)]: [leftBy(landingReceipt(TREE), 7, { head_branch: "landing/12-abc" })],
    ...artifacts,
  };
  return async (path) => {
    if (fails && path.includes(fails)) throw new Error("HTTP 502");
    if (path === "graphql") {
      const commit = { oid: "b".repeat(40), status: { context: status, urgency: null } };
      const node = { number: 3, headRefName: "x", headRefOid: commit.oid, isDraft: false };
      const nodes = [{ ...node, commits: { nodes: [{ commit }] } }];
      return { data: { repository: { pullRequests: { nodes } } } };
    }
    const url = new URL(path, "https://api.invalid/");
    if (url.pathname.endsWith("/actions/artifacts"))
      return { artifacts: left[url.searchParams.get("name")] ?? [] };
    if (url.pathname.endsWith("/code-quality.yml/runs")) {
      assert.equal(url.searchParams.get("status"), "failure");
      const event = url.searchParams.get("event");
      const listed = failed[url.searchParams.get("branch")] ?? [];
      return { workflow_runs: listed.filter((run) => event === null || run.event === event) };
    }
    return known[url.pathname.split("/").at(-1)];
  };
}

const read = (hub, input = {}) =>
  readLandedPush({
    api: github(hub),
    repository: "o/r",
    tree: TREE,
    red: "none",
    attempt: 1,
    now: NOW,
    ...input,
  });
const reasonOf = async (hub, input) => {
  const answer = await read(hub, input);
  assert.equal(answer.status, "whole");
  return [answer.reason, answer.forced];
};

describe("a push to main and the landing that made it", () => {
  it("takes the pass of the landing that verified exactly this tree", async () => {
    assert.deepEqual(await read(), { status: "landed", run: 7 });
  });

  it("runs the whole suite once the last whole run is six hours old, or there is none", async () => {
    const due = [WHOLE_REASON.due, true];
    const old = { created_at: new Date(NOW - WHOLE_MAIN_INTERVAL_MS).toISOString() };
    assert.deepEqual(await reasonOf({ runs: { 5: { ...whole, ...old } } }), due);
    assert.deepEqual(await reasonOf({ runs: { 5: { ...whole, conclusion: "failure" } } }), due);
    assert.deepEqual(await reasonOf({ artifacts: { [WHOLE_MAIN_ARTIFACT]: [] } }), due);
  });

  it("counts no whole run of a fork or of another branch", async () => {
    for (const source of [{ head_repository_id: 2 }, { head_branch: "landing/1-a" }])
      assert.deepEqual(
        await reasonOf({
          artifacts: { [WHOLE_MAIN_ARTIFACT]: [leftBy(WHOLE_MAIN_ARTIFACT, 5, source)] },
        }),
        [WHOLE_REASON.due, true],
      );
  });

  it("verifies itself when main is red, when it runs again, and for a tree no landing had", async () => {
    assert.deepEqual(await reasonOf({}, { red: "read" }), [WHOLE_REASON.mainRed, true]);
    assert.deepEqual(await reasonOf({}, { red: "unreadable" }), [WHOLE_REASON.mainRed, true]);
    assert.deepEqual(await reasonOf({}, { attempt: 2 }), [WHOLE_REASON.rerun, true]);
    assert.deepEqual(await reasonOf({}, { tree: "c".repeat(40) }), [WHOLE_REASON.notLanded, false]);
  });

  it("takes no word but that of a landing of this repository that passed", async () => {
    for (const other of [
      { conclusion: "failure" },
      { conclusion: null, status: "in_progress" },
      { head_branch: "haru/some-fix" },
      { event: "pull_request" },
      { head_repository: { full_name: "fork/r" } },
      { path: ".github/workflows/other.yml" },
    ])
      assert.deepEqual(
        await reasonOf({ runs: { 7: { ...landing, ...other } } }),
        [WHOLE_REASON.notLanded, false],
        JSON.stringify(other),
      );
  });

  it("runs the whole suite while a head that failed alone waits to hear about main", async () => {
    const asks = (rest) => ({
      state: "PENDING",
      description: `requested review=pli_${"0".repeat(24)}${rest}`,
      createdAt: "2027-01-01T11:00:00Z",
    });
    assert.deepEqual(await reasonOf({ status: asks(" awaits-main-run=9") }), [
      WHOLE_REASON.headAwaitsMain,
      true,
    ]);
    assert.equal((await read({ status: asks("") })).status, "landed");
  });

  it("runs the whole suite once a release candidate failed after main's last whole run", async () => {
    const at = (minutes) => new Date(Date.parse(whole.created_at) + minutes * 60_000).toISOString();
    const failedRun = (minutes, name = "o/r", event = "workflow_dispatch") => ({
      event,
      created_at: at(minutes),
      head_repository: { full_name: name },
    });
    for (const branch of ["lervo/release-cli", "lervo/release-ade"]) {
      const reason = (...runs) => reasonOf({ failed: { [branch]: runs } });
      assert.deepEqual(await reason(failedRun(5)), [WHOLE_REASON.candidateFailed, true]);
      assert.deepEqual(await reason(failedRun(9, "fork/r"), failedRun(5)), [
        WHOLE_REASON.candidateFailed,
        true,
      ]);
      // The whole run that came after it has answered, and a fork's branch is no candidate. A pull
      // request run of the candidate fails without a job, whatever its dispatched check says.
      for (const run of [
        failedRun(-5),
        failedRun(5, "fork/r"),
        failedRun(5, "o/r", "pull_request"),
      ])
        assert.equal((await read({ failed: { [branch]: [run] } })).status, "landed");
    }
  });

  it("says what GitHub did not answer, and verifies itself", async () => {
    for (const fails of ["artifacts", "graphql", "status=failure", "runs/7"]) {
      const answer = await read({ fails });
      assert.equal(answer.reason, WHOLE_REASON.unread, fails);
      assert.match(answer.detail, /HTTP 502/u);
    }
  });
});
