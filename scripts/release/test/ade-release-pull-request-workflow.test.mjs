import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, it } from "vitest";
import { parse } from "yaml";

const workflows = resolve(import.meta.dirname, "../../../.github/workflows");
const entrypointPath = resolve(import.meta.dirname, "../commands/reconcile-release-workflow.mjs");
const bot = "lervo-release[bot]";
const subject = "chore(ade): prepare release";
const roots = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

describe("ADE release in pull request workflow", () => {
  it("prepares only same-repository pull requests on an explicit trigger, one at a time with the CLI", async () => {
    const source = await readFile(resolve(workflows, "ade-release-pull-request.yml"), "utf8");
    const workflow = parse(source);
    const cli = parse(await readFile(resolve(workflows, "release-pull-request.yml"), "utf8"));
    assert.deepEqual(workflow.on.pull_request, { types: ["labeled"] });
    assert.equal(workflow.on.workflow_dispatch.inputs.pull_request.required, true);
    assert.deepEqual(workflow.permissions, {
      actions: "write",
      contents: "write",
      "pull-requests": "read",
    });
    // Both preparations push to the same head branch, so their pushing jobs share one queue per
    // pull request. Every label creates a run of both workflows, so a workflow-level group would let
    // the other workflow's no-op run replace a waiting preparation or end as cancelled; only a job
    // whose label condition holds enters the group.
    for (const each of [workflow, cli]) {
      assert.equal(each.concurrency, undefined);
      const grouped = Object.entries(each.jobs).filter(([, job]) => job.concurrency);
      assert.deepEqual(
        grouped.map(([name]) => name),
        ["prepare"],
      );
      assert.match(grouped[0][1].if, /github\.event\.label\.name == '(ade-)?release'/u);
    }
    assert.equal(workflow.jobs.prepare.concurrency.group, cli.jobs.prepare.concurrency.group);
    assert.match(workflow.jobs.prepare.concurrency.group, /^release-pull-request-\$\{\{/u);
    assert.equal(workflow.jobs.prepare.concurrency["cancel-in-progress"], false);
    assert.match(workflow["run-name"], /^Prepare ADE release in PR #/u);
    assert.doesNotMatch(source, /pull_request_target|NODE_AUTH_TOKEN|NPM_TOKEN|npm publish/u);
    const job = workflow.jobs.prepare;
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.match(job.if, /github\.event_name == 'workflow_dispatch'/u);
    assert.match(job.if, /github\.event\.label\.name == 'ade-release'/u);
    assert.match(job.if, /pull_request\.head\.repo\.full_name == github\.repository/u);
    const [resolveStep, tooling, checkout] = job.steps;
    assert.match(resolveStep.run, /isCrossRepository == false/u);
    assert.match(resolveStep.run, /baseRefName == "main"/u);
    assert.match(resolveStep.run, /IN\("main", "lervo\/release-cli"\)/u);
    assert.deepEqual(tooling.with, {
      ref: "${{ github.sha }}",
      path: "tooling",
      "persist-credentials": false,
    });
    assert.deepEqual(checkout.with, {
      ref: "${{ steps.target.outputs.head_sha }}",
      path: "pr",
      "fetch-depth": 0,
      "persist-credentials": true,
    });
    const install = job.steps.find(({ name }) => name === "Install dependencies");
    assert.equal(install["working-directory"], "pr");
    const prepare = job.steps.find(({ id }) => id === "prepare");
    assert.equal(
      prepare.run,
      'node tooling/scripts/release/commands/reconcile-release-workflow.mjs ade-pull-request "${GITHUB_WORKSPACE}/pr"',
    );
    assert.equal(prepare.env.PR_HEAD_SHA, "${{ steps.target.outputs.head_sha }}");
    assert.ok(job.steps.indexOf(install) < job.steps.indexOf(prepare));
  });

  it("pushes one ADE preparation commit on current main and dispatches its exact verification", async () => {
    const repo = await fixture();
    const first = repo.run();
    assert.equal(first.status, 0, first.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=prepared$/mu);
    const prepared = repo.remoteHead();
    assert.equal(repo.git("rev-parse", `${prepared}^`), repo.featureSha);
    assert.equal(repo.git("log", "-1", "--format=%an %s", prepared), `${bot} ${subject}`);
    assert.deepEqual(
      repo.git("diff", "--name-only", repo.featureSha, prepared).split("\n").toSorted(),
      [
        ".changes/ade/current-release.md",
        ".changes/ade/relint_aaaaaaaaaaaaaaaaaaaaaaaa.yaml",
        "apps/ade/Cargo.lock",
        "apps/ade/Cargo.toml",
        "apps/ade/package.json",
        "apps/ade/src-tauri/tauri.conf.json",
      ],
    );
    const trace = await readFile(repo.trace, "utf8");
    assert.match(
      trace,
      new RegExp(
        `workflow run code-quality\\.yml --ref feature -f expected_sha=${prepared} -f base_sha=${repo.mainSha}$`,
        "mu",
      ),
    );
    // The ADE publishes no CLI release subjects, so nothing starts the CLI release matrix.
    assert.doesNotMatch(trace, /cli-release-matrix|release:prepare/u);

    await writeFile(repo.trace, "");
    const replay = repo.run({ PR_HEAD_SHA: prepared });
    assert.equal(replay.status, 0, replay.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=current$/mu);
    assert.equal(repo.remoteHead(), prepared);
    const again = await readFile(repo.trace, "utf8");
    assert.doesNotMatch(again, /release:ade:prepare/u);
    assert.match(again, /release:ade:check/u);
    assert.match(again, new RegExp(`expected_sha=${prepared}`, "u"));

    // A successful dispatch for the commit already exists, so a replay dispatches nothing.
    await writeFile(repo.trace, "");
    const passed = repo.run({ PR_HEAD_SHA: prepared, FIXTURE_CQ_SUCCESS: prepared });
    assert.equal(passed.status, 0, passed.stderr);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run/u);
  });

  it("re-prepares on moved main by replacing only its own preparation commit", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const stale = repo.remoteHead();
    const movedMain = repo.advanceMain();
    const result = repo.run({ PR_HEAD_SHA: stale });
    assert.equal(result.status, 0, result.stderr);
    const prepared = repo.remoteHead();
    const merge = repo.git("rev-parse", `${prepared}^`);
    assert.equal(repo.git("rev-parse", `${merge}^1`), repo.featureSha);
    assert.equal(repo.git("rev-parse", `${merge}^2`), movedMain);
    assert.equal(repo.git("log", "-1", "--format=%an %s", prepared), `${bot} ${subject}`);
    assert.notEqual(prepared, stale);
    const trace = await readFile(repo.trace, "utf8");
    assert.match(trace, /pnpm install --frozen-lockfile/u);
    assert.match(trace, new RegExp(`base_sha=${movedMain}`, "u"));
  });

  it("leaves a CLI preparation on the tip and writes nothing", async () => {
    const repo = await fixture({ cliPreparedTip: true });
    const result = repo.run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ade_release_after_cli_preparation/u);
    assert.equal(repo.remoteHead(), repo.featureSha);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /release:ade|workflow run/u);
  });

  it("writes nothing without a pending ADE intent or with ADE files that disagree", async () => {
    const empty = await fixture({ intent: false });
    const missing = empty.run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /ade_release_intent_missing/u);
    assert.equal(empty.remoteHead(), empty.featureSha);

    const repo = await fixture();
    const invalid = repo.run({ FIXTURE_CHECK_STATUS: "1" });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /ade_version_mismatch/u);
    assert.equal(repo.remoteHead(), repo.featureSha);

    const pending = repo.run({ FIXTURE_LEAVE_INTENT: "1" });
    assert.equal(pending.status, 1);
    assert.match(pending.stderr, /ade_release_intent_pending/u);
    assert.equal(repo.remoteHead(), repo.featureSha);

    // The preparation stages all of .changes/ade, so only the path check keeps a file the ADE
    // release does not own out of the pushed commit.
    const stray = repo.run({ FIXTURE_STRAY: "1" });
    assert.equal(stray.status, 1);
    assert.match(
      stray.stderr,
      /Unexpected ADE release preparation path: \.changes\/ade\/stray\.md/u,
    );
    assert.equal(repo.remoteHead(), repo.featureSha);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run/u);
  });

  it("stops before any write on a conflict, a moved or closed pull request, or an ineligible head", async () => {
    const conflicted = await fixture();
    conflicted.advanceMain("feature.txt", "conflicting\n");
    const conflict = conflicted.run();
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /release_pull_request_merge_conflict/u);
    assert.equal(conflicted.remoteHead(), conflicted.featureSha);

    const repo = await fixture({ prState: "CLOSED" });
    const closed = repo.run();
    assert.equal(closed.status, 1);
    assert.match(closed.stderr, /release_pull_request_superseded/u);
    const moved = repo.run({ PR_HEAD_SHA: repo.mainSha });
    assert.match(moved.stderr, /release_pull_request_superseded/u);
    for (const ref of ["main", "lervo/release-cli"])
      assert.match(repo.run({ PR_HEAD_REF: ref }).stderr, /release_pull_request_ineligible/u);
    assert.equal(repo.remoteHead(), repo.featureSha);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run/u);
  });
});

