import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { ADE_JOB_NAMES, ADE_TESTED_UNITS } from "../lib/ci-ade-scope.mjs";
import { BASE_CHANGE_HOLD_TITLE } from "../lib/ci-main-moved-gate.mjs";
import { MAIN_MOVED_WORKFLOW } from "../lib/ci-main-moved-sweep.mjs";
import { MAIN_BRANCH } from "../lib/ci-main-moved.mjs";
import { WHOLE_MAIN_ARTIFACT } from "../lib/ci-main-whole-run.mjs";
import { PASSED_BASE_STEP } from "../lib/ci-passed-base.mjs";
import {
  CI_TEST_JOB,
  CI_TEST_SHARD_COUNT,
  CI_TEST_SHARD_JOB,
  ciTestShardJobName,
} from "../lib/ci-test-shard-jobs.mjs";
import { CI_VERIFICATION_CONTRACT } from "../lib/ci-verification-plan.mjs";
import { NEEDED_JOBS } from "../lib/landing-run.mjs";
import { STATUS_DESCRIPTION_LIMIT } from "./fixtures/github-commit-status.mjs";
import { classifyFailure } from "../lib/main-guard.mjs";
import { evaluateWorkflowValue, workflowConditionHolds } from "./fixtures/workflow-expression.mjs";

/** The last steps of the verification job, which only a dispatched run takes (ADR-1193). */
const DISPATCHED_ENDING = [
  "Report the verdict of a landing on its commit",
  "Dispatch the landing step for this run",
];
const repositoryRoot = resolve(import.meta.dirname, "../../..");
const workflowPath = resolve(repositoryRoot, ".github/workflows/code-quality.yml");

