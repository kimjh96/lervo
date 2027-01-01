import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflowPath = resolve(import.meta.dirname, "../../../.github/workflows/ade-release.yml");
const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function workflow() {
  return parse(await readFile(workflowPath, "utf8"));
}

const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

/** A clone with an origin, and a `gh` that answers from fixture files through `--jq` as gh does. */
async function clone() {
  const base = await mkdtemp(resolve(tmpdir(), "lervo-ade-release-"));
  roots.push(base);
  const root = resolve(base, "clone");
  const origin = resolve(base, "origin.git");
  const bin = resolve(base, "bin");
  const answers = resolve(base, "answers");
  await Promise.all([root, bin, answers].map((path) => mkdir(path)));
  const run = (cwd, ...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...identity },
    }).trim();
  const git = (...args) => run(root, ...args);
  run(base, "init", "--quiet", "--bare", origin);
  git("init", "--quiet", "--initial-branch=main");
  git("remote", "add", "origin", origin);
  const write = async (path, text) => {
    await mkdir(resolve(root, path, ".."), { recursive: true });
    await writeFile(resolve(root, path), text);
  };
  const commit = (message) => {
    git("add", ".");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  await writeFile(
    resolve(bin, "gh"),
    [
      "#!/usr/bin/env bash",
      'jq_filter=""; answer=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --jq) jq_filter="$2"; shift ;;',
      `    view) answer="${answers}/pr.json" ;;`,
      `    repos/*/check-runs*) answer="${answers}/checks.json" ;;`,
      "  esac",
      "  shift",
      "done",
      'jq -r "${jq_filter}" "${answer}"',
      "",
    ].join("\n"),
  );
  await chmod(resolve(bin, "gh"), 0o755);
  const answer = (name, value) => writeFile(resolve(answers, name), JSON.stringify(value));
  const step = (await workflow()).jobs.tag.steps.find(
    ({ name }) => name === "Check out the preparation commit",
  );
  const checkOut = (env = {}) =>
    execFileSync("bash", ["-c", step.run], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "lervo/lervo",
        PULL_REQUEST: "",
        PINNED_HEAD: "",
        ...env,
      },
    });
  return { git, write, commit, answer, checkOut };
}

/** The refusal code `run` failed with, from the step's `::error` line; null when it passed. */
function refusal(run) {
  try {
    run();
  } catch (error) {
    return /::error title=ADE tag blocked::([a-z_]+)/u.exec(error.stdout)?.[1] ?? error.message;
  }
  return null;
}

