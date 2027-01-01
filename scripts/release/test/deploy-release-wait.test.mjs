import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

const waitScript = resolve(
  import.meta.dirname,
  "../../../.agents/skills/deploy-lervo-release/scripts/wait-release.sh",
);
const head = "b".repeat(40);
const roots = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

// gh evaluates --jq itself, so this fake answers with the filtered text the script reads. The first
// FAKE_GH_FAILURES calls fail as an unreachable API would.
const fakeGh = `#!/bin/bash
printf '%s\\n' "$*" >>"$FAKE_TRACE"
failed=$(cat "$FAKE_TRACE.failed" 2>/dev/null || echo 0)
if [ "$failed" -lt "\${FAKE_GH_FAILURES:-0}" ]; then
  echo $((failed + 1)) >"$FAKE_TRACE.failed"
  echo 'error connecting to api.github.com' >&2
  echo 'check your internet connection or https://githubstatus.com' >&2
  exit 1
fi
case "$1 $2" in
  'run list')
    case "$*" in
      *release-pull-request.yml*) echo "$FAKE_PREPARATION" ;;
      *code-quality.yml*) echo "$FAKE_DISPATCH" ;;
      # A rerun replaces the run state the next poll reads.
      *cli-release-matrix.yml*) cat "$FAKE_TRACE.rerun" 2>/dev/null || echo "$FAKE_MATRIX" ;;
      *"CLI release matrix"*) cat "$FAKE_TRACE.rerun" 2>/dev/null || echo "$FAKE_TAG_MATRIX" ;;
      *displayTitle*)
        # FAKE_TAG_REQUESTS holds the run list of each read, one JSON array per line; the last
        # line repeats. jq evaluates the script's own filter on it.
        reads=$(( $(cat "$FAKE_TRACE.requests" 2>/dev/null || echo 0) + 1 ))
        echo "$reads" >"$FAKE_TRACE.requests"
        while [ "$1" != --jq ]; do shift; done
        printf '%s\\n' "\${FAKE_TAG_REQUESTS:-[]}" | head -n "$reads" | tail -n 1 | jq -r "$2" ;;
      *"CLI release preparation"*) echo "$FAKE_RELEASE_PREPARATION" ;;
      *name,status,conclusion,createdAt*) cat "$FAKE_TRACE.rerun" 2>/dev/null || echo "$FAKE_CANDIDATE" ;;
    esac ;;
  'pr list') echo "$FAKE_RELEASE_PR" ;;
  'release view') echo "$FAKE_RELEASE" ;;
  'run view') echo "$FAKE_AGGREGATE" ;;
  'pr view')
    case "$*" in
      *baseRefName*) echo main ;;
      *)
        # FAKE_MOVED_HEAD replaces the head after the first read, as a concurrent push would.
        reads=$(( $(cat "$FAKE_TRACE.reads" 2>/dev/null || echo 0) + 1 ))
        echo "$reads" >"$FAKE_TRACE.reads"
        if [ -n "\${FAKE_MOVED_HEAD:-}" ] && [ "$reads" -gt 1 ]; then echo "$FAKE_MOVED_HEAD"; else echo "$FAKE_HEAD"; fi ;;
    esac ;;
  'pr checks')
    # FAKE_CHECKS_JSON is a gh pr checks --json answer; jq then evaluates the script's own filter.
    if [ -n "\${FAKE_CHECKS_JSON:-}" ]; then
      while [ "$1" != --jq ]; do shift; done
      printf '%s' "$FAKE_CHECKS_JSON" | jq -r "$2"
    else echo "$FAKE_CHECKS"; fi
    exit "\${FAKE_CHECKS_STATUS:-0}" ;;
  'run rerun') echo "$FAKE_AFTER_RERUN" >"$FAKE_TRACE.rerun" ;;
  api\\ *compare*)
    # FAKE_COMPARE_JSON is a compare response; jq then evaluates the script's own filter on it.
    if [ -n "\${FAKE_COMPARE_JSON:-}" ]; then
      while [ "$1" != --jq ]; do shift; done
      printf '%s' "$FAKE_COMPARE_JSON" | jq -r "$2"
    else echo "$FAKE_COMPARE"; fi ;;
  # The base branch's required checks: the ruleset read first, since its path also ends in branches/.
  api\\ *rules/branches/*)
    [ -n "\${FAKE_RULESET_STATUS:-}" ] && { echo 'HTTP 403: Forbidden' >&2; exit "$FAKE_RULESET_STATUS"; }
    echo "\${FAKE_RULESET_REQUIRED:-}" ;;
  api\\ *branches/*)
    [ -n "\${FAKE_PROTECTION_STATUS:-}" ] && { echo 'HTTP 403: Forbidden' >&2; exit "$FAKE_PROTECTION_STATUS"; }
    echo "\${FAKE_PROTECTION_REQUIRED:-}" ;;
  api\\ */jobs*)
    # FAKE_JOBS_JSON is a jobs response, no jobs by default; jq evaluates the script's own filter on it.
    [ -n "\${FAKE_JOBS_STATUS:-}" ] && { echo 'HTTP 502: Bad Gateway' >&2; exit "$FAKE_JOBS_STATUS"; }
    jobs=\${FAKE_JOBS_JSON:-}
    [ -n "$jobs" ] || jobs='{"jobs":[]}'
    while [ "$1" != --jq ]; do shift; done
    printf '%s' "$jobs" | jq -r "$2" ;;
  api\\ *commits*)
    # The first FAKE_COMMITS_FAILURES commit reads fail as a flaky API would.
    reads=$(( $(cat "$FAKE_TRACE.commits" 2>/dev/null || echo 0) + 1 ))
    echo "$reads" >"$FAKE_TRACE.commits"
    [ "$reads" -le "\${FAKE_COMMITS_FAILURES:-0}" ] && { echo 'HTTP 502: Bad Gateway' >&2; exit 1; }
    echo "$FAKE_AUTHOR" ;;
  api\\ *contents/apps/cli/package.json?ref=c*) echo 1.2.2 ;;
  api\\ *contents/apps/cli/package.json*)
    # The first FAKE_VERSION_FAILURES version reads fail as a flaky API would.
    reads=$(( $(cat "$FAKE_TRACE.versions" 2>/dev/null || echo 0) + 1 ))
    echo "$reads" >"$FAKE_TRACE.versions"
    [ "$reads" -le "\${FAKE_VERSION_FAILURES:-0}" ] && { echo 'HTTP 502: Bad Gateway' >&2; exit 1; }
    echo "\${FAKE_MAIN_VERSION:-1.2.3}" ;;
  api\\ *contents/.changes*) echo "\${FAKE_INTENTS:-0}" ;;
  *) exit 2 ;;
esac
`;