describe("code-quality workflow", () => {
  it("names to a landing exactly the jobs its required check cannot pass without", async () => {
    const { jobs } = parse(await readFile(workflowPath, "utf8"));
    // The build runs only when the native files are there, so their build decides too; the attempt to
    // reuse them does not.
    const needed = new Set([...jobs.verification.needs, "native-runtime"]);
    const starts = new Set();
    for (const [id, { name }] of Object.entries(jobs)) {
      const [fixed] = name.split("${{");
      const start = NEEDED_JOBS.find((entry) => fixed.startsWith(entry));
      assert.equal(start !== undefined, needed.has(id), name);
      if (start) starts.add(start);
    }
    assert.equal(starts.size, NEEDED_JOBS.length);
  });

  it("runs one main push at a time and keeps every other run out of its way (ADR-1044)", async () => {
    // A daily run on main once cancelled the push run that release preparation admits (ADR-0712),
    // and one group per branch held a new run back until the last report job of the run it
    // cancelled got a runner (ADR-1033).
    const workflow = parse(await readFile(workflowPath, "utf8"));
    assert.ok(workflow.on.schedule);
    const { group, "cancel-in-progress": cancels, ...rest } = workflow.concurrency;
    // The default queue holds one waiting run and drops it for a newer one.
    assert.deepEqual(rest, {});
    const expression = /^code-quality-(\$\{\{.*\}\})$/u.exec(group)[1];
    const groupOf = (event_name, ref, run_attempt = "1") =>
      evaluateWorkflowValue(expression, { github: { event_name, ref, run_attempt, run_id: "42" } });
    // The landing step dispatches the check of its own merge, which counts as a push (ADR-1192).
    for (const event of ["push", "workflow_dispatch"]) {
      assert.equal(groupOf(event, "refs/heads/main"), "main");
      // No later push may drop a rerun that someone asked for.
      assert.equal(groupOf(event, "refs/heads/main", "2"), "42");
    }
    assert.equal(groupOf("pull_request", "refs/pull/7/merge"), "42");
    assert.equal(groupOf("workflow_dispatch", "refs/heads/lervo/release-cli"), "42");
    assert.equal(groupOf("schedule", "refs/heads/main"), "schedule");
    // A main run in progress goes on to its verdict; only the daily run replaces the one before it.
    const cancelsIn = (event_name) => evaluateWorkflowValue(cancels, { github: { event_name } });
    assert.equal(cancelsIn("schedule"), true);
    for (const event of ["push", "pull_request", "workflow_dispatch"])
      assert.equal(cancelsIn(event), false);
  });

  it("cancels the older runs of a pull request or dispatched branch before it plans (ADR-1033)", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const { steps, permissions } = workflow.jobs.plan;
    const at = steps.findIndex(({ run }) => run === "node scripts/quality/ci-older-runs.mjs");
    assert.equal(steps[at - 1].name, "Set up Node");
    assert.equal(steps[at + 1].id, "merge");
    // A push to main keeps its check, so it neither cancels nor is cancelled here.
    const runs = (event_name, ref) => holds(steps[at].if, { github: { event_name, ref } });
    assert.equal(runs("pull_request", "refs/pull/7/merge"), true);
    assert.equal(runs("workflow_dispatch", "refs/heads/lervo/release-cli"), true);
    for (const event of ["push", "workflow_dispatch", "schedule"])
      assert.equal(runs(event, "refs/heads/main"), false, event);
    assert.equal(steps[at]["continue-on-error"], true);
    assert.ok(steps[at]["timeout-minutes"] < workflow.jobs.plan["timeout-minutes"]);
    assert.equal(steps[at].env.BRANCH, "${{ github.head_ref || github.ref_name }}");
    assert.equal(permissions.actions, "write");
  });

  it("runs the ADE jobs inside the required check on the merge the plan verifies (ADR-0800)", async () => {
    // #1421 merged on 2026-12-08 on a pass of a path-filtered ADE workflow that main did not
    // require and nothing verified again after #1464 and #1541 added the checks it broke.
    const workflow = parse(await readFile(workflowPath, "utf8"));
    await assert.rejects(readFile(resolve(repositoryRoot, ".github/workflows/ade.yml"), "utf8"));
    assert.equal(workflow.jobs.plan.outputs.ade, "${{ steps.plan.outputs.ade }}");
    for (const name of ["ade", "ade-browser"]) {
      const job = workflow.jobs[name];
      assert.equal(job.needs, "plan", name);
      const runs = (ade) => holds(job.if, { needs: { plan: { outputs: { ade } } } });
      assert.deepEqual([runs("true"), runs("false")], [true, false], name);
      assert.ok(workflow.jobs.verification.needs.includes(name), name);
      // The first step only names the run whose verdict is taken; the others run without one.
      const [, checkout, align] = job.steps;
      assert.equal(checkout.name, "Check out repository", name);
      assert.equal(checkout.with["fetch-depth"], 0, name);
      const { if: always, ...merge } = workflow.jobs.quality.steps[1];
      assert.equal(merge.name, "Check out the merge the plan verifies", name);
      assert.deepEqual(align, { ...merge, if: `env.REUSED_RUN == '' && ${always}` }, name);
    }
    assert.equal(workflow.jobs.ade.name, "ADE checks");
    const commands = workflow.jobs.ade.steps.map((step) => step.run ?? "");
    for (const command of [
      "node scripts/release/commands/check-ade-release.mjs",
      "pnpm --filter @lervo/ade run check:interface",
      "pnpm --filter @lervo/ade run check:shell",
      'pnpm --filter @lervo/ade run check:dependencies --unless-changed-since="$BASE_SHA"',
      "pnpm --filter @lervo/catalog run check",
    ])
      assert.ok(commands.includes(command), command);
  });

  it("runs the ADE's tests once, in the shards or, without shards, in the ADE checks job (ADR-1183)", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const { scripts } = JSON.parse(
      await readFile(resolve(repositoryRoot, "apps/ade/package.json"), "utf8"),
    );
    // The job's four steps are the whole of `pnpm ade:check`, which a person runs.
    assert.equal(
      scripts.check,
      "pnpm check:interface && pnpm test && pnpm check:shell && pnpm check:dependencies",
    );
    // The plan adds exactly the units those tests are in to the shards' selection.
    const [vitest, run, root, at, ...units] = scripts.test.split(" ");
    assert.deepEqual([vitest, run, root, at], ["vitest", "run", "--root", "../.."]);
    assert.deepEqual(units.toSorted(), [...ADE_TESTED_UNITS].toSorted());
    const { ade, test } = workflow.jobs;
    const tests = ade.steps.find((step) => step.run === "pnpm --filter @lervo/ade run test");
    // An ADE verdict is taken only from a run that passed whole, its shards included (ADR-1120).
    for (const coverage of ["full", "documentation_only"]) {
      const build = { result: coverage === "full" ? "success" : "skipped" };
      const needs = { plan: { outputs: { coverage } }, "release-artifacts": build };
      const inJob = holds(tests.if, { needs, env: { REUSED_RUN: "" } });
      const inShards = holds(test.if, { needs, functions: { cancelled: () => false } });
      assert.deepEqual([inJob, inShards], [coverage !== "full", coverage === "full"]);
    }
  });

  it("lets an advisory stand only for a pull request and its landing (ADR-1216)", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const { ade, verification } = workflow.jobs;
    const step = ade.steps.find(({ id }) => id === "dependencies");
    assert.equal(
      step.env.BASE_SHA,
      "${{ needs.plan.outputs.plannedEvent == 'pull_request' && needs.plan.outputs.base || '' }}",
    );
    assert.equal(ade.outputs.advisories, "${{ steps.dependencies.outputs.advisories }}");
    const receipt = verification.steps.find(({ name }) => name === "Publish the ADE receipt");
    const passed = { result: "success" };
    const publishes = (advisories) =>
      holds(receipt.if, {
        needs: {
          plan: { outputs: { reuseAde: "" } },
          ade: { ...passed, outputs: { advisories } },
          "ade-browser": passed,
        },
      });
    assert.deepEqual([publishes(""), publishes("open")], [true, false]);
  });

  it("runs the catalog's accessibility pass in the ADE layout job after WebKit installs", async () => {
    // Twelve accessibility findings reached main while the pass ran only locally (ADR-0742); the
    // pass runs from the catalog's package (ADR-0760).
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const commands = workflow.jobs["ade-browser"].steps.map((step) => step.run ?? "");
    const webkit = commands.findIndex((command) => command.includes("install --with-deps webkit"));
    const accessibility = commands.indexOf("pnpm --filter @lervo/catalog run test:accessibility");
    assert.ok(webkit >= 0, "the layout job installs WebKit");
    assert.ok(accessibility > webkit, "the accessibility pass runs after WebKit installs");
  });

  it("runs every ADE WebKit check in one of the layout job's suites", async () => {
    // The checks took about 383 s of the job's 15 minutes in one runner, so they run as suites
    // on a runner each (pli_48f21e6b); a split must not drop a check.
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const { scripts } = JSON.parse(
      await readFile(resolve(repositoryRoot, "apps/ade/package.json"), "utf8"),
    );
    const suites = workflow.jobs["ade-browser"].strategy.matrix.suite;
    // Each suite runs its checks through `run-checks.mjs`, which keeps going after one fails: a
    // `&&` chain hid check-image-viewer's failure behind check-layout's on main (pli_d5510744).
    const checks = suites.flatMap((suite) => {
      const [node, runner, ...names] = scripts[`test:${suite}`].split(" ");
      assert.deepEqual([node, runner], ["node", "scripts/run-checks.mjs"], `test:${suite}`);
      // `run-checks.mjs` gives an option to the check before it: a check is whole, or in all its parts.
      const parts = new Map();
      for (const [index, name] of names.entries()) {
        if (name.startsWith("--")) continue;
        assert.match(name, /^check-[a-z-]+\.mjs$/u, `test:${suite}`);
        const option = names[index + 1]?.startsWith("--") ? names[index + 1] : null;
        parts.set(name, [...(parts.get(name) ?? []), option]);
      }
      for (const [name, options] of parts) {
        const whole = options.length === 1 && options[0] === null;
        const every = options.map((_, index) => `--part=${index + 1}/${options.length}`);
        assert.deepEqual(options, whole ? [null] : every, `${name} in test:${suite}`);
      }
      return [...parts.keys()];
    });
    assert.equal(new Set(checks).size, checks.length, "a check runs in one suite alone");
    const step = workflow.jobs["ade-browser"].steps.find(({ run }) => run?.includes("run test:"));
    assert.equal(
      step.run,
      "pnpm --filter @lervo/ade run test:${{ matrix.suite }} --at-once=2",
      "a job runs two of its suite's checks at once",
    );
    assert.deepEqual(Object.keys(workflow.jobs["ade-browser"].strategy.matrix), ["suite"]);
    const minutes = workflow.jobs["ade-browser"]["timeout-minutes"];
    assert.ok(Number.isInteger(minutes) && minutes > 0, "one time limit for every suite");
    for (const check of [
      "check-layout",
      "check-views",
      "check-image-viewer",
      "check-main-area",
      "check-live-end",
      "check-reading",
      "check-questions",
      "check-popovers",
      "check-built-app",
      "check-status-line",
      "check-motion-rules",
      "check-fade-clocks",
      "check-launch",
    ]) {
      assert.ok(checks.includes(`${check}.mjs`), check);
    }
  });

  it("groups the other main push checks by commit and never cancels them", async () => {
    for (const [file, prefix] of [
      ["commit-convention.yml", "commit-convention-${{ github.workflow }}-"],
    ]) {
      const workflow = parse(
        await readFile(resolve(repositoryRoot, ".github/workflows", file), "utf8"),
      );
      assert.equal(
        workflow.concurrency.group,
        `${prefix}\${{ github.ref == 'refs/heads/main' && github.sha || github.ref }}`,
        file,
      );
      assert.equal(
        workflow.concurrency["cancel-in-progress"],
        "${{ github.ref != 'refs/heads/main' }}",
      );
    }
  });

  it("checks pull requests and direct main pushes against their exact base", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const steps = workflow.jobs.quality.steps;
    const checkout = steps.find(({ name }) => name === "Check out repository");
    const architecture = steps.find(({ name }) => name === "Check architecture boundaries");
    const pullRequest = steps.find(({ name }) => name === "Check pull-request release completion");
    const directMain = steps.find(({ name }) => name === "Check direct-main release completion");

    assert.equal(checkout.with["fetch-depth"], 0);
    assert.equal(checkout.with["persist-credentials"], false);
    assert.equal(architecture.run, "pnpm architecture:check");
    assert.equal(pullRequest.if, "github.event_name == 'pull_request'");
    assert.match(pullRequest.run, /release:completion:check --base/u);
    assert.equal(pullRequest.env.BASE_SHA, "${{ needs.plan.outputs.base }}");
    assert.match(pullRequest.run, /--base "\$BASE_SHA"/u);
    assert.equal(directMain.if, "env.MAIN_BEFORE != ''");
    assert.equal(directMain.run, 'pnpm release:completion:check --base "$MAIN_BEFORE"');
    // ADR-0615 (pli_62a6bf82): an ADE behavior change without an ADE intent fails both runs.
    const adePullRequest = steps.find(
      ({ name }) => name === "Check pull-request ADE release intent",
    );
    // ADR-1193: a landing's dispatched check asks what its pull request's run would.
    const landingToo = "needs.plan.outputs.plannedEvent == 'pull_request'";
    const adeDirectMain = steps.find(({ name }) => name === "Check direct-main ADE release intent");
    assert.equal(adePullRequest.if, landingToo);
    assert.equal(adePullRequest.env.BASE_SHA, "${{ needs.plan.outputs.base }}");
    assert.equal(adePullRequest.run, 'pnpm release:ade:intent:check --base "$BASE_SHA"');
    assert.equal(adeDirectMain.if, "env.MAIN_BEFORE != ''");
    assert.equal(adeDirectMain.run, 'pnpm release:ade:intent:check --base "$MAIN_BEFORE"');
    // ADR-0615 (pli_d7d28797): a pull request run fails between a release merge and its tag.
    const gap = steps.find(
      ({ name }) => name === "Hold merges until the prepared release is tagged",
    );
    assert.equal(gap.if, landingToo);
    assert.equal(gap.env.HEAD_REF, "${{ github.head_ref || github.ref_name }}");
    assert.equal(gap.run, 'pnpm release:gap:check --head-ref "$HEAD_REF"');
  });

  it("builds once and shares exact outputs with every full-test consumer", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const job = workflow.jobs["release-artifacts"];
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.deepEqual(job.needs, ["plan", "native-runtime-reuse", "native-runtime"]);
    assert.match(job.if, /needs\.plan\.outputs\.coverage == 'full'/u);
    assert.match(job.if, /needs\.native-runtime\.result == 'success'/u);
    assert.match(job.if, /needs\.native-runtime-reuse\.outputs\.restored == 'true'/u);
    const commands = job.steps.map(({ run }) => run).filter(Boolean);
    assert.ok(commands.includes("pnpm build"));
    assert.ok(commands.includes("pnpm release:manifest:check"));
    assert.ok(commands.includes("pnpm release:sbom:check"));
    const nativeRestore = commands.findIndex((run) =>
      run.includes("native-runtime-transfer.mjs restore"),
    );
    assert.ok(nativeRestore >= 0 && nativeRestore < commands.indexOf("pnpm build"));
    assert.equal(workflow.jobs["native-runtime"]["runs-on"], "macos-15");
    const nativeDownload = job.steps.find(
      ({ uses, with: options }) =>
        uses?.startsWith("actions/download-artifact@") && options?.name === "native-runtime",
    );
    assert.ok(nativeDownload);
    const upload = job.steps.find(({ name }) => name === "Share exact build with test consumers");
    assert.equal(upload.with["retention-days"], 3);
    for (const consumer of [workflow.jobs.test, workflow.jobs.distribution]) {
      assert.ok(consumer.needs.includes("release-artifacts"));
      assert.ok(consumer.steps.some(({ uses }) => uses?.startsWith("actions/download-artifact@")));
      assert.ok(consumer.steps.some(({ run }) => run?.includes("ci-build.mjs restore")));
      assert.ok(!consumer.steps.some(({ run }) => run === "pnpm build"));
    }
  });

  it("runs the whole test suite in bounded shards after a build", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const job = workflow.jobs.test;
    // The readers of shard jobs take their count from `ci-test-shard-jobs.mjs` (ADR-0774).
    const shardsOf = (shards) =>
      evaluateWorkflowValue(job.strategy.matrix.shard, {
        functions: { fromJSON: JSON.parse },
        needs: { "proof-choice": { outputs: { shards } } },
      });
    assert.deepEqual(
      shardsOf(""),
      Array.from({ length: CI_TEST_SHARD_COUNT }, (_, index) => index + 1),
    );
    // A choice by proofs that decides names the shards (ADR-1211), and the jobs say so.
    assert.deepEqual(shardsOf("[1,2]"), [1, 2]);
    const named = (leavesOut) =>
      job.name.replaceAll(/\$\{\{.*?\}\}/gu, (expression) =>
        evaluateWorkflowValue(expression, {
          needs: { "proof-choice": { outputs: { leaves_out: leavesOut } } },
          matrix: { shard: 1 },
          strategy: { "job-total": CI_TEST_SHARD_COUNT },
        }),
      );
    // No choice, one that could not be published, and one that proves nothing all run every test.
    for (const whole of ["", "false"]) assert.equal(named(whole), ciTestShardJobName(1), whole);
    assert.match(named("true"), CI_TEST_JOB);
    assert.doesNotMatch(named("true"), CI_TEST_SHARD_JOB);
    assert.equal(job.strategy["fail-fast"], false);
    assert.ok(job["timeout-minutes"] <= 60);
    const runs = job.steps.map(({ run }) => run).filter(Boolean);
    assert.ok(
      runs.findIndex((run) => run.includes("ci-build.mjs restore")) <
        runs.findIndex((run) => run.startsWith("pnpm exec vitest run")),
    );
    assert.equal(
      runs.find((run) => run.startsWith("pnpm exec vitest run")),
      "pnpm exec vitest run --maxWorkers=2 --config=scripts/quality/ci-vitest.config.mjs --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
    );
    // A pull request's plan hands the shards the units it affects (ADR-0725).
    assert.equal(
      job.env.LERVO_CI_TEST_UNITS,
      "${{ needs.plan.outputs.testSelection == 'affected' && needs.plan.outputs.testUnits || '' }}",
    );
    // Only the observe-only ledger salvage follows the tests.
    assert.equal(
      runs.at(-1),
      'node scripts/quality/ci-test-ledger-salvage.mjs "${RUNNER_TEMP}/lervo-ci-test-ledger"',
    );
  });

  it("typechecks against Node type definitions that track the engines minimum", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8"));
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    const steps = workflow.jobs.quality.steps;
    const setupNode = steps.find(({ name }) => name === "Set up Node");
    const install = steps.findIndex(({ name }) => name === "Install dependencies");
    const typecheck = steps.findIndex(
      ({ name }) => name === "Check types against the supported Node minimum",
    );
    const minimum = /^>=(\d+\.\d+)$/u.exec(manifest.engines.node)?.[1];

    assert.ok(minimum, "engines.node must declare one >=major.minor minimum");
    assert.equal(setupNode.with["node-version"], `${minimum}.0`);
    const [major, minor] = minimum.split(".");
    assert.match(
      manifest.devDependencies["@types/node"],
      new RegExp(`^~${major}\\.${minor}\\.\\d+$`, "u"),
    );
    assert.ok(typecheck > install, "typecheck must run after dependency installation");
    assert.equal(steps[typecheck].run, "pnpm typecheck");
  });
});

