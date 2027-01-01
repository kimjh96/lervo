import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { createCiVerificationPlan } from "../lib/ci-verification-plan.mjs";
import {
  classifyFailure,
  decideMainGuard,
  failedLedgerFiles,
  mergedPullRequest,
  MAIN_RED_REF,
} from "../lib/main-guard.mjs";
import { awaitGuardedRun } from "../lib/main-guard-dispatch.mjs";
import { settleOwedStop } from "../lib/main-guard-clear.mjs";
import { runMainGuard } from "../lib/main-guard-run.mjs";
import { PROOF_STOP_REF, readProofStop } from "../lib/proof-stop.mjs";
import { deleteMainRed, gitPort, readMainRed, writeMainRed } from "../lib/main-red-marker.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

const RED = "a".repeat(40);
const FIX = "c".repeat(40);
const LATER = "b".repeat(40);
const now = new Date("2026-12-05T10:00:00Z");
const decide = (overrides) =>
  decideMainGuard({
    conclusion: "failure",
    attempt: 2,
    commit: RED,
    subject: "Merge pull request #1201 from kimjh96/x",
    marker: null,
    containsRed: false,
    precedesRed: false,
    containsLastRed: false,
    parentPassed: true,
    carriesRelease: false,
    kind: "tests",
    tagged: false,
    failedJobs: ["Tests (shard 2/4)"],
    failedFiles: ["apps/cli/test/a.test.ts"],
    selectionMiss: false,
    runId: 7,
    now,
    ...overrides,
  });
const marker = {
  schemaVersion: 1,
  redCommit: RED,
  lastRedCommit: RED,
  run: 7,
  attempt: 2,
  failedJobs: ["Tests (shard 2/4)"],
  failedFiles: ["apps/cli/test/a.test.ts"],
  selectFull: false,
  pullRequest: 1201,
  revertPullRequest: 1300,
  cause: "combined",
  at: now.toISOString(),
};