// The jobs of CLI release matrix run 48612698907's first attempt on 2026-12-10, as the jobs API
// answers them: no macOS runner took its job within about 15 minutes, so GitHub cancelled it before
// any step ran, while the other jobs succeeded and the publishing jobs were skipped.
function matrixJobs({
  failed = false,
  macosConclusion = "cancelled",
  macosRunner = "",
  macosSteps = [],
} = {}) {
  const ran = (name, conclusion = "success") => ({
    name,
    status: "completed",
    conclusion,
    runner_name: "GitHub Actions 1000084245",
    steps: [{ name: "Set up job", conclusion: "success" }],
  });
  const skipped = (name) => ({
    name,
    status: "completed",
    conclusion: "skipped",
    runner_name: null,
    steps: [],
  });
  return JSON.stringify({
    total_count: 7,
    jobs: [
      ran("Plan release verification"),
      ran("Native runtime artifacts"),
      {
        name: "Packed CLI (macos-15)",
        status: "completed",
        conclusion: macosConclusion,
        runner_name: macosRunner,
        steps: macosSteps,
      },
      ran("Packed CLI (windows-latest)", failed ? "failure" : "success"),
      ran("Packed CLI (ubuntu-latest)"),
      skipped("Attested CLI release"),
      skipped("GitHub release"),
    ],
  });
}
const starvedJobs = matrixJobs();
// Runs that are not rerun, by the reason why.
const unstarvedJobs = Object.entries({
  "another job failed": matrixJobs({ failed: true }),
  "the job without a runner failed instead of being cancelled": matrixJobs({
    macosConclusion: "failure",
  }),
  "the cancelled job ran a step": matrixJobs({
    macosSteps: [{ name: "Set up job", conclusion: "cancelled" }],
  }),
  "the cancelled job got a runner": matrixJobs({ macosRunner: "GitHub Actions 1000084250" }),
  "the run lists no jobs": "",
});

// A concluding wait exits at once, so the default deadline only bounds a broken run. Cases that
// expect a timeout pass "0", which judges the head exactly once, or the second on the clock below
// at which the wait must end.
// The tag stage asks git whether the tag exists on origin; this fake answers that it does unless
// FAKE_GIT_STATUS names another ls-remote exit status.
const fakeGit = `#!/bin/bash
if [ "$1" = ls-remote ]; then
  [ -z "\${FAKE_GIT_STATUS:-}" ] && exit 0
  echo 'fatal: unable to access origin' >&2
  exit "$FAKE_GIT_STATUS"
fi
exit 2
`;

// The wait's only clock: it starts at 0 and only the wait's own pauses move it, by the seconds they
// ask for. So a slow computer sees the same rounds as a fast one, and no pause takes real time.
const fakeDate = `#!/bin/bash
cat "$FAKE_TRACE.clock" 2>/dev/null || echo 0
`;
const fakeSleep = `#!/bin/bash
echo $(( $(date +%s) + $1 )) >"$FAKE_TRACE.clock"
`;

async function wait(state, timeoutSeconds = "10", stage = ["pr", "7"]) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-wait-release-"));
  roots.push(root);
  await writeFile(resolve(root, "gh"), fakeGh);
  await writeFile(resolve(root, "git"), fakeGit);
  await writeFile(resolve(root, "date"), fakeDate);
  await writeFile(resolve(root, "sleep"), fakeSleep);
  for (const fake of ["gh", "git", "date", "sleep"]) await chmod(resolve(root, fake), 0o755);
  const trace = resolve(root, "trace.log");
  await writeFile(trace, "");
  const result = spawnSync("bash", [waitScript, ...stage, timeoutSeconds], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      WAIT_RELEASE_POLL_SECONDS: "1",
      FAKE_TRACE: trace,
      FAKE_HEAD: head,
      FAKE_PREPARATION: "completed/success",
      FAKE_COMPARE: "ahead",
      FAKE_AUTHOR: "lervo-release[bot]|chore(cli): prepare release",
      FAKE_DISPATCH: "none",
      FAKE_MATRIX: "21 completed success",
      FAKE_AGGREGATE: "1",
      FAKE_CHECKS: "pass\tConventional Commits",
      ...state,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    trace: await readFile(trace, "utf8"),
    endedAt: Number(await readFile(`${trace}.clock`, "utf8").catch(() => "0")),
  };
}