it("verifies a pull request merged into its base as it is when the run starts", async () => {
  // On 2026-12-02 runs started after #930 merged still tested GitHub's older merge commit.
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const plan = workflow.jobs.plan.steps;
  const merge = plan.findIndex(({ id }) => id === "merge");
  assert.ok(merge >= 0);
  assert.equal(plan[merge].run, "node scripts/quality/ci-current-merge.mjs plan");
  assert.equal(plan[merge].if, "github.event_name == 'pull_request'");
  assert.ok(merge < plan.findIndex(({ id }) => id === "plan"));
  assert.match(workflow.jobs.plan.outputs.testedBase, /steps\.merge\.outputs\.testedBase/u);
  // A pull request's recorded base can predate the tested base, so no step reads it: each reads
  // the plan's base, the merge's first parent (pli_df560e6c).
  assert.doesNotMatch(
    await readFile(workflowPath, "utf8"),
    /github\.event\.pull_request\.base\.sha/u,
  );
  // Every job that checks out after the plan rebuilds the same merge right after its checkout.
  for (const [name, job] of Object.entries(workflow.jobs)) {
    // The dispatched status runs only on a dispatch, whose plan makes no merge.
    if (["plan", "release-matrix", "dispatched-status"].includes(name)) continue;
    const steps = job.steps ?? [];
    const checkout = steps.findIndex(({ uses }) => uses?.startsWith("actions/checkout@"));
    if (checkout < 0) continue;
    const align = steps[checkout + 1];
    assert.equal(align?.run, "node scripts/quality/ci-current-merge.mjs align", name);
    assert.match(align.if, /needs\.plan\.outputs\.revision != github\.sha/u, name);
    const condition = steps[checkout].if;
    if (condition) assert.ok(align.if.startsWith(`${condition} && `), name);
    assert.ok([job.needs].flat().includes("plan"), name);
  }
});

it("verifies a pull request again when its base changes, and only then", async () => {
  // #937 was retargeted to main after its parent merged and got no Code quality run (pli_de61fbcc).
  const caller = parse(
    await readFile(
      resolve(repositoryRoot, ".github/workflows/code-quality-base-change.yml"),
      "utf8",
    ),
  );
  const workflow = parse(await readFile(workflowPath, "utf8"));
  assert.deepEqual(caller.on, { pull_request: { types: ["edited"] } });
  assert.deepEqual(Object.keys(caller.jobs), ["hold", "verify", "settle"]);
  const { hold, verify, settle } = caller.jobs;
  assert.equal(verify.uses, "./.github/workflows/code-quality.yml");
  assert.equal(verify.if, "github.event.changes.base != null");
  // GitHub names the called aggregate `Verify on the new base / CI verification (lervo-ci-v1)`,
  // which `main` does not require, so the caller opens and completes the required check itself
  // (pli_574b7c27). Settling follows every outcome, so the held check never stays in progress.
  assert.equal(caller.env.REQUIRED_CHECK, `CI verification (${CI_VERIFICATION_CONTRACT})`);
  assert.equal(workflow.jobs.verification.name, caller.env.REQUIRED_CHECK);
  assert.equal(hold.if, "github.event.changes.base != null");
  assert.deepEqual(settle.needs, ["hold", "verify"]);
  assert.equal(settle.if, "${{ always() && github.event.changes.base != null }}");
  // The hold also closes the head's commit status, and the settlement asks for the sweep that
  // writes its verdict (ADR-1000).
  assert.deepEqual(hold.permissions, { checks: "write", statuses: "write" });
  assert.deepEqual(settle.permissions, { checks: "write", actions: "write" });
  assert.equal(caller.env.BASE_REF, "${{ github.event.pull_request.base.ref }}");
  assert.equal(caller.env.MAIN_BRANCH, MAIN_BRANCH);
  for (const job of [hold, settle]) {
    // One step that checks out nothing, so holding is the run's first API call, and a failure
    // shows instead of hiding behind continue-on-error.
    assert.equal(job.steps.length, 1);
    assert.equal(job.steps[0]["continue-on-error"], undefined);
    assert.equal(job.steps[0].env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
    // The wait for a spent budget fits inside the job.
    assert.ok(job["timeout-minutes"] * 60 > Number(caller.env.WAIT_SECONDS) + 60);
  }
  assert.equal(settle.steps[0].env.CHECK_RUN, "${{ needs.hold.outputs.check-run }}");
  assert.equal(settle.steps[0].env.VERIFICATION, "${{ needs.verify.outputs.verification }}");
  assert.equal(settle.steps[0].env.VERIFY_RESULT, "${{ needs.verify.result }}");
  assert.equal(
    workflow.on.workflow_call.outputs.verification.value,
    "${{ jobs.verification.outputs.result }}",
  );
  const { verification } = workflow.jobs;
  // A settle step that failed or left a main-moved hold open turns the output from a pass, so the
  // settle job below never publishes a success newer than that hold (ADR-0786).
  assert.equal(
    verification.outputs.result,
    "${{ (steps.settle.outcome == 'failure' && 'failure') || (steps.settle.outputs.hold-open == 'true' && 'held') || steps.outcome.outputs.result }}",
  );
  assert.match(settle.steps[0].run, /^ *success:\*\) conclusion=success ;;$/mu);
  assert.match(settle.steps[0].run, /^ *\*\) conclusion=failure ;;$/mu);
  // Only the hold settlement follows the verdict (ADR-0786), and what a dispatched run alone does.
  const [outcome, ...after] = verification.steps.slice(
    verification.steps.findIndex((step) => step.id === "outcome"),
  );
  assert.equal(outcome.id, "outcome");
  assert.deepEqual(
    after.map((step) => step.name),
    ["Settle the holds a newer main opened on this head", ...DISPATCHED_ENDING],
  );
  assert.equal(outcome.if, "always()");
  assert.equal(outcome.run, 'echo "result=${{ job.status }}" >>"${GITHUB_OUTPUT}"');
  assert.ok("workflow_call" in workflow.on);
  // A group of the caller's would hold this run, and its hold, back until the cancelled run ended
  // (ADR-1033). The called plan cancels it; a title or body edit calls nothing, so it cancels none.
  assert.equal(caller.concurrency, undefined);
  // The caller grants every permission a called job asks for, or GitHub refuses the whole run.
  const levels = { none: 0, read: 1, write: 2 };
  for (const [name, job] of Object.entries(workflow.jobs))
    for (const [scope, level] of Object.entries(job.permissions ?? {}))
      assert.ok(levels[caller.permissions[scope] ?? "none"] >= levels[level], `${name} ${scope}`);
  for (const [scope, level] of Object.entries(workflow.permissions))
    assert.ok(levels[caller.permissions[scope] ?? "none"] >= levels[level], scope);
});

