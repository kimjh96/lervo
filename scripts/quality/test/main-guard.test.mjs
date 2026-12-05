import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createCiVerificationPlan } from "../lib/ci-verification-plan.mjs";
import { decideMainGuard, failedLedgerFiles, mergedPullRequest } from "../lib/main-guard.mjs";
import { runMainGuard } from "../lib/main-guard-run.mjs";
import { deleteMainRed, gitPort, readMainRed, writeMainRed } from "../lib/main-red-marker.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

const RED = "a".repeat(40);
const LATER = "b".repeat(40);
const now = new Date("2026-12-05T10:00:00Z");
const decide = (overrides) =>
  decideMainGuard({
    conclusion: "failure",
    attempt: 2,
    commit: RED,
    subject: "Merge pull request #1201 from kimjh96/x",
    marker: null,
    relation: "unrelated",
    parentPassed: true,
    failedJobs: ["Tests (shard 2/4)"],
    failedFiles: ["apps/cli/test/a.test.ts"],
    runId: 7,
    now,
    ...overrides,
  });
const marker = {
  schemaVersion: 1,
  redCommit: RED,
  run: 7,
  attempt: 2,
  failedJobs: ["Tests (shard 2/4)"],
  failedFiles: ["apps/cli/test/a.test.ts"],
  pullRequest: 1201,
  revertPullRequest: 1300,
  at: now.toISOString(),
};

describe("main guard decisions (ADR-0725, decision 2)", () => {
  it("reruns a first failure once instead of marking main red", () => {
    expect(decide({ attempt: 1 })).toEqual({ action: "rerun" });
    for (const conclusion of ["cancelled", "skipped", "action_required"])
      expect(decide({ conclusion })).toEqual({ action: "none" });
  });

  it("marks a second failure red and reverts the merge only when its parent passed", () => {
    expect(decide({})).toEqual({
      action: "mark",
      marker: { ...marker, revertPullRequest: null },
      revert: { pullRequest: 1201, commit: RED },
    });
    expect(decide({ parentPassed: false }).revert).toBeNull();
    expect(decide({ subject: "chore: direct commit" })).toMatchObject({
      marker: { pullRequest: null },
      revert: null,
    });
  });

  it("adds a later red commit's files to the mark and moves it back to an earlier one", () => {
    expect(
      decide({
        commit: LATER,
        marker,
        relation: "contains",
        failedJobs: ["Tests (shard 1/4)"],
        failedFiles: ["apps/ade/test/b.test.ts"],
      }),
    ).toEqual({
      action: "mark",
      marker: {
        ...marker,
        failedJobs: ["Tests (shard 1/4)", "Tests (shard 2/4)"],
        failedFiles: ["apps/ade/test/b.test.ts", "apps/cli/test/a.test.ts"],
      },
    });
    const earlier = decide({ commit: LATER, marker, relation: "precedes" });
    expect(earlier).toMatchObject({ action: "mark", marker: { redCommit: LATER } });
    expect(earlier.revert).toBeUndefined();
  });

  it("clears the mark only on a passing commit that contains the red one", () => {
    expect(decide({ conclusion: "success", marker, relation: "contains" })).toEqual({
      action: "clear",
      marker,
    });
    expect(decide({ conclusion: "success", marker, relation: "precedes" })).toEqual({
      action: "none",
    });
    expect(decide({ conclusion: "success" })).toEqual({ action: "none" });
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
function fakeGh({ parentConclusion = "success", ledgerFiles = [] } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const path = args[1] ?? "";
    if (args[0] === "api" && path.includes("/workflows/code-quality.yml/runs"))
      return JSON.stringify({
        workflow_runs: [{ status: "completed", conclusion: parentConclusion }],
      });
    if (args[0] === "api" && path.includes("/jobs"))
      return JSON.stringify({
        jobs: [
          { name: "Tests (shard 2/4)", conclusion: "failure" },
          { name: "ESLint and Prettier", conclusion: "success" },
        ],
      });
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

function guard(work, gh, environment) {
  return runMainGuard({
    git: gitPort(work),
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
    expect(guard(work, first.gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "1" })).toBe(
      "rerun",
    );
    expect(first.calls).toContainEqual(["run", "rerun", "7", "--repo", "o/r", "--failed"]);

    const second = fakeGh({ ledgerFiles: ["apps/cli/test/a.test.ts"] });
    expect(guard(work, second.gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" })).toBe(
      "mark",
    );
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      failedJobs: ["Tests (shard 2/4)"],
      failedFiles: ["apps/cli/test/a.test.ts"],
      pullRequest: 1201,
      revertPullRequest: 1300,
      // The merged change was in apps/cli, so its own selection ran the failing file.
      selectionMiss: false,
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

    const third = fakeGh();
    expect(guard(work, third.gh, { HEAD_SHA: red, CONCLUSION: "success", RUN_ATTEMPT: "3" })).toBe(
      "clear",
    );
    expect(readMainRed(gitPort(work))).toEqual({ status: "none" });
    expect(third.calls.find(([command, sub]) => command === "pr" && sub === "close")).toContain(
      "1300",
    );
  });

  it("marks without a revert when the parent's check did not pass", async () => {
    const { work, red } = await repository();
    const { gh, calls } = fakeGh({ parentConclusion: "failure" });
    expect(guard(work, gh, { HEAD_SHA: red, CONCLUSION: "failure", RUN_ATTEMPT: "2" })).toBe(
      "mark",
    );
    expect(readMainRed(gitPort(work)).marker).toMatchObject({
      redCommit: red,
      failedFiles: [],
      revertPullRequest: null,
      selectionMiss: null,
    });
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
    expect(JSON.parse(plan().testUnits)).toEqual([
      "apps/ade",
      "apps/cli/test/a.test.ts",
      "scripts/quality",
    ]);
    // Once main is green again, the same pull request runs only what it affects.
    deleteMainRed(gitPort(work), readMainRed(gitPort(work)).commit);
    expect(JSON.parse(plan().testUnits)).toEqual(["apps/ade", "scripts/quality"]);
  });
});
