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
const mainHead = "a".repeat(40);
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
      # The ADE workflow's name also ends in release-pull-request.yml, so it is matched first.
      *ade-release-pull-request.yml*) echo "\${FAKE_ADE_PREPARATION:-none}" ;;
      *release-pull-request.yml*) echo "$FAKE_PREPARATION" ;;
      # The release-pr refresh reads main's head check and the dispatched preparation runs.
      *code-quality.yml*"--event push"*) echo "\${FAKE_MAIN_CHECK:-none}" ;;
      *release-preparation.yml*"--limit 1 "*) echo "\${FAKE_PREPARATION_NEWEST:-5}" ;;
      # FAKE_REFRESH_RUNS lists the dispatched runs once the wait dispatched; jq then evaluates the
      # script's own filter on it, so the run the wait follows is the one that filter picks.
      *release-preparation.yml*)
        runs='[]'; [ -e "$FAKE_TRACE.dispatched" ] && runs="\${FAKE_REFRESH_RUNS:-[]}"
        while [ "$1" != --jq ]; do shift; done
        printf '%s' "$runs" | jq -r "$2" ;;
      *code-quality.yml*) echo "$FAKE_DISPATCH" ;;
      *cli-release-matrix.yml*) echo "$FAKE_MATRIX" ;;
      # A rerun replaces the matrix state the next poll reads.
      *"CLI release matrix"*) cat "$FAKE_TRACE.rerun" 2>/dev/null || echo "$FAKE_TAG_MATRIX" ;;
      *"CLI release preparation"*) echo "$FAKE_RELEASE_PREPARATION" ;;
      *name,status,conclusion,createdAt*) echo "$FAKE_CANDIDATE" ;;
    esac ;;
  'pr list') echo "$FAKE_RELEASE_PR" ;;
  'release view') echo "$FAKE_RELEASE" ;;
  'run view') echo "$FAKE_AGGREGATE" ;;
  'pr view')
    case "$*" in
      *baseRefName*) echo main ;;
      *)
        # The refreshed head shows after FAKE_REFRESHED_AFTER head reads that follow the dispatch.
        if [ -e "$FAKE_TRACE.dispatched" ] && [ -n "\${FAKE_REFRESHED_HEAD:-}" ]; then
          later=$(( $(cat "$FAKE_TRACE.later" 2>/dev/null || echo 0) + 1 ))
          echo "$later" >"$FAKE_TRACE.later"
          if [ "$later" -gt "\${FAKE_REFRESHED_AFTER:-0}" ]; then echo "$FAKE_REFRESHED_HEAD"; exit 0; fi
        fi
        # FAKE_MOVED_HEAD replaces the head after the first read, as a concurrent push would.
        reads=$(( $(cat "$FAKE_TRACE.reads" 2>/dev/null || echo 0) + 1 ))
        echo "$reads" >"$FAKE_TRACE.reads"
        if [ -n "\${FAKE_MOVED_HEAD:-}" ] && [ "$reads" -gt 1 ]; then echo "$FAKE_MOVED_HEAD"; else echo "$FAKE_HEAD"; fi ;;
    esac ;;
  'pr checks') echo "$FAKE_CHECKS"; exit "\${FAKE_CHECKS_STATUS:-0}" ;;
  'run rerun') echo "$FAKE_TAG_MATRIX_AFTER_RERUN" >"$FAKE_TRACE.rerun" ;;
  # A dispatch makes the next reads see the candidate its preparation pushed, if any.
  'workflow run') : >"$FAKE_TRACE.dispatched" ;;
  api\\ *compare*)
    # FAKE_COMPARE_JSON is a compare response; jq then evaluates the script's own filter on it.
    if [ -n "\${FAKE_COMPARE_REFRESHED:-}" ] && [[ "$*" == *"...$FAKE_REFRESHED_HEAD "* ]]; then
      echo "$FAKE_COMPARE_REFRESHED"
    elif [ -n "\${FAKE_COMPARE_JSON:-}" ]; then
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
    [ -n "\${FAKE_JOBS_STATUS:-}" ] && { echo 'HTTP 502: Bad Gateway' >&2; exit "$FAKE_JOBS_STATUS"; }
    echo "$FAKE_JOBS" ;;
  api\\ *commits*)
    # The first FAKE_COMMITS_FAILURES commit reads fail as a flaky API would.
    reads=$(( $(cat "$FAKE_TRACE.commits" 2>/dev/null || echo 0) + 1 ))
    echo "$reads" >"$FAKE_TRACE.commits"
    [ "$reads" -le "\${FAKE_COMMITS_FAILURES:-0}" ] && { echo 'HTTP 502: Bad Gateway' >&2; exit 1; }
    echo "$FAKE_AUTHOR" ;;
  api\\ *contents/apps/cli/package.json*) echo "\${FAKE_MAIN_VERSION:-1.2.3}" ;;
  api\\ *contents/.changes*) echo "\${FAKE_INTENTS:-0}" ;;
  *) exit 2 ;;