describe("base-change required check steps", () => {
  const HEAD = "c".repeat(40);
  const NOW = 1_000_000;
  const readCaller = async () =>
    parse(
      await readFile(
        resolve(repositoryRoot, ".github/workflows/code-quality-base-change.yml"),
        "utf8",
      ),
    );

  // Runs a step's script with fake `gh`, `date`, and `sleep`. `gh` refuses `refusals` calls with
  // `error` before answering `42`, every call that names `refused`, and reports the budget reset at
  // `reset`. The list of older Code quality runs answers each of `older` in turn, then its last one,
  // and the list of older base-change runs does so from `olderBaseChanges`; an empty answer is a
  // failed read. `sleep` moves the clock on. The pull request is into `main` unless `env` names another base.
  async function runStep(
    step,
    caller,
    {
      env = {},
      refusals = 0,
      refused = "",
      error,
      reset = NOW + 600,
      older = ["0"],
      olderBaseChanges = ["0"],
    } = {},
  ) {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-base-change-"));
    try {
      const trace = resolve(root, "trace.log");
      const output = resolve(root, "output");
      await writeFile(trace, "");
      await writeFile(output, "");
      await writeFile(resolve(root, "refusals"), String(refusals));
      for (const [workflow, answers] of [
        ["code-quality.yml", older],
        ["code-quality-base-change.yml", olderBaseChanges],
      ])
        await writeFile(resolve(root, `older-${workflow}`), `${answers.join("\n")}\n`);
      await writeFile(resolve(root, "now"), String(NOW));
      await writeFile(
        resolve(root, "gh"),
        [
          "#!/bin/bash",
          `if [ "$2" = rate_limit ]; then echo ${reset}; exit 0; fi`,
          `printf '%s\\n' "$*" >>"${trace}"`,
          `if [ -n "${refused}" ] && [[ "$*" == *"${refused}"* ]]; then echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi`,
          `if [[ "$2" =~ /actions/workflows/([a-z.-]+)/runs\\? ]]; then`,
          `  list="${root}/older-\${BASH_REMATCH[1]}"`,
          `  { read -r answer; IFS= read -r -d '' rest; } <"$list"`,
          `  [ -z "$rest" ] || printf '%s' "$rest" >"$list"`,
          "  [ -n \"$answer\" ] || { echo 'gh: HTTP 502' >&2; exit 1; }",
          '  echo "$answer"; exit 0',
          "fi",
          `left=$(cat "${root}/refusals")`,
          `if [ "$left" -gt 0 ]; then echo $((left - 1)) >"${root}/refusals"; echo '${error ?? "gh: API rate limit exceeded for installation (HTTP 403)"}' >&2; exit 1; fi`,
          "echo 42",
        ].join("\n"),
        { mode: 0o755 },
      );
      await writeFile(resolve(root, "date"), `#!/bin/bash\ncat "${root}/now"\n`, { mode: 0o755 });
      await writeFile(
        resolve(root, "sleep"),
        `#!/bin/bash\necho "sleep $1" >>"${trace}"\necho $(($(cat "${root}/now") + $1)) >"${root}/now"\n`,
        { mode: 0o755 },
      );
      const result = spawnSync("bash", ["-e", "-c", step.run], {
        env: {
          ...process.env,
          ...caller.env,
          RUN_URL: "https://github.com/owner/lervo/actions/runs/7",
          PATH: `${root}:${process.env.PATH}`,
          GITHUB_REPOSITORY: "owner/lervo",
          GITHUB_RUN_ID: "7",
          GITHUB_OUTPUT: output,
          RUNNER_TEMP: root,
          HEAD_SHA: HEAD,
          BASE_REF: MAIN_BRANCH,
          ...env,
        },
        encoding: "utf8",
      });
      return {
        status: result.status,
        calls: (await readFile(trace, "utf8")).trim().split("\n").filter(Boolean),
        output: await readFile(output, "utf8"),
        stdout: result.stdout,
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("holds the required check in progress, waiting out a spent budget", async () => {
    const caller = await readCaller();
    const [step] = caller.jobs.hold.steps;
    const held = await runStep(step, caller);
    assert.equal(held.status, 0);
    assert.equal(held.output, "check-run=42\n");
    assert.equal(held.calls.length, 2);
    assert.match(held.calls[0], /^api --method POST repos\/owner\/lervo\/check-runs /u);
    assert.match(held.calls[0], /-f name=CI verification \(lervo-ci-v1\) /u);
    assert.match(held.calls[0], new RegExp(`-f head_sha=${HEAD} -f status=in_progress `, "u"));
    // The sweep knows this hold by its title, and the status keeps it in force once Code quality
    // runs on the head again (ADR-1000).
    assert.ok(held.calls[0].includes(`-f output[title]=${BASE_CHANGE_HOLD_TITLE} `));
    assert.match(
      held.calls[1],
      new RegExp(
        `^api --method POST repos/owner/lervo/statuses/${HEAD} -f state=pending -f context=CI verification \\(lervo-ci-v1\\) `,
        "u",
      ),
    );
    // The sweep repeats the hold's summary as the status, so that summary says how a hold nobody
    // completed is settled, within the length GitHub allows a status.
    const { HOLD_TEXT } = caller.env;
    assert.match(HOLD_TEXT, /run its failed jobs again, or push/u);
    assert.ok(HOLD_TEXT.length <= STATUS_DESCRIPTION_LIMIT);
    assert.ok(held.calls[0].includes(` -f output[summary]=${HOLD_TEXT} `));
    assert.ok(held.calls[1].endsWith(` -f description=${HOLD_TEXT}`));
    // Only `main` requires the check, and no sweep would settle the status of another base's head.
    const stacked = await runStep(step, caller, { env: { BASE_REF: "sena/parent" } });
    assert.equal(stacked.status, 0);
    assert.equal(stacked.output, "check-run=42\n");
    assert.equal(stacked.calls.length, 1);
    // A status that cannot be written fails the job visibly; the check run is held by then.
    const open = await runStep(step, caller, { refused: "/statuses/" });
    assert.equal(open.status, 1);
    assert.equal(open.output, "check-run=42\n");

    // Refused twice for the budget: it sleeps until the reset, then a minute, and holds.
    const waited = await runStep(step, caller, { refusals: 2 });
    assert.equal(waited.status, 0);
    assert.equal(waited.output, "check-run=42\n");
    assert.deepEqual(
      waited.calls.filter((call) => call.startsWith("sleep")),
      ["sleep 605", "sleep 60"],
    );
    // A secondary limit with a reset already past still waits a minute before retrying.
    const secondary = await runStep(step, caller, {
      refusals: 1,
      reset: NOW - 10,
      error: "gh: HTTP 429",
    });
    assert.equal(secondary.status, 0);
    assert.ok(secondary.calls.includes("sleep 60"));

    // A reset beyond the wait fails visibly without holding.
    const late = await runStep(step, caller, {
      refusals: 1,
      reset: NOW + Number(caller.env.WAIT_SECONDS),
    });
    assert.equal(late.status, 1);
    assert.equal(late.output, "");
    assert.ok(!late.calls.some((call) => call.startsWith("sleep")));
    // Any other refusal fails at once.
    const denied = await runStep(step, caller, {
      refusals: 1,
      error: "gh: Resource not accessible by integration (HTTP 403)",
    });
    assert.equal(denied.status, 1);
    assert.equal(denied.calls.length, 1);
    const invalid = await runStep(step, caller, { env: { HEAD_SHA: "main" } });
    assert.equal(invalid.status, 1);
    assert.deepEqual(invalid.calls, []);
  }, 30_000);

  it("settles the required check with the verification job's own outcome", async () => {
    const caller = await readCaller();
    const [step] = caller.jobs.settle.steps;
    const DISPATCH = `api --method POST repos/owner/lervo/actions/workflows/${MAIN_MOVED_WORKFLOW}/dispatches -f ref=${MAIN_BRANCH}`;
    // Only runs older than this one, and only those still going.
    const olderRuns = (workflow) =>
      new RegExp(
        `^api repos/owner/lervo/actions/workflows/${workflow}\\.yml/runs\\?event=pull_request&head_sha=${HEAD}&per_page=100 --jq .*\\.id < 7 and \\.status != "completed"`,
        "u",
      );
    const settle = async (VERIFICATION, VERIFY_RESULT, CHECK_RUN = "41", options = {}) =>
      runStep(step, caller, { env: { VERIFICATION, VERIFY_RESULT, CHECK_RUN }, ...options });
    for (const [verification, result, conclusion] of [
      ["success", "success", "success"],
      // A called job the required check never covered may fail; only verification decides.
      ["success", "failure", "success"],
      ["failure", "failure", "failure"],
      ["cancelled", "cancelled", "cancelled"],
      ["", "cancelled", "cancelled"],
      ["", "failure", "failure"],
      ["", "success", "failure"],
      ["skipped", "success", "failure"],
    ]) {
      const settled = await settle(verification, result);
      assert.equal(settled.status, 0, `${verification}:${result}`);
      assert.equal(settled.calls.length, 4);
      assert.match(settled.calls[0], olderRuns("code-quality"));
      assert.match(settled.calls[1], olderRuns("code-quality-base-change"));
      assert.equal(settled.calls[3], DISPATCH);
      assert.match(
        settled.calls[2],
        new RegExp(
          `^api --method PATCH repos/owner/lervo/check-runs/41 -f status=completed -f conclusion=${conclusion} `,
          "u",
        ),
        `${verification}:${result}`,
      );
    }
    // Without a held check run it creates a completed one under the required name.
    const created = await settle("success", "success", "");
    assert.match(
      created.calls[2],
      new RegExp(
        `^api --method POST repos/owner/lervo/check-runs -f name=CI verification \\(lervo-ci-v1\\) -f head_sha=${HEAD} -f status=completed -f conclusion=success `,
        "u",
      ),
    );
    const waited = await settle("success", "success", "41", { refusals: 1 });
    assert.equal(waited.status, 0);
    assert.ok(waited.calls.includes("sleep 605"));
    const late = await settle("success", "success", "41", {
      refusals: 1,
      reset: NOW + Number(caller.env.WAIT_SECONDS),
    });
    assert.equal(late.status, 1);
    assert.equal((await settle("success", "success", "41; rm")).status, 1);
    // The check run is settled by the time the sweep is asked for, so a refusal only warns.
    const undispatched = await settle("success", "success", "41", { refused: "/dispatches" });
    assert.equal(undispatched.status, 0);
    assert.match(undispatched.stdout, /^::warning::ci_main_moved_sweep_undispatched: /mu);
    const stacked = await runStep(step, caller, {
      env: {
        VERIFICATION: "success",
        VERIFY_RESULT: "success",
        CHECK_RUN: "41",
        BASE_REF: "sena/parent",
      },
    });
    assert.equal(stacked.status, 0);
    assert.equal(stacked.calls.length, 3);
  }, 30_000);

  it("publishes its verdict only after the run it cancelled ended (ADR-1033)", async () => {
    // The cancelled run gives way with a pass (ADR-0783). Published before that pass, a failure
    // would not be the head's last word, and the old base's run would admit the merge.
    const caller = await readCaller();
    const [step] = caller.jobs.settle.steps;
    const settle = (VERIFICATION, older) =>
      runStep(step, caller, {
        env: { VERIFICATION, VERIFY_RESULT: VERIFICATION, CHECK_RUN: "41" },
        older,
      });
    const published = ({ calls }) => calls.filter((call) => call.includes("/check-runs/41"));
    const poll = `sleep ${caller.env.OLDER_RUN_POLL_SECONDS}`;
    const waits = ({ calls }) => calls.filter((call) => call === poll).length;

    const waited = await settle("failure", ["2", "1", "0"]);
    assert.equal(waited.status, 0);
    assert.equal(waits(waited), 2);
    assert.equal(published(waited).length, 1);
    assert.ok(waited.calls.indexOf(published(waited)[0]) > waited.calls.lastIndexOf(poll));
    assert.match(published(waited)[0], / -f conclusion=failure /u);

    // Reads that fail for a while do not decide; reads that keep failing refuse the merge.
    const recovered = await settle("success", ["", "", "", "1", "", "0"]);
    assert.match(published(recovered)[0], / -f conclusion=success /u);
    const unread = await settle("success", [""]);
    assert.equal(waits(unread), Number(caller.env.OLDER_RUN_READ_ATTEMPTS) - 1);
    // So does a run that never ends.
    const unended = await settle("success", ["1"]);
    assert.equal(
      waits(unended),
      Number(caller.env.OLDER_RUN_WAIT_SECONDS) / Number(caller.env.OLDER_RUN_POLL_SECONDS),
    );
    for (const [refused, code] of [
      [unread, "ci_base_change_older_runs_unread"],
      [unended, "ci_base_change_older_run_unended"],
    ]) {
      assert.equal(refused.status, 0);
      assert.equal(published(refused).length, 1);
      assert.match(published(refused)[0], new RegExp(` -f conclusion=failure .*${code}: `, "u"));
      assert.match(refused.stdout, new RegExp(`^::error::${code}: `, "mu"));
    }
    // The run of an earlier base change publishes a verdict too, a pass or a cancel (pli_41444020).
    for (const verdict of ["failure", "success"]) {
      const second = await runStep(step, caller, {
        env: { VERIFICATION: verdict, VERIFY_RESULT: verdict, CHECK_RUN: "41" },
        olderBaseChanges: ["1", "1", "", "0"],
      });
      assert.equal(second.status, 0);
      assert.equal(waits(second), 3);
      assert.equal(published(second).length, 1);
      assert.ok(second.calls.indexOf(published(second)[0]) > second.calls.lastIndexOf(poll));
      assert.match(published(second)[0], new RegExp(` -f conclusion=${verdict} `, "u"));
    }
    // The job outlives both of its waits.
    assert.ok(
      caller.jobs.settle["timeout-minutes"] * 60 >
        Number(caller.env.WAIT_SECONDS) + Number(caller.env.OLDER_RUN_WAIT_SECONDS),
    );
  }, 60_000);
});

it("keeps a full daily/manual fallback and rejects stale explicit candidates", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  assert.ok(workflow.on.schedule.length > 0);
  assert.ok(workflow.on.workflow_dispatch.inputs.expected_sha);
  assert.ok(workflow.jobs.plan.steps.some(({ run }) => run === "node scripts/quality/ci-plan.mjs"));
  assert.deepEqual(workflow.jobs.verification.needs, [
    "plan",
    "quality",
    "release-artifacts",
    "test",
    "distribution",
    "ade",
    "ade-browser",
  ]);
  assert.ok(workflow.jobs.verification.if.includes("always()"));
  // A skipped required check counts as passing on GitHub, so no pull request event, the release
  // candidate's included, skips planning or the aggregate (ADR-0725, decision 5).
  assert.equal(workflow.jobs.plan.if, undefined);
  assert.equal(workflow.jobs.verification.if, "${{ always() }}");
});

it("reuses only components that an earlier run executed for identical content", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  assert.equal(workflow.permissions.actions, "read");
  const { plan, quality } = workflow.jobs;
  const reuse = plan.steps.findIndex(({ id }) => id === "reuse");
  assert.ok(reuse > plan.steps.findIndex(({ id }) => id === "distribution"));
  assert.equal(plan.steps[reuse].run, "node scripts/quality/ci-reuse.mjs");
  assert.equal(plan.steps[reuse].env.ADE_REQUIRED, "${{ steps.plan.outputs.ade }}");
  for (const name of [
    "Check code quality",
    "Check architecture boundaries",
    "Check documentation lifecycle",
    "Check branding and natural-language contracts",
  ])
    assert.equal(
      quality.steps.find((step) => step.name === name).if,
      "needs.plan.outputs.reuseQuality != 'true'",
    );
  for (const name of ["Check introduced commits", "Check pull-request release completion"])
    assert.ok(!quality.steps.find((step) => step.name === name).if?.includes("reuse"));
  assert.match(workflow.jobs["native-runtime"].if, /reuseBuild == ''/u);
  for (const [job, output] of [
    ["release-artifacts", "reuseBuild"],
    ["test", "reuseTests"],
    ["distribution", "reuseDistribution"],
    ["ade", "reuseAde"],
    ["ade-browser", "reuseAde"],
  ]) {
    const definition = workflow.jobs[job];
    assert.equal(definition.env.REUSED_RUN, `\${{ needs.plan.outputs.${output} }}`);
    // The build job first names its release metadata mode, which tag admission reads.
    const [reuse, ...rest] = definition.steps.slice(job === "release-artifacts" ? 1 : 0);
    assert.equal(reuse.if, "env.REUSED_RUN != ''");
    for (const step of rest) assert.match(step.if, /^env\.REUSED_RUN == ''/u, step.name);
  }
  const metadata = workflow.jobs["release-artifacts"].steps.find((step) =>
    step.run?.includes("scripts/release/test"),
  );
  assert.match(metadata.if, /reuseTests != ''/u);
  const uploads = workflow.jobs.verification.steps.filter(({ uses }) =>
    uses?.startsWith("actions/upload-artifact@"),
  );
  assert.deepEqual(
    uploads.map(({ with: options }) => options.name),
    [
      "${{ needs.plan.outputs.buildReceipt }}",
      "lervo-ci-tests-${{ needs.plan.outputs.testDigest }}",
      "lervo-ci-distribution-${{ needs.plan.outputs.tree }}",
      "lervo-ci-ade-${{ needs.plan.outputs.adeDigest }}",
      "lervo-ci-landing-${{ needs.plan.outputs.tree }}",
      WHOLE_MAIN_ARTIFACT,
    ],
  );
  // A superseded run ends without failing, so its result has to say that it passed (ADR-1187).
  for (const [upload, output] of [
    [uploads[4], "landing"],
    [uploads[5], "whole"],
  ])
    assert.equal(
      upload.if,
      `steps.receipts.outputs.${output} == 'true' && steps.disposition.outputs.status == 'passed'`,
    );
  assert.equal(plan.outputs.landedRun, "${{ steps.plan.outputs.landedRun }}");
  assert.equal(plan.permissions.statuses, "read");
  const landed = workflow.jobs.verification.steps.find(
    ({ name }) => name === "Passed by the landing of this tree",
  );
  assert.equal(
    landed.if,
    "needs.plan.outputs.coverage == 'landed' && steps.disposition.outputs.status == 'passed'",
  );
  // The reuse takes an ADE verdict only when every job of these names passed.
  const { ade, "ade-browser": browser } = workflow.jobs;
  assert.deepEqual(
    [ade.name, ...browser.strategy.matrix.suite.map((suite) => `ADE ${suite}`)].toSorted(),
    [...ADE_JOB_NAMES].toSorted(),
  );
  // Only a full selection publishes a tests receipt, so reuse never takes an affected run.
  assert.match(uploads[1].if, /needs\.plan\.outputs\.testSelection == 'full'/u);
});

it("checks committed release metadata exactly or generates it, as the plan decides", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const reuse = workflow.jobs.plan.steps.find(({ id }) => id === "reuse");
  assert.equal(reuse.env.RELEASE_METADATA, "${{ steps.plan.outputs.releaseMetadata }}");
  assert.equal(
    workflow.jobs.plan.outputs.releaseMetadata,
    "${{ steps.plan.outputs.releaseMetadata }}",
  );
  assert.equal(workflow.jobs.plan.outputs.buildReceipt, "${{ steps.reuse.outputs.buildReceipt }}");
  const steps = workflow.jobs["release-artifacts"].steps;
  const names = steps.map(({ name }) => name);
  // Tag admission (ci-release-admission.mjs) requires "Release metadata mode: exact"; the step runs
  // whether or not the build is reused, and anything but `generated` renders as exact.
  assert.equal(
    steps[0].name,
    "Release metadata mode: ${{ needs.plan.outputs.releaseMetadata == 'generated' && 'generated' || 'exact' }}",
  );
  assert.equal(steps[0].if, undefined);
  const admission = await readFile(
    resolve(repositoryRoot, "scripts/release/lib/ci-release-admission.mjs"),
    "utf8",
  );
  assert.match(admission, /"Release metadata mode: exact"/u);
  const step = (name) => steps[names.indexOf(name)];
  // Anything but an explicit `generated` decision checks the committed bytes.
  for (const name of ["Verify release manifest", "Verify release SBOM"])
    assert.equal(
      step(name).if,
      "env.REUSED_RUN == '' && needs.plan.outputs.releaseMetadata != 'generated'",
    );
  const generated = [
    "Generate release manifest and SBOM from this build",
    "Report generated release metadata",
    "Share generated release metadata",
  ];
  assert.deepEqual(
    [step("Verify release manifest").id, step("Verify release SBOM").id, step(generated[0]).id],
    ["manifest", "sbom", "generate"],
  );
  // Generated mode keeps the committed platform families, so a new family fails like the check.
  assert.equal(
    step(generated[0]).if,
    "env.REUSED_RUN == '' && needs.plan.outputs.releaseMetadata == 'generated'",
  );
  assert.equal(
    step(generated[0]).run,
    "pnpm release:manifest:update --committed-families && pnpm release:sbom:update",
  );
  // Any failed check or generation gets the files to commit, with families inferred as release
  // preparation infers them.
  const failed =
    "steps.manifest.outcome == 'failure' || steps.sbom.outcome == 'failure' || steps.generate.outcome == 'failure'";
  const toCommit = step("Generate release metadata to commit");
  assert.equal(toCommit.if, `env.REUSED_RUN == '' && failure() && (${failed})`);
  assert.equal(toCommit.run, "pnpm release:manifest:update && pnpm release:sbom:update");
  for (const name of generated.slice(1))
    assert.equal(
      step(name).if,
      `env.REUSED_RUN == '' && ((success() && needs.plan.outputs.releaseMetadata == 'generated') || (failure() && (${failed})))`,
    );
  assert.equal(step(generated[1]).shell, "bash");
  assert.equal(
    step(generated[1]).env.REPORT_MODE,
    `\${{ (${failed}) && 'exact' || needs.plan.outputs.releaseMetadata }}`,
  );
  assert.match(
    step(generated[1]).run,
    /report-cli-release-metadata\.mjs "\$\{REPORT_MODE\}" \| tee -a/u,
  );
  assert.equal(step(generated[2]).with.name, "lervo-cli-release-metadata");
  assert.deepEqual(step(generated[2]).with.path.trim().split("\n"), [
    "apps/cli/release-artifact-manifest.json",
    "apps/cli/release-sbom.cdx.json",
  ]);
  // Generation follows the build and precedes the metadata tests and the shared archive, so the
  // tests and every consumer of the archive see the same release metadata.
  const order = [
    "Build release artifact",
    generated[0],
    "Generate release metadata to commit",
    ...generated.slice(1),
    "Test release metadata that reused test results do not cover",
    "Archive exact build outputs",
  ].map((name) => names.indexOf(name));
  assert.ok(
    order.every((index, position) => index >= 0 && (position === 0 || index > order[position - 1])),
  );
});