describe("main guard decisions (ADR-0725, decision 2)", () => {
  it("reruns a first failure once instead of marking main red", () => {
    expect(decide({ attempt: 1 })).toEqual({ action: "rerun", cause: null });
    for (const conclusion of ["cancelled", "skipped", "action_required"])
      expect(decide({ conclusion }).action).toBe("none");
  });

  it("reruns a dropped run once while it is main's newest push (ADR-1044)", () => {
    const dropped = { conclusion: "cancelled", attempt: 1, newestPush: true };
    expect(decide(dropped)).toEqual({ action: "rerun_all", cause: "newest_push_dropped" });
    expect(decide({ ...dropped, attempt: 2 }).action).toBe("none");
    expect(decide({ ...dropped, newestPush: false }).action).toBe("none");
  });

  it("marks a second failure red and reverts the merge only when its parent passed", () => {
    expect(decide({})).toEqual({
      action: "mark",
      cause: "combined",
      marker: { ...marker, revertPullRequest: null },
      revert: { pullRequest: 1201, commit: RED },
    });
    expect(decide({ parentPassed: false }).revert).toBeNull();
    expect(decide({ subject: "chore: direct commit" })).toMatchObject({
      marker: { pullRequest: null },
      revert: null,
    });
  });

  it("marks a red release merge and comments, but never reverts it", () => {
    expect(decide({ carriesRelease: true })).toMatchObject({ action: "mark", revert: null });
  });

  it("keeps the mark until a passing commit contains the latest red one", () => {
    // A is red, then G after the fix F turns red too: G becomes the latest red commit.
    const g = decide({ commit: LATER, marker, containsRed: true, containsLastRed: true });
    expect(g.marker).toMatchObject({ redCommit: RED, lastRedCommit: LATER });
    // F contains A but not G, and its check finishes late: the mark stays.
    expect(
      decide({
        conclusion: "success",
        attempt: 1,
        commit: FIX,
        marker: g.marker,
        containsRed: true,
      }),
    ).toEqual({ action: "none", cause: null });
    // A commit after G passes: main is green again.
    expect(
      decide({
        conclusion: "success",
        attempt: 1,
        marker: g.marker,
        containsRed: true,
        containsLastRed: true,
        wholePass: true,
      }),
    ).toEqual({ action: "clear", marker: g.marker, cause: null });
    // An earlier commit that fails late moves the first red commit back and keeps the latest.
    const earlier = decide({ commit: FIX, marker: g.marker, precedesRed: true });
    expect(earlier.marker).toMatchObject({ redCommit: FIX, lastRedCommit: LATER });
    expect(earlier.revert).toBeUndefined();
  });

  it("joins two stops that could not be written, and keeps one while main stays red", () => {
    const finding = (commit, run, file) => ({
      ...{ cause: "proof_missed", missed: [{ file, run: 3 }], commit, run },
    });
    const first = finding(RED, 7, "apps/cli/test/a.test.ts");
    const second = finding(LATER, 9, "apps/cli/test/b.test.ts");
    const red = { ...marker, unwrittenStop: first };
    const later = { commit: LATER, marker: red, containsRed: true, containsLastRed: true };
    expect(decide(later).marker.unwrittenStop).toEqual(first);
    expect(decide({ ...later, unwrittenStop: second }).marker.unwrittenStop).toEqual({
      ...first,
      missed: [...first.missed, ...second.missed],
      commit: LATER,
    });
  });

  it("leaves release metadata failures to the tag, and marks one that outlives it", () => {
    // Before the tag, the tag step reruns the whole run once it tags; nothing is red.
    for (const attempt of [1, 2])
      expect(decide({ kind: "release_metadata", attempt })).toEqual({
        action: "none",
        cause: "release_metadata",
      });
    // With the tag in place, a first failure reruns the whole run, plan included.
    expect(decide({ kind: "release_metadata", attempt: 1, tagged: true })).toEqual({
      action: "rerun_all",
      cause: "release_metadata",
    });
    // A failure that survives a full rerun with the tag in place is a real break.
    expect(
      decide({ kind: "release_metadata", attempt: 2, tagged: true, failedFiles: [] }),
    ).toMatchObject({
      action: "mark",
      cause: "release_metadata",
      marker: { selectFull: true, cause: "release_metadata" },
      revert: null,
    });
  });

  it("waits for a dispatched run to finish, and guards only the Code quality checks of main", async () => {
    const states = ["in_progress", "queued", "completed"];
    const run = (overrides) => ({
      path: ".github/workflows/code-quality.yml",
      event: "push",
      head_branch: "main",
      head_repository: { full_name: "o/r" },
      status: states.shift() ?? "completed",
      conclusion: "failure",
      run_attempt: 2,
      head_sha: RED,
      ...overrides,
    });
    let polls = 0;
    const gh = () => JSON.stringify(run({}));
    expect(
      await awaitGuardedRun({ gh, repository: "o/r", runId: 7, sleep: async () => void polls++ }),
    ).toEqual({ RUN_ID: "7", RUN_ATTEMPT: "2", CONCLUSION: "failure", HEAD_SHA: RED });
    expect(polls).toBe(2);
    // The landing step dispatches the check of its own merge (ADR-1192).
    expect(
      await awaitGuardedRun({
        gh: () => JSON.stringify(run({ event: "workflow_dispatch" })),
        repository: "o/r",
        runId: 7,
        sleep: async () => {},
      }),
    ).toMatchObject({ RUN_ID: "7" });
    for (const other of [
      { event: "pull_request" },
      { event: "schedule" },
      { event: "workflow_dispatch", head_branch: "x" },
      { head_branch: "x" },
      { path: ".github/workflows/ade.yml" },
    ])
      expect(
        await awaitGuardedRun({
          gh: () => JSON.stringify(run({ ...other, status: "completed" })),
          repository: "o/r",
          runId: 7,
          sleep: async () => {},
        }),
      ).toBeNull();
    // A run that never finishes fails the dispatched guard instead of passing it.
    let clock = 0;
    await expect(
      awaitGuardedRun({
        gh: () => JSON.stringify(run({ status: "in_progress" })),
        repository: "o/r",
        runId: 7,
        sleep: async () => {
          clock += 30 * 60 * 1000;
        },
        now: () => clock,
      }),
    ).rejects.toThrow("main_guard_run_unfinished");
  });

  it("can be dispatched for a run, since a rerun by the Actions token starts no workflow_run", async () => {
    const workflow = parse(
      await readFile(
        resolve(import.meta.dirname, "../../../.github/workflows/main-guard.yml"),
        "utf8",
      ),
    );
    expect(workflow.on.workflow_dispatch.inputs.run_id.required).toBe(true);
    const step = workflow.jobs.guard.steps.find(
      ({ run }) => run === "node scripts/quality/main-guard.mjs",
    );
    expect(step.env.DISPATCHED_RUN_ID).toBe("${{ inputs.run_id }}");
  });

  it("keeps the guard workflow free of any concurrency group, which would lose runs", async () => {
    const workflow = parse(
      await readFile(
        resolve(import.meta.dirname, "../../../.github/workflows/main-guard.yml"),
        "utf8",
      ),
    );
    expect(workflow.concurrency).toBeUndefined();
    for (const job of Object.values(workflow.jobs)) expect(job.concurrency).toBeUndefined();
  });

  it("asks for the full suite when the failure is not in the tests or names no file", () => {
    expect(
      decide({ kind: "other", failedJobs: ["Release manifest and SBOM"], failedFiles: [] }).marker,
    ).toMatchObject({ selectFull: true, cause: "unknown" });
    expect(decide({ failedFiles: [] }).marker).toMatchObject({ selectFull: true });
    expect(decide({}).marker.selectFull).toBe(false);
    // The marker names at most 256 files, so that many may not be all of them.
    const many = (count) =>
      Array.from({ length: count }, (_, index) => `apps/cli/test/${index}.test.ts`);
    expect(decide({ failedFiles: many(255) }).marker.selectFull).toBe(false);
    expect(decide({ failedFiles: many(256) }).marker.selectFull).toBe(true);
  });

  it("names the cause: a selection miss, a combination, or a flake", () => {
    expect(decide({ selectionMiss: true }).cause).toBe("selection_miss");
    expect(decide({ selectionMiss: false }).cause).toBe("combined");
    expect(decide({ conclusion: "success", attempt: 2 })).toEqual({
      action: "none",
      cause: "flake",
    });
  });

  it("classifies a run by its failed jobs and steps", () => {
    const aggregate = { name: "CI verification (lervo-ci-v1)", steps: ["Record"] };
    expect(
      classifyFailure([
        { name: "Release manifest and SBOM", steps: ["Verify release manifest"] },
        aggregate,
      ]),
    ).toBe("release_metadata");
    // A missing intent fails release completion: a real break, not stale metadata.
    expect(
      classifyFailure([
        { name: "ESLint and Prettier", steps: ["Check direct-main release completion"] },
      ]),
    ).toBe("other");
    expect(classifyFailure([{ name: "Tests (shard 3/4)", steps: ["Run tests"] }, aggregate])).toBe(
      "tests",
    );
    expect(
      classifyFailure([{ name: "Release manifest and SBOM", steps: ["Build release artifact"] }]),
    ).toBe("other");
    expect(classifyFailure([aggregate])).toBe("other");
  });

  it("reads failing files from ledgers and pull requests from merge subjects", () => {
    expect(
      failedLedgerFiles([
        {
          files: [
            { file: "apps/cli/test/z.test.ts", result: "failed" },
            { file: "apps/cli/test/a.test.ts", result: "passed" },
            { file: "../etc/passwd.test.ts", result: "failed" },
          ],
        },
        { files: [{ file: "scripts/release/test/b.test.mjs", result: "failed" }] },
        null,
      ]),
    ).toEqual(["apps/cli/test/z.test.ts", "scripts/release/test/b.test.mjs"]);
    expect(mergedPullRequest("Merge pull request #1153 from kimjh96/lervo/release-cli")).toBe(1153);
    expect(mergedPullRequest("Revert x")).toBeNull();
  });
});