esac
`;

// A concluding wait exits at once, so the default deadline only bounds a broken run. Cases that
// expect a timeout pass "0", which judges the head exactly once and never depends on the clock.
// The tag stage asks git whether the tag exists on origin, and the release-pr refresh asks for
// main's head; this fake answers both unless FAKE_GIT_STATUS names another ls-remote exit status.
const fakeGit = `#!/bin/bash
if [ "$1" = ls-remote ]; then
  if [ -z "\${FAKE_GIT_STATUS:-}" ]; then
    case "$*" in *refs/heads/main*) printf '%s\\trefs/heads/main\\n' "$FAKE_MAIN_HEAD" ;; esac
    exit 0
  fi
  echo 'fatal: unable to access origin' >&2
  exit "$FAKE_GIT_STATUS"
fi
exit 2
`;

async function wait(state, timeoutSeconds = "10", stage = ["pr", "7"]) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-wait-release-"));
  roots.push(root);
  await writeFile(resolve(root, "gh"), fakeGh);
  await writeFile(resolve(root, "git"), fakeGit);
  await chmod(resolve(root, "gh"), 0o755);
  await chmod(resolve(root, "git"), 0o755);
  const trace = resolve(root, "trace.log");
  await writeFile(trace, "");
  const result = spawnSync("bash", [waitScript, ...stage, timeoutSeconds], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      WAIT_RELEASE_POLL_SECONDS: "0.2",
      FAKE_TRACE: trace,
      FAKE_HEAD: head,
      FAKE_MAIN_HEAD: mainHead,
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

  // ADR-0749: the ADE preparation is the release bot's own commit too, but it publishes no CLI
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
    assert.equal((await wait({ ...ade, FAKE_DISPATCH: "11 completed failure" })).status, 1);
    // Like any head without a CLI preparation, it waits for main's CLI release tag.
    const untagged = await wait(
      { ...ade, FAKE_DISPATCH: "11 completed success", FAKE_GIT_STATUS: "2" },
      "0",
    );
    assert.equal(untagged.status, 2);
    assert.match(untagged.stdout, /waiting for v1\.2\.3/u);
  });

  it("waits for or fails on the ADE preparation run and names it for a stale head", async () => {
    const ade = { FAKE_AUTHOR: "lervo-release[bot]|chore(ade): prepare release" };
    const running = await wait({ ...ade, FAKE_ADE_PREPARATION: "in_progress/" }, "0");
    assert.equal(running.status, 2);
    assert.match(running.stdout, /release preparation ADE in_progress/u);
    assert.match(running.trace, /ade-release-pull-request\.yml/u);
    const failed = await wait({ ...ade, FAKE_ADE_PREPARATION: "completed/failure" });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /release preparation failed: ADE completed\/failure/u);
    // A running CLI preparation is reported before a finished ADE one.
    const both = await wait(
      { FAKE_PREPARATION: "queued/", FAKE_ADE_PREPARATION: "completed/failure" },
      "0",
    );
    assert.equal(both.status, 2);
    assert.match(both.stdout, /release preparation queued\//u);
    const stale = await wait({
      ...ade,
      FAKE_COMPARE: "behind 1",
      FAKE_ADE_PREPARATION: "completed/success",
    });
    assert.equal(stale.status, 3);
    assert.match(stale.stdout, /ade-release-pull-request\.yml -f pull_request=7/u);
    assert.doesNotMatch(stale.stdout, /update-branch/u);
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
    // A tip that could not be read is read again, so a bot ADE tip behind one failed read still
    // gets its own workflow, never update-branch, which would bury the preparation.
    const readAgain = await wait({
      ...ade,
      FAKE_COMPARE: "behind 1",
      FAKE_ADE_PREPARATION: "completed/success",
      FAKE_COMMITS_FAILURES: "1",
    });
    assert.equal(readAgain.status, 3);
    assert.match(readAgain.stdout, /ade-release-pull-request\.yml -f pull_request=7/u);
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
    assert.match(result.stdout, new RegExp(`--match-head-commit ${moved}`, "u"));
    assert.match(result.trace, new RegExp(`compare/main\\.\\.\\.${moved}`, "u"));
    assert.doesNotMatch(result.stdout, new RegExp(`passed at ${head}`, "u"));
  });

  it("reports stale heads and preparation results before any verification", async () => {
    const stale = await wait({ FAKE_COMPARE: "behind 1", FAKE_DISPATCH: "11 completed success" });
    assert.equal(stale.status, 3);
    assert.match(stale.stdout, /carries a release preparation/u);
    assert.match(
      stale.stdout,
      /CLI release preparation \(gh workflow run release-pull-request\.yml -f pull_request=7\)/u,
    );
    assert.doesNotMatch(stale.stdout, /ade-release-pull-request|update-branch/u);
    assert.match(stale.trace, /prepare release/u);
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
      assert.match(passed.stdout, /--match-head-commit b{40}/u);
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

  it("reruns a matrix only when its cancelled jobs never got a runner", async () => {
    const tag = (state) =>
      wait(
        {
          FAKE_TAG_MATRIX: "completed/cancelled 31",
          FAKE_TAG_MATRIX_AFTER_RERUN: "completed/success 31",
          FAKE_RELEASE: `false ${subjects}`,
          ...state,
        },
        "10",
        ["tag", "1.2.3"],
      );
    const rerun = await tag({ FAKE_JOBS: "2 2" });
    assert.equal(rerun.status, 0, rerun.stdout);
    assert.match(rerun.trace, /run rerun 31 --failed/u);
    assert.match(rerun.trace, /actions\/runs\/31\/jobs/u);
    for (const jobs of ["2 1", "0 0", ""]) {
      const failed = await tag({ FAKE_JOBS: jobs });
      assert.equal(failed.status, 1, failed.stdout);
      assert.match(failed.stdout, /matrix failed: completed\/cancelled/u);
      assert.doesNotMatch(failed.trace, /run rerun/u);
    }
    const bounded = await tag({
      FAKE_JOBS: "1 1",
      FAKE_TAG_MATRIX_AFTER_RERUN: "completed/cancelled 31",
      WAIT_RELEASE_RERUNS: "2",
    });
    assert.equal(bounded.status, 1, bounded.stdout);
    assert.equal(bounded.trace.match(/run rerun 31/gu).length, 2);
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
          "2 0 0 Code quality=completed/success, CLI release matrix=completed/success",
      },
      ["release-pr"],
    ],
    tag: [
      { FAKE_TAG_MATRIX: "completed/success 31", FAKE_RELEASE: `false ${subjects}` },
      ["tag", "1.2.3"],
    ],
  };

  it("retries every stage through failing gh calls and says why", async () => {
    for (const [name, [state, stage]] of Object.entries(stages)) {
      const result = await wait({ ...state, FAKE_GH_FAILURES: "3" }, "10", stage);
      assert.equal(result.status, 0, `${name}: ${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /passed|released/u);
      assert.ok(result.stderr.includes(`${unavailable} (2 rounds in a row`), result.stderr);
      // Backoff doubles the pause after each failed round.
      assert.ok(result.stderr.includes("(3 rounds in a row; next poll in 4x0.2s)"), result.stderr);
    }
    // Three stages, each through three backed-off failing rounds, exceed the 5 s default.
  }, 20_000);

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

  it("does not name a failure that a later round recovered from", async () => {
    const recovered = await wait(
      { FAKE_GH_FAILURES: "2", FAKE_RELEASE_PR: "", FAKE_RELEASE_PREPARATION: "in_progress/" },
      "2",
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

  it("never passes a release candidate that lacks current main", async () => {
    const candidate = {
      FAKE_RELEASE_PR: "41",
      FAKE_CANDIDATE: "2 0 0 Code quality=completed/success, CLI release matrix=completed/success",
    };
    const stale = await wait({ ...candidate, FAKE_COMPARE: "behind" }, "0", ["release-pr"]);
    assert.equal(stale.status, 2, stale.stdout);
    assert.match(stale.stdout, /lacks current main; refresh waits for main a{40} Code quality/u);
    assert.doesNotMatch(stale.trace, /workflow run/u);
    const fresh = await wait(candidate, "0", ["release-pr"]);
    assert.equal(fresh.status, 0, fresh.stdout);
    assert.match(fresh.stdout, /candidate passed/u);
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

// pli_8460d222: preparation keeps an open candidate while main moves and refreshes it only when
// dispatched (ADR-0712), so a wait that only waited for a refresh timed out on every busy main.
describe("deploy-lervo-release candidate refresh", () => {
  const refreshed = "c".repeat(40);
  const stale = {
    FAKE_RELEASE_PR: "41",
    FAKE_COMPARE: "behind",
    FAKE_CANDIDATE: "2 0 0 Code quality=completed/success, CLI release matrix=completed/success",
  };
  const dispatches = (trace) =>
    trace.match(/^workflow run release-preparation\.yml --ref main$/gmu)?.length ?? 0;
  // Dispatched release preparation runs, newest first, as gh lists them; 5 is the newest before
  // the wait dispatched (FAKE_PREPARATION_NEWEST), and an unfinished run has no conclusion.
  const runs = (...rows) =>
    JSON.stringify(
      rows.map(([databaseId, status, conclusion = ""]) => ({ databaseId, status, conclusion })),
    );

  it("dispatches preparation only after main's head check passed", async () => {
    for (const check of ["none", "12 in_progress ", "12 completed failure"]) {
      const held = await wait({ ...stale, FAKE_MAIN_CHECK: check }, "0", ["release-pr"]);
      assert.equal(held.status, 2, `${check}: ${held.stdout}`);
      assert.match(held.stdout, /refresh waits for main a{40} Code quality to pass/u);
      assert.match(held.trace, /code-quality\.yml --commit a{40} --event push/u);
      assert.equal(dispatches(held.trace), 0, check);
    }
  });

  it("dispatches once and then judges the candidate preparation made", async () => {
    const result = await wait(
      {
        ...stale,
        FAKE_MAIN_CHECK: "12 completed success",
        FAKE_REFRESHED_HEAD: refreshed,
        FAKE_COMPARE_REFRESHED: "ahead",
      },
      "10",
      ["release-pr"],
    );
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /candidate passed: PR #41 c{40}/u);
    assert.equal(dispatches(result.trace), 1);
    assert.match(result.trace, /run list --commit c{40} --event workflow_dispatch/u);
  });

  it("keeps waiting on a dispatched preparation without dispatching again", async () => {
    for (const run of [runs(), runs([6, "in_progress"])]) {
      const result = await wait(
        { ...stale, FAKE_MAIN_CHECK: "12 completed success", FAKE_REFRESH_RUNS: run },
        "2",
        ["release-pr"],
      );
      assert.equal(result.status, 2, `${run}: ${result.stdout}`);
      // Rounds after the dispatch read the runs that followed the newest one before it.
      assert.match(result.trace, /release-preparation\.yml --event workflow_dispatch --limit 20/u);
      assert.match(result.stdout, /release preparation dispatched from main a{40}/u);
      assert.equal(dispatches(result.trace), 1, run);
    }
  });

  it("ends with the reason when the refresh did not bring current main", async () => {
    const success = { ...stale, FAKE_MAIN_CHECK: "12 completed success" };
    const refused = await wait(
      { ...success, FAKE_REFRESH_RUNS: runs([6, "completed", "success"]) },
      "10",
      ["release-pr"],
    );
    assert.equal(refused.status, 3, refused.stdout);
    assert.match(refused.stdout, /run 6 finished without refreshing it/u);
    const failed = await wait(
      { ...success, FAKE_REFRESH_RUNS: runs([6, "completed", "failure"]) },
      "10",
      ["release-pr"],
    );
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stdout, /release preparation run 6, dispatched to refresh PR #41, failed/u);
    // The run finished and pushed between this round's head read and its check of the run.
    const late = await wait(
      {
        ...success,
        FAKE_REFRESH_RUNS: runs([6, "completed", "success"]),
        FAKE_REFRESHED_HEAD: refreshed,
        FAKE_REFRESHED_AFTER: "1",
        FAKE_COMPARE_REFRESHED: "ahead",
      },
      "10",
      ["release-pr"],
    );
    assert.equal(late.status, 0, late.stdout);
    assert.match(late.stdout, /candidate passed: PR #41 c{40}/u);
    const moved = await wait({ ...success, FAKE_REFRESHED_HEAD: refreshed }, "10", ["release-pr"]);
    assert.equal(moved.status, 3, moved.stdout);
    assert.match(moved.stdout, /refreshed to c{40}, but main moved past a{40} again/u);
    for (const result of [refused, failed, late, moved]) assert.equal(dispatches(result.trace), 1);
  });

  it("ends as outrun when a newer preparation cancelled the dispatched run", async () => {
    // The concurrency group keeps one pending run, so a workflow_run preparation for a newer main
    // head that queues behind the dispatched run cancels it.
    const result = await wait(
      {
        ...stale,
        FAKE_MAIN_CHECK: "12 completed success",
        FAKE_REFRESH_RUNS: runs([6, "completed", "cancelled"]),
      },
      "10",
      ["release-pr"],
    );
    assert.equal(result.status, 3, result.stdout);
    assert.match(result.stdout, /run 6, dispatched to refresh PR #41, was cancelled/u);
    assert.match(result.stdout, /run wait-release\.sh release-pr again/u);
    assert.equal(dispatches(result.trace), 1);
  });

  it("follows the first dispatched run after the newest one before its dispatch", async () => {
    // Run 6 is the wait's own; 7 came later, and 5 and 4 came before it.
    const result = await wait(
      {
        ...stale,
        FAKE_MAIN_CHECK: "12 completed success",
        FAKE_REFRESH_RUNS: runs(
          [7, "completed", "failure"],
          [6, "in_progress"],
          [5, "completed", "success"],
          [4, "completed", "failure"],
        ),
      },
      "2",
      ["release-pr"],
    );
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stdout, /dispatched from main a{40}: run 6 in_progress\//u);
    assert.equal(dispatches(result.trace), 1);
  });
});
