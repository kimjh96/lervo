import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";
import { renderReleasePrBody } from "../lib/release-pr-body.mjs";

const workflowPath = resolve(
  import.meta.dirname,
  "../../../.github/workflows/release-preparation.yml",
);

async function readWorkflow() {
  return parse(await readFile(workflowPath, "utf8"));
}

/** How a run names the main check it follows, which the landing step reads (ADR-1192). */
const FOLLOWS =
  "(github.event.workflow_run.id || inputs.run_id) && format(' after run {0} attempt {1}', github.event.workflow_run.id || inputs.run_id, github.event.workflow_run.run_attempt || inputs.run_attempt)";

describe("CLI release preparation workflow", () => {
  it("has repository and pull-request authority without registry authority", async () => {
    const workflow = await readWorkflow();
    assert.deepEqual(workflow.permissions, {
      actions: "write",
      contents: "write",
      "pull-requests": "write",
    });
    assert.deepEqual(Object.keys(workflow.on).sort(), ["workflow_dispatch", "workflow_run"]);
    const source = await readFile(workflowPath, "utf8");
    assert.doesNotMatch(source, /NODE_AUTH_TOKEN|NPM_TOKEN|npm publish|release:stage/u);
  });

  it("reconciles one release branch through exact plan approval and hands off one tag", async () => {
    const workflow = await readWorkflow();
    assert.equal(workflow.jobs.reconcile["timeout-minutes"], 30);
    const steps = workflow.jobs.reconcile.steps;
    const install = steps.find(({ name }) => name === "Install dependencies");
    const completion = steps.find(({ name }) => name === "Check source release completion");
    const prepareStep = steps.find(({ id }) => id === "prepare");
    assert.equal(
      prepareStep.run,
      "node scripts/release/commands/reconcile-release-workflow.mjs candidate",
    );
    const prepare = {
      run: [
        await readFile(
          resolve(import.meta.dirname, "../lib/reconcile-release-candidate.sh"),
          "utf8",
        ),
        await readFile(
          resolve(import.meta.dirname, "../lib/release-preparation-commit.sh"),
          "utf8",
        ),
      ].join("\n"),
    };
    assert.equal(install.run, "pnpm install --frozen-lockfile");
    assert.equal(completion.if, "steps.admission.outputs.status == 'ready'");
    assert.match(completion.run, /release:completion:check --base/u);
    assert.match(completion.run, /RELEASE_SOURCE_SHA/u);
    assert.match(prepare.run, /pnpm release:prepare --json/u);
    assert.match(prepare.run, /git switch -C lervo\/release-cli "\$\{RELEASE_SOURCE_SHA\}"/u);
    assert.match(prepare.run, /git branch --set-upstream-to=origin\/main lervo\/release-cli/u);
    assert.match(
      prepare.run,
      /test "\$\(git merge-base HEAD '@\{upstream\}'\)" = "\$\{RELEASE_SOURCE_SHA\}"/u,
    );
    assert.match(prepare.run, /pnpm release:prepare --apply --approval "\$\{plan_id\}" --json/u);
    assert.doesNotMatch(prepare.run, /pnpm check/u);
    assert.match(prepare.run, /pnpm release:manifest:check/u);
    assert.match(prepare.run, /pnpm release:sbom:check/u);
    assert.match(prepare.run, /pnpm release:completion:check --base/u);
    // Admission found main contains the source; candidate publication never asks again (ADR-0712).
    assert.doesNotMatch(prepare.run, /check-release-ci\.mjs/u);
    assert.match(
      prepare.run,
      /git push --force-with-lease="refs\/heads\/lervo\/release-cli:\$\{previous_sha\}"/u,
    );
    assert.doesNotMatch(prepare.run, /-F force=true|git push --force /u);
    assert.match(prepare.run, /gh pr list .*--state open/u);
    assert.match(prepare.run, /gh pr create .*--body-file "\$\{body_file\}"/u);
    assert.match(prepare.run, /gh pr edit .*--body-file "\$\{body_file\}"/u);
    assert.match(prepare.run, /render-release-pr\.mjs/u);
    assert.match(prepare.run, /gh workflow run "\$\{workflow\}" .*-f expected_sha="\$\{commit\}"/u);
    assert.match(
      prepare.run,
      /release_dispatch_once code-quality\.yml "\$\{branch\}" "\$\{commit\}" -f base_sha="\$\{base\}"/u,
    );
    assert.match(
      prepare.run,
      /release_dispatch_once cli-release-matrix\.yml "\$\{branch\}" "\$\{commit\}"\n/u,
    );
    assert.match(
      prepare.run,
      /release_verification_dispatch lervo\/release-cli "\$\{release_commit\}" "\$\{RELEASE_SOURCE_SHA\}"/u,
    );
    const body = renderReleasePrBody({
      repository: "owner/repo",
      sourceRevision: "a".repeat(40),
      releaseRevision: "b".repeat(40),
      planId: `relprep_${"c".repeat(24)}`,
      runId: 7,
    });
    for (const heading of [
      "Summary",
      "Scope and authority",
      "Contract and architecture",
      "Release impact",
      "Verification",
      "Knowledge and documentation",
      "Risk and recovery",
      "Checklist",
    ])
      assert.match(body, new RegExp(`^## ${heading}$`, "mu"));
    assert.doesNotMatch(prepare.run, /CHANGELOG\.md/u);
    const tagStep = steps.find(
      ({ name }) => name === "Tag a merged release at its preparation commit",
    );
    assert.equal(tagStep.run, "node scripts/release/commands/reconcile-release-workflow.mjs tag");
    const tag = {
      ...tagStep,
      run: await readFile(resolve(import.meta.dirname, "../lib/reconcile-release-tag.sh"), "utf8"),
    };
    // Every admitted run tags a merged, untagged release, whatever the candidate step did, and so
    // does a run after a main check that did not pass (ADR-0725, decision 4).
    assert.equal(
      tag.if,
      "${{ !cancelled() && (steps.admission.outputs.status == 'ready' || env.TAG_ONLY == 'true') }}",
    );
    assert.ok(steps.indexOf(tagStep) > steps.indexOf(prepareStep));
    assert.ok(
      tag.run.indexOf("check-release-ci.mjs --full --prepared") <
        tag.run.indexOf("pnpm release:tag"),
    );
    assert.match(tag.run, /git config user\.name "\$\{release_bot_name\}"/u);
    assert.match(tag.run, /git config user\.email "\$\{release_bot_email\}"/u);
    assert.match(
      tag.run,
      /plan="\$\(node scripts\/release\/commands\/tag-cli-release\.mjs --json\)" \|\| true/u,
    );
    assert.match(tag.run, /exit 1/u);
    assert.doesNotMatch(tag.run, /plan="\$\(pnpm release:tag --json/u);
    assert.match(tag.run, /pnpm release:tag --apply --approval "\$\{plan_id\}" --json/u);
    assert.match(tag.run, /git push origin "\$\{tag\}"/u);
    assert.equal(workflow.env.GH_TOKEN, "${{ github.token }}");
    assert.match(tag.run, /actions\/workflows\/cli-release-matrix\.yml\/runs/u);
    assert.match(tag.run, /select\(\.head_sha == \$sha\)/u);
    assert.match(tag.run, /gh workflow run cli-release-matrix\.yml --ref "\$\{tag\}"/u);
  });
});

it("names a pinned run by the pull request and head its wait looks for (ADR-1003)", async () => {
  const workflow = await readWorkflow();
  const scripts = resolve(
    import.meta.dirname,
    "../../../.agents/skills/deploy-lervo-release/scripts",
  );
  const wait = await readFile(resolve(scripts, "wait-release.sh"), "utf8");
  const reader = await readFile(resolve(scripts, "wait-release-tag-request.sh"), "utf8");
  const name = /^release_preparation_name="(?<name>[^"]+)"$/mu.exec(wait)?.groups?.name;
  const pinned = /^tag_request_title="\$release_preparation_name(?<pinned>[^"]+)"$/mu.exec(reader)
    ?.groups?.pinned;
  assert.equal(workflow.name, name);
  assert.equal(
    workflow["run-name"],
    `${name}\${{ inputs.pull_request && format('${pinned}{0} at {1}', inputs.pull_request, inputs.head) || ${FOLLOWS} || '' }}`,
  );
});