describe("deploy-lervo-release pull-request wait", () => {
  it("passes a prepared head only on its own successful dispatched verification", async () => {
    const passed = await wait({ FAKE_DISPATCH: "11 completed success" });
    assert.equal(passed.status, 0, passed.stdout);
    assert.match(passed.stdout, /Code quality run 11 for b{40}: completed\/success/u);
    assert.match(
      passed.trace,
      new RegExp(`code-quality\\.yml --commit ${head} --event workflow_dispatch`, "u"),
    );
    assert.doesNotMatch(passed.trace, /pr checks/u);

    for (const state of [
      { FAKE_DISPATCH: "11 completed failure" },
      { FAKE_DISPATCH: "11 completed success", FAKE_AGGREGATE: "0" },
    ])
      assert.equal((await wait(state)).status, 1);
  });

  it("keeps waiting while a prepared head has no dispatch or an unfinished one", async () => {
    const missing = await wait({}, "0");
    assert.equal(missing.status, 2);
    assert.match(missing.stdout, /waiting for its dispatched Code quality run/u);
    assert.doesNotMatch(missing.trace, /pr checks/u);
    assert.equal((await wait({ FAKE_DISPATCH: "11 in_progress " }, "0")).status, 2);
  });

  // ADR-0803: the ADE preparation is the release bot's own commit too, but it publishes no CLI
  // release subjects, so its dispatched Code quality run decides without a release matrix.
  it("passes an ADE-prepared head on its dispatched verification without a release matrix", async () => {
    const ade = {
      FAKE_AUTHOR: "lervo-release[bot]|chore(ade): prepare release",
      FAKE_MATRIX: "none",
    };
    const missing = await wait(ade, "0");
    assert.equal(missing.status, 2);
    assert.match(
      missing.stdout,
      /prepared head b{40}: waiting for its dispatched Code quality run/u,
    );
    assert.doesNotMatch(missing.trace, /pr checks/u);

    const passed = await wait({ ...ade, FAKE_DISPATCH: "11 completed success" });
    assert.equal(passed.status, 0, passed.stdout);
    assert.doesNotMatch(passed.trace, /cli-release-matrix/u);
    assert.doesNotMatch(passed.trace, /pr checks/u);
    // ADR-0788: it is tagged at its approved head before it merges, as the CLI's is.
    assert.match(
      passed.stdout,
      /gh workflow run ade-release\.yml --ref main -f pull_request=7 -f head=b{40}/u,
    );
    assert.match(
      passed.stdout,
      /node scripts\/quality\/landing\.mjs land --pull-request 7 --head b{40}/u,
    );
    assert.doesNotMatch(passed.stdout, /release-preparation\.yml/u);
    assert.equal((await wait({ ...ade, FAKE_DISPATCH: "11 completed failure" })).status, 1);
    // Like any head without a CLI preparation, it waits for main's CLI release tag.
    const untagged = await wait(
      { ...ade, FAKE_DISPATCH: "11 completed success", FAKE_GIT_STATUS: "2" },
      "0",
    );
    assert.equal(untagged.status, 2);
    assert.match(untagged.stdout, /waiting for v1\.2\.3/u);
  });

  it("waits on no in-PR ADE preparation and judges a stale bot ADE tip as it is", async () => {
    const ade = { FAKE_AUTHOR: "lervo-release[bot]|chore(ade): prepare release" };
    // ADR-0803: the ADE prepares on lervo/release-ade from main, so the wait reads only the CLI's
    // in-PR preparation workflow.
    const passed = await wait({ ...ade, FAKE_DISPATCH: "11 completed success" });
    assert.equal(passed.status, 0, passed.stdout);
    assert.doesNotMatch(passed.trace, /ade-release-pull-request/u);
    // ADR-0788: the bot's ADE preparation is tagged before it merges and main checks no ADE
    // metadata exactly, so a tip behind main is judged as it is, like the CLI's (ADR-0767).
    const stale = await wait({
      ...ade,
      FAKE_COMPARE: "behind 1",
      FAKE_DISPATCH: "11 completed success",
    });
    assert.equal(stale.status, 0, stale.stdout);
    assert.match(stale.stdout, /gh workflow run ade-release\.yml --ref main -f pull_request=7/u);
    assert.doesNotMatch(stale.stdout, /update-branch|ade-release-pull-request/u);
    // A preparation committed by hand has no bot tip for the workflow to replace and its intent is
    // already consumed, so only updating the branch refreshes it.
    const byHand = await wait({
      FAKE_AUTHOR: "kimjh96|chore(ade): prepare release",
      FAKE_COMPARE: "behind 1",
    });
    assert.equal(byHand.status, 3);
    assert.match(byHand.stdout, /gh pr update-branch 7/u);
    assert.doesNotMatch(byHand.stdout, /gh workflow run/u);
    // A review fix pushed on the bot's preparation also sits on a consumed intent: either workflow
    // would stop on the missing intent, so only updating the branch is named.
    const reviewFix = await wait({
      FAKE_AUTHOR: "Owner|fix: address review",
      FAKE_COMPARE: "behind 1",
    });
    assert.equal(reviewFix.status, 3);
    assert.match(reviewFix.stdout, /gh pr update-branch 7/u);
    assert.doesNotMatch(reviewFix.stdout, /gh workflow run/u);
    // A tip that could not be read is read again, so a bot ADE tip behind one failed read is still
    // judged as it is, never sent to update-branch, which would bury the preparation.
    const readAgain = await wait({
      ...ade,
      FAKE_COMPARE: "behind 1",
      FAKE_DISPATCH: "11 completed success",
      FAKE_COMMITS_FAILURES: "1",
    });
    assert.equal(readAgain.status, 0, readAgain.stdout);
    assert.match(readAgain.stdout, /gh workflow run ade-release\.yml/u);
    assert.doesNotMatch(readAgain.stdout, /update-branch/u);
    // A tip that stays unreadable keeps the wait going and names no way back it did not read.
    const unread = await wait({ FAKE_COMMITS_FAILURES: "99", FAKE_COMPARE: "behind 1" }, "0");
    assert.equal(unread.status, 2);
    assert.match(unread.stdout, /stale head b{40}: tip author unknown/u);
    assert.doesNotMatch(unread.stdout, /gh workflow run|update-branch/u);
  });

  it("judges the head once before reporting a deadline that already passed", async () => {
    const expired = await wait({}, "0");
    assert.equal(expired.status, 2);
    assert.match(expired.stdout, /^TIMEOUT pr 7: prepared head b{40}: waiting for its dispatched/u);
    assert.equal((await wait({ FAKE_DISPATCH: "11 completed success" }, "0")).status, 0);
  });

  it("uses pull-request checks for an unprepared head without a dispatch", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    assert.equal((await wait(author)).status, 0);
    const failed = await wait({
      ...author,
      FAKE_CHECKS: "pass\tConventional Commits\nfail\tTests",
      FAKE_CHECKS_STATUS: "1",
    });
    assert.equal(failed.status, 1);
    // A cancelled check never passed, so it fails the head like a failed one, required or not.
    const cancelled = await wait({
      ...author,
      FAKE_CHECKS: "pass\tConventional Commits\ncancel\tTests",
      FAKE_CHECKS_STATUS: "1",
    });
    assert.equal(cancelled.status, 1, cancelled.stdout);
    assert.match(cancelled.stdout, /Tests=cancel/u);
    // A head whose checks have not started yet reports none; that is no verdict.
    const none = await wait({ ...author, FAKE_CHECKS: "" }, "0");
    assert.equal(none.status, 2, none.stdout);
    const pending = await wait(
      { ...author, FAKE_CHECKS: "pass\tConventional Commits\npending\tTests" },
      "0",
    );
    assert.equal(pending.status, 2, pending.stdout);
  });

  // #1451 on 2026-12-08 (aff968faa): a base change cancelled the pull request run 48022907927, and
  // run 48028235329 held the required check on the same head (ADR-0783). The held check is created
  // through the API, so its link names the check run, not an Actions run.
  it("leaves out the cancels of a run whose own CI verification passed", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    const runs = "https://github.com/owner/lervo/actions/runs";
    const check = (name, bucket, run) => ({ name, bucket, link: `${run}/job/1` });
    const cancelled = `${runs}/48022907927`;
    const baseChange = `${runs}/48028235329`;
    const superseded = [
      check("Conventional Commits", "pass", `${runs}/48028235231`),
      check("Tests (shard 1/6)", "cancel", cancelled),
      check("Report dispatched verification on the commit", "cancel", cancelled),
      check("CI verification (lervo-ci-v1)", "pass", cancelled),
      {
        name: "CI verification (lervo-ci-v1)",
        bucket: "pass",
        link: "https://github.com/owner/lervo/runs/147348248096",
      },
      check("Verify on the new base / Tests (shard 1/6)", "pass", baseChange),
    ];
    const held = await wait({
      ...author,
      FAKE_PROTECTION_REQUIRED: "CI verification (lervo-ci-v1)",
      FAKE_CHECKS_JSON: JSON.stringify(superseded),
    });
    assert.equal(held.status, 0, held.stdout);
    assert.match(held.trace, /pr checks 7 --json name,bucket,link --jq/u);

    // The cancelled run's own verification failed, as before ADR-0783: its cancels still count.
    const unjudged = superseded.map((entry) =>
      entry.link.startsWith(cancelled) && entry.bucket === "pass"
        ? { ...entry, bucket: "fail" }
        : entry,
    );
    const failed = await wait({
      ...author,
      FAKE_CHECKS_JSON: JSON.stringify(unjudged),
      FAKE_CHECKS_STATUS: "1",
    });
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stdout, /Tests \(shard 1\/6\)=cancel/u);

    // Another run's passed verification judges nothing here, and a cancel without a run link stays.
    for (const stray of [
      check("Test reuse shadow", "cancel", `${runs}/48022907999`),
      { name: "GitGuardian", bucket: "cancel", link: "" },
    ]) {
      const result = await wait({
        ...author,
        FAKE_CHECKS_JSON: JSON.stringify([...superseded, stray]),
        FAKE_CHECKS_STATUS: "1",
      });
      assert.equal(result.status, 1, `${stray.name}: ${result.stdout}`);
      assert.match(result.stdout, new RegExp(`${stray.name}=cancel`, "u"));
    }
  });

  // #1307 passed while Code quality had not started yet: a required check that has not reported
  // holds the head, whether branch protection or a ruleset requires it.
  it("waits until every check the base branch requires has reported and passed", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    const unreported = await wait({ ...author, FAKE_PROTECTION_REQUIRED: "Code quality" }, "0");
    assert.equal(unreported.status, 2, unreported.stdout);
    assert.match(unreported.stdout, /waiting for required check\(s\) on main: Code quality/u);
    assert.match(unreported.trace, /api repos\/\{owner\}\/\{repo\}\/branches\/main/u);
    const ruleset = await wait({ ...author, FAKE_RULESET_REQUIRED: "GitGuardian" }, "0");
    assert.equal(ruleset.status, 2, ruleset.stdout);
    assert.match(ruleset.stdout, /waiting for required check\(s\) on main: GitGuardian/u);
    assert.match(ruleset.trace, /api repos\/\{owner\}\/\{repo\}\/rules\/branches\/main/u);

    // A required check that its workflow skipped counts as passed, as GitHub treats it.
    for (const bucket of ["pass", "skipping"]) {
      const reported = await wait({
        ...author,
        FAKE_PROTECTION_REQUIRED: "Code quality",
        FAKE_RULESET_REQUIRED: "GitGuardian",
        FAKE_CHECKS: `pass\tConventional Commits\n${bucket}\tCode quality\npass\tGitGuardian`,
      });
      assert.equal(reported.status, 0, `${bucket}: ${reported.stdout}`);
    }
  });

  it("concludes nothing while the base branch's required checks cannot be read", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    for (const state of [{ FAKE_PROTECTION_STATUS: "1" }, { FAKE_RULESET_STATUS: "1" }]) {
      const result = await wait({ ...author, ...state }, "0");
      assert.equal(result.status, 2, result.stdout);
      assert.match(result.stdout, /last query failure: gh_unavailable: HTTP 403: Forbidden/u);
    }
  });

  // ADR-0690: pull request checks run the tests even when the head adds release intent, so the
  // intent alone no longer holds an unprepared head back.
  it("judges an unprepared head that carries release intent by its full checks", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    const passed = await wait({ ...author, FAKE_INTENTS: "1" });
    assert.equal(passed.status, 0, passed.stdout);
    assert.doesNotMatch(passed.trace, /contents\/\.changes/u);
  });

  it("judges the head again when it moves during the checks and binds the merge to it", async () => {
    const moved = "c".repeat(40);
    const result = await wait({ FAKE_DISPATCH: "11 completed success", FAKE_MOVED_HEAD: moved });
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, new RegExp(`passed at ${moved}`, "u"));
    assert.match(
      result.stdout,
      new RegExp(`landing\\.mjs land --pull-request 7 --head ${moved}`, "u"),
    );
    assert.match(result.trace, new RegExp(`compare/main\\.\\.\\.${moved}`, "u"));
    assert.doesNotMatch(result.stdout, new RegExp(`passed at ${head}`, "u"));
  });

  // ADR-0767: the bot's CLI preparation is tagged before it merges, so a head behind main is judged
  // as it is, and the wait names the tag before the merge.
  it("judges a stale CLI preparation as it is and names its tag before the merge", async () => {
    const stale = await wait({ FAKE_COMPARE: "behind 1", FAKE_DISPATCH: "11 completed success" });
    assert.equal(stale.status, 0, stale.stdout);
    assert.match(stale.trace, /prepare release/u);
    assert.doesNotMatch(stale.stdout, /release-pull-request\.yml|update-branch/u);
    const fresh = await wait({ FAKE_DISPATCH: "11 completed success" });
    for (const result of [stale, fresh]) {
      assert.match(
        result.stdout,
        new RegExp(
          `tag it before it merges, once its review approves head ${head}: ` +
            "gh workflow run release-preparation\\.yml --ref main " +
            `-f pull_request=7 -f head=${head}, then wait-release\\.sh tag .*, then node scripts/quality/landing\\.mjs land --pull-request 7 --head ${head}`,
          "u",
        ),
      );
      assert.doesNotMatch(result.trace, /workflow run/u);
    }
  });

  it("reports preparation results before any verification", async () => {
    assert.equal((await wait({ FAKE_PREPARATION: "completed/failure" })).status, 1);
    const running = await wait(
      { FAKE_PREPARATION: "in_progress/", FAKE_DISPATCH: "11 completed success" },
      "0",
    );
    assert.equal(running.status, 2);
    assert.match(running.stdout, /release preparation in_progress/u);
  });

  // pli_d4dcd18a: requiring current main of every head ended three waits with exit 3 within 15
  // minutes while main moved, and main reuses no tests receipt of a run that tested only what it
  // affects (ADR-0725).
  it("judges a head without a release preparation on the base it has", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    for (const compare of ["diverged 0", "behind 0"]) {
      const passed = await wait({ ...author, FAKE_COMPARE: compare });
      assert.equal(passed.status, 0, `${compare}: ${passed.stdout}`);
      assert.match(passed.stdout, /landing\.mjs land --pull-request 7 --head b{40}/u);
    }
    const unknown = await wait({ ...author, FAKE_COMPARE: "diverged" }, "0");
    assert.equal(unknown.status, 2, unknown.stdout);
    assert.match(unknown.stdout, /freshness unknown/u);
    const carried = await wait({ ...author, FAKE_COMPARE: "diverged 2" });
    assert.equal(carried.status, 3, carried.stdout);
  });

  it("finds a CLI or ADE release preparation among the head's commits", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    const compare = (...subjects) =>
      JSON.stringify({
        status: "diverged",
        commits: subjects.map((message) => ({ commit: { message } })),
      });
    for (const subject of ["chore(cli): prepare release", "chore(ade): prepare release\n\nBody"]) {
      const stale = await wait({ ...author, FAKE_COMPARE_JSON: compare("feat: x", subject) });
      assert.equal(stale.status, 3, `${subject}: ${stale.stdout}`);
    }
    const plain = compare("feat: x", "docs: mention chore(cli): prepare release");
    assert.equal((await wait({ ...author, FAKE_COMPARE_JSON: plain })).status, 0);
  });

  it("requires a prepared head's own dispatched release matrix before it passes", async () => {
    const passed = await wait({ FAKE_DISPATCH: "11 completed success" });
    assert.equal(passed.status, 0, passed.stdout);
    assert.match(passed.stdout, /CLI release matrix run 21: completed\/success/u);
    assert.match(
      passed.trace,
      new RegExp(`cli-release-matrix\\.yml --commit ${head} --event workflow_dispatch`, "u"),
    );
    const failed = await wait({
      FAKE_DISPATCH: "11 in_progress ",
      FAKE_MATRIX: "21 completed failure",
    });
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stdout, /CLI release matrix run 21: completed\/failure/u);
    for (const matrix of ["none", "21 in_progress "]) {
      const pending = await wait(
        { FAKE_DISPATCH: "11 completed success", FAKE_MATRIX: matrix },
        "0",
      );
      assert.equal(pending.status, 2, pending.stdout);
    }
    const missing = await wait({ FAKE_DISPATCH: "11 completed success", FAKE_MATRIX: "none" }, "0");
    assert.match(missing.stdout, /waiting for its dispatched CLI release matrix run/u);
    assert.match(
      missing.stdout,
      /rerun release preparation \(gh workflow run release-pull-request\.yml -f pull_request=7\)/u,
    );
  });

  it("holds a passed unprepared head until main's release version is tagged", async () => {
    const author = { FAKE_AUTHOR: "Owner|feat: add capability" };
    // ADR-0746: a diverged unprepared head is no longer stale, so the tag hold is what keeps it
    // from merging after an untagged release merge (ADR-0572, ADR-0588).
    for (const state of [
      author,
      { ...author, FAKE_DISPATCH: "11 completed success" },
      { ...author, FAKE_COMPARE: "diverged 0" },
    ]) {
      const waiting = await wait({ ...state, FAKE_GIT_STATUS: "2" }, "0");
      assert.equal(waiting.status, 2, waiting.stdout);
      assert.match(waiting.stdout, /waiting for v1\.2\.3, the release on main, before a merge/u);
      assert.match(waiting.stdout, /gh workflow run release-preparation\.yml/u);
      assert.match(waiting.trace, /contents\/apps\/cli\/package\.json\?ref=main/u);
    }
    const unknown = await wait({ ...author, FAKE_GIT_STATUS: "128" }, "0");
    assert.equal(unknown.status, 2, unknown.stdout);
    assert.match(unknown.stdout, /last query failure: git_unavailable: fatal: unable to access/u);
    const unversioned = await wait({ ...author, FAKE_MAIN_VERSION: "next" }, "0");
    assert.equal(unversioned.status, 2, unversioned.stdout);
    assert.match(unversioned.stdout, /; main CLI version unknown/u);
    // A prepared head carries the release itself, so it never waits for main's tag.
    const prepared = await wait({ FAKE_DISPATCH: "11 completed success", FAKE_GIT_STATUS: "2" });
    assert.equal(prepared.status, 0, prepared.stdout);
    assert.doesNotMatch(prepared.trace, /contents\/apps/u);
  });

  describe("when a prepared head's matrix did not succeed", () => {
    const starved = {
      FAKE_DISPATCH: "11 completed success",
      FAKE_MATRIX: "21 completed failure",
      FAKE_AFTER_RERUN: "21 completed success",
    };

    it("reruns it when its unsuccessful jobs never got a runner", async () => {
      const rerun = await wait({ ...starved, FAKE_JOBS_JSON: starvedJobs });
      assert.equal(rerun.status, 0, rerun.stdout);
      assert.match(rerun.trace, /actions\/runs\/21\/jobs/u);
      assert.match(rerun.trace, /run rerun 21 --failed/u);
      assert.match(
        rerun.stderr,
        /pr 7: reran run 21 \(1 of 3\): its unsuccessful jobs \(1\) never got a runner/u,
      );
    });

    it("reruns it at most WAIT_RELEASE_RERUNS times", async () => {
      const bounded = await wait({
        ...starved,
        FAKE_JOBS_JSON: starvedJobs,
        FAKE_AFTER_RERUN: "21 completed failure",
        WAIT_RELEASE_RERUNS: "1",
      });
      assert.equal(bounded.status, 1, bounded.stdout);
      assert.equal(bounded.trace.match(/run rerun 21/gu).length, 1);
    });

    it.each(unstarvedJobs)("fails the head when %s", async (_reason, jobs) => {
      const failed = await wait({ ...starved, FAKE_JOBS_JSON: jobs });
      assert.equal(failed.status, 1, failed.stdout);
      assert.doesNotMatch(failed.trace, /run rerun/u);
    });

    it("reruns nothing after a failed Code quality or when the jobs could not be read", async () => {
      // A failed Code quality fails the head, so its matrix is never rerun.
      const verification = await wait({
        ...starved,
        FAKE_DISPATCH: "11 completed failure",
        FAKE_JOBS_JSON: starvedJobs,
      });
      assert.equal(verification.status, 1, verification.stdout);
      assert.doesNotMatch(verification.trace, /run rerun|\/jobs/u);
      const unread = await wait({ ...starved, FAKE_JOBS_STATUS: "1" }, "0");
      assert.equal(unread.status, 2, unread.stdout);
      assert.match(unread.stdout, /its jobs could not be read/u);
      assert.doesNotMatch(unread.trace, /run rerun/u);
    });
  });

  it("does not require a release matrix for an unprepared head", async () => {
    const result = await wait({
      FAKE_AUTHOR: "Owner|feat: add capability",
      FAKE_DISPATCH: "11 completed success",
      FAKE_MATRIX: "none",
    });
    assert.equal(result.status, 0, result.stdout);
    assert.doesNotMatch(result.trace, /cli-release-matrix\.yml/u);
  });
});