it("starts the build and shards beside lint while distribution and the aggregate require it", async () => {
  const source = await readFile(workflowPath, "utf8");
  const workflow = parse(source);
  const { plan, quality } = workflow.jobs;
  assert.equal(quality.needs, "plan");
  assert.deepEqual(workflow.jobs["native-runtime"].needs, ["plan", "native-runtime-reuse"]);
  assert.equal(workflow.jobs["native-runtime-reuse"].needs, "plan");
  assert.ok(!workflow.jobs["release-artifacts"].needs.includes("quality"));
  assert.doesNotMatch(JSON.stringify(workflow.jobs["release-artifacts"]), /needs\.quality\./u);
  // Lint takes longer than the build, so shards no longer wait for it (ADR-0725).
  assert.deepEqual(workflow.jobs.test.needs, ["plan", "release-artifacts", "proof-choice"]);
  assert.doesNotMatch(workflow.jobs.test.if, /needs\.quality\./u);
  assert.ok(workflow.jobs.distribution.needs.includes("quality"));
  assert.match(workflow.jobs.distribution.if, /needs\.quality\.result == 'success'/u);
  assert.ok(["plan", "quality"].every((job) => workflow.jobs.verification.needs.includes(job)));
  // Every plan output a job reads is declared, and no job reads outputs from the lint job.
  assert.doesNotMatch(source, /needs\.quality\.outputs/u);
  for (const [, output] of source.matchAll(/needs\.plan\.outputs\.(\w+)/gu))
    assert.ok(output in plan.outputs, output);
  // Planning runs before dependencies are installed, so its scripts import only Node and themselves.
  assert.ok(!plan.steps.some(({ run, uses }) => run?.includes("pnpm") || uses?.includes("pnpm")));
  const pending = ["scripts/quality/ci-plan.mjs", "scripts/quality/ci-reuse.mjs"];
  for (const visited = new Set(); pending.length > 0;) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    visited.add(path);
    const text = await readFile(resolve(repositoryRoot, path), "utf8");
    for (const [, specifier] of text.matchAll(/^import [^;]*? from "([^"]+)";/gmu)) {
      if (specifier.startsWith("."))
        pending.push(relative(repositoryRoot, resolve(repositoryRoot, dirname(path), specifier)));
      else assert.match(specifier, /^node:/u, `${path} imports ${specifier}`);
    }
  }
});