it("admits only same-repository successful push evidence and serializes effects", async () => {
  const workflow = await readWorkflow();
  assert.deepEqual(workflow.on.workflow_run, {
    workflows: ["Code quality"],
    branches: ["main"],
    types: ["completed"],
  });
  // A waiting tag request is never replaced, and no candidate refresh runs beside it (ADR-1003).
  assert.deepEqual(workflow.concurrency, {
    group: "cli-release-preparation",
    queue: "max",
    "cancel-in-progress": false,
  });
  assert.match(workflow.jobs.reconcile.if, /head_repository.full_name == github.repository/u);
  assert.match(workflow.jobs.reconcile.if, /workflow_run.event == 'push'/u);
  // The landing step's merge has a dispatched check in place of a push run (ADR-1192).
  assert.match(workflow.jobs.reconcile.if, /workflow_run.event == 'workflow_dispatch'/u);
  const admission = workflow.jobs.reconcile.steps.find(
    ({ run }) => run === "node scripts/release/commands/check-release-ci.mjs --plan",
  );
  assert.ok(admission);
  // A blocked dispatched preparation fails its run with the reason (ADR-0781); nothing may hide it.
  assert.equal(admission.id, "admission");
  assert.equal(admission["continue-on-error"], undefined);
});

it("starts nothing after a superseded main push run, not even the tag step (ADR-0741)", async () => {
  const workflow = await readWorkflow();
  // Only the gate cancels a main push run, once a newer main commit exists; that commit's run
  // prepares or tags instead. A pass prepares, a failure still tags (ADR-0725), and a dispatch
  // reads no Code quality run.
  const evidence =
    "github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' ||\n" +
    " ((github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch') &&\n" +
    "  github.event.workflow_run.head_branch == 'main' &&\n" +
    "  github.event.workflow_run.conclusion != 'cancelled' &&\n" +
    "  github.event.workflow_run.head_repository.full_name == github.repository))";
  assert.equal(workflow.jobs.route.if, evidence);
  assert.equal(
    workflow.jobs.reconcile.if,
    `!cancelled() && (inputs.run_id == '' || needs.route.outputs.source != '') && ${evidence}`,
  );
  // Every other job waits for these two, so none starts after a superseded run.
  for (const [name, job] of Object.entries(workflow.jobs))
    if (!["route", "reconcile"].includes(name))
      assert.ok(
        [job.needs].flat().some((need) => ["route", "reconcile"].includes(need)),
        name,
      );
});