/** A bare remote and a clone whose main has one merged pull request on a passing parent. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-main-guard-"));
  roots.push(root);
  const remote = resolve(root, "remote.git");
  const work = resolve(root, "work");
  const git = (...args) => execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch", "main", remote]);
  execFileSync("git", ["clone", "--quiet", remote, work]);
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@lervo.invalid");
  const write = async (path, content) => {
    await mkdir(dirname(resolve(work, path)), { recursive: true });
    await writeFile(resolve(work, path), content);
  };
  await write("apps/cli/package.json", JSON.stringify({ name: "@lervo/cli" }));
  await write("apps/ade/package.json", JSON.stringify({ name: "@lervo/ade" }));
  await write("apps/cli/src/a.ts", "export const a = 1;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "feat: base");
  git("push", "--quiet", "origin", "HEAD:main");
  git("switch", "--quiet", "-c", "feature");
  await write("apps/cli/src/a.ts", "export const a = 2;\n");
  git("commit", "--quiet", "-am", "fix(cli): break a");
  git("switch", "--quiet", "main");
  git(
    "merge",
    "--quiet",
    "--no-ff",
    "-m",
    "Merge pull request #1201 from kimjh96/feature",
    "feature",
  );
  git("push", "--quiet", "origin", "HEAD:main");
  return { work, git, write, red: git("rev-parse", "HEAD") };
}

/** Answers the guard's gh calls from fixtures and records every call. */
const PARENT_RUN = 70;