describe("deploy-lervo-release tag wait", () => {
  const subjects =
    "lervo-cli-1.2.3.tgz,release-artifact-manifest.json,release-sbom.cdx.json,release-subjects.json";

  it("passes only once the published release carries every verified subject", async () => {
    const tag = (state, timeout = "10") =>
      wait({ FAKE_TAG_MATRIX: "completed/success", ...state }, timeout, ["tag", "1.2.3"]);
    const released = await tag({ FAKE_RELEASE: `false ${subjects}` });
    assert.equal(released.status, 0, released.stdout);
    assert.match(released.stdout, /release published with verified subjects/u);
    for (const release of [
      "false lervo-cli-1.2.3.tgz",
      `true ${subjects}`,
      "false lervo-cli-1.2.4.tgz,release-artifact-manifest.json,release-sbom.cdx.json,release-subjects.json",
    ]) {
      const waiting = await tag({ FAKE_RELEASE: release }, "0");
      assert.equal(waiting.status, 2, waiting.stdout);
    }
    const failed = await tag({ FAKE_TAG_MATRIX: "completed/failure" });
    assert.equal(failed.status, 1, failed.stdout);
  });

  // One starved job fails its run while the other jobs succeed, as in run 48612698907 on
  // 2026-12-10, and cancels it otherwise, so both conclusions are rerun.
  describe("when the tag's matrix did not succeed", () => {
    const tag = (state) =>
      wait(
        {
          FAKE_TAG_MATRIX: "completed/cancelled 31",
          FAKE_AFTER_RERUN: "completed/success 31",
          FAKE_RELEASE: `false ${subjects}`,
          ...state,
        },
        "10",
        ["tag", "1.2.3"],
      );

    it("reruns it when its unsuccessful jobs never got a runner", async () => {
      for (const matrix of ["completed/cancelled 31", "completed/failure 31"]) {
        const rerun = await tag({ FAKE_TAG_MATRIX: matrix, FAKE_JOBS_JSON: starvedJobs });
        assert.equal(rerun.status, 0, rerun.stdout);
        assert.match(rerun.trace, /run rerun 31 --failed/u);
        assert.match(rerun.trace, /actions\/runs\/31\/jobs/u);
        assert.match(rerun.stderr, /tag \S+: reran run 31 \(1 of 3\)/u);
      }
    });

    it("reruns it at most WAIT_RELEASE_RERUNS times", async () => {
      const bounded = await tag({
        FAKE_JOBS_JSON: starvedJobs,
        FAKE_AFTER_RERUN: "completed/cancelled 31",
        WAIT_RELEASE_RERUNS: "2",
      });
      assert.equal(bounded.status, 1, bounded.stdout);
      assert.equal(bounded.trace.match(/run rerun 31/gu).length, 2);
    });

    it.each(unstarvedJobs)("fails the tag when %s", async (_reason, jobs) => {
      const failed = await tag({ FAKE_JOBS_JSON: jobs });
      assert.equal(failed.status, 1, failed.stdout);
      assert.match(failed.stdout, /matrix failed: completed\/cancelled/u);
      assert.doesNotMatch(failed.trace, /run rerun/u);
    });
  });
});