it("runs only the tag step after a main check that did not pass (ADR-0725)", async () => {
  const workflow = await readWorkflow();
  assert.equal(
    workflow.env.TAG_ONLY,
    "${{ (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion != 'success') || inputs.pull_request != '' }}",
  );
  for (const job of ["route", "reconcile"])
    assert.doesNotMatch(workflow.jobs[job].if, /conclusion == 'success'/u, job);
  const steps = workflow.jobs.reconcile.steps;
  const step = (name) => steps.find((candidate) => candidate.name === name);
  // Admission, and with it every candidate effect, needs a passing main check.
  assert.equal(step("Admit a verified commit on main").if, "env.TAG_ONLY != 'true'");
  for (const name of [
    "Install dependencies",
    "Check source release completion",
    "Prepare or update the release pull request",
  ])
    assert.equal(step(name).if, "steps.admission.outputs.status == 'ready'", name);
  // The tag still verifies its preparation's own dispatched run before it creates anything.
  const tag = await readFile(
    resolve(import.meta.dirname, "../lib/reconcile-release-tag.sh"),
    "utf8",
  );
  assert.ok(tag.indexOf("check-release-ci.mjs --full --prepared") < tag.indexOf("git push origin"));
  assert.match(workflow.jobs.route.steps.at(-1).run, /\[ "\$\{TAG_ONLY\}" = true \]/u);
  // Once it tags, the step reruns the main check that failed on `exact` metadata, in full.
  assert.equal(step("Tag a merged release at its preparation commit").id, "tag");
  assert.match(
    tag,
    /git push origin "\$\{tag\}"\n\s*#[^\n]*\n\s*#[^\n]*\n\s*echo 'tagged=true' >>"\$\{GITHUB_OUTPUT/u,
  );
  const rerun = step("Rerun the failed main check now that its release is tagged");
  assert.equal(
    rerun.if,
    "${{ !cancelled() && env.RELEASE_CI_RUN_ID != '' && env.TAG_ONLY == 'true' && steps.tag.outputs.tagged == 'true' }}",
  );
  assert.equal(rerun["continue-on-error"], true);
  // The rerun's end starts the main guard's `workflow_run` (ADR-1018).
  assert.equal(rerun.run, 'gh run rerun "${RELEASE_CI_RUN_ID}" --repo "${GITHUB_REPOSITORY}"');
  assert.ok(
    steps.indexOf(rerun) > steps.indexOf(step("Tag a merged release at its preparation commit")),
  );
});