function fakeGh({
  parentConclusion = "success",
  ledgerFiles = [],
  jobs = null,
  misses = null,
} = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const path = args[1] ?? "";
    if (args[0] === "api" && path.includes("/workflows/code-quality.yml/runs"))
      return JSON.stringify({
        workflow_runs: [
          {
            id: PARENT_RUN,
            event: "push",
            head_branch: "main",
            run_attempt: 1,
            status: "completed",
            conclusion: parentConclusion,
          },
        ],
      });
    if (args[0] === "api" && path.includes(`/runs/${PARENT_RUN}/`))
      return JSON.stringify({ jobs: [{ name: "Tests (shard 1/1)", conclusion: "success" }] });
    if (args[0] === "api" && path.includes("/jobs") && jobs !== null)
      return JSON.stringify({ jobs });
    if (args[0] === "api" && path.includes("/jobs"))
      return JSON.stringify({
        jobs: [
          {
            name: "Tests (shard 2/4)",
            conclusion: "failure",
            steps: [{ name: "Run tests", conclusion: "failure" }],
          },
          { name: "ESLint and Prettier", conclusion: "success", steps: [] },
        ],
      });
    if (args[0] === "run" && args[1] === "download" && args.includes("lervo-ci-proof-misses")) {
      if (misses === null) throw new Error("no such artifact");
      const directory = args[args.indexOf("--dir") + 1];
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        resolve(directory, "misses.json"),
        JSON.stringify({ contract: "lervo-ci-proof-misses-v1", ...misses }),
      );
      return "";
    }
    if (args[0] === "run" && args[1] === "download") {
      if (ledgerFiles.length === 0) throw new Error("no artifacts");
      const directory = resolve(args[args.indexOf("--dir") + 1], "lervo-ci-test-ledger-2");
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        resolve(directory, "ledger.json"),
        JSON.stringify({ files: ledgerFiles.map((file) => ({ file, result: "failed" })) }),
      );
      return "";
    }
    if (args[0] === "pr" && args[1] === "create") return "https://github.com/o/r/pull/1300\n";
    if (args[0] === "pr" && args[1] === "view") return JSON.stringify({ state: "OPEN" });
    return "";
  };
  return { gh, calls };
}

function guard(work, gh, environment, git = gitPort(work)) {
  return runMainGuard({
    git,
    gh,
    repositoryRoot: work,
    environment: { GITHUB_REPOSITORY: "o/r", RUN_ID: "7", ...environment },
    now,
    ledgerDirectory: resolve(
      work,
      "..",
      `ledgers-${environment.CONCLUSION}-${environment.RUN_ATTEMPT}`,
    ),
  });
}

const MISSED_FILE = "apps/cli/test/a.test.ts";
/** A failed run in which a proof stood for the failed file. */
const missGh = () =>
  fakeGh({
    ledgerFiles: [MISSED_FILE],
    misses: { attempt: 2, complete: true, missed: [{ file: MISSED_FILE, run: 3 }] },
  });
const failedTwiceAt = (commit) => ({
  HEAD_SHA: commit,
  CONCLUSION: "failure",
  RUN_ATTEMPT: "2",
});
/** Git whose remote takes every push but one of the stop. */
const refusingStops = (work) => (args, input) => {
  if (args[0] === "push" && args.join(" ").includes(PROOF_STOP_REF))
    return { status: 1, stdout: "", stderr: "! [remote rejected]" };
  return gitPort(work)(args, input);
};

const passingGh = () => fakeGh({ jobs: [{ name: "Tests (shard 1/1)", conclusion: "success" }] });
/** What every guard does at its end, the one on the schedule too. */
const settle = (work, { git = gitPort(work), gh = passingGh().gh } = {}) =>
  settleOwedStop({ git, gh, repository: "o/r", now });