describe("ADE release workflow", () => {
  it("runs on a release-notes push to main and on a dispatch pinned to an approved head", async () => {
    const { on, permissions, jobs } = await workflow();
    expect(on.push).toEqual({ branches: ["main"], paths: [".changes/ade/current-release.md"] });
    expect(on.workflow_dispatch.inputs).toMatchObject({
      // Without both, a dispatch tags the release `main` holds, as its merge's push would (ADR-1192).
      pull_request: { type: "string", required: false },
      head: { type: "string", required: false },
    });
    expect(permissions).toEqual({ contents: "write", "pull-requests": "read", checks: "read" });
    const steps = jobs.tag.steps;
    expect(steps.find(({ name }) => name === "Check out repository").with["fetch-depth"]).toBe(0);
    const preparation = steps.findIndex(({ name }) => name === "Check out the preparation commit");
    expect(preparation).toBeLessThan(
      steps.findIndex(({ name }) => name === "Tag the prepared release"),
    );
    expect(steps[preparation].env).toMatchObject({
      PULL_REQUEST: "${{ inputs.pull_request }}",
      PINNED_HEAD: "${{ inputs.head }}",
    });
  });

  it("never cancels a request that waits for another run (ADR-1003)", async () => {
    expect((await workflow()).concurrency).toEqual({
      group: "ade-release",
      queue: "max",
      "cancel-in-progress": false,
    });
  });

  it("tags the preparation commit even when ADE intent merged after it", async () => {
    const { git, write, commit, checkOut } = await clone();
    await write("apps/ade/package.json", '{"version":"0.1.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.1.0\n");
    commit("chore(ade): prepare release");
    await write("apps/ade/package.json", '{"version":"0.2.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.2.0\n");
    const preparation = commit("chore(ade): prepare release");
    // After it: ADE intent, and someone's edit of the notes; neither is the preparation.
    await write(".changes/ade/relint_later.yaml", "impact: patch\n");
    commit("feat(ade): later change");
    await write(".changes/ade/current-release.md", "# 0.2.0, fixed\n");
    commit("docs(ade): fix a typo in the notes");

    checkOut();
    expect(git("rev-parse", "HEAD")).toBe(preparation);

    // A version that no preparation sets fails instead of tagging another commit.
    git("checkout", "--quiet", "main");
    await write("apps/ade/package.json", '{"version":"0.3.0"}\n');
    commit("chore(ade): bump without preparing");
    expect(checkOut).toThrow();
  });

  it("leaves a release tagged before its merge at its tag, and refuses a tag elsewhere (ADR-0788)", async () => {
    const { git, write, commit, checkOut } = await clone();
    await write("apps/ade/package.json", '{"version":"0.1.0"}\n');
    commit("chore(ade): prepare release");
    await write("apps/ade/package.json", '{"version":"0.2.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.2.0\n");
    const preparation = commit("chore(ade): prepare release");
    // Tagged at its approved head before the merge, however the pull request then merges.
    git("tag", "ade-v0.2.0", preparation);
    await write("README.md", "merged\n");
    commit("Merge pull request #7");
    checkOut();
    expect(git("rev-parse", "HEAD")).toBe(preparation);

    // A second preparation of the same version would publish its notes under the first's tag.
    git("checkout", "--quiet", "main");
    await write("apps/ade/package.json", '{"version": "0.2.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.2.0, again\n");
    commit("chore(ade): prepare release");
    expect(refusal(checkOut)).toBe("ade_release_tagged_elsewhere");
  });

  it("checks out only the open pull request's approved, verified preparation head (ADR-0788)", async () => {
    const { git, write, commit, answer, checkOut } = await clone();
    await write("apps/ade/package.json", '{"version":"0.1.0"}\n');
    commit("chore(ade): prepare release");
    git("push", "--quiet", "origin", "main");
    git("checkout", "--quiet", "-b", "prepare");
    await write("apps/ade/package.json", '{"version":"0.2.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.2.0\n");
    const head = commit("chore(ade): prepare release");
    git("push", "--quiet", "origin", `${head}:refs/pull/7/head`);
    git("checkout", "--quiet", "main");
    const open = { state: "OPEN", baseRefName: "main", isCrossRepository: false, headRefOid: head };
    const success = { app: { slug: "github-actions" }, status: "completed", conclusion: "success" };
    const passed = { check_runs: [success] };
    await answer("pr.json", open);
    await answer("checks.json", passed);
    const pinned = { PULL_REQUEST: "7", PINNED_HEAD: head };

    expect(refusal(() => checkOut(pinned))).toBeNull();
    expect(git("rev-parse", "HEAD")).toBe(head);
    git("checkout", "--quiet", "main");

    // Inputs are checked before anything reads the pull request or fetches.
    expect(refusal(() => checkOut({ ...pinned, PULL_REQUEST: "7; true" }))).toBe(
      "release_pull_request_invalid",
    );
    expect(refusal(() => checkOut({ ...pinned, PINNED_HEAD: head.slice(0, 12) }))).toBe(
      "release_pinned_head_invalid",
    );
    expect(refusal(() => checkOut({ PULL_REQUEST: "7" }))).toBe("release_pinned_head_invalid");

    // A pull request that moved, merged, targets another base, or comes from a fork is not it.
    for (const changed of [
      { headRefOid: "f".repeat(40) },
      { state: "MERGED" },
      { baseRefName: "release" },
      { isCrossRepository: true },
    ]) {
      await answer("pr.json", { ...open, ...changed });
      expect(refusal(() => checkOut(pinned))).toBe("release_pinned_head_moved");
    }
    await answer("pr.json", open);

    // A head without a passed CI verification from GitHub Actions is not approved.
    for (const checks of [
      { check_runs: [] },
      { check_runs: [{ ...success, conclusion: "failure" }] },
      { check_runs: [{ ...success, status: "in_progress", conclusion: null }] },
      { check_runs: [{ ...success, app: { slug: "someone-else" } }] },
    ]) {
      await answer("checks.json", checks);
      expect(refusal(() => checkOut(pinned))).toBe("ade_release_pinned_unverified");
    }
    // GitHub returns one run per suite (2ab0fa4a9 had a success and a failure): only the newest
    // counts, so an older success never outvotes a newer failure, a running hold, or a queued run.
    // The newest is the highest id: GitHub gives a queued run its queue time as started_at and moves
    // it when the job starts, so a run created later can carry an earlier started_at (fb1170fd1's
    // shards; Orin, #1529), and started_at is whole seconds, so two runs can share one.
    const older = { ...success, id: 1, started_at: "2026-12-08T10:00:00Z" };
    for (const newer of [
      { ...success, id: 2, started_at: "2026-12-08T10:30:00Z", conclusion: "failure" },
      {
        ...success,
        id: 2,
        started_at: "2026-12-08T10:30:00Z",
        status: "in_progress",
        conclusion: null,
      },
      { ...success, id: 2, started_at: "2026-12-08T09:50:00Z", status: "queued", conclusion: null },
      {
        ...success,
        id: 2,
        started_at: "2026-12-08T09:55:00Z",
        status: "in_progress",
        conclusion: null,
      },
      { ...success, id: 2, started_at: older.started_at, conclusion: "failure" },
    ]) {
      for (const runs of [
        [newer, older],
        [older, newer],
      ]) {
        await answer("checks.json", { check_runs: runs });
        expect(refusal(() => checkOut(pinned))).toBe("ade_release_pinned_unverified");
      }
    }
    // A newer success after an older failure passes, and another app's newer run is not a verdict.
    await answer("checks.json", {
      check_runs: [
        {
          ...success,
          id: 3,
          started_at: "2026-12-08T11:00:00Z",
          app: { slug: "someone-else" },
          conclusion: "failure",
        },
        { ...older, conclusion: "failure" },
        { ...success, id: 2, started_at: "2026-12-08T10:30:00Z" },
      ],
    });
    expect(refusal(() => checkOut(pinned))).toBeNull();
    // A success created after a failure passes though the failure's job started later.
    await answer("checks.json", {
      check_runs: [
        { ...older, started_at: "2026-12-08T10:40:00Z", conclusion: "failure" },
        { ...success, id: 2, started_at: "2026-12-08T10:30:00Z" },
      ],
    });
    expect(refusal(() => checkOut(pinned))).toBeNull();
    git("checkout", "--quiet", "main");
    await answer("checks.json", passed);

    // The pull request's ref must still be the approved head when it is fetched.
    git("checkout", "--quiet", "prepare");
    await write("apps/ade/notes.txt", "later\n");
    const later = commit("fix(ade): later");
    git("push", "--quiet", "--force", "origin", `${later}:refs/pull/7/head`);
    git("checkout", "--quiet", "main");
    expect(refusal(() => checkOut(pinned))).toBe("release_pinned_head_moved");

    // A head that does not prepare an ADE release is never tagged.
    await answer("pr.json", { ...open, headRefOid: later });
    expect(refusal(() => checkOut({ ...pinned, PINNED_HEAD: later }))).toBe(
      "ade_release_pinned_not_preparation",
    );
    // Each half refuses on its own: a version change under another subject, and the subject
    // without a version change.
    for (const [message, path, content] of [
      ["feat(ade): bump the version", "apps/ade/package.json", '{"version":"0.3.0"}\n'],
      ["chore(ade): prepare release", "apps/ade/notes.txt", "again\n"],
    ]) {
      git("checkout", "--quiet", "prepare");
      await write(path, content);
      const half = commit(message);
      git("push", "--quiet", "--force", "origin", `${half}:refs/pull/7/head`);
      git("checkout", "--quiet", "main");
      await answer("pr.json", { ...open, headRefOid: half });
      expect(refusal(() => checkOut({ ...pinned, PINNED_HEAD: half }))).toBe(
        "ade_release_pinned_not_preparation",
      );
    }

    // The version is already tagged at another commit.
    git("push", "--quiet", "--force", "origin", `${head}:refs/pull/7/head`);
    await answer("pr.json", open);
    git("tag", "ade-v0.2.0", "main");
    expect(refusal(() => checkOut(pinned))).toBe("ade_release_tagged_elsewhere");
  });
});
