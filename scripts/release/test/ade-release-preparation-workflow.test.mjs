import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";
import { parse } from "yaml";

import { renderAdeReleasePrBody } from "../lib/ade-release-pr-body.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const workflows = resolve(repositoryRoot, ".github/workflows");
const entrypointPath = resolve(import.meta.dirname, "../commands/reconcile-release-workflow.mjs");
const bot = "lervo-release[bot]";
const subject = "chore(ade): prepare release";
const branch = "lervo/release-ade";
const managedStart = "<!-- lervo:begin block=ade_release_pr_body schema=1 -->";
const managedEnd = "<!-- lervo:end block=ade_release_pr_body -->";
const roots = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

describe("ADE release preparation workflow", () => {
  it("prepares only from a passed main push check or a dispatch, one run at a time", async () => {
    const source = await readFile(resolve(workflows, "ade-release-preparation.yml"), "utf8");
    const workflow = parse(source);
    const cli = parse(await readFile(resolve(workflows, "release-preparation.yml"), "utf8"));
    // ADR-0803: it follows the CLI candidate's trigger, not a label on a feature pull request.
    assert.deepEqual(workflow.on.workflow_run, cli.on.workflow_run);
    assert.deepEqual(workflow.on.workflow_run, {
      workflows: ["Code quality"],
      branches: ["main"],
      types: ["completed"],
    });
    assert.ok("workflow_dispatch" in workflow.on);
    assert.equal(workflow.on.pull_request, undefined);
    assert.deepEqual(workflow.permissions, {
      actions: "write",
      contents: "write",
      "pull-requests": "write",
    });
    assert.deepEqual(workflow.concurrency, {
      group: "ade-release-preparation",
      "cancel-in-progress": false,
    });
    assert.doesNotMatch(source, /pull_request_target|NODE_AUTH_TOKEN|NPM_TOKEN|npm publish/u);
    assert.doesNotMatch(source, /ade-release-pull-request|label/u);
    assert.equal(workflow.env.RELEASE_SOURCE_SHA, cli.env.RELEASE_SOURCE_SHA);
    assert.equal(workflow.env.RELEASE_CI_RUN_ID, cli.env.RELEASE_CI_RUN_ID);
    const job = workflow.jobs.reconcile;
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.match(job.if, /github\.ref == 'refs\/heads\/main'/u);
    assert.match(job.if, /github\.event_name == 'workflow_dispatch'/u);
    assert.match(job.if, /github\.event\.workflow_run\.event == 'push'/u);
    assert.match(job.if, /github\.event\.workflow_run\.head_branch == 'main'/u);
    // A superseded or failed main run is no verdict, so only a success prepares (ADR-0741).
    assert.match(job.if, /github\.event\.workflow_run\.conclusion == 'success'/u);
    assert.match(
      job.if,
      /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/u,
    );
    const names = job.steps.map(({ name }) => name);
    const at = (name) => {
      const index = names.indexOf(name);
      assert.notEqual(index, -1, name);
      return index;
    };
    const checkout = job.steps[at("Check out exact main revision")];
    assert.deepEqual(checkout.with, {
      ref: "${{ env.RELEASE_SOURCE_SHA }}",
      "fetch-depth": 0,
      "persist-credentials": true,
    });
    const intent = job.steps[at("Find pending ADE intent")];
    assert.match(intent.run, /compgen -G '\.changes\/ade\/\*\.yaml'/u);
    const admission = job.steps[at("Admit a verified commit on main")];
    assert.equal(admission.run, "node scripts/release/commands/check-release-ci.mjs --plan");
    assert.equal(admission.if, "steps.intent.outputs.pending == 'true'");
    const prepare = job.steps.find(({ id }) => id === "prepare");
    assert.equal(
      prepare.run,
      "node scripts/release/commands/reconcile-release-workflow.mjs ade-candidate",
    );
    for (const gated of ["Set up pnpm", "Install dependencies"])
      assert.equal(job.steps[at(gated)].if, "steps.admission.outputs.status == 'ready'");
    assert.equal(prepare.if, "steps.admission.outputs.status == 'ready'");
    assert.ok(at("Check out exact main revision") < at("Find pending ADE intent"));
    assert.ok(at("Find pending ADE intent") < at("Admit a verified commit on main"));
    assert.ok(at("Admit a verified commit on main") < at("Install dependencies"));
    assert.ok(at("Install dependencies") < job.steps.indexOf(prepare));
  });

  it("writes nothing when main carries no ADE intent", async () => {
    const repo = await fixture({ intent: false });
    const result = repo.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=no_intent$/mu);
    assert.equal(repo.candidate(), "");
    assert.equal(await readFile(repo.trace, "utf8"), "");
  });

  it("opens one bot ADE release pull request from main and dispatches its exact verification", async () => {
    const repo = await fixture();
    const result = repo.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr$/mu);
    const prepared = repo.candidate();
    assert.equal(repo.git("rev-parse", `${prepared}^`), repo.sourceSha);
    assert.equal(repo.git("log", "-1", "--format=%an %s", prepared), `${bot} ${subject}`);
    assert.deepEqual(
      repo.git("diff", "--name-only", repo.sourceSha, prepared).split("\n").toSorted(),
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
      /^gh pr create --base main --head lervo\/release-ade --title chore\(ade\): prepare release --body-file /mu,
    );
    assert.match(
      trace,
      new RegExp(
        `^gh workflow run code-quality\\.yml --ref lervo/release-ade -f expected_sha=${prepared} -f base_sha=${repo.sourceSha}$`,
        "mu",
      ),
    );
    // The ADE publishes no CLI release subjects, so nothing starts the CLI release matrix.
    assert.doesNotMatch(trace, /cli-release-matrix|release:prepare|pr edit/u);
    const body = await readFile(repo.body, "utf8");
    assert.match(body, /Prepare ADE `0\.2\.1`/u);
    assert.match(
      body,
      new RegExp(
        `gh workflow run ade-release\\.yml --ref main -f pull_request=<this pull request> -f head=${prepared}`,
        "u",
      ),
    );
  });

  it("keeps an open candidate while main moves and dispatches its verification once", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const prepared = repo.candidate();
    repo.advanceMain();
    await writeFile(repo.trace, "");
    const kept = repo.run({ FIXTURE_OPEN_PR: "9" });
    assert.equal(kept.status, 0, kept.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr_kept$/mu);
    assert.equal(repo.candidate(), prepared);
    const trace = await readFile(repo.trace, "utf8");
    assert.match(
      trace,
      new RegExp(
        `^gh workflow run code-quality\\.yml --ref lervo/release-ade -f expected_sha=${prepared} -f base_sha=${repo.firstSourceSha}$`,
        "mu",
      ),
    );
    assert.doesNotMatch(trace, /release:ade|pr edit|pr create/u);

    // A successful dispatch for the candidate already exists, so keeping it dispatches nothing.
    await writeFile(repo.trace, "");
    const passed = repo.run({ FIXTURE_OPEN_PR: "9", FIXTURE_CQ_SUCCESS: prepared });
    assert.equal(passed.status, 0, passed.stderr);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run/u);
  });

  it("keeps a failed candidate whose source main has not moved past", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const prepared = repo.candidate();
    const kept = repo.run({ FIXTURE_OPEN_PR: "9", FIXTURE_CQ_FAILED: "failure" });
    assert.equal(kept.status, 0, kept.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr_kept$/mu);
    assert.equal(repo.candidate(), prepared);
  });

  for (const [reason, overrides] of [
    ["a dispatch", { GITHUB_EVENT_NAME: "workflow_dispatch" }],
    ["a conflict", { FIXTURE_MERGEABLE: "CONFLICTING" }],
    ["a failed verification", { FIXTURE_CQ_FAILED: "failure" }],
    ["a timed-out verification", { FIXTURE_CQ_FAILED: "timed_out" }],
  ])
    it(`refreshes an open candidate from moved main on ${reason}`, async () => {
      const repo = await fixture();
      assert.equal(repo.run().status, 0);
      const stale = repo.candidate();
      const moved = repo.advanceMain();
      await writeFile(repo.trace, "");
      const result = repo.run({ FIXTURE_OPEN_PR: "9", ...overrides });
      assert.equal(result.status, 0, result.stderr);
      assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr$/mu);
      const prepared = repo.candidate();
      assert.notEqual(prepared, stale);
      assert.equal(repo.git("rev-parse", `${prepared}^`), moved);
      assert.equal(repo.git("log", "-1", "--format=%an %s", prepared), `${bot} ${subject}`);
      const trace = await readFile(repo.trace, "utf8");
      assert.match(trace, /^gh pr edit 9 --title chore\(ade\): prepare release --body-file /mu);
      assert.doesNotMatch(trace, /pr create/u);
      assert.match(trace, new RegExp(`expected_sha=${prepared} -f base_sha=${moved}$`, "mu"));
    });

  it("keeps a cancelled verification, which is no verdict", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const prepared = repo.candidate();
    repo.advanceMain();
    const kept = repo.run({ FIXTURE_OPEN_PR: "9", FIXTURE_CQ_FAILED: "cancelled" });
    assert.equal(kept.status, 0, kept.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr_kept$/mu);
    assert.equal(repo.candidate(), prepared);
  });

  it("refreshes an open candidate whose source main no longer contains", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const stale = repo.candidate();
    const rewritten = repo.rewriteMain();
    const result = repo.run({ FIXTURE_OPEN_PR: "9" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr$/mu);
    assert.notEqual(repo.candidate(), stale);
    assert.equal(repo.git("rev-parse", `${repo.candidate()}^`), rewritten);
  });

  it("prepares nothing from a source that an ADE release merged after", async () => {
    const repo = await fixture();
    const merged = repo.releaseMain();
    assert.notEqual(merged, repo.sourceSha);
    const late = repo.run();
    assert.equal(late.status, 0, late.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_source_superseded$/mu);
    assert.match(
      late.stdout,
      new RegExp(`^::notice::ADE 0\\.2\\.1 merged into main after ${repo.sourceSha}, `, "mu"),
    );
    assert.equal(repo.candidate(), "");
    assert.doesNotMatch(
      await readFile(repo.trace, "utf8"),
      /release:ade|workflow run|pr create|pr edit/u,
    );
  });

  it("revalidates its own preparation of the same source instead of regenerating it", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const prepared = repo.candidate();
    await writeFile(repo.trace, "");
    const replay = repo.run({ FIXTURE_OPEN_PR: "9", GITHUB_EVENT_NAME: "workflow_dispatch" });
    assert.equal(replay.status, 0, replay.stderr);
    assert.match(await readFile(repo.output, "utf8"), /^disposition=release_pr$/mu);
    assert.equal(repo.candidate(), prepared);
    const trace = await readFile(repo.trace, "utf8");
    assert.doesNotMatch(trace, /release:ade:prepare/u);
    assert.match(trace, /release:ade:check/u);
    assert.match(trace, /^gh pr edit 9 /mu);
    // Only the managed block of the existing body changes.
    const body = await readFile(repo.body, "utf8");
    assert.ok(body.startsWith("Owner note\n"));
    assert.ok(body.endsWith("\nTrailer"));
    assert.match(body, new RegExp(`head=${prepared}`, "u"));
    assert.doesNotMatch(body, /stale block/u);
  });

  it("replaces a commit on its branch that is not the bot's preparation", async () => {
    const repo = await fixture();
    const foreign = repo.pushForeignCandidate();
    const result = repo.run({ FIXTURE_OPEN_PR: "9", GITHUB_EVENT_NAME: "workflow_dispatch" });
    assert.equal(result.status, 0, result.stderr);
    const prepared = repo.candidate();
    assert.notEqual(prepared, foreign);
    assert.equal(repo.git("log", "-1", "--format=%an %s", prepared), `${bot} ${subject}`);
    assert.match(await readFile(repo.trace, "utf8"), /release:ade:prepare/u);
  });

  it("pushes nothing when the preparation or its checks fail", async () => {
    for (const [overrides, error] of [
      [{ FIXTURE_NOT_PREPARED: "1" }, /ade_release_intent_missing/u],
      [{ FIXTURE_CHECK_STATUS: "1" }, /ade_version_mismatch/u],
      [{ FIXTURE_LEAVE_INTENT: "1" }, /ade_release_intent_pending/u],
      // The preparation stages all of .changes/ade, so only the path check keeps a file the ADE
      // release does not own out of the pushed commit.
      [
        { FIXTURE_STRAY: "1" },
        /release_preparation_path_unexpected: \.changes\/ade\/stray\.md: .+ Land that change/u,
      ],
    ]) {
      const repo = await fixture();
      const result = repo.run(overrides);
      assert.notEqual(result.status, 0, JSON.stringify(overrides));
      assert.match(result.stderr, error);
      assert.equal(repo.candidate(), "");
      assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run|pr create|pr edit/u);
    }
  });

  it("stops before any push when it cannot own the existing pull request body", async () => {
    const repo = await fixture();
    assert.equal(repo.run().status, 0);
    const prepared = repo.candidate();
    repo.advanceMain();
    await writeFile(repo.trace, "");
    const result = repo.run({
      FIXTURE_OPEN_PR: "9",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      FIXTURE_BODY: "edited by hand",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release_pr_body_ownership_unknown/u);
    assert.equal(repo.candidate(), prepared);
    assert.doesNotMatch(await readFile(repo.trace, "utf8"), /workflow run|pr edit/u);
  });
});