it("records test input ledgers without changing which tests run or the verdict", async () => {
  const source = await readFile(workflowPath, "utf8");
  const workflow = parse(source);
  const job = workflow.jobs.test;
  assert.equal(job.env.LERVO_CI_TEST_LEDGER, "${{ vars.LERVO_CI_TEST_LEDGER || 'on' }}");
  const names = job.steps.map(({ name }) => name);
  const run = job.steps[names.indexOf("Run tests")];
  assert.equal(run.env.LERVO_CI_TEST_LEDGER_DIRECTORY, "${{ runner.temp }}/lervo-ci-test-ledger");
  assert.equal(
    run.run,
    "pnpm exec vitest run --maxWorkers=2 --config=scripts/quality/ci-vitest.config.mjs --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
  );
  const upload = job.steps.at(-2);
  assert.equal(upload.name, "Publish the test input ledger");
  assert.equal(names.indexOf("Run tests"), names.length - 4);
  // A cancelled shard never reaches the reporter's end of run; the salvage step writes its
  // partial ledger before the upload, under the same condition, and never fails the shard.
  const salvage = job.steps.at(-3);
  assert.equal(salvage.name, "Salvage the test input ledger of a cancelled shard");
  assert.equal(salvage.if, upload.if);
  assert.equal(salvage["continue-on-error"], true);
  assert.ok(salvage["timeout-minutes"] <= 5);
  assert.match(upload.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/u);
  assert.equal(upload.if, "env.REUSED_RUN == '' && always() && env.LERVO_CI_TEST_LEDGER != 'off'");
  assert.equal(upload["continue-on-error"], true);
  assert.deepEqual(upload.with, {
    name: "lervo-ci-test-ledger-${{ matrix.shard }}",
    path: "${{ runner.temp }}/lervo-ci-test-ledger/ledger",
    "if-no-files-found": "ignore",
    "retention-days": 7,
    overwrite: true,
  });
  // Only the test job, the shadow comparison, the placement record and the proofs know the ledger;
  // planning, reuse and the aggregate never read it, and no job consumes the shadow or the record.
  const readers = ["test", "test-shadow", "test-profile", "proof-set", "proof-misses"];
  for (const [name, definition] of Object.entries(workflow.jobs)) {
    if (!readers.includes(name))
      assert.doesNotMatch(JSON.stringify(definition), /LEDGER|ledger/u, name);
    assert.ok(![definition.needs ?? []].flat().includes("test-shadow"), name);
    assert.ok(![definition.needs ?? []].flat().includes("test-profile"), name);
  }
  for (const script of ["ci-plan.mjs", "ci-reuse.mjs", "ci-result.mjs", "ci-receipt.mjs"])
    assert.doesNotMatch(
      await readFile(resolve(repositoryRoot, "scripts/quality", script), "utf8"),
      /ledger/iu,
      script,
    );
});

it("lets only the shards read the choice by proofs, and its jobs no part in the verdict (ADR-1211)", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const reporting = ["proof-set", "proof-choice", "proof-misses"];
  for (const [name, { needs = [] }] of Object.entries(workflow.jobs))
    for (const needed of [needs].flat().filter((each) => reporting.includes(each)))
      assert.ok(
        needed === "proof-choice" && ["test", "proof-set", "proof-misses"].includes(name),
        `${name} needs ${needed}`,
      );
  for (const name of reporting) assert.equal(workflow.jobs[name]["continue-on-error"], true, name);

  const runs = (
    name,
    { plan = {}, test = "success", made = "true", vars = {}, attempt = 1 } = {},
  ) =>
    workflowConditionHolds(workflow.jobs[name].if, {
      functions: { cancelled: () => false },
      needs: {
        plan: {
          outputs: { coverage: "full", reuseTests: "", recordFunctions: "true", ...plan },
        },
        test: { result: test },
        "proof-choice": { outputs: { made } },
      },
      github: { run_attempt: attempt },
      vars: {
        LERVO_CI_TEST_PROOFS: "",
        LERVO_CI_TEST_FUNCTIONS: "",
        LERVO_CI_TEST_LEDGER: "",
        ...vars,
      },
    });
  assert.ok(runs("proof-choice"));
  assert.ok(!runs("proof-choice", { vars: { LERVO_CI_TEST_PROOFS: "off" } }));
  assert.ok(!runs("proof-choice", { plan: { coverage: "documentation_only" } }));
  assert.ok(!runs("proof-choice", { plan: { reuseTests: "7" } }));
  // A set needs the functions, which only the first attempt of a run records.
  assert.ok(runs("proof-set"));
  assert.ok(runs("proof-set", { test: "failure" }));
  for (const without of [
    { plan: { recordFunctions: "false" } },
    // It would hold no proof and end every older one.
    { plan: { reuseTests: "7" } },
    { attempt: 2 },
    { test: "cancelled" },
    { vars: { LERVO_CI_TEST_FUNCTIONS: "off" } },
    { vars: { LERVO_CI_TEST_LEDGER: "off" } },
  ])
    assert.ok(!runs("proof-set", without), JSON.stringify(without));
  // A set or a report of misses that could not be made shows a red job. Once nobody saw that no run
  // left a set.
  for (const name of ["proof-set", "proof-misses"])
    for (const { name: step, "continue-on-error": hidden } of workflow.jobs[name].steps)
      assert.equal(hidden, undefined, `${name}: ${step}`);
  assert.ok(runs("proof-misses", { test: "failure" }));
  assert.ok(!runs("proof-misses"));
  assert.ok(!runs("proof-misses", { test: "failure", made: "false" }));
  // The main guard must not take one of them for what broke main.
  for (const shard of ["Tests (shard 3/6)", "Tests without a proof (shard 1/2)"])
    for (const name of reporting)
      assert.equal(
        classifyFailure([
          { name: shard, steps: ["Run tests"] },
          { name: workflow.jobs[name].name, steps: ["Install dependencies"] },
        ]),
        "tests",
      );
});

it("leaves proven tests out only when the plan says so and the choice was published (ADR-1211)", async () => {
  const { plan, test, "proof-choice": choice } = parse(await readFile(workflowPath, "utf8")).jobs;
  const output = (name) => (published, written) =>
    evaluateWorkflowValue(choice.outputs[name], {
      steps: { publish: { outcome: published }, choose: { outputs: { [name]: written } } },
    });
  const shards = output("shards");
  const leavesOut = output("leaves_out");
  assert.equal(leavesOut("success", "true"), "true");
  assert.equal(leavesOut("failure", "true"), "");
  assert.equal(shards("success", "[1]"), "[1]");
  assert.equal(shards("success", ""), "");
  for (const outcome of ["failure", "skipped"]) assert.equal(shards(outcome, "[1]"), "", outcome);
  const publish = choice.steps.find(({ id }) => id === "publish");
  assert.equal(publish["continue-on-error"], true);
  assert.equal(publish.with.overwrite, true);

  const decides = (testSelection) =>
    evaluateWorkflowValue(
      choice.steps.find(({ id }) => id === "choose").env.LERVO_CI_TEST_CHOICE_DECIDES,
      { needs: { plan: { outputs: { testSelection } } } },
    );
  assert.equal(decides("unproven"), true);
  for (const other of ["full", "affected"]) assert.equal(decides(other), false, other);
  // Without the plan's word that a landing follows, no file is left to one (ADR-1226).
  const { LANDING_FOLLOWS: follows } = choice.steps.find(({ id }) => id === "choose").env;
  const told = (outputs) => evaluateWorkflowValue(follows, { needs: { plan: { outputs } } });
  assert.equal(told({ landingFollows: "true" }), "true");
  assert.notEqual(told({}), "true");
  assert.ok(Object.hasOwn(plan.outputs, "landingFollows"));

  const step = (name) => test.steps.find((each) => each.name === name);
  const download = step("Download which tests are proven");
  const given = (named) => ({
    functions: { format: (text, value) => text.replace("{0}", value) },
    env: { REUSED_RUN: "" },
    runner: { temp: "/tmp" },
    needs: { "proof-choice": { outputs: { shards: named } } },
  });
  const read = ({ env }, named) => evaluateWorkflowValue(env.LERVO_CI_TEST_CHOICE, given(named));
  assert.ok(workflowConditionHolds(download.if, given("[1]")));
  assert.ok(!workflowConditionHolds(download.if, given("")));
  // A shard that cannot read the choice fails; it must not guess.
  assert.equal(download["continue-on-error"], undefined);
  assert.equal(read(step("Run tests"), "[1]"), "/tmp/lervo-ci-proof-choice/choice.json");
  assert.equal(read(step("Run tests"), ""), "");
  assert.equal(
    plan.steps.find(({ id }) => id === "plan").env.LERVO_CI_TEST_PROOFS,
    "${{ vars.LERVO_CI_TEST_PROOFS }}",
  );
});

it("records functions when the plan says so, without changing which tests run", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const { plan, test } = workflow.jobs;
  assert.equal(plan.outputs.recordFunctions, "${{ steps.plan.outputs.recordFunctions }}");
  const recorder = ({ recordFunctions = "true", run_attempt = "1", variable = "" }) =>
    evaluateWorkflowValue(test.env.LERVO_CI_TEST_FUNCTIONS, {
      needs: { plan: { outputs: { recordFunctions } } },
      github: { run_attempt },
      vars: { LERVO_CI_TEST_FUNCTIONS: variable },
    });
  assert.equal(recorder({}), "on");
  assert.equal(recorder({ recordFunctions: "false" }), "off");
  assert.equal(recorder({ variable: "off" }), "off");
  // The main guard reverts when the rerun fails too, so the recorder must have no part in it.
  assert.equal(recorder({ run_attempt: "2" }), "off");
  const upload = test.steps.at(-1);
  assert.equal(upload.name, "Publish the function record");
  assert.equal(
    upload.if,
    "env.REUSED_RUN == '' && always() && env.LERVO_CI_TEST_FUNCTIONS == 'on'",
  );
  assert.equal(upload["continue-on-error"], true);
  assert.deepEqual(upload.with, {
    name: "lervo-ci-test-functions-${{ matrix.shard }}",
    path: "${{ runner.temp }}/lervo-ci-test-ledger/functions",
    "if-no-files-found": "ignore",
    "retention-days": 7,
    overwrite: true,
  });
  // Of the jobs of the check, only the one that keeps the proofs reads the record.
  for (const [name, definition] of Object.entries(workflow.jobs))
    if (!["plan", "test", "proof-set"].includes(name))
      assert.doesNotMatch(JSON.stringify(definition), /functions|recordFunctions/iu, name);
});