describe("deploy-lervo-release wait with an unavailable GitHub", () => {
  const unavailable = "gh_unavailable: error connecting to api.github.com";
  const subjects =
    "lervo-cli-1.2.3.tgz,release-artifact-manifest.json,release-sbom.cdx.json,release-subjects.json";
  const stages = {
    pr: [{ FAKE_DISPATCH: "11 completed success" }, ["pr", "7"]],
    "release-pr": [
      {
        FAKE_RELEASE_PR: "41",
        FAKE_CANDIDATE:
          "2 0 0 - Code quality=completed/success, CLI release matrix=completed/success",
      },
      ["release-pr"],
    ],
    tag: [
      { FAKE_TAG_MATRIX: "completed/success 31", FAKE_RELEASE: `false ${subjects}` },
      ["tag", "1.2.3"],
    ],
  };

  for (const [name, [state, stage]] of Object.entries(stages))
    it(`retries the ${name} stage through failing gh calls and says why`, async () => {
      const result = await wait({ ...state, FAKE_GH_FAILURES: "3" }, "10", stage);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /passed|released/u);
      assert.ok(result.stderr.includes(`${unavailable} (2 rounds in a row`), result.stderr);
      // Backoff doubles the pause after each failed round.
      assert.ok(result.stderr.includes("(3 rounds in a row; next poll in 4x1s)"), result.stderr);
    });

  it("names the last failure when a stage times out and keeps the timeout exit", async () => {
    for (const [name, [state, stage]] of Object.entries(stages)) {
      const result = await wait({ ...state, FAKE_GH_FAILURES: "1000" }, "0", stage);
      assert.equal(result.status, 2, `${name}: ${result.stdout}`);
      assert.match(result.stdout, /^TIMEOUT /u);
      assert.ok(result.stdout.trimEnd().endsWith(`; last query failure: ${unavailable}`), name);
    }
    const origin = await wait({ FAKE_GIT_STATUS: "128" }, "0", ["tag", "1.2.3"]);
    assert.equal(origin.status, 2, origin.stdout);
    assert.match(
      origin.stdout,
      /v1\.2\.3 on origin unknown; last query failure: git_unavailable: fatal: unable to access origin/u,
    );
  });

  it("stops a backoff at the deadline", async () => {
    // The failed rounds pause 1 s, 2 s and then up to 4 s, of which the deadline leaves 1 s.
    const result = await wait({ FAKE_GH_FAILURES: "1000" }, "4");
    assert.equal(result.status, 2, result.stdout);
    assert.equal(result.endedAt, 4);
  });

  it("does not name a failure that a later round recovered from", async () => {
    const recovered = await wait(
      { FAKE_GH_FAILURES: "2", FAKE_RELEASE_PR: "", FAKE_RELEASE_PREPARATION: "in_progress/" },
      // The failed rounds pause 1 s and 2 s, so the third round is the last one before second 4.
      "4",
      ["release-pr"],
    );
    assert.equal(recovered.status, 2, recovered.stdout);
    assert.ok(recovered.stderr.includes(`${unavailable} (2 rounds in a row`), recovered.stderr);
    assert.match(
      recovered.stdout,
      /^TIMEOUT release-pr : no release PR yet; preparation in_progress\//u,
    );
    assert.doesNotMatch(recovered.stdout, /query failure/u);
  });

  // ADR-0767: a candidate behind main is tagged before it merges, so it is judged as it is and no
  // preparation is dispatched to refresh it.
  it("judges a release candidate as it is, without reading or refreshing main", async () => {
    const candidate = {
      FAKE_RELEASE_PR: "41",
      FAKE_CANDIDATE:
        "2 0 0 - Code quality=completed/success, CLI release matrix=completed/success",
    };
    const passed = await wait({ ...candidate, FAKE_COMPARE: "behind" }, "0", ["release-pr"]);
    assert.equal(passed.status, 0, passed.stdout);
    assert.match(passed.stdout, /candidate passed/u);
    assert.match(
      passed.stdout,
      new RegExp(
        `once its review approves head ${head}: ` +
          "gh workflow run release-preparation\\.yml --ref main " +
          `-f pull_request=41 -f head=${head}, then ` +
          `wait-release\\.sh tag .*, then node scripts/quality/landing\\.mjs land --pull-request 41 --head ${head}`,
        "u",
      ),
    );
    assert.doesNotMatch(passed.trace, /compare|workflow run|code-quality\.yml/u);
    const failed = await wait(
      { ...candidate, FAKE_CANDIDATE: "2 0 1 61 Code quality=completed/failure" },
      "0",
      ["release-pr"],
    );
    assert.equal(failed.status, 1, failed.stdout);
    assert.doesNotMatch(failed.trace, /run rerun/u);
  });

  // PR #1651 on 2026-12-10: the candidate's matrix run 48612698907 failed only because no macOS
  // runner took its job within about 15 minutes.
  const starvedCandidate = {
    FAKE_RELEASE_PR: "41",
    FAKE_CANDIDATE: "2 0 1 61 CLI release matrix=completed/failure, Code quality=completed/success",
    FAKE_AFTER_RERUN:
      "2 0 0 - CLI release matrix=completed/success, Code quality=completed/success",
  };

  it("reruns a candidate run whose unsuccessful jobs never got a runner", async () => {
    const rerun = await wait({ ...starvedCandidate, FAKE_JOBS_JSON: starvedJobs }, "10", [
      "release-pr",
    ]);
    assert.equal(rerun.status, 0, rerun.stdout);
    assert.match(rerun.stdout, /candidate passed/u);
    assert.match(rerun.trace, /actions\/runs\/61\/jobs/u);
    assert.match(rerun.trace, /run rerun 61 --failed/u);
    assert.match(rerun.stderr, /release-pr: reran run 61 \(1 of 3\)/u);
  });

  it.each(unstarvedJobs)("fails a candidate when %s", async (_reason, jobs) => {
    const failed = await wait({ ...starvedCandidate, FAKE_JOBS_JSON: jobs }, "10", ["release-pr"]);
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stdout, /candidate failed/u);
    assert.doesNotMatch(failed.trace, /run rerun/u);
  });

  it("reads an empty answer as empty, not as unavailable", async () => {
    const none = await wait(
      { FAKE_RELEASE_PR: "", FAKE_RELEASE_PREPARATION: "in_progress/" },
      "0",
      ["release-pr"],
    );
    assert.equal(none.status, 2, none.stdout);
    assert.match(none.stdout, /no release PR yet; preparation in_progress\//u);
    const untagged = await wait({ FAKE_GIT_STATUS: "2" }, "0", ["tag", "1.2.3"]);
    assert.equal(untagged.status, 2, untagged.stdout);
    assert.match(untagged.stdout, /v1\.2\.3 not pushed yet/u);
    for (const result of [none, untagged])
      assert.doesNotMatch(result.stdout + result.stderr, /unavailable|query failure/u);
  });

  // On 2026-12-26 a newer run cancelled the waiting request of v0.106.3 (run 51950427681), and the
  // wait went on without it (ADR-1003).
  describe("while the tag is absent", () => {
    const request = (databaseId, conclusion, { sha = head, pull = 7 } = {}) => ({
      databaseId,
      displayTitle: `CLI release preparation pinned to PR #${pull} at ${sha}`,
      status: conclusion ? "completed" : "queued",
      conclusion: conclusion ?? "",
    });
    // Three rounds are one more than an ended request needs, so a wait that times out after them
    // did not take the request as ended.
    const absent = (reads, { rounds = 3, ...state } = {}) =>
      wait(
        {
          FAKE_GIT_STATUS: "2",
          FAKE_TAG_REQUESTS: reads.map((runs) => JSON.stringify(runs)).join("\n"),
          ...state,
        },
        // Each of these rounds pauses 1 s.
        String(rounds),
        ["tag", "1.2.3"],
      );

    it("ends with the reason once its request ended without the tag", async () => {
      for (const conclusion of ["cancelled", "failure", "skipped", "timed_out"]) {
        const ended = await absent([[request(31, conclusion)]]);
        assert.equal(ended.status, 1, ended.stdout);
        assert.match(ended.stdout, /^release_tag_request_ended: v1\.2\.3 has no tag/u);
        assert.match(ended.stdout, new RegExp(`run 31, ended as ${conclusion}\\.`, "u"));
        assert.ok(ended.stdout.includes(`-f pull_request=7 -f head=${head}`), ended.stdout);
      }
    });

    it("keeps waiting while the request waits, runs, or passed", async () => {
      for (const conclusion of [undefined, "success"]) {
        const waiting = await absent([[request(31, conclusion)]]);
        assert.equal(waiting.status, 2, waiting.stdout);
        assert.match(waiting.stdout, /its request, run 31, is (queued\/|completed\/success)/u);
      }
    });

    it("follows a request sent again that is listed after the ended one", async () => {
      const again = await absent([
        [request(31, "cancelled")],
        [request(32), request(31, "cancelled")],
      ]);
      assert.equal(again.status, 2, again.stdout);
      assert.match(again.stdout, /its request, run 32, is queued/u);
      const once = await absent([[request(31, "cancelled")]], { rounds: 1 });
      assert.equal(once.status, 2, once.stdout);
      assert.match(once.stdout, /run 31, is completed\/cancelled/u);
    });

    it("ignores ordinary runs and requests for another version, read once each", async () => {
      const other = "c".repeat(40);
      const ordinary = { ...request(33, "failure"), displayTitle: "CLI release preparation" };
      const result = await absent([
        [ordinary, request(32, "cancelled", { sha: other }), request(31, undefined)],
      ]);
      assert.equal(result.status, 2, result.stdout);
      assert.match(result.stdout, /its request, run 31, is queued/u);
      assert.equal(result.trace.split(`ref=${other}`).length - 1, 1);
      const none = await absent([[ordinary]]);
      assert.equal(none.status, 2, none.stdout);
      assert.match(none.stdout, /no tag request for it is listed/u);
    });

    it("concludes nothing from requests it could not read", async () => {
      const unread = await absent([[request(31, "cancelled")]], {
        rounds: 1,
        FAKE_GH_FAILURES: "1",
      });
      assert.equal(unread.status, 2, unread.stdout);
      assert.match(
        unread.stdout,
        /its tag request is unknown; last query failure: gh_unavailable/u,
      );
    });

    it("reads a version again after it could not be read", async () => {
      const unread = { FAKE_VERSION_FAILURES: "1" };
      const once = await absent([[request(31, "cancelled")]], { rounds: 1, ...unread });
      assert.equal(once.status, 2, once.stdout);
      assert.match(once.stdout, /its tag request is unknown; last query failure: gh_unavailable/u);
      // The unread round proves nothing about the head, so the ended request still ends the wait.
      const ended = await absent([[request(31, "cancelled")]], unread);
      assert.equal(ended.status, 1, ended.stdout);
      assert.match(ended.stdout, /^release_tag_request_ended: .*run 31, ended as cancelled\./u);
    });
  });

  it("does not fail a cancelled matrix whose jobs could not be read", async () => {
    const result = await wait(
      { FAKE_TAG_MATRIX: "completed/cancelled 31", FAKE_JOBS_STATUS: "1" },
      "0",
      ["tag", "1.2.3"],
    );
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stdout, /cancelled; its jobs could not be read/u);
    assert.match(result.stdout, /gh_unavailable: HTTP 502: Bad Gateway/u);
    assert.doesNotMatch(result.trace, /run rerun/u);
  });
});
