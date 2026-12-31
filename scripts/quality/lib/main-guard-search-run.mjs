import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { failedLedgerFiles, mergedFailures, mergedPullRequest } from "./main-guard.mjs";
import {
  carriesRelease,
  failedJobs,
  ledgers,
  pushVerdict,
  selectionMiss,
} from "./main-guard-run.mjs";
import { revertAfterMark } from "./main-guard-revert.mjs";
import {
  decideSearch,
  MAXIMUM_PENDING,
  nameRed,
  probeBranch,
  probedEntry,
  probeFailedInTests,
  startSearch,
  unattributed,
} from "./main-guard-search.mjs";
import { readMainRed, writeMainRed } from "./main-red-marker.mjs";

/**
 * The main guard's search effects (ADR-0741, decision 3). Every step is claimed by a leased marker
 * write before it acts, so of several guards that see the same probe end, only the one whose write
 * wins dispatches; the others read the marker again and find nothing left to do. A probe is a
 * dispatched Code quality run on `lervo/main-guard/probe-<sha12>`, deleted when it leaves the search.
 */

const WRITE_ATTEMPTS = 3;
/** A dispatch is listed a little after it is requested, and runner clocks differ from GitHub's. */
const LISTING_SKEW_MS = 2 * 60 * 1000;
const LEASE_LOST = "main_guard_marker_push_rejected";

/**
 * The first-parent commits below `commit`, newest first, each with its verdict, to the first whole
 * pass. A probe's pass is none: it ran only the files that had failed.
 */
function stretchBelow(git, gh, repository, commit) {
  const commits = git([
    "rev-list",
    "--first-parent",
    `--max-count=${MAXIMUM_PENDING + 1}`,
    `${commit}^1`,
  ])
    .stdout.split("\n")
    .filter(Boolean);
  const stretch = [];
  for (const each of commits) {
    const verdict = pushVerdict(gh, repository, each);
    stretch.push({ commit: each, verdict });
    if (verdict === "passed" || verdict === "other") break;
  }
  return stretch;
}

function dispatchProbe(git, gh, repository, commit) {
  const branch = probeBranch(commit);
  if (git(["push", "--quiet", "--force", "origin", `${commit}:refs/heads/${branch}`]).status !== 0)
    throw new Error("main_guard_probe_push_rejected");
  // On `main`, a dispatch would test the head and stop with `ci_revision_mismatch`.
  gh([
    "workflow",
    "run",
    "code-quality.yml",
    "--repo",
    repository,
    "--ref",
    branch,
    "-f",
    `expected_sha=${commit}`,
  ]);
}

/** A probe branch left behind is only a ref; deleting it is best effort. */
function deleteProbe(git, commit) {
  git(["push", "--quiet", "origin", `:refs/heads/${probeBranch(commit)}`]);
}

/**
 * Dispatches the claimed probe. A dispatch that cannot start ends the search unattributed under
 * the claim's lease, so `main` stays marked at the head with the full suite selected.
 */
function dispatchOrStop({ git, gh, repository, marker, written, commit, now }) {
  try {
    dispatchProbe(git, gh, repository, commit);
    return { action: "claim", commit };
  } catch {
    writeMainRed(git, unattributed(marker, now), written);
    deleteProbe(git, commit);
    return { action: "unattributed" };
  }
}

/** The head entry's probe run as `decideSearch` reads it. */
function readProbe(gh, repository, head) {
  const branch = probeBranch(head.commit);
  if (head.runId === null) {
    let runs;
    try {
      runs = JSON.parse(
        gh([
          "api",
          `repos/${repository}/actions/workflows/code-quality.yml/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=10`,
        ]),
      ).workflow_runs;
    } catch {
      return null;
    }
    const since = Date.parse(head.dispatchedAt) - LISTING_SKEW_MS;
    const listed = (runs ?? [])
      .filter(
        (run) =>
          run.head_sha === head.commit &&
          Date.parse(run.created_at) >= since &&
          !head.failures.some((failure) => failure.runId === run.id),
      )
      .sort((left, right) => left.id - right.id)[0];
    return listed ? { runId: listed.id } : null;
  }
  let run;
  try {
    run = JSON.parse(gh(["api", `repos/${repository}/actions/runs/${head.runId}`]));
  } catch {
    return { unreadable: true };
  }
  if (
    !String(run.path ?? "").startsWith(".github/workflows/code-quality.yml") ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== branch ||
    run.head_sha !== head.commit
  )
    return { unreadable: true };
  const probe = {
    runId: run.id,
    attempt: run.run_attempt,
    status: run.status,
    conclusion: run.conclusion,
    jobs: [],
    inTests: false,
  };
  if (probe.status === "completed" && ["failure", "timed_out"].includes(probe.conclusion)) {
    try {
      probe.jobs = failedJobs(gh, repository, probe.runId, probe.attempt);
    } catch {
      return { unreadable: true };
    }
    probe.inTests = probeFailedInTests(probe.jobs);
  }
  return probe;
}

/**
 * Whether the named merge's own selection missed a failing file, read on the merge's workspace in a
 * worktree of its own: the checkout is the head that woke the guard, whose units may have changed
 * since. Null when the worktree cannot be made, so the cause stays unknown.
 */