it("compares predicted test reuse in a shadow job that can never fail the run", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const job = workflow.jobs["test-shadow"];
  assert.deepEqual(job.needs, ["plan", "release-artifacts", "test"]);
  assert.equal(job["continue-on-error"], true);
  assert.equal(job.permissions, undefined);
  assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
  for (const condition of [
    "!cancelled()",
    "needs.plan.outputs.coverage == 'full'",
    "needs.plan.outputs.testSelection == 'full'",
    "needs.plan.outputs.reuseTests == ''",
    "needs.release-artifacts.result == 'success'",
    "vars.LERVO_CI_TEST_LEDGER != 'off'",
  ])
    assert.ok(job.if.includes(condition), condition);
  for (const step of job.steps.filter(({ uses }) => uses))
    assert.match(step.uses, /^[a-z-]+\/[a-z-]+@[a-f0-9]{40}$/u, step.name);
  const names = job.steps.map(({ name }) => name);
  assert.ok(
    names.indexOf("Restore and validate exact build outputs") <
      names.indexOf("Compare predicted reuse with this run's results"),
  );
  const compare = job.steps[names.indexOf("Compare predicted reuse with this run's results")];
  assert.deepEqual(compare.env, { GH_TOKEN: "${{ github.token }}" });
  // A job timeout cancels the run, which blocks release preparation; a step timeout under
  // continue-on-error only fails the step. Leave ten minutes for setup and publication.
  assert.equal(compare["continue-on-error"], true);
  assert.ok(compare["timeout-minutes"] + 10 <= job["timeout-minutes"]);
  assert.match(compare.run, /^node scripts\/quality\/ci-test-shadow\.mjs /u);
  const uploads = job.steps.filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  assert.deepEqual(
    uploads.map(({ if: condition, with: options }) => [
      condition,
      options.name,
      options["retention-days"],
    ]),
    [
      ["always() && steps.shadow.outputs.index != ''", "lervo-ci-test-input-index", 7],
      // The next shadow of this event and branch starts from it (ADR-0998); it covers a 30 h window.
      ["always() && steps.shadow.outputs.history != ''", "lervo-ci-test-history", 2],
      ["always() && steps.shadow.outputs.report != ''", "lervo-ci-test-shadow", 30],
    ],
  );
  assert.ok(!workflow.jobs.verification.needs.includes("test-shadow"));
});

it("places shards by the times recent main runs measured, never changing what runs", async () => {
  // A 294 s file the committed profile lacked shared a shard with four more, which took 721 s
  // (ADR-0779). Main runs keep their measured times in the cache; the plan hands one profile on.
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const cache = "@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
  const restore = {
    path: "${{ runner.temp }}/lervo-ci-test-profile",
    key: "lervo-ci-test-profile-v1-latest",
    "restore-keys": "lervo-ci-test-profile-v1-",
  };
  const plan = workflow.jobs.plan;
  assert.equal(plan.outputs.testProfile, "${{ steps.profile.outputs.testProfile }}");
  const planNames = plan.steps.map(({ name }) => name);
  const planRestore =
    plan.steps[planNames.indexOf("Restore the test placement profile measured on main")];
  assert.equal(planRestore.uses, `actions/cache/restore${cache}`);
  assert.deepEqual(planRestore.with, restore);
  const choose = plan.steps[planNames.indexOf("Choose the test placement profile")];
  assert.equal(choose.id, "profile");
  assert.equal(
    choose.run,
    'node scripts/quality/ci-test-profile.mjs select "${RUNNER_TEMP}/lervo-ci-test-profile"',
  );
  const run = workflow.jobs.test.steps.find(({ name }) => name === "Run tests");
  assert.equal(run.env.LERVO_CI_TEST_PROFILE, "${{ needs.plan.outputs.testProfile }}");

  const job = workflow.jobs["test-profile"];
  assert.deepEqual(job.needs, ["plan", "test"]);
  assert.equal(job["continue-on-error"], true);
  assert.equal(job.permissions, undefined);
  for (const condition of [
    "!cancelled()",
    "github.ref == 'refs/heads/main'",
    "needs.plan.outputs.coverage == 'full'",
    "needs.plan.outputs.testSelection == 'full'",
    "needs.plan.outputs.reuseTests == ''",
    "(needs.test.result == 'success' || needs.test.result == 'failure')",
    "vars.LERVO_CI_TEST_LEDGER != 'off'",
  ])
    assert.ok(job.if.includes(condition), condition);
  const names = job.steps.map(({ name }) => name);
  const download = job.steps[names.indexOf("Download this run's test input ledgers")];
  assert.deepEqual(download.with, {
    pattern: "lervo-ci-test-ledger-*",
    path: "${{ runner.temp }}/lervo-ci-test-profile-ledgers",
  });
  const stored = job.steps[names.indexOf("Restore the stored test times")];
  assert.equal(stored.uses, `actions/cache/restore${cache}`);
  assert.deepEqual(stored.with, restore);
  const record = job.steps[names.indexOf("Add this run's test times and rebuild the profile")];
  assert.equal(record.id, "record");
  const save = job.steps.at(-1);
  assert.equal(save.uses, `actions/cache/save${cache}`);
  assert.equal(save.if, "steps.record.outputs.recorded == 'true'");
  // A cache entry is immutable, so each run saves its own and the prefix restores the newest.
  assert.deepEqual(save.with, {
    path: "${{ runner.temp }}/lervo-ci-test-profile",
    key: "lervo-ci-test-profile-v1-${{ github.run_id }}-${{ github.run_attempt }}",
  });
  assert.ok(
    names.indexOf("Download this run's test input ledgers") <
      names.indexOf("Add this run's test times and rebuild the profile"),
  );
  assert.ok(!workflow.jobs.verification.needs.includes("test-profile"));
});

it("runs the distribution checks exactly when the plan asks for them (ADR-1162)", async () => {
  const { jobs } = parse(await readFile(workflowPath, "utf8"));
  const planned = "${{ steps.plan.outputs.distribution }}";
  assert.equal(jobs.plan.outputs.distribution, planned);
  const reuse = jobs.plan.steps.find(({ id }) => id === "reuse");
  assert.equal(reuse.env.DISTRIBUTION_REQUIRED, planned);
  assert.match(jobs.distribution.if, /needs\.plan\.outputs\.distribution == 'true'/u);
});

it("shows a dispatched verification on its exact commit as a commit status", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const job = workflow.jobs["dispatched-status"];
  assert.deepEqual(job.needs, ["verification"]);
  // It reads the commit's holds, so a pass cannot admit a held head (ADR-1000).
  assert.deepEqual(job.permissions, {
    contents: "read",
    statuses: "write",
    checks: "read",
    // It leaves the status to a newer dispatched run of the commit (ADR-1033).
    actions: "read",
  });
  assert.match(job.if, /always\(\)/u);
  assert.match(job.if, /github\.event_name == 'workflow_dispatch'/u);
  assert.match(job.if, /inputs\.expected_sha != ''/u);
  const step = job.steps.at(-1);
  assert.equal(step.env.EXPECTED_SHA, "${{ inputs.expected_sha }}");
  assert.equal(step.env.VERIFICATION, "${{ needs.verification.result }}");
  const sha = "c".repeat(40);
  const report = async (env, checkRuns = [], runs = [{ id: 42 }]) => {
    const calls = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      calls.push([request.method, request.url.split("?")[0], body && JSON.parse(body)]);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ check_runs: checkRuns, workflow_runs: runs }));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const child = spawn("bash", ["-e", "-c", step.run], {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          GH_TOKEN: "t",
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_REPOSITORY: "owner/lervo",
          GITHUB_RUN_ID: "42",
          RUN_URL: "https://github.com/owner/lervo/actions/runs/42",
          EXPECTED_SHA: sha,
          ...env,
        },
        stdio: "ignore",
      });
      const status = await new Promise((done) => child.on("close", done));
      return { status, calls, written: calls.filter(([method]) => method === "POST") };
    } finally {
      await new Promise((done) => server.close(done));
    }
  };
  const passed = await report({ VERIFICATION: "success" });
  assert.equal(passed.status, 0);
  assert.deepEqual(passed.written, [
    [
      "POST",
      `/repos/owner/lervo/statuses/${sha}`,
      {
        state: "success",
        context: "CI verification (lervo-ci-v1)",
        description: "Code quality run 42: success",
        target_url: "https://github.com/owner/lervo/actions/runs/42",
      },
    ],
  ]);
  for (const VERIFICATION of ["failure", "cancelled"])
    assert.equal((await report({ VERIFICATION })).written[0][2].state, "failure");
  const held = await report({ VERIFICATION: "success" }, [
    {
      id: 1,
      name: "CI verification (lervo-ci-v1)",
      status: "in_progress",
      output: { title: BASE_CHANGE_HOLD_TITLE },
    },
  ]);
  assert.equal(held.status, 0);
  assert.deepEqual(
    held.written.map(([, , { state }]) => state),
    ["pending"],
  );
  const replaced = await report({ VERIFICATION: "cancelled" }, [], [{ id: 43 }, { id: 42 }]);
  assert.equal(replaced.status, 0);
  assert.deepEqual(replaced.written, []);
  const invalid = await report({ EXPECTED_SHA: "main", VERIFICATION: "success" });
  assert.equal(invalid.status, 1);
  assert.deepEqual(invalid.calls, []);
});