it("tags a pinned release pull request's preparation before it merges (ADR-0767)", async () => {
  const workflow = await readWorkflow();
  const input = workflow.on.workflow_dispatch.inputs.pull_request;
  assert.equal(input.required, false);
  assert.equal(input.default, "");
  // A pinned dispatch runs only the tag step, from the pull request the input names.
  assert.match(workflow.env.TAG_ONLY, /\|\| inputs\.pull_request != ''/u);
  assert.equal(workflow.env.RELEASE_PINNED_PULL_REQUEST, "${{ inputs.pull_request }}");
  // Its route and reconcile run on main's ref, as any dispatch from `--ref main` does.
  for (const job of ["route", "reconcile"])
    assert.match(workflow.jobs[job].if, /github\.event_name == 'workflow_dispatch'/u, job);
  // No main check failed before it, so it never reruns one.
  const rerun = workflow.jobs.reconcile.steps.find(
    ({ name }) => name === "Rerun the failed main check now that its release is tagged",
  );
  assert.match(rerun.if, /env\.RELEASE_CI_RUN_ID != ''/u);
});

// Fakes for the candidate script: git answers the candidate's parent and ancestry, gh the open pull
// request, its mergeable state, and the newest completed dispatched verification of the candidate,
// which ended with `newest` on `newestBranch` only for failedWorkflow. An `undispatchedRun`
// conclusion answers only a query without the dispatch filter, and `ghFails` fails every completed
// run query. Every call lands in the trace.
async function runCandidate({
  followsRun = true,
  contained = true,
  older = false,
  mergeable = "MERGEABLE",
  failedWorkflow = "none",
  newest = "failure",
  newestBranch = "lervo/release-cli",
  undispatchedRun = "",
  ghFails = false,
  candidateSource = "e".repeat(40),
  mainManifest = '{"version": "0.2.0"}',
}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-release-candidate-"));
  await mkdir(resolve(root, "bin"));
  await mkdir(resolve(root, ".changes"));
  await writeFile(resolve(root, ".changes/fixture.yaml"), "pending fixture");
  const fakes = {
    git: `#!/bin/bash
printf 'git %s\\n' "$*" >>"$CI_FIXTURE_TRACE"
case "$*" in
  'ls-remote --heads origin refs/heads/lervo/release-cli') printf '%s\\trefs/heads/lervo/release-cli\\n' "$CANDIDATE" ;;
  "rev-parse $CANDIDATE^") echo "$CANDIDATE_SOURCE" ;;
  "merge-base --is-ancestor $CANDIDATE_SOURCE $RELEASE_SOURCE_SHA") [ "$CONTAINED" = true ] ;;
  "merge-base --is-ancestor $RELEASE_SOURCE_SHA $CANDIDATE_SOURCE") [ "$OLDER" = true ] ;;
  "show $RELEASE_SOURCE_SHA:apps/cli/package.json") echo '{"version": "0.2.0"}' ;;
  'show refs/remotes/origin/main:apps/cli/package.json') printf '%s\\n' "$MAIN_MANIFEST" ;;
  'merge-base HEAD @{upstream}') echo "$RELEASE_SOURCE_SHA" ;;
  'rev-parse HEAD') echo bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
  'diff --name-only '*) echo apps/cli/package.json ;;
esac
`,
    pnpm: `#!/bin/bash
printf 'pnpm %s\\n' "$*" >>"$CI_FIXTURE_TRACE"
if [ "$*" = 'release:prepare --json' ]; then echo '{"planId":"relprep_cccccccccccccccccccccccc"}'; fi
`,
    node: `#!/bin/bash
printf 'node %s\\n' "$*" >>"$CI_FIXTURE_TRACE"
if [ "$1" = 'scripts/release/commands/render-release-pr.mjs' ]; then echo '## Summary'; fi
`,
    gh: `#!/bin/bash
printf 'gh %s\\n' "$*" >>"$CI_FIXTURE_TRACE"
case "$1 $2" in
  'pr list') echo 41 ;;
  'pr view') case "$*" in *mergeable*) echo "$MERGEABLE" ;; *) echo '{"body":""}' ;; esac ;;
  'api --method') case "$*" in
    *status=completed*)
      [ "$GH_FAILS" = true ] && exit 1
      case "$*" in
        *event=workflow_dispatch*) ;;
        *) [ -n "$UNDISPATCHED_RUN" ] && printf 'lervo/release-cli %s\\n' "$UNDISPATCHED_RUN" ;;
      esac
      case "$*" in
        *"/$FAILED_WORKFLOW/"*) printf '%s %s\\nlervo/release-cli success\\n' "$NEWEST_BRANCH" "$NEWEST" ;;
        *) echo 'lervo/release-cli success' ;;
      esac ;;
    *) echo 'total 0' ;;
  esac ;;
esac
`,
  };
  for (const [name, content] of Object.entries(fakes)) {
    const path = resolve(root, "bin", name);
    await writeFile(path, content);
    await chmod(path, 0o755);
  }
  const trace = resolve(root, "effects.log");
  const output = resolve(root, "output.txt");
  await writeFile(trace, "");
  await writeFile(output, "");
  try {
    const result = spawnSync(
      "bash",
      [resolve(import.meta.dirname, "../lib/reconcile-release-candidate.sh")],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env.PATH}`,
          RELEASE_SOURCE_SHA: "a".repeat(40),
          CANDIDATE: "d".repeat(40),
          CANDIDATE_SOURCE: candidateSource,
          CONTAINED: String(contained),
          OLDER: String(older),
          MERGEABLE: mergeable,
          FAILED_WORKFLOW: failedWorkflow,
          NEWEST: newest,
          NEWEST_BRANCH: newestBranch,
          UNDISPATCHED_RUN: undispatchedRun,
          GH_FAILS: String(ghFails),
          MAIN_MANIFEST: mainManifest,
          RELEASE_CI_RUN_ID: followsRun ? "7" : "",
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: "owner/repo",
          RUNNER_TEMP: root,
          CI_FIXTURE_TRACE: trace,
        },
        timeout: 20_000,
        encoding: "utf8",
      },
    );
    return {
      ...result,
      effects: await readFile(trace, "utf8"),
      output: await readFile(output, "utf8"),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("keeps an open candidate whose source main contains while main moves", async () => {
  const result = await runCandidate({});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^disposition=release_pr_kept$/mu);
  assert.doesNotMatch(result.effects, /^pnpm release:prepare|^git push|^gh pr (create|edit)/mu);
  // The kept candidate's verification still starts if it never did.
  assert.match(
    result.effects,
    new RegExp(
      `^gh workflow run code-quality\\.yml --ref lervo/release-cli -f expected_sha=${"d".repeat(40)} -f base_sha=${"e".repeat(40)}$`,
      "mu",
    ),
  );
}, 15_000);

it("keeps a newer candidate when a late check of an older main commit finishes", async () => {
  // Main checks finish out of order: run 47495195481 for 45b2401c5 finished after 998b48d42's and
  // replaced its candidate 0083c7057 with 6da4bc3ab, a release without #1172 (pli_813e018e).
  const result = await runCandidate({ contained: false, older: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^disposition=release_pr_kept$/mu);
  assert.doesNotMatch(result.effects, /^pnpm release:prepare|^git push|^gh pr (create|edit)/mu);
}, 15_000);

it("refreshes the candidate on dispatch, on a source main lacks, or on a conflict", async () => {
  for (const options of [
    { followsRun: false },
    { contained: false },
    { mergeable: "CONFLICTING" },
  ]) {
    const result = await runCandidate(options);
    assert.equal(result.status, 0, `${JSON.stringify(options)} ${result.stderr}`);
    assert.match(result.output, /^disposition=release_pr$/mu, JSON.stringify(options));
    assert.match(result.effects, /^pnpm release:prepare --json$/mu);
    assert.match(result.effects, /^git push --force-with-lease=/mu);
    assert.match(result.effects, /^gh pr edit 41 /mu);
  }
}, 30_000);

it("prepares nothing from a source that a release merged after", async () => {
  // Runs 51475485001 and 51482282111 started after v0.105.12 and v0.105.13 had merged, from main
  // commits that lacked those merges, and failed on the tagged version.
  const result = await runCandidate({ contained: false, mainManifest: '{"version": "0.2.1"}' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^disposition=release_source_superseded$/mu);
  assert.match(result.stdout, /^::notice::CLI 0\.2\.1 merged into main after a{40}, /mu);
  // Main is fetched before its version is read.
  assert.match(
    result.effects,
    /^git fetch --quiet origin \+refs\/heads\/main:refs\/remotes\/origin\/main\n(?:git show .*\n)+$/mu,
  );
  assert.doesNotMatch(
    result.effects,
    /^pnpm |^git (push|switch)|^gh pr (create|edit)|^gh workflow run/mu,
  );
}, 15_000);

it("stops when main's version cannot be read", async () => {
  const result = await runCandidate({ contained: false, mainManifest: "{}" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /release_version_unreadable: refs\/remotes\/origin\/main/u);
  assert.doesNotMatch(result.output, /disposition=/u);
  assert.doesNotMatch(result.effects, /^pnpm |^git push/mu);
}, 15_000);

it("refreshes a candidate whose own verification failed once main moves past it", async () => {
  // 8cce10f16 was kept on ancestry alone while its dispatched verification failed five times
  // (10:31-12:17Z) on a packed smoke bug that #1523 had fixed on main (pli_5d0fb08e).
  for (const failedWorkflow of ["code-quality.yml", "cli-release-matrix.yml"]) {
    const result = await runCandidate({ failedWorkflow });
    assert.equal(result.status, 0, `${failedWorkflow} ${result.stderr}`);
    assert.match(result.output, /^disposition=release_pr$/mu, failedWorkflow);
    assert.match(result.effects, /^pnpm release:prepare --json$/mu);
    assert.match(result.effects, /^git push --force-with-lease=/mu);
  }
}, 30_000);

it("keeps a failed candidate when a late check of an older main commit finishes", async () => {
  // An older source cannot carry a fix that the newer candidate lacks.
  const result = await runCandidate({
    contained: false,
    older: true,
    failedWorkflow: "code-quality.yml",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^disposition=release_pr_kept$/mu);
  assert.doesNotMatch(result.effects, /^pnpm release:prepare|^git push|^gh pr (create|edit)/mu);
}, 15_000);

// Each case below names one rule of ADR-0712 decision 3 that a mutation of the script broke while
// every case above still passed (Orin's review of #1549, pli_5d0fb08e).
describe("a failed candidate verification", () => {
  const assertKept = (result) => {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /^disposition=release_pr_kept$/mu);
    assert.doesNotMatch(result.effects, /^pnpm release:prepare|^git push/mu);
  };
  const assertRefreshed = (result) => {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /^disposition=release_pr$/mu);
    assert.match(result.effects, /^pnpm release:prepare --json$/mu);
  };

  it("stops the reconcile when the run query fails", async () => {
    const result = await runCandidate({ ghFails: true });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.output, /disposition=/u);
    assert.doesNotMatch(result.effects, /^pnpm release:prepare|^git push|^gh workflow run/mu);
  }, 15_000);

  it("keeps a failed candidate whose source equals the admitted source", async () => {
    assertKept(
      await runCandidate({
        older: true,
        failedWorkflow: "code-quality.yml",
        candidateSource: "a".repeat(40),
      }),
    );
  }, 15_000);

  it("counts timed_out and startup_failure as failures", async () => {
    assertRefreshed(
      await runCandidate({ failedWorkflow: "code-quality.yml", newest: "timed_out" }),
    );
    assertRefreshed(
      await runCandidate({ failedWorkflow: "cli-release-matrix.yml", newest: "startup_failure" }),
    );
  }, 30_000);

  it("keeps a candidate whose newest run was cancelled", async () => {
    assertKept(await runCandidate({ failedWorkflow: "code-quality.yml", newest: "cancelled" }));
  }, 15_000);

  it("ignores a failed run of the same commit on another branch", async () => {
    assertKept(await runCandidate({ failedWorkflow: "code-quality.yml", newestBranch: "other" }));
  }, 15_000);

  it("ignores a failed run that was not dispatched", async () => {
    assertKept(await runCandidate({ undispatchedRun: "failure" }));
  }, 15_000);
});