function selectionMissAt(git, commit, files) {
  if (files.length === 0) return null;
  const workspace = mkdtempSync(join(tmpdir(), "main-guard-named-"));
  try {
    if (git(["worktree", "add", "--quiet", "--detach", workspace, commit]).status !== 0)
      return null;
    return selectionMiss(git, workspace, commit, files);
  } finally {
    git(["worktree", "remove", "--force", workspace]);
    rmSync(workspace, { recursive: true, force: true });
  }
}

/**
 * Asks GitHub to cancel a probe run the search left, so it stops holding a runner. Best effort: a
 * run that already ended, or a request that fails, leaves the search ended as it is.
 */
function cancelProbe(gh, repository, runId) {
  try {
    gh(["api", "--method", "POST", `repos/${repository}/actions/runs/${runId}/cancel`]);
  } catch {
    // The run ends on its own; the marker no longer waits for it.
  }
}

/** Moves the marker to the named commit and opens its revert when it may be reverted. */
function name({ git, gh, repository, ledgerDirectory, now, read, decision }) {
  const { marker } = read;
  const { commit, probe } = decision;
  let failures = mergedFailures(marker, [], []);
  let cause = marker.cause;
  if (probe !== null) {
    const files = failedLedgerFiles(ledgers(gh, repository, probe.runId, ledgerDirectory));
    failures = mergedFailures(
      marker,
      failedJobs(gh, repository, probe.runId, probe.attempt).map((job) => job.name),
      files,
    );
    const miss = selectionMissAt(git, commit, files);
    cause = miss === null ? "unknown" : miss ? "selection_miss" : "combined";
  }
  const named = nameRed(marker, {
    commit,
    pullRequest: mergedPullRequest(git(["log", "-1", "--format=%s", commit]).stdout.trim()),
    carriesRelease: carriesRelease(git, commit),
    failures,
    run: probe === null ? null : { runId: probe.runId, attempt: probe.attempt },
    cause,
    now,
  });
  const written = writeMainRed(git, named.marker, read.commit);
  deleteProbe(git, probedEntry(marker.search).commit);
  // The revert applies on current `main`, which a guard woken by its probe has not fetched yet.
  git(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  const revert = named.revert
    ? revertAfterMark({
        git,
        gh,
        repository,
        runId: named.marker.run,
        commit,
        seen: { failedJobs: failures.failedJobs },
        decision: named,
        written,
      })
    : null;
  return { action: "name", commit, ...(revert === null ? {} : { revert }) };
}

/** Takes one step of the search, if one is due. */
function step(context, read) {
  const { git, gh, repository, now } = context;
  const { marker } = read;
  const head = probedEntry(marker.search);
  const probe = readProbe(gh, repository, head);
  const decision = decideSearch({ marker, probe, now });
  if (decision.action === "none") return decision;
  if (decision.action === "fill") {
    writeMainRed(git, { ...marker, search: decision.search }, read.commit);
    return decision;
  }
  if (decision.action === "claim") {
    const claimed = { ...marker, search: decision.search };
    const written = writeMainRed(git, claimed, read.commit);
    if (decision.dispatch !== head.commit) deleteProbe(git, head.commit);
    return dispatchOrStop({ ...context, marker: claimed, written, commit: decision.dispatch });
  }
  if (decision.action === "unattributed") {
    writeMainRed(git, unattributed(marker, now), read.commit);
    deleteProbe(git, head.commit);
    // A probe past its limit still runs; one that ended needs nothing.
    const runId = head.runId ?? probe?.runId ?? null;
    if (runId !== null && probe?.status !== "completed") cancelProbe(gh, repository, runId);
    return decision;
  }
  return name({ ...context, read, decision });
}

/**
 * Continues a pending search by one step, from any guard run: a `main` push check, the schedule,
 * or a probe's wake-up. It reruns, marks, and clears nothing else, and returns `none` at once when
 * no search is pending. A lost lease reads the marker again and decides again.
 */
export function continueSearch(context) {
  let filled = false;
  for (let write = 1; ; write += 1) {
    const read = readMainRed(context.git);
    if (read.status === "unreadable") throw new Error("main_guard_marker_unreadable");
    if (read.status !== "read" || !read.marker.search) return { action: "none" };
    try {
      const done = step(context, read);
      // A filled run may already have finished: read the marker again and decide on it, once.
      if (done.action !== "fill" || filled) return done;
      filled = true;
    } catch (error) {
      if (error?.message !== LEASE_LOST || write >= WRITE_ATTEMPTS) throw error;
    }
  }
}

/**
 * Starts the search below a red head that the guard has just marked (ADR-0741, decision 3), when
 * the commits between it and the newest full pass were superseded. The search is written under the
 * mark's lease before the first probe is dispatched.
 */
export function startSearchBelow(context, commit) {
  const { git, gh, repository, now } = context;
  const search = startSearch(stretchBelow(git, gh, repository, commit), now);
  if (search === null) return { action: "none" };
  for (let write = 1; ; write += 1) {
    const read = readMainRed(git);
    if (read.status === "unreadable") throw new Error("main_guard_marker_unreadable");
    if (read.status !== "read" || read.marker.redCommit !== commit || read.marker.search)
      return { action: "none" };
    const marker = { ...read.marker, search };
    let written;
    try {
      written = writeMainRed(git, marker, read.commit);
    } catch (error) {
      if (error?.message !== LEASE_LOST || write >= WRITE_ATTEMPTS) throw error;
      continue;
    }
    return dispatchOrStop({ ...context, marker, written, commit: probedEntry(search).commit });
  }
}