it("starts the CLI release matrix only after verifying a release-preparation commit", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const job = workflow.jobs["release-matrix"];
  assert.deepEqual(job.needs, ["verification"]);
  assert.deepEqual(job.permissions, { contents: "read", actions: "write" });
  // !cancelled() keeps a skipped transitive job, such as the restored macOS native build, from
  // skipping it; a failed verification still does, through its result (ADR-0593).
  assert.match(job.if, /^\$\{\{ !cancelled\(\) && /u);
  assert.doesNotMatch(job.if, /always\(\)/u);
  assert.match(job.if, /github\.event_name == 'workflow_dispatch'/u);
  assert.match(job.if, /inputs\.expected_sha != ''/u);
  assert.match(job.if, /needs\.verification\.result == 'success'/u);
  const [checkout, step] = job.steps;
  assert.equal(checkout.with.ref, "${{ inputs.expected_sha }}");
  assert.equal(step.env.BRANCH, "${{ github.ref_name }}");
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-release-matrix-"));
  try {
    const bin = resolve(root, "bin");
    const trace = resolve(root, "trace.log");
    await mkdir(bin);
    await writeFile(
      resolve(bin, "gh"),
      `#!/bin/bash\nprintf '%s\\n' "$*" >>"${trace}"\ncase "$1" in api) echo 'total 0' ;; esac\n`,
      { mode: 0o755 },
    );
    const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
    git("init", "--quiet");
    await mkdir(resolve(root, "scripts/release/lib"), { recursive: true });
    await writeFile(
      resolve(root, "scripts/release/lib/release-preparation-commit.sh"),
      await readFile(
        resolve(repositoryRoot, "scripts/release/lib/release-preparation-commit.sh"),
        "utf8",
      ),
    );
    git("add", ".");
    git("-c", "user.name=Author", "-c", "user.email=a@example.invalid", "commit", "-qm", "feat: x");
    const run = async (env = {}) => {
      await writeFile(trace, "");
      const result = spawnSync("bash", ["-c", step.run], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: "owner/lervo",
          BRANCH: "feature",
          EXPECTED_SHA: git("rev-parse", "HEAD"),
          ...env,
        },
      });
      return { status: result.status, calls: await readFile(trace, "utf8") };
    };
    const ordinary = await run();
    assert.equal(ordinary.status, 0);
    assert.equal(ordinary.calls, "");
    git(
      "-c",
      "user.name=lervo-release[bot]",
      "-c",
      "user.email=lervo-release[bot]@users.noreply.github.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "chore(cli): prepare release",
    );
    const prepared = git("rev-parse", "HEAD");
    const started = await run();
    assert.equal(started.status, 0);
    assert.match(
      started.calls,
      new RegExp(
        `^workflow run cli-release-matrix\\.yml --ref feature -f expected_sha=${prepared}$`,
        "mu",
      ),
    );
    const moved = await run({ EXPECTED_SHA: "d".repeat(40) });
    assert.notEqual(moved.status, 0);
    assert.doesNotMatch(moved.calls, /workflow run/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Whether a job's condition holds in a run that nobody cancelled. */
const holds = (condition, context) =>
  workflowConditionHolds(condition, {
    functions: { cancelled: () => false, always: () => true },
    ...context,
  });

it("marks a run that a base change superseded and keeps its receipts back (ADR-0783)", async () => {
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const { verification } = workflow.jobs;
  const baseChange = verification.steps.find(
    ({ name }) => name === "Superseded: a base change verifies this head",
  );
  const disposition = verification.steps[verification.steps.indexOf(baseChange) - 1];
  assert.equal(disposition.id, "disposition");
  // It reads only this pull request's base-change runs on this head (ADR-0783).
  assert.equal(disposition.env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
  assert.equal(disposition.env.PULL_REQUEST, "${{ github.event.pull_request.number }}");
  assert.equal(
    baseChange.if,
    "always() && steps.disposition.outputs.superseded-by == 'base_change'",
  );
  // The cancel can land while the job runs: every step up to the mark has a status function, so
  // GitHub keeps it instead of cancelling it with the run.
  for (const step of verification.steps.slice(0, verification.steps.indexOf(baseChange) + 1))
    assert.match(step.if ?? "", /^always\(\)( && |$)/u, step.name);
  // A pass records the main it was tested on under the name a rerun's plan reads (ADR-1035), and
  // the plan step holds the token that read needs.
  const passed = verification.steps[verification.steps.indexOf(baseChange) + 1];
  assert.equal(passed.name, `${PASSED_BASE_STEP}\${{ needs.plan.outputs.testedBase }}`);
  assert.equal(
    passed.if,
    "github.event_name == 'pull_request' && steps.disposition.outputs.status == 'passed'",
  );
  const planStep = workflow.jobs.plan.steps.find(({ id }) => id === "plan");
  assert.equal(planStep.env.GH_TOKEN, "${{ github.token }}");
  // Write covers that read; the plan job needs it to cancel older runs (ADR-1033).
  assert.equal(workflow.jobs.plan.permissions.actions, "write");
  // The receipts after the mark keep the default condition: a run that failed or was cancelled
  // publishes no receipt for later runs to reuse. The outcome step only writes the job's status to
  // an output for the base-change caller, which must hear a failure too, and the last step settles
  // the holds a newer main opened with that status (ADR-0786), so those two alone run always, and
  // the two that only a dispatched run takes.
  const outcomeAt = verification.steps.findIndex(({ id }) => id === "outcome");
  const after = verification.steps.slice(verification.steps.indexOf(baseChange) + 1, outcomeAt);
  assert.deepEqual(
    verification.steps.slice(outcomeAt).map(({ name }) => name),
    [
      "Report this job's outcome to a calling workflow",
      "Settle the holds a newer main opened on this head",
      ...DISPATCHED_ENDING,
    ],
  );
  assert.ok(after.some(({ name }) => name === "Record receipts for components this run executed"));
  for (const step of after) assert.doesNotMatch(step.if ?? "", /always\(\)/u, step.name);
});

it("fails a run that a person cancelled or whose job failed, and names no superseder", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-result-"));
  try {
    const record = async (overrides) => {
      const output = resolve(root, "output");
      const summary = resolve(root, "summary");
      await writeFile(output, "");
      await writeFile(summary, "");
      const jobs = {
        plan: {
          result: "success",
          outputs: { coverage: "full", testSelection: "full", distribution: "true" },
        },
        quality: { result: "success" },
        "release-artifacts": { result: "success" },
        test: { result: "skipped" },
        distribution: { result: "skipped" },
        ...overrides,
      };
      const result = spawnSync("node", [resolve(repositoryRoot, "scripts/quality/ci-result.mjs")], {
        encoding: "utf8",
        env: {
          ...process.env,
          CI_JOBS: JSON.stringify(jobs),
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: summary,
          GITHUB_RUN_ID: "42",
          // A pull request run cancelled before a verdict also reads the base-change hold, which
          // its own tests cover; these cases read nothing from GitHub.
          GITHUB_EVENT_NAME: "push",
        },
      });
      return {
        status: result.status,
        receipt: JSON.parse(result.stdout).status,
        output: await readFile(output, "utf8"),
      };
    };
    const failed = {
      status: 1,
      receipt: "failed",
      output: "status=failed\nsuperseded-by=\ncancelled=false\n",
    };
    // Tests that never ran are no pass, whatever the other jobs say.
    assert.deepEqual(await record({}), failed);
    assert.deepEqual(await record({ quality: { result: "failure" } }), failed);
    // A person cancelled it after its plan passed, as in run 48164090332 attempt 3 (pli_1517b970).
    // It still fails. Only a pull request run settles holds, so this push run reads none of its
    // jobs and names no cancel; `ci-base-change-takeover.test.mjs` covers the pull request run.
    const cancelledByPerson = {
      quality: { result: "cancelled" },
      "release-artifacts": { result: "cancelled" },
      test: { result: "cancelled" },
      distribution: { result: "cancelled" },
    };
    assert.deepEqual(await record(cancelledByPerson), failed);
    // A job that failed before the cancel is a verdict: the holds take that failure.
    assert.deepEqual(await record({ ...cancelledByPerson, test: { result: "failure" } }), failed);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("gives every main push its own commit and release intent checks (ADR-1044)", async () => {
  // Code quality starts no job for a push that a newer one overtook while it waited.
  const convention = parse(
    await readFile(resolve(repositoryRoot, ".github/workflows/commit-convention.yml"), "utf8"),
  );
  const { steps } = convention.jobs.commitlint;
  for (const check of ["release:completion:check", "release:ade:intent:check"]) {
    const step = steps.find(({ run }) => run?.includes(check));
    assert.equal(step.run, `pnpm ${check} --base "$BASE_SHA"`);
    // The landing step dispatches these for its own merge (ADR-1192).
    assert.equal(step.env.BASE_SHA, "${{ github.event.before || inputs.before }}");
    for (const event_name of ["push", "workflow_dispatch"])
      assert.equal(holds(step.if, { github: { event_name } }), true);
    assert.equal(holds(step.if, { github: { event_name: "pull_request" } }), false);
    // It reports even when the commit message check before it failed.
    assert.match(step.if, /!cancelled\(\)/u);
  }
  // The plan reaches back to the last pass, but lint reads only the push's own messages.
  const { jobs } = parse(await readFile(workflowPath, "utf8"));
  const named = (name) => jobs.quality.steps.find((step) => step.name === name);
  const read = ({ ref = "refs/heads/main", before, base_sha }) => {
    const context = {
      github: { ref, event: { before } },
      inputs: { base_sha },
      needs: { plan: { outputs: { base: "last-pass" } } },
    };
    const env = { MAIN_BEFORE: evaluateWorkflowValue(jobs.quality.env.MAIN_BEFORE, context) };
    return {
      base: evaluateWorkflowValue(named("Check introduced commits").env.BASE_SHA, {
        ...context,
        env,
      }),
      ownIntent: holds(named("Check direct-main release completion").if, { env }),
    };
  };
  const ownChange = { base: "before", ownIntent: true };
  const sinceLastPass = { base: "last-pass", ownIntent: false };
  assert.deepEqual(read({ before: "before" }), ownChange);
  // The landing step names what `main` was before its merge (ADR-1192).
  assert.deepEqual(read({ base_sha: "before" }), ownChange);
  assert.deepEqual(read({}), sinceLastPass);
  // A pull request's push also names a commit before it, and a candidate's dispatch its base.
  assert.deepEqual(read({ ref: "refs/pull/7/merge", before: "before" }), sinceLastPass);
  assert.deepEqual(
    read({ ref: "refs/heads/lervo/release-cli", base_sha: "before" }),
    sinceLastPass,
  );
});

it("compares a pull request with its base as it is now, never the commit its event keeps (ADR-0828)", async () => {
  const directory = resolve(repositoryRoot, ".github/workflows");
  for (const file of (await readdir(directory)).filter((name) => /\.ya?ml$/u.test(name))) {
    const source = await readFile(resolve(directory, file), "utf8");
    assert.doesNotMatch(source, /github\.event\.pull_request\.base\.sha/u, file);
  }
  for (const [file, job, check] of [
    ["ade-review.yml", "answers", "check-ade-review.mjs"],
    ["commit-convention.yml", "commitlint", "commit:lint --from"],
  ]) {
    const workflow = parse(await readFile(resolve(directory, file), "utf8"));
    const { steps } = workflow.jobs[job];
    const found = steps.findIndex(({ id }) => id === "base");
    const compares = steps.findIndex(({ run }) => run?.includes(check));
    assert.ok(found >= 0 && found < compares, file);
    assert.equal(steps[found].run, "node scripts/quality/ci-current-merge.mjs base", file);
    assert.equal(steps[found].env.PULL_REQUEST, "${{ github.event.pull_request.number }}", file);
    assert.equal(steps[compares].env.BASE_SHA, "${{ steps.base.outputs.base }}", file);
    assert.equal(workflow.permissions["pull-requests"], "read", file);
  }
});

// ADR-0718: actions/setup-node reads its version manifest from the GitHub API with the token it is
// given, once per job. With the default `github.token` that came to about 350 of the repository's
// 1,000 Actions requests an hour on 2026-12-04, and reuse lookups on main were refused.
// Every actions/setup-node step of every workflow in `directory`, `.yml` or `.yaml`.
async function setupNodeSteps(directory) {
  const steps = [];
  for (const name of (await readdir(directory)).filter((file) => /\.ya?ml$/u.test(file))) {
    const workflow = parse(await readFile(resolve(directory, name), "utf8"));
    for (const [job, definition] of Object.entries(workflow.jobs ?? {}))
      for (const step of definition.steps ?? [])
        if (String(step.uses ?? "").startsWith("actions/setup-node@"))
          steps.push({ at: `${name} ${job}`, token: step.with?.token });
  }
  return steps;
}

describe("Actions token budget", () => {
  it("never lets actions/setup-node spend the Actions token", async () => {
    const steps = await setupNodeSteps(resolve(repositoryRoot, ".github/workflows"));
    assert.ok(steps.length >= 20, `found only ${steps.length} setup-node steps`);
    for (const { at, token } of steps) assert.equal(token, "", at);
  });

  it("reads `.yaml` workflows too, so a step there cannot slip past", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-workflows-"));
    try {
      await writeFile(
        resolve(directory, "extra.yaml"),
        "jobs:\n  build:\n    steps:\n      - uses: actions/setup-node@v7\n        with:\n          node-version: 22.13.0\n",
      );
      assert.deepEqual(await setupNodeSteps(directory), [
        { at: "extra.yaml build", token: undefined },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