async function fixture({ prState = "OPEN", intent = true, cliPreparedTip = false } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ade-release-pr-"));
  roots.push(root);
  const remote = resolve(root, "remote.git");
  const work = resolve(root, "work");
  const bin = resolve(root, "bin");
  const trace = resolve(root, "trace.log");
  const output = resolve(root, "output");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: work,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  await mkdir(resolve(work, "apps/ade/src-tauri"), { recursive: true });
  await mkdir(resolve(work, ".changes/ade"), { recursive: true });
  await mkdir(bin);
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Fixture Author");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", remote);
  for (const path of [
    "apps/ade/package.json",
    "apps/ade/src-tauri/tauri.conf.json",
    "apps/ade/Cargo.toml",
    "apps/ade/Cargo.lock",
  ])
    await writeFile(resolve(work, path), "0.2.0\n");
  await writeFile(resolve(work, "README.md"), "base\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "chore: base");
  git("push", "--quiet", "origin", "main");
  const mainSha = git("rev-parse", "HEAD");
  git("switch", "--quiet", "-c", "feature");
  await writeFile(resolve(work, "feature.txt"), "feature\n");
  if (intent)
    await writeFile(
      resolve(work, ".changes/ade/relint_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"),
      "impact: patch\n",
    );
  git("add", "-A");
  git("commit", "--quiet", "-m", "feat(ade): add feature");
  if (cliPreparedTip) {
    writeFileSync(resolve(work, "cli-release.txt"), "prepared\n");
    git("add", "-A");
    execFileSync(
      "git",
      ["-c", `user.name=${bot}`, "commit", "--quiet", "-m", "chore(cli): prepare release"],
      { cwd: work },
    );
  }
  git("push", "--quiet", "origin", "feature");
  const featureSha = git("rev-parse", "HEAD");
  const fakes = {
    // The ADE release owners are tested in ade-release.test.mjs; this fixture records them and
    // mutates the ADE release paths as they would.
    pnpm: `#!/bin/bash
printf 'pnpm %s\\n' "$*" >>"$FIXTURE_TRACE"
pending() { set -- .changes/ade/relint_*.yaml; [ -e "$1" ] && echo $# || echo 0; }
case "$*" in
  '--silent release:ade:prepare --json')
    if [ "$(pending)" = 0 ]; then echo '{"prepared": false}'; exit 0; fi
    for path in apps/ade/package.json apps/ade/src-tauri/tauri.conf.json apps/ade/Cargo.toml apps/ade/Cargo.lock; do
      echo 0.2.1 >"$path"
    done
    [ -n "\${FIXTURE_LEAVE_INTENT:-}" ] || rm -f .changes/ade/relint_*.yaml
    echo notes >.changes/ade/current-release.md
    [ -z "\${FIXTURE_STRAY:-}" ] || echo stray >.changes/ade/stray.md
    printf '{\\n  "prepared": true,\\n  "version": "0.2.1"\\n}\\n' ;;
  '--silent release:ade:check')
    if [ -n "\${FIXTURE_CHECK_STATUS:-}" ]; then echo 'ade_version_mismatch: apps/ade/Cargo.toml'; exit "$FIXTURE_CHECK_STATUS"; fi
    echo "ADE release files agree on $(cat apps/ade/package.json); $(pending) intent(s) pending." ;;
esac
`,
    gh: `#!/bin/bash
printf 'gh %s\\n' "$*" >>"$FIXTURE_TRACE"
case "$1 $2" in
  'pr view') echo "$FIXTURE_PR_STATE $FIXTURE_REMOTE_HEAD" ;;
  'api --method')
    case "$*" in
      *code-quality.yml*) if [ -n "\${FIXTURE_CQ_SUCCESS:-}" ]; then printf 'total 1\\n%s feature\\n' "$FIXTURE_CQ_SUCCESS"; else echo 'total 0'; fi ;;
      *) echo 'total 0' ;;
    esac ;;
  'workflow run') ;;
  *) exit 2 ;;
esac
`,
  };
  for (const [name, content] of Object.entries(fakes)) {
    await writeFile(resolve(bin, name), content);
    await chmod(resolve(bin, name), 0o755);
  }
  await writeFile(trace, "");
  const remoteHead = () =>
    execFileSync("git", ["rev-parse", "refs/heads/feature"], {
      cwd: remote,
      encoding: "utf8",
    }).trim();
  return {
    trace,
    output,
    mainSha,
    featureSha,
    git,
    remoteHead,
    advanceMain(path = "README.md", content = "moved\n") {
      git("switch", "--quiet", "main");
      git("pull", "--quiet", "--ff-only", "origin", "main");
      writeFileSync(resolve(work, path), content);
      git("add", "-A");
      git("commit", "--quiet", "-m", "docs: move main");
      git("push", "--quiet", "origin", "main");
      this.mainSha = git("rev-parse", "HEAD");
      return this.mainSha;
    },
    run(overrides = {}) {
      git("checkout", "--quiet", "--detach", remoteHead());
      // Like the workflow, run outside the worktree and name it explicitly.
      return spawnSync(process.execPath, [entrypointPath, "ade-pull-request", work], {
        cwd: root,
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FIXTURE_TRACE: trace,
          FIXTURE_PR_STATE: prState,
          FIXTURE_REMOTE_HEAD: remoteHead(),
          GITHUB_REPOSITORY: "owner/lervo",
          GITHUB_OUTPUT: output,
          PR_NUMBER: "7",
          PR_HEAD_REF: "feature",
          PR_HEAD_SHA: featureSha,
          ...overrides,
        },
      });
    },
  };
}