describe("main guard effects", () => {
  it("writes, reads, and deletes the marker on the remote under a lease", async () => {
    const { work, red } = await repository();
    const git = gitPort(work);
    expect(readMainRed(git)).toEqual({ status: "none" });
    const written = writeMainRed(git, { ...marker, redCommit: red }, null);
    expect(readMainRed(git)).toEqual({
      status: "read",
      marker: { ...marker, redCommit: red },
      commit: written,
    });
    // A different write over a marker this run did not read is refused.
    expect(() => writeMainRed(git, { ...marker, redCommit: red, run: 8 }, null)).toThrow(
      "main_guard_marker_push_rejected",
    );
    deleteMainRed(git, written);
    expect(readMainRed(git)).toEqual({ status: "none" });
  });

  it("reruns a first failure, then marks main red, opens the revert, and clears on a pass", async () => {
    const { work, red, git } = await repository();
    const first = fakeGh();
    expect(
      guard(work, first.gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "1" }).action,
    ).toBe("rerun");
    expect(first.calls).toContainEqual(["run", "rerun", "7", "--repo", "o/r", "--failed"]);
    // The rerun's end starts the guard's `workflow_run` (ADR-1018), so no second guard is started.
    expect(first.calls.filter(([command]) => command === "workflow")).toEqual([]);

    const second = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    expect(
      guard(work, second.gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" }).action,
    ).toBe("mark");
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      failedJobs: ["Tests (shard 2/4)"],
      failedFiles: ["apps/cli/test/a.test.ts"],
      pullRequest: 1201,
      revertPullRequest: 1300,
      lastRedCommit: red,
      selectFull: false,
      // The merged change was in apps/cli, so its own selection ran the failing file.
      cause: "combined",
    });
    const branch = `lervo/main-guard/revert-${red.slice(0, 12)}`;
    git("fetch", "--quiet", "origin", branch);
    expect(git("show", "FETCH_HEAD:apps/cli/src/a.ts")).toBe("export const a = 1;");
    expect(git("log", "-1", "--format=%s", "FETCH_HEAD")).toBe(
      "revert: undo #1201, which turned main red",
    );
    expect(second.calls.find(([command]) => command === "workflow")).toEqual(
      expect.arrayContaining(["code-quality.yml", "--ref", branch]),
    );
    expect(
      second.calls.some(
        ([command, sub, number]) => command === "pr" && sub === "comment" && number === "1201",
      ),
    ).toBe(true);

    const third = fakeGh({ jobs: [{ name: "Tests (shard 1/1)", conclusion: "success" }] });
    expect(
      guard(work, third.gh, { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "3" }).action,
    ).toBe("clear");
    expect(readMainRed(gitPort(work))).toEqual({ status: "none" });
    expect(third.calls.find(([command, sub]) => command === "pr" && sub === "close")).toContain(
      "1300",
    );
  });

  it("says that a proof stood for a failed file, and names that as the cause (ADR-1215)", async () => {
    const { work, red } = await repository();
    const file = "apps/cli/test/a.test.ts";
    const failedTwice = { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" };
    const missed = [{ file, run: 3 }];
    const misses = { attempt: 2, complete: true, missed };
    const first = guard(work, fakeGh({ misses }).gh, {
      ...failedTwice,
      RUN_ATTEMPT: "1",
    });
    expect(first).toEqual({ action: "rerun", cause: null });
    expect(guard(work, fakeGh({ ledgerFiles: [file], misses }).gh, failedTwice)).toMatchObject({
      action: "mark",
      cause: "proof_missed",
      wrongProofs: { cause: "proof_missed", missed, commit: red, run: 7 },
      stopError: null,
    });
    expect(readProofStop(gitPort(work)).marker).toMatchObject({ cause: "proof_missed", missed });
    expect(readMainRed(gitPort(work)).marker.unwrittenStop).toBe(undefined);
  });

  it("stops the proofs before it marks main, so a guard cut off between them leaves the stop", async () => {
    const { work, red } = await repository();
    const cut = (args, input) => {
      if (args[0] === "push" && !args.join(" ").includes(PROOF_STOP_REF))
        throw new Error("cut off");
      return gitPort(work)(args, input);
    };
    expect(() => guard(work, missGh().gh, failedTwiceAt(red), cut)).toThrow("cut off");
    expect(readMainRed(gitPort(work)).status).toBe("none");
    expect(readProofStop(gitPort(work)).status).toBe("read");
  });

  it("keeps a stop that it could not write in the mark, until a later guard writes it", async () => {
    const { work, red } = await repository();
    const git = gitPort(work);
    const marked = guard(work, missGh().gh, failedTwiceAt(red), refusingStops(work));
    expect(marked.action).toBe("mark");
    expect(marked.stopError.message).toBe("proof_stop_push_rejected");
    expect(readProofStop(git).status).toBe("none");
    expect(readMainRed(git).marker.unwrittenStop).toEqual(marked.wrongProofs);
    settle(work);
    expect(readProofStop(git).marker).toMatchObject(marked.wrongProofs);
    expect(readMainRed(git).marker).toMatchObject({ redCommit: red });
    expect(readMainRed(git).marker.unwrittenStop).toBe(undefined);
    const settled = readMainRed(git);
    settle(work);
    expect(readMainRed(git)).toEqual(settled);
  });

  it("clears the mark of a passing main once the stop in it is written, without another run", async () => {
    const { work, red } = await repository();
    const git = gitPort(work);
    guard(work, missGh().gh, failedTwiceAt(red), refusingStops(work));
    const { gh, calls } = passingGh();
    const passed = { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "3" };
    expect(() => guard(work, gh, passed, refusingStops(work))).toThrow("proof_stop_push_rejected");
    expect(readMainRed(git).marker).toMatchObject({ passedCommit: red, unwrittenStop: { run: 7 } });
    expect(() => settle(work, { git: refusingStops(work) })).toThrow("proof_stop_push_rejected");
    expect(readMainRed(git).status).toBe("read");
    settle(work, { gh });
    expect(readProofStop(git).marker).toMatchObject({ cause: "proof_missed", run: 7 });
    expect(readMainRed(git).status).toBe("none");
    expect(calls.find(([command, sub]) => command === "pr" && sub === "close")).toContain("1300");
  });

  it("clears a mark whose guard was cut off after it had written the stop", async () => {
    const { work, red } = await repository();
    const git = gitPort(work);
    guard(work, missGh().gh, failedTwiceAt(red), refusingStops(work));
    const passed = { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "3" };
    const cut = (args, input) => {
      if (args.includes(`:${MAIN_RED_REF}`)) throw new Error("cut off");
      return git(args, input);
    };
    expect(() => guard(work, passingGh().gh, passed, cut)).toThrow("cut off");
    expect(readMainRed(git).marker).toMatchObject({ passedCommit: red });
    expect(readMainRed(git).marker.unwrittenStop).toBe(undefined);
    settle(work);
    expect(readMainRed(git).status).toBe("none");
  });

  it("keeps the mark when main failed again after the pass that waited for the stop", async () => {
    const { work, red } = await repository();
    const git = gitPort(work);
    guard(work, missGh().gh, failedTwiceAt(red), refusingStops(work));
    const passed = { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "3" };
    expect(() => guard(work, passingGh().gh, passed, refusingStops(work))).toThrow();
    guard(work, missGh().gh, { ...failedTwiceAt(red), RUN_ATTEMPT: "4" }, refusingStops(work));
    expect(readMainRed(git).marker.passedCommit).toBe(undefined);
    settle(work);
    expect(readProofStop(git).status).toBe("read");
    expect(readMainRed(git).marker).toMatchObject({ redCommit: red });
  });

  it("calls the proofs unjudged only while they decide", async () => {
    const { work, red } = await repository();
    const failedTwice = { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" };
    const ledgerFiles = ["apps/cli/test/a.test.ts"];
    const observed = guard(work, fakeGh({ ledgerFiles }).gh, failedTwice);
    expect(observed.wrongProofs).toBe(undefined);
    const decided = { ...failedTwice, LERVO_CI_TEST_PROOFS: "on" };
    const unjudged = guard(work, fakeGh({ ledgerFiles }).gh, decided);
    expect(unjudged).toMatchObject({
      cause: "combined",
      wrongProofs: { cause: "proof_unjudged", missed: [], commit: red, run: 7 },
    });
  });

  it("marks without a revert when the parent's check did not pass", async () => {
    const { work, red } = await repository();
    const { gh, calls } = fakeGh({ parentConclusion: "failure" });
    expect(guard(work, gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" }).action).toBe(
      "mark",
    );
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      failedFiles: [],
      revertPullRequest: null,
      // No ledger names a failing file, so pull requests on this base run the full suite.
      selectFull: true,
      cause: "unknown",
    });
    expect(calls.some(([command]) => command === "pr")).toBe(false);
  });

  it("marks a release merge red without reverting it, and leaves release metadata failures unmarked", async () => {
    const { work, git, write } = await repository();
    git("switch", "--quiet", "-c", "release");
    await write("apps/cli/package.json", JSON.stringify({ name: "@lervo/cli", version: "0.2.0" }));
    git("add", ".");
    execFileSync("git", ["commit", "--quiet", "-m", "chore(cli): prepare release"], {
      cwd: work,
      env: { ...process.env, GIT_AUTHOR_NAME: "lervo-release[bot]", GIT_AUTHOR_EMAIL: "b@x" },
    });
    git("switch", "--quiet", "main");
    git(
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      "Merge pull request #1153 from kimjh96/lervo/release-cli",
      "release",
    );
    git("push", "--quiet", "origin", "HEAD:main");
    const release = git("rev-parse", "HEAD");
    const metadata = fakeGh({
      jobs: [
        {
          name: "Release manifest and SBOM",
          conclusion: "failure",
          steps: [{ name: "Verify release manifest", conclusion: "failure" }],
        },
        {
          name: "CI verification (lervo-ci-v1)",
          conclusion: "failure",
          steps: [{ name: "Record", conclusion: "failure" }],
        },
      ],
    });
    expect(
      guard(work, metadata.gh, { HEAD_SHA: release, CONCLUSION: "failure", RUN_ATTEMPT: "1" }),
    ).toEqual({
      action: "none",
      cause: "release_metadata",
    });
    // Once the tag-only reconcile tagged the release, the whole run reruns with a new plan.
    git("tag", "-a", "v0.2.0", "-m", "Release", "release");
    git("push", "--quiet", "origin", "v0.2.0");
    git("tag", "-d", "v0.2.0");
    expect(
      guard(work, metadata.gh, { HEAD_SHA: release, CONCLUSION: "failure", RUN_ATTEMPT: "1" })
        .action,
    ).toBe("rerun_all");
    expect(metadata.calls).toContainEqual(["run", "rerun", "7", "--repo", "o/r"]);
    expect(readMainRed(gitPort(work))).toEqual({ status: "none" });

    const tests = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    expect(
      guard(work, tests.gh, { HEAD_SHA: release, CONCLUSION: "failure", RUN_ATTEMPT: "2" }).action,
    ).toBe("mark");
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: release,
      revertPullRequest: null,
    });
    expect(tests.calls.some(([command, sub]) => command === "pr" && sub === "create")).toBe(false);
  });

  it("reads again and merges the files when another guard run wrote the marker first", async () => {
    const { work, red } = await repository();
    const real = gitPort(work);
    let raced = false;
    // Between this run's read and its write, another run marks the same red commit.
    const racing = (args, input) => {
      if (!raced && args[0] === "push" && args.at(-1)?.endsWith(":refs/lervo/main-red")) {
        raced = true;
        writeMainRed(
          real,
          {
            ...marker,
            redCommit: red,
            lastRedCommit: red,
            failedFiles: ["apps/ade/test/b.test.ts"],
            revertPullRequest: null,
          },
          null,
        );
      }
      return real(args, input);
    };
    const { gh } = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    const action = runMainGuard({
      git: racing,
      gh,
      repositoryRoot: work,
      environment: {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "7",
        HEAD_SHA: red,
        CONCLUSION: "failure",
        RUN_ATTEMPT: "2",
      },
      now,
      ledgerDirectory: resolve(work, "..", "ledgers-race"),
    });
    expect(action.action).toBe("mark");
    expect(readMainRed(real).marker).toMatchObject({
      failedFiles: ["apps/ade/test/b.test.ts", "apps/cli/test/a.test.ts"],
      // The run that wrote first owns the revert; the one that lost only adds its files.
      revertPullRequest: null,
    });
  });

  it("marks main red before the revert, so a failed pull request call leaves the mark", async () => {
    const { work, red } = await repository();
    const { gh } = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    const failing = (args) => {
      if (args[0] === "pr" && args[1] === "create") throw new Error("main_guard_gh_failed");
      return gh(args);
    };
    expect(
      guard(work, failing, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" }),
    ).toEqual({ action: "mark", cause: "combined", revert: "main_guard_revert_failed" });
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      revertPullRequest: null,
    });
  });

  it("records the revert's number as soon as it exists, so a failed step cannot orphan it", async () => {
    const { work, red } = await repository();
    const { gh, calls } = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    const failing = (args) => {
      if (args[0] === "pr" && args[1] === "comment") throw new Error("main_guard_gh_failed");
      if (args[0] === "workflow") throw new Error("main_guard_gh_failed");
      return gh(args);
    };
    expect(
      guard(work, failing, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" }).revert,
    ).toBe("main_guard_revert_unverified");
    expect(readMainRed(gitPort(work)).marker).toMatchObject({ revertPullRequest: 1300 });
    expect(calls.some(([command, sub]) => command === "pr" && sub === "create")).toBe(true);
  });

  it("only comments when the revert conflicts, and keeps the mark", async () => {
    const { work, red, git, write } = await repository();
    // A later commit on main touches the same lines, so reverting the red merge conflicts.
    await write("apps/cli/src/a.ts", "export const a = 3;\n");
    git("commit", "--quiet", "-am", "fix(cli): later");
    git("push", "--quiet", "origin", "HEAD:main");
    const { gh, calls } = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    expect(guard(work, gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" }).revert).toBe(
      "main_guard_revert_conflict",
    );
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      revertPullRequest: null,
    });
    const note = calls.find(([command, sub]) => command === "pr" && sub === "comment");
    expect(note?.at(-1)).toContain("main_guard_revert_conflict");
    expect(calls.some(([command, sub]) => command === "pr" && sub === "create")).toBe(false);
  });

  it("fails visibly and changes nothing when the marker does not read", async () => {
    const { work, red, git } = await repository();
    // A marker someone else wrote by hand is not one the guard wrote.
    git("push", "--quiet", "origin", `${red}:refs/lervo/main-red`);
    const { gh, calls } = fakeGh();
    expect(() =>
      guard(work, gh, { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "1" }),
    ).toThrow("main_guard_marker_unreadable");
    expect(calls.some(([command]) => command === "pr")).toBe(false);
  });

  it("adds a red main's failing files to a pull request tested on it", async () => {
    const { work, red, git, write } = await repository();
    writeMainRed(gitPort(work), { ...marker, redCommit: red }, null);
    git("switch", "--quiet", "-c", "ade-change");
    await write("apps/ade/src/view.ts", "export const view = 1;\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "feat(ade): view");
    const head = git("rev-parse", "HEAD");
    const plan = () =>
      createCiVerificationPlan({
        repositoryRoot: work,
        event: {
          eventName: "pull_request",
          pull_request: { base: { sha: git("rev-parse", "HEAD^") }, head: { sha: head, ref: "x" } },
        },
      });
    // A change of the app also runs the packages its screens are built from (ADR-0800).
    expect(JSON.parse(plan().testUnits)).toEqual([
      "apps/ade",
      "apps/cli/test/a.test.ts",
      "packages/design-tokens",
      "packages/ui",
      "scripts/quality",
    ]);
    // A failure outside the tests has no files to stand for it, so the whole suite runs.
    const full = readMainRed(gitPort(work));
    writeMainRed(gitPort(work), { ...full.marker, selectFull: true }, full.commit);
    expect(plan()).toMatchObject({
      testSelection: "full",
      testSelectionReason: "main_red_not_tests",
    });
    // A marker that does not read never passes silently: the whole suite runs (rule_71ba2fb3).
    git("push", "--quiet", "--force", "origin", `${red}:refs/lervo/main-red`);
    expect(plan()).toMatchObject({
      testSelection: "full",
      testSelectionReason: "main_red_unreadable",
    });
    const unreadable = readMainRed(gitPort(work));
    expect(unreadable).toEqual({ status: "unreadable" });
    writeMainRed(gitPort(work), { ...marker, redCommit: red }, red);
    // Once main is green again, the same pull request runs only what it affects.
    deleteMainRed(gitPort(work), readMainRed(gitPort(work)).commit);
    expect(JSON.parse(plan().testUnits)).toEqual([
      "apps/ade",
      "packages/design-tokens",
      "packages/ui",
      "scripts/quality",
    ]);
  });
});