describe("ADE release pull request body", () => {
  const coordinates = {
    repository: "owner/lervo",
    sourceRevision: "a".repeat(40),
    releaseRevision: "b".repeat(40),
    version: "0.27.1",
    runId: 42,
  };

  it("keeps every section of the pull request template in order", async () => {
    const template = await readFile(
      resolve(repositoryRoot, ".github/PULL_REQUEST_TEMPLATE.md"),
      "utf8",
    );
    const headings = (text) => text.match(/^## .+$/gmu);
    const body = renderAdeReleasePrBody(coordinates);
    assert.deepEqual(headings(body), headings(template));
    assert.match(body, /^## Summary\n/u);
    assert.doesNotMatch(body, /^# /mu);
    assert.match(body, /tag `ade-v0\.27\.1` names this head only through the pinned dispatch/u);
    assert.match(body, /\/actions\/runs\/42\)/u);
  });

  it("refuses coordinates it cannot vouch for", () => {
    for (const change of [
      { repository: "owner/lervo; rm" },
      { sourceRevision: "a".repeat(39) },
      { releaseRevision: "B".repeat(40) },
      { version: "v0.27.1" },
      { runId: "42a" },
    ])
      assert.throws(
        () => renderAdeReleasePrBody({ ...coordinates, ...change }),
        /ade_release_pr_coordinates_invalid/u,
      );
  });

  it("replaces only its managed block in an existing body", () => {
    const existingBody = `Owner note\n${managedStart}\nstale block\n${managedEnd}\nTrailer`;
    const body = renderAdeReleasePrBody({ ...coordinates, existingBody });
    assert.ok(body.startsWith(`Owner note\n${managedStart}\n`));
    assert.ok(body.endsWith(`${managedEnd}\nTrailer`));
    assert.doesNotMatch(body, /stale block/u);
    for (const unowned of [
      "no markers",
      `${managedStart}${managedStart}${managedEnd}`,
      `${managedEnd}${managedStart}`,
      `${managedStart}${"x".repeat(64 * 1024)}${managedEnd}`,
    ])
      assert.throws(
        () => renderAdeReleasePrBody({ ...coordinates, existingBody: unowned }),
        /release_pr_body_ownership_unknown/u,
      );
  });
});

async function fixture({ intent = true } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ade-release-prep-"));
  roots.push(root);
  const remote = resolve(root, "remote.git");
  const work = resolve(root, "work");
  const bin = resolve(root, "bin");
  const runnerTemp = resolve(root, "runner");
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
  await mkdir(runnerTemp);
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Fixture Author");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", remote);
  await writeFile(resolve(work, "apps/ade/package.json"), '{"version": "0.2.0"}\n');
  for (const path of [
    "apps/ade/src-tauri/tauri.conf.json",
    "apps/ade/Cargo.toml",
    "apps/ade/Cargo.lock",
  ])
    await writeFile(resolve(work, path), "0.2.0\n");
  await writeFile(resolve(work, "README.md"), "base\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "chore: base");
  const baseSha = git("rev-parse", "HEAD");
  if (intent)
    await writeFile(
      resolve(work, ".changes/ade/relint_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"),
      "impact: patch\n",
    );
  await writeFile(resolve(work, "feature.txt"), "feature\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "feat(ade): add feature");
  git("push", "--quiet", "origin", "main");
  const sourceSha = git("rev-parse", "HEAD");
  const fakes = {
    // The ADE release owners are tested in ade-release.test.mjs; this fixture records them and
    // changes the ADE release paths as they would.
    pnpm: `#!/bin/bash
printf 'pnpm %s\\n' "$*" >>"$FIXTURE_TRACE"
pending() { set -- .changes/ade/relint_*.yaml; [ -e "$1" ] && echo $# || echo 0; }
case "$*" in
  '--silent release:ade:prepare --json')
    if [ "$(pending)" = 0 ] || [ -n "\${FIXTURE_NOT_PREPARED:-}" ]; then echo '{"prepared": false}'; exit 0; fi
    echo '{"version": "0.2.1"}' >apps/ade/package.json
    for path in apps/ade/src-tauri/tauri.conf.json apps/ade/Cargo.toml apps/ade/Cargo.lock; do
      echo 0.2.1 >"$path"
    done
    [ -n "\${FIXTURE_LEAVE_INTENT:-}" ] || rm -f .changes/ade/relint_*.yaml
    echo notes >.changes/ade/current-release.md
    [ -z "\${FIXTURE_STRAY:-}" ] || echo stray >.changes/ade/stray.md
    printf '{\\n  "prepared": true,\\n  "version": "0.2.1"\\n}\\n' ;;
  '--silent release:ade:check --json')
    if [ -n "\${FIXTURE_CHECK_STATUS:-}" ]; then printf '{\\n  "pending": 0,\\n  "diagnostics": ["ade_version_mismatch: apps/ade/Cargo.toml"]\\n}\\n'; exit "$FIXTURE_CHECK_STATUS"; fi
    printf '{\\n  "pending": %s,\\n  "diagnostics": []\\n}\\n' "$(pending)" ;;
  *) exit 2 ;;
esac
`,
    // gh evaluates --jq itself, so this fake answers with the filtered text the scripts read.
    gh: `#!/bin/bash
printf 'gh %s\\n' "$*" >>"$FIXTURE_TRACE"
case "$1 $2" in
  'pr list') echo "\${FIXTURE_OPEN_PR:-}" ;;
  'pr view')
    case "$*" in
      *mergeable*) echo "\${FIXTURE_MERGEABLE:-MERGEABLE}" ;;
      *'--json body'*)
        if [ -n "\${FIXTURE_BODY:-}" ]; then printf '{"body": "%s"}\\n' "$FIXTURE_BODY"
        else printf '{"body": "Owner note\\\\n%s\\\\nstale block\\\\n%s\\\\nTrailer"}\\n' '${managedStart}' '${managedEnd}'; fi ;;
      *) exit 2 ;;
    esac ;;
  'api --method')
    case "$*" in
      *code-quality.yml*status=completed*)
        if [ -n "\${FIXTURE_CQ_FAILED:-}" ]; then echo "lervo/release-ade $FIXTURE_CQ_FAILED"; fi ;;
      *code-quality.yml*) if [ -n "\${FIXTURE_CQ_SUCCESS:-}" ]; then printf 'total 1\\n%s lervo/release-ade\\n' "$FIXTURE_CQ_SUCCESS"; else echo 'total 0'; fi ;;
      *) exit 2 ;;
    esac ;;
  'pr create'|'pr edit'|'workflow run') ;;
  *) exit 2 ;;
esac
`,
  };
  for (const [name, content] of Object.entries(fakes)) {
    await writeFile(resolve(bin, name), content);
    await chmod(resolve(bin, name), 0o755);
  }
  await writeFile(trace, "");
  const candidate = () =>
    spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
      cwd: remote,
      encoding: "utf8",
    }).stdout.trim();
  const commitOn = (parent, path, content, message) => {
    git("checkout", "--quiet", "--detach", parent);
    mkdirSync(dirname(resolve(work, path)), { recursive: true });
    writeFileSync(resolve(work, path), content);
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  return {
    trace,
    output,
    body: resolve(runnerTemp, "lervo-ade-release-pr.md"),
    firstSourceSha: sourceSha,
    sourceSha,
    git,
    candidate,
    advanceMain() {
      this.sourceSha = commitOn(this.sourceSha, "README.md", "moved\n", "docs: move main");
      git("push", "--quiet", "origin", `${this.sourceSha}:refs/heads/main`);
      return this.sourceSha;
    },
    releaseMain() {
      // An ADE release that merges after the source, which stays the source of the next run.
      const merged = commitOn(
        this.sourceSha,
        "apps/ade/package.json",
        '{"version": "0.2.1"}\n',
        "chore: merge the ADE release",
      );
      git("push", "--quiet", "origin", `${merged}:refs/heads/main`);
      return merged;
    },
    rewriteMain() {
      // A main that no longer contains the candidate's source, as after a force push over it.
      this.sourceSha = commitOn(
        baseSha,
        ".changes/ade/relint_bbbbbbbbbbbbbbbbbbbbbbbb.yaml",
        "impact: patch\n",
        "feat(ade): rewrite",
      );
      git("push", "--quiet", "--force", "origin", `${this.sourceSha}:refs/heads/main`);
      return this.sourceSha;
    },
    pushForeignCandidate() {
      const foreign = commitOn(this.sourceSha, "README.md", "by hand\n", subject);
      git("push", "--quiet", "origin", `${foreign}:refs/heads/${branch}`);
      return foreign;
    },
    run(overrides = {}) {
      git("checkout", "--quiet", "--detach", this.sourceSha);
      return spawnSync(process.execPath, [entrypointPath, "ade-candidate"], {
        cwd: work,
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FIXTURE_TRACE: trace,
          GITHUB_REPOSITORY: "owner/lervo",
          GITHUB_OUTPUT: output,
          GITHUB_EVENT_NAME: "workflow_run",
          GITHUB_RUN_ID: "42",
          RUNNER_TEMP: runnerTemp,
          RELEASE_SOURCE_SHA: this.sourceSha,
          ...overrides,
        },
      });
    },
  };
}
